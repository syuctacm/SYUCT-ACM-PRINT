"""Receive only signed print-companion releases from the built-in station."""
import http.client
import os
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from typing import Callable

from server.channel import CURRENT, INVALID, MANIFEST, PRODUCT, Release, version_tuple

Fetch = Callable[[str, str], bytes]
Notify = Callable[[str, str], None]
ROOT = Path(os.environ.get('LOCALAPPDATA', Path.home())) / 'SYUCT-ACM' / 'releases'
PENDING = 'pending-release.json'


def checked_version(raw: bytes, desired: str) -> Release:
    release = Release.read(raw)
    if release.version != desired or version_tuple(desired) <= version_tuple(CURRENT):
        raise ValueError(INVALID)
    return release


def product_path(release: Release) -> Path:
    folder = ROOT / release.version
    if folder.resolve() != ROOT.resolve() / release.version:
        raise ValueError(INVALID)
    return folder / PRODUCT


def environment() -> dict[str, str]:
    # 两个独立的单文件进程不能共用旧版 PyInstaller 解包目录。
    return {**os.environ, 'PYINSTALLER_RESET_ENVIRONMENT': '1'}


def prepare(fetch: Fetch, desired: str, cancel: threading.Event) -> bytes:
    raw = fetch('manifest', desired)
    release = checked_version(raw, desired)
    target = product_path(release)
    if cancel.is_set():
        raise InterruptedError()
    package = fetch('package', desired)
    if len(package) != release.size or cancel.is_set():
        raise ValueError(INVALID)
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent, prefix='verify-') as folder:
        candidate = Path(folder) / PRODUCT
        candidate.write_bytes(package)
        release.verify_file(candidate)
        if cancel.is_set():
            raise InterruptedError()
        # 实际自检不会联网、读配对记录、操作打印队列或请求提升权限。
        subprocess.run([str(candidate), '--self-test'], timeout=60, check=True, cwd=folder, env=environment())
        release.verify_file(candidate)
        if cancel.is_set():
            raise InterruptedError()
        candidate.replace(target)
    return raw


def stage_marker(raw: bytes) -> None:
    with tempfile.NamedTemporaryFile(dir=ROOT, delete=False) as file:
        path = Path(file.name)
        file.write(raw)
    try:
        path.replace(ROOT / PENDING)
    finally:
        path.unlink(missing_ok=True)


def launch(release: Release, after_update: bool) -> None:
    target = product_path(release)
    release.verify_file(target)
    args = [str(target), '--after-update'] if after_update else [str(target)]
    subprocess.Popen(args, cwd=str(target.parent), env=environment(), close_fds=True)


def activate(raw: bytes, desired: str) -> None:
    release = checked_version(raw, desired)
    stage_marker(raw)
    try:
        launch(release, True)
    except (OSError, ValueError, subprocess.SubprocessError):
        (ROOT / PENDING).unlink(missing_ok=True)
        raise


def confirm_installed() -> bool:
    # 取得单实例锁并完成首次受信任的心跳后才接管旧快捷方式。
    if not getattr(sys, 'frozen', False) or '--after-update' not in sys.argv:
        return True
    try:
        pending = ROOT / PENDING
        with pending.open('rb') as marker:
            release = Release.read(marker.read(2049))
        path = product_path(release)
        if release.version != CURRENT or path.resolve() != Path(sys.executable).resolve():
            return False
        release.verify_file(path)
        pending.replace(ROOT / MANIFEST)
        return True
    except (OSError, ValueError):
        return False


def start_installed() -> bool:
    # 旧快捷方式继续可用。只有本机已经确认激活的较新正式版本可以接管。
    if not getattr(sys, 'frozen', False):
        return False
    try:
        with (ROOT / MANIFEST).open('rb') as marker:
            release = Release.read(marker.read(2049))
        if version_tuple(release.version) <= version_tuple(CURRENT):
            return False
        if product_path(release).resolve() == Path(sys.executable).resolve():
            return False
        launch(release, False)
        return True
    except (OSError, ValueError, subprocess.SubprocessError):
        return False


class Updater:
    def __init__(self, fetch: Fetch, begin: Callable[[str], bool], notify: Notify):
        self.fetch = fetch
        self.begin = begin
        self.notify = notify
        self.stage = 'idle'
        self.target = ''
        self.cancel = threading.Event()
        self.transfer: Future[bytes] | None = None
        self.raw = b''
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='print-release')

    def clear(self) -> None:
        self.cancel.set()
        if self.transfer:
            self.transfer.cancel()
        self.transfer = None
        self.target = ''
        self.raw = b''
        self.stage = 'idle'

    def close(self) -> None:
        self.clear()
        self.pool.shutdown(wait=False, cancel_futures=True)

    def accept(self, target: str, saved: bool) -> None:
        if version_tuple(target) <= version_tuple(CURRENT) or not saved:
            raise ValueError(INVALID)
        self.clear()
        self.target = target
        self.stage = 'downloading'
        self.cancel = threading.Event()
        self.transfer = self.pool.submit(prepare, self.fetch, target, self.cancel)
        self.notify('update', f'正在下载并校验 v{target}，仍可正常打印。')

    def tick(self, target: str, idle: bool, saved: bool) -> bool:
        try:
            if not target:
                if self.stage in ('downloading', 'ready'):
                    self.notify('update', '分发已取消，继续使用当前版本。')
                self.clear()
                return False
            if self.target != target:
                self.accept(target, saved)
            elif self.transfer and self.transfer.done():
                self.raw = self.transfer.result()
                self.transfer = None
                self.stage = 'ready'
                self.notify('update', f'已校验 v{target}，队列空闲后将自动重启打印端。')
            elif self.stage == 'ready' and idle and self.begin(target):
                activate(self.raw, target)
                self.notify('restart', target)
                return True
        except (OSError, ValueError, http.client.HTTPException, subprocess.SubprocessError, RuntimeError):
            self.clear()
            self.stage = 'failed'
            reason = '配对信息未保存，请先检查本机存储。' if not saved else '请管理员检查后重新分发。'
            self.notify('update', '更新未完成，继续使用原版本。' + reason)
        return False
