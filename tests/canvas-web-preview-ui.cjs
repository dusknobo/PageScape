const { chromium } = require('playwright');
const { build } = require('esbuild');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
(async () => {
  const bundle = await build({ stdin: { contents: "export {createNativeWebPreview} from './src/canvas/web-preview'; export {canvasPng} from './src/canvas/view-export';", resolveDir: root, loader: 'ts' },
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'WebPreviewTest', external: ['@electron/remote'], target: 'es2022' });
  const executablePath = process.env.SIYUAN_TEST_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'msedge' }) });
  const passed = [];
  try {
    const page = await browser.newPage(); const requests = [], errors = [];
    page.on('request', request => requests.push(request.url())); page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => route.abort());
    await page.setContent('<div id="world"></div>');
    await page.evaluate(() => {
      const create = document.createElement.bind(document);
      window.testState = { closed: 0, stopped: 0, capability: true, version: 1, partition: 'pagescape-web-test', options: null };
      document.createElement = function(name, options) {
        const element = create(name, options);
        if (name === 'webview' && testState.capability) Object.assign(element, { stop() { testState.stopped++; }, async loadURL() {}, getWebContentsId() { return 9; } });
        return element;
      };
      window.siyuan = { config: { system: { dataDir: 'fixture-data' } } };
      window.require = name => {
        if (name !== '@electron/remote') throw Error('Unexpected remote import');
        return { getCurrentWebContents: () => ({id: 42}), require(id) {
          if (id === 'node:path') return {join: (...parts) => parts.join('/')};
          if (id !== 'fixture-data/plugins/PageScape/native-web-session.cjs') throw Error('Untrusted helper path');
          return {VERSION: testState.version, createWebSession(options) { testState.options = options; return {partition: testState.partition, async close() { testState.closed++; }}; }};
        }};
      };
    });
    await page.addScriptTag({content: bundle.outputFiles[0].text});
    const attrs = await page.evaluate(() => {
      window.abortPreview = new AbortController(); window.messages = [];
      window.preview = WebPreviewTest.createNativeWebPreview('https://fixture.example/', abortPreview.signal, text => messages.push(text));
      document.getElementById('world').append(preview.element);
      return Object.fromEntries([...preview.element.attributes].map(attribute => [attribute.name, attribute.value]));
    });
    assert.equal(attrs.partition, 'pagescape-web-test'); assert.match(attrs.webpreferences, /webSecurity=yes/); assert.match(attrs.webpreferences, /sandbox=yes/);
    for (const attr of ['nodeintegration', 'preload', 'allowpopups', 'disablewebsecurity']) assert.equal(attrs[attr], undefined);
    assert.equal(await page.evaluate(() => testState.options.ownerId), 42);
    passed.push('native guest uses the trusted helper, isolated memory partition and explicit safe preferences');
    const message = await page.evaluate(() => {
      const event = new Event('did-fail-load'); Object.assign(event, {errorCode: -20, isMainFrame: true}); preview.element.dispatchEvent(event);
      preview.element.dispatchEvent(new Event('did-stop-loading')); return messages.at(-1);
    });
    assert.match(message, /未能加载/); passed.push('a failed navigation remains an error after loading stops');
    const exportError = await page.evaluate(async () => {
      try { await WebPreviewTest.canvasPng({nodes: [{kind: 'link',id: 'web',url: 'https://fixture.example',x:0,y:0,width:300,height:200}],edges:[]}, document.getElementById('world'), new AbortController().signal); }
      catch (error) { return error.message; }
    });
    assert.match(exportError, /网页卡片以外/); passed.push('unrelated embedded content is not silently omitted');
    const exported = await page.evaluate(async () => {
      const world = document.getElementById('world');
      const article = document.createElement('article'); article.className = 'scv-node scv-node-link'; article.dataset.scvNodeId = 'web';
      const body = document.createElement('div'); body.className = 'scv-media-preview';
      body.append(preview.element); article.append(body); world.append(article);
      const serialize = XMLSerializer.prototype.serializeToString;
      let xml = '';
      XMLSerializer.prototype.serializeToString = function (node) { return xml = serialize.call(this, node); };
      try {
        const png = await WebPreviewTest.canvasPng({nodes: [{kind: 'link',id: 'web',url: 'https://fixture.example/page',x:0,y:0,width:300,height:200}],edges:[]}, world, new AbortController().signal);
        return {live: preview.element.isConnected, hasGuest: /<(webview|iframe)/i.test(xml), hasUrl: xml.includes('https://fixture.example/page'), png: png.type === 'image/png' && png.size > 50};
      } finally { XMLSerializer.prototype.serializeToString = serialize; }
    });
    assert.deepEqual(exported,{live:true,hasGuest:false,hasUrl:true,png:true}); passed.push('web cards export their original address without cloning or detaching the guest');
    const cleanup = await page.evaluate(async () => { abortPreview.abort(); preview.dispose(); await Promise.resolve(); return {closed:testState.closed,stopped:testState.stopped,guests:document.querySelectorAll('webview').length}; });
    assert.deepEqual(cleanup, {closed:1,stopped:1,guests:0}); passed.push('close and abort dispose the guest and session once');
    const unsupported = await page.evaluate(() => { testState.capability=false; try { WebPreviewTest.createNativeWebPreview('https://fixture.example',new AbortController().signal,()=>{}); } catch(error) { return error.message; } });
    assert.match(unsupported, /未提供/); passed.push('browser and remote-kernel frontends cannot create an unprotected guest');
    const invalid = await page.evaluate(async () => {
      testState.capability=true; testState.partition='persist:not-allowed';
      try { WebPreviewTest.createNativeWebPreview('https://fixture.example',new AbortController().signal,()=>{}); } catch(error) { await Promise.resolve(); return {message:error.message,closed:testState.closed}; }
    });
    assert.match(invalid.message, /会话无效/); assert.equal(invalid.closed,2); passed.push('an invalid persistent session is rejected and closed');
    assert.deepEqual(requests, []); assert.deepEqual(errors, []);
    // Render the real editor in a browser with every network response mocked.
    const viewBundle = await build({entryPoints:[path.join(root,'src/canvas/view.ts')], bundle:true, write:false,
      format:'iife', globalName:'Cards', platform:'browser', external:['@electron/remote'], target:'es2022'});
    const board = await browser.newPage({viewport:{width:1280,height:860}});
    board.on('pageerror', error => errors.push(error.message));
    const loads = [];
    await board.route('**/*', route => {
      const {hostname,pathname} = new URL(route.request().url());
      if (hostname === 'workspace.test' && pathname === '/') return route.fulfill({contentType:'text/html; charset=utf-8',
        body:'<!doctype html><style>body {margin:0} #board {height:850px}</style><div id="board"></div>'});
      if (hostname === 'site.test') {
        loads.push(pathname);
        return route.fulfill({contentType:'text/html; charset=utf-8',body:'<body style="margin:0;background:#edf6ff;color:#25476a;font:18px system-ui;padding:22px"><b>PageScape</b><p>Web preview</p></body>'});
      }
      if (hostname === 'workspace.test' && pathname.startsWith('/assets/')) return route.fulfill({status:204});
      errors.push('Unexpected navigation: ' + hostname + pathname); return route.abort();
    });
    await board.goto('https://workspace.test/');
    await board.addStyleTag({path:path.join(root,'src/canvas/styles.css')});
    await board.addScriptTag({content:viewBundle.outputFiles[0].text});
    await board.evaluate(() => {
      const noop = () => {};
      window.editor = Cards.createCanvasView({element:document.getElementById('board'),inline:true,onChange:noop,onOpenDocument:noop,
        onAddDocument:noop,onImportChildren:noop,onChooseBoard:noop,onNewBoard:noop,onRenameBoard:noop,onSave:noop,
        onReload:noop,onSaveCopy:noop,onRefresh:noop,onDrop:noop,renderPreview:()=>noop});
      window.scene = {version:1,id:'browser-fixture',title:'预览测试',revision:null,updatedAt:Date.now(),viewport:{x:20,y:15,zoom:1},edges:[],
        nodes:[
          {id:'web',kind:'link',url:'https://site.test/visible',title:'网页示例',tags:['示例']},
          {id:'audio',kind:'file',file:'assets/a.mp3',mediaType:'audio',name:'声音'},
          {id:'video',kind:'file',file:'assets/movie.mp4',mediaType:'video',name:'视频'},
          {id:'file',kind:'file',file:'assets/notes.txt',mediaType:'file',name:'文件'},
          {id:'note',kind:'text',text:''},
          {id:'doc',kind:'doc',docId:'20261212000000-aaaaaaa',title:'空白文档'},
          {id:'private',kind:'link',url:'http://127.1:6806/private'},
          {id:'workspace',kind:'link',url:'https://workspace.test/private'},
          {id:'later',kind:'link',url:'https://site.test/later'},
        ].map((node,i)=>({...node,x:i%3*345,y:i===8?3500:Math.floor(i/3)*224,width:320,height:205,color:'neutral'}))};
      editor.setScene(scene); editor.setPreview('20261212000000-aaaaaaa',{preview:{dom:'',eof:true}});
    });
    const card = id => board.locator('[data-scv-node-id="' + id + '"]');
    const web = card('web');
    await web.frameLocator('iframe').getByText('Web preview').waitFor({timeout:6000});
    assert.deepEqual(loads,['/visible']);
    assert.equal(await web.locator('iframe').getAttribute('referrerpolicy'),'no-referrer');
    assert.equal(await web.locator('iframe').getAttribute('sandbox'),'allow-scripts allow-forms');
    assert.equal(await board.locator('iframe').count(),1);
    assert.ok(await web.evaluate(card => {
      const frame=card.querySelector('iframe').getBoundingClientRect(), head=card.querySelector('.scv-node-header').getBoundingClientRect();
      return Math.abs(frame.top-head.bottom)<1 && Math.abs(frame.bottom-card.getBoundingClientRect().bottom)<=1.5;
    }));
    passed.push('visible inline web card fills its body without a click; protected and offscreen URLs are not requested');
    for (const id of ['web','audio','video','file','note','doc']) {
      const content = card(id).locator('.scv-media-preview,.scv-note-reading,.scv-node-preview');
      assert.equal((await content.innerText()).trim(), '', id);
    }
    assert.equal(await board.locator('.scv-media-preview audio[controls],.scv-media-preview video[controls]').count(),2);
    assert.equal(await card('file').locator('a[aria-label="打开附件"] svg').count(),1);
    passed.push('players, attachment icons and empty document and note cards do not show persistent explanations');
    await board.evaluate(() => { scene.nodes[0].width+=5; scene.nodes[0].tags=['标签']; editor.setScene(scene); });
    await web.locator('.scv-node-header').click({button:'right'});
    assert.equal(await board.getByRole('menuitem',{name:'在外部打开'}).getAttribute('href'),'https://site.test/visible');
    assert.deepEqual(loads,['/visible']);
    await board.getByRole('menuitem',{name:'重新加载网页'}).click();
    await web.frameLocator('iframe').getByText('Web preview').waitFor({timeout:6000});
    assert.deepEqual(loads,['/visible','/visible']);
    passed.push('only explicit reload refreshes the web page during resize and label edits');
    await board.evaluate(() => { scene.viewport.y=-3470; editor.setScene(scene); });
    await card('later').frameLocator('iframe').getByText('Web preview').waitFor({timeout:6000});
    assert.deepEqual(loads,['/visible','/visible','/later']);
    await board.evaluate(() => editor.dispose());
    assert.equal(await board.locator('iframe').count(),0);
    assert.deepEqual(errors, []);
    passed.push('panning starts the next web card and disposing the canvas removes all frames');
    await board.close();
    await fs.mkdir(path.join(root,'.qa'),{recursive:true}); await fs.writeFile(path.join(root,'.qa/canvas-web-preview-result.json'),JSON.stringify({passed,errors},null,2));
    console.log(`Native web preview component: ${passed.length} passed`);
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
