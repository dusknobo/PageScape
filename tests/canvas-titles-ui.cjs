const { chromium } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const base = 'http://127.0.0.1:' + (process.env.SIYUAN_TEST_PORT || '6807');
const ws = path.resolve(root, process.env.SIYUAN_TEST_WORKSPACE || '.test-workspace');
assert.equal(path.dirname(ws), root);
assert.match(path.basename(ws), /^\.test-workspace(?:-[a-z0-9-]+)?$/);

(async () => {
  const executablePath = process.env.SIYUAN_TEST_CHROMIUM;
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath
      ? { executablePath, args: process.env.SIYUAN_TEST_CHROMIUM_ARGS?.split(' ') }
      : { channel: 'msedge' }),
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 960 }, locale: 'zh-CN', acceptDownloads: true });
    const authCode = process.env.SIYUAN_TEST_AUTH_CODE || 'child-cards-isolated-test';
    const api = async (route, data = {}) => {
      const response = await context.request.post(base + route, { data });
      const result = await response.json();
      assert.equal(result.code, 0, route + ': ' + result.msg);
      return result.data;
    };
    await api('/api/system/loginAuth', { authCode });
    assert.equal(path.resolve((await api('/api/system/getWorkspaceInfo')).workspaceDir).toLowerCase(), ws.toLowerCase(), 'Refuse to change user notes');
    await api('/api/setting/setBazaar', { trust: true, petalDisabled: false });
    await fs.cp(path.join(root, 'dist'), path.join(ws, 'data/plugins/PageScape'), { recursive: true });
    await api('/api/petal/setPetalEnabled', { packageName: 'PageScape', enabled: true });
    const notebook = (await api('/api/notebook/createNotebook', { name: 'Title isolation ' + Date.now() })).notebook.id;
    const page = await context.newPage();
    const ready = async () => {
      await page.waitForFunction(() => window.siyuan?.layout?.centerLayout && window.siyuan.ws?.app?.plugins?.some(p => p.name === 'PageScape'), undefined, { timeout: 25000 });
      await page.locator('[data-key="dialog-changelog"] .b3-dialog__scrim').click({ position: { x: 5, y: 5 }, timeout: 1200 }).catch(() => {});
    };
    // New notebooks need their metadata initialized before the first fixture doc.
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await ready();
    const scene = {
      version: 1, id: 'test-title-cards', title: 'QA title cards', revision: 'qa-rev', updatedAt: Date.now(),
      viewport: { x: 80, y: 65, zoom: 1 }, edges: [],
      nodes: [
        { id: 'note', kind: 'text', text: 'Note contents', x: 0, y: 0, width: 300, height: 200, color: 'neutral' },
        { id: 'image', kind: 'file', file: 'assets/abc123.png', name: 'abc123.png', mediaType: 'image', x: 330, y: 0, width: 300, height: 200, color: 'neutral' },
      ],
    };
    const doc = await api('/api/filetree/createDocWithMd', { notebook, path: '/QA title cards', markdown: ';;;PageScape/canvas-document\n' + JSON.stringify({ format: 'siyuan-child-cards-canvas', version: 1, scene }) + '\n;;;\n{: custom-scc-canvas="1"}\n' });
    const open = async () => {
      await ready();
      await page.evaluate(doc => { void window.siyuan.ws.app.plugins.find(p => p.name === 'PageScape').openCanvasDocument(doc); }, doc);
    };
    await open();
    const canvas = () => page.locator('.scv-root:visible').last();
    const card = id => canvas().locator(`.scv-node[data-scv-node-id="${id}"]`);
    const title = id => card(id).locator('.scv-node-title');
    const find = async (query, label) => {
      const search = canvas().getByRole('searchbox', { name: '搜索画布', exact: true });
      await search.fill(query);
      const results = canvas().locator('.scv-search-result');
      assert.equal(await results.count(), 1);
      assert.equal(await results.innerText(), label);
      await search.fill('');
    };
    const action = async (id, name) => {
      await card(id).locator('.scv-node-header').click({ button: 'right', position: { x: 17, y: 13 } });
      await canvas().getByRole('menuitem', { name, exact: true }).click();
    };
    const rename = async (id, value) => {
      await action(id, '自定义标题');
      await canvas().getByRole('textbox', { name: '卡片显示标题（留空恢复默认）', exact: true }).fill(value);
      await canvas().getByRole('button', { name: '确定', exact: true }).click();
    };
    assert.equal(await title('note').innerText(), '便签');
    assert.equal(await title('image').innerText(), 'abc123.png');
    assert.equal(await card('note').locator('.scv-node-kind').innerText(), '#便签');
    assert.equal(await card('image').locator('.scv-node-kind').innerText(), '#图片');
    await rename('note', '设备记录');
    await rename('image', '管束总图');
    assert.equal(await title('note').innerText(), '设备记录');
    assert.equal(await title('image').innerText(), '管束总图');
    await action('image', '隐藏标题');
    assert.equal(await title('image').isVisible(), false);
    assert.equal(await card('image').getAttribute('aria-label'), '图片卡片');
    assert.equal(await card('image').locator('.scv-node-kind').isVisible(), true);
    await action('note', '隐藏标题');
    await find('管束总图', 'abc123.png');
    await find('设备记录', 'Note contents');
    const more = canvas().getByRole('button', { name: /^(更多工具|收起工具)$/ });
    if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
    const download = page.waitForEvent('download');
    await canvas().getByRole('button', { name: '导出 .canvas', exact: true }).click();
    const data = JSON.parse(await fs.readFile(await (await download).path(), 'utf8'));
    const image = data.nodes.find(node => node.id === 'image');
    assert.equal(image.file, 'assets/abc123.png');
    assert.equal(image['x-siyuan-child-cards'].name, 'abc123.png');
    assert.equal(image['x-siyuan-child-cards'].displayTitle, '管束总图');
    assert.equal(image['x-siyuan-child-cards'].titleHidden, true);
    assert.equal(data.nodes.find(node => node.id === 'note').text, 'Note contents');
    await canvas().getByRole('button', { name: '保存', exact: true }).click();
    await canvas().getByText('已保存', { exact: true }).waitFor({ timeout: 10000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await open();
    await card('image').waitFor();
    assert.equal(await title('image').isVisible(), false);
    assert.equal(await title('note').isVisible(), false);
    await find('管束总图', 'abc123.png');
    await find('设备记录', 'Note contents');
    await action('image', '显示标题');
    assert.equal(await title('image').innerText(), '管束总图');
    await action('image', '恢复默认标题');
    assert.equal(await title('image').innerText(), 'abc123.png');
    await rename('note', '');
    assert.equal(await title('note').innerText(), '便签');
    console.log('Canvas card title, hidden-title search, type badge, export and reload passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
