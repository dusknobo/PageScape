const {chromium}=require('playwright'), fs=require('node:fs/promises'), path=require('node:path'), crypto=require('node:crypto'), assert=require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const base = 'http://127.0.0.1:' + (process.env.SIYUAN_TEST_PORT || '6807');
const ws = path.resolve(root, process.env.SIYUAN_TEST_WORKSPACE || '.test-workspace');
assert.equal(path.dirname(ws), root, 'Use a test workspace in this checkout');
assert.match(path.basename(ws), /^\.test-workspace(?:-[a-z0-9-]+)?$/);
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const get=()=>{let s='%PDF-1.4\n',xs=[0];const t='BT /F1 21 Tf 35 140 Td (PageScape PDF reproduction) Tj ET\n'; const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count 1 /Kids [3 0 R] >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 250] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${t.length} >>\nstream\n${t}endstream`];objs.forEach((v,i)=>{xs.push(s.length);s+=`${i+1} 0 obj\n${v}\nendobj\n`;});const x=s.length; s+='xref\n0 6\n0000000000 65535 f \n'+xs.slice(1).map(i=>String(i).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;return Buffer.from(s);};
(async()=>{
 const pdf=get();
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
 const nb=(await api('/api/notebook/createNotebook',{name:'PDF isolation '+Date.now()})).notebook.id;
 page=await ctx.newPage(); const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.siyuan?.layout?.centerLayout&&window.siyuan.ws?.app?.plugins?.some(p=>p.name==='PageScape'),{timeout:25000});
 await page.locator('[data-key="dialog-changelog"] .b3-dialog__scrim').click({position:{x:5,y:5},timeout:1200}).catch(()=>{});
 const scene={version:1,id:crypto.randomUUID(),title:'PDF upload',revision:'qa-rev',updatedAt:Date.now(),viewport:{x:80,y:65,zoom:1},settings:{snapToGrid:false,snapToObjects:false,readOnly:false},nodes:[],edges:[]};
 const id=await api('/api/filetree/createDocWithMd',{notebook:nb,path:'/PDF upload',markdown:';;;PageScape/canvas-document\n'+JSON.stringify({format:'siyuan-child-cards-canvas',version:1,scene})+'\n;;;\n{: custom-scc-canvas="1"}\n'});
 await page.evaluate(id=>{void window.siyuan.ws.app.plugins.find(p=>p.name==='PageScape').openCanvasDocument(id);},id);
 const ui=()=>page.locator('.scv-root:visible').last();
 const more=async()=>{let b=ui().getByRole('button',{name:/^(更多工具|收起工具)$/}); await b.waitFor({timeout:25000}); if(await b.getAttribute('aria-expanded')!=='true') await b.click();};
 const choose=async(label,payload)=>{await more(); const [fc]=await Promise.all([page.waitForEvent('filechooser'),ui().getByRole('button',{name:label,exact:true}).click()]);await fc.setFiles(payload);};
 const card=async id=>{const c=ui().locator(id?`.scv-node[data-scv-node-id="${id}"]`:'.scv-node');await c.waitFor({timeout:15000});return c;};
 const preview=c=>c.locator('.scv-media-preview');
 const opener=c=>c.locator('button.scv-pdf-preview[aria-label="打开附件"]');
 const menu=()=>ui().locator('.scv-context-menu');
 const external=async c=>{
   await c.locator('.scv-node-header').click({button:'right',position:{x:17,y:13}});
   await menu().waitFor({timeout:3000});
   return menu().locator('a[role="menuitem"]').filter({hasText:/^在外部打开$/});
 };
 const dismiss=async()=>{
   if(await menu().isVisible()) await menu().locator('button:not(:disabled)').first().press('Escape');
   await menu().waitFor({state:'hidden',timeout:3000});
 };
 const measure=async(c,click=false)=>{
   await c.locator('.scv-media-preview[aria-busy="true"]').waitFor({state:'hidden',timeout:9000});
   assert.equal(await c.getByRole('link',{name:'在外部打开',exact:true}).count(),0);
   const link=await external(c);
   try {
     const out={text:await c.innerText(),linkCount:await link.count(),visible:await link.isVisible()};
     if(!out.linkCount) return out;
     out.href=await link.getAttribute('href');out.target=await link.getAttribute('target');
     assert.equal(out.target,'_blank');
     if(!click) return out;
     assert.equal(out.visible,true);
     const href=new URL(out.href,base).href;
     assert.equal(new URL(href).origin,base,'Only navigate to local test attachments');
     const clickResponse=ctx.waitForEvent('response',{predicate:r=>r.url()===href&&r.request().isNavigationRequest(),timeout:2500}).catch(()=>null);
     const popup=page.waitForEvent('popup',{timeout:2500}).catch(()=>null);
     const downloaded=page.waitForEvent('download',{timeout:2500}).catch(()=>null);
     await link.click();
     const [res,pop,dl]=await Promise.all([clickResponse,popup,downloaded]);
     out.click={status:res?.status()??null,mime:res?.headers()['content-type']??null,popup:pop?.url()??null,download:dl?.suggestedFilename()??null};
     if(pop) await pop.close();
     assert.ok(res?.ok()||pop||dl,'Clicking the external menu entry must open the attachment');
     const file=await ctx.request.get(href);const bytes=await file.body();out.get={status:file.status(),mime:file.headers()['content-type'],shaMatch:sha(bytes)===sha(pdf)};
     return out;
   } finally {await dismiss();}
 };
 const payload={name:'qa.pdf',mimeType:'application/pdf',buffer:pdf};
 const requests=[]; page.on('request', req=>requests.push({url:req.url(),range:req.headers().range}));
 await page.route('**/assets/qa-pdf-403.pdf',route=>route.fulfill({status:403}));
 let releaseProbe;
 const gate=new Promise(resolve=>{releaseProbe=resolve;});
 const holdProbe=async route=>{
   if(route.request().headers().range==='bytes=0-0') await gate;
   await route.fallback();
 };
 await page.route('**/assets/*.pdf',holdProbe);
 await choose('添加附件',payload); const upCard=await card();
 try {
   await upCard.locator('.scv-media-preview[aria-busy="true"]').waitFor({state:'attached',timeout:5000});
   assert.equal((await preview(upCard).innerText()).trim(),'');
   assert.equal(await (await external(upCard)).count(),0,'A pending PDF has no external-open menu entry');
   await dismiss();
 } finally {releaseProbe();await page.unroute('**/assets/*.pdf',holdProbe);}
 const up=await measure(upCard,true);
 console.log('UPLOAD',JSON.stringify(up));
 assert.ok(up.linkCount&&up.visible&&up.get.status===200&&up.get.shaMatch);
 const thumbnail=opener(upCard).locator('img[alt="PDF 首页预览"]');
 await thumbnail.waitFor({timeout:25000}); await thumbnail.evaluate(image=>image.decode());
 assert.ok(await thumbnail.evaluate(image=>image.naturalWidth>0&&image.naturalHeight>0));
 assert.equal(await thumbnail.getAttribute('title'),'第 1 页 · 共 1 页');
 assert.equal(await upCard.locator('.scv-pdf-pager').count(),0,'A single-page PDF needs no navigation');
 assert.equal(await preview(upCard).getAttribute('aria-busy'),'false');
 assert.equal((await preview(upCard).innerText()).trim(),'','PDF preview should have no description, visible page count or raw URL');
 assert.equal(await preview(upCard).locator('.scv-resource-address,.scv-pdf-page-count,a').count(),0);
 const thumbBox=await thumbnail.boundingBox();
 const openBox=await opener(upCard).boundingBox();
 assert.ok(thumbBox&&openBox&&thumbBox.x>=openBox.x-1&&thumbBox.y>=openBox.y-1&&thumbBox.x+thumbBox.width<=openBox.x+openBox.width+1&&thumbBox.y+thumbBox.height<=openBox.y+openBox.height+1,'The entire thumbnail must be inside the clickable area');
 await page.screenshot({path:path.join(output,'canvas-pdf-preview-native.png')});
 await more();
 const exportDownload=page.waitForEvent('download');
 await ui().getByRole('button',{name:'导出 PNG',exact:true}).click();
 const exportedPng=await fs.readFile(await (await exportDownload).path());
 assert.equal(exportedPng.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
 await fs.writeFile(path.join(output,'canvas-pdf-preview-export.png'),exportedPng);
 console.log('PDF first-page thumbnail renders in a real SiYuan card and survives PNG export');
 const uploadedPath=new URL(up.href,base).pathname.replace(/^\//,'');
 const nodes=[['obspdf','attachments/qa.pdf'],['samepdf',uploadedPath],['missingpdf','assets/no-such-qa.pdf'],['barepdf','qa.pdf'],['uncertainpdf','assets/qa-pdf-403.pdf'],['remotepdf','https://example.invalid/file.pdf']].map(([id,file],i)=>({id,type:'file',file,x:40+335*(i%2),y:35+265*Math.floor(i/2),width:310,height:220}));
 await choose('导入 .canvas',{name:'PDF import.canvas',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({nodes,edges:[]}))});
 const d=page.locator('.scv-destination:visible');await d.waitFor({timeout:15000});await d.getByLabel('保存到笔记本',{exact:true}).selectOption(nb);await d.getByRole('button',{name:'放在根目录',exact:true}).click();await d.getByRole('button',{name:'保存到这里',exact:true}).click();
 await card('samepdf');
 await ui().getByRole('button',{name:'适应全部',exact:true}).click();
 const imported={};for(const n of nodes) imported[n.id]=await measure(await card(n.id),n.id==='samepdf');
 console.log('IMPORT',JSON.stringify(imported));
 let repair=null;
 if(!imported.obspdf.linkCount){
   const c=await card('missingpdf'), b=c.getByRole('button',{name:'重新关联附件',exact:true});
   await b.waitFor();
   const [fc]=await Promise.all([page.waitForEvent('filechooser'), b.click()]);await fc.setFiles(payload);
   await opener(c).waitFor({timeout:15000});repair=await measure(c,true);console.log('REATTACH',JSON.stringify(repair));
 }
 assert.equal(imported.obspdf.linkCount,0);assert.equal(imported.barepdf.linkCount,0);assert.equal(imported.samepdf.get?.shaMatch,true);
 assert.match(imported.missingpdf.text,/找不到 PDF/);assert.equal(imported.missingpdf.linkCount,0);
 for(const id of ['obspdf','barepdf','missingpdf']) assert.match(imported[id].text,/重新关联附件/);
 const denied=await card('uncertainpdf');
 assert.match(imported.uncertainpdf.text,/暂时无法确认/);
 assert.equal(await preview(denied).getAttribute('aria-busy'),'false');
 assert.equal(imported.uncertainpdf.linkCount,1);
 assert.equal(imported.uncertainpdf.visible,true);
 assert.equal(new URL(imported.uncertainpdf.href,base).pathname,'/assets/qa-pdf-403.pdf');
 const remote=await card('remotepdf');
 assert.equal(await remote.locator('a[aria-label="打开附件"]').getAttribute('href'),'https://example.invalid/file.pdf');
 assert.doesNotMatch(await preview(remote).innerText(),/https?:|点击打开查看|打开附件/);
 assert.equal(requests.some(r=>r.url.startsWith('https://example.invalid/')),false);
 assert.ok(requests.some(r=>r.url.endsWith('/assets/no-such-qa.pdf')&&r.range==='bytes=0-0'));

 assert.equal(repair?.get?.shaMatch,true);
 const localCard=await card('samepdf');
 await opener(localCard).locator('img[alt="PDF 首页预览"]').click();
 await page.getByText('reproduction',{exact:true}).waitFor({timeout:20000});
 assert.deepEqual(errors,[]);
 await fs.writeFile(path.join(output,'canvas-pdf-result.json'),JSON.stringify({
   browser:browser.version(),upload:up,imported,repair,nativePdfText:'PageScape PDF reproduction'
 },null,2));
 console.log('PDF upload, local/broken/unresolved/remote references, 403 fallback, relink and native PDF viewer passed');
 } catch(e){console.error(e);if(page){console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-3500));await page.screenshot({path:path.join(output,'canvas-pdf-failure.png')}).catch(()=>{});}process.exitCode=1;}finally{await browser.close();}
})();
