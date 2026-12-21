const assert = require('node:assert/strict');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');

(async () => {
  const bundle = await build({
    stdin: { resolveDir: root, loader: 'ts', contents: `
      export { CanvasController } from './src/canvas/controller';
      export { CanvasDocumentStore } from './src/canvas/document-store';
      export { canvasDocumentContent, canvasDocumentMarkdown } from './src/canvas/document-format';
      export { createScene } from './src/canvas/model';
    ` },
    bundle: true, write: false, platform: 'browser', format: 'iife', target: 'es2022',
    globalName: 'InkStorage', external: ['siyuan', '@electron/remote'],
  });
  const executablePath = process.env.SIYUAN_TEST_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'msedge' }) });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 810 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      if (route.request().url() === 'https://workspace.test/') return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><style>body{margin:0} main{height:100vh}</style><main id="board"></main><main id="reader"></main>',
      });
      errors.push('Unexpected request: ' + route.request().url());
      return route.abort();
    });
    await page.goto('https://workspace.test/');
    await page.addStyleTag({ path: path.join(root, 'src/canvas/styles.css') });
    await page.evaluate(() => {
      window.require = name => {
        if (name === 'siyuan') return { getFrontend: () => 'browser-desktop' };
        throw Error('Unexpected module: ' + name);
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(() => {
      const rootID = '20261017000000-aaaaaaa', block = '20261017000000-bbbbbbb', box = '20261017000000-ccccccc';
      const rootTitle = '手写存储测试', plugin = 'PageScape';
      const initial = { ...InkStorage.createScene(rootTitle), id: rootID, jsonCanvas: { other: 'keep' } };
      // Only the serialized custom block is shared across controller and store instances.
      let kramdown = InkStorage.canvasDocumentMarkdown(plugin, InkStorage.canvasDocumentContent(initial));
      window.writes = 0;
      const request = async (route, body) => {
        if (route === '/api/query/sql' && body.mode === 'readonly') return [{ id: rootID, content: rootTitle, updated: '20261017000000' }];
        if (route === '/api/block/getBlockInfo' && body.id === rootID) return { rootID, rootTitle, box, path: '/' + rootID + '.sy' };
        if (route === '/api/block/getChildBlocks' && body.id === rootID) return [{ id: block, type: 'custom' }];
        if (route === '/api/block/getBlockKramdown' && body.id === block) return { kramdown };
        if (route === '/api/attr/getBlockAttrs' && body.id === block) return { 'custom-scc-canvas': '1' };
        if (route === '/api/block/updateBlock' && body.id === block && body.dataType === 'markdown') {
          kramdown = body.data;
          window.writes++;
          return [];
        }
        throw Error('Unexpected document API call: ' + route);
      };
      const store = () => new InkStorage.CanvasDocumentStore(plugin, request, async () => [{ id: box }]);
      const noop = () => {};
      window.mount = async (id, inline) => {
        const element = document.getElementById(id);
        element.classList.toggle('scv-inline', inline);
        const host = { inline, onTitle: noop, onBoard: noop, openDocument: noop };
        const controller = new InkStorage.CanvasController(element, rootID, host, {}, {}, store());
        await controller.ready;
        const status = element.querySelector('.scv-status').textContent;
        if (status !== '已保存') throw Error(status);
        return controller;
      };
      window.readSaved = async () => (await store().load(rootID)).jsonCanvas;
    });
    const board = page.locator('#board');
    const button = name => board.getByRole('button', { name, exact: true });
    const paths = board.locator('.scv-ink-layer path');
    const open = inline => page.evaluate(async inline => { window.controller = await mount('board', inline); }, inline);
    const close = async () => {
      await page.evaluate(() => controller.dispose());
      assert.equal(await board.locator('.scv-root').count(), 0);
      assert.equal(await page.evaluate(() => sessionStorage.length), 0, 'reopen must not recover a session draft');
    };
    const saved = async count => {
      await page.waitForFunction(count => writes === count && document.querySelector('#board .scv-status').textContent === '已保存', count);
      return page.evaluate(() => readSaved());
    };

    await open(true);
    await button('手写').click();
    await page.getByLabel('笔迹颜色').fill('#336699');
    await page.getByLabel('笔迹粗细').fill('6');
    const start = await board.locator('.scv-stage').boundingBox();
    await page.mouse.move(start.x + 160, start.y + 140);
    await page.mouse.down();
    await page.mouse.move(start.x + 480, start.y + 300, { steps: 8 });
    await page.mouse.up();
    const original = await saved(1); // Let the inline controller autosave.
    assert.equal(original.pagescapeInk.strokes.length, 1);
    const [stroke] = original.pagescapeInk.strokes;
    assert.equal(stroke.color, '#336699');
    assert.equal(stroke.width, 6);
    assert.deepEqual(stroke.points.slice(0, 2), [160, 140]);
    assert.deepEqual(stroke.points.slice(-2), [480, 300]);
    const geometry = await paths.getAttribute('d');
    await close();

    await open(false);
    assert.equal(await paths.getAttribute('d'), geometry);
    await button('手写').click();
    await button('橡皮').click();
    const next = await board.locator('.scv-stage').boundingBox();
    await page.mouse.click(next.x + 320, next.y + 220);
    await button('保存').click();
    assert.deepEqual(await saved(2), { other: 'keep' });
    // A fresh reader observes the deletion while the standalone editor keeps its undo history.
    await page.evaluate(async () => { window.readerController = await mount('reader', true); });
    assert.equal(await page.locator('#reader .scv-ink-layer path').count(), 0);
    await page.evaluate(() => readerController.dispose());

    await button('撤销').click();
    await page.evaluate(() => controller.flush());
    assert.deepEqual(await saved(3), original);
    await close();
    await open(true);
    assert.equal(await paths.getAttribute('d'), geometry);
    assert.deepEqual(await page.evaluate(() => readSaved()), original);
    await close();
    assert.equal(await page.evaluate(() => writes), 3);
    assert.deepEqual(errors, []);
    console.log('Canvas ink storage: inline autosave, standalone erase, undo and inline reopen passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
