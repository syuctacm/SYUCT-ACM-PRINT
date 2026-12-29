"""End-to-end HTTP checks against an isolated signer's temporary public key."""
import hashlib
from pathlib import Path
from typing import Iterator
from unittest.mock import patch

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi.testclient import TestClient

from printer.workflow import decode
from server import channel, updates
from server.app import create
from server.channel import CURRENT, MANIFEST, PRODUCT, Release
from server.config import Config, Failure
from server.database import connect
from test_station import BASE, Lab, LabProvider, browser, packet, page

EXE = b'Windows fixture content'
VERSION = {'version': CURRENT}
ADMIN = {'uid': 387, **VERSION}
DEVICE = '/api/device/'
MANAGE = '/api/admin/clients/1/'
REDEEM = '/api/install-client'
HEADERS = {'Origin': Config.origin, 'X-Print': '1'}
NEW = BASE | {'ip': '10.20.11.15'}
CHANGE = {'previous': BASE, 'binding': NEW, 'label': '新位置'}


def signed(folder: Path, key: Ed25519PrivateKey, version: str = CURRENT) -> bytes:
    record = Release(version, len(EXE), hashlib.sha256(EXE).hexdigest())
    raw = record.signed(key.sign(record.canonical()))
    (folder / MANIFEST).write_bytes(raw)
    (folder / PRODUCT).write_bytes(EXE)
    return raw


@pytest.fixture
def fleet_lab(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Lab]:
    cfg = Config(tmp_path / 'data', tmp_path / 'public')
    cfg.public.mkdir()
    key = Ed25519PrivateKey.generate()
    monkeypatch.setattr(channel, 'PUBLIC_KEY', key.public_key().public_bytes_raw())
    signed(cfg.public, key)
    app = create(cfg, LabProvider())
    with TestClient(app, base_url=cfg.origin) as printer:
        owner, member = browser(app, cfg, cfg.owner), browser(app, cfg, 12)
        try:
            yield Lab(cfg, app, owner, member, printer)
        finally:
            member.close()
            owner.close()


def report(lab: Lab, auth: dict, stage: str = 'idle', version: str = '1.0.1') -> httpx.Response:
    entry = dict(binding=BASE, status='ready', version=version, updateStage=stage)
    return lab.printer.post(DEVICE+'poll', headers=auth, json=entry)


def test_legacy_and_installation_link(fleet_lab: Lab) -> None:
    lab = fleet_lab
    auth = lab.active()
    entry = lab.state(lab.owner)['clients'][0]
    assert entry['trusted'] and entry['selected'] and entry['connected'] and not entry['version']
    assert lab.owner.post(MANAGE+'dispatch', json=ADMIN).status_code == 409
    assert lab.member.post(MANAGE+'install-link', json=ADMIN).status_code == 403
    assert lab.owner.post(MANAGE+'install-link', json=ADMIN | {'uid': 12}).status_code == 403
    assert lab.owner.get('/api/admin/client').content == EXE
    issued = lab.owner.post(MANAGE+'install-link', json=ADMIN).json()
    assert issued['token'] not in str(lab.state(lab.owner))
    assert lab.printer.post(REDEEM, json=VERSION | {'token':issued['token']}).status_code == 403
    args = {'token': issued['token'], **VERSION}
    assert lab.printer.post(REDEEM, headers=HEADERS, json=args | {'version':'0.1.0'}).status_code == 409
    response = lab.printer.post(REDEEM, headers=HEADERS, json=args)
    assert response.content == EXE and response.headers['cache-control'] == 'no-store'
    assert lab.printer.post(REDEEM, headers=HEADERS, json=args).status_code == 404
    assert lab.poll({'Authorization':'Bearer '+issued['token']}).status_code == 401
    assert report(lab, auth, version=CURRENT).status_code == 204
    assert len(lab.state(lab.owner)['clients']) == 1


def test_revoke_and_reissue(fleet_lab: Lab) -> None:
    lab = fleet_lab
    auth = lab.active()
    for op in ('revoke-link', 'remove'):
        first = lab.owner.post(MANAGE+'install-link', json=ADMIN).json()['token']
        second = lab.owner.post(MANAGE+'install-link', json=ADMIN).json()['token']
        assert lab.owner.post(MANAGE+op, json=ADMIN).status_code == 200
        for token in (first, second):
            assert lab.printer.post(REDEEM, headers=HEADERS, json=dict(token=token, **VERSION)).status_code == 404
    assert lab.poll(auth).status_code == 401
    assert lab.printer.post(DEVICE+'reconnect', headers=auth, json=CHANGE).status_code == 401


def test_dispatch_with_job(fleet_lab: Lab, page: bytes) -> None:
    lab = fleet_lab
    auth = lab.active()
    begin = DEVICE+'update/begin'
    assert report(lab, auth).status_code == 204
    assert lab.printer.post(begin, json=VERSION).status_code == 401
    assert lab.printer.post(begin, headers=auth, json=VERSION).status_code == 409
    assert lab.owner.post(MANAGE+'dispatch', json=ADMIN).json()['clients'][0]['target'] == CURRENT
    assert report(lab, auth).headers['X-Print-Update'] == CURRENT
    for op, expected in [('manifest', (lab.cfg.public/MANIFEST).read_bytes()), ('package', EXE)]:
        res = lab.printer.post(DEVICE+'update/'+op, json=VERSION, headers=auth)
        assert res.status_code == 200 and res.content == expected
    assert lab.upload(packet(page, version=lab.state()['deviceVersion'])).is_success
    assert lab.printer.post(begin, headers=auth, json=VERSION).status_code == 409
    assert lab.printer.post(DEVICE+'reconnect', headers=auth, json=CHANGE).status_code == 409
    task = decode(report(lab, auth, 'downloading').content, BASE['queue'])
    assert lab.printer.post(begin, headers=auth, json=VERSION).status_code == 409
    assert lab.receipt(auth, task.ticket).is_success
    assert report(lab, auth, 'ready').status_code == 204
    assert lab.printer.post(begin, headers=auth, json=VERSION).status_code == 204
    assert not lab.state()['online']
    assert lab.upload(packet(page, version=lab.state()['deviceVersion'])).status_code == 409
    assert 'X-Print-Update' not in report(lab, auth, version=CURRENT).headers
    assert lab.state()['online'] and lab.state(lab.owner)['clients'][0]['updateState'] == 'current'
    assert lab.owner.post(MANAGE+'dispatch', json=ADMIN).status_code == 409


def test_cancel_and_wrong_target(fleet_lab: Lab) -> None:
    lab = fleet_lab
    auth = lab.active()
    assert report(lab, auth).is_success
    assert lab.owner.post(MANAGE+'dispatch', json=ADMIN).is_success
    assert lab.printer.post(DEVICE+'update/other', headers=auth, json=VERSION).status_code == 404
    assert lab.owner.post(MANAGE+'other', json=ADMIN).status_code == 404
    other, code = lab.register(NEW)
    lab.approve(code)
    assert lab.printer.post(DEVICE+'update/package', headers=other, json=VERSION).status_code == 409
    assert lab.owner.post(MANAGE+'cancel-update', json=ADMIN).is_success
    assert 'X-Print-Update' not in report(lab, auth, 'ready').headers
    assert lab.printer.post(DEVICE+'update/begin', headers=auth, json=VERSION).status_code == 409
    assert lab.printer.post(DEVICE+'reconnect', headers=auth, json=CHANGE).status_code == 409
    assert lab.state(lab.owner)['clients'][0]['binding'] == NEW


def test_reconnect_same_identity(fleet_lab: Lab) -> None:
    lab = fleet_lab
    auth = lab.active()
    route = DEVICE+'reconnect'
    assert lab.printer.post(route, json=CHANGE).status_code == 401
    for wrong in [CHANGE | {'label':'<b>'}, CHANGE | {'binding': NEW | {'ip':'127.0.0.1'}}]:
        assert lab.printer.post(route, json=wrong, headers=auth).status_code == 422
    assert lab.printer.post(route, json=CHANGE | {'previous':NEW}, headers=auth).status_code == 409
    before = lab.state()['deviceVersion']
    for _ in range(2):
        assert lab.printer.post(route, json=CHANGE, headers=auth).is_success
    assert lab.state()['deviceVersion'] == before + 1
    assert not lab.state()['online']
    assert lab.poll(auth).status_code == 409
    assert lab.poll(auth, NEW).headers['X-Print-Active'] == '1'
    assert lab.state()['online']
    assert lab.printer.post(route, json=CHANGE | {'previous': NEW, 'label':'改名'}, headers=auth).is_success
    assert lab.state()['deviceVersion'] == before + 1
    rows = lab.state(lab.owner)['clients']
    assert len(rows) == 1 and rows[0]['label'] == '改名' and rows[0]['id'] == 1
    with connect(lab.cfg) as db:
        assert db.execute('SELECT COUNT(*) FROM invitations').fetchone()[0] == 0


def test_release_immutable(fleet_lab: Lab) -> None:
    lab = fleet_lab
    lab.active()
    (lab.cfg.public/PRODUCT).write_bytes(b'changed')
    assert lab.owner.get('/api/admin/client').status_code == 503
    assert lab.owner.post(MANAGE+'install-link', json=ADMIN).status_code == 503
    assert lab.state()['online']


def test_release_unreadable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    key = Ed25519PrivateKey.generate()
    monkeypatch.setattr(channel, 'PUBLIC_KEY', key.public_key().public_bytes_raw())
    signed(tmp_path, key, '0.9.0')
    assert not updates.Bundle(tmp_path).version
    signed(tmp_path, key)
    bundle = updates.Bundle(tmp_path)
    with patch.object(updates, 'stamp_of', side_effect=OSError()), pytest.raises(Failure) as failure:
        bundle.download()
    assert failure.value.code == 503
    signed(tmp_path, Ed25519PrivateKey.generate())
    assert not updates.Bundle(tmp_path).version


def test_admin_moved_first(fleet_lab: Lab) -> None:
    lab = fleet_lab
    auth = lab.active()
    route = '/api/admin/printer'
    assert lab.owner.put(route, json=BASE).json()['online']
    blank = lab.owner.put(route, json=NEW).json()
    assert not blank['online'] and not blank['clients'][0]['selected']
    assert lab.printer.post(DEVICE+'reconnect', headers=auth, json=CHANGE).is_success
    assert lab.poll(auth, NEW).headers['X-Print-Active'] == '0'
    assert lab.owner.post(MANAGE+'select').json()['online']
    assert lab.poll(auth, NEW).headers['X-Print-Active'] == '1'
    assert not lab.owner.put(route, json=BASE).json()['online']
    assert lab.owner.put(route, json=NEW).json()['online']


@pytest.mark.parametrize('field,invalid', [('size', False), ('size', channel.MAX_SIZE+1),
                                          ('sha256', 'non-digest'), ('version', '1.00.1')])
def test_malformed_release(field: str, invalid: object) -> None:
    values = dict(version=CURRENT, size=5, sha256='0'*64)
    with pytest.raises(ValueError):
        Release(**(values | {field: invalid}))


def test_signature_and_length(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    key = Ed25519PrivateKey.generate()
    monkeypatch.setattr(channel, 'PUBLIC_KEY', key.public_key().public_bytes_raw())
    raw = signed(tmp_path, key)
    for bad in (raw + b' ', b'x'*2049, raw.replace(b'windows-x64', b'something'), b'{}', b'[]'):
        with pytest.raises(ValueError):
            Release.read(bad)
    path = tmp_path/PRODUCT
    record = Release.read(raw)
    for data in (b'', b'X' * len(EXE)):
        path.write_bytes(data)
        with pytest.raises(ValueError):
            record.verify_file(path)
