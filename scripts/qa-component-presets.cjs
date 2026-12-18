const {expect} = require('@playwright/test');
const {launchFixture, openGamePresets} = require('../test/fixtures/launch-electron.cjs');
const {searchAliases} = require('../src/core/game-search-aliases');
const fs = require('node:fs/promises');
const path = require('node:path');

async function verifyComponentPresets() {
  const {app,close} = await launchFixture({env:{NEURALFRAME_QA_PAUSE_LIBRARY:'1'}});
  try {
    const page = await app.firstWindow(), errors = [];
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].showInactive());
    await page.emulateMedia({reducedMotion:'reduce'});
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(8000);
    const games = [
      {key:'factory',dir:'D:\\QA\\Game',name:'Satisfactory',id:'526870',launcher:'Steam'},
      {key:'ring',dir:'D:\\QA\\New',name:'ELDEN RING',id:'1245620',launcher:'Steam'},
    ].map(game => ({...game,searchAliases:searchAliases(game)}));
    await page.evaluate(games=>{
      const pkg=(id,version,sha)=>({id,component:'dlss-sr',version,source:'QA',present:true,
        compatibility:{kind:'selectable',ready:true},files:[{rel:'nvngx_dlss.dll',bitness:64,sha256:sha}]});
      const hash='a'.repeat(64);
      window.qa.setInventoryRows([{name:'nvngx_dlss.dll',rel:'nvngx_dlss.dll',present:true,bitness:64,selectionTarget:true,sha256:hash}]);
      window.qa.setComponentStatusFixture({root:'QA',warnings:[],definitions:{'dlss-sr':{name:'DLSS 超分辨率',files:['nvngx_dlss.dll']}},
        packages:[pkg('old','3.7.0',hash),pkg('new','3.8.0','b'.repeat(64))],runtimePacks:[],
        updates:{candidates:[],errors:[],withdrawn:[{provider:'rhi-sr',tag:'v3.7.0',component:'dlss-sr',packageId:'old'}]}});
      window.qa.setLibraryGames(games);
      window.qa.finishLibrary();
    },games);
    const nav = page.getByRole('navigation');
    await nav.getByRole('button',{name:'组件',exact:true}).click();
    await expect(page.getByRole('note').filter({hasText:'v3.7.0'})).toContainText('本地版本已保留');
    await nav.getByRole('button',{name:'游戏',exact:true}).click();
    const search = page.getByRole('searchbox',{name:'搜索游戏'});
    await search.fill('幸福工厂');
    const row=page.locator('.game-row');
    await expect(row).toHaveCount(1);
    await expect(row.locator('strong')).toHaveText('幸福工厂');
    await expect(row.locator('strong')).toHaveAttribute('title','Satisfactory');
    await search.fill('Satisfactory');
    await expect(row).toHaveCount(1);
    await expect(row.locator('strong')).toHaveText('幸福工厂');
    await row.click();
    const components=page.getByRole('tab',{name:'组件与版本'}), graphics=page.getByRole('tab',{name:'画质与补帧'});
    await components.click();
    const notice=page.getByRole('note').filter({hasText:'当前游戏版本已保留'});
    await notice.getByRole('button',{name:'选择其他版本'}).click();
    const select=page.getByRole('combobox',{name:'DLSS 超分辨率'});
    await expect(select).toBeFocused();
    await page.setViewportSize({width:960,height:640});
    await page.getByRole('button',{name:'DLSS 超分辨率版本列表',exact:true}).click();
    await select.fill('3.8');
    for (const key of ['Enter','Escape']) {
      await select.dispatchEvent('keydown',{key,isComposing:true});
      await expect(select).toHaveValue('3.8');
      await expect(select).toHaveAttribute('aria-expanded','true');
    }
    const versionOption = page.getByRole('listbox').getByRole('option',{name:/3\.8\.0/});
    await expect(versionOption).toBeInViewport({ratio:1});
    const bounds = await page.getByRole('listbox').boundingBox();
    expect(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 961 && bounds.y + bounds.height <= 641,
      'The version list fits within the small window').toBe(true);
    await select.press('Enter');
    await expect(select).toHaveValue(/3\.8\.0/);
    const presets=page.getByRole('dialog',{name:'本地配置预设'});
    await graphics.click();
    await openGamePresets(page);
    await presets.getByRole('textbox',{name:'预设名称'}).fill('桌面验证');
    await presets.getByRole('button',{name:'保存当前配置'}).click();
    await presets.getByRole('button',{name:'导出预设 桌面验证'}).click();
    const exported=await page.evaluate(()=>window.qa.audit().presetExported);
    expect(exported.builds[0].files[0].sha256).toBe('b'.repeat(64));
    await page.evaluate(value=>window.qa.setPresetImport({...value,name:'未确认导入'}),exported);
    await presets.getByRole('button',{name:'导入预设'}).click();
    const incoming=page.getByRole('dialog',{name:'导入前核对'});
    await expect(incoming.getByText('目录指纹一致')).toBeVisible();
    await expect(incoming.getByRole('button',{name:'取消'})).toBeFocused();
    await incoming.getByRole('button',{name:'取消'}).click();
    await expect(presets.locator('.preset-row')).toHaveCount(1);
    const importButton=presets.getByRole('button',{name:'导入预设'});
    await expect(importButton).toBeFocused();
    const changed=structuredClone(exported);
    changed.name='同版本文件变化';
    changed.builds[0].files[0].sha256='c'.repeat(64);
    await page.evaluate(value=>window.qa.setPresetImport(value),changed);
    await importButton.click();
    await expect(incoming.getByText('文件指纹不同')).toBeVisible();
    await incoming.getByRole('button',{name:'仅导入预设'}).click();
    const mismatched=presets.locator('.preset-row').filter({hasText:changed.name});
    await mismatched.getByRole('button',{name:'应用',exact:true}).click();
    const check=page.getByRole('dialog',{name:'载入草稿前核对'});
    await expect(check.getByRole('button',{name:'载入草稿'})).toBeDisabled();
    await expect(check.getByRole('alert')).toContainText('文件指纹已变化');
    await expect(check.locator('.toast-ok:visible')).toHaveCount(0);
    await check.locator('summary').first().click();
    await expect(check.getByText(/cccccccc/)).toBeVisible();
    expect(await check.evaluate(dialog=>Array.from(dialog.querySelectorAll('table, .modal-body')).every(el=>el.scrollWidth<=el.clientWidth+1))).toBe(true);
    if(process.env.NEURALFRAME_QA_OUT) await page.screenshot({path:path.join(process.env.NEURALFRAME_QA_OUT,'preset-fingerprint.png')});
    await page.keyboard.press('Escape');
    await expect(mismatched.getByRole('button',{name:'应用',exact:true})).toBeFocused();
    await mismatched.getByRole('button',{name:/删除预设/}).click();
    await mismatched.getByRole('button',{name:'确认删除'}).click();
    await page.evaluate(value=>window.qa.setPresetImport({...value,builds:undefined}),exported);
    await importButton.click();
    await expect(incoming.getByText('无法确认',{exact:true})).toBeVisible();
    await incoming.getByRole('button',{name:'取消'}).click();
    expect(await page.evaluate(()=>window.qa.audit().componentRequests?.length || 0)).toBe(0);
    await presets.getByRole('button',{name:'关闭',exact:true}).last().click();
    await components.click();
    await page.locator('.apply-bar').getByRole('button',{name:'撤销草稿',exact:true}).click();
    await graphics.click();
    await openGamePresets(page);
    await presets.getByRole('button',{name:'应用',exact:true}).click();
    await page.getByRole('button',{name:'载入草稿',exact:true}).click();
    await components.click();
    await page.locator('.apply-bar').getByRole('button',{name:'预览版本变更'}).click();
    const preview=page.getByRole('dialog',{name:'应用前变更预览'});
    await preview.getByRole('button',{name:'确认应用'}).click();
    await expect.poll(()=>page.evaluate(()=>window.qa.audit().componentRequests.at(-1).presetName)).toBe('桌面验证');
    await graphics.click();
    await openGamePresets(page);
    const undo=presets.getByRole('button',{name:'预览撤销组件变更'});
    await expect(undo).toBeVisible();
    if (process.env.NEURALFRAME_QA_OUT) {
      await fs.mkdir(process.env.NEURALFRAME_QA_OUT,{recursive:true});
      await page.screenshot({path:path.join(process.env.NEURALFRAME_QA_OUT,'component-preset-undo.png'),animations:'disabled'});
    }
    await undo.click();
    await preview.getByRole('button',{name:'取消',exact:true}).click();
    await openGamePresets(page);
    await undo.click();
    await preview.getByRole('button',{name:'确认应用'}).click();
    await expect.poll(()=>page.evaluate(()=>window.qa.audit().presetUndone)).toBe('qa-preset-revision');
    expect(errors).toEqual([]);
  } finally { await close(); }
}

module.exports = {verifyComponentPresets};
if (require.main === module) verifyComponentPresets().then(()=>console.log('Component preset, withdrawal and search checks passed.'))
  .catch(error=>{console.error(error);process.exitCode=1;});
