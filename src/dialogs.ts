import { type Store, type Job, MODEL, plan, queued, escapeHTML as esc, isActive } from './core.ts';
import { dialog, status, fileIcon, icon, line, note, prettyTime, duplexLabel } from './ui.ts';
import { scaleLabel } from './scale.ts';

function taskTitle(job: Job, store: Store): string {
  return `<div class="job-title">${fileIcon(job.name)}<span><b>${esc(job.name)}</b><small>任务 &num;${job.id} · ${esc(job.owner)} · ${prettyTime(job.created)}</small></span>
    ${status(job,store.paused)}</div>`;
}

function taskNotice(job: Job, store: Store): string {
  if (store.paused && isActive(job)) {
    return note(job.state==='turn' ? '队列已暂停，请恢复队列后再确认翻纸。' : '队列已暂停。恢复后将继续模拟打印。','warm');
  }
  if (job.state==='turn') {
    const edge = job.settings.duplex === 'short'?'短边':'长边';
    return note(`正面已模拟打印完成。请按${edge}翻转纸张并放回纸盒，再点「已翻纸，继续」。演示时直接确认即可。`,'warm');
  }
  if (job.state==='done') return note('模拟任务已完成，没有向真实打印机发送文件。','valid');
  if (job.state==='canceled') return note('此任务已取消，不再占用队列。');

  const ahead = queued(store).indexOf(job);
  if (ahead>0) return note(`前面还有 ${ahead} 个任务，轮到时会自动开始模拟打印。`);
  if (plan(job.settings,job.pages).manual && !job.back) return note('正在模拟打印正面。完成后将在这里提示你手动翻纸。');
  return note('正在模拟打印。你可以关闭窗口，在「我的任务」中查看进度。');
}

function routeDetails(job: Job): string {
  if (location.hash !== '#admin') return '';
  const target=job.destination;
  if (!target) return line('提交目标','内置模拟队列（未绑定）');
  const entry=target.entryPort ? '202.199.112.80:'+target.entryPort : '202.199.112.80（端口待定）';
  return line('校内入口',entry) + line('提交时的打印电脑',target.ip+':'+target.port);
}

export function details(store: Store, job: Job, submitted=false): void {
  const p=plan(job.settings,job.pages), s=job.settings;
  const cancel = isActive(job) ? `<button class="text-btn danger" data-do="ask-cancel" data-id="${job.id}">取消任务</button>` : '';
  const resume = `<button class="primary small" data-do="resume" data-id="${job.id}">${icon('FlipHorizontal2',17)}已翻纸，继续</button>`;
  const finish = `<button class="primary small" data-do="close">${submitted?'知道了':'关闭'}</button>`;
  const actions = `${cancel}<span class="spacer"></span>${submitted?'<a class="secondary" href="#jobs" data-do="go-jobs">我的任务</a>':''}
    ${job.state==='turn' && !store.paused?resume:finish}`;
  const orientation = s.landscape?'横向':'纵向';
  dialog(submitted?'已加入模拟队列':'任务详情',`<div id="job-details" data-id="${job.id}" data-submitted="${submitted}">
    ${taskTitle(job,store)}
    <div class="spec">
    ${line('打印队列',(job.destination?.queue ?? MODEL)+' · 黑白')}
    ${routeDetails(job)}
    ${line('页码范围',s.range||`全部 ${job.pages} 页`)}
    ${line('排版',`${s.paper} · ${orientation} · 每面 ${s.nup} 页`)}
    ${line('页面缩放',scaleLabel(s))}
    ${line('打印方式',duplexLabel(s))}
    ${line('打印质量',`${s.quality} dpi${s.toner?' · 省墨':''}`)}
    ${line('预计用纸',`${p.pages.length} 页 × ${s.copies} 份，共 ${p.sheets} 张`)}
    </div>${taskNotice(job,store)}</div>`,actions);
}

export function confirmCancel(job: Job): void {
  dialog('取消打印任务',`<p>确认取消「${esc(job.name)}」吗？取消后需要重新选择文件才能提交。</p>`,
    `<button class="secondary" data-do="details" data-id="${job.id}">返回</button>
    <button class="primary small red" data-do="cancel-job" data-id="${job.id}">确认取消</button>`);
}

export function driverInfo(): void {
  dialog('驱动信息',`<div class="spec">
    ${line('驱动包','436打印机驱动.exe')}
    ${line('INF 机型',MODEL)}
    ${line('驱动版本','3.13.59.00 · 2024-09-23')}
    ${line('颜色与双面','黑白 · 手动长边 / 短边翻转')}
    ${line('打印质量','600 / 1200 dpi · 可省墨')}
    ${line('份数','1 至 999 份')}
    ${line('每面页数','1、2、4、6、9、16')}
    ${line('纸张规格','A4、A5、JIS B5、Letter')}
    ${line('页面缩放','适合纸张、原始大小、25% 至 400%')}
    </div>
    ${note('以上来自驱动内的 INF 和配置文件。未运行安装程序。实际机型、可用纸张和驱动选项以打印电脑为准。')}`);
}

export function profile(store: Store): void {
  dialog('队员资料',`<form id="name-form"><label>演示昵称<input autofocus name="nickname" autocomplete="off" maxlength="16" value="${esc(store.nickname)}"></label>
    <p class="hint">只用于标记本机新提交的任务。演示可直接切换至管理后台。</p>
    <p class="error" id="name-error" hidden>请输入 1 至 16 个有效字符。</p>
    <div class="profile-buttons"><button class="secondary" type="button" data-do="close">取消</button>
      <button class="primary small" type="submit">保存昵称</button></div></form>`);
}

export function help(): void {
  dialog('使用说明',`<div class="help">
    ${note('当前为离线演示，不会发出真实打印指令。模拟队列只在页面打开时运行。')}
    <h3>上传与转换</h3><p>支持 PDF、Word、Excel、PowerPoint、JPG、PNG、TXT、C、C++、Python 和 Java。单个文件上限 20 MB，最多 500 页。Office 文件会自动转为 PDF，也可在「转 PDF」页单独转换和下载。请核对字体、表格、公式结果和分页。</p>
    <h3>页面缩放</h3><p>「适合纸张」会等比适配可打印区域。「原始大小」保留 100%，自定义可选 25% 至 400%。放大可能裁切边缘，合印时每页单独缩放。图片缺少分辨率时按 96 dpi 计算。缩放只影响打印排版。</p>
    <h3>排版与翻纸</h3><p>页码填 1-3, 5 即可选中四页。预览按实际纸面分页，重叠页码自动去重。手动双面任务会等待你在任务详情中确认翻纸。</p>
    <h3>记录与隐私</h3><p>文件内容只在内存中处理。当前浏览器会保存文件名、任务参数、昵称和绑定信息。管理后台用于体验全队视角，没有真实登录与权限隔离。</p></div>`,
    `<button class="text-btn danger" data-do="ask-reset">重置演示数据</button><span class="spacer"></span>
    <button class="primary small" data-do="close">知道了</button>`);
}

export function confirmReset(): void {
  dialog('重置本地演示',`<p>这会清除本机演示中的任务、昵称和绑定记录，恢复初始样例。原始文件不受影响。</p>`,
    `<button class="secondary" data-do="close">取消</button><button class="primary small red" data-do="reset-store">确认重置</button>`);
}
