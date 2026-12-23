const { launchFixture } = require('../test/fixtures/launch-electron.cjs');
const { expect } = require('@playwright/test');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const output=process.env.NEURALFRAME_QA_OUT;if(output)fs.mkdirSync(output,{recursive:true});
const compatibility={kind:'pending',ready:false,assessment:'unsupported'};
const release=(id,extra={})=>({id,component:'mfg-renodx',repo:'mavismmg/MFGAdaUnlock-RenoDx',tag:id,name:'plugin.addon64',size:2048,
 downloadable:true,sha256:'a'.repeat(64),compatibility,...extra});
const snapshot={root:'QA',warnings:[],definitions:{'mfg-renodx':{name:'MFG 解锁插件 · RenoDX'},'dlss-sr':{name:'DLSS SR'}},
 runtimePacks:[{id:'paired-sr',name:'DLSS SR',component:'dlss-sr',version:'3.7',upstreams:[{name:'mavismmg/qa'}],
   downloaded:false,size:512,compatibility:{kind:'route',ready:false,assessment:'route'}}],
 packages:[{id:'cached',component:'mfg-renodx',version:'cached',source:'mavismmg/MFGAdaUnlock-RenoDx',present:true,compatibility}],
 cache:{totalBytes:4096,removableBytes:2048,partialBytes:0,packages:[{id:'cached',component:'mfg-renodx',version:'cached',source:'test',size:2048,removable:true,selected:false,bundled:false,protectedReason:'',at:'2026-01-01T00:00:00Z',lastUsedAt:null}]},
 updates:{checkedAt:new Date().toISOString(),versionSource:'public',indexGeneratedAt:new Date().toISOString(),
 access:{configured:false,available:true},errors:[],candidates:[
  release('invalid',{downloadable:false,size:0,cachedPackageId:'cached'}),
  release('mfg-test',{stale:true,cachedPackageId:'cached',publishedAt:'2026-11-10T12:00:00Z'}),
  release('mfg-second',{sha256:'b'.repeat(64)}),
  release('mfg-third',{sha256:'c'.repeat(64)}),
  release('missing-checksum',{sha256:null,downloadable:false,compatibility:{...compatibility,assessment:'verify'}}),
 ]}};
(async()=>{
 const { app, close } = await launchFixture();
 try{
  const p=await app.firstWindow();p.setDefaultTimeout(15000);const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
  await p.evaluate(value=>window.qa.setComponentStatusFixture(value),snapshot);
  await p.getByRole('navigation').getByRole('button',{name:'组件',exact:true}).click();
  await expect(p.getByText(/公共索引 · 5 条版本记录/)).toBeVisible();
  const sources=p.getByText('下载源设置',{exact:true});
  await sources.click();
  const token=p.getByLabel('GitHub Token（可选）');
  const verify=p.getByRole('button',{name:'验证并保存'});
  await expect(token).toHaveAttribute('type','password');
  await expect(verify).toBeDisabled();
  await token.fill('unsaved');
  await sources.click();
  await expect(token).toHaveCount(0);
  await sources.click();
  await expect(token).toHaveValue('');
  await token.fill('invalid');
  await verify.click();
  await expect(p.locator('.component-access [role=alert]')).toContainText('Token 无效');
  await expect(token).toHaveValue('');
  await token.fill('fixture-read-only');
  await verify.click();
  await expect(p.getByLabel('更换 GitHub Token')).toHaveValue('');
  await expect(p.locator('.component-access')).toContainText('4988/5000');
  assert.equal(await p.evaluate(()=>JSON.stringify([localStorage,sessionStorage,window.qa.audit()]).includes('fixture-read-only')),false);
  await p.getByRole('button',{name:'移除 Token'}).click();
  await expect(token).toHaveValue('');
  await expect(p.locator('.component-access')).not.toContainText('4988/5000');
  const mirror=p.getByRole('textbox',{name:'自定义下载镜像前缀'}),save=p.getByRole('button',{name:'保存下载设置'});
  await mirror.fill('http://invalid.example');await save.click();
  await expect(mirror).toHaveAttribute('aria-invalid','true');
  assert.equal(await p.evaluate(()=>localStorage.getItem('neuralframe.githubMirror')),null);
  await mirror.fill('https://mirror.example/');await p.getByRole('radio',{name:/GitHub 优先/}).check();await save.click();
  await expect(save).toBeDisabled();
  if(process.env.NEURALFRAME_QA_OUT)await p.screenshot({path:path.join(process.env.NEURALFRAME_QA_OUT,'download-sources.png')});
  const catalog=p.locator('.component-catalog');
  await catalog.getByRole('searchbox',{name:'搜索组件'}).fill('mavismmg');
  const cached=catalog.locator('[data-version-id="release:invalid"]');
  await expect(cached.getByRole('button',{name:'校验缓存',exact:true})).toBeEnabled();
  await p.evaluate(()=>window.qa.holdNextUpdateCheck());
  await catalog.getByRole('button',{name:'检查更新',exact:true}).click();
  await expect(catalog.getByRole('button',{name:'取消检查',exact:true})).toBeEnabled();
  await expect(catalog.getByRole('button',{name:'导入',exact:true})).toBeDisabled();
  await expect(cached.getByRole('button',{name:'校验缓存',exact:true})).toBeDisabled();
  await catalog.getByRole('button',{name:'取消检查',exact:true}).click();
  await expect(catalog.getByRole('button',{name:'检查更新',exact:true})).toBeEnabled();
  await p.evaluate(()=>window.qa.holdNextUpdateCheck());
  await catalog.getByRole('button',{name:'检查更新',exact:true}).click();
  await expect(catalog.getByRole('button',{name:'取消检查',exact:true})).toBeEnabled();
  await cached.locator('.component-status').click();const drawer=p.locator('.component-drawer');
  await expect(drawer.locator('.component-download-note')).toContainText('正在检查组件版本');
  await expect(drawer.getByRole('button',{name:'校验缓存',exact:true})).toBeDisabled();
  await p.evaluate(()=>window.qa.releaseUpdateCheck());
  await expect(p.locator('.toast').filter({hasText:'检查完成，组件库未发现新的发布版本。'})).toBeVisible();
  const toastBox=await p.locator('.toast').filter({hasText:'检查完成，组件库未发现新的发布版本。'}).boundingBox();
  const detailBox=await drawer.boundingBox();
  assert.ok(toastBox.x+toastBox.width<=detailBox.x,'The update notice must not cover the component drawer');
  await expect(drawer.getByRole('button',{name:'校验缓存',exact:true})).toBeEnabled();
  await expect(drawer.locator('.component-download-note')).toContainText('仍可校验本地缓存');
  await expect(drawer.getByText(/发布时间：/)).toContainText('2026');
  await expect(drawer.getByRole('heading',{name:'配套依赖与适用路线',exact:true})).toBeVisible();
  await expect(drawer.getByRole('heading',{name:'发布与入库记录',exact:true})).toBeVisible();
  await expect(drawer.locator('.component-detail-section summary')).toHaveCount(0);
  await drawer.getByRole('button',{name:'校验缓存',exact:true}).click();
  await p.waitForFunction(()=>window.qa.audit().libraryDownload==='mfg-test');
  await expect(p.locator('.toast').filter({hasText:'MFG 多帧生成插件 · RenoDX 1.6.0 已入库，NeuralFrame 尚未验证此版本的部署条件。'})).toContainText('DLSS-G');
  assert.equal((await p.evaluate(()=>window.qa.audit())).downloadOptions.priority,'official');
  await p.keyboard.press('Escape');await expect(drawer).toHaveCount(0);
  const firstDownload=cached;
  const secondDownload=catalog.locator('[data-version-id="release:mfg-second"]');
  await p.evaluate(()=>{window.qa.holdLibraryDownload('mfg-test');window.qa.holdLibraryDownload('mfg-second');});
  await firstDownload.getByRole('button',{name:'校验缓存',exact:true}).click();
  await secondDownload.getByRole('button',{name:'加入下载队列',exact:true}).click();
  const queuedButton = row => row.getByRole('button',{name:'排队中 · 取消',exact:true});
  await expect(queuedButton(secondDownload)).toBeEnabled();
  const paired=catalog.locator('[data-version-id="runtime:paired-sr"]');
  const enqueuePaired=paired.getByRole('button',{name:'加入下载队列',exact:true});
  await enqueuePaired.click();
  await queuedButton(paired).click();
  await expect(enqueuePaired).toBeEnabled();
  await enqueuePaired.click();
  await queuedButton(secondDownload).focus();
  await p.keyboard.press('Enter');
  await expect(secondDownload.getByRole('button',{name:'加入下载队列',exact:true})).toBeEnabled();
  await expect(firstDownload.locator('.download-active')).toBeVisible();
  await expect(queuedButton(paired)).toBeEnabled();
  await p.evaluate(()=>window.qa.releaseLibraryDownload('mfg-test'));
  await expect(firstDownload.locator('.download-active')).toHaveCount(0);
  await expect(secondDownload.locator('.download-active')).toHaveCount(0);
  await expect.poll(()=>p.evaluate(()=>window.qa.audit().prepared)).toBe(1);
  assert.equal((await p.evaluate(()=>window.qa.audit())).secondDownloaded,undefined,'A removed queued item must never start');
  const thirdDownload=catalog.locator('[data-version-id="release:mfg-third"]');
  await p.evaluate(()=>{window.qa.holdLibraryDownload('mfg-test');window.qa.holdLibraryDownload('mfg-third');});
  await firstDownload.getByRole('button',{name:'校验缓存',exact:true}).click();
  await secondDownload.getByRole('button',{name:'加入下载队列',exact:true}).click();
  await thirdDownload.getByRole('button',{name:'加入下载队列',exact:true}).click();
  await p.evaluate(()=>window.qa.emitLibraryProgress({stage:'download',name:'MFG Unlocker · RenoDX',loaded:1024,total:0}));
  const current=firstDownload.locator('.download-active');
  const progress=current.getByRole('progressbar',{name:'下载进度'});
  await expect(current).toContainText('下载中');
  await expect(progress).not.toHaveAttribute('value',/.+/);
  await p.evaluate(()=>window.qa.emitLibraryProgress({stage:'download',name:'MFG Unlocker · RenoDX',loaded:2048,total:4096,count:2,overallLoaded:8192,overallTotal:32768,connections:2,source:'GitHub'}));
  await expect(progress).toHaveAttribute('value','25');
  await expect(current).toContainText('2 连接');
  await expect(current).toContainText('GitHub');
  await expect(queuedButton(thirdDownload)).toBeEnabled();
  if(output)await catalog.screenshot({path:path.join(output,'inline-downloads.png'),animations:'disabled'});
  // A multi-package row stays at the aggregate byte count when just one
  // package reports ready. A terminal check never appears for partial work.
  const bounds = () => current.evaluate(node => {
    const rect = node.getBoundingClientRect(), meter = node.querySelector('.progress-meter').getBoundingClientRect();
    return [rect.x,rect.y,rect.width,rect.height,meter.width].map(Math.round);
  });
  const start = await bounds();
  const notice = (stage,index,overallLoaded) => p.evaluate(({stage,index,overallLoaded}) =>
    window.qa.emitLibraryProgress({stage,index,count:2,overallLoaded,overallTotal:32768,
      loaded:stage==='ready'?8192:0,total:8192,name:'MFG Unlocker · RenoDX'}), {stage,index,overallLoaded});
  await notice('ready',1,8192);
  await expect(progress).toHaveAttribute('value','25');
  await expect(current).toContainText('总进度 25%');
  await expect(current.locator('span:first-child svg')).toHaveCount(0);
  await notice('prepare',2,8192);
  await expect(progress).toHaveAttribute('value','25');
  await expect(current).toContainText('准备中');
  await notice('ready',2,32768);
  await expect(progress).toHaveAttribute('value','100');
  await expect(current.getByRole('button')).toHaveCount(0);
  assert.deepEqual(await bounds(),start,'A ready check should not move the meter or adjacent rows');
  await expect(current).toContainText('已就绪');
  await expect(current.locator('span:first-child svg')).toHaveCount(1);
  await queuedButton(secondDownload).click();
  await secondDownload.getByRole('button',{name:'加入下载队列',exact:true}).click();
  await p.evaluate(()=>window.qa.releaseLibraryDownload('mfg-test'));
  await expect(thirdDownload.locator('.download-active')).toHaveCount(1);
  assert.equal(await p.evaluate(()=>window.qa.audit().libraryDownload),'mfg-third');
  await p.evaluate(()=>window.qa.releaseLibraryDownload('mfg-third'));
  await expect(secondDownload.locator('.download-active')).toHaveCount(1);
  await p.evaluate(()=>window.qa.releaseLibraryDownload('mfg-second'));
  await p.waitForFunction(()=>window.qa.audit().secondDownloaded);
  const missing=catalog.locator('[data-version-id="release:missing-checksum"]');
  await expect(missing.getByRole('button',{name:'下载并校验',exact:true})).toBeDisabled();
  await missing.locator('.component-status').click();
  await expect(drawer.locator('.component-download-note')).toContainText('未提供 SHA-256');
  if(output)await p.screenshot({path:path.join(output,'component-download-blocked.png'),animations:'disabled'});
  await p.setViewportSize({width:960,height:800});
  await p.evaluate(()=>document.documentElement.dataset.theme='light');
  const overflow=await drawer.evaluate(el=>({width:el.clientWidth,content:el.scrollWidth}));
  assert.ok(overflow.content<=overflow.width+1,JSON.stringify(overflow));
  if(output)await p.screenshot({path:path.join(output,'component-details-compact.png'),animations:'disabled'});
  await expect(drawer.getByText(/DLSS-G.*原生帧生成输入.*ReShade.*RenoDX/)).toBeVisible();
  await expect(drawer.getByText('暂未收录该构建的测试记录',{exact:true})).toBeVisible();
  await drawer.getByRole('button',{name:'关闭详情'}).click();
  await p.emulateMedia({reducedMotion:'no-preference'});
  const dialogMotion=await p.addStyleTag({content:'.modal[open] { transition-duration: 5s !important; }'});
  await catalog.getByRole('button',{name:'缓存管理',exact:true}).click();
  const cacheDialog=p.getByRole('dialog',{name:'组件缓存管理'});
  await expect(cacheDialog).toBeVisible();
  await expect(cacheDialog).toContainText('手动导入、内置组件、游戏选择和恢复备份会保留');
  // Exercise opening the first filter while the modal is still scaled.
  await cacheDialog.evaluate(async dialog=>{
    const entry=dialog.getAnimations().find(a=>a.transitionProperty==='transform');
    if (!entry) throw Error('Expected the cache dialog entry transition');
    entry.pause();
    await entry.ready;
    entry.currentTime=0;
  });
  const selectCacheFilter=async(label,value)=>{
    const trigger=cacheDialog.getByRole('combobox',{name:label});
    await trigger.click();
    const menu=cacheDialog.getByRole('listbox',{name:label});
    // Measure the settled position before Playwright can scroll a clipped option into view.
    await menu.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    const popup=await menu.boundingBox(), anchor=await trigger.boundingBox();
    assert.ok(popup && anchor && Math.abs(popup.x-anchor.x)<2 &&
      Math.min(Math.abs(popup.y-anchor.y-anchor.height-6),Math.abs(anchor.y-popup.y-popup.height-6))<2,
      label+' menu drifted from its trigger: '+JSON.stringify({popup,anchor}));
    const option=menu.getByRole('option',{name:value,exact:true});
    await expect.poll(()=>option.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })).toBe(true);
    await option.click();
  };
  await selectCacheFilter('缓存组件筛选','MFG 解锁插件 · RenoDX');
  await dialogMotion.evaluate(el=>el.remove());
  await selectCacheFilter('闲置时间','90 天未使用');
  await cacheDialog.getByRole('button',{name:'清理可释放缓存'}).click();
  await expect(cacheDialog).toHaveCount(0);
  assert.equal((await p.evaluate(()=>window.qa.audit())).cacheCleaned,true);
  assert.deepEqual((await p.evaluate(()=>window.qa.audit())).cacheCleanOptions,{component:'mfg-renodx',olderThanDays:90});
  const removeButton=p.getByRole('button',{name:'删除版本',exact:true});
  await removeButton.click();
  const removeDialog=p.getByRole('dialog',{name:'删除版本'});
  await expect(removeDialog.getByRole('checkbox',{name:'OptiScaler · 0.10'})).toBeDisabled();
  await removeDialog.getByRole('checkbox',{name:'OptiScaler · 0.9'}).check();
  await removeDialog.getByRole('checkbox',{name:'XeMFG · 1.7.2'}).check();
  await removeDialog.getByRole('button',{name:'删除所选版本（2）'}).click();
  await expect(removeDialog).toHaveCount(0);
  assert.deepEqual((await p.evaluate(()=>window.qa.audit())).removedVersions,['older','other']);
  await removeButton.click();
  await expect(removeDialog.getByRole('checkbox')).toHaveCount(1);
  await removeDialog.getByRole('button',{name:'取消'}).click();
  // Keep the targeted addition beyond the first page even after newest-first sorting.
  const history=Array.from({length:400},(_,i)=>release('fixed-'+i,{
    version:'1.'+i,tag:'payloads',name:'test-'+i+'.zip',sha256:String(i+10).padStart(64,'0'),
    ...(i===346 && {compatibility:{kind:'route',assessment:'route',ready:false,gameSelectable:true}})
  }));
  const items=history.slice(346,350).map(row=>({component:row.component,repo:row.repo,
    tag:row.tag,version:row.version,assetName:row.name}));
  const recentAdditions={checkedAt:new Date().toISOString(),items};
  const next={...snapshot,updates:{...snapshot.updates,candidates:[...snapshot.updates.candidates,...history],
    recentAdditions,freshAdditions:items}};
  const search=catalog.getByRole('searchbox',{name:'搜索组件'});
  await search.fill('no matching component');
  await p.evaluate(value=>window.qa.setComponentStatusFixture(value),next);
  await catalog.getByRole('button',{name:'检查更新',exact:true}).click();
  const toast=p.locator('.toast').filter({hasText:'1 个组件有新增，共 4 个版本'});
  await expect(toast.getByRole('button',{name:/1\.346.*test-346/})).toBeVisible();
  await expect(toast.getByRole('button',{name:/1\.346.*test-346/})).toContainText('下载后可在游戏页选择');
  await expect(toast.getByRole('button',{name:/1\.347/})).toContainText('未验证');
  if(output)await toast.screenshot({path:path.join(output,'recent-additions-toast.png'),animations:'disabled'});
  const gamesNav=p.getByRole('navigation').getByRole('button',{name:'游戏',exact:true});
  await gamesNav.click();
  await toast.getByRole('button',{name:'查看全部',exact:true}).click();
  const recent=p.getByRole('dialog',{name:'最近新增'});
  await expect(recent.getByRole('listitem')).toHaveCount(4);
  await expect(recent.getByRole('button',{name:/test-346/})).toContainText('下载后可在游戏页选择');
  await expect(recent.getByRole('button',{name:/test-349/})).toContainText('未验证');
  if(output)await recent.screenshot({path:path.join(output,'versions-readiness.png'),animations:'disabled'});
  await recent.getByRole('button',{name:/1\.349.*test-349/}).click();
  await expect(drawer).toContainText('test-349.zip');
  await expect(catalog.locator('tr[data-version-id="release:fixed-349"][data-selected="true"]')).toBeVisible();
  await expect(catalog.locator('tbody[data-component="mfg-renodx"] tr[data-version-id]').first()).toHaveAttribute('data-version-id','release:fixed-346');
  assert.ok(await catalog.locator('tbody[data-component="mfg-renodx"] tr').count() < 20,'deep locate renders a bounded batch');
  await p.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(gamesNav).toBeEnabled();
  await expect(search).toHaveValue('no matching component');
  await search.fill('');
  await expect(catalog.getByText('新增 4 项',{exact:true})).toBeVisible();
  const mfgGroup=catalog.locator('tbody[data-component="mfg-renodx"]');
  await expect(mfgGroup.locator('tr[data-version-id]').first()).toHaveAttribute('data-version-id','release:fixed-346');
  const newerPill=mfgGroup.locator('[data-newer-unverified="release:fixed-399"]');
  await expect(newerPill).toContainText('另有更新未验证：1.399');
  await newerPill.click();
  await expect(drawer).toContainText('test-399.zip');
  await expect(mfgGroup.locator('tr[data-version-id]').first()).toHaveAttribute('data-version-id','release:fixed-346');
  await p.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await mfgGroup.locator('.component-history-toggle').click();
  const partial={...next,updates:{...next.updates,errors:[{provider:'rhi-nr',message:'QA source offline'}],
    freshAdditions:items.slice(-1),recentAdditions:{...recentAdditions,items:items.slice(-1)}}};
  await p.evaluate(value=>window.qa.setComponentStatusFixture(value),partial);
  await p.evaluate(()=>window.qa.holdNextUpdateCheck());
  await catalog.getByRole('button',{name:'检查更新',exact:true}).click();
  await gamesNav.click();
  await p.evaluate(()=>window.qa.releaseUpdateCheck());
  const partialToast=p.locator('.toast').filter({hasText:'发现新版本 · MFG 解锁插件 · RenoDX · 1.349'});
  await expect(partialToast).toContainText('部分来源检查失败');
  await partialToast.getByRole('button',{name:/test-349/}).click();
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText('test-349.zip');
  await p.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await gamesNav.click();
  await p.getByRole('navigation').getByRole('button',{name:'组件',exact:true}).click();
  await p.evaluate(value=>window.qa.setComponentStatusFixture(value),{
    ...partial,updates:{...partial.updates,freshAdditions:[]}
  });
  await catalog.getByRole('button',{name:'检查更新',exact:true}).click();
  await expect(p.locator('.toast').filter({hasText:'部分来源检查失败，请查看组件库中的来源提示。'}).last()).toBeVisible();
  await catalog.locator('[data-recent-additions]').click();
  await expect(recent.getByRole('button',{name:/test-349/})).toBeVisible();
  await recent.getByRole('button',{name:'关闭对话框'}).click();
  const model=release('nr-test',{component:'dlss-nr',version:'3.1',repo:'qa/models',tag:'preview',name:'model.zip'});
  const modelAddition={component:model.component,repo:model.repo,tag:model.tag,version:model.version,assetName:model.name};
  await p.evaluate(value=>window.qa.setComponentStatusFixture(value),{...next,
    definitions:{...next.definitions,'dlss-nr':{name:'QA model'}},
    updates:{...next.updates,candidates:[...next.updates.candidates,model],freshAdditions:[],
      recentAdditions:{checkedAt:recentAdditions.checkedAt,items:[modelAddition]}}});
  await p.getByRole('navigation').getByRole('button',{name:'游戏',exact:true}).click();
  await expect(p.getByRole('tabpanel').getByRole('button',{name:'管理模型',exact:true})).toHaveCount(0);
  await p.getByRole('navigation').getByRole('button',{name:'组件',exact:true}).click();
  await catalog.getByRole('button',{name:'检查更新',exact:true}).click();
  const cachedNotice=p.locator('.toast').filter({hasText:'检查完成，组件库未发现新的发布版本。'}).last();
  await expect(cachedNotice).toBeVisible();
  await cachedNotice.getByRole('button',{name:'查看验证状态'}).click();
  const readiness=p.getByRole('dialog',{name:'组件版本验证状态'});
  await expect(readiness.getByRole('listitem').first()).toBeVisible();
  await readiness.getByRole('button',{name:'关闭对话框'}).click();
  await catalog.locator('[data-recent-additions]').click();
  await expect(recent.getByRole('listitem')).toHaveCount(1);
  await recent.getByRole('button',{name:/QA model.*3\.1/}).click();
  await expect(drawer).toContainText('model.zip');
  await drawer.getByRole('button',{name:'关闭详情'}).click();
  await gamesNav.click();
  const component='renodx-nr', source='RankFTW/rhi-repo';
  const selectable={kind:'selectable',ready:true,gameSelectable:true,assessment:'supported',patchCheck:true};
  const version=(id,number,state,needsArchive=false)=>({
    id,component,provider:'renodx',repo:source,tag:'renodx-dlss5-'+number,version:number,
    name:'renodx-dlss5_'+number+'.zip',size:2048,sha256:'d'.repeat(64),downloadable:true,
    cachedPackageId:'shared-dll',requiresArchiveDownload:needsArchive,compatibility:state
  });
  const approved=version('approved','8.5.1',selectable);
  const pending=version('unchecked','8.5.2',{kind:'pending',assessment:'verify',patchCheck:true},true);
  const rejected=version('denied','8.5.3',{kind:'pending',assessment:'unsupported',patchCheck:true,verificationIssue:'failed'},true);
  await p.evaluate(value=>window.qa.setComponentStatusFixture(value),{...snapshot,
    definitions:{[component]:{name:'RenoDX 神经渲染插件'}},runtimePacks:[],
    packages:[{id:'shared-dll',component,source,version:'8.5.1',present:true,compatibility:selectable}],
    updates:{...snapshot.updates,candidates:[pending,approved,rejected]}});
  await p.getByRole('navigation').getByRole('button',{name:'组件',exact:true}).click();
  await search.fill('8.5');
  const versions=catalog.locator('[data-component="renodx-nr"]');
  await expect(versions.locator('.component-version-label strong')).toHaveText(['8.5.1','8.5.3','8.5.2']);
  const row=id=>versions.locator('[data-version-id="release:'+id+'"]');
  await expect(row('approved').getByRole('button',{name:'游戏页可选',exact:true})).toBeVisible();
  await expect(row('approved').locator('[data-newer-unverified="release:unchecked"]')).toContainText('另有更新未验证：8.5.2');
  await expect(row('unchecked').getByRole('button',{name:'下载后自动核验',exact:true})).toBeVisible();
  await expect(row('unchecked').getByRole('button',{name:'下载并校验',exact:true})).toBeEnabled();
  await expect(row('denied').getByRole('button',{name:'验证未通过',exact:true})).toBeVisible();
  if (output) await versions.screenshot({path:path.join(output,'release-verdicts.png'),animations:'disabled'});
  await search.fill('');
  // Same-number source disambiguation + stale/withdrawn/prerelease cannot steal row 0.
  const optiVerified={kind:'route',assessment:'route',ready:false,gameSelectable:true};
  const optiUnverified={kind:'pending',assessment:'verify',ready:false,patchCheck:true};
  await p.evaluate(value=>window.qa.setComponentStatusFixture(value),{...snapshot,
    definitions:{optiscaler:{name:'OptiScaler'}},runtimePacks:[],packages:[],
    updates:{...snapshot.updates,
      withdrawn:[{provider:'shyvortex-presr',component:'optiscaler',tag:'v0.10.20',packageId:''}],
      candidates:[
        {id:'opti-rtx-16',component:'optiscaler',provider:'optiscaler-presr',repo:'pandaligx/RTX-FG-Manager',tag:'payloads',version:'0.10.16',name:'optiscaler-cn-0.10.16.zip',prerelease:true,size:2048,sha256:'2'.repeat(64),downloadable:true,compatibility:optiVerified},
        {id:'opti-shy-16',component:'optiscaler',provider:'shyvortex-presr',repo:'ShyVortex/OptiScaler-NR-PreSR-MFG',tag:'v0.10.16',version:'0.10.16',name:'OptiScaler-0.10.16.zip',size:2048,sha256:'1'.repeat(64),downloadable:true,compatibility:optiVerified},
        {id:'opti-shy-17',component:'optiscaler',provider:'shyvortex-presr',repo:'ShyVortex/OptiScaler-NR-PreSR-MFG',tag:'v0.10.17',version:'0.10.17',name:'OptiScaler-0.10.17.zip',size:2048,sha256:'3'.repeat(64),downloadable:true,compatibility:optiUnverified},
        {id:'opti-rc-18',component:'optiscaler',provider:'shyvortex-presr',repo:'ShyVortex/OptiScaler-NR-PreSR-MFG',tag:'v0.10.18-rc1',version:'0.10.18-rc1',name:'OptiScaler-0.10.18-rc1.zip',prerelease:true,size:2048,sha256:'4'.repeat(64),downloadable:true,compatibility:optiVerified},
        {id:'opti-stale-19',component:'optiscaler',provider:'shyvortex-presr',repo:'ShyVortex/OptiScaler-NR-PreSR-MFG',tag:'v0.10.19',version:'0.10.19',name:'OptiScaler-0.10.19.zip',stale:true,size:2048,sha256:'5'.repeat(64),downloadable:true,compatibility:optiVerified},
        {id:'opti-withdrawn-20',component:'optiscaler',provider:'shyvortex-presr',repo:'ShyVortex/OptiScaler-NR-PreSR-MFG',tag:'v0.10.20',version:'0.10.20',name:'OptiScaler-0.10.20.zip',size:2048,sha256:'6'.repeat(64),downloadable:true,compatibility:optiVerified},
      ]}});
  await p.getByRole('navigation').getByRole('button',{name:'游戏',exact:true}).click();
  await p.getByRole('navigation').getByRole('button',{name:'组件',exact:true}).click();
  const optiGroup=catalog.locator('tbody[data-component="optiscaler"]');
  await expect(optiGroup.locator('tr[data-version-id]').first()).toHaveAttribute('data-version-id','release:opti-shy-16');
  await expect(optiGroup.locator('[data-version-id="release:opti-shy-16"] .component-build-tag')).toHaveText('作者发布');
  await expect(optiGroup.locator('[data-newer-unverified="release:opti-shy-17"]')).toContainText('另有更新未验证：0.10.17');
  await optiGroup.locator('.component-history-toggle').click();
  await expect(optiGroup.locator('tr[data-version-id]').first()).toHaveAttribute('data-version-id','release:opti-shy-16');
  await expect(optiGroup.locator('[data-version-id="release:opti-rtx-16"] .component-build-tag')).toHaveText('中文构建');
  await expect(optiGroup.locator('[data-version-id="release:opti-withdrawn-20"]')).toContainText('已撤回');
  await search.fill('中文构建');
  await expect(optiGroup.locator('tr[data-version-id]')).toHaveCount(1);
  await expect(optiGroup.locator('tr[data-version-id="release:opti-rtx-16"]')).toBeVisible();
  await optiGroup.locator('tr[data-version-id="release:opti-rtx-16"]').getByRole('button',{name:'下载入库',exact:true}).click();
  await p.waitForFunction(()=>window.qa.audit().libraryDownload==='opti-rtx-16');
  await search.fill('');
  for (const retained of [0,1]) {
    const extra=release('custom',{repo:'pandaligx/RTX-FG-Manager',provider:'optiscaler-presr',component:'optiscaler',stale:true});
    const healthy={at:'2026-01-02T00:00:00Z',completeAt:'2026-01-02T00:00:00Z',coverage:'full',source:'public'};
    const offline={...snapshot.updates,optionalSourceStaleCount:retained,
      ...(retained ? {indexSchema:3} : {indexSchema:2,indexFallbackFrom:3,indexFallbackReason:'expired'}),
      unavailableRepos:[extra.repo],repositoryChecks:retained ? {[extra.repo]:healthy,[approved.repo]:healthy} : {},
      errors:['sm86-delta','optiscaler-presr'].map(provider=>({provider,message:'offline'})),
      candidates:[approved,...(retained ? [extra] : [])]};
    await p.evaluate(value=>window.qa.setComponentStatusFixture(value),{...snapshot,updates:offline});
    await catalog.getByRole('button',{name:'检查更新',exact:true}).click();
    await expect(p.locator('.library-intro')).toContainText('公共索引 · 1 条版本记录');
    const source=p.locator('.library-intro .library-update-status').filter({hasText:'公共索引'});
    await expect(source).toHaveAttribute('title',retained ? /RTX-FG-Manager · 上次完整核对/ : /RTX-FG-Manager · 暂未取得完整记录/);
    await expect(source).toHaveAttribute('title',retained ? /公共索引格式 v3/ : /公共索引 v3 已过期，已回退 v2/);
    if (retained) {
      await expect(source).not.toHaveAttribute('title',/已回退 v2/);
      await expect(source).not.toHaveAttribute('title',new RegExp(approved.repo+' · 上次完整核对'));
    }
    const status=p.locator('.library-page .warning-banner').filter({hasText:'RTXManager 定制包'});
    await expect(status).toHaveCount(1);
    await expect(status).toContainText(retained ? '已保留 1 条历史记录' : '其他来源正常');
    await expect(status).not.toContainText('限流');
  }
  assert.equal((await p.evaluate(()=>window.qa.audit())).requests.length,0);assert.deepEqual(errors,[]);
  console.log('Update UI passed: scoped recent additions, toast and history navigation, filter restoration, download state and offline verification.');
 }finally{await close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
