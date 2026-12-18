const { launchFixture, openGamePresets } = require('../test/fixtures/launch-electron.cjs');
const { expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { HARDWARE_PROFILES, MODEL_DATABASE, RUNTIME_STACKS } = require('../src/core/neural-models');

const dir = 'D:\\QA\\Game';
const routeName = 'XeMFG 独立帧生成';
const pluginName = 'XeMFG · OptiScaler 插件';
const optiFgName = 'OptiFG · FSR 帧生成';
const optiHost = {hasOptiScalerConfig:true,optiFgHost:true};
const base = {
  hasNativeDlss:false, hasNativeFg:false, hasNativeDlssFg:false,
  hasXeMfgDx12Upscaler:false, hasXeMfgDlssSrDx12:false, hasXeMfgDlssSrVk:false, hasXeMfgDlssFgDx12:false,
  hasXeMfgDlssRrDx12:false, hasXeMfgDlssRrVk:false,
};
const cases = [
  ['DX12 XeSS/FSR input on Radeon', { hasXeMfgDx12Upscaler: true }, true],
  ['DX12 native DLSS-G alone', { hasNativeFg:true, hasNativeDlssFg:true, hasXeMfgDlssFgDx12:true }, true],
  ['RTX native Streamline switch', {hasNativeFg:true,hasNativeDlssFg:true,hasGameStreamlineFg:true,hasXeMfgDlssFgDx12:true},true,false,{gpu:'NVIDIA GeForce RTX 3070',gameSwitch:true}],
  ['DX12 native DLSS SR', { hasNativeDlss:true, hasXeMfgDlssSrDx12:true }, true],
  ['DX12 native DLSS RR', {hasXeMfgDlssRrDx12:true},true],
  ['DX12 generic DLSS modules without suitable exports', {hasNativeDlss:true,hasNativeDlssFg:true}, false],
  ['Vulkan native DLSS SR', { api:'vulkan', apiLabel:'Vulkan', hasNativeDlss:true, hasXeMfgDlssSrVk:true }, true],
  ['Proton Vulkan recommends XeMFG on RTX', {api:'vulkan',apiLabel:'Vulkan',hasNativeDlss:true,hasXeMfgDlssSrVk:true}, true,false,
    {os:'Linux 6.17 (x64)',gpu:'NVIDIA GeForce RTX 3070',nvidia:true}],
  ['Vulkan native DLSS RR', {api:'vulkan',apiLabel:'Vulkan',hasXeMfgDlssRrVk:true},true],
  ['Vulkan OptiScaler 10 host with only DLSS RR', {api:'vulkan',apiLabel:'Vulkan',xeMfgOptiHost:'dx12-vulkan',hasXeMfgDlssRrVk:true},false],
  ['Vulkan generic DLSS without Vulkan exports', {api:'vulkan',apiLabel:'Vulkan',hasNativeDlss:true},false],
  ['Vulkan with DX12-only DLSS SR', {api:'vulkan',apiLabel:'Vulkan',hasNativeDlss:true,hasXeMfgDlssSrDx12:true},false],
  ['Vulkan FG without SR', { api:'vulkan', apiLabel:'Vulkan', hasNativeDlssFg:true, hasXeMfgDlssFgDx12:true, hasXeMfgDx12Upscaler:true }, false],
  ['DX12 generic upscaler without matching input', { hasNativeUpscaler: true }, false],
  ['DX11 native DLSS SR', {apiLabel:'DirectX 11', hasNativeDlss:true, hasXeMfgDlssSrDx12:true}, false],
  ['DX12 anti-cheat', {hasNativeDlss:true, hasXeMfgDlssSrDx12:true, antiCheatWarning:true}, false],
  ['DX12 OptiScaler 10 host and XeSS SR', { xeMfgOptiHost: 'dx12', hasXeMfgDx12Upscaler: true }, false, true],
  ['Vulkan supported OptiScaler 10 host and Vulkan upscaler', { api: 'vulkan', apiLabel: 'Vulkan', xeMfgOptiHost: 'dx12-vulkan', hasXeMfgVkUpscaler: true }, false, true],
  ['Vulkan with DX12-only OptiScaler 10 build', {api:'vulkan',apiLabel:'Vulkan',xeMfgOptiHost:'dx12',hasNativeDlss:true,hasXeMfgDlssSrVk:true}, false],
  ['OptiScaler host without native super-resolution input', {xeMfgOptiHost:'dx12',hasNativeDlssFg:true,hasXeMfgDlssFgDx12:true}, false],
  ['OptiFG with native FSR 2 input on Radeon', {...optiHost,hasOptiFgDx12Upscaler:true,optiFgInputs:['fsr2']},false,false,{optiFg:true,multiExe:true}],
  ['OptiFG with FSR 3.0 input', {...optiHost,hasOptiFgDx12Upscaler:true,optiFgInputs:['fsr3']},false,false,{optiFg:true,english:true}],
  ['OptiFG with a verified DLSS-only input', {...optiHost,hasNativeDlss:true,hasOptiFgDx12Upscaler:true,optiFgInputs:['dlss']},false,false,{optiFg:true}],
  ['OptiFG generic upscaler file only', {...optiHost,hasNativeUpscaler:true},false,false,{reason:'OptiFG 需要游戏提供宿主能读取的超分输入。'}],
  ['OptiFG with an unverified DLSS input', {...optiHost,hasNativeDlss:true},false,false,{reason:'OptiFG 需要游戏提供宿主能读取的超分输入。'}],
  ['OptiFG in a Vulkan game', {...optiHost,api:'vulkan',apiLabel:'Vulkan',hasOptiFgDx12Upscaler:true},false,false,{reason:'OptiFG 需要 64 位 DirectX 12 游戏。'}],
  ['OptiFG in a protected game', {...optiHost,antiCheatWarning:true,hasOptiFgDx12Upscaler:true},false,false,{reason:'OptiFG 不支持带反作弊保护的游戏。'}],
  ['Unidentified OptiScaler configuration blocks standalone XeMFG', {hasOptiScalerConfig:true,hasXeMfgDx12Upscaler:true},false,false,{reason:'游戏已有 OptiScaler 配置，与独立 XeMFG 冲突。'}],
  ['AFMF RX 6000 exclusive fullscreen', {}, false, false, {gpu:'AMD Radeon RX 6800 XT',afmf:true,exclusive:true}],
  ['AFMF Radeon 780M', {}, false, false, {gpu:'AMD Radeon 780M Graphics',afmf:true}],
  ['AFMF Radeon 890M', {}, false, false, {gpu:'AMD Radeon(TM) 890M',afmf:true}],
  ['AFMF Radeon 700M series', {}, false, false, {gpu:'AMD Radeon™ 700M Series Graphics',afmf:true}],
  ['AFMF Radeon 800M series', {}, false, false, {gpu:'AMD Radeon 800M Series Graphics',afmf:true}],
  ['AFMF absent for generic Radeon Graphics', {}, false, false, {gpu:'AMD Radeon(TM) Graphics',afmf:false}],
  ['AFMF absent for RX 580', {}, false, false, {gpu:'AMD Radeon RX 580',afmf:false}],
  ['AFMF absent on Linux', {}, false, false, {os:'Linux 6.17 (x64)',afmf:false}],
  ['AFMF absent for DirectX 9', {api:'d3d9',apiLabel:'DirectX 9'}, false, false, {afmf:false}],
];

async function verifyOptiFg(page, setup, scheme, targetDir, input, fullCheck) {
  await expect(scheme.locator('[data-route="optifg"]')).toBeChecked();
  await scheme.locator('[data-route="optifg"]').click();
  const panel = page.getByRole('region',{name:optiFgName,exact:true});
  await expect(scheme).toHaveAttribute('data-value','optifg');
  await expect(scheme.getByRole('radio',{name:/OptiFG · FSR 帧生成/})).toBeFocused();
  await expect(panel.getByText('OptiScaler · AMD FidelityFX',{exact:true})).toBeVisible();
  await expect(scheme.getByRole('radio',{name:/Feeder \+ ReShade/})).toContainText('需 N 卡');
  await expect(scheme.getByRole('radio',{name:/Feeder \+ ReShade/})).toBeDisabled();
  await expect(panel.getByText(/Upscaler 输入和 FSR FG 输出/)).toBeVisible();
  await expect(panel.getByText(/已启用的 DLSS 神经渲染/)).toBeVisible();
  await expect(panel.getByText(/FG Active 和 HUD Fix/)).toBeVisible();
  const inputs = {fsr2:'FSR 2',fsr3:'FSR 3',dlss:'DLSS'};
  await expect(panel.getByText('可识别的游戏超分输入 · ' + inputs[input.optiFgInputs[0]],{exact:true})).toBeVisible();
  await expect(panel.getByText(/游戏需要允许当前显卡开启 DLSS/)).toHaveCount(input.optiFgInputs[0] === 'dlss' ? 1 : 0);
  await expect(panel.getByRole('combobox')).toHaveCount(0);
  await expect(page.getByRole('combobox',{name:/神经渲染模型|同时启用 DLSS 神经渲染/})).toHaveCount(0);
  if (!fullCheck) return;
  assert.equal(await panel.evaluate(node=>node.scrollWidth <= node.clientWidth+1),true);
  if (process.env.NEURALFRAME_QA_OUT) await panel.screenshot({path:path.join(process.env.NEURALFRAME_QA_OUT,'optifg-960.png'),animations:'disabled'});
  const exe = setup.getByRole('combobox',{name:'可执行文件',exact:true});
  await exe.click();
  await page.getByRole('option',{name:/^Alt\\game.exe/}).click();
  await expect(panel).toHaveCount(0);
  await expect(scheme).toHaveAttribute('data-value','');
  await exe.click();
  await page.getByRole('option',{name:/^game.exe/}).click();
  await scheme.locator('[data-route="optifg"]').click();
  await expect(scheme.getByRole('radio',{name:/OptiFG · FSR 帧生成/})).toBeFocused();
  const preview = panel.getByRole('button',{name:'预览帧生成设置'});
  await preview.click();
  await page.getByRole('heading',{name:'应用前变更预览'}).waitFor();
  await expect(page.getByRole('cell',{name:'OptiScaler.ini',exact:true})).toBeVisible();
  const audit = await page.evaluate(()=>window.qa.audit());
  assert.deepEqual(audit.requests.at(-1).patch,{route:'optifg',exePath:targetDir+'\\game.exe',apiOverride:'auto'});
  assert.equal(audit.prepared,0);
  await page.getByRole('button',{name:'确认应用',exact:true}).click();
  await expect(panel.getByText('已识别宿主').locator('+ dd')).toHaveText('OptiScaler · 0.2.0-patch1');
  const enabled = panel.getByText('已保存的 OptiFG 开关').locator('+ dd');
  await expect(enabled).toHaveText('开启');
  const more = page.locator('.apply-bar').getByRole('button',{name:'更多操作',exact:true});
  async function refresh() {
    await page.locator('.apply-bar').getByRole('button',{name:'重新检测文件',exact:true}).click();
  }
  await page.evaluate(dir=>window.qa.setGraphicsOnDisk(dir,{enabled:false}),targetDir);
  await refresh();
  await expect(enabled).toHaveText('关闭');
  await page.getByRole('tab',{name:'运行诊断',exact:true}).click();
  const disk = page.getByRole('region',{name:'OptiFG 磁盘配置'});
  await expect(disk).toContainText('实际补帧效果请在游戏内查看');
  await expect(disk.getByText('已保存的 OptiFG 开关').locator('+ dd')).toHaveText('关闭');
  await expect(disk.getByText(/XeMFG|已保存的固定倍率/)).toHaveCount(0);
  await page.getByRole('tab',{name:'画质与补帧',exact:true}).click();
  await page.evaluate(({dir,input})=>window.qa.setGraphicsEvidence(dir,{...input,hasOptiFgDx12Upscaler:false,optiFgInputs:[]}),{dir:targetDir,input});
  await refresh();
  await expect(preview).toBeDisabled();
  await expect(panel.getByRole('alert')).toHaveText('OptiFG 需要游戏提供宿主能读取的超分输入。');
  await more.click();
  await expect(page.getByRole('button',{name:'一键卸载并恢复'})).toBeEnabled();
}

async function runCase(label, input, eligible, pluginEligible, machine = {}) {
  const { app, close } = await launchFixture();
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].show());
    if(label === cases[0][0] || machine.multiExe) await page.setViewportSize({width:960,height:800});
    const targetDir = machine.multiExe ? 'D:\\QA\\New' : dir;
    await page.evaluate(async ({dir, input, catalog, optiFg, testIntelPair}) => {
      window.qa.setGraphicsEvidence(dir, input);
      window.qa.setGraphicsCatalog(catalog);
      window.qa.setEngineCatalog(true);
      if (!optiFg) await window.lab.componentPrepare();
      if (testIntelPair) {
        const library=await window.lab.libraryComponents();
        const pair={component:'xemfg-intel',source:'intel/xess',present:true,files:[],compatibility:{ready:false,kind:'route',gameSelectable:true}};
        window.qa.setComponentStatusFixture({...library,packages:[...library.packages,
          {...pair,id:'a'.repeat(64),version:'3.0.2',compatibility:{...pair.compatibility,releaseVersions:['3.0.3']}},
          {...pair,id:'b'.repeat(64),version:'3.0.4',compatibility:{ready:false,kind:'pending'}},
          {...pair,id:'c'.repeat(64),version:'3.0.5',present:false}]});
      }
    }, {dir:targetDir, input: {...base, ...input}, optiFg:machine.optiFg,testIntelPair:label===cases[0][0], catalog: {
      profiles: HARDWARE_PROFILES, models: MODEL_DATABASE, stacks: RUNTIME_STACKS, neuralMode: 'latest_compatible',
      os: machine.os || 'Windows_NT 10.0.26100 (x64)',
      gpu: {name: machine.gpu || 'AMD Radeon RX 7800 XT', nvidiaPresent: !!(machine.gameSwitch || machine.nvidia), architecture: {sm: machine.gameSwitch || machine.nvidia ? 'sm_86' : null}},
    }});
    await page.getByRole('navigation').getByRole('button', {name: '游戏', exact: true}).click();
    if (machine.multiExe) await page.locator('.game-list').getByRole('button',{name:/Unconfigured game/}).click();
    const setup = page.getByRole('region', {name: '安装与运行环境'});
    const scheme = setup.getByRole('radiogroup', {name: '实现方案', exact: true});
    await expect(scheme.getByRole('radio', {name: new RegExp(routeName)})).toHaveCount(eligible ? 1 : 0);
    await expect(scheme.getByRole('radio', {name: new RegExp(pluginName)})).toHaveCount(pluginEligible ? 1 : 0);
    await expect(scheme.getByRole('radio', {name: new RegExp(optiFgName)})).toHaveCount(machine.optiFg ? 1 : 0);
    const engine = scheme.getByRole('radio', {name: /XeMFG 独立帧生成/});
    const afmf = setup.getByRole('button', {name:'查看 AMD 官方 AFMF 说明'});
    if (eligible || pluginEligible || machine.optiFg || machine.afmf === false) await expect(afmf).toHaveCount(0);
    if (machine.optiFg) {
      await verifyOptiFg(page,setup,scheme,targetDir,{...base,...input},machine.multiExe);
      if (machine.english) {
        const nav = page.getByRole('navigation');
        await nav.getByRole('button',{name:'设置',exact:true}).click();
        await page.getByRole('combobox',{name:'语言',exact:true}).click();
        await page.getByRole('option',{name:'English',exact:true}).click();
        await nav.getByRole('button',{name:'Games',exact:true}).click();
        const englishPanel=page.getByRole('region',{name:'OptiFG · FSR Frame Generation',exact:true});
        await expect(englishPanel.getByText('Detected game upscaler inputs · FSR 3',{exact:true})).toBeVisible();
        await expect(englishPanel.getByText(/changes an Auto or DLSS upscaling backend to FidelityFX/)).toBeVisible();
      }
      return;
    }
    if (machine.afmf) {
      await expect(scheme.locator('button:enabled')).toHaveCount(0);
      await expect(scheme).toHaveAttribute('data-value','');
      await expect(setup.getByText(/RX 6000 系列需要独占全屏/)).toHaveCount(machine.exclusive ? 1 : 0);
      await afmf.click();
      assert.equal(await page.evaluate(()=>window.qa.audit().projectLink),'amd-afmf');
      assert.equal(await page.evaluate(()=>window.qa.audit().requests.length),0);
    }
    if (pluginEligible) {
      await expect(engine).toHaveCount(0);
      await expect(scheme.locator('[data-route="xemfg-optiscaler"]')).toBeChecked();
      await scheme.locator('[data-route="xemfg-optiscaler"]').click();
      const plugin = page.getByRole('region', {name: pluginName, exact:true});
      await expect(plugin.getByRole('combobox',{name:'Intel XeSS 帧生成与 XeLL'})).toHaveCount(0);
      await expect(scheme).toHaveAttribute('data-value', 'xemfg-optiscaler');
      await expect(plugin.getByText(/Upscaler 输入和 XeFG 输出/)).toBeVisible();
      await expect(scheme.getByRole('radio',{name:/XeMFG · OptiScaler 插件/})).toBeFocused();
      const engineVersion=plugin.getByRole('combobox',{name:'XeMFG 引擎版本',exact:true});
      await engineVersion.click();
      await expect(page.getByRole('option',{name:/1\.7\.0/})).toHaveCount(0);
      await page.getByRole('option',{name:/1\.7\.3/}).click();
      await expect(plugin.getByRole('combobox',{name:'XeMFG 固定倍率'})).toHaveCount(0);
      const upgrade=plugin.getByRole('checkbox',{name:/同步更新已识别的 OptiScaler 宿主/});
      await expect(upgrade).not.toBeChecked();
      await upgrade.check();
      await expect(page.getByRole('combobox', {name:/神经渲染模型|同时启用 DLSS 神经渲染/})).toHaveCount(0);
      await plugin.getByRole('button', {name:'预览帧生成设置'}).click();
      await page.getByRole('heading', {name:'应用前变更预览'}).waitFor();
      const patch = await page.evaluate(() => window.qa.audit().requests.at(-1).patch);
      assert.deepEqual(patch,{route:'xemfg-optiscaler',exePath:dir + '\\game.exe',apiOverride:'auto',graphics:{upgradeHost:true,mfgPackageId:'qa-engine-mfg-173'}});
      await page.getByRole('button', {name:'确认应用',exact:true}).click();
      await expect(plugin.getByText('倍率设置').locator('+ dd')).toHaveText('OptiScaler 游戏内菜单');
      await page.getByRole('tab',{name:'运行诊断',exact:true}).click();
      const disk = page.getByRole('region',{name:'XeMFG 磁盘配置'});
      await expect(disk).toContainText('OptiScaler 游戏内菜单');
      await expect(disk.getByText('已保存的固定倍率')).toHaveCount(0);
      return;
    }
    await expect(page.getByRole('radio', {name: /XeMFG · OptiScaler 插件/})).toHaveCount(0);
    if (!eligible) {
      await expect(engine).toHaveCount(0);
      const unavailable = setup.locator('details.setup-unavailable-routes');
      await unavailable.getByText('其他路线不可用原因', {exact:true}).click();
      const blockedRoute = input.optiFgHost ? optiFgName : input.xeMfgOptiHost ? pluginName : routeName;
      const row = unavailable.getByRole('listitem').filter({has: page.getByText(blockedRoute, {exact:true})});
      const reason = row.locator('span');
      await expect(reason).toBeVisible();
      if (machine.reason) await expect(reason).toHaveText(machine.reason);
      else await expect(reason).toContainText('XeMFG');
      return;
    }
    await expect(engine).toBeVisible();
    if (machine.gameSwitch) {
      const nvidia = scheme.getByRole('radio', {name:/Feeder \+ ReShade/});
      const anr = scheme.getByRole('radio', {name:/^ANR FG B20/});
      for (const choice of [anr, engine, nvidia, engine, anr, nvidia]) {
        await choice.click();
        await expect(choice).toBeChecked();
        if (choice === engine) {
          await expect(page.getByRole('region', {name:routeName, exact:true})).toBeVisible();
        } else {
          await expect(page.getByRole('region', {name:'神经渲染配置', exact:true})).toBeVisible();
          await expect(page.getByRole('region', {name:'多帧生成配置', exact:true})).toBeVisible();
        }
      }
      await engine.click();
    } else {
      await expect(engine).toBeChecked();
      await expect(engine).toContainText('推荐');
      if (label === cases[0][0]) {
        const bar=page.locator('.apply-bar');
        await expect(bar.getByRole('button',{name:'撤销',exact:true})).toHaveCount(0);
        await bar.getByRole('button',{name:'预览并应用',exact:true}).click();
        await expect(page.getByRole('dialog',{name:'应用前变更预览'})).toBeVisible();
        const first=await page.evaluate(()=>window.qa.audit().requests.at(-1));
        assert.equal(first.patch.route,'xemfg');
        assert.equal(first.token,null);
        await page.getByRole('button',{name:'取消',exact:true}).click();
      }
      await expect(scheme.locator('[data-route="feeder"]')).toBeDisabled();
      if (machine.nvidia) await expect(scheme.locator('[data-route="feeder"]')).toHaveAttribute('title',/Proton/);
      const alternate = scheme.locator('[data-route="anr"]:enabled');
      if (await alternate.count()) {
        await alternate.click();
        await expect(engine).toContainText('推荐');
        await setup.getByRole('button',{name:'恢复推荐方案'}).click();
        await expect(engine).toBeChecked();
      }
      await engine.click();
    }
    await expect(scheme).toHaveAttribute('data-value', 'xemfg');
    const panel = page.getByRole('region', {name: routeName, exact: true});
    await expect(scheme.getByRole('radio',{name:/XeMFG 独立帧生成/})).toBeFocused();
    assert.equal(await panel.evaluate(node=>node.scrollWidth <= node.clientWidth+1), true);
    if(label === cases[0][0] && process.env.NEURALFRAME_QA_OUT)
      await panel.screenshot({path:path.join(process.env.NEURALFRAME_QA_OUT,'xemfg-960.png')});
    const multiplier = panel.getByRole('combobox', {name: 'XeMFG 固定倍率', exact: true});
    async function chooseMultiplier(value) {
      await multiplier.click();
      await page.getByRole('option', {name: value + '×', exact: true}).click();
    }
    await expect(multiplier).toHaveAttribute('data-value', '2');
    const gameSwitch=panel.getByRole('combobox',{name:'XeMFG 接入方式',exact:true});
    if (machine.gameSwitch) {
      await expect(gameSwitch).toHaveAttribute('data-value','auto');
      await expect(panel.getByText(/在游戏设置中切换 DLSS 帧生成/)).toBeVisible();
      await expect(panel.getByText(/AMD 显卡优先选择 XeSS/)).toHaveCount(0);
      await gameSwitch.click();
      await page.getByRole('option',{name:'兼容模式 · 交换链'}).click();
      await expect(panel.getByText(/兼容模式通过交换链输出 XeMFG/)).toBeVisible();
      await panel.getByRole('button',{name:'预览帧生成设置'}).click();
      await page.getByRole('heading',{name:'应用前变更预览'}).waitFor();
      const patch=await page.evaluate(()=>window.qa.audit().requests.at(-1).patch);
      assert.deepEqual(patch.graphics,{multiplier:2,xeMode:'compatibility'});
      await page.getByRole('button', {name:'确认应用', exact:true}).click();
      await expect(panel.getByText('已保存的固定倍率').locator('+ dd')).toHaveText('2×');
      await gameSwitch.click();
      await page.getByRole('listbox').getByRole('option', {name:/^自动/}).click();
      await chooseMultiplier(3);
      await chooseMultiplier(2);
      assert.deepEqual((await preview()).graphics, {xeMode:'auto'}, 'Reverting only the multiplier keeps the integration mode change');
      await page.getByRole('button',{name:'取消',exact:true}).click();
      await page.evaluate(dir => window.qa.setGraphicsOnDisk(dir,{dynamic:true,enabled:false}),dir);
      const scanButton=page.locator('.apply-bar').getByRole('button',{name:'重新检测文件',exact:true});
      if (!await scanButton.isVisible()) await page.locator('.apply-bar').getByRole('button',{name:'更多操作',exact:true}).click();
      await scanButton.click();
      await openGamePresets(page);
      const presets=page.getByRole('dialog',{name:'本地配置预设'});
      await expect(presets.getByText(/当前补帧模式由游戏菜单管理/)).toBeVisible();
      await presets.getByRole('textbox',{name:'预设名称'}).fill('Integration only');
      await presets.getByRole('button',{name:'保存当前配置'}).click();
      await expect(presets.locator('.preset-row').filter({hasText:'Integration only'})).toBeVisible();
      const saved=await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('neuralframe.gamePresets.'))
        .flatMap(k=>JSON.parse(localStorage.getItem(k))).find(p=>p.name==='Integration only'));
      assert.deepEqual(saved.settings.graphics,{xeMode:'auto'});
      return;
    }
    await expect(gameSwitch).toHaveCount(0);
    await expect(panel.getByText(input.api === 'vulkan' ? /Vulkan 下需在游戏中启用原生 DLSS 超分/ : /AMD 显卡优先选择 XeSS/)).toBeVisible();
    await expect(page.getByRole('combobox', {name: /同时启用 DLSS 神经渲染|神经渲染模型|补帧算法|补帧引擎/})).toHaveCount(0);
    if (label !== cases[0][0]) return;

    async function preview() {
      await panel.getByRole('button', {name: '预览帧生成设置', exact: true}).click();
      await page.getByRole('heading', {name: '应用前变更预览'}).waitFor();
      return page.evaluate(() => window.qa.audit().requests.at(-1).patch);
    }
    const cancel = () => page.getByRole('button', {name: '取消', exact: true}).click();
    const sdk=panel.getByRole('combobox',{name:'Intel XeSS 帧生成与 XeLL',exact:true});
    const requestCount=await page.evaluate(()=>window.qa.audit().requests.length);
    await sdk.click();
    await expect(page.getByRole('option',{name:/3\.0\.[45]/})).toHaveCount(0);
    await page.getByRole('option',{name:'3.0.3 / 3.0.2（文件相同）',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.qa.audit().requests.length),requestCount);
    assert.deepEqual((await preview()).graphics,{multiplier:2,intelPackageId:'a'.repeat(64)});
    await cancel();
    const provider=panel.getByRole('combobox',{name:'XeMFG 引擎版本',exact:true});
    await provider.click();
    await page.getByRole('option',{name:/1\.7\.3/}).click();
    assert.deepEqual((await preview()).graphics,{multiplier:2,mfgPackageId:'qa-engine-mfg-173',intelPackageId:'a'.repeat(64)});
    await cancel();
    await page.evaluate(async()=>{
      const library=await window.lab.libraryComponents();
      window.qa.setComponentStatusFixture({...library,packages:library.packages.filter(p=>p.id!=='a'.repeat(64) && p.id!=='qa-engine-mfg-173')});
    });
    await page.getByRole('tab',{name:'运行诊断',exact:true}).click();
    await page.getByRole('tab',{name:'画质与补帧',exact:true}).click();
    await expect(panel.getByRole('button',{name:'预览帧生成设置'})).toBeDisabled();
    await expect(sdk).toContainText('所选组件已不可用');
    await sdk.click();
    await page.getByRole('option',{name:'跟随推荐组合',exact:true}).click();
    await expect(panel.getByRole('button',{name:'预览帧生成设置'})).toBeDisabled();
    await provider.click();
    await page.getByRole('option',{name:'首次安装使用推荐版本',exact:true}).click();
    const initial = await preview();
    assert.deepEqual(initial, {route: 'xemfg', exePath: dir + '\\game.exe', apiOverride: 'auto', graphics: {multiplier: 2}});
    await cancel();
    await multiplier.click();
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(5);
    await page.getByRole('option', {name: '5×', exact: true}).click();
    await expect(panel.locator('.pending-setting')).toHaveText('尚未配置 → 待应用 5×');
    assert.deepEqual((await preview()).graphics, {multiplier: 5});
    await page.getByRole('button', {name: '确认应用', exact: true}).click();
    await expect(panel.getByText('已保存的固定倍率').locator('+ dd')).toHaveText('5×');
    const gameRow = page.locator('.game-list').getByRole('button', {name:/Workflow test/});
    const dirtyDot = gameRow.getByLabel('有待应用的修改');
    const applyBar = page.locator('.apply-bar');
    const scan=applyBar.getByRole('button',{name:'重新检测文件',exact:true});
    await expect(scan).toBeEnabled();
    const cleanBar=await applyBar.boundingBox();
    await chooseMultiplier(3);
    await expect(dirtyDot).toBeVisible();
    await expect(panel.locator('.pending-setting')).toHaveText('已保存 5× → 待应用 3×');
    await expect(applyBar).toContainText('配置待应用');
    await expect(applyBar.locator('button.primary')).toHaveCount(1);
    const dirtyBar=await applyBar.boundingBox();
    assert.ok(Math.abs(cleanBar.height-dirtyBar.height)<=1,'The 960px footer keeps its height when a draft is created');
    assert.ok(await applyBar.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Draft actions stay inside the footer');
    await chooseMultiplier(5);
    await expect(dirtyDot).toHaveCount(0);
    await expect(panel.locator('.pending-setting')).toHaveCount(0);
    await expect(applyBar).toContainText('配置已读取');
    await expect(applyBar.getByRole('button', {name:'撤销',exact:true})).toHaveCount(0);
    await expect(scan).toBeEnabled();
    await page.locator('.game-list').getByRole('button', {name:/Unconfigured game/}).click();
    await expect(dirtyDot).toHaveCount(0);
    await gameRow.click();
    await expect(multiplier).toHaveAttribute('data-value','5');
    assert.equal((await preview()).graphics, undefined, 'Reverting to the saved fixed multiplier leaves no write in the preview');
    await cancel();
    await expect(page.locator('.installed-hotkeys')).toHaveText(/Backspace\s*XeMFG/);
    const more = page.locator('.apply-bar').getByRole('button', {name: '更多操作', exact: true});
    async function refresh() {
      if (!await scan.isVisible()) await more.click();
      await scan.click();
    }
    await page.evaluate(dir => window.qa.setGraphicsOnDisk(dir, {dynamic: true, enabled: false, multiplier: 3}), dir);
    await refresh();
    await expect(panel.getByText('已保存的动态补帧').locator('+ dd')).toHaveText('开启');
    await expect(panel.getByText('已保存的 XeMFG 开关').locator('+ dd')).toHaveText('关闭');
    assert.equal((await preview()).graphics, undefined, 'Reapplying must preserve settings changed in the game');
    await cancel();
    await openGamePresets(page);
    const gamePreset=page.getByRole('dialog',{name:'本地配置预设'});
    await expect(gamePreset.getByText(/当前补帧模式由游戏菜单管理/)).toBeVisible();
    await gamePreset.getByRole('textbox',{name:'预设名称'}).fill('Game-controlled mode');
    await gamePreset.getByRole('button',{name:'保存当前配置'}).click();
    await expect(page.getByText('此路线当前没有可保存的桌面参数',{exact:true})).toBeVisible();
    await expect(gamePreset.locator('.preset-row').filter({hasText:'Game-controlled mode'})).toHaveCount(0);
    await gamePreset.getByRole('button',{name:'关闭',exact:true}).click();
    await panel.getByRole('button', {name: '切换为固定 3×'}).click();
    await expect(dirtyDot).toBeVisible();
    await expect(panel.locator('.pending-setting')).toHaveText('已保存 关闭 → 待应用 3×');
    assert.deepEqual((await preview()).graphics, {multiplier: 3});
    await cancel();
    await applyBar.getByRole('button',{name:'撤销',exact:true}).press('Enter');
    await expect(scan).toBeFocused();
    await page.evaluate(dir => window.qa.setGraphicsOnDisk(dir, {dynamic:true, enabled:true, multiplier:3}), dir);
    await refresh();
    await expect(panel.getByText('已保存的 XeMFG 开关').locator('+ dd')).toHaveText('开启');
    await panel.getByRole('button',{name:'切换为固定 3×'}).click();
    await expect(panel.locator('.pending-setting')).toHaveText('已保存 动态 → 待应用 3×');
    const countBeforeReset=await page.evaluate(()=>window.qa.audit().requests.length);
    await panel.getByRole('button',{name:'恢复XeMFG 固定倍率的已保存值'}).click();
    await expect(panel.locator('.pending-setting')).toHaveCount(0);
    await expect(dirtyDot).toHaveCount(0);
    await expect(scan).toBeEnabled();
    assert.equal(await page.evaluate(()=>window.qa.audit().requests.length),countBeforeReset);
    await panel.getByRole('button',{name:'切换为固定 3×'}).click();
    await page.evaluate(dir=>{
      const at=Date.now(), exe=dir+'\\game.exe';
      window.qa.setInventoryContext({exePath:exe});
      window.qa.setRuntimeOverride({processState:'running',process:{exe,startedAt:new Date(at).toISOString()},modules:[],
        nr:{state:'idle'},mfg:{state:'active',at,fpsAt:at,sourceFps:40,reportedOutputFps:80}});
    }, dir);
    await page.getByRole('tab', {name: '运行诊断', exact: true}).click();
    const readout = page.getByRole('region', {name: 'XeMFG 磁盘配置'});
    const verification=page.locator('.deployment-verification');
    await expect(verification.locator('.verification-next')).toContainText('按 Backspace 查看输出');
    await expect(verification).toContainText('需在游戏内确认');
    await expect(verification).not.toContainText('实测');
    await expect(readout).toContainText('没有 XeMFG 专用的实时帧率或倍率读数');
    await expect(readout.getByText('已保存的固定倍率').locator('+ dd')).toHaveText('3×');
    await page.getByRole('tab', {name: '画质与补帧', exact: true}).click();
    await page.evaluate(dir => window.qa.setGraphicsEvidence(dir, {hasNativeDlss: false, hasNativeDlssFg: false, hasXeMfgDx12Upscaler: false}), dir);
    await refresh();
    await expect(panel.getByRole('button', {name: '预览帧生成设置'})).toBeDisabled();
    await more.click();
    await expect(page.getByRole('button', {name: '一键卸载并恢复'})).toBeEnabled();
  } finally {
    await close();
  }
}

(async () => {
  const failures = [];
  for (const [label, input, eligible, pluginEligible, machine] of cases) {
    try { await runCase(label, input, eligible, pluginEligible, machine); console.log('PASS:', label); }
    catch (error) { failures.push(label); console.error('FAIL:', label, error.message); }
  }
  assert.deepEqual(failures, []);
})().catch(error => { console.error(error); process.exitCode = 1; });
