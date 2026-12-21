import type { CanvasScene, PdfProgress } from './types';

export const PDF_ZOOMS: readonly number[] = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6];

export function isLocalPdf(file: string, mediaType?: unknown, unresolved?: boolean): boolean {
  return !unresolved && /^\/?assets\//.test(file) && (mediaType === 'pdf' ||
    (mediaType === undefined || mediaType === 'file') && /\.pdf$/i.test(file.split(/[?#]/, 1)[0]));
}

/** A corrupt or unsupported reading position must not prevent opening the board. */
export function normalizePdfProgress(value: unknown): PdfProgress | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { page, scale } = value as Record<string, unknown>;
  if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1 ||
      typeof scale !== 'number' || !PDF_ZOOMS.includes(scale)) return;
  return { page, scale };
}

/** 0.9.3 stored progress per client. Only fill gaps, including cards currently offscreen. */
export function importLocalPdfProgress(scene: CanvasScene, doc: Document): boolean {
  let imported = false;
  for (const node of scene.nodes) {
    if (node.kind !== 'file' || node.pdfProgress || !isLocalPdf(node.file, node.mediaType, node.unresolved)) continue;
    try {
      const path = decodeURIComponent(node.file.split(/[?#]/, 1)[0].replace(/^\/?/, '/'));
      const key = 'pagescape-pdf-v1:' + JSON.stringify([scene.id, node.id, path]);
      const raw = doc.defaultView?.localStorage.getItem(key);
      const progress = raw && normalizePdfProgress(JSON.parse(raw));
      if (progress) { node.pdfProgress = progress; imported = true; }
    } catch { /* A damaged or inaccessible legacy preference must not block the canvas. */ }
  }
  return imported;
}
