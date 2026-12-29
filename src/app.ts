import { action, type Store, type Job, pause, restore, step, initial, validNickname } from './core.ts';
import { top, footer, type View, home, historyPage, adminPage, live, changeFilter, bindingAction } from './pages.ts';
import { details, confirmCancel, confirmReset, driverInfo, profile, help } from './dialogs.ts';
import { clearFile, configAction, configInput, loadFiles, startComposer, submitJob } from './composer.ts';
import { closeModal, get, toast } from './ui.ts';
import { convertFiles, converterAction, converterPage, renderPDFPreview, resetConverter } from './converter.ts';

const KEY = 'syuctoj.print.offline.v1';
let view: View = 'print';
let memoryOnly = false;
let state: Store = read();
const modal = get<HTMLDialogElement>('#modal');

function read(): Store {
  try { return restore(localStorage.getItem(KEY),Date.now()); }
  catch { memoryOnly=true; return initial(Date.now()); }
}

function save(): boolean {
  try {
    localStorage.setItem(KEY,JSON.stringify(state));
    return true;
  } catch {
    if (!memoryOnly) toast('浏览器无法保存本地数据，仅在本次打开时有效。',true);
    memoryOnly = true;
    return false;
  }
}

function sync(): void {
  save();
  updateVisibleJobs();
}

function updateVisibleJobs(): void {
  live(state,view);
  const node = modal.querySelector<HTMLElement>('#job-details');
  if (!modal.open || !node) return;
  const job = state.jobs.find(j=>j.id===node.dataset.id);
  if (job) details(state,job,node.dataset.submitted==='true');
  else closeModal();
}

function navigate(): void {
  const hash=location.hash.slice(1);
  view=hash==='admin' || hash==='jobs' || hash==='convert' ? hash : 'print';
  if (modal.open) closeModal();
  changeFilter(state,false,'clear');
  const page = {print:home,convert:converterPage,jobs:historyPage,admin:adminPage}[view](state);
  const title = {print:'集训队打印站',convert:'转为 PDF',jobs:'我的任务',admin:'管理后台'}[view];
  document.title = title+' · SYUCT-ACM';
  get('#app').innerHTML = top(state,view)+`<main class="wrap ${view}">${page}</main>`+footer();
  if (view==='print') startComposer();
  if (view==='convert') void renderPDFPreview();
  window.scrollTo(0,0);
}

function findJob(id: string): Job {
  const job=state.jobs.find(j=>j.id===id);
  if (!job || (!job.mine && view!=='admin')) throw Error('任务不存在。');
  return job;
}

function actions(op: string, id: string, value: string): void {
  switch (op) {
    case 'demo-info': return help();
    case 'driver': return driverInfo();
    case 'profile': return profile(state);
    case 'close': case 'go-jobs': return closeModal();
    case 'ask-reset': return confirmReset();
    case 'reset-store':
      clearFile(true); resetConverter(); state=initial(Date.now()); step(state,Date.now());
      save(); navigate(); toast('已恢复演示初始状态'); return;
    case 'filter': return changeFilter(state,view==='admin','filter',value);
    case 'pause':
      pause(state,!state.paused,Date.now()); sync();
      toast(state.paused?'已暂停模拟队列':'已恢复模拟队列'); return;
    case 'validate': case 'example-port': bindingAction(state,op); return;
    case 'details': return details(state,findJob(id));
    case 'ask-cancel': return confirmCancel(findJob(id));
    case 'cancel-job': case 'resume':
      findJob(id);
      action(state,id,op==='resume'?'resume':'cancel',Date.now());
      closeModal(); sync();
      if (op==='resume') details(state,findJob(id));
      else toast('任务已取消');
      return;
    case 'submit': {
      const job=submitJob(state);
      if (job) {sync(); details(state,job,true);}
      return;
    }
    default:
      if (view==='convert') converterAction(op,value);
      else if (view==='print') configAction(op,value);
  }
}

function forms(event: SubmitEvent): void {
  event.preventDefault();
  const form = event.target as HTMLFormElement;
  if (form.id==='bind-form' && view==='admin' && bindingAction(state,'save')) {
    if (save()) toast('绑定已保存在本机，未连接真实设备');
    else toast('配置仅在当前页面有效，浏览器未允许存储。',true);
  }
  if (form.id!=='name-form') return;
  const value=String(new FormData(form).get('nickname')??'').trim();
  if (!validNickname(value)) { get('#name-error').hidden=false; return; }
  state.nickname=value;
  const ok=save();
  closeModal();
  get('.bar').outerHTML = top(state,view);
  toast(ok?'演示昵称已更新':'仅在当前页面使用这个昵称。');
}

function dropTarget(): HTMLElement | null {
  return document.querySelector('#upload, #convert-drop');
}

function documentInteractions(): void {
  document.addEventListener('input',e=>{
    const el = e.target;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return;
    if (el.id==='search') changeFilter(state,view==='admin','search',el.value);
    else if (el.closest('#bind-form')) get('#bind-msg').hidden=true;
    else if (el.closest('#settings')) configInput(el);
  });
  document.addEventListener('change',e=>{
    const el=e.target;
    if (!(el instanceof HTMLInputElement) || !el.files) return;
    if (el.id==='picker') void loadFiles(Array.from(el.files));
    if (el.id==='convert-picker') void convertFiles(Array.from(el.files));
  });
  document.addEventListener('dragover',e=>{
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    if (!modal.open) dropTarget()?.classList.add('drag');
  });
  document.addEventListener('dragleave',e=>{
    if (!e.relatedTarget) dropTarget()?.classList.remove('drag');
  });
  document.addEventListener('drop',e=>{
    e.preventDefault();
    dropTarget()?.classList.remove('drag');
    if (modal.open || !e.dataTransfer) return;
    if (view==='print') void loadFiles(Array.from(e.dataTransfer.files));
    if (view==='convert') void convertFiles(Array.from(e.dataTransfer.files));
  });
}

function boot(): void {
  if (step(state,Date.now())) save();
  navigate();
  window.addEventListener('hashchange',navigate);
  window.addEventListener('storage',event=>{
    if (event.key!==KEY) return;
    state=restore(event.newValue,Date.now());
    if (!modal.open && !document.activeElement?.closest('form')) navigate();
    else updateVisibleJobs();
  });
  document.addEventListener('click',e=>{
    const node=(e.target as Element).closest<HTMLElement>('[data-do]');
    if (!node) return;
    const data=node.dataset;
    try { actions(data.do??'',data.id??'',data.val??''); }
    catch (error) { if(modal.open) closeModal(); toast((error as Error).message,true); }
  });
  modal.addEventListener('click',e=>{if(e.target===modal) closeModal();});
  modal.addEventListener('close',()=>{ if (!modal.open) modal.replaceChildren(); });
  document.addEventListener('submit',forms);
  documentInteractions();
  window.setInterval(()=>{if(step(state,Date.now())) sync();},450);
  if (memoryOnly) toast('存储不可用，演示仅在本次打开时有效。',true);
}

boot();
