const { launchFixture } = require('../test/fixtures/launch-electron.cjs');
const { expect } = require('@playwright/test');
const assert=require('node:assert/strict');
(async()=>{
 const failures=[];
 for(const scenario of ['late API save','cancelled rescan','removed target','pending executable','pending route','resolved target','no native DLSS','installed OptiScaler','installed DX11 proxy','DX11 proxy to DX12','install recommended route','missing installed executable','reselect installed route','new executable recommendation','Proton prefix absent','installed DX9 to DX11']){
  const { app, close } = await launchFixture();
  try{
   const p=await app.firstWindow();p.setDefaultTimeout(10000);
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
   if(scenario==='Proton prefix absent') await p.evaluate(()=>window.qa.setGraphicsEvidence('D:\\QA\\New',{protonRequired:true}));
   if(scenario==='installed DX9 to DX11') await p.evaluate(async()=>{
    const dir='D:\\QA\\Game';
    window.qa.setGraphicsEvidence(dir,{api:'d3d9',apiLabel:'DirectX 9'});
    window.qa.setReceiptExe('game.exe');
    await window.lab.install(dir,dir+'\\game.exe','feeder','auto','route-plan');
   });
   if(scenario==='no native DLSS') await p.evaluate(()=>window.qa.setGraphicsEvidence('D:\\QA\\Game',{hasNativeDlss:false,hasNativeDlssFg:false,hasNativeFg:false}));
   if(scenario==='late API save' || scenario==='installed DX11 proxy' || scenario==='DX11 proxy to DX12') await p.evaluate(async(scenario)=>{
    const dir='D:\\QA\\Game';
    window.qa.setGraphicsEvidence(dir,{api:'dxgi',apiLabel:'DirectX 11'});
    window.qa.setReceiptExe('game.exe');
    if(scenario==='DX11 proxy to DX12') await window.lab.setReshadeProxy(dir,dir+'\\game.exe','d3d11');
    await window.lab.install(dir,dir+'\\game.exe','renodx','auto','route-plan');
   },scenario);
   if(scenario==='installed OptiScaler') await p.evaluate(async()=>{
    await window.lab.componentPrepare();
    await window.lab.install('D:\\QA\\Game','D:\\QA\\Game\\game.exe','optiscaler','auto','route-plan');
   });
   if(scenario==='missing installed executable') await p.evaluate(async()=>{
    window.qa.setReceiptExe('Retired/Game.exe');
    await window.lab.install('D:\\QA\\Game','D:\\QA\\Game\\Retired\\Game.exe','encore','auto','route-plan');
   });
   if(scenario==='reselect installed route' || scenario==='new executable recommendation') await p.evaluate(async(scenario)=>{
    await window.lab.componentPrepare();
    await window.lab.install('D:\\QA\\New','D:\\QA\\New\\game.exe',scenario==='new executable recommendation'?'renodx':'feeder','auto','route-plan');
    window.qa.setReceiptExe('game.exe');
   },scenario);
   await p.getByRole('navigation').getByRole('button',{name:'游戏',exact:true}).click();
   const setup=p.getByRole('region',{name:'安装与运行环境',exact:true});
   await setup.waitFor();
   if(scenario==='late API save'){
    const field=setup.getByRole('combobox',{name:'渲染 API',exact:true});
    const select=name=>p.locator('.game-list').getByRole('button',{name}).click();
    await p.evaluate(()=>window.qa.holdGameRead('apiSave'));
    await field.click();await p.getByRole('option',{name:'DirectX 12',exact:true}).click();
    await expect.poll(()=>p.evaluate(()=>window.qa.audit().apiPending)).toBe(true);
    await select(/Unconfigured game/);await expect(field).toHaveAttribute('data-value','auto');
    await select(/Workflow test/);
    const feeder=setup.locator('[data-route="feeder"]');
    await feeder.click();await expect(feeder).toBeChecked();
    const before=await p.evaluate(()=>window.qa.audit());
    await p.evaluate(()=>window.qa.finishGameRead('apiSave'));
    await expect(field).toHaveAttribute('data-value','d3d12');
    await expect(feeder).toBeChecked();await expect(field).toBeEnabled();
    await expect(p.locator('.game-tab-content')).not.toHaveAttribute('inert','');
    const after=await p.evaluate(()=>window.qa.audit());
    assert.equal(after.detailReads,before.detailReads+1);assert.equal(after.statusReads,before.statusReads+1);
    await select(/Unconfigured game/);await expect(field).toHaveAttribute('data-value','auto');
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='cancelled rescan' || scenario==='removed target'){
    const launch=p.getByRole('button',{name:'启动游戏',exact:true});
    const target=setup.getByRole('combobox',{name:'可执行文件',exact:true});
    const bar=p.locator('.apply-bar'),refresh=bar.getByRole('button',{name:'重新检测文件',exact:true});
    if(scenario==='removed target'){
     await p.locator('.game-list').getByRole('button',{name:/Unconfigured game/}).click();
     await target.click();await p.getByRole('option',{name:/^Alt\\game.exe/}).click();
     await p.evaluate(()=>window.qa.setEncoreScenario({hideAlternate:true}));
    }else{
     await p.evaluate(()=>{window.qa.holdGameRead('details');window.qa.cancelDetails(2);});
    }
    const before=await p.evaluate(()=>window.qa.audit().detailReads);
    if(!await refresh.isVisible())await bar.getByRole('button',{name:'更多操作',exact:true}).click();
    await refresh.click();
    if(scenario==='removed target'){
     await expect(setup).toContainText('所选游戏程序已不在扫描列表中');
     await expect(launch).toBeDisabled();
     await target.click();await p.getByRole('option',{name:/^game\.exe /}).click();
     await expect(launch).toBeEnabled();await launch.click();
     await expect.poll(()=>p.evaluate(()=>window.qa.audit().launchTarget?.exe)).toBe('D:\\QA\\New\\game.exe');
    }else{
     await expect(p.locator('.game-tab-content')).toHaveAttribute('inert','');
     await expect(launch).toBeDisabled();
     await p.evaluate(()=>window.qa.finishGameRead('details'));
     const retry=p.getByRole('button',{name:'重新读取',exact:true});
     await expect(retry).toBeVisible();
     assert.equal(await p.evaluate(()=>window.qa.audit().detailReads),before+2);
     await retry.click();await expect(target).toBeEnabled();await expect(launch).toBeEnabled();
     assert.equal(await p.evaluate(()=>window.qa.audit().detailReads),before+3);
    }
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='installed DX9 to DX11'){
    const field=setup.getByRole('combobox',{name:'渲染 API',exact:true}),bar=p.locator('.apply-bar');
    const install=bar.getByRole('button',{name:'预览并应用安装方式',exact:true});
    const change=async()=>{await field.click();await p.getByRole('option',{name:'DirectX 11',exact:true}).click();await expect(install).toBeEnabled();};
    await field.click();await p.getByRole('option',{name:'Vulkan',exact:true}).click();
    await expect(setup.getByRole('alert')).toContainText('恢复原始文件');
    await expect(p.locator('.apply-target')).toContainText('Vulkan');
    await expect(install).toBeDisabled();await expect(setup.locator('.route-cards .recommended')).toHaveCount(0);
    await bar.getByRole('button',{name:'撤销',exact:true}).click();
    await expect(field).toHaveAttribute('data-value','auto');
    await expect(p.locator('.apply-target')).toContainText('DirectX 9');
    await expect(install).toHaveCount(0);await change();
    await bar.getByRole('button',{name:'撤销',exact:true}).click();
    await expect(field).toHaveAttribute('data-value','auto');await expect(install).toHaveCount(0);
    await change();await install.click();await p.getByRole('button',{name:'确认应用',exact:true}).click();
    await expect(install).toHaveCount(0);
    const request=await p.evaluate(()=>window.qa.audit().installRequests.at(-1));
    assert.equal(request.api,'d3d11');assert.equal(request.route,'feeder');assert.equal(request.exe,'D:\\QA\\Game\\game.exe');
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='Proton prefix absent'){
    await p.locator('.game-list').getByRole('button',{name:/Unconfigured game/}).click();
    await expect(setup.getByRole('alert')).toContainText('用 Proton 启动一次');
    await expect(setup.locator('.route-cards button:enabled')).toHaveCount(0);
    await expect(setup.locator('[data-route="feeder"]')).toHaveAccessibleDescription(/用 Proton 启动一次/);
    await expect(setup.locator('.route-cards .recommended')).toHaveCount(0);
    await expect(p.locator('.apply-bar .primary')).toBeDisabled();
    assert.equal(await p.evaluate(()=>window.qa.audit().installRequests?.length||0),0);
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='new executable recommendation'){
    await p.locator('.game-list').getByRole('button',{name:/Unconfigured game/}).click();
    const cards=setup.locator('.route-cards'),target=setup.getByRole('combobox',{name:'可执行文件',exact:true});
    await expect(cards).toHaveAttribute('data-value','renodx');
    await target.click();await p.getByRole('option',{name:/^Alt\\game.exe/}).click();
    await expect(cards.locator('[data-route="feeder"]')).toBeChecked();
    await expect(setup.locator('.route-recommendation')).toContainText('Feeder');
    await expect(cards.locator('[data-route="feeder"]')).toHaveAccessibleDescription(/Feeder/);
    await expect(p.locator('.apply-target bdi')).toHaveText('Alt\\game.exe');
    await p.setViewportSize({width:960,height:700});
    const footerTarget=p.locator('.apply-target');
    await expect(footerTarget).toHaveAttribute('title','D:\\QA\\New\\Alt\\game.exe');
    await expect(footerTarget.locator('.apply-exe-dir')).toHaveText('Alt\\');
    const name=footerTarget.locator('.apply-exe-name');
    await expect(name).toHaveText('game.exe');
    assert.ok(await name.evaluate(el=>el.clientWidth>0 && el.clientWidth>=el.scrollWidth));
    await expect(p.locator('.apply-target')).toContainText('DirectX 11');
    await p.locator('.apply-bar').getByRole('button',{name:'预览并应用安装方式'}).click();
    await p.getByRole('dialog',{name:'应用前变更预览'}).waitFor();
    const request=await p.evaluate(()=>window.qa.audit().installRequests.at(-1));
    assert.equal(request.exe,'D:\\QA\\New\\Alt\\game.exe');assert.equal(request.route,'feeder');
    await p.getByRole('button',{name:'取消',exact:true}).click();
    await cards.locator('[data-route="renodx"]').click();
    await target.click();await p.getByRole('option',{name:/^game\.exe /}).click();
    await cards.locator('[data-route="native"]').click();
    await p.locator('.apply-bar').getByRole('button',{name:'预览并应用安装方式'}).click();
    await p.getByRole('button',{name:'确认应用',exact:true}).click();
    await expect(cards.locator('[data-route="native"]')).toContainText('已安装');
    await target.click();await p.getByRole('option',{name:/^Alt\\game.exe/}).click();
    await expect(cards.locator('[data-route="renodx"]')).toBeChecked();
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='install recommended route'){
    await p.locator('.game-list').getByRole('button',{name:/Unconfigured game/}).click();
    const scheme=setup.locator('.route-cards'),rec=scheme.locator('[data-route="native"]');
    const install=p.locator('.apply-bar').getByRole('button',{name:'预览并应用安装方式',exact:true});
    await expect(rec).toBeChecked();await expect(install).toHaveCount(0);
    await expect(setup.locator('.route-change')).toHaveCount(0);
    const bar=p.locator('.apply-bar');
    await expect(bar.getByRole('button',{name:'撤销',exact:true})).toHaveCount(0);
    await bar.getByRole('button',{name:'预览推荐方案',exact:true}).click();
    const firstPreview=p.getByRole('dialog',{name:'应用前变更预览'});
    await expect(firstPreview).toBeVisible();
    const firstRequest=await p.evaluate(()=>window.qa.audit().installRequests.at(-1));
    assert.equal(firstRequest.route,'native');
    assert.equal(firstRequest.exe,'D:\\QA\\New\\game.exe');
    assert.ok(!firstRequest.token);
    await firstPreview.getByRole('button',{name:'取消',exact:true}).click();
    await expect(bar.getByRole('button',{name:'预览推荐方案',exact:true})).toBeEnabled();
    await expect(p.locator('.game-row.selected .game-row-dirty')).toHaveCount(0);
    await rec.click();await expect(install).toBeEnabled();
    await expect(setup.locator('.route-change')).toContainText('待应用');
    await scheme.locator('[data-route="feeder"]').click();
    await setup.getByRole('button',{name:'恢复推荐方案'}).click();
    await expect(rec).toBeChecked();await install.click();
    await p.getByRole('button',{name:'确认应用',exact:true}).click();
    await expect(rec).toContainText('已安装');
    await expect(setup.locator('.route-change')).toHaveCount(0);
    const requests=(await p.evaluate(()=>window.qa.audit())).installRequests;
    assert.equal(requests.at(-1).route,'native');assert.equal(requests.at(-1).exe,'D:\\QA\\New\\game.exe');
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='DX11 proxy to DX12'){
    const field=setup.getByRole('combobox',{name:'渲染 API',exact:true}),proxy=setup.getByRole('combobox',{name:'ReShade 加载文件'});
    const install=p.locator('.apply-bar').getByRole('button',{name:'预览并应用安装方式',exact:true});
    const selectDx12=async()=>{await field.click();await p.getByRole('option',{name:'DirectX 12',exact:true}).click();await expect(install).toBeEnabled();};
    await expect(proxy).toHaveAttribute('data-value','d3d11');
    await selectDx12();await expect(proxy).toHaveCount(0);
    await p.locator('.apply-bar').getByRole('button',{name:'撤销',exact:true}).click();
    await expect(proxy).toHaveAttribute('data-value','d3d11');await expect(install).toHaveCount(0);
    await selectDx12();await install.click();await p.getByRole('button',{name:'确认应用',exact:true}).click();
    await expect(install).toHaveCount(0);
    assert.equal((await p.evaluate(()=>window.lab.details('D:\\QA\\Game'))).installedReShadeProxy,'dxgi');
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='installed DX11 proxy'){
    const field=setup.getByRole('combobox',{name:'ReShade 加载文件'});
    const bar=p.locator('.apply-bar');
    const install=bar.getByRole('button',{name:'预览并应用安装方式',exact:true});
    const change=async()=>{await field.click();await p.getByRole('option',{name:'d3d11.dll',exact:true}).click();};
    await change();
    await expect(install).toBeEnabled();
    await bar.getByRole('button',{name:'撤销',exact:true}).click();
    await expect(field).toHaveAttribute('data-value','dxgi');
    await expect(install).toHaveCount(0);
    await change();await install.click();
    const dialog=p.getByRole('dialog',{name:'应用前变更预览'});
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await expect(install).toBeEnabled();
    assert.equal((await p.evaluate(()=>window.qa.audit())).installRequests.filter(r=>r.token).length,1);
    await install.click();await dialog.getByRole('button',{name:'确认应用',exact:true}).click();
    await expect(install).toHaveCount(0);
    await expect(field).toHaveAttribute('data-value','d3d11');
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='reselect installed route'){
    await p.locator('.game-list').getByRole('button',{name:/Unconfigured game/}).click();
    const scheme=setup.getByRole('radiogroup',{name:'实现方案',exact:true});
    const exe=setup.getByRole('combobox',{name:'可执行文件',exact:true});
    const bar=p.locator('.apply-bar');
    const install=bar.getByRole('button',{name:'预览并应用安装方式',exact:true});
    await expect(scheme).toHaveAttribute('data-value','feeder');
    await scheme.getByRole('radio',{name:/RenoDX DLSS Tool/}).click();
    await expect(install).toBeEnabled();
    await scheme.getByRole('radio',{name:/Feeder \+ ReShade/}).click();
    await expect(bar).toContainText('配置已读取');
    await expect(install).toHaveCount(0);
    await expect(p.locator('.game-row.selected .game-row-dirty')).toHaveCount(0);
    await exe.click();await p.getByRole('option',{name:/^Alt\\game\.exe/}).click();
    await expect(scheme).toHaveAttribute('data-value','feeder');
    await expect(install).toBeEnabled();
    await exe.click();await p.getByRole('option',{name:/^game\.exe /}).click();
    await expect(install).toHaveCount(0);
    await p.getByRole('button',{name:'仅应用补帧设置',exact:true}).click();
    await expect(p.getByRole('dialog',{name:'应用前变更预览'})).toBeVisible();
    const audit=await p.evaluate(()=>window.qa.audit());
    assert.equal(audit.installRequests.length,1,'Reselecting the deployed target must not request another install');
    assert.equal(audit.requests.at(-1).patch.exePath,'D:\\QA\\New\\game.exe');
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='no native DLSS'){
    const neural=p.getByRole('region',{name:'神经渲染配置',exact:true}),mfg=p.getByRole('region',{name:'多帧生成配置',exact:true});
    for(const width of [1560,960]){
     await p.setViewportSize({width,height:900});
     await expect(neural.getByRole('heading',{name:'神经渲染',exact:true})).toBeVisible();
     await expect(mfg.getByRole('heading',{name:'多帧生成',exact:true})).toBeVisible();
     await expect(neural.getByText('当前模型',{exact:true})).toBeVisible();
     await expect(mfg.getByText('当前显卡',{exact:true})).toBeVisible();
     await expect(p.locator('.graphics-module .module-facts details')).toHaveCount(0);
     await expect(neural.locator('section.module-compat')).toHaveCount(1);
     // Both panels move during the shared page entrance. Compare them in one layout frame.
     await expect.poll(()=>p.locator('.graphics-modules').evaluate(grid=>{
       const left=grid.querySelector('[data-module="neural"]').getBoundingClientRect();
       const right=grid.querySelector('[data-module="mfg"]').getBoundingClientRect();
       if(Math.abs(left.top-right.top)<2 && right.left>=left.right-1) return 'columns';
       if(Math.abs(left.left-right.left)<2 && right.top>=left.bottom-1) return 'rows';
       return 'overlap';
     })).toBe(width===1560?'columns':'rows');
    }
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='missing installed executable'){
    await expect(setup.getByRole('radiogroup',{name:'实现方案',exact:true})).toHaveAttribute('data-value','native');
    await expect(setup.getByText('已安装的后端',{exact:true}).locator('+ dd')).toHaveText('无');
    console.log('PASS:',scenario);continue;
   }
   if(scenario==='resolved target' || scenario==='installed OptiScaler') {
    const consumer=setup.getByText('神经渲染插件',{exact:true}).locator('+ dd');
    await expect(consumer).toHaveText(scenario==='installed OptiScaler'?'已安装':'未安装');
   }
   if(scenario==='pending executable'){
    await p.locator('.game-list').getByRole('button',{name:/Unconfigured game/}).click();
    await setup.getByRole('combobox',{name:'可执行文件',exact:true}).click();
    await p.getByRole('option',{name:/^Alt\\game.exe/}).click();
    const scheme=setup.getByRole('radiogroup',{name:'实现方案',exact:true});
    assert.equal(await scheme.getAttribute('data-value'),'feeder');
    assert.equal(await setup.getByText('未检测到原生超分',{exact:true}).count(),1,'Target detection must not show the main executable DLSS runtime');
    assert.equal(await p.getByRole('radiogroup',{name:'补帧倍率'}).getByRole('radio').count(),0,'An inactive unsupported target has no multiplier controls');
    assert.equal(await p.locator('.multiplier-reading').count(),0,'Runtime evidence belongs to the inspected executable');
    const api=setup.getByRole('combobox',{name:'渲染 API',exact:true});
    await api.click();await p.getByRole('option',{name:'DirectX 12',exact:true}).click();
    await p.waitForFunction(()=>document.querySelector('[aria-label="渲染 API"][data-value="d3d12"]'));
    assert.equal(await scheme.getAttribute('data-value'),'feeder','DX12 executable without SR keeps its own Feeder recommendation');
    await scheme.getByRole('radio',{name:/RTX Encore/}).click();
    await expect(p.locator('.graphics-stage')).toHaveCount(0);
    await scheme.getByRole('radio',{name:/Feeder \+ ReShade/}).click();
    assert.equal(await scheme.getAttribute('data-value'),'feeder','Returning to ReShade uses the selected executable recommendation');
    await expect(p.getByRole('radiogroup',{name:'补帧倍率'}).getByRole('radio')).toHaveCount(0);
    await expect(p.getByText('当前程序未检测到可供 NVIDIA 补帧使用的 DLSS-G 输入。',{exact:true}).first()).toBeVisible();
   }else if(scenario==='pending route'){
    await setup.getByRole('radiogroup',{name:'实现方案',exact:true}).getByRole('radio',{name:/Feeder \+ ReShade/}).click();
   }
   if(scenario==='installed OptiScaler'){
    const build=setup.getByRole('combobox',{name:'OptiScaler 构建版本',exact:true});
    const bar=p.locator('.apply-bar'),install=bar.getByRole('button',{name:'预览并应用安装方式',exact:true});
    await build.click();
    await expect(p.getByRole('option',{name:/^0\.10\.0/})).toHaveCount(0);
    await p.getByRole('option',{name:/^0\.10\.10 · ShyVortex/}).click();
    const settings=setup.getByRole('group',{name:'OptiScaler 神经渲染参数',exact:true});
    const scale=settings.getByRole('combobox',{name:'模型工作分辨率',exact:true});
    const passes=settings.getByRole('combobox',{name:'渲染次数',exact:true});
    await passes.click();
    await p.getByRole('option',{name:'3 次',exact:true}).click();
    await expect(passes).toHaveAttribute('data-value','3');
    await scale.click();await p.getByRole('option',{name:'75%',exact:true}).click();
    await expect(scale).toHaveAttribute('data-value','0.75');
    const games=p.locator('.game-list');
    await games.getByRole('button',{name:/Unconfigured game/}).click();
    await expect(settings).toHaveCount(0);
    await games.getByRole('button',{name:/Workflow test/}).click();
    await expect(build).toHaveAttribute('data-value','0.10.10');
    await expect(scale).toHaveAttribute('data-value','0.75');
    if(process.env.NEURALFRAME_QA_OUT) {
     await settings.scrollIntoViewIfNeeded();
     await p.screenshot({path:require('node:path').join(process.env.NEURALFRAME_QA_OUT,'opti-controls.png')});
    }
    const originalInstalls=await p.evaluate(()=>window.qa.audit().installRequests.filter(r=>r.token).length);
    const preview=p.getByRole('dialog',{name:'应用前变更预览'});
    for(const blocked of [true,false]){
     await p.evaluate(blocked=>{
      const antiCheat={components:['Easy Anti-Cheat']};
      const opti={version:'0.10.0',devices:['RTX 4060 — 555.00'],warnings:['当前显卡驱动版本较旧。'],notes:['请先确认游戏的兼容性。']};
      window.qa.setInstallReview({antiCheat,installRisk:{antiCheat,opti},
       checks:blocked?[{id:'vc-missing',feature:'OptiScaler',level:'block',action:'vcRuntime',
        reason:'缺少必需的 x64（64 位）Microsoft Visual C++ 运行库文件，请安装对应运行库后重试。',files:['vcruntime140_1.dll']}]:[]});
     },blocked);
     await install.click();
     await expect(preview.getByRole('note').filter({hasText:'Easy Anti-Cheat'})).toHaveCount(1);
     const risk=preview.getByRole('region',{name:'OptiScaler 安装条件'});
     await expect(risk).toContainText('0.10.0');
     await expect(risk).toContainText('RTX 4060 — 555.00');
     await expect(risk).toContainText('当前显卡驱动版本较旧。');
     await risk.locator('summary').click();
     await expect(risk.getByText('请先确认游戏的兼容性。')).toBeVisible();
     const confirm=preview.getByRole('button',{name:'确认应用',exact:true});
     await expect(preview.getByText(/下一步会弹出风险确认窗口/)).toHaveCount(blocked?0:1);
     if(blocked){
      await expect(confirm).toBeDisabled();
      await expect(preview.getByText('vcruntime140_1.dll',{exact:true})).toBeVisible();
      await preview.getByRole('button',{name:'查看运行库指引'}).click();
      await expect(preview.locator('.preflight-check-guidance')).toContainText('Visual C++');
     }else await expect(confirm).toBeEnabled();
     if(process.env.NEURALFRAME_QA_OUT)await p.screenshot({path:require('node:path').join(process.env.NEURALFRAME_QA_OUT,blocked?'install-blocked.png':'install-risk.png')});
     await preview.getByRole('button',{name:'取消',exact:true}).click();
     await expect(install).toBeEnabled();
     assert.equal(await p.evaluate(()=>window.qa.audit().installRequests.filter(r=>r.token).length),originalInstalls);
    }
    await p.evaluate(()=>window.qa.setInstallReview(null));
    assert.deepEqual(await p.evaluate(()=>window.qa.audit().installRequests.at(-1).optiSettings),
      {version:'0.10.10',values:{WorkingScale:'0.75',Passes:'3'}});
    await expect(scale).toHaveAttribute('data-value','0.75');
    await settings.getByRole('button',{name:'撤销参数修改',exact:true}).click();
    await expect(scale).toHaveAttribute('data-value','auto');
    await expect(passes).toHaveAttribute('data-value','auto');
    await bar.getByRole('button',{name:'撤销',exact:true}).click();
    await expect(build).toHaveAttribute('data-value','0.2.0-patch1');
    await expect(settings).toHaveCount(0);
    await p.evaluate(()=>window.qa.setComponentStatusFixture({root:'QA',warnings:[],definitions:{optiscaler:{name:'OptiScaler'}},packages:[],runtimePacks:[],
      updates:{checkedAt:new Date().toISOString(),errors:[],candidates:[{id:'qa-opti-0100',component:'optiscaler',provider:'optiscaler-presr',
        tag:'payloads',version:'0.10.0',repo:'pandaligx/RTX-FG-Manager',name:'optiscaler-nr-0.10.0-base.zip',size:1024,downloadable:true,
        sha256:'7'.repeat(64),compatibility:{kind:'route',assessment:'route',gameSelectable:true,ready:false}}]}}));
    const beforeDownload=await p.evaluate(()=>window.qa.audit().requests.length);
    await p.getByRole('navigation').getByRole('button',{name:'组件',exact:true}).click();
    const release=p.locator('[data-version-id="release:qa-opti-0100"]');
    await expect(release).toContainText('下载后可在游戏页选择');
    await release.getByRole('button',{name:/下载入库/}).click();
    await p.waitForFunction(()=>window.qa.audit().opti0100);
    await p.getByRole('navigation').getByRole('button',{name:'游戏',exact:true}).click();
    await build.click();
    await p.getByRole('option',{name:/^0\.10\.0/}).click();
    await expect(install).toBeEnabled();
    assert.equal(await p.evaluate(()=>window.qa.audit().requests.length),beforeDownload);
    await install.click();
    await p.getByRole('button',{name:'取消',exact:true}).click();
    await bar.getByRole('button',{name:'撤销',exact:true}).click();
    await expect(build).toHaveAttribute('data-value','0.2.0-patch1');
    await p.evaluate(()=>window.qa.setComponentStatusFixture(null));
    const changeBuild=async()=>{await build.click();await p.getByRole('option',{name:/^0\.9\.97/}).click();};
    await changeBuild();await expect(install).toBeEnabled();
    await bar.getByRole('button',{name:'撤销',exact:true}).click();
    await expect(build).toHaveAttribute('data-value','0.2.0-patch1');
    await expect(install).toHaveCount(0);
    await changeBuild();await install.click();
    await p.getByRole('button',{name:'确认应用',exact:true}).click();
    await expect(install).toHaveCount(0);await expect(build).toHaveAttribute('data-value','0.9.97');
    await p.getByRole('radiogroup',{name:'补帧倍率'}).getByRole('radio',{name:/^(?:x3|3×)/}).click();
    await p.getByRole('button',{name:'仅应用补帧设置',exact:true}).click();
    await p.getByRole('heading',{name:'应用前变更预览'}).waitFor();
    const patch=await p.evaluate(()=>window.qa.audit().requests.at(-1).patch);
    assert.equal(patch.mfgMode,'x3');assert.equal(patch.hdrCompatibility,undefined);assert.equal(patch.runtimeStack,undefined);
   }else if(scenario==='resolved target'){
    await p.getByRole('button',{name:'仅应用补帧设置',exact:true}).click();
    await p.waitForFunction(()=>window.qa.audit().requests.length>0);
    const patch=await p.evaluate(()=>window.qa.audit().requests.at(-1).patch);
    assert.equal(patch.exePath,'D:\\QA\\Game\\game.exe','A graphics operation must pin the executable displayed to the user');
   }else{
    const stage=p.locator('.graphics-stage');
    await expect(stage).toContainText('请先预览并应用安装方式，再应用该路线的参数。');
    await expect(stage).toContainText(scenario==='pending executable'?'可执行文件已切换':'安装方式待应用');
    await stage.getByRole('button',{name:'定位到底栏'}).click();
    await expect(p.locator('.apply-bar .primary')).toBeFocused();
    for(const name of ['仅应用神经渲染设置','仅应用补帧设置','重新应用当前配置']){
     if(scenario==='pending executable' && name==='仅应用补帧设置'){
      await expect(p.getByRole('button',{name,exact:true})).toHaveCount(0);continue;
     }
     if(name==='重新应用当前配置')await p.locator('.apply-bar').getByRole('button',{name:'更多操作',exact:true}).click();
     const action=p.getByRole('button',{name,exact:true});
     await expect(action).toBeDisabled();
     await expect(action).toHaveAttribute('title',/请先预览并应用安装方式/);
     await action.evaluate(el=>el.click());
     assert.equal((await p.evaluate(()=>window.qa.audit())).requests.length,0,name+' must not modify the old target while installation selection is pending');
    }
    assert.equal((await p.evaluate(()=>window.qa.audit())).installRequests?.length||0,0);
    assert.equal(await p.locator('.apply-bar').getByRole('button',{name:'预览并应用安装方式',exact:true}).isEnabled(),true,'The reviewed installation action remains available');
    if(scenario==='pending route'){
     await p.keyboard.press('Escape');
     const stack=p.getByRole('combobox',{name:'底层 DLSS 运行库',exact:true});
     const scheme=setup.getByRole('radiogroup',{name:'实现方案',exact:true});
     await stack.click();
     await p.getByRole('option',{name:/SR 310\.9\.16/}).click();
     await scheme.getByRole('radio',{name:/OptiScaler DLSS-NR/}).click();
     await expect(stack).toBeDisabled();
     assert.equal(await p.getByRole('combobox',{name:/QualityGuard/}).count(),0);
     assert.equal(await p.getByText('神经渲染调校',{exact:true}).count(),0,'OptiScaler owns its runtime and tuning');
     await p.getByRole('radiogroup',{name:'补帧倍率'}).getByRole('radio',{name:/^(?:x3|3×)/}).click();
     await scheme.getByRole('radio',{name:/^原生 DLSS（RenoDX）/}).click();
     await expect(stack).toHaveAttribute('data-value','oct2026-310.9.16');
     await scheme.getByRole('radio',{name:/RenoDX DLSS Tool/}).click();
     assert.equal(await p.getByText('神经渲染调校',{exact:true}).count(),0,'Multipass does not own single-pass tuning');
    }
   }
   console.log('PASS:',scenario);
  }catch(error){failures.push(scenario);console.error('FAIL:',scenario,error.message);}
  finally{await close();}
 }
 assert.deepEqual(failures,[]);
})().catch(error=>{console.error(error);process.exitCode=1;});
