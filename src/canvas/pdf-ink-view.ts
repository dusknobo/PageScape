import { createInkSurface } from './ink-surface';
import { PDF_INK_UNITS } from './pdf-ink';
import type { PdfInkStroke } from './types';

export interface PdfInkAccess {
  read(): PdfInkStroke[] | undefined;
  save(strokes: PdfInkStroke[]): void;
  writable(): boolean;
  activate(exit: () => void): boolean;
  deactivate(exit: () => void): void;
  error(message: string): void;
}

type Page = { pageNumber: number; width: number; height: number };
type Tool = 'pen' | 'eraser' | 'pan';
const SVG = 'http://www.w3.org/2000/svg';

export function createPdfInkView(target: HTMLElement, reader: HTMLElement, sheet: HTMLElement,
  access: PdfInkAccess, signal: AbortSignal, ready: () => boolean, resize: (change: () => void) => void) {
  const doc = target.ownerDocument;
  const layer = doc.createElementNS(SVG, 'svg');
  layer.classList.add('scv-pdf-ink-layer');
  layer.setAttribute('role', 'img'); layer.setAttribute('aria-label', '当前页手写批注');
  layer.setAttribute('preserveAspectRatio', 'none');
  const surface = doc.createElement('div'); surface.className = 'scv-pdf-ink-surface'; surface.hidden = true;
  const tools = doc.createElement('div'); tools.className = 'scv-pdf-ink-tools'; tools.hidden = true;
  tools.setAttribute('role', 'group'); tools.setAttribute('aria-label', 'PDF 手写工具');
  const button = (name: string, label: string, d: string) => {
    const b = doc.createElement('button'); b.type = 'button'; b.title = label;
    b.className = 'scv-pdf-ink-' + name; b.setAttribute('aria-label', label);
    if (name !== 'toggle') b.classList.add('scv-pdf-turn');
    const icon = doc.createElementNS(SVG, 'svg'); icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS(SVG, 'path'); path.setAttribute('d', d);
    icon.append(path); b.append(icon); return b;
  };
  const pencil = 'M15 5l4 4M4 16 17 3a2.8 2.8 0 0 1 4 4L8 20l-5 1z';
  const toggle = button('toggle', '在 PDF 当前页手写', pencil);
  toggle.setAttribute('aria-pressed', 'false');
  const pen = button('pen', 'PDF 画笔', pencil);
  const erase = button('eraser', '擦除当前页的整笔笔迹', 'M10 20 3.5 13.5a2 2 0 0 1 0-3L12 2l9 9-9 9H10ZM7 7l9 9M11 20h10');
  const pan = button('pan', '平移放大的 PDF 页面', 'M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4');
  const done = button('done', '完成 PDF 手写 · Esc', 'M4 12l5 5L20 6');
  const pressure = button('pressure', '触控笔压感', 'M3 18Q14 18 21 5Q18 18 3 18Z');
  pressure.setAttribute('aria-pressed', 'true');
  const color = doc.createElement('input'); color.type = 'color'; color.value = '#dc3545';
  color.title = 'PDF 笔迹颜色'; color.setAttribute('aria-label', color.title);
  const width = doc.createElement('input'); width.type = 'range'; width.min = '1'; width.max = '20'; width.value = '5';
  width.title = 'PDF 笔迹粗细'; width.setAttribute('aria-label', width.title);
  tools.append(pen, erase, pan, color, width, pressure, done);
  let page = 0, w = 0, h = 0;
  let tool: Tool = 'pen';
  let painted: PdfInkStroke[] | undefined;

  // A fixed, isotropic page space keeps both stroke width and point positions
  // aligned with the PDF bitmap at any board zoom, card size or device scale.
  const input = createInkSurface({
    surface, layer, stage: reader, signal, color, width,
    pressure: () => pressure.getAttribute('aria-pressed') === 'true',
    erasing: () => tool === 'eraser',
    writable: access.writable, onLocked: exit, error: access.error,
    canStart: () => !tools.hidden && tool !== 'pan' && ready() && !reader.closest('.scv-space-pan,.scv-connecting'),
    zoom: rect => Math.max(rect.width, rect.height) / PDF_INK_UNITS,
    toWorld(point, rect) {
      return { x: w * Math.min(1, Math.max(0, point.x / rect.width)), y: h * Math.min(1, Math.max(0, point.y / rect.height)) };
    },
    onChange(strokes) {
      if (!ready() || access.read() !== painted) throw new Error('页面已更新，请重新书写');
      // The surface appends one immutable stroke or removes whole strokes.
      // Keep cross-page ordering and share unchanged samples with undo history.
      const added = strokes.at(-1);
      if (added && !('page' in added)) {
        access.save([...(painted ?? []), { ...added, page }]);
      } else {
        const kept = new Set(strokes);
        access.save((painted ?? []).filter(line => line.page !== page || kept.has(line)));
      }
    },
  });
  function refresh(shown: Page) {
    toggle.disabled = !access.writable();
    if (toggle.disabled) exit();
    const changed = page !== shown.pageNumber || layer.parentNode !== sheet;
    if (changed) {
      input.cancel();
      page = shown.pageNumber;
      const size = Math.max(shown.width, shown.height);
      w = shown.width / size * PDF_INK_UNITS; h = shown.height / size * PDF_INK_UNITS;
      layer.setAttribute('viewBox', [0, 0, w, h].join(' '));
      sheet.append(layer, surface);
    }
    const strokes = access.read();
    if (changed || strokes !== painted) {
      input.cancel();
      painted = strokes;
      input.render(strokes?.filter(s => s.page === page) ?? []);
    }
  }
  function select(next: Tool) {
    input.cancel(); tool = next;
    pen.setAttribute('aria-pressed', String(tool === 'pen'));
    pan.setAttribute('aria-pressed', String(tool === 'pan'));
    erase.setAttribute('aria-pressed', String(tool === 'eraser'));
    surface.classList.toggle('scv-erasing', tool === 'eraser');
    surface.classList.toggle('scv-pdf-pan', tool === 'pan');
  }
  function exit() {
    if (tools.hidden) return;
    input.cancel();
    resize(() => { tools.hidden = surface.hidden = true; target.classList.remove('scv-pdf-inking'); });
    toggle.setAttribute('aria-pressed', 'false');
    access.deactivate(exit);
  }
  function enter() {
    if (!tools.hidden) { exit(); return; }
    if (!ready() || !access.writable() || !access.activate(exit)) return;
    const selection = doc.getSelection();
    if (selection && reader.contains(selection.anchorNode)) selection.removeAllRanges();
    select('pen');
    resize(() => { tools.hidden = surface.hidden = false; target.classList.add('scv-pdf-inking'); });
    toggle.setAttribute('aria-pressed', 'true');
    reader.focus({preventScroll:true});
  }
  for (const [control, next] of [[pen, 'pen'], [erase, 'eraser'], [pan, 'pan']] as const) {
    control.addEventListener('click', () => { select(next); reader.focus({preventScroll:true}); }, {signal});
  }
  for (const control of [color, width]) control.addEventListener('input', () => select('pen'), {signal});
  pressure.addEventListener('click', () => {
    pressure.setAttribute('aria-pressed', String(pressure.getAttribute('aria-pressed') !== 'true'));
    select('pen'); reader.focus({preventScroll:true});
  }, {signal});
  done.addEventListener('click', () => { exit(); reader.focus({preventScroll:true}); }, {signal});
  tools.addEventListener('pointerdown', event => event.stopPropagation(), {signal});
  tools.addEventListener('keydown', event => {
    if (event.target === width) event.stopPropagation();
  }, {signal});
  signal.addEventListener('abort', exit, {once:true});
  return { toggle, tools, enter, refresh, cancel: input.cancel, get drawing() { return input.drawing; } };
}
