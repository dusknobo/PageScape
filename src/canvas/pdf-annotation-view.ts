import { canvasDialog } from './dialog';
import { newCanvasId } from './model';
import { MAX_PDF_ANNOTATIONS, MAX_PDF_NOTE, MAX_PDF_QUOTE, MAX_PDF_RECTS } from './pdf-annotations';
import type { PdfAnnotation } from './types';

export interface PdfAnnotationAccess {
  read(): PdfAnnotation[];
  writable(): boolean;
  save(items: PdfAnnotation[]): void;
  editing(closed: Promise<void>): void;
}

type Color = PdfAnnotation['color'];
type SelectionMark = Pick<PdfAnnotation, 'quote' | 'rects'>;
const colors: Record<Color, string> = { yellow: '黄色', green: '绿色', blue: '蓝色', pink: '粉色' };

/** Measure individual glyph runs, never the containing block (e.g. Ctrl+A).
 * Both rectangles include the card and board transforms, so the ratios do not. */
function selectedText(sheet: HTMLElement): SelectionMark | undefined {
  const selection = sheet.ownerDocument.getSelection();
  const layer = sheet.querySelector('.scv-pdf-text');
  if (!layer || !selection?.rangeCount || selection.isCollapsed ||
      !layer.contains(selection.anchorNode) || !layer.contains(selection.focusNode)) return;
  const range = selection.getRangeAt(0);
  const quote = selection.toString().trim();
  if (!quote) return;
  const tooLong = () => new Error('选文过长，请分段高亮');
  if (quote.length > MAX_PDF_QUOTE) throw tooLong();
  const box = sheet.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const unit = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 100000);
  const rects: PdfAnnotation['rects'] = [];
  const walker = sheet.ownerDocument.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  const part = sheet.ownerDocument.createRange();
  while (walker.nextNode()) {
    const text = walker.currentNode;
    if (!range.intersectsNode(text)) continue;
    part.selectNodeContents(text);
    if (text === range.startContainer) part.setStart(text, range.startOffset);
    if (text === range.endContainer) part.setEnd(text, range.endOffset);
    if (part.collapsed || !part.toString().trim()) continue;
    for (const rect of part.getClientRects()) {
      const left = unit((rect.left - box.left) / box.width), right = unit((rect.right - box.left) / box.width);
      const top = unit((rect.top - box.top) / box.height), bottom = unit((rect.bottom - box.top) / box.height);
      if (right <= left || bottom <= top) continue;
      rects.push({ x: left / 100000, y: top / 100000, width: (right - left) / 100000, height: (bottom - top) / 100000 });
      if (rects.length > MAX_PDF_RECTS) throw tooLong();
    }
  }
  if (!rects.length) throw new Error('无法定位所选文字，请重新选择');
  return { quote, rects };
}

export function pdfAnnotationView(sheet: HTMLElement, button: HTMLButtonElement, signal: AbortSignal,
  access: PdfAnnotationAccess, current: () => number, jump: (item: PdfAnnotation) => void) {
  const doc = sheet.ownerDocument;
  const layer = doc.createElement('div');
  layer.className = 'scv-pdf-highlights'; layer.setAttribute('aria-hidden', 'true');
  let painted: PdfAnnotation[] | undefined;
  let page = 0;
  function refresh() {
    const items = access.read();
    if (!current() || (painted === items && page === current() && layer.parentNode === sheet)) return;
    page = current(); painted = items;
    button.title = 'PDF 批注 · 选中文字可高亮，未选中时可写整页评语';
    if (items.length) button.dataset.count = String(items.length);
    else delete button.dataset.count;
    layer.replaceChildren();
    for (const item of items) {
      if (item.page !== page) continue;
      for (const rect of item.rects) {
        const mark = doc.createElement('div'); mark.className = 'scv-pdf-highlight';
        mark.dataset.color = item.color; mark.dataset.annotationId = item.id;
        Object.assign(mark.style, { left: rect.x * 100 + '%', top: rect.y * 100 + '%',
          width: rect.width * 100 + '%', height: rect.height * 100 + '%' });
        layer.append(mark);
      }
    }
    sheet.append(layer);
  }

  function show() {
    if (signal.aborted || !current()) return;
    const items = access.read(), writable = access.writable();
    let selection: SelectionMark | undefined;
    let error = '';
    try { if (writable) selection = selectedText(sheet); }
    catch (e) { error = e instanceof Error ? e.message : '无法读取选文'; }
    if (selection) doc.getSelection()?.removeAllRanges();
    const dialog = canvasDialog(doc.body, 'PDF 批注', signal);
    access.editing(dialog.closed);
    const { panel, status, close, button: action } = dialog;
    panel.classList.add('scv-pdf-annotation-dialog');
    const heading = panel.firstElementChild!;
    const footer = doc.createElement('div'); footer.className = 'scv-dialog-buttons';
    const cancel = action('取消', close);
    const save = (next: PdfAnnotation[]) => {
      try {
        if (!access.writable()) throw new Error('当前画布只读');
        if (JSON.stringify(access.read()) !== JSON.stringify(items)) throw new Error('批注已更新，请关闭后重新打开');
        access.save(next);
        close();
      } catch (e) { status.textContent = e instanceof Error ? e.message : '未能保存批注'; }
    };

    function edit(mark?: PdfAnnotation) {
      const draft: PdfAnnotation = mark ? { ...mark } : {
        id: newCanvasId(), page: current(), color: 'yellow', note: '', quote: '', rects: [], ...selection,
      };
      heading.textContent = (mark ? '编辑批注' : draft.quote ? '高亮选文' : '整页批注') + ' · 第 ' + draft.page + ' 页';
      panel.replaceChildren(heading); footer.replaceChildren(cancel); status.textContent = '';
      if (draft.quote) {
        const quote = doc.createElement('div'); quote.className = 'scv-pdf-quote'; quote.textContent = draft.quote;
        const palette = doc.createElement('div'); palette.className = 'scv-pdf-palette';
        const choose = (color: Color) => {
          draft.color = color; quote.dataset.color = color;
          for (const child of palette.children) child.setAttribute('aria-pressed', String((child as HTMLElement).dataset.color === color));
        };
        for (const color of Object.keys(colors) as Color[]) {
          const swatch = action(colors[color], () => choose(color)); swatch.dataset.color = color;
          palette.append(swatch);
        }
        choose(draft.color); panel.append(quote, palette);
      }
      const note = doc.createElement('textarea');
      note.className = 'scv-dialog-input'; note.setAttribute('aria-label', '批注内容');
      note.value = draft.note; note.rows = 4; note.maxLength = MAX_PDF_NOTE;
      note.placeholder = draft.quote ? '写评语，留空仅保存高亮' : '写下对这一页的想法';
      const apply = () => {
        if (!draft.quote && !note.value.trim()) { status.textContent = '请输入整页评语'; note.focus(); return; }
        draft.note = note.value;
        save(mark ? items.map(item => item.id === mark.id ? draft : item) : [...items, draft]);
      };
      note.addEventListener('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.isComposing) { event.preventDefault(); apply(); }
      });
      if (mark) {
        const remove = action('删除批注', () => save(items.filter(item => item.id !== mark.id)));
        remove.classList.add('scv-pdf-remove'); footer.prepend(remove);
      }
      footer.append(action('保存批注', apply));
      panel.append(note, status, footer); note.focus({ preventScroll: true });
    }

    if (writable && !error && (selection || !items.length) && items.length < MAX_PDF_ANNOTATIONS) {
      edit(); return;
    }
    const list = doc.createElement('div'); list.className = 'scv-pdf-annotation-list';
    heading.textContent = 'PDF 批注 · ' + items.length + ' 条';
    for (const item of [...items].sort((a, b) => a.page - b.page)) {
      const row = doc.createElement('div');
      const bar = doc.createElement('div'); bar.className = 'scv-pdf-annotation-bar';
      const label = doc.createElement('strong'); label.textContent = '第 ' + item.page + ' 页';
      bar.append(label, action('定位', () => { close(); jump(item); }));
      if (writable) bar.append(action('编辑', () => edit(item)));
      row.append(bar);
      if (item.quote) {
        const quote = doc.createElement('div'); quote.className = 'scv-pdf-quote';
        quote.dataset.color = item.color; quote.textContent = item.quote; row.append(quote);
      }
      if (item.note) { const note = doc.createElement('p'); note.textContent = item.note; row.append(note); }
      list.append(row);
    }
    footer.append(action('关闭', close));
    if (writable && items.length < MAX_PDF_ANNOTATIONS) footer.append(action('添加整页批注', () => edit()));
    status.textContent = error || (!items.length ? '暂无批注' : writable && items.length >= MAX_PDF_ANNOTATIONS ? '当前卡片批注数量已达上限' : '');
    panel.append(list, status, footer);
    footer.querySelector('button')!.focus({ preventScroll: true });
  }

  // Retain the browser selection until the click has read its text and geometry.
  button.addEventListener('mousedown', event => event.preventDefault(), {signal});
  return { refresh, show };
}
