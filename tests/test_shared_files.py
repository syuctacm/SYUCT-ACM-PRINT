import io
import runpy
import subprocess
import sys
from unittest.mock import Mock
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pikepdf
import pytest
from fastapi.testclient import TestClient

from server.app import create
from server.config import Config, Failure
from server.library_pdf import MAX_FILE, clean_pdf, process, rebuild
from server.models import Identity, Login


class MockIdentity:
    async def verify(self, entry: Login) -> Identity:
        return Identity(uid=22, name='sample-reader')


def test_sample_visibility(tmp_path: Path) -> None:
    cfg = Config(tmp_path / 'data', tmp_path / 'printer')
    folder = tmp_path / 'samples'
    folder.mkdir()
    with TestClient(create(cfg, MockIdentity()), base_url=cfg.origin,
                    headers={'Origin': cfg.origin, 'X-Print': '1'}) as client:
        for n, name in enumerate(('stacks.docx', 'training.xlsx', 'floyd.pptx')):
            (folder / name).write_bytes(f'case-{n}'.encode())
            assert client.get(f'/api/samples/{n}').status_code == 401
        assert client.post('/api/login', json={'username': 'member', 'password': 'fixture'}).status_code == 200
        for n in range(3):
            res = client.get(f'/api/samples/{n}')
            assert res.status_code == 200 and res.content == f'case-{n}'.encode()
            assert res.headers['cache-control'] == 'no-store'
            assert res.headers['content-type'] == 'application/octet-stream'
            assert res.headers['cross-origin-resource-policy'] == 'same-origin'
            assert res.headers['x-content-type-options'] == 'nosniff'
        for n in (-1, 3, 100):
            assert client.get(f'/api/samples/{n}').status_code == 404
        (folder / 'training.xlsx').unlink()
        assert client.get('/api/samples/1').status_code == 404
        assert client.post('/api/logout').status_code == 200
        assert client.get('/api/samples/0').status_code == 401


def make_pdf(pages: int = 1, private: bool = False, locked: bool = False) -> bytes:
    out = io.BytesIO()
    with pikepdf.new() as pdf:
        for _ in range(pages):
            pdf.add_blank_page(page_size=(612,792))
        if private:
            pdf.docinfo['/Author'] = 'internal-test'
            pdf.attachments['extra.txt'] = b'not a page'
            pdf.pages[0].obj['/ExampleKey'] = 'example'
            pdf.Root.OpenAction = pikepdf.Array([pdf.pages[0].obj, pikepdf.Name('/Fit')])
        encryption = pikepdf.Encryption(owner='test', user='open') if locked else False
        pdf.save(out, encryption=encryption)
    return out.getvalue()


def test_only_printable_pages_survive() -> None:
    raw = make_pdf(2, private=True)
    result, count = clean_pdf(raw)
    assert count == 2
    with pikepdf.open(io.BytesIO(result)) as pdf:
        assert '/Author' not in pdf.docinfo and not pdf.attachments
        assert '/OpenAction' not in pdf.Root and '/ExampleKey' not in pdf.pages[0].obj
        assert len(pdf.pages) == 2
        assert list(pdf.pages[1].mediabox) == [0, 0, 612, 792]


@pytest.mark.parametrize(('content', 'code'), [
    (b'not pdf', 422), (b'%PDF-1.7\n%%EOF', 422), (b'%PDF-1.7\nmissing end', 422),
    (make_pdf(locked=True), 422), (make_pdf(0), 413), (make_pdf(501), 413),
])
def test_invalid_pdf(content: bytes, code: int) -> None:
    with pytest.raises(Failure) as exc:
        clean_pdf(content)
    assert exc.value.code == code


def test_process_limits_for_linux_entry_point() -> None:
    limits = SimpleNamespace(RLIMIT_AS=1, RLIMIT_CPU=2, RLIMIT_CORE=3, setrlimit=Mock())
    source = SimpleNamespace(buffer=io.BytesIO(make_pdf(private=True)))
    target = SimpleNamespace(buffer=io.BytesIO())
    # Windows 回归时仅验证 Linux 子进程会设置资源上限，不改动测试宿主。
    module = sys.modules.pop('server.library_pdf')
    try:
        with patch.dict(sys.modules, resource=limits), patch('os.name', 'posix'), \
                patch('sys.stdin', source), patch('sys.stdout', target), pytest.raises(SystemExit) as exc:
            runpy.run_module('server.library_pdf', run_name='__main__')
    finally:
        sys.modules['server.library_pdf'] = module
    assert exc.value.code == 0
    assert limits.setrlimit.call_count == 3
    assert target.buffer.getvalue().startswith(b'\x00\x01%PDF-')


def test_pdf_size_and_geometry() -> None:
    with pytest.raises(Failure) as exc:
        clean_pdf(bytes(MAX_FILE + 1))
    assert exc.value.code == 413
    with pikepdf.new() as pdf:
        pdf.add_blank_page().obj['/UserUnit'] = 99
        data = io.BytesIO()
        pdf.save(data)
        with pytest.raises(Failure) as exc:
            rebuild(data.getvalue())
        assert exc.value.code == 422
    raw = make_pdf(500)
    assert rebuild(raw)[1] == 500


@pytest.mark.parametrize('failure', [OSError(), subprocess.TimeoutExpired('test', 25)])
def test_processor_unavailable(failure: Exception) -> None:
    with patch('server.library_pdf.subprocess.run', side_effect=failure), pytest.raises(Failure) as exc:
        clean_pdf(make_pdf())
    assert exc.value.code == 503


@pytest.mark.parametrize(('content', 'code'), [
    (make_pdf(), 0), (make_pdf(0), 2), (b'bad file', 1)
])
def test_processor_protocol(content: bytes, code: int) -> None:
    source = SimpleNamespace(buffer=io.BytesIO(content))
    target = SimpleNamespace(buffer=io.BytesIO())
    with patch('server.library_pdf.sys.stdin', source), patch('server.library_pdf.sys.stdout', target), \
            patch('server.library_pdf.os', SimpleNamespace(name='nt')):
        assert process() == code
    if not code:
        assert target.buffer.getvalue().startswith(b'\x00\x01%PDF-')
