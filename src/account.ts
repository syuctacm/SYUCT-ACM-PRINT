import brand from './art/brand.svg';
import printer from './art/printer.svg';
import { escapeHTML as esc, type Account, type Store, type Job, isActive, plan, validateBinding } from './core.ts';
import { dialog, fileIcon, line, heading, get, icon, note, duplexLabel, status, prettyTime } from './ui.ts';
import { scaleLabel } from './scale.ts';
import { footer, teamPanel } from './pages.ts';
import { deviceList, releaseVersion } from './fleet-ui.ts';

export function loginPage(): string {
  return `<header class="bar"><div class="wrap bar-inner">
    <a class="brand" href="#print">${brand}<strong>SYUCT<span>-ACM</span></strong></a>
    <a class="oj-link" href="https://oj.syuctacm.cn/" rel="noopener noreferrer" target="_blank">SYUCT-OJ ${icon('ExternalLink',15)}</a>
    </div></header>
    <main class="wrap login-shell"><section class="signin">
    <div class="login-art"><div class="hero-grid"></div><div class="intro">
      <h1>集训队打印站</h1><p>上传文件、调整排版，查看打印进度。</p></div>
      <div class="login-printer">${printer}</div>
      <span>${icon('FileCheck2',17)}支持 PDF、Word、Excel 与 PowerPoint</span>
    </div>
    <form id="auth">
      <h2>登录打印站</h2><p>使用 SYUCT-OJ 的账号和密码</p>
      <label>SYUCT OJ的用户名<input name="username" autocomplete="username" maxlength="128" required placeholder="SYUCT OJ的用户名"></label>
      <label>密码<input name="password" type="password" autocomplete="current-password" maxlength="1024" required placeholder="请输入密码"></label>
      <details><summary>${icon('ShieldCheck',16)}使用动态验证码 ${icon('ChevronDown',15)}</summary>
        <input aria-label="动态验证码" name="tfa" autocomplete="one-time-code" placeholder="仅已开启二步验证的账号需要填写" inputmode="numeric" pattern="[0-9]{6,8}" maxlength="8"></details>
      <div id="auth-warning" class="error" role="alert" hidden></div>
      <button class="primary" type="submit">登录 ${icon('ArrowRight',18)}</button>
    </form></section></main>${footer()}`;
}

export function siteHelp(): void {
  dialog('使用说明',`<div class="help">
    <h3>登录和权限</h3><p>请使用 SYUCT-OJ 的账号和密码。若已开启二步验证，请同时填写动态验证码。打印站权限由站点所有者单独授予。需要修改密码或管理二步验证时，请前往 SYUCT-OJ。</p>
    <h3>可信设备</h3><p>首次配对需管理员确认。打印端在同一台电脑上用原 Windows 账号保存凭据，再次连接无需配对码。旧版可通过安装链接升级一次，后续由管理员分发更新。管理员可以在后台撤销设备信任。</p>
    <h3>打印与转换</h3><p>每次选择一个不超过 20 MB 的文件，最多 500 页。Office 文档会在浏览器里转为 PDF。请核对公式、图片、分页和字体。下载 PDF 保留彩色，打印使用黑白排版。</p>
    <h3>学习资料</h3><p>课程按拼音和英文字母排列。上传的资料会以 PDF 保存，管理员核对分类并发布后全队可见。请先确认有权分享，不要投稿含个人信息的文件。</p>
    <p>在「我的投稿」点「编辑信息」可以修改已发布资料的标题、课程和简介。审核期间仍可打印原版。修改被退回时，可按意见修改后再次提交。</p>
    <h3>页面缩放与双面</h3><p>「适合纸张」会自动调整大小，原始大小按 100% 居中，自定义范围为 25% 至 400%。仅放大预览不会改变打印比例。手动双面请在设备旁等待正面全部出纸，翻纸后在「我的任务」继续。</p>
    <h3>提交和隐私</h3><p>提交前请核对用纸量。只上传所选纸面，完成或取消后清除纸面数据，超期任务在 24 小时后清理。任务记录保留 30 天。送入系统队列后请到打印机确认出纸。</p></div>`,
    '<button class="primary" data-do="close">知道了</button>');
}

export function account(store: Store): void {
  const role=store.role==='owner'?'站点所有者':store.role==='admin'?'打印管理员':'队员';
  dialog('我的账号',`<div class="spec">${line('SYUCT 用户名',store.nickname)}${line('SYUCT UID',String(store.uid))}
    ${line('打印站身份',role)}</div>${note('登录由 SYUCT-OJ 验证。打印管理权限由站点所有者单独授予。')}`,
    `<button class="text-btn danger" data-do="logout">退出登录</button><span class="spacer"></span>
      <button class="secondary" data-do="close">关闭</button>`);
}

export function grantList(store: Store): string {
  return (store.admins??[]).map(a=>`<div class="grant-row">
    <span>${esc(a.name)} <small>UID ${a.uid}</small></span>
    <button class="text-btn danger" data-do="revoke" data-id="${a.uid}">撤销权限</button>
  </div>`).join('') || '<p class="hint">尚未授权其他管理员。</p>';
}

function permissionBox(store: Store): string {
  if (store.role!=='owner') return '';
  return `<section class="card grants">
    ${heading('管理员授权','ShieldCheck',`<span class="owner-pill">仅所有者</span>`)}
    <p class="hint">按 SYUCT UID 授权。管理员可配置设备、管理全队任务，不能再授权他人。</p>
    <form id="grant-form"><input name="uid" inputmode="numeric" placeholder="输入队员的 SYUCT UID" aria-label="SYUCT UID" required pattern="[1-9][0-9]{0,9}">
      <button class="secondary" type="submit">${icon('Search',16)}查找队员</button></form>
    <div id="grants">${grantList(store)}</div></section>`;
}

export function promptGrant(person: Account, enable: boolean): void {
  const verb=enable?'授予':'撤销';
  dialog(verb+'管理权限',`<div class="spec">${line('SYUCT 账号',person.name)}${line('SYUCT UID',String(person.uid))}</div>
    ${note(enable?'该队员将能查看全队任务、暂停队列和管理打印设备。':'该队员将失去打印站后台权限，仍可打印自己的文件。','warm')}`,
    `<button data-do="close" class="secondary">取消</button>
    <button data-do="set-role" data-id="${person.uid}" data-val="${enable}" class="primary ${enable?'':'red'}">确认${verb}</button>`);
}

export function printerCard(store: Store): string {
  return `${heading('引导绑定','Laptop',`<span class="tag ${store.online?'done':'turn'}"><i></i>${esc(store.deviceStatus)}</span>`)}
    <ol class="pair-steps">
      <li><button class="text-btn" data-do="client">${icon('Download',16)}下载 Windows 引导程序</button></li>
      <li>在打印电脑上打开程序，选择本机 IP 和打印机。</li>
      <li>首次配对时扫码或输入配对码，确认后自动信任。</li>
    </ol>
    <div class="pair-actions"><button data-do="pair" class="primary">${icon('Plus',16)}绑定新设备</button>
    <a href="/lib/calibration.pdf" download="SYUCT-ACM-打印校准页.pdf" class="text-btn">${icon('Download',15)}下载校准页</a></div>`;
}

export {deviceList};

export function inputPair(code=''):void {
  dialog('绑定新设备',`<form id="pair-form">
    <label>打印端配对码<input required name="code" autocomplete="off" autocapitalize="characters" autofocus maxlength="16"
      value="${esc(code)}" placeholder="XXXX-XXXX-XXXX"></label>
    <p class="hint">输入引导程序显示的配对码，5 分钟内有效。</p>
    <div id="pair-error" role="alert" class="error" hidden></div>
    <div class="profile-buttons"><button class="secondary" type="button" data-do="close">取消</button>
      <button type="submit" class="primary">查看设备</button></div></form>`);
}

export function deviceDialog(store:Store, id:string, select:boolean):void {
  const item=store.clients?.find(c=>String(c.id)===id);
  if(!item) throw Error('未找到该打印设备。');
  const action=select?'设为当前设备':'撤销信任';
  const tip=select?'之后的打印任务将发送给这台电脑。':'这台设备将无法领取打印任务，未使用的安装链接也会失效。重新连接时需要再次配对。';
  dialog(action,`<div class="spec">${line('设备编号','#'+item.id+(item.selected?' · 当前设备':''))}
    ${line('最近连接',item.lastSeen?prettyTime(item.lastSeen):'尚未连接')}
    ${line('电脑名',item.label)}${line('IP',item.binding.ip)}
    ${line('系统队列',item.binding.queue)}</div>${note(tip,'warm')}`,
    `<button data-do="close" class="secondary">返回</button>
      <button class="primary ${select?'':'red'}" data-do="device-edit" data-val="${select?'select':'remove'}" data-id="${id}">${action}</button>`);
}

export function management(store: Store): string {
  const {ip,queue}=store.binding;
  return `<div class="page-head"><h1>管理后台</h1><div class="admin-shortcuts">
    <a class="secondary" href="#library/review">${icon('BookOpen',17)}资料审核<b id="lib-pending">${store.libraryPending||''}</b></a>
    <button class="secondary" data-do="driver">${icon('FileText',17)}驱动信息</button></div></div>
    <div class="admin-grid"><section id="bind" class="card">
    ${heading('打印电脑设置','Settings2')}
    <form id="bind-form">
      <div class="bind-fields">
      <label>打印电脑 IP<input name="ip" value="${esc(ip)}" required autocomplete="off" maxlength="15"></label>
      <label>连接方式<input value="HTTPS · 443" disabled></label>
      <label class="full-line">Windows 系统打印队列名<input name="queue" value="${esc(queue)}" required maxlength="80"></label></div>
      <p class="hint">IP 和队列名只匹配一台可信设备时自动启用。未匹配时，请在打印电脑上确认变更并沿用原有信任，再在「可信设备」中点「设为当前」。</p>
      <div id="bind-msg" role="alert" class="error" hidden></div>
      <div class="bind-bottom"><button class="primary small" type="submit">${icon('Save',17)}保存绑定</button></div>
    </form></section><section class="card" id="path">${printerCard(store)}</section></div>
    <section class="card devices">${heading('可信设备','ShieldCheck',`<span class="fleet-latest">最新版本 v${esc(releaseVersion)}</span>`)}
      <p class="hint">已信任的电脑在原 Windows 账号下保留凭据，再次连接无需配对码。</p>
      <div id="devices">${deviceList(store)}</div></section>
    ${permissionBox(store)}${teamPanel(store)}`;
}

export function bindingData(form: HTMLFormElement) {
  const data=new FormData(form);
  const read=(k:string)=>String(data.get(k)??'').trim();
  const item={ip:read('ip'),port:'443',queue:read('queue')};
  const error=validateBinding({...item,entryPort:''});
  if(error) throw Error(error);
  if(/[\\/]/.test(item.queue)) throw Error('请使用本机的打印队列名。');
  return item;
}

export function pairingDialog(data: {label:string;binding:Store['binding']}, code:string): void {
  const {label,binding}=data;
  dialog('核对设备并绑定',`<div class="spec">${line('电脑名',label)}${line('内网 IP',binding.ip)}
    ${line('系统队列',binding.queue)}${line('配对码',code)}</div>
    ${note('请核对打印电脑上的信息。确认后将信任并启用这台设备，今后可使用本机凭据直接重连。','warm')}`,
    `<button class="secondary" data-do="close">返回</button>
      <button class="primary" data-do="pair-confirm" data-val="${esc(code)}">确认绑定并启用</button>`);
}

function jobNote(job: Job): string {
  if (job.state==='done') return note('打印电脑已将任务交给系统打印队列，请到设备旁确认出纸。','valid');
  if (job.state==='canceled') return note(esc(job.message||'任务已取消。'));
  if (job.state==='uncertain') return note('打印端没有确认成功。请联系管理员检查出纸和系统队列，避免重复打印。','warm');
  if (job.state==='turn') {
    const edge=job.settings.duplex==='long'?'长边':'短边';
    return note(`请等待正面全部出纸，保持顺序，按${edge}翻转后放回纸盒，再点击继续。`,'warm');
  }
  return note(job.state==='waiting'?'任务正在排队。可在「我的任务」查看进度。':'任务已送至打印电脑，正在等待系统队列回执。');
}

export function jobDetails(store: Store, job: Job, submitted=false): void {
  const s=job.settings, p=plan(s,job.pages);
  const staff=store.role!=='user';
  const cancel=['waiting','turn'].includes(job.state)?`<button class="text-btn danger" data-do="ask-cancel" data-id="${job.id}">取消任务</button>`:'';
  const resume=job.state==='turn'&&!store.paused?`<button class="primary" data-do="resume" data-id="${job.id}">${icon('FlipHorizontal2',16)}已翻纸，继续</button>`:'';
  const check=job.state==='uncertain'&&staff?`<button data-do="resolution" data-id="${job.id}" class="secondary">人工核对</button>`:'';
  const target=job.destination;
  const hostname=target&&location.hash==='#admin'?line('打印电脑',target.ip):'';
  const actions=`${cancel}<span class="spacer"></span>${check}${resume||'<button class="primary" data-do="close">知道了</button>'}`;
  dialog(submitted?'已提交打印':'任务详情',`<div id="job-details" data-id="${job.id}" data-submitted="${submitted}">
    <div class="job-title">${fileIcon(job.name)}<span><b>${esc(job.name)}</b><small>任务 #${job.id} · ${esc(job.owner)} · ${prettyTime(job.created)}</small></span>
    ${status(job,store.paused)}</div>
    <div class="spec">${line('打印队列',(target?.queue??store.binding.queue)+' · 黑白')}${hostname}
      ${line('页码范围',s.range||`全部 ${job.pages} 页`)}
      ${line('排版',`${s.paper} · ${s.landscape?'横向':'纵向'} · 每面 ${s.nup} 页`)}
      ${line('页面缩放',scaleLabel(s))}${line('打印方式',duplexLabel(s))}
      ${line('打印质量',`${s.quality} dpi${s.toner?' · 省墨':''}`)}
      ${line('预计用纸',`${p.pages.length} 页 × ${s.copies} 份，共 ${p.sheets} 张`)}
    </div>${jobNote(job)}</div>`,actions);
}
