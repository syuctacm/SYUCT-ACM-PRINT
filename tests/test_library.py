import json
import sqlite3
from collections.abc import Coroutine, Iterator
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from server import library, library_models, library_store
from server.app import create
from server.config import Config, Failure
from server.database import connect, init
from server.library_pdf import clean_pdf
from server.models import Identity, Login

API = '/api/library'
CATEGORIES = API + '/categories'
HEADERS = {'Content-Type': 'application/octet-stream'}
DOC = dict(title='软件设计', categoryId=1, description='课堂笔记')
MEMBER, READER, OWNER = 12, 23, 387


class FakeProvider:
    async def verify(self, entry: Login) -> Identity:
        return Identity(uid=int(entry.username), name='user-' + entry.username)


def packet(fields: dict, raw: bytes = b'%PDF-source') -> bytes:
    metadata = json.dumps(fields, ensure_ascii=False).encode('utf8')
    return len(metadata).to_bytes(4, 'big') + metadata + raw


def cleaner(raw: bytes) -> tuple[bytes, int]:
    if not raw.startswith(b'%PDF-'):
        raise Failure(422, '文件无效。')
    return b'%PDF-clean-' + raw[5:], 3


@dataclass
class Lab:
    cfg: Config
    owner: TestClient
    member: TestClient
    reader: TestClient
    guest: TestClient

    def submit(self, **fields: object) -> int:
        fields = {**DOC, 'uid': MEMBER, **fields}
        res = self.member.post(API, content=packet(fields), headers=HEADERS)
        assert res.status_code == 200, res.text
        return res.json()['id']

    def revise(self, key: int, version: int, raw: bytes = b'', **fields: object) -> httpx.Response:
        data = packet({**DOC, 'uid': MEMBER, 'version': version, **fields}, raw)
        return self.member.put(f'{API}/{key}', content=data, headers=HEADERS)

    def action(self, key: int, op: str, version: int, **fields: object) -> httpx.Response:
        data = {**(DOC if op in ('publish', 'edit') else {}), 'uid': OWNER, 'version': version, **fields}
        if op in ('publish', 'edit'):
            data.setdefault('categoryName', '计算机组成原理' if data['categoryId'] == 2 else '软件工程')
        return self.owner.post(f'{API}/{key}/{op}', json=data)


@pytest.fixture
def lab(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Lab]:
    monkeypatch.setattr(library, 'clean_pdf', cleaner)
    cfg = Config(tmp_path / 'data', tmp_path / 'public')
    app = create(cfg, FakeProvider())
    with ExitStack() as stack:
        def browser(uid: int = 0) -> TestClient:
            client = TestClient(app, base_url=cfg.origin, headers={'Origin': cfg.origin, 'X-Print': '1'})
            stack.callback(client.close)
            if uid:
                res = client.post('/api/login', json={'username': str(uid), 'password': 'fixture'})
                assert res.status_code == 200
            return client
        yield Lab(cfg, browser(OWNER), browser(MEMBER), browser(READER), browser())


def listing(client: TestClient, **params: object) -> dict:
    res = client.get(API, params=params)
    assert res.status_code == 200, res.text
    assert res.headers['cache-control'] == 'no-store'
    return res.json()


def file(client: TestClient, key: int, version: int) -> httpx.Response:
    return client.get(f'{API}/{key}/file', params={'version': version})


def test_authenticated_only(lab: Lab) -> None:
    for method, path in [
        ('GET', ''), ('GET', '/1/file'), ('POST', ''), ('PUT', '/1'), ('POST', '/1/publish'),
        ('POST', '/categories'), ('DELETE', '/categories/1'), ('PUT', '/categories/1')
    ]:
        assert lab.guest.request(method, API + path).status_code == 401
    assert lab.member.get(API, params={'scope': 'review'}).status_code == 403
    assert lab.member.post(CATEGORIES, json={'uid': MEMBER, 'name': '课件'}).status_code == 403
    assert lab.member.put(CATEGORIES + '/1', json={'uid': MEMBER, 'name': '课件'}).status_code == 403
    assert lab.member.request('DELETE', CATEGORIES + '/1', json={'uid': MEMBER}).status_code == 403


def test_moderation_and_file_visibility(lab: Lab) -> None:
    key = lab.submit()
    public = listing(lab.reader)
    assert public['total'] == public['publishedCount'] == public['pendingCount'] == 0
    assert public['items'] == []
    assert listing(lab.reader, scope='mine')['total'] == 0
    assert listing(lab.reader, status='pending')['total'] == 0
    assert file(lab.reader, key, 1).status_code == 404
    assert file(lab.member, key, 1).content == b'%PDF-clean-source'
    assert file(lab.owner, key, 1).content == b'%PDF-clean-source'
    mine = listing(lab.member, scope='mine')
    assert mine['pendingCount'] == mine['total'] == 1 and mine['items'][0]['mine']
    pending = listing(lab.owner, scope='review')
    item = pending['items'][0]
    assert item['status'] == 'pending' and item['version'] == 1 and item['author'] == 'user-12'
    assert pending['pendingCount'] == 1 and not item['mine'] and item['reason'] == ''
    assert lab.action(key, 'publish', 1, title='指令系统', categoryId=2).json() == {'id': key}
    assert listing(lab.owner, scope='review')['total'] == 0
    published = listing(lab.reader)
    assert published['publishedCount'] == 1 and published['uid'] == READER
    assert {cat['id']:cat['count'] for cat in published['categories'] if cat['id'] in (1,2)} == {1:0,2:1}
    shared = published['items'][0]
    assert shared['category'] == '计算机组成原理' and shared['title'] == '指令系统'
    assert shared['categoryId'] == 2 and shared['description'] == DOC['description']
    assert shared['pages'] == 3 and shared['size'] == len(b'%PDF-clean-source')
    assert shared['updated'] >= shared['created'] > 10**12
    assert not {'author', 'uid', 'reason'} & shared.keys()
    assert shared['mine'] is False and shared['version'] == 2
    assert file(lab.reader, key, 1).status_code == 409
    download = file(lab.reader, key, 2)
    assert download.content == b'%PDF-clean-source'
    assert download.headers['content-type'] == 'application/octet-stream'
    assert download.headers['cache-control'] == 'no-store'
    assert lab.action(key, 'publish', 1).status_code == 409
    assert lab.action(key, 'reject', 2, reason='不合适').status_code == 409
    assert lab.action(key, 'edit', 2, title='指令系统（修订）').status_code == 200
    assert listing(lab.member)['items'][0]['title'] == '指令系统（修订）'


def test_reject_and_resubmit_with_and_without_file(lab: Lab) -> None:
    key = lab.submit()
    assert lab.action(key, 'reject', 1, reason='请调整排版').status_code == 200
    rejected = listing(lab.member, scope='mine', status='rejected')['items'][0]
    assert rejected['reason'] == '请调整排版' and rejected['version'] == 2
    assert lab.action(key, 'publish', 2).status_code == 409
    assert lab.revise(key, 1).status_code == 409
    assert lab.revise(key, 2, title='修订稿').status_code == 200
    assert file(lab.member, key, 3).content == b'%PDF-clean-source'
    assert lab.revise(key, 3, b'%PDF-replaced').json() == {'id': key}
    assert file(lab.member, key, 3).status_code == 409
    assert file(lab.member, key, 4).content == b'%PDF-clean-replaced'
    pending = listing(lab.owner, scope='review')['items'][0]
    assert pending['reason'] == '' and pending['status'] == 'pending' and pending['version'] == 4
    assert lab.action(key, 'publish', 3).status_code == 409
    assert lab.action(key, 'publish', 4).status_code == 200
    assert lab.revise(key, 5).status_code == 409


def test_hide_republish_and_delete(lab: Lab) -> None:
    key = lab.submit()
    assert lab.action(key, 'publish', 1).status_code == 200
    assert lab.action(key, 'delete', 2).status_code == 409
    assert lab.member.post(f'{API}/{key}/delete', json=dict(uid=MEMBER, version=2)).status_code == 409
    assert lab.action(key, 'hide', 2, reason='内容待核实').status_code == 200
    assert listing(lab.reader)['total'] == 0
    assert file(lab.reader, key, 3).status_code == 404
    assert listing(lab.member, scope='mine')['items'][0]['reason'] == '内容待核实'
    assert lab.action(key, 'publish', 3).status_code == 200
    assert listing(lab.owner, scope='review', status='all')['items'][0]['reason'] == ''
    assert lab.action(key, 'hide', 4, reason='作者请求删除').status_code == 200
    assert lab.action(key, 'delete', 5).json() == {'id': key}
    assert file(lab.owner, key, 5).status_code == 404
    with connect(lab.cfg) as db:
        assert db.execute('SELECT COUNT(*) FROM library_files').fetchone()[0] == 0
        actions = [r[0] for r in db.execute("SELECT action FROM log WHERE action LIKE 'library_%' ORDER BY id")]
        assert actions == ['library_submit', 'library_publish', 'library_hide', 'library_publish',
                           'library_hide', 'library_delete']
    second = lab.submit()
    assert second != key
    assert lab.member.post(f'{API}/{second}/delete', json=dict(uid=MEMBER, version=1)).status_code == 200


def test_ownership_and_permissions(lab: Lab) -> None:
    key = lab.submit()
    for op in ('publish', 'edit', 'reject', 'hide', 'delete'):
        assert lab.reader.post(f'{API}/{key}/{op}', json=dict(uid=READER, version=1)).status_code == 403
    for who, uid in ((lab.reader, READER), (lab.owner, OWNER)):
        data = packet(dict(**DOC, uid=uid, version=1))
        assert who.put(f'{API}/{key}', content=data, headers=HEADERS).status_code == 403
    assert lab.action(key, 'publish', 1, uid=READER).status_code == 403
    assert lab.action(key, 'publish', 1, categoryId=456).status_code == 404
    assert lab.action(key, 'unknown', 1).status_code == 404
    assert lab.action(key, 'delete', 3).status_code == 409
    assert lab.member.get(f'{API}/{key}/file').status_code == 422
    assert file(lab.owner, 2**64, 1).status_code == 404
    assert lab.member.post(API, content=packet(dict(**DOC, uid=OWNER)), headers=HEADERS).status_code == 403
    assert lab.owner.post(CATEGORIES, json=dict(uid=READER, name='测试')).status_code == 403


def test_delegated_admin_uses_station_permissions(lab: Lab) -> None:
    key = lab.submit()
    path = f'/api/admin/grants/{READER}'
    assert lab.owner.put(path, json={'enabled': True}).status_code == 200
    assert listing(lab.reader, scope='review')['pendingCount'] == 1
    assert file(lab.reader, key, 1).status_code == 200
    data = dict(**DOC, uid=READER, version=1, categoryName='软件工程')
    assert lab.reader.post(f'{API}/{key}/publish', json=data).status_code == 200
    assert lab.owner.put(path, json={'enabled': False}).status_code == 200
    assert lab.reader.get(API, params={'scope': 'review'}).status_code == 403
    assert lab.reader.post(f'{API}/{key}/hide', json=dict(uid=READER, version=2, reason='过期')).status_code == 403


def test_category_lifecycle_and_migration(lab: Lab) -> None:
    defaults = [cat['name'] for cat in listing(lab.reader)['categories']]
    assert defaults == ['操作系统', '程序设计', '计算机网络', '计算机组成原理', '竞赛训练',
                        '其他', '软件工程', '数据结构与算法', '数据库原理', '数学基础']
    for value in ('   ', 12, '长' * 31, '<script>', '分类\u202e编号'):
        assert lab.owner.post(CATEGORIES, json=dict(uid=OWNER, name=value)).status_code == 422
    res = lab.owner.post(CATEGORIES, json=dict(uid=OWNER, name='  云  计算 '))
    cid = res.json()['id']
    assert lab.owner.post(CATEGORIES, json=dict(uid=OWNER, name='云 计算')).status_code == 409
    original = dict(uid=OWNER, expectedName='软件工程')
    assert lab.owner.put(CATEGORIES + '/1', json=dict(**original, name='云 计算')).status_code == 409
    assert lab.owner.put(CATEGORIES + '/1', json=dict(**original, name='软件测试')).status_code == 200
    key = lab.submit(categoryId=cid)
    cloud = dict(uid=OWNER, expectedName='云 计算')
    assert lab.owner.request('DELETE', f'{CATEGORIES}/{cid}', json=cloud).status_code == 409
    assert lab.action(key, 'publish', 1, categoryName='软件测试').status_code == 200
    active = dict(uid=OWNER, expectedName='软件测试')
    assert lab.owner.request('DELETE', CATEGORIES + '/1', json=active).status_code == 409
    other = dict(uid=OWNER, expectedName='其他')
    assert lab.owner.request('DELETE', CATEGORIES + '/10', json=other).status_code == 200
    assert lab.owner.request('DELETE', CATEGORIES + '/10', json=other).status_code == 404
    init(lab.cfg)
    after = [c['name'] for c in listing(lab.reader)['categories']]
    assert after == [*defaults[:5], '软件测试', *defaults[7:], '云 计算']


def test_stale_category_change_cannot_override_rename(lab: Lab) -> None:
    url = CATEGORIES + '/1'
    original = dict(uid=OWNER, expectedName='软件工程')
    assert lab.owner.post(CATEGORIES, json=dict(**original, name='工程')).status_code == 422
    assert lab.owner.put(url, json=dict(uid=OWNER, name='工程')).status_code == 422
    assert lab.owner.request('DELETE', url, json=dict(uid=OWNER)).status_code == 422
    assert lab.owner.put(url, json=dict(**original, name='软件测试')).status_code == 200
    assert lab.owner.put(url, json=dict(**original, name='课程设计')).status_code == 409
    assert lab.owner.request('DELETE', url, json=original).status_code == 409
    assert next(c['name'] for c in listing(lab.reader)['categories'] if c['id']==1) == '软件测试'
    fresh = dict(uid=OWNER, expectedName='软件测试')
    assert lab.owner.request('DELETE', url, json=fresh).status_code == 200


def test_publication_requires_current_category_name(lab: Lab) -> None:
    key = lab.submit()
    stale = dict(**DOC, uid=OWNER, version=1)
    assert lab.owner.post(f'{API}/{key}/publish', json=stale).status_code == 422
    rename = dict(uid=OWNER, expectedName='软件工程', name='软件测试')
    assert lab.owner.put(CATEGORIES + '/1', json=rename).status_code == 200
    assert lab.action(key, 'publish', 1, categoryName='软件工程').status_code == 409
    assert listing(lab.reader)['total'] == 0
    assert lab.action(key, 'publish', 1, categoryName='软件测试').status_code == 200
    assert lab.owner.post(f'{API}/{key}/edit', json={**stale, 'version': 2}).status_code == 422
    rename = dict(uid=OWNER, expectedName='计算机组成原理', name='计算机体系结构')
    assert lab.owner.put(CATEGORIES + '/2', json=rename).status_code == 200
    assert lab.action(key, 'edit', 2, categoryId=2, categoryName='计算机组成原理').status_code == 409
    item = listing(lab.reader)['items'][0]
    assert item['category'] == '软件测试' and item['version'] == 2
    assert lab.action(key, 'edit', 2, categoryId=2, categoryName='计算机体系结构').status_code == 200
    assert listing(lab.reader)['items'][0]['category'] == '计算机体系结构'


def test_filters_pagination_and_public_scope(lab: Lab) -> None:
    for i in range(13):
        key = lab.submit()
        assert lab.action(key, 'publish', 1, title=f'CPU 结构 {i}', categoryId=2).status_code == 200
    lab.submit(title='请勿发布')
    assert listing(lab.reader, category=1)['total'] == 0
    first = listing(lab.reader, q='cpu', category=2)
    second = listing(lab.reader, page=2, q='组成原理')
    assert first['total'] == second['total'] == 13 and first['pageSize'] == 12
    assert len(first['items']) == 12 and len(second['items']) == 1 and second['page'] == 2
    assert second['items'][0]['id'] not in {item['id'] for item in first['items']}
    assert listing(lab.reader, status='all', q='请勿发布')['total'] == 0
    assert listing(lab.reader, q="' OR 1=1 --")['total'] == 0
    assert listing(lab.reader, q='%')['total'] == 0
    assert listing(lab.member, scope='mine', status='pending')['total'] == 1
    for bad in ({'scope': 'others'}, {'category': -1}, {'page': 0}, {'status': 'bypass'}, {'q': '字' * 121}):
        assert lab.reader.get(API, params=bad).status_code == 422


def test_packet_validation(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    good = dict(**DOC, uid=MEMBER)
    assert lab.member.post(API, json=good).status_code == 415
    for content in (b'', b'\xff\xff\xff\xff', b'\0\0\0\1X', packet(good, b''), packet(good, b'wrong')):
        assert lab.member.post(API, content=content, headers=HEADERS).status_code == 422
    for bad in (dict(title='  '), dict(title='题' * 81), dict(title='<img>'), dict(description='长' * 501),
                dict(uid=True), dict(categoryId=-1), dict(categoryId='1'), dict(status='published')):
        res = lab.member.post(API, content=packet({**good, **bad}), headers=HEADERS)
        assert res.status_code == 422
    assert lab.member.put(API + '/1', content=packet(good), headers=HEADERS).status_code == 422
    assert lab.member.post(API, content=packet({**good, 'categoryId': 99}), headers=HEADERS).status_code == 404
    monkeypatch.setattr(library_models, 'MAX_FILE', 5)
    assert lab.member.post(API, content=packet(good), headers=HEADERS).status_code == 413
    assert listing(lab.member, scope='mine')['total'] == 0


def test_review_input_validation(lab: Lab) -> None:
    key = lab.submit()
    for reason in (' ', 15, '长' * 301, '<img>'):
        assert lab.action(key, 'reject', 1, reason=reason).status_code == 422
    assert lab.action(key, 'reject', 1).status_code == 422
    incomplete = dict(uid=OWNER, version=1, title='测试')
    assert lab.owner.post(f'{API}/{key}/publish', json=incomplete).status_code == 422
    assert lab.action(key, 'publish', 1, title=' ', categoryId=2).status_code == 422
    assert lab.action(key, 'publish', 1, title='  测试  ', description='讲义\r\n摘要').status_code == 200
    item = listing(lab.reader)['items'][0]
    assert item['title'] == '测试' and item['description'] == '讲义\n摘要'


def test_quota_replacement_and_limits(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(library_store, 'MAX_LIBRARY', len(b'%PDF-clean-source'))
    key = lab.submit()
    assert lab.revise(key, 1, b'%PDF-second').status_code == 200
    assert lab.revise(key, 2, b'%PDF-this-is-too-big').status_code == 507
    assert file(lab.member, key, 2).content == b'%PDF-clean-second'
    assert lab.member.post(API, content=packet(dict(**DOC, uid=MEMBER)), headers=HEADERS).status_code == 507
    monkeypatch.setattr(library, 'clean_pdf', lambda _: (b'clean', 501))
    assert lab.revise(key, 2, b'%PDF-pages').status_code == 413
    monkeypatch.setattr(library_store, 'MAX_FILE', 3)
    assert lab.revise(key, 2, b'%PDF-size').status_code == 413
    assert lab.action(key, 'delete', 2).status_code == 200
    with connect(lab.cfg) as db:
        assert db.execute('SELECT COUNT(*) FROM library_files').fetchone()[0] == 0


def test_pending_limit_and_rate_limit(lab: Lab) -> None:
    ids = [lab.submit() for _ in range(10)]
    content = packet(dict(**DOC, uid=MEMBER))
    assert lab.member.post(API, content=content, headers=HEADERS).status_code == 409
    assert lab.revise(ids[0], 1).status_code == 200
    assert lab.action(ids[1], 'reject', 1, reason='请补充说明').status_code == 200
    lab.submit()
    assert lab.revise(ids[1], 2).status_code == 409
    for _ in range(6):
        assert lab.member.post(API, content=content, headers=HEADERS).status_code == 409
    assert lab.member.post(API, content=content, headers=HEADERS).status_code == 429
    other = packet(dict(**DOC, uid=READER))
    assert lab.reader.post(API, content=other, headers=HEADERS).status_code == 200
    assert listing(lab.owner)['pendingCount'] == 11 and listing(lab.member)['pendingCount'] == 10


def test_concurrent_review_preserves_reviewed_copy(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    key = lab.submit()

    def during_conversion(raw: bytes) -> tuple[bytes, int]:
        assert lab.action(key, 'publish', 1).status_code == 200
        return cleaner(raw)

    monkeypatch.setattr(library, 'clean_pdf', during_conversion)
    assert lab.revise(key, 1, b'%PDF-override').status_code == 409
    assert file(lab.reader, key, 2).content == b'%PDF-clean-source'
    assert file(lab.reader, key, 3).status_code == 409


def test_upload_timeout_recovers(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    async def expired(pending: Coroutine, timeout: int) -> bytes:
        assert timeout == 90
        pending.close()
        raise TimeoutError

    with monkeypatch.context() as temp:
        temp.setattr(library, 'asyncio', SimpleNamespace(wait_for=expired))
        data = packet(dict(**DOC, uid=MEMBER))
        assert lab.member.post(API, content=data, headers=HEADERS).status_code == 408
    assert lab.submit() == 1


def test_real_calibration_pdf_round_trip(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(library, 'clean_pdf', clean_pdf)
    src = Path(__file__).resolve().parents[1] / 'src' / 'calibration.pdf'
    data = packet(dict(**DOC, uid=MEMBER), src.read_bytes())
    upload = lab.member.post(API, content=data, headers=HEADERS)
    assert upload.status_code == 200, upload.text
    key = upload.json()['id']
    reviewed = file(lab.owner, key, 1).content
    assert reviewed.startswith(b'%PDF-') and reviewed.rstrip().endswith(b'%%EOF')
    assert lab.action(key, 'publish', 1).status_code == 200
    assert file(lab.reader, key, 2).content == reviewed
    item = listing(lab.reader)['items'][0]
    assert item['pages'] > 0 and item['size'] == len(reviewed)


def test_station_migration_preserves_existing_records(tmp_path: Path) -> None:
    cfg = Config(tmp_path, tmp_path / 'public')
    schema = Path(library.__file__).with_name('schema.sql').read_text(encoding='utf8')
    previous = schema.partition('BEGIN IMMEDIATE;')[0]
    db = sqlite3.connect(cfg.data / 'station.db')
    try:
        db.executescript(previous)
        db.execute("INSERT INTO people VALUES(12,'user-12',98765)")
        db.execute("INSERT INTO grants VALUES(12,200,387)")
        db.execute("INSERT INTO printer(id,binding,version) VALUES(1,'{}',123)")
        db.execute("""INSERT INTO jobs(uid,owner,name,pages,faces,sheets,settings,destination,
                   device_version,request_id,created,updated,state,manual) VALUES
                   (12,'user-12','example.pdf',1,1,1,'{}','{}',123,'req',100,101,'waiting',0)""")
        db.execute("INSERT INTO frames(job,idx,content) VALUES(1,0,?)", (b'page',))
        db.commit()
    finally:
        db.close()
    init(cfg)
    init(cfg)
    with connect(cfg) as db:
        assert db.execute('SELECT COUNT(*) FROM library_categories').fetchone()[0] == 10
        assert db.execute('SELECT name FROM people WHERE uid=12').fetchone()[0] == 'user-12'
        assert db.execute('SELECT issuer FROM grants WHERE uid=12').fetchone()[0] == 387
        assert db.execute('SELECT version FROM printer WHERE id=1').fetchone()[0] == 123
        assert db.execute('SELECT state FROM jobs WHERE id=1').fetchone()[0] == 'waiting'
        assert db.execute('SELECT content FROM frames WHERE job=1').fetchone()[0] == b'page'
        assert not db.execute('PRAGMA foreign_key_check').fetchall()


def test_alphabetic_sort_for_all_pickers(lab: Lab) -> None:
    for value in ('Python 11', 'Python 2', 'AI 导论', '编译原理'):
        assert lab.owner.post(CATEGORIES, json=dict(uid=OWNER, name=value)).is_success
    order = ['AI 导论', '编译原理', '操作系统', '程序设计', '计算机网络', '计算机组成原理',
             '竞赛训练', 'Python 2', 'Python 11', '其他', '软件工程', '数据结构与算法', '数据库原理', '数学基础']
    for client, scope in ((lab.owner,'review'), (lab.member,'mine'), (lab.reader,'published')):
        courses = listing(client, scope=scope)['categories']
        assert [c['name'] for c in courses] == order
        assert next(c['id'] for c in courses if c['name']=='软件工程') == 1
