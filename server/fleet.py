"""Trusted device distribution state; all writes use the caller's immediate transaction."""
import json
import re
import secrets
from sqlite3 import Row

from .channel import version_tuple
from .config import Failure, require
from .database import Actor, DB, audit, digest, now

INSTALL_MS = 60_000
LINK_MS = 15 * 60_000
FRESH_MS = 35_000
STAGES = ('idle', 'downloading', 'ready', 'failed')
ACTIVE = ('queued', 'downloading', 'ready')
LINK_ERROR = '下载链接无效或已过期，请联系管理员重新生成。'
TARGET_ERROR = '更新任务已失效，请重新检查版本。'
CLIENTS = '''SELECT c.*, COALESCE(f.version,'') AS version, COALESCE(f.target,'') AS target,
             COALESCE(f.stage,'idle') AS stage, COALESCE(f.installing_at,0) AS installing_at
             FROM clients c LEFT JOIN fleet f ON f.client=c.id'''


def _version(value: str) -> tuple[int, ...]:
    try:
        return () if value == '' else version_tuple(value)
    except ValueError as error:
        raise Failure(422, '打印端版本格式无效。') from error


def _client(db: DB, actor: Actor, idx: int) -> Row:
    actor.authorize()
    require(type(idx) is int and 0 < idx < 2**63, '未找到可信设备。', 404)
    row = db.execute(CLIENTS + ' WHERE c.id=?', (idx,)).fetchone()
    require(row, '未找到可信设备。', 404)
    return row


def _installing(row: Row, ts: int) -> bool:
    return row['stage'] == 'installing' and ts < row['installing_at'] + INSTALL_MS


def listing(db: DB, active: str | None) -> list[dict]:
    ts = now()
    # 一条查询保留未提供版本号的旧打印端，同时不将设备指纹或下载凭证暴露给浏览器。
    rows = db.execute(f'''SELECT c.*, COALESCE(l.expires,0) AS expires FROM ({CLIENTS}) c
                      LEFT JOIN fleet_links l ON l.client=c.id AND l.expires>?
                      ORDER BY c.added DESC,c.id DESC''', (ts,))
    result = []
    for row in rows:
        fresh = row['seen'] > 0 and ts - row['seen'] < FRESH_MS
        connected = fresh and row['status'] != '打印端已退出'
        stage = row['stage']
        if stage == 'installing' and not _installing(row, ts):
            stage = 'failed'
        result.append({
            'id': row['id'], 'label': row['label'], 'binding': json.loads(row['binding']),
            'selected': row['fingerprint'] == active, 'online': connected and bool(row['healthy']),
            'status': row['status'] if fresh else '设备离线', 'trusted': True, 'added': row['added'],
            'lastSeen': row['seen'], 'connected': connected, 'version': row['version'],
            'target': row['target'], 'updateState': stage, 'linkExpires': row['expires'],
        })
    return result


def _save(db: DB, row: Row, version: str, target: str, stage: str, started: int = 0) -> None:
    values = (version, target, stage, started)
    if values == (row['version'], row['target'], row['stage'], row['installing_at']):
        return
    db.execute('''INSERT INTO fleet(client,version,target,stage,installing_at) VALUES(?,?,?,?,?)
                  ON CONFLICT(client) DO UPDATE SET version=excluded.version,target=excluded.target,
                  stage=excluded.stage,installing_at=excluded.installing_at''', (row['id'], *values))


def _unavailable(db: DB, fp: str, ts: int) -> None:
    # 与暂停队列分离，备用设备更新不得改变当前设备状态。
    db.execute("UPDATE clients SET seen=?,healthy=0,status='正在更新' WHERE fingerprint=?", (ts, fp))
    db.execute("UPDATE printer SET seen=?,healthy=0,status='正在更新' WHERE device=?", (ts, fp))


def _next_stage(row: Row, version: tuple[int, ...], stage: str, latest: tuple[int, ...]) -> tuple[str, str]:
    target = row['target']
    if latest and version >= latest:
        return '', 'current'
    if not version or not target or (latest and _version(target) != latest):
        return '', 'idle'
    if version >= _version(target):
        return '', 'current'
    if row['stage'] in ('installing', 'failed') or stage == 'failed':
        return target, 'failed'
    return target, 'queued' if stage == 'idle' else stage


def report(db: DB, fp: str, version: str, stage: str, latest: str) -> str:
    require(stage in STAGES, '打印端更新状态无效。', 422)
    current, release = _version(version), _version(latest)
    row = db.execute(CLIENTS + ' WHERE c.fingerprint=?', (fp,)).fetchone()
    require(row, '打印端未配对或已解绑。', 401)
    ts = now()
    # 更新期间的旧版心跳不能让打印站恢复接单。新版本启动后可立即解除保护。
    if _installing(row, ts) and current < _version(row['target']):
        if row['status'] != '打印端已退出':
            _unavailable(db, fp, ts)
        return ''
    target, next_stage = _next_stage(row, current, stage, release)
    _save(db, row, version, target, next_stage)
    if next_stage == 'failed' and row['stage'] != 'failed':
        audit(db, 0, 'update_failed', row['id'])
    if row['target'] and current >= _version(row['target']):
        audit(db, 0, 'update_complete', row['id'])
    return target if target == latest and next_stage in ACTIVE else ''


def dispatch(db: DB, actor: Actor, idx: int, latest: str, cancel: bool = False) -> None:
    row = _client(db, actor, idx)
    require(not _installing(row, now()), '设备正在安装更新，请稍后再试。', 409)
    if cancel:
        require(row['target'], '没有待取消的更新。', 409)
        _save(db, row, row['version'], '', 'idle')
    else:
        require(row['version'], '旧版打印端请使用一次性链接升级。', 409)
        require(latest, '暂无可分发的版本。', 409)
        require(_version(latest) > _version(row['version']), '设备已是当前版本或更新版本。', 409)
        if row['target'] == latest and row['stage'] in ACTIVE:
            return
        _save(db, row, row['version'], latest, 'queued')
    audit(db, actor.uid, 'update_cancel' if cancel else 'update_queue', idx)


def issue(db: DB, actor: Actor, idx: int) -> dict:
    _client(db, actor, idx)
    token = secrets.token_urlsafe(32)
    expires = now() + LINK_MS
    db.execute('''INSERT INTO fleet_links(client,digest,expires) VALUES(?,?,?)
                  ON CONFLICT(client) DO UPDATE SET digest=excluded.digest,expires=excluded.expires''',
               (idx, digest(token), expires))
    audit(db, actor.uid, 'client_link_issue', idx)
    return {'token': token, 'expires': expires}


def revoke_link(db: DB, actor: Actor, idx: int) -> None:
    _client(db, actor, idx)
    db.execute('DELETE FROM fleet_links WHERE client=?', (idx,))
    audit(db, actor.uid, 'client_link_revoke', idx)


def consume(db: DB, token: str) -> None:
    require(isinstance(token, str) and re.fullmatch(r'[A-Za-z0-9_-]{43}', token), LINK_ERROR, 404)
    # 单条删除指令决定唯一的兑换者，不依赖检查和删除之间的时间窗口。
    row = db.execute('DELETE FROM fleet_links WHERE digest=? AND expires>? RETURNING client',
                     (digest(token), now())).fetchone()
    require(row, LINK_ERROR, 404)
    audit(db, 0, 'client_link_consume', row['client'])


def _target(db: DB, fp: str, version: str) -> Row:
    row = db.execute(CLIENTS + ' WHERE c.fingerprint=?', (fp,)).fetchone()
    require(row and row['stage'] in ACTIVE and row['target'] == version and version, TARGET_ERROR, 409)
    return row


def require_target(db: DB, fp: str, version: str) -> None:
    _target(db, fp, version)


def begin(db: DB, fp: str, version: str) -> None:
    from .database import device
    from .device import no_pending

    row = _target(db, fp, version)
    if device(db)['device'] == fp:
        no_pending(db)
    ts = now()
    _save(db, row, row['version'], version, 'installing', ts)
    _unavailable(db, fp, ts)
    audit(db, 0, 'update_begin', row['id'])
