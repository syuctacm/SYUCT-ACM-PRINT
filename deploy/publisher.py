"""Offline release signing. Only a public verification key goes into application packages."""
import base64
import os
import sys
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / 'server' / 'signing_key.py'
NAME = 'SYUCT-ACM-Printer stable / publisher'


def location() -> Path:
    return Path(os.environ['LOCALAPPDATA']) / 'SYUCT-ACM-Build' / 'print-signing.dpapi'


def read_key() -> Ed25519PrivateKey:
    supplied = os.environ.get('SYUCT_PRINT_SIGNING_KEY')
    if supplied:
        return Ed25519PrivateKey.from_private_bytes(base64.b64decode(supplied, validate=True))
    import win32crypt
    description, value = win32crypt.CryptUnprotectData(location().read_bytes(), None, None, None, 1)
    if description != NAME:
        raise ValueError('Incorrect release key description.')
    return Ed25519PrivateKey.from_private_bytes(value)


def initialize() -> None:
    # 首次引导必须显式运行，日常构建永远不能意外换掉已发给设备的公钥。
    if PUBLIC.exists():
        raise ValueError('A verification key is already pinned.')
    if not os.environ.get('SYUCT_PRINT_SIGNING_KEY') and not location().exists():
        import win32crypt
        key = Ed25519PrivateKey.generate()
        secret = win32crypt.CryptProtectData(key.private_bytes_raw(), NAME, None, None, None, 1)
        location().parent.mkdir(exist_ok=True, parents=True)
        with location().open('xb') as file:
            file.write(secret)
    verification = read_key().public_key().public_bytes_raw()
    with PUBLIC.open('x', encoding='ascii', newline='\n') as file:
        file.write('"""Public Ed25519 verification key for Windows print companion releases."""\n')
        file.write("PUBLIC_KEY = bytes.fromhex('" + verification.hex() + "')\n")


def release(exe: Path) -> None:
    from server.channel import CURRENT, PUBLIC_KEY, Release
    key = read_key()
    if key.public_key().public_bytes_raw() != PUBLIC_KEY:
        raise ValueError('Release signing identity does not match the pinned public key.')
    import hashlib
    payload = Release(CURRENT, exe.stat().st_size, hashlib.sha256(exe.read_bytes()).hexdigest())
    manifest = payload.signed(key.sign(payload.canonical()))
    if Release.read(manifest) != payload:
        raise ValueError('Invalid release signature.')
    payload.verify_file(exe)
    (exe.parent / 'signed-release.json').write_bytes(manifest)
    (ROOT / 'deploy' / 'client.sha256').write_text(payload.sha256 + '\n', encoding='ascii')
    print('Verified signed release', payload.version, payload.sha256, exe.name)


if __name__ == '__main__':
    if sys.argv[1:] != ['--initialize']:
        raise SystemExit('Use build_client.py for normal releases.')
    try:
        initialize()
        print('Print companion publisher initialized. Public verification key pinned.')
    except Exception as exc:
        raise SystemExit('Unable to initialize publisher: ' + type(exc).__name__) from None
