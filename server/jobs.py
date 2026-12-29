import json
import secrets
import sqlite3

from .config import Config, require
from .database import Actor, DB, admins, audit, available, device, now, visible_device
from .models import Binding, Submission
from .paper import encode

RUNNING = "state IN ('waiting','printing','turn','uncertain')"


def public_job(row: sqlite3.Row, user: Actor) -> dict:
    payload = {k:row[k] for k in ('name','owner','pages','state','created','message')}
    payload.update(id=str(row['id']),mine=user.uid==row['uid'],settings=json.loads(row['settings']),
                   at=row['updated'],back=bool(row['back']))
    if user.staff():
        payload['destination'] = {**json.loads(row['destination']),'entryPort':''}
    return payload


def state(db: DB, actor: Actor) -> dict:
    # 每个成员只收到自己的文件名，其他队员的任务只计总数。
    scope = '1' if actor.staff() else 'uid=?'
    args = () if actor.staff() else (actor.uid,)
    rows = db.execute(f'''SELECT * FROM jobs WHERE {scope} AND
        ({RUNNING} OR id IN (SELECT id FROM jobs WHERE {scope} ORDER BY id DESC LIMIT 100))
        ORDER BY id DESC''',args+args)
    total = db.execute('SELECT COUNT(*) FROM jobs WHERE '+RUNNING).fetchone()[0]
    response = dict(uid=actor.uid,nickname=actor.name,role=actor.role,serial=0,total=total,
                    jobs=[public_job(r,actor) for r in rows],**visible_device(device(db),actor))
    if actor.staff():
        from .library_store import pending_count
        response['libraryPending']=pending_count(db, None)
        from .fleet import listing
        response['clients']=listing(db, device(db)['device'])
    if actor.role=='owner':
        response['admins']=admins(db)
    return response


def pause(db: DB, actor: Actor, enabled: bool) -> None:
    actor.authorize()
    db.execute('UPDATE printer SET paused=? WHERE id=1',(int(enabled),))
    audit(db,actor.uid,'pause' if enabled else 'unpause')


def reset_binding(db: DB, actor: Actor, binding: Binding) -> None:
    actor.authorize()
    current = device(db)
    if current['device'] and json.loads(current['binding']) == binding.model_dump():
        return
    # 只有已经批准过的唯一登记才可直接切换。地址、队列和名称都不能用作登录凭据。
    known = db.execute('SELECT id FROM clients WHERE binding=? LIMIT 2',(binding.model_dump_json(),)).fetchall()
    require(len(known) < 2, '有多个相同的可信队列，请在设备列表中指定当前设备。', 409)
    if known:
        from .device import manage
        return manage(db, actor, known[0]['id'], 'select')
    if json.loads(current['binding']) == binding.model_dump():
        return
    require(not db.execute('SELECT 1 FROM jobs WHERE '+RUNNING).fetchone(),'请先处理队列中的任务再更换打印电脑。',409)
    db.execute('''UPDATE printer SET binding=?, version=version+1, device=NULL,
               seen=0, healthy=0, status='未配对' WHERE id=1''',(binding.model_dump_json(),))
    audit(db,actor.uid,'bind',binding.ip)


def check_submit(db: DB, actor: Actor, spec: Submission) -> int | None:
    require(spec.uid==actor.uid,'登录账号已更换，请刷新后重新确认打印。',409)
    existing = db.execute('SELECT id FROM jobs WHERE uid=? AND request_id=?',(actor.uid,spec.requestId)).fetchone()
    if existing:
        return existing['id']
    printer = device(db)
    require(printer['version']==spec.deviceVersion,'打印设备已更换，请重新核对后提交。',409)
    require(available(printer),'打印机尚未连接或不可用，请联系管理员。',409)
    require(not printer['paused'],'打印队列暂停中。',409)
    total,mine = db.execute('SELECT count(*),coalesce(sum(uid=?),0) FROM jobs WHERE '+RUNNING,(actor.uid,)).fetchone()
    require(total<30 and mine<3,'队列已满，或你的待处理任务已达 3 个。',429)
    return None


def submit(db: DB, actor: Actor, spec: Submission, frames: list[bytes]) -> int:
    old = check_submit(db,actor,spec)
    if old is not None:
        return old
    require(len(frames)==spec.faces,'纸面数量不一致。')
    ts = now()
    version = device(db)
    job_id = db.execute('''INSERT INTO jobs(uid,owner,name,pages,faces,sheets,settings,destination,
        device_version,request_id,created,updated,state,manual) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'waiting',?)''',
        (actor.uid,actor.name,spec.name,spec.pages,spec.faces,spec.sheets,spec.settings.model_dump_json(),
         version['binding'],spec.deviceVersion,spec.requestId,ts,ts,spec.manual)).lastrowid
    db.executemany('INSERT INTO frames VALUES(?,?,?)',[(job_id,i,data) for i,data in enumerate(frames)])
    audit(db,actor.uid,'submit',job_id)
    return job_id


def finish(db: DB, job: int, outcome: str, message: str = '') -> None:
    db.execute('UPDATE jobs SET state=?,updated=?,message=? WHERE id=?',(outcome,now(),message,job))
    if outcome in ('done','canceled'):
        db.execute('DELETE FROM frames WHERE job=?',(job,))


def action(db: DB, actor: Actor, job: int, op: str) -> None:
    row = db.execute('SELECT * FROM jobs WHERE id=?',(job,)).fetchone()
    require(row and (actor.uid==row['uid'] or actor.staff()),'任务不存在。',404)
    if op=='cancel':
        require(row['state'] in ('waiting','turn'),'该任务已交给设备或已经结束，无法取消。',409)
        finish(db,job,'canceled')
    elif op=='resume':
        require(row['state']=='turn' and not device(db)['paused'],'当前无法开始背面打印。',409)
        db.execute("UPDATE jobs SET state='waiting',back=1,ticket=NULL,updated=?,message='' WHERE id=?",(now(),job))
    elif op in ('confirm','discard'):
        actor.authorize()
        require(row['state']=='uncertain','任务无需人工处理。',409)
        if op=='confirm':
            accept(db,row,'管理员已核对')
        else:
            finish(db,job,'canceled','管理员已核对')
    else:
        require(False,'无效任务操作。',404)
    audit(db,actor.uid,op,job)


def accept(db: DB, row: sqlite3.Row, message: str = '') -> None:
    job = row['id']
    if row['manual'] and not row['back']:
        if not db.execute('SELECT 1 FROM frames WHERE job=?',(job,)).fetchone():
            finish(db,job,'canceled','正面已送达，背面超过保存期限，纸面已清除。')
            return
        finish(db,job,'turn',message)
        return
    finish(db,job,'done',message)


def first(db: DB) -> sqlite3.Row | None:
    return db.execute('SELECT * FROM jobs WHERE '+RUNNING+' ORDER BY id LIMIT 1').fetchone()


def claim(db: DB) -> bytes | None:
    printer = device(db)
    row = first(db)
    if printer['paused'] or not available(printer) or not row or row['state']!='waiting':
        return None
    require(printer['version']==row['device_version'],'打印设备已更换。',409)
    ticket = secrets.token_urlsafe(24)
    job = row['id']
    # 在发送前持久化。若传输中断，仅人工核对，禁止盲目重发造成重复出纸。
    db.execute("UPDATE jobs SET state='printing',ticket=?,updated=? WHERE id=?",(ticket,now(),job))
    frames = [r['content'] for r in db.execute('SELECT content FROM frames WHERE job=? ORDER BY idx',(job,))]
    require(len(frames)==row['faces'],'保存的纸面不完整。',409)
    header = dict(job=job,ticket=ticket,back=bool(row['back']),manual=bool(row['manual']),
                  queue=json.loads(row['destination'])['queue'],settings=json.loads(row['settings']),faces=row['faces'])
    audit(db,0,'dispatch',job)
    return encode(header,frames)


def receipt(db: DB, ticket: str, sent: bool) -> None:
    row = db.execute('SELECT * FROM jobs WHERE ticket=?',(ticket,)).fetchone()
    require(row,'任务回执无效。',404)
    if row['state']!='printing':
        return
    if sent:
        accept(db,row)
    else:
        finish(db,row['id'],'uncertain','请核对打印电脑上的系统队列。')
    audit(db,0,'accepted' if sent else 'uncertain',row['id'])


def cleanup(db: DB, cfg: Config) -> None:
    ts = now()
    db.execute('DELETE FROM sessions WHERE expires<=?',(ts,))
    db.execute('DELETE FROM invitations WHERE expires<=?',(ts,))
    db.execute('DELETE FROM log WHERE time<?',(ts-90*86400000,))
    db.execute("DELETE FROM jobs WHERE state IN ('done','canceled') AND updated<?",(ts-30*86400000,))
    head = first(db)
    if head and head['state']=='printing' and ts-head['updated']>900000:
        finish(db,head['id'],'uncertain','打印回执超时，请核对设备。')
    cutoff = ts-cfg.retention*1000
    # 保存期限只控制纸面。已交给打印端的任务仍需回执或人工核对才能释放队列。
    db.execute("DELETE FROM frames WHERE job IN (SELECT id FROM jobs WHERE created<?)",(cutoff,))
    db.execute("""UPDATE jobs SET state='canceled',updated=?,message='任务超过保存期限，纸面已清除。'
                  WHERE state IN ('waiting','turn') AND created<?""",(ts,cutoff))
