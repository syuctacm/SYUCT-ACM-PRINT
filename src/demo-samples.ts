import { decode } from './office.ts';
import word from './samples/training.docx';
import excel from './samples/scores.xlsx';
import powerpoint from './samples/topic.pptx';

export const samples = [
  {name:'图论知识清单.docx', info:'Word · 中文文档与表格', data:word},
  {name:'模拟赛成绩.xlsx', info:'Excel · 两张工作表', data:excel},
  {name:'图论专题训练.pptx', info:'PowerPoint · 两张幻灯片', data:powerpoint}
];

export async function sampleFile(index:number, signal:AbortSignal):Promise<File> {
  signal.throwIfAborted();
  const sample = samples[index];
  return new File([decode(sample.data)],sample.name);
}
