import http from 'node:http';
import { readFile } from 'node:fs/promises';

const host = '127.0.0.1';
const port = Number(process.env.PRINT_PREVIEW_PORT || 4360);
const file = new URL('dist/index.html', import.meta.url);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('本地预览端口必须在 1024 到 65535 之间。');

const server = http.createServer(async (req,res)=>{
  if (req.headers.host !== host + ':' + port || !['GET','HEAD'].includes(req.method)
    || !['/','/index.html'].includes(req.url)) {
    res.writeHead(404).end();
    return;
  }
  try {
    const page = await readFile(file);
    res.writeHead(200,{
      'Content-Type':'text/html; charset=utf-8',
      'Content-Length':page.length,
      'X-Content-Type-Options':'nosniff',
      'Referrer-Policy':'no-referrer',
      'Cache-Control':'no-store',
      'X-Frame-Options':'DENY',
      'Permissions-Policy':'camera=(), microphone=(), geolocation=()'
    });
    res.end(req.method==='GET'?page:undefined);
  } catch {
    res.writeHead(503,{'Content-Type':'text/plain; charset=utf-8'}).end('请先在本地运行 npm run build。');
  }
});
server.on('error',err=>{console.error('预览服务未能启动',err.message);process.exitCode=1;});
server.listen(port,host,()=>console.log('SYUCT-ACM preview at http://'+host+':'+port+'/'));
