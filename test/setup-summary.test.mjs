import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildApiEvidence,
  buildSetupSummary,
  describeRouteSharedRuntimes,
} from '../ui/src/features/setupSummary.ts';

const baseExe = (overrides = {}) => ({
  path: 'D:\\Games\\Demo\\game.exe',
  rel: 'game.exe',
  api: 'dxgi',
  apiLabel: 'DirectX 12',
  bitness: 64,
  size: 1024 * 1024,
  apiOverride: 'auto',
  hasNativeDlss: true,
  hasNativeDlssFg: true,
  ...overrides,
});

const baseDetails = (overrides = {}) => ({
  ok: true,
  exePath: 'D:\\Games\\Demo\\game.exe',
  installedRoute: 'native',
  currentDlss: { rel: 'nvngx_dlss.dll', version: '310.9.1.0', bitness: 64 },
  ...overrides,
});

const baseStatus = (overrides = {}) => ({
  ok: true,
  exePath: 'D:\\Games\\Demo\\game.exe',
  installedRoute: 'native',
  configuredRuntimeStack: 'baseline-310.9.1',
  hardware: { gpu: { name: 'NVIDIA GeForce RTX 4080', nvidiaPresent: true } },
  neural: {
    installed: true,
    mode: 'latest_compatible',
    currentModel: { id: '310.8.SF-v2', name: '310.8.SF-v2' },
  },
  mfg: {
    currentConfig: { installed: true, mode: 'x2' },
  },
  ...overrides,
});

test('deployed classic route outputs factual 3-item summary and marks deployed state', () => {
  const exe = baseExe({ via: 'imports' });
  const result = buildSetupSummary({
    exe,
    target: exe,
    activeRoute: 'native',
    installed: 'native',
    details: baseDetails(),
    status: baseStatus(),
    inspectedTarget: true,
    setupPending: false,
    summaryContext: {
      draft: {
        neuralMode: 'latest_compatible',
        neuralModelId: '310.8.SF-v2',
        mfgMode: 'x2',
        runtimeStack: 'baseline-310.9.1',
      },
      setupPending: false,
    },
  });

  assert.equal(result.overallState, 'deployed');
  assert.equal(result.overallLabel, '与已部署一致');
  assert.deepEqual(
    result.items.map(i => [i.label, i.value, i.state]),
    [
      ['画面输入', '原生 DLSS 超分 · 310.9.1.0', 'deployed'],
      ['神经渲染', '启用 · 310.8.SF-v2', 'deployed'],
      ['补帧', 'DLSS-G · 2×', 'deployed'],
    ],
  );
  assert.match(result.sharedRuntime.summary, /本游戏内共享/);
  assert.match(result.sharedRuntime.summary, /nvngx_dlss\.dll/);
  assert.match(result.sharedRuntime.summary, /nvngx_dlssg\.dll/);
  assert.deepEqual(result.apiEvidence, {
    label: 'DirectX 12',
    evidence: '检测来源：PE 导入表',
  });
});

test('classic draft edit marks only changed item and overall summary as draft', () => {
  const exe = baseExe();
  const result = buildSetupSummary({
    exe,
    target: exe,
    activeRoute: 'native',
    installed: 'native',
    details: baseDetails(),
    status: baseStatus(),
    inspectedTarget: true,
    setupPending: false,
    summaryContext: {
      draft: {
        neuralMode: 'latest_compatible',
        neuralModelId: '310.8.SF-v2',
        mfgMode: 'x4',
        runtimeStack: 'baseline-310.9.1',
      },
      setupPending: false,
    },
  });

  assert.equal(result.overallState, 'draft');
  assert.equal(result.items[0].state, 'deployed');
  assert.equal(result.items[0].diff, undefined);
  assert.equal(result.items[1].state, 'deployed');
  assert.equal(result.items[1].diff, undefined);
  assert.equal(result.items[2].state, 'draft');
  assert.equal(result.items[2].value, 'DLSS-G · 4×');
  assert.deepEqual(result.items[2].diff, { before: '2×', after: '4×' });
});

test('classic deployed route shows saved -> draft diff only for changed neural model or mfg mode, and clears on undo', () => {
  const exe = baseExe();
  const modelChanged = buildSetupSummary({
    exe,
    target: exe,
    activeRoute: 'native',
    installed: 'native',
    details: baseDetails(),
    status: baseStatus(),
    inspectedTarget: true,
    setupPending: false,
    summaryContext: {
      draft: {
        neuralMode: 'latest_compatible',
        neuralModelId: '310.9.16',
        mfgMode: 'x2',
        runtimeStack: 'baseline-310.9.1',
      },
      setupPending: false,
    },
  });
  assert.equal(modelChanged.items[0].diff, undefined);
  assert.deepEqual(modelChanged.items[1].diff, { before: '310.8.SF-v2', after: '310.9.16' });
  assert.equal(modelChanged.items[2].diff, undefined);

  const toggledOff = buildSetupSummary({
    exe,
    target: exe,
    activeRoute: 'native',
    installed: 'native',
    details: baseDetails(),
    status: baseStatus(),
    inspectedTarget: true,
    setupPending: false,
    summaryContext: {
      draft: {
        neuralMode: 'off',
        neuralModelId: '310.8.SF-v2',
        mfgMode: 'off',
        runtimeStack: 'baseline-310.9.1',
      },
      setupPending: false,
    },
  });
  assert.deepEqual(toggledOff.items[1].diff, { before: '310.8.SF-v2', after: '关闭' });
  assert.deepEqual(toggledOff.items[2].diff, { before: '2×', after: '关闭' });

  const reverted = buildSetupSummary({
    exe,
    target: exe,
    activeRoute: 'native',
    installed: 'native',
    details: baseDetails(),
    status: baseStatus(),
    inspectedTarget: true,
    setupPending: false,
    summaryContext: {
      draft: null,
      setupPending: false,
    },
  });
  assert.equal(reverted.overallState, 'deployed');
  assert.deepEqual(reverted.items.map(i => i.diff), [undefined, undefined, undefined]);
});

test('classic diff stays absent on first deploy, unknown saved values, route switch, or exe switch', () => {
  const exe = baseExe();
  const firstDeploy = buildSetupSummary({
    exe,
    target: exe,
    activeRoute: 'native',
    installed: undefined,
    details: baseDetails({ installedRoute: undefined }),
    status: baseStatus({ installedRoute: null, neural: { installed: false, mode: 'off' }, mfg: { currentConfig: { installed: false, mode: 'off' } } }),
    inspectedTarget: true,
    setupPending: true,
    summaryContext: {
      draft: {
        neuralMode: 'latest_compatible',
        neuralModelId: '310.8.SF-v2',
        mfgMode: 'x3',
        runtimeStack: 'baseline-310.9.1',
      },
      setupPending: true,
    },
  });
  assert.deepEqual(firstDeploy.items.map(i => i.diff), [undefined, undefined, undefined]);

  const unknownSaved = buildSetupSummary({
    exe,
    target: exe,
    activeRoute: 'native',
    installed: 'native',
    details: baseDetails(),
    status: baseStatus({
      neural: { installed: true },
      mfg: { currentConfig: { installed: true } },
    }),
    inspectedTarget: true,
    setupPending: false,
    summaryContext: {
      draft: {
        neuralMode: 'latest_compatible',
        neuralModelId: '310.9.16',
        mfgMode: 'x4',
        runtimeStack: 'baseline-310.9.1',
      },
      setupPending: false,
    },
  });
  assert.deepEqual(unknownSaved.items.map(i => i.diff), [undefined, undefined, undefined]);

  const routeSwitched = buildSetupSummary({
    exe,
    target: exe,
    activeRoute: 'feeder',
    installed: 'native',
    details: baseDetails(),
    status: baseStatus(),
    inspectedTarget: true,
    setupPending: true,
    summaryContext: {
      draft: {
        neuralMode: 'latest_compatible',
        neuralModelId: '310.9.16',
        mfgMode: 'x4',
        runtimeStack: 'baseline-310.9.1',
      },
      setupPending: true,
    },
  });
  assert.deepEqual(routeSwitched.items.map(i => i.diff), [undefined, undefined, undefined]);
});

test('switching to an uninspected executable never guesses neural or mfg state from another exe', () => {
  const altExe = baseExe({
    path: 'D:\\Games\\Demo\\Alt\\game.exe',
    rel: 'Alt\\game.exe',
    api: 'dxgi',
    apiLabel: 'DirectX 11',
    hasNativeDlss: false,
    hasNativeDlssFg: false,
  });
  const result = buildSetupSummary({
    exe: altExe,
    target: altExe,
    activeRoute: 'feeder',
    installed: undefined,
    details: baseDetails(),
    status: baseStatus(),
    inspectedTarget: false,
    setupPending: true,
    summaryContext: {
      draft: {
        neuralMode: 'latest_compatible',
        neuralModelId: '310.8.SF-v2',
        mfgMode: 'x2',
        runtimeStack: 'baseline-310.9.1',
      },
      setupPending: true,
    },
  });

  assert.equal(result.overallState, 'draft');
  assert.equal(result.items[0].value, 'Feeder 采集（ReShade）');
  assert.equal(result.items[0].state, 'draft');
  assert.equal(result.items[1].value, '尚未检测该程序');
  assert.equal(result.items[1].state, 'unknown');
  assert.equal(result.items[1].diff, undefined);
  assert.equal(result.items[2].value, '当前程序不支持');
  assert.equal(result.items[2].state, 'na');
  assert.equal(result.items[2].diff, undefined);
  assert.match(result.sharedRuntime.summary, /Feeder/);
});

test('frame-generation-only route marks neural as unmanaged and reflects real xemfg inputs and draft multiplier', () => {
  const exe = baseExe({
    hasXeMfgDlssSrDx12: true,
    hasXeMfgDx12Upscaler: true,
  });
  const result = buildSetupSummary({
    exe,
    target: exe,
    activeRoute: 'xemfg',
    installed: 'xemfg',
    details: baseDetails({ installedRoute: 'xemfg' }),
    status: baseStatus({
      graphicsRoute: {
        route: 'xemfg',
        exePath: exe.path,
        filesPresent: true,
        enabled: true,
        dynamic: false,
        multiplier: 2,
      },
    }),
    inspectedTarget: true,
    setupPending: false,
    summaryContext: {
      graphics: { multiplier: 4 },
      setupPending: false,
    },
  });

  assert.equal(result.overallState, 'draft');
  assert.equal(result.items[0].value, '已检出：DLSS 超分 / XeSS / FSR');
  assert.equal(result.items[0].state, 'deployed');
  assert.equal(result.items[1].value, '此路线不管理');
  assert.equal(result.items[1].state, 'na');
  assert.equal(result.items[2].value, 'XeMFG · 固定 4×');
  assert.equal(result.items[2].state, 'draft');
  assert.equal(result.sharedRuntime.usesSharedStack, false);
  assert.match(result.sharedRuntime.summary, /本游戏内/);
});

test('changing only the selected build marks the frame generation summary as pending',()=>{
  for(const [route,graphics] of [['sm86',{buildId:'sm86-043'}],['xemfg',{mfgPackageId:'new'}],['xemfg-optiscaler',{mfgPackageId:''}]]) {
    const exe=baseExe();
    const summary=buildSetupSummary({exe,target:exe,activeRoute:route,installed:route,details:baseDetails({installedRoute:route}),
      status:baseStatus({graphicsRoute:{route,exePath:exe.path,filesPresent:true,engine:'DLSS',enabled:true,multiplier:2}}),
      inspectedTarget:true,setupPending:false,summaryContext:{graphics}});
    assert.equal(summary.items[2].state,'draft',route);
  }
});

test('anr optional neural switch distinguishes deployed off vs draft on', () => {
  const exe = baseExe();
  const status = baseStatus({
    graphicsRoute: {
      route: 'anr',
      exePath: exe.path,
      filesPresent: true,
      multiplier: 6,
      neural: false,
    },
  });
  const deployed = buildSetupSummary({
    exe,
    target: exe,
    activeRoute: 'anr',
    installed: 'anr',
    details: baseDetails({ installedRoute: 'anr' }),
    status,
    inspectedTarget: true,
    setupPending: false,
  });
  assert.equal(deployed.items[1].value, '关闭');
  assert.equal(deployed.items[1].state, 'deployed');

  const drafted = buildSetupSummary({
    exe,
    target: exe,
    activeRoute: 'anr',
    installed: 'anr',
    details: baseDetails({ installedRoute: 'anr' }),
    status,
    inspectedTarget: true,
    setupPending: false,
    summaryContext: { graphics: { neural: true } },
  });
  assert.equal(drafted.overallState, 'draft');
  assert.equal(drafted.items[1].value, '开启（联用 DLSS 神经渲染）');
  assert.equal(drafted.items[1].state, 'draft');
});

test('standalone launcher-protected route reports stock pipeline and per-game readonly shared stack', () => {
  const exe = baseExe({ launcherProtected: true });
  const result = buildSetupSummary({
    exe,
    target: exe,
    activeRoute: 'wuwa-proxy',
    installed: 'wuwa-proxy',
    protectedGame: true,
    details: baseDetails({ launcherProtected: true, installedRoute: 'wuwa-proxy' }),
    status: baseStatus({
      launcherProtected: true,
      installedRoute: 'wuwa-proxy',
      mfg: { currentConfig: { installed: true, mode: 'dynamic' } },
    }),
    inspectedTarget: true,
    setupPending: false,
  });

  assert.equal(result.overallState, 'deployed');
  assert.equal(result.items[0].value, '游戏原版 DLSS 管线（version.dll）');
  assert.equal(result.items[2].value, '动态倍率');
  assert.equal(result.sharedRuntime.usesSharedStack, true);
  assert.match(result.sharedRuntime.summary, /本游戏内共享/);
});

test('buildApiEvidence shows only factual available signals and never fabricates unknown evidence', () => {
  const plain = buildApiEvidence(
    baseExe({ apiOverride: 'auto' }),
    { api: 'dxgi', apiLabel: 'DirectX 12' },
  );
  assert.deepEqual(plain, { label: 'DirectX 12', evidence: null });

  const overridden = buildApiEvidence(
    baseExe({ apiLabel: 'DirectX 11', apiOverride: 'd3d12', via: 'imports' }),
    { api: 'dxgi', apiLabel: 'DirectX 12' },
  );
  assert.deepEqual(overridden, {
    label: 'DirectX 12',
    evidence: '手动指定（原检测：DirectX 11）',
  });

  const multiChoice = buildApiEvidence(
    baseExe({
      via: 'engine-module:bin/renderer.dll',
      apiChoices: [
        { api: 'dxgi', label: 'DirectX 12' },
        { api: 'vulkan', label: 'Vulkan' },
      ],
    }),
    { api: 'dxgi', apiLabel: 'DirectX 12' },
  );
  assert.deepEqual(multiChoice, {
    label: 'DirectX 12',
    evidence: '检测来源：引擎模块 bin/renderer.dll · 其他可选 API：Vulkan',
  });

  const undetected = buildApiEvidence(
    baseExe({ api: '', apiLabel: '', via: 'undetected' }),
    { api: '', apiLabel: '' },
  );
  assert.deepEqual(undetected, {
    label: '未知',
    evidence: '未从文件自动检出',
  });
});

test('describeRouteSharedRuntimes explicitly scopes every classic and optional route to this game', () => {
  for (const route of ['native', 'feeder', 'renodx', 'optiscaler', 'encore', 'sm86', 'anr', 'xemfg', 'optifg']) {
    const info = describeRouteSharedRuntimes(route, false);
    assert.ok(info, route);
    assert.match(info.summary, /本游戏内/, `${route} should clarify per-game scope`);
  }
  assert.equal(describeRouteSharedRuntimes('optiscaler', false)?.runtimes.join(','), 'nvngx_dlssg.dll');
  assert.equal(describeRouteSharedRuntimes('feeder', false)?.runtimes.join(','), 'nvngx_dlss.dll,Feeder,nvngx_dlssg.dll');
});
