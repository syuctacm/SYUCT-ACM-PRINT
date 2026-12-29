import asyncio
from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request, Response
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from . import library_store as store
from .auth import Limiter
from .config import Config, Failure, require
from .database import Actor, connect, identify
from .library_models import (
    MAX_FILE, MAX_HEADER, Account, Category, ExistingCategory, Filters, RenameCategory, Submission, unpack,
)
from .library_pdf import clean_pdf

Token = Callable[[Request], str]
Read = Callable[[Request, type[Account]], Awaitable[Account]]
Body = Callable[[Request, int], Awaitable[bytes]]
BINARY = 'application/octet-stream'


def current(cfg: Config, cookie: str) -> Actor:
    with connect(cfg) as db:
        return identify(db, cfg, cookie)


def save(cfg: Config, cookie: str, key: int | None, data: Submission, raw: bytes) -> dict:
    with connect(cfg) as db:
        store.check_submission(db, identify(db, cfg, cookie), key, data)
    # 先释放数据库连接，在耗时的 PDF 处理结束后用写事务重新校验权限、版本和额度。
    cleaned = clean_pdf(raw) if raw else None
    with connect(cfg, True) as db:
        return store.submit(db, identify(db, cfg, cookie), key, data, cleaned)


def register_upload(app: FastAPI, cfg: Config, token: Token, body: Body, limits: Limiter) -> None:
    slot = asyncio.Semaphore(1)

    async def upload(req: Request, key: int | None) -> dict:
        cookie = token(req)
        actor = current(cfg, cookie)
        require(req.headers.get('content-type', '').split(';')[0] == BINARY, '请选择 PDF 资料。', 415)
        limits.check('library:' + str(actor.uid), 20)
        require(not slot.locked(), '正在处理其他资料，请稍后再试。', 503)
        async with slot:
            try:
                data = await asyncio.wait_for(body(req, 4 + MAX_HEADER + MAX_FILE), 90)
            except TimeoutError as exc:
                raise Failure(408, '资料上传超时，请重试。') from exc
            header, raw = unpack(data, key is not None)
            del data
            return await run_in_threadpool(save, cfg, cookie, key, header, raw)

    @app.post('/api/library')
    async def submit(req: Request) -> dict:
        return await upload(req, None)

    @app.put('/api/library/{key}')
    async def replace(req: Request, key: int) -> dict:
        return await upload(req, key)


def register_changes(app: FastAPI, cfg: Config, token: Token, read: Read, limits: Limiter) -> None:
    async def category(req: Request, key: int | None) -> dict:
        cookie = token(req)
        current(cfg, cookie).authorize()
        models = {'POST': Category, 'PUT': RenameCategory, 'DELETE': ExistingCategory}
        data = await read(req, models[req.method])
        with connect(cfg, True) as db:
            return store.category_change(db, identify(db, cfg, cookie), key, data)

    @app.post('/api/library/categories')
    async def add_category(req: Request) -> dict:
        return await category(req, None)

    @app.api_route('/api/library/categories/{key}', methods=['PUT', 'DELETE'])
    async def manage_category(req: Request, key: int) -> dict:
        return await category(req, key)

    @app.post('/api/library/{key}/{op}')
    async def moderate(req: Request, key: int, op: str) -> dict:
        cookie = token(req)
        actor = current(cfg, cookie)
        require(op in store.COMMANDS, '未知的资料操作。', 404)
        if op == 'suggest':
            limits.check('library-suggest:' + str(actor.uid), 20)
        elif op not in ('delete', 'withdraw'):
            actor.authorize()
        data = await read(req, store.COMMANDS[op][0])
        with connect(cfg, True) as db:
            return store.moderate(db, identify(db, cfg, cookie), key, op, data)


def register_library(app: FastAPI, cfg: Config, limits: Limiter) -> None:
    from .app import body, read, token

    @app.get('/api/library')
    def catalogue(req: Request) -> dict:
        with connect(cfg) as db:
            actor = identify(db, cfg, token(req))
            try:
                query = Filters.model_validate(dict(req.query_params))
            except ValidationError as exc:
                raise Failure(422, '请检查资料筛选条件。') from exc
            return store.list_materials(db, actor, query)

    @app.get('/api/library/{key}/file')
    def download(req: Request, key: int, version: int | None = None) -> Response:
        with connect(cfg) as db:
            actor = identify(db, cfg, token(req))
            require(version is not None and version > 0, '请提供资料版本。', 422)
            content = store.download(db, actor, key, version)
        return Response(content, media_type=BINARY, headers={'Cache-Control': 'no-store'})

    register_changes(app, cfg, token, read, limits)
    register_upload(app, cfg, token, body, limits)
