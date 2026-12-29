import { fetchFile } from './network.ts';

export const samples = [
  {name:'实验指导书——实验二.docx', info:'Word · 栈和队列'},
  {name:'2026SYUCTACM新生训练.xlsx', info:'Excel · 实名签到表，仅供队内使用'},
  {name:'floyd最短路.pptx', info:'PowerPoint · 9 张幻灯片'}
];

export function sampleFile(index:number, signal:AbortSignal):Promise<File> {
  return fetchFile('samples/'+index,samples[index].name,signal);
}
