import io
import json
import secrets
import subprocess
import sys
import struct
import threading
import tkinter as tk
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from typing import Iterator
from unittest.mock import MagicMock, Mock, patch

import pytest
import win32con
import win32print
import zxingcpp
from PIL import Image

from printer import client, windows, wizard, workflow
from printer.client import Client, StationError
from printer.workflow import Profile, Work, decode

P=Profile('一楼打印室','10.10.31.81','HP Laser 101-105',secrets.token_urlsafe(48))
P2=replace(P,queue='备用打印机',label='备用',key=secrets.token_urlsafe(48))
TEST_CODE='ABCD-2345-6789'


@pytest.fixture
def agent(monkeypatch: pytest.MonkeyPatch) -> Client:
    monkeypatch.setattr(client,'owns',lambda addr:addr==P.ip)
    monkeypatch.setattr(client.ssl,'create_default_context',Mock())
    monkeypatch.setattr(windows,'status',Mock(return_value='ready'))
    monkeypatch.setattr(windows,'print_work',Mock())
    monkeypatch.setattr(windows,'save',Mock())
    return Client(P,threading.Event(),Mock())


@pytest.fixture
def work() -> Work:
    raw=io.BytesIO()
    with Image.new('L',(2480,3508),255) as img:
        img.paste(0,(0,0,50,50))
        img.save(raw,'JPEG')
    return Work(1,'a'*32,False,False,'A4',False,600,False,1,'none',[raw.getvalue()])


def serialize(work: Work) -> bytes:
    info=dict(manual=work.manual,job=work.job,back=work.back,faces=len(work.frames),ticket=work.ticket,queue=P.queue,
              settings=dict(paper=work.paper,toner=work.toner,copies=work.copies,quality=work.quality,
                            duplex=work.edge,landscape=work.landscape))
    return b''.join(struct.pack('>I',len(i))+i for i in [json.dumps(info).encode(),*work.frames])


def test_encrypted_profiles(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path=tmp_path/'protected.dat'
    monkeypatch.setattr(windows,'STORE',path)
    assert windows.load() is None
    windows.save(P)
    assert P.key.encode() not in path.read_bytes()
    assert windows.load()==P
    windows.save(P2)
    assert windows.profiles()==[P2,P]
    windows.save(P)
    assert windows.profiles()==[P,P2]
    windows.forget(P2)
    assert windows.profiles()==[P]
    path.write_bytes(b'invalid')
    assert windows.load() is None


def test_interfaces(monkeypatch: pytest.MonkeyPatch) -> None:
    assert not workflow.local_address('abc')
    assert not workflow.owns('127.0.0.1')
    get=Mock(return_value=[(None,None,None,None,(ip,0)) for ip in ['192.168.1.1','127.0.0.1',P.ip]])
    monkeypatch.setattr(workflow.socket,'getaddrinfo',get)
    assert workflow.interfaces()==[P.ip,'192.168.1.1']
    get.side_effect=OSError()
    assert workflow.interfaces()==[]
    with patch.object(workflow.socket,'socket',return_value=MagicMock()):
        assert workflow.owns(P.ip)
        item=Profile.new(P.label,P.ip,P.queue,True)
        assert item.binding()==P.binding()
        assert item.key!=P.key and len(item.key)>=43
    with patch.object(workflow.socket,'socket',side_effect=OSError()):
        assert not workflow.owns(P.ip)
    with pytest.raises(ValueError):
        Profile.new('','127.0.0.1','',False)


def test_job_validation(work: Work) -> None:
    body=serialize(work)
    assert decode(body,P.queue)==work
    with pytest.raises(ValueError):
        decode(body,'other')
    for packet in [body[:-1],b'',body+b'ab',serialize(replace(work,back=True)),serialize(replace(work,copies=1000))]:
        with pytest.raises(ValueError):
            decode(packet,P.queue)
    assert list(work.order(False))==[0]
    with work.read_image(0) as img:
        assert img.getpixel((0,0))==0
    front=replace(work,manual=True,frames=work.frames*3,edge='short',copies=2)
    assert list(front.order(True))==[0,2,0,2]
    back=replace(front,back=True,toner=True)
    assert list(back.order(False))==[1,None,1,None]
    assert list(back.order(True))==[None,1,None,1]
    assert back.read_image(1).getpixel((0,0))==255
    assert back.read_image(None).size==(2480,3508)
    assert replace(back,landscape=True).dims()==(297,210)


def test_outbound_only(agent: Client) -> None:
    with patch.object(client.http.client,'HTTPSConnection') as connection:
        con=connection.return_value
        response=con.getresponse.return_value
        response.status=200
        response.read.return_value=json.dumps({'code':TEST_CODE}).encode()
        agent.apply()
        agent.notify.assert_called_with('code',TEST_CODE)
        assert 'Authorization' not in con.request.call_args.args[-1]
        assert connection.call_args.args==('print.syuctacm.cn',443)
        assert connection.call_args.kwargs.get('source_address') is None
        assert connection.call_args.kwargs['context'] is agent.context
        response.status=204
        response.read.return_value=b''
        response.getheader.return_value='1'
        assert agent.poll('ready')==(204,b'',True)
        assert con.request.call_args.args[-1]['Authorization']=='Bearer '+P.key
        response.status=302
        with pytest.raises(StationError):
            agent.poll('ready')
        assert con.close.call_count==3


def test_address_change_stops_before_network(agent: Client) -> None:
    agent.profile=replace(P,ip='10.1.20.33')
    with patch.object(client.http.client,'HTTPSConnection') as connect:
        with pytest.raises(ValueError,match='IP 已更改'):
            agent.poll('ready')
        connect.assert_not_called()


def test_confirmation_and_delivery(agent: Client,work: Work) -> None:
    agent.post=Mock(side_effect=[(202,b'',False),(204,b'',False),(200,serialize(work),True),(200,b'',True)])
    agent.cycle()
    assert not agent.confirmed
    agent.cycle()
    windows.save.assert_called_once_with(P)
    agent.notify.assert_called_with('status','standby')
    agent.cycle()
    windows.print_work.assert_called_once_with(P,work)
    agent.post.assert_called_with('receipt',{'ticket':work.ticket,'sent':True})
    agent.stop.set()
    agent.cycle()
    assert agent.post.call_count==4


def test_receipt_retry_never_reprints(agent: Client,work: Work) -> None:
    agent.post=Mock(side_effect=OSError())
    with patch.object(client.time,'sleep') as pause:
        agent.deliver(work)
    assert agent.post.call_count==4 and pause.call_count==3
    windows.print_work.assert_called_once()
    windows.print_work.side_effect=RuntimeError()
    agent.post=Mock()
    agent.deliver(work)
    agent.post.assert_called_once_with('receipt',{'ticket':work.ticket,'sent':False})
    assert agent.notify.call_args[0][0]=='warning'


@pytest.mark.parametrize('error,retry',[(ValueError(),False),(StationError(401,'expired'),False),
                                       (StationError(500,'retry'),True),(OSError(),True)])
def test_device_errors(agent: Client,error: Exception,retry: bool) -> None:
    agent.poll=Mock(side_effect=error)
    assert agent.once()==retry


def test_run_and_graceful_stop(agent: Client,work: Work) -> None:
    started=threading.Event()
    release=threading.Event()
    trace=[]
    def request(op: str, payload: dict) -> tuple[int,bytes,bool]:
        trace.append(payload.get('status',op))
        if payload.get('status')=='ready':
            started.set()
            assert release.wait(5)
            return 200,serialize(work),True
        return 204,b'',False
    agent.post=request
    thread=threading.Thread(target=agent.run,args=(False,))
    thread.start()
    assert started.wait(5)
    agent.stop.set()
    assert thread.is_alive()
    release.set()
    thread.join(timeout=5)
    assert not thread.is_alive()
    assert trace==['ready','receipt','stopped']
    windows.print_work.assert_called_once()


def test_deadline_and_save_warning(agent: Client) -> None:
    agent.apply=Mock()
    agent.poll=Mock(side_effect=[(202,b'',False),(204,b'',True),(204,b'',False)])
    windows.save.side_effect=OSError()
    def wait(_s: int) -> None:
        if agent.confirmed:
            agent.stop.set()
    agent.stop.wait=wait
    agent.run(True)
    assert agent.confirmed
    assert [c[0][0] for c in agent.notify.call_args_list]==['paired','save-error','status']
    assert agent.poll.call_count==3


def test_expired_code(agent: Client) -> None:
    agent.apply=Mock()
    agent.poll=Mock(side_effect=StationError(401,'revoked'))
    agent.run(True)
    assert '配对码已失效' in agent.notify.call_args[0][1]
    windows.save.assert_not_called()


def test_run_faults(agent: Client) -> None:
    for err in [OSError(),StationError(409,'rebind'),RuntimeError()]:
        agent.apply=Mock(side_effect=err)
        agent.run(True)
        assert agent.notify.call_args[0][0]=='error'
    agent.apply=Mock()
    agent.once=Mock(return_value=False)
    agent.run(True)
    agent.once.assert_called_once()


def test_printer_filters_and_status(monkeypatch: pytest.MonkeyPatch) -> None:
    rows=[dict(pPrinterName=n,pPortName=p) for n,p in [(P2.queue,'USB002'),(P.queue,'USB001'),
          ('Fax','FAX:'),('Print to PDF','local'),('virtual','PORTPROMPT:')]]
    monkeypatch.setattr(win32print,'EnumPrinters',Mock(return_value=rows))
    assert windows.printers()==[P.queue,P2.queue]
    handle=Mock()
    monkeypatch.setattr(win32print,'OpenPrinter',handle)
    monkeypatch.setattr(win32print,'ClosePrinter',Mock())
    for flag,expected in [('OFFLINE','offline'),('PAUSED','paused'),('PAPER_OUT','error'),('','ready')]:
        status=getattr(win32print,'PRINTER_STATUS_'+flag,0)
        monkeypatch.setattr(win32print,'GetPrinter',Mock(return_value={'Status':status,'Attributes':0}))
        assert windows.status(P.queue)==expected
    handle.side_effect=windows.pywintypes.error(2,'OpenPrinter','Test')
    assert windows.status(P.queue)=='no_queue'


def test_per_job_devmode(monkeypatch: pytest.MonkeyPatch,work: Work) -> None:
    mode=Mock(Fields=0)
    monkeypatch.setattr(win32print,'OpenPrinter',Mock())
    monkeypatch.setattr(win32print,'GetPrinter',Mock(return_value={'pDevMode':mode}))
    monkeypatch.setattr(windows,'printers',lambda:[P.queue])
    monkeypatch.setattr(win32print,'ClosePrinter',Mock())
    properties=Mock(return_value=1)
    monkeypatch.setattr(win32print,'DocumentProperties',properties)
    result=windows.mode_for(P.queue,work)
    assert result.Copies==1 and result.Duplex==win32con.DMDUP_SIMPLEX
    properties.return_value=-1
    with pytest.raises(ValueError):
        windows.mode_for(P.queue,work)


def test_mock_spooler(monkeypatch: pytest.MonkeyPatch,work: Work) -> None:
    dc=MagicMock()
    caps={win32con.PHYSICALWIDTH:2480,win32con.PHYSICALHEIGHT:3508,win32con.PHYSICALOFFSETX:50,
          win32con.PHYSICALOFFSETY:50,win32con.LOGPIXELSX:300,win32con.LOGPIXELSY:300}
    dc.GetDeviceCaps.side_effect=caps.__getitem__
    monkeypatch.setattr(windows,'mode_for',Mock())
    monkeypatch.setattr(windows.win32gui,'CreateDC',Mock())
    monkeypatch.setattr(windows.win32ui,'CreateDCFromHandle',Mock(return_value=dc))
    dib=Mock()
    monkeypatch.setattr(windows.ImageWin,'Dib',dib)
    windows.print_work(P,work)
    assert dib.return_value.draw.call_args.args[1]==(-50,-50,2430,3458)
    dc.EndDoc.assert_called_once()
    dc.DeleteDC.assert_called_once()
    dc.EndPage.side_effect=OSError()
    with pytest.raises(OSError):
        windows.print_work(P,work)
    dc.AbortDoc.assert_called_once()
    caps[win32con.PHYSICALWIDTH]=300
    with pytest.raises(ValueError):
        windows.bounds(dc,work)


@pytest.mark.parametrize('scale',[1.0,1.5,2.0])
def test_qr(scale: float) -> None:
    with Image.open(io.BytesIO(wizard.pairing_qr(TEST_CODE,scale))) as qr:
        assert zxingcpp.read_barcode(qr.convert('L')).text==workflow.ORIGIN+'/#bind/'+TEST_CODE
    with pytest.raises(ValueError):
        wizard.pairing_qr('../example',1)


@pytest.fixture(scope='module')
def ui_host() -> Iterator[tk.Tk]:
    # Tk 只能有一个主解释器。每个用例使用独立的子窗口及状态。
    app=tk.Tk()
    app.withdraw()
    try:
        yield app
    finally:
        app.destroy()


@contextmanager
def hidden(host: tk.Tk) -> Iterator[wizard.Wizard]:
    root=tk.Toplevel(host)
    root.withdraw()
    try:
        yield wizard.Wizard(root,True)
    finally:
        for callback in root.tk.call('after','info'):
            root.after_cancel(callback)
        root.destroy()


def test_wizard_headless() -> None:
    subprocess.run([sys.executable,'-X','utf8','-m','printer.wizard','--self-test'],check=True,timeout=30)


def test_wizard_selection(ui_host: tk.Tk,monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(windows,'load',Mock(return_value=None))
    monkeypatch.setattr(windows,'printers',Mock(side_effect=OSError()))
    monkeypatch.setattr(windows,'profiles',Mock(return_value=[]))
    monkeypatch.setattr(wizard,'interfaces',Mock(return_value=[]))
    monkeypatch.setattr(wizard.messagebox,'askokcancel',Mock(return_value=False))
    with hidden(ui_host) as ui:
        ui.test=False
        ui.saved()
        assert '未找到' in ui.message.get()
        windows.printers=Mock(return_value=['HP'])
        ui.choose()
        assert '未识别' in ui.message.get()
        ui.thread=Mock()
        ui.thread.is_alive.return_value=True
        ui.next()
        assert '上一条' in ui.message.get()
        ui.step=3
        ui.close()
        assert not ui.stopping
        ui.stopping=True
        ui.close()
        ui.back()
        assert not ui.abort.is_set()


def test_warning_survives_first_job(ui_host: tk.Tk,agent: Client,work: Work) -> None:
    windows.save.side_effect=OSError()
    agent.post=Mock(side_effect=[(200,serialize(work),True),(200,b'',True)])
    with hidden(ui_host) as ui:
        ui.profile=P
        agent.notify=lambda kind,text:ui.events.put((ui.abort,kind,text))
        agent.cycle()
        ui.flush()
        assert ui.step==3
        assert '本机保存失败' in ui.storage_warning.get()
        assert '已交给 Windows' in ui.message.get()


def test_wizard_screens(ui_host: tk.Tk,monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(windows,'profiles',lambda:[P,P2])
    monkeypatch.setattr(wizard,'Client',Mock())
    monkeypatch.setattr(workflow,'owns',lambda ip:ip==P.ip)
    with hidden(ui_host) as ui:
        assert ui.step==1
        ui.name.set('')
        ui.next()
        assert ui.message.get()
        ui.name.set(P.label)
        ui.next()
        assert ui.step==2
        ui.thread.join(timeout=2)
        for kind,text in [('code',TEST_CODE),('paired',P.label),('status','ready'),('warning','test'),
                          ('printing','发送'),('error','失败')]:
            ui.events.put((ui.abort,kind,text))
            ui.flush()
        assert ui.step==3 and '失败' in ui.message.get()
        ui.back()
        assert ui.step==1
        ui.saved()
        toggle=next(w for w in ui.main.winfo_children() if isinstance(w,tk.Checkbutton))
        toggle.invoke()
        ui.footer.winfo_children()[2].invoke()
        assert ui.step==3 and not ui.profile.reverse and ui.profile.key==P.key
        ui.thread.join(timeout=2)
        ui.back()
        ui.thread=Mock()
        ui.thread.is_alive.return_value=True
        ui.back()
        assert ui.stopping
        ui.thread.is_alive.return_value=False
        ui.wait_for_stop(False)
        assert not ui.stopping and ui.step==1
        ui.root.update_idletasks()
