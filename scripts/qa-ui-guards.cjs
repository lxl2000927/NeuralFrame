'use strict';

const assert = require('node:assert/strict');
const { expect } = require('@playwright/test');
const { launchFixture } = require('../test/fixtures/launch-electron.cjs');

async function withFixture(fn) {
  const { app, close } = await launchFixture();
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', entry => {
      if (entry.type() === 'error') errors.push(entry.text());
    });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
    await fn(page);
    assert.deepEqual(errors, [], 'Unexpected renderer errors: ' + errors.join('; '));
  } finally {
    await close();
  }
}

const nav = (page, name) => page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
const gameTab = (page, name) => page.locator('.game-detail .tabs-capsule').getByRole('tab', { name, exact: true }).click();

async function checkVersionRemovalStaleSelection() {
  await withFixture(async page => {
    await page.evaluate(() => {
      window.qa.resetRemovalFixture();
      window.qa.queueRemovalVersions(
        {
          ok: true,
          versions: [
            { id: 'ver-a', name: 'OptiScaler', version: '0.9', reason: '' },
            { id: 'ver-b', name: 'XeMFG', version: '1.7.2', reason: '' },
          ],
        },
        { ok: false, message: 'SECOND LOAD FAILED' },
        {
          ok: true,
          versions: [
            { id: 'ver-b', name: 'XeMFG', version: '1.7.2', reason: '游戏选择或历史记录正在引用' },
            { id: 'ver-c', name: 'Other', version: '1.0', reason: '' },
          ],
        },
      );
      window.qa.queueRemoveResult(
        { ok: false, message: 'FIRST REMOVE FAILED' },
        { ok: true, removedVersions: 1 },
      );
    });

    await nav(page, '组件');
    await page.getByRole('button', { name: '删除版本', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '删除版本' });
    const submit = dialog.locator('button.danger');
    const checkA = dialog.getByRole('checkbox', { name: 'OptiScaler · 0.9' });
    const checkB = dialog.getByRole('checkbox', { name: 'XeMFG · 1.7.2' });

    await expect(checkA).toBeEnabled();
    await checkA.check();
    await expect(submit).toHaveText('删除所选版本（1）');

    // Hold the reload triggered after delete failure so we inspect the in-flight reload state.
    await page.evaluate(() => window.qa.holdGameRead('removal-load'));
    await submit.click();
    await expect.poll(() => page.evaluate(() => window.qa.audit().removalLoads)).toBe(2);
    await expect(dialog.getByRole('alert').filter({ hasText: 'FIRST REMOVE FAILED' })).toBeVisible();

    // During reload, checkboxes and submit must stay disabled, with 0 checked items.
    await expect(checkA).toBeDisabled();
    await expect(checkB).toBeDisabled();
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveText('删除所选版本（0）');
    assert.equal(await dialog.locator('input[type="checkbox"]:checked, [role="checkbox"][aria-checked="true"]').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.qa.audit().removalAttempts), [['ver-a']]);

    // Finish the reload with an error: both delete and reload errors must be visible, and selection/submit stay disabled.
    await page.evaluate(() => window.qa.finishGameRead('removal-load'));
    const alerts = dialog.getByRole('alert');
    await expect(alerts.filter({ hasText: 'FIRST REMOVE FAILED' })).toBeVisible();
    await expect(alerts.filter({ hasText: 'SECOND LOAD FAILED' })).toBeVisible();
    await expect(checkB).toBeDisabled();
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveText('删除所选版本（0）');
    assert.deepEqual(await page.evaluate(() => window.qa.audit().removalAttempts), [['ver-a']]);

    // Retry reload: B is now protected, C is removable, stale load error clears, submit stays disabled until C is selected.
    await dialog.getByRole('button', { name: '重试', exact: true }).click();
    await expect(dialog).toContainText('Other · 1.0');
    await expect(alerts.filter({ hasText: 'SECOND LOAD FAILED' })).toHaveCount(0);
    await expect(dialog.getByRole('checkbox', { name: 'XeMFG · 1.7.2' })).toBeDisabled();
    const checkC = dialog.getByRole('checkbox', { name: 'Other · 1.0' });
    await expect(checkC).toBeEnabled();
    assert.equal(await dialog.locator('input[type="checkbox"]:checked, [role="checkbox"][aria-checked="true"]').count(), 0);
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveText('删除所选版本（0）');
    assert.deepEqual(await page.evaluate(() => window.qa.audit().removalAttempts), [['ver-a']]);

    // Explicitly select C and submit successfully.
    await checkC.check();
    await expect(submit).toBeEnabled();
    await expect(submit).toHaveText('删除所选版本（1）');
    await submit.click();
    await expect(dialog).toHaveCount(0);
    assert.deepEqual(await page.evaluate(() => window.qa.audit().removalAttempts), [['ver-a'], ['ver-c']]);

    // Case 2: B completely disappears after retry -> cannot submit stale ID.
    await page.evaluate(() => {
      window.qa.resetRemovalFixture();
      window.qa.queueRemovalVersions(
        {
          ok: true,
          versions: [
            { id: 'gone-a', name: 'OptiScaler', version: '0.8', reason: '' },
            { id: 'gone-b', name: 'XeMFG', version: '1.7.1', reason: '' },
          ],
        },
        {
          ok: true,
          versions: [{ id: 'fresh-c', name: 'DLSS SR', version: '310.5', reason: '' }],
        },
      );
      window.qa.queueRemoveResult({ ok: false, message: 'DELETE GONE FAILED' });
    });
    await page.getByRole('button', { name: '删除版本', exact: true }).click();
    await dialog.getByRole('checkbox', { name: 'OptiScaler · 0.8' }).check();
    await dialog.getByRole('checkbox', { name: 'XeMFG · 1.7.1' }).check();
    await submit.click();
    await expect(dialog).toContainText('DLSS SR · 310.5');
    await expect(dialog.getByRole('alert').filter({ hasText: 'DELETE GONE FAILED' })).toBeVisible();
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveText('删除所选版本（0）');
    assert.equal(await dialog.locator('input[type="checkbox"]:checked, [role="checkbox"][aria-checked="true"]').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.qa.audit().removalAttempts), [['gone-a', 'gone-b']]);
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });
  console.log('PASS: versionRemovalStaleSelection');
}

async function checkComponentLockRevalidation() {
  await withFixture(async page => {
    const fileA = { name: 'nvngx_dlss.dll', rel: 'nvngx_dlss.dll', present: true, selectionTarget: true, bitness: 64, version: '3.6.0.0', sha256: '1'.repeat(64) };
    const fileB = { name: 'nvngx_dlssg.dll', rel: 'nvngx_dlssg.dll', present: true, selectionTarget: true, bitness: 64, version: '310.6.0.0', sha256: '2'.repeat(64) };
    await page.evaluate(row => {
      window.qa.resetComponentLockAudit();
      window.qa.setInventoryLock(null);
      window.qa.setInventoryRows([row]);
      window.qa.setComponentSelection('D:\\QA\\Game', { 'dlss-sr': 'qa-sr' });
    }, fileA);

    await nav(page, '游戏');
    await gameTab(page, '组件与版本');
    const lockBtn = page.locator('.version-lock button').first();
    await expect(lockBtn).toBeEnabled();
    await expect(lockBtn).toContainText('锁定当前组合');

    // 1. Unlocked cache -> switch away -> hold next read returning empty inventory -> button disabled during revalidation and stays disabled after empty result.
    await gameTab(page, '画质与补帧');
    await page.evaluate(() => {
      window.qa.holdGameRead('components');
      window.qa.setInventoryRows([]);
    });
    await gameTab(page, '组件与版本');
    await expect(page.locator('[data-revalidating="true"] .version-lock')).toBeVisible();
    await expect(lockBtn).toBeDisabled();
    assert.deepEqual(await page.evaluate(() => window.qa.audit().componentLocks), []);

    await page.evaluate(() => window.qa.finishGameRead('components'));
    await expect(page.locator('[data-revalidating="true"] .version-lock')).toHaveCount(0);
    await expect(lockBtn).toBeDisabled();

    // Match the actual lock inventory, including missing binaries and shared files.
    const config = { name: 'OptiScaler.ini', rel: 'OptiScaler.ini', present: true, category: '配置' };
    const shared = { name: 'ReShade64.dll', rel: 'D:\\QA\\Shared\\ReShade64.dll', scope: 'shared', present: true };
    async function showInventory(rows, locked = false) {
      await gameTab(page, '画质与补帧');
      await page.evaluate(({ rows, locked }) => {
        window.qa.setInventoryLock(locked ? { at: '2026-12-20T00:00:00Z' } : null);
        window.qa.setInventoryRows(rows);
      }, { rows, locked });
      await gameTab(page, '组件与版本');
      await expect(page.locator('.tab-panel-body:not([data-revalidating]) .version-lock')).toBeVisible();
    }
    await showInventory([config]);
    await expect(lockBtn).toBeDisabled();
    await showInventory([config, { ...fileA, present: false }]);
    await expect(lockBtn).toBeDisabled();
    await showInventory([shared]);
    await expect(lockBtn).toBeEnabled();
    await showInventory([config], true);
    await expect(lockBtn).toContainText('解除锁定');
    await expect(lockBtn).toBeEnabled();
    assert.deepEqual(await page.evaluate(() => window.qa.audit().componentLocks), []);

    // 2. Locked cache -> switch away -> hold next read returning different inventory -> unlock button disabled during revalidation, enabled after load, single click sends unlock.
    await gameTab(page, '画质与补帧');
    await page.evaluate(row => {
      window.qa.setInventoryLock({ at: '2026-12-20T00:00:00Z' });
      window.qa.setInventoryRows([row]);
    }, fileA);
    await gameTab(page, '组件与版本');
    await expect(lockBtn).toBeEnabled();
    await expect(lockBtn).toContainText('解除锁定');

    await gameTab(page, '画质与补帧');
    await page.evaluate(row => {
      window.qa.holdGameRead('components');
      window.qa.setInventoryRows([row]);
    }, fileB);
    await gameTab(page, '组件与版本');
    await expect(page.locator('[data-revalidating="true"] .version-lock')).toBeVisible();
    await expect(lockBtn).toBeDisabled();
    assert.deepEqual(await page.evaluate(() => window.qa.audit().componentLocks), []);

    await page.evaluate(() => window.qa.finishGameRead('components'));
    await expect(page.locator('[data-revalidating="true"] .version-lock')).toHaveCount(0);
    await expect(lockBtn).toBeEnabled();
    await expect(lockBtn).toContainText('解除锁定');

    await page.evaluate(() => window.qa.holdGameRead('component-lock'));
    await lockBtn.click();
    await expect(lockBtn).toBeDisabled();
    await page.evaluate(() => window.qa.finishGameRead('component-lock'));
    await expect(lockBtn).toBeEnabled();
    await expect(lockBtn).toContainText('锁定当前组合');
    assert.deepEqual(await page.evaluate(() => window.qa.audit().componentLocks), [
      { dir: 'D:\\QA\\Game', enabled: false },
    ]);

    // 3. Read failure -> retry -> fresh inventory allows locking once with exact dir/direction.
    await gameTab(page, '画质与补帧');
    await page.evaluate(() => window.qa.holdGameRead('components'));
    await gameTab(page, '组件与版本');
    await expect(lockBtn).toBeDisabled();
    await page.evaluate(() => window.qa.finishGameRead('components', 'QA components read failed'));
    await expect(page.locator('.game-tab-content .error')).toContainText('QA components read failed');
    await expect(lockBtn).toHaveCount(0);

    await page.locator('.game-tab-content .error').getByRole('button', { name: '重试', exact: true }).click();
    await expect(lockBtn).toBeEnabled();
    await expect(lockBtn).toContainText('锁定当前组合');
    await lockBtn.click();
    await expect(lockBtn).toContainText('解除锁定');
    assert.deepEqual(await page.evaluate(() => window.qa.audit().componentLocks), [
      { dir: 'D:\\QA\\Game', enabled: false },
      { dir: 'D:\\QA\\Game', enabled: true },
    ]);
  });
  console.log('PASS: componentLockRevalidation');
}

async function checkDownloadSourcesConsistency() {
  const compatibility = { kind: 'pending', ready: false, assessment: 'unsupported' };
  const release = (id, extra = {}) => ({
    id, component: 'mfg-renodx', repo: 'mavismmg/MFGAdaUnlock-RenoDx', tag: id, name: 'plugin.addon64',
    size: 2048, downloadable: true, sha256: 'a'.repeat(64), compatibility, ...extra,
  });
  const snapshot = {
    root: 'QA', warnings: [],
    definitions: { 'mfg-renodx': { name: 'MFG 解锁插件 · RenoDX' }, 'dlss-sr': { name: 'DLSS SR' } },
    runtimePacks: [{
      id: 'paired-sr', name: 'DLSS SR', component: 'dlss-sr', version: '3.7',
      upstreams: [{ name: 'mavismmg/qa' }], downloaded: false, size: 512,
      compatibility: { kind: 'route', ready: false, assessment: 'route' },
    }],
    packages: [{ id: 'cached', component: 'mfg-renodx', version: 'cached', source: 'mavismmg/MFGAdaUnlock-RenoDx', present: true, compatibility }],
    cache: {
      totalBytes: 4096, removableBytes: 2048, partialBytes: 0,
      packages: [{ id: 'cached', component: 'mfg-renodx', version: 'cached', source: 'test', size: 2048, removable: true, selected: false, bundled: false, protectedReason: '', at: '2026-01-01T00:00:00Z', lastUsedAt: null }],
    },
    updates: {
      checkedAt: new Date().toISOString(), versionSource: 'public', indexGeneratedAt: new Date().toISOString(),
      access: { configured: false, available: true }, errors: [],
      candidates: [
        release('mfg-test', { stale: true, cachedPackageId: 'cached', publishedAt: '2026-11-10T12:00:00Z' }),
      ],
    },
  };

  async function triggerLibraryDownload(page) {
    const before = await page.evaluate(() => (window.qa.audit().downloadSequence || []).length);
    const catalog = page.locator('.component-catalog');
    await catalog.getByRole('searchbox', { name: '搜索组件' }).fill('mavismmg');
    const row = catalog.locator('[data-version-id="release:mfg-test"]');
    await row.getByRole('button', { name: '校验缓存', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window.qa.audit().downloadSequence || []).length)).toBe(before + 1);
    return page.evaluate(() => window.qa.audit().downloadOptions);
  }

  async function triggerRuntimePrepare(page) {
    const before = await page.evaluate(() => window.qa.audit().prepared || 0);
    const catalog = page.locator('.component-catalog');
    await catalog.getByRole('searchbox', { name: '搜索组件' }).fill('DLSS SR');
    const row = catalog.locator('[data-version-id="runtime:paired-sr"]');
    await row.getByRole('button', { name: '下载入库', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.qa.audit().prepared || 0)).toBe(before + 1);
    return page.evaluate(() => window.qa.audit().prepareOptions);
  }

  await withFixture(async page => {
    await page.evaluate(s => { window.qa.setComponentStatusFixture(s); }, snapshot);
    await nav(page, '组件');
    const src = page.locator('.source-settings');
    await src.locator('summary').click();
    const mirror = src.locator('input[type="url"]');
    const save = src.getByRole('button', { name: '保存下载设置', exact: true });

    // 1. Add mirror rejected by storage: show error, keep draft & Save enabled, summary stays GitHub 直连, no success toast, downloads use effective config.
    await page.evaluate(() => {
      window.__origSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key === 'neuralframe.downloadSources' || key === 'neuralframe.githubMirror' || key === 'neuralframe.downloadSourcePriority') {
          throw new DOMException('quota exceeded', 'QuotaExceededError');
        }
        return window.__origSetItem.call(this, key, value);
      };
    });
    await mirror.fill('https://new.example/');
    await save.click();
    await expect(src.getByRole('alert')).toBeVisible();
    await expect(save).toBeEnabled();
    await expect(mirror).toHaveValue('https://new.example/');
    await expect(src.locator('summary')).toContainText('GitHub 直连');
    await expect(page.locator('.toast').filter({ hasText: '下载设置已保存' })).toHaveCount(0);
    assert.deepEqual(await triggerLibraryDownload(page), { mirror: '', priority: 'mirror' });
    assert.deepEqual(await triggerRuntimePrepare(page), { mirror: '', priority: 'mirror' });

    // 2. Restore storage and retry save -> succeeds; update priority -> both download endpoints see updated values.
    await page.evaluate(() => {
      if (window.__origSetItem) Storage.prototype.setItem = window.__origSetItem;
    });
    await save.click();
    await expect(src.getByRole('alert')).toHaveCount(0);
    await expect(save).toBeDisabled();
    await expect(src.locator('summary')).toContainText('镜像优先');
    await expect(page.locator('.toast').filter({ hasText: '下载设置已保存' })).toBeVisible();
    assert.deepEqual(await triggerLibraryDownload(page), { mirror: 'https://new.example/', priority: 'mirror' });
    assert.deepEqual(await triggerRuntimePrepare(page), { mirror: 'https://new.example/', priority: 'mirror' });

    await src.getByRole('radio', { name: /GitHub 优先/ }).check();
    await save.click();
    await expect(save).toBeDisabled();
    await expect(src.locator('summary')).toContainText('GitHub 优先');
    assert.deepEqual(await triggerLibraryDownload(page), { mirror: 'https://new.example/', priority: 'official' });
    assert.deepEqual(await triggerRuntimePrepare(page), { mirror: 'https://new.example/', priority: 'official' });

    // 3. Reopen/reload with legacy keys only -> clear fails on storage write -> summary & downloads stay on old mirror, draft kept.
    await page.evaluate(() => {
      localStorage.removeItem('neuralframe.downloadSources');
      localStorage.setItem('neuralframe.githubMirror', 'https://old.example/');
      localStorage.setItem('neuralframe.downloadSourcePriority', 'mirror');
    });
    await page.reload();
    await page.evaluate(s => { window.qa.setComponentStatusFixture(s); }, snapshot);
    await nav(page, '组件');
    await src.locator('summary').click();
    await expect(mirror).toHaveValue('https://old.example/');
    await expect(src.locator('summary')).toContainText('镜像优先');

    await page.evaluate(() => {
      window.__origSetItem = Storage.prototype.setItem;
      window.__origRemoveItem = Storage.prototype.removeItem;
      Storage.prototype.setItem = function(key, value) {
        if (key === 'neuralframe.downloadSources' || key === 'neuralframe.githubMirror') {
          throw new DOMException('storage locked', 'SecurityError');
        }
        return window.__origSetItem.call(this, key, value);
      };
      Storage.prototype.removeItem = function(key) {
        if (key === 'neuralframe.downloadSources' || key === 'neuralframe.githubMirror') {
          throw new DOMException('storage locked', 'SecurityError');
        }
        return window.__origRemoveItem.call(this, key);
      };
    });
    await mirror.fill('');
    await save.click();
    await expect(src.getByRole('alert')).toBeVisible();
    await expect(save).toBeEnabled();
    await expect(mirror).toHaveValue('');
    await expect(src.locator('summary')).toContainText('镜像优先');
    await expect(page.locator('.toast').filter({ hasText: '下载设置已保存' })).toHaveCount(0);
    assert.deepEqual(await triggerLibraryDownload(page), { mirror: 'https://old.example/', priority: 'mirror' });
    assert.deepEqual(await triggerRuntimePrepare(page), { mirror: 'https://old.example/', priority: 'mirror' });

    // 4. Restore setItem (leave legacy removeItem throwing!) -> explicit clear succeeds atomically and survives reload without resurrecting old mirror.
    await page.evaluate(() => {
      if (window.__origSetItem) Storage.prototype.setItem = window.__origSetItem;
    });
    await save.click();
    await expect(src.getByRole('alert')).toHaveCount(0);
    await expect(save).toBeDisabled();
    await expect(src.locator('summary')).toContainText('GitHub 直连');
    assert.deepEqual(await triggerLibraryDownload(page), { mirror: '', priority: 'mirror' });
    assert.deepEqual(await triggerRuntimePrepare(page), { mirror: '', priority: 'mirror' });

    await page.evaluate(() => {
      if (window.__origRemoveItem) Storage.prototype.removeItem = window.__origRemoveItem;
    });
    await page.reload();
    await page.evaluate(s => { window.qa.setComponentStatusFixture(s); }, snapshot);
    await nav(page, '组件');
    await src.locator('summary').click();
    await expect(mirror).toHaveValue('');
    await expect(src.locator('summary')).toContainText('GitHub 直连');
    assert.deepEqual(await triggerLibraryDownload(page), { mirror: '', priority: 'mirror' });
  });
  // Exercise the separate reset path, including a leftover legacy mirror masked by an explicit clear.
  for (const mode of ['legacy', 'denied', 'ok']) {
    await withFixture(async page => {
      await page.evaluate(mode => {
        const key = 'neuralframe.downloadSources';
        const legacy = 'neuralframe.githubMirror';
        const old = 'https://old.example/';
        localStorage.setItem(key, JSON.stringify({ v: 1, mirror: mode === 'legacy' ? '' : old, priority: 'mirror' }));
        localStorage.setItem(legacy, old);
        if (mode === 'ok') return;
        const { setItem, removeItem } = Storage.prototype;
        Storage.prototype.setItem = function(k, value) {
          if (k === key) throw new DOMException('write rejected', 'QuotaExceededError');
          return setItem.call(this, k, value);
        };
        Storage.prototype.removeItem = function(k) {
          if (k === legacy || (k === key && mode === 'denied')) throw new DOMException('remove rejected', 'SecurityError');
          return removeItem.call(this, k);
        };
      }, mode);
      await nav(page, '设置');
      await page.getByRole('tab', { name: '数据与缓存' }).click();
      if (mode === 'denied') {
        const settings = page.locator('.setting-row').filter({ has: page.getByText('重置软件设置', { exact: true }) });
        await settings.getByRole('button', { name: '重置', exact: true }).click();
        const confirm = page.getByRole('dialog', { name: '重置软件设置', exact: true });
        await confirm.getByRole('button', { name: '重置', exact: true }).click();
        await expect(page.locator('.toast-error').filter({ hasText: '下载源设置未重置' })).toBeVisible();
        await expect(page.locator('.toast-ok').filter({ hasText: '设置已重置' })).toHaveCount(0);
        assert.equal(await page.evaluate(() => window.qa.audit().settingsResets), 1);
      }
      await page.getByRole('button', { name: '查看重置选项' }).click();
      const dialog = page.getByRole('dialog', { name: '清理缓存并恢复初始状态' });
      await dialog.getByRole('button', { name: '清理并重置' }).click();
      const close = dialog.getByRole('button', { name: '关闭', exact: true });
      await expect(close).toBeVisible();
      await expect(dialog.getByRole('status')).toContainText('已清理 1 个版本');
      if (mode === 'ok') {
        await expect(dialog.getByRole('status')).toContainText('设置已重置');
        await expect(dialog.getByRole('alert')).toHaveCount(0);
      } else {
        await expect(dialog.getByRole('alert')).toContainText('下载源设置未重置');
        await expect(dialog.getByRole('status')).not.toContainText('设置已重置');
      }
      await close.click();
      const expected = { mirror: mode === 'denied' ? 'https://old.example/' : '', priority: 'mirror' };
      const summary = page.locator('.source-settings summary');
      await nav(page, '组件');
      await expect(summary).toContainText(expected.mirror ? '镜像优先' : 'GitHub 直连');
      await page.reload();
      await page.evaluate(s => window.qa.setComponentStatusFixture(s), snapshot);
      await nav(page, '组件');
      await expect(summary).toContainText(expected.mirror ? '镜像优先' : 'GitHub 直连');
      assert.deepEqual(await triggerLibraryDownload(page), expected);
      assert.deepEqual(await triggerRuntimePrepare(page), expected);
    });
  }
  console.log('PASS: downloadSourcesConsistency');
}

async function checkPreflightStateMachine() {
  await withFixture(async page => {
    const gameA = 'D:\\QA\\Game';
    const gameB = 'D:\\QA\\New';
    await page.evaluate(({ gameA, gameB }) => {
      window.qa.setDiagnosticsStatus(gameA, { preflightId: gameA, combinedStatus: 'verified', combinedBadge: '已验证可用' });
      window.qa.setDiagnosticsStatus(gameB, { preflightId: gameB, combinedStatus: 'incompatible', combinedBadge: '不兼容' });
      window.qa.queuePreflight(gameA, []);
      window.qa.holdGameRead('preflight:installed:' + gameA);
    }, { gameA, gameB });

    await nav(page, '游戏');
    await gameTab(page, '兼容与显存');
    const badge = page.locator('.checks-panel .section-toolbar .module-badge').first();

    // 1. First entry: pending must show neutral checking label, never green pass.
    await expect(badge).toHaveText('正在核对环境…');
    assert.equal(await badge.evaluate(el => el.classList.contains('ok') || el.classList.contains('danger')), false);

    // Release first preflight -> green pass.
    await page.evaluate(id => window.qa.finishGameRead('preflight:installed:' + id), gameA);
    await expect(badge).toHaveText('配置检查通过');
    assert.equal(await badge.evaluate(el => el.classList.contains('ok')), true);

    // 2. Re-enter same game & same preflightId: pending must NOT flash previous green pass, then settle on returned blocker.
    await gameTab(page, '画质与补帧');
    await page.evaluate(id => {
      window.qa.queuePreflight(id, [{ id: 'vc-feeder-x64-missing', feature: 'Feeder', level: 'block', reason: '模拟缺少必须运行库' }]);
      window.qa.holdGameRead('preflight:installed:' + id);
    }, gameA);
    await gameTab(page, '兼容与显存');
    await expect(badge).toHaveText('正在核对环境…');
    assert.equal(await badge.evaluate(el => el.classList.contains('ok')), false);

    await page.evaluate(id => window.qa.finishGameRead('preflight:installed:' + id), gameA);
    await expect(badge).toHaveText('存在前置条件阻断');
    assert.equal(await badge.evaluate(el => el.classList.contains('danger')), true);

    // Rechecking an existing blocker must never pass while the editor retains old data.
    const refresh = page.locator('.checks-panel .section-toolbar').getByRole('button', { name: '重新检查', exact: true });
    for (const gate of ['status', 'details']) {
      await page.evaluate(({ gate, gameA }) => {
        window.qa.holdGameRead(gate);
        window.qa.queuePreflight(gameA, [{ id: 'vc-feeder-x64-missing', feature: 'Feeder', level: 'block', reason: '模拟缺少必须运行库' }]);
        window.qa.holdGameRead('preflight:installed:' + gameA);
      }, { gate, gameA });
      await refresh.click();
      await expect(page.locator('.game-detail-body')).toHaveAttribute('data-refreshing', 'true');
      await expect(badge).toHaveText('存在前置条件阻断');
      await expect(badge).toHaveClass(/\bdanger\b/);
      await page.evaluate(gate => window.qa.finishGameRead(gate), gate);
      await expect(page.locator('.game-detail-body[data-refreshing]')).toHaveCount(0);
      await expect(badge).toHaveText('正在核对环境…');
      await expect(badge).not.toHaveClass(/\bok\b/);
      await page.evaluate(id => window.qa.finishGameRead('preflight:installed:' + id), gameA);
      await expect(badge).toHaveText('存在前置条件阻断');
    }

    // 3. Preflight read failure -> must NOT show green pass; show error/warning + recover on retry.
    await gameTab(page, '画质与补帧');
    await page.evaluate(id => window.qa.holdGameRead('preflight:installed:' + id), gameA);
    await gameTab(page, '兼容与显存');
    await expect(badge).toHaveText('正在核对环境…');
    await page.evaluate(id => window.qa.finishGameRead('preflight:installed:' + id, 'QA environment probe failed'), gameA);
    await expect(badge).not.toHaveText('配置检查通过');
    await expect(badge).toHaveText('未能核对环境');
    assert.equal(await badge.evaluate(el => el.classList.contains('ok')), false);
    assert.equal(await badge.evaluate(el => el.classList.contains('warn')), true);
    await expect(page.locator('.checks-panel')).toContainText('未能读取环境信息');

    await page.evaluate(id => { window.qa.queuePreflight(id, []); }, gameA);
    await page.locator('.checks-panel .section-toolbar').getByRole('button', { name: '重新检查', exact: true }).click();
    await expect(badge).toHaveText('配置检查通过');
    assert.equal(await badge.evaluate(el => el.classList.contains('ok')), true);

    await page.evaluate(id => {
      window.qa.holdGameRead('status');
      window.qa.queuePreflight(id, []);
    }, gameA);
    await refresh.click();
    await expect(page.locator('.game-detail-body')).toHaveAttribute('data-refreshing', 'true');
    await expect(badge).toHaveText('正在核对环境…');
    await expect(badge).not.toHaveClass(/\bok\b/);
    await page.evaluate(() => window.qa.finishGameRead('status'));
    await expect(badge).toHaveText('配置检查通过');

    // 4. Known incompatible game stays danger while preflight is pending (not masked by neutral checking badge).
    await page.evaluate(id => {
      window.qa.queuePreflight(id, []);
      window.qa.holdGameRead('preflight:installed:' + id);
    }, gameB);
    await page.locator('.game-list .game-row').filter({ hasText: 'Unconfigured game' }).click();
    await expect(badge).toHaveText('不兼容');
    assert.equal(await badge.evaluate(el => el.classList.contains('danger')), true);
    await page.evaluate(id => window.qa.finishGameRead('preflight:installed:' + id), gameB);
    await expect(badge).toHaveText('不兼容');
    assert.equal(await badge.evaluate(el => el.classList.contains('danger')), true);

    // 5. Cross-game out-of-order late response: refresh Game B as verified, hold Game A with blocker, switch back to Game B, release Game A late -> Game B stays green.
    await page.evaluate(({ gameA, gameB }) => {
      window.qa.setDiagnosticsStatus(gameB, { preflightId: gameB, combinedStatus: 'verified', combinedBadge: '已验证可用' });
      window.qa.queuePreflight(gameB, [], []);
    }, { gameA, gameB });
    await page.locator('.checks-panel .section-toolbar').getByRole('button', { name: '重新检查', exact: true }).click();
    await expect(badge).toHaveText('配置检查通过');
    await page.evaluate(id => {
      window.qa.queuePreflight(id, [{ id: 'dlssg-hags-disabled', feature: 'HAGS', level: 'block', reason: '迟到的 A 游戏阻断' }]);
      window.qa.holdGameRead('preflight:installed:' + id);
    }, gameA);
    await page.locator('.game-list .game-row').filter({ hasText: 'Workflow test' }).click();
    await expect(badge).toHaveText('正在核对环境…');
    await page.locator('.game-list .game-row').filter({ hasText: 'Unconfigured game' }).click();
    await expect(badge).toHaveText('配置检查通过');
    await page.evaluate(id => window.qa.finishGameRead('preflight:installed:' + id), gameA);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(badge).toHaveText('配置检查通过');
    await expect(page.locator('.checks-panel')).not.toContainText('迟到的 A 游戏阻断');
  });
  console.log('PASS: preflightStateMachine');
}

async function run() {
  const only = process.env.QA_UI_GUARD_CASE;
  const cases = [
    ['versionRemoval', checkVersionRemovalStaleSelection],
    ['componentLock', checkComponentLockRevalidation],
    ['downloadSources', checkDownloadSourcesConsistency],
    ['preflight', checkPreflightStateMachine],
  ];
  for (const [name, fn] of cases) {
    if (only && only !== name) continue;
    await fn();
  }
  console.log('UI guards passed: version removal, component lock, download sources, preflight state machine.');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
