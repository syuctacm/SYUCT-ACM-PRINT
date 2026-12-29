import { escapeHTML as esc, SUPPORTED } from './core.ts';
import { type PrintFile } from './document.ts';
import { fileSize, savePDF } from './office.ts';
import { toPDF } from './to-pdf.ts';
import { dialog, fileIcon, heading, icon, iconButton, get, line, note } from './ui.ts';
import { loadFiles } from './composer.ts';
import { samples, sampleFile } from './demo-samples.ts';
let result: PrintFile | undefined;
let page = 1, drawID = 0;
let controller: AbortController | undefined;
let message = '', filename = '', error = '';

function samplePanel(): string {
  const buttons = samples.map(({name,info},id)=>`<button class="sample-file" data-do="sample-doc" data-val="${id}">
    ${fileIcon(name)}<span><b>${name}</b><small>${info}</small></span>${icon('ChevronRight',17)}</button>`);
  return `<aside class="card sample-panel">${heading('试用示例','Files')}
    <div>${buttons.join('')}</div></aside>`;
}

function pickArea(): string {
  const art = ['docx','xlsx','pptx'].map(ext=>fileIcon('sample.'+ext)).join('');
  return `<button class="drop-target" data-do="convert-pick">
    <span class="file-stack">${art}</span>
    <span class="drop-title"><b>选择文件</b> 或拖拽到此处</span>
    <span class="support">Word、Excel、PowerPoint、图片、文本和代码</span>
    <span class="support">单个文件 ≤ 20 MB</span></button>`;
}

function inProgress(): string {
  return `<div class="converting" role="status">${icon('LoaderCircle',32,'spin')}
    <b id="progress">${esc(message)}</b><span>${esc(filename)}</span>
    <button class="secondary compact" data-do="clear-convert">取消转换</button></div>`;
}

function inputCard(): string {
  const alert = error ? `<div class="error" role="alert">${esc(error)}</div>` : '';
  const details = `<div class="supported-ext"><span>DOC / DOCX <i>·</i> XLS / XLSX <i>·</i> PPT / PPTX</span>
    <span>JPG / PNG <i>·</i> TXT / 代码</span></div>`;
  return `<section id="convert-drop" class="card">${heading('上传文件','CloudUpload')}
    ${alert}${controller?inProgress():pickArea()}${details}</section>`;
}

function pager(doc: PrintFile, large=false): string {
  return `${iconButton('pdf-prev','ChevronLeft','上一页',page===1)}
    <span class="counter">${page} <em>/</em> ${doc.pages}</span>
    ${iconButton('pdf-next','ChevronRight','下一页',page>=doc.pages)}
    ${large?'':`<button class="text-btn" data-do="expand-pdf">${icon('Maximize2',16)}放大预览</button>`}`;
}

function previewCard(doc: PrintFile): string {
  const replace = `<button class="text-btn" data-do="convert-pick">${icon('RefreshCcw',15)}更换文件</button>`;
  return `<section id="convert-drop" class="card">${heading('PDF 预览','FileText',replace)}
    <div class="preview" id="pdf-view"></div>
    <div class="page-nav" id="pdf-nav">${pager(doc)}</div></section>`;
}

function outputPanel(doc: PrintFile): string {
  const {pdf,warning} = doc.converted!;
  return `<aside class="card output-panel">
    ${heading('转换完成','CircleCheck')}
    <div class="file-heading">${fileIcon(pdf.name)}<div>
      <b title="${esc(pdf.name)}">${esc(pdf.name)}</b><small>${fileSize(pdf.size)} · 共 ${doc.pages} 页</small></div></div>
    ${line('原文件',doc.name)}${line('原文件大小',fileSize(doc.size))}
    <div class="output-actions">
      <button class="primary" data-do="download-pdf">${icon('Download',18)}下载 PDF</button>
      <button class="secondary" data-do="print-pdf">${icon('Printer',18)}去打印</button>
    </div>
    ${note(esc(warning))}
    <button class="text-btn muted" data-do="clear-convert">${icon('RefreshCcw',15)}继续转换</button></aside>`;
}

export function converterPage(): string {
  const accept = SUPPORTED.filter(ext=>ext!=='pdf').map(ext=>'.'+ext).join(',');
  return `<div class="page-head"><h1>转为 PDF</h1>
    <span class="local-badge">${icon('ShieldCheck',17)}仅在本机处理</span></div>
    <input id="convert-picker" type="file" hidden accept="${accept}">
    <div class="convert-grid${result?' with-output':''}">
      ${result ? previewCard(result)+outputPanel(result) : inputCard()+samplePanel()}
    </div>`;
}

function syncLargePreview(): void {
  const view = document.querySelector('#pdf-big');
  const canvas = document.querySelector<HTMLCanvasElement>('#pdf-view canvas');
  if (!view || !canvas || !result) return;
  const copy = canvas.cloneNode(false) as HTMLCanvasElement;
  copy.getContext('2d')!.drawImage(canvas,0,0);
  view.replaceChildren(copy);
  view.scrollTop = 0;
  get('#pdf-big-nav').innerHTML = pager(result,true);
}

function expandPDF(): void {
  if (!result || !document.querySelector('#pdf-view canvas')) return;
  dialog('PDF 预览','<div class="preview" id="pdf-big"></div><div class="page-nav" id="pdf-big-nav"></div>','','large');
  syncLargePreview();
}

export async function renderPDFPreview(): Promise<void> {
  const node = document.querySelector('#pdf-view'), id = ++drawID;
  if (!result || !node) return;
  node.innerHTML = icon('LoaderCircle',24,'spin');
  get('#pdf-nav').innerHTML = pager(result);
  const big = document.querySelector('#pdf-big');
  if (big) { big.innerHTML = node.innerHTML; get('#pdf-big-nav').innerHTML = pager(result,true); }
  try {
    const {canvas} = await result.render(page,1750);
    if (id !== drawID || !node.isConnected) return;
    canvas.setAttribute('aria-label',`转换后的 PDF，第 ${page} 页，共 ${result.pages} 页`);
    node.replaceChildren(canvas);
    syncLargePreview();
  } catch {
    if (id !== drawID) return;
    node.textContent = '此页预览失败，请下载 PDF 后核对。';
    if (big) big.textContent = node.textContent;
  }
}

function refresh(): void {
  const main = document.querySelector('main.convert');
  if (!main) return;
  main.innerHTML = converterPage();
  void renderPDFPreview();
}

export function resetConverter(): void {
  controller?.abort(); controller = undefined;
  result?.close(); result = undefined;
  message = filename = error = '';
  page = 1; drawID++;
}

export async function convertFiles(files: File[]): Promise<void> {
  if (!files.length) return;
  resetConverter();
  controller = new AbortController();
  const {signal} = controller;
  filename = files[0].name;
  message = '正在本机转为 PDF…';
  refresh();
  try {
    if (files.length!==1) throw Error('每次转换一个文件，请单独选择。');
    const doc = await toPDF(files[0],signal,text=>{
      if (signal.aborted) return;
      message = text;
      const status = document.querySelector('#progress');
      if (status) status.textContent = text;
    });
    if (signal.aborted) { doc.close(); return; }
    result = doc;
  } catch (e) {
    if (!signal.aborted) error = e instanceof Error ? e.message : '转换失败，请重新选择文件。';
  } finally {
    if (!signal.aborted) {controller = undefined; refresh();}
  }
}

async function trySample(index:number):Promise<void> {
  if(!samples[index])return;
  resetConverter();
  controller=new AbortController();
  const {signal}=controller;
  filename=samples[index].name;
  message='正在打开示例…';
  refresh();
  try{
    const file=await sampleFile(index,signal);
    if(!signal.aborted)await convertFiles([file]);
  }catch(err){
    if(signal.aborted)return;
    controller=undefined;
    error=err instanceof Error?err.message:'示例加载失败。';
    refresh();
  }
}

export function converterAction(op: string, value: string): void {
  switch(op) {
    case 'convert-pick': return get('#convert-picker').click();
    case 'clear-convert': resetConverter(); refresh(); return;
    case 'sample-doc': return void trySample(Number(value));
    case 'pdf-prev': case 'pdf-next':
      if (!result) return;
      page = Math.max(1,Math.min(result.pages,page + (op==='pdf-prev' ? -1 : 1)));
      void renderPDFPreview(); return;
    case 'expand-pdf': return expandPDF();
    case 'download-pdf':
      if (result?.converted) savePDF(result.converted.pdf);
      return;
    case 'print-pdf':
      if (!result?.converted) return;
      location.hash = 'print';
      void loadFiles([result.converted.pdf], result.converted);
      return;
  }
}
