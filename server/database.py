import json
import secrets
import sqlite3
from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from time import time
from typing import Iterator

from .config import Config, require
from .models import Binding, Identity

DB = sqlite3.Connection


def now() -> int:
    return int(time() * 1000)


def digest(token: str) -> str:
    return sha256(token.encode()).hexdigest()


@dataclass(frozen=True)
class Actor:
    uid: int
    name: str
    role: str

    def staff(self) -> bool:
        return self.role in ('owner','admin')

    def authorize(self, owner: bool = False) -> None:
        require(self.role == 'owner' if owner else self.staff(),'没有此操作的权限。',403)


@contextmanager
def connect(cfg: Config, write: bool = False) -> Iterator[DB]:
    db = sqlite3.connect(cfg.data/'station.db',timeout=10,isolation_level=None)
    try:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        db.execute('PRAGMA secure_delete=ON')
        db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
        yield db
        db.commit()
    except BaseException:
        db.rollback()
        raise
    finally:
        db.close()


def init(cfg: Config) -> None:
    cfg.data.mkdir(mode=0o700,parents=True,exist_ok=True)
    binding = Binding(ip=cfg.default_ip,port=str(cfg.default_port),queue=cfg.queue)
    db = sqlite3.connect(cfg.data/'station.db')
    try:
        db.execute('PRAGMA journal_mode=WAL')
        db.executescript(Path(__file__).with_name('schema.sql').read_text(encoding='utf8'))
        db.execute('INSERT OR IGNORE INTO printer(id,binding) VALUES(1,?)',(binding.model_dump_json(),))
        db.commit()
    finally:
        db.close()


def audit(db: DB, uid: int, action: str, target: str | int = '') -> None:
    db.execute('INSERT INTO log(time,actor,action,target) VALUES(?,?,?,?)',(now(),uid,action,str(target)))


def signin(db: DB, cfg: Config, user: Identity, old: str) -> str:
    ts = now()
    db.execute('''INSERT INTO people VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE
                  SET name=excluded.name, seen=excluded.seen''',(user.uid,user.name,ts))
    token = secrets.token_urlsafe(32)
    db.execute('DELETE FROM sessions WHERE expires<=? OR digest=?',(ts,digest(old)))
    db.execute('INSERT INTO sessions VALUES(?,?,?)',(digest(token),user.uid,ts+cfg.lifetime*1000))
    audit(db,user.uid,'login')
    return token


def identify(db: DB, cfg: Config, cookie: str) -> Actor:
    row = db.execute('''SELECT p.uid,p.name,g.uid AS staff FROM sessions s
        JOIN people p ON p.uid=s.uid LEFT JOIN grants g ON g.uid=p.uid
        WHERE s.digest=? AND s.expires>?''',(digest(cookie),now())).fetchone()
    require(row,'登录已过期，请使用 SYUCT-OJ 账号重新登录。',401)
    role = 'owner' if row['uid']==cfg.owner else 'admin' if row['staff'] else 'user'
    return Actor(row['uid'],row['name'],role)


def grant(db: DB, cfg: Config, actor: Actor, target: int, enabled: bool) -> None:
    actor.authorize(owner=True)
    require(0 < target <= 2147483647 and target != cfg.owner,'请输入其他队员的 SYUCT UID。',409)
    person = db.execute('SELECT 1 FROM people WHERE uid=?',(target,)).fetchone()
    require(person,'该 UID 尚未登录过打印站，请先用 SYUCT-OJ 账号登录一次。',404)
    if enabled:
        db.execute('INSERT OR IGNORE INTO grants VALUES(?,?,?)',(target,now(),actor.uid))
    else:
        db.execute('DELETE FROM grants WHERE uid=?',(target,))
    audit(db,actor.uid,'grant' if enabled else 'revoke',target)


def admins(db: DB) -> list[dict]:
    return [dict(r) for r in db.execute('''SELECT uid,name,issued FROM grants
        JOIN people USING(uid) ORDER BY issued DESC''')]


def registered(db: DB, cfg: Config, actor: Actor, uid: int) -> dict:
    actor.authorize(owner=True)
    require(0 < uid <= 2147483647 and uid!=cfg.owner,'请输入其他队员的 SYUCT UID。')
    row = db.execute('SELECT uid,name FROM people WHERE uid=?',(uid,)).fetchone()
    require(row,'该 UID 尚未登录过打印站，请先用 SYUCT-OJ 账号登录一次。',404)
    return dict(row)


def device(db: DB) -> sqlite3.Row:
    return db.execute('SELECT * FROM printer WHERE id=1').fetchone()


def available(printer: sqlite3.Row) -> bool:
    return bool(printer['device'] and printer['healthy'] and now()-printer['seen'] < 35000)


def visible_device(printer: sqlite3.Row, actor: Actor) -> dict:
    binding = json.loads(printer['binding'])
    if not actor.staff():
        binding = {'queue':binding['queue'],'ip':'','port':''}
    online = available(printer)
    status = '未配对' if not printer['device'] else '设备离线' if now()-printer['seen']>=35000 else printer['status']
    return {'binding':{**binding,'entryPort':''},'paused':bool(printer['paused']),
            'online':online,'deviceStatus':status,'paired':bool(printer['device']),'deviceVersion':printer['version']}
