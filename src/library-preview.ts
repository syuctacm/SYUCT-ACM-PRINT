import { checkFile, escapeHTML as esc, MAX_SIZE } from './core.ts';
import { openFile, type PrintFile } from './document.ts';
import { fileSize } from './office.ts';
import { pdfName } from './office-check.ts';
import { fetchFile } from './network.ts';
import { toPDF } from './to-pdf.ts';
import { get, icon, iconButton } from './ui.ts';
import { libraryTitle, type Material } from './library-core.ts';

export function requestMaterial(item:Material,signal:AbortSignal):Promise<File> {
  return fetchFile(`library/${item.id}/file?version=${item.version}`,pdfName(item.title+'.pdf'),signal,'application/pdf');
}

export class LibraryPreview {
  private current?:PrintFile;
  private controller?:AbortController;
  private page=1;
  private frame=0;
  private autofill='';
  private enlarged=false;
  ready=false;
  replacement?:File;

  constructor(private error:(e:unknown)=>void){}

  dispose():void {
    this.frame++;
    this.controller?.abort();
    this.current?.close();
    this.current=undefined;
    this.replacement=undefined;
    this.ready=false;
    this.enlarged=false;
  }

  private canSubmit(ready:boolean):void {
    this.ready=ready;
    const save=document.querySelector<HTMLButtonElement>('#lib-save');
    if(save)save.disabled=!ready;
  }

  private hint(message:string):void {
    get('#lib-preview').innerHTML=`<div class="lib-loading">${icon('LoaderCircle',24,'spin')}${esc(message)}</div>`;
  }

  private async parse(file:File,signal:AbortSignal,existing:boolean):Promise<PrintFile> {
    if(checkFile(file.name,file.size)==='pdf')return openFile(file,signal);
    if(existing)throw Error('资料文件格式错误。');
    this.hint('正在本机转为 PDF…');
    return toPDF(file,signal,message=>{if(!signal.aborted)this.hint(message);});
  }

  private selected(file:File,doc:PrintFile):void {
    const pdf=doc.converted?.pdf||file;
    if(pdf.size>MAX_SIZE)throw Error('转换后超过 20 MB，请拆分为多份资料。');
    this.replacement=pdf;
    const input=get<HTMLInputElement>('#lib-material [name=title]');
    if(!input.value.trim()||input.value===this.autofill){
      this.autofill=libraryTitle(file.name);
      input.value=this.autofill;
    }
    const label=doc.converted?'已转为 PDF':'PDF';
    get('#lib-drop').innerHTML=`${icon('FileCheck2',22)}<b>${esc(file.name)}</b>
      <span>${label} · ${doc.pages} 页 · ${fileSize(pdf.size)} · 更换文件</span>`;
    if(doc.converted)get('#lib-drop').insertAdjacentHTML('beforeend',`<small>${esc(doc.converted.warning)}</small>`);
  }

  async open(source:Material|File):Promise<void> {
    this.dispose();
    this.controller=new AbortController();
    const {signal}=this.controller, existing=!(source instanceof File);
    this.canSubmit(false);
    this.page=1;
    get('#lib-pager').replaceChildren();
    get('#lib-preview').classList.remove('enlarged');
    this.hint('正在读取文件…');
    get('#lib-warning').hidden=true;
    if(!existing)get('#lib-drop').textContent='正在处理所选文件…';
    try{
      const file=existing?await requestMaterial(source,signal):source;
      const doc=await this.parse(file,signal,existing);
      if(signal.aborted){doc.close();return;}
      this.current=doc;
      if(!existing)this.selected(file,doc);
      await this.draw();
    }catch(err){
      if(signal.aborted)return;
      this.dispose();
      get('#lib-preview').textContent='未能载入预览';
      if(!existing)get('#lib-drop').innerHTML=icon('CloudUpload')+'重新选择文件';
      this.error(err);
    }
  }

  private navigation(total:number):string {
    const page=`<input type="number" id="lib-number" aria-label="跳至页码" min="1" max="${total}" value="${this.page}">`;
    return `${iconButton('lib-left','ChevronLeft','上一页',this.page<=1)}
      ${page}<span>/ ${total}</span>${iconButton('lib-right','ChevronRight','下一页',this.page>=total)}
      <button class="text-btn" data-do="lib-zoom">${icon(this.enlarged?'Minus':'Maximize2',15)}${this.enlarged?'适应':'放大'}</button>`;
  }

  private async draw():Promise<void> {
    const doc=this.current, turn=++this.frame;
    if(!doc)return;
    this.canSubmit(false);
    const node=get('#lib-preview');
    this.hint('正在渲染预览…');
    get('#lib-pager').innerHTML=this.navigation(doc.pages);
    try{
      const {canvas}=await doc.render(this.page,1640);
      if(turn!==this.frame||!node.isConnected)return;
      canvas.setAttribute('aria-label',`资料第 ${this.page} 页，共 ${doc.pages} 页`);
      node.replaceChildren(canvas);
      node.scrollTo(0,0);
      this.canSubmit(true);
    }catch(err){
      if(turn!==this.frame||!node.isConnected)return;
      node.textContent='此页预览失败，请检查文件。';
      this.error(err);
    }
  }

  change(page:number):void {
    if(!this.current)return;
    this.page=Math.max(1,Math.min(this.current.pages,Math.trunc(page)||1));
    void this.draw();
  }

  control(op:string):void {
    if(!this.current)return;
    if(op==='lib-zoom'){
      this.enlarged=get('#lib-preview').classList.toggle('enlarged');
      get('#lib-pager').innerHTML=this.navigation(this.current.pages);
    }else this.change(this.page+(op==='lib-right'?1:-1));
  }
}
