/** Trusted main-process policy for PageScape's isolated external web guests. */
declare const require: (name: string) => unknown;

export const VERSION = 1;
type Listener = (...args: any[]) => void;
interface NativeEvent { preventDefault(): void }
interface NativeContents {
  id: number; session: NativeSession;
  getURL(): string; isDestroyed(): boolean; destroy(): void;
  on(event: string, listener: Listener): void;
  removeListener(event: string, listener: Listener): void;
  setWindowOpenHandler(handler: () => { action: 'deny' }): void;
}
interface RequestDetails { url: string; resourceType?: string }
interface NativeSession {
  webRequest: { onBeforeRequest(filter: { urls: string[] } | null, listener?: (details: RequestDetails, callback: (result: {cancel: boolean}) => void) => void): void };
  setPermissionCheckHandler(handler: (() => boolean) | null): void;
  setPermissionRequestHandler(handler: ((contents: unknown, permission: string, callback: (allowed: boolean) => void) => void) | null): void;
  setDevicePermissionHandler?(handler: (() => boolean) | null): void;
  setDisplayMediaRequestHandler?(handler: ((request: unknown, callback: (streams: Record<string, never>) => void) => void) | null): void;
  on(event: string, listener: Listener): void;
  removeListener(event: string, listener: Listener): void;
  closeAllConnections(): Promise<void>;
  clearStorageData(): Promise<void>;
  clearCache?(): Promise<void>;
}
interface ElectronMain {
  app: { on(event: string, listener: Listener): void; removeListener(event: string, listener: Listener): void };
  session: { fromPartition(partition: string, options: {cache: boolean}): NativeSession };
  webContents: { fromId(id: number): NativeContents | undefined; getAllWebContents(): NativeContents[] };
}
interface LookupAddress { address: string; family: number }

function publicIpv4(host: string): boolean {
  const [a, b, c] = host.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 ||
    a === 192 && (b === 168 || b === 0 && (c === 0 || c === 2)) ||
    a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) ||
    a === 203 && b === 0 && c === 113);
}
function ipv6Words(host: string): number[] {
  const [left, right] = host.split('::');
  const start = left ? left.split(':').map(part => parseInt(part, 16)) : [];
  const end = right ? right.split(':').map(part => parseInt(part, 16)) : [];
  return right === undefined ? start : [...start, ...Array(8 - start.length - end.length).fill(0), ...end];
}
function publicAddress(raw: string, isIP: (host: string) => number): boolean {
  const host = raw.toLowerCase().replace(/^\[|\]$/g, '');
  const kind = isIP(host);
  if (kind === 4) return publicIpv4(host);
  if (kind !== 6) return false;
  let canonical: string;
  try { canonical = new URL('http://[' + host + ']/').hostname.replace(/^\[|\]$/g, ''); } catch { return false; }
  const words = ipv6Words(canonical);
  if (words.length !== 8) return false;
  if (words.slice(0, 6).every(value => value === 0)) return false;
  if ((words[0] & 0xfe00) === 0xfc00 || (words[0] & 0xffc0) === 0xfe80 || (words[0] & 0xffc0) === 0xfec0 || (words[0] & 0xff00) === 0xff00) return false;
  if (words[0] === 0x64 && words[1] === 0xff9b && words[2] === 1) return false;
  if (words[0] === 0x2001 && words[1] === 0xdb8 || words[0] === 0x100 && words.slice(1, 4).every(value => value === 0)) return false;
  const mapped = words.slice(0, 5).every(value => value === 0) && words[5] === 0xffff;
  const translated = words.slice(0, 4).every(value => value === 0) && words[4] === 0xffff && words[5] === 0;
  const nat64 = words[0] === 0x64 && words[1] === 0xff9b && words.slice(2, 6).every(value => value === 0);
  if (mapped || translated || nat64) return publicIpv4(`${words[6] >> 8}.${words[6] & 255}.${words[7] >> 8}.${words[7] & 255}`);
  if (words[0] === 0x2002) return publicIpv4(`${words[1] >> 8}.${words[1] & 255}.${words[2] >> 8}.${words[2] & 255}`);
  return true;
}

/** No default/global session is touched. All callbacks which require sync returns live here in main. */
export function createWebSession(options: { kernelOrigin: string; ownerId: number }): { partition: string; close(): Promise<void> } {
  const kernel = new URL(options.kernelOrigin);
  if (!['http:', 'https:'].includes(kernel.protocol) || kernel.username || kernel.password || kernel.origin !== options.kernelOrigin ||
    !Number.isSafeInteger(options.ownerId) || options.ownerId <= 0) throw new Error('Invalid web session owner');
  const { app, session, webContents } = require('electron') as ElectronMain;
  const owner = webContents.fromId(options.ownerId);
  if (!owner || owner.isDestroyed() || new URL(owner.getURL()).origin !== kernel.origin) throw new Error('Web session owner is not this workspace');
  const { randomUUID } = require('node:crypto') as {randomUUID(): string};
  const { isIP } = require('node:net') as {isIP(host: string): number};
  const { lookup } = require('node:dns/promises') as {lookup(host: string, options: {all: true; verbatim: true}): Promise<LookupAddress[]>};
  const partition = 'pagescape-web-' + randomUUID();
  const browsing = session.fromPartition(partition, {cache: false});
  const guests = new Set<NativeContents>();
  const cleanups: (() => void)[] = [];
  const pending = new Set<(cancel: boolean) => void>();
  const resolving = new Map<string, Promise<boolean>>();
  let closed = false;
  let closing: Promise<void> | undefined;
  const kernelHost = kernel.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const hostAllowed = (raw: string): boolean => {
    const host = raw.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!host || host === kernelHost || host === 'localhost' || /\.(?:localhost|local|internal|lan)$/.test(host)) return false;
    return !isIP(host) || publicAddress(host, isIP);
  };
  const literalAllowed = (raw: string, mainFrame: boolean): boolean => {
    try {
      const url = new URL(raw);
      if (!mainFrame && ['data:', 'blob:'].includes(url.protocol)) return true;
      if (!mainFrame && raw === 'about:blank') return true;
      if (!(mainFrame ? ['http:', 'https:'] : ['http:', 'https:', 'ws:', 'wss:']).includes(url.protocol) || url.username || url.password) return false;
      return hostAllowed(url.hostname);
    } catch { return false; }
  };
  const resolvedAllowed = async (details: RequestDetails): Promise<boolean> => {
    const isMainFrame = details.resourceType === 'mainFrame';
    if (!literalAllowed(details.url, isMainFrame)) return false;
    const url = new URL(details.url);
    if (['data:', 'blob:', 'about:'].includes(url.protocol)) return true;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host)) return true;
    let task = resolving.get(host);
    if (!task) {
      // This preflight rejects known private resolutions; it is not a pin of
      // Chromium's separate resolver or an absolute DNS-rebinding guarantee.
      task = Promise.resolve().then(async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const values = await Promise.race([
            lookup(host, {all: true, verbatim: true}),
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('DNS lookup timed out')), 5000); (timer as unknown as {unref?(): void}).unref?.(); }),
          ]);
          return values.length > 0 && values.every(item => publicAddress(item.address, isIP));
        } catch { return false; }
        finally { if (timer !== undefined) clearTimeout(timer); resolving.delete(host); }
      });
      resolving.set(host, task);
    }
    return task;
  };
  const close = (): Promise<void> => {
    if (closing) return closing;
    closed = true;
    closing = (async () => {
      for (const finish of [...pending]) finish(true);
      // Include a just-created guest even if its creation event was not observed.
      for (const contents of webContents.getAllWebContents()) if (!contents.isDestroyed() && contents !== owner && contents.session === browsing) guests.add(contents);
      for (const contents of guests) try { if (!contents.isDestroyed()) contents.destroy(); } catch { /* Release the remaining guests too. */ }
      guests.clear();
      for (const cleanup of cleanups.reverse()) try { cleanup(); } catch { /* All registrations belong only to this partition. */ }
      await Promise.allSettled([() => browsing.closeAllConnections(), () => browsing.clearStorageData(), () => browsing.clearCache?.()].map(run => Promise.resolve().then(run)));
      resolving.clear();
    })();
    return closing;
  };
  const created: Listener = (_event: NativeEvent, contents: NativeContents) => {
    if (contents.isDestroyed() || contents.session !== browsing || contents === owner) return;
    if (closed) { contents.destroy(); return; }
    guests.add(contents);
    contents.setWindowOpenHandler(() => ({action: 'deny'}));
    const navigate: Listener = (event: NativeEvent & {url?: string; isMainFrame?: boolean}, url?: string) => {
      if (closed || !literalAllowed(event.url || url || '', event.isMainFrame !== false)) event.preventDefault();
    };
    contents.on('will-navigate', navigate); contents.on('will-frame-navigate', navigate);
    cleanups.push(() => { contents.removeListener('will-navigate', navigate); contents.removeListener('will-frame-navigate', navigate); });
  };
  const attach: Listener = (event: NativeEvent, preferences: Record<string, unknown>, params: Record<string, unknown>) => {
    if ((params.partition ?? preferences.partition) !== partition) return;
    if (closed || !literalAllowed(String(params.src || ''), true)) { event.preventDefault(); return; }
    delete preferences.preload; delete preferences.preloadURL;
    Object.assign(preferences, {session: browsing, partition, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
      contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, plugins: false});
    params.allowpopups = false;
  };
  const download: Listener = (event: NativeEvent, item: {cancel?(): void}) => { event.preventDefault(); item.cancel?.(); };
  const ownerClosed = () => { void close().catch(() => {}); };
  try {
    cleanups.push(() => browsing.setPermissionCheckHandler(null)); browsing.setPermissionCheckHandler(() => false);
    cleanups.push(() => browsing.setPermissionRequestHandler(null)); browsing.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    if (browsing.setDevicePermissionHandler) { cleanups.push(() => browsing.setDevicePermissionHandler!(null)); browsing.setDevicePermissionHandler(() => false); }
    if (browsing.setDisplayMediaRequestHandler) { cleanups.push(() => browsing.setDisplayMediaRequestHandler!(null)); browsing.setDisplayMediaRequestHandler((_request, callback) => callback({})); }
    cleanups.push(() => browsing.webRequest.onBeforeRequest(null));
    browsing.webRequest.onBeforeRequest({urls: ['<all_urls>']}, (details, callback) => {
      let done = false;
      const finish = (cancel: boolean) => { if (done) return; done = true; pending.delete(finish); try { callback({cancel}); } catch { /* The guest may already have been destroyed. */ } };
      pending.add(finish);
      if (closed) { finish(true); return; }
      void resolvedAllowed(details).then(allowed => finish(closed || !allowed), () => finish(true));
    });
    browsing.on('will-download', download); cleanups.push(() => browsing.removeListener('will-download', download));
    app.on('web-contents-created', created); cleanups.push(() => app.removeListener('web-contents-created', created));
    owner.on('will-attach-webview', attach); cleanups.push(() => owner.removeListener('will-attach-webview', attach));
    owner.on('destroyed', ownerClosed); cleanups.push(() => owner.removeListener('destroyed', ownerClosed));
    return {partition, close};
  } catch (error) { void close().catch(() => {}); throw error; }
}
