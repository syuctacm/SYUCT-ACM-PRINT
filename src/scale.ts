import type { Settings } from './core.ts';

export type ScaleMode = 'fit' | 'actual' | 'custom';
type Scaling = Pick<Settings, 'scaleMode' | 'scalePercent'>;
export type Size = { width: number; height: number };
type Rect = Size & { x: number; y: number };
export type Placement = Rect & { ratio: number; clipped: boolean };

export const SCALE_MIN = 25, SCALE_MAX = 400;
// 按 300 dpi 下 50 个点估算留白，实际机器需校准。预览中的尺寸统一使用毫米。
const MARGIN = 50 * 25.4 / 300, GAP = 2;

export function parsePercent(value: string): number {
  const n = /^[1-9]\d{1,2}$/.test(value) ? Number(value) : 0;
  return n >= SCALE_MIN && n <= SCALE_MAX ? n : 0;
}

export function validateScaling(s: Scaling): void {
  if (!['fit','actual','custom'].includes(s.scaleMode)) throw Error('请选择有效的页面缩放方式。');
  if (!Number.isInteger(s.scalePercent) || s.scalePercent < SCALE_MIN || s.scalePercent > SCALE_MAX)
    throw Error(`缩放比例应为 ${SCALE_MIN}% 至 ${SCALE_MAX}% 的整数。`);
}

export function scaleLabel(s: Scaling): string {
  validateScaling(s);
  if (s.scaleMode === 'fit') return '适合纸张';
  return s.scaleMode === 'actual' ? '原始大小 · 100%' : `自定义 · ${s.scalePercent}%`;
}

export function sheetGrid(paper: number[], landscape: boolean, count: number) {
  const [width,height] = landscape ? [paper[1],paper[0]] : paper;
  const side = Math.ceil(Math.sqrt(count));
  const cols = landscape ? side : Math.ceil(count/side);
  const rows = count / cols;
  const cellW = (width - MARGIN*2 - GAP*(cols-1)) / cols;
  const cellH = (height - MARGIN*2 - GAP*(rows-1)) / rows;
  if (!(cellW > 0 && cellH > 0 && Number.isInteger(rows))) throw Error('纸张尺寸或每面页数无效。');
  const cell = (i: number): Rect => ({
    x: MARGIN + (i % cols) * (cellW + GAP),
    y: MARGIN + Math.floor(i / cols) * (cellH + GAP),
    width: cellW, height: cellH
  });
  return { width, height, cell };
}

export function positionPage(source: Size, cell: Rect, s: Scaling): Placement {
  validateScaling(s);
  if (![source.width,source.height,cell.width,cell.height].every(v=>Number.isFinite(v) && v > 0))
    throw Error('页面尺寸异常。');
  const fit = Math.min(cell.width / source.width, cell.height / source.height);
  const ratio = s.scaleMode === 'fit' ? fit : s.scaleMode === 'actual' ? 1 : s.scalePercent / 100;
  const width = source.width * ratio, height = source.height * ratio;
  return {
    width, height, ratio, x: cell.x + (cell.width - width)/2, y: cell.y + (cell.height - height)/2,
    clipped: width > cell.width + 0.01 || height > cell.height + 0.01
  };
}

export function printSizeHint(placements: Placement[]): string {
  const first = placements[0];
  const percent = (n: number) => Number((n * 100).toFixed(1)) + '%';
  if (placements.length > 1) {
    const ratios = placements.map(p=>p.ratio);
    const low = percent(Math.min(...ratios)), high = percent(Math.max(...ratios));
    return `本面缩放 ${low === high ? low : low + ' – ' + high}`;
  }
  return `${percent(first.ratio)} · ${Number(first.width.toFixed(1))} × ${Number(first.height.toFixed(1))} mm`;
}

// 缺少物理分辨率时采用浏览器的 CSS 像素约定，不能用预览画布像素推算原尺寸。
export function imageDpi(data: Uint8Array, ext: string): number {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let dpi = 0;
  if (ext === 'png') {
    for (let pos = 8; pos + 12 <= data.length; pos += view.getUint32(pos) + 12) {
      const tag = view.getUint32(pos+4);
      if (tag === 0x49444154) break;
      if (tag === 0x70485973 && pos+21 <= data.length && view.getUint32(pos) === 9 && data[pos+16] === 1) {
        dpi = view.getUint32(pos + 8) * 0.0254;
        break;
      }
    }
  } else if (data.length >= 18 && view.getUint32(6) === 0x4a464946 && data[13] !== 0) {
    dpi = view.getUint16(14) * (data[13] === 2 ? 2.54 : 1);
  }
  return dpi >= 1 && dpi <= 9600 ? dpi : 96;
}
