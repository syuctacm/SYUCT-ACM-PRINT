import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFile, copiesFromInput, MAX_SIZE, escapeHTML, validateIP, validateBinding, validNickname, defaults, defaultBinding,
  pageList, plan, enqueue, action, pause, queued, step, initial, restore } from '../src/core.ts';

const empty = () => ({...initial(0),jobs:[]});

test('formats, size and unsafe filenames', () => {
  assert.equal(checkFile('a.b.CPP', MAX_SIZE),'cpp');
  for (const args of [['a',12],['a.exe',1],['1.jpg',0],['z.png',MAX_SIZE+1],['z.pdf',0.4]]) {
    assert.throws(() => checkFile(...args));
  }
  assert.equal(escapeHTML('<a "x"&\'>'),'&lt;a &quot;x&quot;&amp;&#39;&gt;');
  assert.ok(validNickname('  队员-1 '));
  for(const value of ['',' '.repeat(4),'林'.repeat(17),'<猫>','\x00']) assert.ok(!validNickname(value));
});

test('copies are accepted only when the entire field is a valid count', () => {
  assert.equal(copiesFromInput('999'),999);
  for (const invalid of ['-2','1.5','1000','01','1e2','0','', '3 5']) assert.equal(copiesFromInput(invalid),0);
});

test('internal IPv4 and service port syntax', () => {
  for (const ip of ['10.10.31.81','192.168.0.6','172.16.1.4','172.31.255.3']) assert.ok(validateIP(ip));
  for (const ip of ['127.0.0.1','::1','10.1.2.256','10.1.2.-1','010.1.1.2','172.15.0.1',
    '172.32.2.1','10.1.1.2:80','192.169.1.1','1.1.1.1','10.0.1']) assert.ok(!validateIP(ip));
  const b = {...defaultBinding(), port:'1'};
  assert.equal(validateBinding(b),'');
  assert.equal(validateBinding({...b,port:'65535',entryPort:'1'}),'');
  for (const bad of [{ip:'10.1.2'}, {port:''}, {port:'65536'}, {port:'-1'}, {port:'0'}, {port:'1.1'},
    {port:'3e3'}, {entryPort:'0'}, {queue:'  '}, {queue:'x'.repeat(81)}, {queue:'<i>'}]) {
    assert.ok(validateBinding({...b,...bad}));
  }
});

test('positive and negative page ranges', () => {
  assert.deepEqual(pageList('',3),[1,2,3]);
  assert.deepEqual(pageList('4, 1-3，2 – 4, 7',7),[1,2,3,4,7]);
  for (const r of ['3-2','0','-3','3+5','2-9','1.2','3,','2 -', '1'.repeat(241)]) {
    assert.throws(() => pageList(r,5));
  }
  for(const n of [0,501,1.5]) assert.throws(() => pageList('',n));
});

test('sheet counts round per copy, including the unpaired last side', () => {
  assert.equal(plan(defaults(),5).sheets,5);
  const p = {...defaults(),nup:2,duplex:'long',copies:2};
  assert.deepEqual(plan(p,5),{pages:[1,2,3,4,5],faces:3,sheets:4,manual:true});
  assert.equal(plan(p,2).manual,false);
  assert.equal(plan({...p,range:'1,3',copies:999},5).sheets,999);
  for (const bad of [{copies:0},{copies:1.1},{copies:1000},{nup:3},{quality:300},{duplex:'auto'},
    {paper:'A3'}, {paper:'toString'}, {toner:'on'}, {landscape:0}]) assert.throws(() => plan({...p,...bad},3));
});

test('FIFO queue waits for a deliberate paper flip before the next job', () => {
  const store = empty(), settings = {...defaults(),duplex:'short'};
  const a = enqueue(store,'a.pdf',4,settings,0);
  settings.copies = 5;
  assert.equal(a.settings.copies,1);
  const b = enqueue(store,'b.cpp',2,defaults(),1);
  assert.deepEqual(queued(store),[a,b]);
  assert.equal(b.state,'waiting');
  assert.throws(() => action(store,a.id,'resume',4));
  assert.ok(step(store,20000));
  assert.equal(a.state,'turn');
  assert.ok(!step(store,60000));
  pause(store,true,70000);
  assert.throws(() => action(store,a.id,'resume',70001));
  pause(store,false,70002);
  action(store,a.id,'resume',71000);
  assert.equal(a.back,true);
  step(store,90000);
  assert.equal(a.state,'done');
  assert.equal(b.state,'printing');
  pause(store,true,90001);
  assert.equal(step(store,900000),false);
  pause(store,false,900010);
  assert.equal(b.at,900010);
  action(store,b.id,'cancel',900011);
  assert.equal(b.state,'canceled');
  assert.throws(() => action(store,a.id,'cancel',910000));
  assert.throws(() => action(store,'missing','cancel',990000));
  assert.equal(queued(store).length,0);
});

test('paused queue, limits and cancel while waiting', () => {
  const store = empty();
  pause(store,true,0);
  pause(store,true,0);
  assert.throws(() => enqueue(store,'',1,defaults(),0));
  assert.throws(() => enqueue(store,'a'.repeat(257),1,defaults(),0));
  const jobs = Array.from({length:30},(_,i) => enqueue(store,String(i),2,defaults(),i));
  assert.throws(() => enqueue(store,'extra',2,defaults(),40));
  assert.equal(jobs[0].state,'waiting');
  action(store,jobs[1].id,'cancel',60);
  pause(store,false,62);
  assert.equal(jobs[0].state,'printing');
  step(store,20000);
  assert.equal(jobs[2].state,'printing');
  const data = empty();
  for (let i=0;i<82;i++) {
    const job = enqueue(data,String(i),1,defaults(),i);
    action(data,job.id,'cancel',i);
  }
  assert.equal(data.jobs.length,80);
});

test('only future tasks follow a saved rebind, even after reopening', () => {
  const store=empty();
  store.binding={...defaultBinding(),port:'18631'};
  const a=enqueue(store,'a.pdf',2,defaults(),0);
  store.binding.ip='10.10.31.82';
  const b=enqueue(store,'b.pdf',2,defaults(),1);
  assert.equal(a.destination.ip,'10.10.31.81');
  assert.equal(b.destination.ip,'10.10.31.82');
  assert.deepEqual(restore(JSON.stringify(store),10),store);
  a.destination.port='-2';
  assert.deepEqual(restore(JSON.stringify(store),10),initial(10));
});

test('state can be read back and invalid local data resets to sample', () => {
  const origin = initial(0);
  const input = {...origin,nickname:'陈同学'};
  assert.deepEqual(restore(JSON.stringify(input),0),input);
  for (const copy of [{serial:'a'},{paused:1},{nickname:''},{jobs:3},{jobs:[{}]},{binding:{port:'1'}},
    {binding:{...defaultBinding(),ip:'127.0.0.1'}}]) {
    assert.deepEqual(restore(JSON.stringify({...input,...copy}),0),origin);
  }
  for (const item of [{name:3},{owner:9},{created:'0'},{at:null},{mine:null},{state:'bad'},{back:0},{settings:{}}]) {
    assert.deepEqual(restore(JSON.stringify({...input,jobs:[{...input.jobs[0],...item}]}),0),origin);
  }
  assert.deepEqual(restore('oops',0),origin);
  assert.deepEqual(restore(null,0),origin);
});
