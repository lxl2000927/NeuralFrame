const { launchFixture, openGamePresets } = require('../test/fixtures/launch-electron.cjs');
const { expect } = require('@playwright/test');
const path=require('node:path'),assert=require('node:assert/strict');
const catalog=require('../src/core/neural-models');
const gameDiagnostics = require('./qa-game-diagnostics.cjs');
async function checkInactiveRouteDraft(page) {
 const games=page.locator('.game-list');
 const original=games.getByRole('button',{name:/Workflow test/});
 const other=games.getByRole('button',{name:/Unconfigured game/});
 const engines=page.getByRole('radiogroup',{name:'实现方案',exact:true});
 const multiplier=page.getByRole('combobox',{name:'倍率上限',exact:true});
 const bar=page.locator('.apply-bar');
 await engines.getByRole('radio',{name:/ANR FG B20/}).click();
 await multiplier.click();await page.getByRole('option',{name:'4×',exact:true}).click();
 await engines.getByRole('radio',{name:/^原生 DLSS（RenoDX）/}).click();
 await expect(bar.getByRole('button',{name:'预览并应用安装方式'})).toBeEnabled();
 await expect(original.locator('.game-row-dirty')).toHaveCount(1);
 await other.click();
 await expect(other.locator('.game-row-dirty')).toHaveCount(0);
 await expect(original.locator('.game-row-dirty')).toHaveCount(1);
 await original.click();
 await engines.getByRole('radio',{name:/ANR FG B20/}).click();
 await expect(multiplier).toHaveAttribute('data-value','4');
 await bar.getByRole('button',{name:'撤销',exact:true}).click();
 await expect(original.locator('.game-row-dirty')).toHaveCount(0);
}
async function checkAnrMultiplierRevert(page) {
 const bar=page.locator('.apply-bar');
 const multiplier=page.getByRole('combobox',{name:'倍率上限',exact:true});
 const chooseMultiplier=async value=>{
  await multiplier.click();
  await page.getByRole('option',{name:value+'×',exact:true}).click();
 };
 const preview=page.getByRole('dialog',{name:'应用前变更预览'});
 await page.evaluate(()=>window.lab.componentPrepare());
 await page.getByRole('radiogroup',{name:'实现方案',exact:true}).getByRole('radio',{name:/ANR FG B20/}).click();
 await chooseMultiplier(4);
 await bar.getByRole('button',{name:'预览并应用',exact:true}).click();
 await preview.getByRole('button',{name:'确认应用',exact:true}).click();
 await expect(bar).toContainText('配置已读取');
 await chooseMultiplier(3);
 await expect(bar).toContainText('配置待应用');
 await chooseMultiplier(4);
 await expect(bar.getByRole('button',{name:'撤销',exact:true})).toHaveCount(0);
 await expect(bar.getByRole('button',{name:'重新检测文件',exact:true})).toBeEnabled();
 await expect(page.locator('.game-row.selected .game-row-dirty')).toHaveCount(0);
 await page.evaluate(()=>window.qa.setGraphicsOnDisk('D:\\QA\\Game',{multiplier:5,sceneCut:true}));
 await bar.getByRole('button',{name:'更多操作'}).click();
 await bar.getByRole('button',{name:'重新检测文件',exact:true}).click();
 await expect(multiplier).toHaveAttribute('data-value','5');
 await page.getByRole('combobox',{name:'切镜保护'}).click();
 await page.getByRole('option',{name:'关闭',exact:true}).click();
 await chooseMultiplier(3);
 await chooseMultiplier(5);
 await bar.getByRole('button',{name:'预览并应用',exact:true}).click();
 await expect(preview).toBeVisible();
 assert.deepEqual(await page.evaluate(()=>window.qa.audit().requests.at(-1).patch.graphics),{sceneCut:false},
  'Reverting the ANR multiplier must preserve other edits and omit a multiplier write');
}
async function checkModelOverrides(page) {
 const dir='D:\\QA\\Game';
 await page.evaluate(async ({dir,models})=>{
  const exe=dir+'\\game.exe';
  const plan=await window.lab.install(dir,exe,'native','auto');
  await window.lab.install(dir,exe,'native','auto',plan.preview.token);
  window.qa.setReceiptExe('game.exe');
  const packages=['a','b'].map((letter,index)=>({id:'pin-'+letter,component:'dlss-nr',version:'310.'+(8+index),source:'QA',
   present:true,compatibility:{kind:'selectable',ready:true},files:[{rel:'nvngx_dlssnr.dll',bitness:64,version:'310.'+(8+index),sha256:models[index].sha256}]}));
  window.qa.setComponentStatusFixture({definitions:{'dlss-nr':{name:'DLSS 神经渲染模型'}},packages,runtimePacks:[],warnings:[],updates:{candidates:[],errors:[],
   withdrawn:[{component:'dlss-nr',provider:'qa',packageId:'pin-a',tag:'v1'}]}});
  window.qa.setInventoryRows([{name:'nvngx_dlssnr.dll',rel:'nvngx_dlssnr.dll',present:true,selectionTarget:true,bitness:64,version:'310.8',sha256:models[0].sha256}]);
  window.qa.setComponentSelection(dir,{'dlss-nr':'pin-a'});
 },{dir,models:catalog.MODEL_DATABASE.slice(0,2)});
 const tab=name=>page.getByRole('tab',{name,exact:true}).click();
 const choose=async label=>{
  await tab('组件与版本');
  await page.getByText('自定义组件版本',{exact:true}).click();
  await page.getByRole('combobox',{name:'DLSS 神经渲染模型',exact:true}).click();
  await page.getByRole('option',{name:label,exact:true}).click();
 };
 const note=page.locator('.component-sync-note');
 const openPinnedVersion=async()=>{
  await page.evaluate(()=>window.qa.holdGameRead('components'));
  await note.getByRole('button',{name:/^(查看固定版本|前往组件与版本)$/}).click();
  await expect(page.getByRole('tab',{name:'组件与版本',exact:true})).toHaveAttribute('aria-selected','true');
  const field=page.getByRole('combobox',{name:'DLSS 神经渲染模型',exact:true});
  await expect(field).toHaveCount(0);
  await page.evaluate(()=>window.qa.finishGameRead('components'));
  await expect(field).toBeFocused();
  assert.equal(await field.evaluate(node=>node.closest('details').open),true);
  if(process.env.NEURALFRAME_QA_OUT) await page.screenshot({path:path.join(process.env.NEURALFRAME_QA_OUT,'fixed-model-focus.png'),animations:'disabled'});
  await tab('画质与补帧');
 };
 const presets=page.getByRole('dialog',{name:'本地配置预设'});
 const saveAndInspect=async name=>{
  await openGamePresets(page);
  await presets.getByRole('textbox',{name:'预设名称'}).fill(name);
  await presets.getByRole('button',{name:'保存当前配置'}).click();
  await presets.getByRole('button',{name:'导出预设 '+name}).click();
  return page.evaluate(()=>window.qa.audit().presetExported.settings);
 };
 await choose('310.9 · QA');
 const primary=page.locator('.game-detail button.primary:enabled:visible');
 const launch=page.getByRole('button',{name:'启动游戏',exact:true});
 await expect(primary).toHaveText(['预览版本变更']);
 await expect(launch).toHaveAttribute('data-secondary','true');
 if(process.env.NEURALFRAME_QA_OUT) await page.screenshot({path:path.join(process.env.NEURALFRAME_QA_OUT,'component-version-primary.png'),animations:'disabled'});
 await tab('画质与补帧');
 await expect(note).toContainText('当前指定的组件模型 · 310.8.SF-v2 · NeuralFrame');
 await expect(note).toContainText('待应用的组件模型 · 310.8.SF-v2 · RankFTW');
 await openPinnedVersion();
 await openPinnedVersion();
 const pinnedSettings=await saveAndInspect('更换组件包');
 assert.equal(pinnedSettings.components['dlss-nr'],'pin-b');
 assert.equal(pinnedSettings.draft.neuralModelId,catalog.MODEL_DATABASE[1].id);
 await page.evaluate(staleId=>{
  const exported=window.qa.audit().presetExported;
  window.qa.setPresetImport({...exported,name:'旧组件模型预设',settings:{...exported.settings,draft:{...exported.settings.draft,neuralModelId:staleId}}});
 },catalog.MODEL_DATABASE[0].id);
 await presets.getByRole('button',{name:'导入预设',exact:true}).click();
 await page.getByRole('button',{name:'仅导入预设',exact:true}).click();
 await presets.locator('.preset-row').filter({hasText:'旧组件模型预设'}).getByRole('button',{name:'应用',exact:true}).click();
 await page.getByRole('button',{name:'载入草稿',exact:true}).click();
 await expect(page.getByRole('combobox',{name:'神经渲染模型',exact:true})).toHaveAttribute('data-value',catalog.MODEL_DATABASE[1].id);
 assert.equal((await page.evaluate(dir=>window.lab.librarySelection(dir),dir)).selected['dlss-nr'],'pin-a');
 await tab('组件与版本');
 await page.getByText('自定义组件版本',{exact:true}).click();
 await page.getByRole('button',{name:'预览版本变更',exact:true}).click();
 await page.getByRole('button',{name:'确认应用',exact:true}).click();
 await page.waitForFunction(async dir=>(await window.lab.librarySelection(dir)).selected['dlss-nr']==='pin-b',dir);
 await expect(primary).toHaveCount(0);
 await expect(launch).toBeEnabled();
 await expect(launch).not.toHaveAttribute('data-secondary','true');
 await tab('画质与补帧');
 await expect(note).toContainText('当前指定的组件模型 · 310.8.SF-v2 · RankFTW');
 await expect(note).not.toContainText('待应用的组件模型');
 await choose('跟随推荐组合');
 await tab('画质与补帧');
 await expect(note).toContainText('当前指定的组件模型 · 310.8.SF-v2 · RankFTW');
 await expect(note).toContainText('待应用的组件模型 · 跟随推荐组合');
 await note.getByRole('button',{name:'撤销待应用的模型变更'}).click();
 await expect(note).not.toContainText('待应用的组件模型');
 await expect(note).toContainText('310.8.SF-v2 · RankFTW');
 const picker = page.getByRole('combobox',{name:'神经渲染模型',exact:true});
 const toggle = page.getByRole('radiogroup',{name:'神经渲染',exact:true});
 const preview = page.getByRole('dialog',{name:'应用前变更预览'});
 const lastRequest = () => page.evaluate(()=>window.qa.audit().requests.at(-1).patch);
 await page.evaluate(()=>window.lab.componentPrepare());
 await expect(picker).toHaveAttribute('data-value',catalog.MODEL_DATABASE[1].id);
 await toggle.getByRole('radio',{name:/^启用/}).click();
 await page.getByRole('button',{name:'仅应用神经渲染设置'}).click();
 assert.equal((await lastRequest()).neuralModelId,catalog.MODEL_DATABASE[1].id);
 assert.equal((await lastRequest()).replaceComponentModel,undefined);
 await preview.getByRole('button',{name:'取消',exact:true}).click();
 await toggle.getByRole('radio',{name:/^关闭/}).click();
 await picker.click();
 await expect(page.getByRole('option',{name:/NeuralFrame/})).toContainText('游戏目录已有此模型');
 await expect(page.getByRole('option',{name:/^推荐/})).toHaveCount(1);
 await page.getByRole('option',{name:/310\.9\.16/}).click();
 await expect(toggle.getByRole('radio',{name:/^关闭/})).toHaveAttribute('aria-checked','true');
 await expect(note).toContainText('确认后将清除旧组件指定');
 const settings=await saveAndInspect('更换指定的模型');
 assert.equal(settings.draft.neuralModelId,'310.9.16');
 assert.equal(settings.components['dlss-nr'],undefined,'Saving a new graphics model must not preserve the superseded package as a second instruction');
 assert.equal(settings.componentsComplete,true);
 await presets.getByRole('button',{name:'关闭',exact:true}).last().click();
 await page.locator('.apply-bar').getByRole('button',{name:'撤销',exact:true}).click();
 await expect(picker).toHaveAttribute('data-value',catalog.MODEL_DATABASE[1].id);
 await openGamePresets(page);
 await presets.locator('.preset-row').filter({hasText:'更换指定的模型'}).getByRole('button',{name:'应用',exact:true}).click();
 await page.getByRole('button',{name:'载入草稿',exact:true}).click();
 await expect(picker).toHaveAttribute('data-value','310.9.16');
 await expect(note).not.toContainText('待应用的组件模型');
 const exe = page.getByRole('combobox',{name:'可执行文件',exact:true});
 await exe.click();await page.getByRole('option',{name:/^Alt\\game\.exe/}).click();
 await expect(picker).toHaveAttribute('data-value',catalog.MODEL_DATABASE[1].id);
 await expect(note).not.toContainText('确认后将清除旧组件指定');
 await openPinnedVersion();
 await exe.click();await page.getByRole('option',{name:/^game\.exe/}).click();
 await expect(picker).toHaveAttribute('data-value','310.9.16');
 await expect(note).toContainText('确认后将清除旧组件指定');
 await page.locator('.apply-bar').getByRole('button',{name:'预览并应用',exact:true}).click();
 await expect(preview).toBeVisible();
 const patch = await lastRequest();
 assert.equal(patch.neuralMode,'off');
 assert.equal(patch.neuralModelId,'310.9.16');
 assert.equal(patch.expectedComponentModel,'pin-b');
 assert.equal(patch.replaceComponentModel,true);
 await preview.getByRole('button',{name:'取消',exact:true}).click();
 assert.equal((await page.evaluate(dir=>window.lab.librarySelection(dir),dir)).selected['dlss-nr'],'pin-b');
 await page.locator('.apply-bar').getByRole('button',{name:'预览并应用',exact:true}).click();
 await preview.getByRole('button',{name:'确认应用',exact:true}).click();
 await page.waitForFunction(async dir=>!(await window.lab.librarySelection(dir)).selected['dlss-nr'],dir);
 await tab('组件与版本');
 await expect(page.getByRole('combobox',{name:'DLSS 神经渲染模型',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'选择其他版本',exact:true}).click();
 await expect(picker).toBeFocused();
 const unpinnedBaseline=await picker.getAttribute('data-value');
 await picker.click();
 await page.getByRole('option',{name:/310\.8\.SF-v2 · RankFTW/}).click();
 await expect(picker).toHaveAttribute('data-value',catalog.MODEL_DATABASE[1].id);
 await exe.click();await page.getByRole('option',{name:/^Alt\\game\.exe/}).click();
 await expect(picker).not.toHaveAttribute('data-value',catalog.MODEL_DATABASE[1].id);
 await exe.click();await page.getByRole('option',{name:/^game\.exe/}).click();
 await expect(picker).toHaveAttribute('data-value',catalog.MODEL_DATABASE[1].id);
 await page.locator('.apply-bar').getByRole('button',{name:'撤销',exact:true}).click();
 await expect(picker).toHaveAttribute('data-value',unpinnedBaseline);
 await picker.click();await page.getByRole('option',{name:/310\.8\.SF-v2 · RankFTW/}).click();
 await page.evaluate(dir=>window.qa.setComponentSelection(dir,{'dlss-nr':'pin-a'}),dir);
 await tab('组件与版本');await tab('画质与补帧');
 await expect(picker).toHaveAttribute('data-value',catalog.MODEL_DATABASE[0].id);
 await toggle.getByRole('radio',{name:/^启用/}).click();
 await page.getByRole('button',{name:'仅应用神经渲染设置'}).click();
 const withNewPin=await lastRequest();
 assert.equal(withNewPin.neuralModelId,catalog.MODEL_DATABASE[0].id);
 assert.equal(withNewPin.replaceComponentModel,undefined);
 assert.equal(withNewPin.expectedComponentModel,undefined);
 await preview.getByRole('button',{name:'取消',exact:true}).click();
}
async function checkEditorRelease(page) {
 const cdp=await page.context().newCDPSession(page);
 const detail=page.locator('.game-detail');
 const select=async (name,width)=>{
  await page.setViewportSize({width,height:800});
  const button=page.locator('.game-list').getByRole('button',{name});
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed','true');
  await expect(detail.locator('.game-identity .artwork')).toHaveAttribute('data-ready','true');
 };
 const counters=async()=>{
  await expect(detail).toHaveCSS('--cover-tone','rgb(101, 123, 115)');
  await page.requestGC();
  return cdp.send('Memory.getDOMCounters');
 };
 try {
  const round=async()=>{await select(/Unconfigured game/,960);await select(/Workflow test/,1280);};
  await round();
  const start=await counters();
  for(let i=0;i<6;i++) await round();
  const end=await counters();
  // A single interrupted cover fade used to retain a whole editor. Allow
  // one extra layout while detecting linear growth across twelve switches.
  assert.ok(end.nodes < start.nodes*2 && end.jsEventListeners < start.jsEventListeners*2,
    'Detached game editors survived collection: '+JSON.stringify({start,end}));
 } finally {await cdp.detach();}
}
(async()=>{
 const failures=[];
 for(const scenario of [...Object.keys(gameDiagnostics),'shared runtime selection','runtime expiry','independent FPS expiry','catalog labels','runtime header expiry','hidden runtime expiry','runtime executable','editor release','profile keyboard','F7 executable identity','F7 Proton routes','Radeon ANR','Radeon missing DLSS-G','Radeon legacy','unknown GPU','mixed GPU model','standalone draft guards','component model drafts','ANR multiplier revert','inactive route draft']){
  if (process.argv.length > 2 && !process.argv.slice(2).includes(scenario)) continue;
  const { app, close } = await launchFixture();
  try{
   const p=await app.firstWindow();p.setDefaultTimeout(8000);
   // These scenarios check the content of menus. Keep layout transitions
   // from scrolling their anchor after a click. Motion has its own suite.
   await p.emulateMedia({reducedMotion:'reduce'});
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
   await p.waitForFunction(()=>!!window.qa);
   const fixtureGpus={
    'Radeon ANR':{name:'AMD Radeon RX 7800 XT',architecture:{sm:null},nvidiaPresent:false},
    'Radeon legacy':{name:'AMD Radeon RX 580',architecture:{sm:null},nvidiaPresent:false},
    'unknown GPU':{name:'Display adapter',architecture:{sm:null},nvidiaPresent:null},
    'mixed GPU model':{name:'NVIDIA GeForce RTX 4070',architecture:{sm:'89'},nvidiaPresent:true},
    'standalone draft guards':{name:'NVIDIA GeForce RTX 4070',architecture:{sm:'89'},nvidiaPresent:true}
   };
   const missingDlssg=scenario==='Radeon missing DLSS-G';
   const previousInstall=missingDlssg || scenario==='Radeon ANR';
   const gpu=fixtureGpus[previousInstall?'Radeon ANR':scenario];
   if(previousInstall) await p.evaluate(async()=>{
    // A previous NVIDIA deployment must still allow turning its modules off.
    const dir='D:\\QA\\Game';window.qa.setReceiptExe('game.exe');
    await window.lab.install(dir,dir+'\\game.exe','native','auto','route-plan');
   });
   await p.evaluate(value=>window.qa.setGraphicsCatalog(value),{
    profiles:catalog.HARDWARE_PROFILES,stacks:catalog.RUNTIME_STACKS,gpu,
    ...(scenario==='savedStandaloneTuning' && {neuralMode:'latest_compatible'}),
    ...(scenario==='shared runtime selection' ? {
      neuralMode:'latest_compatible',mfgMode:'x3',dlssg:{exists:true,valid:true,version:'310.9.1.0'},
      configuredRuntimeStack:'baseline-310.9.1',configuredRuntimeStacks:{neural:'oct2026-310.9.16',mfg:'baseline-310.9.1'}
    } : {}),
    models:gpu ? catalog.MODEL_DATABASE.map(model=>({...model,availableOnDisk:model.id==='310.8.SF-v2',
      ...(scenario==='mixed GPU model' && model.id==='310.8.SF-v2' ? {architectures:['89']} : {}),
      ...(scenario==='standalone draft guards' && model.id==='310.8.SF-v2' ? {architectures:['120']} : {})})) : catalog.MODEL_DATABASE,
    ...(missingDlssg && {dlssg:{exists:false}}),
    ...(previousInstall ? {neuralMode:'latest_compatible',mfgMode:'x3'} : {}),
    alternateModelTarget:scenario==='afterApply' || scenario==='component model drafts' || scenario==='runtimeDraftTarget',
    ...(scenario==='gameComponentDetails' ? {dlssg:{exists:true,valid:true,version:'310.9.1.0'}} : {}),
    ...(scenario==='gameComponentDetails' || scenario==='component model drafts' ? {modelStatus:{currentModel:catalog.MODEL_DATABASE[0],latestCompatibleModel:catalog.MODEL_DATABASE[2]}} : {})
   });
   if(scenario==='graphicsDraftFeedback'){
    await p.evaluate(()=>window.qa.setGraphicsEvidence('D:\\QA\\Game',{
     hasXeMfgDx12Upscaler:true,hasXeMfgDlssSrDx12:true,hasXeMfgDlssFgDx12:true,hasGameStreamlineFg:true,hasNativeUpscaler:true
    }));
   }
   if(scenario==='graphicsPreflight'){
    await p.evaluate(()=>{
     const hags={id:'dlssg-hags-disabled',feature:'DLSS-G',level:'block',action:'scheduling',reason:'需要开启 HAGS'};
     const vc={id:'vc-feeder-x64-missing',feature:'Feeder',level:'block',action:'vcRuntime',reason:'缺少必需的 x64（64 位） Microsoft Visual C++ 运行库文件，请安装对应运行库后重试。'};
     window.qa.setGraphicsPreflight('D:\\QA\\Game',{
      '0:native:off':[{...hags,level:'warn'}], '0:native:x2':[hags], '0:feeder:off':[vc],
      '0:optiscaler:off':[{...vc,id:'vc-optiscaler-x64-missing',reason:'过期的环境结果'}],
     });
     window.qa.setGraphicsPreflight('D:\\QA\\New',{'1:feeder:off':[vc]});
     window.qa.setDiagnosticConflicts([{severity:'warning',code:'WARN',message:'提示'},
      {severity:'error',code:'CONFLICT_DLSSG_TO_FSR3',message:'检测到第三方帧生成替换件'}]);
    });
   }
   if(scenario==='F7 Proton routes'){
    await p.evaluate(()=>{
      window.qa.setGraphicsEvidence('D:\\QA\\Game',{linux:true,protonRequired:true});
      window.qa.setGraphicsEvidence('D:\\QA\\New',{linux:true,api:'vulkan',apiLabel:'Vulkan'});
    });
    await p.getByRole('navigation').getByRole('button',{name:'叠加层',exact:true}).click();
    const monitor=p.getByRole('region',{name:'F7 性能监控'});
    await expect(monitor.getByText(/用 Proton 启动一次/)).toBeVisible();
    await monitor.getByRole('combobox',{name:'目标游戏'}).click();
    await p.getByRole('option',{name:'Unconfigured game',exact:true}).click();
    await expect(monitor.getByText('仅预览',{exact:true})).toBeVisible();
    await monitor.getByRole('radio',{name:'详细'}).check();
    await monitor.getByRole('radio',{name:'左下'}).check();
    await expect(monitor.getByRole('radio',{name:'详细'})).toBeChecked();
    await expect(monitor.getByRole('radio',{name:'左下'})).toBeChecked();
    await expect(monitor.getByRole('button',{name:/预览安装|预览监控设置/})).toHaveCount(0);
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='F7 executable identity'){
    await p.evaluate(()=>window.qa.setReceiptExe('ALT/GAME.EXE'));
    await p.getByRole('navigation').getByRole('button',{name:'叠加层',exact:true}).click();
    const monitor=p.getByRole('region',{name:'F7 性能监控'});
    const selectGame=async name=>{
     await monitor.getByRole('combobox',{name:'目标游戏'}).click();
     await p.getByRole('option',{name,exact:true}).click();
    };
    await selectGame('Unconfigured game');
    const exe=monitor.getByRole('combobox',{name:'可执行文件'});
    await expect(exe).toHaveAttribute('data-value','D:\\QA\\New\\Alt\\game.exe');
    await expect(monitor.getByRole('button',{name:'预览安装并应用设置'})).toBeEnabled();
    await monitor.getByRole('radio',{name:'详细'}).check();
    await monitor.getByRole('radio',{name:'左下'}).check();
    await exe.click();await p.getByRole('option',{name:'game.exe',exact:true}).click();
    await expect(monitor.getByText('请为当前已部署的游戏程序和渲染 API 配置性能监控。')).toBeVisible();
    await selectGame('Wuthering Waves');
    await expect(monitor.getByText('仅预览',{exact:true})).toBeVisible();
    const modes=monitor.getByRole('group',{name:'监控显示模式'});
    const corners=monitor.getByRole('group',{name:'浮窗位置'});
    await modes.getByRole('radio',{name:'详细'}).check();
    await corners.getByRole('radio',{name:'左下'}).check();
    await expect(corners.getByRole('radio',{name:'左下'})).toBeChecked();
    await expect(corners).not.toHaveAttribute('data-hidden','true');
    await modes.getByRole('radio',{name:'隐藏'}).check();
    await expect(corners).toHaveAttribute('data-hidden','true');
    await expect(corners.getByText(/浮窗已隐藏/)).toBeVisible();
    await expect(monitor.getByRole('button',{name:/预览安装|预览监控设置/})).toHaveCount(0);
    assert.equal((await p.evaluate(()=>window.qa.audit())).requests.length,0);
    await selectGame('Unconfigured game');
    await exe.click();await p.getByRole('option',{name:/Alt.*game\.exe/i}).click();
    await expect(monitor.getByRole('button',{name:'预览安装并应用设置'})).toBeEnabled();
    await expect(modes.getByRole('radio',{name:'详细'})).toBeChecked();
    await expect(corners.getByRole('radio',{name:'左下'})).toBeChecked();
    console.log('PASS:',scenario);continue;
   }
   await p.getByRole('navigation').getByRole('button',{name:'游戏',exact:true}).click();
   await p.getByRole('tab',{name:'画质与补帧',exact:true}).waitFor();
   if(scenario==='shared runtime selection'){
    await p.evaluate(()=>window.lab.componentPrepare());
    const card=p.getByRole('region',{name:'共享底层运行库',exact:true});
    const fact=label=>card.locator('.module-facts > div').filter({has:p.getByText(label,{exact:true})});
    const fgRow=card.getByRole('row').filter({has:p.getByRole('rowheader',{name:'nvngx_dlssg.dll',exact:true})});
    await expect(fgRow.getByRole('cell').first()).toHaveText('310.9.1.0');
    await expect(card.getByRole('rowheader',{name:'Feeder',exact:true})).toHaveCount(0);
    const modes=p.getByRole('radiogroup',{name:'补帧倍率',exact:true});
    await modes.getByRole('radio',{name:/^2×/}).click();
    await expect(p.getByText('已保存 3× → 待应用 2×',{exact:true})).toBeVisible();
    await modes.getByRole('radio',{name:/^3×/}).click();
    await expect(p.getByText('已保存 3× → 待应用 2×',{exact:true})).toHaveCount(0);
    await expect(fact('已保存运行库组合')).toContainText('DLSS SR 310.9.16.0 / DLSS FG 310.9.1.0');
    await expect(card.getByText(/两个模块保存了不同/)).toBeVisible();
    const preview=p.getByRole('dialog',{name:'应用前变更预览'});
    for(const [label,expected] of [['仅应用神经渲染设置','oct2026-310.9.16'],['仅应用补帧设置','baseline-310.9.1']]){
     await p.getByRole('button',{name:label,exact:true}).click();
     await preview.getByRole('button',{name:'取消',exact:true}).click();
     assert.equal(await p.evaluate(()=>window.qa.audit().requests.at(-1).patch.runtimeStack),expected);
    }
    const bar=p.locator('.apply-bar');
    await bar.getByRole('button',{name:'更多操作',exact:true}).click();
    await bar.getByRole('button',{name:'重新应用当前配置',exact:true}).click();
    await preview.getByRole('button',{name:'取消',exact:true}).click();
    const repair=await p.evaluate(()=>window.qa.audit().requests.at(-1).patch);
    assert.deepEqual([repair.neuralMode,repair.mfgMode,repair.runtimeStack],['latest_compatible','x3','baseline-310.9.1']);
    await card.getByRole('combobox',{name:'底层 DLSS 运行库',exact:true}).click();
    await p.getByRole('option',{name:/更新组合/}).click();
    await expect(fgRow.getByRole('cell').last()).toHaveText('310.9.16.0');
    if(process.env.NEURALFRAME_QA_OUT) await card.screenshot({path:path.join(process.env.NEURALFRAME_QA_OUT,'shared-runtime-versions.png'),animations:'disabled'});
    await expect(card.getByText(/共享运行库已更改/)).toBeVisible();
    await expect(p.getByRole('button',{name:'仅应用神经渲染设置',exact:true})).toBeDisabled();
    await expect(p.getByRole('button',{name:'仅应用补帧设置',exact:true})).toBeDisabled();
    await p.locator('.apply-bar').getByRole('button',{name:'预览并应用',exact:true}).click();
    await p.getByRole('dialog',{name:'应用前变更预览'}).getByRole('button',{name:'确认应用',exact:true}).click();
    await p.waitForFunction(()=>window.qa.audit().applied>0);
    const {patch}=await p.evaluate(()=>window.qa.audit().requests.at(-1));
    assert.deepEqual([patch.neuralMode,patch.mfgMode,patch.runtimeStack],['latest_compatible','x3','oct2026-310.9.16']);
    console.log('PASS:',scenario);continue;
   }
   if (Object.hasOwn(gameDiagnostics, scenario)) {
    await gameDiagnostics[scenario](p); console.log('PASS:',scenario); continue;
   }
   if(scenario==='standalone draft guards'){
    await p.evaluate(()=>window.lab.componentPrepare());
    await p.locator('.game-list').getByRole('button',{name:/Wuthering Waves/}).click();
    const bar=p.locator('.apply-bar'), nr=p.getByRole('radiogroup',{name:'神经渲染',exact:true});
    await expect(bar.getByRole('button',{name:'一键启用神经渲染与补帧'})).toBeDisabled();
    await nr.getByRole('radio',{name:/^启用/}).click();
    const submit=bar.getByRole('button',{name:'预览并应用',exact:true});
    await expect(submit).toBeDisabled();
    await expect(p.getByRole('button',{name:'仅应用神经渲染设置'})).toBeDisabled();
    await expect(p.getByRole('button',{name:'仅应用补帧设置'})).toBeEnabled();
    await nr.getByRole('radio',{name:/^关闭/}).click();
    await expect(p.getByRole('button',{name:'仅应用神经渲染设置'})).toBeEnabled();
    await p.getByRole('spinbutton',{name:'结构强度',exact:true}).fill('1.15');
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveAttribute('title',/请先启用鸣潮独立加载/);
    await p.getByRole('radiogroup',{name:'补帧倍率',exact:true}).getByRole('radio',{name:/^3×/}).click();
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(p.getByRole('heading',{name:'应用前变更预览'})).toBeVisible();
    const patch=await p.evaluate(()=>window.qa.audit().requests.at(-1).patch);
    assert.equal(patch.mfgMode,'x3');assert.equal(patch.mfgAdvanced.structure,1.15);
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='ANR multiplier revert'){
    await checkAnrMultiplierRevert(p);console.log('PASS:',scenario);continue;
   }
   if(scenario==='inactive route draft'){
    await checkInactiveRouteDraft(p);console.log('PASS:',scenario);continue;
   }
   if(scenario==='component model drafts'){
    await p.setViewportSize({width:1024,height:768});
    await expect(p.locator('.apply-bar')).toHaveAttribute('data-compact','true');
    await checkModelOverrides(p);console.log('PASS:',scenario);continue;
   }
   if(previousInstall){
    const section=p.locator('[data-module=mfg]');
    const field=name=>section.locator('.module-facts > div').filter({has:p.getByText(name,{exact:true})}).locator('dd');
    // A missing scan is not proof that DLSS-G is absent.
    await expect(field('DLSS-G 版本')).toHaveText(missingDlssg?'未部署':'未检测到');
    await expect(field('支持模式')).toHaveText('暂无可用倍率');
    await expect(section.getByText(/当前经典补帧路线使用 NVIDIA DLSS-G/)).toHaveCount(1);
   }
   if(scenario==='Radeon legacy'){
    const blocked=p.getByRole('radiogroup',{name:'实现方案',exact:true}).getByRole('radio',{name:/ANR FG B20/});
    await expect(blocked).toBeDisabled();
    await expect(blocked).toHaveAttribute('title','这款 Radeon 不在 ANR FG 的支持列表内。');
    await expect(p.getByRole('button',{name:'预览帧生成设置'})).toHaveCount(0);
    await expect(p.locator('.apply-bar').getByRole('button',{name:'预览并应用',exact:true})).toBeDisabled();
    console.log('PASS:',scenario);continue;
   }
   const reading=p.locator('.multiplier-reading');await reading.waitFor();
   const modelPicker=p.getByRole('region',{name:'神经渲染配置',exact:true}).getByRole('combobox',{name:'神经渲染模型',exact:true});
   if(scenario==='mixed GPU model'){
    await p.getByRole('combobox',{name:'渲染资源开销',exact:true}).click();
    await p.getByRole('option',{name:/^原生满血/}).click();
    await modelPicker.click();
    const local=p.getByRole('option',{name:/NeuralFrame.*sm_89.*已入库/});
    await expect(local).not.toContainText('不支持');
    await local.click();await expect(modelPicker).toHaveAttribute('data-value','310.8.SF-v2');
    console.log('PASS:',scenario);continue;
   }
   if(gpu){
    const radeon=gpu.nvidiaPresent===false;
    const modes=p.getByRole('radiogroup',{name:'神经渲染',exact:true}).getByRole('radio');
    const multipliers=p.getByRole('radiogroup',{name:'补帧倍率',exact:true}).getByRole('radio');
    await expect(modes).toHaveCount(radeon ? 1 : 2);await expect(multipliers).toHaveCount(radeon ? 1 : 4);
    await expect(p.locator('.game-profile-picker')).toHaveCount(0);
    if(radeon)await expect(p.getByText(/DLSS 神经渲染需要兼容的 NVIDIA RTX 显卡/).first()).toBeVisible();
    if(radeon){
     const applyNeural=p.getByRole('button',{name:'仅应用神经渲染设置',exact:true});
     await expect(applyNeural).toBeDisabled();await expect(p.getByRole('button',{name:'仅应用补帧设置'})).toBeDisabled();
     await modes.first().click();await expect(applyNeural).toBeEnabled();
     await expect(p.locator('.apply-bar').getByRole('button',{name:'预览并应用',exact:true})).toBeEnabled();
     await p.evaluate(()=>window.lab.componentPrepare());await applyNeural.click();
     await p.getByRole('heading',{name:'应用前变更预览'}).waitFor();
     const patch=await p.evaluate(()=>window.qa.audit().requests.at(-1).patch);
     assert.equal(patch.neuralMode,'off');assert.equal(patch.mfgMode,undefined);
     await p.getByRole('button',{name:'取消',exact:true}).click();
    }
    if(radeon)await expect(modelPicker).toBeDisabled();
    else{
     await modelPicker.click();await expect(p.getByRole('option',{name:/NeuralFrame.*已入库/})).toBeVisible();
     await p.keyboard.press('Escape');
    }
    await expect(p.getByRole('button',{name:'管理模型',exact:true})).toHaveCount(0);
    const setup=p.getByRole('region',{name:'安装与运行环境',exact:true});
    const scheme=setup.getByRole('radiogroup',{name:'实现方案',exact:true});
    const feeder=scheme.getByRole('radio',{name:/Feeder \+ ReShade/});
    const install=p.getByRole('button',{name:'预览并应用安装方式',exact:true});
    if(radeon){
     await expect(feeder).toBeDisabled();await expect(install).toHaveCount(0);
    }else{
     await feeder.click();await expect(setup.getByText(/Feeder 向渲染插件提供/)).toBeVisible();
     await expect(install).toBeEnabled();
    }
    if(!radeon){console.log('PASS:',scenario);continue;}
    assert.equal(await p.evaluate(()=>window.qa.audit().installRequests.length),1);
    await scheme.getByRole('radio',{name:/ANR FG B20/}).click();
    await expect(p.getByRole('combobox',{name:'同时启用 DLSS 神经渲染'})).toBeDisabled();
    await expect(p.getByText(/DLSS 神经渲染需要识别到兼容的 NVIDIA CUDA/)).toBeVisible();
    await p.getByRole('button',{name:'预览帧生成设置'}).click();
    await p.getByRole('heading',{name:'应用前变更预览'}).waitFor();
    assert.equal(await p.evaluate(()=>window.qa.audit().requests.at(-1).patch.route),'anr');
    await p.getByRole('button',{name:'取消',exact:true}).click();
    await p.getByRole('navigation').getByRole('button',{name:'叠加层',exact:true}).click();
    const monitor=p.getByRole('region',{name:'F7 性能监控'});
    await monitor.getByRole('combobox',{name:'目标游戏'}).click();
    await p.getByRole('option',{name:'Unconfigured game',exact:true}).click();
    await expect(monitor.getByRole('button',{name:'预览安装并应用设置'})).toBeEnabled();
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='editor release'){
    await checkEditorRelease(p);console.log('PASS:',scenario);continue;
   }
   if(scenario==='runtime executable'){
    const alternate='D:\\QA\\New\\Alt\\game.exe';
    await p.setViewportSize({width:960,height:800});
    // Match parseMfgStatus: the frame window has its own timestamp, even
    // when the plug-in state and the FPS reading arrive in the same probe.
    await p.evaluate(exe=>{window.qa.setRuntimeExe(exe);window.qa.setRuntimeSample({fpsAt:Date.now(),sourceFps:60,reportedOutputFps:180,appliedMultiplier:3});},alternate);
    await p.locator('.game-list').getByRole('button',{name:/Unconfigured game/}).click();
    await expect(reading).toContainText(alternate);
    assert.doesNotMatch(await reading.innerText(),/3\.00×|已应用请求/);
    // The editor keeps its backdrop while changing games. Its final tint
    // must follow the new cover, even when resizing during the first fade.
    const backdrop=p.locator('.game-detail');
    await expect(backdrop).toHaveCSS('--cover-tone','rgb(185, 84, 50)');
    assert.doesNotMatch(await backdrop.evaluate(el=>getComputedStyle(el).transitionProperty),/--cover-tone/);
    if(process.env.NEURALFRAME_QA_OUT){
     await reading.scrollIntoViewIfNeeded();
     await p.screenshot({path:path.join(process.env.NEURALFRAME_QA_OUT,'runtime-target-960.png')});
    }
    await p.getByRole('tab',{name:'运行诊断',exact:true}).click();
    await expect(p.getByRole('tabpanel')).toContainText(alternate);
    await p.evaluate(()=>window.qa.setRuntimeExe('d:/qa/new/GAME.EXE'));
    await p.getByRole('tab',{name:'画质与补帧',exact:true}).click();
    await expect(reading).toContainText('3.00×');
    await p.evaluate(()=>window.qa.setRuntimeSample({sourceFps:60,reportedOutputFps:180,appliedMultiplier:3}));
    await reading.getByRole('button',{name:'刷新检测'}).click();
    await expect(reading).not.toContainText('3.00×');
    await expect(reading).toContainText('插件接受3×');
    const otherWuwa='D:\\QA\\Wuthering Waves\\Alt\\game.exe';
    await p.evaluate(exe=>window.qa.setRuntimeExe(exe),otherWuwa);
    await p.locator('.game-list').getByRole('button',{name:/Wuthering Waves/}).click();
    await expect(p.getByRole('region',{name:'独立加载参数与运行状态'})).toHaveCount(0);
    await expect(reading).toContainText(otherWuwa);
    assert.doesNotMatch(await reading.innerText(),/帧生成生效|运行库支持/);
    await p.getByRole('tab',{name:'运行诊断',exact:true}).click();
    const readback=p.getByRole('region',{name:'独立加载参数回读',exact:true});
    await expect(readback).toContainText(otherWuwa);
    assert.doesNotMatch(await p.getByRole('tabpanel').innerText(),/正在执行神经渲染|实际工作参数|实际加载运行库/);
   }else if(scenario==='profile keyboard'){
    const modes=p.getByRole('radiogroup',{name:'补帧倍率',exact:true}).getByRole('radio');
    await modes.first().focus();await p.keyboard.press('ArrowRight');
    await expect(modes.nth(1)).toBeChecked();await expect(modes.nth(1)).toBeFocused();
    await p.keyboard.press('End');await expect(modes.last()).toBeChecked();
    await p.keyboard.press('ArrowRight');await expect(modes.first()).toBeChecked();
    assert.equal(await modes.evaluateAll(list=>list.filter(item=>item.tabIndex===0).length),1);
   }else if(scenario==='hidden runtime expiry'){
    await p.clock.install({time:new Date()});
    const nav=name=>p.getByRole('navigation').getByRole('button',{name,exact:true});
    const summary=p.locator('.runtime-summary');
    await p.evaluate(()=>window.qa.setRuntimeCheckedAt(Date.now()));
    await p.getByRole('tab',{name:'运行诊断',exact:true}).click();
    await expect(summary).toContainText('游戏运行中');
    await expect(p.locator('html')).toHaveAttribute('data-game-running','');
    await nav('首页').click();
    await expect(summary).toBeHidden();
    const reads=await p.evaluate(()=>window.qa.audit().runtimeReads);
    await p.clock.fastForward(30001);
    await expect(p.locator('html')).not.toHaveAttribute('data-game-running','');
    assert.equal(await p.evaluate(()=>window.qa.audit().runtimeReads),reads,'Hidden expiry must not poll the game');
    await expect(summary).toContainText('游戏运行中');
    await nav('游戏').click();
    await expect(summary).toBeVisible();
    await expect(summary).toContainText('运行记录已过期');
    await expect(summary).not.toHaveAttribute('data-running','true');
   }else if(scenario==='runtime header expiry'){
    await p.clock.install({time:new Date()});
    await p.getByRole('tab',{name:'运行诊断',exact:true}).click();
    const summary=p.locator('.runtime-summary');
    const liveDot=p.getByRole('tab',{name:'运行诊断',exact:true}).locator('[data-tone="live"]');
    await summary.getByText('游戏运行中',{exact:true}).waitFor();
    await expect(liveDot).toHaveCount(1);
    await p.getByRole('tab',{name:'画质与补帧',exact:true}).click();
    await p.clock.fastForward(30001);
    await summary.getByText('运行记录已过期',{exact:true}).waitFor();
    assert.equal(await summary.getAttribute('data-running'),null,'Expired observations must not keep the green running indicator');
    await expect(liveDot).toHaveCount(0);
    // Playwright's renderer clock does not replace Date inside the preload.
    await p.evaluate(()=>window.qa.setRuntimeCheckedAt(Date.now()));
    await p.getByRole('tab',{name:'运行诊断',exact:true}).click();
    await summary.getByText('游戏运行中',{exact:true}).waitFor();
    await expect(liveDot).toHaveCount(1);
    // Verify Wuthering Waves card reading and unified Runtime Diagnostics expire synchronously at 30s without extra IPC calls.
    await p.getByRole('tab',{name:'画质与补帧',exact:true}).click();
    const wuwaNow=await p.evaluate(()=>Date.now());
    await p.evaluate(ts=>window.qa.setRuntimeCheckedAt(ts),wuwaNow);
    await p.locator('.game-list').getByRole('button',{name:/Wuthering Waves/}).click();
    await expect(p.getByRole('region',{name:'独立加载参数与运行状态'})).toHaveCount(0);
    await reading.getByText('帧生成生效',{exact:false}).waitFor();
    await p.getByRole('tab',{name:'运行诊断',exact:true}).click();
    const panel=p.getByRole('tabpanel');
    const readback=p.getByRole('region',{name:'独立加载参数回读',exact:true});
    await panel.getByText('正在执行神经渲染',{exact:false}).waitFor();
    await expect(panel).toContainText('实际工作参数');
    await expect(panel).toContainText('实际加载运行库');
    await readback.getByText('档位参数对照',{exact:true}).click();
    await expect(readback.getByRole('row',{name:/工作分辨率/}).getByRole('cell').nth(2)).toHaveText('75%');
    const readsBeforeExpiry=await p.evaluate(()=>window.qa.audit().runtimeReads);
    await p.clock.fastForward(30001);
    await summary.getByText('运行记录已过期',{exact:true}).waitFor();
    await readback.getByText('运行记录已过期',{exact:false}).first().waitFor();
    assert.equal(await panel.getByText('正在执行神经渲染',{exact:false}).count(),0);
    assert.equal(await panel.getByText(/实际工作参数/).count(),0);
    assert.equal(await panel.getByText(/实际加载运行库/).count(),0);
    await expect(readback.getByRole('row',{name:/工作分辨率/}).getByRole('cell').nth(2)).toHaveText('—');
    assert.equal(await p.evaluate(()=>window.qa.audit().runtimeReads),readsBeforeExpiry,'Expiry updates UI without polling game process');
    await p.getByRole('tab',{name:'画质与补帧',exact:true}).click();
    await reading.getByText('运行记录已过期',{exact:true}).waitFor();
    assert.equal(await reading.getByText(/帧生成生效|运行库支持/).count(),0);
   }else if(scenario==='catalog labels'){
    const panel=p.getByRole('region',{name:'神经渲染配置',exact:true});
    const sharedStack=p.getByRole('region',{name:'共享底层运行库',exact:true});
    assert.match(await panel.locator('.module-note').textContent(),/75%/);
    const tracked=panel.locator('.module-facts > div').filter({has:p.getByText('2026-10 模型追踪',{exact:true})});
    assert.match(await tracked.textContent(),/310\.9\.16\.0.*RankFTW/);
    await expect(sharedStack.getByText('启用神经渲染或补帧后生效',{exact:true})).toBeVisible();
    const mfg=p.getByRole('region',{name:'多帧生成配置',exact:true});
    await mfg.getByText('已部署的补帧插件',{exact:true}).waitFor();
    await expect(mfg.getByRole('radiogroup',{name:'补帧引擎'})).toHaveCount(0);
    await expect(p.getByRole('radiogroup',{name:'实现方案',exact:true})).toBeVisible();
    const stack=sharedStack.getByRole('combobox',{name:'底层 DLSS 运行库',exact:true});
    await stack.click();
    const baseline=p.getByRole('option').filter({hasText:'基准组合'});
    assert.match(await baseline.textContent(),/FG 310\.9\.1\.0/);
    assert.doesNotMatch(await baseline.textContent(),/Dynamic MFG 310\.9\.16|Streamline|Feeder/);
    await p.keyboard.press('Escape');
    await panel.getByRole('combobox',{name:'神经渲染模型',exact:true}).click();
    const legacy=p.getByRole('option').filter({hasText:'Early Ada Lovelace Port'});
    await legacy.waitFor();assert.match(await legacy.textContent(),/旧版.*sm_89\/sm_120/);
    assert.doesNotMatch(await legacy.textContent(),/sm_75|sm_86/);
    await p.keyboard.press('Escape');
    const tier=panel.getByRole('combobox',{name:'渲染资源开销',exact:true});
    await tier.scrollIntoViewIfNeeded();
    await tier.click();
    await p.getByRole('option',{name:/^原生满血/}).click();
    assert.match(await panel.locator('.module-note').textContent(),/100%/);
    assert.match(await p.getByRole('radio',{name:/^(?:x3|3×)/}).textContent(),/实验性/);
   }else{
    await p.clock.install({time:new Date()});
    // The isolated preload keeps its own clock. Stamp each later probe in
    // renderer time so it cannot appear older than the read being replaced.
    await p.clock.fastForward(1000);
    const now=await p.evaluate(()=>Date.now());
    await p.evaluate(sample=>{
      window.qa.setRuntimeCheckedAt(sample.at);
      window.qa.setRuntimeSample(sample);
    },{at:now,fpsAt:now-(scenario==='independent FPS expiry'?31000:0),sourceFps:60,reportedOutputFps:180,appliedMultiplier:3});
    assert.equal(await reading.getByRole('button',{name:'刷新检测',exact:true}).count(),1);
    await reading.getByRole('button',{name:'刷新检测',exact:true}).click();
    await reading.getByText('已生效',{exact:true}).waitFor();
    if(scenario==='runtime expiry'){
     await expect(reading).toContainText('3.00×');
     const position=()=>p.locator('[data-module=mfg] .module-modes').first().evaluate(el=>
       el.getBoundingClientRect().top-el.closest('[data-module=mfg]').getBoundingClientRect().top);
     const before=await position();
     await p.clock.fastForward(30001);
     await reading.getByText('运行记录已过期',{exact:true}).waitFor();
     await expect(reading).toContainText('采样输出比—');
     assert.ok(Math.abs(await position()-before)<1,'Expiring FPS must not shift the multiplier controls');
     assert.doesNotMatch(await reading.textContent(),/3\.00×|已应用请求/);
    }else {
     assert.doesNotMatch(await reading.textContent(),/3\.00×/,'Old FPS values must not be combined with a fresh configuration sample');
     await expect(reading).toContainText('插件接受3×');
     await p.evaluate(at=>{
       window.qa.setRuntimeCheckedAt(at-1);
       window.qa.setRuntimeSample({at:at-1,fpsAt:at-1,sourceFps:60,reportedOutputFps:240,appliedMultiplier:4});
     },now);
     await reading.getByRole('button',{name:'刷新检测',exact:true}).click();
     await expect(reading.getByRole('button',{name:'刷新检测',exact:true})).toBeEnabled();
     await expect(reading).toContainText('插件接受3×');
     await expect(reading).not.toContainText('4.00×');
     await p.clock.fastForward(1000);
    }
    const fresh=await p.evaluate(()=>Date.now());
    await p.evaluate(sample=>window.qa.setRuntimeSample(sample),{at:fresh,fpsAt:fresh,sourceFps:60,reportedOutputFps:120,appliedMultiplier:2});
    await p.evaluate(at=>{
      window.qa.setRuntimeCheckedAt(at);
      document.documentElement.setAttribute('data-window-hidden','');
      document.dispatchEvent(new Event('neuralframe-window-visibility'));
      document.documentElement.removeAttribute('data-window-hidden');
      document.dispatchEvent(new Event('neuralframe-window-visibility'));
    },fresh);
    await reading.getByText(/2\.00×/).waitFor();
   }
   console.log('PASS:',scenario);
  }catch(error){failures.push(scenario);console.error('FAIL:',scenario,error.message);}
  finally{await close();}
 }
 assert.deepEqual(failures,[]);
})().catch(error=>{console.error(error);process.exitCode=1;});
