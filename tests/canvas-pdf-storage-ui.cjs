const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const pluginDir = process.argv[2] || path.resolve(__dirname, '../dist');
const read = name => fs.readFileSync(path.join(pluginDir, name), 'utf8');
const resources = process.env.SIYUAN_TEST_RESOURCES || (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'SiYuan', 'resources'));
if (!resources) throw Error('Set SIYUAN_TEST_RESOURCES to the SiYuan resources directory');
const rootID = '20261221010101-aaaaaaa', block = '20261221010102-bbbbbbb', box = '20261221010103-ccccccc';
const rootTitle = 'PDF 阅读进度', file = 'assets/book.pdf';

function threePages() {
  let pdf = '%PDF-1.4\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R 5 0 R] >>',
    ...Array(3).fill('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Resources << >> >>'),
  ];
  const refs = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  return Buffer.from(pdf + 'xref\n0 6\n0000000000 65535 f \n' + refs.join('') +
    `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

// Each simulated device receives only the serialized SiYuan document and its attachment.
const pdf = threePages();
const scene = {
  id: rootID, title: rootTitle, version: 1, revision: null, updatedAt: Date.now(), viewport: { x: 0, y: 0, zoom: 1 }, edges: [],
  nodes: ['a', 'b'].map((id, i) => ({ id, kind: 'file', file, mediaType: 'pdf', width: 360, height: 320, x: 20 + 390 * i, y: 30, color: 'neutral' })),
};
let kramdown = ';;;PageScape/canvas-document\n' + JSON.stringify({ format: 'siyuan-child-cards-canvas', version: 1, scene }) + '\n;;;';
const content = () => kramdown.split('\n')[1];
const progress = () => JSON.parse(content()).scene.nodes.map(node => node.pdfProgress);
const annotations = () => JSON.parse(content()).scene.nodes.map(node => node.pdfAnnotations);
const pageInk = () => JSON.parse(content()).scene.nodes.map(node => node.pdfInk);
const errors = [];
let writes = 0, afterRead;
async function serve(route) {
  const req = route.request(), url = new URL(req.url()), name = url.pathname;
  if (url.origin !== 'https://workspace.test') { errors.push(url.origin); return route.abort(); }
  if (name === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <style>#tab{height:760px}</style><main class="protyle-wysiwyg" contenteditable="true">
    <div data-type="NodeCustomBlock" data-node-id="${block}"><div id="anchor"></div></div></main><div id="tab"></div>` });
  if (name.startsWith('/stage/protyle/js/pdf/') || name === '/stage/protyle/js/webview-compat.js') {
    const resource = path.resolve(resources, name.slice(1));
    assert.ok(resource.startsWith(path.resolve(resources) + path.sep));
    return route.fulfill({ contentType: name.endsWith('.js') || name.endsWith('.mjs') ? 'application/javascript' : 'application/octet-stream', path: resource });
  }
  if (name === '/' + file) {
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(req.headers().range);
    const end = Math.min(Number(last), pdf.length - 1);
    return route.fulfill({ status: 206, contentType: 'application/pdf', headers: { 'Content-Range': `bytes ${first}-${end}/${pdf.length}` }, body: pdf.subarray(+first, end + 1) });
  }
  const body = req.postDataJSON() || {};
  let data;
  if (name === '/api/notebook/lsNotebooks') data = { notebooks: [{ id: box, closed: false }] };
  else if (name === '/api/query/sql' && body.mode === 'readonly') data = [{ id: rootID, content: rootTitle, updated: '20261221010101' }];
  else if (name === '/api/block/getBlockInfo' && body.id === rootID) data = { rootID, rootTitle, box, path: '/' + rootID + '.sy' };
  else if (name === '/api/block/getChildBlocks' && body.id === rootID) data = [{ id: block, type: 'custom' }];
  else if (name === '/api/block/getBlockKramdown' && body.id === block) {
    data = { kramdown };
    afterRead?.(); afterRead = undefined;
  }
  else if (name === '/api/attr/getBlockAttrs' && body.id === block) data = { 'custom-scc-canvas': '1', 'custom-data-assets-scc-0': file };
  else if (name === '/api/block/updateBlock' && body.id === block && body.dataType === 'markdown') {
    kramdown = body.data; writes++; data = [];
    if (!kramdown.includes('custom-data-assets-scc-0="' + file + '"')) errors.push('Missing PDF attachment reference');
  } else { errors.push(name); return route.abort(); }
  return route.fulfill({ json: { code: 0, data } });
}

(async () => {
  const executablePath = process.env.SIYUAN_TEST_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'msedge' }) });
  async function open({ inline = false, readonly = false, legacy = {} } = {}) {
    const page = await browser.newPage({ viewport: { width: 1150, height: 815 } });
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', serve);
    await page.goto('https://workspace.test/');
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    await page.addStyleTag({ content: read('index.css') });
    await page.evaluate(({ rootID, i18n, readonly, legacy, file }) => {
      for (const [id, saved] of Object.entries(legacy)) {
        localStorage.setItem('pagescape-pdf-v1:' + JSON.stringify([rootID, id, '/' + file]), JSON.stringify(saved));
      }
      const noop = () => {};
      window.siyuan = { config: { readonly } };
      window.module = { exports: {} };
      window.require = name => {
        if (name !== 'siyuan') throw Error('Unexpected module ' + name);
        return {
          Plugin: class {
            name = 'PageScape'; app = {}; customBlockRenders = {}; eventBus = { on: noop, off: noop }; i18n = i18n;
            addTab(tab) { this.tab = tab; } addCommand() {} addTopBar() {} addIcons() {}
          },
          getFrontend: () => 'browser-desktop', saveLayout: noop,
          getAllEditor: () => [{ protyle: { block: { rootID }, wysiwyg: { element: document.querySelector('main') } } }],
        };
      };
    }, { rootID, i18n: JSON.parse(read('i18n/zh_CN.json')), readonly, legacy, file });
    await page.addScriptTag({ content: read('index.js') });
    await page.evaluate(({ inline, rootID, content }) => {
      window.plugin = new module.exports(); plugin.onload();
      if (inline) plugin.customBlockRenders['canvas-document'].render({ element: document.querySelector('#anchor'), content });
      else {
        window.tab = { element: document.querySelector('#tab'), tab: { updateTitle() {} }, data: { boardId: rootID } };
        plugin.tab.init.call(tab);
      }
    }, { inline, rootID, content: content() });
    const card = id => page.locator(`[data-scv-node-id="${id}"]`);
    const dialog = page.getByRole('dialog');
    const list = page.locator('.scv-pdf-annotation-list');
    const paths = id => card(id).locator('.scv-pdf-sheet svg.scv-pdf-ink-layer > path');
    return {
      async check(id, { page: number, scale }) {
        const reader = card(id).locator('.scv-pdf-preview');
        await reader.locator(`canvas[data-page="${number}"]`).waitFor();
        assert.equal(await reader.getAttribute('data-zoom'), String(scale));
      },
      refresh() { return page.evaluate(() => plugin.tab.update.call(tab)); },
      async press(id, action, number) {
        await card(id).locator('.scv-pdf-preview').hover();
        await card(id).locator('.scv-pdf-' + action).click();
        if (number) await card(id).locator(`canvas[data-page="${number}"]`).waitFor();
      },
      async addPageNote(id, note) {
        await this.press(id, 'annotate');
        await dialog.locator('textarea').fill(note);
        await dialog.getByRole('button', { name: '保存批注', exact: true }).click();
        await this.saved();
        if (await list.isVisible()) await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
      },
      async locatePageNote(id, note) {
        await this.press(id, 'annotate');
        await list.waitFor();
        assert.ok((await list.textContent()).includes(note), 'Restore the note as plain text');
        const edit = list.getByRole('button', { name: '编辑', exact: true });
        assert.equal(await edit.isVisible() && await edit.isEnabled(), !readonly, 'Respect the current workspace permissions');
        await list.getByRole('button', { name: '定位', exact: true }).click();
      },
      async draw(id, dy) {
        assert.equal(await card(id).locator('.scv-pdf-ink-toggle').getAttribute('aria-pressed'), 'true');
        const reader = await card(id).locator('.scv-pdf-preview').boundingBox();
        const x = reader.x + reader.width / 2, y = reader.y + reader.height / 2;
        await page.mouse.move(x - 50, y);
        await page.mouse.down();
        await page.mouse.move(x + 40, y + dy, { steps: 8 });
        await page.mouse.up();
        await paths(id).waitFor({ state: 'visible' });
        const d = await paths(id).getAttribute('d');
        assert.ok(d);
        return d;
      },
      async checkInk(id, expected) {
        if (expected.length) await paths(id).first().waitFor({ state: 'visible' });
        assert.deepEqual(await paths(id).evaluateAll(items => items.map(p => p.getAttribute('d'))), expected);
        if (readonly) {
          await card(id).locator('.scv-pdf-preview').hover();
          const toggle = card(id).locator('.scv-pdf-ink-toggle');
          assert.ok(!await toggle.isVisible() || await toggle.isDisabled(), 'A read-only reader must not enable handwriting');
        }
      },
      async saved() {
        await page.waitForFunction(() => document.querySelector('.scv-status')?.textContent === '已保存' && !sessionStorage.length);
      },
      async close() {
        await page.evaluate(() => plugin.onunload());
        assert.equal(await page.evaluate(() => sessionStorage.length), 0, 'No draft needed to recover progress');
        await page.close();
      },
    };
  }
  try {
    const start = { page: 1, scale: 1 }, second = { page: 2, scale: 1.25 }, third = { page: 3, scale: 1.5 };
    // A second window saves a more recent position after the initial document
    // read but before the migration's revision check.
    const original = kramdown;
    const remote = JSON.parse(content());
    remote.scene.nodes[0].pdfProgress = third;
    afterRead = () => { kramdown = kramdown.replace(content(), JSON.stringify(remote)); };
    const migrating = await open({ legacy: { a: second } });
    await migrating.check('a', third);
    await migrating.saved();
    await migrating.close();
    assert.equal(writes, 0, 'A concurrent document update takes priority over migration');
    kramdown = original;
    const first = await open({ inline: true, legacy: { a: second } });
    await first.check('a', second); await first.check('b', start);
    await first.saved();
    assert.deepEqual(progress(), [second, undefined], 'Import the legacy record only for its own card');
    const peer = await open();
    await peer.check('a', second); await peer.check('b', start);
    await first.press('a', 'next', 3); await first.press('a', 'zoom-in');
    await first.press('b', 'next', 2); await first.press('b', 'zoom-in');
    await first.saved();
    assert.deepEqual(progress(), [third, second], 'Autosave both cards in the document');
    await first.close();
    const beforeRefresh = writes;
    await peer.refresh();
    await peer.check('a', third); await peer.check('b', second);
    await peer.close();
    assert.equal(writes, beforeRefresh, 'Refreshing an open tab should not write the same data back');

    const next = await open();
    await next.check('a', third); await next.check('b', second);
    await next.press('b', 'prev', 1); await next.press('b', 'fit');
    await next.close(); // Unload before the debounce timer fires.
    assert.deepEqual(progress(), [third, start], 'An explicit return to the first page at fit must survive close');

    const savedWrites = writes;
    const stale = await open({ inline: true, legacy: { a: second, b: third } });
    await stale.check('a', third); await stale.check('b', start);
    await stale.close();
    assert.equal(writes, savedWrites, 'Stale preferences cannot overwrite synchronized card data');

    const locked = await open({ readonly: true });
    await locked.check('a', third);
    await locked.press('a', 'prev', 2); await locked.press('a', 'zoom-out');
    await locked.check('a', second);
    await locked.close();
    assert.equal(writes, savedWrites, 'Read-only readers must not save');
    assert.deepEqual(progress(), [third, start]);

    // The fixture has no text layer content. A page note must still be possible
    // and travel with its own card, even when a second card uses the same PDF.
    const note = '本页批注 <em>只属于第一张卡片</em>';
    const inline = await open({ inline: true });
    await inline.check('a', third);
    await inline.addPageNote('a', note);
    const [marks, other] = annotations();
    assert.equal(marks.length, 1);
    assert.equal(marks[0].note, note);
    assert.equal(marks[0].page, 3);
    assert.equal(marks[0].quote, '');
    assert.deepEqual(marks[0].rects, []);
    assert.equal(other, undefined);
    await inline.press('a', 'prev', 2);
    await inline.saved();
    await inline.close();
    const previous = { page: 2, scale: third.scale };
    assert.deepEqual(progress(), [previous, start]);
    assert.deepEqual(annotations(), [marks, undefined]);

    const beforeLocate = writes;
    const viewer = await open({ readonly: true });
    await viewer.check('a', previous);
    await viewer.locatePageNote('a', note);
    await viewer.check('a', third);
    await viewer.close();
    assert.equal(writes, beforeLocate, 'Locating an annotation in read-only mode must not update the document');
    assert.deepEqual(progress(), [previous, start]);

    const editor = await open();
    await editor.check('a', previous);
    await editor.locatePageNote('a', note);
    await editor.check('a', third);
    await editor.saved();
    await editor.close();
    assert.deepEqual(progress(), [third, start]);
    assert.deepEqual(annotations(), [marks, undefined], 'Jumping to a note changes only reading progress');

    // Exercise the distributed plugin with two cards sharing one attachment.
    // No ink can travel via browser state between these isolated clients.
    const writer = await open({ inline: true });
    await writer.check('a', third); await writer.check('b', start);
    const inkPeer = await open();
    await inkPeer.check('a', third);
    await inkPeer.checkInk('a', []);
    await writer.press('a', 'ink-toggle');
    const onThird = await writer.draw('a', 25);
    await writer.saved();
    const [firstInk, otherInk] = pageInk();
    assert.equal(otherInk, undefined);
    assert.equal(firstInk.length, 1);
    assert.equal(firstInk[0].page, 3);
    assert.ok(firstInk[0].points.length >= 4);
    assert.ok(firstInk[0].points.every(n => Number.isFinite(n) && n >= 0 && n <= 1000));
    assert.deepEqual(progress(), [third, start]);
    // With unchanged page and zoom the existing reader must still repaint.
    const writesBeforeRefresh = writes;
    await inkPeer.refresh();
    await inkPeer.checkInk('a', [onThird]);
    await inkPeer.close();
    assert.equal(writes, writesBeforeRefresh, 'Refreshing PDF ink should not write it back');
    await writer.press('a', 'prev', 2);
    await writer.checkInk('a', []);
    const onSecond = await writer.draw('a', -25);
    assert.notEqual(onSecond, onThird);
    await writer.press('a', 'ink-done');
    await writer.press('b', 'next', 2);
    await writer.checkInk('b', []);
    await writer.saved();
    await writer.close();
    const [both, untouched] = pageInk();
    assert.deepEqual(both.map(line => line.page).sort(), [2, 3]);
    assert.deepEqual(both.filter(line => line.page === 3), firstInk, 'A stroke on page 2 must not change page 3');
    assert.equal(untouched, undefined);
    assert.deepEqual(annotations(), [marks, undefined], 'Writing on a PDF must preserve its text annotations');
    assert.equal(JSON.parse(content()).scene.jsonCanvas?.pagescapeInk, undefined, 'PDF ink must not leak into board ink');

    const beforeInkRead = writes;
    const inkReader = await open({ readonly: true });
    await inkReader.check('a', previous);
    await inkReader.check('b', { page: 2, scale: 1 });
    await inkReader.checkInk('a', [onSecond]);
    await inkReader.checkInk('b', []);
    await inkReader.press('a', 'prev', 1);
    await inkReader.checkInk('a', []);
    await inkReader.locatePageNote('a', note);
    await inkReader.check('a', third);
    await inkReader.checkInk('a', [onThird]);
    await inkReader.close();
    assert.equal(writes, beforeInkRead, 'Reviewing ink in read-only mode must not write to the document');

    const inkEditor = await open();
    await inkEditor.check('a', previous);
    await inkEditor.checkInk('a', [onSecond]);
    await inkEditor.press('a', 'next', 3);
    await inkEditor.checkInk('a', [onThird]);
    await inkEditor.press('b', 'ink-toggle');
    const onOtherCard = await inkEditor.draw('b', 12);
    await inkEditor.close(); // Closing immediately must flush the new stroke.
    const [unchanged, secondCard] = pageInk();
    assert.deepEqual(unchanged, both);
    assert.equal(secondCard.length, 1);
    assert.equal(secondCard[0].page, 2);
    const reopened = await open({ inline: true });
    await reopened.check('a', third);
    await reopened.check('b', { page: 2, scale: 1 });
    await reopened.checkInk('a', [onThird]);
    await reopened.checkInk('b', [onOtherCard]);
    await reopened.close();
    assert.deepEqual(errors, []);
    console.log('PDF document storage passed: concurrent migration, legacy import, per-card autosave, open tab refresh, fresh client, close flush, stale cache, read-only browsing, inline page notes, cross-client annotation navigation, per-card and per-page handwriting');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
