import {
  Printer, History, SlidersHorizontal, ChevronDown, ChevronRight, ChevronLeft, ChevronUp, X,
  FileText, Files, FileCheck2, CloudUpload, FolderOpen, ArrowRight, ArrowLeft, Check, Clock3, CircleHelp,
  CircleCheck, CircleAlert, CircleX, FlaskConical, BookOpen, Settings2, Layers, Image, RotateCw,
  Minus, Plus, RectangleVertical, RectangleHorizontal, Copy, ScrollText, Trash2, Leaf,
  PanelTop, Laptop, Network, Server, Globe, ShieldCheck, Info, UserRound, SquareTerminal,
  LayoutGrid, Pause, Play, PencilLine, RefreshCw, Maximize2, Download, LoaderCircle, ListFilter, Search,
  ListOrdered, Ellipsis, Send, ListChecks, Monitor, FileCode, Upload, CheckCheck, FlipHorizontal2,
  Save, Shield, ArrowLeftRight, ExternalLink, List, ArchiveRestore, Gauge, RefreshCcw
} from 'lucide';
import { escapeHTML as esc, type Job, type Store, type Settings, plan, isActive } from './core.ts';

const icons = {
  Printer, History, SlidersHorizontal, ChevronDown, ChevronRight, ChevronLeft, ChevronUp, X,
  FileText, Files, FileCheck2, CloudUpload, FolderOpen, ArrowRight, ArrowLeft, Check, Clock3, CircleHelp,
  CircleCheck, CircleAlert, CircleX, FlaskConical, BookOpen, Settings2, Layers, Image, RotateCw,
  Minus, Plus, RectangleVertical, RectangleHorizontal, Copy, ScrollText, Trash2, Leaf,
  PanelTop, Laptop, Network, Server, Globe, ShieldCheck, Info, UserRound, SquareTerminal,
  LayoutGrid, Pause, Play, PencilLine, RefreshCw, Maximize2, Download, LoaderCircle, ListFilter, Search,
  ListOrdered, Ellipsis, Send, ListChecks, Monitor, FileCode, Upload, CheckCheck, FlipHorizontal2,
  Save, Shield, ArrowLeftRight, ExternalLink, List, ArchiveRestore, Gauge, RefreshCcw
};
export type Glyph = keyof typeof icons;

export function icon(name: Glyph, size=18, cls=''): string {
  const contents = icons[name].map(([tag, attrs]) => {
    const attributes = Object.entries(attrs).map(([k,v])=> `${k}="${v}"`).join(' ');
    return `<${tag} ${attributes}/>`;
  }).join('');
  return `<svg aria-hidden="true" class="ico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${contents}</svg>`;
}

export function get<T extends HTMLElement = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw Error('页面组件加载失败');
  return el;
}

export function fileIcon(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const [kind, label] = ext === 'pdf' ? ['pdf','PDF'] :
    ['doc','docx'].includes(ext) ? ['word','DOC'] :
    ['xls','xlsx'].includes(ext) ? ['excel','XLS'] :
    ['ppt','pptx'].includes(ext) ? ['slides','PPT'] :
    ['jpg','jpeg','png'].includes(ext) ? ['image','IMG'] :
    ext === 'txt' ? ['text','TXT'] : ['code',ext === 'cpp' || ext === 'cc' ? 'C++' : ext === 'java' ? 'Java' : ext.toUpperCase().slice(0,3)];
  return `<svg aria-hidden="true" class="fileicon ${kind}" viewBox="0 0 38 42">
    <path fill="currentColor" opacity=".115" d="M7 1h16l11 11v24a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V5a4 4 0 0 1 4-4Z"/>
    <path fill="currentColor" opacity=".7" d="M23 1v8a3 3 0 0 0 3 3h8Z"/>
    <text x="18.5" y="30" text-anchor="middle" font-family="Arial,sans-serif" fill="currentColor" font-size="11.8" font-weight="800">${esc(label)}</text>
  </svg>`;
}

export function heading(title: string, glyph: Glyph, right=''): string {
  return `<div class="card-title"><h2>${icon(glyph,20)}${title}</h2>${right}</div>`;
}
export function iconButton(op: string, glyph: Glyph, text: string, disabled = false): string {
  return `<button class="icon-btn" data-do="${op}" title="${text}" aria-label="${text}" ${disabled ? 'disabled' : ''}>${icon(glyph,17)}</button>`;
}

export function selectOptions(options: (string|number)[], value: string|number, label=(n:string|number)=>String(n)): string {
  return options.map(o => `<option value="${o}" ${o === value ? 'selected' : ''}>${label(o)}</option>`).join('');
}

export function prettyTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n:number) => String(n).padStart(2,'0');
  const day = new Date().toDateString() === d.toDateString() ? '今天' : `${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function duplexLabel(settings: Settings): string {
  if (settings.duplex === 'none') return '单面';
  return `手动双面 · ${settings.duplex === 'long' ? '长边' : '短边'}翻转`;
}

export function status(job: Job, paused: boolean): string {
  const state = paused && isActive(job) && job.state === 'waiting' ? 'paused' : job.state;
  const labels = {printing:job.back?'打印背面':'打印中',waiting:'排队中',done:'已完成',turn:'待翻纸',canceled:'已取消',paused:'已暂停',uncertain:'待核对'};
  return `<span class="tag ${state}"><i></i>${labels[state]}</span>`;
}

export function jobRow(job: Job, store: Store, type: 'mini'|'mine'|'all'): string {
  const p = plan(job.settings, job.pages);
  const {copies,paper} = job.settings;
  const more = type === 'mini' ? '' : `<span class="row-more">${paper} · ${duplexLabel(job.settings)} · ${p.sheets} 张</span>`;
  const subtitle = `${type === 'all' ? esc(job.owner)+' · ' : ''}${p.pages.length} 页 · ${copies} 份`;
  return `<button class="job-row ${type}" data-do="details" data-id="${job.id}">
    ${fileIcon(job.name)}<span class="job-left"><b>${esc(job.name)}</b><span>${subtitle}<span class="narrow-time"> · ${prettyTime(job.created)}</span></span></span>
    ${more}<time>${prettyTime(job.created)}</time>${status(job,store.paused)}${icon('ChevronRight',16,'row-arrow')}</button>`;
}

let timer: number | undefined;
export function toast(message: string, error=false): void {
  const box = get('#toast');
  window.clearTimeout(timer);
  box.innerHTML = icon(error?'CircleAlert':'CircleCheck',19)+`<span>${esc(message)}</span>`;
  box.className = error ? 'show warn' : 'show';
  timer = window.setTimeout(()=>{box.className='';}, 3400);
}

export function dialog(title: string, body: string, actions='', cls=''): void {
  const root = get<HTMLDialogElement>('#modal');
  root.className = cls;
  root.innerHTML = `<div class="dialog-frame"><header><h2 id="modal-title">${esc(title)}</h2>${iconButton('close','X','关闭')}</header>
    <div class="dialog-body">${body}</div>${actions ? `<div class="dialog-actions">${actions}</div>` : ''}</div>`;
  if (!root.open) root.showModal();
  else root.querySelector<HTMLButtonElement>('header button')?.focus();
}

export function closeModal(): void {
  get<HTMLDialogElement>('#modal').close();
}

export const line = (label: string, text: string) => `<div class="line"><span>${label}</span><b>${esc(text)}</b></div>`;
export const note = (body: string, tone='') => `<div class="info ${tone}">${icon('Info',17)}<span>${body}</span></div>`;
