declare const require: (id: string) => unknown;

interface NativeSession { partition: string; close(): Promise<void> }
interface SessionBridge { VERSION: number; createWebSession(options: { kernelOrigin: string; ownerId: number }): NativeSession }
interface NativeRemote {
  require(id: string): unknown;
  getCurrentWebContents(): { id: number };
}
interface Guest extends HTMLElement { stop(): void; loadURL(url: string): Promise<void>; getWebContentsId(): number }
export interface WebPreview { element: HTMLElement; dispose(): void }

/** Remote code stays in a separate, guarded main-process session, never in the note renderer. */
export function createNativeWebPreview(url: string, signal: AbortSignal, status: (text: string, failed?: boolean) => void): WebPreview {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin === location.origin) throw new Error('此地址不能在原生网页卡片中打开');
  signal.throwIfAborted();
  const guest = document.createElement('webview') as Guest;
  if (typeof guest.getWebContentsId !== 'function' || typeof guest.loadURL !== 'function') throw new Error('当前终端未提供原生网页视图');
  const remote = require('@electron/remote') as NativeRemote;
  const config = (globalThis as typeof globalThis & { siyuan?: { config?: { system?: { dataDir?: unknown } } } }).siyuan;
  const dataDir = config?.config?.system?.dataDir;
  if (typeof dataDir !== 'string' || !dataDir) throw new Error('无法确定插件安装位置');
  const paths = remote.require('node:path') as { join(...parts: string[]): string };
  const bridge = remote.require(paths.join(dataDir, 'plugins', 'PageScape', 'native-web-session.cjs')) as SessionBridge;
  if (bridge.VERSION !== 1) throw new Error('原生网页组件版本不匹配，请重启思源');
  const session = bridge.createWebSession({ kernelOrigin: location.origin, ownerId: remote.getCurrentWebContents().id });
  let disposed = false;
  let failed = false;
  let attachmentTimer: ReturnType<typeof setTimeout> | undefined;
  const events = new AbortController();
  const dispose = () => {
    if (disposed) return;
    disposed = true; signal.removeEventListener('abort', dispose); events.abort();
    if (attachmentTimer !== undefined) clearTimeout(attachmentTimer);
    try { guest.stop(); } catch { /* Guest may not have attached yet. */ }
    guest.remove();
    try { void Promise.resolve(session.close()).catch(() => {}); } catch { /* The host may already be exiting. */ }
  };
  try {
    if (!/^pagescape-web-[a-z0-9-]+$/.test(session.partition) || session.partition.startsWith('persist:')) throw new Error('原生网页会话无效');
    guest.className = 'scv-web-frame scv-native-web-frame';
    guest.setAttribute('aria-label', '原生网页预览');
    guest.setAttribute('partition', session.partition);
    guest.setAttribute('webpreferences', 'nodeIntegration=no,nodeIntegrationInSubFrames=no,nodeIntegrationInWorker=no,contextIsolation=yes,sandbox=yes,webSecurity=yes');
    guest.addEventListener('dom-ready', () => { if (attachmentTimer !== undefined) clearTimeout(attachmentTimer); }, { signal: events.signal });
    guest.addEventListener('did-start-loading', () => { failed = false; status('正在加载原生网页…'); }, { signal: events.signal });
    guest.addEventListener('did-stop-loading', () => { if (!failed) status('原生网页视图 · 可直接在卡片中操作'); }, { signal: events.signal });
    guest.addEventListener('did-fail-load', event => {
      const error = event as Event & { errorCode?: number; isMainFrame?: boolean };
      if (error.isMainFrame === false || error.errorCode === -3) return;
      failed = true;
      status('网页未能加载', true);
    }, { signal: events.signal });
    guest.addEventListener('render-process-gone', () => { failed = true; status('网页进程已退出', true); }, { signal: events.signal });
    signal.addEventListener('abort', dispose, { once: true });
    signal.throwIfAborted();
    guest.setAttribute('src', parsed.href);
    attachmentTimer = setTimeout(() => {
      try { if (guest.getWebContentsId() > 0) return; } catch { /* The host may reject webview attachment in this mode. */ }
      status('当前终端无法创建原生网页视图', true); dispose();
    }, 5000);
    status('正在加载原生网页…');
    return { element: guest, dispose };
  } catch (error) { dispose(); throw error; }
}

// A browser iframe has no native session policy. Never automatically target
// the kernel, single-label intranet names or literal private network addresses.
export function canAutoPreview(url: string): boolean {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
      host === location.hostname.toLowerCase().replace(/\.$/, '')) return false;
  if (host.startsWith('[')) return /^\[[23][\da-f]{3}:/.test(host) && !/^\[(?:2002:|2001:db8:)/.test(host);
  if (!host.includes('.') || /\.(?:localhost|local|internal|lan|home|home\.arpa)$/.test(host)) return false;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return true;
  const [a, b] = host.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 ||
    a === 172 && b >= 16 && b <= 31 || a === 192 && (b === 168 || b === 0) ||
    a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19));
}

// Stagger guest creation when opening a board with many links at once.
const pending = new Set<() => void>();
let scheduled = false;
function schedulePreview(): void {
  if (scheduled || !pending.size) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    const next = pending.values().next().value;
    if (next) { pending.delete(next); next(); }
    schedulePreview();
  });
}

/** The viewport includes both the transformed canvas and its enclosing document. */
export function mountWebCard(target: HTMLElement, url: string, title: string, native: boolean, signal: AbortSignal): void {
  const doc = target.ownerDocument;
  const notice = (text: string) => {
    const message = doc.createElement('p');
    message.className = 'scv-preview-message scv-web-notice'; message.setAttribute('role', 'status');
    message.textContent = text;
    target.replaceChildren(message);
  };
  if (!canAutoPreview(url)) { notice('此地址仅支持右键标题在外部打开'); return; }
  let active: WebPreview | undefined;
  let offscreenTimer: ReturnType<typeof setTimeout> | undefined;
  let visible = false;
  const stop = () => {
    clearTimeout(offscreenTimer); offscreenTimer = undefined;
    pending.delete(start); active?.dispose(); active = undefined;
  };
  const fail = (message: string) => {
    if (signal.aborted) return;
    stop(); notice(message + '，右键标题可重试或在外部打开');
  };
  const start = () => {
    if (!visible || signal.aborted || active || !target.isConnected) return;
    try {
      if (native) {
        active = createNativeWebPreview(url, signal, (message, failed) => { if (failed) fail(message); });
      } else {
        const frame = doc.createElement('iframe');
        frame.className = 'scv-web-frame'; frame.title = title;
        frame.sandbox.add('allow-scripts', 'allow-forms'); frame.referrerPolicy = 'no-referrer';
        const onError = () => { if (active?.element === frame) fail('网页未能加载'); };
        frame.addEventListener('error', onError);
        frame.src = url;
        active = { element: frame, dispose: () => { frame.removeEventListener('error', onError); frame.remove(); } };
      }
      target.replaceChildren(active.element);
    } catch { fail('网页视图不可用'); }
  };
  const setVisible = (value: boolean) => {
    if (signal.aborted || value === visible) return;
    visible = value;
    if (visible) {
      clearTimeout(offscreenTimer); offscreenTimer = undefined;
      if (!active) { pending.add(start); schedulePreview(); }
    } else {
      pending.delete(start);
      // Keep the session during a short pan, release long-hidden guests.
      if (active) offscreenTimer = setTimeout(stop, 30_000);
    }
  };
  const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(entries => {
    const entry = entries.at(-1);
    if (entry) setVisible(entry.isIntersecting && entry.intersectionRatio > 0);
  }, { threshold: [0, 0.000001] });
  signal.addEventListener('abort', () => { observer?.disconnect(); stop(); }, { once: true });
  if (observer) observer.observe(target); else setVisible(true);
}
