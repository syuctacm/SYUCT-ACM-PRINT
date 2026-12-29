import { type ScaleMode, validateScaling } from './scale.ts';

export const MODEL = 'HP Laser 101-105';
export const MAX_SIZE = 20 * 1024 * 1024;
export const PAGE_LIMIT = 500;
export const OFFICE = ['docx','doc','xlsx','xls','pptx','ppt'];
export const SUPPORTED = ['pdf', ...OFFICE, 'jpg', 'jpeg', 'png', 'txt', 'cpp', 'cc', 'c', 'h', 'py', 'java'];
export const PAPERS = { A4: [210, 297], A5: [148, 210], B5: [182, 257], Letter: [216, 279] };
export const LAYOUTS = [1, 2, 4, 6, 9, 16];
export type Binding = { ip: string; port: string; entryPort: string; queue: string };
export type Settings = {
  paper: keyof typeof PAPERS; landscape: boolean; duplex: 'none' | 'long' | 'short';
  copies: number; nup: number; range: string; quality: 600 | 1200; toner: boolean;
  scaleMode: ScaleMode; scalePercent: number;
};
export type Status = 'waiting' | 'printing' | 'turn' | 'done' | 'canceled' | 'uncertain';
export type Job = {
  id: string; name: string; owner: string; mine: boolean; pages: number;
  settings: Settings; state: Status; created: number; at: number; back: boolean;
  destination?: Binding; message?: string;
};
export type Account = {uid:number;name:string;issued?:number};
export type Client = {
  id:number;label:string;binding:Binding;status:string;selected:boolean;online:boolean;
  trusted:boolean;added:number;lastSeen:number;connected:boolean;version:string;target:string;linkExpires:number;
  updateState:'idle'|'queued'|'downloading'|'ready'|'installing'|'failed'|'current';
};
export type Store = {
  role?: 'user' | 'owner' | 'admin'; uid?: number; admins?: Account[];
  online?: boolean; paired?: boolean; deviceStatus?: string; deviceVersion?: number; total?: number;
  clients?: Client[]; libraryPending?: number;
  nickname: string; jobs: Job[]; paused: boolean; binding: Binding; serial: number;
};
export const defaults = (): Settings => ({
  paper: 'A4', landscape: false, duplex: 'none', copies: 1,
  range: '', nup: 1, quality: 600, toner: false, scaleMode: 'fit', scalePercent: 100
});
export const defaultBinding = (): Binding => ({
  ip: '10.10.31.81', port: '', entryPort: '', queue: MODEL
});

export function escapeHTML(input: unknown): string {
  const byChar: Record<string, string> = {
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  };
  return String(input).replace(/[&<>"']/g, c => byChar[c]);
}

export function checkFile(name: string, size: number): string {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  if (!SUPPORTED.includes(ext)) throw Error('格式不支持，请选择 PDF、Word、Excel、PPT、JPG、PNG、文本或代码文件。');
  if (!Number.isSafeInteger(size) || size < 1) throw Error('文件为空，请换一个文件。');
  if (size > MAX_SIZE) throw Error('文件超过 20 MB，请压缩后重新选择。');
  return ext;
}

export function validateIP(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4 || !parts.every(p => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function validateBinding(b: Binding): string {
  const validPort = (value: string) => /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 65535;
  if (!validateIP(b.ip)) return '请填写有效的内网 IPv4 地址，例如 10.10.31.81。';
  if (!validPort(b.port)) return '打印服务端口应为 1 至 65535 的整数。';
  if (b.entryPort && !validPort(b.entryPort)) return '入口端口应为 1 至 65535 的整数，也可以暂时留空。';
  if (!b.queue.trim() || b.queue.length > 80 || /[\u0000-\u001f<>]/.test(b.queue)) return '请填写有效的系统打印队列名（1–80 个字符）。';
  return '';
}

export function validNickname(value: string): boolean {
  return !!value.trim() && value.length <= 16 && !/[\u0000-\u001f<>]/.test(value);
}

export function pageList(range: string, total: number): number[] {
  if (!Number.isInteger(total) || total <= 0 || total > PAGE_LIMIT) throw Error(`请使用 1 至 ${PAGE_LIMIT} 页的文档。`);
  if (!range.trim()) return Array.from({length: total}, (_, i) => i + 1);
  if (range.length > 240) throw Error('页码范围太长，请精简后重试。');
  const pages = new Set<number>();
  for (const part of range.replaceAll('，', ',').split(',')) {
    const match = /^(\d+)(?:\s*[-–—]\s*(\d+))?$/.exec(part.trim());
    if (!match) throw Error('请输入页码，例如 1-3, 5。');
    const from = Number(match[1]), to = Number(match[2] ?? match[1]);
    if (from < 1 || from > to || to > total) throw Error(`请输入 1 至 ${total} 以内的正序页码。`);
    for (let page = from; page <= to; page++) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}

export function copiesFromInput(value: string): number {
  // 份数直接影响耗材，禁止截断长数字，或把小数、负数改写为另一个有效值。
  return /^[1-9]\d{0,2}$/.test(value) ? Number(value) : 0;
}

export function plan(s: Settings, total: number) {
  if (!Number.isInteger(s.copies) || s.copies < 1 || s.copies > 999) throw Error('份数应为 1 至 999 的整数。');
  if (!LAYOUTS.includes(s.nup) || !Object.hasOwn(PAPERS, s.paper)) throw Error('请选择有效的纸张与布局。');
  if (!['none', 'short', 'long'].includes(s.duplex) || ![600, 1200].includes(s.quality)) throw Error('打印模式或质量无效。');
  if (typeof s.landscape !== 'boolean' || typeof s.toner !== 'boolean') throw Error('方向或省墨设置无效。');
  validateScaling(s);
  const pages = pageList(s.range, total);
  const faces = Math.ceil(pages.length / s.nup);
  const manual = s.duplex !== 'none' && faces > 1;
  // 每一份都从新纸的正面开始，尾页不可和下一份共用一张纸。
  const sheets = (manual ? Math.ceil(faces / 2) : faces) * s.copies;
  return { pages, faces, sheets, manual };
}

export function isActive(job: Job): boolean {
  return ['waiting', 'printing', 'turn','uncertain'].includes(job.state);
}

export function queued(store: Store): Job[] {
  // 列表按创建时间倒序显示，处理顺序保持先进先出。
  return store.jobs.filter(isActive).reverse();
}

export function enqueue(store: Store, name: string, pages: number, settings: Settings, now: number): Job {
  plan(settings, pages);
  if (!name.trim() || name.length > 256) throw Error('文件名不能为空或超过 256 个字符。');
  if (queued(store).length >= 30) throw Error('队列已满，请先处理已有任务。');
  const job: Job = {
    id: String(++store.serial), name, pages, settings: {...settings}, state: 'waiting',
    owner: store.nickname, mine: true, created: now, at: now, back: false,
    // 设备变更只能影响下一次提交，历史记录保留当时的目标。
    destination: store.binding.port ? {...store.binding} : undefined
  };
  store.jobs.unshift(job);
  // 未处理完的任务不能被历史记录的数量限制挤掉。
  store.jobs = store.jobs.filter((j, index) => index < 80 || isActive(j));
  step(store, now);
  return job;
}

export function step(store: Store, now: number): boolean {
  if (store.paused) return false;
  const first = queued(store)[0];
  if (!first || first.state === 'turn') return false;
  if (first.state === 'waiting') {
    first.state = 'printing';
    first.at = now;
    return true;
  }
  const timing = plan(first.settings, first.pages);
  const duration = Math.min(18000, 5500 + timing.sheets * 450);
  if (now - first.at < duration) return false;
  first.state = timing.manual && !first.back ? 'turn' : 'done';
  first.at = now;
  if (first.state === 'done') step(store, now);
  return true;
}

export function action(store: Store, id: string, op: 'cancel' | 'resume', now: number): void {
  const job = store.jobs.find(j => j.id === id);
  if (!job || !isActive(job)) throw Error('该任务已结束或不存在。');
  if (op === 'resume') {
    if (job.state !== 'turn') throw Error('该任务无需翻纸。');
    if (store.paused) throw Error('请先恢复打印队列。');
    job.back = true;
    job.state = 'printing';
  } else {
    job.state = 'canceled';
  }
  job.at = now;
  step(store, now);
}

export function pause(store: Store, value: boolean, now: number): void {
  if (store.paused === value) return;
  store.paused = value;
  const first = queued(store)[0];
  if (!value && first?.state === 'printing') first.at = now;
  step(store, now);
}

export function initial(now: number): Store {
  const template = (id: string, name: string, pages: number, ago: number, state: Status, owner = '林同学'): Job => ({
    id, name, owner, pages, state, created: now - ago * 60000, settings: defaults(),
    mine: owner === '林同学', at: now, back: false
  });
  return {
    nickname: '林同学', serial: 1027, paused: false, binding: defaultBinding(),
    jobs: [
      template('1027', '图论专题训练.pdf', 8, 1, 'waiting'),
      template('1026', 'Dijkstra.cpp', 2, 18, 'done'),
      template('1025', 'ICPC 竞赛模板.pdf', 24, 68, 'done'),
      template('1024', '动态规划练习.pdf', 12, 103, 'done', '周同学'),
      template('1023', '图论知识清单.png', 1, 152, 'canceled'),
      template('1022', '线段树.cpp', 2, 244, 'done'),
      template('1021', '模拟赛题面.pdf', 19, 350, 'done', '陈同学')
    ]
  };
}

function validSavedBinding(b: Binding, draft: boolean): boolean {
  if (![b.ip, b.port, b.entryPort, b.queue].every(v=>typeof v==='string')) return false;
  if (draft && !b.port) return b.ip===defaultBinding().ip && !b.entryPort && b.queue===MODEL;
  return !validateBinding(b);
}

function validJob(job: Job): boolean {
  if (typeof job.id !== 'string' || !/^\d+$/.test(job.id)) return false;
  if (typeof job.name !== 'string' || typeof job.owner !== 'string') return false;
  if (!Number.isFinite(job.created) || !Number.isFinite(job.at) || typeof job.mine !== 'boolean') return false;
  if (!['waiting','printing','turn','done','canceled'].includes(job.state) || typeof job.back !== 'boolean') return false;
  if (job.destination!==undefined && !validSavedBinding(job.destination,false)) return false;
  // 旧版任务始终采用适合纸张，升级后保留原记录和打印电脑绑定。
  if (!Object.hasOwn(job.settings, 'scaleMode') && !Object.hasOwn(job.settings, 'scalePercent')) {
    job.settings.scaleMode = 'fit'; job.settings.scalePercent = 100;
  }
  plan(job.settings, job.pages);
  return true;
}

export function restore(raw: string | null, now: number): Store {
  if (!raw) return initial(now);
  try {
    const data: Store = JSON.parse(raw);
    if (typeof data.paused !== 'boolean' || typeof data.nickname!=='string' || !validNickname(data.nickname)) throw Error();
    if (!Number.isSafeInteger(data.serial) || !Array.isArray(data.jobs) || data.jobs.length > 110) throw Error();
    if (!data.jobs.every(validJob)) throw Error();
    if (!validSavedBinding(data.binding,true)) throw Error();
    return data;
  } catch {
    // 旧格式或损坏的演示缓存不能阻止页面加载。
    return initial(now);
  }
}
