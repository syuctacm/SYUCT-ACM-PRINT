import { type Account, type Store, type Job, escapeHTML as esc } from './core.ts';
import { type View, top, footer, home, historyPage, changeFilter, live } from './pages.ts';
import { clearFile, configAction, configInput, loadFiles, startComposer, staged, printerStatus } from './composer.ts';
import { converterAction, converterPage, convertFiles, renderPDFPreview, resetConverter } from './converter.ts';
import { closeModal, dialog, get, icon, line, note, toast } from './ui.ts';
import { driverInfo, confirmCancel } from './dialogs.ts';
import { loginPage, management, printerCard, jobDetails, pairingDialog, grantList, deviceList, deviceDialog, inputPair,
         siteHelp, account, promptGrant, bindingData } from './account.ts';
import { api, APIError, printData } from './network.ts';
import { downloadClient, renderInstaller } from './download.ts';
import { applyFleet, copyInstall, fleetDialog } from './fleet-ui.ts';
import { Library } from './library.ts';
import { libraryPage } from './library-views.ts';

const modal=get<HTMLDialogElement>('#modal');
let state:Store|undefined, view:View='print', epoch=0;
let refreshing=false, working=false, printer:AbortController|undefined;
let library:Library|undefined;
const names:Record<View,string>={print:'集训队打印站',convert:'转为 PDF',library:'学习资料',jobs:'我的任务',admin:'管理后台'};

function clearSessionView():void {
  epoch++; printer?.abort();
  library?.dispose();library=undefined;
  state=undefined;
  clearFile(true); resetConverter(); closeModal();
  document.body.classList.add('signed-out');
}

function installRoute():boolean {
  const hash=location.hash;
  if(!hash.startsWith('#install/'))return false;
  // 先清除地址栏中的临时令牌，下载前不发起兑换请求。
  history.replaceState(null,'',location.pathname);
  if(working||library?.busy){
    toast('当前操作尚未完成，请在新标签页打开安装链接。',true);
    return true;
  }
  clearSessionView();
  renderInstaller(hash);
  return true;
}

function routeChanged():void {
  if(installRoute()||working)return;
  if(document.querySelector('#install-screen'))return location.reload();
  navigate();
}

function authScreen(message=''):void {
  clearSessionView();
  document.title='登录打印站 · SYUCT-ACM';
  get('#app').innerHTML=loginPage();
  if (message) warn('#auth-warning',message);
}

function warn(selector:string, text:string):void {
  const box=get(selector);
  box.textContent=text;
  box.hidden=!text;
}

function updatePrinter(data:Store):void {
  const status=data.paused?'打印队列已暂停':data.online?'':data.paired?'打印机暂不可用':'等待打印端配对';
  printerStatus(status);
}

function navigate():void {
  if (!state) return;
  library?.dispose();library=undefined;
  const hash=location.hash.slice(1);
  const invitation=/^bind\/([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})$/.exec(hash);
  if(invitation)history.replaceState(null,'','#admin');
  const isLibrary=['library','library/mine','library/review'].includes(hash);
  view=invitation?'admin':isLibrary?'library':hash==='jobs'||hash==='convert'||hash==='admin'?hash:'print';
  if (view==='admin'&&state.role==='user') {
    view='print';
    history.replaceState(null,'','#print');
    toast('管理后台仅向获授权的队员开放。',true);
  }
  if(modal.open) closeModal();
  document.body.classList.remove('signed-out');
  changeFilter(state,false,'clear');
  const page={print:home,convert:converterPage,library:libraryPage,jobs:historyPage,admin:management}[view](state);
  document.title=names[view]+' · SYUCT-ACM';
  get('#app').innerHTML=top(state,view)+`<main class="wrap ${view}">${page}</main>`+footer();
  updatePrinter(state);
  if(view==='print') startComposer();
  if(view==='library') library=new Library(state,fail);
  if(view==='convert') void renderPDFPreview();
  if(invitation&&view==='admin')inputPair(invitation[1]);
  window.scrollTo(0,0);
}

function receive(data:Store, force=false):void {
  if (state&&state.uid!==data.uid) {
    clearFile(true);resetConverter();force=true;
  }
  const old=state;
  state=data;
  if(force||!old||old.role!==data.role||old.nickname!==data.nickname) return navigate();
  if(JSON.stringify(data)===JSON.stringify(old)) return;
  live(data,view);updatePrinter(data);
  if(view==='admin'){
    get('#lib-pending').textContent=String(data.libraryPending||'');
    get('#path').innerHTML=printerCard(data);
    get('#devices').innerHTML=deviceList(data);
    if(data.role==='owner') get('#grants').innerHTML=grantList(data);
    if(old.deviceVersion!==data.deviceVersion && !document.activeElement?.closest('form') && !modal.open) navigate();
  }
  const box=modal.querySelector<HTMLElement>('#job-details');
  if(!box||!modal.open) return;
  const job=data.jobs.find(j=>j.id===box.dataset.id);
  if(!job) closeModal();
  else jobDetails(data,job,box.dataset.submitted==='true');
}

function fail(error:unknown):void {
  const message=error instanceof Error?error.message:'操作失败，请稍后重试。';
  if(error instanceof APIError&&error.status===401&&state) return authScreen(message);
  if(!state&&document.querySelector('#auth-warning')) return warn('#auth-warning',message);
  if(modal.open) closeModal();
  toast(message,true);
}

async function refresh(first=false):Promise<void> {
  if(!first&&(working||refreshing||!state||document.hidden))return;
  const mark=epoch;
  refreshing=true;
  try{
    const result=await api<Store>('state');
    if(mark===epoch){receive(result);library?.refresh();}
  }catch(err){
    if(mark!==epoch)return;
    if(first) authScreen(err instanceof APIError&&err.status===401?'':'打印站暂时不可用，请稍后重试。');
    else if(err instanceof APIError&&err.status===401) authScreen();
    else if(state?.online) receive({...state,online:false,deviceStatus:'连接中断'});
  }finally{refreshing=false;}
}

function findJob(id:string):Job {
  const job=state?.jobs.find(j=>j.id===id);
  if(!job || (!job.mine&&view!=='admin'))throw Error('任务不存在。');
  return job;
}

async function exclusive(task:()=>Promise<void>,button?:HTMLButtonElement|null):Promise<void> {
  if(working)return;
  working=true; epoch++;
  if(button)button.disabled=true;
  try{await task();}
  catch(e){fail(e);}
  finally{
    if(button?.isConnected)button.disabled=false;
    working=false;
    if(state)updatePrinter(state);
  }
}

async function formSubmit(form:HTMLFormElement):Promise<void>{
  const fields=new FormData(form);
  if(form.id==='auth'){
    warn('#auth-warning','');
    const button=get('#auth button');
    button.innerHTML=icon('LoaderCircle',16,'spin')+'正在验证';
    try{receive(await api<Store>('login','POST',Object.fromEntries(fields)),true);}
    finally{if(form.isConnected) button.innerHTML='登录 '+icon('ArrowRight',18);}
  }else if(form.id==='pair-form'){
    const code=String(fields.get('code')).trim().toUpperCase();
    try{
      const info=await api<{label:string;binding:Store['binding']}>('admin/pairing/preview','POST',{code});
      pairingDialog(info,code);
    }catch(err){
      if(err instanceof APIError&&err.status===401)throw err;
      warn('#pair-error',(err as Error).message);
    }
  }else if(form.id==='bind-form'){
    const item=bindingData(form);
    receive(await api<Store>('admin/printer','PUT',item),true);
    toast('打印电脑绑定已保存');
  }else if(form.id==='grant-form'){
    const uid=String(fields.get('uid'));
    if(!/^[1-9]\d{0,9}$/.test(uid)) throw Error('请输入有效的 UID。');
    const user=await api<Account>('admin/people/'+uid);
    if(state?.admins?.some(a=>a.uid===user.uid)) throw Error('该队员已经是打印管理员。');
    promptGrant(user,true);
  }
}

function requestSubmit(data:Store):void{
  const job=staged(data.deviceVersion!);
  const {file,settings,sheets}=job;
  dialog('确认打印',`<p>${esc(file.name)}</p><div class="spec">${line('打印设备',data.binding.queue)}
    ${line('打印选项',`${settings.paper} · ${settings.duplex==='none'?'单面':'手动双面'} · ${settings.copies} 份`)}
    ${line('预计用纸',`${sheets} 张`)}</div>${note('确认后将发送选中的纸面。设备领取后将无法从网站撤销。','warm')}`,
    `<button data-do="close" class="secondary">返回</button>
    <button data-do="send" data-val="${data.deviceVersion}" class="primary">${icon('Printer',17)}确认打印</button>`);
}

async function submit(version:number):Promise<void>{
  if(!state?.uid||state.deviceVersion!==version)throw Error('打印设备或登录账号已变更，请重新确认。');
  const job=staged(version);
  printer=new AbortController();
  const {signal}=printer;
  dialog('提交打印','<p class="progress" id="progress-print">正在准备纸面…</p>',
    '<button class="secondary" data-do="abort-print">取消</button>');
  try{
    const payload=await printData(job,state.uid,version,signal,value=>{get('#progress-print').textContent=value;});
    get('#progress-print').textContent='正在发送到打印队列…';
    get('[data-do="abort-print"]').hidden=true;
    const reply=await api<{id:string}>('jobs','POST',payload);
    clearFile(true);
    closeModal();
    try{
      receive(await api<Store>('state'));
      jobDetails(state,findJob(reply.id),true);
    }catch{toast(`任务 #${reply.id} 已提交，请在「我的任务」查看。`);}
  }catch(err){
    if(signal.aborted)return;
    if(err instanceof APIError&&err.status===0)throw Error('未收到回执，请先在「我的任务」核对，避免重复打印。');
    throw err;
  }finally{printer=undefined;}
}

function resolveJob(job:Job):void {
  dialog('人工核对打印结果',`<p>请先在打印电脑核对「${esc(job.name)}」的实际出纸情况。选择「已送达」会继续流程，选择「结束任务」将清除剩余纸面。</p>`,
    `<button class="secondary" data-do="discard" data-id="${job.id}">结束任务</button>
      <button class="primary" data-do="confirm" data-id="${job.id}">已送达</button>`);
}

async function mutation(op:string,id:string,value:string):Promise<void>{
  if(!state)return;
  let reply: Store;
  switch(op){
    case 'logout': await api('logout','POST');return authScreen();
    case 'send': return submit(Number(value));
    case 'pause': reply=await api('admin/pause','POST',{enabled:!state.paused});break;
    case 'pair-confirm':
      reply=await api('admin/pairing/approve','POST',{code:value});
      toast('设备已绑定，等待打印端就绪');break;
    case 'device-edit': reply=await api(`admin/clients/${id}/${value}`,'POST');break;
    case 'fleet-confirm': return receive(await applyFleet(state,id,value));
    case 'set-role':
      reply=await api('admin/grants/'+id,'PUT',{enabled:value==='true'});
      toast(value==='true'?'已授予打印管理权限':'已撤销打印管理权限');break;
    case 'cancel-job':case 'resume':case 'confirm':case 'discard':
      findJob(id);
      reply=await api(`jobs/${id}/${op==='cancel-job'?'cancel':op}`,'POST');break;
    default:return;
  }
  closeModal();receive(reply);
}

function act(button:HTMLElement):void{
  const {do:op='',val='',id=''}=button.dataset;
  if(library?.busy)return;
  if(library&&op.startsWith('lib-'))return library.act(button);
  if(op==='demo-info')return siteHelp();
  if(op==='close'&&library?.back())return;
  if(op==='close'||op==='go-jobs')return closeModal();
  if(op==='abort-print'){printer?.abort();return closeModal();}
  if(!state||working)return;
  switch(op){
    case 'profile':return account(state);
    case 'driver':return driverInfo();
    case 'details':return jobDetails(state,findJob(id));
    case 'ask-cancel':return confirmCancel(findJob(id));
    case 'resolution':return resolveJob(findJob(id));
    case 'filter':return changeFilter(state,view==='admin','filter',val);
    case 'submit':return requestSubmit(state);
    case 'client': return void downloadClient();
    case 'fleet': return fleetDialog(state,id,val);
    case 'copy-install': return void copyInstall();
    case 'pair': return inputPair();
    case 'choose-device':case 'remove-device': return deviceDialog(state,id,op==='choose-device');
    case 'revoke': {
      const member=state.admins?.find(a=>a.uid===Number(id));
      if(member)promptGrant(member,false);
      return;
    }
    case 'logout':case 'send':case 'pause':case 'pair-confirm':case 'device-edit':case 'set-role':case 'fleet-confirm':
    case 'cancel-job':case 'resume':case 'confirm':case 'discard':
      void exclusive(()=>mutation(op,id,val),button as HTMLButtonElement);return;
    default:
      if(view==='convert')converterAction(op,val);
      if(view==='print')configAction(op,val);
  }
}

function select(files:FileList):void{
  if(library&&modal.open)return library.files(files);
  if(!state||modal.open||working)return;
  if(view==='print')void loadFiles(Array.from(files));
  if(view==='convert')void convertFiles(Array.from(files));
}

function bindEvents():void{
  document.addEventListener('input',e=>{
    const el=e.target;
    if(!(el instanceof HTMLInputElement||el instanceof HTMLSelectElement)||!state)return;
    if(el.id==='lib-search'&&!(e as InputEvent).isComposing)library?.filter(el.id,el.value);
    else if(el.id==='search') changeFilter(state,view==='admin','search',el.value);
    else if(el.closest('#settings'))configInput(el);
  });
  document.addEventListener('change',e=>{
    const el=e.target;
    if(el instanceof HTMLInputElement&&el.files)select(el.files);
    if(el instanceof HTMLSelectElement)library?.filter(el.id,el.value);
    if(el instanceof HTMLInputElement&&el.id==='lib-number')library?.jump(el.value);
  });
  document.addEventListener('compositionend',e=>{
    if(e.target instanceof HTMLInputElement&&e.target.id==='lib-search')library?.filter(e.target.id,e.target.value);
  });
  const drop=()=>document.querySelector('#upload,#convert-drop,#lib-drop');
  document.addEventListener('dragover',e=>{
    if(!e.dataTransfer?.types.includes('Files'))return;
    e.preventDefault();if(state&&(!modal.open||library))drop()?.classList.add('drag');
  });
  document.addEventListener('dragleave',e=>{if(!e.relatedTarget)drop()?.classList.remove('drag');});
  document.addEventListener('drop',e=>{
    e.preventDefault();drop()?.classList.remove('drag');
    if(e.dataTransfer)select(e.dataTransfer.files);
  });
  document.addEventListener('submit',e=>{
    e.preventDefault();
    const form=e.target as HTMLFormElement;
    if(form.hasAttribute('data-lib'))return void library?.submit(form);
    void exclusive(()=>formSubmit(form),form.querySelector<HTMLButtonElement>('button[type="submit"]'));
  });
  document.addEventListener('click',e=>{
    const button=(e.target as Element).closest<HTMLElement>('[data-do]');
    if(!button)return;
    try{act(button);}catch(err){fail(err);}
  });
  modal.addEventListener('click',e=>{if(e.target===modal&&!working&&!library?.busy&&!library?.back())closeModal();});
  modal.addEventListener('cancel',e=>{if(working||library?.busy||library?.back())e.preventDefault();});
  modal.addEventListener('close',()=>{if(!modal.open){library?.close();modal.replaceChildren();}});
  window.addEventListener('hashchange',routeChanged);
  window.addEventListener('focus',()=>void refresh());
  document.addEventListener('visibilitychange',()=>void refresh());
  window.setInterval(()=>void refresh(),6000);
}

bindEvents();
if(!installRoute())void refresh(true);
