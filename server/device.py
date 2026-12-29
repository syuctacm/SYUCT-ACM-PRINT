import json
import secrets

from pydantic import Field, SecretStr

from .config import require
from .database import Actor, DB, audit, device, digest, now
from .jobs import RUNNING
from .models import Binding, Input


class Start(Input):
    label: str = Field(min_length=1,max_length=64,pattern=r'^[^<>\\/\x00-\x1f]+$')
    binding: Binding
    key: SecretStr = Field(min_length=43,max_length=100)


class Code(Input):
    code: str = Field(min_length=12,max_length=16,pattern='^[A-Za-z0-9 -]+$')

    def fingerprint(self) -> str:
        return digest(self.code.replace('-','').replace(' ','').upper())


class Reconnect(Input):
    previous: Binding
    binding: Binding
    label: str = Field(min_length=1, max_length=64, pattern=r'^[^<>\\/\x00-\x1f]+$')


class Heartbeat(Input):
    binding: Binding
    version: str = Field(default='', max_length=14)
    updateStage: str = Field(default='idle', max_length=16)
    status: str = Field(pattern='^(ready|offline|paused|error|busy|stopped|no_queue)$')


class Receipt(Input):
    ticket: str = Field(min_length=24,max_length=64)
    sent: bool


DEVICE_STATUS = {
    'ready':'设备就绪','offline':'打印机离线','paused':'系统队列暂停','error':'打印机异常',
    'busy':'正在处理','stopped':'打印端已退出','no_queue':'未找到指定队列'
}


def no_pending(db: DB) -> None:
    require(not db.execute('SELECT 1 FROM jobs WHERE '+RUNNING).fetchone(),'请先处理完当前队列。',409)


def start(db: DB, entry: Start) -> dict:
    key = entry.key.get_secret_value()
    require(entry.label.strip(),'请填写设备名称。',422)
    require(key.isascii() and key.isprintable() and ' ' not in key,'设备标识无效。')
    fp = digest(key)
    require(not db.execute('SELECT 1 FROM clients WHERE fingerprint=?',(fp,)).fetchone(),'该打印端已配对。',409)
    ts=now()
    db.execute('DELETE FROM invitations WHERE expires<=? OR fingerprint=?',(ts,fp))
    require(db.execute('SELECT count(*) FROM invitations').fetchone()[0]<250,'配对请求过多，请稍后再试。',429)
    code=''.join(secrets.choice('23456789ABCDEFGHJKLMNPQRSTUVWXYZ') for _ in range(12))
    db.execute('INSERT INTO invitations VALUES(?,?,?,?,?)',
               (digest(code),fp,entry.label.strip(),entry.binding.model_dump_json(),ts+300000))
    return {'code':'-'.join(code[i:i+4] for i in (0,4,8)),'expiresIn':300}


def pending(db: DB, actor: Actor, code: Code) -> dict:
    actor.authorize()
    row=db.execute('SELECT * FROM invitations WHERE code=? AND expires>?',(code.fingerprint(),now())).fetchone()
    require(row,'配对码无效或已过期，请在打印端重新生成。',404)
    return {'binding':json.loads(row['binding']),'label':row['label'],'expires':row['expires']}


def approve(db: DB, actor: Actor, code: Code) -> None:
    info=pending(db,actor,code)
    no_pending(db)
    require(db.execute('SELECT count(*) FROM clients').fetchone()[0]<100,'已登记 100 台设备，请先移除不再使用的设备。',409)
    row=db.execute('SELECT * FROM invitations WHERE code=?',(code.fingerprint(),)).fetchone()
    idx=db.execute('INSERT INTO clients(fingerprint,label,binding,added) VALUES(?,?,?,?)',
                   (row['fingerprint'],info['label'],row['binding'],now())).lastrowid
    db.execute('DELETE FROM invitations WHERE code=?',(code.fingerprint(),))
    audit(db,actor.uid,'approve',idx)
    manage(db,actor,idx,'select')


def manage(db: DB, actor: Actor, idx: int, op: str) -> None:
    actor.authorize()
    require(0<idx<2**63 and op in ('select','remove'),'无效的设备操作。',404)
    row=db.execute('SELECT * FROM clients WHERE id=?',(idx,)).fetchone()
    require(row,'未找到该设备。',404)
    active=device(db)['device']==row['fingerprint']
    if op=='select':
        if active:
            return
        no_pending(db)
        db.execute('''UPDATE printer SET device=?,binding=?,seen=?,healthy=?,status=?,version=version+1
                    WHERE id=1''',(row['fingerprint'],row['binding'],row['seen'],row['healthy'],row['status']))
    else:
        if active:
            no_pending(db)
            db.execute("""UPDATE printer SET device=NULL,version=version+1,seen=0,healthy=0,
                       status='未配对' WHERE id=1""")
        db.execute('DELETE FROM clients WHERE id=?',(idx,))
    audit(db,actor.uid,op,idx)


def identify_client(db: DB, auth: str, stopping: bool = False) -> str:
    scheme,_,key = auth.partition(' ')
    require(scheme=='Bearer' and 43<=len(key)<=100,'设备凭据无效。',401)
    fp=digest(key)
    if stopping and db.execute('DELETE FROM invitations WHERE fingerprint=?',(fp,)).rowcount:
        return ''
    row=db.execute('SELECT 1 FROM clients WHERE fingerprint=?',(fp,)).fetchone()
    if not row:
        invited=db.execute('SELECT 1 FROM invitations WHERE fingerprint=? AND expires>?',(fp,now())).fetchone()
        require(not invited,'等待管理员确认。',202)
        require(False,'打印端未配对或已解绑。',401)
    return fp


def check_device(db: DB, auth: str) -> None:
    fp=identify_client(db,auth)
    require(device(db)['device']==fp,'设备未启用。',409)


def reconnect(db: DB, fp: str, entry: Reconnect) -> None:
    row = db.execute('SELECT id,binding,label FROM clients WHERE fingerprint=?', (fp,)).fetchone()
    require(row, '信任已撤销，请重新配对。', 401)
    label = entry.label.strip()
    require(label, '设备名称不能为空。', 422)
    target, current = entry.binding.model_dump(), json.loads(row['binding'])
    if current == target and row['label'] == label:
        return
    require(current == entry.previous.model_dump(), '旧绑定已经变化，请核对后再连接。', 409)
    active = device(db)['device'] == fp
    if current != target:
        if active:
            no_pending(db)
        conflict = db.execute('SELECT 1 FROM clients WHERE binding=? AND fingerprint<>?',
                              (entry.binding.model_dump_json(), fp)).fetchone()
        require(not conflict, '目标队列已登记，请从可信设备中选择。', 409)
        # 只有新配置的下一次有效心跳才可以重新接单，旧页面必须重新核对设备版本。
        binding = entry.binding.model_dump_json()
        db.execute("""UPDATE clients SET binding=?,seen=0,healthy=0,status='等待连接'
                      WHERE fingerprint=?""", (binding, fp))
        if active:
            db.execute("""UPDATE printer SET binding=?,seen=0,healthy=0,status='等待连接',
                          version=version+1 WHERE device=?""", (binding, fp))
    db.execute('UPDATE clients SET label=? WHERE fingerprint=?', (label, fp))
    audit(db, 0, 'trusted_reconnect', row['id'])


def heartbeat(db: DB, fp: str, beat: Heartbeat) -> bool:
    row=db.execute('SELECT * FROM clients WHERE fingerprint=?',(fp,)).fetchone()
    require(row and json.loads(row['binding'])==beat.binding.model_dump(),'设备绑定不符。',409)
    args=(now(),int(beat.status in ('ready','busy')),DEVICE_STATUS[beat.status],fp)
    db.execute('UPDATE clients SET seen=?,healthy=?,status=? WHERE fingerprint=?',args)
    active=db.execute('UPDATE printer SET seen=?,healthy=?,status=? WHERE device=?',args)
    return active.rowcount==1
