import { escapeHTML as esc, type Client, type Store } from './core.ts';
import { api } from './network.ts';
import { closeModal, dialog, get, icon, line, note, prettyTime, toast } from './ui.ts';

declare const __PRINTER_VERSION__:string;
export const releaseVersion=__PRINTER_VERSION__;

const operations={
  dispatch:'分发更新', 'cancel-update':'取消分发', 'install-link':'生成安装链接', 'revoke-link':'撤销链接'
};
type Operation=keyof typeof operations;
type Ticket={token:string;expires:number};
const updates:Record<Client['updateState'],string>={
  idle:'',queued:'等待领取',downloading:'正在下载',ready:'等待空闲安装',
  installing:'正在安装',failed:'更新失败',current:'已是最新版本'
};

function older(version:string):boolean {
  const valid=/^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,3})){2}$/;
  if(!valid.test(version)||!valid.test(releaseVersion))return false;
  const current=version.split('.').map(Number), offered=releaseVersion.split('.').map(Number);
  const index=offered.findIndex((v,i)=>v!==current[i]);
  return index>=0&&current[index]<offered[index];
}

function pending(item:Client):boolean {
  return Boolean(item.target)&&['queued','downloading','ready'].includes(item.updateState);
}

function updateText(item:Client):string {
  if(!item.version)return '版本未知 · 旧版不支持自动更新，请用安装链接升级一次';
  const stage=item.updateState;
  const target=item.target&&item.target!==item.version?` → v${esc(item.target)}`:'';
  const state=older(item.version)&&stage==='current'?'有可用更新':
    updates[stage]||(older(item.version)?'有可用更新':item.version===releaseVersion?'已是最新版本':'');
  return `v${esc(item.version)}${target}${state?' · '+esc(state):''}`;
}

function controls(item:Client):string {
  const button=(op:Operation,text=operations[op])=>
    `<button class="text-btn" data-do="fleet" data-val="${op}" data-id="${item.id}">${text}</button>`;
  const linkActive=item.linkExpires>Date.now();
  const actions:string[]=[];
  if(pending(item))actions.push(button('cancel-update'));
  else if(older(item.version)&&item.updateState!=='installing')
    actions.push(button('dispatch',item.updateState==='failed'?'重试更新':'分发更新'));
  actions.push(button('install-link',linkActive?'重新生成链接':'安装链接'));
  if(linkActive)actions.push(button('revoke-link'));
  if(!item.selected)actions.push(`<button class="text-btn" data-do="choose-device" data-id="${item.id}">设为当前</button>`);
  actions.push(`<button class="text-btn danger" data-do="remove-device" data-id="${item.id}">撤销信任</button>`);
  return actions.join('');
}

function clientRow(item:Client):string {
  const health=item.connected?item.online?'done':'turn':'canceled';
  const last=item.lastSeen?prettyTime(item.lastSeen):'尚未连接';
  const expires=item.linkExpires>Date.now()?`<small>安装链接有效至 ${esc(prettyTime(item.linkExpires))}</small>`:'';
  const status=item.connected?'在线 · '+item.status:'离线';
  return `<article class="client-row">
    <div class="client-label">${icon('Printer',22)}
      <div><b>${esc(item.label)}${item.selected?'<em>当前设备</em>':''}</b>
      <small>设备 #${item.id} · ${esc(item.binding.ip)} · ${esc(item.binding.queue)}</small></div>
    </div>
    <div class="client-state"><span class="trust-mark">${icon('ShieldCheck',15)}已信任</span>
      <span class="tag ${health}"><i></i>${esc(status)}</span></div>
    <div class="client-info">
      <span class="client-version ${item.updateState==='failed'?'failed':''}">${updateText(item)}</span>
      <small>最近连接 · ${esc(last)}</small>${expires}
    </div>
    <div class="client-controls">${controls(item)}</div></article>`;
}

function trusted(c:Client):boolean {
  return c.trusted===true&&Number.isSafeInteger(c.id)&&c.id>0;
}

export function deviceList(store:Store):string {
  return (store.clients??[]).filter(trusted).map(clientRow).join('')||
    '<p class="hint">还没有可信设备。请在打印电脑上运行引导程序，然后确认首次配对。</p>';
}

function selection(store:Store,id:string,raw:string):{item:Client;op:Operation} {
  const item=store.clients?.find(c=>trusted(c)&&String(c.id)===id);
  if(!store.uid||!item||!Object.hasOwn(operations,raw))throw Error('设备或操作已变化，请刷新后重试。');
  if(raw==='dispatch'&&(!older(item.version)||pending(item)||item.updateState==='installing'))
    throw Error('当前设备无需分发更新。');
  if(raw==='cancel-update'&&!pending(item))throw Error('当前更新已无法取消，请刷新设备列表。');
  return {item,op:raw as Operation};
}

export function fleetDialog(store:Store,id:string,action:string):void {
  const {item,op}=selection(store,id,action);
  const hints={
    dispatch:'打印端联网后将通过 HTTPS 领取并校验新版，队列空闲时安装。原有信任记录会保留。',
    'cancel-update':'取消尚未安装的更新。以后可以重新分发。',
    'install-link':'链接在 15 分钟内有效，只能下载一次。创建后，旧链接立即失效。链接只提供程序，不授予设备信任。',
    'revoke-link':'未使用的链接将立即失效。已下载的程序和设备信任不受影响。'
  };
  const name=operations[op];
  const release=op==='dispatch'?line('版本',`v${item.version} → v${releaseVersion}`):'';
  const negative=op==='cancel-update'||op==='revoke-link';
  dialog(name,`<div class="spec">${line('设备编号','#'+item.id+(item.selected?' · 当前设备':''))}
    ${line('电脑名',item.label)}${line('内网 IP',item.binding.ip)}
    ${line('打印队列',item.binding.queue)}${release}</div>${note(hints[op],negative?'warm':'')}`,
    `<button class="secondary" data-do="close">返回</button>
      <button class="primary ${negative?'red':''}" data-do="fleet-confirm" data-id="${item.id}" data-val="${op}">${name}</button>`);
}

function linkDialog(ticket:Ticket):void {
  if(!/^[A-Za-z0-9_-]{43}$/.test(ticket.token)||!Number.isSafeInteger(ticket.expires))
    throw Error('未能生成有效链接，请重试。');
  const address=location.origin+'/#install/'+ticket.token;
  dialog('一次性安装链接',`<p>请在打印电脑上打开链接，下载并校验新版本。退出旧版后，使用原 Windows 账号运行新版，即可沿用本机保存的信任凭据。</p>
    <input id="install-link" class="install-link" readonly autocomplete="off" spellcheck="false" aria-label="一次性安装链接" value="${esc(address)}">
    <p class="hint">15 分钟内可下载一次，至 ${esc(prettyTime(ticket.expires))} 失效。链接不授予设备信任。</p>
    <div id="copy-notice" role="status" class="hint"></div>`,
    `<button class="secondary" data-do="close">关闭</button>
    <button class="primary" data-do="copy-install">${icon('Copy',16)}复制链接</button>`);
}

export async function copyInstall():Promise<void> {
  const field=get<HTMLInputElement>('#install-link');
  const notice=get('#copy-notice');
  field.select();
  try{
    await navigator.clipboard.writeText(field.value);
    notice.textContent='链接已复制，请仅交给打印电脑的维护人员。';
  }catch{
    notice.textContent='链接已选中，请使用复制命令。';
  }
}

export async function applyFleet(store:Store,id:string,action:string):Promise<Store> {
  const {item,op}=selection(store,id,action);
  const path=`admin/clients/${item.id}/${op}`;
  const args={uid:store.uid,version:releaseVersion};
  if(op==='install-link'){
    const ticket=await api<Ticket>(path,'POST',args);
    linkDialog(ticket);
    // 只存有效期，关闭弹窗后不在客户端状态中保留临时链接。
    const clients=store.clients?.map(c=>c===item?{...c,linkExpires:ticket.expires}:c);
    return {...store,clients};
  }
  const next=await api<Store>(path,'POST',args);
  closeModal();
  toast(op==='dispatch'?'已安排分发，打印端联网后领取':op==='cancel-update'?'已取消分发':'安装链接已撤销');
  return next;
}
