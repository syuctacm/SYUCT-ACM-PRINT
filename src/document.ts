import { checkFile, OFFICE, PAGE_LIMIT, PAPERS, plan, type Settings } from './core.ts';
import { imageDpi, sheetGrid, positionPage, type Size, type Placement } from './scale.ts';
import { decode as bytes, officePDF, type Conversion } from './office.ts';
import sample from './sample.pdf';

export type Raster = Size & { canvas: HTMLCanvasElement };
export type PrintFile = {
  name: string; size: number; pages: number; converted?: Conversion; dpi?: number;
  render(page: number, maxSide: number): Promise<Raster>;
  close(): void;
};
type PDF = typeof import('pdfjs-dist');
let decoder: Promise<PDF> | undefined;
let binaries: Record<string, string>;



export function example(): File {
  return new File([bytes(sample)], '冬季集训题单.pdf', {type: 'application/pdf'});
}

function sheet(w: number, h: number): HTMLCanvasElement {
  if (![w,h].every(n => n > 0 && n <= 4096)) throw Error('页面尺寸异常，请检查文件。');
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w);
  canvas.height = Math.ceil(h);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0,0,w,h);
  return canvas;
}

// 不把 PDF 内声明的文件名当作 URL，只读构建时打包的资源。
class OfflineData {
  async fetch(request: {filename: string}): Promise<Uint8Array> {
    const key = request.filename;
    if (!Object.hasOwn(binaries,key) || ['main','worker'].includes(key)) throw Error('缺少解码资源。');
    return bytes(binaries[key]);
  }
}

async function loadPDF(): Promise<PDF> {
  const embedded = document.querySelector('#assets');
  if (embedded) binaries = JSON.parse(embedded.textContent!);
  else {
    const res = await fetch('/lib/pdf.json',{credentials:'omit'});
    if (!res.ok) throw Error('PDF 预览组件下载失败，请刷新后重试。');
    binaries = await res.json();
  }
  const src = (key: string) => URL.createObjectURL(new Blob([bytes(binaries[key])], {type:'text/javascript'}));
  const main = src('main');
  try {
    const pdf: PDF = await import(main);
    pdf.GlobalWorkerOptions.workerSrc = src('worker');
    return pdf;
  } finally {
    URL.revokeObjectURL(main);
  }
}

async function pdfFile(file: File, data: Uint8Array, signal: AbortSignal): Promise<PrintFile> {
  if (!new TextDecoder().decode(data.slice(0, 1024)).includes('%PDF-')) throw Error('该文件不是有效的 PDF。');
  const pdf = await (decoder ??= loadPDF());
  signal.throwIfAborted();
  const task = pdf.getDocument({
    data, useWorkerFetch: false, BinaryDataFactory: OfflineData, isXfa: false,
    maxImageSize: 40000000, canvasMaxAreaInBytes: 67108864, useSystemFonts: true,
    stopAtErrors: true, enableXfa: false, verbosity: 0
  } as Parameters<PDF['getDocument']>[0]);
  const dispose = () => { void task.destroy().catch(() => undefined); };
  signal.addEventListener('abort',dispose,{once:true});
  try {
    const doc = await task.promise;
    signal.throwIfAborted();
    if (doc.numPages < 1 || doc.numPages > PAGE_LIMIT) throw new RangeError();
    return {
      name: file.name, size: file.size, pages: doc.numPages,
      async render(number, maxSide) {
        const page = await doc.getPage(number);
        const original = page.getViewport({scale:1});
        const viewport = page.getViewport({scale:maxSide / Math.max(original.width, original.height)});
        const target = sheet(viewport.width, viewport.height);
        try {
          await page.render({canvas: target, viewport, annotationMode: pdf.AnnotationMode.ENABLE}).promise;
          return {canvas:target, width:original.width * 25.4/72, height:original.height * 25.4/72};
        } finally { page.cleanup(); }
      },
      close: dispose
    };
  } catch (e) {
    signal.throwIfAborted();
    await task.destroy().catch(() => undefined);
    if (e instanceof RangeError) throw Error(`PDF 只支持 1 至 ${PAGE_LIMIT} 页。`);
    if (e instanceof Error && e.name === 'PasswordException') throw Error('请先在本地打开并另存为无密码的 PDF。');
    throw Error('PDF 解析失败，请检查文件是否完整。');
  } finally { signal.removeEventListener('abort',dispose); }
}

function imageSize(data: Uint8Array, ext: string): [number, number] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (ext === 'png' && data.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a)
    return [view.getUint32(16), view.getUint32(20)];
  if (ext !== 'png' && data[0] === 0xff && data[1] === 0xd8) {
    let p = 2;
    while (p+8 < data.length && data[p] === 0xff) {
      if (data[p+1] === 0xff) { p++; continue; }
      const tag = data[p+1];
      if (tag >= 0xc0 && tag <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(tag)) {
        return [view.getUint16(p+7), view.getUint16(p+5)];
      }
      const len = view.getUint16(p+2);
      if (len < 2) break;
      p += len + 2;
    }
  }
  throw Error('图片格式与扩展名不符，请重新选择 JPG 或 PNG。');
}

async function imageFile(file: File, data: Uint8Array, ext: string): Promise<PrintFile> {
  const [w,h] = imageSize(data, ext);
  if (!w || !h || w*h > 40000000 || Math.max(w,h) > 32000) throw Error('图片尺寸异常或超过 4000 万像素。');
  const bitmap = await createImageBitmap(file);
  const dpi = imageDpi(data,ext);
  return {
    name: file.name, size: file.size, pages: 1, dpi,
    async render(_, maxSide) {
      const scale = maxSide / Math.max(bitmap.width, bitmap.height);
      const target = sheet(bitmap.width * scale, bitmap.height * scale);
      target.getContext('2d')!.drawImage(bitmap, 0, 0, target.width, target.height);
      return {canvas:target, width:bitmap.width*25.4/dpi, height:bitmap.height*25.4/dpi};
    },
    close: () => bitmap.close()
  };
}

function readText(data: Uint8Array): string {
  if (data.length > 4000000) throw Error('文本过长，建议另存为 PDF 后打印。');
  let value: string;
  try {
    value = new TextDecoder('utf-8', {fatal:true}).decode(data);
  } catch {
    value = new TextDecoder('gb18030').decode(data);
  }
  if (!value.trim() || /[\u0000-\u0008\u000e-\u001a]/.test(value)) throw Error('文件为空或不是普通文本。');
  return value.replace(/\r\n?/g,'\n').replaceAll('\t','    ');
}

type Row = [string, string];
function splitLines(text: string): Row[] {
  const rows: Row[] = [];
  let current = '', units = 0, line = 1, first = true;
  function endLine(): void {
    rows.push([first ? String(line) : '',current]);
    if (rows.length > PAGE_LIMIT * 54) throw Error(`代码排版后超过 ${PAGE_LIMIT} 页。`);
    current = ''; units = 0;
  }
  for (const char of text) {
    if (char === '\n') { endLine(); first = true; line++; continue; }
    const width = char.codePointAt(0)! > 255 ? 2 : 1;
    if (units + width > 74) { endLine(); first = false; }
    current += char;
    units += width;
  }
  if (current) endLine();
  return rows;
}

function textFile(file: File, data: Uint8Array, ext: string): PrintFile {
  const rows = splitLines(readText(data));
  const pages = Math.ceil(rows.length / 54);
  return {
    name: file.name, size: file.size, pages,
    async render(page) {
      const target = sheet(1190,1684);
      const ctx = target.getContext('2d')!;
      ctx.fillStyle = '#394352';
      ctx.font = 'bold 22px "Microsoft YaHei", sans-serif';
      ctx.fillText(file.name,70,65,900);
      ctx.fillText(`${page} / ${pages}`,1000,65,135);
      ctx.fillRect(70,90,1050,2);
      ctx.font = '20px Consolas, "Courier New", monospace';
      rows.slice((page-1)*54, page*54).forEach(([line,text], index) => {
        const y = 133+index*28;
        ctx.fillStyle = '#87909e';
        if (ext !== 'txt') ctx.fillText(line,70,y,64);
        ctx.fillStyle = '#111827';
        ctx.fillText(text,ext === 'txt' ? 70 : 155,y,965);
      });
      return {canvas:target, width:210, height:297};
    },
    close() { rows.length = 0; }
  };
}

export async function openConverted(file: File, converted: Conversion, signal: AbortSignal): Promise<PrintFile> {
  signal.throwIfAborted();
  // PDF.js 可能转移输入缓冲区。保留单独的 File 用于下载和再次打开。
  const doc = await pdfFile(file,new Uint8Array(await converted.pdf.arrayBuffer()),signal);
  return {...doc,converted};
}

export async function openFile(file: File, signal = new AbortController().signal): Promise<PrintFile> {
  const ext = checkFile(file.name, file.size);
  const data = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  if (OFFICE.includes(ext)) return openConverted(file,await officePDF(file,data,ext,signal),signal);
  if (ext === 'pdf') return pdfFile(file, data,signal);
  if (['jpg','jpeg','png'].includes(ext)) return imageFile(file,data,ext);
  return textFile(file,data,ext);
}

export async function preview(file: PrintFile, settings: Settings, face: number, current: () => boolean, forPrint=false) {
  const {pages, faces} = plan(settings, file.pages);
  if (!Number.isInteger(face) || face < 0 || face >= faces) throw Error('预览页码越界。');
  const count = settings.nup;
  const grid = sheetGrid(PAPERS[settings.paper],settings.landscape,count);
  const pixel = forPrint ? 300/25.4 : 1700 / Math.max(grid.width,grid.height);
  const target = sheet(grid.width * pixel,grid.height * pixel);
  const ctx = target.getContext('2d')!;
  ctx.scale(pixel,pixel);
  const visible = pages.slice(face*count, (face+1)*count);
  const placements: Placement[] = [];
  for (let i = 0; i < visible.length; i++) {
    const cell = grid.cell(i);
    const image = await file.render(visible[i], Math.ceil(Math.max(cell.width,cell.height) * pixel));
    if (!current()) {image.canvas.width = 1; return;}
    const pos = positionPage(image,cell,settings);
    placements.push(pos);
    // 自定义放大只允许本格溢出部分被裁切，避免覆盖相邻页面。
    ctx.save();
    ctx.beginPath();
    ctx.rect(cell.x,cell.y,cell.width,cell.height);
    ctx.clip();
    ctx.drawImage(image.canvas,pos.x,pos.y,pos.width,pos.height);
    ctx.restore();
    image.canvas.width = 1;
  }
  target.setAttribute('aria-label', `黑白排版预览，第 ${face+1} 面，共 ${faces} 面`);
  return {canvas:target,placements};
}
