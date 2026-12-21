const { chromium } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const base = 'http://127.0.0.1:' + (process.env.SIYUAN_TEST_PORT || '6807');
const workspace = path.resolve(root, process.env.SIYUAN_TEST_WORKSPACE || '.test-workspace');
assert.equal(path.dirname(workspace), root, 'Use a test workspace in this checkout');
assert.match(path.basename(workspace), /^\.test-workspace(?:-[a-z0-9-]+)?$/);

(async () => {
  const executablePath = process.env.SIYUAN_TEST_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'msedge' }) });
  const passed = [];
  const output = path.join(root, '.qa'); await fs.mkdir(output, { recursive: true });
  let page;
  try {
    const context = await browser.newContext({ viewport: { width: 1680, height: 1100 }, locale: 'zh-CN', acceptDownloads: true });
    const api = async (route, data = {}) => {
      const result = await (await context.request.post(base + route, { data })).json();
      assert.equal(result.code, 0, route + ': ' + result.msg); return result.data;
    };
    await api('/api/system/loginAuth', { authCode: process.env.SIYUAN_TEST_AUTH_CODE || 'child-cards-isolated-test' });
    assert.equal(path.resolve((await api('/api/system/getWorkspaceInfo')).workspaceDir).toLowerCase(), workspace.toLowerCase(), 'Refuse to change user notes');
    await api('/api/setting/setBazaar', { trust: true, petalDisabled: false });
    await fs.cp(path.join(root, 'dist'), path.join(workspace, 'data/plugins/PageScape'), { recursive: true });
    await api('/api/petal/setPetalEnabled', { packageName: 'PageScape', enabled: true });
    const notebook = (await api('/api/notebook/createNotebook', { name: 'Tags isolation ' + Date.now() })).notebook.id;
    page = await context.newPage();
    const errors = [], externalRequests = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://tags-example.invalid/**', route => { externalRequests.push(route.request().url()); return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Local fixture only</p>' }); });
    const ready = async () => {
      await page.waitForFunction(() => window.siyuan?.layout?.centerLayout && window.siyuan.ws?.app?.plugins?.some(plugin => plugin.name === 'PageScape'), undefined, { timeout: 25000 });
      await page.locator('[data-key="dialog-changelog"] .b3-dialog__scrim').click({ position: { x: 5, y: 5 }, timeout: 1200 }).catch(() => {});
    };
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' }); await ready();
    const source = await api('/api/filetree/createDocWithMd', { notebook, path: '/Tags source ' + Date.now(), markdown: 'Native document used only by the card-tag fixture.' });
    const replacementDoc = await api('/api/filetree/createDocWithMd', { notebook, path: '/Tags replacement ' + Date.now(), markdown: 'Replacement document used only by the card-tag fixture.' });
    const asset = 'assets/canvas-tags-' + Date.now() + '.png';
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2qsAAAAASUVORK5CYII=', 'base64');
    const put = await context.request.post(base + '/api/file/putFile', { multipart: { path: '/data/' + asset, isDir: 'false', file: { name: path.basename(asset), mimeType: 'image/png', buffer: png } } });
    assert.equal((await put.json()).code, 0);
    const geometry = { width: 300, height: 240, color: 'neutral' };
    const scene = {
      version: 1, id: crypto.randomUUID(), title: 'Card tags fixture', revision: 'tags-fixture', updatedAt: Date.now(),
      viewport: { x: 40, y: 60, zoom: 1 }, edges: [],
      nodes: [
        { ...geometry, id: 'note', kind: 'text', text: 'Card tag fixture note', x: 0, y: 0 },
        { ...geometry, id: 'image', kind: 'file', file: asset, name: 'Fixture image.png', mediaType: 'image', x: 330, y: 0 },
        { ...geometry, id: 'doc', kind: 'doc', docId: source, title: 'Native source', x: 660, y: 0 },
        { ...geometry, id: 'link', kind: 'link', url: 'https://tags-example.invalid/', title: 'Web fixture', x: 0, y: 290 },
        { ...geometry, id: 'group', kind: 'group', title: 'Group fixture', x: 350, y: 290 },
        { ...geometry, id: 'unresolved', kind: 'file', file: 'attachments/pending.pdf', name: 'Pending document.pdf', mediaType: 'pdf', unresolved: true, x: 690, y: 290 },
      ],
    };
    const doc = await api('/api/filetree/createDocWithMd', { notebook, path: '/Card tags ' + Date.now(), markdown: ';;;PageScape/canvas-document\n' + JSON.stringify({ format: 'siyuan-child-cards-canvas', version: 1, scene }) + '\n;;;\n{: custom-scc-canvas="1"}\n' });
    const open = async () => { await ready(); await page.evaluate(doc => { void window.siyuan.ws.app.plugins.find(plugin => plugin.name === 'PageScape').openCanvasDocument(doc); }, doc); };
    await open();
    const canvas = () => page.locator('.scv-root:visible').last();
    const card = id => canvas().locator(`.scv-node[data-scv-node-id="${id}"]`);
    const tags = id => card(id).locator('.scv-node-tag');
    const action = async (id, name) => {
      await card(id).locator('.scv-node-header').click({ button: 'right', position: { x: 17, y: 13 } });
      await canvas().getByRole('menuitem', { name, exact: true }).click();
    };
    const editTags = async (id, value) => {
      await action(id, '编辑标签');
      await canvas().getByRole('textbox', { name: '卡片标签（空格或逗号分隔，最多 20 个）', exact: true }).fill(value);
      await canvas().getByRole('button', { name: '确定', exact: true }).click();
    };
    const save = async () => {
      await canvas().getByRole('button', { name: '保存', exact: true }).click();
      await page.waitForFunction(doc => [...window.siyuan.ws.app.plugins.find(plugin => plugin.name === 'PageScape').canvases.values()].some(controller => controller.scene?.id === doc && !controller.dirty && !controller.saveTask), doc, { timeout: 15000 });
    };
    const snapshot = () => page.evaluate(doc => window.siyuan.ws.app.plugins.find(plugin => plugin.name === 'PageScape').canvasStore.load(doc), doc);
    const find = async query => {
      const search = canvas().getByRole('searchbox', { name: '搜索画布', exact: true });
      await search.fill(query); assert.equal(await canvas().locator('.scv-search-result').count(), 1); await search.fill('');
    };
    await canvas().getByRole('button', { name: '适应全部', exact: true }).click();
    const kindLabels = { note: '#便签', image: '#图片', doc: '#文档', link: '#网页', group: '#分组', unresolved: '#PDF' };
    for (const [id, label] of Object.entries(kindLabels)) {
      assert.equal(await card(id).locator('.scv-node-kind').innerText(), label);
      const titleBox = await card(id).locator('.scv-node-title').boundingBox();
      const labelBox = await card(id).locator('.scv-node-labels').boundingBox();
      assert.ok(titleBox && labelBox && labelBox.y >= titleBox.y + titleBox.height - .5, id + ': labels must be below the title');
    }
    passed.push('all five card types show their type labels below the title');

    await editTags('note', '#设备，检修 设备 #设备');
    assert.deepEqual(await tags('note').allTextContents(), ['#设备', '#检修']);
    const perKindTags = { image: '图片资源', doc: '原文引用', link: '网络资料', group: '设备分组', unresolved: '待关联' };
    for (const [id, tag] of Object.entries(perKindTags)) { await editTags(id, '#' + tag); assert.deepEqual(await tags(id).allTextContents(), ['#' + tag]); }
    passed.push('custom tags edit and normalize prefixes, separators and duplicates on all card types');

    await editTags('note', '字'.repeat(41));
    assert.match(await canvas().locator('.scv-status').innerText(), /1 至 40/);
    assert.deepEqual(await tags('note').allTextContents(), ['#设备', '#检修']);
    await editTags('note', Array.from({ length: 21 }, (_, index) => 'tag' + index).join(' '));
    assert.match(await canvas().locator('.scv-status').innerText(), /最多 20/);
    assert.deepEqual(await tags('note').allTextContents(), ['#设备', '#检修']);
    passed.push('invalid tag lengths and excessive tag counts leave existing metadata unchanged');

    const swapDocument = async (nodeId, menuLabel, target) => {
      const targetInfo = await api('/api/block/getBlockInfo', { id: target });
      await action(nodeId, menuLabel);
      const picker = page.getByRole('dialog', { name: '替换文档', exact: true });
      const search = picker.getByRole('searchbox', { name: '搜索思源文档', exact: true });
      await search.fill(target); await search.press('Enter');
      await picker.getByRole('radio', { name: targetInfo.rootTitle, exact: true }).check();
      await picker.getByRole('button', { name: '替换为此文档', exact: true }).click();
      await picker.waitFor({ state: 'hidden' });
    };
    await swapDocument('doc', '替换文档', replacementDoc);
    await save();
    let replaced = (await snapshot()).nodes.find(node => node.id === 'doc');
    assert.equal(replaced.docId, replacementDoc); assert.deepEqual(replaced.tags, ['原文引用']);
    await swapDocument('unresolved', '关联思源文档', source);
    await save();
    replaced = (await snapshot()).nodes.find(node => node.id === 'unresolved');
    assert.equal(replaced.kind, 'doc'); assert.equal(replaced.docId, source); assert.deepEqual(replaced.tags, ['待关联']);
    passed.push('replacing a document and associating an unresolved attachment preserve custom tags');

    await action('note', '清空标签'); assert.equal(await tags('note').count(), 0);
    assert.equal(await card('note').locator('.scv-node-kind').innerText(), '#便签');
    await canvas().getByRole('button', { name: '撤销', exact: true }).click();
    assert.deepEqual(await tags('note').allTextContents(), ['#设备', '#检修']);
    await canvas().getByRole('button', { name: '重做', exact: true }).click(); assert.equal(await tags('note').count(), 0);
    await canvas().getByRole('button', { name: '撤销', exact: true }).click();
    passed.push('clearing tags preserves the type label and supports undo and redo');

    await find('检修'); await find('图片资源');
    await action('note', '自定义标题');
    await canvas().getByRole('textbox', { name: '卡片显示标题（留空恢复默认）', exact: true }).fill('Hidden tag fixture title');
    await canvas().getByRole('button', { name: '确定', exact: true }).click();
    await action('note', '隐藏标题');
    assert.equal(await card('note').locator('.scv-node-title').isVisible(), false);
    assert.deepEqual(await tags('note').allTextContents(), ['#设备', '#检修']);
    await find('检修'); await find('Hidden tag fixture title');
    passed.push('tag search works while hidden titles preserve both custom tags and title search');

    await action('note', '复制所选');
    await canvas().locator('.scv-stage').click({ button: 'right', position: { x: 12, y: 12 } });
    await canvas().getByRole('menuitem', { name: '粘贴画布节点', exact: true }).click();
    await save();
    const copied = (await snapshot()).nodes.filter(node => node.kind === 'text' && node.text === 'Card tag fixture note');
    assert.equal(copied.length, 2);
    for (const node of copied) { assert.deepEqual(node.tags, ['设备', '检修']); assert.equal(node.titleHidden, true); }
    assert.notEqual(copied[0].id, copied[1].id);
    passed.push('copy and paste preserve tags and title visibility with independent node IDs');

    const more = canvas().getByRole('button', { name: /^(更多工具|收起工具)$/ });
    if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
    const pendingDownload = page.waitForEvent('download');
    await canvas().getByRole('button', { name: '导出 .canvas', exact: true }).click();
    const exported = JSON.parse(await fs.readFile(await (await pendingDownload).path(), 'utf8'));
    assert.deepEqual(exported.nodes.find(node => node.id === 'note')['x-siyuan-child-cards'].tags, ['设备', '检修']);
    for (const [id, tag] of Object.entries(perKindTags)) assert.deepEqual(exported.nodes.find(node => node.id === id)['x-siyuan-child-cards'].tags, [tag]);
    passed.push('JSON Canvas export includes tags for every card type');

    await save(); await page.reload({ waitUntil: 'domcontentloaded' }); await open();
    await card('note').waitFor();
    assert.deepEqual(await tags('note').allTextContents(), ['#设备', '#检修']);
    assert.equal(await card('note').locator('.scv-node-title').isVisible(), false);
    for (const [id, tag] of Object.entries(perKindTags)) assert.deepEqual(await tags(id).allTextContents(), ['#' + tag]);
    const restored = (await snapshot()).nodes.filter(node => node.kind === 'text' && node.text === 'Card tag fixture note');
    assert.equal(restored.length, 2); for (const node of restored) assert.deepEqual(node.tags, ['设备', '检修']);
    passed.push('native document save and reload preserve tags and copied nodes');
    assert.ok(externalRequests.length > 0 && externalRequests.every(url => url === 'https://tags-example.invalid/'));
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(output, 'canvas-tags-result.json'), JSON.stringify({ passed, errors }, null, 2));
    await page.screenshot({ path: path.join(output, 'canvas-tags.png') });
    console.log(`Canvas card tags integration: ${passed.length} passed`);
  } catch (error) {
    if (page) await page.screenshot({ path: path.join(output, 'canvas-tags-failure.png') }).catch(() => {});
    throw error;
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
