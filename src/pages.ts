import brand from './art/brand.svg';
import illustration from './art/printer.svg';
import { settingsPanel, uploadPanel } from './composer.ts';
import { type Store, type Job, escapeHTML as esc, queued, isActive, validateBinding } from './core.ts';
import { get, heading, icon, jobRow, note, type Glyph } from './ui.ts';

export type View = 'print' | 'convert' | 'jobs' | 'admin' | 'library';
const pages: [View,Glyph,string][] = [
  ['print','Printer','打印'],['convert','ArrowLeftRight','转 PDF'],['library','BookOpen','学习资料'],['jobs','History','我的任务'],['admin','LayoutGrid','管理后台']
];
let filter = 'all', query = '';

export function top(store: Store, current: View): string {
  const navigation = pages.filter(([id])=>(id!=='admin'||store.role!=='user')&&(id!=='library'||store.role)).map(([id,glyph,title])=>`<a href="#${id}" ${current===id?'aria-current="page"':''}>
    ${icon(glyph,18)}${title}</a>`).join('');
  const avatar = esc(Array.from(store.nickname)[0].toUpperCase());
  return `<header class="bar"><div class="wrap bar-inner">
    <a class="brand" href="#print" aria-label="SYUCT-ACM 打印站首页">${brand}<strong>SYUCT<span>-ACM</span></strong></a>
    <nav aria-label="主导航">${navigation}</nav>
    <div class="account">
      ${store.role?`<button data-do="demo-info" class="demo">${icon('CircleHelp',15)}使用说明</button>`:
        `<button data-do="demo-info" class="demo" title="查看演示范围">${icon('FlaskConical',15)}演示模式</button>`}
      <i></i>
      <button class="user" data-do="profile" aria-label="队员资料">
        <span class="avatar">${avatar}</span><span class="fullname">${esc(store.nickname)}</span>${icon('ChevronDown',15)}</button>
    </div></div></header>`;
}

export function footer(): string {
  return `<footer class="wrap site-footer"><span>SYUCT-ACM <i>·</i> print.syuctacm.cn</span>
    <button data-do="demo-info">${icon('CircleHelp',15)}使用说明</button>
    <small class="credit">特别鸣谢：计算机 2403 孟闯</small></footer>`;
}

function summary(store: Store): string {
  const queue = queued(store);
  const count = store.total ?? queue.length;
  const paused = store.paused;
  const state = paused ? '队列暂停' : queue[0]?.state==='turn' ? '等待翻纸' : count ? `队列中 ${count} 个任务` : '队列空闲';
  const badge = store.role ? (store.online?'在线':esc(store.deviceStatus)) : '模拟在线';
  return `<span class="device"><i class="dot ${paused||store.online===false?'paused':''}"></i><span title="${esc(store.binding.queue)}">${esc(store.binding.queue)}</span><em>${paused?'已暂停':badge}</em></span>
    <span class="divider"></span><a href="#jobs">${icon('Layers',17)}${state}</a>`;
}

export function home(store: Store): string {
  return `<section class="hero">
    <div class="hero-grid"></div><div class="hero-art">${illustration}</div>
    <div class="hero-copy"><h1>集训队打印站</h1>
      <div class="device-summary" id="device-summary">${summary(store)}</div>
    </div>
    </section>
    <div class="workspace">
      <section id="upload" class="card">${uploadPanel()}</section>
      <section id="settings" class="card">${settingsPanel()}</section>
      <section id="recent" class="card">
        ${heading('最近任务','History',`<a class="text-btn muted-link" href="#jobs">查看全部${icon('ChevronRight',16)}</a>`)}
        <div id="recent-list">${recent(store)}</div>
      </section>
    </div>`;
}

function recent(store: Store): string {
  return store.jobs.filter(j=>j.mine).slice(0,3).map(j=>jobRow(j,store,'mini')).join('')
    || empty('还没有打印任务','新建的任务会显示在这里。');
}

function empty(title: string, details: string): string {
  return `<div class="empty">${icon('Files',32)}<b>${title}</b><span>${details}</span></div>`;
}

function filtered(store: Store, all: boolean): Job[] {
  const needle = query.trim().toLowerCase();
  return store.jobs.filter(j=> (all || j.mine) &&
    (filter==='all' || (filter==='active' ? isActive(j) : j.state===filter)) &&
    [j.name, j.owner, j.id].some(text=>text.toLowerCase().includes(needle)));
}

function records(store: Store, all: boolean): string {
  const rows = filtered(store,all);
  if(!rows.length&&!query&&filter==='all')return all?empty('全队队列为空','新任务提交后会显示在这里。'):empty('还没有打印任务','点「新建打印」提交第一个文件。');
  return rows.map(job=>jobRow(job,store,all?'all':'mine')).join('') ||
    empty('没有符合条件的任务','试试其他关键词或切换分类。');
}

function controls(admin: boolean): string {
  const choices = [['all','全部'],['active','进行中'],['done','已完成'],['canceled','已取消']];
  const buttons = choices.map(([id,text]) => `<button data-do="filter" data-val="${id}" aria-pressed="${filter===id}">${text}</button>`);
  return `<div class="list-tools"><div class="filters">${buttons.join('')}</div>
    <label class="search">${icon('Search',17)}<input type="search" id="search" placeholder="${admin?'搜索文件、队员或编号':'搜索文件或任务编号'}" value="${esc(query)}" maxlength="128"></label></div>`;
}

function queueNotice(store: Store, admin: boolean): string {
  const job = queued(store)[0];
  if (!job) return '';
  const own = admin || job.mine;
  const current = job.state==='uncertain'?'请管理员核对':job.state==='waiting'?'排队中':'正在打印';
  const title = store.paused ? '队列已暂停' : job.state==='turn'?'请手动翻纸':store.role?current:'正在模拟打印';
  const desc = !own ? '前面还有其他队员的任务' : esc(job.name);
  return `<div class="queue-note ${job.state==='turn' || store.paused?'urgent':''}">
    ${icon(store.paused?'Pause':job.state==='turn'?'FlipHorizontal2':'Printer',18)}
    <b>${title}</b><span>${desc}</span>
    ${own?`<button class="text-btn" data-do="details" data-id="${job.id}">${job.state==='turn'?'处理任务':'查看进度'}${icon('ArrowRight',15)}</button>`:''}
  </div>`;
}

export function changeFilter(store: Store, admin: boolean, key: 'search'|'filter'|'clear', val=''): void {
  if (key==='clear') {filter='all';query='';return;}
  if (key==='filter') {
    filter=val;
    document.querySelectorAll<HTMLButtonElement>('.filters button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.val===val)));
  } else query=val;
  get('#records').innerHTML = records(store,admin);
}

export function historyPage(store: Store): string {
  return `<div class="page-head"><h1>我的任务</h1>
      <a class="primary small" href="#print">${icon('Plus')}新建打印</a></div>
    <div id="queue-state">${queueNotice(store,false)}</div>
    <section class="card records">${controls(false)}<div id="records">${records(store,false)}</div></section>`;
}

function bindingForm(store: Store): string {
  const { ip, port, entryPort, queue } = store.binding;
  return `${heading('绑定打印电脑','Laptop',`<button class="text-btn" data-do="example-port">填入示例端口</button>`)}
    <form id="bind-form" novalidate>
      <div class="bind-fields">
       <label>打印电脑 IP<input name="ip" inputmode="decimal" autocomplete="off" value="${esc(ip)}"></label>
       <label>打印服务端口<input name="port" inputmode="numeric" placeholder="待确认" value="${esc(port)}"></label>
       <label>系统打印队列名<input name="queue" autocomplete="off" value="${esc(queue)}"></label>
       <label>入口端口 <small>选填</small><input name="entryPort" inputmode="numeric" placeholder="待确认" value="${esc(entryPort)}"></label>
      </div>
      <p class="hint">打印服务需运行在连接打印机的电脑上。请填写该服务实际监听的端口。</p>
      <div role="alert" id="bind-msg" hidden></div>
      <div class="bind-bottom"><button type="button" data-do="validate" class="secondary">${icon('CheckCheck',17)}校验配置</button>
        <button class="primary small" type="submit">${icon('Save',17)}保存绑定</button></div>
    </form>`;
}

function route(store: Store): string {
  const { ip, port, entryPort, queue } = store.binding;
  const path: [Glyph,string,string][] = [
    ['Globe','打印网站','print.syuctacm.cn'],
    ['Server','校内入口','202.199.112.80'+(entryPort?':'+entryPort:'')],
    ['Monitor','打印电脑',ip+(port?':'+port:'')],
    ['Printer','系统打印队列',queue]
  ];
  const nodes = path.map(([glyph,label,value])=> `<div class="route-item">${icon(glyph,18)}<div><small>${label}</small><b>${esc(value)}</b></div></div>`);
  return `${heading('连接路径','Network',`<span class="tag ${port?'printing':'turn'}"><i></i>${port?'本地已保存':'待配置'}</span>`)}
    <div class="path">${nodes.join('')}</div>`;
}

export function teamPanel(store: Store): string {
  return `<section class="card records team">
      ${heading('全队打印队列','ListOrdered',`<button data-do="pause" id="pause" class="secondary compact">${pauseText(store)}</button>`)}
      <div id="queue-state">${queueNotice(store,true)}</div>
      ${controls(true)}<div id="records">${records(store,true)}</div>
    </section>`;
}

export function adminPage(store: Store): string {
  return `<div class="page-head"><div><h1>管理后台</h1><p>配置打印电脑和服务端口，管理全队任务。</p></div>
      <button class="secondary" data-do="driver">${icon('FileText',17)}驱动信息</button></div>
    ${note('演示模式只在本机保存绑定，校验不会访问内网。实际端口和打印队列名需在接入时确认。')}
    <div class="admin-grid"><section class="card" id="bind">${bindingForm(store)}</section>
      <section class="card" id="path">${route(store)}</section></div>
    ${teamPanel(store)}`;
}

const pauseText = (store: Store) => store.paused ? icon('Play',15)+'恢复队列' : icon('Pause',15)+'暂停队列';

export function bindingAction(store: Store, op: 'example-port'|'validate'|'save'): boolean {
  const form = get<HTMLFormElement>('#bind-form');
  const msg = get('#bind-msg');
  if (op === 'example-port') {
    form.querySelector<HTMLInputElement>('[name="port"]')!.value='18631';
    msg.hidden=false; msg.className='valid';
    msg.textContent='18631 仅为演示值，实际端口尚未核实。';
    return false;
  }
  const data = new FormData(form);
  const field = (id: string) => String(data.get(id)??'').trim();
  const binding = {ip:field('ip'),port:field('port'),queue:field('queue'),entryPort:field('entryPort')};
  const error = validateBinding(binding);
  msg.className = error?'error':'valid';
  msg.hidden = false;
  msg.textContent = error || '格式校验通过，未发起网络连接。';
  if (error || op==='validate') return false;
  store.binding = binding;
  get('#path').innerHTML = route(store);
  msg.hidden = true;
  return true;
}

export function live(store: Store, view: View): void {
  if (view==='convert'||view==='library') return;
  if (view==='print') {
    get('#device-summary').innerHTML = summary(store);
    get('#recent-list').innerHTML = recent(store);
  } else {
    get('#queue-state').innerHTML = queueNotice(store,view==='admin');
    get('#records').innerHTML = records(store,view==='admin');
    if (view==='admin') get('#pause').innerHTML = pauseText(store);
  }
}
