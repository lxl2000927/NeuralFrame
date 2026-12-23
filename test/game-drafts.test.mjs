import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClassicApplyConfig,
  buildDraftPatch,
  buildEncoreApplyPayload,
  buildGraphicsApplyPayload,
  clearedEditorDraftAfterRestore,
  computePendingSummary,
  computeRevertPreferencesPlan,
  computeSetupState,
  draftScopeKey,
  editorDraftHasEdits,
  emptyEditorDraft,
  encoreSettingsEqual,
  mergeEditorDraft,
  normalizeEncoreSettings,
  normalizeGraphicsDrafts,
  normalizeMfgAdvanced,
  postClassicApplyState,
  postEncoreApplyPatch,
  resolveEncoreBase,
  resolveEncoreDraft,
  resolveScopedDrafts,
  restorePresetDraft,
  serializePresetSettings,
  setupAfterUndo,
  switchExecutableDraft,
  undoClassicGraphicsPatch,
  undoEncorePatch,
  undoRouteGraphicsPatch,
  validateClassicApplyConfig,
} from '../ui/src/features/gameDrafts.ts';
import { gamePathKey } from '../ui/src/domain.ts';
import { createInspectionStore } from '../ui/src/features/inspectionCache.ts';
import {
  DOWNLOAD_SOURCES_KEY,
  readDownloadSources,
  resetDownloadSources,
  saveDownloadSources,
} from '../ui/src/downloadSources.ts';
import { readStorage, removeStorage, writeStorage } from '../ui/src/storage.ts';

const gameDir = 'D:\\Games\\Sample';
const mainExe = 'D:\\Games\\Sample\\game.exe';
const altExe = 'D:\\Games\\Sample\\Alt\\game.exe';

const models = [
  { id: '310.8.SF-v2', name: '310.8.SF-v2', sha256: 'a'.repeat(64), availableOnDisk: true, architectures: ['89', '120'] },
  { id: '310.9.16', name: '310.9.16', sha256: 'b'.repeat(64), availableOnDisk: true, architectures: ['89', '120'] },
  { id: 'sm120-only', name: 'SM120', sha256: 'c'.repeat(64), availableOnDisk: true, architectures: ['120'], compatStatus: 'incompatible' },
];

const baseStatus = (extra = {}) => ({
  ok: true,
  exePath: mainExe,
  hardware: { gpu: { name: 'RTX 4070', nvidiaPresent: true, architecture: { sm: '89' } } },
  neural: {
    mode: 'off',
    currentModel: models[0],
    latestCompatibleModel: models[0],
    availableModels: models,
  },
  mfg: { currentConfig: { mode: 'off' } },
  ...extra,
});

test('executable switching and undo preserve EXE + route scopes across A->B->A transitions', () => {
  let draft = { ...emptyEditorDraft, setup: { exePath: altExe, route: 'renodx', explicitRoute: true } };
  const toMain = switchExecutableDraft({
    gameDir,
    selectedSetupExePath: altExe,
    selectedSetupRoute: 'renodx',
    setupSelection: draft.setup,
    selectedExePath: altExe,
    selectedExeKey: 'd:/games/sample/alt/game.exe',
    editorDraft: draft,
    encoreSelected: false,
    nextExePath: mainExe,
    selectableRoutesForExe: () => ['native', 'feeder', 'renodx'],
  });
  draft = mergeEditorDraft(draft, toMain);
  assert.equal(draft.setup.exePath, mainExe);
  assert.equal(draft.otherSetups['d:/games/sample/alt/game.exe'].route, 'renodx');

  // Edit route on mainExe, then undo on mainExe -> parked Alt draft must stay untouched
  draft = mergeEditorDraft(draft, { setup: { exePath: mainExe, route: 'feeder', explicitRoute: true } });
  const undoMain = undoClassicGraphicsPatch(
    draft,
    draftScopeKey('d:/games/sample/game.exe', 'feeder'),
    setupAfterUndo({ defaultExePath: mainExe, gameDir, editorDraft: draft }),
  );
  draft = mergeEditorDraft(draft, undoMain);
  assert.equal(draft.setup, null);
  assert.equal(draft.otherSetups['d:/games/sample/alt/game.exe'].route, 'renodx');

  // Switch back to Alt -> restores parked renodx selection
  const backToAlt = switchExecutableDraft({
    gameDir,
    selectedSetupExePath: mainExe,
    selectedSetupRoute: 'native',
    setupSelection: draft.setup,
    selectedExePath: mainExe,
    selectedExeKey: 'd:/games/sample/game.exe',
    editorDraft: draft,
    encoreSelected: false,
    nextExePath: altExe,
    selectableRoutesForExe: () => ['feeder', 'renodx'],
  });
  draft = mergeEditorDraft(draft, backToAlt);
  assert.equal(draft.setup.route, 'renodx');

  // Park a draft on mainExe, move to Alt, then undo -> restores mainExe's parked draft
  const parkMain = mergeEditorDraft(emptyEditorDraft, {
    setup: { exePath: altExe, route: 'feeder', explicitRoute: true },
    otherSetups: { 'd:/games/sample/game.exe': { exePath: mainExe, route: 'native', explicitRoute: true } },
  });
  const restoredDefault = setupAfterUndo({ defaultExePath: mainExe, gameDir, editorDraft: parkMain });
  assert.equal(restoredDefault.setup.exePath, mainExe);
  assert.equal(restoredDefault.setup.route, 'native');
  assert.equal(restoredDefault.otherSetups['d:/games/sample/game.exe'], undefined);
});

test('classic partial apply keeps unrelated pending edits and standalone strips unsupported fields', () => {
  const status = baseStatus();
  const scoped = resolveScopedDrafts({
    status,
    selectedExePath: mainExe,
    gameDir,
    gameDraft: { mfgMode: 'x3', resourcePreset: 'full', neuralMode: 'latest_compatible' },
    hostStack: false,
    selectedProtected: false,
    gpuSm: '89',
  });
  assert.deepEqual(scoped.changes.sort(), ['mfgMode', 'neuralMode', 'resourcePreset']);

  const mfgConfig = buildClassicApplyConfig({
    base: scoped.base,
    draft: scoped.draft,
    changes: scoped.changes,
    extraChanges: 0,
    scope: 'mfg',
    status,
    editorDraft: emptyEditorDraft,
    advancedChanges: 0,
    resetTuning: false,
    hostStack: false,
    selectedProtected: false,
    savedSelection: {},
  });
  assert.equal(mfgConfig.mfgMode, 'x3');
  assert.equal(mfgConfig.resourcePreset, 'full');
  assert.equal(mfgConfig.neuralMode, undefined);

  const afterMfg = postClassicApplyState({
    gameDraft: { mfgMode: 'x3', resourcePreset: 'full', neuralMode: 'latest_compatible' },
    config: mfgConfig,
    scope: 'mfg',
    hostStack: false,
    editorDraft: emptyEditorDraft,
    modelScope: draftScopeKey('d:/games/sample/game.exe', 'native'),
  });
  assert.deepEqual(afterMfg.remainingGameDraft, { neuralMode: 'latest_compatible' });
  assert.equal(afterMfg.clearDirty, false);

  // Standalone (wuwa-proxy) strips runtimeStack & hdrCompatibility and unsupported diagnosticLogging
  const standaloneStatus = baseStatus({
    launcherProtected: true,
    mfg: {
      currentConfig: { mode: 'x4', installed: true },
      engine: { version: '1.7.0', capabilities: { diagnosticLogging: false } },
      advanced: { structure: 0.7, tone: 1.0 },
    },
  });
  const adv = normalizeMfgAdvanced({
    currentDraft: { structure: 1.15, diagnosticLogging: true },
    patch: { structure: 0.7, tone: 1.2 },
    engine: standaloneStatus.mfg.engine,
    savedAdvanced: standaloneStatus.mfg.advanced,
  });
  assert.deepEqual(adv, { tone: 1.2 });

  const standaloneScoped = resolveScopedDrafts({
    status: standaloneStatus,
    selectedExePath: mainExe,
    gameDir,
    gameDraft: { mfgMode: 'x5', hdrCompatibility: true, runtimeStack: 'oct2026-310.9.16' },
    hostStack: false,
    selectedProtected: true,
    gpuSm: '89',
  });
  assert.equal(standaloneScoped.draft.hdrCompatibility, false);
  const standaloneCfg = buildClassicApplyConfig({
    base: standaloneScoped.base,
    draft: standaloneScoped.draft,
    changes: standaloneScoped.changes,
    extraChanges: 1,
    scope: 'changed',
    status: standaloneStatus,
    editorDraft: { ...emptyEditorDraft, mfgAdvanced: adv },
    advancedChanges: 1,
    resetTuning: false,
    hostStack: false,
    selectedProtected: true,
    savedSelection: {},
  });
  assert.equal(Object.hasOwn(standaloneCfg, 'runtimeStack'), false);
  assert.equal(Object.hasOwn(standaloneCfg, 'hdrCompatibility'), false);
  assert.deepEqual(standaloneCfg.mfgAdvanced, { tone: 1.2 });
});

test('setup pending guard blocks writing classic route parameters onto unapplied target or API changes', () => {
  const state = computeSetupState({
    selectedSetup: {
      installed: 'native',
      route: 'feeder',
      exe: { path: mainExe, api: 'dxgi', apiLabel: 'DirectX 12', reshadeProxy: 'dxgi' },
      target: { path: mainExe, api: 'dxgi', apiLabel: 'DirectX 12' },
    },
    details: { ok: true, installedRoute: 'native', installedApi: 'dxgi', installedApiLabel: 'DirectX 12' },
    setupSelection: { exePath: mainExe, route: 'feeder', explicitRoute: true },
    selectedProtected: false,
    encoreSelected: false,
    graphicsRoute: null,
  });
  assert.equal(state.setupPending, true);
  assert.match(state.pendingSetupIssue, /先预览并应用安装方式/);

  const revertPlan = computeRevertPreferencesPlan({
    apiChanged: true,
    proxyChanged: true,
    optiBuildChanged: true,
    selectedSetup: {
      installed: 'optiscaler',
      exe: { path: mainExe, api: 'dxgi', apiLabel: 'DirectX 11', reshadeProxy: 'd3d11' },
    },
    setupSelection: { exePath: mainExe, route: 'optiscaler', previousApi: 'auto' },
    details: { ok: true, optiscaler: { installed: true, version: '0.10.10' } },
    installedApi: 'dxgi',
    installedApiLabel: 'DirectX 11',
    installedProxy: 'dxgi',
    requiresDxgi: false,
  });
  assert.deepEqual(revertPlan.map(step => step.kind), ['apiOverride', 'reshadeProxy', 'optiBuild']);
  assert.equal(revertPlan[0].value, 'auto');
  assert.equal(revertPlan[1].value, 'dxgi');
  assert.equal(revertPlan[2].version, '0.10.10');
});

test('graphics route normalization, apply payload, and undo keep route-specific constraints', () => {
  const graphicsKey = draftScopeKey('d:/games/sample/game.exe', 'sm86');
  const currentGraphics = {
    route: 'sm86',
    exePath: mainExe,
    filesPresent: true,
    buildId: 'sm86-043-stock',
    engine: 'DLSS',
    multiplier: 4,
    nativeRuntimes: ['sr', 'fg'],
  };
  // Switching to older sm86 build strips unsupported quality & rrMode; same nativeRuntimes set drops override
  const normalized = normalizeGraphicsDrafts({
    editorGraphics: {},
    graphicsKey,
    graphicsDraft: { dlssQuality: 'Performance', rrMode: 'Mixed', nativeRuntimes: ['fg', 'sr'] },
    currentGraphics,
    graphicsRoute: 'sm86',
    patch: { buildId: 'sm86-042-stock', multiplier: 4, engine: 'DLSS' },
  });
  assert.deepEqual(normalized[graphicsKey], { buildId: 'sm86-042-stock' });

  const applyPayload = buildGraphicsApplyPayload({
    graphicsRoute: 'xemfg',
    graphicsDraft: { multiplier: 3, xeMode: 'compatibility' },
    currentGraphics: undefined,
    graphicsValues: { multiplier: 3, xeMode: 'compatibility' },
    exe: { path: mainExe, apiOverride: 'auto' },
    gameSwitch: true,
  });
  assert.deepEqual(applyPayload, {
    route: 'xemfg',
    exePath: mainExe,
    apiOverride: 'auto',
    graphics: { multiplier: 3, xeMode: 'compatibility' },
  });

  const undone = undoRouteGraphicsPatch({ ...emptyEditorDraft, graphics: normalized }, graphicsKey, { setup: null });
  assert.equal(undone.graphics[graphicsKey], undefined);
});

test('late model pin replacement and preset round-trip work across classic and Encore routes', () => {
  const status = baseStatus({
    neural: {
      mode: 'latest_compatible',
      currentModel: models[0],
      latestCompatibleModel: models[1],
      availableModels: models,
    },
  });
  const library = {
    ok: true,
    root: 'D:\\Lib',
    definitions: {},
    runtimePacks: [],
    packages: [
      {
        id: 'old-pin',
        component: 'dlss-nr',
        version: '310.8',
        source: 'QA',
        present: true,
        compatibility: { ready: true, label: '', reason: '' },
        files: [{ rel: 'nvngx_dlssnr.dll', sha256: models[0].sha256, size: 10 }],
      },
    ],
  };
  const modelScope = draftScopeKey('d:/games/sample/game.exe', 'native');

  // User picks 310.9.16 BEFORE savedSelection resolves (savedSelection === null)
  const initialScoped = resolveScopedDrafts({
    status,
    selectedExePath: mainExe,
    gameDir,
    gameDraft: undefined,
    hostStack: false,
    gpuSm: '89',
  });
  const pick = buildDraftPatch({
    base: initialScoped.base,
    savedDraft: initialScoped.savedDraft,
    patch: { neuralModelId: '310.9.16' },
    hostStack: false,
    savedSelection: null,
    savedModel: undefined,
    modelScope,
    editorDraft: emptyEditorDraft,
  });
  const draftAfterPick = mergeEditorDraft(emptyEditorDraft, pick.editPatch);
  assert.equal(draftAfterPick.modelReplacements[modelScope].packageId, undefined);

  // Later, savedSelection resolves with {'dlss-nr': 'old-pin'}
  const lateScoped = resolveScopedDrafts({
    status,
    selectedExePath: mainExe,
    gameDir,
    gameDraft: pick.nextGameDraft,
    modelChoice: draftAfterPick.modelReplacements[modelScope],
    savedModel: 'old-pin',
    pinnedModel: models[0],
    hostStack: false,
    gpuSm: '89',
  });
  assert.deepEqual(lateScoped.replacement, { packageId: 'old-pin', modelId: '310.9.16' });

  // Serialize preset -> clears old component pin
  const serialized = serializePresetSettings({
    editorDraft: draftAfterPick,
    encoreSelected: false,
    encoreDraft: resolveEncoreBase({ status, gpuSm: '89' }),
    graphicsRoute: null,
    hostManaged: false,
    gameManagedXeMfg: false,
    graphicsValues: {},
    gameSwitch: false,
    draft: lateScoped.draft,
    status,
    resetTuning: false,
    replacement: lateScoped.replacement,
  });
  assert.equal(serialized.draft.neuralModelId, '310.9.16');
  assert.equal(serialized.components['dlss-nr'], '');

  // Restore preset back onto clean editor with savedModel='old-pin'
  const restored = restorePresetDraft({
    settings: serialized,
    name: 'LatePinPreset',
    encoreSelected: false,
    encoreBase: resolveEncoreBase({ status, gpuSm: '89' }),
    savedModel: 'old-pin',
    savedSelection: { 'dlss-nr': 'old-pin' },
    modelScope,
    encoreKey: 'd:/games/sample/game.exe',
    editorDraft: emptyEditorDraft,
    graphicsRoute: null,
    graphicsKey: draftScopeKey('d:/games/sample/game.exe', null),
    base: lateScoped.base,
    savedDraft: lateScoped.base,
    status,
    engineLibrary: library,
    hostStack: false,
    tab: 'graphics',
  });
  assert.equal(restored.nextGameDraft.neuralModelId, '310.9.16');
  assert.equal(restored.editorPatch.components['dlss-nr'], undefined);
  assert.equal(restored.editorPatch.modelReplacements[modelScope].packageId, 'old-pin');

  // Encore apply + normalization + undo round-trip
  const encoreBase = resolveEncoreBase({ status, pinnedModel: models[0], gpuSm: '89' });
  const encoreEdited = { ...encoreBase, neuralMode: 'off', neuralModelId: '310.9.16', runtimeFiles: ['nr'], nrResolution: 'render' };
  assert.equal(encoreSettingsEqual(encoreBase, encoreEdited), false);
  assert.equal(normalizeEncoreSettings({ ...encoreBase, dlssRenderScale: 'game', dlssCustomScale: 55 }).dlssCustomScale, undefined);
  const encoreBuilt = buildEncoreApplyPayload({
    encoreDraft: encoreEdited,
    exe: { path: mainExe, apiOverride: 'auto' },
    encorePackageId: '',
    replacement: { packageId: 'old-pin', modelId: '310.9.16' },
    savedSelection: { 'dlss-nr': 'old-pin' },
    savedModel: 'old-pin',
    pinnedModel: models[0],
  });
  assert.equal(encoreBuilt.replacedComponentModel, true);
  assert.equal(encoreBuilt.payload.expectedComponentModel, 'old-pin');
  const postEncore = postEncoreApplyPatch(
    { ...emptyEditorDraft, components: { 'dlss-nr': 'old-pin' }, encore: { 'd:/games/sample/game.exe': encoreEdited } },
    'd:/games/sample/game.exe',
    modelScope,
    true,
  );
  assert.equal(postEncore.components['dlss-nr'], undefined);
  assert.equal(postEncore.encore['d:/games/sample/game.exe'], undefined);

  const undoneEncore = undoEncorePatch(
    { ...emptyEditorDraft, encore: { 'd:/games/sample/game.exe': encoreEdited }, encoreEngines: { 'd:/games/sample/game.exe': '' } },
    'd:/games/sample/game.exe',
    modelScope,
    { setup: null },
  );
  assert.equal(undoneEncore.encore['d:/games/sample/game.exe'], undefined);
  assert.equal(undoneEncore.encoreEngines['d:/games/sample/game.exe'], undefined);

  // Incompatible model is rejected by validation
  const badIssue = validateClassicApplyConfig({
    config: { neuralMode: 'latest_compatible', neuralModelId: 'sm120-only' },
    noNvidia: false,
    displayedStatus: status,
    draft: lateScoped.draft,
    status,
    base: lateScoped.base,
  });
  assert.match(badIssue, /不支持本机显卡/);

  // Helpers sanity checks
  assert.equal(editorDraftHasEdits(emptyEditorDraft), false);
  assert.equal(editorDraftHasEdits({ ...emptyEditorDraft, resetNeuralTuning: true }), true);
  assert.equal(clearedEditorDraftAfterRestore().mfgAdvanced, undefined);
  assert.equal(resolveEncoreDraft({ savedEncore: undefined, encoreBase }).neuralModelId, models[0].id);
  const summary = computePendingSummary({
    graphicsRoute: null,
    encoreSelected: false,
    setupPending: false,
    encoreChanged: false,
    changesCount: 1,
    extraChanges: 0,
    selectedSetupInstalled: 'native',
    selectedSetupRoute: 'native',
    targetInspected: true,
    encoreDraft: encoreBase,
    encoreBase,
    draft: { ...lateScoped.base, mfgMode: 'x3' },
    base: lateScoped.base,
  });
  assert.equal(summary.hasUnappliedGraphics, true);
  assert.equal(summary.pendingMode, 'x3');
});

test('inspectionCache defends active subscribers against cancellation with bounded retry and preserves real errors', async () => {
  // 1. Active subscriber recovers after one superseded cancellation (e.g. rapid A->B->A)
  {
    const store = createInspectionStore({ maxCancelledRetries: 1 });
    let calls = 0;
    const key = JSON.stringify([gameDir, '', 0]);
    const { entry, release } = store.acquire(key, gameDir, async () => {
      calls++;
      if (calls === 1) return { ok: false, cancelled: true };
      return { ok: true, exePath: mainExe };
    });
    await entry.promise;
    assert.equal(calls, 2);
    assert.equal(entry.cancelled, false);
    assert.equal(entry.value?.ok, true);
    assert.equal(entry.error, undefined);
    release();
  }

  // 2. Repeated cancellation never loops infinitely and never masquerades as directory error
  {
    const store = createInspectionStore({ maxCancelledRetries: 1 });
    let calls = 0;
    const key = JSON.stringify([gameDir, '', 1]);
    const { entry, release } = store.acquire(key, gameDir, async () => {
      calls++;
      return { ok: false, cancelled: true };
    });
    await entry.promise;
    assert.equal(calls, 2, 'Should stop after initial attempt + 1 bounded retry');
    assert.equal(entry.cancelled, true);
    assert.equal(entry.value, undefined, 'Must not store cancelled result as a failed value');
    assert.equal(entry.error, undefined);
    assert.equal(store.get(key), entry, 'Retains cancelled entry while subscriber is active');
    release();
    await Promise.resolve();
    assert.equal(store.get(key), undefined, 'Evicts cancelled entry once unsubscribed');
  }

  // 3. Unsubscribed cancellation performs zero retries and leaves no cached entry
  {
    const store = createInspectionStore({ maxCancelledRetries: 1 });
    let calls = 0;
    let resolveFirst;
    const key = JSON.stringify([gameDir, '', 2]);
    const { entry, release } = store.acquire(key, gameDir, () => {
      calls++;
      return new Promise(resolve => { resolveFirst = resolve; });
    });
    release();
    await Promise.resolve();
    resolveFirst({ ok: false, cancelled: true });
    await entry.promise;
    assert.equal(calls, 1, 'Must not retry after subscriber unmounted');
    assert.equal(store.get(key), undefined);
  }

  // 4. Real failure (not cancelled) is NOT retried and remains visible immediately
  {
    const store = createInspectionStore({ maxCancelledRetries: 1 });
    let calls = 0;
    const key = JSON.stringify([gameDir, '', 3]);
    const { entry, release } = store.acquire(key, gameDir, async () => {
      calls++;
      return { ok: false, message: '目录不存在' };
    });
    await entry.promise;
    assert.equal(calls, 1);
    assert.equal(entry.cancelled, false);
    assert.equal(entry.value?.ok, false);
    assert.equal(entry.value?.message, '目录不存在');
    release();
  }

  // 5. Invalidating mid-flight prevents a late cancellation from retrying on a detached entry
  {
    const store = createInspectionStore({ maxCancelledRetries: 1 });
    let calls = 0;
    let resolveLate;
    const key = JSON.stringify([gameDir, '', 4]);
    const first = store.acquire(key, gameDir, () => {
      calls++;
      return new Promise(resolve => { resolveLate = resolve; });
    });
    store.invalidate(gameDir);
    const second = store.acquire(key, gameDir, async () => ({ ok: true, exePath: altExe }));
    await second.entry.promise;
    resolveLate({ ok: false, cancelled: true });
    await first.entry.promise;
    assert.equal(calls, 1);
    assert.equal(store.get(key)?.value?.exePath, altExe);
    first.release();
    second.release();
  }

  // 6. Production gamePathKey normalizes Windows drive case, slashes, and trailing separators while preserving POSIX case
  {
    const store = createInspectionStore({ normalizeDir: gamePathKey });
    const winKey = JSON.stringify([gamePathKey('D:\\Games\\Sample\\'), '', 5]);
    const { entry: winEntry, release: releaseWin } = store.acquire(winKey, 'D:\\Games\\Sample\\', async () => ({ ok: true, exePath: mainExe }));
    await winEntry.promise;
    assert.ok(store.get(winKey));
    store.invalidate('d:/games/sample///');
    assert.equal(store.get(winKey), undefined);
    releaseWin();

    const winUpperKey = JSON.stringify([gamePathKey('D:/Games/Sample'), '', 6]);
    const { entry: upperEntry, release: releaseUpper } = store.acquire(winUpperKey, 'D:/Games/Sample', async () => ({ ok: true, exePath: mainExe }));
    await upperEntry.promise;
    store.invalidate('d:\\GAMES\\SAMPLE\\');
    assert.equal(store.get(winUpperKey), undefined);
    releaseUpper();

    const posixKey = JSON.stringify([gamePathKey('/mnt/Games/Sample/'), '', 7]);
    const { entry: posixEntry, release: releasePosix } = store.acquire(posixKey, '/mnt/Games/Sample/', async () => ({ ok: true, exePath: '/mnt/Games/Sample/game.exe' }));
    await posixEntry.promise;
    store.invalidate('/mnt/games/sample');
    assert.ok(store.get(posixKey), 'POSIX path invalidation must remain case-sensitive');
    store.invalidate('/mnt/Games/Sample');
    assert.equal(store.get(posixKey), undefined);
    releasePosix();
  }
});

test('storage helpers return boolean status and swallow localStorage errors in restricted profiles', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('SecurityError: storage unavailable');
    },
  });
  try {
    assert.equal(readStorage('neuralframe.theme'), null);
    assert.equal(writeStorage('neuralframe.theme', 'dark'), false);
    assert.equal(removeStorage('neuralframe.theme'), false);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});

test('downloadSources persists atomically, handles legacy keys, rejects failed writes, and keeps explicit clears', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const backing = new Map();
  let failSet = false;
  let failRemove = false;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => (backing.has(key) ? backing.get(key) : null),
      setItem: (key, value) => {
        if (failSet) throw new Error('QuotaExceededError');
        backing.set(key, String(value));
      },
      removeItem: key => {
        if (failRemove && key !== DOWNLOAD_SOURCES_KEY) throw new Error('SecurityError');
        backing.delete(key);
      },
    },
  });
  try {
    // Legacy compatibility
    backing.set('neuralframe.githubMirror', 'https://old.example/');
    backing.set('neuralframe.downloadSourcePriority', 'official');
    assert.deepEqual(readDownloadSources(), { mirror: 'https://old.example/', priority: 'official' });

    // Failed write leaves active config intact and returns ok=false
    failSet = true;
    const failed = saveDownloadSources({ mirror: 'https://new.example/', priority: 'mirror' });
    assert.equal(failed.ok, false);
    assert.deepEqual(failed.active, { mirror: 'https://old.example/', priority: 'official' });
    assert.deepEqual(readDownloadSources(), { mirror: 'https://old.example/', priority: 'official' });

    // Explicit clear succeeds atomically and overrides leftover legacy mirror even if removeItem fails
    failSet = false;
    failRemove = true;
    const cleared = saveDownloadSources({ mirror: '', priority: 'mirror' });
    assert.equal(cleared.ok, true);
    assert.deepEqual(cleared.active, { mirror: '', priority: 'mirror' });
    assert.equal(backing.get('neuralframe.githubMirror'), 'https://old.example/');
    assert.ok(backing.has(DOWNLOAD_SOURCES_KEY));
    assert.deepEqual(readDownloadSources(), { mirror: '', priority: 'mirror' });

    // A failed reset must not remove the explicit clear that masks a legacy mirror.
    failSet = true;
    const beforeReset = new Map(backing);
    const reset = resetDownloadSources();
    assert.deepEqual(backing, beforeReset);
    assert.equal(reset, false);
    failSet = false;
    assert.equal(resetDownloadSources(), true);
    assert.deepEqual(readDownloadSources(), { mirror: '', priority: 'mirror' });

    // Normal atomic update clears legacy keys when removeItem works
    failRemove = false;
    const saved = saveDownloadSources({ mirror: 'https://mirror.example/', priority: 'official' });
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.active, { mirror: 'https://mirror.example/', priority: 'official' });
    assert.equal(backing.has('neuralframe.githubMirror'), false);
    assert.equal(backing.has('neuralframe.downloadSourcePriority'), false);
    assert.deepEqual(readDownloadSources(), { mirror: 'https://mirror.example/', priority: 'official' });
    failSet = true;
    assert.equal(resetDownloadSources(), false);
    assert.deepEqual(readDownloadSources(), saved.active);
    failSet = false;
    assert.equal(resetDownloadSources(), true);
    assert.deepEqual(readDownloadSources(), { mirror: '', priority: 'mirror' });
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});
