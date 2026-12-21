const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium } = require('playwright');

// Reproduce the three real dialog hosts. None inherits from .scv-root.
(async () => {
  const root = path.resolve(__dirname, '..');
  const bundle = await build({
    stdin: { contents: [
      "export { showCanvasReferences } from './src/canvas/references';",
      "export { showTemplateLibrary } from './src/canvas/templates';",
      "export { chooseCanvasReference } from './src/canvas/embed';",
    ].join('\n'), resolveDir:root },
    bundle:true, format:'iife', globalName:'Dialogs', write:false, target:'es2022',
  });
  const executablePath = process.env.SIYUAN_TEST_CHROMIUM;
  const browser = await chromium.launch({headless:true, ...(executablePath ? {executablePath} : {channel:'msedge'})});
  try {
    const page = await browser.newPage({viewport:{width:680, height:360}});
    page.setDefaultTimeout(5000);
    await page.route('**/*', route => route.abort());
    await page.setContent(`<!doctype html><style>
      body { margin:0; background:var(--b3-theme-surface); }
      #tab { position:relative; height:100vh; }
      .scv-root article { background:white; width:78%; height:100%; box-sizing:border-box; padding:34px;
        font:14px/2 Georgia,serif; color:black; }
    </style><main id="tab"><section class="scv-inline scv-doc-card">
      <div class="scv-root"><article>Page 8 of 25<br>${'The readable page behind this dialog should remain visible only outside its borders. '.repeat(9)}</article></div>
    </section></main>`);
    const resources = process.env.SIYUAN_TEST_RESOURCES;
    if (resources) {
      const desktop = path.join(resources,'stage/build/desktop');
      const html = await fs.readFile(path.join(desktop,'index.html'),'utf8');
      for (const [,file] of html.matchAll(/\/stage\/build\/desktop\/(base\.[\da-f]+\.css)/g)) {
        await page.addStyleTag({path:path.join(desktop,file)});
      }
    }
    const theme = async (name, dark) => {
      const css = resources ? await fs.readFile(path.join(resources,'appearance/themes',name,'theme.css'),'utf8')
        : ':root{--b3-theme-background:' + (dark ? '#1e1e1e' : '#fff') + ';--b3-theme-on-background:' + (dark ? '#dadada' : '#222') +
          ';--b3-theme-on-surface:' + (dark ? '#9aa0a6' : '#5f6368') + ';--b3-border-color:' + (dark ? '#484848' : '#e0e0e0') + '}';
      await page.evaluate(({css,dark}) => {
        document.documentElement.dataset.themeMode = dark ? 'dark' : 'light';
        const style = document.getElementById('theme') || document.head.appendChild(document.createElement('style'));
        style.id = 'theme'; style.textContent = css;
      }, {css,dark});
    };
    await theme('daylight', false);
    await page.addStyleTag({path: process.argv[2] || path.join(root,'src/canvas/styles.css')});
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.evaluate(() => {
      window.fetch = async () => Response.json({code:0, data:{notebooks:[]}});
      window.show = (selector, kind) => {
        const anchor = document.querySelector(selector);
        const docId = '20261221010101-abcdefg';
        const options = {signal:new AbortController().signal, pluginName:'PageScape'};
        const store = {list:async () => [], load:async () => ({})};
        if (kind === 'template') Dialogs.showTemplateLibrary(anchor, store, options);
        else if (kind === 'embed') void Dialogs.chooseCanvasReference(anchor, store, options.signal, async () => {});
        else {
          if (kind === 'long') {
            store.list = async () => [{id:'board'}];
            store.load = async () => ({title:'A'.repeat(120), nodes:[{id:'a',kind:'doc',docId}]});
          }
          Dialogs.showCanvasReferences(anchor,store,docId,options);
        }
      };
    });
    const panel = page.locator('.scv-feature-dialog');
    const check = async () => {
      const colors = await panel.evaluate(el => {
        const style = getComputedStyle(el);
        const canvas = getComputedStyle(document.querySelector('.scv-root'));
        const probe = document.createElement('span'); document.body.append(probe);
        probe.style.color = 'var(--b3-theme-on-surface)';
        const muted = getComputedStyle(probe).color; probe.remove();
        return {bg:style.backgroundColor, text:style.color, muted:getComputedStyle(el.querySelector('.scv-feature-status')).color,
          expected:[canvas.backgroundColor,canvas.color,muted], controls:[...el.querySelectorAll('button,input,select')].map(v=>getComputedStyle(v).color),
          width:el.scrollWidth, available:el.clientWidth, border:style.borderTopWidth};
      });
      assert.deepEqual([colors.bg, colors.text, colors.muted], colors.expected);
      assert.ok(colors.controls.every(color => color === colors.text));
      assert.equal(colors.border,'1px');
      assert.ok(colors.width <= colors.available + 1);
    };
    await fs.mkdir(path.join(root,'.qa'),{recursive:true});
    await page.evaluate(() => show('body','empty'));
    await panel.getByText('已打开笔记本中未找到引用').waitFor();
    for (const [name,dark] of [['daylight',false],['midnight',true]]) {
      await theme(name,dark);
      await page.screenshot({path:path.join(root,'.qa','dialog-' + name + '.png')});
      await check();
      // Changing the page beneath the modal must not affect a single interior pixel.
      const inside = await panel.boundingBox();
      const capture = () => page.screenshot({clip:{x:inside.x+14,y:inside.y+14,width:inside.width-28,height:inside.height-28}});
      const before = await capture();
      await page.locator('article').evaluate(el => el.style.visibility='hidden');
      assert.ok(before.equals(await capture()), 'Content underneath leaked through the panel');
      await page.locator('article').evaluate(el => el.style.visibility='');
    }
    await panel.getByText('关闭').click();
    await page.setViewportSize({width:360, height:510});
    for (const [selector,kind] of [['#tab','long'],['.scv-inline','template'],['body','embed']]) {
      await page.evaluate(([anchor,type])=>show(anchor,type),[selector,kind]);
      await check();
      if (kind === 'long') assert.ok(await panel.locator('.scv-reference-results').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await panel.getByRole('button',{name:/^(关闭|取消)$/}).click();
      assert.equal(await panel.count(),0);
    }
    for (const anchor of ['.scv-inline', '#tab']) {
      await page.evaluate(selector=>show(selector,'empty'),anchor);
      await check();
      await panel.getByText('关闭').click();
    }
    console.log('Canvas dialogs passed: opaque light/dark panels, live theme switch, body/tab/inline hosts, long titles, template and embed controls');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
