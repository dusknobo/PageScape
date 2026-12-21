import type { PdfAnnotation } from './types';

export const MAX_PDF_ANNOTATIONS = 500;
export const MAX_PDF_RECTS = 128;
export const MAX_PDF_QUOTE = 2_000;
export const MAX_PDF_NOTE = 4_000;

function fields(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw new Error('PDF 批注格式无效或包含不支持的字段');
  return value as Record<string, unknown>;
}

function unit(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

function rectangle(value: unknown): PdfAnnotation['rects'][number] {
  const { x, y, width, height } = fields(value, ['x', 'y', 'width', 'height']);
  // Adding the measured width back to the left edge may round just past 1.
  if (!unit(x) || !unit(y) || !unit(width) || !unit(height) || x === 1 || y === 1 ||
      !width || !height || x + width > 1 + 1e-9 || y + height > 1 + 1e-9) {
    throw new Error('PDF 批注高亮位置无效或超出页面');
  }
  return { x, y, width, height };
}

/** Annotations contain authored text. Reject malformed data instead of dropping or trimming it. */
export function normalizePdfAnnotations(value: unknown): PdfAnnotation[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new Error('PDF 批注列表格式无效');
  if (!value.length) return;
  if (value.length > MAX_PDF_ANNOTATIONS) throw new Error(`每张 PDF 卡片最多保存 ${MAX_PDF_ANNOTATIONS} 条批注`);
  const ids = new Set<string>();
  return Array.from(value, (entry): PdfAnnotation => {
    const { id, page, color, quote, note, rects } = fields(entry, ['id', 'page', 'color', 'quote', 'note', 'rects']);
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id) || ids.has(id)) throw new Error('PDF 批注 ID 无效或重复');
    ids.add(id);
    if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1) throw new Error('PDF 批注页码必须是正整数');
    if (color !== 'yellow' && color !== 'green' && color !== 'blue' && color !== 'pink') throw new Error('PDF 批注颜色无效');
    if (typeof quote !== 'string' || quote.length > MAX_PDF_QUOTE) throw new Error(`PDF 批注选文须为 ${MAX_PDF_QUOTE} 字符以内的文字`);
    if (typeof note !== 'string' || note.length > MAX_PDF_NOTE) throw new Error(`PDF 批注评语须为 ${MAX_PDF_NOTE} 字符以内的文字`);
    if (!Array.isArray(rects) || rects.length > MAX_PDF_RECTS) throw new Error(`每条 PDF 批注最多包含 ${MAX_PDF_RECTS} 个高亮区域`);
    if (rects.length ? !quote.trim() : quote !== '' || !note.trim()) throw new Error('PDF 批注需要高亮选文或整页评语');
    return { id, page, color, quote, note, rects: Array.from(rects, rectangle) };
  });
}
