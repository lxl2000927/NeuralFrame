'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { expect } = require('@playwright/test');
const { launchFixture } = require('../test/fixtures/launch-electron.cjs');
const { HARDWARE_PROFILES, MODEL_DATABASE, RUNTIME_STACKS } = require('../src/core/neural-models');

async function checkSceneFeed(nvidia, localOnly = false) {
  const { app, close } = await launchFixture();
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => errors.push(error.message));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
    await page.setViewportSize({ width: 960, height: 800 });
    await page.evaluate(async ({ catalog, apiLabel, localOnly }) => {
      window.qa.setGraphicsEvidence('D:\\QA\\Game', {
        api: 'dxgi', apiLabel, bitness: 64,
        hasNativeDlss: false, hasNativeFg: false, hasNativeDlssFg: false, hasGameStreamlineFg: false,
        hasXeMfgDx12Upscaler: false, hasXeMfgDlssSrDx12: false, hasXeMfgDlssFgDx12: false,
      });
      window.qa.setGraphicsCatalog(catalog);
      window.qa.setEngineCatalog(true);
      await window.lab.componentPrepare();
      const library = await window.lab.libraryComponents();
      const full = library.packages.find(p => p.id === 'qa-engine-mfg-180');
      const single = {
        ...full, id: 'qa-engine-mfg-single', source: 'local-DLL',
        engine: { ...full.engine, capabilities: { ...full.engine.capabilities, sceneFeedStreamline: false } },
      };
      const packages = library.packages.filter(p => !localOnly || p.id !== full.id);
      window.qa.setComponentStatusFixture({ ...library, packages: [...packages, single] });
    }, {
      localOnly,
      apiLabel: nvidia ? 'DirectX 11' : 'DirectX 12',
      catalog: {
        profiles: HARDWARE_PROFILES, models: MODEL_DATABASE, stacks: RUNTIME_STACKS,
        neuralMode: 'latest_compatible', os: 'Windows_NT 10.0.26100 (x64)',
        gpu: { name: nvidia ? 'NVIDIA GeForce RTX 4070' : 'AMD Radeon RX 7800 XT',
          nvidiaPresent: nvidia, architecture: { sm: nvidia ? 'sm_89' : null } },
      },
    });
    const nav = page.getByRole('navigation');
    const combo = name => page.getByRole('combobox', { name, exact: true });
    await nav.getByRole('button', { name: '游戏', exact: true }).click();
    const routes = page.getByRole('radiogroup', { name: '实现方案', exact: true });
    const scene = routes.locator('[data-route="mfg-scene-feed"]');
    await expect(scene).toBeVisible();
    await expect(scene).toBeEnabled();
    await expect(routes).not.toHaveAttribute('data-value', 'mfg-scene-feed');
    await scene.click();
    const panel = page.locator('.frame-generation-panel');
    const preview = panel.getByRole('button', { name: '预览帧生成设置', exact: true });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(nvidia ? 'RTXMFG-Streamline' : 'RTXMFG-XeSS');
    await expect(preview).toBeDisabled();
    const engine = combo('MFG 场景输入引擎版本');
    await engine.click();
    await expect(page.getByRole('option', { name: /1\.7\./ })).toHaveCount(0);
    const single = page.getByRole('option', { name: /^1\.8\.0 · 已验证 · local-DLL$/ });
    const full = page.getByRole('option', { name: /^1\.8\.0 · 已验证 · upstream\/original$/ });
    await expect(single).toHaveCount(nvidia ? 0 : 1);
    await expect(full).toHaveCount(localOnly ? 0 : 1);
    if (nvidia && localOnly) {
      await page.keyboard.press('Escape');
      await expect(panel).toContainText('缺少 RTXMFG-Streamline 配套文件');
      await expect(panel).toContainText('完整的 MFG Unlocker 官方发布包');
      await expect(preview).toBeDisabled();
      assert.deepEqual(errors, []);
      console.log('PASS RTX scene feed rejects the single-DLL package');
      return;
    }
    const packageId = localOnly ? 'qa-engine-mfg-single' : 'qa-engine-mfg-180';
    await (localOnly ? single : full).click();
    await expect(engine).toHaveAttribute('data-value', packageId);
    await expect(combo('Intel XeSS 帧生成与 XeLL')).toHaveCount(nvidia ? 0 : 1);
    await combo('初始固定倍率（可选）').click();
    await page.getByRole('option', { name: '3×', exact: true }).click();
    await expect(preview).toBeEnabled();
    await expect.poll(() => panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.NEURALFRAME_QA_OUT) {
      await panel.screenshot({ path: path.join(process.env.NEURALFRAME_QA_OUT, nvidia ? 'scene-rtx.png' : 'scene-amd.png'), animations: 'disabled' });
    }
    await preview.click();
    await expect(page.getByRole('heading', { name: '应用前变更预览' })).toBeVisible();
    const { patch, token } = await page.evaluate(() => window.qa.audit().requests.at(-1));
    assert.equal(token, null);
    assert.equal(patch.route, 'mfg-scene-feed');
    assert.equal(patch.exePath, 'D:\\QA\\Game\\game.exe');
    assert.deepEqual(patch.graphics, { mfgPackageId: packageId, multiplier: 3 });
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(engine).toHaveAttribute('data-value', packageId);
    if (nvidia) {
      await nav.getByRole('button', { name: '设置', exact: true }).click();
      await combo('语言').click();
      await page.getByRole('option', { name: 'English', exact: true }).click();
      await nav.getByRole('button', { name: 'Games', exact: true }).click();
      await expect(panel).toContainText('Backspace');
      await expect(panel).not.toContainText(/[\u3400-\u9fff]/);
      await expect(page.locator('.engine-version').first()).not.toContainText(/[\u3400-\u9fff]/);
    }
    assert.deepEqual(errors, []);
    console.log('PASS', nvidia ? 'RTX DX11' : 'Radeon DX12', 'scene feed selection and preview');
  } finally { await close(); }
}

(async () => {
  await checkSceneFeed(true);
  await checkSceneFeed(false, true);
  await checkSceneFeed(true, true);
})().catch(error => { console.error(error); process.exitCode = 1; });
