import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

export const binary='dist/printer/SYUCT-ACM-Printer.exe';
export const hasRelease=existsSync(binary)&&existsSync('dist/printer/signed-release.json');
const older='1.0.1';
const action=(owner,op)=>owner.locator(`#devices [data-do=fleet][data-val="${op}"]`);
const hidden=page=>page.locator('#modal').waitFor({state:'hidden'});

async function confirm(owner,op){
  await action(owner,op).click();
  await owner.locator(`#modal [data-do=fleet-confirm][data-val="${op}"]`).click();
  if(op!=='install-link')await hidden(owner);
}

async function installationLink({owner,url}){
  await confirm(owner,'install-link');
  const input=owner.locator('#install-link');
  await input.waitFor();
  const address=await input.inputValue();
  assert.ok(address.startsWith(url+'/#install/')&&/^#install\/[A-Za-z0-9_-]{43}$/.test(new URL(address).hash));
  // 隔离系统剪贴板，避免测试链接进入剪贴板历史。
  await owner.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async text=>{
        if(text!==document.querySelector('#install-link').value)throw Error('Unexpected payload');
      }
    }});
  });
  await owner.locator('[data-do=copy-install]').click();
  await owner.locator('#copy-notice:not(:empty)').waitFor();
  assert.match(await owner.locator('#copy-notice').innerText(),/已复制/);
  await owner.locator('.dialog-actions [data-do=close]').click();
  await hidden(owner);
  await action(owner,'revoke-link').waitFor();
  return address;
}

async function visitInstaller({browser,url},address,verify){
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1366,height:878}});
  page.setDefaultTimeout(10000);
  const requests=[];
  let offsite=false;
  await page.route(/^https?:/,route=>{
    const target=route.request().url();
    if(target.startsWith(url+'/'))return route.continue();
    offsite=true;
    return route.abort();
  });
  page.on('request',req=>{
    if(req.url().startsWith(url+'/api/'))requests.push(req);
  });
  try{
    // Playwright 的原始导航异常可能包含临时链接，测试输出中只保留固定说明。
    try{await page.goto(address);}catch{throw Error('Local installer navigation failed');}
    await page.locator('#install-screen').waitFor();
    assert.ok(page.url()===url+'/');
    assert.equal(requests.length,0);
    assert.equal(await page.locator('#auth').count(),0);
    assert.ok(!(await page.locator('#app').innerHTML()).includes(address.split('/').at(-1)));
    await verify(page,requests);
    assert.equal(offsite,false);
  }finally{
    await page.close();
  }
}

async function rejected(page){
  await page.locator('#redeem-install').click();
  await page.locator('#download-status.error').waitFor();
  assert.match(await page.locator('#download-status').innerText(),/重新生成/);
  assert.equal(await page.locator('#modal a[download]').count(),0);
  await page.locator('.dialog-actions [data-do=close]').click();
  await hidden(page);
  assert.ok(await page.locator('#redeem-install').isDisabled());
}

async function malformedAndCorrupt(ctx){
  await visitInstaller(ctx,ctx.url+'/#install/invalid-ticket',async page=>{
    assert.equal(await page.locator('#redeem-install').count(),0);
    await page.locator('#leave-install').click();
    await page.locator('#auth').waitFor();
  });
  await visitInstaller(ctx,ctx.url+'/#install/'+'mock-X7'.repeat(6)+'a',async(page,requests)=>{
    await ctx.checkWidths(page,'installer');
    await page.route('**/api/install-client',route=>route.fulfill({
      status:200,body:'incomplete',headers:{'Content-Length':'10'}
    }));
    await rejected(page);
    assert.equal(requests.length,1);
    assert.equal(requests[0].method(),'POST');
    assert.equal(requests[0].url(),ctx.url+'/api/install-client');
    assert.equal(requests[0].headers()['x-print'],'1');
    assert.ok(!requests[0].headers()['referer']?.includes('#install/'));
  });
}

async function singleUse(ctx){
  const first=await installationLink(ctx);
  await visitInstaller(ctx,first,async page=>{
    await confirm(ctx.owner,'revoke-link');
    assert.equal(await action(ctx.owner,'revoke-link').count(),0);
    await rejected(page);
  });
  const second=await installationLink(ctx);
  await visitInstaller(ctx,second,async(page,requests)=>{
    await page.locator('#redeem-install').click();
    await page.locator('#modal a[download]').waitFor();
    const [file]=await Promise.all([page.waitForEvent('download'),page.locator('#modal a[download]').click()]);
    assert.equal(file.suggestedFilename(),'SYUCT-ACM-Printer.exe');
    assert.ok((await readFile(await file.path())).equals(await readFile(binary)));
    assert.equal(requests.length,1);
    await page.locator('.dialog-actions [data-do=close]').click();
    await hidden(page);
    await page.locator('#leave-install').click();
    await page.locator('#auth').waitFor();
  });
  await visitInstaller(ctx,second,rejected);
  console.log('PASS install link revocation, one-time redemption and verified binary');
}

async function stage({owner,client},updateStage,pattern,version=older){
  const reply=await client.poll({version,updateStage});
  assert.equal(reply.status(),204);
  await owner.reload();
  await owner.locator('#devices .client-version').waitFor();
  assert.match(await owner.locator('#devices .client-version').innerText(),pattern);
  return reply.headers()['x-print-update'];
}

async function staleDevice({owner}){
  const route='**/api/state';
  const outdated=async intercepted=>{
    const reply=await intercepted.fetch();
    const store=await reply.json();
    Object.assign(store.clients[0],{version:older,updateState:'current',connected:false,online:false});
    await intercepted.fulfill({response:reply,json:store});
  };
  await owner.route(route,outdated);
  try{
    await owner.reload();
    const line=owner.locator('#devices .client-version');
    await line.waitFor();
    assert.match(await line.innerText(),/有可用更新/);
    assert.doesNotMatch(await line.innerText(),/已是最新版本/);
    await action(owner,'dispatch').waitFor();
  }finally{
    await owner.unroute(route,outdated);
  }
}

async function distribute(ctx){
  const {owner,client}=ctx;
  const current=(await owner.locator('.fleet-latest').innerText()).split('v').at(-1);
  assert.match(current,/^\d+\.\d+\.\d+$/);
  assert.equal(await stage(ctx,'idle',/有可用更新/),undefined);
  await confirm(owner,'dispatch');
  assert.match(await owner.locator('.client-version').innerText(),/等待领取/);
  assert.equal((await client.poll({version:older,updateStage:'idle'})).headers()['x-print-update'],current);
  assert.equal(await stage(ctx,'downloading',/正在下载/),current);
  await confirm(owner,'cancel-update');
  assert.equal(await stage(ctx,'idle',/有可用更新/),undefined);
  await confirm(owner,'dispatch');
  assert.equal(await stage(ctx,'failed',/更新失败/),undefined);
  assert.match(await action(owner,'dispatch').innerText(),/重试更新/);
  await confirm(owner,'dispatch');
  assert.equal(await stage(ctx,'ready',/等待空闲安装/),current);
  assert.equal(await stage(ctx,'idle',/已是最新版本/,current),undefined);
  assert.equal(await action(owner,'dispatch').count(),0);
  assert.equal(await action(owner,'cancel-update').count(),0);
  console.log('PASS per-device update dispatch, cancellation, retry and completion');
}

export async function fleetFlows(ctx){
  const {owner}=ctx;
  await owner.locator('#devices .trust-mark').waitFor();
  assert.equal(await owner.locator('.trust-mark').innerText(),'已信任');
  assert.match(await owner.locator('.client-version').innerText(),/旧版/);
  assert.equal(await action(owner,'dispatch').count(),0);
  await malformedAndCorrupt(ctx);
  if(!hasRelease){
    console.log('PASS legacy handling and restricted installer, signed distribution skipped (release not built)');
    return;
  }
  await singleUse(ctx);
  await staleDevice(ctx);
  await distribute(ctx);
}
