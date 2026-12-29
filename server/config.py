import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse


@dataclass(frozen=True)
class Config:
    data: Path
    public: Path
    origin: str = 'https://print.syuctacm.cn'
    owner: int = 387
    default_ip: str = '10.10.31.81'
    default_port: int = 443
    queue: str = 'HP Laser 101-105'
    lifetime: int = 43200
    sheet_limit: int = 1000
    retention: int = 86400
    hydro: str = 'https://oj.syuctacm.cn'

    @classmethod
    def from_env(cls) -> 'Config':
        cfg = cls(
            data=Path(os.environ['PRINT_DATA']), public=Path(os.environ['PRINT_WEB']),
            origin=os.getenv('PRINT_ORIGIN',cls.origin), owner=int(os.getenv('PRINT_OWNER',str(cls.owner))),
            default_ip=os.getenv('PRINT_IP',cls.default_ip), queue=os.getenv('PRINT_QUEUE',cls.queue),

            hydro=os.getenv('PRINT_HYDRO',cls.hydro),
            sheet_limit=int(os.getenv('PRINT_SHEET_LIMIT',str(cls.sheet_limit))),
        )
        parsed = urlparse(cfg.origin)
        if parsed.scheme != 'https' or not parsed.hostname or cfg.owner <= 0 or cfg.sheet_limit <= 0:
            raise RuntimeError('Invalid site configuration')
        if cfg.hydro != cls.hydro:
            raise RuntimeError('Unexpected Hydro issuer')
        return cfg


class Failure(Exception):
    def __init__(self, code: int, message: str):
        self.code = code
        self.message = message
        super().__init__(message)


def require(condition: object, message: str, code: int = 400) -> None:
    if not condition:
        raise Failure(code,message)
