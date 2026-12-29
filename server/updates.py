"""Deliver only the signed, read-only Windows companion shipped with this release."""
from pathlib import Path

from fastapi import FastAPI, Request, Response
from fastapi.responses import FileResponse
from pydantic import Field

from . import device, fleet, jobs
from .auth import Limiter
from .channel import CURRENT, MANIFEST, PRODUCT, Release
from .config import Config, Failure, require
from .database import connect, identify
from .models import Input


class Version(Input):
    version: str = Field(min_length=5, max_length=14)


class Management(Version):
    uid: int = Field(gt=0, le=2147483647)


class Redemption(Version):
    token: str = Field(min_length=43, max_length=43, pattern='^[A-Za-z0-9_-]+$')


def stamp_of(path: Path) -> tuple[int, ...]:
    state = path.stat()
    return state.st_dev, state.st_ino, state.st_size, state.st_mtime_ns, state.st_ctime_ns


class Bundle:
    def __init__(self, directory: Path):
        self.path = directory / PRODUCT
        self.version = ''
        self.raw = b''
        self.stamp = None
        try:
            with (directory / MANIFEST).open('rb') as file:
                raw = file.read(2049)
            manifest = Release.read(raw)
            stamp = stamp_of(self.path)
            manifest.verify_file(self.path)
            if manifest.version == CURRENT:
                self.version, self.raw, self.stamp = CURRENT, raw, stamp
        except (OSError, ValueError):
            # 缺少发行包时仍保留打印服务；下载和升级请求分别拒绝。
            pass

    def ensure(self, version: str) -> None:
        require(self.path.is_file(), '暂时没有可下载的打印端。', 404)
        require(self.version and version == self.version, '版本不可用或页面已过期，请刷新后重试。', 409)
        try:
            require(not self.path.is_symlink() and self.stamp == stamp_of(self.path),
                    '发行文件已变更，已停止分发。', 503)
        except OSError as exc:
            raise Failure(503, '发行文件暂时无法读取。') from exc

    def download(self) -> FileResponse:
        self.ensure(CURRENT)
        return FileResponse(self.path, filename=PRODUCT, media_type='application/octet-stream',
                            headers={'Cross-Origin-Resource-Policy': 'same-origin'})


def admin_routes(app: FastAPI, cfg: Config, bundle: Bundle) -> None:
    from .app import read, token

    @app.get('/api/admin/client')
    def download(req: Request) -> FileResponse:
        with connect(cfg) as db:
            identify(db, cfg, token(req)).authorize()
        return bundle.download()

    @app.post('/api/admin/clients/{idx}/{op}')
    async def manage(req: Request, idx: int, op: str) -> dict:
        with connect(cfg) as db:
            identify(db, cfg, token(req)).authorize()
        valid = ('select', 'remove', 'dispatch', 'cancel-update', 'install-link', 'revoke-link')
        require(op in valid, '无效的设备操作。', 404)
        args = None if op in ('select', 'remove') else await read(req, Management)
        with connect(cfg, True) as db:
            actor = identify(db, cfg, token(req))
            actor.authorize()
            if args is None:
                device.manage(db, actor, idx, op)
            else:
                require(actor.uid == args.uid, '当前登录账号已变化，请刷新页面。', 403)
                if op in ('install-link', 'dispatch'):
                    bundle.ensure(args.version)
                if op == 'install-link':
                    return fleet.issue(db, actor, idx)
                if op == 'revoke-link':
                    fleet.revoke_link(db, actor, idx)
                else:
                    fleet.dispatch(db, actor, idx, bundle.version, cancel=op == 'cancel-update')
            return jobs.state(db, actor)


def register(app: FastAPI, cfg: Config, limits: Limiter, bundle: Bundle) -> None:
    from .app import peer, read

    admin_routes(app, cfg, bundle)

    @app.post('/api/install-client')
    async def redeem(req: Request) -> FileResponse:
        limits.check('install:' + peer(req), 30)
        args = await read(req, Redemption)
        bundle.ensure(args.version)
        with connect(cfg, True) as db:
            fleet.consume(db, args.token)
        return bundle.download()

    @app.post('/api/device/reconnect')
    async def reconnect(req: Request) -> dict:
        entry = await read(req, device.Reconnect)
        with connect(cfg, True) as db:
            fp = device.identify_client(db, req.headers.get('authorization', ''))
            device.reconnect(db, fp, entry)
        return {'ok': True}

    @app.post('/api/device/update/{op}')
    async def update(req: Request, op: str) -> Response:
        require(op in ('manifest', 'package', 'begin'), '无效的更新操作。', 404)
        args = await read(req, Version)
        with connect(cfg, op == 'begin') as db:
            fp = device.identify_client(db, req.headers.get('authorization', ''))
            fleet.require_target(db, fp, args.version)
            bundle.ensure(args.version)
            if op == 'begin':
                fleet.begin(db, fp, args.version)
                return Response(status_code=204)
        if op == 'manifest':
            return Response(bundle.raw, media_type='application/json')
        return bundle.download()
