import {strict as assert} from 'node:assert';
import {resolve} from 'node:path';
import {existsSync} from 'node:fs';

const click=(p,op)=>p.locator(`[data-do="lib-${op}"]`).first().click();
const modalClosed=p=>p.locator('#modal').waitFor({state:'hidden'});
const ready=p=>p.locator('#catalogue:not([aria-busy]) .lib-toolbar').waitFor();
const preview=p=>p.locator('#lib-preview canvas').waitFor({timeout:40000});
const save=async p=>{await p.locator('#lib-save').click();await modalClosed(p);};
const close=async p=>{await p.keyboard.press('Escape');await modalClosed(p);};
const go=async(p,route='library')=>{
  await p.locator(`a[href="#${route}"]`).first().click();
  await p.waitForURL(url=>url.hash==='#'+route);
  await ready(p);
};
const change=async(p,status)=>{
  const res=p.waitForResponse(r=>r.url().includes('/api/library?')&&r.url().includes('status='+status));
  await p.selectOption('#lib-status',status);
  await res;
  await ready(p);
};
const refresh=async p=>{
  const res=p.waitForResponse(r=>r.url().includes('/api/library?'));
  await click(p,'refresh');
  await res;
  await ready(p);
};

async function checkSamples(p,url){
  for(const n of [0,1,2])assert.equal((await p.request.get(url+'/api/samples/'+n)).status(),401);
  assert.equal((await p.request.get(url+'/api/library')).status(),401);
  for(const path of ['samples/training.xlsx','lib/training.xlsx','samples/floyd.pptx']){
    assert.equal((await p.request.get(url+'/'+path)).status(),404);
  }
  const html=await (await p.request.get(url+'/')).text();
  assert.ok(!html.includes('寒假训练')&&!html.includes('冬季集训安排.docx')&&!html.includes('模拟赛成绩.xlsx'));
}

async function submit(member,checkWidths){
  await go(member);
  await checkWidths(member,'library-member');
  assert.equal(await member.locator('a[href="#library/review"]').count(),0);
  assert.equal(await member.locator('[data-do=lib-categories]').count(),0);
  await click(member,'upload');
  await member.locator('#lib-picker').setInputFiles({name:'空文件.pdf',mimeType:'application/pdf',buffer:Buffer.alloc(0)});
  await member.locator('#lib-warning:visible').waitFor();
  assert.ok(await member.locator('#lib-save').isDisabled());
  const available=existsSync('dist/samples/stacks.docx');
  const example=available?'dist/samples/stacks.docx':'src/samples/scores.xlsx';
  await member.locator('#lib-picker').setInputFiles(resolve(example));
  await preview(member);
  assert.equal(await member.inputValue('#lib-material [name=title]'),available?'stacks':'scores');
  await member.fill('#lib-material [name=title]','栈和队列实验笔记');
  await member.selectOption('#lib-material [name=categoryId]','1');
  await member.fill('#lib-material [name=description]','顺序栈、链栈与循环队列');
  await checkWidths(member,'library-submit');
  await click(member,'right');
  await preview(member);
  assert.equal(await member.inputValue('#lib-number'),'2');
  await click(member,'zoom');
  await member.locator('#lib-preview.enlarged canvas').waitFor();
  await click(member,'zoom');
  await save(member);
  await member.locator('.lib-row .lib-pending').waitFor();
  assert.ok(member.url().endsWith('#library/mine'));
  assert.equal(await member.locator('.lib-row [data-do=lib-print]').count(),0);
}

async function rejectAndResubmit(owner,member,reader,checkWidths){
  await go(reader);
  await reader.locator('.lib-blank').waitFor();
  await go(owner,'library/review');
  await owner.locator('.lib-row .lib-pending').waitFor();
  await checkWidths(owner,'library-review');
  await click(owner,'open');
  await preview(owner);
  assert.equal(await owner.inputValue('#lib-material [name=categoryId]'),'1');
  await click(owner,'reject');
  await owner.fill('#lib-decision [name=reason]','请补充本次实验的章节说明');
  await owner.locator('[form=lib-decision]').click();
  await modalClosed(owner);
  await owner.locator('.lib-blank').waitFor();
  await refresh(member);
  await member.locator('.lib-row .lib-rejected').waitFor();
  assert.match(await member.innerText('.lib-reason'),/章节说明/);
  await click(member,'open');
  await preview(member);
  await member.fill('#lib-material [name=description]','实验二 · 栈和队列的基本操作');
  await click(member,'right');
  await preview(member);
  await click(member,'delete');
  await click(member,'back');
  assert.equal(await member.inputValue('#lib-material [name=description]'),'实验二 · 栈和队列的基本操作');
  assert.equal(await member.inputValue('#lib-number'),'2');
  await save(member);
  await member.locator('.lib-row .lib-pending').waitFor();
  await refresh(reader);
  assert.equal(await reader.locator('.lib-row').count(),0);
}

async function concurrentReview(owner,url){
  const api=url+'/api/library/categories/1';
  const rename=(expectedName,name)=>owner.request.put(api,{data:{uid:387,expectedName,name},
    headers:{Origin:url,'X-Print':'1'}});
  await refresh(owner);
  assert.equal((await rename('软件工程','软件设计与工程')).status(),200);
  let unblock;
  const paused=new Promise(resolve=>{unblock=resolve;});
  const route=async r=>{await paused;await r.continue();};
  await owner.route('**/api/library?*',route);
  try{
    await click(owner,'refresh');
    await owner.locator('#catalogue[aria-busy=true]').waitFor();
    await click(owner,'open');
    await preview(owner);
    await owner.fill('#lib-material [name=title]','临时修改的标题');
    await click(owner,'reject');
    await owner.keyboard.press('Escape');
    assert.equal(await owner.inputValue('#lib-material [name=title]'),'临时修改的标题');
    unblock();
    await ready(owner);
    assert.match(await owner.innerText('.lib-courses'),/软件设计与工程/);
    assert.equal(await owner.textContent('#lib-material [name=categoryId] option:checked'),'软件工程');
    await owner.locator('#lib-save').click();
    await owner.locator('#lib-warning:visible').waitFor();
    assert.match(await owner.innerText('#lib-warning'),/更名/);
    await close(owner);
  }finally{
    unblock();
    await owner.unroute('**/api/library?*',route);
    assert.equal((await rename('软件设计与工程','软件工程')).status(),200);
  }
  console.log('PASS delayed refresh cannot change accepted category, draft survives cancel');
}

async function publish(owner,member,reader,checkWidths){
  await refresh(owner);
  await click(owner,'open');
  await preview(owner);
  await owner.selectOption('#lib-material [name=categoryId]','3');
  await owner.fill('#lib-material [name=title]','数据结构实验二 · 栈和队列');
  await checkWidths(owner,'library-publish');
  await save(owner);
  await owner.locator('.lib-blank').waitFor();
  await refresh(member);
  await member.locator('.lib-row .lib-published').waitFor();
  await refresh(reader);
  await reader.locator('.lib-row').waitFor();
  assert.match(await reader.innerText('.lib-row'),/数据结构与算法/);
  assert.doesNotMatch(await reader.innerText('.lib-row'),/集训队员|请补充/);
  await checkWidths(reader,'library-public');
  await reader.locator('[data-do=lib-course][data-val="2"]').click();
  await reader.locator('.lib-blank [data-do=lib-clear]').waitFor();
  await click(reader,'clear');
  await reader.locator('.lib-row').waitFor();
  await reader.fill('#lib-search','不存在的资料');
  await reader.locator('.lib-blank').waitFor();
  await reader.fill('#lib-search','队列');
  await reader.locator('.lib-row').waitFor();
  await reader.fill('#lib-search','搜索结果已经变化');
  await click(reader,'open');
  await preview(reader);
  await reader.locator('.lib-blank').waitFor();
  assert.equal(await reader.locator('#lib-save').count(),0);
  assert.doesNotMatch(await reader.innerText('#lib-material'),/集训队员|请补充/);
  await reader.locator('#modal [data-do=lib-print]').click();
  await reader.locator('#preview canvas').waitFor({timeout:25000});
  assert.ok(reader.url().endsWith('#print'));
  assert.equal(await reader.textContent('.file-heading b'),'数据结构实验二 · 栈和队列.pdf');
  assert.equal(await reader.textContent('#estimate b'),'2');
  await go(reader);
}

async function propose(member,reader,checkWidths){
  await refresh(member);
  await click(member,'open');
  await preview(member);
  assert.equal(await member.locator('#lib-picker').count(),0);
  await member.locator('#lib-save').click();
  await member.locator('#lib-warning:visible').waitFor();
  assert.match(await member.innerText('#lib-warning'),/请先修改/);
  await member.fill('#lib-material [name=title]','栈与队列 · 上机讲义');
  await member.selectOption('#lib-material [name=categoryId]','7');
  await member.fill('#lib-material [name=description]','修改申请中的新简介');
  await checkWidths(member,'library-suggest');
  await save(member);
  await member.locator('.lib-row .lib-pending').waitFor();
  await refresh(reader);
  assert.match(await reader.innerText('.lib-row'),/数据结构实验二/);
  assert.doesNotMatch(await reader.innerText('.lib-row'),/上机讲义|修改申请/);
  assert.equal(await reader.locator('[data-do=lib-edit]').count(),0);
  await click(reader,'open');
  await preview(reader);
  assert.equal(await reader.locator('#modal [data-do=lib-print]').count(),1);
  await close(reader);
}

async function withdraw(member){
  await click(member,'open');
  await preview(member);
  await member.fill('#lib-material [name=title]','数据结构实验二 · 栈和队列');
  await member.selectOption('#lib-material [name=categoryId]','3');
  await member.fill('#lib-material [name=description]','实验二 · 栈和队列的基本操作');
  await member.locator('#lib-save').click();
  await member.locator('#lib-warning:visible').waitFor();
  assert.match(await member.innerText('#lib-warning'),/撤回修改/);
  await click(member,'withdraw');
  await member.locator('[form=lib-decision]').click();
  await modalClosed(member);
  await member.locator('.lib-row .lib-pending').waitFor({state:'detached'});
  assert.equal(await member.locator('.lib-row .lib-published').count(),1);
  assert.equal(await member.locator('.lib-row .lib-change-summary').count(),0);
}

async function decline(owner,member){
  await refresh(owner);
  await owner.locator('.lib-row .lib-pending').waitFor();
  assert.match(await owner.innerText('.lib-row .lib-change-summary'),/上机讲义.*程序设计/);
  await click(owner,'open');
  await preview(owner);
  assert.match(await owner.innerText('.lib-original'),/数据结构实验二/);
  assert.equal(await owner.inputValue('#lib-material [name=categoryId]'),'7');
  await click(owner,'decline');
  await owner.fill('#lib-decision [name=reason]','请标出章节');
  await owner.locator('[form=lib-decision]').click();
  await modalClosed(owner);
  await owner.locator('.lib-blank').waitFor();
  await refresh(member);
  await member.locator('.lib-row .lib-rejected').waitFor();
  await click(member,'open');
  await preview(member);
  assert.match(await member.innerText('#lib-material'),/请标出章节/);
  assert.equal(await member.inputValue('#lib-material [name=title]'),'栈与队列 · 上机讲义');
  await member.fill('#lib-material [name=title]','第二章 · 栈与队列');
  await save(member);
  await member.locator('.lib-row .lib-pending').waitFor();
}

async function acceptChanges(owner,member,reader,checkWidths){
  await refresh(owner);
  await click(owner,'open');
  await preview(owner);
  assert.equal(await owner.inputValue('#lib-material [name=title]'),'第二章 · 栈与队列');
  await owner.selectOption('#lib-material [name=categoryId]','3');
  await owner.fill('#lib-material [name=description]','适用于第二次上机实验');
  await checkWidths(owner,'library-compare');
  await save(owner);
  await owner.locator('.lib-blank').waitFor();
  await refresh(reader);
  assert.match(await reader.innerText('.lib-row'),/第二章 · 栈与队列/);
  assert.match(await reader.innerText('.lib-row'),/适用于第二次/);
  assert.match(await reader.innerText('.lib-row'),/数据结构与算法/);
  await go(owner);
  await click(owner,'edit');
  await preview(owner);
  await owner.fill('#lib-material [name=title]','第二章 · 栈、链表与队列');
  await save(owner);
  await refresh(member);
  await refresh(reader);
  for(const p of [member,reader])assert.match(await p.innerText('.lib-row'),/栈、链表/);
  await go(owner,'library/review');
  console.log('PASS author metadata proposals, public print remains available, decline, resubmit, approve, direct admin edits');
}

async function categories(owner,checkWidths){
  const names=await owner.locator('.lib-courses button span').allTextContents();
  assert.deepEqual(names,['全部课程','操作系统','程序设计','计算机网络','计算机组成原理','竞赛训练','其他',
    '软件工程','数据结构与算法','数据库原理','数学基础']);
  await owner.locator('.lib-side [data-do=lib-categories]').click();
  await owner.fill('#lib-category input','编译原理');
  await owner.locator('#lib-category button').click();
  const row=title=>owner.locator('.lib-category-row').filter({hasText:title});
  await row('编译原理').waitFor();
  assert.equal(await owner.locator('.lib-category-row span').first().innerText(),'编译原理');
  await checkWidths(owner,'library-categories');
  await row('编译原理').locator('[data-do=lib-rename]').click();
  await owner.fill('#lib-category input','编译技术');
  await owner.locator('[form=lib-category]').click();
  await row('编译技术').waitFor();
  assert.equal(await owner.locator('.lib-category-row span').first().innerText(),'编译技术');
  await row('编译技术').locator('[data-do=lib-remove]').click();
  await owner.locator('[form=lib-category]').click();
  await owner.locator('.lib-category-list').waitFor();
  assert.equal(await row('编译技术').count(),0);
  await row('数据结构与算法').locator('[data-do=lib-remove]').click();
  await owner.locator('[form=lib-category]').click();
  await owner.locator('#lib-warning:visible').waitFor();
  assert.match(await owner.innerText('#lib-warning'),/仍有资料/);
  await close(owner);
}

async function hideAndRemove(owner,reader,member){
  await change(owner,'published');
  await click(owner,'open');
  await preview(owner);
  await click(owner,'hide');
  await owner.fill('#lib-decision [name=reason]','需要更新版本');
  await owner.locator('[form=lib-decision]').click();
  await modalClosed(owner);
  await owner.locator('.lib-blank').waitFor();
  await change(owner,'hidden');
  await click(owner,'edit');
  await preview(owner);
  await owner.fill('#lib-material [name=title]','已下架的实验讲义');
  await save(owner);
  await owner.locator('.lib-row .lib-hidden').waitFor();
  assert.match(await owner.innerText('.lib-row'),/需要更新版本/);
  await click(reader,'print');
  await reader.locator('#toast.warn').waitFor();
  assert.ok(reader.url().endsWith('#library'));
  await refresh(reader);
  assert.equal(await reader.locator('.lib-row').count(),0);
  await refresh(member);
  await member.locator('.lib-row .lib-hidden').waitFor();
  await click(member,'open');
  await preview(member);
  await click(member,'delete');
  await member.locator('[form=lib-decision]').click();
  await modalClosed(member);
  await member.locator('.lib-blank').waitFor();
}

export async function libraryFlows({owner,member,open,login,url,checkWidths}){
  const reader=await open('#library/review');
  await checkSamples(reader,url);
  await login(reader,'资料读者');
  await ready(reader);
  assert.ok(reader.url().endsWith('#library'));
  await submit(member,checkWidths);
  await rejectAndResubmit(owner,member,reader,checkWidths);
  await concurrentReview(owner,url);
  await publish(owner,member,reader,checkWidths);
  await propose(member,reader,checkWidths);
  await withdraw(member);
  await propose(member,reader,checkWidths);
  await decline(owner,member);
  await acceptChanges(owner,member,reader,checkWidths);
  await categories(owner,checkWidths);
  await hideAndRemove(owner,reader,member);
  assert.equal((await (await reader.request.get(url+'/api/state')).json()).jobs.length,0);
  await reader.close();
  console.log('PASS library: signed-in examples, conversion, upload, review, resubmit, publish, course management, print setup, hide and delete');
}
