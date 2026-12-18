'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { expect } = require('@playwright/test');
const { launchFixture } = require('../test/fixtures/launch-electron.cjs');

const output = process.env.NEURALFRAME_QA_OUT;
if (output) fs.mkdirSync(output, { recursive: true });

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const navigate = (page, name) => button(page.getByRole('navigation'), name).click();

async function verifyShareAndFullDiagnostics(page) {
  const gameDir = 'D:\\QA\\Game';
  const secretMarker = 'C:\\Users\\Alice\\SecretMarker';

  await navigate(page, '游戏');
  await page.getByRole('tab', { name: '运行诊断', exact: true }).click();
  await page.evaluate(({ dir, marker }) => {
    window.qa.resetDiagnosticsFixture();
    window.qa.emitJob({ dir, code: 'applyDone', data: marker });
  }, { dir: gameDir, marker: secretMarker });

  const exportBtn = button(page.locator('.apply-bar'), '导出诊断报告');
  await expect(exportBtn).toBeVisible();
  await exportBtn.click();

  // 1. Default mode is sanitized share copy, auto-previews share only, supports collapse/expand
  const modal = page.getByRole('dialog', { name: '导出诊断报告', exact: true });
  await expect(modal).toBeVisible();
  const modeGroup = modal.getByRole('radiogroup', { name: '诊断报告导出模式', exact: true });
  const shareRadio = modeGroup.locator('[data-mode="share"]');
  const fullRadio = modeGroup.locator('[data-mode="full"]');
  await expect(shareRadio).toHaveAttribute('aria-checked', 'true');
  await expect(fullRadio).toHaveAttribute('aria-checked', 'false');

  const previewPre = modal.locator('.diagnostics-preview-text');
  await expect(previewPre).toContainText('NeuralFrame diagnostics (summary)');
  await expect(previewPre).toContainText('route: native');
  await expect(previewPre).toContainText('displayAdapters: RTX 4070');
  assert.ok(!(await previewPre.innerText()).includes(gameDir), 'Share preview must omit the game directory');
  assert.equal((await previewPre.innerText()).includes(secretMarker), false);
  assert.equal((await previewPre.innerText()).includes('C:\\Users\\Tester'), false);

  let audit = await page.evaluate(() => window.qa.audit());
  assert.equal(audit.diagnosticsPreviews.length, 1);
  assert.deepEqual(audit.diagnosticsPreviews[0], { dir: gameDir, mode: 'share', activity: '' });

  // Collapse and re-expand preview text
  const toggleBtn = button(modal, '收起内容');
  await expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
  await toggleBtn.click();
  await expect(previewPre).toHaveCount(0);
  const expandBtn = button(modal, '查看内容');
  await expect(expandBtn).toHaveAttribute('aria-expanded', 'false');
  await expandBtn.click();
  await expect(previewPre).toBeVisible();

  if (output) {
    await modal.screenshot({ path: path.join(output, 'diagnostics-export-share.png'), animations: 'disabled' });
  }

  // Native save cancel keeps modal open without error alert; subsequent save succeeds with empty activity + token
  await page.evaluate(() => window.qa.queueDiagnosticsSave({ ok: false, cancelled: true }));
  await button(modal, '保存精简副本…').click();
  await expect(modal).toBeVisible();
  await expect(modal.locator('[role="alert"]')).toHaveCount(0);

  await button(modal, '保存精简副本…').click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator('.toast').filter({ hasText: '精简诊断副本已导出' })).toBeVisible();
  await expect(exportBtn).toBeFocused();

  audit = await page.evaluate(() => window.qa.audit());
  const shareSave = audit.diagnosticsSaves.at(-1);
  assert.equal(shareSave.dir, gameDir);
  assert.equal(shareSave.mode, 'share');
  assert.equal(shareSave.activity, '');
  assert.match(shareSave.shareToken, /^diag-share-\d+$/);

  // 2. Switch to full mode via keyboard: does NOT auto-read logs, supports cancel + failure + retry + collapse
  await exportBtn.click();
  await expect(modal).toBeVisible();
  await expect(previewPre).toContainText('NeuralFrame diagnostics (summary)');
  const previewsBeforeFull = (await page.evaluate(() => window.qa.audit())).diagnosticsPreviews.length;

  await shareRadio.focus();
  await page.keyboard.press('ArrowRight');
  await expect(fullRadio).toBeFocused();
  await expect(fullRadio).toHaveAttribute('aria-checked', 'true');
  await expect(shareRadio).toHaveAttribute('aria-checked', 'false');
  await expect(button(modal, '保存完整报告…')).toBeDisabled();
  await expect(previewPre).toHaveCount(0);

  audit = await page.evaluate(() => window.qa.audit());
  assert.equal(audit.diagnosticsPreviews.length, previewsBeforeFull, 'Switching to full mode must not auto-read logs');

  // Cancel native source confirmation -> calm status, no error alert, Save remains disabled
  await page.evaluate(() => window.qa.queueDiagnosticsPreview({ ok: false, cancelled: true }));
  await button(modal, '确认来源并预览').click();
  await expect(modal.locator('.diagnostics-cancel-note')).toContainText('已取消日志来源确认');
  await expect(modal.locator('[role="alert"]')).toHaveCount(0);
  await expect(button(modal, '保存完整报告…')).toBeDisabled();

  // Preview failure -> alert visible, Save remains disabled
  await page.evaluate(() => window.qa.queueDiagnosticsPreview({ ok: false, message: '无法读取日志文件' }));
  await button(modal, '确认来源并预览').click();
  await expect(modal.locator('[role="alert"]')).toContainText('无法读取日志文件');
  await expect(button(modal, '保存完整报告…')).toBeDisabled();

  // Retry succeeds -> previews full logs with activity, unlocks Save
  await button(modal, '确认来源并预览').click();
  await expect(previewPre).toContainText('NeuralFrame Full Diagnostics');
  await expect(previewPre).toContainText('C:\\Users\\Tester');
  await expect(previewPre).toContainText('ReShade.log');
  await expect(previewPre).toContainText(secretMarker);
  await expect(button(modal, '保存完整报告…')).toBeEnabled();

  audit = await page.evaluate(() => window.qa.audit());
  const fullPreviewCall = audit.diagnosticsPreviews.at(-1);
  assert.equal(fullPreviewCall.dir, gameDir);
  assert.equal(fullPreviewCall.mode, 'full');
  assert.ok(fullPreviewCall.activity.includes(secretMarker), 'Full preview must pass session activity');

  // Collapse and re-expand full preview
  await button(modal, '收起内容').click();
  await expect(previewPre).toHaveCount(0);
  await button(modal, '查看内容').click();
  await expect(previewPre).toContainText('ReShade.log');

  if (output) {
    await modal.screenshot({ path: path.join(output, 'diagnostics-export-full.png'), animations: 'disabled' });
  }

  // Leaving full mode clears raw full logs immediately and fetches a fresh share token
  await fullRadio.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(shareRadio).toBeFocused();
  await expect(shareRadio).toHaveAttribute('aria-checked', 'true');
  await expect(previewPre).toContainText('NeuralFrame diagnostics (summary)');
  assert.equal((await modal.innerText()).includes('ReShade.log'), false, 'Leaving full mode must clear raw log preview');
  await expect.poll(() => page.evaluate(() => (window.qa.audit().diagnosticsDiscards || []).filter(x => x.mode === 'full').length)).toBe(1);
  assert.equal((await modal.innerText()).includes(secretMarker), false);

  // Returning to full mode requires re-confirming; saving full report sends empty activity + fresh full token
  await fullRadio.click();
  await expect(button(modal, '保存完整报告…')).toBeDisabled();
  await expect(previewPre).toHaveCount(0);
  await button(modal, '确认来源并预览').click();
  await expect(previewPre).toContainText('NeuralFrame Full Diagnostics');
  await button(modal, '保存完整报告…').click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator('.toast').filter({ hasText: '完整诊断报告已导出' })).toBeVisible();
  await expect(exportBtn).toBeFocused();

  audit = await page.evaluate(() => window.qa.audit());
  const fullSave = audit.diagnosticsSaves.at(-1);
  assert.equal(fullSave.dir, gameDir);
  assert.equal(fullSave.mode, 'full');
  assert.equal(fullSave.activity, '', 'Full save must bind preview token and never resend raw activity');
  assert.match(fullSave.shareToken, /^diag-full-\d+$/);
}

async function verifyStaleAsyncIsolationAndFocus(page) {
  const dirA = 'D:\\QA\\Game';
  const dirB = 'D:\\QA\\New';

  await navigate(page, '游戏');
  await page.getByRole('tab', { name: '运行诊断', exact: true }).click();
  await page.evaluate(() => window.qa.resetDiagnosticsFixture());

  // 1. Stale in-flight share preview must not overwrite full mode after switching
  await page.evaluate(dir => window.qa.holdDiagnosticsPreview(dir + ':share'), dirA);
  const exportBtn = button(page.locator('.apply-bar'), '导出诊断报告');
  await exportBtn.click();
  const modal = page.getByRole('dialog', { name: '导出诊断报告', exact: true });
  await expect(modal).toBeVisible();
  await modal.locator('[data-mode="full"]').click();
  await expect(button(modal, '保存完整报告…')).toBeDisabled();
  await page.evaluate(dir => window.qa.finishDiagnosticsPreview(dir + ':share'), dirA);
  await expect(modal.locator('[data-mode="full"]')).toHaveAttribute('aria-checked', 'true');
  await expect(button(modal, '保存完整报告…')).toBeDisabled();
  await expect(modal.locator('.diagnostics-preview-text')).toHaveCount(0);

  // Escape closes modal and restores focus to trigger button
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(exportBtn).toBeFocused();

  // 2. Cross-game isolation: held preview for Game A settling after switching to Game B must not bleed into Game B
  await page.evaluate(dir => window.qa.holdDiagnosticsPreview(dir + ':share'), dirA);
  await exportBtn.click();
  await expect(modal).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);

  await page.locator('.game-list').getByRole('button', { name: /Unconfigured game/ }).click();
  await expect(page.locator('.game-identity h1')).toHaveText('Unconfigured game');
  await button(page.locator('.apply-bar'), '导出诊断报告').click();
  await expect(modal).toBeVisible();
  await expect(modal.locator('.diagnostics-preview-text')).toContainText('route: feeder');

  // Now settle Game A's stale request and verify Game B still shows only Game B
  const discarded = await page.evaluate(() => (window.qa.audit().diagnosticsDiscards || []).length);
  await page.evaluate(dir => window.qa.finishDiagnosticsPreview(dir + ':share'), dirA);
  await expect.poll(() => page.evaluate(() => (window.qa.audit().diagnosticsDiscards || []).length)).toBe(discarded+1);
  assert.equal(await page.evaluate(() => window.qa.audit().diagnosticsDiscards.at(-1).dir), dirA);
  await expect(modal.locator('.diagnostics-preview-text')).toContainText('route: feeder');
  assert.equal((await modal.locator('.diagnostics-preview-text').innerText()).includes('route: native'), false);
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);

  // 3. Components tab ActionMenu trigger opens modal and restores focus to the menu trigger on Escape
  await page.getByRole('tab', { name: '组件与版本', exact: true }).click();
  const menuTrigger = page.locator('.apply-bar').getByRole('button', { name: '更多操作', exact: true });
  await menuTrigger.click();
  await page.locator('.action-menu-items').getByRole('button', { name: '导出诊断报告', exact: true }).click();
  await expect(modal).toBeVisible();
  await expect(modal.locator('.diagnostics-preview-text')).toContainText('route: feeder');
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(menuTrigger).toBeFocused();
}

async function verifyLibraryIndexExpiredAndCooldown(page) {
  const lastCompleteAt = '2026-12-17T08:30:00.000Z';
  const cooldownUntil = Date.now() + 20 * 60 * 1000;
  const baseFixture = {
    root: 'QA',
    warnings: [],
    definitions: { optiscaler: { name: 'OptiScaler' } },
    runtimePacks: [],
    packages: [],
    updates: {
      checkedAt: new Date().toISOString(),
      lastCompleteAt,
      indexProblem: 'expired',
      apiNextCheckAt: cooldownUntil,
      nextCheckAt: Date.now() + 5 * 60 * 1000,
      access: { configured: false, available: true },
      errors: [{ provider: 'shyvortex-presr', message: 'GitHub 请求已限流' }],
      candidates: [{
        id: 'stale-opti',
        component: 'optiscaler',
        provider: 'shyvortex-presr',
        repo: 'ShyVortex/OptiScaler-NR-PreSR-MFG',
        tag: 'v0.10.10',
        version: '0.10.10',
        name: 'opti.zip',
        size: 4096,
        sha256: 'a'.repeat(64),
        downloadable: true,
        stale: true,
        compatibility: { kind: 'route', ready: false, assessment: 'route', gameSelectable: true },
      }],
    },
  };

  await page.evaluate(fixture => window.qa.setComponentStatusFixture(fixture), baseFixture);
  await navigate(page, '组件');

  // Verify view="catalog" was requested by Library
  await expect.poll(() => page.evaluate(() =>
    window.qa.audit().libraryViews?.some(item => item.dir === null && item.view === 'catalog') ?? false
  ), {message:'Library must request catalog view'}).toBe(true);

  // Verify index expired + direct cooldown + last success time + stale retention notice
  await expect(page.locator('[data-status-kind="index-expired"]')).toContainText('超过 24 小时有效期');
  await expect(page.locator('[data-status-kind="index-expired"]')).toContainText('不据此判定撤回');
  await expect(page.locator('[data-status-kind="direct-cooldown"]')).toContainText('GitHub 直连冷却中');
  await expect(page.locator('.library-intro [data-last-success]')).toContainText('最后成功同步：');
  await expect(page.locator('.library-intro [data-stale-count="1"]')).toContainText('保留旧记录 1 条');
  await expect(page.locator('[data-component="optiscaler"] .component-source .component-stale')).toHaveText('旧记录');

  if (output) {
    await page.screenshot({ path: path.join(output, 'library-index-expired-cooldown.png'), animations: 'disabled' });
  }

  // First-run no-cache with invalid index must not claim retained cache
  await page.evaluate(fixture => window.qa.setComponentStatusFixture({
    ...fixture,
    updates: {
      checkedAt: new Date().toISOString(),
      indexProblem: 'invalid',
      access: { configured: false, available: true },
      errors: [],
      candidates: [],
    },
  }), baseFixture);
  await page.locator('.component-catalog').getByRole('button', { name: '检查更新', exact: true }).click();
  await expect(page.locator('[data-status-kind="index-invalid"]')).toContainText('尚无缓存列表');
  await expect(page.locator('.library-intro [data-last-success]')).toContainText('尚无记录（首次无缓存）');
}

(async () => {
  for (const scenario of [
    verifyShareAndFullDiagnostics,
    verifyStaleAsyncIsolationAndFocus,
    verifyLibraryIndexExpiredAndCooldown,
  ]) {
    const { app, close } = await launchFixture();
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
      await scenario(page);
      assert.deepEqual(errors, [], scenario.name + ' emitted page errors');
      console.log('PASS:', scenario.name);
    } finally {
      await close();
    }
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
