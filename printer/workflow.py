import io
import ipaddress
import json
import secrets
import socket
from dataclasses import dataclass
from struct import unpack_from
from typing import Iterator

from PIL import Image

ORIGIN = 'https://print.syuctacm.cn'
MAX_BYTES = 81 * 1024 * 1024
PAPERS = {'A4':(210,297), 'A5':(148,210), 'B5':(182,257), 'Letter':(216,279)}


def check(ok: object, msg: str = '收到的任务格式无效。') -> None:
    if not ok:
        raise ValueError(msg)


def local_address(ip: str) -> bool:
    try:
        addr=ipaddress.IPv4Address(ip)
        return any(addr in ipaddress.ip_network(n) for n in ('10.0.0.0/8','192.168.0.0/16','172.16.0.0/12'))
    except ValueError:
        return False


def interfaces() -> list[str]:
    try:
        addresses={info[4][0] for info in socket.getaddrinfo(socket.gethostname(),None,socket.AF_INET)}
        def order(ip: str) -> tuple[bool,bool,bool,str]:
            return ip!='10.10.31.81',not ip.startswith('10.10.'),not ip.startswith('192.168.'),ip
        return sorted((ip for ip in addresses if local_address(ip)),key=order)
    except OSError:
        return []


def owns(ip: str) -> bool:
    if not local_address(ip):
        return False
    try:
        # 绑定临时本机地址以核对网卡，不监听端口，也不连接其他内网主机。
        with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as sock:
            sock.bind((ip,0))
        return True
    except OSError:
        return False


@dataclass(frozen=True)
class Profile:
    label: str
    ip: str
    queue: str
    key: str
    reverse: bool = True

    def binding(self) -> dict:
        return {'ip':self.ip,'port':'443','queue':self.queue}

    @staticmethod
    def new(label: str, ip: str, queue: str, reverse: bool) -> 'Profile':
        check(1<=len(label.strip())<=64 and label.isprintable() and not any(c in label for c in '<>\\/'),'请填写有效的设备名称。')
        check(1<=len(queue.strip())<=80 and not any(c in queue for c in '<>\\/'),'请选择本机打印机。')
        check(owns(ip),'所选内网 IP 不在本机网卡上，请检查网络连接。')
        return Profile(label.strip(),ip,queue,secrets.token_urlsafe(48),reverse)


def section(packet: bytes, pos: int, limit: int) -> tuple[bytes,int]:
    check(pos+4<=len(packet))
    size,=unpack_from('>I',packet,pos)
    end=pos+4+size
    check(0<size<=limit and end<=len(packet))
    return packet[pos+4:end],end


@dataclass
class Work:
    job: int
    ticket: str
    manual: bool
    back: bool
    paper: str
    landscape: bool
    quality: int
    toner: bool
    copies: int
    edge: str
    frames: list[bytes]

    def order(self, reverse: bool) -> Iterator[int | None]:
        count=len(self.frames)
        if not self.manual:
            sequence=list(range(count))
        elif not self.back:
            sequence=list(range(0,count,2))
        else:
            # 奇数面最后一张也必须走纸，否则后一份的正反面可能错位。
            sequence=[i if i<count else None for i in range(1,count+1,2)]
            if reverse:
                sequence.reverse()
        for _ in range(self.copies):
            yield from sequence

    def dims(self) -> tuple[int,int]:
        w,h=PAPERS[self.paper]
        return (h,w) if self.landscape else (w,h)

    def read_image(self, index: int | None) -> Image.Image:
        w,h=self.dims()
        size=(round(w*300/25.4),round(h*300/25.4))
        if index is None:
            return Image.new('L',size,255)
        with Image.open(io.BytesIO(self.frames[index]),formats=['JPEG']) as img:
            check(all(abs(v-n)<=1 for v,n in zip(img.size,size)))
            gray=img.convert('L')
        if self.toner:
            gray=gray.point([min(255,round(35+220*i/255)) for i in range(256)])
        if self.back and ((self.edge=='short')!=self.landscape):
            gray=gray.transpose(Image.Transpose.ROTATE_180)
        return gray


def decode(packet: bytes, queue: str) -> Work:
    check(4<len(packet)<=MAX_BYTES)
    meta, pos=section(packet,0,8192)
    header=json.loads(meta)
    check(type(header) is dict and header.get('queue')==queue,'任务指定的队列与本机不一致。')
    options=header['settings']
    check(type(options) is dict and options['paper'] in PAPERS and options['quality'] in (600,1200))
    check(all(type(val) is bool for val in [header['manual'],header['back'],options['landscape'],options['toner']]))
    check(type(header['job']) is int and header['job']>0)
    check(type(header['ticket']) is str and 24<=len(header['ticket'])<=64)
    count=header['faces']
    copies=options['copies']
    check(type(count) is int and 1<=count<=500 and type(copies) is int and 1<=copies<=999)
    check(options['duplex'] in ('none','long','short'))
    check(header['manual']==(options['duplex']!='none' and count>1))
    check(not header['back'] or header['manual'])
    check(copies*((count+1)//2 if header['manual'] else count)<=1000)
    frames=[]
    for _ in range(count):
        raw,pos=section(packet,pos,12*1024*1024)
        frames.append(raw)
    check(pos==len(packet))
    return Work(header['job'],header['ticket'],header['manual'],header['back'],options['paper'],
                options['landscape'],options['quality'],options['toner'],copies,options['duplex'],frames)
