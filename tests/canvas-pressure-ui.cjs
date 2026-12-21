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
      export { CanvasController } from './src/canvas/controller';
      export { CanvasDocumentStore } from './src/canvas/document-store';
      export { canvasDocumentContent, canvasDocumentMarkdown } from './src/canvas/document-format';
      export { createScene } from './src/canvas/model';
      export { inkStrokes } from './src/canvas/ink';
      export { canvasPng } from './src/canvas/view-export';
    ` },
    bundle: true, write: false, platform: 'browser', format: 'iife', target: 'es2022',
    globalName: 'InkTest', external: ['siyuan', '@electron/remote'],
  });
  const executablePath = process.env.SIYUAN_TEST_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'msedge' }) });
  const passed = [], errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 810 }, hasTouch: true });
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      if (route.request().url() === 'https://workspace.test/') return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><style>body{margin:0} main{height:100vh}</style><main class="scv-inline"></main>',
      });
      errors.push('Unexpected request: ' + route.request().url());
      return route.abort();
    });
    const button = name => page.getByRole('button', { name, exact: true });
    const pressure = button('压感');
    const meter = page.locator('.scv-ink-pressure-value');
    const paths = page.locator('.scv-ink-layer path');
    const open = async () => {
      await page.addStyleTag({ path: path.join(root, 'src/canvas/styles.css') });
      await page.evaluate(() => {
        window.require = name => {
          if (name === 'siyuan') return { getFrontend: () => 'browser-desktop' };
          throw Error('Unexpected module: ' + name);
        };
      });
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      await page.evaluate(async () => {
        // Persist only the serialized custom block across reloads in this isolated browser context.
        const rootID = '20261017000000-aaaaaaa', block = '20261017000000-bbbbbbb', box = '20261017000000-ccccccc';
        const rootTitle = '压感笔迹练习', plugin = 'PageScape';
        if (!localStorage.getItem(block)) {
          const scene = { ...InkTest.createScene(rootTitle), id: rootID };
          localStorage.setItem(block, InkTest.canvasDocumentMarkdown(plugin, InkTest.canvasDocumentContent(scene)));
        }
        const request = async (route, body) => {
          if (route === '/api/block/getBlockInfo' && body.id === rootID) return { rootID, rootTitle, box, path: '/' + rootID + '.sy' };
          if (route === '/api/block/getChildBlocks' && body.id === rootID) return [{ id: block, type: 'custom' }];
          if (route === '/api/block/getBlockKramdown' && body.id === block) return { kramdown: localStorage.getItem(block) };
          if (route === '/api/attr/getBlockAttrs' && body.id === block) return { 'custom-scc-canvas': '1' };
          if (route === '/api/block/updateBlock' && body.id === block && body.dataType === 'markdown') {
            localStorage.setItem(block, body.data);
            return [];
          }
          throw Error('Unexpected document API call: ' + route);
        };
        const store = new InkTest.CanvasDocumentStore(plugin, request, async () => []);
        window.readScene = () => store.load(rootID);
        const noop = () => {};
        const host = { inline: true, onTitle: noop, onBoard: noop, openDocument: noop };
        window.controller = new InkTest.CanvasController(document.querySelector('main'), rootID, host, {}, {}, store);
        await controller.ready;
        const status = document.querySelector('.scv-status').textContent;
        if (status !== '已保存') throw Error(status);
      });
      await button('手写').click();
      await page.getByLabel('笔迹粗细').fill('20');
      return page.locator('.scv-stage').boundingBox();
    };
    const saved = async () => {
      await page.waitForFunction(() => document.querySelector('.scv-status').textContent === '已保存' && !sessionStorage.length);
      return page.evaluate(async () => InkTest.inkStrokes(await readScene()));
    };

    await page.goto('https://workspace.test/');
    let stage = await open();
    const session = await page.context().newCDPSession(page);
    const pen = (type, [x, y, force]) => session.send('Input.dispatchMouseEvent', {
      type, x: stage.x + x, y: stage.y + y, pointerType: 'pen', button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1, force: type === 'mouseReleased' ? 0 : force,
    });
    const draw = async (samples, beforeRelease) => {
      await pen('mousePressed', samples[0]);
      for (const sample of samples.slice(1)) await pen('mouseMoved', sample);
      if (beforeRelease) await beforeRelease();
      await pen('mouseReleased', samples.at(-1));
    };
    assert.equal(await pressure.getAttribute('aria-pressed'), 'true');
    const forces = [0.1, 0.1, 0.1, 0.1, 0.2, 0.3, 0.4, 0.5, 0.65, 0.83, 0.95, 0.95, 0.95, 0.95, 0.95];
    const ramp = forces.map((force, i) => [180 + i * 60, 120, force]);
    await draw(ramp, async () => assert.match(await meter.textContent(), /95%/));
    const [first] = await saved();
    assert.equal(first.pressure.length * 2, first.points.length);
    assert.deepEqual(first.points, ramp.flatMap(([x, y]) => [x, y]));
    first.pressure.forEach((byte, i) => {
      assert.ok(Number.isInteger(byte) && Math.abs(byte - forces[i] * 255) <= 1, 'pressure should follow each pen sample');
    });
    assert.equal(await paths.count(), 1);
    assert.ok(await paths.evaluate(path => getComputedStyle(path).fill !== 'none' && path.isPointInFill(new DOMPoint(600, 120))));
    const geometry = await paths.getAttribute('d');
    passed.push('pen force is visible while drawing, saved as one byte per point and rendered as one filled SVG path');

    // Measure the actual raster at two interior columns well inside the pressure plateaus.
    const thickness = await page.evaluate(async () => {
      const scene = await readScene();
      const blob = await InkTest.canvasPng(scene, document.querySelector('.scv-world'), new AbortController().signal);
      const image = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0); image.close();
      const measure = ratio => {
        const { data } = ctx.getImageData(Math.round(canvas.width * ratio), 0, 1, canvas.height);
        let count = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i + 2] - data[i] > 90) count++;
        return count;
      };
      return { light: measure(0.18), heavy: measure(0.82) };
    });
    assert.ok(thickness.light > 0 && thickness.heavy > 1.5 * thickness.light, JSON.stringify(thickness));
    passed.push('exported PNG visibly thickens from light to heavy pressure');

    await draw([[180, 230, 0.5], [600, 230, 0.5], [1020, 230, 0.5]]);
    assert.equal(await meter.textContent(), '定宽');
    await page.mouse.move(stage.x + 180, stage.y + 300);
    await page.mouse.down();
    await page.mouse.move(stage.x + 1020, stage.y + 300);
    assert.equal(await meter.textContent(), '鼠标');
    await page.mouse.up();
    const touch = (type, x, force) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints: x ? [{ x: stage.x + x, y: stage.y + 370, force }] : [],
    });
    await touch('touchStart', 180, 0.22);
    await touch('touchMove', 1020, 0.87);
    assert.equal(await meter.textContent(), '触摸');
    await touch('touchEnd');
    await pressure.click();
    assert.equal(await pressure.getAttribute('aria-pressed'), 'false');
    await draw([[180, 440, 0.1], [600, 440, 0.8], [1020, 440, 0.95]]);
    assert.equal(await meter.textContent(), '关');
    const mixed = await saved();
    assert.equal(mixed.length, 5);
    assert.deepEqual(mixed[0], first);
    for (const stroke of mixed.slice(1)) assert.equal(stroke.pressure, undefined);
    passed.push('constant 0.5 pens, mice, fingers and disabled pressure all produce ordinary strokes');

    await page.evaluate(() => controller.dispose());
    await page.reload();
    stage = await open();
    assert.equal(await pressure.getAttribute('aria-pressed'), 'false');
    assert.deepEqual(await saved(), mixed);
    assert.equal(await paths.count(), 5);
    assert.equal(await paths.first().getAttribute('d'), geometry);
    await pressure.click();
    assert.equal(await pressure.getAttribute('aria-pressed'), 'true');
    passed.push('a full reload restores the disabled preference and the original variable-width geometry');

    await draw([[180, 500, 0.5], [440, 500, 0.5], [660, 500, 0.8], [1020, 500, 0.2]]);
    await draw([[180, 550, 0.4], [600, 550, 0.4], [1020, 550, 0.4]]);
    const all = await saved();
    assert.deepEqual(all[5].pressure, [128, 128, 204, 51]);
    assert.deepEqual(all[6].pressure, [102, 102, 102]);
    passed.push('pressure can begin mid-stroke or stay constant at a genuine pen value');

    await button('橡皮').click();
    await page.mouse.click(stage.x + 820, stage.y + 120);
    assert.deepEqual(await saved(), all.slice(1));
    await button('撤销').click();
    assert.deepEqual(await saved(), all);
    assert.equal(await paths.first().getAttribute('d'), geometry);
    // Sweep away the control strokes while retaining the pressure ramp.
    await page.mouse.move(stage.x + 600, stage.y + 200);
    await page.mouse.down();
    await page.mouse.move(stage.x + 600, stage.y + 570);
    await page.mouse.up();
    assert.deepEqual(await saved(), [first]);
    passed.push('erasing and undo preserve per-stroke pressure when indexes change');

    const curve = (steps, point) => Array.from({ length: steps + 1 }, (_, i) => point(i / steps));
    await button('绿色笔迹').click();
    await draw(curve(64, t => [180 + 840 * t, 235 + 30 * Math.sin(4 * Math.PI * t), 0.06 + 0.91 * Math.sin(2 * Math.PI * t) ** 2]));
    await button('紫色笔迹').click();
    await draw(curve(120, t => {
      const angle = 10 * Math.PI * t;
      return [180 + 840 * t + 43 * Math.sin(angle), 365 + 43 * Math.cos(angle), 0.52 - 0.46 * Math.sin(angle)];
    }));
    await button('橙色笔迹').click();
    await draw(curve(60, t => [180 + 840 * t, 500 + 20 * Math.sin(3 * Math.PI * t), 0.05 + 0.78 * t]), async () => {
      assert.match(await meter.textContent(), /83%/);
    });
    const finished = await saved();
    assert.equal(finished.length, 4);
    assert.ok(finished.every(stroke => stroke.pressure?.length === stroke.points.length / 2));
    await fs.mkdir(qa, { recursive: true });
    await page.screenshot({ path: path.join(qa, 'canvas-pressure.png') });
    await page.evaluate(() => controller.dispose());
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(qa, 'canvas-pressure-result.json'), JSON.stringify({ passed, thickness, errors }, null, 2));
    console.log(`Canvas pressure: ${passed.length} passed, PNG widths ${thickness.light} / ${thickness.heavy} px`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
