import { rangeCache, renderPage, withPreviewSlot, type PdfPageView } from './pdf-page';

const SVG_NS = 'http://www.w3.org/2000/svg';
const OPEN_PATH = 'M8 4H4v12h12v-4M11 3h6v6M17 3 9 11';
const ZOOMS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6];
type PdfCardId = { boardId: string; nodeId: string };

// Inline and standalone readers share local preferences without revising the document.
function readingPosition(doc: Document, url: string, card: PdfCardId) {
  const path = decodeURIComponent(url.split(/[?#]/, 1)[0]);
  const key = 'pagescape-pdf-v1:' + JSON.stringify([card.boardId, card.nodeId, path]);
  return {
    read() {
      try {
        const saved = JSON.parse(doc.defaultView?.localStorage.getItem(key) || 'null');
        return {
          page: Number.isSafeInteger(saved?.page) && saved.page > 0 ? saved.page as number : 1,
          zoom: Math.max(0, ZOOMS.indexOf(saved?.scale)),
        };
      } catch { return {page: 1, zoom: 0}; }
    },
    save(page: number, zoom: number) {
      try {
        const storage = doc.defaultView?.localStorage;
        if (page === 1 && zoom === 0) storage?.removeItem(key);
        else storage?.setItem(key, JSON.stringify({page, scale: ZOOMS[zoom]}));
      } catch { /* A blocked or full store must not interrupt reading. */ }
    },
  };
}

function icon(doc: Document, path: string) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20'); svg.setAttribute('aria-hidden', 'true');
  const line = doc.createElementNS(SVG_NS, 'path'); line.setAttribute('d', path);
  svg.append(line);
  return svg;
}

/** A drag which happens to start or end on the open icon must not launch a tab. */
export function pdfOpenControl(button: HTMLElement, signal: AbortSignal, open?: () => void) {
  button.className = 'scv-pdf-open';
  button.setAttribute('aria-label', '打开附件'); button.title = '在新页签打开 PDF';
  button.append(icon(button.ownerDocument, OPEN_PATH));
  let press: { id: number; x: number; y: number; moved: boolean } | undefined;
  button.addEventListener('pointerdown', event => {
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  }, {signal});
  const moved = (event: PointerEvent) => {
    if (press && press.id === event.pointerId && Math.hypot(press.x - event.clientX, press.y - event.clientY) > 5) press.moved = true;
  };
  button.addEventListener('pointermove', moved, {signal});
  button.addEventListener('pointerup', moved, {signal});
  button.addEventListener('pointerleave', event => { if (press && event.buttons) press.moved = true; }, {signal});
  button.addEventListener('pointercancel', () => { press = undefined; }, {signal});
  button.addEventListener('click', event => {
    event.stopPropagation();
    const intentional = event.detail === 0 || (event.detail === 1 && press && !press.moved);
    press = undefined;
    if (!intentional) { event.preventDefault(); return; }
    open?.();
  }, {signal});
  return button;
}

function disposePage(page?: PdfPageView) {
  if (!page) return;
  page.canvas.width = page.canvas.height = 0;
  page.textLayer.replaceChildren();
}

/** A reader belongs to one card view. Selecting, copying, zooming and paging never edit the board. */
export function mountPdfCardPreview(target: HTMLElement, url: string, signal: AbortSignal, open?: () => void, card?: PdfCardId) {
  const doc = target.ownerDocument;
  const position = card && readingPosition(doc, url, card);
  const cache = rangeCache(signal);
  let observer: IntersectionObserver | undefined;
  let request: AbortController | undefined, refinement: AbortController | undefined;
  let loading: Promise<void> | undefined;
  let current = 0, wanted = 1, total = 0, zoom = 0, failedPage = 1;
  let shown: PdfPageView | undefined, previousPage: PdfPageView | undefined;
  let refineTimer: ReturnType<typeof setTimeout> | undefined;
  const reader = doc.createElement('div'); reader.className = 'scv-pdf-preview'; reader.tabIndex = 0;
  reader.setAttribute('role', 'region'); reader.setAttribute('aria-label', 'PDF 阅读区');
  const sheet = doc.createElement('div'); sheet.className = 'scv-pdf-sheet'; reader.append(sheet);
  const controls = doc.createElement('div'); controls.className = 'scv-pdf-controls';
  controls.setAttribute('role', 'group'); controls.setAttribute('aria-label', 'PDF 阅读工具');
  const pager = doc.createElement('div'); pager.className = 'scv-pdf-pager';
  pager.setAttribute('role', 'group'); pager.setAttribute('aria-label', 'PDF 翻页');
  const count = doc.createElement('span'); count.className = 'scv-pdf-position';
  count.setAttribute('role', 'status'); count.setAttribute('aria-live', 'polite');
  const tool = (name: string, label: string, path: string, action: () => void) => {
    const button = doc.createElement('button'); button.type = 'button'; button.title = label;
    button.className = 'scv-pdf-turn scv-pdf-' + name; button.setAttribute('aria-label', label);
    button.append(icon(doc, path));
    button.addEventListener('click', event => { event.stopPropagation(); action(); }, {signal});
    return button;
  };
  const previous = tool('prev', '上一页', 'M12.5 5l-5 5 5 5', () => turn(wanted - 1));
  const next = tool('next', '下一页', 'M7.5 5l5 5-5 5', () => turn(wanted + 1));
  const less = tool('zoom-out', '缩小 PDF', 'M4 10h12', () => changeZoom(zoom - 1));
  const fit = tool('fit', '适应 PDF 页面', 'M3 8V4h4m6 0h4v4M3 12v4h4m6 0h4v-4', () => changeZoom(0));
  const more = tool('zoom-in', '放大 PDF', 'M4 10h12M10 4v12', () => changeZoom(zoom + 1));
  pager.append(previous, count, next); controls.append(pager, less, fit, more);
  const opener = doc.createElement('button'); opener.type = 'button';
  if (open) pdfOpenControl(opener, signal, open);
  const failure = doc.createElement('div'); failure.className = 'scv-pdf-failure';
  const message = doc.createElement('p'); message.className = 'scv-preview-message'; message.setAttribute('role', 'status');
  const retry = doc.createElement('button'); retry.type = 'button'; retry.className = 'scv-button'; retry.textContent = '重试';
  retry.addEventListener('click', () => turn(failedPage), {signal});
  failure.append(message, retry);
  if (open) {
    const original = doc.createElement('button'); original.type = 'button'; original.className = 'scv-button';
    original.textContent = '打开附件'; original.addEventListener('click', open, {signal}); failure.append(original);
  }

  function updateControls() {
    const focused = doc.activeElement;
    previous.disabled = wanted <= 1; next.disabled = wanted >= total;
    less.disabled = zoom === 0; more.disabled = zoom === ZOOMS.length - 1;
    if (focused === previous && previous.disabled && !next.disabled) next.focus({preventScroll:true});
    else if (focused === next && next.disabled && !previous.disabled) previous.focus({preventScroll:true});
    else if ((focused === less && less.disabled) || (focused === more && more.disabled)) reader.focus({preventScroll:true});
    count.dataset.position = current + ' / ' + total;
    count.setAttribute('aria-label', '第 ' + current + ' 页，共 ' + total + ' 页');
    if (total === 1) pager.remove();
    else if (!pager.parentNode) controls.prepend(pager);
    fit.title = '适应页面 · 当前为整页的 ' + Math.round(ZOOMS[zoom] * 100) + '%';
    opener.title = '在独立阅读器中打开第 ' + current + ' 页';
    reader.dataset.zoom = String(ZOOMS[zoom]);
  }
  function cancelRefinement() {
    clearTimeout(refineTimer); refinement?.abort(); refinement = undefined;
  }
  function setupCanvas(canvas: HTMLCanvasElement, pageNumber: number, pages: number) {
    canvas.className = 'scv-pdf-page'; canvas.dataset.page = String(pageNumber);
    canvas.setAttribute('aria-label', pageNumber === 1 ? 'PDF 首页预览' : 'PDF 第 ' + pageNumber + ' 页预览');
    canvas.title = '第 ' + pageNumber + ' 页 · 共 ' + pages + ' 页';
  }
  function layout() {
    if (!shown || signal.aborted) return;
    const w = reader.clientWidth, h = reader.clientHeight;
    if (!w || !h) return;
    const displayScale = Math.min(w / shown.width, h / shown.height) * ZOOMS[zoom];
    sheet.style.width = shown.width * displayScale + 'px';
    sheet.style.height = shown.height * displayScale + 'px';
    shown.textLayer.style.transform = 'scale(' + displayScale + ')';
    // Resize the live sheet immediately, then replace only the canvas with more
    // pixels. Keeping the text DOM in place protects an active selection.
    cancelRefinement();
    const page = shown;
    const resolution = displayScale * Math.max(1.5, Math.min(2, window.devicePixelRatio || 1));
    if (request || page.canvas.width >= page.width * resolution * .92 || page.canvas.width * page.canvas.height >= 3_990_000) return;
    refineTimer = setTimeout(async () => {
      const job = new AbortController(); refinement = job;
      try {
        const result = await withPreviewSlot(job.signal, () => renderPage(url, current, cache, job.signal, resolution));
        if (job.signal.aborted || signal.aborted || shown !== page) { disposePage(result); return; }
        if (result.pageNumber === current && result.width === page.width && result.height === page.height && result.canvas.width > page.canvas.width) {
          setupCanvas(result.canvas, current, total);
          page.canvas.replaceWith(result.canvas); page.canvas.width = page.canvas.height = 0;
          page.canvas = result.canvas;
        } else disposePage(result);
      } catch { /* The current raster and original selection stay usable. */ }
      finally { if (refinement === job) refinement = undefined; }
    }, 160);
  }
  const resize = new ResizeObserver(layout);
  function changeZoom(index: number, client?: {x:number; y:number}) {
    if (!shown || signal.aborted || index < 0 || index >= ZOOMS.length || index === zoom) return;
    const box = reader.getBoundingClientRect(), old = sheet.getBoundingClientRect();
    const x = client?.x ?? box.x + box.width / 2, y = client?.y ?? box.y + box.height / 2;
    const fx = (x - old.x) / old.width, fy = (y - old.y) / old.height;
    zoom = index; updateControls(); layout();
    position?.save(current, zoom);
    const rect = sheet.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      reader.scrollLeft += (rect.x + rect.width * fx - x) * reader.offsetWidth / box.width;
      reader.scrollTop += (rect.y + rect.height * fy - y) * reader.offsetHeight / box.height;
    }
  }
  function turn(pageNumber: number) {
    if (signal.aborted || pageNumber < 1 || total && pageNumber > total) return;
    cancelRefinement(); request?.abort(); request = undefined;
    wanted = pageNumber; failure.remove(); updateControls();
    if (current === pageNumber) { target.setAttribute('aria-busy', 'false'); return; }
    const job = new AbortController(); request = job;
    target.setAttribute('aria-busy', 'true');
    loading = load(pageNumber, job);
  }
  async function load(pageNumber: number, job: AbortController) {
    try {
      let page = previousPage;
      if (page?.pageNumber !== pageNumber) {
        page = await withPreviewSlot(job.signal, () => renderPage(url, pageNumber, cache, job.signal));
        if (job.signal.aborted || signal.aborted || request !== job) { disposePage(page); return; }
        setupCanvas(page.canvas, page.pageNumber, page.pages);
      }
      if (page !== previousPage) disposePage(previousPage);
      previousPage = shown; shown = page; current = wanted = page.pageNumber; total = page.pages;
      sheet.replaceChildren(page.canvas, page.textLayer);
      if (!reader.parentNode) {
        target.replaceChildren(reader, controls);
        if (open) target.append(opener);
        resize.observe(reader);
      }
      updateControls(); layout();
      reader.scrollTop = reader.scrollLeft = 0;
      // Initial display and offscreen export must not overwrite another tab's progress.
      if (previousPage) position?.save(current, zoom);
    } catch (error) {
      if (job.signal.aborted || signal.aborted || request !== job) return;
      cache.clear(); failedPage = pageNumber; wanted = current || 1;
      message.textContent = error instanceof Error && /超出限制|加密 PDF/.test(error.message) ? error.message :
        current ? '第 ' + pageNumber + ' 页加载失败' : 'PDF 页面暂不可用';
      target.append(failure); updateControls();
    } finally {
      if (request === job) { request = undefined; target.setAttribute('aria-busy', 'false'); layout(); }
    }
  }
  target.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || total < 2) return;
    const step = ['ArrowLeft', 'PageUp'].includes(event.key) ? -1 : ['ArrowRight', 'PageDown'].includes(event.key) ? 1 : 0;
    if (!step) return;
    event.preventDefault(); event.stopPropagation(); turn(wanted + step);
  }, {signal});
  let lastWheel = -Infinity;
  reader.addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault(); event.stopPropagation();
      if (event.deltaY && event.timeStamp - lastWheel >= 70) {
        lastWheel = event.timeStamp;
        changeZoom(zoom + (event.deltaY < 0 ? 1 : -1), {x:event.clientX, y:event.clientY});
      }
    } else if (zoom) event.stopPropagation();
  }, {passive:false, signal});
  let pan: {id:number; x:number; y:number; left:number; top:number; scale:number} | undefined;
  reader.addEventListener('pointerdown', event => {
    if (!zoom || event.button !== 0 || !event.isPrimary || event.defaultPrevented ||
        reader.closest('.scv-space-pan,.scv-connecting') || (event.target instanceof Element && event.target.closest('.scv-pdf-text'))) return;
    const rect = reader.getBoundingClientRect();
    if (event.clientX >= rect.left + reader.clientWidth * rect.width / reader.offsetWidth ||
        event.clientY >= rect.top + reader.clientHeight * rect.height / reader.offsetHeight) return;
    pan = { id:event.pointerId, x:event.clientX, y:event.clientY, left:reader.scrollLeft, top:reader.scrollTop, scale:reader.offsetWidth / rect.width };
    reader.setPointerCapture(event.pointerId); reader.classList.add('scv-pdf-panning'); event.preventDefault();
  }, {signal});
  reader.addEventListener('pointermove', event => {
    if (!pan || event.pointerId !== pan.id) return;
    reader.scrollLeft = pan.left + (pan.x - event.clientX) * pan.scale;
    reader.scrollTop = pan.top + (pan.y - event.clientY) * pan.scale;
  }, {signal});
  const release = (event: PointerEvent) => {
    if (event.pointerId !== pan?.id) return;
    pan = undefined; reader.classList.remove('scv-pdf-panning');
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) reader.addEventListener(type, release, {signal});
  // Do not hand a selected URL to the canvas file/link drop handler.
  reader.addEventListener('dragstart', event => { event.preventDefault(); event.stopPropagation(); }, {signal});
  reader.addEventListener('copy', event => {
    const selection = doc.getSelection();
    if (!event.clipboardData || !selection || selection.isCollapsed ||
        !reader.contains(selection.anchorNode) || !reader.contains(selection.focusNode)) return;
    event.preventDefault(); event.stopPropagation();
    event.clipboardData.setData('text/plain', selection.toString());
  }, {signal});
  const start = () => {
    if (signal.aborted || current || request) return;
    observer?.disconnect();
    const saved = position?.read();
    zoom = saved?.zoom ?? 0;
    turn(saved?.page ?? 1);
  };
  target.setAttribute('aria-busy', 'true');
  signal.addEventListener('abort', () => {
    observer?.disconnect(); resize.disconnect(); cancelRefinement(); request?.abort(); request = undefined;
    disposePage(previousPage); disposePage(shown); previousPage = undefined; shown = undefined;
  }, {once:true});
  if (typeof IntersectionObserver === 'undefined') start();
  else { observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) start(); }, {rootMargin:'120px'}); observer.observe(target); }
  return {
    page: () => current || position?.read().page || 1,
    async prepareExport(): Promise<void> {
      if (!current && !loading) start();
      await loading;
      signal.throwIfAborted();
      if (!current) throw new Error('PDF 页面未能加载，请重试后再导出 PNG');
    },
  };
}
