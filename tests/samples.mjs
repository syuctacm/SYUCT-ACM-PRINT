import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {unzipSync,strFromU8} from 'fflate';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';

const names=['实验指导书——实验二','2026SYUCTACM新生训练','floyd最短路'];
const byAction=(p,id)=>p.locator(`[data-do="${id}"]`);
const compact=text=>text.replace(/\s/g,'');

async function checkRoster(p,text){
  const entries=unzipSync(await readFile('dist/samples/training.xlsx'));
  const cells=await p.evaluate(([strings,sheet])=>{
    const parse=s=>new DOMParser().parseFromString(s,'application/xml');
    const list=[...parse(strings).querySelectorAll('si')].map(el=>el.textContent);
    return [...parse(sheet).querySelectorAll('c[r^="C"] v')].map(el=>list[Number(el.textContent)]);
  },['xl/sharedStrings.xml','xl/worksheets/sheet1.xml'].map(k=>strFromU8(entries[k])));
  assert.equal(cells.length,141);
  // 不将实名信息写入测试日志、断言差异、截图或输出文件。
  const counts=new Map();
  cells.map(compact).forEach(v=>counts.set(v,(counts.get(v)||0)+1));
  const missing=[...counts].reduce((n,[v,c])=>n+Math.max(0,c-(text.split(v).length-1)),0);
  console.log('Roster coverage:',cells.length-1,'rows, missing:',missing);
  assert.equal(missing,0,'转换后的签到表有缺行或姓名缺字');
  assert.ok(['专业','班级','姓名','签到'].every(title=>text.includes(title)));
}

async function inspect(p,index){
  const [download]=await Promise.all([p.waitForEvent('download'),byAction(p,'download-pdf').click()]);
  assert.equal(download.suggestedFilename(),names[index]+'.pdf');
  const data=await readFile(await download.path());
  await download.delete();
  const task=getDocument({data:Uint8Array.from(data),verbosity:0});
  try{
    const doc=await task.promise;
    const pages=[];
    assert.equal(await doc.getAttachments(),null);
    for(let n=1;n<=doc.numPages;n++){
      const pg=await doc.getPage(n);
      pages.push(compact((await pg.getTextContent()).items.map(i=>i.str).join('')));
    }
    console.log('Converted example',index,doc.numPages,'pages, text lengths',pages.map(t=>t.length));
    const text=pages.join('');
    if(index===0)assert.ok(text.includes('栈')&&text.includes('队列')&&text.length>500);
    if(index===1)await checkRoster(p,text);
    if(index===2){
      assert.equal(doc.numPages,9);
      assert.ok(/floyd/i.test(text)&&text.includes('最短'));
    }
  }finally{await task.destroy();}
}

export async function realSamples(p){
  await p.locator('nav a[href="#convert"]').click();
  assert.doesNotMatch(await p.locator('main').innerText(),/冬季集训安排|寒假训练|模拟赛成绩/);
  const requests=[];
  const observe=req=>{if(req.url().includes('/api/samples/'))requests.push(req.url().split('/').pop());};
  p.on('request',observe);
  for(const index of [0,1,2]){
    const item=byAction(p,'sample-doc').nth(index);
    assert.ok((await item.innerText()).includes(names[index]));
    await item.click();
    await p.locator('#pdf-view canvas, #convert-drop .error').waitFor({timeout:52000});
    assert.equal(await p.locator('#convert-drop .error').count(),0,'Office 示例转换失败 '+index);
    assert.deepEqual(requests,['0','1','2'].slice(0,index+1));
    await inspect(p,index);
    if(index!==1)await p.screenshot({path:`test-results/site-converted-${index}.png`,animations:'disabled'});
    await byAction(p,'clear-convert').click();
  }
  p.off('request',observe);
}
