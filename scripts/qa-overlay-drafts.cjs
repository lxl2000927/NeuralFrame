const { launchFixture } = require('../test/fixtures/launch-electron.cjs');
const assert=require('node:assert/strict');
const {expect}=require('@playwright/test');
const path=require('node:path');
const output=process.env.NEURALFRAME_QA_OUT;
if(output) require('node:fs').mkdirSync(output,{recursive:true});
async function verifyNativeSurface() {
 for (const safe of [false,true]) {
  const {app,close}=await launchFixture({main:'neuralframe-overlay-main.cjs',env:{NEURALFRAME_QA_SAFE_GRAPHICS:safe?'1':'0'}});
  try {
   const page=await app.firstWindow(), panel=page.locator('#panel');
   await page.emulateMedia({reducedMotion:'no-preference'});
   await expect(panel).toHaveAttribute('data-overlay-theme','purple');
   await expect(page.locator('html')).toHaveAttribute('data-safe-graphics',String(safe));
   assert.equal(await panel.evaluate(el=>el.getBoundingClientRect().width),534);
   const status=page.getByRole('tab',{name:'状态',exact:true});
   await expect(status).toHaveCSS('user-select','none');
   await expect(panel.locator('.ol-number').first()).toHaveCSS('user-select','text');
   await expect(page.locator('.ol-prototype')).toBeVisible();
   await expect(page.locator('.ol-prototype')).toHaveText(/实时|等待连接/);
   await expect(page.locator('.ol-status-strip')).toBeVisible();
   await expect(page.locator('.ol-connection')).toHaveText(/已连接游戏|等待游戏/);
   await expect(page.locator('.ol-master small')).toBeVisible();
   await expect(page.locator('.ol-badge small')).toBeVisible();
   await expect(page.locator('.ol-live-hotkey')).toContainText('F8');
   await expect(page.locator('.ol-preview-toolbar, .ol-preview-views, .ol-preview-backends')).toHaveCount(0);
   await status.press('Enter');
   await expect(page.getByRole('tabpanel',{name:'状态',exact:true})).toBeVisible();
   await expect(page.locator('.ol-status-list')).toContainText('连接状态');
   await expect(panel.locator('.ol-status-list dd').first()).not.toHaveCSS('user-select','none');
   const animated=await status.evaluate(el=>getComputedStyle(el).transitionDuration.split(',').some(n=>parseFloat(n)>0));
   assert.equal(animated,!safe,'The native surface must respect the active graphics mode');
   if (!safe) {
    await page.evaluate(() => {
      const key = 'neuralframe.motionQuality';
      localStorage.setItem(key, 'reduced');
      window.dispatchEvent(new StorageEvent('storage', {key, newValue:'reduced'}));
    });
    await expect(status).toHaveCSS('transition-duration','0s');
   }
   await page.emulateMedia({reducedMotion:'reduce'});
   await expect(status).toHaveCSS('transition-duration','0s');
  } finally { await close(); }
 }
 console.log('PASS: native 534px F8 surface, theme, keyboard, reduced motion and safe graphics');
}
(async()=>{
 const failures=[];
 const scenarios=['repair damaged preferences','pristine refresh','partial save and reconnect','invalid custom switch','invalid new custom switch','installation navigation and English tabs','preview jump, 1:1 layout and theme feedback'];
 const selected=process.argv.slice(2);
 for (const name of selected) assert.ok(scenarios.includes(name),'Unknown overlay scenario '+name);
 for(const scenario of selected.length ? selected : scenarios){
  const navigation=scenario==='installation navigation and English tabs';
  const previewUx=scenario==='preview jump, 1:1 layout and theme feedback';
  const { app, close } = await launchFixture(navigation ? {env:{NEURALFRAME_QA_PAUSE_LIBRARY:'1'}} : {});
  try{
   const page=await app.firstWindow();page.setDefaultTimeout(12000);
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
   await page.evaluate(()=>window.qa.releaseOverlayList());
   const nav=page.getByRole('navigation');
   if (scenario==='repair damaged preferences') {
    await page.evaluate(()=>window.qa.damageOverlayPreferences());
    await nav.getByRole('button',{name:'叠加层',exact:true}).click();
    await expect(page.getByText('叠加层设置文件已损坏。')).toBeVisible();
    await page.getByRole('button',{name:'恢复默认设置',exact:true}).click();
    await expect(page.getByRole('button',{name:'蔚蓝',exact:true})).toBeEnabled();
    await expect(page.getByRole('button',{name:'恢复默认设置',exact:true})).toHaveCount(0);
    assert.deepEqual((await page.evaluate(()=>window.qa.audit())).overlaySaves,[{}]);
    console.log('PASS:',scenario);continue;
   }
   if(navigation){
    await page.evaluate(()=>{
     window.qa.setLibraryGames([
      {dir:'D:\\QA',name:'Parent game'}, {dir:'D:\\QA\\Game',name:'Nested game'}
     ].map(game=>({...game,key:game.dir,launcher:'QA',poster:null})));
     window.qa.setOverlayInstallations(['d:/qa/GAME/Binaries/Win64','D:\\QArchive\\Game','D:\\QA\\GameBackup','D:\\QA\\Game'].map((directory,i)=>({
      directory,id:'overlay-'+i,name:'F8',overlayId:'builtin',architecture:64,sha256:'a'.repeat(64),file:directory+'/overlay.addon64'})));
     window.qa.finishLibrary();
    });
    await nav.getByRole('button',{name:'设置',exact:true}).click();
    await page.getByRole('combobox',{name:'语言',exact:true}).click();
    await page.getByRole('option',{name:'English',exact:true}).click();
    const open=()=>nav.getByRole('button',{name:'Overlay',exact:true}).click();
    await open();
    await page.getByRole('button',{name:'Interactive preview',exact:true}).click();
    const frame=page.frameLocator('iframe[src$="overlay-preview.html"]');
    await expect(page.locator('.overlay-preview-note')).toHaveText('Changes apply in preview only');
    await expect(frame.locator('.ol-prototype')).toBeHidden();
    await expect(frame.locator('.ol-status-strip')).toBeHidden();
    await expect(frame.locator('.ol-master small')).toBeHidden();
    await expect(frame.locator('.ol-badge small')).toBeHidden();
    await expect(frame.getByRole('button',{name:'All runtime tools',exact:true})).toBeVisible();
    await expect(frame.getByRole('button',{name:'All runtime tools',exact:true})).toHaveCSS('user-select','none');
    await expect(frame.getByRole('button',{name:'DLSS 5 core controls',exact:true})).toBeVisible();
    await expect(frame.getByRole('button',{name:'RenoDX',exact:true})).toBeVisible();
    await expect(frame.getByRole('button',{name:'Feeder + RenoDX',exact:true})).toBeVisible();
    await expect(frame.locator('.ol-live-hotkey')).toContainText('F8');
    const enPanelText=await frame.locator('#panel').innerText();
    assert.ok(!/Preview only|Interactive preview/.test(enPanelText),'English preview panel must not repeat preview labels');
    await frame.getByRole('tab',{name:'Status',exact:true}).click();
    await expect(frame.getByRole('tabpanel',{name:'Status',exact:true})).toBeVisible();
    await expect(frame.locator('.ol-status-list')).not.toContainText('Connection status');
    await expect(frame.locator('.ol-status-list')).toContainText('Neural rendering');
    await frame.getByRole('tab',{name:'Status',exact:true}).press('ArrowLeft');
    await expect(frame.getByRole('tabpanel',{name:'Shaders',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Close preview',exact:true}).click();
    const entries=page.locator('.overlay-installations article');
    const jump=i=>entries.nth(i).getByRole('button',{name:'Open game configuration',exact:true});
    await expect(jump(1)).toHaveCount(0);await expect(jump(3)).toBeVisible();
    await jump(0).click();await expect(page.locator('.game-identity h1')).toHaveText('Nested game');
    await open();await jump(2).click();await expect(page.locator('.game-identity h1')).toHaveText('Parent game');
    console.log('PASS:',scenario);continue;
   }
   await nav.getByRole('button',{name:'叠加层',exact:true}).click();
   const panel=page.locator('.overlay-page'),themes=panel.getByRole('group',{name:'主题配色'});
   const blue=themes.getByRole('button',{name:'蔚蓝',exact:true});
   const teal=themes.getByRole('button',{name:'青碧',exact:true});
   await blue.waitFor();
   const revisit=async()=>{
    await nav.getByRole('button',{name:'设置',exact:true}).click();
    await nav.getByRole('button',{name:'叠加层',exact:true}).click();
   };
   if(previewUx){
    await expect(panel.locator('.overlay-jump-preview')).toHaveCount(0);
    const openPreviewBtn=panel.getByRole('button',{name:'交互预览',exact:true});
    await expect(openPreviewBtn).toBeVisible();
    const switchesBefore=await panel.evaluate(root=>Array.from(root.querySelectorAll('[role="switch"]')).map(el=>el.getAttribute('aria-checked')));
    await openPreviewBtn.click();
    const modal=page.locator('.overlay-preview-modal');
    const modalThemes=modal.getByRole('group',{name:'预览主题配色'});
    const iframeEl=modal.locator('iframe[src$="overlay-preview.html"]');
    const frame=page.frameLocator('iframe[src$="overlay-preview.html"]');
    await frame.locator('#panel').waitFor();
    await expect(modal.locator('.overlay-preview-note')).toHaveText('修改仅在预览内生效');
    await expect(frame.locator('.ol-prototype')).toBeHidden();
    await expect(frame.locator('.ol-status-strip')).toBeHidden();
    await expect(frame.locator('.ol-master small')).toBeHidden();
    await expect(frame.locator('.ol-badge small')).toBeHidden();
    await expect(frame.locator('.ol-preview-toolbar')).toBeVisible();
    await expect(frame.locator('.ol-live-hotkey')).toContainText('F8');
    const zhPanelText=await frame.locator('#panel').innerText();
    assert.ok(!/仅预览|交互预览/.test(zhPanelText),'Chinese preview panel must not repeat preview labels');
    const coreBtn=frame.getByRole('button',{name:'DLSS 5 核心控制',exact:true});
    const allToolsBtn=frame.getByRole('button',{name:'全部实时工具',exact:true});
    const renodxBtn=frame.locator('[data-preview-backend="renodx"]');
    const feederBtn=frame.locator('[data-preview-backend="feeder"]');
    await coreBtn.focus();
    await page.keyboard.press('Enter');
    await expect(coreBtn).toHaveAttribute('aria-pressed','true');
    await expect(coreBtn).toBeFocused();
    await expect(frame.locator('.ol-tabs')).toBeHidden();
    await allToolsBtn.focus();
    await page.keyboard.press('Enter');
    await expect(allToolsBtn).toHaveAttribute('aria-pressed','true');
    await expect(frame.locator('.ol-tabs')).toBeVisible();
    await feederBtn.focus();
    await page.keyboard.press('Enter');
    await expect(feederBtn).toHaveAttribute('aria-pressed','true');
    await expect(feederBtn).toBeFocused();
    await frame.getByRole('tab',{name:'Feeder',exact:true}).click();
    await expect(frame.locator('.ol-feed-section [data-live-id="307"]')).toBeVisible();
    assert.ok(!/仅预览/.test(await frame.locator('.ol-feed-status').innerText()),'Feeder preview note must not repeat 仅预览');
    const feedNum=frame.locator('.ol-feed-section input.ol-number[data-live-id="302"]');
    await feedNum.fill('85');
    await feedNum.press('Enter');
    assert.equal(Number(await feedNum.inputValue()),85,'Feeder sample numeric control must update inside preview');
    await frame.locator('.ol-feed-section [data-live-id="307"]').click();
    await frame.locator('.ol-dropdown-menu:not([hidden]) .ol-dropdown-option',{hasText:'反向深度'}).click();
    await expect(frame.locator('.ol-feed-section [data-live-id="307"]')).toHaveText('反向深度');
    assert.equal((await page.evaluate(()=>window.qa.audit())).overlaySaves?.length||0,0,'Feeder sample edits must stay isolated from saved overlay preferences');
    assert.equal(await modal.getByRole('button',{name:'使用此主题',exact:true}).isEnabled(),false,'Feeder sample edits must not dirty desktop appearance draft');
    await renodxBtn.focus();
    await page.keyboard.press('Enter');
    await expect(renodxBtn).toHaveAttribute('aria-pressed','true');
    await expect(renodxBtn).toBeFocused();
    await expect(frame.locator('.ol-feed-section [data-live-id="307"]')).toHaveCount(0);
    await expect(frame.locator('.ol-feed-status')).toContainText('此游戏尚未连接 Feeder');
    await frame.getByRole('tab',{name:'DLSS 5',exact:true}).click();
    const resize=async(w,h)=>{
     await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(size.w,size.h),{w,h});
     await page.waitForFunction(size=>Math.abs(window.innerWidth-size.w)<=4&&Math.abs(window.innerHeight-size.h)<=4,{w,h});
    };
    const inspectFrame=async()=>{
     const transform=await iframeEl.evaluate(el=>getComputedStyle(el).transform);
     const iframeBox=await iframeEl.boundingBox();
     const metrics=await frame.locator('#panel').evaluate(p=>{
      const header=p.querySelector('header');
      const slider=p.querySelector('.ol-slider');
      const range=slider?.querySelector('input[type="range"]');
      const num=slider?.querySelector('.ol-number');
      const tabs=p.querySelector('.ol-tabs');
      const toolbar=p.querySelector('.ol-preview-toolbar');
      const tr=toolbar?.getBoundingClientRect();
      return {
       panelWidth:Math.round(p.getBoundingClientRect().width),
       panelScrollWidth:p.scrollWidth,
       panelClientWidth:p.clientWidth,
       headerHeight:header?Math.round(header.getBoundingClientRect().height):0,
       tabsOverflow:tabs?tabs.scrollWidth-tabs.clientWidth:0,
       toolbarVisible:!!tr&&tr.height>0&&tr.bottom<=window.innerHeight+1&&tr.right<=window.innerWidth+1,
       rangeWidth:range?Math.round(range.getBoundingClientRect().width):0,
       numWidth:num?Math.round(num.getBoundingClientRect().width):0,
       rangeRight:range?Math.round(range.getBoundingClientRect().right):0,
       numLeft:num?Math.round(num.getBoundingClientRect().left):0
      };
     });
     return {transform,iframeWidth:Math.round(iframeBox?.width||0),...metrics};
    };
    await resize(1100,760);
    const wide=await inspectFrame();
    assert.equal(wide.transform,'none','1100x760 preview iframe must render at 1:1 without transform scaling');
    assert.ok(wide.panelScrollWidth<=wide.panelClientWidth+1,'1100x760 preview must not overflow horizontally');
    assert.equal(wide.toolbarVisible,true,'1100x760 preview toolbar must stay visible inside preview area');
    assert.ok(wide.headerHeight>=50&&wide.headerHeight<=54,'in-game 52px header height must stay intact');
    assert.ok(wide.rangeWidth>=100&&wide.numWidth>=48,'1100x760 slider and numeric input must stay usable');
    if(output) await modal.screenshot({path:path.join(output,'overlay-appearance-1100.png')});
    await modalThemes.getByRole('button',{name:'蔚蓝',exact:true}).click();
    await expect(frame.locator('#panel')).toHaveAttribute('data-overlay-theme','blue');
    await resize(960,700);
    const narrow=await inspectFrame();
    assert.equal(narrow.transform,'none','960x700 preview iframe must render at 1:1 without transform scaling');
    assert.ok(narrow.panelScrollWidth<=narrow.panelClientWidth+1,'960x700 preview must not overflow horizontally');
    assert.equal(narrow.toolbarVisible,true,'960x700 preview toolbar must stay reachable inside preview area');
    assert.ok(narrow.rangeWidth>=120&&narrow.numWidth>=48,'960x700 slider and numeric input must stay usable');
    assert.ok(narrow.rangeRight<=narrow.numLeft+2,'960x700 slider and numeric input must not overlap');
    if(output) await modal.screenshot({path:path.join(output,'overlay-appearance-960.png')});
    const firstNumber=frame.locator('.ol-slider .ol-number').first();
    await firstNumber.fill('0.75');
    await firstNumber.press('Enter');
    assert.equal(await firstNumber.inputValue(),'0.75','Preview numeric input must remain interactive');
    const trigger=frame.locator('.ol-dropdown-trigger').first();
    await trigger.click();
    const unselectedOption=frame.locator('.ol-dropdown-menu:not([hidden]) .ol-dropdown-option[aria-selected="false"]').first();
    await unselectedOption.hover();
    await unselectedOption.focus();
    await expect(unselectedOption).toHaveCSS('outline-color','rgb(86, 180, 245)');
    const blueHover=await unselectedOption.evaluate(el=>{
     const cs=getComputedStyle(el);
     return {outlineColor:cs.outlineColor,backgroundColor:cs.backgroundColor,color:cs.color};
    });
    const selectedOption=frame.locator('.ol-dropdown-menu:not([hidden]) .ol-dropdown-option[aria-selected="true"]').first();
    const blueSelected=await selectedOption.evaluate(el=>{
     const cs=getComputedStyle(el);
     return {backgroundColor:cs.backgroundColor,color:cs.color};
    });
    assert.equal(blueHover.outlineColor,'rgb(86, 180, 245)','Blue theme dropdown focus/hover outline must follow --ol-accent');
    assert.notEqual(blueHover.outlineColor,'rgb(139, 196, 0)','Dropdown outline must not fall back to hardcoded green');
    assert.notEqual(blueHover.backgroundColor,'rgb(65, 76, 50)','Dropdown hover background must not fall back to hardcoded olive');
    assert.equal(blueSelected.color,'rgb(154, 212, 255)','Blue theme selected option text must follow --ol-bright');
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    for (const [name,theme] of [['青碧','teal'],['紫晶','purple'],['自定义','custom']]) {
     await modalThemes.getByRole('button',{name,exact:true}).click();
     await expect(frame.locator('#panel')).toHaveAttribute('data-overlay-theme',theme);
     const accent=theme==='purple'?'#a78bfa':theme==='teal'?'#4fd1c5':await modal.getByLabel('强调色',{exact:true}).inputValue();
     const rgb='rgb('+[1,3,5].map(i=>parseInt(accent.slice(i,i+2),16)).join(', ')+')';
     await trigger.press('ArrowDown');
     await page.keyboard.press('End');
     const last=frame.locator('.ol-dropdown-menu:not([hidden]) .ol-dropdown-option').last();
     await expect(last).toBeFocused();
     await expect(last).toHaveCSS('outline-color',rgb);
     await last.press('Escape');
     await expect(trigger).toBeFocused();
    }
    await modalThemes.getByRole('button',{name:'青碧',exact:true}).click();
    assert.equal((await page.evaluate(()=>window.qa.audit())).overlaySaves?.length||0,0,'Previewing themes must not write appearance settings');
    await page.evaluate(()=>{document.documentElement.dataset.safeGraphics='true';});
    await expect(frame.locator('html')).toHaveAttribute('data-safe-graphics','true');
    const safeMotion=await frame.locator('.ol-tab').first().evaluate(el=>getComputedStyle(el).transitionDuration);
    const desktopSafeMotion=await openPreviewBtn.evaluate(el=>getComputedStyle(el).transitionDuration);
    assert.equal(safeMotion,'0s','Preview transitions must stop under safe-graphics mode');
    assert.equal(desktopSafeMotion,'0s','Desktop preview trigger transitions must stop under safe-graphics mode');
    await page.evaluate(()=>{delete document.documentElement.dataset.safeGraphics;});
    await expect(frame.locator('html')).toHaveAttribute('data-safe-graphics','false');
    await page.evaluate(()=>{document.documentElement.dataset.motion='reduced';});
    await expect(frame.locator('html')).toHaveAttribute('data-motion','reduced');
    await expect(frame.locator('.ol-tab').first()).toHaveCSS('transition-duration','0s');
    await page.evaluate(()=>{document.documentElement.dataset.motion='full';});
    await expect(frame.locator('.ol-tab').first()).not.toHaveCSS('transition-duration','0s');
    await page.emulateMedia({reducedMotion:'reduce'});
    await expect(frame.locator('.ol-tab').first()).toHaveCSS('transition-duration','0s');
    await trigger.press('ArrowDown');
    await expect(frame.locator('.ol-dropdown-menu:not([hidden])')).toHaveCSS('animation-name','none');
    await page.keyboard.press('Escape');
    await modal.getByRole('button',{name:'关闭预览',exact:true}).click();
    await expect(modal).toHaveCount(0);
    assert.equal(await teal.getAttribute('aria-pressed'),'true','Closing preview modal must preserve unsaved appearance draft');
    assert.equal(await panel.getByRole('button',{name:'应用外观',exact:true}).isEnabled(),true,'Closing preview modal must keep apply enabled for unsaved draft');
    const switchesAfter=await panel.evaluate(root=>Array.from(root.querySelectorAll('[role="switch"]')).map(el=>el.getAttribute('aria-checked')));
    assert.deepEqual(switchesAfter,switchesBefore,'Previewing must not alter F7 monitor switches');
    console.log('METRICS:',JSON.stringify({wide,narrow,blueHover,blueSelected,safeMotion,desktopSafeMotion}));
   }else if(scenario==='partial save and reconnect'){
    await themes.getByRole('button',{name:'自定义',exact:true}).click();
    const name=panel.getByRole('textbox',{name:'主题名称',exact:true});
    await name.fill('Local draft');
    await panel.locator('.overlay-hotkey-trigger').click();
    const dialog=page.getByRole('dialog',{name:'更改面板快捷键'});
    await dialog.getByRole('button',{name:'录制面板快捷键'}).press('F9');
    await dialog.getByRole('button',{name:'保存',exact:true}).click();
    await expect(dialog).toHaveCount(0);
    await expect(name).toHaveValue('Local draft');
    await panel.locator('.overlay-install-toggle [role=switch]').click();
    await expect(panel.locator('.overlay-install-toggle [role=switch]')).toHaveAttribute('aria-checked','false');
    await expect(name).toHaveValue('Local draft');
    assert.deepEqual(await page.evaluate(()=>window.qa.audit().overlaySaves),[{hotkey:{key:120,mods:0}},{enabled:false}]);
    await page.evaluate(async()=>{
      await window.qa.setOverlayPreferences({custom:{name:'Other name',accent:'#123456'}});
      window.qa.setOverlayBridge({connected:true,game:true});
      window.dispatchEvent(new Event('blur'));
      document.documentElement.setAttribute('data-window-hidden','');
      document.dispatchEvent(new Event('neuralframe-window-visibility'));
      document.documentElement.removeAttribute('data-window-hidden');
      document.dispatchEvent(new Event('neuralframe-window-visibility'));
      window.dispatchEvent(new Event('focus'));
    });
    await expect(panel.getByText('已连接 · 有运行数据',{exact:true})).toBeVisible();
    await expect(name).toHaveValue('Local draft');
    await expect(panel.getByLabel('强调色',{exact:true})).toHaveValue('#123456');
    await page.evaluate(()=>window.qa.setOverlayBridge({connected:false,game:false}));
    await revisit();
    await expect(panel.getByText('等待游戏连接',{exact:true})).toBeVisible();
    await expect(name).toHaveValue('Local draft');
    await panel.getByRole('button',{name:'应用外观',exact:true}).click();
    await expect(panel.getByText('当前外观已保存',{exact:true})).toBeVisible();
    assert.deepEqual(await page.evaluate(()=>window.qa.readOverlayPreferences()),{
      theme:'custom',custom:{name:'Local draft',accent:'#123456'},enabled:false,hotkey:{key:120,mods:0},
    });
   }else if(scenario==='pristine refresh'){
    for(const select of [async()=>blue.click(),async()=>{await teal.click();await blue.click();}]){
     await select();
     await page.evaluate(()=>window.qa.setOverlayPreferences({theme:'purple'}));
     await revisit();
     await page.waitForFunction(()=>document.querySelector('.overlay-theme-options button[aria-pressed="true"]')?.textContent==='紫晶');
     assert.equal(await panel.getByRole('button',{name:'应用外观',exact:true}).isEnabled(),false,'A clean selection must not become an artificial draft');
     assert.equal((await page.evaluate(()=>window.qa.audit())).overlaySaves?.length||0,0,'Refreshing external preferences never writes them back');
     await page.evaluate(()=>window.qa.setOverlayPreferences({theme:'blue'}));await revisit();
     await page.waitForFunction(()=>document.querySelector('.overlay-theme-options button[aria-pressed="true"]')?.textContent==='蔚蓝');
    }
    await teal.click();
    await page.evaluate(()=>window.qa.setOverlayPreferences({theme:'purple'}));await revisit();
    assert.equal(await teal.getAttribute('aria-pressed'),'true','A real unsaved draft survives an external change');
    await page.evaluate(()=>window.qa.setOverlayPreferences({theme:'teal'}));await revisit();
    await page.waitForFunction(()=>document.querySelector('.overlay-theme-options button[aria-pressed="true"]')?.textContent==='青碧');
    await page.evaluate(()=>window.qa.setOverlayPreferences({theme:'purple'}));await revisit();
    await page.waitForFunction(()=>document.querySelector('.overlay-theme-options button[aria-pressed="true"]')?.textContent==='紫晶');
    assert.equal(await panel.getByRole('button',{name:'应用外观',exact:true}).isEnabled(),false,'A draft matching externally saved settings must release its snapshot');
   }else{
    const saved=scenario==='invalid custom switch'?{name:'Saved custom',accent:'#ab7733'}:null;
    await page.evaluate(custom=>window.qa.setOverlayPreferences({theme:custom?'custom':'blue',custom}),saved);await revisit();
    if(!saved)await themes.getByRole('button',{name:'自定义',exact:true}).click();
    const name=panel.getByRole('textbox',{name:'主题名称',exact:true});await name.fill(' ');
    await teal.click();
    await panel.getByRole('button',{name:'应用外观',exact:true}).click();
    await panel.getByText('当前外观已保存',{exact:true}).waitFor();
    const result=await page.evaluate(()=>window.qa.readOverlayPreferences());
    assert.equal(result.theme,'teal');assert.deepEqual(result.custom,saved,'Leaving an invalid draft preserves the saved custom theme');
   }
   console.log('PASS:',scenario);
  }catch(error){failures.push(scenario);console.error('FAIL:',scenario,error.message);}
  finally{await close();}
 }
 assert.deepEqual(failures,[]);
 if(!selected.length) await verifyNativeSurface();
})().catch(error=>{console.error(error);process.exitCode=1;});
