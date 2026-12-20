'use strict';

// React desktop UI regression coverage replacing retired legacy UI checks:
// native Menu.buildFromTemplate, multi-criteria game filters, live scan filter/focus
// preservation, store grouping, zh/en switching, right-click (zh + en) & keyboard
// (Shift+F10) menus, restore & active-busy restore guards,
// installIssue/anti-cheat warnings, overlaySkipped SessionLog via emitJob,
// SoftwareUpdate 4-state transitions (zh + en), History XSS/error handling,
// safe-graphics toggle, project link errors, and 1,000-game search.
const assert = require('node:assert/strict');
const { expect } = require('@playwright/test');
const { launchFixture } = require('../test/fixtures/launch-electron.cjs');

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const nav = (page, name) => button(page.getByRole('navigation'), name).click();

function buildNineGames() {
  const mk = (key, name, launcher, cached, extra = {}) => ({
    key,
    name,
    dir: 'D:\\QA\\' + key,
    launcher,
    cached: cached ? { dir: 'D:\\QA\\' + key, ...cached } : null,
    ...extra,
  });
  return [
    mk('ets', 'Euro Truck Simulator', 'Steam', { ok: true, api: 'DirectX 12', dlss: '2.2.16', addon: true, managed: true, exe: 'eurotrucks2.exe' }, { favorite: true }),
    mk('ats', 'American Truck Simulator', 'Epic Games', { ok: true, api: 'DirectX 12', dlss: '2.2.16', addon: false, exe: 'amtrucks.exe' }),
    mk('truck9', 'Classic Truck Rally', 'GOG', { ok: true, api: 'DirectX 9', dlss: null, addon: false, exe: 'rally.exe' }),
    mk('dx11-dlss', 'Unknown DLSS Title', 'Steam', { ok: true, api: 'DirectX 11', dlss: null, hasDlss: true, addon: false, exe: 'unknown.exe' }),
    mk('dx12-clean', 'Starlight Horizon', 'Epic Games', { ok: true, api: 'DirectX 12', dlss: null, addon: false, exe: 'starlight.exe' }, { searchAliases: ['星光地平线', 'Starlight Horizon'] }),
    mk('dx11-opti', 'Blade Protocol', 'GOG', { ok: true, api: 'DirectX 11', dlss: '310.8.0.0', addon: true, optiscaler: true, exe: 'blade.exe' }),
    mk('vulkan-game', 'Vulkan Arena', 'Steam', { ok: true, api: 'Vulkan', dlss: null, addon: false, exe: 'arena.exe' }),
    mk('no-gfx', 'Launcher Only', 'Epic Games', { ok: false, reason: 'no-graphics-exe' }),
    mk('scan-err', 'Scan Error Adventure', 'GOG', { ok: false, reason: 'error' }),
  ];
}

async function checkNativeMenuInElectron(app) {
  const gameMenu = require('../src/core/game-menu');
  const serialize = items => items.map(({ click, ...rest }) => rest);
  const normal = serialize(gameMenu.template({
    name: 'Game & Emulator',
    labels: gameMenu.labelsFor({ open: '打开游戏目录', restore: '卸载并恢复游戏原始状态' }),
    busy: false,
    restorable: true,
  }, () => {}));
  const busy = serialize(gameMenu.template({
    name: 'Game & Emulator',
    labels: gameMenu.labelsFor(),
    busy: true,
    restorable: true,
  }, () => {}));
  const result = await app.evaluate(({ Menu }, { normal, busy }) => {
    const built = Menu.buildFromTemplate(normal);
    const busyMenu = Menu.buildFromTemplate(busy);
    return {
      restoreEnabled: built.getMenuItemById('restore').enabled,
      openLabel: built.getMenuItemById('open').label,
      busyRestoreEnabled: busyMenu.getMenuItemById('restore').enabled,
      busyCopyEnabled: busyMenu.getMenuItemById('copy').enabled,
    };
  }, { normal, busy });
  assert.equal(result.restoreEnabled, true);
  assert.equal(result.openLabel, '打开游戏目录');
  assert.equal(result.busyRestoreEnabled, false);
  assert.equal(result.busyCopyEnabled, true);
}

async function checkFiltersGroupingAndBilingual(page) {
  await nav(page, '游戏');
  const list = page.locator('.game-list');
  const rows = list.locator('.game-row');
  const search = list.getByRole('searchbox', { name: '搜索游戏', exact: true });
  const filterBtn = list.getByRole('button', { name: '筛选游戏', exact: true });
  const countBadge = list.locator('.list-count');

  await expect(rows).toHaveCount(9);
  await expect(countBadge).toHaveText('显示 9 / 9');
  await expect(list.locator('.game-group-name')).toHaveCount(0);

  await search.fill('TRUCK');
  await expect(rows).toHaveCount(3);
  await expect(search).toBeFocused();

  await filterBtn.click();
  const filters = list.locator('#game-list-filters');
  const pick = async (label, optionName) => {
    await filters.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: optionName, exact: true }).click();
  };

  await pick('渲染 API', 'DirectX 12');
  await expect(rows).toHaveCount(2);
  await pick('DLSS 状态', '有 DLSS');
  await expect(rows).toHaveCount(2);
  await pick('附加组件筛选', '有附加组件');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Euro Truck Simulator');
  await expect(countBadge).toHaveText('显示 1 / 9');

  await pick('DLSS 状态', 'DLSS 310.8.0.0');
  await expect(rows).toHaveCount(0);
  await expect(list).toContainText('没有匹配的游戏');

  const clearBtn = button(filters, '清除筛选');
  await clearBtn.click();
  await expect(rows).toHaveCount(9);
  await expect(search).toHaveValue('');
  await expect(clearBtn).toBeDisabled();

  await pick('渲染 API', 'DirectX 11 / 12');
  await expect(rows).toHaveCount(5);
  await clearBtn.click();

  await pick('渲染 API', '未识别图形程序');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Launcher Only');
  await clearBtn.click();

  // Absent filters must exclude failed / non-installable scans.
  await pick('DLSS 状态', '无 DLSS');
  await expect(rows).toHaveCount(3);
  await clearBtn.click();

  await pick('附加组件筛选', '无附加组件');
  await expect(rows).toHaveCount(5);
  await clearBtn.click();

  await pick('DLSS 状态', '可升级');
  await expect(rows).toHaveCount(2);
  await clearBtn.click();

  // Quick-filter chip toggles cleanly.
  const dx12Chip = filters.locator('.quick-filters button').filter({ hasText: 'DirectX 12' }).first();
  await dx12Chip.click();
  await expect(dx12Chip).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(3);
  await clearBtn.click();

  await pick('DLSS 状态', 'DLSS 2.2.16');
  await expect(rows).toHaveCount(2);
  await search.fill('truck');
  await pick('渲染 API', 'DirectX 11 / 12');
  await expect(rows).toHaveCount(2);

  // Toggling store grouping in Settings updates presentation without sweeping the library or dropping filters.
  const readsBeforeGroup = await page.evaluate(() => window.qa.audit().gameLists);
  await nav(page, '设置');
  const settings = page.locator('.settings-page');
  await settings.getByRole('tab', { name: '游戏库与扫描' }).click();
  const groupSwitch = settings.getByRole('switch', { name: '按游戏平台分组', exact: true });
  await expect(groupSwitch).toHaveAttribute('aria-checked', 'false');
  await groupSwitch.click();
  await expect(groupSwitch).toHaveAttribute('aria-checked', 'true');

  await nav(page, '游戏');
  await expect(list.locator('.game-group-name')).toHaveCount(2);
  await expect(rows).toHaveCount(2);
  await expect(search).toHaveValue('truck');
  assert.equal(await page.evaluate(() => window.qa.audit().gameLists), readsBeforeGroup, 'toggling store grouping must not rescan library');

  // Switch to English: filters, grouping, narrow layout, and actual English right-click menu labels.
  await nav(page, '设置');
  await settings.getByRole('tab', { name: '界面外观' }).click();
  await settings.getByRole('combobox', { name: '语言', exact: true }).click();
  await page.getByRole('option', { name: 'English', exact: true }).click();
  await nav(page, 'Games');
  await expect(rows).toHaveCount(2);
  await expect(list.locator('.game-group-name')).toHaveCount(2);
  await expect(list.getByRole('searchbox', { name: 'Search games', exact: true })).toHaveValue('truck');
  await expect(countBadge).toHaveText('Showing 2 / 9');
  const enPageText = await page.locator('.page-slot:not([hidden])').innerText();
  assert.ok(!/\bundefined\b|\bNaN\b/.test(enPageText), 'English games view must not leak undefined or NaN');
  await page.setViewportSize({ width: 960, height: 700 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), '960px English view must not overflow');
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.evaluate(() => window.qa.setNextGameMenuChoice(null));
  await rows.first().click({ button: 'right' });
  await expect.poll(() => page.evaluate(() => window.qa.audit().gameMenus?.at(-1)?.labels?.open)).toBe('Open game folder');
  const enLabels = await page.evaluate(() => window.qa.audit().gameMenus.at(-1).labels);
  assert.equal(enLabels.details, 'View game details');
  assert.equal(enLabels.copy, 'Copy game directory');
  assert.equal(enLabels.scan, 'Rescan games');
  assert.equal(enLabels.poster, 'Change cover');
  assert.equal(enLabels.restore, 'Uninstall and restore the original game files');
  assert.equal(enLabels.hide, 'Hide game');
  assert.equal(enLabels.cancel, 'Cancel');

  // Turn grouping off in English and switch back to Chinese: filters persist and 0 extra library reads.
  await nav(page, 'Settings');
  await settings.getByRole('tab', { name: 'Library and scanning' }).click();
  await settings.getByRole('switch', { name: 'Group games by platform', exact: true }).click();
  await settings.getByRole('tab', { name: 'Appearance' }).click();
  await settings.getByRole('combobox', { name: 'Language', exact: true }).click();
  await page.getByRole('option', { name: '简体中文', exact: true }).click();
  await nav(page, '游戏');
  await expect(list.locator('.game-group-name')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.qa.audit().gameLists), readsBeforeGroup, 'toggling grouping back off must not rescan library');

  // New scan results must obey active filters and keep search text + input focus intact.
  await clearBtn.click();
  await page.evaluate((games) => {
    window.qa.holdScanCards();
    window.qa.setScanResult('D:\\QA\\new-truck', {
      dir: 'D:\\QA\\new-truck', ok: true, api: 'DirectX 12', dlss: '2.2.16', addon: false, exe: 'newtruck.exe',
    });
    window.qa.setLibraryGames([
      ...games,
      { key: 'new-truck', name: 'New Truck Simulator', dir: 'D:\\QA\\new-truck', launcher: 'GOG', cached: null },
    ]);
  }, buildNineGames());
  await nav(page, '首页');
  await button(page, '扫描游戏库').click();
  await nav(page, '游戏');
  await pick('DLSS 状态', 'DLSS 2.2.16');
  await search.focus();
  await search.fill('truck');
  await expect(rows).toHaveCount(2);
  await expect(search).toBeFocused();
  await page.evaluate(() => window.qa.finishScanCards());
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: 'New Truck Simulator' })).toHaveCount(1);
  await expect(search).toHaveValue('truck');
  await expect(search).toBeFocused();
  // Updating the scanned game to a newer DLSS drops it out without resetting the active filter.
  await page.evaluate(() => {
    window.qa.setScanResult('D:\\QA\\new-truck', {
      dir: 'D:\\QA\\new-truck', ok: true, api: 'DirectX 12', dlss: '3.10.0', addon: false, exe: 'newtruck.exe',
    });
    window.qa.setNextGameMenuChoice('scan');
  });
  await rows.filter({ hasText: 'New Truck Simulator' }).click({ button: 'right' });
  await expect(rows).toHaveCount(2);
  await expect(filters.getByRole('combobox', { name: 'DLSS 状态', exact: true })).toHaveAttribute('data-value', 'version:2.2.16');

  // Restore clean 9-game fixture state for subsequent checks.
  await clearBtn.click();
  await page.evaluate((games) => {
    window.qa.setScanResult('D:\\QA\\new-truck', null);
    window.qa.setLibraryGames(games);
  }, buildNineGames());
  await nav(page, '首页');
  await button(page, '扫描游戏库').click();
  await nav(page, '游戏');
  await expect(rows).toHaveCount(9);
  await filterBtn.click();
}

async function checkContextMenusAndRestoreGuards(page) {
  const list = page.locator('.game-list');
  const rows = list.locator('.game-row');
  const firstRow = rows.first();
  const secondRow = rows.nth(1);
  const selectedBefore = await page.locator('.game-identity h1').innerText();

  // Right-click menu on second row must NOT auto-select it, and copies path cleanly.
  await page.evaluate(() => window.qa.setNextGameMenuChoice('copy'));
  await secondRow.click({ button: 'right' });
  await expect(page.locator('.toast').filter({ hasText: '已复制路径' })).toBeVisible();
  assert.equal(await page.locator('.game-identity h1').innerText(), selectedBefore, 'right-click must not change selection by itself');
  let audit = await page.evaluate(() => window.qa.audit());
  const firstMenu = audit.gameMenus.at(-1);
  assert.equal(firstMenu.busy, false);
  assert.equal(firstMenu.labels.open, '打开游戏目录');
  assert.equal(firstMenu.labels.restore, '卸载并恢复游戏原始状态');
  assert.equal(audit.copiedText, firstMenu.dir);

  // Copy failure shows error toast instead of failing silently.
  await page.evaluate(() => {
    window.qa.setClipboardUnavailable(true);
    window.qa.setNextGameMenuChoice('copy');
  });
  await secondRow.click({ button: 'right' });
  await expect(page.locator('.toast.toast-error').filter({ hasText: 'Clipboard unavailable' })).toBeVisible();
  await page.evaluate(() => window.qa.setClipboardUnavailable(false));

  // Open directory, single-game scan (no full library reload), poster update, and details switch.
  const readsBefore = await page.evaluate(() => window.qa.audit().gameLists);
  await page.evaluate(() => window.qa.setNextGameMenuChoice('open'));
  await secondRow.click({ button: 'right' });
  await expect.poll(() => page.evaluate(() => window.qa.audit().openedDir)).toBe(firstMenu.dir);

  await page.evaluate(() => window.qa.setNextGameMenuChoice('scan'));
  await secondRow.click({ button: 'right' });
  await expect.poll(() => page.evaluate(() => window.qa.audit().scannedDirs?.at(-1))).toBe(firstMenu.dir);
  assert.equal(await page.evaluate(() => window.qa.audit().gameLists), readsBefore, 'single-game rescan must not sweep whole library');

  await page.evaluate(() => window.qa.setNextGameMenuChoice('poster'));
  await secondRow.click({ button: 'right' });
  await expect.poll(() => page.evaluate(() => window.qa.audit().posterDirs?.at(-1))).toBe(firstMenu.dir);

  await page.evaluate(() => window.qa.setNextGameMenuChoice('details'));
  await secondRow.click({ button: 'right' });
  await expect(page.locator('.game-identity h1')).not.toHaveText(selectedBefore);

  // Keyboard Shift+F10 on GameBrowser row opens keyboard menu cleanly.
  const menuCountBeforeKey = await page.evaluate(() => window.qa.audit().gameMenus.length);
  await page.evaluate(() => window.qa.setNextGameMenuChoice(null));
  await firstRow.focus();
  await firstRow.press('Shift+F10');
  await expect.poll(() => page.evaluate(() => window.qa.audit().gameMenus.length)).toBe(menuCountBeforeKey + 1);
  assert.equal(await page.evaluate(() => window.qa.audit().gameMenus.at(-1).position.keyboard), true);

  // Restore via menu requires explicit reviewed preview confirmation; Cancel never restores, Confirm restores.
  await page.evaluate(() => window.qa.setNextGameMenuChoice('restore'));
  await firstRow.click({ button: 'right' });
  const restoreModal = page.getByRole('dialog', { name: '应用前变更预览', exact: true });
  await expect(restoreModal).toBeVisible();
  await button(restoreModal, '取消').click();
  await expect(restoreModal).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.qa.audit().restored || null), null, 'cancelling restore preview must not restore');

  await page.evaluate(() => window.qa.setNextGameMenuChoice('restore'));
  await firstRow.click({ button: 'right' });
  await expect(restoreModal).toBeVisible();
  await button(restoreModal, '确认应用').click();
  await expect(restoreModal).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.qa.audit().restored)).toBe('D:\\QA\\ets');

  // Hide requires explicit modal confirmation; Cancel keeps game, Confirm hides it.
  await page.evaluate(() => window.qa.setNextGameMenuChoice('hide'));
  await secondRow.click({ button: 'right' });
  const hideDialog = page.getByRole('dialog', { name: '隐藏游戏', exact: true });
  await expect(hideDialog).toBeVisible();
  await button(hideDialog, '取消').click();
  await expect(rows).toHaveCount(9);

  await page.evaluate(() => window.qa.setNextGameMenuChoice('hide'));
  await secondRow.click({ button: 'right' });
  await expect(hideDialog).toBeVisible();
  await button(hideDialog, '隐藏').click();
  await expect(rows).toHaveCount(8);
  assert.equal(await page.evaluate(() => window.qa.audit().hiddenDirs?.at(-1)), firstMenu.dir);

  // Keyboard context menu (Shift+F10) on Home favorite GameCard passes keyboard: true.
  await nav(page, '首页');
  const favCard = page.locator('#home-favorites .home-game-card').first();
  await expect(favCard).toBeVisible();
  await page.evaluate(() => window.qa.setNextGameMenuChoice(null));
  await favCard.locator('.card-main').focus();
  await favCard.locator('.card-main').press('Shift+F10');
  await expect.poll(() => page.evaluate(() => window.qa.audit().gameMenus?.at(-1)?.position?.keyboard)).toBe(true);
}

async function checkWarningsSessionLogUpdatesAndLargeLibrary(page) {
  await nav(page, '游戏');
  const setup = page.getByRole('region', { name: '安装与运行环境', exact: true });

  // installIssue blocks installation while keeping Restore available when backup exists.
  await page.evaluate(() => {
    window.qa.setBackupAvailable(true);
    window.qa.setGraphicsEvidence('D:\\QA\\ets', {
      installIssue: '检测到 Mod Organizer 托管整合包，已阻止自动注入；还原原始文件仍可使用。',
      antiCheatWarning: true,
      antiCheatComponents: ['Easy Anti-Cheat'],
    });
  });
  await page.locator('.apply-bar').getByRole('button', { name: '更多操作' }).click();
  await page.locator('.apply-bar').getByRole('button', { name: '重新检测文件', exact: true }).click();
  await expect(setup.getByRole('alert')).toContainText('Mod Organizer');
  await expect(setup.locator('.route-cards button:enabled')).toHaveCount(0);
  await expect(page.locator('.apply-bar .primary')).toBeDisabled();
  await page.locator('.apply-bar').getByRole('button', { name: '更多操作' }).click();
  await expect(page.locator('.apply-bar').getByRole('button', { name: '一键卸载并恢复' })).toBeEnabled();
  await page.keyboard.press('Escape');

  // Busy guard: even if a menu still returns 'restore' during an active operation,
  // no restore IPC call, no extra restore preview dialog, and no restore execution may occur.
  const restoreCallsBeforeBusy = await page.evaluate(() => window.qa.audit().restoreTokens?.length || 0);
  await page.evaluate(() => {
    window.qa.holdEnhancedPreview();
    window.qa.setNextGameMenuChoice('restore');
  });
  await page.locator('.game-list .game-row').filter({ hasText: 'American Truck Simulator' }).click();
  await page.getByRole('radiogroup', { name: '补帧倍率', exact: true }).getByRole('radio', { name: /^(?:x3|3×)/ }).click();
  await page.getByRole('region', { name: '多帧生成配置', exact: true }).getByRole('button', { name: '仅应用补帧设置', exact: true }).click();
  await page.locator('.game-list .game-row').filter({ hasText: 'Euro Truck Simulator' }).click({ button: 'right' });
  await expect.poll(() => page.evaluate(() => window.qa.audit().gameMenus?.at(-1)?.busy)).toBe(true);
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => window.qa.audit().restoreTokens?.length || 0), restoreCallsBeforeBusy,
    'busy guard must reject restore even when a menu returns restore');
  await expect(page.getByRole('dialog', { name: '应用前变更预览', exact: true })).toHaveCount(0);
  await page.evaluate(() => window.qa.releaseEnhancedPreview());
  await page.getByRole('dialog', { name: '准备配套组件', exact: true }).getByRole('button', { name: '取消', exact: true }).click();
  await page.locator('.apply-bar').getByRole('button', { name: '撤销', exact: true }).click();
  await page.locator('.game-list .game-row').filter({ hasText: 'Euro Truck Simulator' }).click();

  // Anti-cheat badge toggles its warning note cleanly without auto-installing.
  const installsBefore = await page.evaluate(() => window.qa.audit().installRequests?.length || 0);
  const acBtn = page.locator('.anti-cheat-badge');
  await expect(acBtn).toBeVisible();
  await expect(acBtn).toHaveAttribute('aria-expanded', 'false');
  await acBtn.click();
  await expect(acBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.game-anti-cheat-note')).toContainText('Easy Anti-Cheat');
  assert.equal(await page.evaluate(() => window.qa.audit().installRequests?.length || 0), installsBefore);

  // Real React SessionLog verification via window.qa.emitJob (Chinese + English):
  // overlayNotForRoute, mfgConfigured, and overlaySkipped, including eager receipt timestamps
  // and visible summary text (not just collapsed <details> fields).
  const missingReason = 'The overlay add-on is missing from this app: dlss5-lab-overlay.addon64.';
  const zhLog = page.getByRole('region', { name: '本次操作日志', exact: true });
  await zhLog.locator('.session-log-toggle').click();
  try {
    await page.evaluate((error) => {
      window.__qaOrigDateNow = Date.now;
      let fakeNow = new Date(2026, 11, 19, 10, 0, 0, 0).getTime();
      Date.now = () => fakeNow;
      window.qa.emitJob({ dir: 'D:\\QA\\ets', code: 'overlayNotForRoute', params: { why: 'multipass', api: 'DirectX 12' } });
      window.qa.emitJob({ dir: 'D:\\QA\\ets', code: 'mfgConfigured', params: { backend: 'renodx-mfgunlock', mode: 'x3', multiplier: 3, hardwareProfile: 'rtx40_desktop' } });
      window.qa.emitJob({ dir: 'D:\\QA\\ets', code: 'overlaySkipped', params: { error } });
      // Advance clock before React flushes batched state updaters (0 ms wall-clock delay).
      fakeNow += 5000;
    }, missingReason);
    const zhRecord = zhLog.locator('.session-log-record').first();
    await expect(zhRecord).toContainText('本次已跳过游戏内面板');
    const zhReason = zhRecord.locator('summary .session-log-message');
    await expect(zhReason).toBeVisible();
    await expect(zhReason).toHaveText(missingReason);
    const zhTimes = await zhLog.locator('.session-log-record .session-log-time').allInnerTexts();
    assert.deepEqual(zhTimes, ['10:00:00', '10:00:00', '10:00:00'], 'all queued job events must keep receipt time');
  } finally {
    await page.evaluate(() => {
      if (window.__qaOrigDateNow) {
        Date.now = window.__qaOrigDateNow;
        delete window.__qaOrigDateNow;
      }
    });
  }
  const zhRecord = zhLog.locator('.session-log-record').first();
  const zhMfgRecord = zhLog.locator('.session-log-record').nth(1);
  await expect(zhMfgRecord).toContainText('已配置多帧生成');
  await zhMfgRecord.locator('summary').click();
  await expect(zhMfgRecord.locator('.session-log-fields')).toContainText('渲染后端');
  await expect(zhMfgRecord.locator('.session-log-fields')).toContainText('补帧倍率');
  await expect(zhMfgRecord.locator('.session-log-fields')).toContainText('硬件档位');
  const zhRouteRecord = zhLog.locator('.session-log-record').nth(2);
  await expect(zhRouteRecord).toContainText('当前渲染路径不支持游戏内面板');
  await zhRouteRecord.locator('summary').click();
  await expect(zhRouteRecord.locator('.session-log-fields')).toContainText('原因');
  await expect(zhRouteRecord.locator('.session-log-fields')).toContainText('多遍渲染路线不支持');
  await expect(zhRouteRecord.locator('.session-log-fields')).toContainText('渲染 API');
  const zhLogText = await zhLog.innerText();
  assert.ok(!zhLogText.includes('overlaySkipped'), 'Chinese session log must not print raw job code');
  assert.ok(!zhLogText.includes('mfgConfigured'), 'Chinese session log must not print raw mfgConfigured code');
  assert.ok(!zhLogText.includes('overlayNotForRoute'), 'Chinese session log must not print raw overlayNotForRoute code');
  assert.ok(!zhLogText.includes('undefined'), 'Chinese session log must not contain undefined');
  assert.doesNotMatch(zhLogText, /DLSS was installed normally|安装成功|已正常安装/i);
  await zhRecord.locator('summary').click();
  await expect(zhRecord.locator('.session-log-fields')).toContainText('错误信息');
  await expect(zhRecord.locator('.session-log-fields')).toContainText(missingReason);
  await button(zhLog, '复制日志').click();
  const copiedJobLog = await page.evaluate(() => window.qa.audit().copiedText);
  assert.ok(copiedJobLog.includes('本次已跳过游戏内面板') && copiedJobLog.includes(missingReason));
  assert.ok(copiedJobLog.includes('已配置多帧生成') && copiedJobLog.includes('多遍渲染路线不支持'));

  // Clear installIssue and verify failed API override save reports error and does not pretend saved.
  await page.evaluate(() => {
    window.qa.setGraphicsEvidence('D:\\QA\\ets', { installIssue: undefined, antiCheatWarning: false, antiCheatComponents: [] });
    window.qa.setApiSaveFailure(true);
  });
  await page.locator('.apply-bar').getByRole('button', { name: '更多操作' }).click();
  await page.locator('.apply-bar').getByRole('button', { name: '重新检测文件', exact: true }).click();
  await expect(setup.getByRole('alert')).toHaveCount(0);
  const apiSelect = setup.getByRole('combobox', { name: '渲染 API', exact: true });
  await apiSelect.click();
  await page.getByRole('option', { name: 'DirectX 11', exact: true }).click();
  await expect(page.locator('.toast.toast-error').filter({ hasText: '无法保存渲染 API 选择' })).toBeVisible();
  await expect(apiSelect).toHaveAttribute('data-value', 'auto');
  await page.evaluate(() => window.qa.setApiSaveFailure(false));

  // History XSS safety, raw text copy without HTML entity escaping, load failure, and empty state.
  await page.evaluate(() => {
    window.qa.setHistoryRows([
      {
        id: 'xss-1',
        name: '<img src=x onerror=alert(1)> & Game',
        dir: 'D:\\QA\\<test>',
        exe: 'bin\\Game.exe',
        route: 'feeder',
        api: 'DirectX 9',
        date: '2026-09-02T19:12:00.000Z',
        replaced: 1,
        added: 5,
        action: 'restore',
      },
    ]);
  });
  await nav(page, '历史');
  await expect(page.locator('.history-entry')).toHaveCount(1);
  assert.equal(await page.locator('.history-page img').count(), 0, 'History must escape HTML in game titles');
  await button(page, '复制全部历史').click();
  const copiedHistory = await page.evaluate(() => window.qa.audit().copiedText);
  assert.match(copiedHistory, /<img src=x onerror=alert\(1\)> & Game/);
  assert.doesNotMatch(copiedHistory, /&lt;/);

  await page.evaluate(() => window.qa.setHistoryFailure(true));
  await nav(page, '首页');
  await nav(page, '历史');
  await expect(page.locator('.history-page [role="alert"]')).toContainText('History unavailable');
  await expect(button(page, '复制全部历史')).toBeDisabled();

  await page.evaluate(() => {
    window.qa.setHistoryFailure(false);
    window.qa.setHistoryRows([]);
  });
  await button(page.locator('.history-page'), '重试').click();
  await expect(page.locator('.history-entry')).toHaveCount(0);
  await expect(button(page, '复制全部历史')).toBeDisabled();

  // Settings: safe graphics toggle, Software Update 4 states (zh + en), English SessionLog, and project links.
  await nav(page, '设置');
  const settings = page.locator('.settings-page');
  await settings.getByRole('tab', { name: '界面外观' }).click();
  const safeSwitch = settings.getByRole('switch', { name: '界面兼容模式', exact: true });
  await expect(safeSwitch).toHaveAttribute('aria-checked', 'false');
  await safeSwitch.click();
  await expect(safeSwitch).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-safe-graphics', 'true');
  await safeSwitch.click();
  await expect(safeSwitch).toHaveAttribute('aria-checked', 'false');

  await settings.getByRole('tab', { name: '软件更新' }).click();
  const checkBtnZh = button(settings, '检查更新');
  const updateStates = [
    { payload: { current: '0.1.8', latest: null, newer: false }, zh: '暂时无法读取发布源，稍后再试。', en: 'The release source is currently unavailable. Try again later.', forbidZh: '当前已是最新版本', forbidEn: 'You have the latest version' },
    { payload: { current: '0.1.8', latest: '0.1.8', newer: false }, zh: '当前已是最新版本 0.1.8', en: 'You have the latest version 0.1.8' },
    { payload: { current: '0.1.8', latest: '0.1.9', newer: true, notes: 'QA release notes' }, zh: '发现新版本 0.1.9（当前 0.1.8）', en: 'New version 0.1.9 available (current: 0.1.8)', closesModal: true },
    { payload: { current: '0.1.8', latest: '0.1.9', newer: true, staged: true, notes: 'QA release notes' }, zh: '更新 0.1.9 已就绪', en: 'Update 0.1.9 is ready', closesModal: true },
  ];
  for (const state of updateStates) {
    await page.evaluate(value => window.qa.setSoftwareRelease(value), state.payload);
    await checkBtnZh.click();
    if (state.closesModal) {
      const dialog = page.getByRole('dialog', { name: '软件更新', exact: true });
      await expect(dialog).toBeVisible();
      await button(dialog, '稍后再说').click();
      await expect(dialog).toHaveCount(0);
    }
    await expect(settings).toContainText(state.zh);
    if (state.forbidZh) assert.ok(!(await settings.innerText()).includes(state.forbidZh), 'failed lookup must not claim up to date in zh');
  }

  // Switch to English and re-verify Software Update states + English overlaySkipped SessionLog.
  await settings.getByRole('tab', { name: '界面外观' }).click();
  await settings.getByRole('combobox', { name: '语言', exact: true }).click();
  await page.getByRole('option', { name: 'English', exact: true }).click();
  await settings.getByRole('tab', { name: 'Software updates' }).click();
  const checkBtnEn = button(settings, 'Check for updates');
  for (const state of updateStates) {
    await page.evaluate(value => window.qa.setSoftwareRelease(value), state.payload);
    await checkBtnEn.click();
    if (state.closesModal) {
      const dialog = page.getByRole('dialog', { name: 'Software updates', exact: true });
      await expect(dialog).toBeVisible();
      await button(dialog, 'Later').click();
      await expect(dialog).toHaveCount(0);
    }
    await expect(settings).toContainText(state.en);
    if (state.forbidEn) assert.ok(!(await settings.innerText()).includes(state.forbidEn), 'failed lookup must not claim up to date in en');
  }

  await nav(page, 'Games');
  const enLog = page.getByRole('region', { name: 'Session activity', exact: true });
  const enRecord = enLog.locator('.session-log-record').first();
  await expect(enRecord).toContainText('Skipped the in-game overlay for this operation');
  const enReason = enRecord.locator('summary .session-log-message');
  await expect(enReason).toBeVisible();
  await expect(enReason).toHaveText(missingReason);
  await expect(enRecord.locator('.session-log-fields')).toContainText('Error message');
  await expect(enRecord.locator('.session-log-fields')).toContainText(missingReason);
  await expect(enLog).toContainText('Configured multi-frame generation');
  await expect(enLog).toContainText('The current rendering path does not support the in-game overlay');
  await expect(enLog).toContainText('Not supported on the multipass route');
  const enFieldsText = (await enLog.locator('.session-log-fields').allInnerTexts()).join('\n');
  assert.ok(enFieldsText.includes('Rendering backend') && enFieldsText.includes('Frame multiplier') && enFieldsText.includes('Hardware profile'), 'English MFG field labels');
  assert.ok(enFieldsText.includes('Reason') && enFieldsText.includes('Rendering API'), 'English overlayNotForRoute field labels');
  const enLogText = await enLog.innerText();
  assert.ok(!enLogText.includes('overlaySkipped'), 'English session log must not print raw job code');
  assert.ok(!enLogText.includes('mfgConfigured'), 'English session log must not print raw mfgConfigured code');
  assert.ok(!enLogText.includes('overlayNotForRoute'), 'English session log must not print raw overlayNotForRoute code');
  assert.ok(!enLogText.includes('undefined'), 'English session log must not contain undefined');
  assert.doesNotMatch(enLogText, /DLSS was installed normally/i);

  // Switch back to Chinese and test project links (success + failure).
  await nav(page, 'Settings');
  await settings.getByRole('tab', { name: 'Appearance' }).click();
  await settings.getByRole('combobox', { name: 'Language', exact: true }).click();
  await page.getByRole('option', { name: '简体中文', exact: true }).click();
  await settings.getByRole('tab', { name: '软件更新' }).click();
  await button(settings, 'GitHub').click();
  await button(settings, '版本发布与更新说明').click();
  assert.deepEqual(await page.evaluate(() => window.qa.audit().projectLinks), ['github', 'releases']);

  await page.evaluate(() => window.qa.setProjectLinkFailure(true));
  await button(settings, '版本发布与更新说明').click();
  await expect(page.locator('.toast.toast-error').filter({ hasText: '无法打开项目链接' })).toBeVisible();
  await page.evaluate(() => window.qa.setProjectLinkFailure(false));

  // Large library search performance & accuracy (1,000 synthetic entries).
  await page.evaluate(() => {
    const many = Array.from({ length: 1000 }, (_, i) => ({
      key: 'large-' + i,
      name: 'Library Game ' + i,
      dir: 'D:\\QA\\Large\\' + i,
      launcher: i % 2 === 0 ? 'Steam' : 'GOG',
      cached: { dir: 'D:\\QA\\Large\\' + i, ok: true, api: 'DirectX 12', dlss: i === 999 ? '310.8.0.0' : null, addon: false, exe: 'game' + i + '.exe' },
    }));
    window.qa.setLibraryGames(many);
  });
  await nav(page, '首页');
  await button(page, '扫描游戏库').click();
  await nav(page, '游戏');
  const list = page.locator('.game-list');
  const rows = list.locator('.game-row');
  const search = list.getByRole('searchbox', { name: '搜索游戏', exact: true });
  await expect(rows).toHaveCount(1000);
  await search.fill('Library Game 999');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Library Game 999');
  await search.fill('');
  await expect(rows).toHaveCount(1000);
}

async function main() {
  const { app, close } = await launchFixture({ env: { NEURALFRAME_QA_PAUSE_LIBRARY: '1', NEURALFRAME_QA_OFFSCREEN: '1' } });
  try {
    await checkNativeMenuInElectron(app);
    console.log('PASS: nativeMenu');

    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.showInactive();
      win.webContents.send('window-visibility', true);
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForFunction(() => !!window.qa);
    await page.evaluate((games) => {
      window.qa.setBundledDlssVersion('310.9.1.0');
      window.qa.setLibraryGames(games);
      window.qa.finishLibrary();
    }, buildNineGames());
    await page.getByRole('navigation').waitFor();

    for (const check of [checkFiltersGroupingAndBilingual, checkContextMenusAndRestoreGuards, checkWarningsSessionLogUpdatesAndLargeLibrary]) {
      await check(page);
      assert.deepEqual(errors, []);
      console.log('PASS:', check.name);
    }
  } finally {
    await close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
