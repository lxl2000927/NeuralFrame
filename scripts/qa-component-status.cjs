const { launchFixture } = require('../test/fixtures/launch-electron.cjs');
const { expect } = require('@playwright/test');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {componentCompatibility}=require('../src/core/component-compatibility');
const {DEFINITIONS}=require('../src/core/component-definitions');
const output=process.env.NEURALFRAME_QA_OUT;
if(output)fs.mkdirSync(output,{recursive:true});
const compatibility=(component,extra={})=>componentCompatibility({component,...extra});
const local=(id,component,extra={})=>({id,component,version:id,source:'fixture/QA',present:true,
  compatibility:compatibility(component,{files:[{rel:'example.dll',sha256:'a'.repeat(64)}]}),...extra});
const remote=(id,component,extra={})=>({id,component,tag:id,repo:'fixture/QA',name:id+'.zip',size:2048,downloadable:true,
  compatibility:compatibility(component),...extra});
const snapshot={root:'QA',warnings:[],definitions:DEFINITIONS,
  packages:[local('unverified','mfg-renodx'),local('selectable','dlss-sr'),local('damaged','renodx-nr',{present:false}),
    local('internal','overlay'),local('wrong-sm','dlss-nr',{modelRequirements:{architectures:['120'],source:'fingerprint'}}),
    local('unknown-sm','dlss-nr',{files:[{rel:'nvngx_dlssnr.dll',bitness:64}]})],
  runtimePacks:[{id:'route',component:'feeder',version:'QA paired',repository:'fixture/QA',downloaded:false,size:2048,
    compatibility:compatibility('feeder',{trustedAdapter:true})}],
  updates:{checkedAt:new Date().toISOString(),errors:[],candidates:[
    remote('verify','encore'),
    remote('check-failed','renodx-multipass',{compatibility:{kind:'pending',ready:false,assessment:'unsupported',patchCheck:true,verificationIssue:'failed',label:'验证未通过',reason:'配套运行库有变化'}}),
    remote('route-version','feeder'),
  ]} };
const cases=[
  ['release:verify','verify','未验证 · 下载后核验','下载并校验'],
  ['local:unverified','unsupported','未验证',null],
  ['release:check-failed','check-failed','验证未通过','下载入库'],
  ['release:route-version','route-version','不可单独替换','下载入库'],
  ['runtime:route','route','组合按需下载','下载入库'],
  ['local:wrong-sm','incompatible','显卡架构不匹配',null],
  ['local:unknown-sm','model-check','模型架构待确认',null],
  ['local:damaged','repair','文件异常 · 需修复',null],
  ['local:internal','internal','软件内置 · 无需单独安装',null],
  ['local:selectable','selectable','游戏页可选',null],
];
const expectedFacts={
 verify:[/先校验身份/,/文件|指纹|确认/,/下载并校验.*程序是否支持/],
 unsupported:[/NeuralFrame 尚未验证.*不能通过 NeuralFrame 应用/,/已核验的 DLSS-G 版本组合.*控制接口/,/选择程序已支持的版本/],
 'check-failed':[/自动核验未通过/,/配套运行库有变化/,/选择程序已支持的版本/],
 'route-version':[/不可单独替换/,/Feeder 的客户端、宿主、着色器和叠加层控制协议需要成组匹配/,/查看配套版本.*不会更新路线/],
 route:[/预览组合.*缺少的组件/,/宿主.*运行库.*加载器/,/画质与补帧.*配置组合并预览/],
 incompatible:[/不能在本机应用/,/CUDA.*不包含当前显卡/,/选择包含本机 CUDA 架构的模型/],
 'model-check':[/架构尚未确认/,/不能据此判定兼容或不兼容/,/实际 DLL 检查显卡架构.*保留原配置/],
 repair:[/需要先修复文件/,/文件缺失或大小异常/,/重新导入.*原始文件/],
 internal:[/无需.*单独安装/,/随.*维护|软件内置/,/更新 NeuralFrame/],
 selectable:[/游戏页预览.*检查游戏支持/,/校验|选择|支持/,/游戏页选择.*预览/],
};
(async()=>{
 const { app, close } = await launchFixture();
 try {
  const p=await app.firstWindow();p.setDefaultTimeout(15000);
  const errors=[];p.on('pageerror',error=>errors.push(error.message));
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
  await p.evaluate(value=>window.qa.setComponentStatusFixture(value),snapshot);
  await p.getByRole('navigation').getByRole('button',{name:'组件',exact:true}).click();
  const catalog=p.locator('.component-catalog');
  await catalog.getByRole('searchbox',{name:'搜索组件'}).fill('QA');
  await expect(catalog.locator('[data-version-id]')).toHaveCount(cases.length);
  await catalog.getByRole('button',{name:/^筛选/}).click();
  const filter=catalog.getByRole('combobox',{name:'应用条件筛选'});
  for(const [id,state,label,action] of cases){
   await filter.click();await p.locator(`.select-popup [role="option"][data-value="${state}"]`).click();
   const row=catalog.locator('[data-version-id]');await expect(row).toHaveCount(1);
   await expect(row).toHaveAttribute('data-version-id',id);
   await expect(row.locator('.component-status')).toHaveText(label);
   await expect(row.locator('.component-status')).toHaveAttribute('title',/\S/);
   if(action)await expect(row.getByRole('button',{name:action,exact:true})).toBeEnabled();
   await row.locator('.component-status').click();
   const drawer=p.locator('.component-drawer');await expect(drawer).toBeVisible();
   await expect(drawer.locator('.component-support-badge')).toHaveText(label);
   if(['verify','unsupported','route-version','model-check','internal'].includes(state)){
    const colors=await drawer.locator('.component-support-badge').evaluate(el=>({actual:getComputedStyle(el).color,expected:getComputedStyle(document.documentElement).getPropertyValue('--muted').trim()}));
    // Resolve the theme token through CSS rather than comparing hex and rgb strings.
    const expected=await p.evaluate(value=>{const probe=document.createElement('span');probe.style.color=value;document.body.append(probe);const result=getComputedStyle(probe).color;probe.remove();return result;},colors.expected);
    assert.equal(colors.actual,expected,'Unconfirmed or managed-only conditions must not look like confirmed support');
   }
   if(state==='check-failed'){
    const colors=await drawer.locator('.component-support-badge').evaluate(el=>({actual:getComputedStyle(el).color,expected:getComputedStyle(document.documentElement).getPropertyValue('--warning-text').trim()}));
    const expected=await p.evaluate(value=>{const probe=document.createElement('span');probe.style.color=value;document.body.append(probe);const result=getComputedStyle(probe).color;probe.remove();return result;},colors.expected);
    assert.equal(colors.actual,expected,'Verification failure must visually stand out from unverified states');
   }
   await expect(drawer.getByText('能否应用',{exact:true})).toBeVisible();
   await expect(drawer.getByText('原因',{exact:true})).toBeVisible();
   await expect(drawer.getByText('下一步',{exact:true})).toBeVisible();
   const facts=await drawer.locator('.component-verdict-facts dd').allTextContents();
   assert.equal(facts.length,3);
   expectedFacts[state].forEach((pattern,index)=>assert.match(facts[index],pattern,`${state}: availability, reason and next step retain their distinct meanings`));
   if(state==='incompatible')assert.match(await drawer.innerText(),/本机 CUDA：sm_89 · 模型 CUDA：sm_120/);
   if(output&&state==='route-version')await p.screenshot({path:path.join(output,'component-status-drawer.png'),animations:'disabled'});
   await p.keyboard.press('Escape');await expect(drawer).toHaveCount(0);
  }
  await filter.click();await p.locator('.select-popup [role="option"][data-value="all"]').click();
  await catalog.getByRole('button',{name:/^筛选/}).click();
  await expect(catalog.locator('[data-version-id]')).toHaveCount(cases.length);
  if(output)await p.screenshot({path:path.join(output,'component-status-dark.png')});
  await p.setViewportSize({width:960,height:800});
  const overflow=await catalog.evaluate(el=>({width:el.clientWidth,content:el.scrollWidth}));
  assert.ok(overflow.content<=overflow.width+1,JSON.stringify(overflow));
  await p.evaluate(()=>document.documentElement.dataset.theme='light');
  if(output)await p.screenshot({path:path.join(output,'component-status-light-compact.png')});
  const gpu={name:'AMD Radeon RX 7800 XT',architecture:{sm:null},nvidiaPresent:false};
  await p.evaluate(gpu=>{
    window.qa.setGraphicsCatalog({gpu,profiles:{},stacks:[],models:[]});
    window.qa.setInventoryRows([{scope:'game',present:true,selectionTarget:true,bitness:64,name:'nvngx_dlssnr.dll',rel:'nvngx_dlssnr.dll'}]);
  },gpu);
  const nav=p.getByRole('navigation');
  await nav.getByRole('button',{name:'游戏',exact:true}).click();
  await p.getByRole('tab',{name:'组件与版本'}).click();
  const custom=p.locator('.game-version-overrides');
  await expect(p.locator('.installed-files-table')).toContainText('nvngx_dlssnr.dll');
  await expect(custom).toHaveCount(0);
  await nav.getByRole('button',{name:'组件',exact:true}).click();
  await catalog.getByRole('searchbox',{name:'搜索组件'}).fill('unknown-sm');
  const model=catalog.locator('[data-version-id="local:unknown-sm"] .component-status');
  await expect(model).toHaveText('需要 NVIDIA 显卡');
  await model.click();
  await expect(p.locator('.component-drawer .component-verdict-facts')).toContainText('已检测到的显示适配器均非 NVIDIA');
  const audit=await p.evaluate(()=>window.qa.audit());
  assert.equal(audit.requests.length,0,'Browsing component conditions must not apply a game configuration');
  assert.equal(audit.libraryDownload,undefined,'Reviewing status must not trigger downloads');
  assert.deepEqual(errors,[]);
  console.log('Component status UI: 10 states, filters, reasons, next steps, action labels and compact layout passed.');
 } finally {await close();}
 await require('./qa-component-presets.cjs').verifyComponentPresets();
})().catch(error=>{console.error(error);process.exitCode=1;});
