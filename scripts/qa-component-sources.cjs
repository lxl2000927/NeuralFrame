const { launchFixture } = require('../test/fixtures/launch-electron.cjs');
const { expect } = require('@playwright/test');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {RuntimePayload}=require('../src/core/runtime-payload');
const {DEFINITIONS}=require('../src/core/component-definitions');
const {componentCompatibility}=require('../src/core/component-compatibility');
const root = path.resolve(__dirname, '..');
const output=process.env.NEURALFRAME_QA_OUT;
if(output)fs.mkdirSync(output,{recursive:true});
const bundled=Object.keys(DEFINITIONS).filter(id=>DEFINITIONS[id].internal).map(component=>{
 const pkg={id:'qa-'+component,component,source:'已适配组件缓存',present:true,version:'1.0',files:[]};
 return {...pkg,compatibility:componentCompatibility(pkg)};
});
const snapshot={root:'QA',warnings:[],definitions:DEFINITIONS,packages:bundled,
 runtimePacks:new RuntimePayload(path.join(root,'qa-output','sources-readonly')).list(),
 updates:{checkedAt:null,errors:[],candidates:[]}};
async function checkComponentDetails(p,catalog) {
 const external=Object.keys(DEFINITIONS).filter(id=>!DEFINITIONS[id].internal);
 const groups=catalog.locator('tbody[data-component]');
 await expect(groups).toHaveCount(external.length);
 const visibleIds=()=>groups.evaluateAll(rows=>rows.map(row=>row.dataset.component));
 assert.deepEqual((await visibleIds()).sort(),external.sort());
 const toggle=catalog.locator('.component-internal-toggle');
 await toggle.click();
 await expect(groups).toHaveCount(Object.keys(DEFINITIONS).length);
 const ids=await visibleIds();
 assert.deepEqual([...ids].sort(),Object.keys(DEFINITIONS).sort());
 const viewport=p.viewportSize();
 await p.setViewportSize({width:960,height:640});
 const drawer=p.locator('.component-drawer');
 const first=catalog.locator('.component-name').first();
 await first.scrollIntoViewIfNeeded();
 const offset=()=>catalog.evaluate(el=>el.closest('.page-scroll').scrollTop);
 const origin=await offset();
 await first.click();
 for(const [index,id] of ids.entries()){
  if(index)await p.keyboard.press('Alt+ArrowDown');
  await expect(drawer.getByRole('heading',{name:DEFINITIONS[id].name,exact:true})).toBeVisible();
  const metrics=await drawer.evaluate(panel=>{
   const body=panel.querySelector('.component-drawer-body');
   const fields=selector=>Array.from(body.querySelectorAll(selector),e=>e.textContent.trim());
   const next=body.querySelector('.component-verdict-facts > div:last-child');
   return {
    facts:fields('.component-essentials dd'),decision:fields('.component-verdict-facts dd'),
    scope:fields('.component-dependencies p'),scroll:body.scrollTop,
    overflow:body.scrollWidth-body.clientWidth,
    next:next.getBoundingClientRect().bottom-body.getBoundingClientRect().bottom,
   };
  });
  if(DEFINITIONS[id].internal){
   await expect(drawer.locator('.component-download-note')).toHaveText('随软件维护，无需单独下载。');
   await expect(drawer.locator('.component-action')).toHaveAttribute('title','随软件维护，无需单独下载。');
   await expect(drawer.locator('.component-action button')).toHaveCount(0);
  }
  assert.equal(metrics.facts.length,4,id);
  assert.equal(metrics.decision.length,3,id);
  assert.ok(metrics.scope.length>=2 && [...metrics.facts,...metrics.decision,...metrics.scope].every(Boolean),id);
  assert.ok(metrics.scroll===0 && metrics.overflow<=1 && metrics.next<=1,'Compact details: '+id);
 }
 await p.keyboard.press('Escape');await expect(drawer).toHaveCount(0);

 await expect(first).toBeFocused();
 await expect.poll(async()=>Math.abs(await offset()-origin)).toBeLessThan(2);
 await toggle.click();await expect(groups).toHaveCount(external.length);
 const query=catalog.getByRole('searchbox',{name:'搜索组件'});
 for(const [text,id] of [['F7 性能监控','localization'],['F8 叠加层','overlay']]){
  await query.fill(text);
  await expect.poll(visibleIds).toEqual([id]);
 }
 await query.fill('');await expect(groups).toHaveCount(external.length);
 await p.setViewportSize({width:1440,height:900});
 const addon=catalog.locator('tbody[data-component="anr-addon"] .component-name').first();
 await addon.scrollIntoViewIfNeeded();
 await expect.poll(()=>p.evaluate(()=>{
  const head=document.querySelector('.component-list thead').getBoundingClientRect();
  const content=document.querySelector('.app-content').getBoundingClientRect();
  return Math.abs(head.top-content.top);
 })).toBeLessThan(2);
 await addon.click();
 const dependency=drawer.locator('.component-dependencies');
 await expect(dependency).toContainText('OptiScaler.ini');
 const version=await drawer.locator('.component-essentials strong').innerText();
 if(version==='B20'){
  await expect(dependency.locator('.component-build-summary')).toContainText('FP16 scRGB HDR');
  await expect(dependency.locator('.component-build-summary')).toContainText('3840×2160');
 }
 await dependency.locator('.component-peer').click();
 await expect(drawer.getByRole('heading',{name:DEFINITIONS.anr.name,exact:true})).toBeVisible();
 await expect(drawer.locator('.component-drawer-close')).toBeFocused();
 if(snapshot.runtimePacks.some(pack=>pack.component==='anr'&&pack.version===version))
  await expect(drawer.locator('.component-essentials strong')).toHaveText(version);
 await p.keyboard.press('Escape');await expect(drawer).toHaveCount(0);
 await expect(addon).toBeFocused();
 if(version==='B20'){
  const search=catalog.getByRole('searchbox',{name:'搜索组件'});
  await search.fill('scRGB HDR');
  await expect(catalog.locator('.component-list')).toHaveAttribute('aria-busy','false');
  await expect(catalog.locator('tbody[data-component="anr-addon"] tr[data-version-id]')).toHaveCount(1);
  await addon.click();
  await dependency.locator('.component-peer').click();
  await expect(catalog.locator('tbody[data-component="anr"] tr[data-selected]')).toHaveCount(1);
  await p.keyboard.press('Escape');await expect(drawer).toHaveCount(0);
  await expect(search).toHaveValue('scRGB HDR');await expect(addon).toBeFocused();
  await search.fill('');
  await expect(groups).toHaveCount(external.length);
 }
 await p.setViewportSize(viewport || {width:1280,height:800});
}
(async()=>{
 const { app, close } = await launchFixture();
 try{
  const p=await app.firstWindow();p.setDefaultTimeout(15000);const errors=[];
  p.on('pageerror',error=>errors.push(error.message));
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
  await p.evaluate(value=>window.qa.setComponentStatusFixture(value),snapshot);
  await p.getByRole('navigation').getByRole('button',{name:'组件',exact:true}).click();
  const catalog=p.locator('.component-catalog');
  await checkComponentDetails(p,catalog);
  await catalog.getByRole('button',{name:'筛选',exact:true}).click();
  const filter=catalog.getByRole('combobox',{name:'来源筛选'});
  await filter.click();
  const options=await p.locator('.select-popup [role="option"]').allTextContents();
  await p.keyboard.press('Escape');
  assert.ok(!options.includes('lxl2000927/NeuralFrame'));
  for(const [id,source] of [
   ['nr-3108','SmarterGamers/SmarterGamers-DLSS5-Swapper'],['sr-baseline','NVIDIA/DLSS'],
   ['sl-baseline','NVIDIA-RTX/Streamline'],['renodx-nr','clshortfuse/renodx'],
   ['renodx-multipass','RankFTW/rhi-repo'],['feeder','jlrouzies-fr/DLSS5-Feeder'],
   ['reshade','crosire/reshade'],['mfg-renodx','mavismmg/MFGAdaUnlock-RenoDx'],
   ['mfg-universal','dashdogy/MFG-Unlocker'],['xemfg-intel','Intel XeSS SDK 3.0.2'],['encore','SilyNoMeta/rtx-encore']]){
   assert.ok(options.includes(source),source+' filter');await filter.click();await p.getByRole('option',{name:source,exact:true}).click();
   const row=catalog.locator(`[data-version-id="runtime:${id}"]`);
   await expect(row).toBeVisible();await expect(row.locator('.component-source')).toContainText(source);
   await row.locator('.component-status').click();const drawer=p.locator('.component-drawer');
   await expect(drawer.locator('.component-source-detail').filter({hasText:source})).toBeVisible();
   if(id==='mfg-universal')await expect(drawer.locator('.component-detail-purpose')).toContainText(/AMD、Intel 和 NVIDIA.*DLSS-G.*需要兼容的 NVIDIA/);
   if(id==='xemfg-intel'){
    await expect(drawer.locator('.component-detail-purpose')).toContainText('Intel XeFG 帧生成与 XeLL 低延迟运行库');
    await expect(drawer.getByText(/独立 XeMFG 将 Intel XeSS SDK 3\.0\.2 与所选的 MFG Unlocker 配套使用/)).toBeVisible();
    await drawer.locator('.component-source-detail').getByRole('button',{name:source,exact:true}).click();
    assert.equal(await p.evaluate(()=>window.qa.audit().projectLink.componentSource),'https://github.com/intel/xess/releases/tag/v3.0.2');
   }
   assert.ok(!(await drawer.innerText()).includes('lxl2000927/NeuralFrame'));
   assert.equal(await drawer.getByRole('button',{name:'配套包发布页',exact:true}).count(),0);
   if(output&&id==='renodx-nr')await p.screenshot({path:path.join(output,'upstream-details.png'),animations:'disabled'});
   await p.keyboard.press('Escape');await expect(drawer).toHaveCount(0);
  }
  await filter.click();await p.locator('.select-popup [role="option"][data-value="all"]').click();await catalog.getByRole('button',{name:'筛选',exact:true}).click();
  assert.ok(!(await catalog.innerText()).includes('lxl2000927/NeuralFrame'));
  assert.ok(!(await catalog.innerText()).includes('自动匹配'));
  const primary=catalog.locator('[data-version-id="runtime:sm86-043-bugfix2-stock"]');
  await expect(primary.locator('.component-source')).toContainText('作者发布');
  await primary.locator('.component-status').click();
  const original=p.locator('.component-drawer');
  await expect(original.locator('.component-source-detail')).toContainText('项目与下载');
  await original.getByRole('button',{name:'sdli1995/dlssg_for_sm86',exact:true}).click();
  assert.equal(await p.evaluate(()=>window.qa.audit().projectLink.componentSource),
    'https://github.com/sdli1995/dlssg_for_sm86/releases/tag/0.4.3-bugfix2');
  await p.keyboard.press('Escape');await expect(original).toHaveCount(0);
  await primary.locator('.component-history-toggle').click();
  for (const id of ['sm86','sm86-043','sm86-043-bugfix2'])
    await expect(catalog.locator(`[data-version-id="runtime:${id}"]`)).toHaveCount(0);
  await catalog.locator('[data-version-id="runtime:sm86-042-stock"]').locator('.component-status').click();
  const pipoNote=p.locator('.component-drawer .component-project-evidence');
  await expect(pipoNote.getByText('独立分支 Pipo sm86-10',{exact:true})).toBeVisible();
  await expect(pipoNote.getByText('仅收录发布资料',{exact:true})).toBeVisible();
  await pipoNote.getByRole('button',{name:'Pipo sm86-10 作者发布说明',exact:true}).click();
  assert.equal(await p.evaluate(()=>window.qa.audit().projectLink.componentSource),
    'https://github.com/pipotoufikxyz-lgtm/dlssg_for_sm86-MFG-version/releases/tag/sm86-10');
  await p.keyboard.press('Escape');
  assert.equal(await catalog.locator('[data-version-id*="pipo"]').count(),0);
  if(output)await p.screenshot({path:path.join(output,'upstream-catalog.png')});
  await catalog.getByRole('radiogroup',{name:'组件分类'}).getByRole('radio',{name:/^帧生成/}).click();
  await catalog.getByRole('searchbox',{name:'搜索组件'}).fill('AMD XeFG');
  // Input commits before the deferred results. Wait for the list and any exiting rows.
  await expect(catalog.locator('.component-list')).toHaveAttribute('aria-busy','false');
  await expect.poll(()=>catalog.locator('[data-version-id]').evaluateAll(rows=>
    rows.map(row=>row.dataset.versionId).sort())).toEqual(['runtime:mfg-universal','runtime:xemfg-intel']);
  assert.equal((await p.evaluate(()=>window.qa.audit())).requests.length,0);
  await p.getByRole('navigation').getByRole('button',{name:'设置',exact:true}).click();
  await p.getByRole('combobox',{name:'语言',exact:true}).click();
  await p.getByRole('option',{name:'English',exact:true}).click();
  await p.getByRole('navigation').getByRole('button',{name:'Components',exact:true}).click();
  await catalog.locator('[data-version-id="runtime:xemfg-intel"]').locator('.component-status').click();
  const drawer=p.locator('.component-drawer');
  await expect(drawer.getByRole('heading',{name:'Intel XeSS Frame Generation and XeLL',exact:true})).toBeVisible();
  await expect(drawer.getByText(/Standalone XeMFG pairs Intel XeSS SDK 3\.0\.2 with the selected MFG Unlocker build/)).toBeVisible();
  await expect(drawer.locator('.component-project-evidence')).not.toContainText(/[\u4e00-\u9fff]/);
  if(output)await drawer.screenshot({path:path.join(output,'xemfg-intel-library-en.png'),animations:'disabled'});
  await p.keyboard.press('Escape');
  await p.evaluate(items=>{
    window.qa.setGraphicsEvidence('D:\\QA\\Game',{hasXeMfgDlssSrDx12:true});
    window.qa.setPendingDownloads(items);
  },snapshot.runtimePacks
   .filter(pack=>['mfg-universal','xemfg-intel'].includes(pack.id)).map(({name,size})=>({name,size})));
  await p.getByRole('navigation').getByRole('button',{name:'Games',exact:true}).click();
  await p.getByRole('radio',{name:/Standalone XeMFG/}).click();
  await p.getByRole('button',{name:'Preview frame generation settings',exact:true}).click();
  const modal=p.getByRole('dialog');await expect(modal.getByRole('heading',{name:'Prepare components'})).toBeVisible();
  await expect(modal.getByRole('listitem').filter({hasText:'MFG Unlocker 1.7.2'})).toBeVisible();
  await expect(modal.getByRole('listitem').filter({hasText:'Intel XeSS Frame Generation and XeLL'})).toBeVisible();
  await modal.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.deepEqual(errors,[]);
  console.log('Component upstream UI: bundled and external details, source filters, version-specific AMD/XeFG search, Intel SDK details and English game preparation passed.');
 }finally{await close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
