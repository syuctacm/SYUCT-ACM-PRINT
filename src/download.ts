import brand from './art/brand.svg';
import { escapeHTML as esc } from './core.ts';
import { releaseVersion } from './fleet-ui.ts';
import { dialog, get, icon, note } from './ui.ts';

declare const __PRINTER_SHA256__:string;
const name='SYUCT-ACM-Printer.exe';
const mb=(size:number)=>(size/1048576).toFixed(1)+' MB';
const limit=64*1048576;

export function renderInstaller(hash:string):void {
  const token=/^#install\/([A-Za-z0-9_-]{43})$/.exec(hash)?.[1];
  document.title='下载打印端 · SYUCT-ACM';
  get('#app').innerHTML=`<main class="wrap login-shell" id="install-screen">
    <section class="card install-card">
      <div class="brand">${brand}<strong>SYUCT<span>-ACM</span></strong></div>
      <h1>下载 Windows 打印端</h1>
      <p class="hint">v${esc(releaseVersion)} · 适用于 64 位 Windows 10 和 11</p>
      <ol class="pair-steps">
        <li>在连接打印机的电脑上下载并保存程序。</li>
        <li>退出旧版后，用原 Windows 账号运行新版。保留本机凭据即可免配对重连。</li>
      </ol>
      ${note('链接仅提供程序，不授予设备信任。新电脑首次连接仍需管理员配对。')}
      <p id="install-state" role="status" class="${token?'hint':'error'}">${token?'链接生成后 15 分钟内可下载一次。':'链接无效，请联系管理员重新生成。'}</p>
      ${token?`<button class="primary" id="redeem-install">${icon('Download',17)}下载并校验</button>`:''}
      <button class="text-btn" id="leave-install">返回打印站</button>
    </section></main>`;
  get('#leave-install').addEventListener('click',()=>location.reload());
  if(!token)return;
  const button=get<HTMLButtonElement>('#redeem-install');
  button.addEventListener('click',()=>{
    button.disabled=true;
    get('#install-state').textContent='本次下载已开始。若取消或失败，请联系管理员重新生成链接。';
    void downloadClient(token);
  },{once:true});
}

async function readClient(signal:AbortSignal, label:HTMLElement, token?:string):Promise<Blob>{
  const options:RequestInit={signal,mode:'same-origin',credentials:'same-origin',redirect:'error',cache:'no-store'};
  const response=token?await fetch('/api/install-client',{
    ...options,method:'POST',headers:{'X-Print':'1','Content-Type':'application/json'},
    body:JSON.stringify({token,version:releaseVersion})
  }):await fetch('/api/admin/client',options);
  if(token&&!response.ok)throw Error('安装链接无效、已使用或已过期。');
  if(response.status===401||response.status===403)throw Error('请使用有后台权限的账号重新登录。');
  if(!response.ok||!response.body)throw Error('程序暂时不可用。');
  const total=Number(response.headers.get('content-length'));
  if(!Number.isSafeInteger(total)||total<=0||total>limit)throw Error('文件大小异常。');
  const parts:BlobPart[]=[];
  const reader=response.body.getReader();
  let size=0;
  while(true){
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.byteLength;
    if(size>total)throw Error('文件长度异常。');
    parts.push(value);
    label.textContent=`正在下载  ${mb(size)} / ${mb(total)}`;
  }
  if(size!==total)throw Error('文件传输中断。');
  const file=new Blob(parts,{type:'application/octet-stream'});
  label.textContent='正在校验文件…';
  const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
  const hash=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  if(hash!==__PRINTER_SHA256__)throw Error('程序与当前版本不一致。');
  return file;
}

export async function downloadClient(token?:string):Promise<void>{
  dialog('Windows 引导程序',`<p>${name}</p><p class="progress" id="download-status" role="status">正在连接…</p>`,
    '<button class="secondary" data-do="close">取消</button>');
  const box=get<HTMLDialogElement>('#modal');
  const label=get('#download-status');
  const ctrl=new AbortController();
  const state=token?get('#install-state'):null;
  const closed=()=>{
    ctrl.abort();
    if(state)state.textContent='下载已取消。如需再次下载，请联系管理员重新生成链接。';
  };
  box.addEventListener('close',closed,{once:true});
  try{
    const file=await readClient(ctrl.signal,label,token);
    if(!box.open||!label.isConnected)return;
    const url=URL.createObjectURL(file);
    box.addEventListener('close',()=>URL.revokeObjectURL(url),{once:true});
    if(state)state.textContent='程序已通过校验，链接已使用。请保存并运行打印端。';
    dialog('引导程序已通过校验',`<p>${name} · v${esc(releaseVersion)} · ${mb(file.size)}</p>
      <p class="hint">适用于 64 位 Windows 10 和 11，免安装。请保存到连接打印机的电脑上运行。</p>
      <details class="checksum"><summary>查看 SHA-256</summary><code>${__PRINTER_SHA256__}</code></details>
      ${note('该程序未做 Windows 代码签名。请确认来源和校验值后再运行。')}`,
      `<button class="secondary" data-do="close">关闭</button>
      <a class="primary" href="${url}" download="${name}">${icon('Download',17)}保存到电脑</a>`);
  }catch(error){
    if(!ctrl.signal.aborted&&box.open&&label.isConnected){
      label.className='error';
      const message=error instanceof TypeError?'下载中断，请检查网络。':(error as Error).message;
      label.textContent=message+(token?'请联系管理员重新生成一次性安装链接。':'请刷新页面后重新下载。');
      if(state)state.textContent=label.textContent;
    }
  }finally{
    box.removeEventListener('close',closed);
    ctrl.abort();
  }
}
