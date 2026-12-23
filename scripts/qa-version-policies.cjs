'use strict';

const path = require('node:path');
const assert = require('node:assert/strict');
const {expect} = require('@playwright/test');
const {launchFixture,openGamePresets} = require('../test/fixtures/launch-electron.cjs');

async function run() {
  const {app,close} = await launchFixture();
  const errors=[];
  try {
    const p=await app.firstWindow();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].showInactive());
    await p.emulateMedia({reducedMotion:'reduce'});
    p.on('pageerror',e=>errors.push(e.message));
    p.setDefaultTimeout(8000);
    const dir='D:\\QA\\Game', component='dlss-sr', remote='b'.repeat(64);
    await p.evaluate(({component,remote})=>{
      const name='nvngx_dlss.dll',hash='a'.repeat(64);
      const ready={kind:'selectable',ready:true,assessment:'supported'};
      const original={id:hash,version:'3.9.0',source:'QA',present:true,component,
        files:[{rel:name,bitness:64,version:'3.9.0',sha256:hash}],compatibility:ready};
      const update={component,id:remote,name,version:'3.10.1',tag:'v3.10.1',sha256:remote,repo:'QA',size:4096,
        compatibility:ready,downloadable:true};
      const loader={component:'mfg-universal',id:'9'.repeat(64),name:'MFGUnlocker-v1.8.1.zip',version:'1.8.1',
        sha256:'8'.repeat(64),tag:'v1.8.1',downloadable:true,repo:'QA',engine:{version:'1.8.1',verified:true,compatible:true},
        compatibility:{kind:'route',ready:false,assessment:'route',gameSelectable:true}};
      window.qa.setInventoryRows([{name,rel:name,bitness:64,version:'3.9.0',present:true,selectionTarget:true,sha256:hash}]);
      window.qa.setComponentStatusFixture({root:'QA',warnings:[],definitions:{[component]:{name:'DLSS 超分辨率',files:[name]},
        'mfg-universal':{name:'MFG Unlocker 引擎',files:['MFGUnlocker.dll']}},packages:[original],runtimePacks:[],
        optiscalerBuilds:[{version:'0.2.0-patch1',cached:true},{version:'0.10.17',cached:false}],
        updates:{errors:[],withdrawn:[],candidates:[loader,update,
          {...update,id:'c'.repeat(64),version:'4.0.0',stale:true},
          {...update,id:'d'.repeat(64),version:'4.0.1',prerelease:true},
          {...update,id:'e'.repeat(64),version:'4.0.2',compatibility:{kind:'pending',assessment:'unsupported',ready:false}}]},
        previewDependency:'library:'+remote});
    },{component,remote});
    const tab=()=>p.getByRole('tab',{name:'组件与版本',exact:true}).click();
    const combo=name=>p.getByRole('combobox',{name,exact:true});
    const picker=combo('DLSS 超分辨率');
    const open=async()=>{
      await tab();
      await p.getByRole('button',{name:'为 nvngx_dlss.dll 选择版本',exact:true}).click();
      await expect(picker).toBeFocused();
    };
    const select=async name=>{await picker.click();await p.getByRole('option',{name}).click();};
    const save=p.getByRole('button',{name:'仅保存策略',exact:true});
    const preview=p.locator('.apply-bar').getByRole('button',{name:'预览版本变更',exact:true});
    await p.getByRole('navigation').getByRole('button',{name:'游戏',exact:true}).click();
    await open();
    await expect(picker).toHaveValue('跟随推荐组合');
    await picker.click();
    await expect(p.getByRole('option',{name:/^4\./})).toHaveCount(0);
    await expect(p.getByRole('option',{name:/3\.10\.1.*按需下载/})).toHaveCount(1);
    await p.getByRole('option',{name:'跟随最新兼容',exact:true}).click();
    await expect(p.locator('.game-version-overrides')).toContainText('可更新至 3.10.1');
    await p.getByRole('tab',{name:'画质与补帧',exact:true}).click();
    await openGamePresets(p);
    const presets=p.getByRole('dialog',{name:'本地配置预设'});
    await presets.getByRole('textbox',{name:'预设名称'}).fill('version policy test');
    await expect(presets).toContainText('预设会记录具体的组件版本');
    await expect(presets.getByRole('button',{name:'保存当前配置'})).toBeDisabled();
    await presets.getByRole('button',{name:'关闭',exact:true}).click();
    await open();
    await expect(picker).toHaveValue('跟随最新兼容');
    await save.click();
    await expect(save).toHaveCount(0);
    await expect(picker).toHaveValue('跟随最新兼容');
    await expect(preview).toBeEnabled();
    const audit=()=>p.evaluate(()=>window.qa.audit());
    assert.deepEqual((await audit()).savedPolicies,[{dir,patch:{[component]:{mode:'latest'}}}]);
    assert.equal((await audit()).componentRequests?.length||0,0);
    assert.equal((await audit()).prepared,0);
    await p.locator('.game-list').getByRole('button',{name:/Unconfigured game/}).click();
    await open();
    await expect(picker).toHaveValue('跟随推荐组合');
    await p.locator('.game-list').getByRole('button',{name:/Workflow test/}).click();
    await open();
    await expect(picker).toHaveValue('跟随最新兼容');
    await preview.click();
    const dialog=p.getByRole('dialog');
    await expect(dialog).toContainText('QA SR 3.10.1');
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal((await audit()).prepared,0);
    await preview.click();
    await dialog.getByRole('button',{name:'下载组件',exact:true}).click();
    await expect(dialog).toContainText('应用前变更预览');
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    assert.deepEqual((await audit()).prepareCalls.at(-1).dependencies,['library:'+remote]);
    assert.ok((await audit()).componentRequests.every(request=>!request.token));
    await select(/^3\.10\.1/);
    await expect(p.locator('.game-version-overrides')).toContainText('固定版本');
    await save.click();
    await expect(save).toHaveCount(0);
    await expect(picker).toHaveValue(/^3\.10\.1/);
    assert.equal((await audit()).savedPolicies.at(-1).patch[component].candidateId,remote);
    await select('跟随推荐组合');
    await save.click();
    await expect(save).toHaveCount(0);
    await expect(preview).toBeDisabled();
    await p.evaluate(()=>window.qa.setEngineCatalog(true));
    await p.locator('.game-list').getByRole('button',{name:/Wuthering Waves/}).click();
    await tab();
    await expect(p.locator('details.engine-version-policies')).toHaveJSProperty('open',true);
    await expect(p.locator('details.engine-version-policies summary')).toContainText('可更新 1 项');
    const engine=combo('MFG Unlocker 引擎');
    await engine.click();
    await p.getByRole('option',{name:/1\.8\.1.*按需下载/}).click();
    await expect(engine).toHaveValue(/^1\.8\.1/);
    assert.equal((await audit()).savedPolicies.at(-1).patch['mfg-universal'].candidateId,'9'.repeat(64));
    await p.setViewportSize({width:900,height:730});
    await expect(p.locator('.engine-version-policies')).toContainText('固定版本');
    const settings=p.locator('.engine-version-policies');
    await settings.scrollIntoViewIfNeeded();
    if (process.env.NEURALFRAME_QA_OUT) await p.screenshot({path:path.join(process.env.NEURALFRAME_QA_OUT,'game-version-policies.png'),animations:'disabled'});
    assert.ok(await engine.evaluate(e=>e.clientWidth>=160),'the engine field must show the selected version');
    const overflow=await settings.evaluate(e=>{
      const bounds=e.getBoundingClientRect();
      return [...e.querySelectorAll('summary,button,input,.version-picker,.setting-row,.version-policy-controls')].filter(node=>{
        const rect=node.getBoundingClientRect();
        return rect.width>0 && (rect.right>bounds.right+1 || rect.left<bounds.left-1);
      }).map(n=>[n.tagName,n.className,n.getAttribute('aria-label'),n.offsetWidth,e.clientWidth]);
    });
    assert.deepEqual(overflow,[]);
    assert.equal(await settings.evaluate(e=>e.scrollWidth>e.clientWidth+1),false);
    // Changing the loader from the versions tab must not submit any pending
    // NR settings, multiplier, or a different executable.
    const swap=settings.getByRole('button',{name:'预览 MFG Unlocker 引擎 版本变更',exact:true});
    await expect(swap).toBeEnabled();
    await swap.click();
    await expect(dialog).toContainText('应用前变更预览');
    const change=(await audit()).requests.at(-1);
    assert.equal(change.token,null);
    assert.deepEqual(change.patch,{exePath:'D:\\QA\\Wuthering Waves\\game.exe',
      applyEnginePolicy:true,mfgPackageId:'candidate:'+'9'.repeat(64)});
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal((await audit()).applied,0);
    assert.deepEqual(errors,[]);
    console.log('Game version policies passed: policy-only save, per-game isolation, verified options, cancellation, pinning, reset and loader selection.');
  } finally { await close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
