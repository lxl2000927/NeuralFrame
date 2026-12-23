import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeStandaloneNeuralProfile,
  computeStandaloneReadback,
  describeStandaloneMfgLimit,
  formatStandaloneValue,
} from '../ui/src/features/standaloneProfile.ts';
import {
  buildClassicApplyConfig,
  emptyEditorDraft,
  postClassicApplyState,
  splitMfgAdvanced,
} from '../ui/src/features/gameDrafts.ts';
import { newestRuntime, runtimeReadings } from '../ui/src/features/runtimeReadings.ts';

const baseProfile = {
  dlss5HookStage: 2,
  dlss5ResolutionScale: 75,
  dlss5ResolutionScaleAuto: false,
  dlss5PassCount: 1,
  dlss5UpsampleFilter: 3,
  dlss5CharacterMask: false,
  dlss5UiCorrection: 1,
  dlss5OverallIntensity: 1,
  dlss5Model: 0,
  dlss5StructureIntensity: 1,
  dlss5ToneIntensity: 1,
  dlss5CharacterIntensity: -1,
};

function makeStatus(patch = {}) {
  return {
    ok: true,
    exePath: 'D:\\QA\\Wuthering Waves\\game.exe',
    launcherProtected: true,
    resourcePreset: 'auto',
    resourceTier: 'saving',
    autoResourceTier: 'saving',
    hardware: { gpu: { name: 'RTX 4070 Laptop GPU', nvidiaPresent: true, architecture: { sm: '89', family: 'Ada' } } },
    nativeRuntimeStack: { indexAvailable: true, fg: { rel: 'nvngx_dlssg.dll', version: '310.6.0.0' } },
    standaloneProfile: {
      defaults: { ...baseProfile },
      target: { ...baseProfile, dlss5ResolutionScale: 65, dlss5CharacterMask: true },
      saved: { ...baseProfile, dlss5ResolutionScale: 65, dlss5CharacterMask: true, dlss5: true },
      adapterVersion: 2,
    },
    neural: { mode: 'latest_compatible', currentModel: { id: '310.8.SF-v2', name: '310.8.SF-v2' } },
    mfg: {
      currentConfig: { mode: 'x2', installed: true },
      advanced: { model: 1, structure: 0.7, tone: 0.8, character: 0.5, characterMask: true, diagnosticLogging: false },
    },
    ...patch,
  };
}

test('computeStandaloneNeuralProfile tracks saved vs pending diffs including model, strategy, and 3 strengths without false positives', () => {
  const status = makeStatus();
  const base = {
    neuralMode: 'latest_compatible',
    neuralModelId: '310.8.SF-v2',
    mfgMode: 'x2',
    resourcePreset: 'auto',
    runtimeStack: 'baseline-310.9.1',
    hdrCompatibility: false,
  };

  // Unedited state has zero diffs (even with custom resolution 65% and custom strengths).
  const clean = computeStandaloneNeuralProfile({ status, base, draft: base });
  assert.equal(clean.changedCount, 0);
  assert.equal(clean.rows.find((r) => r.key === 'dlss5Model')?.saved, 1);
  assert.equal(clean.rows.find((r) => r.key === 'dlss5StructureIntensity')?.saved, 0.7);
  assert.equal(clean.rows.find((r) => r.key === 'neuralModelId')?.saved, '310.8.SF-v2');
  assert.equal(formatStandaloneValue('dlss5Model', 1), 'Model B');

  // Editing model, resource preset, model strategy, and 3 strengths surfaces exact diffs.
  const edited = computeStandaloneNeuralProfile({
    status,
    base,
    draft: { ...base, neuralModelId: '310.9.16', resourcePreset: 'full' },
    advancedDraft: { model: 2, structure: 1.25, tone: 1.4, character: -0.5 },
  });
  const changedKeys = edited.changedRows.map((r) => r.key).sort();
  assert.deepEqual(changedKeys, [
    'dlss5CharacterIntensity',
    'dlss5Model',
    'dlss5ResolutionScale',
    'dlss5StructureIntensity',
    'dlss5ToneIntensity',
    'neuralModelId',
  ]);
  assert.equal(edited.rows.find((r) => r.key === 'dlss5ResolutionScale')?.pending, 100);

  // Reset pending reverts target to defaults.
  const reset = computeStandaloneNeuralProfile({ status, base, draft: base, resetPending: true });
  assert.equal(reset.targetSettings.dlss5Model, 0);
  assert.equal(reset.targetSettings.dlss5StructureIntensity, 1);
  assert.equal(reset.targetSettings.dlss5ResolutionScale, 75);
  assert.ok(reset.changedRows.some((r) => r.key === 'dlss5Model'));
});

test('computeStandaloneReadback suppresses drift during pending apply and ignores internal unshown keys', () => {
  const status = makeStatus();
  const base = {
    neuralMode: 'latest_compatible',
    neuralModelId: '310.8.SF-v2',
    mfgMode: 'x2',
    resourcePreset: 'auto',
    runtimeStack: 'baseline-310.9.1',
    hdrCompatibility: false,
  };
  const profile = computeStandaloneNeuralProfile({ status, base, draft: base });
  const liveSettings = { ...profile.targetSettings, dlss5Boost: true, dlss5DebugView: 2 };

  // Internal keys (dlss5Boost/dlss5DebugView) must not trigger false drift.
  const matching = computeStandaloneReadback(profile, {
    at: 1000,
    enabled: true,
    pending: false,
    settings: liveSettings,
    evaluations: 10,
    failures: 0,
    actual: null,
    stack: { fg: '310.9.16.0', streamline: '2.14.16.0', ota: true },
  });
  assert.equal(matching.fresh, true);
  assert.equal(matching.hasDrift, false);

  // Pending apply suppresses drift warning even when readback differs.
  const pending = computeStandaloneReadback(profile, {
    at: 1000,
    enabled: true,
    pending: true,
    settings: { ...liveSettings, dlss5ResolutionScale: 100 },
    evaluations: 10,
    failures: 0,
    actual: null,
    stack: { fg: '310.9.16.0', streamline: '2.14.16.0', ota: true },
  });
  assert.equal(pending.pendingApply, true);
  assert.equal(pending.hasDrift, false);

  // Real mismatch when not pending reports exact drift row.
  const drifted = computeStandaloneReadback(profile, {
    at: 1000,
    enabled: true,
    pending: false,
    settings: { ...liveSettings, dlss5StructureIntensity: 1.5 },
    evaluations: 10,
    failures: 0,
    actual: null,
    stack: { fg: '310.9.16.0', streamline: '2.14.16.0', ota: true },
  });
  assert.deepEqual(drifted.driftRows.map((r) => r.key), ['dlss5StructureIntensity']);

  // Missing/expired standalone sample yields blank readback and zero drift.
  const offline = computeStandaloneReadback(profile, undefined);
  assert.equal(offline.fresh, false);
  assert.equal(offline.hasDrift, false);
  assert.ok(offline.rows.every((r) => r.readback === undefined));
});

test('describeStandaloneMfgLimit prioritizes live runtime caps and reflects Ada 310.1-310.6 static limits', () => {
  const status = makeStatus();
  const liveLimited = describeStandaloneMfgLimit({
    status,
    draftMode: 'x4',
    mfgSupported: true,
    noNvidia: false,
    liveTimed: true,
    liveMfg: { state: 'limited', label: '当前 DLSS-G 运行库上限为 2×', detail: 'RTX 40 最多 2×' },
  });
  assert.equal(liveLimited.live, true);
  assert.equal(liveLimited.tone, 'warn');
  assert.match(liveLimited.text, /2×/);

  const staticAda = describeStandaloneMfgLimit({
    status,
    draftMode: 'x4',
    mfgSupported: true,
    noNvidia: false,
    liveTimed: false,
  });
  assert.equal(staticAda.live, false);
  assert.equal(staticAda.tone, 'warn');
  assert.deepEqual(staticAda.params, ['310.6.0.0']);
});

test('splitMfgAdvanced keeps loader diagnosticLogging in mfg scope and neural strengths in neural scope', () => {
  const advanced = { structure: 1.2, tone: 1.4, diagnosticLogging: true };
  assert.deepEqual(splitMfgAdvanced(advanced), {
    neural: { structure: 1.2, tone: 1.4 },
    loader: { diagnosticLogging: true },
  });

  const status = makeStatus();
  const base = {
    neuralMode: 'latest_compatible',
    neuralModelId: '310.8.SF-v2',
    mfgMode: 'x2',
    resourcePreset: 'auto',
    runtimeStack: 'baseline-310.9.1',
    hdrCompatibility: false,
  };
  const editorDraft = { ...emptyEditorDraft, mfgPackageId: '', mfgAdvanced: advanced };

  const mfgOnly = buildClassicApplyConfig({
    base,
    draft: base,
    changes: [],
    extraChanges: 2,
    scope: 'mfg',
    status,
    editorDraft,
    advancedChanges: 3,
    resetTuning: false,
    hostStack: false,
    selectedProtected: true,
    savedSelection: {},
  });
  assert.deepEqual(mfgOnly.mfgAdvanced, { diagnosticLogging: true });
  assert.equal(mfgOnly.mfgPackageId, '');

  const afterMfg = postClassicApplyState({
    gameDraft: {},
    config: mfgOnly,
    scope: 'mfg',
    hostStack: false,
    editorDraft,
    modelScope: 'wuwa',
  });
  assert.deepEqual(afterMfg.editorPatch.mfgAdvanced, { structure: 1.2, tone: 1.4 });
  assert.equal(afterMfg.editorPatch.mfgPackageId, undefined);

  const neuralOnly = buildClassicApplyConfig({
    base,
    draft: base,
    changes: [],
    extraChanges: 2,
    scope: 'neural',
    status,
    editorDraft,
    advancedChanges: 3,
    resetTuning: false,
    hostStack: false,
    selectedProtected: true,
    savedSelection: {},
  });
  assert.deepEqual(neuralOnly.mfgAdvanced, { structure: 1.2, tone: 1.4 });
  assert.equal(neuralOnly.mfgPackageId, undefined);

  const afterNeural = postClassicApplyState({
    gameDraft: {},
    config: neuralOnly,
    scope: 'neural',
    hostStack: false,
    editorDraft,
    modelScope: 'wuwa',
  });
  assert.deepEqual(afterNeural.editorPatch.mfgAdvanced, { diagnosticLogging: true });
});

test('runtimeReadings flags standalonePending / standaloneExpired and newestRuntime honors newer processBirth', () => {
  const now = Date.parse('2026-06-01T12:00:00Z');
  const target = 'D:\\QA\\Wuthering Waves\\game.exe';
  const baseRuntime = {
    ok: true,
    checkedAt: now,
    processState: 'running',
    process: { pid: 100, exe: target, startedAt: new Date(now - 2000).toISOString(), processBirth: '1000' },
    nr: { state: 'active', label: 'ok', detail: '', at: now - 500 },
    mfg: { state: 'active', label: 'ok', detail: '', at: now - 500 },
    standalone: { at: now - 5000, enabled: true, pending: false, settings: {}, evaluations: 1, failures: 0, actual: null, stack: { fg: null, streamline: null, ota: false } },
  };
  const preStart = runtimeReadings(baseRuntime, target, now);
  assert.equal(preStart.standalone, undefined);
  assert.match(preStart.standalonePending, /早于本次启动/);
  assert.equal(preStart.standaloneExpired, false);

  const expired = runtimeReadings(
    { ...baseRuntime, process: { ...baseRuntime.process, startedAt: new Date(now - 60_000).toISOString() }, standalone: { ...baseRuntime.standalone, at: now - 35_000 } },
    target,
    now,
  );
  assert.equal(expired.standalone, undefined);
  assert.equal(expired.standalonePending, undefined);
  assert.equal(expired.standaloneExpired, true);

  const newerBirth = { ...baseRuntime, process: { ...baseRuntime.process, processBirth: '2000' } };
  assert.equal(newestRuntime(baseRuntime, newerBirth), newerBirth);
  const withBirth = (processBirth, startedAt = baseRuntime.process.startedAt) =>
    ({ ...baseRuntime, process: { ...baseRuntime.process, processBirth, startedAt } });
  const shorter = withBirth('999');
  assert.equal(newestRuntime(baseRuntime, shorter), baseRuntime);
  assert.equal(newestRuntime(shorter, baseRuntime), baseRuntime);
  const precise = withBirth('134000000000000001'), earlier = withBirth('134000000000000000');
  assert.equal(newestRuntime(earlier, precise), precise);
  assert.equal(newestRuntime(precise, earlier), precise);
  assert.equal(newestRuntime(baseRuntime, withBirth('9000', new Date(now - 3000).toISOString())), baseRuntime);
  assert.equal(newestRuntime(baseRuntime, withBirth('bad-data')), baseRuntime);
});
