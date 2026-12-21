/** Render individual card pages with SiYuan's PDF.js, without a viewer iframe. */
const PDF_ROOT = '/stage/protyle/js/pdf/';
const CHUNK_BYTES = 64 * 1024;
const MAX_PREVIEW_BYTES = 16 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 1024 * 1024 * 1024;
const MAX_RASTER_PIXELS = 4_000_000;
const MAX_RASTER_SIDE = 8192;
interface PdfRange {
  onDataRange(begin: number, bytes: Uint8Array): void;
  requestDataRange(begin: number, end: number): void;
  abort(): void;
}
interface PdfViewport { width: number; height: number; rotation: number; userUnit: number }
interface PdfPage {
  getViewport(options: { scale: number }): PdfViewport;
  streamTextContent(): ReadableStream;
  render(options: Record<string, unknown>): { promise: Promise<void>; cancel(): void };
  cleanup(): void;
}
interface PdfDocument { numPages: number; getPage(page: number): Promise<PdfPage> }
interface PdfTask {
  promise: Promise<PdfDocument>;
  onPassword?: () => void;
  destroy(): Promise<void>;
}
interface PdfModule {
  getDocument(options: Record<string, unknown>): PdfTask;
  TextLayer: new (options: { container: HTMLElement; viewport: PdfViewport; textContentSource: ReadableStream }) => {
    render(): Promise<void>;
    cancel(): void;
  };
  PDFDataRangeTransport: new (length: number, initialData: Uint8Array, progressiveDone?: boolean) => PdfRange;
  PDFWorker: new (options: { port: Worker }) => { destroy(): void };
}
let moduleTask: Promise<PdfModule> | undefined;
let active = 0;
const queued: (() => void)[] = [];

async function pdfModule(): Promise<PdfModule> {
  const current = () => {
    const value = (globalThis as unknown as { pdfjsLib?: PdfModule }).pdfjsLib;
    return value?.getDocument && value.PDFDataRangeTransport && value.PDFWorker && value.TextLayer ? value : undefined;
  };
  const loaded = current(); if (loaded) return loaded;
  if (!moduleTask) {
    // Match SiYuan's browser/Electron loader instead of invoking dynamic import
    // inside the plugin's CommonJS wrapper (which may resolve it as a Node path).
    moduleTask = new Promise<PdfModule>((resolve, reject) => {
      const script = document.createElement('script'); script.type = 'module'; script.src = PDF_ROOT + 'pdf.min.mjs';
      const timer = setTimeout(() => { script.remove(); reject(new Error('思源 PDF 预览组件加载超时')); }, 15000);
      script.onload = () => {
        clearTimeout(timer); const value = current();
        if (value) resolve(value); else { script.remove(); reject(new Error('思源 PDF 预览组件暂不可用')); }
      };
      script.onerror = () => { clearTimeout(timer); script.remove(); reject(new Error('思源 PDF 预览组件暂不可用')); };
      document.head.append(script);
    }).catch(error => { moduleTask = undefined; throw error; });
  }
  return moduleTask;
}

export async function withPreviewSlot<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  await new Promise<void>((resolve, reject) => {
    const start = () => {
      signal.removeEventListener('abort', cancel);
      if (signal.aborted) { reject(signal.reason); drain(); return; }
      active++; resolve();
    };
    const cancel = () => {
      const index = queued.indexOf(start); if (index >= 0) queued.splice(index, 1);
      reject(signal.reason);
    };
    signal.throwIfAborted();
    if (active < 2) start(); else { queued.push(start); signal.addEventListener('abort', cancel, { once: true }); }
  });
  try { signal.throwIfAborted(); return await run(); }
  finally { active--; drain(); }
}
function drain(): void { while (active < 2 && queued.length) queued.shift()!(); }

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.throwIfAborted(); signal.addEventListener('abort', stop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

function readyWorker(worker: Worker, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const clear = () => { worker.removeEventListener('message', message); worker.removeEventListener('error', error); signal.removeEventListener('abort', abort); };
    const message = (event: MessageEvent) => { if (event.data?.action === 'ready' && event.data?.sourceName === 'worker') { clear(); resolve(); } };
    const error = () => { clear(); reject(new Error('思源 PDF 预览组件暂不可用')); };
    const abort = () => { clear(); reject(signal.reason); };
    signal.throwIfAborted(); worker.addEventListener('message', message); worker.addEventListener('error', error); signal.addEventListener('abort', abort, { once: true });
  });
}

async function localWorker(signal: AbortSignal): Promise<Worker> {
  for (const filename of ['pdf.worker.compat.mjs', 'pdf.worker.min.mjs']) {
    signal.throwIfAborted();
    const worker = new Worker(PDF_ROOT + filename, { type: 'module' });
    try { await readyWorker(worker, signal); return worker; }
    catch (error) { worker.terminate(); if (signal.aborted) throw error; }
  }
  throw new Error('思源 PDF 预览组件暂不可用');
}

async function boundedBytes(response: Response, limit: number): Promise<Uint8Array> {
  const length = Number(response.headers.get('content-length'));
  if (length > limit) { await response.body?.cancel(); throw new Error('PDF 预览读取量超出限制，请打开附件查看'); }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      size += chunk.value.length;
      if (size > limit) { await reader.cancel(); throw new Error('PDF 预览读取量超出限制，请打开附件查看'); }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

// Bound the cached ranges across all cards. A card gets its own namespace so
// replacing an attachment or reopening a board cannot reuse its previous data.
interface PdfBytes { status: number; range: string; bytes: Uint8Array }
const ranges = new Map<string, PdfBytes>();
let cachedBytes = 0;
let nextReader = 0;
function discardRange(key: string): void {
  const entry = ranges.get(key);
  if (entry) { cachedBytes -= entry.bytes.byteLength; ranges.delete(key); }
}
export function rangeCache(signal: AbortSignal) {
  const prefix = ++nextReader + ':';
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    clearTimeout(timeout);
    for (const key of ranges.keys()) if (key.startsWith(prefix)) discardRange(key);
  };
  signal.addEventListener('abort', clear, { once: true });
  return {
    get(key: string) {
      const entry = ranges.get(prefix + key);
      if (!entry) return;
      ranges.delete(prefix + key); ranges.set(prefix + key, entry);
      // PDF.js transfers the array buffer to its worker.
      return { ...entry, bytes: entry.bytes.slice() };
    },
    put(key: string, entry: PdfBytes) {
      if (signal.aborted || !entry.bytes.length || entry.bytes.length > MAX_PREVIEW_BYTES) return;
      discardRange(prefix + key);
      while (cachedBytes + entry.bytes.length > MAX_PREVIEW_BYTES && ranges.size) discardRange(ranges.keys().next().value!);
      ranges.set(prefix + key, { ...entry, bytes: entry.bytes.slice() });
      cachedBytes += entry.bytes.length;
      clearTimeout(timeout); timeout = setTimeout(clear, 45_000);
    },
    clear,
  };
}

export interface PdfPageView {
  canvas: HTMLCanvasElement;
  textLayer: HTMLElement;
  pageNumber: number;
  pages: number;
  width: number;
  height: number;
}

export async function renderPage(url: string, number: number, cache: ReturnType<typeof rangeCache>, signal: AbortSignal, requestedScale?: number): Promise<PdfPageView> {
  signal.throwIfAborted();
  if (!url.startsWith('/assets/') || new URL(url, location.href).origin !== location.origin) throw new Error('仅支持思源本地 PDF 附件预览');
  const network = new AbortController();
  const requestSignal = AbortSignal.any([signal, network.signal, AbortSignal.timeout(20000)]);
  let loaded = 0; let task: PdfTask | undefined; let worker: Worker | undefined;
  let pdfWorker: { destroy(): void } | undefined; let page: PdfPage | undefined;
  let render: { promise: Promise<void>; cancel(): void } | undefined;
  let text: InstanceType<PdfModule['TextLayer']> | undefined;
  let delivered = false;
  const canvas = document.createElement('canvas');
  const textLayer = document.createElement('div'); textLayer.className = 'scv-pdf-text';
  const content = document.createElement('div'); content.className = 'scv-pdf-text-content';
  textLayer.append(content);
  const stop = () => { network.abort(); render?.cancel(); text?.cancel(); void task?.destroy().catch(() => {}); worker?.terminate(); };
  requestSignal.addEventListener('abort', stop, { once: true });
  try {
    const fetchRange = async (begin: number, end: number) => {
      requestSignal.throwIfAborted();
      const key = begin + ':' + end;
      const cached = cache.get(key);
      if (cached) {
        loaded += cached.bytes.length;
        if (loaded > MAX_PREVIEW_BYTES) throw new Error('PDF 预览读取量超出限制，请打开附件查看');
        return cached;
      }
      const response = await fetch(url, { credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', headers: { Range: `bytes=${begin}-${end - 1}` }, signal: requestSignal });
      if (!response.ok) { void response.body?.cancel().catch(() => {}); throw new Error('PDF 附件暂时无法读取'); }
      if (/^text\/html\b/i.test(response.headers.get('content-type') || '')) { void response.body?.cancel().catch(() => {}); throw new Error('附件未返回 PDF 内容'); }
      const remaining = MAX_PREVIEW_BYTES - loaded;
      const bytes = await boundedBytes(response, response.status === 206 ? Math.min(end - begin, remaining) : remaining);
      loaded += bytes.length;
      if (loaded > MAX_PREVIEW_BYTES) { network.abort(); throw new Error('PDF 预览读取量超出限制，请打开附件查看'); }
      requestSignal.throwIfAborted();
      const entry = { status: response.status, range: response.headers.get('content-range') || '', bytes };
      cache.put(key, entry);
      return entry;
    };
    const first = await fetchRange(0, CHUNK_BYTES);
    requestSignal.throwIfAborted();
    const pdf = await abortable(pdfModule(), requestSignal); requestSignal.throwIfAborted();
    // The compatibility worker has async imports; do not send document messages
    // before its handler is ready, or those early messages can be lost.
    worker = await localWorker(requestSignal);
    pdfWorker = new pdf.PDFWorker({ port: worker });
    const options: Record<string, unknown> = {
      worker: pdfWorker, disableAutoFetch: true, disableStream: true, rangeChunkSize: CHUNK_BYTES,
      isEvalSupported: false, enableXfa: false, isOffscreenCanvasSupported: false,
      cMapUrl: PDF_ROOT + 'cmaps/', cMapPacked: true, iccUrl: PDF_ROOT + 'iccs/',
      standardFontDataUrl: PDF_ROOT + 'standard_fonts/', wasmUrl: PDF_ROOT + 'wasm/',
    };
    let rejectRange: (reason: unknown) => void = () => {};
    const rangeFailure = new Promise<never>((_, reject) => { rejectRange = reject; });
    worker.addEventListener('error', () => rejectRange(new Error('思源 PDF 预览组件暂不可用')), { signal: requestSignal });
    if (first.status === 206) {
      const match = /^bytes 0-(\d+)\/(\d+)$/i.exec(first.range);
      const length = Number(match?.[2]);
      if (!match || Number(match[1]) + 1 !== first.bytes.length || !Number.isSafeInteger(length) || length < first.bytes.length || length > MAX_DOCUMENT_BYTES) throw new Error('PDF 附件的分块响应无效');
      class PreviewRange extends pdf.PDFDataRangeTransport {
        requestDataRange(begin: number, end: number): void {
          if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || end <= begin || end > length || end - begin > MAX_PREVIEW_BYTES) { rejectRange(new Error('PDF 预览请求范围超出限制')); return; }
          void fetchRange(begin, end).then(({ status, range: header, bytes }) => {
            const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(header);
            if (status !== 206 || !range || Number(range[1]) !== begin || Number(range[2]) + 1 !== end || Number(range[3]) !== length || bytes.length !== end - begin) throw new Error('PDF 附件不支持可靠的分块读取');
            if (!requestSignal.aborted) this.onDataRange(begin, bytes);
          }).catch(rejectRange);
        }
        abort(): void { network.abort(); }
      }
      options.range = new PreviewRange(length, first.bytes, true);
    } else options.data = first.bytes;
    task = pdf.getDocument(options);
    task.onPassword = () => rejectRange(new Error('加密 PDF 请在附件阅读器中解锁查看'));
    const finish = async () => {
      const document = await task!.promise;
      requestSignal.throwIfAborted();
      if (!Number.isSafeInteger(document.numPages) || document.numPages < 1 || !Number.isSafeInteger(number) || number < 1) throw new Error('PDF 页码超出范围');
      // An attachment may have fewer pages than when this card was last read.
      const pageNumber = Math.min(number, document.numPages);
      page = await document.getPage(pageNumber); requestSignal.throwIfAborted();
      const full = page.getViewport({ scale: 1 });
      const { width, height } = full;
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new Error('PDF 页面尺寸无效');
      const preferred = requestedScale ?? Math.min(600 / width, 900 / height, 2);
      const scale = Math.min(preferred, MAX_RASTER_SIDE / Math.max(width, height), Math.sqrt(MAX_RASTER_PIXELS / width / height));
      if (!Number.isFinite(scale) || scale <= 0) throw new Error('PDF 页面尺寸无效');
      const viewport = page.getViewport({ scale });
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.min(Math.ceil(viewport.height), Math.floor(MAX_RASTER_PIXELS / canvas.width)));
      const context = canvas.getContext('2d'); if (!context) throw new Error('浏览器不支持 PDF 预览');
      // PDF.js lays out text in unrotated page space. Its child rotates within
      // the actual page box, leaving the card free to scale both layers together.
      textLayer.style.width = width + 'px'; textLayer.style.height = height + 'px';
      content.style.setProperty('--total-scale-factor', String(full.userUnit || 1));
      content.style.setProperty('--scale-factor', '1');
      text = new pdf.TextLayer({ container: content, viewport: full, textContentSource: page.streamTextContent() });
      const sideways = full.rotation % 180 !== 0;
      content.style.width = (sideways ? height : width) + 'px';
      content.style.height = (sideways ? width : height) + 'px';
      // Correct for pixel rounding so the bitmap and selectable spans match exactly.
      const transform = [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0];
      render = page.render({ canvas, canvasContext: context, viewport, transform, background: '#fff' });
      await Promise.all([render.promise, text.render()]);
      requestSignal.throwIfAborted();
      return { canvas, textLayer, pageNumber, pages: document.numPages, width, height };
    };
    const result = await abortable(Promise.race([finish(), rangeFailure]), requestSignal);
    requestSignal.throwIfAborted();
    delivered = true;
    return result;
  } finally {
    requestSignal.removeEventListener('abort', stop); network.abort();
    if (!delivered) {
      try { render?.cancel(); text?.cancel(); } catch { /* Continue releasing the decoder. */ }
      canvas.width = canvas.height = 0; textLayer.replaceChildren();
    }
    try { page?.cleanup(); } catch { /* Continue releasing the decoder. */ }
    void task?.destroy().catch(() => {});
    try { pdfWorker?.destroy(); } catch { /* A failed worker must still be terminated. */ }
    worker?.terminate();
  }
}
