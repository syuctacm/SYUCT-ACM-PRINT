import type { Input, Result } from './office.worker.ts';
import { pdfName } from './office-check.ts';
import { gunzipSync } from 'fflate';

export type Conversion = { pdf: File; warning: string };
const OFFICE_NOTE = '字体和分页可能与原文件不同，请核对预览。';
export const CANCEL = '已取消转换。';

export function decode(encoded: string): Uint8Array<ArrayBuffer> {
  const raw = atob(encoded), bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function resource(id: string, signal: AbortSignal): Promise<string> {
  const element = document.getElementById(id);
  if (element?.textContent) return element.textContent;
  if (element) {
    const res = await fetch('/lib/'+id+'.txt',{credentials:'omit',signal});
    if (res.ok) return res.text();
  }
  throw Error('转换组件未加载，请重新打开网页。');
}

async function convertOffice(input: Input, signal: AbortSignal, worker: Worker): Promise<Result> {
  let timer = 0, abort = ():void=>{};
  try {
    return await new Promise<Result>((resolve,reject)=>{
      abort = () => reject(Error(CANCEL));
      const fail = () => reject(Error('转换组件未能运行，请重试或换用最新版浏览器。'));
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.onmessage = (event: MessageEvent<Result>) => resolve(event.data);
      signal.addEventListener('abort',abort,{once:true});
      timer = window.setTimeout(()=>reject(Error('转换超过 45 秒，请拆分文档再试。')),45000);
      try { worker.postMessage(input,[input.file.buffer as ArrayBuffer]); }
      catch { fail(); }
    });
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort',abort);
  }
}

export async function officePDF(file: File, data: Uint8Array<ArrayBuffer>, ext: string, signal: AbortSignal): Promise<Conversion> {
  signal.throwIfAborted();
  const [code,regular,bold] = await Promise.all(
    ['office-code','font-regular','font-bold'].map(id=>resource(id,signal)));
  signal.throwIfAborted();
  const script = gunzipSync(decode(code));
  const src = URL.createObjectURL(new Blob([script], {type:'text/javascript'}));
  let worker: Worker | undefined;
  try {
    worker = new Worker(src,{name:'本地转 PDF'});
    const input = {file:data,fileName:file.name,ext,regular,bold};
    const result = await convertOffice(input,signal,worker);
    if ('error' in result) throw Error(result.error);
    const pdf = new File([result.pdf],pdfName(file.name),{type:'application/pdf'});
    const hint = ['xls','xlsx'].includes(ext) ? '请核对公式结果、打印区域和工作表分页。' : OFFICE_NOTE;
    const warning = result.loss ? '部分内容可能简化或缺失，请对照原文件核对。' : hint;
    return {pdf,warning};
  } finally {
    worker?.terminate();
    URL.revokeObjectURL(src);
  }
}

export function savePDF(pdf: File): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(pdf);
  link.download = pdf.name;
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}

export function fileSize(size: number): string {
  return size >= 1048576 ? (size/1048576).toFixed(1)+' MB' : Math.ceil(size/1024)+' KB';
}
