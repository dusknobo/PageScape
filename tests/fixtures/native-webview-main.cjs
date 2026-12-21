const electron = require('electron');
const { app, BrowserWindow, session, webContents } = electron;
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const dns = require('node:dns/promises');

const root = process.env.PAGESCAPE_TEST_ROOT;
if (!root || !path.isAbsolute(root) || path.basename(root) !== 'runtime-webview') throw new Error('Expected an isolated native fixture directory');
const proofOnly = process.argv.includes('--pagescape-proof-only');
const report = { passed: [], errors: [], appPath: app.getAppPath(), resourcesPath: process.resourcesPath, userData: '', electron: process.versions.electron };
for (const key of ['home', 'appData', 'userData', 'sessionData', 'crashDumps']) {
  const directory = path.join(root, 'profile', key); fsSync.mkdirSync(directory, {recursive:true}); app.setPath(key, directory);
}
app.setName('PageScape Native Webview Fixture');
app.setAppUserModelId('pagescape.native.webview.fixture');
app.setAppLogsPath(path.join(root, 'profile', 'logs'));
app.commandLine.appendSwitch('host-resolver-rules', 'MAP site.pagescape.test 127.0.0.1, MAP app.pagescape.test 127.0.0.1, MAP alias.pagescape.test 127.0.0.1');
app.commandLine.appendSwitch('no-proxy-server');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('lang', 'en-US');
app.on('window-all-closed', () => {});
report.userData = app.getPath('userData');
const originalLookup = dns.lookup;
dns.lookup = async (hostname, options) => {
  if (['site.pagescape.test', 'app.pagescape.test'].includes(hostname)) return options?.all ? [{ address: '93.184.216.34', family: 4 }] : { address: '93.184.216.34', family: 4 };
  if (hostname === 'alias.pagescape.test') return options?.all ? [{ address: '127.0.0.1', family: 4 }] : { address: '127.0.0.1', family: 4 };
  return originalLookup(hostname, options);
};
let server, owner, policy;
const timeout = setTimeout(() => { report.errors.push('Native fixture timed out'); void finish(1); }, 65000);
let finishing = false;
async function finish(code) {
  if (finishing) return; finishing = true; clearTimeout(timeout);
  try { await policy?.close(); } catch (error) { report.errors.push('cleanup: ' + String(error)); }
  try { if (owner && !owner.isDestroyed()) owner.destroy(); } catch {}
  try { server?.close(); } catch {}
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, proofOnly ? 'proof.json' : 'results.json'), JSON.stringify(report, null, 2));
  app.exit(code);
}
function waitEvent(target, name, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { target.removeListener(name, listener); reject(new Error('Timed out waiting for ' + name)); }, timeoutMs);
    const listener = (...args) => { clearTimeout(timer); resolve(args); };
    target.once(name, listener);
  });
}

// Hidden windows can finish loading before Chromium produces its first surface.
async function captureFrame(contents) {
  for (let attempt = 0; ; attempt++) {
    await contents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    try {
      const image = await contents.capturePage();
      if (!image.isEmpty()) return image.toPNG();
      throw new Error('Empty frame');
    } catch (error) {
      if (attempt >= 4 || !/UnknownVizError|Empty frame/.test(String(error))) throw error;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
}

app.whenReady().then(async () => {
  assert.equal(path.resolve(app.getAppPath()), path.join(root, 'resources', 'app'));
  assert.equal(path.resolve(process.resourcesPath), path.join(root, 'resources'));
  report.passed.push('Only the fixture resources/app main executes, using an isolated profile');
  if (proofOnly) return finish(0);
  const requests = [];
  let base;
  server = http.createServer((request, response) => {
    requests.push({ host: request.headers.host, path: request.url, cookie: request.headers.cookie || '' });
    if (request.url === '/host') {
      response.setHeader('Content-Type', 'text/html');
      return response.end('<!doctype html><html><body style="margin:0"><h1>Native fixture host</h1><main id="mount"></main><script>window.__HOST_ONLY__="host-secret";</script></body></html>');
    }
    if (request.url === '/redirect-kernel') { response.writeHead(302, { Location: base.app + '/api/private' }); return response.end(); }
    if (request.url.startsWith('/api/private')) { response.setHeader('Content-Type', 'application/json'); return response.end('{"secret":"fixture only"}'); }
    response.setHeader('Content-Type', 'text/html');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    response.end('<!doctype html><html><head><title>DENY + CSP page rendered</title></head><body style="background:#b9efcd"><h1 id="guest-proof">DENY + CSP content is visible</h1><script>document.cookie="guest-only-cookie=guest; path=/";</script></body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  base = { app: `http://app.pagescape.test:${port}`, site: `http://site.pagescape.test:${port}`, loopback: `http://127.0.0.1:${port}`, alias: `http://alias.pagescape.test:${port}` };
  const remoteMain = require(path.join(process.env.PAGESCAPE_REMOTE_MODULE, 'main'));
  remoteMain.initialize();
  owner = new BrowserWindow({ show: false, width: 900, height: 650, webPreferences: { backgroundThrottling: false, nodeIntegration: true, contextIsolation: false, webviewTag: true, webSecurity: true, sandbox: false } });
  remoteMain.enable(owner.webContents);
  await owner.loadURL(base.app + '/host');
  const native = require(process.env.PAGESCAPE_NATIVE_HELPER);
  assert.equal(native.VERSION, 1);
  policy = native.createWebSession({ kernelOrigin: base.app, ownerId: owner.webContents.id });
  if (policy && typeof policy.then === 'function') policy = await policy;
  assert.ok(typeof policy.partition === 'string' && policy.partition && !policy.partition.startsWith('persist:'));
  const browsing = session.fromPartition(policy.partition);
  assert.notEqual(browsing, session.defaultSession);
  await session.defaultSession.cookies.set({ url: base.site, name: 'host-only-cookie', value: 'host-secret' });
  const attached = waitEvent(owner.webContents, 'did-attach-webview');
  const capabilities = await owner.webContents.executeJavaScript(`(() => {
    const guest = document.createElement('webview'); guest.id='guest';
    const capabilities={loadURL:typeof guest.loadURL,getWebContentsId:typeof guest.getWebContentsId};
    guest.setAttribute('partition', ${JSON.stringify(policy.partition)});
    guest.setAttribute('webpreferences', 'contextIsolation=yes,sandbox=yes,nodeIntegration=no,nodeIntegrationInWorker=no,nodeIntegrationInSubFrames=no,webSecurity=yes,allowRunningInsecureContent=no');
    guest.style.cssText='display:inline-flex;width:850px;height:500px';
    guest.src=${JSON.stringify(base.site + '/denied')}; document.getElementById('mount').append(guest); return capabilities;
  })()`);
  assert.deepEqual(capabilities, {loadURL:'function',getWebContentsId:'function'});
  report.capabilitiesBeforeAppend = capabilities;
  report.passed.push('Native webview capability methods exist before attaching the element');
  const [, guest] = await attached;
  if (guest.isLoading()) await waitEvent(guest, 'did-finish-load');
  const guestState = await guest.executeJavaScript(`({title:document.title,text:document.getElementById('guest-proof')?.textContent,node:typeof require,process:typeof process,hostMarker:(()=>{try{return typeof window.parent.__HOST_ONLY__}catch{return 'blocked'}})(),cookie:document.cookie})`);
  assert.equal(guestState.title, 'DENY + CSP page rendered');
  assert.match(guestState.text, /DENY \+ CSP content/);
  await fs.writeFile(path.join(root, 'native-webview.png'), await captureFrame(owner.webContents));
  report.passed.push('A real native webview renders a page with X-Frame-Options DENY and CSP frame-ancestors none');
  const preferences = guest.getLastWebPreferences();
  assert.equal(preferences.nodeIntegration, false); assert.equal(preferences.contextIsolation, true); assert.equal(preferences.sandbox, true); assert.equal(preferences.webSecurity, true);
  assert.equal(guestState.node, 'undefined'); assert.equal(guestState.process, 'undefined'); assert.ok(['undefined', 'blocked'].includes(guestState.hostMarker));
  report.passed.push('Guest has no Node or host document privileges and retains web security, sandbox and context isolation');
  assert.equal(guestState.cookie.includes('host-only-cookie'), false); assert.equal(guestState.cookie.includes('guest-only-cookie=guest'), true);
  assert.equal((await session.defaultSession.cookies.get({ url: base.site })).some(cookie => cookie.name === 'guest-only-cookie'), false);
  report.passed.push('Guest cookies remain separate from the host default session');
  for (const target of [base.app, base.loopback, base.alias]) {
    const result = await guest.executeJavaScript(`fetch(${JSON.stringify(target + '/api/private')}, {mode:'no-cors'}).then(()=> 'unexpected success',()=> 'blocked')`);
    assert.equal(result, 'blocked');
  }
  assert.equal(requests.some(request => request.path.startsWith('/api/private')), false);
  report.passed.push('Requests to the kernel origin, literal loopback and a DNS loopback alias are blocked before reaching the server');
  const beforeWindows = BrowserWindow.getAllWindows().length;
  const popup = await guest.executeJavaScript(`window.open(${JSON.stringify(base.site + '/popup')}) === null`);
  assert.equal(popup, true); assert.equal(BrowserWindow.getAllWindows().length, beforeWindows);
  assert.equal(requests.some(request => request.path === '/popup'), false);
  report.passed.push('Guest popup creation is denied');
  const permission = await guest.executeJavaScript(`navigator.permissions.query({name:'geolocation'}).then(value=>value.state)`);
  assert.equal(permission, 'denied');
  report.passed.push('Geolocation permission is denied in the guest');
  await guest.loadURL(base.site + '/redirect-kernel').catch(() => {});
  assert.equal(requests.some(request => request.path.startsWith('/api/private')), false);
  report.passed.push('A redirect to the kernel origin is blocked before the protected endpoint is requested');
  const guestId = guest.id;
  await policy.close();
  assert.ok(guest.isDestroyed() || !webContents.fromId(guestId));
  report.passed.push('Closing the native session destroys its guest web contents');

  // The product view, the renderer remote module and the installed main helper are real.
  // Only SiYuan's configuration and unrelated Canvas callbacks are fixture stubs.
  const css = await fs.readFile(path.join(app.getAppPath(),'canvas.css'),'utf8');
  await owner.webContents.insertCSS(css);
  await owner.webContents.executeJavaScript(`(() => {
    const originalRequire=require;
    window.require=id=>originalRequire(id==='@electron/remote'?${JSON.stringify(process.env.PAGESCAPE_REMOTE_MODULE)}:id);
    window.siyuan={config:{system:{dataDir:${JSON.stringify(path.join(root,'data'))}}}};
  })()`);
  await owner.webContents.executeJavaScript(await fs.readFile(path.join(app.getAppPath(),'canvas-view.iife.js'),'utf8'));
  const productAttached = waitEvent(owner.webContents,'did-attach-webview');
  await owner.webContents.executeJavaScript(`(() => {
    document.body.innerHTML='<div id="product" style="width:900px;height:650px"></div>';
    const noop=()=>{};
    window.__productView=PageScapeNativeFixture.createCanvasView({element:document.getElementById('product'),nativeWebPreview:true,
      onChange:noop,onOpenDocument:noop,onAddDocument:noop,onImportChildren:noop,onChooseBoard:noop,onNewBoard:noop,
      onRenameBoard:noop,onSave:noop,onReload:noop,onSaveCopy:noop,onRefresh:noop,onDrop:noop,renderPreview:()=>noop});
    __productView.setScene({version:1,id:'native-renderer-fixture',title:'原生网页卡片',revision:null,updatedAt:Date.now(),viewport:{x:30,y:20,zoom:1},edges:[],
      nodes:[{id:'web',kind:'link',url:${JSON.stringify(base.site+'/auto-preview')},title:'拒绝 iframe 的页面',tags:['原生预览'],x:0,y:0,width:760,height:480,color:'neutral'}]});
  })()`);
  const [, productGuest] = await productAttached;
  if(productGuest.isLoading() || productGuest.getURL() !== base.site + '/auto-preview') await waitEvent(productGuest,'did-finish-load');
  assert.equal(await productGuest.executeJavaScript('document.title'),'DENY + CSP page rendered');
  assert.equal(productGuest.getURL(), base.site + '/auto-preview');
  assert.equal(requests.filter(request => request.path === '/auto-preview').length, 1);
  assert.equal(await owner.webContents.executeJavaScript("document.querySelectorAll('.scv-native-web-frame').length"),1);
  assert.notEqual(productGuest.session,session.defaultSession);
  assert.equal(productGuest.getLastWebPreferences().nodeIntegration,false);
  await productGuest.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  await owner.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const layout = await owner.webContents.executeJavaScript(`(() => {
    const card = document.querySelector('[data-scv-node-id="web"]');
    const head = card.querySelector('.scv-node-header').getBoundingClientRect();
    const frame = card.querySelector('webview.scv-native-web-frame').getBoundingClientRect();
    const body = card.querySelector('.scv-media-preview');
    const bounds = card.getBoundingClientRect();
    return {
      title: card.querySelector('.scv-node-title').innerText,
      labels: [...card.querySelectorAll('.scv-node-kind,.scv-node-tag')].map(label => label.innerText),
      visibleControls: [...body.querySelectorAll('button,a,[role=status]')].filter(el => el.getClientRects().length).length,
      bodyText: body.innerText.trim(),
      gaps: [frame.top - head.bottom, frame.left - bounds.left, bounds.right - frame.right, bounds.bottom - frame.bottom],
      width: frame.width, height: frame.height,
    };
  })()`);
  assert.equal(layout.title, '拒绝 iframe 的页面');
  assert.deepEqual(layout.labels, ['#网页', '#原生预览']);
  assert.equal(layout.visibleControls, 0);
  assert.equal(layout.bodyText, '');
  assert.ok(layout.width > 0 && layout.height > 0 && layout.gaps.every(gap => Math.abs(gap) <= 2), JSON.stringify(layout));
  report.autoPreviewLayout = layout;
  report.passed.push('Opening the Canvas automatically loads the site once, with the title and tags above a full-size guest and no preview controls, status or URL');
  await fs.writeFile(path.join(root,'native-card-guest.png'),await captureFrame(productGuest));
  await fs.writeFile(path.join(root,'native-card-integration.png'),await captureFrame(owner.webContents));
  const productId = productGuest.id;
  const productDestroyed=waitEvent(productGuest,'destroyed');
  await owner.webContents.executeJavaScript('__productView.dispose()');
  await productDestroyed;
  assert.equal(webContents.fromId(productId),undefined);
  report.passed.push('The real Canvas renderer calls @electron/remote and the packaged main helper to display the blocked-frame site and dispose its guest');
  report.realRendererBridge={module:process.env.PAGESCAPE_REMOTE_MODULE,helper:path.join(root,'data','plugins','PageScape','native-web-session.cjs'),view:'real bundled src/canvas/view.ts'};
  report.guest = guestState; report.partition = policy.partition; report.requests = requests;
  report.networkSimulation = 'Only test Node DNS lookup results for the fixture hostnames are stubbed; Chromium maps those names to the loopback test server. Production helper code is unchanged.';
  await finish(0);
}).catch(async error => { report.errors.push(error.stack || String(error)); await finish(1); });
