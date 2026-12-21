const { chromium } = require('playwright');
const { build } = require('esbuild');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const resources = process.env.SIYUAN_TEST_RESOURCES || (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'SiYuan', 'resources'));
if (!resources) throw new Error('Set SIYUAN_TEST_RESOURCES to the local SiYuan resources directory');
const pdfRoot = path.join(resources, 'stage/protyle/js/pdf');
const base = 'http://127.0.0.1:28087';
function pdfFixture(paddingBytes = 0) {
  let text = '%PDF-1.4\n'; const offsets = [0];
  const commands = '1 0 0 rg 20 20 100 60 re f\n0 0 1 rg 160 100 90 90 re f\n' +
    '0 0 0 rg BT /F1 16 Tf 20 215 Td (PageScape reader) Tj ET\n';
  const secondPage = commands + '0 1 0 rg 20 160 70 40 re f\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R 5 0 R] >>',
    ...[6, 7, 6].map(stream => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Resources << /Font << /F1 8 0 R >> >> /Contents ${stream} 0 R >>`),
    ...[commands, secondPage].map(content => `<< /Length ${content.length} >>\nstream\n${content}endstream`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  objects.forEach((object, index) => { offsets.push(text.length); text += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  if (paddingBytes) {
    offsets.push(text.length);
    text += `${offsets.length - 1} 0 obj\n<< /Length ${paddingBytes} >>\nstream\n` + ' '.repeat(paddingBytes) + '\nendstream\nendobj\n';
  }
  const xref = text.length;
  text += `xref\n0 ${offsets.length}\n0000000000 65535 f \n` + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  text += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text);
}

(async () => {
  const bundle = await build({ entryPoints: [path.join(root, 'src/canvas/pdf-preview.ts')], bundle: true, format: 'iife', globalName: 'PdfCardPreview', write: false, platform: 'browser', target: 'es2022' });
  const executablePath = process.env.SIYUAN_TEST_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'msedge' }) });
  const report = { passed: [], requests: [], errors: [], logs: [] };
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('console', entry => report.logs.push(entry.type() + ': ' + entry.text()));
    page.on('close', () => {});
    const fixture = pdfFixture(32 * 1024 * 1024);
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== base) throw new Error('Preview attempted an external request: ' + url.href);
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>#root .card{width:340px;height:260px;position:relative}</style><div id="root"></div>' });
      if (url.pathname === '/stage/protyle/js/webview-compat.js') return route.fulfill({ contentType: 'application/javascript', body: await fs.readFile(path.join(resources, 'stage/protyle/js/webview-compat.js')) });
      if (url.pathname.startsWith('/stage/protyle/js/pdf/')) {
        const relative = decodeURIComponent(url.pathname.slice('/stage/protyle/js/pdf/'.length));
        const file = path.resolve(pdfRoot, relative);
        assert.ok(file.startsWith(pdfRoot + path.sep), 'Static resource escaped PDF root');
        return route.fulfill({ status: 200, contentType: file.endsWith('.mjs') ? 'application/javascript' : 'application/octet-stream', body: await fs.readFile(file) });
      }
      if (url.pathname === '/assets/large.pdf' || url.pathname === '/assets/replaced.pdf') {
        const range = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range || '');
        assert.ok(range, 'PDF previews must not request an entire document');
        const begin = +range[1], end = Math.min(+range[2] + 1, fixture.length);
        report.requests.push({ begin, end, bytes: end - begin });
        return route.fulfill({ status: 206, headers: { 'Content-Type': 'application/pdf', 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${begin}-${end - 1}/${fixture.length}` }, body: fixture.subarray(begin, end) });
      }
      if (url.pathname === '/assets/broken.pdf') return route.fulfill({ status: 404 });
      if (url.pathname === '/assets/huge-no-range.pdf') return route.fulfill({ status: 200, headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(32 * 1024 * 1024) }, body: Buffer.alloc(16) });
      throw new Error('Unexpected request: ' + url.href);
    });
    await page.goto(base + '/');
    await page.addStyleTag({path: path.join(root, 'src/canvas/styles.css')});
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(() => {
      window.previewAbort = new AbortController();
      const target = document.createElement('div'); target.id = 'preview'; target.className = 'card scv-pdf-holder';
      document.getElementById('root').append(target);
      window.position = { changed(value) { this.initial = value; } };
      PdfCardPreview.mountPdfCardPreview(target, '/assets/large.pdf', previewAbort.signal, undefined, position);
    });
    const firstCanvas = page.locator('#preview canvas.scv-pdf-page');
    await firstCanvas.waitFor({ timeout: 25000 });
    assert.equal(await firstCanvas.getAttribute('aria-label'), 'PDF 首页预览');
    assert.equal(await firstCanvas.getAttribute('title'), '第 1 页 · 共 3 页');
    assert.equal((await page.locator('#preview .scv-pdf-position').innerText()).trim(), '', 'No extra page count below the PDF');
    const pixels = await firstCanvas.evaluate(canvas => {
      const context = canvas.getContext('2d');
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let red = 0, blue = 0;
      for (let i = 0; i < data.length; i += 4) { if (data[i] > 200 && data[i + 1] < 50 && data[i + 2] < 50) red++; if (data[i] < 50 && data[i + 1] < 50 && data[i + 2] > 200) blue++; }
      return { red, blue, width: canvas.width, height: canvas.height };
    });
    assert.ok(pixels.red > 500 && pixels.blue > 500, 'First-page content must be rasterized, not an empty image');
    assert.ok(report.requests.reduce((sum, request) => sum + request.bytes, 0) < 1024 * 1024, 'A large PDF should need only first-page/header/xref ranges');
    report.passed.push('Real local PDF.js renders the first of three pages from a 32 MB document with bounded range reads');
    report.pixels = pixels;
    const previous = page.locator('#preview [aria-label="上一页"]');
    const next = page.locator('#preview [aria-label="下一页"]');
    const displayed = async number => {
      await page.locator('#preview canvas.scv-pdf-page[data-page="' + number + '"]').waitFor({ timeout: 10000 });
      assert.equal(await previous.isDisabled(), number === 1);
      assert.equal(await next.isDisabled(), number === 3);
      assert.equal(await page.locator('#preview .scv-pdf-position').getAttribute('data-position'), number + ' / 3');
    };
    const initialRequests = report.requests.length;
    await displayed(1);
    await page.locator('#preview').hover();
    await next.click(); await displayed(2);
    await next.press('ArrowRight'); await displayed(3);
    await page.keyboard.press('PageDown'); await displayed(3);
    await page.keyboard.press('PageUp'); await displayed(2);
    await page.keyboard.press('ArrowLeft'); await displayed(1);
    await next.evaluate(button => { button.click(); button.click(); });
    await displayed(3);
    assert.equal(report.requests.length, initialRequests, 'Shared ranges should be reused across pages');
    report.passed.push('Mouse, keyboard, page boundaries, rapid turns and range reuse work on a three-page PDF');
    // Return to the cached second page, then force a decoder error on the uncached first page.
    await previous.click(); await displayed(2);
    await page.evaluate(() => {
      window.savedWorker = window.Worker;
      window.Worker = class { constructor() { throw new Error('Worker unavailable'); } };
    });
    await previous.click();
    const retry = page.locator('#preview .scv-pdf-failure button').first();
    await retry.waitFor({ timeout: 5000 });
    await displayed(2);
    await page.evaluate(() => { window.Worker = window.savedWorker; delete window.savedWorker; });
    const restoreOffscreen = async () => page.evaluate(async () => {
      const target = document.createElement('div');
      const controller = new AbortController();
      const reader = PdfCardPreview.mountPdfCardPreview(target, '/assets/large.pdf', controller.signal, undefined, position);
      const before = reader.page();
      await reader.prepareExport();
      const result = [before, reader.page(), target.querySelector('canvas').dataset.page, target.querySelector('.scv-pdf-preview').dataset.zoom];
      controller.abort();
      return result;
    });
    assert.deepEqual(await restoreOffscreen(), [2, 2, '2', '1'], 'Failed turn must not change the saved page for offscreen export');
    await retry.click(); await displayed(1);
    assert.equal(await retry.count(), 0);
    assert.deepEqual(await restoreOffscreen(), [1, 1, '1', '1']);
    report.passed.push('Failed turns retain the last readable page for offscreen export and a successful retry saves the new page');
    await page.locator('#preview .scv-pdf-zoom-in').click();
    await page.evaluate(() => { position.initial.page = 42; });
    assert.deepEqual(await restoreOffscreen(), [42, 3, '3', '1.25']);
    assert.deepEqual(await page.evaluate(() => position.initial), {page:42,scale:1.25}, 'Passive export cannot edit saved progress');
    await page.locator('#preview .scv-pdf-fit').click();
    report.passed.push('A shortened PDF loads its last page at the remembered zoom without editing the saved record');
    await page.evaluate(() => {
      const target = document.createElement('div'); target.id = 'offscreen'; target.className = 'card scv-pdf-holder'; target.style.marginTop = '3000px';
      document.getElementById('root').append(target);
      window.offscreenAbort = new AbortController(); PdfCardPreview.mountPdfCardPreview(target, '/assets/broken.pdf', offscreenAbort.signal);
    });
    assert.equal(await page.locator('#offscreen canvas').count(), 0);
    await page.evaluate(() => offscreenAbort.abort());
    report.passed.push('An offscreen card stays lazy and may be cancelled without reading the PDF');
    const offscreenExport = await page.evaluate(async () => {
      const target = document.getElementById('offscreen');
      const controller = new AbortController();
      const preview = PdfCardPreview.mountPdfCardPreview(target, '/assets/large.pdf', controller.signal);
      const before = target.childElementCount;
      await preview.prepareExport();
      const rendered = target.querySelector('canvas.scv-pdf-page')?.width;
      controller.abort();
      return { before, rendered, page: preview.page() };
    });
    assert.deepEqual(offscreenExport, {before: 0, rendered: pixels.width, page: 1});
    report.passed.push('Export renders the first page of an unvisited offscreen PDF');
    // Exercise the real canvas UI with a visible page 2 and an offscreen, never viewed page 1.
    const viewBundle = await build({entryPoints:[path.join(root, 'src/canvas/view.ts')], bundle:true, write:false,
      format:'iife', globalName:'Cards', platform:'browser', external:['@electron/remote'], target:'es2022'});
    const mountBoard = ({boardId, inline, spacing, saved}) => {
      const element = document.getElementById('root'); element.style.height = '760px';
      element.classList.toggle('scv-inline', inline);
      const noop = () => {};
      window.opened = []; window.edits = [];
      window.editor = Cards.createCanvasView({element, inline, onChange:scene => edits.push(scene), onOpenDocument:noop,
        onAddDocument:noop, onImportChildren:noop, onChooseBoard:noop, onNewBoard:noop, onRenameBoard:noop,
        onSave:noop, onReload:noop, onSaveCopy:noop, onRefresh:noop, onDrop:noop, renderPreview:()=>noop,
        onOpenPdf:async (file, page) => { opened.push({file, page}); }});
      window.showBoard = (id, file = 'assets/large.pdf') => editor.setScene({version:1, id, title:'PDF 预览', revision:null, updatedAt:Date.now(),
        viewport:{x:20,y:15,zoom:1}, edges:[], nodes:['visible','later'].map((id, i) => ({
          id, kind:'file', file, name:'色块示例.pdf', mediaType:'pdf', color:'neutral',
          x: i * spacing, y:0, width:360, height:340,
        }))});
      if (saved) editor.setScene(saved);
      else showBoard(boardId);
      editor.setStatus('');
    };
    async function openBoard(boardId, inline, spacing, saved) {
      const tab = await context.newPage();
      tab.on('pageerror', error => report.errors.push(error.message));
      await tab.goto(base + '/');
      await tab.addStyleTag({path: path.join(root, 'src/canvas/styles.css')});
      await tab.addScriptTag({content:viewBundle.outputFiles[0].text});
      await tab.evaluate(mountBoard, {boardId, inline, spacing, saved});
      return tab;
    }
    const board = await openBoard('pdf-export', true, 1500);
    const visible = board.locator('[data-scv-node-id="visible"]');
    const later = board.locator('[data-scv-node-id="later"]');
    const preview = visible.locator('.scv-pdf-preview');
    const canvas = preview.locator('canvas.scv-pdf-page');
    const open = visible.locator('.scv-pdf-holder button.scv-pdf-open[aria-label="打开附件"]');
    const pageAt = number => preview.locator('canvas.scv-pdf-page[data-page="' + number + '"]').waitFor({timeout:15000});
    const noOpen = async () => assert.deepEqual(await board.evaluate(() => opened), [], 'Only the explicit PDF open button should launch the viewer');
    const drag = async (target, dx, dy) => {
      const box = await target.boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await board.mouse.move(x, y);
      await board.mouse.down();
      await board.mouse.move(x + dx, y + dy, {steps:8});
      await board.mouse.up();
    };
    await pageAt(1);
    assert.ok(await preview.evaluate(el => el.tabIndex === 0 && !el.matches('button,a,[role="button"],[role="link"]')));
    await preview.click();
    assert.ok(await visible.evaluate(el => el.classList.contains('scv-selected')));
    assert.ok(await preview.evaluate(el => el === document.activeElement), 'Click should focus the reader for keyboard navigation');
    await preview.dblclick();
    await noOpen();
    const text = preview.locator('.scv-pdf-text span').filter({hasText:'PageScape reader'}).first();
    await text.waitFor({timeout:10000});
    const line = await text.boundingBox();
    const mid = line.y + line.height / 2;
    await board.mouse.dblclick(line.x + line.width / 4, mid);
    assert.equal(await board.evaluate(() => getSelection().toString().trim()), 'PageScape');
    assert.equal(await board.locator('.scv-node').count(), 2, 'Double-clicking a PDF must not create a note');
    // Collapse the previous word selection before starting a fresh drag.
    await board.mouse.click(line.x + line.width * 0.85, mid);
    await board.mouse.move(line.x + 1, mid);
    await board.mouse.down();
    await board.mouse.move(line.x + line.width - 1, mid, {steps:12});
    await board.mouse.up();
    // Exercise the reader copy handler with a private DataTransfer, leaving the system clipboard alone.
    const copied = await preview.evaluate(element => {
      const clipboardData = new DataTransfer();
      const event = new ClipboardEvent('copy', {bubbles:true, cancelable:true, clipboardData});
      document.activeElement.dispatchEvent(event);
      return {focused:document.activeElement === element, selection:getSelection().toString().trim(), plain:clipboardData.getData('text/plain').trim()};
    });
    assert.deepEqual(copied, {focused:true, selection:'PageScape reader', plain:'PageScape reader'});
    assert.equal(await text.evaluate(el => el.dispatchEvent(new DragEvent('dragstart', {bubbles:true, cancelable:true}))), false,
      'Dragging a selected PDF link cannot reach canvas drop handling');
    assert.ok(await text.evaluate(el => el.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}))));
    await noOpen();
    report.passed.push('Click selects the card, double-click selects a word, and dragging copies real PDF text without opening a file or creating a note');

    await board.keyboard.press('Control+a');
    assert.equal(await board.evaluate(() => getSelection().toString().trim()), 'PageScape reader');
    await board.keyboard.press('Delete');
    assert.equal(await board.locator('.scv-node').count(), 2, 'Deleting a PDF text selection must not remove cards');
    assert.equal(await board.evaluate(() => edits.length), 0, 'Selecting and copying must not edit the board');
    await board.keyboard.press('Enter');
    await board.keyboard.press('Space');
    await board.keyboard.press('ArrowRight'); await pageAt(2);
    await board.keyboard.press('PageDown'); await pageAt(3);
    await board.keyboard.press('ArrowLeft'); await pageAt(2);
    await preview.hover();
    await visible.getByRole('button',{name:'上一页'}).click(); await pageAt(1);
    await visible.getByRole('button',{name:'下一页'}).click(); await pageAt(2);
    const zoom = async action => {
      await preview.hover();
      await visible.locator('button.scv-pdf-' + action).click();
      await visible.locator('.scv-pdf-holder[aria-busy="false"]').waitFor({timeout:15000});
      await pageAt(2);
      return (await canvas.boundingBox()).width;
    };
    const originalWidth = (await canvas.boundingBox()).width;
    const originalTextWidth = (await text.boundingBox()).width;
    const enlarged = await zoom('zoom-in');
    assert.ok(enlarged > originalWidth);
    const textScale = (await text.boundingBox()).width / originalTextWidth;
    assert.ok(Math.abs(textScale - enlarged / originalWidth) < 0.02, 'Selectable text must scale with the PDF page');
    const scroll = await preview.evaluate(el => el.scrollLeft);
    await drag(preview, -20, 0);
    assert.ok(await preview.evaluate(el => el.scrollLeft) > scroll, 'Dragging a zoomed page must pan inside the reader');
    assert.ok(await zoom('zoom-out') < enlarged);
    assert.ok(await zoom('zoom-in') > originalWidth);
    assert.ok(Math.abs(await zoom('fit') - originalWidth) < 1);
    await preview.evaluate(el => el.dispatchEvent(new WheelEvent('wheel', {bubbles:true, cancelable:true, ctrlKey:true, deltaY:-95,
      clientX:el.getBoundingClientRect().x+65, clientY:el.getBoundingClientRect().y+55})));
    assert.ok((await canvas.boundingBox()).width > originalWidth);
    await zoom('zoom-in');
    await board.waitForFunction(() => document.querySelector('[data-scv-node-id="visible"] .scv-pdf-page').width > 600, undefined, {timeout:12000});
    assert.ok(await text.isVisible(), 'An upgraded page must retain its selectable text');
    assert.ok(Math.abs(await zoom('fit') - originalWidth) < 1);
    assert.deepEqual(await board.evaluate(() => edits.at(-1).nodes[0].pdfProgress), {page:2,scale:1});
    assert.equal(await board.getByRole('button', {name:'撤销', exact:true}).isDisabled(), true);
    await noOpen();
    report.passed.push('Keyboard navigation, pager and zoom save the card reading position without creating undo steps');

    const layout = () => board.evaluate(() => {
      const {nodes, viewport} = edits.at(-1);
      return {nodes: nodes.map(({x,y}) => [x,y]), viewport};
    });
    await drag(visible.locator('.scv-node-header'), 250, 95);
    const moved = [[250, 95], [1500, 0]];
    assert.deepEqual(await layout(), {nodes:moved, viewport:{x:20, y:15, zoom:1}});
    await zoom('zoom-in');
    await board.keyboard.press('Control+z');
    assert.deepEqual((await layout()).nodes[0], [0,0]);
    assert.deepEqual(await board.evaluate(() => edits.at(-1).nodes[0].pdfProgress), {page:2,scale:1.25});
    await zoom('fit');
    await board.keyboard.press('Control+Shift+z');
    assert.deepEqual((await layout()).nodes, moved);
    assert.deepEqual(await board.evaluate(() => edits.at(-1).nodes[0].pdfProgress), {page:2,scale:1});
    report.passed.push('Undo and redo move the card while preserving its latest reading progress');
    const header = await visible.locator('.scv-node-header').boundingBox();
    await board.mouse.move(header.x + 60, header.y + 10);
    await board.mouse.down();
    await board.mouse.move(header.x + 155, header.y + 65, {steps:5});
    await visible.locator('.scv-pdf-next').evaluate(button => button.click());
    await pageAt(3);
    assert.deepEqual((await layout()).nodes, moved, 'A completed turn during a drag must not persist temporary coordinates');
    await board.keyboard.press('Escape');
    await board.mouse.up();
    await pageAt(3);
    assert.deepEqual(await board.evaluate(() => edits.at(-1).nodes[0].pdfProgress), {page:3,scale:1});
    await visible.locator('.scv-pdf-prev').evaluate(button => button.click());
    await pageAt(2);
    assert.deepEqual((await layout()).nodes, moved);
    report.passed.push('A cancelled drag keeps the completed PDF page turn without saving the temporary card position');
    await preview.click();
    await board.keyboard.down('Space');
    try { await drag(preview, 90, 30); } finally { await board.keyboard.up('Space'); }
    const panned = {nodes:moved, viewport:{x:110, y:45, zoom:1}};
    assert.deepEqual(await layout(), panned);
    await noOpen();
    report.passed.push('Dragging the PDF header moves just its card, while Space-dragging the page moves only the viewport');

    await board.getByRole('button', {name:'手写', exact:true}).click();
    await board.getByRole('button', {name:'紫色笔迹'}).click();
    await board.getByLabel('笔迹粗细', {exact:true}).fill('6');
    const box = await preview.boundingBox();
    const session = await context.newCDPSession(board);
    const pen = (type, dx, dy) => session.send('Input.dispatchMouseEvent', {
      type, pointerType:'pen', x:box.x + dx, y:box.y + dy, button:'left',
      buttons:type === 'mouseReleased' ? 0 : 1, force:type === 'mouseReleased' ? 0 : 0.8,
    });
    await pen('mousePressed', 104, 83);
    await pen('mouseMoved', 117, 101);
    await pen('mouseMoved', 147, 60);
    await pen('mouseReleased', 147, 60);
    assert.equal(await board.locator('.scv-ink-layer path').count(), 1);
    assert.deepEqual(await layout(), panned);
    await board.getByRole('button', {name:'完成', exact:true}).click();
    await pageAt(2);
    await preview.hover();
    await noOpen();
    assert.equal(await open.count(), 1);
    await drag(open, 8, 0);
    await noOpen();
    const secondLine = await text.boundingBox();
    await board.mouse.dblclick(secondLine.x + secondLine.width / 4, secondLine.y + secondLine.height / 2);
    assert.equal(await board.evaluate(() => getSelection().toString().trim()), 'PageScape');
    await noOpen();
    await fs.mkdir(path.join(root, '.qa'), {recursive:true});
    await board.screenshot({path:path.join(root, '.qa/canvas-pdf-guard.png'), animations:'disabled'});
    await open.click();
    const expectedOpen = [{file:'assets/large.pdf', page:2}];
    assert.deepEqual(await board.evaluate(() => opened), expectedOpen);
    report.passed.push('Pen input draws over a PDF without moving or opening it, and only the dedicated button opens page two');
    assert.equal(await later.locator('canvas.scv-pdf-page').count(), 0);
    const more = board.getByRole('button',{name:/^(更多工具|收起工具)$/});
    if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
    const download = board.waitForEvent('download', {timeout:15000});
    await board.getByRole('button', {name:'导出 PNG', exact:true}).click();
    const bytes = await fs.readFile(await (await download).path());
    assert.equal(bytes.subarray(0,8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(await canvas.getAttribute('data-page'), '2');
    assert.equal(await later.locator('canvas.scv-pdf-page').getAttribute('data-page'), '1');
    const pdfPixels = await board.evaluate(async url => {
      const img = new Image(); img.src = url; await img.decode();
      const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0);
      const red = [0, 0], green = [0, 0];
      const data = ctx.getImageData(0,0,img.width,img.height).data;
      for (let i=0; i<data.length; i+=4) {
        const side = Number(i/4%img.width >= img.width/2);
        if (data[i]>200 && data[i+1]<50 && data[i+2]<50) red[side]++;
        if (data[i]<50 && data[i+1]>200 && data[i+2]<50) green[side]++;
      }
      return {red, green};
    }, 'data:image/png;base64,' + bytes.toString('base64'));
    assert.ok(pdfPixels.red.every(count => count > 1000), 'Expected PDF pixels in both halves of the exported board');
    assert.ok(pdfPixels.green[0] > 1000 && pdfPixels.green[1] === 0, 'Only the visible card should show the page-two green marker');
    assert.deepEqual(await board.evaluate(() => opened), expectedOpen);
    await board.evaluate(() => editor.dispose());
    await board.close();
    report.passed.push('PNG preserves the displayed second page and the first page of the offscreen card without opening another attachment');

    // Transfer only the serialized scene. No client-specific reading progress is available.
    const card = (tab, id) => tab.locator('[data-scv-node-id="' + id + '"]');
    async function reading(tab, id, number, scale) {
      const reader = card(tab, id).locator('.scv-pdf-preview');
      await reader.locator('canvas.scv-pdf-page[data-page="' + number + '"]').waitFor({timeout:15000});
      assert.equal(await reader.locator('canvas').getAttribute('data-page'), String(number));
      assert.equal(await reader.getAttribute('data-zoom'), String(scale));
    }
    const first = await openBoard('pdf-resume', true, 400);
    for (const [id, number, scale] of [['visible', 2, 1.25], ['later', 3, 1.5]]) {
      await reading(first, id, 1, 1);
      const node = card(first, id);
      await node.locator('.scv-pdf-preview').hover();
      for (let n = 2; n <= number; n++) {
        await node.locator('.scv-pdf-next').click();
        await node.locator('canvas[data-page="' + n + '"]').waitFor({timeout:15000});
        await node.locator('.scv-pdf-zoom-in').click();
      }
      await reading(first, id, number, scale);
    }
    const saved = await first.evaluate(() => { editor.dispose(); return edits.at(-1); });
    assert.deepEqual(saved.nodes.map(node => node.pdfProgress), [{page:2,scale:1.25},{page:3,scale:1.5}]);
    assert.deepEqual(await first.evaluate(() => opened), []);
    await first.evaluate(() => localStorage.clear());
    await first.close();
    const restored = await openBoard('pdf-resume', false, 400, saved);
    await reading(restored, 'visible', 2, 1.25);
    await reading(restored, 'later', 3, 1.5);
    await card(restored, 'visible').locator('.scv-pdf-preview').hover();
    await card(restored, 'visible').locator('.scv-pdf-fit').click();
    await restored.evaluate(() => showBoard('pdf-other'));
    await reading(restored, 'visible', 1, 1);
    await reading(restored, 'later', 1, 1);
    await restored.evaluate(() => editor.setScene(edits.at(-1)));
    await reading(restored, 'visible', 2, 1);
    await reading(restored, 'later', 3, 1.5);
    await restored.evaluate(() => showBoard('pdf-resume', 'assets/replaced.pdf'));
    await reading(restored, 'later', 1, 1);
    assert.equal(await restored.evaluate(() => { editor.dispose(); return edits.length + opened.length; }), 1, 'Only the fit action should edit the card');
    await restored.close();
    report.passed.push('Two cards of one PDF restore independent pages and zoom from the document across inline and standalone views');

    // Measure the actual PDF.js text, not the annotation geometry. Select the
    // second word so a highlight spanning the whole text run would fail.
    const wordBounds = tab => card(tab, 'visible').locator('.scv-pdf-text span').filter({hasText:'PageScape reader'}).first().evaluate(span => {
      const range = document.createRange(), text = span.firstChild;
      range.setStart(text, text.data.indexOf('reader'));
      range.setEnd(text, text.data.length);
      return range.getBoundingClientRect().toJSON();
    });
    const highlight = tab => card(tab, 'visible').locator('.scv-pdf-highlight');
    async function checkHighlight(tab, color) {
      const mark = highlight(tab);
      await mark.waitFor({timeout:10000});
      assert.equal(await mark.getAttribute('data-color'), color);
      const expected = await wordBounds(tab), actual = await mark.boundingBox();
      for (const key of ['x','y','width','height']) {
        assert.ok(Math.abs(actual[key] - expected[key]) < 1.5, `Highlight ${key} should follow the selected word, got ${actual[key]}, expected ${expected[key]}`);
      }
      assert.equal(await card(tab, 'later').locator('.scv-pdf-highlight').count(), 0);
      assert.deepEqual(await tab.evaluate(() => opened), []);
    }
    async function pdfTool(tab, action, number) {
      const node = card(tab, 'visible');
      await node.locator('.scv-pdf-preview').hover();
      await node.locator('.scv-pdf-' + action).click();
      if (number) await node.locator('canvas[data-page="' + number + '"]').waitFor({timeout:15000});
    }
    const dialog = tab => tab.getByRole('dialog', {name:'PDF 批注'});
    const action = (tab, name) => dialog(tab).getByRole('button', {name, exact:true}).click();
    const marking = await openBoard('pdf-annotation', true, 400);
    await reading(marking, 'visible', 1, 1);
    await reading(marking, 'later', 1, 1);
    const annotator = card(marking, 'visible').locator('.scv-pdf-annotate');
    await card(marking, 'visible').locator('.scv-pdf-preview').hover();
    await annotator.hover();
    const toolBox = await annotator.boundingBox();
    const toolX = toolBox.x + toolBox.width / 2, toolY = toolBox.y + toolBox.height / 2;
    await marking.mouse.down();
    await marking.mouse.move(toolX + 10, toolY);
    await marking.mouse.move(toolX, toolY);
    await marking.mouse.up();
    assert.equal(await dialog(marking).count(), 0, 'Dragging across the icon should not open a dialog');
    const word = await wordBounds(marking);
    await marking.mouse.move(word.left + 1, word.y + word.height / 2);
    await marking.mouse.down();
    await marking.mouse.move(word.right - 1, word.y + word.height / 2, {steps:8});
    await marking.mouse.up();
    assert.equal(await marking.evaluate(() => getSelection().toString()), 'reader');
    await pdfTool(marking, 'annotate');
    assert.equal(await dialog(marking).locator('.scv-pdf-quote').textContent({timeout:5000}), 'reader');
    await action(marking, '黄色');
    await action(marking, '保存批注');
    await checkHighlight(marking, 'yellow');
    const [marks, unmarked] = await marking.evaluate(() => edits.at(-1).nodes.map(node => node.pdfAnnotations));
    assert.equal(marks.length, 1);
    assert.equal(unmarked, undefined);
    assert.equal(marks[0].quote, 'reader');
    assert.equal(marks[0].note, '');
    assert.equal(marks[0].page, 1);
    assert.equal(marks[0].rects.length, 1);
    await pdfTool(marking, 'zoom-in');
    await reading(marking, 'visible', 1, 1.25);
    await checkHighlight(marking, 'yellow');
    await pdfTool(marking, 'next', 2);
    assert.equal(await highlight(marking).count(), 0, 'Do not highlight the same words on other pages');
    await pdfTool(marking, 'prev', 1);
    await checkHighlight(marking, 'yellow');
    const annotated = await marking.evaluate(() => { editor.dispose(); return edits.at(-1); });
    await marking.close();
    report.passed.push('Selecting just one word creates a highlight that follows real PDF zoom and page turns on its own card');

    const reviewing = await openBoard('pdf-annotation', false, 400, annotated);
    await reading(reviewing, 'visible', 1, 1.25);
    await reading(reviewing, 'later', 1, 1);
    await checkHighlight(reviewing, 'yellow');
    assert.equal(await reviewing.evaluate(() => edits.length), 0, 'Restoring highlights must not edit the document');
    const tools = reviewing.getByRole('button', {name:/^(更多工具|收起工具)$/});
    if (await tools.getAttribute('aria-expanded') !== 'true') await tools.click();
    const exported = reviewing.waitForEvent('download', {timeout:15000});
    await reviewing.getByRole('button', {name:'导出 PNG', exact:true}).click();
    const snapshot = await fs.readFile(await (await exported).path());
    const yellow = await reviewing.evaluate(async url => {
      const image = new Image(); image.src = url; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
      const data = ctx.getImageData(0, 0, image.width, image.height).data;
      const counts = [0,0];
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 210 && data[i+1] > 190 && data[i+1] - data[i+2] > 35) counts[Number(i / 4 % image.width >= image.width / 2)]++;
      }
      return counts;
    }, 'data:image/png;base64,' + snapshot.toString('base64'));
    assert.ok(yellow[0] > 400 && yellow[1] < 20, 'Only the annotated card exports a yellow highlight: ' + yellow);
    report.passed.push('PNG includes the saved highlight only on the annotated PDF card');

    const note = '读到这里\n<em>备注</em>';
    await pdfTool(reviewing, 'annotate');
    await action(reviewing, '编辑');
    await action(reviewing, '蓝色');
    await dialog(reviewing).getByLabel('批注内容').fill(note);
    await action(reviewing, '保存批注');
    await checkHighlight(reviewing, 'blue');
    const changed = {...marks[0], color:'blue', note};
    const currentMarks = () => reviewing.evaluate(() => edits.at(-1).nodes[0].pdfAnnotations || []);
    assert.deepEqual(await currentMarks(), [changed]);
    await pdfTool(reviewing, 'annotate');
    const list = dialog(reviewing).locator('.scv-pdf-annotation-list');
    assert.ok((await list.textContent()).includes(note));
    assert.equal(await list.locator('em').count(), 0);
    await action(reviewing, '编辑');
    await action(reviewing, '删除批注');
    assert.deepEqual(await currentMarks(), []);
    assert.equal(await highlight(reviewing).count(), 0);
    const history = name => reviewing.getByRole('button', {name, exact:true}).click();
    await history('撤销');
    await checkHighlight(reviewing, 'blue');
    assert.deepEqual(await currentMarks(), [changed]);
    await history('撤销');
    await checkHighlight(reviewing, 'yellow');
    assert.deepEqual(await currentMarks(), marks);
    await history('重做'); await history('重做');
    assert.deepEqual(await currentMarks(), []);
    assert.equal(await highlight(reviewing).count(), 0);
    await reading(reviewing, 'visible', 1, 1.25);
    assert.deepEqual(await reviewing.evaluate(() => { editor.dispose(); return opened; }), []);
    await reviewing.close();
    report.passed.push('Reopening, recoloring, editing, deleting, undoing and redoing highlights preserve reading position and never launch a PDF viewer');

    // Keep an open annotation bound to its original page while another
    // window changes reading progress. Never overwrite a concurrent edit.
    const concurrent = await openBoard('pdf-annotation', true, 400, annotated);
    await reading(concurrent, 'visible', 1, 1.25);
    await pdfTool(concurrent, 'annotate');
    await action(concurrent, '编辑');
    const input = dialog(concurrent).getByLabel('批注内容');
    await input.fill('评语草稿');
    const advanced = structuredClone(annotated);
    advanced.nodes[0].pdfProgress = {page:2, scale:1.5};
    await concurrent.evaluate(next => editor.setScene(next), advanced);
    assert.equal(await input.inputValue(), '评语草稿');
    await action(concurrent, '保存批注');
    await reading(concurrent, 'visible', 2, 1.5);
    const updated = await concurrent.evaluate(() => edits.at(-1));
    assert.deepEqual(updated.nodes[0].pdfAnnotations, [{...marks[0], note:'评语草稿'}]);
    assert.deepEqual(updated.nodes[0].pdfProgress, advanced.nodes[0].pdfProgress);
    await pdfTool(concurrent, 'annotate');
    await action(concurrent, '编辑');
    await input.fill('保留本地输入');
    updated.nodes[0].pdfAnnotations[0].note = '其他窗口';
    await concurrent.evaluate(next => editor.setScene(next), updated);
    await action(concurrent, '保存批注');
    assert.match(await dialog(concurrent).locator('.scv-feature-status').textContent(), /批注已更新/);
    assert.equal(await input.inputValue(), '保留本地输入');
    assert.equal(await concurrent.evaluate(() => edits.length), 1);
    await action(concurrent, '取消');
    await pdfTool(concurrent, 'annotate');
    await action(concurrent, '定位');
    await reading(concurrent, 'visible', 1, 1.5);
    await checkHighlight(concurrent, 'yellow');
    await concurrent.evaluate(() => editor.dispose());
    await concurrent.close();
    report.passed.push('An annotation draft survives remote progress changes and does not overwrite a concurrent note');

    // Write over one page in an inline board. The same attachment on a
    // second card and the canvas-wide hand drawing layer must stay untouched.
    const paths = (tab, id = 'visible') => card(tab, id).locator('.scv-pdf-sheet svg.scv-pdf-ink-layer > path');
    const paper = tab => card(tab, 'visible').locator('canvas.scv-pdf-page').boundingBox();
    const ink = tab => tab.evaluate(() => edits.at(-1)?.nodes[0].pdfInk || []);
    const inkBoard = await openBoard('pdf-ink', true, 400);
    await reading(inkBoard, 'visible', 1, 1);
    await reading(inkBoard, 'later', 1, 1);
    const inkCard = card(inkBoard, 'visible');
    await pdfTool(inkBoard, 'ink-toggle');
    const active = () => inkCard.locator('.scv-pdf-ink-toggle').getAttribute('aria-pressed');
    assert.equal(await active(), 'true');
    const surface = inkCard.locator('.scv-pdf-ink-surface');
    // The ResizeObserver re-fits the PDF when entering and leaving ink mode.
    const waitForFit = () => inkBoard.waitForFunction(() => {
      const reader = document.querySelector('[data-scv-node-id="visible"] .scv-pdf-preview');
      const canvas = reader.querySelector('canvas');
      return Math.abs(canvas.clientHeight - Math.min(reader.clientHeight, reader.clientWidth * .75)) < 1;
    }, undefined, {timeout:5000});
    await waitForFit();
    await inkBoard.keyboard.press('Delete');
    assert.equal(await inkBoard.locator('.scv-node').count(), 2, 'Delete in PDF ink mode must not remove the card');
    const sheetStart = await paper(inkBoard);
    const mouseLine = async cancel => {
      const {x,y,width,height} = sheetStart;
      await inkBoard.mouse.move(x + width * .2, y + height * .38);
      await inkBoard.mouse.down();
      await inkBoard.mouse.move(x + width * .45, y + height * .38, {steps:8});
      if (cancel) await surface.evaluate(el => el.dispatchEvent(new PointerEvent('pointercancel',
        {pointerId:window.strokePointer, pointerType:'mouse', bubbles:true, isPrimary:true})));
      await inkBoard.mouse.up();
    };
    await surface.evaluate(el => el.addEventListener('pointerdown', e => { window.strokePointer = e.pointerId; }, {once:true}));
    await mouseLine(true);
    assert.deepEqual(await ink(inkBoard), []);
    assert.equal(await paths(inkBoard).count(), 0, 'A cancelled gesture must discard its draft');
    await mouseLine(false);
    const [lineStroke] = await ink(inkBoard);
    assert.equal(lineStroke.page, 1);
    assert.equal(lineStroke.pressure, undefined);
    // The fixture has a 4:3 landscape page. Both axes use the long side as unit.
    assert.ok(Math.abs(lineStroke.points[0] - 200) < 4 && Math.abs(lineStroke.points[1] - 285) < 4, JSON.stringify({sheetStart,stroke:lineStroke}));
    const checkLine = async tab => {
      assert.equal(await paths(tab).count(), 1);
      const sheet = await paper(tab), line = await paths(tab).evaluate(el => el.getBoundingClientRect().toJSON());
      assert.ok(Math.abs(line.x - sheet.x - .2 * sheet.width) < 2, 'Page-relative start position');
      assert.ok(Math.abs(line.right - sheet.x - .45 * sheet.width) < 2, 'Page-relative end position');
      assert.ok(Math.abs(line.y - sheet.y - .38 * sheet.height) < 2, 'Page-relative vertical position');
      assert.equal(await paths(tab, 'later').count(), 0);
      assert.equal(await tab.locator('.scv-ink-layer path').count(), 0);
      assert.deepEqual(await tab.evaluate(() => opened), []);
    };
    await checkLine(inkBoard);
    await pdfTool(inkBoard, 'zoom-in');
    await reading(inkBoard, 'visible', 1, 1.25);
    await checkLine(inkBoard);
    await pdfTool(inkBoard, 'zoom-in');
    await pdfTool(inkBoard, 'zoom-in');
    await reading(inkBoard, 'visible', 1, 2);
    const zoomed = await paper(inkBoard);
    assert.ok(zoomed.width > sheetStart.width);
    await pdfTool(inkBoard, 'ink-pan');
    const readerBox = await inkCard.locator('.scv-pdf-preview').boundingBox();
    const centerX = readerBox.x + readerBox.width / 2, centerY = readerBox.y + readerBox.height / 2;
    await inkBoard.mouse.move(centerX, centerY);
    await inkBoard.mouse.down();
    await inkBoard.mouse.move(centerX - 18, centerY - 14, {steps:5});
    await inkBoard.mouse.up();
    const scrolled = await paper(inkBoard);
    assert.ok(scrolled.x < zoomed.x - 10, 'Pan only the zoomed PDF');
    await checkLine(inkBoard);
    await pdfTool(inkBoard, 'ink-pen');
    await inkBoard.mouse.click(centerX, centerY);
    const dot = (await ink(inkBoard))[1];
    assert.equal(dot.page, 1);
    assert.ok(Math.abs(dot.points[0] - (centerX - scrolled.x) / scrolled.width * 1000) < 4);
    assert.ok(Math.abs(dot.points[1] - (centerY - scrolled.y) / scrolled.width * 1000) < 4);
    await inkBoard.keyboard.press('Control+z');
    await checkLine(inkBoard);
    await pdfTool(inkBoard, 'fit');
    // A keyboard page turn can interrupt a captured pointer. The unfinished
    // stroke belongs on neither page, even if the pen lifts on page two.
    await inkBoard.mouse.move(centerX, centerY);
    await inkBoard.mouse.down();
    await inkBoard.mouse.move(centerX + 10, centerY + 15);
    await inkBoard.keyboard.press('PageDown');
    await reading(inkBoard, 'visible', 2, 1);
    await inkBoard.mouse.up();
    assert.deepEqual(await ink(inkBoard), [lineStroke]);
    assert.equal(await active(), 'true');
    assert.equal(await paths(inkBoard).count(), 0);
    report.passed.push('Page ink survives zoom and pan, hides on another page, and ignores cancelled strokes');

    const stylus = await context.newCDPSession(inkBoard);
    const pageTwo = await paper(inkBoard);
    const sample = (type, fraction, force) => stylus.send('Input.dispatchMouseEvent', {
      type, pointerType:'pen', button:'left', buttons:type === 'mouseReleased' ? 0 : 1, force,
      x:pageTwo.x + fraction * pageTwo.width, y:pageTwo.y + .59 * pageTwo.height,
    });
    await sample('mousePressed', .2, .15);
    await sample('mouseMoved', .3, .55);
    await sample('mouseMoved', .45, .95);
    await sample('mouseReleased', .45, 0);
    await stylus.detach();
    const bothPages = await ink(inkBoard);
    assert.deepEqual(bothPages.map(stroke => stroke.page), [1,2]);
    const penStroke = bothPages[1];
    assert.equal(penStroke.pressure.length * 2, penStroke.points.length);
    assert.ok(penStroke.pressure[0] < 50 && penStroke.pressure.at(-1) > 230);
    const outline = await paths(inkBoard).getAttribute('d');
    assert.ok(await paths(inkBoard).evaluate(el => getComputedStyle(el).fill !== 'none'));
    await pdfTool(inkBoard, 'prev', 1);
    await checkLine(inkBoard);
    await pdfTool(inkBoard, 'ink-eraser');
    await mouseLine(false);
    assert.deepEqual(await ink(inkBoard), [penStroke], 'Erasing page one must preserve page two');
    await pdfTool(inkBoard, 'ink-done');
    assert.equal(await active(), 'false');
    await waitForFit();
    const stepHistory = name => inkBoard.getByRole('button', {name, exact:true}).click();
    await stepHistory('撤销');
    await checkLine(inkBoard);
    await stepHistory('重做');
    assert.equal(await paths(inkBoard).count(), 0);
    await stepHistory('撤销');
    const inkScene = await inkBoard.evaluate(() => { editor.dispose(); return edits.at(-1); });
    await inkBoard.close();
    assert.deepEqual(inkScene.nodes[0].pdfInk, bothPages);
    assert.equal(inkScene.nodes[1].pdfInk, undefined);
    assert.deepEqual(inkScene.viewport, {x:20, y:15, zoom:1});
    report.passed.push('Stylus pressure is per page and erasing, undoing and redoing affects just the intended page');

    // Reopen from serialized data at another board zoom and card location.
    inkScene.viewport.zoom = .85;
    inkScene.nodes[0].x += 20;
    inkScene.nodes[0].y += 75;
    const reopened = await openBoard('pdf-ink', false, 400, inkScene);
    await reading(reopened, 'visible', 1, 1);
    await reading(reopened, 'later', 1, 1);
    await checkLine(reopened);
    assert.equal(await reopened.evaluate(() => edits.length), 0);
    await pdfTool(reopened, 'ink-toggle');
    await reopened.keyboard.press('Escape');
    assert.equal(await card(reopened,'visible').locator('.scv-pdf-ink-toggle').getAttribute('aria-pressed'), 'false');
    await checkLine(reopened);
    await pdfTool(reopened, 'next', 2);
    assert.equal(await paths(reopened).getAttribute('d'), outline);
    await pdfTool(reopened, 'prev', 1);
    await checkLine(reopened);
    const inkTools = reopened.getByRole('button', {name:/^(更多工具|收起工具)$/});
    if (await inkTools.getAttribute('aria-expanded') !== 'true') await inkTools.click();
    const inkPng = reopened.waitForEvent('download', {timeout:15000});
    await reopened.getByRole('button', {name:'导出 PNG', exact:true}).click();
    const png = await fs.readFile(await (await inkPng).path());
    const raster = await reopened.evaluate(async url => {
      const image = new Image(); image.src = url; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(image,0,0);
      const {data} = ctx.getImageData(0,0,image.width,image.height);
      const rows = [], counts = [0,0];
      for (let i = 0; i < data.length; i += 4) {
        // Distinguish the #dc3545 pen from the fixture's pure red rectangle.
        if (data[i] > 195 && data[i] < 248 && data[i+1] > 40 && data[i+1] < 145 && data[i+2] - data[i+1] > 5) {
          counts[Number(i / 4 % image.width >= image.width / 2)]++;
          rows.push(Math.floor(i / 4 / image.width));
        }
      }
      return {counts, span:rows.at(-1)-rows[0]};
    }, 'data:image/png;base64,' + png.toString('base64'));
    assert.ok(raster.counts[0] > 20 && !raster.counts[1] && raster.span < 25, 'PNG must only include the first stroke on the first card: ' + JSON.stringify(raster));
    assert.deepEqual(await reopened.evaluate(() => { editor.dispose(); return opened; }), []);
    await reopened.close();
    report.passed.push('Standalone PDF restores inline page ink and PNG contains only the visible page on the annotated card');

    await page.evaluate(() => {
      const target = document.createElement('div'); target.id = 'oversize'; target.className = 'card scv-pdf-holder';
      document.getElementById('root').prepend(target); window.hugeAbort = new AbortController();
      PdfCardPreview.mountPdfCardPreview(target, '/assets/huge-no-range.pdf', hugeAbort.signal);
    });
    await page.locator('#oversize').getByText(/读取量超出限制/).waitFor({ timeout: 10000 });
    assert.equal(await page.locator('#oversize canvas').count(), 0);
    report.passed.push('A large server response without range support is rejected before buffering the document');
    await page.evaluate(() => { previewAbort.abort(); hugeAbort.abort(); });
    assert.deepEqual(report.errors, []);
    await fs.mkdir(path.join(root, '.qa'), { recursive: true });
    await page.screenshot({ path: path.join(root, '.qa/canvas-pdf-preview.png') });
    await fs.writeFile(path.join(root, '.qa/canvas-pdf-preview.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  } catch (error) {
    console.error(JSON.stringify(report));
    for (const context of browser.contexts()) for (const page of context.pages()) console.error(await page.locator('body').innerText().catch(() => ''));
    throw error;
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
