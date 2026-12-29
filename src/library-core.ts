export type Scope='published'|'mine'|'review';
export type Status='pending'|'published'|'rejected'|'hidden';
export type Filter=Status|'all';
export type Browse={scope:Scope;category:number;status:Filter;q:string;page:number};
export type Category={id:number;name:string;count:number};
export type Proposal=Fields&{
  id:number;category:string;status:'pending'|'rejected';reason:string;updated:number;
};
export type Material={
  id:number;title:string;description:string;categoryId:number;category:string;
  pages:number;size:number;created:number;updated:number;version:number;
  mine:boolean;author?:string;reason?:string;status:Status;proposal?:Proposal;
};
export type Catalogue={
  uid:number;items:Material[];total:number;page:number;pageSize:number;
  categories:Category[];pendingCount:number;publishedCount:number;
};
export type Fields={title:string;description:string;categoryId:number};
export const labels:Record<Filter,string>={
  all:'全部状态',pending:'待审核',published:'已发布',rejected:'已退回',hidden:'已下架'
};
export type Mode='view'|'submit'|'publish'|'edit'|'reject'|'hide'|'delete'|'suggest'|'accept'|'decline'|'withdraw';

export function browsing(hash:string,staff:boolean):Browse {
  const scope=hash==='#library/mine'?'mine':hash==='#library/review'&&staff?'review':'published';
  return {scope,category:0,q:'',status:scope==='review'?'pending':'all',page:1};
}

export function listURL(query:Browse):string {
  const {scope,category,status,q,page}=query;
  return 'library?'+new URLSearchParams({scope,category:String(category),status,q:q.trim(),page:String(page)});
}

export function modeFor(scope:Scope,item:Material,staff=false):Mode {
  if(scope==='review'){
    if(item.proposal?.status==='pending')return 'accept';
    if(item.status==='published'||item.status==='rejected')return 'edit';
    return 'publish';
  }
  if(scope==='mine'&&item.mine){
    if(item.status!=='published')return 'submit';
    return staff?'edit':'suggest';
  }
  return 'view';
}

export function editMode(item:Material,staff:boolean):Mode|undefined {
  if(staff)return 'edit';
  if(!item.mine)return;
  return item.status==='published'?'suggest':'submit';
}

export function sameFields(a:Fields,b:Fields):boolean {
  return a.title===b.title&&a.categoryId===b.categoryId&&a.description===b.description;
}

export function libraryTitle(filename:string):string {
  return Array.from(filename.replace(/\.[^.]*$/,'').replace(/[<>\p{Cc}\p{Cf}]/gu,'').trim()).slice(0,80).join('');
}

export function submission(data:FormData,categories:Category[]):Fields {
  const categoryId=Number(data.get('categoryId'));
  const title=String(data.get('title')||'').trim();
  const description=String(data.get('description')||'').trim();
  if(!title || title.length>80)throw Error('标题应为 1 至 80 个字符。');
  if(description.length>500)throw Error('资料简介不能超过 500 个字符。');
  if(/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(title+description))
    throw Error('请移除尖括号或不可见控制字符。');
  if(!categories.some(c=>c.id===categoryId))throw Error('请选择课程分类。');
  return {title,description,categoryId};
}

export function packet(header:Fields&{uid:number;version?:number},pdf?:File):Blob {
  if(!pdf&&!header.version)throw Error('请先选择一份资料。');
  const body=new TextEncoder().encode(JSON.stringify(header));
  const size=new ArrayBuffer(4);
  new DataView(size).setUint32(0,body.length);
  return new Blob(pdf?[size,body,pdf]:[size,body],{type:'application/octet-stream'});
}
