import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults, initial, LAYOUTS, PAPERS, plan, restore } from '../src/core.ts';
import { parsePercent, positionPage, sheetGrid, scaleLabel, printSizeHint, imageDpi } from '../src/scale.ts';

const custom = scalePercent => ({...defaults(),scaleMode:'custom',scalePercent});
const actual = {...defaults(),scaleMode:'actual',scalePercent:85};
const close = (a,b) => assert.ok(Math.abs(a-b)<0.001,`${a} vs ${b}`);

test('scale modes, exact integer boundaries, labels and persistence',()=>{
  for (const value of ['25','26','100','305','400']) {
    assert.equal(parsePercent(value),Number(value));
    assert.equal(plan(custom(Number(value)),7).sheets,7);
  }
  for (const value of ['24','401','0','-50','+50','25.1','1e2','025','4096','', ' 100'])
    assert.equal(parsePercent(value),0);
  for (const value of [0,24,401,50.7,'100',null,NaN,Infinity]) assert.throws(()=>plan(custom(value),1),/缩放比例/);
  assert.throws(()=>plan({...defaults(),scaleMode:'auto'},1),/缩放方式/);
  assert.equal(scaleLabel(defaults()),'适合纸张');
  assert.equal(scaleLabel(actual),'原始大小 · 100%');
  assert.equal(scaleLabel(custom(25)),'自定义 · 25%');
  const store=initial(45);
  store.binding.port='18500';
  store.nickname='测试';
  store.jobs[0].settings=custom(78);
  const prior=structuredClone(store);
  delete prior.jobs[1].settings.scaleMode;
  delete prior.jobs[1].settings.scalePercent;
  assert.deepEqual(restore(JSON.stringify(prior),1),store);
});

test('fit, actual and percentage use the source millimeters and keep the center',()=>{
  const paper = {width:210,height:297};
  const area = {x:10,y:20,width:175,height:245};
  const fit=positionPage(paper,area,defaults());
  close(fit.height,245); close(fit.width,245*210/297);
  assert.equal(fit.clipped,false);
  const full=positionPage(paper,area,actual);
  assert.equal(full.clipped,true);
  close(full.width,210); close(full.height,297);
  assert.match(printSizeHint([full]),/100% · 210 × 297 mm/);
  const half=positionPage(paper,area,custom(50));
  close(half.width,105); close(half.height,148.5);
  close(half.x,45); close(half.y,68.25);
  assert.equal(half.clipped,false);
  assert.match(printSizeHint([half,half]),/本面缩放 50%/);
  assert.match(printSizeHint([half,full]),/50% – 100%/);
  assert.ok(positionPage({width:500,height:50},area,actual).clipped);
  assert.ok(positionPage({width:20,height:400},area,actual).clipped);
  for (const width of [0,-1,NaN,Infinity]) assert.throws(()=>positionPage({width,height:2},area,actual));
});

test('all papers, orientations and N-up layouts have bounded disjoint print slots',()=>{
  for(const landscape of [false,true]) for(const n of LAYOUTS) for(const sheet of Object.values(PAPERS)) {
    const grid = sheetGrid(sheet,landscape,n);
    const slots=Array.from({length:n},(_,i)=>grid.cell(i));
    for (const a of slots) {
      assert.ok(a.x>4 && a.y>4 && a.x+a.width<grid.width-4 && a.y+a.height<grid.height-4);
      for (const b of slots) if(a!==b)
        assert.ok(a.x+a.width<b.x || b.x+b.width<a.x || a.y+a.height<b.y || b.y+b.height<a.y);
    }
    const pos=positionPage({width:210,height:297},slots[0],defaults());
    assert.ok(!pos.clipped && pos.ratio>0);
  }
  assert.throws(()=>sheetGrid([1,100],false,1));
  assert.throws(()=>sheetGrid([100,1],false,1));
  assert.throws(()=>sheetGrid([210,297],true,5));
});

test('physical pixel density from PNG and JFIF with 96 dpi fallback',()=>{
  const data = Buffer.alloc(40);
  assert.equal(imageDpi(data,'png'),96);
  data.write('pHYs',12);
  data.writeUInt32BE(9,8);
  data.writeUInt32BE(11811,16);
  assert.equal(imageDpi(data,'png'),96);
  data[24]=1;
  close(imageDpi(data,'png'),300);
  data.write('IDAT',12);
  assert.equal(imageDpi(data,'png'),96);
  assert.equal(imageDpi(data,'jpg'),96);
  data.write('JFIF',6); data[13]=0;
  assert.equal(imageDpi(data,'jpg'),96);
  data[13]=1; data.writeUInt16BE(300,14);
  assert.equal(imageDpi(data,'jpeg'),300);
  data[13]=2; data.writeUInt16BE(100,14);
  assert.equal(imageDpi(data,'jpg'),254);
  data.writeUInt16BE(50000,14);
  assert.equal(imageDpi(data,'jpg'),96);
  assert.equal(imageDpi(new Uint8Array(),'jpg'),96);
});
