import { preview } from './document.ts';
import type { ReadyJob } from './composer.ts';

export class APIError extends Error {
  constructor(readonly status: number, msg: string) { super(msg); }
}

export async function api<T>(path: string, method='GET', content?: object, signal?: AbortSignal): Promise<T> {
  const binary=content instanceof Blob;
  const headers:Record<string,string>={'X-Print':'1'};
  if (content) headers['Content-Type']=binary?'application/octet-stream':'application/json';
  let response: Response;
  try {
    const body=binary ? content : content?JSON.stringify(content):undefined;
    response=await fetch('/api/'+path,{method,headers,body,signal,cache:'no-store',redirect:'error',credentials:'same-origin'});
  } catch {
    if (signal?.aborted) throw Error('已取消。');
    throw new APIError(0,'暂时无法连接打印站，请检查网络。');
  }
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new APIError(response.status,data.error || '服务暂不可用，请稍后重试。');
  return data as T;
}

export async function fetchFile(path:string, name:string, signal:AbortSignal, type=''):Promise<File> {
  let res:Response;
  try {
    res=await fetch('/api/'+path,{cache:'no-store',redirect:'error',credentials:'same-origin',signal});
  } catch {
    signal.throwIfAborted();
    throw new APIError(0,'文件加载失败，请检查网络。');
  }
  if(!res.ok) {
    const data=await res.json().catch(()=>({}));
    throw new APIError(res.status,data.error||'暂时无法打开文件，请稍后重试。');
  }
  if(res.headers.get('content-type')!=='application/octet-stream') throw Error('文件类型不正确。');
  const blob=await res.blob();
  signal.throwIfAborted();
  return new File([blob],name,{type});
}

function lengthField(n: number): ArrayBuffer {
  const data=new ArrayBuffer(4);
  new DataView(data).setUint32(0,n);
  return data;
}

function jpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve,reject)=>{
    canvas.toBlob(frame=>frame ? resolve(frame) : reject(Error('纸面图像生成失败。')),'image/jpeg',0.96);
  });
}

export async function printData(job: ReadyJob, uid: number, deviceVersion: number, signal: AbortSignal,
                                progress:(value:string)=>void): Promise<Blob> {
  const {file,settings,requestId,faces}=job;
  const spec={uid,name:file.name,pages:file.pages,settings,requestId,deviceVersion};
  const header=new TextEncoder().encode(JSON.stringify(spec));
  const parts: BlobPart[]=[lengthField(header.byteLength),header];
  let size=header.byteLength+4;
  for(let face=0;face<faces;face++){
    signal.throwIfAborted();
    progress(`正在排版 · ${face+1} / ${faces} 面`);
    const page=await preview(file,settings,face,()=>!signal.aborted,true);
    if(!page) throw Error('已取消。');
    const frame=await jpeg(page.canvas);
    page.canvas.width=1;
    size+=frame.size+4;
    if(size>80*1024*1024 || frame.size>12*1024*1024) throw Error('排版后的文件过大，请分批选择页码。');
    parts.push(lengthField(frame.size),frame);
  }
  signal.throwIfAborted();
  return new Blob(parts,{type:'application/octet-stream'});
}
