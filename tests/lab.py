"""Test-only loopback provider. It never connects to Hydro or dispatches a Windows job."""
import socket
import sys
import tempfile
import threading
from pathlib import Path

import uvicorn
from fastapi.staticfiles import StaticFiles

ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT))
from server.app import create
from server.config import Config, require
from server.models import Identity, Login


class SampleAccounts:
    async def verify(self, entry: Login) -> Identity:
        accounts={'队长':387,'集训队员':77,'资料读者':78}
        require(entry.username in accounts and entry.password.get_secret_value()=='local-fixture','账号或密码无效。',401)
        return Identity(uid=accounts[entry.username],name=entry.username)


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp, socket.socket(socket.AF_INET,socket.SOCK_STREAM) as sock:
        sock.bind(('127.0.0.1',0))
        endpoint='http://127.0.0.1:'+str(sock.getsockname()[1])
        cfg=Config(Path(tmp),ROOT/'dist'/'printer',origin=endpoint)
        app=create(cfg,SampleAccounts())
        app.mount('/',StaticFiles(directory=ROOT/'dist/site',html=True))
        server=uvicorn.Server(uvicorn.Config(app,log_level='error',access_log=False))
        def stop() -> None:
            sys.stdin.readline()
            server.should_exit=True
        threading.Thread(target=stop,daemon=True).start()
        sock.listen()
        print(endpoint,flush=True)
        server.run(sockets=[sock])


if __name__=='__main__':
    main()
