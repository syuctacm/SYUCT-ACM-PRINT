import { PDFDocument } from 'pdf-lib';
import { checkFile, OFFICE } from './core.ts';
import { openConverted, openFile, type PrintFile } from './document.ts';
import { MAX_PDF_SIZE, pdfName } from './office-check.ts';

function asImage(canvas: HTMLCanvasElement, format: string): Promise<Blob> {
  return new Promise((resolve,reject)=>{
    canvas.toBlob(blob=>blob ? resolve(blob) : reject(Error('无法生成页面，请减小图片尺寸。')),format,0.95);
  });
}

function withinLimit(bytes: number): void {
  if (bytes > MAX_PDF_SIZE) throw Error('转换结果超过 64 MB，请缩小图片或拆分文件。');
}

async function rasterPDF(doc: PrintFile, signal: AbortSignal, progress: (msg:string)=>void): Promise<File> {
  const pdf = await PDFDocument.create();
  pdf.setProducer('SYUCT-ACM');
  const photo = !!doc.dpi;
  let bytes = 0;
  for (let n=1; n<=doc.pages; n++) {
    signal.throwIfAborted();
    progress(`正在生成 PDF · ${n} / ${doc.pages} 页`);
    const {canvas} = await doc.render(n,2480);
    const blob = await asImage(canvas,photo ? 'image/jpeg' : 'image/png');
    canvas.width = 1;
    withinLimit(bytes += blob.size);
    signal.throwIfAborted();
    const data = await blob.arrayBuffer();
    const image = photo ? await pdf.embedJpg(data) : await pdf.embedPng(data);
    const size: [number,number] = [210*72/25.4,297*72/25.4];
    if (image.width > image.height) size.reverse();
    const page = pdf.addPage(size);
    const [w,h] = size;
    const {width,height} = image.scaleToFit(w,h);
    page.drawImage(image,{width,height,x:(w-width)/2,y:(h-height)/2});
    await image.embed();
  }
  const result = await pdf.save();
  withinLimit(result.length);
  return new File([Uint8Array.from(result)],pdfName(doc.name),{type:'application/pdf'});
}

export async function toPDF(file: File, signal: AbortSignal, progress: (msg:string)=>void): Promise<PrintFile> {
  const ext = checkFile(file.name,file.size);
  if (ext === 'pdf') throw Error('文件已经是 PDF，可以在「打印」页直接使用。');
  const source = await openFile(file,signal);
  if (OFFICE.includes(ext)) return source;
  try {
    const pdf = await rasterPDF(source,signal,progress);
    signal.throwIfAborted();
    const warning = source.dpi ? '已按图片方向适配 A4 纸张。' : '已按 A4 排版为图像版 PDF，文字不可选取。';
    return await openConverted(file,{pdf,warning},signal);
  } finally { source.close(); }
}
