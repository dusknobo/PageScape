const { chromium } = require('playwright');
const { build } = require('esbuild');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');

(async () => {
  const bundle = await build({
    entryPoints: [path.join(root, 'src/canvas/navigation.ts')], bundle: true,
    format: 'iife', globalName: 'CanvasNavigationTest', platform: 'browser', target: 'es2022', write: false,
  });
  const executablePath = process.env.SIYUAN_TEST_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'msedge' }) });
  const passed = [];
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => route.abort());
    await page.setContent('<main id="root"><div id="stage" tabindex="0" style="width:900px;height:620px"></div></main>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(() => {
      const element = document.getElementById('root');
      const geometry = { x: 0, y: 0, width: 300, height: 200, color: 'neutral' };
      window.navigationFocused = [];
      window.navigationScene = {
        version: 1, id: 'navigation-fixture', title: 'Navigation fixture', revision: 'fixture', updatedAt: 1,
        viewport: { x: 0, y: 0, zoom: 1 }, edges: [],
        nodes: [
          { ...geometry, id: 'note', kind: 'text', text: '便签正文 Body', displayTitle: '设备记录 Alpha' },
          { ...geometry, id: 'hidden-note', kind: 'text', text: '隐藏便签正文 Keep', displayTitle: '检修记录 Beta', titleHidden: true },
          { ...geometry, id: 'image', kind: 'file', file: 'assets/abc123.png', name: 'abc123.png', mediaType: 'image', displayTitle: '设备结构图 Gamma' },
          { ...geometry, id: 'hidden-image', kind: 'file', file: 'assets/def456.png', name: 'def456.png', mediaType: 'image', displayTitle: '管束总图 Delta', titleHidden: true },
          { ...geometry, id: 'legacy-note', kind: 'text', text: '旧便签 Legacy' },
          { ...geometry, id: 'legacy-image', kind: 'file', file: 'assets/ghi789.png', name: 'ghi789.png', mediaType: 'image' },
          { ...geometry, id: 'doc', kind: 'doc', docId: '20261212120000-abcdefg', title: '参考文档' },
        ],
      };
      window.navigation = CanvasNavigationTest.createCanvasNavigation(element, document.getElementById('stage'), {
        focus: id => window.navigationFocused.push(id), center() {}, text: id => id === 'doc' ? '预览关键字 Preview' : '',
      });
      element.append(window.navigation.controls);
      window.navigation.update(window.navigationScene, window.navigationScene.nodes);
    });
    const search = page.getByRole('searchbox', { name: '搜索画布', exact: true });
    const results = page.locator('.scv-search-result');
    const find = async query => { await search.fill(''); await search.fill(query); return results.allTextContents(); };
    const check = async (name, test) => { await test(); passed.push(name); };

    await check('visible custom titles are searchable', async () => {
      assert.deepEqual(await find('设备结构图'), ['设备结构图 Gamma']);
      assert.deepEqual(await find('设备记录'), ['设备记录 Alpha']);
    });
    await check('hidden image and note titles remain searchable without revealing them in result labels', async () => {
      assert.deepEqual(await find('管束总图'), ['def456.png']);
      assert.deepEqual(await find('检修记录'), ['隐藏便签正文 Keep']);
    });
    await check('original filenames and note contents remain searchable', async () => {
      assert.deepEqual(await find('def456.png'), ['def456.png']);
      assert.deepEqual(await find('便签正文 Body'), ['设备记录 Alpha']);
    });
    await check('legacy nodes without presentation fields remain searchable', async () => {
      assert.deepEqual(await find('旧便签'), ['旧便签 Legacy']);
      assert.deepEqual(await find('ghi789'), ['ghi789.png']);
    });
    await check('custom title matching is case insensitive', async () => {
      assert.deepEqual(await find('gAmMa'), ['设备结构图 Gamma']);
      assert.deepEqual(await find('dElTa'), ['def456.png']);
    });
    await check('hidden-title result still focuses its original node on Enter', async () => {
      await find('管束总图'); await search.press('Enter');
      assert.equal(await page.evaluate(() => window.navigationFocused.at(-1)), 'hidden-image');
      assert.equal(await page.locator('.scv-search-results').isVisible(), false);
    });
    await check('changing title visibility refreshes an open query without another input event', async () => {
      await find('设备结构图');
      await page.evaluate(() => {
        window.navigationScene.nodes.find(node => node.id === 'image').titleHidden = true;
        window.navigation.update(window.navigationScene, window.navigationScene.nodes);
      });
      await page.waitForFunction(() => document.querySelector('.scv-search-result')?.textContent === 'abc123.png');
      assert.equal(await search.inputValue(), '设备结构图');
    });
    await check('clearing a custom title removes its obsolete search term', async () => {
      await page.evaluate(() => {
        delete window.navigationScene.nodes.find(node => node.id === 'image').displayTitle;
        window.navigation.update(window.navigationScene, window.navigationScene.nodes);
      });
      assert.deepEqual(await find('设备结构图'), []);
      assert.deepEqual(await find('abc123.png'), ['abc123.png']);
    });
    await check('document IDs and loaded preview text remain searchable', async () => {
      assert.deepEqual(await find('20261212120000-abcdefg'), ['参考文档']);
      assert.deepEqual(await find('preview'), ['参考文档']);
    });
    assert.deepEqual(errors, []);
    const output = path.join(root, '.qa'); await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, 'canvas-navigation-result.json'), JSON.stringify({ passed, errors }, null, 2));
    console.log(`Canvas navigation regression: ${passed.length} passed`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
