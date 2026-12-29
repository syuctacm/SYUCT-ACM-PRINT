"""No network, installed client, printer or user profile is used by these tests."""
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from threading import Barrier
from typing import Iterator
from unittest.mock import Mock

import pytest

from server import device, fleet
from server.config import Config, Failure
from server.database import Actor, DB, connect, digest, init
from server.models import Binding

ADMIN = Actor(22, 'admin-test', 'admin')
OWNER = Actor(387, 'owner-test', 'owner')
MEMBER = Actor(12, 'member-test', 'user')
BASE = Binding(ip='10.0.0.2', queue='测试队列', port='443')
SECRET = 'test-only-' * 5
FP = digest(SECRET)
OTHER = digest(SECRET + '2')
CLOCK = 1_850_000_000_000
OLD, NEW = '1.9.11', '1.10.0'


def register(db: DB, key: str) -> None:
    entry = device.Start(label='一楼测试打印机', binding=BASE, key=key)
    result = device.start(db, entry)
    device.approve(db, ADMIN, device.Code(code=result['code']))


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Mock:
    timer = Mock(return_value=CLOCK)
    monkeypatch.setattr(fleet, 'now', timer)
    monkeypatch.setattr(device, 'now', timer)
    return timer


@pytest.fixture
def cfg(tmp_path: Path, clock: Mock) -> Config:
    site = Config(tmp_path / 'data', tmp_path / 'client')
    init(site)
    with connect(site, True) as db:
        register(db, SECRET)
    return site


@pytest.fixture
def db(cfg: Config) -> Iterator[DB]:
    with connect(cfg, True) as conn:
        yield conn


@contextmanager
def rejects(code: int) -> Iterator[None]:
    with pytest.raises(Failure) as exc:
        yield
    assert exc.value.code == code


def state(db: DB, key: int = 1) -> dict:
    return next(item for item in fleet.listing(db, FP) if item['id'] == key)


def heartbeat(db: DB, version: str, stage: str = 'idle', fp: str = FP, latest: str = NEW) -> str:
    device.heartbeat(db, fp, device.Heartbeat(binding=BASE, status='ready'))
    return fleet.report(db, fp, version, stage, latest)


def queue(db: DB) -> None:
    assert heartbeat(db, OLD) == ''
    fleet.dispatch(db, ADMIN, 1, NEW)
    assert heartbeat(db, OLD, 'ready') == NEW


def job(db: DB, status: str) -> None:
    db.execute("INSERT INTO people VALUES(12,'user-test',0)")
    db.execute("""INSERT INTO jobs(uid,owner,name,pages,faces,sheets,settings,destination,
               device_version,request_id,created,updated,state,manual)
               VALUES(12,'user-test','test.pdf',1,1,1,'{}','{}',1,'req',0,0,?,0)""", (status,))


def test_preserve_previous_client_and_pending_versions(tmp_path: Path, clock: Mock) -> None:
    cfg = Config(tmp_path, tmp_path / 'bin')
    previous = Path(fleet.__file__).with_name('schema.sql').read_text(encoding='utf8').partition(
        'CREATE TABLE IF NOT EXISTS fleet (')[0]
    conn = sqlite3.connect(tmp_path / 'station.db')
    try:
        conn.executescript(previous)
        conn.execute('INSERT INTO printer(id,binding,device) VALUES(1,?,?)', (BASE.model_dump_json(), FP))
        conn.execute('INSERT INTO clients(fingerprint,label,binding,added) VALUES(?,?,?,?)',
                     (FP, '原设备', BASE.model_dump_json(), CLOCK))
        conn.commit()
    finally:
        conn.close()
    init(cfg)
    with connect(cfg, True) as db:
        assert device.identify_client(db, 'Bearer ' + SECRET) == FP
        assert heartbeat(db, '') == ''
        details = state(db)
        assert details['trusted'] and details['selected'] and details['connected'] and details['online']
        assert details['version'] == details['target'] == '' and details['updateState'] == 'idle'
        assert details['label'] == '原设备' and details['added'] == CLOCK
        with rejects(409):
            fleet.dispatch(db, OWNER, 1, NEW)
        queue(db)
    init(cfg)
    with connect(cfg) as db:
        assert state(db)['updateState'] == 'ready'
        assert not db.execute('PRAGMA foreign_key_check').fetchall()


def test_one_query_and_visibility(db: DB, clock: Mock) -> None:
    register(db, SECRET + '2')
    device.heartbeat(db, FP, device.Heartbeat(binding=BASE, status='error'))
    secret = fleet.issue(db, OWNER, 1)['token']
    statements = []
    db.set_trace_callback(statements.append)
    items = fleet.listing(db, OTHER)
    db.set_trace_callback(None)
    assert len(statements) == 1
    assert [item['id'] for item in items] == [2, 1]
    assert items[0]['selected'] and not items[0]['connected']
    assert items[1]['connected'] and not items[1]['online']
    assert items[1]['status'] == '打印机异常' and items[1]['lastSeen'] == CLOCK
    assert items[1]['linkExpires'] == CLOCK + 900_000
    assert items[1]['binding'] == BASE.model_dump()
    assert all(value not in json.dumps(items) for value in (secret, digest(secret), FP, OTHER))
    device.heartbeat(db, FP, device.Heartbeat(binding=BASE, status='stopped'))
    assert not state(db)['connected']
    heartbeat(db, OLD)
    clock.return_value = CLOCK + 34_999
    assert state(db)['online']
    clock.return_value += 1
    assert not state(db)['connected'] and state(db)['status'] == '设备离线'
    assert all(not item['selected'] for item in fleet.listing(db, None))


@pytest.mark.parametrize('who,idx,code', [(MEMBER, 1, 403), (ADMIN, -1, 404), (OWNER, 2**63, 404), (ADMIN, 2, 404)])
def test_authority_and_ids(db: DB, who: Actor, idx: int, code: int) -> None:
    for action in (fleet.issue, fleet.revoke_link):
        with rejects(code):
            action(db, who, idx)
    with rejects(code):
        fleet.dispatch(db, who, idx, NEW)
    with rejects(code):
        fleet.dispatch(db, who, idx, NEW, cancel=True)
    assert state(db)['linkExpires'] == 0 and state(db)['target'] == ''


def test_one_time_links_expiry_rotation_revoke_and_audit(db: DB, clock: Mock) -> None:
    first = fleet.issue(db, OWNER, 1)
    second = fleet.issue(db, ADMIN, 1)
    token = second['token']
    assert token != first['token'] and len(token) == 43
    assert second['expires'] == CLOCK + 15 * 60 * 1000
    rows = db.execute('SELECT * FROM fleet_links').fetchall()
    assert len(rows) == 1 and rows[0]['digest'] == digest(token) and token not in repr(dict(rows[0]))
    for wrong in (first['token'], '!', token + '!', token[:-1]):
        with rejects(404):
            fleet.consume(db, wrong)
    assert device.identify_client(db, 'Bearer ' + SECRET) == FP
    with rejects(401):
        device.identify_client(db, 'Bearer ' + token)
    fleet.consume(db, token)
    with rejects(404):
        fleet.consume(db, token)
    next_token = fleet.issue(db, OWNER, 1)['token']
    fleet.revoke_link(db, ADMIN, 1)
    with rejects(404):
        fleet.consume(db, next_token)
    last = fleet.issue(db, OWNER, 1)
    clock.return_value = last['expires']
    assert state(db)['linkExpires'] == 0
    with rejects(404):
        fleet.consume(db, last['token'])
    audits = [dict(row) for row in db.execute('SELECT * FROM log')]
    assert sum(r['action'] == 'client_link_consume' for r in audits) == 1
    assert token not in repr(audits) and digest(token) not in repr(audits)


def test_only_one_concurrent_redemption(cfg: Config) -> None:
    with connect(cfg, True) as db:
        token = fleet.issue(db, OWNER, 1)['token']
    sync = Barrier(2)

    def attempt() -> int:
        sync.wait(5)
        try:
            with connect(cfg, True) as db:
                fleet.consume(db, token)
            return 200
        except Failure as exc:
            return exc.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = [pool.submit(attempt) for _ in range(2)]
        assert sorted(a.result(timeout=12) for a in attempts) == [200, 404]


def test_removal_revokes_update_link_and_device(db: DB) -> None:
    queue(db)
    token = fleet.issue(db, ADMIN, 1)['token']
    device.manage(db, OWNER, 1, 'remove')
    assert db.execute('SELECT 1 FROM fleet').fetchone() is None
    assert db.execute('SELECT 1 FROM fleet_links').fetchone() is None
    assert fleet.listing(db, None) == []
    with rejects(404):
        fleet.consume(db, token)
    with rejects(401):
        device.identify_client(db, 'Bearer ' + SECRET)
    with rejects(401):
        fleet.report(db, FP, OLD, 'idle', NEW)
    with rejects(409):
        fleet.require_target(db, FP, NEW)


@pytest.mark.parametrize('version', ['1', '1.2', '1.2.3.4', '1.02.3', '10000.0.0', '-1.0.0', '１.０.０', '1.0.0\n'])
def test_strict_versions_and_stage(db: DB, version: str) -> None:
    with rejects(422):
        fleet.report(db, FP, version, 'idle', NEW)
    with rejects(422):
        fleet.report(db, FP, OLD, 'idle', version)
    with rejects(422):
        fleet.report(db, FP, OLD, 'installing', NEW)
    assert heartbeat(db, '0.0.0', latest='9999.9999.9999') == ''
    with rejects(422):
        fleet.dispatch(db, ADMIN, 1, version)


def test_offline_queue_progress_failure_and_retry(db: DB, clock: Mock) -> None:
    heartbeat(db, OLD)
    clock.return_value += 90_000
    assert not state(db)['connected']
    fleet.dispatch(db, OWNER, 1, NEW)
    assert state(db)['updateState'] == 'queued' and state(db)['target'] == NEW
    assert heartbeat(db, OLD, 'downloading') == NEW
    fleet.dispatch(db, OWNER, 1, NEW)
    assert state(db)['updateState'] == 'downloading'
    fleet.require_target(db, FP, NEW)
    with rejects(409):
        fleet.require_target(db, FP, '2.0.0')
    with rejects(409):
        fleet.require_target(db, OTHER, NEW)
    assert heartbeat(db, OLD, 'failed') == ''
    assert heartbeat(db, OLD) == ''
    assert state(db)['updateState'] == 'failed'
    with rejects(409):
        fleet.begin(db, FP, NEW)
    fleet.dispatch(db, ADMIN, 1, NEW)
    assert heartbeat(db, OLD) == NEW
    fleet.dispatch(db, ADMIN, 1, NEW, cancel=True)
    assert heartbeat(db, OLD, 'ready') == ''
    assert state(db)['target'] == ''
    with rejects(409):
        fleet.dispatch(db, ADMIN, 1, NEW, cancel=True)
    assert [row[0] for row in db.execute("SELECT action FROM log WHERE action LIKE 'update_%'")] == [
        'update_queue', 'update_failed', 'update_queue', 'update_cancel']


@pytest.mark.parametrize('stage', ['idle', 'downloading', 'ready', 'failed'])
def test_late_progress_cannot_reactivate_canceled_work(db: DB, stage: str) -> None:
    queue(db)
    fleet.dispatch(db, ADMIN, 1, NEW, cancel=True)
    assert heartbeat(db, OLD, stage) == ''
    assert state(db)['target'] == '' and state(db)['updateState'] == 'idle'
    with rejects(409):
        fleet.require_target(db, FP, NEW)
    with rejects(409):
        fleet.begin(db, FP, NEW)


def test_legacy_heartbeat_cannot_request_an_update(db: DB) -> None:
    queue(db)
    assert heartbeat(db, '', 'ready') == ''
    assert state(db)['trusted'] and state(db)['version'] == state(db)['target'] == ''
    with rejects(409):
        fleet.require_target(db, FP, NEW)
    with rejects(409):
        fleet.dispatch(db, ADMIN, 1, NEW)
    assert heartbeat(db, OLD) == ''
    assert state(db)['updateState'] == 'idle'


def test_no_implicit_retarget_or_downgrade(db: DB) -> None:
    queue(db)
    assert heartbeat(db, OLD, latest='') == ''
    assert heartbeat(db, OLD, latest='2.0.0') == ''
    assert state(db)['target'] == ''
    with rejects(409):
        fleet.begin(db, FP, NEW)
    assert heartbeat(db, NEW) == ''
    assert state(db)['updateState'] == 'current'
    for value in (OLD, NEW, ''):
        with rejects(409):
            fleet.dispatch(db, OWNER, 1, value)
    assert heartbeat(db, '1.10.1') == ''
    assert state(db)['target'] == ''
    queue(db)
    assert heartbeat(db, NEW, latest='2.0.0') == ''
    assert state(db)['target'] == ''
    assert heartbeat(db, '', latest='') == '' and state(db)['version'] == ''


@pytest.mark.parametrize('status', ['waiting', 'printing', 'turn', 'uncertain'])
def test_active_queue_cannot_install(db: DB, status: str) -> None:
    queue(db)
    job(db, status)
    with rejects(409):
        fleet.begin(db, FP, NEW)
    assert state(db)['updateState'] == 'ready'
    assert db.execute('SELECT healthy FROM printer').fetchone()[0] == 1


def test_standby_update_does_not_impact_active_queue(db: DB) -> None:
    queue(db)
    register(db, SECRET + '2')
    heartbeat(db, OLD, fp=OTHER)
    job(db, 'printing')
    fleet.begin(db, FP, NEW)
    row = db.execute('SELECT device,healthy,status FROM printer').fetchone()
    assert tuple(row) == (OTHER, 1, '设备就绪')
    assert not state(db)['online'] and state(db)['status'] == '正在更新'


def test_install_lock_and_success(db: DB, clock: Mock) -> None:
    queue(db)
    fleet.begin(db, FP, NEW)
    assert state(db)['updateState'] == 'installing'
    assert db.execute('SELECT healthy FROM printer').fetchone()[0] == 0
    with rejects(409):
        fleet.begin(db, FP, NEW)
    device.heartbeat(db, FP, device.Heartbeat(binding=BASE, status='stopped'))
    assert fleet.report(db, FP, OLD, 'idle', NEW) == ''
    assert not state(db)['connected'] and state(db)['updateState'] == 'installing'
    assert heartbeat(db, '') == '' and not state(db)['online']
    clock.return_value += 59_999
    assert heartbeat(db, OLD) == '' and not state(db)['online']
    assert db.execute('SELECT healthy FROM printer').fetchone()[0] == 0
    for cancel in (False, True):
        with rejects(409):
            fleet.dispatch(db, OWNER, 1, NEW, cancel)
    assert heartbeat(db, NEW) == ''
    assert state(db)['online'] and state(db)['updateState'] == 'current'
    assert state(db)['target'] == ''
    assert heartbeat(db, NEW) == ''
    assert db.execute("SELECT count(*) FROM log WHERE action='update_complete'").fetchone()[0] == 1


def test_install_lock_timeout_and_retry(db: DB, clock: Mock) -> None:
    queue(db)
    fleet.begin(db, FP, NEW)
    clock.return_value += 60_000
    assert state(db)['updateState'] == 'failed'
    assert heartbeat(db, OLD) == ''
    assert state(db)['online'] and state(db)['updateState'] == 'failed'
    fleet.dispatch(db, OWNER, 1, NEW)
    fleet.begin(db, FP, NEW)
    clock.return_value += 60_000
    fleet.dispatch(db, ADMIN, 1, NEW)
    assert heartbeat(db, OLD) == NEW
    assert heartbeat(db, NEW, latest='') == ''
    assert state(db)['target'] == ''
