const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const qa = path.join(root, '.qa');

(async () => {
  const bundle = await build({
    stdin: { resolveDir: root, loader: 'ts', contents: `
      export { createCanvasView } from './src/canvas/view';
      export { exportJsonCanvas, importJsonCanvas } from './src/canvas/json-canvas';
      export { canvasPng } from './src/canvas/view-export';
      export { createCanvasThumbnail } from './src/canvas/thumbnail';
    ` },
    bundle: true, write: false, platform: 'browser', format: 'iife',
    globalName: 'InkTest', external: ['@electron/remote'], target: 'es2022',
  });
  const executablePath = process.env.SIYUAN_TEST_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'msedge' }) });
  const passed = [], errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 810 }, hasTouch: true });
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      if (route.request().url() === 'https://workspace.test/') return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><style>body{margin:0} #board{height:100vh}</style><div id="board" class="scv-inline"></div>',
      });
      errors.push('Unexpected request: ' + route.request().url());
      return route.abort();
    });
    await page.goto('https://workspace.test/');
    await page.addStyleTag({ path: path.join(root, 'src/canvas/styles.css') });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(() => {
      const noop = () => {};
      window.changes = 0;
      window.editor = InkTest.createCanvasView({
        element: document.getElementById('board'), inline: true,
        onChange(next) { window.scene = next; window.changes++; },
        onOpenDocument: noop, onAddDocument: noop, onImportChildren: noop, onChooseBoard: noop, onNewBoard: noop,
        onRenameBoard: noop, onSave: noop, onReload: noop, onSaveCopy: noop, onRefresh: noop, onDrop: noop, renderPreview: () => noop,
      });
      window.scene = { version: 1, id: 'ink-test', title: '山景速写', revision: null, updatedAt: Date.now(),
        viewport: { x: 240, y: 40, zoom: 2 }, nodes: [], edges: [], jsonCanvas: { otherExtension: { keep: true } } };
      editor.setScene(scene);
      editor.setStatus('');
    });

    const button = name => page.getByRole('button', { name, exact: true });
    const ink = () => page.evaluate(() => scene.jsonCanvas?.pagescapeInk?.strokes || []);
    const stage = page.locator('.scv-stage');
    const paths = stage.locator('.scv-world .scv-ink-layer path');
    const mode = button('手写');
    assert.equal(await mode.getAttribute('aria-pressed'), 'false');
    await mode.click();
    assert.equal(await mode.getAttribute('aria-pressed'), 'true');
    assert.equal(await button('画笔').getAttribute('aria-pressed'), 'true');
    await stage.locator('.scv-ink-surface').waitFor();
    const color = page.getByLabel('笔迹颜色', { exact: true });
    const width = page.getByLabel('笔迹粗细', { exact: true });
    await color.fill('#2864bc');
    await width.fill('5');
    // Coordinates relative to the stage, which moves as the toolbar expands.
    const { x, y } = await stage.boundingBox();
    await page.mouse.move(x + 160, y + 460);
    await page.mouse.down();
    for (const [dx, dy] of [[300, 295], [385, 360], [540, 180], [764, 460]]) {
      await page.mouse.move(x + dx, y + dy, { steps: 8 });
    }
    assert.equal(await page.evaluate(() => changes), 0, 'the draft should not trigger a save on every move');
    await page.mouse.up();
    const [ridge] = await ink();
    assert.equal(ridge.color.toLowerCase(), '#2864bc');
    assert.equal(ridge.width, 5);
    assert.deepEqual(ridge.points.slice(0, 2), [-40, 210]);
    assert.deepEqual(ridge.points.slice(-2), [262, 210]);
    assert.equal(await paths.count(), 1);
    assert.equal(await page.locator('.scv-empty').isVisible(), false);
    passed.push('mouse input stores the chosen color, width and world coordinates at a nonzero offset and 200% zoom');

    // Native Chromium input exercises pointer capture and touch cancellation.
    const session = await page.context().newCDPSession(page);
    const pen = (type, dx, dy) => session.send('Input.dispatchMouseEvent', {
      type, pointerType: 'pen', x: x + dx, y: y + dy, button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1, force: type === 'mouseReleased' ? 0 : 0.6,
    });
    await width.fill('3');
    await pen('mousePressed', 480, 250);
    for (const [dx, dy] of [[518, 240], [545, 264], [564, 242]]) await pen('mouseMoved', dx, dy);
    await pen('mouseReleased', 599, 254);
    const touch = (type, dx, dy) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints: dx == null ? [] : [{ x: x + dx, y: y + dy }],
    });
    await color.fill('#ed8020');
    await touch('touchStart', 697, 179);
    await touch('touchMove', 740, 179);
    await touch('touchCancel');
    assert.equal(await paths.count(), 2, 'canceled touches must discard their preview');
    await touch('touchStart', 746, 176);
    for (let i = 1; i <= 30; i++) {
      const angle = i * 2 * Math.PI / 30;
      await touch('touchMove', 700 + 46 * Math.cos(angle), 176 + 46 * Math.sin(angle));
    }
    await touch('touchEnd');
    const drawing = await ink();
    assert.equal(drawing.length, 3);
    assert.equal(drawing[1].width, 3);
    assert.equal(drawing[2].color.toLowerCase(), '#ed8020');
    assert.equal(await page.evaluate(() => changes), 3);
    assert.equal(await paths.count(), 3);
    await stage.locator('.scv-minimap-ink path').nth(2).waitFor({ state: 'attached' });
    assert.equal(await page.evaluate(() => InkTest.createCanvasThumbnail(document, scene).querySelectorAll('path').length), 3);
    passed.push('pen and finger gestures each commit once, canceled touches do not, and minimap and thumbnail include ink');

    await button('橡皮').click();
    await page.mouse.click(x + 230, y + 378);
    assert.deepEqual(await ink(), drawing.slice(1));
    assert.equal(await paths.count(), 2);
    await button('撤销').click();
    assert.deepEqual(await ink(), drawing);
    await button('重做').click();
    assert.deepEqual(await ink(), drawing.slice(1));
    await page.keyboard.press('Control+z');
    assert.equal(await paths.count(), 3);
    await page.keyboard.press('Escape');
    assert.equal(await mode.getAttribute('aria-pressed'), 'false');
    passed.push('eraser removes only the hit stroke and history restores it in its original order');

    const original = await page.evaluate(() => scene.jsonCanvas);
    assert.equal(original.pagescapeInk.version, 1);
    assert.equal(original.otherExtension.keep, true);
    const reloaded = await page.evaluate(() => {
      const json = JSON.stringify(InkTest.exportJsonCanvas(scene));
      window.scene = InkTest.importJsonCanvas(json).scene;
      editor.setScene(scene);
      return scene.jsonCanvas;
    });
    assert.deepEqual(reloaded, original);
    assert.equal(await paths.count(), 3);
    await mode.click();
    await button('绿色笔迹').click();
    await page.touchscreen.tap(x + 860, y + 300);
    const dot = (await ink()).at(-1);
    assert.deepEqual(dot.points, [310, 130]);
    assert.ok(await paths.last().evaluate((path, point) => path.isPointInStroke(new DOMPoint(...point)), dot.points),
      'a single tap must paint a dot in the interactive SVG');
    // Inspect pixels so a valid but blank PNG cannot pass.
    const png = await page.evaluate(async () => {
      const blob = await InkTest.canvasPng(scene, document.querySelector('.scv-world'), new AbortController().signal);
      const image = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0); image.close();
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let blue = 0, orange = 0, green = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 2] - data[i] > 100) blue++;
        if (data[i] - data[i + 2] > 150) orange++;
        if (data[i + 1] - data[i] > 90 && data[i + 1] > data[i + 2]) green++;
      }
      return { type: blob.type, blue, orange, green };
    });
    assert.equal(png.type, 'image/png');
    assert.ok(png.blue > 100 && png.orange > 100 && png.green > 0, JSON.stringify(png));
    await button('撤销').click();
    await button('完成').click();
    assert.deepEqual(await ink(), drawing);
    passed.push('ink-only JSON Canvas round-trip preserves unrelated metadata and PNG renders strokes and single taps');

    const before = await paths.first().boundingBox();
    await stage.hover({ position: { x: 270, y: 130 } });
    await page.mouse.down();
    await stage.hover({ position: { x: 210, y: 165 } });
    await page.mouse.up();
    const after = await paths.first().boundingBox();
    assert.ok(Math.abs(after.x - before.x + 60) < 1 && Math.abs(after.y - before.y - 35) < 1);
    await button('−').click();
    assert.ok((await paths.first().boundingBox()).width < after.width);
    assert.deepEqual(await ink(), drawing);
    passed.push('outside drawing mode, dragging pans and zooming scales the drawing without changing its stored points');

    await page.evaluate(() => {
      scene.nodes.push({ id: 'note', kind: 'text', text: '山顶的积雪映着朝阳。', x: 295, y: 80, width: 170, height: 120, color: 'yellow' });
      editor.setScene(scene);
    });
    await mode.click();
    await button('橙色笔迹').click();
    const note = page.locator('[data-scv-node-id="note"]');
    const box = await note.boundingBox();
    await page.mouse.move(box.x + 128, box.y + 32);
    await page.mouse.down();
    await page.mouse.move(box.x + 146, box.y + 52, { steps: 6 });
    await page.mouse.move(box.x + 178, box.y + 16, { steps: 6 });
    await page.mouse.up();
    assert.equal(await paths.count(), 4);
    assert.deepEqual(await note.boundingBox(), box, 'drawing over a card header must not drag the card');
    await fs.mkdir(qa, { recursive: true });
    await page.screenshot({ path: path.join(qa, 'canvas-ink.png') });
    await button('完成').click();
    assert.equal(await mode.getAttribute('aria-pressed'), 'false');
    passed.push('ink captures gestures above cards and Done exits drawing mode');

    await mode.click();
    await page.mouse.move(x + 120, y + 150);
    await page.mouse.down();
    await page.mouse.move(x + 250, y + 210);
    await page.evaluate(() => editor.setScene({ ...scene, nodes: [], settings: { readOnly: true } }));
    await page.mouse.up();
    assert.ok(await mode.isDisabled());
    assert.equal(await mode.getAttribute('aria-pressed'), 'false');
    assert.equal(await paths.count(), 4);
    await button('适应全部').click();
    const left = await paths.first().boundingBox(), right = await paths.last().boundingBox();
    assert.ok(Math.abs((left.x + right.x + right.width) / 2 - page.viewportSize().width / 2) < 2);
    assert.equal((await ink()).length, 4);
    await page.evaluate(() => editor.dispose());
    assert.equal(await stage.count(), 0);
    assert.deepEqual(errors, []);
    passed.push('locking during a stroke cancels the draft and Fit All centers the remaining ink without cards');
    await fs.writeFile(path.join(qa, 'canvas-ink-result.json'), JSON.stringify({ passed, errors }, null, 2));
    console.log(`Canvas ink component: ${passed.length} passed`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
