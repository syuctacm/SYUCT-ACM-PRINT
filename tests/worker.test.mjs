import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { Ream } from 'reamkit';
import { MAX_PDF_SIZE } from '../src/office-check.ts';
import '../src/office.worker.ts';

const file = readFileSync('src/samples/training.docx');
const compressed = gzipSync(Buffer.of(1)).toString('base64');
const input = {file,fileName:'训练安排.docx',ext:'docx',regular:compressed,bold:compressed};

function send(t, payload) {
  const previous = globalThis.postMessage;
  t.after(()=>{globalThis.postMessage=previous;});
  return new Promise(resolve=>{
    globalThis.postMessage=resolve;
    globalThis.onmessage({data:payload});
  });
}

test('worker uses local fonts, ignores original attachment and reports layout loss', async t=>{
  t.mock.method(Ream,'parse',()=>({
    format:'docx',
    async convertWithReport(type,opts){
      assert.equal(type,'pdf');
      assert.equal(opts.embedSource,false);
      assert.equal(opts.fileName,input.fileName);
      assert.equal(opts.fonts.regular[0],1);
      return {bytes:Uint8Array.from([1,3,4]),losses:[{severity:'substituted'},{severity:'degraded'}]};
    }
  }));
  const result=await send(t,input);
  assert.deepEqual(result,{pdf:Uint8Array.from([1,3,4]),loss:true});
});

test('worker formats predictable user messages and cleans unexpected errors',async t=>{
  const model={format:'xls'};
  t.mock.method(Ream,'parse',()=>model);
  assert.match((await send(t,input)).error,/扩展名/);
  model.format='docx';
  const response={bytes:new Uint8Array(),losses:[]};
  model.convertWithReport=async()=>response;
  assert.match((await send(t,input)).error,/为空/);
  response.bytes={byteLength:MAX_PDF_SIZE+1};
  assert.match((await send(t,input)).error,/64 MB/);
  response.bytes=Uint8Array.from([1,2,3]);
  assert.equal((await send(t,input)).loss,false);
  response.losses=[{severity:'dropped'}];
  assert.equal((await send(t,input)).loss,true);
  model.convertWithReport=async()=>{throw Error('internal-error');};
  assert.match((await send(t,input)).error,/无法转换/);
  assert.match((await send(t,{...input,file:new Uint8Array()})).error,/格式不符/);
});
