import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync, zipSync } from 'fflate';
import { checkFile, OFFICE, MAX_SIZE } from '../src/core.ts';
import { validateOffice, checkArchiveSize, pdfName } from '../src/office-check.ts';
import { decode, fileSize, officePDF, savePDF } from '../src/office.ts';

test('Office extensions, modern archive structure and OLE signature',()=>{
  const binary = Uint8Array.from([208,207,17,224,161,177,26,225]);
  for(const ext of OFFICE) assert.equal(checkFile('队员.'+ext.toUpperCase(),MAX_SIZE),ext);
  for(const ext of ['docm','xlam','js','pptm','xlsm','exe']) assert.throws(()=>checkFile('队员.'+ext,3));
  for(const name of ['training.docx','scores.xlsx','topic.pptx']){
    const ext = name.split('.')[1];
    const input=readFileSync('src/samples/'+name);
    assert.doesNotThrow(()=>validateOffice(input,ext));
    assert.throws(()=>validateOffice(input,'doc'));
    assert.throws(()=>validateOffice(input,ext==='docx'?'xlsx':'docx'));
    assert.throws(()=>validateOffice(binary,ext),/密码保护/);
  }
  for(const ext of ['doc','xls','ppt']) assert.doesNotThrow(()=>validateOffice(binary,ext));
  assert.throws(()=>validateOffice(binary,'exe'),/请选择/);
  assert.throws(()=>validateOffice(new Uint8Array(),'docx'),/内容/);
  assert.throws(()=>validateOffice(zipSync({'word/document.xml':binary}),'docx'),/扩展名/);
  assert.throws(()=>validateOffice(zipSync({'xl/vbaProject.bin':binary}),'xlsx'),/不含宏/);
});

test('too many entries or excessive expanded size is rejected before extraction',()=>{
  const many = Object.fromEntries(Array.from({length:4097},(_,i)=>[String(i),new Uint8Array()]));
  assert.throws(()=>validateOffice(zipSync(many,{level:0}),'xlsx'),/过大/);
  const limit = 96*1024*1024;
  assert.doesNotThrow(()=>checkArchiveSize(limit,4096));
  for(const n of [NaN,Infinity,-1,1.2,limit+1]) assert.throws(()=>checkArchiveSize(n,2),/过大/);
  assert.throws(()=>validateOffice(Uint8Array.of(80,75,1,2),'xlsx'));
});

test('safe PDF names, decoding and file size formatting',()=>{
  assert.equal(pdfName('分组表.12.28.xlsx'),'分组表.12.28.pdf');
  assert.equal(pdfName('a<>\\b/:"?*.docx'),'a___b_____.pdf');
  assert.equal(pdfName('.docx'),'转换结果.pdf');
  assert.equal(pdfName('a'.repeat(400)+'.doc').length,184);
  assert.deepEqual(decode('UERG'),Uint8Array.from([80,68,70]));
  assert.equal(fileSize(44),'1 KB');
  assert.equal(fileSize(1048576),'1.0 MB');
});

function mocks(t) {
  const globals = {window:globalThis.window,document:globalThis.document,Worker:globalThis.Worker};
  const script = Buffer.from(gzipSync(new Uint8Array([1,2,3]))).toString('base64');
  const state = {destroyed:0,cleared:0,respond:()=>{},downloaded:false,timeout:()=>{}};
  const anchor = {click(){state.downloaded=true;}};
  globalThis.document = {getElementById:()=>({textContent:script}),createElement:()=>anchor};
  globalThis.window = {setTimeout(callback){state.timeout=callback;return 1;},clearTimeout(){state.cleared++;}};
  globalThis.Worker = class FakeWorker {
    postMessage(input){state.respond(this,input);}
    terminate(){state.destroyed++;}
  };
  t.after(()=>Object.assign(globalThis,globals));
  return state;
}

test('local worker success, layout notice, PDF download and resource release',async t=>{
  const state=mocks(t);
  for (const [ext,loss] of [['xlsx',false],['docx',false],['xlsx',true]]) {
    state.respond=(worker,input)=>worker.onmessage({data:{pdf:input.file,loss}});
    const file=new File(['PDF'],'表格.'+ext);
    const out=await officePDF(file,decode('UERG'),ext,new AbortController().signal);
    assert.equal(out.pdf.name,'表格.pdf');
    assert.equal(out.pdf.type,'application/pdf');
    assert.match(out.warning,loss?/简化/:ext==='xlsx'?/公式/:/字体/);
    savePDF(out.pdf);
    assert.ok(state.downloaded);state.timeout();
  }
  assert.equal(state.destroyed,3);
  assert.equal(state.cleared,3);
});

test('worker cancellation, timeout, failed conversion and missing assets clean up',async t=>{
  const state=mocks(t);
  for(const [mode,error] of [['abort',/取消/],['timeout',/45 秒/],['failed',/文档错误/],['error',/组件/],['throw',/组件/]]) {
    const ac=new AbortController();
    state.respond=worker=>{
      if(mode==='abort') ac.abort();
      if(mode==='timeout') state.timeout();
      if(mode==='failed') worker.onmessage({data:{error:'文档错误'}});
      if(mode==='error') worker.onerror();
      if(mode==='throw') throw Error('worker unavailable');
    };
    await assert.rejects(officePDF(new File(['bad'],'a.docx'),new Uint8Array(),'docx',ac.signal),error);
  }
  assert.equal(state.destroyed,5);
  assert.equal(state.cleared,5);
  globalThis.document.getElementById=()=>null;
  await assert.rejects(officePDF(new File([],'a'),new Uint8Array(),'doc',new AbortController().signal),/未加载/);
});
