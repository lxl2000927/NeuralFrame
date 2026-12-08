const { expect } = require('@playwright/test');

const tab = (p, name) => p.getByRole('tab', {name, exact:true}).click();
const game = 'D:\\QA\\Game';
const sr = {name:'nvngx_dlss.dll', rel:'nvngx_dlss.dll', present:true, selectionTarget:true, bitness:64};
const stopped = {processState:'stopped', modules:[], nr:{state:'stopped',label:'游戏未运行'}, mfg:{state:'stopped',label:'游戏未运行'}};

async function rescanComponents(p) {
  await p.locator('.section-toolbar').filter({hasText:'已安装组件与文件'}).getByRole('button').click();
  await p.getByRole('button', {name:'重新检测文件', exact:true}).click();
}

async function gameSessionLogs(p) {
  const log = p.getByRole('region',{name:'本次操作日志'});
  const open = () => log.getByRole('button',{name:/本次操作日志/}).click();
  const select = name => p.locator('.game-list').getByRole('button',{name}).click();
  await p.evaluate(() => window.qa.emitJob({dir:'D:/QA/Game',code:'added',params:{rel:'first.dll'}}));
  await select(/Unconfigured game/);
  await p.evaluate(() => {
    window.qa.emitJob({dir:'D:/QA/Game',code:'restored',params:{rel:'background.dll'}});
    window.qa.emitJob({dir:'D:/QA/New',code:'added',params:{rel:'second.dll'}});
  });
  await open();
  await expect(log).toContainText('second.dll');
  await expect(log).not.toContainText('background.dll');
  await log.getByRole('button',{name:'清空显示'}).click();
  await select(/Workflow test/);
  await open();
  await expect(log).toContainText('first.dll');
  await expect(log).toContainText('background.dll');
  await expect(log).not.toContainText('second.dll');
}

async function nativeOnlyTargets(p) {
  await p.evaluate(({game,sr}) => {
    window.qa.setInventoryRows([{...sr,nativeRuntimeTarget:true},{...sr,rel:'mods/'+sr.name,nativeRuntimeTarget:false}]);
    window.qa.setComponentSelection(game,{'dlss-sr':'qa-sr'});
    window.qa.setComponentStatusFixture({definitions:{'dlss-sr':{name:'DLSS 超分辨率'}},packages:[
      {id:'qa-sr',component:'dlss-sr',version:'3.7.10',present:true,compatibility:{ready:true,nativeOnly:true},
        files:[{rel:sr.name,bitness:64,version:'3.7.10.0',sha256:'b'.repeat(64)}]}]});
  },{game,sr});
  await tab(p,'组件与版本');
  await p.getByRole('button',{name:'2 个文件位置'}).click();
  const rows = p.locator('.file-copy-subrow');
  await expect(rows.nth(0).getByRole('cell').nth(2)).toHaveText('3.7.10.0');
  await expect(rows.nth(1).getByRole('cell').nth(2)).toHaveText('未选择替换');
}

async function savedStandaloneTuning(p) {
  await p.evaluate(()=>window.qa.setProxyState('custom'));
  await p.locator('.game-list').getByRole('button',{name:/Wuthering Waves/}).click();
  const panel=p.getByRole('region',{name:'独立加载参数与运行状态'});
  await panel.getByText('档位参数对照',{exact:true}).click();
  const scale=panel.getByRole('row',{name:/工作分辨率/});
  await expect(scale.getByRole('cell')).toHaveText(['65%','65%','65%']);
  await expect(panel.getByText(/组件回读与待应用参数不同/)).toHaveCount(0);
  await p.getByRole('combobox',{name:'渲染资源开销'}).first().click();
  await p.getByRole('option',{name:/原生满血/}).click();
  await expect(scale.getByRole('cell')).toHaveText(['100%','65%','65%']);
  await expect(panel.getByText(/组件回读与待应用参数不同/)).toBeVisible();
}

async function componentDraft(p) {
  await p.evaluate(row => window.qa.setInventoryRows([row]), sr);
  await tab(p, '组件与版本');
  await p.getByText('自定义组件版本', {exact:true}).click();
  await p.getByRole('combobox', {name:'DLSS 超分辨率'}).click();
  await p.getByRole('option', {name:/3\.7\.10/}).click();
  const apply = p.locator('.apply-bar').getByRole('button', {name:'预览版本变更'});
  await expect(apply).toBeEnabled();
  await p.evaluate(() => window.qa.holdGameRead('components'));
  await rescanComponents(p);
  await expect(apply).toBeDisabled();
  await p.evaluate(() => window.qa.finishGameRead('components', 'QA inventory failed'));
  await expect(p.getByText('QA inventory failed')).toBeVisible();
  await expect(apply).toBeDisabled();
  await expect.poll(() => p.evaluate(() => window.qa.audit().componentRequests?.length ?? 0)).toBe(0);
  await p.getByRole('button', {name:'重试', exact:true}).click();
  await expect(apply).toBeEnabled();
  // Another editor saves a different component after this successful read.
  await p.evaluate(dir => window.qa.setComponentSelection(dir, {'dlss-nr':'external-model'}), game);
  await apply.click();
  await p.getByRole('button', {name:'确认应用', exact:true}).click();
  await expect.poll(() => p.evaluate(async dir => (await window.lab.librarySelection(dir)).selected, game))
    .toEqual({'dlss-sr':'qa-sr', 'dlss-nr':'external-model'});
  const request = await p.evaluate(() => window.qa.audit().componentRequests.at(-1));
  expect(request.draft).toEqual({'dlss-sr':'qa-sr'});
  expect(request.mode).toBe('patch');
}

async function lockedFiles(p) {
  const missing = {name:'optional.ini',rel:'optional.ini',present:false,lockState:null};
  await p.evaluate(rows => {
    window.qa.setInventoryRows(rows);
    window.qa.setInventoryLock({at:'2026-11-01T12:00:00Z'});
  }, [{...sr,lockState:'match'}, missing]);
  await tab(p, '组件与版本');
  await expect(p.getByText('当前组合已锁定', {exact:false})).toBeVisible();
  await expect(p.getByText('文件缺失',{exact:true}).last()).toBeVisible();
  const warning = p.getByText(/项文件偏离锁定或缺失/);
  await expect(warning).toHaveCount(0);
  await p.evaluate(rows => window.qa.setInventoryRows(rows), [{...sr, present:false, lockState:'drift'}, missing]);
  await rescanComponents(p);
  await expect(warning).toContainText('1 项文件');
}

async function savedComponentPreview(p) {
  await p.evaluate(({game,row}) => {
    window.qa.setInventoryRows([row]);
    window.qa.setComponentSelection(game, {'dlss-sr':'qa-sr'});
  }, {game,row:{...sr, version:'3.6.0', lockState:'drift'}});
  await tab(p, '组件与版本');
  const bar=p.locator('.apply-bar');
  await expect(bar).toContainText('已指定 1 项版本覆盖');
  await expect(bar.getByRole('button',{name:'撤销草稿'})).toHaveCount(0);
  const apply=bar.getByRole('button',{name:'预览版本变更'});
  await expect(apply).toBeEnabled();
  await apply.click();
  const dialog=p.getByRole('dialog',{name:'应用前变更预览'});
  await expect(dialog).toBeVisible();
  const request=await p.evaluate(()=>window.qa.audit().componentRequests.at(-1));
  expect(request.draft).toEqual({});
  expect(request.selection).toEqual({'dlss-sr':'qa-sr'});
  expect(request.mode).toBe('patch');
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  expect(await p.evaluate(()=>window.qa.audit().componentRequests.some(r=>r.token))).toBe(false);
  await p.evaluate(row=>window.qa.setInventoryRows([{...row,bitness:32}]),sr);
  await rescanComponents(p);
  await expect(apply).toBeDisabled();
}

async function pipelineOwnership(p) {
  const proxy = {name:'winmm.dll',rel:'winmm.dll',present:true};
  await p.evaluate(row => window.qa.setInventoryRows([row]), proxy);
  await tab(p,'运行诊断');
  const open = () => p.getByText('管线组件',{exact:true}).click();
  await open();
  const groups = p.locator('.pipeline-row');
  await expect(groups.filter({hasText:'winmm.dll'})).toHaveCount(1);
  await expect(groups.filter({hasText:'其他检测到的文件'})).toContainText('winmm.dll');
  await expect(groups.filter({hasText:/RTX Encore|老游戏管线/})).toHaveCount(0);
  await tab(p,'组件与版本');
  await p.evaluate(row => window.qa.setInventoryRows([row, {...row, rel:'Plugins/winmm.dll', proxyRoute:'encore'}]), proxy);
  await tab(p,'运行诊断');
  await open();
  await expect(groups.filter({hasText:'RTX Encore'})).toContainText('winmm.dll');
  await expect(groups.filter({hasText:'其他检测到的文件'})).toContainText('winmm.dll');
  await expect(groups.filter({hasText:'老游戏管线'})).toHaveCount(0);
}

async function nativeNeuralInventory(p) {
  const pair = ['nvngx_dlssnr.dll', 'sl.dlss_nr.dll'].map(name => ({
    name, rel:'Streamline/' + name, present:true, nativeNeural:true,
  }));
  await p.evaluate(({rows, runtime}) => {
    window.qa.setInventoryRows(rows);
    window.qa.setRuntimeOverride(runtime);
  }, {rows:pair, runtime:stopped});
  await tab(p,'组件与版本');
  await expect(p.locator('.component-summary-strip')).toContainText(/已检测文件\s*·\s*2/);
  const summary = p.getByText('检测到游戏原生神经渲染组件', {exact:true});
  await summary.click();
  for (const row of pair) await expect(summary.locator('..')).toContainText(row.rel);
  await tab(p,'运行诊断');
  await expect(p.locator('.runtime-offline-card')).toBeVisible();
  await expect(p.locator('.runtime-offline-card').getByRole('button')).toHaveCount(0);
  await p.getByText('管线组件',{exact:true}).click();
  const group = p.locator('.pipeline-row').filter({hasText:'游戏原生神经渲染组件'});
  await expect(group).toContainText('已检测 2 个文件');
  for (const row of pair) {
    await expect(group).toContainText(row.name);
    await expect(p.locator('.pipeline-row').filter({hasText:row.name})).toHaveCount(1);
  }
  for (const failure of [false, null]) {
    await tab(p,'兼容与显存');
    await p.evaluate(value => window.qa.setInventoryRows(value), failure);
    await tab(p,'运行诊断');
    await expect(p.locator('.runtime-offline-card')).toBeVisible();
    await expect(p.getByText('管线组件',{exact:true})).toHaveCount(0);
    await tab(p,'兼容与显存');
    await p.evaluate(rows => window.qa.setInventoryRows(rows), pair);
    await tab(p,'运行诊断');
    await expect(p.getByText('管线组件',{exact:true})).toBeVisible();
  }
  await p.evaluate(row => window.qa.setInventoryRows([row]), {
    ...pair[0], nativeNeural:false, externalOwner:'RTXManager 燕云套件', source:'RTXManager 燕云套件',
  });
  await tab(p,'组件与版本');
  await rescanComponents(p);
  await expect(p.locator('.installed-files-table .file-status-badge').filter({hasText:'RTXManager 燕云套件'})).toBeVisible();
  await expect(summary).toHaveCount(0);
}

async function pipelineModulePaths(p) {
  const rows = [
    {name:'winmm.dll',rel:'winmm.dll'},
    {name:'winmm.dll',rel:'Plugins/winmm.dll',version:'1.2.3.4',recordedVersion:'1.2.3.0'},
    {name:'version.dll',rel:'version.dll'},
    {name:'ReShade64.dll',rel:'C:/Shared/ReShade64.dll',scope:'shared'},
    {name:'dxgi.dll',rel:'dxgi.dll'},
  ].map(row => ({...row,present:true}));
  await p.evaluate(rows => {
    window.qa.setInventoryRows(rows);
    window.qa.setRuntimeOverride({
      processState:'running', nr:{state:'unknown'}, mfg:{state:'unknown'},
      modules:[
        {name:'winmm.dll',path:'D:\\QA\\GAME\\PLUGINS\\WINMM.DLL'},
        {name:'version.dll',path:'C:/Windows/System32/version.dll'},
        {name:'ReShade64.dll',path:'C:\\Shared\\ReShade64.dll'},
        {name:'dxgi.dll',path:''},
      ],
    });
  }, rows);
  await tab(p,'运行诊断');
  await p.getByText('管线组件',{exact:true}).click();
  const chips = p.locator('.pipeline-file-chip');
  const loaded = p.locator('.pipeline-file-chip[data-loaded]');
  await expect(loaded).toHaveCount(2);
  await expect(loaded.filter({hasText:'winmm.dll'})).toHaveCount(1);
  await expect(chips.filter({hasText:'winmm.dll'}).first()).not.toHaveAttribute('data-loaded','true');
  await expect(loaded.filter({hasText:'ReShade64.dll'})).toHaveCount(1);
  await expect(chips.filter({hasText:'dxgi.dll'})).toContainText('同名模块 · 路径未确认');
  await expect(loaded.filter({hasText:'ReShade64.dll'}).getByText('ReShade64.dll',{exact:true})).toHaveCSS('user-select','text');
  await expect(chips.getByText('同名模块 · 路径未确认',{exact:true})).toHaveCSS('user-select','none');
  await tab(p,'组件与版本');
  const locations=p.getByRole('button',{name:'2 个文件位置'});
  const group=p.locator('.installed-files-table tbody tr').filter({has:locations});
  await expect(group.getByText('无版本信息',{exact:true})).toHaveCSS('user-select','none');
  await expect(group.getByText('1.2.3.4',{exact:true})).toHaveCSS('user-select','text');
  await expect(group.getByText('未选择替换',{exact:true})).toHaveCSS('user-select','none');
  await expect(group.getByText('1.2.3.0（安装记录）',{exact:true})).toHaveCSS('user-select','text');
  await locations.click();
  await expect(p.locator('.file-copy-subrow > td').first()).toHaveCSS('box-shadow','none');
}

async function offlineRoute(p) {
  await p.evaluate(value => window.qa.setRuntimeOverride(value), stopped);
  await tab(p,'运行诊断');
  const chip = label => p.locator('.runtime-offline-head .diag-context-chip').filter({hasText: label});
  await expect(chip('当前路线')).toContainText('尚未部署');
  await expect(p.locator('.runtime-offline-card p')).toHaveCSS('user-select','none');
  await expect(chip('待应用方案')).toHaveCount(0);
  await tab(p,'画质与补帧');
  await p.getByRole('radiogroup',{name:'实现方案'}).getByRole('radio',{name:/ANR FG B20/}).click();
  await tab(p,'运行诊断');
  await expect(chip('当前路线')).toContainText('尚未部署');
  await expect(chip('待应用方案')).toContainText('ANR FG B20');
  // Simulate an existing receipt while the editor still has a different draft.
  await p.evaluate(dir => window.lab.install(dir,dir+'\\game.exe','native','auto','route-plan'), game);
  await tab(p,'兼容与显存');
  await p.getByRole('tabpanel').getByRole('button',{name:'重新检查',exact:true}).click();
  await tab(p,'运行诊断');
  await expect(chip('当前路线')).toContainText('原生 DLSS（RenoDX）');
  await expect(chip('待应用方案')).toContainText('ANR FG B20');
}

async function deploymentVerification(p) {
  const exe = game + '\\game.exe';
  const plugin = 'renodx-example.addon', path = game + '\\' + plugin;
  const now = Date.now(), receipt = new Date(now - 60_000).toISOString();
  const row = {...sr, name:plugin, rel:plugin, sha256:'hash-A', receiptSha256:'hash-A'};
  const live = {processState:'running', process:{exe, startedAt:new Date(now - 20_000).toISOString()},
    modules:[{name:plugin,path}], nr:{state:'idle'},
    mfg:{state:'active',at:now, fpsAt:now, sourceFps:40, reportedOutputFps:80}};
  await p.evaluate(async ({dir,exe,row,receipt,live}) => {
    await window.lab.install(dir,exe,'native','auto','route-plan');
    window.qa.setInventoryRows([row]);
    window.qa.setInventoryContext({exePath:exe,lastApplied:{at:receipt,restartRequired:true}});
    window.qa.setRuntimeOverride(live);
  }, {dir:game,exe,row,receipt,live});
  await tab(p,'兼容与显存');
  await p.getByRole('tabpanel').getByRole('button',{name:'重新检查',exact:true}).click();
  const strip = p.getByRole('region',{name:'部署验证'});
  await strip.getByRole('button',{name:/加载/}).click();
  await expect(strip).toContainText('实测 2.00×');
  await expect(strip).toContainText('已匹配受管模块');
  await expect(p.locator('.runtime-modules-details')).toHaveAttribute('open','');
  await strip.getByRole('button',{name:/文件/}).click();
  await expect(p.getByRole('heading',{name:'已安装组件与文件'})).toBeFocused();
  async function runtime(value) {
    await tab(p,'组件与版本');
    await p.evaluate(v => window.qa.setRuntimeOverride(v),value);
    await tab(p,'运行诊断');
  }
  await runtime({...live,checkedAt:now-90_000});
  await expect(p.locator('.runtime-summary')).toHaveText('运行记录已过期');
  await expect(p.locator('.runtime-exe-banner')).toContainText('可执行文件');
  await expect(p.locator('.pipeline-file-chip[data-loaded], .runtime-card [data-live]')).toHaveCount(0);
  const auto=p.getByRole('switch',{name:'自动刷新'});
  await auto.click();
  await expect(p.locator('.runtime-poll-pill')).toBeVisible();
  await expect(p.locator('.runtime-poll-pill')).not.toHaveAttribute('data-running','true');
  await expect(p.getByRole('tab',{name:'运行诊断',exact:true}).locator('.tab-dot')).toHaveCount(0);
  await auto.click();
  await runtime({...live,process:{exe,startedAt:new Date(now-120_000).toISOString()}});
  await expect(strip).toContainText('等待游戏重启');
  await expect(strip).toContainText('本组合上次观察到补帧输出');
  await expect(strip).not.toContainText('神经渲染');
  await runtime({...live, nr:{state:'active',at:now - 25_000}, mfg:{state:'idle'}});
  await expect(strip).toContainText('已匹配受管模块');
  await expect(strip).toContainText('待采样');
  await expect(strip).not.toContainText('神经渲染');
  await runtime({...live, nr:{state:'active',at:now - 1000}, mfg:{state:'idle'}});
  await expect(strip).toContainText('已观察到神经渲染输出');
  await expect(strip).toContainText('本组合上次观察到补帧输出');
  await runtime({...live,process:{...live.process,exe:game+'\\other.exe'}});
  await expect(strip).toContainText('待验证加载');
  await expect(strip).toContainText('待采样');
  await runtime({...live,mfg:{...live.mfg,at:Date.now(),fpsAt:now-60_000}});
  await expect(strip).toContainText('已观察到补帧输出');
  await expect(strip).not.toContainText('实测');
  await p.evaluate(row => window.qa.setInventoryRows([row]), {...row,sha256:'hash-B'});
  await runtime(stopped);
  await expect(strip).toContainText('受管文件待核对');
  await expect(strip).toContainText('历史补帧记录');
  await expect(strip).toContainText('历史神经渲染记录');
}

async function afterApply(p) {
  await p.clock.install();
  const exe = game + '\\game.exe';
  const row = {...sr, sha256:'hash-A', receiptSha256:'hash-A'};
  await p.evaluate(async ({game, exe, row, stopped}) => {
    await window.lab.componentPrepare();
    await window.lab.install(game, exe, 'native', 'auto', 'route-plan');
    window.qa.setReceiptExe('game.exe');
    window.qa.setInventoryContext({exePath:exe});
    window.qa.setInventoryRows([row]);
    window.qa.setRuntimeOverride(stopped);
  }, {game, exe, row, stopped});
  await tab(p, '兼容与显存');
  await p.getByRole('tabpanel').getByRole('button',{name:'重新检查',exact:true}).click();
  await tab(p, '画质与补帧');
  const next = p.locator('.verification-next'), bar = p.locator('.apply-bar');
  const machines = p.getByRole('radiogroup',{name:'实现方案',exact:true});
  const modes = p.getByRole('radiogroup',{name:'补帧倍率',exact:true});
  await modes.getByRole('radio',{name:/^2×/}).click();
  const open = bar.getByRole('button',{name:'预览并应用',exact:true});
  const dialog = p.getByRole('dialog',{name:'应用前变更预览'});
  await open.click();
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  await expect(next).toHaveCount(0);
  await open.click();
  // Expire the fixture's review token between preview and confirmation.
  await p.evaluate(()=>window.qa.setReviewedPlan({token:'replaced-plan'}));
  await dialog.getByRole('button',{name:'确认应用',exact:true}).click();
  await expect(p.getByText(/wrong preview token/).first()).toBeVisible();
  await expect(next).toHaveCount(0);
  await p.evaluate(dir=>window.qa.setReviewedPlan({token:'unchanged',dir,kind:'enhanced',
    rows:[{rel:'unchanged.dll',action:'keep'}],conflicts:[]}), game);
  await open.click();
  await dialog.getByRole('button',{name:'确认应用',exact:true}).click();
  await expect(open).toHaveCount(0);
  await expect(next).toHaveCount(0);
  await p.evaluate(()=>window.qa.setReviewedPlan(null));
  await modes.getByRole('radio',{name:/^2×/}).click();
  await open.click();
  await dialog.getByRole('button',{name:'确认应用',exact:true}).click();
  await expect(next, 'the confirmed deployment offers to launch its stopped target').toContainText('等待启动游戏');
  await expect(p.getByRole('button',{name:'启动游戏',exact:true})).toHaveCount(1);
  const initialReads = await p.evaluate(()=>window.qa.audit().runtimeReads);
  await p.clock.fastForward(31000);
  await expect(next).toContainText('核对目标游戏的运行状态');
  expect(await p.evaluate(()=>window.qa.audit().runtimeReads)).toBe(initialReads);
  await expect(next.getByRole('button',{name:'运行诊断'})).toBeVisible();
  await p.evaluate(stopped=>{
    // The fixture bridge lives in Electron's isolated preload world.
    window.qa.setRuntimeOverride({...stopped,checkedAt:Date.now()});
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  }, stopped);
  await p.clock.fastForward(1200);
  await expect(next, 'returning to the window refreshes the expired stopped snapshot').toContainText('等待启动游戏');
  const refreshFiles = bar.getByRole('button',{name:'重新检测文件',exact:true});
  await refreshFiles.click();
  await expect(next).toContainText('等待启动游戏');
  await machines.getByRole('radio',{name:/ANR FG B20/}).click();
  await expect(next).toHaveCount(0);
  await machines.getByRole('radio',{name:/^原生 DLSS（RenoDX）/}).click();
  await expect(next).toContainText('等待启动游戏');
  const exePicker = p.getByRole('combobox',{name:'可执行文件',exact:true});
  await exePicker.click(); await p.getByRole('option',{name:/Alt.*game\.exe/i}).click();
  await expect(next).toHaveCount(0);
  await exePicker.click(); await p.getByRole('option',{name:/^game\.exe\s/}).click();
  await expect(next).toContainText('等待启动游戏');
  await p.locator('.game-list').getByRole('button',{name:/Unconfigured game/}).click();
  await expect(next).toHaveCount(0);
  await p.locator('.game-list').getByRole('button',{name:/Workflow test/}).click();
  await expect(next).toContainText('等待启动游戏');
  if (process.env.NEURALFRAME_QA_OUT)
    await p.locator('.deployment-verification').screenshot({path:require('node:path').join(process.env.NEURALFRAME_QA_OUT,'after-apply-launch.png')});
  await next.getByRole('button',{name:'启动游戏',exact:true}).click();
  await expect(p.getByRole('tab',{name:'运行诊断'})).toHaveAttribute('aria-selected','true');
  expect(await p.evaluate(()=>window.qa.audit().launchTarget)).toEqual({dir:game,exe});
  await expect(p.getByRole('button',{name:/^(立即)?启动游戏$/})).toHaveCount(1);
  const probe = p.getByRole('button',{name:'立即检测',exact:true});
  const refresh = async value => {
    await p.evaluate(runtime=>window.qa.setRuntimeOverride(runtime),value);
    await probe.click();
  };
  const sampleTime = await p.evaluate(()=>Date.now());
  const live = {checkedAt:sampleTime,processState:'running',process:{exe,startedAt:new Date(sampleTime).toISOString()},
    modules:[{name:sr.name,path:game+'\\'+sr.rel}],nr:{state:'idle'},mfg:{state:'idle'}};
  await refresh({...live,process:{exe,startedAt:new Date(sampleTime-90000).toISOString()}});
  await expect(next).toContainText('请重启游戏');
  await refresh({...live,process:{exe}});
  await expect(next).toContainText('尚未确认当前游戏的启动时间');
  await refresh({...live,process:{...live.process,moduleError:'denied'},modules:[]});
  await expect(next).toContainText('模块读取受限');
  await refresh({...live,process:{...live.process,exe:game+'\\Alt\\game.exe'}});
  await expect(next).toContainText('核对目标游戏的运行状态');
  const sample = {state:'active',requestedMode:'dynamic',appliedMode:'dynamic',at:sampleTime,fpsAt:sampleTime,sourceFps:41,reportedOutputFps:82};
  await refresh({...live,mfg:sample});
  await expect(next).toHaveCount(0);
  await expect(p.locator('.deployment-verification')).toContainText('实测 2.00×');
  const dynamic = p.getByText('组件已应用动态控制',{exact:true});
  const fps = p.getByText('41.0 → 82.0',{exact:true});
  await expect(fps).toBeVisible();
  await dynamic.evaluate(el=>{el.dataset.sampleIdentity='before';});
  await fps.evaluate(el=>{el.dataset.sampleIdentity='before';});
  const nextSampleTime = await p.evaluate(()=>Date.now());
  await refresh({...live,mfg:{...sample,at:nextSampleTime,fpsAt:nextSampleTime,sourceFps:42,reportedOutputFps:84}});
  await expect(dynamic).toHaveAttribute('data-sample-identity','before');
  await expect(p.getByText('42.0 → 84.0',{exact:true})).toHaveAttribute('data-sample-identity','before');
  await expect(p.getByText('42.0 → 84.0',{exact:true})).toHaveCSS('animation-name','none');
  await refresh({...live,mfg:{...sample,appliedMode:'unknown',at:nextSampleTime}});
  await expect(p.getByText('尚未确认动态控制生效',{exact:true})).not.toHaveAttribute('data-sample-identity','before');
}

async function summaryAndPreview(p) {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const {ComponentReview} = require('../src/core/component-review');
  const preview = require('../src/core/preview-fs');
  const {writePe} = require('../test/fixtures/pe');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nf-preview-qa-'));
  const messages = [];
  p.on('pageerror', error => messages.push(error.message));
  p.on('console', item => { if (item.type() === 'error') messages.push(item.text()); });
  try {
    const dir = path.join(root, 'game'), profile = path.join(root, 'profile');
    await fs.mkdir(dir);
    writePe(path.join(dir, 'game.exe'), {bitness:64,text:'D3D12CreateDevice'});
    const fg = path.join(dir,'nvngx_dlssg.dll'), model = path.join(root,'model.dll');
    writePe(fg, {bitness:64,version:[310,1,0,0]});
    writePe(model, {bitness:64,version:[310,8,0,0]});
    writePe(path.join(dir,'nvngx_dlssnr.dll'), {bitness:64,version:[310,2,0,0]});
    writePe(path.join(dir,'dxgi.dll'), {bitness:64,version:[6,0,0,0]});
    const review = new ComponentReview(profile);
    const plan = await review.run(dir, {kind:'enhanced'}, async () => {
      preview.filePurpose(fg,'reuse');
      const layer = path.join(path.dirname(review.root),'reshade-vulkan');
      await preview.fs.promises.mkdir(layer,{recursive:true});
      await preview.fs.promises.copyFile(model,path.join(layer,'ReShade64.dll'));
      await preview.fs.promises.copyFile(model,path.join(dir,'nvngx_dlssnr.dll'));
      await preview.fs.promises.unlink(path.join(dir,'dxgi.dll'));
      await preview.fs.promises.writeFile(path.join(dir,'unclassified.bin'),'QA');
      return {ok:true};
    });
    await p.evaluate(async ({game,plan}) => {
      window.qa.setReviewedPlan(plan);
      await window.lab.componentPrepare();
      await window.lab.install(game,game+'\\game.exe','native','auto','route-plan');
    }, {game,plan:plan.preview});
    await tab(p,'兼容与显存');
    await p.getByRole('tabpanel').getByRole('button',{name:'重新检查',exact:true}).click();
    await tab(p,'画质与补帧');
    const combo = p.locator('.setup-combo'), modes = p.getByRole('radiogroup',{name:'补帧倍率',exact:true});
    await expect(combo).toContainText('与已部署一致');
    await modes.getByRole('radio',{name:/^2×/}).click();
    await expect(combo).toContainText('含未应用草稿');
    await expect(combo.locator('.setup-combo-item').filter({hasText:'补帧'})).toContainText('DLSS-G · 2×');
    const diff = combo.locator('.setup-combo-diff');
    await expect(diff).toHaveText('关闭→2×');
    await modes.getByRole('radio',{name:/^关闭/}).click();
    await expect(diff).toHaveCount(0);
    await expect(combo).toContainText('与已部署一致');
    await modes.getByRole('radio',{name:/^2×/}).click();
    const shared = p.locator('.setup-facts > div').filter({has:p.getByText('共享运行库',{exact:true})});
    await expect(shared).toContainText('nvngx_dlssg.dll');
    await expect(shared).not.toContainText('nvngx_dlss.dll');
    const out = process.env.NEURALFRAME_QA_OUT;
    if (out) await p.locator('.setup-status').screenshot({path:path.join(out,'game-summary.png')});
    await p.locator('.apply-bar').getByRole('button',{name:'预览并应用',exact:true}).click();
    const dialog = p.getByRole('dialog',{name:'应用前变更预览'}), impact = dialog.getByRole('group',{name:'功能影响'});
    for (const fact of ['复用','DLSS-G','写入','神经渲染模型','310.8.0.0','跨游戏共享']) await expect(impact).toContainText(fact);
    await expect(dialog).toContainText('使用同一共享组件的其他游戏');
    await expect(dialog.getByRole('row').filter({hasText:'nvngx_dlssnr.dll'})).toContainText('替换');
    const counts = dialog.locator('.preview-counts');
    const unknown = dialog.getByRole('button',{name:'查看未归类文件'});
    const above = (first, second) => first.evaluate((a,b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING), second);
    expect(await above(counts, await unknown.elementHandle())).toBe(true);
    expect(await above(unknown, await impact.elementHandle())).toBe(true);
    const replace = counts.getByRole('button',{name:'替换 1'});
    await replace.focus();
    await replace.press('Enter');
    await expect(replace).toHaveAttribute('aria-pressed','true');
    await expect(dialog.locator('tbody tr')).toHaveCount(1);
    await expect(dialog.locator('tbody')).toContainText('nvngx_dlssnr.dll');
    const remove = counts.getByRole('button',{name:'删除 1'});
    await remove.click();
    await expect(replace).toHaveAttribute('aria-pressed','false');
    await expect(dialog.locator('tbody tr')).toHaveCount(1);
    await expect(dialog.locator('tbody')).toContainText('dxgi.dll');
    await remove.click();
    await expect(unknown).toHaveAttribute('aria-pressed','false');
    await expect(dialog.getByRole('row').filter({hasText:'ReShade64.dll'})).toBeVisible();
    const modelGroup = impact.getByRole('button',{name:/神经渲染模型/});
    await modelGroup.click();
    await expect(modelGroup).toHaveAttribute('aria-pressed','true');
    await expect(dialog.getByRole('row').filter({hasText:'nvngx_dlssnr.dll'})).toBeVisible();
    await expect(dialog.getByRole('row').filter({hasText:'ReShade64.dll'})).toHaveCount(0);
    await expect(dialog).toContainText('共 4 项文件变更');
    await expect(dialog).toContainText('使用同一共享组件的其他游戏');
    await expect(dialog.getByRole('button',{name:'确认应用'})).toBeEnabled();
    const reused = impact.getByRole('button',{name:/复用.*DLSS-G/});
    await reused.click();
    await expect(dialog.getByRole('row').filter({hasText:'nvngx_dlssg.dll'})).toBeVisible();
    await expect(modelGroup).toHaveAttribute('aria-pressed','false');
    await unknown.click();
    await expect(unknown).toHaveAttribute('aria-pressed','true');
    await expect(dialog.getByRole('row').filter({hasText:'unclassified.bin'})).toBeVisible();
    await expect(dialog.getByRole('row').filter({hasText:'ReShade64.dll'})).toHaveCount(0);
    await dialog.getByRole('button',{name:'显示全部文件'}).click();
    await expect(dialog.getByRole('row').filter({hasText:'ReShade64.dll'})).toBeVisible();
    if (out) await dialog.screenshot({path:path.join(out,'deployment-preview.png')});
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await expect(combo).toContainText('含未应用草稿');
    expect(await p.evaluate(() => window.qa.audit().applied)).toBe(0);
    await p.evaluate(plan => window.qa.setReviewedPlan({...plan,conflicts:['QA：版本已锁定']}), plan.preview);
    await p.locator('.apply-bar').getByRole('button',{name:'预览并应用',exact:true}).click();
    const conflict = dialog.getByRole('alert');
    await expect(conflict).toContainText('QA：版本已锁定');
    expect(await above(conflict, await counts.elementHandle())).toBe(true);
    await replace.click();
    await expect(conflict).toBeVisible();
    await expect(dialog.getByRole('button',{name:'确认应用'})).toBeDisabled();
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await p.evaluate(plan => window.qa.setReviewedPlan(plan), plan.preview);
    await p.locator('.apply-bar').getByRole('button',{name:'预览并应用',exact:true}).click();
    await expect(dialog.getByRole('button',{name:'显示全部文件'})).toHaveCount(0);
    await modelGroup.click();
    await dialog.getByRole('button',{name:'确认应用',exact:true}).click();
    await expect.poll(() => p.evaluate(() => window.qa.audit().applied)).toBe(1);
    expect(await p.evaluate(() => window.qa.audit().requests.at(-1).token)).toBe(plan.preview.token);
    expect(await p.locator('vite-error-overlay').count()).toBe(0);
    expect(messages).toEqual([]);
  } finally {
    await fs.rm(root,{recursive:true,force:true});
  }
}

async function loadedModules(p) {
  const proxies = ['winmm.dll','DInput8.DLL','version.dll','d3d9.dll','vulkan-1.dll','libxell.dll'];
  await p.evaluate(names => window.qa.setRuntimeOverride({
    processState:'running', nr:{state:'unloaded',label:'尚未加载'}, mfg:{state:'unloaded',label:'尚未加载'},
    modules:[...names.map(name => ({name,path:'D:/QA/Game/'+name})), {name:'audio.dll',path:'D:/DLSS/audio.dll'}]
  }), proxies);
  await tab(p,'运行诊断');
  await p.getByText('已加载模块',{exact:true}).click();
  const list = p.locator('.runtime-modules-list .path');
  await expect(list).toHaveCount(proxies.length + 1);
  await p.getByRole('button',{name:'仅看图形与注入模块'}).click();
  await expect(list).toHaveText(proxies.map(name => 'D:/QA/Game/'+name));
  await p.getByRole('searchbox',{name:'筛选已加载模块'}).fill('dinput');
  await expect(list).toHaveText(['D:/QA/Game/DInput8.DLL']);
}

async function offlineLaunch(p) {
  await p.evaluate(value => {
    window.qa.setRuntimeOverride(value);
    window.qa.setLaunchResult({ok:false,message:'QA launch failed'});
  }, stopped);
  await tab(p,'运行诊断');
  const launch = p.getByRole('button',{name:'启动游戏',exact:true});
  const auto = p.getByRole('switch',{name:'自动刷新'});
  await expect(launch).toBeEnabled();
  const reads = () => p.evaluate(() => window.qa.audit().runtimeReads);
  const before = await reads();
  await p.clock.install();
  await launch.click();
  await expect(p.getByText('QA launch failed',{exact:true})).toBeVisible();
  await p.getByRole('alert').filter({hasText:'QA launch failed'}).getByRole('button',{name:'关闭提示'}).click();
  await expect(auto).not.toBeChecked();
  await p.clock.fastForward(5500);
  expect(await reads()).toBe(before);
  await p.evaluate(() => window.qa.setLaunchResult({ok:true}));
  await launch.click();
  await expect(auto).not.toBeChecked();
  await expect.poll(reads).toBeGreaterThan(before);
  const afterLaunch = await reads();
  await p.clock.fastForward(5500);
  expect(await reads()).toBe(afterLaunch);
  await auto.click();
  await expect(auto).toBeChecked();
  await expect(p.getByRole('tab',{name:'运行诊断',exact:true}).locator('.tab-dot')).toHaveCount(0);
  await p.clock.fastForward(5500);
  expect(await reads()).toBe(afterLaunch);
  await p.evaluate(() => window.qa.setRuntimeOverride({
    processState:'running', nr:{state:'unloaded'}, mfg:{state:'unloaded'}, modules:[]
  }));
  await p.clock.fastForward(15000);
  await expect.poll(reads).toBeGreaterThan(afterLaunch);
  await expect(p.locator('.runtime-offline-card')).toHaveCount(0);
  const runningReads = await reads();
  await p.clock.fastForward(5100);
  await expect.poll(reads).toBeGreaterThan(runningReads);
}

async function backupRead(p) {
  await tab(p,'组件与版本');
  const card = p.locator('.restore-row'), restore = card.getByRole('button',{name:'恢复原始文件'});
  await expect(card).toContainText('未检测到可恢复的原始备份文件');
  await p.evaluate(() => window.qa.holdGameRead('backup'));
  await rescanComponents(p);
  await expect(card).toContainText('正在检查备份');
  await expect(restore).toBeDisabled();
  await p.evaluate(() => window.qa.finishGameRead('backup','QA backup unavailable'));
  await expect(card.getByRole('alert')).toContainText('QA backup unavailable');
  await expect(card).not.toContainText('未检测到');
  await expect(restore).toBeDisabled();
  await p.evaluate(() => window.qa.setBackupAvailable(true));
  await card.getByRole('button',{name:'重试'}).click();
  await expect(restore).toBeEnabled();
  await expect(card).toContainText('使用游戏目录中的原始备份');
}

async function diagnosticsDisclosure(p) {
  await p.evaluate(value => window.qa.setRuntimeOverride(value), stopped);
  await tab(p,'组件与版本');
  await expect(p.getByRole('heading',{name:'推荐组件组合'})).toHaveCount(0);
  await expect(p.getByRole('button',{name:'配置组合'})).toHaveCount(0);
  await expect(p.getByText('自定义组件版本',{exact:true})).toHaveCount(0);
  await tab(p,'运行诊断');
  await expect(p.locator('.runtime-offline-card')).toBeVisible();
  await expect(p.locator('details.game-diagnostics')).toHaveCount(0);
  await expect(p.getByRole('button',{name:'查看兼容与显存',exact:true})).toHaveCount(0);
  await tab(p,'兼容与显存');
  await expect(p.getByRole('tab',{name:'兼容与显存',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(p.getByRole('tabpanel').getByRole('heading',{name:'兼容性与诊断'})).toBeVisible();
  await expect(p.locator('.apply-bar')).toContainText('基于磁盘文件与当前配置的静态检查及显存估算');
  const statusReadsBefore = await p.evaluate(() => window.qa.audit().statusReads);
  await p.evaluate(()=>window.qa.setDiagnosticBudget({estimatedTotalMB:4096,vramTotalMB:8192,usagePercent:50,headroomMB:4096}));
  await p.getByRole('tabpanel').getByRole('button',{name:'重新检查',exact:true}).click();
  await expect.poll(() => p.evaluate(() => window.qa.audit().statusReads)).toBeGreaterThan(statusReadsBefore);
  await expect(p.getByRole('meter')).toHaveAttribute('aria-valuenow','50');
  const warningDot=p.getByRole('tab',{name:'兼容与显存',exact:true}).locator('[data-tone="warn"]');
  await expect(warningDot).toHaveCount(0);
  await p.evaluate(()=>window.qa.setDiagnosticBudget({estimatedTotalMB:7220,vramTotalMB:8192,usagePercent:88,headroomMB:972,level:'safe'}));
  await p.getByRole('tabpanel').getByRole('button',{name:'重新检查',exact:true}).click();
  await expect(p.getByRole('meter')).toHaveAttribute('aria-valuenow','88');
  await expect(p.locator('.vram-bar')).toHaveAttribute('data-tone','ok');
  await expect(warningDot).toHaveCount(0);
  await p.evaluate(()=>window.qa.setDiagnosticBudget({estimatedTotalMB:9600,vramTotalMB:8000,usagePercent:120,headroomMB:-1600,level:'critical'}));
  await p.getByRole('tabpanel').getByRole('button',{name:'重新检查',exact:true}).click();
  const percent = p.locator('.vram-pct');
  await expect(percent).toHaveText('120%');
  await expect(warningDot).toHaveCount(1);
  await expect(p.getByRole('meter')).toHaveAttribute('aria-valuenow','100');
  await expect(p.getByRole('meter')).toHaveAttribute('aria-valuetext','120%');
  await p.evaluate(()=>document.documentElement.dataset.safeGraphics='true');
  await expect(percent).toHaveCSS('animation-name','none');
  await p.evaluate(()=>delete document.documentElement.dataset.safeGraphics);
  await p.emulateMedia({reducedMotion:'reduce'});
  await expect(percent).toHaveCSS('animation-name','none');
  await p.emulateMedia({reducedMotion:'no-preference'});
  await expect(percent).toHaveCSS('animation-name','num-flash');
  await expect(p.locator('.diag-row').filter({hasText:'DLL 冲突'})).toContainText('尚无检查数据');
  await p.evaluate(()=>{
    window.qa.setDiagnosticBudget({estimatedTotalMB:4096,vramTotalMB:8192,usagePercent:50,headroomMB:4096,level:'safe'});
    window.qa.setDiagnosticConflicts([{code:'DUPLICATE_HOOK',message:'QA hook conflict'}]);
  });
  await p.getByRole('tabpanel').getByRole('button',{name:'重新检查',exact:true}).click();
  await expect(p.locator('.diag-row').filter({hasText:'DLL 冲突'})).toContainText('1 项冲突');
  await expect(warningDot).toHaveCount(1);
  await expect(p.locator('.diagnostic-evidence')).toContainText('QA hook conflict');
  await expect(p.locator('.diagnostic-evidence li').filter({hasText:'QA hook conflict'})).toHaveCSS('user-select','text');
  await expect(p.locator('.diagnostic-evidence summary')).toHaveCSS('user-select','none');
  await expect(p.locator('.check-card').filter({hasText:'模块 DLL 冲突检查'})).toContainText('请查看「冲突与错误详情」。');
  await expect(p.locator('.check-card[data-state="warn"]').first()).toHaveCSS('box-shadow','none');
  for (const width of [1600, 960]) {
    await p.setViewportSize({width,height:900});
    const overview=p.locator('.diag-overview');
    const table=await overview.locator('.diag-table').boundingBox(), budget=await overview.locator('.vram-bar').boundingBox();
    const containerWidth=await p.locator('.game-tab-content').evaluate(el=>el.clientWidth);
    if (containerWidth>=730) expect(budget.x).toBeGreaterThanOrEqual(table.x+table.width-1);
    else expect(budget.y).toBeGreaterThanOrEqual(table.y+table.height-1);
    expect(await overview.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.NEURALFRAME_QA_OUT) await p.screenshot({path:require('node:path').join(process.env.NEURALFRAME_QA_OUT,'game-checks-'+width+'.png')});
  }
}

async function managedUpdateFlow(p) {
  const open = p.getByRole('button',{name:/升级已部署/});
  await open.click();
  const dialog = p.getByRole('dialog',{name:'升级已部署游戏'});
  const alpha = dialog.getByRole('checkbox',{name:'Workflow test'});
  const outside = dialog.locator('.managed-update-item').filter({hasText:'E:/Excluded/Archived'});
  const archived = outside.getByRole('checkbox',{name:'Archived'});
  await expect(alpha).toBeChecked();
  await expect(archived).not.toBeChecked();
  await expect(outside.getByRole('button',{name:'查看游戏'})).toHaveCount(0);
  await outside.getByRole('button',{name:'打开游戏目录'}).click();
  expect(await p.evaluate(()=>window.qa.audit().openedDir)).toBe('E:/Excluded/Archived');
  const check = dialog.getByRole('button',{name:'重新检查'});
  await alpha.uncheck();
  const list = dialog.locator('.managed-updates-list');
  const before = await list.boundingBox();
  await p.evaluate(()=>window.qa.holdGameRead('managed'));
  await check.click();
  await expect(alpha).toBeDisabled();
  expect(await list.boundingBox()).toEqual(before);
  await p.evaluate(()=>window.qa.finishGameRead('managed'));
  await expect(alpha).toBeEnabled();
  await expect(alpha).not.toBeChecked();
  await dialog.getByRole('button',{name:'全选库内游戏'}).click();
  await expect(archived).not.toBeChecked();
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  expect(await p.evaluate(()=>window.qa.audit().managedSelections)).toBeUndefined();
  await expect(open.locator('.managed-count')).toHaveText('2');
  await open.click();
  await p.evaluate(()=>window.qa.setManagedExpired(true));
  await dialog.getByRole('button',{name:/升级所选/}).click();
  expect(await p.evaluate(()=>window.qa.audit().managedSelections)).toEqual([['D:/QA/Game']]);
  await expect(dialog.getByRole('alert')).toContainText('预览已过期');
  await expect(list).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:/升级所选/})).toHaveCount(0);
  await check.click();
  await expect(dialog.getByRole('button',{name:/升级所选/})).toBeEnabled();
  await p.evaluate(()=>window.qa.setManagedExpired(false));
  await alpha.uncheck();
  await archived.check();
  await dialog.getByRole('button',{name:/升级所选/}).click();
  await expect(dialog.getByText('升级完成',{exact:true})).toBeVisible();
  await expect(dialog.getByText('E:/Excluded/Archived',{exact:true})).toBeVisible();
  expect(await p.evaluate(()=>window.qa.audit().managedSelections.at(-1))).toEqual(['E:/Excluded/Archived']);
  await dialog.getByRole('button',{name:'完成',exact:true}).click();
  await open.click();
  await dialog.getByRole('button',{name:'查看游戏',exact:true}).click();
  await expect(p.locator('.game-row.selected')).toContainText('Workflow test');
  await p.evaluate(()=>window.qa.setLibraryGames([]));
  const nav=p.getByRole('navigation');
  await nav.getByRole('button',{name:'首页',exact:true}).click();
  await p.getByRole('button',{name:'扫描游戏库',exact:true}).first().click();
  await nav.getByRole('button',{name:'游戏',exact:true}).click();
  await expect(p.locator('.game-row')).toHaveCount(0);
  await open.click();
  await expect(archived).not.toBeChecked();
  await expect(dialog.getByRole('button',{name:'未选择游戏'})).toBeDisabled();
}

module.exports = {gameSessionLogs, nativeOnlyTargets, savedStandaloneTuning, componentDraft, savedComponentPreview, lockedFiles, pipelineOwnership, nativeNeuralInventory, pipelineModulePaths, deploymentVerification, afterApply, summaryAndPreview, loadedModules, offlineLaunch, offlineRoute, backupRead, diagnosticsDisclosure, managedUpdateFlow};
