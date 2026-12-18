const assert = require('node:assert/strict');
const {expect} = require('@playwright/test');
const {launchFixture, openGamePresets} = require('../test/fixtures/launch-electron.cjs');
const {MODEL_DATABASE} = require('../src/core/neural-models');

const button = (page, name) => page.getByRole('button', {name, exact:true});
const navigate = (page, name) => button(page.getByRole('navigation'), name).click();
const lastRequest = page => page.evaluate(() => window.qa.audit().requests.at(-1));

async function partialApply(page) {
  const catalog = {profiles:{}, models:MODEL_DATABASE, stacks:[], mfgMode:'off'};
  await page.evaluate(async catalog => {
    window.qa.setGraphicsCatalog(catalog);
    await window.lab.componentPrepare();
  }, catalog);
  await navigate(page, '游戏');
  const x3 = page.getByRole('radiogroup', {name:'补帧倍率'}).getByRole('radio', {name:/^(?:x3|3×)/});
  await x3.click();
  await page.getByRole('combobox', {name:'渲染资源开销'}).click();
  await page.getByRole('option', {name:/原生满血/}).click();
  const neural = page.getByRole('radiogroup', {name:'神经渲染', exact:true}).getByRole('radio', {name:/^启用/});
  await neural.click();
  await button(page, '仅应用补帧设置').click();
  const confirm = button(page, '确认应用');
  await expect(confirm).toBeVisible();
  const {patch} = await lastRequest(page);
  assert.equal(patch.mfgMode, 'x3');
  assert.equal(patch.resourcePreset, 'full');
  assert.equal(patch.neuralMode, undefined);
  // The fixture's next status read reflects the reviewed fields, just as a rescan would.
  await page.evaluate(catalog => window.qa.setGraphicsCatalog(catalog),
    {...catalog, mfgMode:patch.mfgMode, resourcePreset:patch.resourcePreset});
  await confirm.click();
  await expect.poll(async () => (await lastRequest(page)).token).toBeTruthy();
  await expect(page.locator('.apply-bar')).toContainText('1 项待应用修改');
  await expect(x3).toBeChecked();
  await expect(neural).toBeChecked();
  await button(page.locator('.apply-bar'), '预览并应用').click();
  await expect(confirm).toBeVisible();
  const next = await lastRequest(page);
  assert.equal(next.patch.mfgMode, undefined);
  assert.equal(next.patch.neuralMode, 'latest_compatible');
}

async function undoOneExecutable(page) {
  await page.evaluate(async () => {
    const dir = 'D:\\QA\\New';
    await window.lab.componentPrepare();
    await window.lab.install(dir, dir + '\\game.exe', 'renodx', 'auto', 'route-plan');
    window.qa.setReceiptExe('game.exe');
  });
  await navigate(page, '游戏');
  await page.locator('.game-list').getByRole('button', {name:/Unconfigured game/}).click();
  const target = page.getByRole('combobox', {name:'可执行文件'});
  const routes = page.locator('.route-cards');
  const select = async name => {
    await target.click();
    await page.getByRole('option', {name}).click();
  };
  const undo = button(page.locator('.apply-bar'), '撤销');
  await select(/^Alt\\/);
  await routes.locator('[data-route="renodx"]').click();
  await select(/^game\.exe /);
  await routes.locator('[data-route="feeder"]').click();
  await undo.click();
  await select(/^Alt\\/);
  await expect(routes).toHaveAttribute('data-value', 'renodx');
  // Undoing on the alternate also restores a parked draft for the default target.
  await select(/^game\.exe /);
  await routes.locator('[data-route="native"]').click();
  await select(/^Alt\\/);
  await undo.click();
  await expect(target).toHaveAttribute('data-value', 'D:\\QA\\New\\game.exe');
  await expect(routes).toHaveAttribute('data-value', 'native');
}

async function lateModelPin(page) {
  await page.evaluate(models => {
    const dir = 'D:\\QA\\Game';
    window.qa.holdGameRead('selection');
    window.qa.setGraphicsCatalog({profiles:{}, stacks:[], models, neuralMode:'latest_compatible',
      modelStatus:{currentModel:models[0], latestCompatibleModel:models[2]}});
    window.qa.setComponentSelection(dir, {'dlss-nr':'old-pin'});
    window.qa.setComponentStatusFixture({definitions:{'dlss-nr':{name:'神经渲染模型'}}, runtimePacks:[],
      packages:[{id:'old-pin', component:'dlss-nr', version:'310.8', source:'QA', present:true,
        compatibility:{ready:true}, files:[{rel:'nvngx_dlssnr.dll', sha256:models[0].sha256}]}],
      updates:{candidates:[], errors:[]}});
  }, MODEL_DATABASE);
  await navigate(page, '游戏');
  const model = page.getByRole('combobox', {name:'神经渲染模型', exact:true});
  await expect(model).toHaveAttribute('data-value', MODEL_DATABASE[0].id);
  await model.press('Home');
  await model.press('Enter');
  await expect(model).toHaveAttribute('data-value', '310.9.16');
  await page.evaluate(() => window.qa.finishGameRead('selection'));
  await expect(page.locator('.component-sync-note')).toContainText('确认后将清除旧组件指定');
  await openGamePresets(page);
  const dialog = page.getByRole('dialog', {name:'本地配置预设'});
  await dialog.getByRole('textbox', {name:'预设名称'}).fill('延迟读取模型');
  await button(dialog, '保存当前配置').click();
  await button(dialog, '导出预设 延迟读取模型').click();
  const saved = await page.evaluate(() => window.qa.audit().presetExported.settings);
  assert.equal(saved.draft.neuralModelId, '310.9.16');
  assert.equal(saved.components['dlss-nr'], undefined);
  await button(dialog, '关闭').last().click();
  await button(page.locator('.apply-bar'), '撤销').click();
  await expect(model).toHaveAttribute('data-value', MODEL_DATABASE[0].id);
  await openGamePresets(page);
  await button(dialog.locator('.preset-row').filter({hasText:'延迟读取模型'}), '应用').click();
  const review = page.getByRole('dialog', {name:'载入草稿前核对', exact:true});
  await expect(review).toContainText('old-pin');
  await expect(review).toContainText('恢复默认选择');
  await expect(page.locator('[aria-label="神经渲染模型"][role="combobox"]')).toHaveAttribute('data-value', MODEL_DATABASE[0].id);
  await button(review, '载入草稿').click();
  await expect(model).toHaveAttribute('data-value', '310.9.16');
}

async function encoreHiddenScale(page) {
  await page.evaluate(() => window.lab.componentPrepare());
  await navigate(page, '游戏');
  await page.locator('.game-list').getByRole('button', {name:/Unconfigured game/}).click();
  await page.locator('.route-cards [data-route="encore"]').click();
  await page.getByRole('combobox', {name:'Encore 神经渲染'}).click();
  await page.getByRole('option', {name:'启用', exact:true}).click();
  const scale = page.getByRole('spinbutton', {name:'NR 分辨率比例（33–100%）'});
  const baseline = Number(await scale.inputValue());
  await scale.fill('');
  await expect(page.getByRole('alert')).toContainText('NR 分辨率比例必须是');
  await page.getByRole('combobox', {name:'NR 工作分辨率'}).click();
  await page.getByRole('option', {name:'跟随渲染分辨率'}).click();
  await expect(scale).toHaveCount(0);
  await button(page, '预览并应用 Encore 配置').click();
  await expect(button(page, '确认应用')).toBeVisible();
  const {patch} = await lastRequest(page);
  assert.equal(patch.encore.nrResolution, 'render');
  assert.equal(patch.encore.nrScale, baseline);
}

async function restoreOnReturn(page) {
  await page.evaluate(() => window.qa.setBackupAvailable(false));
  await navigate(page, '游戏');
  await page.getByRole('tab', {name:'组件与版本'}).click();
  const card = page.locator('.restore-row');
  const restore = button(card, '恢复原始文件');
  await expect(card).toContainText('未检测到可恢复的原始备份文件');
  for (const available of [true, false]) {
    await navigate(page, '首页');
    await page.evaluate(available => {
      window.qa.setBackupAvailable(available);
      window.qa.holdGameRead('backup');
    }, available);
    await navigate(page, '游戏');
    await expect(card).toContainText('正在检查备份');
    await expect(restore).toBeDisabled();
    await page.evaluate(() => window.qa.finishGameRead('backup'));
    await expect(card).toContainText(available ? '使用游戏目录中的原始备份' : '未检测到可恢复的原始备份文件');
    await expect(restore).toBeEnabled({enabled:available});
  }
}

(async () => {
  for (const check of [partialApply, undoOneExecutable, lateModelPin, encoreHiddenScale, restoreOnReturn]) {
    const {app, close} = await launchFixture();
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await check(page);
      assert.deepEqual(errors, []);
      console.log('PASS:', check.name);
    } finally {
      await close();
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
