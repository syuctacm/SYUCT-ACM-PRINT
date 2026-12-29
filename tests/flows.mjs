import { chromium } from 'playwright-core';
import { office, officeUpload, wrongType, otherFormats, smallScreens } from './convert-flows.mjs';
import { dimensions, scaleInputs } from './scale-flows.mjs';
import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir } from 'node:fs/promises';

const target = pathToFileURL(resolve('dist/index.html')).href;
const shots = resolve('test-results');
const errors = [];
const net = [];
const app = await chromium.launch({channel:process.env.PRINT_BROWSER || 'msedge',headless:true});
const ruler = {width:1366,height:880};

async function setup(context) {
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if (m.type()==='error') errors.push(m.text().slice(0,180));});
  page.on('request',r=>{if(/^https?:/.test(r.url())) net.push(r.url());});
  page.setDefaultTimeout(9500);
  await page.clock.install();
  await page.goto(target);
  await page.locator('#upload').waitFor();
  await page.clock.fastForward(24000);
  return page;
}

async function scenario(name,run) {
  const ctx=await app.newContext({viewport:ruler,locale:'zh-CN'});
  try {
    const page=await setup(ctx);
    await run(page,ctx);
    console.log('PASS',name);
  } catch (error) {
    const page=ctx.pages()[0];
    if (page) await capture(page,'error-'+name);
    throw error;
  } finally {
    await ctx.close();
  }
}

const btn=(p,op)=>p.locator(`[data-do="${op}"]`);
const go=(p,to)=>p.locator(`nav a[href="#${to}"]`).click();
const pick=(p,op,val)=>p.locator(`[data-do="${op}"][data-val="${val}"]`).click();
const ready=p=>p.locator('#preview:not([aria-busy]) canvas').waitFor();
const capture=(p,name,full=false)=>p.screenshot({path:resolve(shots,name+'.png'),fullPage:full,animations:'disabled'});
async function has(p,selector,str) {
  const item = p.locator(selector);
  await item.filter({hasText:str}).waitFor();
  assert.ok((await item.innerText()).includes(str),selector+' missing '+str);
}
const disabled=async(p,val)=>assert.equal(await btn(p,'submit').isDisabled(),val);
const text=(p,selector,val)=>p.locator(selector).fill(val);
const upload=(p,name,data,mimeType='text/plain')=>p.locator('#picker').setInputFiles({name,mimeType,buffer:Buffer.from(data)});
const example=async p=>{await btn(p,'example').click(); await ready(p);};

async function options(page) {
  await btn(page,'submit').click();
  await has(page,'#toast','请先上传');
  await page.clock.fastForward(4000);
  await example(page);
  await has(page,'#estimate','5 页');
  await btn(page,'next').click();
  await ready(page);
  await has(page,'#page-nav','第 2 页');
  await btn(page,'expand').click();
  await page.locator('#big-nav [data-do="prev"]').click();
  await ready(page);
  await has(page,'#big-nav','第 1 页');
  await capture(page,'zoom');
  await page.keyboard.press('Escape');
  await pick(page,'range','custom');
  await text(page,'#range','0,5'); await disabled(page,true);
  await text(page,'#range','6-10'); await disabled(page,true);
  await text(page,'#range','1-3, 5'); await ready(page); await disabled(page,false);
  await has(page,'#estimate','4 页');
  await pick(page,'duplex','manual');
  await pick(page,'flip','short');
  await btn(page,'add').click();
  assert.equal(await page.locator('#estimate b').innerText(),'4');
  await btn(page,'advanced').click();
  await page.selectOption('#nup','2');
  await pick(page,'orientation','h');
  await page.selectOption('#quality','1200');
  await page.locator('#toner').check();
  await ready(page);
  assert.equal(await page.locator('#estimate b').innerText(),'2');
  await capture(page,'configured',true);
  await go(page,'jobs');
  await go(page,'print');
  await ready(page);
  await has(page,'#estimate','4 页');
  await btn(page,'reset').click();
  await ready(page);
  assert.equal(await page.locator('#estimate b').innerText(),'5');
  await btn(page,'remove').click();
  await page.locator('.drop-target').waitFor();
}

async function copies(page) {
  await text(page,'#copies','');
  await example(page);
  for (const val of ['1000','-2','1.5','0','01','12345','2e2','']) {
    await text(page,'#copies',val);
    await disabled(page,true);
    assert.equal(await page.inputValue('#copies'),val);
    await pick(page,'orientation','h');
    await ready(page);
    await disabled(page,true);
    assert.equal(await page.inputValue('#copies'),val);
  }
  await text(page,'#copies','3'); await disabled(page,false);
  await btn(page,'subtract').click(); await disabled(page,false);
  assert.equal(await page.locator('#estimate b').innerText(),'10');
  await text(page,'#copies','999'); assert.equal(await btn(page,'add').isDisabled(),true);
  await text(page,'#copies',''); await btn(page,'add').click(); await disabled(page,false);
  await btn(page,'submit').click();
  await has(page,'#job-details','共 5 张');
}

async function manual(page) {
  await example(page);
  await pick(page,'duplex','manual');
  await btn(page,'submit').click();
  await has(page,'#job-details','共 3 张');
  await page.clock.fastForward(26000);
  await has(page,'#job-details','待翻纸');
  await capture(page,'turn');
  await btn(page,'go-jobs').click();
  await page.locator('#records').waitFor();
  await pick(page,'filter','active');
  assert.equal(await page.locator('#records .job-row').count(),1);
  await go(page,'admin');
  await btn(page,'pause').click();
  await page.locator('#queue-state button').click();
  await has(page,'#job-details','请恢复队列');
  assert.equal(await btn(page,'resume').count(),0);
  await page.keyboard.press('Escape');
  await btn(page,'pause').click();
  await go(page,'jobs');
  await page.locator('#queue-state button').click();
  await btn(page,'resume').click();
  await has(page,'#job-details','打印背面');
  await page.clock.fastForward(25000);
  await has(page,'#job-details','已完成');
  await page.keyboard.press('Escape');
  await text(page,'#search','冬季集训题单');
  assert.equal(await page.locator('#records .job-row').count(),1);
  await pick(page,'filter','active');
  await has(page,'#records','没有符合条件');
}

async function admin(page) {
  await go(page,'admin');
  const field=n=>page.locator(`[name="${n}"]`);
  assert.equal(await field('ip').inputValue(),'10.10.31.81');
  await btn(page,'driver').click();
  await has(page,'#modal','3.13.59.00');
  await page.keyboard.press('Escape');
  await btn(page,'validate').click(); await has(page,'#bind-msg','打印服务端口');
  for (const [key,val] of [['ip','192.168.123.1112'],['ip','not-a-host'],['port','123456'],['port','-1'],['entryPort','100000']]) {
    await field('ip').fill('10.10.31.81'); await field('port').fill('18631');
    await field(key).fill(val); await btn(page,'validate').click();
    assert.equal(await field(key).inputValue(),val);
    assert.equal(await page.locator('#bind-msg').getAttribute('class'),'error');
    await has(page,'#path','待配置');
  }
  await field('entryPort').fill('15255');
  await field('ip').fill('10.10.31.82');
  await btn(page,'example-port').click();
  await field('queue').fill('校队打印 & 队列');
  await page.locator('#bind-form [type="submit"]').click();
  await has(page,'#path','10.10.31.82:18631');
  await page.reload();
  await has(page,'#path','校队打印 & 队列');
  await has(page,'#path','202.199.112.80:15255');
  await btn(page,'pause').click();
  await go(page,'print');
  await upload(page,'fenwick.cpp','int main() { return 0; }'); await ready(page);
  await btn(page,'submit').click();
  await has(page,'#job-details','队列已暂停');
  await btn(page,'ask-cancel').click();
  await btn(page,'cancel-job').click();
  await has(page,'#recent-list','已取消');
  await page.getByRole('button',{name:'演示模式',exact:true}).click();
  await btn(page,'ask-reset').click();
  await btn(page,'reset-store').click();
  await go(page,'admin');
  await has(page,'#path','待配置');
}

async function destination(page) {
  await go(page,'admin');
  await btn(page,'example-port').click();
  await page.locator('#bind-form [type="submit"]').click();
  await go(page,'print');
  await example(page);
  await btn(page,'submit').click();
  await page.keyboard.press('Escape');
  await go(page,'admin');
  await text(page,'[name="ip"]','10.10.31.82');
  await page.locator('#bind-form [type="submit"]').click();
  await has(page,'#path','10.10.31.82:18631');
  await page.locator('#records button').filter({hasText:'冬季集训题单.pdf'}).click();
  await has(page,'#job-details','10.10.31.81:18631');
  await page.keyboard.press('Escape');
  await go(page,'print');
  await example(page);
  await upload(page,'bad.pdf','bad','application/pdf');
  await has(page,'#upload-message','有效的 PDF');
  assert.equal(await page.locator('#preview').count(),0);
  await btn(page,'submit').click();
  await has(page,'#toast','请先上传');
}

async function files(page) {
  await upload(page,'bad.exe','no'); await has(page,'#upload-message','格式不支持');
  await upload(page,'empty.txt',''); await has(page,'#upload-message','文件为空');
  await upload(page,'abc.pdf','not a pdf','application/pdf'); await has(page,'#upload-message','有效的 PDF');
  await upload(page,'abc.png','not an image','image/png'); await has(page,'#upload-message','图片格式');
  await upload(page,'<题解>&.cpp','#include <iostream>\n// 中文\n'.repeat(72));
  await ready(page); await has(page,'.file-heading','<题解>&.cpp');
  await has(page,'#estimate','3 页');
  await capture(page,'code',true);
  const png=await page.locator('.brand').screenshot({type:'png'});
  await upload(page,'logo.png',png,'image/png'); await ready(page);
  await has(page,'.file-heading','logo.png');
  const jpg=await page.locator('.brand').screenshot({type:'jpeg'});
  await upload(page,'logo.jpg',jpg,'image/jpeg'); await ready(page);
  await has(page,'.file-heading','logo.jpg');
  await page.locator('#picker').setInputFiles(resolve('src/sample.pdf'));
  await ready(page); await has(page,'#estimate','5 页');
  await btn(page,'remove').click();
  await page.locator('.drop-target').evaluate(el=>{
    const d = new DataTransfer();
    d.items.add(new File(['print("hello")'],'training.py'));
    el.dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));
  });
  await ready(page); await has(page,'.file-heading','training.py');
}

async function responsive(page) {
  for (const [width,height] of [[320,640],[375,812],[390,844],[430,932],[736,800],[768,1024],[851,860],[1024,720],[1280,800]]) {
    await page.setViewportSize({width,height});
    for(const view of ['print','convert','jobs','admin']) {
      await go(page,view);
      await page.locator('main.'+view).waitFor();
      assert.equal(await page.locator('a.brand strong').textContent(),'SYUCT-ACM');
      assert.equal((await page.locator('nav a[href="#print"]').textContent()).trim(),'打印');
      assert.equal(await page.locator('footer small').innerText(),'特别鸣谢：计算机 2403 孟闯');
      if(view==='jobs') assert.equal(await page.locator('.page-head p').count(),0);
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
      assert.equal(overflow,false,`${view} overflow at ${width}`);
    }
  }
  await page.setViewportSize({width:375,height:812});
  await go(page,'print');
  await example(page);
  await pick(page,'duplex','manual');
  await btn(page,'submit').click();
  await page.clock.fastForward(22000);
  await has(page,'#job-details','待翻纸');
  await capture(page,'turn-mobile');
  await btn(page,'resume').click();
  await has(page,'#job-details','打印背面');
}

async function tabs(page,ctx) {
  const other=await ctx.newPage();
  await other.clock.install();
  await other.goto(target+'#jobs');
  await example(page);
  await pick(page,'duplex','manual');
  await btn(page,'submit').click();
  await other.locator('#queue-state button').waitFor();
  await other.clock.fastForward(65000);
  await btn(page,'resume').waitFor();
  await has(page,'#job-details','待翻纸');
}

try {
  await mkdir(shots,{recursive:true});
  const cases=[options,copies,manual,admin,destination,files,responsive,tabs,office,officeUpload,
    wrongType,otherFormats,dimensions,scaleInputs,smallScreens];
  for(const run of cases) {
    if (!process.argv[2] || process.argv.includes(run.name)) await scenario(run.name,run);
  }
  assert.deepEqual(net,[],'must not send network requests');
  assert.deepEqual(errors,[],'no uncaught browser errors');
  console.log('PASS no external HTTP requests or browser errors');
} finally { await app.close(); }
