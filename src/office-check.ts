import { unzipSync } from 'fflate';
import { OFFICE } from './core.ts';

export const MAX_PDF_SIZE = 64 * 1024 * 1024;
const MAX_EXPANDED = 96 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const OLE = [0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1];
const ROOTS: Record<string,string> = {
  docx:'word/document.xml', xlsx:'xl/workbook.xml', pptx:'ppt/presentation.xml'
};

export class ConversionError extends Error {}

export function checkArchiveSize(size: number, count: number): void {
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_EXPANDED || count > MAX_ENTRIES)
    throw new ConversionError('文档解压后过大或内容过多，请拆分文件后再试。');
}

export function validateOffice(data: Uint8Array, ext: string): void {
  if (!OFFICE.includes(ext)) throw new ConversionError('请选择 Word、Excel 或 PowerPoint 文件。');
  const ole = OLE.every((val,i) => data[i] === val);
  if (!Object.hasOwn(ROOTS, ext)) {
    if (!ole) throw new ConversionError('旧版 Office 文件格式不符，请用原软件另存为新版格式。');
    return;
  }
  if (ole) throw new ConversionError('文档可能受密码保护，请另存为未加密的 Office 文件。');
  if (data[0] !== 0x50 || data[1] !== 0x4b) throw new ConversionError('文件内容与 Office 格式不符。');
  let size = 0, count = 0, root = false, content = false;
  // 先检查归档目录，避免为超大文件分配解压缓冲区。
  unzipSync(data, {filter:entry=>{
    const key = entry.name.toLowerCase();
    size += entry.originalSize;
    checkArchiveSize(size,++count);
    if (key.endsWith('vbaproject.bin')) throw new ConversionError('请先另存为不含宏的文档。');
    if (key === ROOTS[ext]) root = true;
    if (key === '[content_types].xml') content = true;
    return false;
  }});
  if (!root || !content) throw new ConversionError('文件内容与扩展名不符，或文档不完整。');
}

export function pdfName(name: string): string {
  const stem = name.replace(/\.[^.]*$/, '').replace(/[\\/:*?"<>|\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,'_').trim();
  return (Array.from(stem).slice(0, 180).join('') || '转换结果') + '.pdf';
}
