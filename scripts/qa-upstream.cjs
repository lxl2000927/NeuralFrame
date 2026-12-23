'use strict';

const {launchFixture}=require('../test/fixtures/launch-electron.cjs');
const {expect}=require('@playwright/test');
const assert=require('node:assert/strict');
const path=require('node:path');
const out=process.env.NEURALFRAME_QA_OUT;

async function scenario(driver,version='0.10.11') {
  const {app,close}=await launchFixture({env:{NEURALFRAME_QA_UPSTREAM:'1',NEURALFRAME_QA_SOFTWARE_UPDATE:'1',
    NEURALFRAME_QA_DRIVER:driver,NEURALFRAME_QA_MISSING_SR:driver==='579.99' ? '1' : ''}});
  const errors=[];
  const page=await app.firstWindow();
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(6500);
  const capture=async name=>{if(out) await page.screenshot({path:path.join(out,'upstream-'+name+'.png')});};
  const role=(type,name)=>page.getByRole(type,{name,exact:typeof name==='string'});
  const choose=async(label,option)=>{
    await role('combobox',label).click();
    await role('option',option).click();
  };
  const nav=name=>page.getByRole('navigation').getByRole('button',{name,exact:true}).click();
  try {
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
    await page.evaluate(async version=>{
      const dir='D:\\QA\\Game',rel='SilverPalace\\Binaries\\Win64\\SilverPalaceClient-Win64-Shipping.exe';
      window.qa.setEngineCatalog(true);
      await window.lab.componentPrepare();
      window.qa.setReceiptExe(rel);
      await window.lab.setOptiscalerBuild(dir,version);
      await window.lab.install(dir,dir+'\\'+rel,'optiscaler','auto','route-plan');
    },version);
    await nav('游戏');
    await expect(page.locator('.game-row strong').filter({hasText:'白银之城'})).toHaveCount(1);
    await expect(page.locator('.game-detail h1').first()).toHaveText('白银之城');
    const group=role('group','OptiScaler 神经渲染参数');
    await expect(group).toBeVisible();
    if (version==='0.10.17') {
      await expect(group).toContainText('Source=Game');
      await expect(group).toContainText(/MaxInterpolatedFrames.*3.*4×/);
      await expect(role('combobox','超分加速（SR）')).toBeVisible();
      await expect(role('combobox','光线重建加速（RR）')).toBeVisible();
      await role('combobox','OptiScaler 构建版本').click();
      await expect(role('option',/^0\.10\.17 · RTXManager/)).toHaveCount(0);
      await page.keyboard.press('Escape');
    } else {
      await expect(group).not.toContainText('MaxInterpolatedFrames');
    }
    if (version==='0.10.16' || version==='0.10.17') {
      const mode=n=>'第 '+n+' 轮 · 计算方式';
      const scale=n=>'第 '+n+' 轮 · 工作分辨率';
      await expect(group).toContainText('分轮画质与计算复用');
      await expect(role('combobox',mode(2))).toHaveCount(0);
      await choose('渲染次数','3 次');
      await choose(mode(2),'复用 1/8 及以下');
      await expect(role('combobox',scale(3))).toBeDisabled();
      await choose(mode(3),'复用首轮 Transformer');
      await choose('第 3 轮 · 渲染强度','75%');
      await page.locator('.apply-bar').getByRole('button',{name:'预览并应用参数',exact:true}).click();
      await role('button','取消').click();
      const pending=()=>page.evaluate(()=>window.qa.audit().installRequests.at(-1).optiSettings);
      assert.deepEqual(await pending(),{version,values:{Passes:'3',Pass2BorrowBelow:'true',Pass2BorrowLevel:'8',
        Pass3BorrowTransformer:'true',Pass3Intensity:'0.75'}});
      await role('button','撤销参数修改').click();
      await choose('游戏内命名预设','分轮测试');
      await role('button','填入已识别参数').click();
      await expect(role('combobox',scale(2))).toHaveAttribute('data-value','0.75');
      await expect(role('combobox','第 3 轮 · 画面风格')).toHaveAttribute('data-value','1');
      await role('combobox',mode(3)).click();
      await expect(role('option','复用 1/8 及以下')).toBeDisabled();
      await page.keyboard.press('Escape');
      await group.locator('summary').first().click();
      await choose('第 2 轮 · 放大方式','匹配残差 + 独立超分');
      await choose('第 2 轮 · 独立超分','XeSS');
      for (const width of [1280,960]) {
        await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,w===960?720:900),width);
        await group.locator('.opti-pass').first().evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
        await expect.poll(()=>group.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
        await capture((version==='0.10.17' ? 'passes-017-' : 'passes-')+width);
      }
      await page.locator('.apply-bar').getByRole('button',{name:'预览并应用参数',exact:true}).click();
      await role('button','取消').click();
      assert.deepEqual(await pending(),{version,values:{Passes:'3',Pass3Style:'1',Pass2WorkingScale:'0.75',
        Pass2Transfer:'2',Pass2PrivateUpscaler:'3'}});
      await role('button','恢复首轮分辨率与缩放').click();
      await choose(mode(3),'复用首轮 Transformer');
      await choose('渲染次数','2 次');
      await expect(role('combobox',mode(3))).toHaveCount(0);
      await expect(page.locator('.apply-bar')).toContainText('1 项 OptiScaler 参数待应用');
      await choose('OptiScaler 构建版本',/^0\.10\.16 · RTXManager/);
      await expect(group).not.toContainText('MaxInterpolatedFrames');
      await expect(role('combobox','超分加速（SR）')).toHaveCount(0);
      await choose('渲染次数','2 次');
      await choose(mode(2),'重复上一轮改动');
      await expect(role('combobox',scale(2))).toHaveCount(0);
      await choose('OptiScaler 构建版本',/^0\.10\.11 · ShyVortex/);
      await expect(group).not.toContainText('分轮画质与计算复用');
      await choose('游戏内命名预设','分轮测试');
      await role('button','填入已识别参数').click();
      await page.locator('.apply-bar').getByRole('button',{name:'预览并应用安装方式',exact:true}).click();
      await role('button','取消').click();
      assert.deepEqual(await pending(),{version:'0.10.11',values:{Passes:'3'}});
      assert.deepEqual(errors,[]);
      return;
    }
    await expect(role('combobox','超分加速（SR）')).toBeVisible();
    if (driver==='579.99') {
      await expect(role('combobox','光线重建加速（RR）')).toHaveCount(0);
      await expect(group).toContainText('当前驱动未确认达到 580');
      await expect(role('combobox','超分加速（SR）')).toContainText('M-INT8 · 配套文件不完整');
      await choose('超分加速（SR）','M-INT8');
      await expect(role('combobox','超分加速（SR）')).toHaveAttribute('data-value','M-INT8');
      await expect(group).toContainText('待应用');
      await role('button','撤销参数修改').click();
      await expect(role('combobox','超分加速（SR）')).toContainText('配套文件不完整');
      await choose('OptiScaler 构建版本',/^0\.10\.11 · RTXManager/);
      await expect(role('combobox','超分加速（SR）')).toHaveCount(0);
      await expect(group).toContainText('NR 预设与画面校准');
      await choose('OptiScaler 构建版本',/^0\.10\.10 · ShyVortex/);
      await expect(group).not.toContainText('NR 预设与画面校准');
      assert.deepEqual(errors,[]);
      return;
    }
    await role('button','打开预设目录').click();
    assert.match(await page.evaluate(()=>window.qa.audit().openedDir),/Win64\\nr-presets$/);
    await choose('游戏内命名预设','精细自定义');
    await expect(role('button','填入已识别参数')).toBeDisabled();
    await choose('游戏内命名预设','夜景');
    await role('button','填入已识别参数').click();
    await expect(role('combobox','渲染次数')).toHaveAttribute('data-value','2');
    await choose('超分加速（SR）','Auto-INT8');
    await choose('光线重建加速（RR）','Mixed');
    for (const width of [1280,960]) {
      await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,w===960?720:900),width);
      await group.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      await expect.poll(()=>group.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
      await capture('opti-'+width);
    }
    await expect(page.locator('.apply-bar')).toContainText('5 项 OptiScaler 参数待应用');
    await page.locator('.apply-bar').getByRole('button',{name:'预览并应用参数',exact:true}).click();
    await role('button','取消').click();
    assert.deepEqual(await page.evaluate(()=>window.qa.audit().installRequests.at(-1).optiSettings),
      {version:'0.10.11',values:{WorkingScale:'0.67',Passes:'2',Intensity:'0.5',AmpereMfgSrMode:'Auto-INT8',AmpereMfgRrMode:'Mixed'}});
    await role('button','撤销参数修改').click();
    await expect(role('combobox','渲染次数')).toHaveAttribute('data-value','1');
    await role('radiogroup','实现方案').getByRole('radio',{name:/^Dlssg_for_sm86(?= |$)/}).click();
    await choose('补帧算法','XeSS');
    const note=page.locator('.sm86-compatibility');
    await expect(note).toContainText('白银之城');
    await note.scrollIntoViewIfNeeded();
    const [quality,rr]=await Promise.all(['帧生成质量','光线重建模式'].map(label=>role('combobox',label).boundingBox()));
    assert.ok(quality && rr && Math.abs(quality.height-rr.height)<1,'explanatory text must not stretch the adjacent control');
    if (quality.x!==rr.x) assert.ok(Math.abs(quality.y-rr.y)<1,'paired control rows must line up');
    await capture('silver');
    await choose('sm86 组件版本',/0\.4\.3 · 原版/);
    await expect(note).toHaveCount(0);
    await choose('sm86 组件版本',/0\.4\.3-bugfix2 · 原版/);
    await role('button','切回 DLSS 补帧').click();
    await expect(note).toHaveCount(0);
    await expect(role('combobox','补帧算法')).toHaveAttribute('data-value','DLSS');
    await nav('设置');
    await role('tab','软件更新').click();
    const toggle=role('switch','自动预下载更新');
    await expect(toggle).toHaveAttribute('aria-checked','false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked','true');
    await role('button','正在下载 0.1.4').click();
    const dialog=role('dialog','软件更新');
    await expect(dialog.getByRole('progressbar')).toHaveAttribute('value','1048576');
    await dialog.getByRole('button',{name:'稍后再说'}).click();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked','false');
    await toggle.click();
    await capture('auto');
    await nav('首页');
    await page.evaluate(()=>window.qa.setSoftwareProgress(3145728));
    await role('button','正在下载 0.1.4').click();
    await expect(dialog.getByRole('progressbar')).toHaveAttribute('value','3145728');
    await dialog.getByRole('button',{name:'稍后再说'}).click();
    await nav('首页');
    await page.evaluate(()=>window.qa.finishSoftwareDownload());
    await role('button','更新 0.1.4 已就绪').click();
    await expect(dialog).toContainText('更新已在后台下载并校验');
    assert.equal(await page.evaluate(()=>window.qa.audit().openedSoftware),undefined);
    await dialog.getByRole('button',{name:'打开安装程序'}).click();
    assert.equal(await page.evaluate(()=>window.qa.audit().openedSoftware),'NeuralFrame-0.1.4-Setup-x64.exe');
  } catch (error) {
    await capture('failure-'+driver).catch(()=>{});
    console.error(errors);
    throw error;
  } finally { await close(); }
  assert.deepEqual(errors,[]);
}
(async()=>{
  await scenario('580.01','0.10.16');
  await scenario('580.01','0.10.17');
  for (const driver of ['580.01','579.99']) await scenario(driver);
  console.log('PASS: 0.10.17 XeMFG cap, 0.10.16/17 per-pass quality, borrowing, NR presets, DX12, RTX 30 SR/RR driver gating, localized library, Silver Palace XeSS and background downloads');
})().catch(error=>{ console.error(error);process.exitCode=1;});
