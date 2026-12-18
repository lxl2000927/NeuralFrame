'use strict';

// Run against the built UI with node scripts/qa-library-actions.cjs.
// The fixture stays hidden and supplies all data, including the clipboard.
const assert = require('node:assert/strict');
const { expect } = require('@playwright/test');
const { launchFixture } = require('../test/fixtures/launch-electron.cjs');

const button = (scope, name) => scope.getByRole('button', {name, exact:true});
const navigate = (page, name) => button(page.getByRole('navigation'), name).click();
const settle = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function gameList(page) {
  const home = page.getByRole('searchbox', {name:'搜索游戏', exact:true});
  await home.fill('Alternate-UE.exe');
  await expect(page.locator('.home-results .home-row')).toContainText('Alternate-UE.exe');
  await home.fill('');
  await navigate(page, '游戏');
  const list = page.locator('.game-list'), search = list.locator('input').first();
  const rows = list.locator('.game-row');
  await expect(rows).toHaveCount(2);
  const scans = await page.evaluate(() => window.qa.audit().scans);
  for (const value of ['白银', 'Silver Palace', 'Alternate-UE.exe']) {
    await search.fill(value);
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('白银之城');
  }
  assert.equal(await page.evaluate(() => window.qa.audit().scans), scans);
  await search.fill('');
  const handle = page.getByRole('separator', {name:'调整游戏列表宽度'});
  const width = () => list.evaluate(el => el.offsetWidth);
  const drag = async distance => {
    const box = await handle.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + distance, y, {steps:4});
    await settle(page);
  };
  await settle(page);
  const original = await width();
  await drag(60);
  assert.equal(await width(), original + 60);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.up();
  await settle(page);
  assert.equal(await width(), original);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await drag(53);
  await page.mouse.up();
  await settle(page);
  assert.equal(await width(), original + 53);
  assert.equal(await page.evaluate(() => localStorage.getItem('neuralframe.gameListWidth')), String(original + 53));
}

async function history(page) {
  await page.evaluate(() => {
    const base = {dir:'D:\\Private\\Game', exe:'D:\\Private\\Game\\Shown.exe', action:'install',
      date:new Date().toISOString(), added:1, replaced:0, api:'D3D11/12'};
    window.qa.setHistoryRows([
      {...base, id:'a', name:'青鸟（/home/private/game）', route:'路径：/opt/box/private', api:'[/home/private/test]'},
      {...base, id:'b', name:'青鸟 / 安装', route:'\\\\server\\share\\private'},
      {...base, id:'c', name:'蓝鲸'},
    ]);
  });
  await navigate(page, '历史');
  const search = page.getByRole('textbox', {name:'搜索历史'});
  const list = page.locator('.history-entry'), details = page.locator('.history-body');
  const copy = page.getByRole('button', {name:/复制筛选结果/});
  await expect(list).toHaveCount(3);
  await expect(details).toHaveCount(0);
  await list.first().locator('summary').click();
  await expect(details).toHaveCount(1);
  await search.fill('蓝鲸');
  await expect(details).toHaveCount(0);
  await search.fill('青鸟');
  await expect(details).toHaveCount(1);
  await expect(copy).toContainText('2');
  await copy.click();
  const summary = await page.evaluate(() => window.qa.audit().copiedText);
  assert.equal(summary.split('\n\n').length, 2);
  assert.doesNotMatch(summary, /private|server|[a-z]:[\\/]|\/home|蓝鲸/i);
  assert.match(summary, /D3D11\/12/);
  assert.match(summary, /Shown\.exe/);
  await search.fill('no-matches');
  await expect(copy).toBeDisabled();
  await button(page, '复制全部历史').click();
  const full = await page.evaluate(() => window.qa.audit().copiedText);
  assert.equal(full.split('\n\n').length, 3);
  assert.match(full, /D:\\Private\\Game/);
}

async function addons(page) {
  await page.evaluate(() => {
    const file = 'renodx-post.addon64';
    window.qa.setAddonRows(['one','two','three','missing'].map((key, i) => ({
      label:i ? key : 'Alpha', file:i ? file : file.toUpperCase(),
      path:'D:\\QA\\' + key + '\\Release\\' + file, active:i === 0, version:i === 2 ? '2.0' : '1.0',
      size:4321, custom:true, missing:i === 3, replaces:i === 1,
    })));
  });
  await navigate(page, '附加组件');
  const toggle = index => page.locator('.addon-entry').nth(index).getByRole('switch');
  await expect(toggle(1)).toHaveAccessibleDescription(/Alpha.*one\\Release/);
  await expect(toggle(2)).toHaveAccessibleDescription(/Alpha.*1\.0/);
  await expect(toggle(3)).toBeDisabled();
  await toggle(1).click();
  await expect(toggle(1)).toHaveAttribute('aria-checked', 'true');
  await expect(toggle(0)).toHaveAttribute('aria-checked', 'false');
  assert.equal(await page.evaluate(() => window.qa.audit().addonToggles.length), 1);
}

async function hardware(page) {
  await navigate(page, '设置');
  const settings = page.locator('.settings-page');
  await settings.getByRole('tab', {name:'硬件信息'}).click();
  const panel = settings.locator('.hardware-settings'), time = panel.locator('.hardware-checked-at');
  await expect(panel).toContainText('60 Hz');
  const initial = await time.innerText();
  await page.evaluate(() => window.qa.holdGameRead('hardware'));
  await button(panel, '强制刷新').click();
  await expect(panel).toContainText('当前显示上次读数');
  await expect(panel).toContainText('60 Hz');
  await page.evaluate(() => window.qa.finishGameRead('hardware'));
  await expect(panel).toContainText('165 Hz');
  await expect(time).not.toHaveText(initial);
  const current = await time.innerText();
  await page.evaluate(() => window.qa.setHardwareFailure(true));
  await button(panel, '强制刷新').click();
  await expect(panel).toContainText('已保留上次成功检测读数');
  await expect(panel).toContainText('165 Hz');
  await expect(time).toHaveText(current);
  await page.evaluate(() => window.qa.setHardwareFailure(false));
  await button(panel, '重试').click();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.qa.audit().forcedHardware), 3);
}

async function main() {
  const {app, close} = await launchFixture({env:{NEURALFRAME_QA_PAUSE_LIBRARY:'1', NEURALFRAME_QA_OFFSCREEN:'1'}});
  try {
    const page = await app.firstWindow(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(6000);
    await page.setViewportSize({width:1480, height:910});
    await page.waitForFunction(() => !!window.qa);
    await page.evaluate(() => {
      const dir = 'D:\\QA\\Game';
      const cached = {dir, ok:true, api:'DirectX 12', exe:'Game.exe', exes:['Alternate-UE.exe']};
      window.qa.setLibraryGames([
        {key:'first', name:'Silver Palace', launcher:'Steam', dir, cached, searchAliases:['Silver Palace','白银之城']},
        {key:'moved', name:'Other', launcher:'Steam', dir:'D:\\QA\\Other', cached},
      ]);
      window.qa.finishLibrary();
    });
    await page.getByRole('navigation').waitFor();
    await app.evaluate(({BrowserWindow}) => {
      const {webContents} = BrowserWindow.getAllWindows()[0];
      webContents.send('window-visibility', true);
    });
    for (const check of [gameList, history, addons, hardware]) {
      await check(page);
      assert.deepEqual(errors, []);
      console.log('PASS:', check.name);
    }
  } finally { await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
