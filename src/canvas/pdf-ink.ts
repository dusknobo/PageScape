import { MAX_INK_STROKES, validateInk, type InkStroke } from './ink';
import type { PdfInkStroke } from './types';

export const PDF_INK_UNITS = 1000;

/** Validate one card as a single layer, so page boundaries cannot bypass ink limits. */
export function normalizePdfInk(value: unknown): PdfInkStroke[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new Error('PDF 手写批注格式无效');
  if (!value.length) return;
  if (value.length > MAX_INK_STROKES) throw new Error(`每张 PDF 卡片最多保存 ${MAX_INK_STROKES} 条手写笔画`);
  const pages: number[] = [];
  const strokes = Array.from(value, (entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Object.getPrototypeOf(entry) !== Object.prototype) throw new Error('PDF 手写笔画格式无效');
    const { page, ...stroke } = entry as Record<string, unknown>;
    if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1) throw new Error('PDF 手写页码必须是正整数');
    pages.push(page);
    return stroke;
  });
  const layer = { version: 1, strokes };
  validateInk(layer, true);
  return layer.strokes.map(({ color, width, points, pressure }: InkStroke, index) => {
    if (points.some(coordinate => coordinate < 0 || coordinate > PDF_INK_UNITS)) throw new Error('PDF 手写坐标超出页面范围');
    return { page: pages[index], color, width, points: [...points], ...(pressure && { pressure: [...pressure] }) };
  });
}
