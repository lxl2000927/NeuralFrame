import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClassicFieldResetPatch,
  canRestoreFrameMultiplier,
  describeEncoreFieldChange,
  describeHdrPolicyChange,
  describeNeuralModeChange,
  describeResourcePresetChange,
  describeRuntimeStackChange,
  shouldShowMfgTargetProgram,
  shouldShowNeuralInstallStatus,
  shouldShowNeuralTargetArchitecture,
} from '../ui/src/features/graphicsPanelHelpers.ts';

const gameExe = 'D:\\Games\\StellarBlade\\SB-Win64-Shipping.exe';
const otherExe = 'D:\\Games\\StellarBlade\\Launcher.exe';

test('shouldShowNeuralTargetArchitecture deduplicates only when top setup displays identical EXE, bitness, and API', () => {
  const status = { exePath: gameExe, bitness: 64, graphicsApi: 'DirectX 12' };
  const details = {
    exePath: gameExe,
    exes: [{ path: gameExe, bitness: 64, apiLabel: 'DirectX 12' }],
  };
  assert.equal(shouldShowNeuralTargetArchitecture({ exePath: gameExe, status, details }), false);
  assert.equal(shouldShowNeuralTargetArchitecture({exePath: gameExe, status,
    details:{...details,exes:[{...details.exes[0],apiOverride:'d3d11'}]}}),true);

  // Case-insensitive path match still deduplicates when identical target.
  assert.equal(
    shouldShowNeuralTargetArchitecture({
      exePath: gameExe.toLowerCase(),
      status,
      details,
    }),
    false,
  );

  // Missing details -> keep row.
  assert.equal(shouldShowNeuralTargetArchitecture({ exePath: gameExe, status, details: undefined }), true);

  // Different selected EXE -> keep row.
  assert.equal(shouldShowNeuralTargetArchitecture({ exePath: otherExe, status, details }), true);

  // API mismatch (e.g. pending API override) -> keep row so discrepancy is visible.
  assert.equal(
    shouldShowNeuralTargetArchitecture({
      exePath: gameExe,
      status: { ...status, graphicsApi: 'DirectX 11' },
      details,
    }),
    true,
  );

  // Bitness mismatch -> keep row.
  assert.equal(
    shouldShowNeuralTargetArchitecture({
      exePath: gameExe,
      status: { ...status, bitness: 32 },
      details,
    }),
    true,
  );
});

test('shouldShowNeuralInstallStatus only hides when header badge unambiguously states the same install state', () => {
  assert.equal(shouldShowNeuralInstallStatus({ nrInstalled: true, overallBadge: '已安装' }), false);
  assert.equal(shouldShowNeuralInstallStatus({ nrInstalled: true, overallBadge: '已验证可用' }), false);
  assert.equal(shouldShowNeuralInstallStatus({ nrInstalled: false, overallBadge: '未安装' }), false);
  assert.equal(shouldShowNeuralInstallStatus({ nrInstalled: false, overallBadge: '尚未部署' }), false);
  assert.equal(shouldShowNeuralInstallStatus({nrInstalled:true,overallBadge:'未确认是否已安装'}),true);

  // Ambiguous badges must keep the explicit install status row.
  assert.equal(shouldShowNeuralInstallStatus({ nrInstalled: false, overallBadge: '尚未测试' }), true);
  assert.equal(shouldShowNeuralInstallStatus({ nrInstalled: true, overallBadge: '实验性支持' }), true);
  assert.equal(shouldShowNeuralInstallStatus({ nrInstalled: false, overallBadge: '不兼容' }), true);
  assert.equal(shouldShowNeuralInstallStatus({ nrInstalled: undefined, overallBadge: '已安装' }), true);
  assert.equal(shouldShowNeuralInstallStatus({ nrInstalled: true, overallBadge: '' }), true);
});

test('shouldShowMfgTargetProgram preserves target info when needed and omits duplicate for matched protected game', () => {
  assert.equal(
    shouldShowMfgTargetProgram({
      protectedGame: true,
      gameDir: 'D:\\Games\\WuWa',
      exePath: gameExe,
      status: { exePath: gameExe },
      details: { exePath: gameExe },
    }),
    false,
  );
  // Different target EXE keeps explicit row.
  assert.equal(
    shouldShowMfgTargetProgram({
      protectedGame: true,
      gameDir: 'D:\\Games\\WuWa',
      exePath: otherExe,
      status: { exePath: gameExe },
      details: { exePath: gameExe },
    }),
    true,
  );
  // Missing gameDir (standalone/demo) keeps explicit row.
  assert.equal(
    shouldShowMfgTargetProgram({ protectedGame: false, gameDir: '', exePath: gameExe }),
    true,
  );
});

test('classic field diff helpers report exact saved vs draft states without fabricating unknown baselines', () => {
  const base = {
    neuralMode: 'off',
    neuralModelId: '310.8.SF-v2',
    mfgMode: 'off',
    hdrCompatibility: false,
    runtimeStack: 'baseline-310.9.1',
    resourcePreset: 'auto',
  };

  // Neural mode: on/off transition detected; legacy vs latest_compatible does not trigger false diff.
  const nrOn = describeNeuralModeChange({
    base,
    draft: { neuralMode: 'latest_compatible' },
    targetInspected: true,
    savedRawMode: 'off',
  });
  assert.deepEqual(nrOn, { before: '关闭', after: '启用' });

  // Uninspected target leaves `before` undefined (never fabricates "已保存").
  const nrUninspected = describeNeuralModeChange({
    base,
    draft: { neuralMode: 'latest_compatible' },
    targetInspected: false,
    savedRawMode: 'off',
  });
  assert.deepEqual(nrUninspected, { before: undefined, after: '启用' });

  assert.equal(
    describeNeuralModeChange({
      base: { neuralMode: 'legacy' },
      draft: { neuralMode: 'latest_compatible' },
      targetInspected: true,
      savedRawMode: 'legacy',
    }),
    null,
  );

  // Resource preset diff.
  assert.deepEqual(
    describeResourcePresetChange({
      base,
      draft: { resourcePreset: 'full' },
      targetInspected: true,
      savedResourcePreset: 'auto',
    }),
    { before: '自动', after: '原生满血' },
  );
  assert.deepEqual(
    describeResourcePresetChange({
      base,
      draft: { resourcePreset: 'saving' },
      targetInspected: true,
      savedResourcePreset: null,
    }),
    { before: undefined, after: '省显存模式' },
  );

  // HDR policy diff.
  assert.deepEqual(
    describeHdrPolicyChange({
      base,
      draft: { hdrCompatibility: true },
      targetInspected: true,
      mfgInstalled: true,
    }),
    { before: '原生输入', after: 'HDR UI 保护' },
  );
  assert.deepEqual(
    describeHdrPolicyChange({
      base,
      draft: { hdrCompatibility: true },
      targetInspected: true,
      mfgInstalled: false,
    }),
    { before: undefined, after: 'HDR UI 保护' },
  );

  // Runtime stack diff.
  assert.deepEqual(
    describeRuntimeStackChange({
      base,
      draft: { runtimeStack: 'oct2026-310.9.16' },
      targetInspected: true,
      configuredStackId: 'baseline-310.9.1',
    }),
    { before: '基准组合 (310.9.1)', after: '更新组合 (310.9.16)' },
  );
  assert.deepEqual(
    describeRuntimeStackChange({
      base,
      draft: { runtimeStack: 'oct2026-310.9.16' },
      targetInspected: true,
      configuredStackId: null,
    }),
    { before: undefined, after: '更新组合 (310.9.16)' },
  );
});

test('buildClassicFieldResetPatch touches strictly one field and respects hardware/restriction guards', () => {
  const base = {
    neuralMode: 'latest_compatible',
    neuralModelId: '310.8.SF-v2',
    mfgMode: 'x3',
    hdrCompatibility: false,
    runtimeStack: 'baseline-310.9.1',
    resourcePreset: 'auto',
  };
  const draft = {
    neuralMode: 'off',
    neuralModelId: '310.8.0-RTX40',
    mfgMode: 'x4',
    hdrCompatibility: true,
    runtimeStack: 'oct2026-310.9.16',
    resourcePreset: 'full',
  };
  const modeForModel = (id) => (id === '310.8.0-RTX40' ? 'legacy' : 'latest_compatible');

  // Restoring neuralMode aligns with current draft model without touching neuralModelId or mfgMode.
  assert.deepEqual(
    buildClassicFieldResetPatch('neuralMode', base, draft, { neuralModeForModel: modeForModel }),
    { neuralMode: 'legacy' },
  );

  // Restricted hardware never allows restoring into an enabled state.
  assert.equal(
    buildClassicFieldResetPatch('neuralMode', base, draft, { neuralUnavailable: true }),
    null,
  );
  assert.equal(
    buildClassicFieldResetPatch('mfgMode', base, draft, { mfgAvailable: false }),
    null,
  );
  // Restoring into 'off' IS allowed even when hardware is unavailable.
  assert.deepEqual(
    buildClassicFieldResetPatch('mfgMode', { ...base, mfgMode: 'off' }, draft, { mfgAvailable: false }),
    { mfgMode: 'off' },
  );

  // Restoring neuralModelId respects disabledModels and preserves on/off state.
  assert.equal(
    buildClassicFieldResetPatch('neuralModelId', base, draft, { disabledModels: ['310.8.SF-v2'] }),
    null,
  );
  assert.deepEqual(
    buildClassicFieldResetPatch('neuralModelId', base, { ...draft, neuralMode: 'legacy' }, { neuralModeForModel: modeForModel }),
    { neuralModelId: '310.8.SF-v2', neuralMode: 'latest_compatible' },
  );
  assert.deepEqual(
    buildClassicFieldResetPatch('neuralModelId', base, draft, { neuralModeForModel: modeForModel }),
    { neuralModelId: '310.8.SF-v2' },
  );

  // Restoring other fields touches strictly that single field.
  assert.deepEqual(buildClassicFieldResetPatch('resourcePreset', base, draft), { resourcePreset: 'auto' });
  assert.deepEqual(buildClassicFieldResetPatch('hdrCompatibility', base, draft), { hdrCompatibility: false });
  assert.deepEqual(buildClassicFieldResetPatch('runtimeStack', base, draft), { runtimeStack: 'baseline-310.9.1' });
});

test('canRestoreFrameMultiplier and describeEncoreFieldChange guard unknown baselines', () => {
  // Without callback: fixed installed multiplier can restore directly; dynamic/off/uninstalled cannot fabricate.
  assert.equal(
    canRestoreFrameMultiplier({
      draftMultiplier: 3,
      installed: { enabled: true, dynamic: false, multiplier: 5 },
      hasResetCallback: false,
    }),
    'fixed',
  );
  assert.equal(
    canRestoreFrameMultiplier({
      draftMultiplier: 3,
      installed: { enabled: true, dynamic: true, multiplier: 5 },
      hasResetCallback: false,
    }),
    null,
  );
  assert.equal(
    canRestoreFrameMultiplier({
      draftMultiplier: 3,
      installed: undefined,
      hasResetCallback: false,
    }),
    null,
  );
  // With parent callback, all states restore cleanly.
  assert.equal(
    canRestoreFrameMultiplier({
      draftMultiplier: 3,
      installed: { enabled: false, dynamic: true, multiplier: 5 },
      hasResetCallback: true,
    }),
    'callback',
  );
  assert.equal(
    canRestoreFrameMultiplier({ draftMultiplier: undefined, hasResetCallback: true }),
    null,
  );

  // Encore single-field diff: missing baseline field returns null; NaN returns null; same formatted label returns null.
  const encoreVal = {
    mfgMode: 'x3',
    neuralMode: 'latest_compatible',
    neuralModelId: '310.9.16',
    upscaling: 'dlss',
    motion: 'encore',
    nrResolution: 'quality',
    nrScale: 80,
    nrPasses: 2,
  };
  assert.equal(
    describeEncoreFieldChange({
      field: 'motion',
      value: encoreVal,
      baseline: { mfgMode: 'off', neuralModelId: '310.8.SF-v2', nrScale: 75 },
      format: String,
    }),
    null,
  );
  assert.deepEqual(
    describeEncoreFieldChange({
      field: 'motion',
      value: encoreVal,
      baseline: { motion: 'game' },
      saved: { ...encoreVal, motion: 'game' },
      format: (v) => (v === 'game' ? '游戏运动矢量' : 'RTX Encore'),
    }),
    { before: '游戏运动矢量', after: 'RTX Encore' },
  );
  assert.equal(
    describeEncoreFieldChange({
      field: 'neuralMode',
      value: { ...encoreVal, neuralMode: 'latest_compatible' },
      baseline: { neuralMode: 'legacy' },
      format: (v) => (v === 'off' ? '关闭' : '启用'),
    }),
    null,
  );
  assert.equal(
    describeEncoreFieldChange({
      field: 'nrScale',
      value: { ...encoreVal, nrScale: Number.NaN },
      baseline: { nrScale: 75 },
      format: (v) => `${v}%`,
    }),
    null,
  );
});
