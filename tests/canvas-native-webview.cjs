const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { build } = require('esbuild');

const root = path.resolve(__dirname, '..');
const runtime = path.join(root, '.qa', 'runtime-webview');
const installed = process.env.SIYUAN_TEST_INSTALL || (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'SiYuan'));
if (!installed) throw new Error('Set SIYUAN_TEST_INSTALL to the local SiYuan installation directory');
const files = ['SiYuan.exe', 'chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll', 'dxcompiler.dll', 'dxil.dll', 'ffmpeg.dll', 'icudtl.dat', 'resources.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'vk_swiftshader_icd.json', 'vk_swiftshader.dll', 'vulkan-1.dll', 'LICENSE.electron.txt', 'LICENSES.chromium.html'];

(async () => {
  await fs.mkdir(path.join(runtime, 'resources', 'app'), { recursive: true });
  await fs.mkdir(path.join(runtime, 'locales'), { recursive: true });
  for (const name of [...files, 'locales/en-US.pak']) {
    const source = path.join(installed, name), destination = path.join(runtime, name);
    const sourceInfo = await fs.stat(source);
    const existing = await fs.stat(destination).catch(() => undefined);
    if (!existing || existing.size !== sourceInfo.size) await fs.copyFile(source, destination);
  }
  const appRoot = path.join(runtime, 'resources', 'app');
  await fs.writeFile(path.join(appRoot, 'package.json'), JSON.stringify({ name: 'pagescape-native-webview-fixture', version: '1.0.0', main: 'main.cjs' }));
  await fs.copyFile(path.join(__dirname, 'fixtures', 'native-webview-main.cjs'), path.join(appRoot, 'main.cjs'));
  const proofOnly = process.argv.includes('--proof-only');
  const helper = path.join(root, 'dist', 'native-web-session.cjs');
  if (!proofOnly) {
    const pluginDirectory = path.join(runtime, 'data', 'plugins', 'PageScape');
    await fs.mkdir(pluginDirectory, {recursive:true});
    await fs.copyFile(helper, path.join(pluginDirectory, 'native-web-session.cjs'));
    const view = await build({entryPoints:[path.join(root,'src/canvas/view.ts')],bundle:true,format:'iife',globalName:'PageScapeNativeFixture',platform:'browser',target:'es2022',external:['@electron/remote'],write:false});
    await fs.writeFile(path.join(appRoot,'canvas-view.iife.js'),view.outputFiles[0].contents);
    await fs.copyFile(path.join(root,'src/canvas/styles.css'),path.join(appRoot,'canvas.css'));
  }
  const resultFile = path.join(runtime, proofOnly ? 'proof.json' : 'results.json');
  await fs.rm(resultFile, { force: true });
  const child = spawn(path.join(runtime, 'SiYuan.exe'), ['--user-data-dir=' + path.join(runtime, 'profile'), ...(proofOnly ? ['--pagescape-proof-only'] : [])], {
    cwd: runtime, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PAGESCAPE_TEST_ROOT: runtime, PAGESCAPE_NATIVE_HELPER: helper, PAGESCAPE_REMOTE_MODULE: path.join(installed,'resources','app','node_modules','@electron','remote') },
  });
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk; }); child.stderr.on('data', chunk => { logs += chunk; });
  const timer = setTimeout(() => child.kill(), 80000);
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  clearTimeout(timer);
  await fs.writeFile(path.join(runtime, proofOnly ? 'proof-runtime.log' : 'test-runtime.log'), logs);
  let report;
  try { report = JSON.parse(await fs.readFile(resultFile, 'utf8')); }
  catch (error) { console.error(logs.slice(-5000)); throw error; }
  assert.equal(path.resolve(report.appPath).toLowerCase(), path.resolve(appRoot).toLowerCase());
  assert.equal(path.resolve(report.resourcesPath).toLowerCase(), path.resolve(runtime, 'resources').toLowerCase());
  assert.ok(path.resolve(report.userData).toLowerCase().startsWith(path.resolve(runtime).toLowerCase() + path.sep));
  console.log(JSON.stringify(report));
  assert.equal(code, 0, `Native fixture failed. See ${resultFile}`);
  assert.equal(report.errors.length, 0);
  if (!proofOnly) assert.ok(report.autoPreviewLayout, 'Missing the automatic webpage preview check');
})().catch(error => { console.error(error); process.exitCode = 1; });
