import { strict as assert } from 'node:assert';
import { PDFDocument, rgb, degrees } from 'pdf-lib';

const btn = (p,op) => p.locator(`[data-do="${op}"]`);
const scale = (p,mode) => p.locator(`[data-do="scale"][data-val="${mode}"]`).click();
const ready = p => p.locator('#preview:not([aria-busy]) canvas').waitFor();
const value = p => p.locator('#sizing').textContent();
const setPct = async (p,v) => { await p.locator('#percent').fill(String(v)); await ready(p); };
const go = (p,to) => p.locator(`nav a[href="#${to}"]`).click();

async function ruler(p) {
  const pdf = await PDFDocument.create();
  const mm = 72/25.4, size = [100*mm,80*mm];
  for (const rot of [0,90]) {
    const page=pdf.addPage(size);
    page.drawRectangle({x:0,y:0,width:size[0],height:size[1],color:rgb(0,0,0)});
    page.setRotation(degrees(rot));
  }
  const file = {name:'尺寸标准.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())};
  await p.locator('#picker').setInputFiles(file);
  await ready(p);
}

// Read actual black pixels on each axis, independently of the dimensions displayed by the UI.
async function measure(p,width,height) {
  const [w,h] = await p.locator('#preview canvas').evaluate(canvas=>{
    const {width:w,height:h}=canvas;
    const ctx=canvas.getContext('2d');
    const len=data => data.filter((v,i)=>i%4===0 && v<64).length;
    const scale=297/h;
    return [len(ctx.getImageData(0,Math.floor(h/2),w,1).data)*scale,
            len(ctx.getImageData(Math.floor(w/2),0,1,h).data)*scale];
  });
  assert.ok(Math.abs(w-width)<0.5 && Math.abs(h-height)<0.5,`${w}×${h} vs ${width}×${height}`);
}

export async function dimensions(p) {
  await ruler(p);
  await measure(p,201.53,161.22);
  assert.match(await value(p),/201.5%/);
  await scale(p,'actual'); await ready(p);
  await measure(p,100,80);
  assert.match(await value(p),/100% · 100 × 80 mm/);
  assert.equal(await btn(p,'fit').count(),0);
  await btn(p,'next').click(); await ready(p);
  await measure(p,80,100);
  await scale(p,'custom'); await ready(p);
  await setPct(p,75);
  await measure(p,60,75);
  assert.equal(await p.locator('#percent-slider').inputValue(),'75');
  await setPct(p,25); await measure(p,20,25);
  await setPct(p,400); await measure(p,201.53,288.53);
  assert.match(await value(p),/边缘可能被裁切/);
  await btn(p,'fit').click(); await ready(p);
  assert.equal(await btn(p,'fit').count(),0);
  await scale(p,'custom'); await setPct(p,125);
  await go(p,'jobs'); await go(p,'print'); await ready(p);
  await measure(p,100,125);
  await btn(p,'submit').click();
  assert.match(await p.locator('#job-details').innerText(),/自定义 · 125%/);
  await p.keyboard.press('Escape');
  await p.reload();
  await p.locator('#recent-list .job-row').first().click();
  assert.match(await p.locator('#job-details').innerText(),/自定义 · 125%/);
}

export async function scaleInputs(p) {
  await btn(p,'example').click(); await ready(p);
  await scale(p,'actual'); await ready(p);
  assert.match(await value(p),/100% · 210 × 297 mm/);
  await scale(p,'custom'); await ready(p);
  for(const bad of ['24','401','0075','-30','70.5','1e2','<i>','']) {
    await p.locator('#percent').fill(bad);
    assert.ok(await btn(p,'submit').isDisabled());
    assert.match(await p.locator('#settings-err').innerText(),/25% 至 400%/);
  }
  await scale(p,'fit'); await ready(p);
  assert.ok(await btn(p,'submit').isEnabled());
  await scale(p,'custom'); await ready(p);
  assert.equal(await p.locator('#percent').inputValue(),'100');
  await p.locator('#percent-slider').evaluate(slider=>{
    for(let i=30;i<=85;i++){
      slider.value=String(i);
      slider.dispatchEvent(new Event('input',{bubbles:true}));
    }
  });
  await ready(p);
  assert.equal(await p.locator('#percent').inputValue(),'85');
  assert.match(await value(p),/85%/);
  await btn(p,'advanced').click();
  await p.selectOption('#nup','4'); await ready(p);
  assert.match(await value(p),/裁切/);
  assert.equal(await p.locator('#estimate b').innerText(),'2');
  await p.locator('#percent').fill('75');
  await btn(p,'reset').click(); await ready(p);
  assert.equal(await p.locator('#percent').count(),0);
  assert.equal(await p.locator('[data-do="scale"][data-val="fit"]').getAttribute('aria-pressed'),'true');
  assert.equal(await p.locator('#estimate b').innerText(),'5');
  await p.selectOption('#paper','A5'); await ready(p);
  assert.match(await value(p),/139.5/);
}
