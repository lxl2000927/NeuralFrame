const { launchFixture } = require('../test/fixtures/launch-electron.cjs');
const assert=require('node:assert/strict');
const {expect}=require('@playwright/test');
(async()=>{
 const failures=[];
 for(const scenario of ['pristine refresh','invalid custom switch','invalid new custom switch','installation navigation and English tabs']){
  const navigation=scenario==='installation navigation and English tabs';
  const { app, close } = await launchFixture(navigation ? {env:{NEURALFRAME_QA_PAUSE_LIBRARY:'1'}} : {});
  try{
   const page=await app.firstWindow();page.setDefaultTimeout(12000);
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
   await page.evaluate(()=>window.qa.releaseOverlayList());
   const nav=page.getByRole('navigation');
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
    const frame=page.frameLocator('iframe[src$="overlay-preview.html"]');
    await frame.getByRole('tab',{name:'Status',exact:true}).click();
    await expect(frame.getByRole('tabpanel',{name:'Status',exact:true})).toBeVisible();
    await frame.getByRole('tab',{name:'Status',exact:true}).press('ArrowLeft');
    await expect(frame.getByRole('tabpanel',{name:'Shaders',exact:true})).toBeVisible();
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
   const green=themes.getByRole('button',{name:'翡翠绿',exact:true});
   await green.waitFor();
   const revisit=async()=>{
    await nav.getByRole('button',{name:'设置',exact:true}).click();
    await nav.getByRole('button',{name:'叠加层',exact:true}).click();
   };
   if(scenario==='pristine refresh'){
    for(const select of [async()=>green.click(),async()=>{await blue.click();await green.click();}]){
     await select();
     await page.evaluate(()=>window.qa.setOverlayPreferences({theme:'purple'}));
     await revisit();
     await page.waitForFunction(()=>document.querySelector('.overlay-theme-options button[aria-pressed="true"]')?.textContent==='紫晶');
     assert.equal(await panel.getByRole('button',{name:'应用外观',exact:true}).isEnabled(),false,'A clean selection must not become an artificial draft');
     assert.equal((await page.evaluate(()=>window.qa.audit())).overlaySaves?.length||0,0,'Refreshing external preferences never writes them back');
     await page.evaluate(()=>window.qa.setOverlayPreferences({theme:'green'}));await revisit();
     await page.waitForFunction(()=>document.querySelector('.overlay-theme-options button[aria-pressed="true"]')?.textContent==='翡翠绿');
    }
    await blue.click();
    await page.evaluate(()=>window.qa.setOverlayPreferences({theme:'purple'}));await revisit();
    assert.equal(await blue.getAttribute('aria-pressed'),'true','A real unsaved draft survives an external change');
    await page.evaluate(()=>window.qa.setOverlayPreferences({theme:'blue'}));await revisit();
    await page.waitForFunction(()=>document.querySelector('.overlay-theme-options button[aria-pressed="true"]')?.textContent==='蔚蓝');
    await page.evaluate(()=>window.qa.setOverlayPreferences({theme:'purple'}));await revisit();
    await page.waitForFunction(()=>document.querySelector('.overlay-theme-options button[aria-pressed="true"]')?.textContent==='紫晶');
    assert.equal(await panel.getByRole('button',{name:'应用外观',exact:true}).isEnabled(),false,'A draft matching externally saved settings must release its snapshot');
   }else{
    const saved=scenario==='invalid custom switch'?{name:'Saved custom',accent:'#ab7733'}:null;
    await page.evaluate(custom=>window.qa.setOverlayPreferences({theme:custom?'custom':'green',custom}),saved);await revisit();
    if(!saved)await themes.getByRole('button',{name:'自定义',exact:true}).click();
    const name=panel.getByRole('textbox',{name:'主题名称',exact:true});await name.fill(' ');
    await blue.click();
    await panel.getByRole('button',{name:'应用外观',exact:true}).click();
    await panel.getByText('当前外观已保存',{exact:true}).waitFor();
    const result=await page.evaluate(()=>window.qa.readOverlayPreferences());
    assert.equal(result.theme,'blue');assert.deepEqual(result.custom,saved,'Leaving an invalid draft preserves the saved custom theme');
   }
   console.log('PASS:',scenario);
  }catch(error){failures.push(scenario);console.error('FAIL:',scenario,error.message);}
  finally{await close();}
 }
 assert.deepEqual(failures,[]);
})().catch(error=>{console.error(error);process.exitCode=1;});
