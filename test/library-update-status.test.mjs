import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RATE_LIMIT_ERROR,
  describeLibraryUpdates,
  primaryUpdateNotice,
} from '../ui/src/features/libraryUpdateStatus.ts';
import {
  acceptDiagnosticsPreview,
  buildDiagnosticsPreviewArgs,
  buildDiagnosticsSaveArgs,
  canSubmitDiagnosticsExport,
  createIdleDiagnosticsPreview,
  createLoadingDiagnosticsPreview,
} from '../ui/src/features/diagnosticsExport.ts';

const NOW = Date.parse('2026-12-18T12:00:00.000Z');
const sampleCandidate = (extra = {}) => ({
  id: 'rel-1',
  component: 'optiscaler',
  tag: 'v0.10.10',
  name: 'opti.zip',
  size: 1024,
  repo: 'ShyVortex/OptiScaler-NR-PreSR-MFG',
  downloadable: true,
  ...extra,
});

test('libraryUpdateStatus distinguishes never-checked vs first-run no-cache failures', () => {
  const empty = describeLibraryUpdates({ checkedAt: null, candidates: [], errors: [] }, NOW);
  assert.equal(empty.neverChecked, true);
  assert.equal(empty.firstRunNoCache, false);
  assert.equal(empty.lastSuccessAt, null);
  assert.equal(empty.banners.length, 0);

  const firstFail = describeLibraryUpdates({
    checkedAt: '2026-12-18T11:59:00.000Z',
    candidates: [],
    errors: [{ provider: 'optiscaler', message: '下载服务返回 HTTP 500' }],
  }, NOW);
  assert.equal(firstFail.neverChecked, false);
  assert.equal(firstFail.firstRunNoCache, true);
  assert.equal(firstFail.lastSuccessAt, null);
  assert.ok(firstFail.banners.some(b => b.kind === 'first-run-no-cache'));
  assert.doesNotMatch(firstFail.banners[0].text, /已保留上次/);
});

test('libraryUpdateStatus distinguishes index expired, invalid, and unavailable with lastCompleteAt', () => {
  const lastCompleteAt = '2026-12-17T10:00:00.000Z';
  const retained = [sampleCandidate({ stale: true })];

  const expired = describeLibraryUpdates({
    checkedAt: '2026-12-18T11:55:00.000Z',
    lastCompleteAt,
    indexProblem: 'expired',
    candidates: retained,
    errors: [],
  }, NOW);
  assert.equal(expired.indexProblem, 'expired');
  assert.equal(expired.lastSuccessAt, lastCompleteAt);
  assert.equal(expired.lastSuccessScope, 'complete');
  const expiredBanner = expired.banners.find(b => b.kind === 'index-expired');
  assert.ok(expiredBanner);
  assert.match(expiredBanner.text, /超过 24 小时有效期/);
  assert.match(expiredBanner.text, /不据此判定撤回/);
  assert.match(expiredBanner.title, /最后成功时间/);
  assert.doesNotMatch(expiredBanner.text, /最后成功时间/, 'The intro already shows the last successful sync');

  const invalid = describeLibraryUpdates({
    checkedAt: '2026-12-18T11:55:00.000Z',
    lastCompleteAt,
    indexProblem: 'invalid',
    candidates: retained,
    errors: [],
  }, NOW);
  assert.equal(invalid.indexProblem, 'invalid');
  assert.ok(invalid.banners.some(b => b.kind === 'index-invalid' && /校验失败/.test(b.text)));

  // Legacy indexUnavailable still normalizes to unavailable without indexProblem
  const legacyUnavailable = describeLibraryUpdates({
    checkedAt: '2026-12-18T11:55:00.000Z',
    indexUnavailable: true,
    candidates: [],
    errors: [],
  }, NOW);
  assert.equal(legacyUnavailable.indexProblem, 'unavailable');
  assert.equal(legacyUnavailable.firstRunNoCache, true);
  assert.ok(legacyUnavailable.banners.some(b => b.kind === 'index-unavailable' && /尚无缓存/.test(b.text)));
});

test('a validated direct refresh after an expired feed does not label fresh rows as old', () => {
  const result=describeLibraryUpdates({
    checkedAt:'2026-12-18T11:58:00.000Z',indexProblem:'expired',versionSource:'anonymous',
    lastCompleteAt:'2026-12-18T11:58:00.000Z',errors:[],candidates:[sampleCandidate({stale:false})],
  }, NOW);
  assert.equal(result.staleCount,0);
  assert.equal(result.banners[0].tone,'info');
  assert.match(result.banners[0].text,/直连刷新/);
  assert.doesNotMatch(result.banners[0].text,/旧版本列表/);
});

test('libraryUpdateStatus reports direct API cooldown separately alongside index states', () => {
  const cooldownUntil = NOW + 25 * 60 * 1000;

  // Expired index + active direct REST cooldown
  const both = describeLibraryUpdates({
    checkedAt: '2026-12-18T11:58:00.000Z',
    indexProblem: 'expired',
    apiNextCheckAt: cooldownUntil,
    nextCheckAt: NOW + 5 * 60 * 1000,
    candidates: [sampleCandidate({ stale: true })],
    errors: [{ provider: 'optiscaler', message: RATE_LIMIT_ERROR }],
  }, NOW);
  assert.equal(both.directCooldownActive, true);
  assert.equal(both.directCooldownUntil, cooldownUntil);
  assert.ok(both.banners.some(b => b.kind === 'index-expired'));
  const cooldownBanner = both.banners.find(b => b.kind === 'direct-cooldown');
  assert.ok(cooldownBanner);
  assert.equal(cooldownBanner.countdownUntil, cooldownUntil);
  assert.match(cooldownBanner.text, /GitHub 直连冷却中/);

  // Public index healthy while direct API is in background cooldown
  const bgCooldown = describeLibraryUpdates({
    checkedAt: '2026-12-18T11:59:00.000Z',
    versionSource: 'public',
    indexGeneratedAt: '2026-12-18T11:00:00.000Z',
    apiNextCheckAt: cooldownUntil,
    candidates: [sampleCandidate()],
    errors: [],
  }, NOW);
  assert.equal(bgCooldown.directCooldownActive, true);
  assert.equal(bgCooldown.banners.length, 1);
  assert.equal(bgCooldown.banners[0].tone, 'info');
  assert.match(bgCooldown.banners[0].text, /优先使用公共索引/);
});

test('libraryUpdateStatus distinguishes partial sources unavailable and preserves stale non-withdrawal semantics', () => {
  const partial = describeLibraryUpdates({
    checkedAt: '2026-12-18T11:59:00.000Z',
    repositoryChecks: {
      'ShyVortex/OptiScaler-NR-PreSR-MFG': { at: '2026-12-18T11:59:00.000Z', completeAt: '2026-12-18T11:59:00.000Z', coverage: 'full' },
    },
    unavailableRepos: ['sdli1995/dlssg_for_sm86'],
    candidates: [sampleCandidate(), sampleCandidate({ id: 'rel-2', stale: true })],
    errors: [{ provider: 'sm86', message: '下载服务返回 HTTP 500' }],
  }, NOW);
  assert.equal(partial.partialSources, true);
  assert.equal(partial.lastSuccessScope, 'partial');
  assert.equal(partial.staleCount, 1);
  assert.equal(primaryUpdateNotice({
    checkedAt: '2026-12-18T11:59:00.000Z',
    candidates: [sampleCandidate({stale:true})],
    errors: [{provider:'optiscaler',message:'offline'}],
  }, NOW), '部分来源检查失败，请查看组件库中的来源提示。');
  assert.ok(partial.banners.some(b => b.kind === 'partial-sources' && /1 个仓库未刷新/.test(b.text) && /不据此判定撤回/.test(b.text)));
  assert.match(primaryUpdateNotice({
    checkedAt: '2026-12-18T11:59:00.000Z',
    indexProblem: 'expired',
    candidates: [sampleCandidate({ stale: true })],
    errors: [],
  }, NOW), /超过 24 小时有效期/);
});

test('diagnosticsExport binds share and full previews to game+mode+token, clears raw logs, and blocks stale async results', () => {
  const dirA = 'D:\\Games\\Alpha';
  const dirB = 'D:\\Games\\Beta';
  const activity = ['[12:00] Applied config to C:\\Users\\Alice\\Alpha', '[12:01] Token=secret'];

  // Preview args: share never sends activity; full sends joined activity
  assert.deepEqual(buildDiagnosticsPreviewArgs('share', dirA, activity), [dirA, 'share']);
  assert.deepEqual(buildDiagnosticsPreviewArgs('full', dirA, activity), [dirA, 'full', activity.join('\n')]);

  // Neither mode can save before its own preview is ready
  const idleShareA = createIdleDiagnosticsPreview(dirA, 'share');
  const idleFullA = createIdleDiagnosticsPreview(dirA, 'full');
  assert.equal(canSubmitDiagnosticsExport('share', dirA, idleShareA, false), false);
  assert.equal(canSubmitDiagnosticsExport('full', dirA, idleFullA, false), false);

  // Ready share preview for game A
  const loadingShareA = createLoadingDiagnosticsPreview(dirA, 'share');
  const readyShareA = acceptDiagnosticsPreview(loadingShareA, dirA, 'share', {
    ok: true,
    previewText: 'App: NeuralFrame 0.1.7\nRoute: native\nAPI: DirectX 12',
    shareToken: 'share-tok-123',
  });
  assert.equal(readyShareA.status, 'ready');
  assert.equal(canSubmitDiagnosticsExport('share', dirA, readyShareA, false), true);
  assert.equal(canSubmitDiagnosticsExport('share', dirA, readyShareA, true), false);
  // A share token cannot authorize full mode or another game
  assert.equal(canSubmitDiagnosticsExport('full', dirA, readyShareA, false), false);
  assert.equal(canSubmitDiagnosticsExport('share', dirB, readyShareA, false), false);

  // Full mode cancelled by user native confirmation -> calm cancelled state, no token, cannot save
  const loadingFullA = createLoadingDiagnosticsPreview(dirA, 'full');
  const cancelledFullA = acceptDiagnosticsPreview(loadingFullA, dirA, 'full', { ok: false, cancelled: true });
  assert.equal(cancelledFullA.status, 'cancelled');
  assert.equal(cancelledFullA.previewText, undefined);
  assert.equal(cancelledFullA.shareToken, undefined);
  assert.equal(cancelledFullA.error, undefined);
  assert.equal(canSubmitDiagnosticsExport('full', dirA, cancelledFullA, false), false);

  // Full mode confirmed & ready
  const readyFullA = acceptDiagnosticsPreview(loadingFullA, dirA, 'full', {
    ok: true,
    previewText: 'Full report\nC:\\Users\\Alice\\Alpha\nReShade.log',
    shareToken: 'full-tok-456',
  });
  assert.equal(readyFullA.status, 'ready');
  assert.equal(canSubmitDiagnosticsExport('full', dirA, readyFullA, false), true);
  // Full token cannot authorize share mode
  assert.equal(canSubmitDiagnosticsExport('share', dirA, readyFullA, false), false);

  // BOTH share and full save args ALWAYS send empty activity "" + bound token
  assert.deepEqual(
    buildDiagnosticsSaveArgs('share', dirA, readyShareA.shareToken),
    [dirA, '', 'share', 'share-tok-123'],
  );
  assert.deepEqual(
    buildDiagnosticsSaveArgs('full', dirA, readyFullA.shareToken),
    [dirA, '', 'full', 'full-tok-456'],
  );

  // Leaving full mode (switching back to loading share) immediately clears raw full text & token
  const backToShareLoading = createLoadingDiagnosticsPreview(dirA, 'share');
  assert.equal(backToShareLoading.previewText, undefined);
  assert.equal(backToShareLoading.shareToken, undefined);
  // Late full response arriving after leaving full mode is ignored
  const afterLateFull = acceptDiagnosticsPreview(backToShareLoading, dirA, 'full', {
    ok: true,
    previewText: 'Late raw full logs',
    shareToken: 'late-full-tok',
  });
  assert.equal(afterLateFull, backToShareLoading);
  assert.equal(afterLateFull.previewText, undefined);

  // Cross-game late response from A cannot overwrite B's preview state
  const idleB = createIdleDiagnosticsPreview(dirB, 'share');
  const afterLateA = acceptDiagnosticsPreview(idleB, dirA, 'share', {
    ok: true,
    previewText: 'Leaked Alpha preview',
    shareToken: 'tok-alpha',
  });
  assert.equal(afterLateA, idleB);
  assert.equal(afterLateA.dir, dirB);
  assert.equal(afterLateA.status, 'idle');

  // Missing shareToken is rejected cleanly
  const missingToken = acceptDiagnosticsPreview(idleB, dirB, 'share', { ok: true, previewText: 'No token' });
  assert.equal(missingToken.status, 'error');
  assert.equal(canSubmitDiagnosticsExport('share', dirB, missingToken, false), false);
});
