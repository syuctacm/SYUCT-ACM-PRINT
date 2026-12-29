import http.client
import json
import ssl
import time
from threading import Event
from typing import Callable
from urllib.parse import urlsplit

from server.channel import CURRENT, MAX_SIZE

from . import windows
from .updater import Updater
from .workflow import MAX_BYTES, ORIGIN, Profile, Work, check, decode, owns

Update = Callable[[str,str],None]


class StationError(RuntimeError):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status=status


class Client:
    def __init__(self, profile: Profile, stop: Event, notify: Update):
        self.profile=profile
        self.stop=stop
        self.notify=notify
        self.context=ssl.create_default_context()
        self.confirmed=False
        self.pairing=False
        self.previous: Profile | None = None
        self.offer=''
        self.saved=False
        self.restarting=False
        self.updater=Updater(self.fetch_update,self.begin_update,lambda k,v:self.notify(k,v))

    def post(self, name: str, data: dict) -> tuple[int,bytes,bool]:
        ip=self.profile.ip
        check(owns(ip),'此电脑的 IP 已更改，请重新选择网卡。')
        # 配对地址必须仍在本机。让 Windows 为 HTTPS 选择出口，以兼容 IPv6 和虚拟网卡。
        timeout=4 if data.get('status')=='stopped' else 25
        con=http.client.HTTPSConnection(urlsplit(ORIGIN).hostname,443,timeout=timeout,context=self.context)
        headers={'Content-Type':'application/json','User-Agent':'SYUCT-ACM-Printer/'+CURRENT}
        if name!='pair':
            headers['Authorization']='Bearer '+self.profile.key
        try:
            con.request('POST','/api/device/'+name,json.dumps(data,ensure_ascii=False).encode(),headers)
            res=con.getresponse()
            limit={'update/package':MAX_SIZE,'update/manifest':2048,'poll':MAX_BYTES}.get(name,8192)
            raw=res.read(limit+1)
            check(len(raw)<=limit)
            if res.status not in (200,202,204):
                msg={401:'设备信任已撤销，请重新配对。',403:'配对授权无效。',409:'设备配置已变更，请核对绑定。',
                     422:'设备名或队列名格式不正确。',429:'配对请求过多，请稍后再试。'}.get(res.status,'暂时无法连接打印站。')
                if name=='reconnect' and res.status==409:
                    msg='无法更改设备，请核对未完成的任务、原绑定和目标队列。'
                raise StationError(res.status,msg)
            if name=='poll':
                self.offer=res.getheader('X-Print-Update') or ''
            return res.status,raw,res.getheader('X-Print-Active')=='1'
        finally:
            con.close()

    def apply(self) -> None:
        p=self.profile
        _,raw,_=self.post('pair',{'binding':p.binding(),'label':p.label,'key':p.key})
        code=json.loads(raw)['code']
        check(isinstance(code,str) and len(code)==14)
        self.notify('code',code)

    def poll(self, status: str) -> tuple[int,bytes,bool]:
        return self.post('poll',{'binding':self.profile.binding(),'status':status,
                                 'version':CURRENT,'updateStage':self.updater.stage})

    def fetch_update(self, op: str, version: str) -> bytes:
        check(op in ('manifest','package'))
        status,raw,_=self.post('update/'+op,{'version':version})
        check(status==200)
        return raw

    def begin_update(self, version: str) -> bool:
        if self.stop.is_set() or not windows.queue_idle(self.profile.queue):
            return False
        try:
            status,_,_=self.post('update/begin',{'version':version})
            return status==204 and not self.stop.is_set()
        except StationError as exc:
            if exc.status!=409:
                raise
            return False

    def reconnect(self, previous: Profile) -> None:
        request={'previous':previous.binding(),'binding':self.profile.binding(),'label':self.profile.label}
        status,_,_=self.post('reconnect',request)
        check(status==200)
        self.previous=None

    def deliver(self, work: Work) -> None:
        self.notify('printing',f'正在提交任务 {work.job} 到 Windows 打印队列…')
        success=False
        try:
            windows.print_work(self.profile,work)
            success=True
        except Exception:
            self.notify('warning',f'任务 {work.job} 提交异常，请联系管理员核对。')
        for delay in (0,3,8,15):
            if delay:
                time.sleep(delay)
            try:
                self.post('receipt',{'ticket':work.ticket,'sent':success})
                if success:
                    self.notify('delivered',f'任务 {work.job} 已交给 Windows，请核对实际出纸。')
                return
            except (StationError,OSError,http.client.HTTPException):
                continue
        self.notify('warning',f'任务 {work.job} 回执未送达。请核对后联系管理员，勿重复提交。')

    def cycle(self) -> None:
        status=windows.status(self.profile.queue)
        if not owns(self.profile.ip):
            self.notify('warning','等待原网卡恢复。IP 已变化可点「更换设备」沿用信任。正在重试…')
            return
        if self.stop.is_set():
            return
        if self.previous:
            self.reconnect(self.previous)
        code,packet,active=self.poll(status)
        if code==202:
            return
        if not self.confirmed:
            self.confirmed=True
            self.notify('paired',self.profile.label)
            try:
                windows.save(self.profile)
                self.saved=True
            except Exception:
                self.notify('save-error','本机保存失败，重启后可能需要重新配对或重设背面顺序。')
        if packet:
            task=decode(packet,self.profile.queue)
            self.deliver(task)
        else:
            self.notify('status',status if active else 'standby')
        if not self.stop.is_set() and self.updater.tick(self.offer,not packet and status!='busy',self.saved):
            self.restarting=True
            self.stop.set()

    def run(self, new: bool) -> None:
        try:
            self.pairing=new
            if new:
                self.apply()
            # 待配对的有效期由服务端判定，不能漏掉截止前最后一秒的授权。
            while not self.stop.is_set():
                if not self.once():
                    break
                self.stop.wait(5 if self.confirmed else 3)
        except (OSError,http.client.HTTPException):
            self.notify('error','无法通过 HTTPS 连接打印站，请检查网卡、网络和系统时间。')
        except (ValueError,StationError) as exc:
            self.notify('error',str(exc))
        except Exception:
            self.notify('error','无法初始化打印端，请检查 Windows 打印服务。')
        finally:
            # 等待已领取的任务和回执结束，再撤销未确认的配对码或报告离线。
            self.updater.close()
            if self.stop.is_set() and not self.restarting:
                try:
                    self.poll('stopped')
                except (OSError,http.client.HTTPException,ValueError,StationError):
                    pass

    def once(self) -> bool:
        try:
            self.cycle()
            return True
        except StationError as exc:
            if exc.status in (401,403,409,422):
                expired=self.pairing and not self.confirmed and exc.status==401
                if exc.status==401 and not expired:
                    self.notify('revoked',str(exc))
                else:
                    self.notify('error','配对码已失效，请重新生成。' if expired else str(exc))
                return False
        except (OSError,http.client.HTTPException):
            pass
        except (KeyError,TypeError,ValueError):
            self.notify('error','网卡或任务信息无效，请检查 IP 和系统队列。')
            return False
        self.notify('warning','与打印站连接中断，正在重试…')
        return True
