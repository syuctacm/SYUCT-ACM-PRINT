import ipaddress
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from .config import require

PAPERS = {'A4':(210,297), 'A5':(148,210), 'B5':(182,257), 'Letter':(216,279)}
ACTIVE = ('waiting','printing','turn','uncertain')
MAX_UPLOAD = 80 * 1024 * 1024
MAX_FRAME = 12 * 1024 * 1024


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)


class Login(Input):
    username: str = Field(min_length=1, max_length=128)
    password: SecretStr = Field(min_length=1, max_length=1024)
    tfa: str = Field(default='', pattern=r'^(?:[0-9]{6,8})?$')


class Identity(BaseModel):
    model_config = ConfigDict(extra='ignore',strict=True)
    uid: int = Field(gt=0,le=2147483647)
    name: str = Field(min_length=1,max_length=128)


class Binding(Input):
    ip: str
    port: Literal['443']
    queue: str = Field(min_length=1,max_length=80)

    @field_validator('ip')
    @classmethod
    def local(cls, value: str) -> str:
        address = ipaddress.IPv4Address(value)
        if not any(address in ipaddress.ip_network(net) for net in ['10.0.0.0/8','192.168.0.0/16','172.16.0.0/12']):
            raise ValueError('Private LAN addresses only')
        return str(address)


    @field_validator('queue')
    @classmethod
    def safe_queue(cls, value: str) -> str:
        if not value.strip() or re.search(r'[\x00-\x1f<>\\/]',value):
            raise ValueError('Invalid queue name')
        return value.strip()


class Settings(Input):
    paper: Literal['A4','A5','B5','Letter']
    landscape: bool
    duplex: Literal['none','long','short']
    copies: int = Field(ge=1,le=999)
    nup: Literal[1,2,4,6,9,16]
    range: str = Field(max_length=240)
    quality: Literal[600,1200]
    toner: bool
    scaleMode: Literal['fit','actual','custom']
    scalePercent: int = Field(ge=25,le=400)

    @field_validator('quality','nup',mode='before')
    @classmethod
    def only_integers(cls, value: int) -> int:
        if type(value) is not int:
            raise ValueError('Integer required')
        return value

    def dimensions(self) -> tuple[int,int]:
        w,h = PAPERS[self.paper]
        wh = (h,w) if self.landscape else (w,h)
        return tuple(round(x * 300 / 25.4) for x in wh)

    def count(self, pages: int) -> int:
        if not self.range.strip():
            return pages
        selected: set[int] = set()
        for part in self.range.replace('，',',').split(','):
            match = re.fullmatch(r'([0-9]+)(?:\s*[-–—]\s*([0-9]+))?',part.strip())
            require(match,'页码范围格式无效。')
            start = int(match[1])
            end = int(match[2] or match[1])
            require(1 <= start <= end <= pages,'页码范围超出文档。')
            selected.update(range(start,end+1))
        return len(selected)


class Submission(Input):
    uid: int = Field(gt=0,le=2147483647)
    name: str = Field(min_length=1,max_length=256)
    pages: int = Field(ge=1,le=500)
    settings: Settings
    requestId: str = Field(pattern=r'^[0-9a-f-]{36}$')
    deviceVersion: int = Field(ge=0)

    @field_validator('name')
    @classmethod
    def safe_name(cls, value: str) -> str:
        if not value.strip() or re.search(r'[\x00-\x1f\\/\u202a-\u202e\u2066-\u2069]',value):
            raise ValueError('Invalid file name')
        return value

    @property
    def faces(self) -> int:
        nup = self.settings.nup
        return (self.settings.count(self.pages)+nup-1)//nup

    @property
    def manual(self) -> bool:
        return self.settings.duplex != 'none' and self.faces > 1

    @property
    def sheets(self) -> int:
        return ((self.faces+1)//2 if self.manual else self.faces) * self.settings.copies


class Toggle(Input):
    enabled: bool
