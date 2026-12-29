import { chromium } from 'playwright-core';
import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir,readFile } from 'node:fs/promises';
import { realSamples } from './samples.mjs';
import { libraryFlows } from './library-flows.mjs';
import { binary, fleetFlows, hasRelease } from './fleet-flows.mjs';

const child=spawn(process.env.PRINT_PYTHON || 'python',['-X','utf8','tests/lab.py'],{windowsHide:true,stdio:['pipe','pipe','inherit']});
const ready=createInterface({input:child.stdout});
const shots=resolve('test-results');
const errors=[];
const [url]=await Promise.race([once(ready,'line'),once(child,'exit').then(()=>{throw Error('Test server stopped');})]);
assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/);
const browser=await chromium.launch({channel:process.env.PRINT_BROWSER || 'msedge',headless:true});
const click=(page,name)=>page.locator(`[data-do="${name}"]`).first().click();
const shot=(p,name)=>p.screenshot({path:resolve(shots,'site-'+name+'.png'),fullPage:true,animations:'disabled'});
const go=(page,hash)=>page.locator(`nav [href="#${hash}"]`).click();
const visible=(page,selector)=>page.locator(selector).first().waitFor({state:'visible'});

async function open(path='') {
  const page=await browser.newPage({viewport:{width:1366,height:878},locale:'zh-CN'});
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{
    if(m.type()==='error'&&!m.text().includes('Failed to load resource'))errors.push(m.text().slice(0,200));
  });
  page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith(url+'/'))errors.push('unexpected network origin');});
  await page.goto(url+'/'+path);
  await visible(page,'#auth');
  return page;
}

async function login(p,username,pass='local-fixture'){
  await p.locator('[name=username]').fill(username);
  await p.locator('[name=password]').fill(pass);
  await p.locator('#auth button').click();
  await visible(p,pass==='local-fixture'?'nav':'#auth-warning');
}

async function checkWidths(page,name){
  for(const width of [1366,885,390,320]){
    await page.setViewportSize({width,height:878});
    const scroll=await page.evaluate(()=>document.documentElement.scrollWidth);
    if(scroll>width+1)await shot(page,'overflow-'+name+width);
    assert.ok(scroll<=width+1,`${name} ${scroll} exceeds ${width}`);
    if(width===1366||width===390)await shot(page,name+'-'+width);
  }
  await page.setViewportSize({width:1366,height:878});
}

async function invite(api,label,ip) {
  const binding={ip,port:'443',queue:'HP Laser 101-105'};
  const key=randomBytes(48).toString('base64url');
  const reply=await api.post(url+'/api/device/pair',{data:{label,key,binding}});
  assert.equal(reply.status(),200);
  const headers={Authorization:'Bearer '+key};
  const poll=(report={})=>api.post(url+'/api/device/poll',{headers,data:{binding,status:'ready',...report}});
  const receipt=ticket=>api.post(url+'/api/device/receipt',{headers,data:{ticket,sent:true}});
  return {code:(await reply.json()).code,poll,receipt};
}

async function approve(p,device,link=false) {
  if(!link){
    await click(p,'pair');
    await p.locator('[name=code]').fill(device.code);
  }else assert.equal(await p.locator('[name=code]').inputValue(),device.code);
  await p.locator('#pair-form [type=submit]').click();
  await visible(p,'[data-do=pair-confirm]');
  assert.match(await p.locator('#modal').innerText(),/信任/);
  await click(p,'pair-confirm');
  await p.locator('#modal').waitFor({state:'hidden'});
  assert.equal((await device.poll()).headers()['x-print-active'],'1');
}

async function devices(owner,api) {
  const first=await invite(api,'一楼打印室','10.10.31.81');
  assert.equal((await first.poll()).status(),202);
  await owner.goto(url+'/#bind/'+first.code);
  await approve(owner,first,true);
  // 旧版重新配对后，可能有两条名称、IP、队列完全相同的记录。
  const second=await invite(api,'一楼打印室','10.10.31.81');
  await approve(owner,second);
  assert.equal((await first.poll()).headers()['x-print-active'],'0');
  await click(owner,'choose-device');
  assert.match(await owner.locator('#modal .spec').innerText(),/设备编号[\s\S]*#1/);
  await click(owner,'device-edit');
  await owner.locator('#modal').waitFor({state:'hidden'});
  assert.equal((await first.poll()).headers()['x-print-active'],'1');
  assert.equal((await second.poll()).headers()['x-print-active'],'0');
  await owner.reload();
  await visible(owner,'#devices .client-label em');
  const registrations=await owner.locator('#devices .client-label small').allTextContents();
  assert.ok(registrations.some(row=>row.includes('设备 #1 · 10.10.31.81')));
  assert.ok(registrations.some(row=>row.includes('设备 #2 · 10.10.31.81')));
  await checkWidths(owner,'admin');
  const duplicate=owner.locator('#devices .client-row').filter({hasText:'设备 #2 ·'});
  await duplicate.locator('[data-do=fleet][data-val=install-link]').click();
  assert.match(await owner.locator('#modal .spec').innerText(),/设备编号[\s\S]*#2/);
  await owner.locator('.dialog-actions [data-do=close]').click();
  await owner.locator('#modal').waitFor({state:'hidden'});
  await duplicate.locator('[data-do=remove-device]').click();
  assert.match(await owner.locator('#modal .spec').innerText(),/设备编号[\s\S]*#2[\s\S]*最近连接/);
  await click(owner,'device-edit');
  await owner.locator('#modal').waitFor({state:'hidden'});
  assert.equal((await second.poll()).status(),401);
  assert.equal((await first.poll()).headers()['x-print-active'],'1');
  console.log('PASS multiple devices, pairing link, switch, standby, remove');
  return first;
}

async function grant(owner,member) {
  await owner.locator('[name=uid]').fill('77');
  await owner.locator('#grant-form button').click();
  await click(owner,'set-role');
  await visible(owner,'[data-do=revoke]');
  await member.reload();
  await go(member,'admin');
  await visible(member,'#path');
  assert.equal(await member.locator('#grants').count(),0);
  await click(owner,'revoke');
  await click(owner,'set-role');
  await owner.locator('#modal').waitFor({state:'hidden'});
  await member.reload();
  await visible(member,'#upload');
  assert.equal(await member.locator('nav [href="#admin"]').count(),0);
  console.log('PASS owner grant and revoke');
}

async function job(p,client) {
  await client.poll();
  await p.reload();
  await click(p,'example');
  await visible(p,'#preview:not([aria-busy]) canvas');
  await click(p,'submit');
  const response=p.waitForResponse(r=>r.url()===url+'/api/jobs');
  await click(p,'send');
  const reply=await response;
  assert.equal(reply.status(),202,await reply.text());
  await visible(p,'#job-details');
  await shot(p,'job');
  const job=await client.poll();
  assert.equal(job.status(),200);
  const data=await job.body();
  const meta=JSON.parse(data.subarray(4,4+data.readUInt32BE()).toString());
  assert.equal(meta.queue,'HP Laser 101-105');
  assert.equal((await client.receipt(meta.ticket)).status(),200);
  await click(p,'close');
  await go(p,'jobs');
  await p.reload();
  await visible(p,'main.jobs');
  await checkWidths(p,'history');
  console.log('PASS rendered paper, receipt and job history');
}

async function verifyClientDownload(p) {
  const resource='**/api/admin/client';
  await p.route(resource,route=>route.fulfill({status:200,body:'incomplete',headers:{'Content-Length':'10'}}));
  await click(p,'client');
  await visible(p,'#download-status.error');
  assert.match(await p.locator('#download-status').innerText(),/不一致/);
  assert.equal(await p.locator('#modal a[download]').count(),0);
  await click(p,'close');
  await p.unroute(resource);
  if(!hasRelease){
    console.log('Signed Windows release not present, verified invalid download only');
    return;
  }
  await click(p,'client');
  await visible(p,'#modal a[download]');
  const [file]=await Promise.all([p.waitForEvent('download'),p.getByRole('link',{name:'保存到电脑'}).click()]);
  assert.equal(file.suggestedFilename(),'SYUCT-ACM-Printer.exe');
  assert.ok((await readFile(await file.path())).equals(await readFile(binary)));
  await click(p,'close');
  console.log('PASS verified executable download, mismatched package blocked');
}

async function ownerLogin() {
  const owner=await open('#admin');
  assert.match(await owner.locator('#auth').innerText(),/SYUCT-OJ/);
  assert.equal(await owner.locator('#auth label').first().innerText(),'SYUCT OJ的用户名');
  assert.equal(await owner.locator('[name=username]').getAttribute('placeholder'),'SYUCT OJ的用户名');
  assert.equal(await owner.locator('#auth small').count(),0);
  assert.doesNotMatch(await owner.locator('#auth').innerText(),/打印站不保存密码/);
  assert.doesNotMatch(await owner.locator('body').innerHTML(),/hydro/i);
  await click(owner,'demo-info');
  assert.match(await owner.locator('#modal').innerText(),/SYUCT-OJ/);
  await click(owner,'close');
  await checkWidths(owner,'login');
  await login(owner,'队长','invalid');
  await login(owner,'队长');
  await visible(owner,'#bind');
  assert.equal(await owner.locator('#grant-form input').getAttribute('aria-label'),'SYUCT UID');
  assert.doesNotMatch(await owner.locator('#app').innerHTML(),/hydro/i);
  await click(owner,'profile');
  assert.match(await owner.locator('#modal').innerText(),/SYUCT 用户名/);
  assert.match(await owner.locator('#modal').innerText(),/SYUCT UID/);
  assert.doesNotMatch(await owner.locator('#modal').innerText(),/hydro/i);
  await click(owner,'close');
  const [sample]=await Promise.all([owner.waitForEvent('download'),owner.getByText('下载校准页').click()]);
  assert.equal(sample.suggestedFilename(),'SYUCT-ACM-打印校准页.pdf');
  assert.ok((await readFile(await sample.path())).equals(await readFile('src/calibration.pdf')));
  console.log('PASS SYUCT labels and calibration PDF');
  return owner;
}

async function scenario() {
  await mkdir(shots,{recursive:true});
  const owner=await ownerLogin();
  await verifyClientDownload(owner);
  const member=await open('#admin');
  await login(member,'集训队员');
  await visible(member,'#upload');
  assert.ok(await member.locator('[data-do=submit]').isDisabled());
  assert.equal(await member.locator('nav [href="#admin"]').count(),0);
  await grant(owner,member);
  const client=await devices(owner,owner.request);
  await fleetFlows({owner,client,browser,url,checkWidths});
  await job(member,client);
  if(existsSync('dist/samples/stacks.docx')){
    await realSamples(member);
    console.log('PASS Word, Excel, PowerPoint and lazy-loaded PDFs');
  }else{
    await go(member,'convert');
    await click(member,'sample-doc');
    await visible(member,'#convert-drop .error');
    assert.match(await member.innerText('#convert-drop .error'),/示例文件暂不可用/);
    console.log('PASS missing example notice, private conversion cases skipped (run deploy/build_samples.py to import)');
  }
  await libraryFlows({owner,member,open,login,url,checkWidths});
  await click(owner,'profile');
  await click(owner,'logout');
  await visible(owner,'#auth');
  assert.deepEqual(errors,[]);
  console.log('PASS logout, responsive layouts, no external network or client errors');
}

try{await scenario();}
catch(e){
  for(const [i,c] of browser.contexts().entries()){
    for(const page of c.pages()){
      if(await page.locator('main.convert,#install-screen,#install-link,#pair-form,[data-do=pair-confirm]').count())continue;
      await shot(page,'failure-'+i).catch(()=>{});
      console.error((await page.locator('body').innerText()).slice(-340));
    }
  }
  console.error(errors);
  throw e;
}finally{
  await browser.close();
  child.stdin.end('\n');
  ready.close();
}
