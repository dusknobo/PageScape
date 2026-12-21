const {chromium}=require('playwright'), fs=require('node:fs/promises'), path=require('node:path'), crypto=require('node:crypto'), assert=require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const base = 'http://127.0.0.1:' + (process.env.SIYUAN_TEST_PORT || '6807');
const ws = path.resolve(root, process.env.SIYUAN_TEST_WORKSPACE || '.test-workspace');
assert.equal(path.dirname(ws), root, 'Use a test workspace in this checkout');
assert.match(path.basename(ws), /^\.test-workspace(?:-[a-z0-9-]+)?$/);
(async()=>{
 const output=path.join(root,'.qa'); await fs.mkdir(output,{recursive:true});
 const executablePath=process.env.SIYUAN_TEST_CHROMIUM;
 const browser=await chromium.launch({headless:true,...(executablePath ? {executablePath,args:process.env.SIYUAN_TEST_CHROMIUM_ARGS?.split(' ')} : {channel:'msedge'})});
 let page;
 try {
 const ctx=await browser.newContext({viewport:{width:1400,height:920},locale:'zh-CN',acceptDownloads:true});
 const authCode=process.env.SIYUAN_TEST_AUTH_CODE || 'child-cards-isolated-test';
 let login=await ctx.request.post(base+'/api/system/loginAuth',{data:{authCode}}); assert.ok(login.ok()); assert.equal((await login.json()).code,0);
 const api=async(route,data={})=>{const response=await ctx.request.post(base+route,{data});const j=await response.json();assert.equal(j.code,0,route+': '+j.msg);return j.data;};
 assert.equal(path.resolve((await api('/api/system/getWorkspaceInfo')).workspaceDir).toLowerCase(),ws.toLowerCase(),'Refuse to change user notes');
 await api('/api/setting/setBazaar',{trust:true,petalDisabled:false});
 await fs.cp(path.join(root,'dist'),path.join(ws,'data/plugins/PageScape'),{recursive:true});
 await api('/api/petal/setPetalEnabled',{packageName:'PageScape',enabled:true});
 const nb=(await api('/api/notebook/createNotebook',{name:'Image isolation '+Date.now()})).notebook.id;
 page=await ctx.newPage(); const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.siyuan?.layout?.centerLayout&&window.siyuan.ws?.app?.plugins?.some(p=>p.name==='PageScape'),{timeout:25000});
 await page.locator('[data-key="dialog-changelog"] .b3-dialog__scrim').click({position:{x:5,y:5},timeout:1200}).catch(()=>{});
 const scene={version:1,id:crypto.randomUUID(),title:'PDF upload',revision:'qa-rev',updatedAt:Date.now(),viewport:{x:80,y:65,zoom:1},settings:{snapToGrid:false,snapToObjects:false,readOnly:false},nodes:[],edges:[]};
 const id=await api('/api/filetree/createDocWithMd',{notebook:nb,path:'/Existing images',markdown:';;;PageScape/canvas-document\n'+JSON.stringify({format:'siyuan-child-cards-canvas',version:1,scene})+'\n;;;\n{: custom-scc-canvas="1"}\n'});
 await page.evaluate(id=>{void window.siyuan.ws.app.plugins.find(p=>p.name==='PageScape').openCanvasDocument(id);},id);
 const ui=()=>page.locator('.scv-root:visible').last();

 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2qsAAAAASUVORK5CYII=', 'base64');
 const keyword='existing-canvas-'+Date.now();
 const name=keyword+'.png';
 const {data:upload}=await (await ctx.request.post(base+'/api/asset/upload',{
   multipart:{id, 'file[]':{name,mimeType:'image/png',buffer:png}},
 })).json();
 const existing=Object.values(upload.succMap)[0];
 assert.match(existing,/^assets\//);
 const writes=[];
 page.on('request', request=>{ if (new URL(request.url()).pathname==='/api/asset/upload') writes.push(request.url()); });
 await ui().getByRole('button',{name:'更多工具',exact:true}).click();
 await ui().getByRole('button',{name:'选择思源已有图片',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'选择思源已有图片',exact:true});
 const search=dialog.getByRole('searchbox');
 assert.equal(await search.inputValue(),'');
 await dialog.getByRole('checkbox',{name:new RegExp(keyword)}).waitFor({timeout:15000});
 await search.fill(keyword+'-no-match');
 await dialog.getByRole('status').filter({hasText:'未找到图片'}).waitFor({timeout:10000});
 await search.fill(keyword);
 await dialog.getByRole('checkbox',{name:new RegExp(keyword)}).check({timeout:15000});
 await dialog.getByRole('button',{name:'添加（1）',exact:true}).click();
 const img=ui().locator('.scv-node-file img');
 await img.evaluate(image=>image.decode());
 assert.equal(await img.getAttribute('src'),'/'+existing);
 const preview=ui().locator('.scv-node-file .scv-media-preview');
 assert.equal((await preview.innerText()).trim(),'','Image previews must not show explanatory text, actions or the raw asset path');
 assert.equal(await preview.locator('.scv-resource-address').count(),0);
 assert.equal(writes.length,0);
 await ui().getByRole('button',{name:'保存',exact:true}).click();
 await page.waitForFunction(id=>{
   const plugin=window.siyuan.ws.app.plugins.find(p=>p.name==='PageScape');
   return [...plugin.canvases.values()].some(c=>c.scene?.id===id&&!c.dirty&&!c.saveTask);
 },id,{timeout:15000});
 const reloaded=await api('/api/block/getChildBlocks',{id});
 const data=reloaded.find(b=>b.type==='custom');
 assert.ok(data);
 const attrs=await api('/api/attr/getBlockAttrs',{id:data.id});
 assert.ok(Object.entries(attrs).some(([key,value])=>key.startsWith('custom-data-assets-scc-')&&value===existing));
 await page.reload({waitUntil:'domcontentloaded'});
 await ui().locator('.scv-node-file img').evaluate(image=>image.decode());
 assert.equal(await ui().locator('.scv-node-file img').getAttribute('src'),'/'+existing);
 assert.equal((await preview.innerText()).trim(),'');
 assert.deepEqual(errors,[]);
 console.log('Existing image picker, rendering, no reupload, native registration and reload passed');
 } catch(e){console.error(e);if(page){console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-3500));}process.exitCode=1;}finally{await browser.close();}
})();
