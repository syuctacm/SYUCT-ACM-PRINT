import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const op = (p,name) => p.locator(`[data-do="${name}"]`);
const go = (p,view) => p.locator(`nav a[href="#${view}"]`).click();

const printReady = p => p.locator('#preview canvas').waitFor({timeout:20000});
const sample = (p,id) => p.locator(`[data-do="sample-doc"][data-val="${id}"]`).click();
const convertReady = p => p.locator('#pdf-view canvas').waitFor({timeout:20000});

async function save(p,button,name,id,pages) {
  const [download] = await Promise.all([p.waitForEvent('download'),op(p,button).click()]);
  assert.equal(download.suggestedFilename(),name);
  const file = resolve('test-results',id+'.pdf');
  await download.saveAs(file);
  const data = await readFile(file);
  assert.equal(data.subarray(0,5).toString(),'%PDF-');
  const doc = await PDFDocument.load(data);
  assert.equal(doc.getPageCount(),pages);
  assert.equal(doc.catalog.has(PDFName.of('AF')),false);
  return data;
}

async function verifyText(data,index) {
  const expected=[
    [/图论知识清单.*图的存储.*最短路.*最小生成树/],
    [/第1场.*星河队.*455.*追光队.*335/, /第2场.*星河队.*440.*追光队.*320/],
    [/图论专题训练.*最短路/, /今日练习.*时间复杂度/]
  ][index];
  const task=getDocument({data:Uint8Array.from(data),verbosity:0});
  try {
    const pdf=await task.promise;
    assert.equal(await pdf.getAttachments(),null);
    for (let n=1;n<=pdf.numPages;n++){
      const page=await pdf.getPage(n);
      const text=(await page.getTextContent()).items.map(i=>i.str).join('').replaceAll(/\s/g,'');
      assert.match(text,expected[n-1]);
    }
  } finally {await task.destroy();}
}

export async function office(p) {
  await go(p,'convert');
  for (const [index,stem,pages] of [[0,'图论知识清单',1],[1,'模拟赛成绩',2],[2,'图论专题训练',2]]) {
    await sample(p,index);
    await convertReady(p);
    assert.match(await p.locator('.output-panel').innerText(),/转换完成/);
    if (pages===2) {
      await op(p,'expand-pdf').click();
      await p.locator('#pdf-big canvas').waitFor();
      await p.locator('#pdf-big-nav [data-do="pdf-next"]').click();
      await p.locator('#pdf-big canvas').waitFor();
      await p.keyboard.press('Escape');
      await p.locator('#modal').waitFor({state:'hidden'});
      await convertReady(p);
      assert.match(await p.locator('#pdf-nav').innerText(),/2\s*\/\s*2/);
      assert.ok(await op(p.locator('#pdf-nav'),'pdf-next').isDisabled());
      await op(p.locator('#pdf-nav'),'pdf-prev').click();
      await convertReady(p);
    }
    const pdf = await save(p,'download-pdf',stem+'.pdf','demo-'+index,pages);
    await verifyText(pdf,index);
    await op(p,'print-pdf').click();
    await printReady(p);
    assert.match(await p.locator('.file-heading').innerText(),new RegExp(stem+'.pdf'));
    const again = await save(p,'save-pdf',stem+'.pdf','forward-'+index,pages);
    assert.ok(pdf.equals(again),'去打印应沿用原转换结果');
    await go(p,'convert');
    await convertReady(p);
    await op(p,'clear-convert').click();
  }
}

export async function officeUpload(p) {
  for (const [name,pages] of [['training.docx',1],['scores.xlsx',2],['topic.pptx',2]]) {
    await p.locator('#picker').setInputFiles(resolve('src/samples',name));
    await printReady(p);
    assert.match(await p.locator('.convert-tip').innerText(),/已转为 PDF/);
    assert.equal(await p.locator('.file-heading b').textContent(),name);
    await save(p,'save-pdf',name.split('.')[0]+'.pdf','upload-'+name,pages);
    assert.equal(await p.locator('#estimate b').textContent(),String(pages));
  }
  await go(p,'convert');
  await p.locator('#convert-picker').setInputFiles(resolve('src/samples/scores.xlsx'));
  await convertReady(p);
  await go(p,'print');
  await printReady(p);
  assert.equal(await p.locator('.file-heading b').textContent(),'topic.pptx');
  await op(p,'submit').click();
  assert.match(await p.locator('#job-details').innerText(),/topic.pptx/);
  await p.keyboard.press('Escape');
  await go(p,'convert');
  await convertReady(p);
  assert.equal(await p.locator('.output-panel .file-heading b').textContent(),'scores.pdf');
}

export async function wrongType(p) {
  await go(p,'convert');
  const bad = (name,buffer) => p.locator('#convert-picker').setInputFiles({name,mimeType:'application/octet-stream',buffer});
  await bad('invalid.docx',Buffer.from('not a docx'));
  await p.locator('.error').filter({hasText:'格式不符'}).waitFor();
  await bad('invalid.xlsx',await readFile('src/samples/training.docx'));
  await p.locator('.error').filter({hasText:'扩展名不符'}).waitFor();
  await bad('invalid.docm',Buffer.from('macro'));
  await p.locator('.error').filter({hasText:'格式不支持'}).waitFor();
  await bad('test.pdf',Buffer.from('pdf'));
  await p.locator('.error').filter({hasText:'已经是 PDF'}).waitFor();
  await sample(p,0);
  await op(p,'clear-convert').click();
  await p.locator('.drop-target').waitFor();
  await sample(p,2);
  await sample(p,1);
  await convertReady(p);
  assert.equal(await p.locator('.output-panel .file-heading b').textContent(),'模拟赛成绩.pdf');
  await go(p,'print');
  await p.locator('#picker').setInputFiles(resolve('src/samples/training.docx'));
  await op(p,'remove').click();
  await p.locator('.drop-target').waitFor();
  await p.locator('#picker').setInputFiles(resolve('src/samples/scores.xlsx'));
  await printReady(p);
  await p.locator('#picker').setInputFiles({name:'<错误>.xlsx',mimeType:'application/octet-stream',buffer:Buffer.from('!')});
  await p.locator('#upload-message').filter({hasText:'格式不符'}).waitFor();
  assert.equal(await op(p,'save-pdf').count(),0);
  assert.equal(await p.locator('#preview').count(),0);
}

export async function smallScreens(p) {
  await p.setViewportSize({width:320,height:640});
  const fits=async () => assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await go(p,'convert');
  await sample(p,1);
  await convertReady(p); await fits();
  await op(p,'expand-pdf').click();
  await p.locator('#pdf-big canvas').waitFor(); await fits();
  await op(p,'close').click();
  await op(p,'print-pdf').click(); await printReady(p); await fits();
  await p.locator('[data-do="scale"][data-val="custom"]').click();
  await p.locator('#percent').fill('150');
  await p.locator('.clip-hint').waitFor(); await fits();
  await op(p,'fit').click(); await printReady(p);
  await op(p,'submit').click();
  await p.locator('#job-details').waitFor();
  assert.match(await p.locator('#job-details').innerText(),/适合纸张/);
  await fits();
}

export async function otherFormats(p) {
  await go(p,'convert');
  const png = await p.locator('.brand').screenshot({type:'png'});
  const jpg = await p.locator('.brand').screenshot({type:'jpeg'});
  for (const [ext,data,pages] of [['py',Buffer.from('print("集训")\n'.repeat(76)),2],
    ['txt',Buffer.from('队内说明'),1],['png',png,1],['jpg',jpg,1]]) {
    const file = {name:'示例.'+ext,mimeType:'application/octet-stream',buffer:data};
    await p.locator('#convert-picker').setInputFiles(file);
    await convertReady(p);
    await save(p,'download-pdf','示例.pdf','export-'+ext,pages);
  }
  await p.locator('#convert-drop').evaluate(el=>{
    const d = new DataTransfer();
    d.items.add(new File(['#include <string>'],'<题解>&.cpp'));
    el.dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));
  });
  await convertReady(p);
  assert.match(await p.locator('.line').first().innerText(),/<题解>&.cpp/);
  assert.equal(await p.locator('.output-panel .file-heading b').textContent(),'_题解_&.pdf');
}
