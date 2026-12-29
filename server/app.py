import asyncio
import sqlite3
from contextlib import asynccontextmanager, suppress
from typing import AsyncIterator, TypeVar

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from . import device, fleet, jobs, updates
from .auth import Hydro, Limiter
from .config import Config, Failure, require
from .database import audit, connect, digest, grant, identify, init, registered, signin
from .library import register_library
from .models import Binding, Input, Login, MAX_UPLOAD, Toggle
from .paper import metadata, prepare

COOKIE = '__Host-syuct-print'
Model = TypeVar('Model',bound=Input)


def token(req: Request) -> str:
    return req.cookies.get(COOKIE,'')


def peer(req: Request) -> str:
    # 公网入口总是覆盖此字段，API 端口只在宿主机回环地址发布。
    return req.headers.get('x-print-peer') or (req.client.host if req.client else 'unknown')


async def body(req: Request, limit: int) -> bytes:
    length = req.headers.get('content-length','')
    require(not length or (length.isdigit() and len(length)<12 and int(length)<=limit),'上传内容过大。',413)
    data = bytearray()
    async for block in req.stream():
        require(len(data)+len(block)<=limit,'上传内容过大。',413)
        data.extend(block)
    return bytes(data)


async def read(req: Request, model: type[Model]) -> Model:
    require(req.headers.get('content-type','').split(';')[0]=='application/json','请提交 JSON。',415)
    try:
        return model.model_validate_json(await body(req,8192))
    except ValidationError as exc:
        raise Failure(422,'输入格式不正确，请检查后重试。') from exc


def secure(app: FastAPI, cfg: Config) -> None:
    @app.middleware('http')
    async def check(req: Request, call_next):
        unsafe = req.method not in ('GET','HEAD')
        is_device = req.url.path.startswith('/api/device/')
        if unsafe and not is_device and (req.headers.get('origin')!=cfg.origin or req.headers.get('x-print')!='1'):
            return JSONResponse({'error':'请求来源无效。'},status_code=403,headers={'Cache-Control':'no-store'})
        if is_device and 'origin' in req.headers:
            return JSONResponse({'error':'仅接受打印端请求。'},status_code=403)
        res = await call_next(req)
        res.headers['Cache-Control']='no-store'
        res.headers['X-Content-Type-Options']='nosniff'
        return res

    @app.exception_handler(Failure)
    async def failure(_req: Request, exc: Failure):
        return JSONResponse({'error':exc.message},status_code=exc.code)

    @app.exception_handler(RequestValidationError)
    async def invalid(_req: Request, _exc: Exception):
        return JSONResponse({'error':'无效的地址参数。'},status_code=422)

    @app.exception_handler(sqlite3.Error)
    async def unavailable(_req: Request, _exc: Exception):
        return JSONResponse({'error':'打印站存储暂不可用，请稍后重试。'},status_code=503)


def accounts(app: FastAPI, cfg: Config, hydro: Hydro, limits: Limiter) -> None:
    @app.post('/api/login')
    async def login(req: Request, response: Response) -> dict:
        args = await read(req,Login)
        limits.login(peer(req),args.username)
        user = await hydro.verify(args)
        with connect(cfg,True) as db:
            cookie = signin(db,cfg,user,token(req))
            output = jobs.state(db,identify(db,cfg,cookie))
        response.set_cookie(COOKIE,cookie,max_age=cfg.lifetime,path='/',secure=True,httponly=True,samesite='lax')
        return output

    @app.post('/api/logout')
    def logout(req: Request, response: Response) -> dict:
        with connect(cfg,True) as db:
            db.execute('DELETE FROM sessions WHERE digest=?',(digest(token(req)),))
        response.delete_cookie(COOKIE,secure=True,httponly=True,samesite='lax',path='/')
        return {'ok':True}

    @app.get('/api/state')
    def get_state(req: Request) -> dict:
        with connect(cfg) as db:
            return jobs.state(db,identify(db,cfg,token(req)))

    @app.get('/api/admin/people/{uid}')
    def lookup(req: Request, uid: int) -> dict:
        with connect(cfg) as db:
            return registered(db,cfg,identify(db,cfg,token(req)),uid)

    @app.put('/api/admin/grants/{uid}')
    async def permissions(req: Request, uid: int) -> dict:
        args = await read(req,Toggle)
        with connect(cfg,True) as db:
            actor = identify(db,cfg,token(req))
            grant(db,cfg,actor,uid,args.enabled)
            return jobs.state(db,actor)


def administration(app: FastAPI, cfg: Config) -> None:
    @app.put('/api/admin/printer')
    async def printer(req: Request) -> dict:
        binding = await read(req,Binding)
        with connect(cfg,True) as db:
            actor = identify(db,cfg,token(req))
            jobs.reset_binding(db,actor,binding)
            return jobs.state(db,actor)

    @app.post('/api/admin/pause')
    async def pause(req: Request) -> dict:
        args = await read(req,Toggle)
        with connect(cfg,True) as db:
            actor = identify(db,cfg,token(req))
            jobs.pause(db,actor,args.enabled)
            return jobs.state(db,actor)

    @app.post('/api/admin/pairing/{op}')
    async def pair(req: Request, op: str) -> dict:
        entry = await read(req,device.Code)
        with connect(cfg,True) as db:
            actor=identify(db,cfg,token(req))
            if op=='preview':
                return device.pending(db,actor,entry)
            require(op=='approve','无效的配对操作。',404)
            device.approve(db,actor,entry)
            return jobs.state(db,actor)




def queue(app: FastAPI, cfg: Config, limits: Limiter) -> None:
    slot = asyncio.Semaphore(2)

    @app.post('/api/jobs',status_code=202)
    async def upload(req: Request) -> dict:
        require(req.headers.get('content-type')=='application/octet-stream','请选择要提交的文档。',415)
        with connect(cfg) as db:
            actor = identify(db,cfg,token(req))
        limits.check('jobs:'+str(actor.uid),10)
        require(not slot.locked(),'正在处理其他队员的文档，请稍后再试。',503)
        async with slot:
            data = await body(req,MAX_UPLOAD)
            spec,pos = metadata(data,cfg.sheet_limit)
            with connect(cfg) as db:
                existing = jobs.check_submit(db,actor,spec)
            if existing is not None:
                return {'id':str(existing)}
            frames = await run_in_threadpool(prepare,data,spec,pos)
            with connect(cfg,True) as db:
                current = identify(db,cfg,token(req))
                result = jobs.submit(db,current,spec,frames)
            return {'id':str(result)}

    @app.post('/api/jobs/{idx}/{op}')
    def change(req: Request, idx: int, op: str) -> dict:
        require(0<idx<2**63,'任务不存在。',404)
        with connect(cfg,True) as db:
            actor = identify(db,cfg,token(req))
            jobs.action(db,actor,idx,op)
            return jobs.state(db,actor)


def printing(app: FastAPI, cfg: Config, limits: Limiter) -> None:
    bundle = updates.Bundle(cfg.public)
    updates.register(app, cfg, limits, bundle)

    @app.post('/api/device/pair')
    async def associate(req: Request) -> dict:
        limits.check('pair:'+peer(req),8)
        payload = await read(req,device.Start)
        with connect(cfg,True) as db:
            return device.start(db,payload)

    @app.post('/api/device/poll')
    async def poll(req: Request) -> Response:
        beat = await read(req,device.Heartbeat)
        with connect(cfg,True) as db:
            fp=device.identify_client(db,req.headers.get('authorization',''),beat.status=='stopped')
            active=bool(fp) and device.heartbeat(db,fp,beat)
            target=fleet.report(db,fp,beat.version,beat.updateStage,bundle.version) if fp else ''
            data = jobs.claim(db) if active and beat.status=='ready' else None
        headers={'X-Print-Active':'1' if active else '0'}
        if target:
            headers['X-Print-Update']=target
        if data:
            return Response(data,media_type='application/octet-stream',headers=headers)
        return Response(status_code=204,headers=headers)

    @app.post('/api/device/receipt')
    async def receipt(req: Request) -> dict:
        report = await read(req,device.Receipt)
        with connect(cfg,True) as db:
            device.check_device(db,req.headers.get('authorization',''))
            jobs.receipt(db,report.ticket,report.sent)
        return {'ok':True}


def sweep(cfg: Config) -> None:
    with connect(cfg,True) as db:
        jobs.cleanup(db,cfg)


async def maintain(cfg: Config) -> None:
    while True:
        await asyncio.sleep(45)
        with suppress(sqlite3.OperationalError):
            await run_in_threadpool(sweep,cfg)


def create(cfg: Config | None = None, provider: Hydro | None = None) -> FastAPI:
    cfg = cfg or Config.from_env()
    init(cfg)
    sweep(cfg)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        upkeep = asyncio.create_task(maintain(cfg))
        try:
            yield
        finally:
            upkeep.cancel()
            with suppress(asyncio.CancelledError):
                await upkeep

    limits = Limiter()
    app = FastAPI(docs_url=None,redoc_url=None,openapi_url=None,lifespan=lifespan)
    secure(app,cfg)
    accounts(app,cfg,provider or Hydro(cfg.hydro),limits)
    administration(app,cfg)
    queue(app,cfg,limits)
    printing(app,cfg,limits)
    register_library(app,cfg,limits)

    @app.get('/api/samples/{index}')
    def sample(req: Request, index: int) -> FileResponse:
        with connect(cfg) as db:
            identify(db,cfg,token(req))
        names = ('stacks.docx', 'training.xlsx', 'floyd.pptx')
        require(0 <= index < len(names), '未找到示例。', 404)
        path = cfg.public.parent / 'samples' / names[index]
        require(path.is_file(), '示例文件暂不可用。', 404)
        return FileResponse(path, filename=path.name, media_type='application/octet-stream',
                            headers={'Cross-Origin-Resource-Policy': 'same-origin'})

    @app.get('/api/health')
    def health() -> dict:
        with connect(cfg) as db:
            db.execute('SELECT id FROM printer WHERE id=1').fetchone()
        return {'ok':True}

    return app
