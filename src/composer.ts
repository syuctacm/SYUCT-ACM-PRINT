import {
  defaults, type Settings, type Store, type Job, plan, enqueue, PAPERS, LAYOUTS, copiesFromInput,
  OFFICE, SUPPORTED, escapeHTML as esc
} from './core.ts';
import { example, openFile, openConverted, preview, type PrintFile } from './document.ts';
import { fileSize, savePDF, type Conversion } from './office.ts';
import { type ScaleMode, parsePercent, validateScaling, printSizeHint, SCALE_MIN, SCALE_MAX } from './scale.ts';
import { heading, fileIcon, icon, iconButton, get, dialog, note, selectOptions, toast, type Glyph } from './ui.ts';
import uploadArt from './art/upload.svg';

let file: PrintFile | undefined;
let opts: Settings = defaults();
let copyValue = '1', percentValue = '100', loadingMessage = '';
let controller: AbortController | undefined;
let repaint = 0;
let canPrint: undefined | string;
let requestId = '', lastSpec = '';

export function printerStatus(status: string): void {
  canPrint = status;
  if (document.querySelector('#settings')) updateEstimate();
}
let face = 0, token = 0, request = 0;
let manualRange = false, advanced = false, loading = false, rendered = false;
let lastPage: HTMLCanvasElement | undefined;
let errorMessage = '';

function segment(key: string, choices: [string, string, Glyph?][], value: string): string {
  const controls = choices.map(([id,label,glyph]) => `<button data-do="${key}" data-val="${id}" aria-pressed="${value===id}">
    ${glyph ? icon(glyph,16) : ''}${label}</button>`).join('');
  return `<div class="seg">${controls}</div>`;
}

const field = (title: string, content: string, name='') => `<div class="field ${name}"><span>${title}</span>${content}</div>`;
const dropdown = (title: string, id: string, options: string) =>
  `<div class="select"><select aria-label="${title}" id="${id}">${options}</select>${icon('ChevronDown',16)}</div>`;

function sizeOptions(): string {
  return Object.entries(PAPERS).map(([id,[a,b]]) => {
    const name = id === 'B5' ? 'JIS B5' : id;
    return `<option value="${id}" ${opts.paper===id?'selected':''}>${name}　${a} × ${b} mm</option>`;
  }).join('');
}

function moreSettings(): string {
  const nup = selectOptions(LAYOUTS,opts.nup, n=>`${n} 页 / 面`);
  const quality = selectOptions([600,1200],opts.quality, n=>`${n===600?'标准':'高分辨率'} · ${n} dpi`);
  return `<div class="extended">
    ${field('每面页数', dropdown('每面页数','nup',nup))}
    ${field('打印质量', dropdown('打印质量','quality',quality))}
    ${field('节省墨粉', `<label class="toner"><span>${icon('Leaf',15)}省墨模式</span>
      <input type="checkbox" id="toner" aria-label="省墨模式" ${opts.toner?'checked':''}><i></i></label>`)}
    </div>`;
}

function scaling(): string {
  const modes = segment('scale',[['fit','适合纸张'],['actual','原始大小'],['custom','自定义']],opts.scaleMode);
  const edit = `<div class="percent-edit">
    <input id="percent-slider" type="range" aria-label="拖动调节缩放比例" min="${SCALE_MIN}" max="${SCALE_MAX}"
      value="${opts.scalePercent || 100}" step="1">
    <label><input id="percent" aria-label="自定义缩放比例" inputmode="numeric" value="${esc(percentValue)}">%</label></div>`;
  return field('页面缩放',modes,'scale-field') + (opts.scaleMode==='custom' ? field('缩放比例',edit) : '');
}

function primaryFields(): string {
  const orientation = segment('orientation',[['v','纵向','RectangleVertical'],['h','横向','RectangleHorizontal']],opts.landscape?'h':'v');
  const mode = segment('duplex',[['none','单面'],['manual','手动双面']],opts.duplex==='none'?'none':'manual');
  const flip = segment('flip',[['long','长边翻转'],['short','短边翻转']],opts.duplex);
  const range = segment('range',[['all','全部'],['custom','自定义']],manualRange?'custom':'all');
  const rangeField = `<div class="range-edit">${range}
    ${manualRange ? `<input id="range" placeholder="例如 1-3, 5" aria-label="自定义页码" value="${esc(opts.range)}">` : ''}</div>`;
  const copies = `<div class="stepper">${iconButton('subtract','Minus','减少份数',opts.copies<=1)}
    <input type="text" inputmode="numeric" id="copies" aria-label="打印份数" value="${esc(copyValue)}">
    ${iconButton('add','Plus','增加份数',opts.copies>=999)}</div>`;
  return `<div class="fields">
    ${field('纸张大小',dropdown('纸张大小','paper',sizeOptions()))}
    ${field('打印方向',orientation)}
    ${field('打印方式',mode)}
    ${opts.duplex!=='none' ? field('翻转方式',flip)+note('打完第一面后需要到打印机旁翻纸，在任务中确认后继续。','warm') : ''}
    ${scaling()}
    ${field('页码范围',rangeField)}
    ${field('打印份数',copies)}
    </div>`;
}

export function settingsPanel(): string {
  const reset = `<button class="text-btn muted" data-do="reset">${icon('RefreshCcw',15)}重置</button>`;
  return `${heading('打印设置','SlidersHorizontal',reset)}
    ${primaryFields()}
    <div class="more-settings">
      <button data-do="advanced" aria-expanded="${advanced}"><span>更多设置</span><small>黑白 · ${opts.nup} 页/面 · ${opts.quality} dpi${opts.toner?' · 省墨':''}</small>
        ${icon(advanced?'ChevronUp':'ChevronDown',16)}</button>
      ${advanced?moreSettings():''}
    </div>
    <div class="submit-block"><div class="estimate" id="estimate"></div>
    <p id="settings-err" role="alert" hidden></p>
    <button class="primary print-now" data-do="submit">${icon('Printer',20)}提交打印</button></div>`;
}

function dropArea(): string {
  return `<button class="drop-target" data-do="pick">
    <span class="folder">${uploadArt}</span>
    <span class="drop-title"><b>点击上传</b> 或拖拽文件到此处</span>
    <span class="support">PDF、Word、Excel、PPT、图片、文本和代码<span>单个文件 ≤ 20 MB</span></span>
    </button>`;
}

function filePanel(): string {
  if (loading) return `<div class="loading" role="status">${icon('LoaderCircle',24,'spin')}${loadingMessage}
    <button class="text-btn" data-do="remove">取消</button></div>`;
  if (!file) return dropArea();
  const size = fileSize(file.size);
  const download = file.converted ? `<button class="text-btn" data-do="save-pdf" title="下载转换后的原版 PDF">
    ${icon('Download',16)}下载 PDF</button>` : '';
  return `<div class="file-heading">${fileIcon(file.name)}<div><b>${esc(file.name)}</b><small>${size} · 共 ${file.pages} 页</small></div>
    ${download}${iconButton('remove','X','移除文件')}</div>
    ${file.converted?`<p class="convert-tip">${icon('FileCheck2',16)}已转为 PDF · ${esc(file.converted.warning)}</p>`:''}
    <div id="preview" class="preview"></div>
    <div id="sizing" aria-live="polite"></div>
    <div class="page-nav" id="page-nav"></div>`;
}

export function uploadPanel(): string {
  const right = file ? `<button data-do="pick" class="text-btn">${icon('RefreshCcw',15)}更换文件</button>` :
    `<button data-do="example" class="text-btn" ${loading?'disabled':''}>${icon('FileText',16)}使用示例文件</button>`;
  return `${heading(file?'文件预览':'上传文件','CloudUpload',right)}
    <input id="picker" type="file" accept="${SUPPORTED.map(ext=>'.'+ext).join(',')}" hidden>
    <div id="upload-message" role="alert" ${errorMessage?'':'hidden'}>${esc(errorMessage)}</div>
    ${filePanel()}`;
}

function selection(forPreview=false) {
  validateScaling(opts);
  if (manualRange && !opts.range.trim()) throw Error('请填写要打印的页码。');
  if (!forPreview && !opts.copies) throw Error('份数应为 1 至 999 的整数。');
  return file ? plan(forPreview ? {...opts, copies:1} : opts,file.pages) : null;
}

function updateEstimate(): void {
  const summary = get('#estimate');
  const err = get('#settings-err');
  const btn = get<HTMLButtonElement>('[data-do="submit"]');
  let message = '';
  try {
    const p = selection();
    summary.innerHTML = `<span>预计用纸</span><strong>${p?`<small>${p.pages.length} 页 × ${opts.copies} 份</small>`:''}<b>${p?.sheets ?? '—'}</b> 张</strong>`;
  } catch(e) {
    message = (e as Error).message;
    summary.innerHTML = '<span>预计用纸</span><strong>— 张</strong>';
  }
  err.hidden = !message;
  err.textContent = message;
  btn.disabled = !!message || loading || (!!file && !rendered) || !!canPrint;
  btn.title = canPrint || (file ? (canPrint===undefined?'加入模拟队列，不会实际出纸':'确认排版后提交') : '请先选择文件');
  if (canPrint!==undefined) btn.innerHTML = icon('Printer',20)+(canPrint || '提交打印');
}

function navigation(large: boolean): string {
  const p = selection(true);
  if (!p) return '';
  const first = face * opts.nup;
  const sub = p.pages.slice(first,first+opts.nup).join(', ');
  return `${iconButton('prev','ChevronLeft','上一面',face===0)}
    <span class="counter">${face+1} <em>/</em> ${p.faces}</span>
    ${iconButton('next','ChevronRight','下一面',face+1>=p.faces)}
    <span class="page-origin" title="原文件第 ${sub} 页">第 ${sub} 页</span>
    ${large?'':`<button class="text-btn" data-do="expand">${icon('Maximize2',16)}放大预览</button>`}`;
}

function updateNav(): void {
  get('#page-nav').innerHTML = navigation(false);
  const big = document.querySelector('#big-nav');
  if (big) big.innerHTML = navigation(true);
}

function mountPreview(canvas: HTMLCanvasElement): void {
  const region = get('#preview');
  region.replaceChildren(canvas);
  const big = document.querySelector('#big-preview');
  if (big) {
    const copy = canvas.cloneNode(false) as HTMLCanvasElement;
    copy.getContext('2d')!.drawImage(canvas,0,0);
    big.replaceChildren(copy);
  }
}

function invalidate(): number {
  window.clearTimeout(repaint);
  rendered = false;
  return ++token;
}

function delayedPreview(): void {
  invalidate();
  updateEstimate();
  if (!file || loading) return;
  if (!opts.scalePercent) {void refreshPage(); return;}
  // 保留上一帧，拖动结束再分配新画布。此期间提交与放大均不可用。
  get('#preview').setAttribute('aria-busy','true');
  repaint = window.setTimeout(()=>void refreshPage(),100);
}

async function refreshPage(): Promise<void> {
  const serial = invalidate();
  if (!file || loading || !document.querySelector('#preview')) return;
  get('#preview').removeAttribute('aria-busy');
  updateEstimate();
  try {
    const info = selection(true)!;
    face = Math.min(Math.max(0,face),info.faces-1);
    updateNav();
    get('#preview').innerHTML = icon('LoaderCircle',24,'spin');
    get('#sizing').replaceChildren();
    const result = await preview(file,{...opts, copies:1},face,()=>serial===token);
    if (!result || serial!==token || !document.querySelector('#preview')) return;
    const {canvas,placements} = result;
    const warning = placements.some(p=>p.clipped);
    const dpi = file.dpi ? ` · ${Number(file.dpi.toFixed(1))} dpi` : '';
    get('#sizing').innerHTML = `<span>${printSizeHint(placements)}${dpi}</span>
      ${warning ? `<span class="clip-hint">${icon('CircleAlert',15)}超出可打印区域，边缘可能被裁切
        <button class="text-btn" data-do="fit">适合纸张</button></span>` : ''}`;
    lastPage = canvas;
    mountPreview(canvas);
    rendered = true;
  } catch (e) {
    if (serial!==token || !document.querySelector('#preview')) return;
    const msg = (e as Error).message;
    get('#preview').innerHTML = `<p>${esc(msg || '预览失败，请重新选择文件。')}</p>`;
    get('#page-nav').innerHTML = '';
    get('#sizing').replaceChildren();
    lastPage = undefined;
  } finally {
    if (serial===token && document.querySelector('#estimate')) updateEstimate();
  }
}

function renderForm(upload: boolean, redraw: boolean): void {
  if (!document.querySelector('#settings')) return;
  if (upload) get('#upload').innerHTML = uploadPanel();
  get('#settings').innerHTML = settingsPanel();
  if (redraw) void refreshPage();
  updateEstimate();
}

export function startComposer(): void {
  updateEstimate();
  if (file) void refreshPage();
}

export async function loadFiles(files: File[], converted?: Conversion): Promise<void> {
  if (!files.length) return;
  controller?.abort();
  controller = new AbortController();
  const ext = files[0].name.split('.').pop()?.toLowerCase() || '';
  loadingMessage = OFFICE.includes(ext) ? '正在本机转为 PDF…' : '正在本地解析文件…';
  const turn = ++request;
  invalidate();
  loading = true; errorMessage = '';
  renderForm(true,false);
  try {
    if (files.length !== 1) throw Error('每次提交一个文件，请单独选择。');
    const next = converted ? await openConverted(files[0],converted,controller.signal) : await openFile(files[0],controller.signal);
    if (turn!==request) { next.close(); return; }
    file?.close();
    file = next; requestId = lastSpec = '';
    face = 0; lastPage = undefined; rendered = false;
    manualRange = false; opts.range = '';
  } catch (e) {
    if (turn!==request) return;
    // 替换失败时移除旧选择，防止误交上一份文档。
    file?.close(); file=undefined; lastPage=undefined; rendered=false;
    errorMessage = e instanceof Error ? e.message : '文件解析失败，请重试。';
  } finally {
    if (turn===request) { controller = undefined; loading = false; renderForm(true,true); }
  }
}

export function clearFile(reset=false): void {
  invalidate(); request++;
  controller?.abort(); controller = undefined;
  file?.close();
  file = lastPage = undefined;
  errorMessage = ''; face = 0; loading = rendered = false;
  manualRange = false; opts.range = '';
  if (reset) { opts = defaults(); copyValue='1'; percentValue='100'; advanced = false; }
  renderForm(true,false);
}

function zoom(): void {
  if (!lastPage || !rendered) return;
  dialog('排版预览',`<div id="big-preview" class="preview"></div><div class="page-nav" id="big-nav">${navigation(true)}</div>`,'','large');
  mountPreview(lastPage);
}

export function configAction(op: string, value: string): void {
  switch(op) {
    case 'pick': return get('#picker').click();
    case 'example': void loadFiles([example()]); return;
    case 'remove': return clearFile();
    case 'save-pdf': if (file?.converted) savePDF(file.converted.pdf); return;
    case 'fit': case 'scale': {
      opts.scaleMode = op==='fit' ? 'fit' : value as ScaleMode;
      if (!opts.scalePercent) { opts.scalePercent = 100; percentValue = '100'; }
      break;
    }
    case 'expand': return zoom();
    case 'prev': case 'next': face += op==='next' ? 1 : -1; void refreshPage(); return;
    case 'reset': opts=defaults(); percentValue='100'; advanced=manualRange=false; face=0; break;
    case 'orientation': opts.landscape = value==='h'; break;
    case 'duplex': opts.duplex = value==='none' ? 'none' : opts.duplex==='short'?'short':'long'; break;
    case 'flip': opts.duplex = value==='long' ? 'long' : 'short'; break;
    case 'add': opts.copies = Math.min(999,opts.copies+1); break;
    case 'subtract': opts.copies = Math.max(1,opts.copies-1); break;
    case 'range': manualRange=value==='custom'; opts.range=''; face=0; break;
    case 'advanced': advanced=!advanced; break;
    default: return;
  }
  if (['reset','add','subtract'].includes(op)) copyValue=String(opts.copies);
  renderForm(false,['orientation','reset','range','scale','fit'].includes(op));
  if (op==='range' && manualRange) get('#range').focus();
}

export function configInput(el: HTMLInputElement | HTMLSelectElement): void {
  switch (el.id) {
    case 'copies': {
      copyValue=el.value;
      opts.copies = copiesFromInput(copyValue);
      get<HTMLButtonElement>('[data-do="subtract"]').disabled=opts.copies<=1;
      get<HTMLButtonElement>('[data-do="add"]').disabled=opts.copies>=999;
      updateEstimate(); return;
    }
    case 'percent': case 'percent-slider': {
      percentValue = el.value;
      opts.scalePercent = parsePercent(percentValue);
      if (el.id==='percent-slider') get<HTMLInputElement>('#percent').value=percentValue;
      else if (opts.scalePercent) get<HTMLInputElement>('#percent-slider').value=percentValue;
      delayedPreview(); return;
    }
    case 'range': opts.range = el.value; face=0; delayedPreview(); return;
    case 'nup': opts.nup=Number(el.value); face=0; break;
    case 'paper': opts.paper=el.value as Settings['paper']; break;
    case 'quality': opts.quality=Number(el.value) as 600|1200; break;
    case 'toner': opts.toner=(el as HTMLInputElement).checked; break;
    default: return;
  }
  renderForm(false,['nup','paper'].includes(el.id));
}

export type ReadyJob = {file: PrintFile; settings: Settings; faces:number; sheets:number; requestId:string};

export function staged(deviceVersion: number): ReadyJob {
  if (!file) throw Error('请先上传文件。');
  const info=selection();
  if (!rendered || loading || !info) throw Error('请等待预览完成。');
  if (canPrint) throw Error(canPrint);
  const key=JSON.stringify([opts,deviceVersion]);
  if (lastSpec!==key || !requestId) {
    requestId=crypto.randomUUID();
    lastSpec=key;
  }
  return {file,settings:{...opts},faces:info.faces,sheets:info.sheets,requestId};
}

export function submitJob(store: Store): Job | null {
  if (!file) {
    toast('请先上传文件，或点击「使用示例文件」。',true);
    get('.drop-target').focus();
    return null;
  }
  if (!rendered || loading || !selection()) return null;
  const job = enqueue(store,file.name,file.pages,opts,Date.now());
  clearFile(true);
  return job;
}
