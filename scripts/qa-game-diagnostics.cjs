const { expect } = require('@playwright/test');

const tab = (p, name) => p.getByRole('tab', {name, exact:true}).click();
const game = 'D:\\QA\\Game';
const sr = {name:'nvngx_dlss.dll', rel:'nvngx_dlss.dll', present:true, selectionTarget:true, bitness:64};
const stopped = {processState:'stopped', modules:[], nr:{state:'stopped',label:'游戏未运行'}, mfg:{state:'stopped',label:'游戏未运行'}};

async function rescanComponents(p) {
  await p.locator('.section-toolbar').filter({hasText:'已安装组件与文件'}).getByRole('button').click();
  await p.getByRole('button', {name:'重新检测文件', exact:true}).click();
}

async function componentDraft(p) {
  await p.evaluate(row => window.qa.setInventoryRows([row]), sr);
  await tab(p, '组件与版本');
  await p.getByText('自定义组件版本', {exact:true}).click();
  await p.getByRole('combobox', {name:'DLSS 超分辨率'}).click();
  await p.getByRole('option', {name:/3\.7\.10/}).click();
  const apply = p.locator('.apply-bar').getByRole('button', {name:'应用版本草稿'});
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
  const summary = p.getByText('检测到游戏原生神经渲染组件', {exact:true});
  await summary.click();
  for (const row of pair) await expect(summary.locator('..')).toContainText(row.rel);
  await tab(p,'运行诊断');
  await expect(p.locator('.runtime-offline-card')).toBeVisible();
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
  await expect(p.locator('.diag-row').filter({hasText:'DLL 冲突'})).toContainText('尚无检查数据');
  await p.evaluate(()=>window.qa.setDiagnosticConflicts([{code:'DUPLICATE_HOOK',message:'QA hook conflict'}]));
  await p.getByRole('tabpanel').getByRole('button',{name:'重新检查',exact:true}).click();
  await expect(p.locator('.diag-row').filter({hasText:'DLL 冲突'})).toContainText('1 项冲突');
  await expect(p.locator('.diagnostic-evidence')).toContainText('QA hook conflict');
  await expect(p.locator('.check-card').filter({hasText:'模块 DLL 冲突检查'})).toContainText('请查看「冲突与错误详情」。');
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

module.exports = {componentDraft, lockedFiles, pipelineOwnership, nativeNeuralInventory, loadedModules, offlineLaunch, backupRead, diagnosticsDisclosure, managedUpdateFlow};
