import { Ream } from 'reamkit';
import { gunzipSync } from 'fflate';
import { ConversionError, MAX_PDF_SIZE, validateOffice } from './office-check.ts';

export type Input = { file: Uint8Array; fileName: string; ext: string; regular: string; bold: string };
export type Result = { pdf: Uint8Array<ArrayBuffer>; loss: boolean } | { error: string };
const worker = globalThis as unknown as {
  onmessage: (event: MessageEvent<Input>) => void;
  postMessage(message: Result, transfer?: Transferable[]): void;
};

function font(encoded: string): Uint8Array {
  const str = atob(encoded), data = new Uint8Array(str.length);
  for (let i=0; i<str.length; i++) data[i] = str.charCodeAt(i);
  return gunzipSync(data);
}

async function transform({file,fileName,ext,regular,bold}: Input): Promise<void> {
  try {
    validateOffice(file,ext);
    const doc = Ream.parse(file);
    if (doc.format !== ext) throw new ConversionError('文档与扩展名不符，请确认格式后重试。');
    const fonts = {regular:font(regular), bold:font(bold)};
    const {bytes,losses} = await doc.convertWithReport('pdf',{fonts,fileName,embedSource:false});
    if (!bytes.byteLength || bytes.byteLength > MAX_PDF_SIZE)
      throw new ConversionError('生成的 PDF 为空或超过 64 MB，请拆分后再试。');
    const pdf = Uint8Array.from(bytes);
    const loss = losses.some(l => l.severity === 'dropped' || l.severity === 'degraded');
    worker.postMessage({pdf,loss},[pdf.buffer]);
  } catch (err) {
    const error = err instanceof ConversionError ? err.message : '无法转换该文档，请检查格式、完整性和加密状态，或用原软件另存为 PDF。';
    worker.postMessage({error});
  }
}

worker.onmessage = event => void transform(event.data);
