from collections import defaultdict, deque
from contextlib import suppress
from time import monotonic

import httpx
from pydantic import ValidationError

from .config import Failure, require
from .database import digest
from .models import Identity, Login


class Limiter:
    """Single ASGI event loop, no long-lived account or IP data."""

    def __init__(self) -> None:
        self.hits: dict[str, deque] = defaultdict(deque)

    def check(self, key: str, limit: int, seconds: int = 60) -> None:
        ts = monotonic()
        if len(self.hits)>4096:
            self.hits = defaultdict(deque,{k:q for k,q in self.hits.items() if q and q[-1]>ts-600})
        require(key in self.hits or len(self.hits)<8192,'请求较多，请稍后再试。',429)
        q = self.hits[key]
        while q and q[0]<=ts-seconds:
            q.popleft()
        require(len(q)<limit,'操作过于频繁，请稍后再试。',429)
        q.append(ts)

    def login(self, ip: str, name: str) -> None:
        self.check('ip:'+ip,15)
        self.check('account:'+digest(name.strip().casefold()),5)


def valid_response(res: httpx.Response) -> dict:
    if res.status_code==429:
        raise Failure(429,'SYUCT-OJ 登录请求过多，请稍后再试。')
    if res.status_code>=500:
        raise Failure(503,'SYUCT-OJ 认证服务暂时不可用。')
    if res.is_redirect:
        return {}
    try:
        data = res.json()
    except (ValueError,UnicodeDecodeError):
        data = {}
    if not isinstance(data,dict) or res.status_code!=200 or data.get('error'):
        raise Failure(401,'登录失败，请检查 SYUCT 用户名、密码和动态验证码。')
    return data


class Hydro:
    """Use a separate short-lived Hydro login per request. No OJ cookie reaches the browser."""

    def __init__(self, origin: str, transport: httpx.AsyncBaseTransport | None = None):
        self.origin = origin
        self.transport = transport

    async def verify(self, entry: Login) -> Identity:
        headers = {'Accept':'application/json','Referer':self.origin+'/login','Origin':self.origin,
                   'User-Agent':'SYUCT-ACM Print/1.0'}
        try:
            async with httpx.AsyncClient(base_url=self.origin,headers=headers,transport=self.transport,
                                         timeout=10,trust_env=False,follow_redirects=False) as client:
                return await self._verify(client,entry)
        except (httpx.HTTPError,ValidationError,TypeError,ValueError) as exc:
            raise Failure(503,'暂时无法通过 SYUCT-OJ 验证身份，请稍后再试。') from exc

    async def _verify(self, client: httpx.AsyncClient, entry: Login) -> Identity:
        fields = {'uname':entry.username.strip(),'password':entry.password.get_secret_value(),'rememberme':'false'}
        if entry.tfa:
            fields['tfa'] = entry.tfa
        login = await client.post('/login',data=fields)
        valid_response(login)
        require('sid' in client.cookies,'账号验证失败，请核对密码和动态验证码。',401)
        try:
            current = valid_response(await client.get('/home/settings/preference')).get('current')
            require(isinstance(current,dict) and bool(current.get('_id')),'SYUCT-OJ 未返回有效的账号信息。',401)
            # 只读取这两个字段，OJ 的权限和个人资料均不进入打印站。
            return Identity(uid=current.get('_id'),name=current.get('uname'))
        finally:
            with suppress(httpx.HTTPError):
                await client.post('/logout',data={},timeout=4)
            client.cookies.clear()
