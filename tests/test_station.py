import asyncio
import io
import secrets
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator
from urllib.parse import parse_qs

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from pydantic import ValidationError

from printer.workflow import decode
from server import auth, jobs
from server.app import COOKIE, create, sweep
from server.config import Config, Failure
from server.database import connect, now
from server.models import Identity, Login, Settings
from server.paper import encode, metadata, normalize

BASE = {'ip':'10.10.31.81','port':'443','queue':'HP Laser 101-105'}
OPTIONS = dict(paper='A4',landscape=False,duplex='none',copies=1,nup=1,range='',quality=600,
               toner=False,scaleMode='fit',scalePercent=100)
BINARY = {'Content-Type':'application/octet-stream'}


class LabProvider:
    async def verify(self, entry: Login) -> Identity:
        assert entry.password.get_secret_value()=='fixture'
        return Identity(uid=int(entry.username),name='user-'+entry.username)


@dataclass
class Lab:
    cfg: Config
    app: FastAPI
    owner: TestClient
    member: TestClient
    printer: TestClient

    def register(self, binding: dict = BASE) -> tuple[dict,dict]:
        key=secrets.token_urlsafe(48)
        invitation=self.printer.post('/api/device/pair',json={'binding':binding,'label':'三楼','key':key})
        assert invitation.status_code==200
        assert invitation.json()['expiresIn']==300
        return {'Authorization':'Bearer '+key},{'code':invitation.json()['code']}

    def approve(self, code: dict) -> dict:
        res=self.owner.post('/api/admin/pairing/approve',json=code)
        assert res.status_code==200
        return res.json()

    def poll(self, headers: dict, binding: dict = BASE, status: str = 'ready') -> httpx.Response:
        return self.printer.post('/api/device/poll',headers=headers,json={'binding':binding,'status':status})

    def active(self) -> dict:
        headers,code=self.register()
        self.approve(code)
        assert self.poll(headers).status_code==204
        return headers

    def upload(self, content: bytes, client: TestClient | None = None) -> httpx.Response:
        return (client or self.member).post('/api/jobs',content=content,headers=BINARY)

    def receipt(self, headers: dict, ticket: str, sent: bool = True) -> httpx.Response:
        return self.printer.post('/api/device/receipt',headers=headers,json=dict(ticket=ticket,sent=sent))

    def state(self, client: TestClient | None = None) -> dict:
        res=(client or self.member).get('/api/state')
        assert res.status_code==200
        return res.json()


def browser(app: FastAPI, cfg: Config, uid: int) -> TestClient:
    c=TestClient(app,base_url=cfg.origin,headers={'Origin':cfg.origin,'X-Print':'1'})
    response=c.post('/api/login',json={'username':str(uid),'password':'fixture'})
    assert response.status_code==200
    assert all(word in response.headers['set-cookie'] for word in [COOKIE,'Secure','HttpOnly','SameSite=lax'])
    return c


@pytest.fixture
def lab(tmp_path: Path) -> Iterator[Lab]:
    cfg=Config(tmp_path/'data',tmp_path/'public')
    app=create(cfg,LabProvider())
    with TestClient(app,base_url=cfg.origin) as printer:
        owner=browser(app,cfg,cfg.owner)
        member=browser(app,cfg,12)
        yield Lab(cfg,app,owner,member,printer)
        member.close()
        owner.close()


@pytest.fixture(scope='session')
def page() -> bytes:
    dest=io.BytesIO()
    with Image.new('L',Settings(**OPTIONS).dimensions(),255) as img:
        img.paste(0,(0,0,50,50))
        img.save(dest,'JPEG',quality=93)
    return dest.getvalue()


def packet(page: bytes, faces: int = 1, version: int = 1, uid: int = 12, **opts) -> bytes:
    spec=dict(name='测试.cpp',pages=faces,settings=OPTIONS|opts,requestId=str(uuid.uuid4()),deviceVersion=version,uid=uid)
    return encode(spec,[page]*faces)


def test_authorization_and_sessions(lab: Lab) -> None:
    m,o,p=lab.member,lab.owner,lab.printer
    assert p.get('/api/health').json()=={'ok':True}
    assert p.get('/api/state').status_code==401
    assert p.post('/api/login',json={}).status_code==403
    assert m.post('/api/device/pair',json={}).status_code==403
    assert m.post('/api/login',content='').status_code==415
    assert m.post('/api/login',json={'username':'bad'}).status_code==422
    assert m.post('/api/login',json={'username':'x'*8300}).status_code==413
    assert m.post('/api/admin/pause',json={'enabled':True}).status_code==403
    assert lab.state()['binding']['ip']=='' and 'clients' not in lab.state()
    assert lab.state(o)['role']=='owner' and lab.state()['role']=='user'
    assert m.get('/api/admin/people/12').status_code==403
    assert o.get('/api/admin/people/12').json()==dict(uid=12,name='user-12')
    assert o.get('/api/admin/people/999').status_code==404
    assert o.get('/api/admin/people/text').status_code==422
    assert o.get('/api/admin/client').status_code==404
    lab.cfg.public.mkdir()
    (lab.cfg.public/'SYUCT-ACM-Printer.exe').write_bytes(b'test')
    # 上传文件或直接覆盖 EXE 不能绕过发行签名校验。
    assert o.get('/api/admin/client').status_code==409
    assert m.get('/api/admin/client').status_code==403
    assert o.put('/api/admin/grants/387',json={'enabled':False}).status_code==409
    assert o.put('/api/admin/grants/9999',json={'enabled':True}).status_code==404
    res=o.put('/api/admin/grants/12',json={'enabled':True})
    assert res.json()['admins'][0]['uid']==12 and lab.state()['role']=='admin'
    assert m.put('/api/admin/grants/12',json={'enabled':True}).status_code==403
    assert m.post('/api/admin/pause',json={'enabled':True}).status_code==200
    assert o.put('/api/admin/grants/12',json={'enabled':False}).json()['admins']==[]
    assert lab.state()['role']=='user'
    assert m.post('/api/logout').json()['ok']
    assert m.get('/api/state').status_code==401


def test_pair_and_switch(lab: Lab) -> None:
    h1,code=lab.register()
    assert lab.poll(h1).status_code==202
    assert lab.member.post('/api/admin/pairing/preview',json=code).status_code==403
    pre=lab.owner.post('/api/admin/pairing/preview',json={'code':code['code'].lower()}).json()
    assert pre['binding']==BASE and pre['label']=='三楼'
    assert lab.approve(code)['clients'][0]['selected']
    assert lab.owner.post('/api/admin/pairing/approve',json=code).status_code==404
    assert lab.poll(h1).headers['X-Print-Active']=='1'
    assert lab.state()['online']
    b2=BASE|{'ip':'192.168.88.3','queue':'HP 二号'}
    h2,c2=lab.register(b2)
    assert lab.approve(c2)['deviceVersion']==2
    assert lab.poll(h1).headers['X-Print-Active']=='0'
    assert lab.poll(h2).status_code==409
    assert lab.poll(h2,b2).headers['X-Print-Active']=='1'
    assert lab.receipt(h1,'x'*24).status_code==409
    assert lab.owner.post('/api/admin/clients/1/select').json()['binding']['ip']==BASE['ip']
    assert lab.owner.post('/api/admin/clients/1/select').json()['deviceVersion']==3
    assert lab.owner.post('/api/admin/clients/2/remove').status_code==200
    assert lab.poll(h2,b2).status_code==401
    assert lab.owner.post('/api/admin/clients/1/remove').json()['paired'] is False
    assert lab.poll(h1).status_code==401
    assert lab.owner.post('/api/admin/clients/1/remove').status_code==404
    assert lab.owner.put('/api/admin/printer',json=BASE).json()['deviceVersion']==4
    assert lab.owner.put('/api/admin/printer',json=b2).json()['deviceVersion']==5
    assert lab.owner.put('/api/admin/printer',json=BASE|{'ip':'127.0.0.1'}).status_code==422
    assert lab.owner.put('/api/admin/printer',json=BASE|{'port':'9100'}).status_code==422
    assert lab.owner.put('/api/admin/printer',json=BASE|{'queue':'a/b'}).status_code==422


def test_stop_and_expire(lab: Lab) -> None:
    headers,code=lab.register()
    assert lab.poll(headers,status='stopped').status_code==204
    assert lab.owner.post('/api/admin/pairing/approve',json=code).status_code==404
    h,c=lab.register()
    with connect(lab.cfg,True) as db:
        db.execute('UPDATE invitations SET expires=0')
    assert lab.poll(h).status_code==401
    assert lab.owner.post('/api/admin/pairing/preview',json=c).status_code==404
    h=lab.active()
    assert lab.poll(h,status='stopped').status_code==204
    assert not lab.state()['online']
    assert lab.poll(h,status='offline').status_code==204
    assert not lab.state()['online']
    assert lab.poll(h).status_code==204
    with connect(lab.cfg,True) as db:
        db.execute('UPDATE printer SET seen=0')
    assert not lab.state()['online']


def test_submissions_and_isolation(lab: Lab, page: bytes) -> None:
    data=packet(page)
    assert lab.upload(packet(page,version=0)).status_code==409
    h=lab.active()
    other=browser(lab.app,lab.cfg,19)
    assert lab.upload(data,other).status_code==409
    assert lab.upload(packet(page,version=0)).status_code==409
    assert lab.upload(data).json()=={'id':'1'}
    assert lab.upload(data).json()=={'id':'1'}
    assert 'destination' not in lab.state()['jobs'][0]
    assert lab.state(other)['jobs']==[] and lab.state(other)['total']==1
    assert other.post('/api/jobs/1/cancel').status_code==404
    assert lab.owner.post('/api/admin/clients/1/remove').status_code==409
    assert lab.owner.put('/api/admin/printer',json=BASE|dict(queue='new')).status_code==409
    lab.owner.post('/api/admin/pause',json={'enabled':True})
    assert lab.poll(h).status_code==204
    assert lab.upload(packet(page)).status_code==409
    lab.owner.post('/api/admin/pause',json={'enabled':False})
    assert lab.upload(packet(page)).status_code==202
    assert lab.upload(packet(page)).status_code==202
    assert lab.upload(packet(page)).status_code==429
    assert lab.member.post('/api/jobs/2/cancel').status_code==200
    assert lab.member.post('/api/jobs/2/cancel').status_code==409
    assert lab.member.post('/api/jobs/1/invalid').status_code==404
    task=decode(lab.poll(h).content,BASE['queue'])
    assert task.job==1 and not task.manual
    assert lab.poll(h).status_code==204
    assert lab.member.post('/api/jobs/1/cancel').status_code==409
    assert lab.receipt(h,task.ticket).status_code==200
    assert lab.receipt(h,task.ticket).status_code==200
    assert lab.state()['jobs'][-1]['state']=='done'
    assert decode(lab.poll(h).content,BASE['queue']).job==3
    other.close()


def test_manual_and_recovery(lab: Lab, page: bytes) -> None:
    h=lab.active()
    assert lab.upload(packet(page,3,duplex='short',toner=True,copies=2)).status_code==202
    task=decode(lab.poll(h).content,BASE['queue'])
    assert list(task.order(True))==[0,2,0,2]
    assert task.read_image(0).getpixel((0,0))==35
    assert lab.receipt(h,task.ticket,False).status_code==200
    assert lab.member.post('/api/jobs/1/confirm').status_code==403
    assert lab.state()['jobs'][0]['state']=='uncertain'
    assert lab.owner.post('/api/jobs/1/confirm').json()['jobs'][0]['state']=='turn'
    assert lab.poll(h).status_code==204
    assert lab.member.post('/api/jobs/1/resume').status_code==200
    assert lab.receipt(h,task.ticket).status_code==404
    back=decode(lab.poll(h).content,BASE['queue'])
    assert list(back.order(True))==[None,1,None,1] and list(back.order(False))==[1,None,1,None]
    assert back.read_image(1).getpixel((0,0))==255
    assert back.read_image(None).getpixel((0,0))==255
    assert lab.receipt(h,back.ticket).status_code==200
    assert lab.state()['jobs'][0]['state']=='done'
    with connect(lab.cfg) as db:
        assert db.execute('SELECT count(*) FROM frames').fetchone()[0]==0


@pytest.mark.parametrize('timeout,op',[(False,''),(True,'confirm'),(True,'discard')])
def test_expired_dispatch_is_locked(lab: Lab, page: bytes, timeout: bool, op: str) -> None:
    h=lab.active()
    lab.upload(packet(page,2,duplex='long'))
    lab.upload(packet(page))
    task=decode(lab.poll(h).content,BASE['queue'])
    with connect(lab.cfg,True) as db:
        db.execute('UPDATE jobs SET created=0,updated=?',(0 if timeout else now(),))
    sweep(lab.cfg)
    with connect(lab.cfg) as db:
        assert not db.execute('SELECT * FROM frames').fetchall()
    assert lab.state()['jobs'][0]['state']=='canceled'
    assert lab.state()['jobs'][1]['state']==('uncertain' if timeout else 'printing')
    assert lab.owner.post('/api/admin/clients/1/remove').status_code==409
    if timeout:
        assert lab.owner.post('/api/jobs/1/'+op).status_code==200
    else:
        assert lab.receipt(h,task.ticket).status_code==200
    assert lab.state()['jobs'][1]['state']=='canceled'
    assert lab.member.post('/api/jobs/1/resume').status_code==409
    assert lab.owner.post('/api/admin/clients/1/remove').status_code==200


def test_reject_malformed(lab: Lab, page: bytes) -> None:
    lab.active()
    for content,status in [(b'',400),(encode({},[]),422),(packet(page,2,copies=999),413),
                           (packet(b'wrong'),422),(packet(page)+b'!',400),(packet(page,quality=True),422),
                           (packet(page,range='3-2'),400),(packet(page,range='a'),400)]:
        assert lab.upload(content).status_code==status
    assert Settings(**(OPTIONS|dict(range='1,2–4，4'))).count(4)==4
    assert Settings(**(OPTIONS|dict(landscape=True))).dimensions()==(3508,2480)
    with pytest.raises(Failure):
        normalize(page,(20,20))
    with pytest.raises(ValidationError):
        Settings(**(OPTIONS|dict(copies=0)))
    with pytest.raises(Failure):
        metadata(b'\x00\x00\x00\x04aa',500)


def test_hydro_protocol() -> None:
    cfg=Config(Path('unused'),Path('unused'))
    calls=[]
    def handle(req: httpx.Request) -> httpx.Response:
        calls.append(req.url.path)
        if req.url.path=='/login':
            assert 'cookie' not in req.headers
            fields=parse_qs(req.content.decode())
            assert fields['uname']==['student'] and fields['tfa']==['123456']
            return httpx.Response(302,headers={'set-cookie':'sid=mock; Secure; HttpOnly; Path=/','location':'/'})
        assert req.headers['cookie']=='sid=mock'
        if req.url.path=='/home/settings/preference':
            return httpx.Response(200,json={'current':{'_id':12,'uname':'student','role':'admin','priv':-1}})
        return httpx.Response(200,json={})
    provider=auth.Hydro(cfg.hydro,httpx.MockTransport(handle))
    result=asyncio.run(provider.verify(Login(username='student',password='fixture',tfa='123456')))
    assert result.model_dump()=={'name':'student','uid':12}
    assert calls==['/login','/home/settings/preference','/logout']


@pytest.mark.parametrize('status,expected',[(401,401),(200,401),(429,429),(503,503),(0,503)])
def test_issuer_failure(status: int,expected: int) -> None:
    def handle(_req: httpx.Request) -> httpx.Response:
        if not status:
            raise httpx.ConnectError('fixture')
        return httpx.Response(status,content=b'no identity')
    with pytest.raises(Failure) as exc:
        issuer=auth.Hydro(Config.hydro,httpx.MockTransport(handle))
        asyncio.run(issuer.verify(Login(username='student',password='fixture')))
    assert exc.value.code==expected


def test_limits_and_config(tmp_path: Path,monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv('PRINT_DATA',str(tmp_path))
    monkeypatch.setenv('PRINT_WEB',str(tmp_path))
    assert Config.from_env().owner==387
    monkeypatch.setenv('PRINT_ORIGIN','http://local')
    with pytest.raises(RuntimeError):
        Config.from_env()
    monkeypatch.setenv('PRINT_ORIGIN',Config.origin)
    monkeypatch.setenv('PRINT_HYDRO','https://other.invalid')
    with pytest.raises(RuntimeError):
        Config.from_env()
    limit=auth.Limiter()
    t=100
    monkeypatch.setattr(auth,'monotonic',lambda:t)
    limit.check('job',1)
    with pytest.raises(Failure):
        limit.check('job',1)
    t+=61
    limit.check('job',1)
