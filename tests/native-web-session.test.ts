import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { createWebSession, VERSION } from '../src/native/web-session';

class FakeSession extends EventEmitter {
  check: Function | null = null; requestPermission: Function | null = null;
  device: Function | null = null; displayMedia: Function | null = null;
  before: Function | undefined;
  connectionsClosed = 0; storageCleared = 0; cacheCleared = 0;
  failCheck = false;
  webRequest = {onBeforeRequest: (filter: unknown, listener?: Function) => { this.before = filter === null ? undefined : listener; }};
  setPermissionCheckHandler(handler: Function | null) { if (handler && this.failCheck) throw new Error('configuration failed'); this.check = handler; }
  setPermissionRequestHandler(handler: Function | null) { this.requestPermission = handler; }
  setDevicePermissionHandler(handler: Function | null) { this.device = handler; }
  setDisplayMediaRequestHandler(handler: Function | null) { this.displayMedia = handler; }
  async closeAllConnections() { this.connectionsClosed++; }
  async clearStorageData() { this.storageCleared++; }
  async clearCache() { this.cacheCleared++; }
}
class FakeContents extends EventEmitter {
  dead = false; destroyed = 0; openHandler: Function | undefined;
  constructor(public id: number, public session: FakeSession, private url: string) { super(); }
  getURL() { return this.url; }
  isDestroyed() { return this.dead; }
  destroy() { this.dead = true; this.destroyed++; this.emit('destroyed'); }
  setWindowOpenHandler(handler: Function) { this.openHandler = handler; }
}
function fixture() {
  const app = new EventEmitter(); const sessions: FakeSession[] = [];
  const defaultSession = new FakeSession();
  const owner = new FakeContents(101, defaultSession, 'http://app.pagescape.test:26807/stage/build/desktop/');
  const contents = [owner]; const partitions: string[] = [];
  let failCheck = false;
  const native = {app, session: {fromPartition(partition: string, options: unknown) {
    assert.notEqual(partition, ''); assert.equal(partition.startsWith('persist:'), false); assert.deepEqual(options, {cache: false});
    partitions.push(partition); const session = new FakeSession(); session.failCheck = failCheck; sessions.push(session); return session;
  }}, webContents: {fromId: (id: number) => contents.find(item => item.id === id), getAllWebContents: () => contents}};
  (globalThis as any).__nativeWebSessionElectron = native;
  (globalThis as any).__nativeWebSessionLookup = async () => [{address: '93.184.216.34', family: 4}];
  return {app, owner, defaultSession, contents, sessions, partitions,
    options: {kernelOrigin: 'http://app.pagescape.test:26807', ownerId: owner.id},
    setLookup(value: Function) { (globalThis as any).__nativeWebSessionLookup = value; },
    setFailCheck() { failCheck = true; },
    guest(session: FakeSession) {
      const guest = new FakeContents(contents.length + 200, session, 'https://site.example/'); contents.push(guest); app.emit('web-contents-created', {}, guest); return guest;
    },
  };
}
function request(session: FakeSession, url: string, resourceType = 'mainFrame'): Promise<boolean> {
  assert.ok(session.before, 'session policy is registered');
  return new Promise(resolve => session.before!({url, resourceType}, ({cancel}: {cancel: boolean}) => resolve(cancel)));
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test('validates the current owner and creates unique nonpersistent sessions without touching defaults', async () => {
  const f = fixture(); assert.equal(VERSION, 1);
  for (const options of [{...f.options, ownerId: 0}, {...f.options, ownerId: 404}, {...f.options, kernelOrigin: 'http://other.test'}, {...f.options, kernelOrigin: 'file:///tmp'}]) {
    assert.throws(() => createWebSession(options));
  }
  assert.equal(f.sessions.length, 0);
  const first = createWebSession(f.options), second = createWebSession(f.options);
  assert.notEqual(first.partition, second.partition);
  assert.match(first.partition, /^pagescape-web-[a-f0-9-]+$/);
  assert.equal(f.defaultSession.before, undefined); assert.equal(f.defaultSession.check, null);
  await first.close(); await second.close();
  assert.equal(f.defaultSession.storageCleared, 0); assert.equal(f.owner.destroyed, 0);
});

test('permission, device, display-media, popup and download decisions are local synchronous denials', async () => {
  const f = fixture(); const handle = createWebSession(f.options); const session = f.sessions[0];
  assert.equal(session.check!({}, 'media'), false); assert.equal(session.device!({}), false);
  let permission = true; session.requestPermission!({}, 'media', (allowed: boolean) => { permission = allowed; }); assert.equal(permission, false);
  let media: unknown; session.displayMedia!({}, (streams: unknown) => { media = streams; }); assert.deepEqual(media, {});
  const guest = f.guest(session); assert.deepEqual(guest.openHandler!({url: 'https://site.example/'}), {action: 'deny'});
  let prevented = false, cancelled = false;
  session.emit('will-download', {preventDefault() { prevented = true; }}, {cancel() { cancelled = true; }});
  assert.equal(prevented, true); assert.equal(cancelled, true);
  const other = f.guest(f.defaultSession); assert.equal(other.openHandler, undefined);
  await handle.close(); assert.equal(other.destroyed, 0);
});

test('owned attach events remove preload and force isolated secure preferences only for their partition', async () => {
  const f = fixture(); const handle = createWebSession(f.options); let prevented = false;
  const event = {preventDefault() { prevented = true; }};
  const preferences: Record<string, unknown> = {preload: '/unsafe/preload.js', preloadURL: 'file:///unsafe.js', session: f.defaultSession, nodeIntegration: true, webSecurity: false};
  const params: Record<string, unknown> = {partition: handle.partition, src: 'https://site.example/', allowpopups: true};
  f.owner.emit('will-attach-webview', event, preferences, params);
  assert.equal(prevented, false); assert.equal(Object.hasOwn(preferences, 'preload'), false); assert.equal(Object.hasOwn(preferences, 'preloadURL'), false);
  assert.equal(preferences.session, f.sessions[0]);
  for (const key of ['nodeIntegration', 'nodeIntegrationInWorker', 'nodeIntegrationInSubFrames', 'webviewTag', 'allowRunningInsecureContent', 'plugins']) assert.equal(preferences[key], false);
  for (const key of ['contextIsolation', 'sandbox', 'webSecurity']) assert.equal(preferences[key], true);
  assert.equal(params.allowpopups, false);
  const foreign = {preload: '/other.js', webSecurity: false}; f.owner.emit('will-attach-webview', event, foreign, {partition: 'other', src: 'http://127.0.0.1/'});
  assert.deepEqual(foreign, {preload: '/other.js', webSecurity: false});
  f.owner.emit('will-attach-webview', event, {}, {partition: handle.partition, src: 'file:///secret'}); assert.equal(prevented, true);
  await handle.close();
});

test('request policy blocks local IP spellings, private networks, kernel aliases and executable navigation', async () => {
  const f = fixture(); const handle = createWebSession(f.options); const session = f.sessions[0];
  const denied = [
    'http://127.0.0.1:26807/api/query/sql', 'http://2130706433/', 'http://0x7f000001/', 'http://127.1/',
    'http://10.8.0.4/', 'http://172.16.4.2/', 'http://172.31.255.255/', 'http://192.168.1.23/',
    'http://169.254.169.254/', 'http://100.64.0.1/', 'http://0.0.0.0/', 'http://localhost./', 'http://note.localhost/',
    'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:c0a8:117]/', 'http://[fd00::1]/', 'http://[fe80::1]/', 'http://[fec0::1]/',
    'http://[::ffff:0:7f00:1]/', 'http://[64:ff9b::c0a8:1]/', 'http://[2002:7f00:1::]/',
    'http://app.pagescape.test:9999/api/file/getFile', 'file:///C:/notes', 'javascript:alert(1)', 'siyuan://blocks/20261017120000-abcdefg',
    'data:text/html,hello', 'blob:https://site.example/abc', 'https://user:pass@site.example/',
  ];
  for (const url of denied) assert.equal(await request(session, url), true, url);
  for (const type of ['script', 'image', 'xhr', 'subFrame', 'webSocket']) assert.equal(await request(session, 'http://127.0.0.1:26807/api/system/getConf', type), true, type);
  await handle.close();
});

test('public HTTP resources and websocket subrequests work while benign inline assets need no DNS', async () => {
  const f = fixture(); const handle = createWebSession(f.options); const session = f.sessions[0];
  for (const url of ['https://site.example/', 'http://8.8.8.8/', 'https://[2606:4700:4700::1111]/']) assert.equal(await request(session, url), false);
  assert.equal(await request(session, 'wss://site.example/socket', 'webSocket'), false);
  assert.equal(await request(session, 'wss://site.example/socket'), true);
  f.setLookup(async () => { throw new Error('must not look up inline assets'); });
  assert.equal(await request(session, 'data:image/png;base64,AAAA', 'image'), false);
  assert.equal(await request(session, 'blob:https://site.example/abc', 'image'), false);
  assert.equal(await request(session, 'about:blank', 'subFrame'), false);
  await handle.close();
});

test('DNS aliases to local services or mixed public/private results fail closed', async () => {
  const f = fixture(); const handle = createWebSession(f.options); const session = f.sessions[0];
  for (const addresses of [[], [{address: '127.0.0.1', family: 4}], [{address: '93.184.216.34', family: 4}, {address: '10.0.0.3', family: 4}], [{address: '::ffff:127.0.0.1', family: 6}]]) {
    f.setLookup(async () => addresses); assert.equal(await request(session, 'https://alias.example/api/query/sql'), true);
  }
  f.setLookup(async () => { throw new Error('lookup unavailable'); }); assert.equal(await request(session, 'https://missing.example/'), true);
  f.setLookup(async () => [{address: '::ffff:8.8.8.8', family: 6}]); assert.equal(await request(session, 'https://public.example/'), false);
  await handle.close();
});

test('guest navigation is guarded and owner shutdown cleans only its guests, listeners and storage', async () => {
  const f = fixture(); const handle = createWebSession(f.options); const session = f.sessions[0];
  const guest = f.guest(session), other = f.guest(f.defaultSession);
  let prevented = 0; const event = {preventDefault() { prevented++; }};
  guest.emit('will-navigate', event, 'file:///secret'); guest.emit('will-frame-navigate', {...event, url: 'http://192.168.1.1/', isMainFrame: false});
  assert.equal(prevented, 2);
  f.owner.emit('destroyed'); await handle.close();
  assert.equal(guest.destroyed, 1); assert.equal(other.destroyed, 0); assert.equal(f.owner.destroyed, 0);
  assert.equal(session.connectionsClosed, 1); assert.equal(session.storageCleared, 1); assert.equal(session.cacheCleared, 1);
  assert.equal(session.before, undefined); assert.equal(session.check, null); assert.equal(session.requestPermission, null);
  assert.equal(f.app.listenerCount('web-contents-created'), 0); assert.equal(f.owner.listenerCount('will-attach-webview'), 0);
  const close = handle.close(); assert.equal(close, handle.close()); await close;
});

test('closing cancels a request waiting for DNS immediately and later completion cannot allow it', async () => {
  const f = fixture(); let resolve: Function = () => {};
  f.setLookup(() => new Promise(done => { resolve = done; }));
  const handle = createWebSession(f.options); const session = f.sessions[0];
  const result = request(session, 'https://pending.example/');
  await handle.close(); assert.equal(await result, true);
  resolve([{address: '93.184.216.34', family: 4}]); await tick();
  assert.equal(session.connectionsClosed, 1); assert.equal(f.defaultSession.connectionsClosed, 0);
});

test('partially failed setup still closes its new session without changing the default session', async () => {
  const f = fixture(); f.setFailCheck();
  assert.throws(() => createWebSession(f.options), /configuration failed/);
  await tick();
  assert.equal(f.sessions[0].connectionsClosed, 1); assert.equal(f.sessions[0].storageCleared, 1);
  assert.equal(f.sessions[0].check, null); assert.equal(f.defaultSession.storageCleared, 0);
  assert.equal(f.app.listenerCount('web-contents-created'), 0);
});
