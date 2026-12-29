"""Synthetic records only. Browser roles and PDF cleaning come from the existing test lab."""
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
from fastapi.testclient import TestClient

from server import library_store
from server.database import connect, init
from test_library import API, CATEGORIES, DOC, HEADERS, MEMBER, OWNER, READER, Lab, file, lab, listing, packet

PROPOSED = dict(title='运算器新讲义', description='仅审核员与作者能看到的简介', categoryId=2, categoryName='计算机组成原理')


def published(station: Lab) -> int:
    key = station.submit()
    assert station.action(key, 'publish', 1).is_success
    return key


def propose(station: Lab, key: int, **changes: object) -> httpx.Response:
    payload = {**PROPOSED, 'uid': MEMBER, 'version': 2, **changes}
    return station.member.post(f'{API}/{key}/suggest', json=payload)


def review(station: Lab, key: int, op: str, proposal_id: int, **changes: object) -> httpx.Response:
    data = PROPOSED if op == 'accept' else {'reason': '退回改动，原资料继续发布'}
    payload = {**data, 'uid': OWNER, 'version': 2, 'proposalId': proposal_id, **changes}
    return station.owner.post(f'{API}/{key}/{op}', json=payload)


def first(client: TestClient, scope: str = 'mine', status: str = 'all') -> dict:
    return listing(client, scope=scope, status=status)['items'][0]


def test_public_version_stays_visible_and_private_changes_are_not_searchable(lab: Lab) -> None:
    key = published(lab)
    before = listing(lab.reader)
    assert propose(lab, key).json() == {'id': key}
    mine = first(lab.member, status='pending')
    draft = mine['proposal']
    assert draft['status'] == 'pending' and draft['id'] > 0 and not draft['reason']
    assert draft['title'] == PROPOSED['title'] and draft['description'] == PROPOSED['description']
    assert draft['categoryId'] == 2 and draft['category'] == PROPOSED['categoryName']
    assert mine['status'] == 'published' and mine['version'] == 2 and mine['title'] == DOC['title']
    assert listing(lab.reader) == before
    assert first(lab.owner, 'review', 'pending')['proposal'] == draft
    assert listing(lab.owner, scope='review')['total'] == 1
    assert lab.owner.get('/api/state').json()['libraryPending'] == 1
    assert 'libraryPending' not in lab.member.get('/api/state').json()
    assert file(lab.reader, key, 2).content == b'%PDF-clean-source'
    for filters in ({'q': '新讲义'}, {'q': '作者能看到'}, {'category': 2}, {'q': '组成原理'}):
        for client in (lab.reader, lab.member, lab.owner):
            assert listing(client, **filters)['total'] == 0
        assert listing(lab.member, scope='mine', **filters)['total'] == 1
        assert listing(lab.owner, scope='review', **filters)['total'] == 1
        assert listing(lab.reader, scope='mine', **filters)['total'] == 0
    assert listing(lab.owner, scope='review', q='软件设计', category=1)['total'] == 1
    assert listing(lab.owner, scope='review', q='不相关')['total'] == 0
    assert listing(lab.owner, scope='review', category=3)['total'] == 0


def test_decline_revise_accept_and_audit(lab: Lab) -> None:
    key = published(lab)
    assert propose(lab, key).is_success
    old = first(lab.member)['proposal']['id']
    assert review(lab, key, 'decline', old).is_success
    rejected = first(lab.member, status='rejected')['proposal']
    assert rejected['status'] == 'rejected' and rejected['reason'].startswith('退回改动')
    assert rejected['id'] != old and rejected['title'] == PROPOSED['title']
    assert file(lab.reader, key, 2).content == b'%PDF-clean-source'
    assert 'proposal' not in first(lab.reader, 'published')
    assert listing(lab.member, scope='mine', status='pending')['total'] == 0
    assert listing(lab.owner, scope='review')['pendingCount'] == 0
    for op in ('accept', 'decline'):
        assert review(lab, key, op, old).status_code == 409
        assert review(lab, key, op, rejected['id']).status_code == 409
    assert propose(lab, key, proposalId=old).status_code == 409
    assert propose(lab, key, proposalId=rejected['id'], title='讲义第二次修改').is_success
    new = first(lab.member)['proposal']
    assert not new['reason'] and new['id'] != rejected['id']
    assert review(lab, key, 'accept', new['id'], title='审核员规范标题').json() == {'id': key}
    published_item = first(lab.reader, 'published')
    assert published_item['title'] == '审核员规范标题' and published_item['categoryId'] == 2
    assert published_item['version'] == 3 and 'proposal' not in first(lab.member)
    assert lab.owner.get('/api/state').json()['libraryPending'] == 0
    assert file(lab.reader, key, 2).status_code == 409
    assert file(lab.reader, key, 3).content == b'%PDF-clean-source'
    with connect(lab.cfg) as db:
        actions = [tuple(r) for r in db.execute("SELECT action,actor FROM log WHERE action LIKE 'library_%' ORDER BY id")]
        assert actions[-4:] == [('library_suggest', MEMBER), ('library_decline', OWNER),
                                ('library_suggest', MEMBER), ('library_accept', OWNER)]


@pytest.mark.parametrize('state', ['pending', 'rejected', 'published', 'hidden'])
def test_admin_edit_retains_current_status_and_file(lab: Lab, state: str) -> None:
    key, version = lab.submit(), 1
    if state in ('published', 'hidden'):
        assert lab.action(key, 'publish', version).is_success
        version += 1
    if state in ('rejected', 'hidden'):
        op = 'reject' if state == 'rejected' else 'hide'
        assert lab.action(key, op, version, reason='保留的意见').is_success
        version += 1
    original = first(lab.member)
    assert lab.action(key, 'edit', version, **PROPOSED).json() == {'id':key}
    changed = first(lab.member)
    assert changed['status'] == original['status'] == state
    for field in ('reason', 'pages', 'size', 'created', 'author'):
        assert changed[field] == original[field]
    assert changed['title'] == PROPOSED['title'] and changed['description'] == PROPOSED['description']
    assert changed['categoryId'] == 2 and changed['version'] == version+1
    assert file(lab.owner, key, version+1).content == b'%PDF-clean-source'
    assert file(lab.reader, key, version+1).status_code == (200 if state=='published' else 404)
    assert lab.action(key, 'edit', version).status_code == 409
    assert listing(lab.owner, scope='review')['pendingCount'] == int(state == 'pending')
    if state != 'published':
        assert lab.revise(key, version+1, title='投稿人补充').is_success
        assert first(lab.member)['status'] == 'pending'


def test_edit_keeps_proposal_but_hide_clears_it(lab: Lab) -> None:
    key = published(lab)
    assert propose(lab, key).is_success
    draft = first(lab.member)['proposal']
    pid = draft['id']
    assert lab.action(key, 'edit', 2).status_code == 409
    assert lab.action(key, 'hide', 2, reason='陈旧页面').status_code == 409
    assert lab.action(key, 'edit', 2, title='管理员立即更正', proposalId=pid).is_success
    assert first(lab.reader, 'published')['title'] == '管理员立即更正'
    assert first(lab.member)['proposal'] == draft
    assert review(lab, key, 'accept', pid).status_code == 409
    assert propose(lab, key, proposalId=pid).status_code == 409
    assert lab.action(key, 'hide', 3, proposalId=pid, reason='清理旧版').is_success
    assert 'proposal' not in first(lab.member)
    assert listing(lab.owner, scope='review')['pendingCount'] == 0
    assert listing(lab.reader)['total'] == 0
    assert review(lab, key, 'accept', pid, version=4).status_code == 409
    assert lab.action(key, 'publish', 4).is_success
    assert 'proposal' not in first(lab.member)


def test_ownership_validation_and_no_upload_bypass(lab: Lab) -> None:
    key = lab.submit()
    assert propose(lab, key, version=1).status_code == 409
    assert lab.action(key, 'publish', 1).is_success
    assert lab.revise(key, 2, b'%PDF-replace').status_code == 409
    body = dict(**PROPOSED, uid=MEMBER, version=2)
    assert lab.guest.post(f'{API}/{key}/suggest', json=body).status_code == 401
    assert lab.reader.post(f'{API}/{key}/suggest', json=body).status_code == 403
    assert lab.reader.post(f'{API}/{key}/suggest', json={**body, 'uid': READER}).status_code == 403
    assert lab.owner.post(f'{API}/{key}/suggest', json={**body, 'uid': OWNER}).status_code == 403
    for op in ('edit', 'accept', 'decline', 'hide'):
        assert lab.member.post(f'{API}/{key}/{op}', json=body).status_code == 403
    for invalid in ({'title':'<script>'}, {'description':'藏\u202e字'}, {'proposalId': True}, {'proposalId': -1},
                    {'categoryId':'2'}, {'status':'published'}, {'file':'evil'}):
        assert propose(lab, key, **invalid).status_code == 422
    assert propose(lab, key, uid=READER).status_code == 403
    assert propose(lab, key, categoryName='错误分类').status_code == 409
    assert propose(lab, key, categoryId=99).status_code == 404
    assert propose(lab, key, proposalId=99).status_code == 409
    assert review(lab, key, 'accept', 0).status_code == 409
    assert review(lab, key, 'decline', 0).status_code == 409
    assert 'proposal' not in first(lab.member)


def test_category_protection_and_restart(lab: Lab) -> None:
    key = published(lab)
    assert propose(lab, key).is_success
    pid = first(lab.member)['proposal']['id']
    remove = {'uid':OWNER, 'expectedName': PROPOSED['categoryName']}
    target = CATEGORIES+'/2'
    assert lab.owner.request('DELETE', target, json=remove).status_code == 409
    assert lab.owner.put(target, json={**remove, 'name':'体系结构'}).is_success
    init(lab.cfg)
    init(lab.cfg)
    assert first(lab.member)['proposal']['category'] == '体系结构'
    assert review(lab, key, 'accept', pid).status_code == 409
    assert review(lab, key, 'decline', pid).is_success
    changed = {**remove, 'expectedName':'体系结构'}
    assert lab.owner.request('DELETE', target, json=changed).status_code == 409
    rejected_id = first(lab.member)['proposal']['id']
    assert lab.action(key, 'hide', 2, reason='移除旧资料', proposalId=rejected_id).is_success
    assert lab.owner.request('DELETE', target, json=changed).is_success
    with connect(lab.cfg) as db:
        assert not db.execute('PRAGMA foreign_key_check').fetchall()


def test_pending_quota_is_shared_and_resubmission_keeps_one_slot(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(library_store, 'MAX_PENDING', 2)
    first_key = published(lab)
    second_key = published(lab)
    lab.submit()
    assert propose(lab, first_key).is_success

    def pending_id() -> int:
        rows = listing(lab.member, scope='mine', status='pending')['items']
        return next(row['proposal']['id'] for row in rows if row['id'] == first_key)

    pid = pending_id()
    assert listing(lab.owner, scope='review')['total'] == 2
    assert lab.owner.get('/api/state').json()['libraryPending'] == 2
    assert lab.member.post(API, content=packet(dict(**DOC, uid=MEMBER)), headers=HEADERS).status_code == 409
    assert propose(lab, second_key).status_code == 409
    assert propose(lab, first_key, proposalId=pid, title='再次送审').is_success
    assert review(lab, first_key, 'accept', pid).status_code == 409
    new = pending_id()
    assert pid != new and review(lab, first_key, 'decline', new).is_success
    assert propose(lab, second_key).is_success
    assert listing(lab.member)['pendingCount'] == 2 and not listing(lab.reader)['pendingCount']


def test_role_revocation_and_rate_limit(lab: Lab) -> None:
    key = published(lab)
    assert propose(lab, key).is_success
    grants = f'/api/admin/grants/{READER}'
    assert lab.owner.put(grants, json={'enabled':True}).is_success
    proposal = first(lab.reader, 'review')['proposal']
    assert lab.owner.put(grants, json={'enabled':False}).is_success
    assert 'proposal' not in first(lab.reader, 'published')
    data = dict(**PROPOSED, uid=READER, version=2, proposalId=proposal['id'])
    assert lab.reader.post(f'{API}/{key}/accept', json=data).status_code == 403
    for _ in range(19):
        assert propose(lab, key).status_code == 409
    assert propose(lab, key, proposalId=proposal['id']).status_code == 429
    assert review(lab, key, 'accept', proposal['id']).is_success
    assert lab.submit() != key


def test_concurrent_resubmission_and_accept_are_serialized(lab: Lab) -> None:
    key = published(lab)
    assert propose(lab, key).is_success
    pid = first(lab.member)['proposal']['id']
    with ThreadPoolExecutor(max_workers=2) as pool:
        accept = pool.submit(review, lab, key, 'accept', pid, title='已确认版本')
        resubmit = pool.submit(propose, lab, key, proposalId=pid, title='未批准版本')
    assert sorted([accept.result().status_code, resubmit.result().status_code]) == [200,409]
    item = first(lab.member)
    if accept.result().is_success:
        assert item['title'] == '已确认版本' and 'proposal' not in item
    else:
        assert item['title'] == DOC['title'] and item['proposal']['title'] == '未批准版本'
    assert '未批准版本' not in str(listing(lab.reader))


def test_noop_and_safe_withdrawal(lab: Lab) -> None:
    key = published(lab)
    before = listing(lab.reader)
    current = {**DOC, 'categoryName': '软件工程'}
    assert propose(lab, key, **current).status_code == 409
    assert propose(lab, key).is_success
    old = first(lab.member)['proposal']['id']
    assert propose(lab, key, proposalId=old).status_code == 409
    assert propose(lab, key, proposalId=old, **current).status_code == 409
    assert first(lab.member)['proposal']['id'] == old
    path = f'{API}/{key}/withdraw'
    args = dict(uid=MEMBER, version=2, proposalId=old)
    assert lab.reader.post(path, json=args | {'uid': READER}).status_code == 403
    assert lab.member.post(path, json=args | {'proposalId': 0}).status_code == 422
    assert lab.member.post(path, json=args | {'version': 1}).status_code == 409
    assert lab.member.post(path, json=args).json() == {'id': key}
    assert lab.member.post(path, json=args).status_code == 409
    assert review(lab, key, 'accept', old).status_code == 409
    assert listing(lab.owner, scope='review')['pendingCount'] == 0
    assert listing(lab.reader) == before and file(lab.reader, key, 2).content == b'%PDF-clean-source'
    assert 'proposal' not in first(lab.member)
