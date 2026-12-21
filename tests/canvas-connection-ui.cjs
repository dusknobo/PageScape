const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');

// Use real pointer capture and hit testing. No running SiYuan instance or notes are needed.
async function exercise(page, bundle, inline) {
  page.setDefaultTimeout(4000);
  await page.route('**/*', route => route.abort());
  const host = `<div id="board" class="${inline ? 'scv-inline-body' : ''}" style="height:760px"></div>`;
  await page.setContent('<!doctype html>' + (inline ? `
    <div class="protyle"><main class="protyle-content">
      <div class="protyle-wysiwyg" contenteditable="true"><div data-type="NodeCustomBlock">
        <section class="scv-inline scv-doc-card" contenteditable="false">${host}</section>
      </div></div>
    </main></div>` : host));
  const resources = process.env.SIYUAN_TEST_RESOURCES;
  if (resources) {
    const desktop = path.join(resources, 'stage/build/desktop');
    const html = await fs.readFile(path.join(desktop, 'index.html'), 'utf8');
    for (const [, file] of html.matchAll(/\/stage\/build\/desktop\/(base\.[\da-f]+\.css)/g)) {
      await page.addStyleTag({ path: path.join(desktop, file) });
    }
    await page.addStyleTag({ path: path.join(resources, 'appearance/themes/daylight/theme.css') });
  }
  await page.addStyleTag({ path: path.join(root, 'src/styles.css') });
  await page.addStyleTag({ path: path.join(root, 'src/canvas/styles.css') });
  await page.addScriptTag({ content: bundle });
  await page.evaluate(inline => {
    const noop = () => {};
    const frame = document.querySelector('.scv-inline');
    if (frame) {
      for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'keydown']) {
        frame.addEventListener(type, event => event.stopPropagation());
      }
    }
    window.boardView = Cards.createCanvasView({
      element: document.getElementById('board'), inline, onChange: scene => { window.saved = scene; },
      onOpenDocument: noop, onAddDocument: noop, onImportChildren: noop, onChooseBoard: noop,
      onNewBoard: noop, onRenameBoard: noop, onSave: noop, onReload: noop, onSaveCopy: noop,
      onRefresh: noop, onDrop: noop, renderPreview: (preview, target) => {
        target.innerHTML = preview.dom;
        return noop;
      },
    });
    let sequence = 0;
    window.resetBoard = zoom => {
      const nodes = [
        { id: 'a', kind: 'text', text: 'Note' },
        { id: 'b', kind: 'doc', docId: 'doc', title: 'Document' },
        { id: 'c', kind: 'file', mediaType: 'pdf', name: 'File.pdf', file: 'assets/test.pdf', unresolved: true },
      ].map((item, index) => ({ ...item, color: 'neutral', x: index * 410, y: 0, width: 280, height: 260 }));
      window.saved = { version: 1, id: 'board-' + ++sequence, title: 'Connections', revision: null,
        updatedAt: Date.now(), viewport: { x: 50, y: 45, zoom }, nodes, edges: [] };
      boardView.setScene(saved);
      boardView.setPreview('doc', { preview: { dom: '<p class="scc-preview-body" style="height:120px">Document body</p>' } });
      // Reproduce a reader hit target without loading a PDF or invoking the kernel.
      document.querySelector('.scv-media-preview').innerHTML = `
        <div class="scv-pdf-holder"><div class="scv-pdf-preview" tabindex="0">
          <canvas class="scv-pdf-page" width="250" height="130"></canvas>
        </div></div>`;
    };
  }, inline);

  const reset = (zoom = 1) => page.evaluate(zoom => resetBoard(zoom), zoom);
  const saved = () => page.evaluate(() => window.saved);
  const button = name => page.getByRole('button', { name, exact: true });
  const card = id => page.locator(`[data-scv-node-id="${id}"]`);
  const port = (id, side) => card(id).locator(`.scv-node-port[data-side="${side}"]`);
  const source = port('a', 'right');
  const center = async locator => {
    const box = await locator.boundingBox();
    assert.ok(box, 'Missing ' + locator);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const nearLeft = async id => {
    const box = await card(id).boundingBox();
    return { x: box.x - 8, y: box.y + box.height / 2 + 16 };
  };
  async function drag(start, end, target, side) {
    const point = await center(start);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 8 });
    // A horizontal SVG path has height zero even while it is painted.
    assert.ok(await page.locator('.scv-pending-edge').evaluate(el =>
      getComputedStyle(el).display !== 'none' && el.getTotalLength() > 0), 'Missing connection preview');
    if (target) {
      assert.equal(await page.locator('.scv-connection-target').getAttribute('data-scv-node-id'), target);
      const highlighted = card(target).locator('.scv-port-target');
      assert.equal(await highlighted.evaluate(el => getComputedStyle(el).opacity), '1');
      if (side) assert.equal(await highlighted.getAttribute('data-side'), side);
    }
    await page.mouse.up();
    assert.equal(await page.locator('.scv-linking,.scv-connection-target,.scv-port-target').count(), 0);
    assert.equal(await page.locator('.scv-pending-edge').evaluate(el => getComputedStyle(el).display), 'none');
  }
  async function checkConnection(to, side) {
    const { nodes, edges } = await saved();
    assert.deepEqual(nodes.map(n => n.id), ['a', 'b', 'c'], 'Unexpected note on drop');
    assert.deepEqual(edges.map(e => [e.from, e.to]), [['a', to]]);
    if (side) assert.equal(edges[0].toSide, side);
    assert.equal(await page.locator('.scv-edge-path').count(), 1);
    return edges[0];
  }

  await reset();
  const stage = await page.locator('.scv-stage').boundingBox();
  const blank = { x: stage.x + 440, y: stage.y + 430 };
  await drag(source, await center(port('b', 'left')), 'b', 'left');
  const original = await checkConnection('b', 'left');
  assert.equal(original.fromSide, 'right');
  await button('撤销').click();
  assert.equal((await saved()).edges.length, 0);
  await button('重做').click();
  assert.deepEqual(await checkConnection('b'), original);

  // Select the actual path, then drag the endpoint. Reconnecting must preserve edge identity.
  const middle = await center(page.locator('.scv-edge-path'));
  await page.mouse.click(middle.x, middle.y);
  const handle = page.locator('.scv-edge-handle[data-edge-end="to"]');
  await drag(handle, blank);
  assert.deepEqual(await checkConnection('b'), original);
  await drag(handle, await nearLeft('c'), 'c', 'left');
  assert.equal((await checkConnection('c', 'left')).id, original.id);
  await button('撤销').click();
  assert.deepEqual(await checkConnection('b'), original);

  await reset();
  await drag(source, await center(card('b').locator('.scc-preview-body')), 'b');
  await checkConnection('b');
  await drag(source, await center(port('b', 'bottom')));
  await checkConnection('b'); // Duplicate direction.
  await drag(source, await center(port('a', 'bottom')));
  await checkConnection('b'); // Self-loop.

  await reset(0.4);
  await drag(source, await nearLeft('b'), 'b', 'left');
  await checkConnection('b', 'left');

  // Each port extends outside its card. The later node can cover the earlier
  // one's port even though the two cards themselves do not overlap.
  for (const gap of [1, 4]) {
    await reset();
    await page.evaluate(gap => {
      saved.nodes[1].x = saved.nodes[0].width + gap;
      boardView.setScene(saved);
    }, gap);
    await drag(source, await center(port('b', 'left')), 'b', 'left');
    assert.equal((await checkConnection('b', 'left')).fromSide, 'right');
  }

  // The interior of an expanded group has pointer-events:none.
  await reset();
  await page.evaluate(() => {
    const { x, y, width, height } = saved.nodes[1];
    saved.nodes[1] = { id: 'b', kind: 'group', title: 'Group', color: 'neutral', x, y, width, height };
    boardView.setScene(saved);
  });
  await drag(source, await center(card('b')), 'b');
  await checkConnection('b');

  await reset();
  await button('连线').click();
  await drag(source, await center(card('c').locator('canvas.scv-pdf-page')), 'c');
  await checkConnection('c');
  await button('撤销').click();
  await source.click();
  await card('b').locator('.scv-node-header').click();
  await checkConnection('b');
  await button('连线').click();

  await reset();
  await drag(source, await center(button('连线')));
  assert.equal((await saved()).nodes.length, 3);
  assert.equal((await saved()).edges.length, 0);
  await drag(source, blank);
  const created = await saved();
  assert.equal(created.nodes.length, 4);
  assert.equal(created.nodes[3].kind, 'text');
  assert.deepEqual(created.edges.map(e => [e.from, e.to]), [['a', created.nodes[3].id]]);
  await button('撤销').click();
  assert.equal((await saved()).nodes.length, 3);
  assert.equal((await saved()).edges.length, 0);

  const start = await center(source), end = await nearLeft('b');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await page.locator('.scv-linking,.scv-connection-target,.scv-port-target,.scv-connection-source').count(), 0);
  assert.equal((await saved()).edges.length, 0);
  console.log('Canvas connection gestures passed in ' + (inline ? 'inline' : 'standalone') + ' mode');
}

(async () => {
  const bundle = await build({
    entryPoints: [path.join(root, 'src/canvas/view.ts')], bundle: true, write: false,
    format: 'iife', globalName: 'Cards', platform: 'browser', external: ['@electron/remote'], target: 'es2022',
  });
  const executablePath = process.env.SIYUAN_TEST_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'msedge' }) });
  const errors = [];
  try {
    for (const inline of [true, false]) {
      const page = await browser.newPage({ viewport: { width: 1360, height: 880 } });
      page.on('pageerror', error => errors.push(error.message));
      await exercise(page, bundle.outputFiles[0].text, inline);
      await page.close();
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
