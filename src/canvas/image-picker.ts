import { canvasRequest } from './document-api';
import { requireAssetPath } from './media';
import { validateCanvasFile } from './model';

export interface CanvasImage { file: string; name: string; mediaType: 'image' }
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;
const MAX_SELECTION = 20;

export function canvasImages(results: unknown): CanvasImage[] {
  if (!Array.isArray(results)) return [];
  const images = new Map<string, CanvasImage>();
  for (const item of results) {
    try {
      const file = validateCanvasFile(requireAssetPath(item?.path));
      const name = decodeURIComponent(file.split('/').at(-1)!);
      if (!IMAGE_EXT.test(name) || images.has(file)) continue;
      images.set(file, { file, name, mediaType: 'image' });
      if (images.size >= 60) break;
    } catch { /* Ignore invalid or unsupported catalog entries. */ }
  }
  return [...images.values()];
}

export function pickCanvasImages(anchor: HTMLElement, signal: AbortSignal): Promise<CanvasImage[] | null> {
  if (!anchor.isConnected || signal.aborted) return Promise.resolve(null);
  const doc = anchor.ownerDocument;
  const previousFocus = doc.activeElement;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, label?: string): HTMLElementTagNameMap[K] => {
    const el = doc.createElement(tag);
    if (label) el.textContent = label;
    return el;
  };
  const dialog = make('dialog'); dialog.className = 'scv-image-picker';
  dialog.setAttribute('aria-label', '选择思源已有图片');
  const style = make('style', `
.scv-image-picker{width:min(560px,calc(100vw - 48px));padding:20px;border:1px solid var(--b3-border-color,#ddd);border-radius:12px;background:var(--b3-theme-background,#fff);color:var(--b3-theme-on-background,#222)}
.scv-image-picker::backdrop{background:#0006}
.scv-image-picker h2{margin:0 0 10px;font-size:18px}
.scv-image-picker-search{box-sizing:border-box;width:100%}
.scv-image-picker-results{height:min(40vh,320px);overflow:auto;margin:8px 0}
.scv-image-picker-results label{display:flex;align-items:center;gap:8px;padding:5px 2px}
.scv-image-picker-results img{width:36px;height:36px;object-fit:contain}
.scv-image-picker-results span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.scv-image-picker footer{display:flex;justify-content:flex-end;gap:8px}
`);
  const search = make('input'); search.className = 'b3-text-field scv-image-picker-search'; search.type = 'search';
  search.placeholder = '按文件名搜索附件';
  search.setAttribute('aria-label', '搜索思源图片');
  const results = make('div'); results.className = 'scv-image-picker-results';
  const status = make('p'); status.setAttribute('role', 'status');
  const footer = make('footer');
  const cancel = make('button', '取消'); cancel.className = 'b3-button b3-button--cancel';
  const add = make('button', '添加（0）'); add.className = 'b3-button'; add.disabled = true;
  cancel.type = add.type = 'button';
  footer.append(cancel, add);
  dialog.append(style, make('h2', '选择思源已有图片'), search, results, status, footer);
  doc.body.append(dialog);
  return new Promise(resolve => {
    const picked = new Map<string, CanvasImage>();
    const events = new AbortController();
    const { signal: listener } = events;
    let request: AbortController | undefined;
    let debounce: ReturnType<typeof setTimeout>;
    const finish = (value: CanvasImage[] | null) => {
      if (listener.aborted) return;
      events.abort();
      request?.abort();
      clearTimeout(debounce);
      dialog.close(); dialog.remove();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
      resolve(value);
    };
    const refreshSelection = () => {
      add.disabled = !picked.size;
      add.textContent = `添加（${picked.size}）`;
      for (const box of results.querySelectorAll('input')) box.disabled = !box.checked && picked.size >= MAX_SELECTION;
    };
    const update = async () => {
      const current = new AbortController();
      request?.abort(); request = current;
      results.replaceChildren(); status.textContent = '正在搜索图片…';
      try {
        const images = canvasImages(await canvasRequest<unknown>('/api/search/searchAsset', { k: search.value.trim().slice(0, 256) }, current.signal));
        if (current.signal.aborted || listener.aborted) return;
        status.textContent = images.length ? '添加的是附件引用，不会重新上传文件。' : '未找到图片，可换个文件名搜索。';
        for (const image of images) {
          const row = make('label'); row.title = image.file;
          const box = make('input'); box.type = 'checkbox'; box.checked = picked.has(image.file);
          box.addEventListener('change', () => {
            if (box.checked && picked.size < MAX_SELECTION) picked.set(image.file, image);
            else { box.checked = false; picked.delete(image.file); }
            refreshSelection();
          }, { signal: current.signal });
          const preview = make('img'); preview.alt = ''; preview.loading = 'lazy'; preview.src = '/' + image.file;
          const label = make('span', image.name);
          row.append(box, preview, label); results.append(row);
        }
        refreshSelection();
      } catch {
        if (!current.signal.aborted && !listener.aborted) status.textContent = '无法读取思源附件，请重试。';
      }
    };
    signal.addEventListener('abort', () => finish(null), { signal: listener, once: true });
    dialog.addEventListener('close', () => finish(null), { signal: listener });
    cancel.addEventListener('click', () => finish(null), { signal: listener });
    add.addEventListener('click', () => finish([...picked.values()]), { signal: listener });
    search.addEventListener('input', () => {
      request?.abort(); results.replaceChildren(); status.textContent = '正在搜索图片…';
      clearTimeout(debounce); debounce = setTimeout(() => { void update(); }, 180);
    }, { signal: listener });
    try { dialog.showModal(); search.focus(); void update(); }
    catch { finish(null); }
  });
}
