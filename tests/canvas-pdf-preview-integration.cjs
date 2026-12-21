const { chromium } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const base = 'http://127.0.0.1:' + (process.env.SIYUAN_TEST_PORT || '6807');
const workspace = path.resolve(root, process.env.SIYUAN_TEST_WORKSPACE || '.test-workspace');
assert.equal(path.dirname(workspace), root, 'Test workspace must stay in the candidate checkout');
assert.match(path.basename(workspace), /^\.test-workspace(?:-[a-z0-9-]+)?$/);

function pdfFixture() {
  let text = '%PDF-1.4\n'; const offsets = [0];
  const pages = [
    '1 0 0 rg 20 20 110 70 re f\n0 0 1 rg 160 100 100 90 re f\n',
    '0 1 0 rg 32 110 100 96 re f\n1 0 1 rg 160 38 135 65 re f\n',
  ];
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    ...pages.map((_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Resources << >> /Contents ${5 + i} 0 R >>`),
    ...pages.map(commands => `<< /Length ${commands.length} >>\nstream\n${commands}endstream`),
  ];
  objects.forEach((object, index) => { offsets.push(text.length); text += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = text.length;
  text += `xref\n0 ${offsets.length}\n0000000000 65535 f \n` + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  return Buffer.from(text + `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

async function countColors(dataUrl) {
  const image = new Image(); image.src = dataUrl; await image.decode();
  const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
  const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let red = 0, blue = 0, green = 0, magenta = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    if (r > 200 && g < 50 && b < 50) red++;
    if (r < 50 && g < 50 && b > 200) blue++;
    if (r < 50 && g > 200 && b < 50) green++;
    if (r > 200 && g < 50 && b > 200) magenta++;
  }
  return { red, blue, green, magenta, width: canvas.width, height: canvas.height };
}

function assertPage(colors, number) {
  const { red, blue, green, magenta } = colors;
  const [expectedA, expectedB, otherA, otherB] = number === 1 ? [red, blue, green, magenta] : [green, magenta, red, blue];
  assert.ok(expectedA > 500 && expectedB > 500 && otherA < 500 && otherB < 500,
    'Expected only the colors of PDF page ' + number + ': ' + JSON.stringify(colors));
}

(async () => {
  const executablePath = process.env.SIYUAN_TEST_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'msedge' }) });
  const report = { passed: [], errors: [] };
  let page;
  try {
    const context = await browser.newContext({ viewport: { width: 1450, height: 1050 }, locale: 'zh-CN', acceptDownloads: true });
    const api = async (route, data = {}) => {
      const result = await (await context.request.post(base + route, { data })).json();
      assert.equal(result.code, 0, route + ': ' + result.msg); return result.data;
    };
    await api('/api/system/loginAuth', { authCode: process.env.SIYUAN_TEST_AUTH_CODE || 'child-cards-isolated-test' });
    assert.equal(path.resolve((await api('/api/system/getWorkspaceInfo')).workspaceDir).toLowerCase(), workspace.toLowerCase(), 'Refuse to write user notes');
    const notebook = (await api('/api/notebook/createNotebook', { name: 'PDF preview pixels ' + Date.now() })).notebook.id;
    page = await context.newPage(); page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.siyuan?.layout?.centerLayout && window.siyuan.ws?.app?.plugins?.some(plugin => plugin.name === 'PageScape'), undefined, { timeout: 30000 });
    await page.locator('[data-key="dialog-changelog"] .b3-dialog__scrim').click({ position: { x: 5, y: 5 }, timeout: 1000 }).catch(() => {});
    const owner = await api('/api/filetree/createDocWithMd', { notebook, path: '/PDF fixture attachments', markdown: 'PDF preview regression fixtures.' });
    const upload = await (await context.request.post(base + '/api/asset/upload', { multipart: { id: owner, 'file[]': { name: 'pdf-preview-two-pages.pdf', mimeType: 'application/pdf', buffer: pdfFixture() } } })).json();
    assert.equal(upload.code, 0, upload.msg);
    const file = Object.values(upload.data.succMap)[0]; assert.match(file, /^assets\//);
    const scene = {
      version: 1, id: crypto.randomUUID(), title: 'PDF 卡片翻页', revision: 'preview-test', updatedAt: Date.now(),
      viewport: { x: 95, y: 65, zoom: 1 }, edges: [],
      nodes: [{ id: 'pdf-preview', kind: 'file', file, name: 'pdf-preview-two-pages.pdf', mediaType: 'pdf', displayTitle: 'PDF 预览', tags: ['论文', '示例'], x: 0, y: 0, width: 450, height: 520, color: 'neutral' }],
    };
    const canvasId = await api('/api/filetree/createDocWithMd', { notebook, path: '/PDF 卡片翻页', markdown: ';;;PageScape/canvas-document\n' + JSON.stringify({ format: 'siyuan-child-cards-canvas', version: 1, scene }) + '\n;;;\n{: custom-scc-canvas="1"}\n' });
    await page.evaluate(id => { void window.siyuan.ws.app.plugins.find(plugin => plugin.name === 'PageScape').openCanvasDocument(id); }, canvasId);
    const canvas = page.locator('.scv-root:visible').last();
    const card = canvas.locator('.scv-node-file');
    const body = card.locator('.scv-media-preview');
    const opener = body.locator('button.scv-pdf-preview[aria-label="打开附件"]');
    const holder = body.locator('.scv-pdf-holder');
    const previous = holder.locator('button[aria-label="上一页"]');
    const next = holder.locator('button[aria-label="下一页"]');
    const checkPage = async number => {
      const alt = number === 1 ? 'PDF 首页预览' : 'PDF 第 2 页预览';
      const preview = opener.locator(`img.scv-pdf-thumbnail[alt="${alt}"][title="第 ${number} 页 · 共 2 页"]`);
      await preview.waitFor({ timeout: 30000 });
      await preview.evaluate(image => image.decode());
      assert.ok(await preview.evaluate(image => image.naturalWidth > 100 && image.naturalHeight > 100));
      const colors = await page.evaluate(countColors, await preview.getAttribute('src'));
      assertPage(colors, number);
      await holder.locator('button[aria-label="上一页"]' + (number === 1 ? ':disabled' : ':enabled')).waitFor({ state: 'attached' });
      await holder.locator('button[aria-label="下一页"]' + (number === 2 ? ':disabled' : ':enabled')).waitFor({ state: 'attached' });
      const [area, image] = await Promise.all([opener.boundingBox(), preview.boundingBox()]);
      assert.ok(area && image && image.x >= area.x - 1 && image.y >= area.y - 1
        && image.x + image.width <= area.x + area.width + 1 && image.y + image.height <= area.y + area.height + 1,
        'The entire PDF page must fit within its clickable preview');
      assert.equal(await card.locator('.scv-node-title').innerText(), 'PDF 预览');
      assert.equal(await card.locator('iframe').count(), 0);
      assert.match(await card.innerText(), /#论文/); assert.match(await card.innerText(), /#示例/);
      return colors;
    };
    await fs.mkdir(path.join(root, '.qa'), { recursive: true });
    await page.mouse.move(0, 0);
    report.firstPage = await checkPage(1);
    assert.equal(await body.getAttribute('aria-busy'), 'false');
    assert.equal((await body.innerText()).trim(), '', 'Successful previews have no text, file path or permanent action row');
    assert.equal(await body.locator('a,.scv-resource-address').count(), 0);
    assert.equal(await next.evaluate(button => button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })), false,
      'Pager should not cover the page before hover or focus');
    report.passed.push('The first PDF page has real image content, title and tags, no persistent explanations and a disabled previous control');
    await page.screenshot({ path: path.join(root, '.qa/canvas-pdf-preview-integration.png') });
    await opener.hover();
    for (const button of [previous, next]) assert.equal(await button.locator('svg').count(), 1);
    await next.click();
    report.secondPage = await checkPage(2);
    await opener.hover();
    await previous.waitFor();
    await card.screenshot({ path: path.join(root, '.qa/canvas-pdf-preview-page-2.png'), animations: 'disabled' });
    report.passed.push('Next renders the green and magenta second page and disables Next at the final page');
    const more = canvas.getByRole('button', { name: /^(更多工具|收起工具)$/ });
    if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
    const download = page.waitForEvent('download', { timeout: 20000 });
    await canvas.getByRole('button', { name: '导出 PNG', exact: true }).click();
    const downloadPath = await (await download).path();
    const bytes = await fs.readFile(downloadPath);
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    report.exportPixels = await page.evaluate(countColors, 'data:image/png;base64,' + bytes.toString('base64'));
    assertPage(report.exportPixels, 2);
    report.passed.push('PNG export retains the current page and excludes the first-page color blocks');
    await fs.writeFile(path.join(root, '.qa/canvas-pdf-preview-export.png'), bytes);
    if (await more.getAttribute('aria-expanded') === 'true') await more.click();
    await opener.hover();
    await previous.click();
    report.returnedPage = await checkPage(1);
    report.passed.push('Previous returns to the red and blue first page with the correct disabled boundary');
    await page.mouse.move(0, 0);
    await holder.locator('.scv-pdf-pager').evaluate(async toolbar => {
      await Promise.all(toolbar.getAnimations().map(animation => animation.finished));
      if (getComputedStyle(toolbar).opacity !== '0') throw new Error('Pager should hide again after leaving the card');
    });
    await opener.focus();
    await page.keyboard.press('PageDown');
    await checkPage(2);
    await opener.locator('img').click();
    const nativeInput = page.locator('.pdf__toolbar input.pageNumber:visible').last();
    await nativeInput.waitFor({ timeout: 15000 });
    await page.waitForFunction(() => [...document.querySelectorAll('.pdf__toolbar input.pageNumber')].some(input =>
      input.offsetWidth > 0 && input.value === '2' && input.max === '2'), undefined, { timeout: 15000 });
    report.nativePage = await nativeInput.inputValue();
    assert.equal(report.nativePage, '2');
    report.passed.push('PageDown on the focused preview opens page two in the native reader when clicked');
    assert.deepEqual(report.errors, []);
    await fs.writeFile(path.join(root, '.qa/canvas-pdf-preview-integration.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  } catch (error) {
    console.error(JSON.stringify(report));
    if (page) console.error((await page.locator('body').innerText().catch(() => '')).slice(-2000));
    throw error;
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
