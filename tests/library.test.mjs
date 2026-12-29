import {strict as assert} from 'node:assert';
import test from 'node:test';
import {browsing,editMode,libraryTitle,listURL,modeFor,packet,sameFields,submission} from '../src/library-core.ts';
const fields={title:'数据结构 & 算法',description:'图论\n实践',categoryId:1};
const categories=[{id:1,name:'数据结构',count:0}];
function form(overrides) {
  const data=new FormData();
  for(const [k,v] of Object.entries({...fields,...overrides}))data.set(k,String(v));
  return data;
}

test('review defaults and filter isolation',()=>{
  assert.deepEqual(browsing('#library/review',true),{category:0,scope:'review',q:'',page:1,status:'pending'});
  assert.equal(browsing('#library/review',false).scope,'published');
  assert.equal(browsing('#library/mine',false).scope,'mine');
  const query={...browsing('#library',false),q:'  A+B & C%  '};
  const params=new URLSearchParams(listURL(query).split('?')[1]);
  assert.equal(params.get('q'),'A+B & C%');
  assert.equal(params.get('page'),'1');
});

test('actions available in review, author, and reader views',()=>{
  for(const [state,action] of Object.entries({pending:'publish',published:'edit',hidden:'publish',rejected:'edit'})){
    const item={status:state,mine:true};
    assert.equal(modeFor('review',item),action);
    assert.equal(modeFor('published',item),'view');
    assert.equal(modeFor('mine',item),state==='published'?'suggest':'submit');
    assert.equal(modeFor('mine',item,true),state==='published'?'edit':'submit');
    assert.equal(editMode(item,true),'edit');
    assert.equal(editMode(item,false),state==='published'?'suggest':'submit');
    assert.equal(editMode({...item,mine:false},false),undefined);
    assert.equal(modeFor('mine',{...item,mine:false}),'view');
  }
});


test('suggestions are explicit and never override live data in preview',()=>{
  const item={status:'published',mine:true,proposal:{status:'pending'}};
  assert.equal(modeFor('review',item),'accept');
  assert.equal(modeFor('published',item,true),'view');
  assert.equal(modeFor('mine',item),'suggest');
  item.proposal.status='rejected';
  assert.equal(modeFor('review',item),'edit');
  assert.equal(sameFields(fields,{...fields}),true);
  for(const changed of [{title:'改名'},{description:''},{categoryId:2}]){
    assert.equal(sameFields(fields,{...fields,...changed}),false);
  }
});

test('title sanitizing, category membership and invalid fields',()=>{
  assert.equal(libraryTitle('1.1<图论>\u202e笔记.pdf'),'1.1图论笔记');
  assert.equal(libraryTitle('笔'.repeat(99)+'.docx').length,80);
  assert.deepEqual(submission(form(),categories),fields);
  for(const over of [{title:''},{title:' '.repeat(5)},{title:'t'.repeat(81)},{description:'t'.repeat(501)},
    {title:'<>x'},{description:'\u202e'},{categoryId:2}])assert.throws(()=>submission(form(over),categories));
  assert.throws(()=>submission(new FormData(),categories));
});

test('byte packet uses UTF-8 length, optional replacement only with version',async()=>{
  const body={...fields,uid:45};
  assert.throws(()=>packet(body));
  for(const upload of [true,false]){
    const metadata=upload?body:{...body,version:2};
    const blob=packet(metadata,upload?new File(['%PDF-'],'f.pdf'):undefined);
    const bytes=await blob.arrayBuffer();
    const start=4+new DataView(bytes).getUint32(0);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(bytes.slice(4,start))),metadata);
    assert.equal(new TextDecoder().decode(bytes.slice(start)),upload?'%PDF-':'');
  }
});
