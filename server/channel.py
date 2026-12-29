"""The public release format is shared by the service and Windows companion."""
import base64
import hashlib
import json
import re
from dataclasses import asdict, dataclass
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from .signing_key import PUBLIC_KEY

CURRENT = '1.1.0'
PRODUCT = 'SYUCT-ACM-Printer.exe'
CHANNEL = 'print.syuctacm.cn/windows-x64/stable/v1'
MAX_SIZE = 64 * 1024**2
MANIFEST = 'signed-release.json'
INVALID = '打印端更新包未通过校验，已保留当前版本。'


def version_tuple(value: str) -> tuple[int, ...]:
    part = r'(?:0|[1-9][0-9]{0,3})'
    if not isinstance(value, str) or not re.fullmatch(part + r'(?:\.' + part + '){2}', value):
        raise ValueError(INVALID)
    return tuple(int(v) for v in value.split('.'))


@dataclass(frozen=True)
class Release:
    version: str
    size: int
    sha256: str

    def __post_init__(self) -> None:
        version_tuple(self.version)
        if type(self.size) is not int or not 0 < self.size <= MAX_SIZE:
            raise ValueError(INVALID)
        if not isinstance(self.sha256, str) or not re.fullmatch('[0-9a-f]{64}', self.sha256):
            raise ValueError(INVALID)

    def canonical(self) -> bytes:
        return json.dumps(dict(asdict(self), channel=CHANNEL, product=PRODUCT),
                          sort_keys=True, separators=(',', ':')).encode('ascii')

    def signed(self, signature: bytes) -> bytes:
        return json.dumps(dict(json.loads(self.canonical()), signature=base64.b64encode(signature).decode('ascii')),
                          sort_keys=True, separators=(',', ':')).encode('ascii')

    @classmethod
    def read(cls, raw: bytes) -> 'Release':
        if len(raw) > 2048:
            raise ValueError(INVALID)
        try:
            data = json.loads(raw)
            record = cls(data['version'], data['size'], data['sha256'])
            signature = base64.b64decode(data['signature'], validate=True)
            if record.signed(signature) != raw:
                raise ValueError(INVALID)
            Ed25519PublicKey.from_public_bytes(PUBLIC_KEY).verify(signature, record.canonical())
            return record
        except (ValueError, KeyError, InvalidSignature, TypeError, RecursionError) as exc:
            raise ValueError(INVALID) from exc

    def verify_file(self, path: Path) -> None:
        if path.is_symlink() or not path.is_file() or path.stat().st_size != self.size:
            raise ValueError(INVALID)
        with path.open('rb') as file:
            if hashlib.file_digest(file, 'sha256').hexdigest() != self.sha256:
                raise ValueError(INVALID)
