import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';

const root = resolve('test-results');
const url = pathToFileURL(resolve('dist/index.html')).href;
const browser = await chromium.launch({
  channel:process.env.PRINT_BROWSER || 'msedge', headless:true
});
try {
  await mkdir(root,{recursive:true});
  const page = await browser.newPage({viewport:{width:1440,height:950},locale:'zh-CN'});
  page.on('console',m=>{if(m.type()!=='debug') console.log(m.type(),m.text().slice(0,300));});
  page.on('pageerror',e=>console.error(String(e).slice(0,400)));
  page.setDefaultTimeout(6500);
  await page.goto(url);
  await page.locator('#upload').waitFor();
  const snap = async (id,width,height) => {
    await page.setViewportSize({width,height});
    await page.screenshot({path:resolve(root,id+'.png'),fullPage:true,animations:'disabled'});
    const info = await page.evaluate(()=>[document.body.scrollWidth,document.body.scrollHeight]);
    console.log(id, info);
  };
  await snap('home',1440,950);
  await snap('home-small',1280,800);
  await snap('phone',390,844);
  await page.setViewportSize({width:1440,height:950});
  await page.locator('[data-do="example"]').click();
  await page.locator('#preview canvas').waitFor();
  await snap('preview',1440,950);
  await page.locator('[data-do="scale"][data-val="custom"]').click();
  await page.locator('#percent').fill('75');
  await page.locator('#preview:not([aria-busy]) canvas').waitFor();
  await snap('scale',1440,950);
  await snap('scale-mobile',375,812);
  await snap('scale-tablet',885,850);
  await page.locator('nav a[href="#convert"]').click();
  await page.locator('#convert-drop').waitFor();
  await snap('convert',1440,950);
  await snap('convert-mobile',375,812);
  await snap('convert-tablet',885,850);
  await page.locator('[data-do="sample-doc"][data-val="1"]').click();
  await page.locator('#pdf-view canvas, #convert-drop .error').waitFor({timeout:25000});
  if (await page.locator('#convert-drop .error').count()) throw Error(await page.locator('#convert-drop .error').innerText());
  await snap('converted',1440,950);
  await snap('converted-mobile',375,812);
  await snap('converted-tablet',885,850);
  await page.locator('nav a[href="#jobs"]').click();
  await snap('jobs',1440,950);
  await page.locator('main.jobs').waitFor();
  await snap('jobs-comment',885,850);
  await snap('jobs-phone',390,844);
  await page.locator('nav a[href="#admin"]').click();
  await snap('admin',1440,950);
  await snap('admin-mobile',375,812);
} finally {
  await browser.close();
}
