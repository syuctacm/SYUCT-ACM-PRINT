import reading from './art/reading.svg';
import { escapeHTML as esc, SUPPORTED } from './core.ts';
import { fileSize } from './office.ts';
import { fileIcon, heading, icon, iconButton, note, prettyTime, type Glyph } from './ui.ts';
import { editMode, labels, modeFor, type Browse, type Catalogue, type Category, type Fields, type Material, type Mode } from './library-core.ts';

const courses:Glyph[]=['Laptop','Layers','ListOrdered','Settings2','Network','Server','FileCode','PencilLine','ShieldCheck','FolderOpen'];
const nav:Record<Browse['scope'],string>={published:'资料广场',mine:'我的投稿',review:'资料审核'};

export function libraryPage():string {
  return `<div class="page-head"><h1>学习资料</h1>
    <button class="primary" data-do="lib-upload" disabled>${icon('CloudUpload')}上传资料</button></div>
    <div id="catalogue" aria-busy="true"><div class="card lib-blank">${icon('LoaderCircle',26,'spin')}正在加载资料…</div></div>`;
}

function dropdown(id:string,text:string,options:string):string {
  return `<label class="select"><select aria-label="${text}" id="${id}">${options}</select>${icon('ChevronDown',15)}</label>`;
}

function options(categories:Category[],current:number,first:string):string {
  return `<option value="" ${current?'':'selected'}>${first}</option>`+categories.map(c=>
    `<option value="${c.id}" ${current===c.id?'selected':''}>${esc(c.name)}</option>`).join('');
}

function coursePanel(data:Catalogue,query:Browse,manage:string):string {
  const items=[{id:0,name:'全部课程',count:data.publishedCount},...data.categories];
  const rows=items.map(c=>`<button data-do="lib-course" data-val="${c.id}" aria-pressed="${query.category===c.id}">
    ${icon(c.id?courses[(c.id-1)%courses.length]:'LayoutGrid',17)}<span>${esc(c.name)}</span>
    ${query.scope==='published'?`<small>${c.count}</small>`:''}</button>`);
  return `<aside class="card lib-side">${heading('课程分类','BookOpen',manage)}
    <div class="lib-courses">${rows.join('')}</div></aside>`;
}

function tabs(query:Browse,data:Catalogue,staff:boolean):string {
  return Object.entries(nav).filter(([key])=>key!=='review'||staff).map(([key,label])=>{
    const count=key==='review'&&data.pendingCount?`<b>${data.pendingCount}</b>`:'';
    return `<a href="#library${key==='published'?'':'/'+key}" ${key===query.scope?'aria-current="page"':''}>${label}${count}</a>`;
  }).join('');
}

function filters(data:Catalogue,query:Browse,manage:string):string {
  const values=Object.entries(labels).map(([id,name])=>
    `<option value="${id}" ${query.status===id?'selected':''}>${name}</option>`).join('');
  const course=dropdown('lib-course','选择课程',options(data.categories,query.category,'全部课程'));
  const status=query.scope==='published'?'':dropdown('lib-status','审核状态',values);
  const label=query.category?data.categories.find(c=>c.id===query.category)?.name:'全部课程';
  return `<div class="lib-filters">
    <span class="lib-course-wide">${query.scope==='published'?esc(label):status}</span>
    <div class="lib-mobile">${course}${manage}</div>
    <span id="lib-count">${data.total} 份资料</span>
    ${iconButton('lib-refresh','RefreshCw','刷新列表')}</div>`;
}

export function catalogue(data:Catalogue,query:Browse,staff:boolean):string {
  const manage=staff?`<button class="text-btn" data-do="lib-categories">${icon('Settings2',15)}管理分类</button>`:'';
  return `<div class="lib-grid">${coursePanel(data,query,manage)}
    <section class="card lib-content"><div class="lib-toolbar">
      <nav class="lib-tabs" aria-label="资料视图">${tabs(query,data,staff)}</nav>
      <label class="search">${icon('Search',17)}
        <input type="search" id="lib-search" aria-label="搜索资料" placeholder="搜索资料或课程" maxlength="120" value="${esc(query.q)}"></label>
    </div>${filters(data,query,manage)}
    <div id="lib-results" aria-live="polite">${results(data,query,staff)}</div></section></div>`;
}

function empty(query:Browse):string {
  let title='还没有发布的资料', details='上传课程笔记或复习题，审核通过后，全队都能预览和打印。';
  let action='';
  if(query.scope==='mine'){
    title='还没有投稿';
    details='选择右上角的「上传资料」，在这里跟进审核结果。';
  }
  if(query.scope==='review'){
    title=query.status==='pending'?'没有待审核的资料':'暂无相关资料';
    details=query.status==='pending'?'队员提交的新资料会显示在这里。':'可切换审核状态查看其他资料。';
  }
  if(query.q||query.category||query.scope==='mine'&&query.status!=='all'){
    title='没有匹配的资料';
    details='试试其他关键词或课程分类。';
    action='<button class="text-btn" data-do="lib-clear">清除筛选</button>';
  }
  return `<div class="lib-blank">${reading}<b>${title}</b><p>${details}</p>${action}</div>`;
}

function published(item:Material):string {
  if(item.status!=='published')return '';
  return `<button class="secondary compact" data-do="lib-print" data-id="${item.id}">${icon('Printer',16)}打印</button>`;
}

export function statusTag(item:Material):string {
  return `<span class="lib-tag lib-${item.status}">${labels[item.status]}</span>`;
}

function proposalTag(item:Material):string {
  const proposal=item.proposal;
  if(!proposal)return '';
  const text=proposal.status==='pending'?'修改待审核':'修改已退回';
  return `<span class="lib-tag lib-${proposal.status}">${text}</span>`;
}

function row(item:Material,scope:Browse['scope'],staff:boolean):string {
  const reviewing=scope==='review', shared=scope==='published';
  const mode=modeFor(scope,item,staff), edit=editMode(item,staff);
  const action={view:'预览',submit:'修改投稿',suggest:'编辑信息',edit:'编辑信息',accept:'审核修改',
    publish:item.status==='hidden'?'管理':'审核',reject:'查看',hide:'查看',delete:'查看',decline:'查看',withdraw:'查看'}[mode];
  const quickEdit=edit&&edit!==mode?`<button class="text-btn" data-do="lib-edit" data-id="${item.id}">编辑信息</button>`:'';
  const proposal=shared?undefined:item.proposal;
  const summary=proposal?`<p class="lib-change-summary">拟改为「${esc(proposal.title)}」 · ${esc(proposal.category)}</p>`:'';
  const reason=proposal?.reason||item.reason;
  const description=reason&&!shared?`<p class="lib-reason">${esc(reason)}</p>`:
    item.description?`<p>${esc(item.description)}</p>`:'';
  const author=reviewing&&item.author?`<span>${esc(item.author)}</span>`:'';
  const props=`data-do="lib-open" data-id="${item.id}"`;
  return `<article class="lib-row">
    <button class="lib-file" ${props}>${fileIcon('file.pdf')}
      <span class="lib-text"><strong>${esc(item.title)}</strong>
        <span class="lib-meta"><span class="lib-course-tag">${esc(item.category)}</span>
        ${shared?'':statusTag(item)+proposalTag(item)}<span>${item.pages} 页 · ${fileSize(item.size)}</span>${author}
        <time>${prettyTime(proposal?.updated||item.updated)}</time></span>${summary}${description}</span>
    </button><div class="lib-actions">${quickEdit}<button class="text-btn" ${props}>${action}${icon('ChevronRight',15)}</button>
    ${published(item)}</div></article>`;
}

export function results(data:Catalogue,query:Browse,staff:boolean):string {
  if(!data.items.length)return empty(query);
  const pages=Math.ceil(data.total/data.pageSize);
  const pager=pages<2?'':`<div class="page-nav lib-pages">
    ${iconButton('lib-prev','ChevronLeft','上一组',query.page===1)}${query.page} / ${pages}
    ${iconButton('lib-next','ChevronRight','下一组',query.page>=pages)}</div>`;
  return data.items.map(item=>row(item,query.scope,staff)).join('')+pager;
}

function fields(categories:Category[],item?:Fields,category=0):string {
  return `<label>资料标题<input name="title" required maxlength="80" value="${esc(item?.title||'')}" placeholder="如 计算机组成原理期末复习提纲"></label>
    <label>课程分类<span class="select"><select name="categoryId" required>
      ${options(categories,item?.categoryId||category,'选择课程分类')}</select>${icon('ChevronDown',16)}</span></label>
    <label>资料简介 <small>选填</small><textarea name="description" maxlength="500" rows="3"
      placeholder="介绍章节、适用范围或版本">${esc(item?.description||'')}</textarea></label>`;
}

function uploadBox(item?:Material):string {
  const accept=SUPPORTED.map(ext=>'.'+ext).join(',');
  return `<input hidden id="lib-picker" type="file" accept="${accept}">
    <button type="button" id="lib-drop" data-do="lib-pick">${icon('CloudUpload',23)}
    <b>${item?'更换文件':'选择文件或拖到这里'}</b>
    <span>${item?'不更换时保留当前 PDF':'PDF、Office、图片、文本或代码 · 上限 20 MB'}</span></button>`;
}

export const warningBox='<div class="error" id="lib-warning" role="alert" hidden></div>';

function original(item:Material):string {
  return `<section class="lib-original" aria-label="当前发布的信息">
    <span>当前发布的信息</span><b>${esc(item.title)}</b><span>${esc(item.category)}</span>
    ${item.description?`<p>${esc(item.description)}</p>`:''}</section>`;
}

function editNotice(mode:Mode,item?:Material):string {
  if(!item)return '';
  if(mode==='edit'){
    if(item.status!=='published')return note('仅修改资料信息，保留文件、审核状态和原有意见。');
    return note(item.proposal?.status==='pending'?'保存将直接更新公开信息。投稿人的修改仍需单独审核。':'保存后立即更新公开信息，原 PDF 保持不变。');
  }
  if(mode==='accept')return original(item)+
    '<p class="lib-proposal-heading">投稿人的修改 <small>可修订后通过</small></p>';
  if(mode!=='suggest')return '';
  const p=item.proposal;
  const hint=p?.status==='pending'?'再次提交会替换待审修改。审核通过前，仍展示原信息。':
    '修改标题、分类或简介后提交审核。审核期间，原资料仍可预览和打印。';
  return (p?original(item):'')+(p?.reason?note('退回意见：'+esc(p.reason),'warm'):'')+note(hint);
}

export function materialForm(mode:Mode,categories:Category[],category:number,item?:Material):string {
  const isUpload=mode==='submit', editable=mode!=='view';
  const content=mode==='suggest'||mode==='accept'?item?.proposal||item:item;
  const meta=item?`<div class="lib-detail">${statusTag(item)}<span>${item.pages} 页 · ${fileSize(item.size)}</span>
    ${item.author?`<span>投稿人 · ${esc(item.author)}</span>`:''}</div>`:'';
  const readOnly=`<h3>${esc(item?.title)}</h3><b class="lib-course-tag">${esc(item?.category)}</b>
    <p class="lib-description">${esc(item?.description||'')}</p>`;
  return `<div class="lib-inspect"><div class="lib-left">
      <div id="lib-preview" class="preview"></div><div id="lib-pager" class="page-nav"></div></div>
    <form id="lib-material" class="lib-form" data-lib>${meta}
      ${item?.reason?note('审核意见：'+esc(item.reason),'warm'):''}
      ${editNotice(mode,item)}${isUpload?uploadBox(item):''}${editable?fields(categories,content,category):readOnly}
      ${isUpload?note('仅提交可分享的资料。文件在本机转为 PDF，审核通过后供全队打印。'):''}
      ${mode==='publish'?note('请核对文件、标题和课程分类。确认发布后，所有登录队员均可打印。'):''}
      ${warningBox}
    </form></div>`;
}

export function buttons(mode:Mode,item?:Material,staff=false):string {
  const confirm={submit:item?'重新提交':'提交审核',publish:'确认发布',edit:'保存修改',view:'',reject:'确认退回',
    hide:'确认下架',delete:'确认删除',suggest:'提交修改',accept:'通过修改',decline:'退回修改',withdraw:'确认撤回'}[mode];
  const action=(op:string,name:string)=>`<button class="secondary" data-do="lib-${op}">${name}</button>`;
  const buttons=[];
  if(item&&item.status!=='published'&&(item.mine||staff)&&mode!=='publish')
    buttons.push(`<button class="text-btn danger" data-do="lib-delete">${icon('Trash2',16)}删除</button><span class="spacer"></span>`);
  if(item&&mode==='publish'&&item.status==='pending')buttons.push(action('reject','退回修改'));
  if(mode==='publish'&&item?.status==='hidden')buttons.push(action('delete','删除资料'));
  if(mode==='edit'&&item?.status==='published')buttons.push(action('hide','下架资料'));
  if(mode==='accept')buttons.push(action('decline','退回修改'));
  if(item?.mine&&item.proposal&&(mode==='suggest'||mode==='edit'))buttons.push(action('withdraw','撤回修改'));
  if(mode==='view'&&item&&editMode(item,staff))buttons.push(action('edit','编辑信息'));
  if(['view','submit','suggest','edit'].includes(mode))buttons.push('<button class="secondary" data-do="close">关闭</button>');
  if(mode==='view'&&item?.status==='published')
    buttons.push(`<button class="primary" data-do="lib-print" data-id="${item.id}">${icon('Printer',17)}去打印</button>`);
  if(confirm)buttons.push(`<button id="lib-save" class="primary" form="lib-material" type="submit" disabled>${confirm}</button>`);
  return buttons.join('');
}

export function categoryRows(categories:Category[]):string {
  return categories.map(c=>`<div class="lib-category-row"><span>${esc(c.name)}</span>
    <button class="text-btn" data-do="lib-rename" data-id="${c.id}">改名</button>
    <button class="text-btn danger" data-do="lib-remove" data-id="${c.id}">删除</button></div>`).join('');
}

export function categoriesForm(categories:Category[]):string {
  return `<form id="lib-category" class="lib-category-add" data-lib>
    <input name="name" maxlength="30" required placeholder="输入新课程名称" aria-label="新课程名称">
    <button class="primary" type="submit">${icon('Plus',16)}添加</button>
    </form>${warningBox}<div class="lib-category-list">${categoryRows(categories)}</div>`;
}
