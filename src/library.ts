import { escapeHTML as esc, type Store } from './core.ts';
import { loadFiles } from './composer.ts';
import { api, APIError } from './network.ts';
import { closeModal, dialog, get, icon, toast } from './ui.ts';
import { browsing, editMode, listURL, modeFor, packet, sameFields, submission,
  type Browse, type Catalogue, type Category, type Filter, type Material, type Mode } from './library-core.ts';
import { buttons, catalogue, categoriesForm, materialForm, warningBox } from './library-views.ts';
import { LibraryPreview, requestMaterial } from './library-preview.ts';

const titles:Record<Mode,string>={
  view:'资料预览',submit:'上传资料',publish:'审核资料',edit:'编辑资料信息',
  suggest:'修改投稿信息',accept:'审核信息修改',decline:'退回信息修改',withdraw:'撤回信息修改',
  reject:'退回修改',hide:'下架资料',delete:'删除资料'
};
const complete:Record<Mode,string>={
  view:'',submit:'已提交，等待管理员审核',publish:'资料已发布',edit:'资料已更新',
  suggest:'修改已送审，原资料仍可打印',accept:'修改已通过，公开信息已更新',decline:'修改已退回，原资料保持发布',
  withdraw:'修改已撤回，原资料保持发布',
  reject:'已退回投稿人修改',hide:'资料已下架',delete:'资料已删除'
};
const modal=get<HTMLDialogElement>('#modal');

export class Library {
  private readonly uid:number;
  private readonly staff:boolean;
  private query:Browse;
  private data?:Catalogue;
  private request?:AbortController;
  private file?:AbortController;
  private write?:AbortController;
  private timer?:number;
  private mounted=true;
  private item?:Material;
  private mode:Mode='view';
  private draft?:{mode:Mode;frame:HTMLElement;scroll:number};
  private category?:Category;
  private displayed:Category[]=[];
  private preview?:LibraryPreview;
  private refreshed=0;
  busy=false;

  constructor(state:Store,private fail:(err:unknown)=>void){
    this.uid=state.uid!;
    this.staff=state.role==='owner'||state.role==='admin';
    this.query=browsing(location.hash,this.staff);
    if(location.hash==='#library/review'&&!this.staff){
      history.replaceState(null,'','#library');
      toast('资料审核仅向打印管理员开放。',true);
    }
    void this.list();
  }

  close():void {
    this.preview?.dispose();
    this.preview=undefined;
    this.item=undefined;
    this.category=undefined;
    this.displayed=[];
    this.draft=undefined;
    this.file?.abort();
  }

  dispose():void {
    this.mounted=false;
    this.close();
    this.request?.abort();
    this.write?.abort();
    window.clearTimeout(this.timer);
  }

  private warn(error:unknown):void {
    if(!this.mounted)return;
    if(error instanceof APIError&&error.status===401)return this.fail(error);
    const message=error instanceof Error?error.message:'资料处理失败，请重试。';
    const box=modal.querySelector<HTMLElement>(this.draft?'#lib-confirm-warning':'#lib-warning');
    if(!box||!modal.open)return toast(message,true);
    box.textContent=message;
    box.hidden=false;
    box.scrollIntoView({block:'nearest'});
  }

  private paint(next:Catalogue):void {
    const active=document.activeElement;
    const search=active instanceof HTMLInputElement&&active.id==='lib-search'?active:null;
    const root=get('#catalogue');
    root.innerHTML=catalogue(next,this.query,this.staff);
    get<HTMLButtonElement>('[data-do="lib-upload"]').disabled=false;
    if(search){
      const replacement=get<HTMLInputElement>('#lib-search');
      replacement.focus({preventScroll:true});
      replacement.setSelectionRange(search.selectionStart,search.selectionEnd);
    }
  }

  private async list(silent=false):Promise<void> {
    if(!this.mounted)return;
    window.clearTimeout(this.timer);
    this.request?.abort();
    this.request=new AbortController();
    const {signal}=this.request;
    const root=get('#catalogue');
    if(!silent)root.setAttribute('aria-busy','true');
    try{
      const next=await api<Catalogue>(listURL(this.query),'GET',undefined,signal);
      if(signal.aborted||!root.isConnected)return;
      if(next.uid!==this.uid)throw new APIError(401,'登录账号已变更，请重新登录。');
      const last=Math.max(1,Math.ceil(next.total/next.pageSize));
      const missing=this.query.category&&!next.categories.some(c=>c.id===this.query.category);
      if(missing||last<this.query.page){
        if(missing)this.query.category=0;
        this.query.page=missing?1:last;
        return this.list();
      }
      this.refreshed=Date.now();
      if(silent&&JSON.stringify(this.data)===JSON.stringify(next))return;
      this.data=next;
      this.paint(next);
    }catch(err){
      if(signal.aborted)return;
      if(err instanceof APIError&&err.status===401)return this.fail(err);
      if(!this.data)root.innerHTML='<div class="card lib-blank">无法加载资料。<button class="secondary" data-do="lib-refresh">重试</button></div>';
      if(!silent)this.warn(err);
    }finally{
      if(!signal.aborted){
        this.request=undefined;
        root.removeAttribute('aria-busy');
      }
    }
  }

  refresh():void {
    if(this.busy||modal.open||this.request||Date.now()-this.refreshed<18000)return;
    if(document.activeElement?.closest('#catalogue'))return;
    void this.list(true);
  }

  filter(key:string,value:string):void {
    if(this.busy||!this.mounted)return;
    if(key==='lib-status')this.query.status=value as Filter;
    else if(key==='lib-course')this.query.category=Number(value);
    else if(key==='lib-search')this.query.q=value;
    else return;
    this.query.page=1;
    window.clearTimeout(this.timer);
    this.request?.abort();
    if(key==='lib-search')this.timer=window.setTimeout(()=>void this.list(),240);
    else void this.list();
  }

  files(files:FileList):void {
    if(this.busy||this.mode!=='submit'||!modal.open||!this.preview||!files.length)return;
    if(files.length!==1)return this.warn(Error('每次只上传一份资料。'));
    void this.preview.open(files[0]);
    get<HTMLInputElement>('#lib-picker').value='';
  }

  private details(item?:Material,override?:Mode):void {
    if(!this.data)return;
    this.close();
    this.item=item;
    // 始终提交打开弹窗时所见的分类，避免后台列表刷新后误用新名称。
    this.displayed=this.data.categories;
    this.mode=override??(item?modeFor(this.query.scope,item,this.staff):'submit');
    const title=item&&this.mode==='submit'?'修改投稿':titles[this.mode];
    dialog(title,materialForm(this.mode,this.displayed,this.query.category,item),
      buttons(this.mode,item,this.staff),'lib-reader');
    this.preview=new LibraryPreview(err=>this.warn(err));
    if(item)void this.preview.open(item);
    else get('#lib-preview').innerHTML=`<div class="lib-loading">${icon('FileText',42)}选择文件后可在这里预览</div>`;
  }

  private decision(op:'reject'|'hide'|'delete'|'decline'|'withdraw'):void {
    if(!this.item||this.draft)return;
    const frame=get('#modal .dialog-frame');
    this.draft={mode:this.mode,frame,scroll:modal.scrollTop};
    this.mode=op;
    frame.hidden=true;
    get('#modal-title').id='lib-draft-title';
    const hint={delete:'删除后无法恢复文件和投稿记录。',reject:'投稿人能查看意见并修改后重投。',
      hide:this.item.proposal?'下架后将从资料广场移除，并清除这条资料的信息修改申请。':'下架后将从资料广场移除。',
      withdraw:'仅撤回这次信息修改和相关意见。当前已发布的资料不会被删除或下架。',
      decline:'仅退回本次信息修改。原资料仍可正常打印，投稿人可按意见再次提交。'}[op];
    const confirm={delete:'确认删除',hide:'确认下架',reject:'确认退回',decline:'确认退回',withdraw:'确认撤回'}[op];
    const reason=op==='delete'||op==='withdraw'?'':`<label>${op==='hide'?'下架原因':'退回意见'}
      <textarea name="reason" maxlength="300" rows="4" required placeholder="请填写原因，投稿人可见"></textarea></label>`;
    dialog(titles[op],`<form data-lib class="lib-form" id="lib-decision">
      <b>${esc(this.item.title)}</b><p>${hint}</p>${reason}${warningBox.replace('lib-warning','lib-confirm-warning')}</form>`,
      `<button class="secondary" data-do="lib-back">返回</button>
      <button class="primary red" type="submit" form="lib-decision">${confirm}</button>`);
    modal.append(frame);
    modal.scrollTop=0;
  }

  back():boolean {
    if(!this.draft)return false;
    const {mode,frame,scroll}=this.draft;
    this.draft=undefined;
    this.mode=mode;
    modal.replaceChildren(frame);
    modal.className='lib-reader';
    frame.hidden=false;
    get('#lib-draft-title').id='modal-title';
    modal.scrollTop=scroll;
    get('#modal header button').focus({preventScroll:true});
    return true;
  }

  private categories():void {
    if(!this.staff||!this.data)return;
    this.close();
    this.displayed=this.data.categories;
    dialog('管理分类',categoriesForm(this.displayed),'','lib-manage');
  }

  private categoryDialog(id:number,remove:boolean):void {
    const c=this.displayed.find(row=>row.id===id);
    if(!this.staff||!c)return;
    this.category=c;
    const field=remove?`<p>确定删除「${esc(c.name)}」？仅可删除没有资料的分类。</p>`:
      `<label>课程名称<input name="name" value="${esc(c.name)}" required maxlength="30"></label>`;
    dialog(remove?'删除分类':'重命名分类',`<form id="lib-category" data-lib class="lib-form">${field}${warningBox}</form>`,
      `<button data-do="lib-categories" class="secondary">返回</button>
      <button class="primary ${remove?'red':''}" type="submit" form="lib-category">${remove?'确认删除':'保存分类'}</button>`);
  }

  private async print(item:Material):Promise<void> {
    if(item.status!=='published')return;
    this.file?.abort();
    this.file=new AbortController();
    const {signal}=this.file;
    try{
      const file=await requestMaterial(item,signal);
      if(signal.aborted||!this.mounted)return;
      closeModal();
      location.hash='print';
      void loadFiles([file]);
    }catch(err){if(!signal.aborted)this.warn(err);}
  }

  act(button:HTMLElement):void {
    if(this.busy||!this.mounted)return;
    const {do:op='',val='',id=''}=button.dataset;
    const item=button.closest('#modal')?this.item:this.data?.items.find(row=>row.id===Number(id));
    switch(op){
      case 'lib-upload':return this.details();
      case 'lib-open':if(item)this.details(item);return;
      case 'lib-edit':{
        const mode=item&&editMode(item,this.staff);
        if(mode)this.details(item,mode);
        return;
      }
      case 'lib-print':
        if(item)void this.print(item);
        else this.warn(Error('资料已变化，请刷新列表。'));
        return;
      case 'lib-back':this.back();return;
      case 'lib-pick':return get('#lib-picker').click();
      case 'lib-left':case 'lib-right':case 'lib-zoom':return this.preview?.control(op);
      case 'lib-reject':return this.decision('reject');
      case 'lib-decline':return this.decision('decline');
      case 'lib-withdraw':return this.decision('withdraw');
      case 'lib-hide':return this.decision('hide');
      case 'lib-delete':return this.decision('delete');
      case 'lib-categories':return this.categories();
      case 'lib-rename':case 'lib-remove':return this.categoryDialog(Number(id),op==='lib-remove');
      case 'lib-clear':this.query=browsing(location.hash,this.staff);break;
      case 'lib-prev':case 'lib-next':
        this.query.page=Math.max(1,this.query.page+(op==='lib-next'?1:-1));
        get('#catalogue').scrollIntoView({block:'start'});break;
      case 'lib-course':return this.filter('lib-course',val);
      case 'lib-refresh':break;
      default:return;
    }
    void this.list();
  }

  jump(value:string):void {
    if(!this.busy)this.preview?.change(Number(value));
  }

  private async saveCategory(form:FormData,signal:AbortSignal):Promise<void> {
    const uid=this.uid, category=this.category;
    const path='library/categories'+(category?'/'+category.id:'');
    const removing=category&&!form.has('name');
    const name=String(form.get('name')||'').trim();
    if(!removing&&!name)throw Error('请输入分类名称。');
    const body={uid,expectedName:category?.name,name:removing?undefined:name};
    await api(path,removing?'DELETE':category?'PUT':'POST',body,signal);
    if(signal.aborted)return;
    await this.list();
    if(!signal.aborted)this.categories();
  }

  private async saveMaterial(form:FormData,signal:AbortSignal):Promise<void> {
    const uid=this.uid, item=this.item, mode=this.mode;
    const version=item?.version, proposalId=item?.proposal?.id;
    const path='library'+(item?'/'+item.id:'');
    if(mode==='submit'||mode==='publish'||mode==='edit'||mode==='suggest'||mode==='accept'){
      if(!this.preview?.ready||!this.data)throw Error('请先检查文件预览。');
      const entry=submission(form,this.displayed);
      if(mode==='submit'){
        const body=packet({uid,version,...entry},this.preview.replacement);
        await api(path,item?'PUT':'POST',body,signal);
      }else{
        const categoryName=this.displayed.find(c=>c.id===entry.categoryId)!.name;
        if(mode==='suggest'&&item){
          if(sameFields(entry,item))throw Error(item.proposal?'与公开信息相同，可点「撤回修改」。':'请先修改标题、课程分类或简介。');
          if(item.proposal&&sameFields(entry,item.proposal))throw Error('尚未改动上次提交的内容。');
        }
        await api(path+'/'+mode,'POST',{uid,version,proposalId,...entry,categoryName},signal);
      }
    }else if(item&&mode!=='view'){
      const reason=mode==='delete'||mode==='withdraw'?undefined:String(form.get('reason')||'').trim();
      if(reason==='')throw Error('请填写具体原因。');
      await api(path+'/'+mode,'POST',{uid,version,proposalId,reason},signal);
    }else throw Error('请选择要操作的资料。');
    if(signal.aborted)return;
    closeModal();
    toast(complete[mode]);
    if(mode==='submit'||mode==='suggest'){
      if(location.hash!=='#library/mine'){location.hash='library/mine';return;}
      this.query=browsing(location.hash,this.staff);
    }
    await this.list();
  }

  async submit(form:HTMLFormElement):Promise<void> {
    if(!this.mounted||this.busy||!modal.open)return;
    const fields=new FormData(form);
    this.busy=true;
    this.write=new AbortController();
    const {signal}=this.write;
    const actions=Array.from(modal.querySelectorAll<HTMLButtonElement>('.dialog-frame:not([hidden]) button:not(:disabled)'));
    const save=modal.querySelector<HTMLButtonElement>('button[type=submit]');
    const prior=save?.innerHTML;
    actions.forEach(button=>button.disabled=true);
    if(save)save.innerHTML=icon('LoaderCircle',15,'spin')+'处理中';
    try{
      if(form.id==='lib-category')await this.saveCategory(fields,signal);
      else await this.saveMaterial(fields,signal);
    }catch(err){if(!signal.aborted)this.warn(err);}
    finally{
      this.busy=false;
      if(save&&prior)save.innerHTML=prior;
      actions.forEach(button=>button.disabled=false);
    }
  }
}
