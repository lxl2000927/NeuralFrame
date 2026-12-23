'use strict';
// Offline CI regression tests for the explicit opt-in MFG-Unlocker 1.8.0 scene feed route
// (mfg-scene-feed). Uses only isolated synthetic game directories and PE fixtures;
// requires no real archives, DLL loading, or network access.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { writePe, writeProvider } = require('./fixtures/pe');
const routes = require('../src/shared/install-routes');
const runtimePayload = require('../src/core/runtime-payload');
const presets = require('../src/core/preset-contract');
const engines = require('../src/core/engine-packages');
const catalog = require('../src/core/runtime-catalog.json');
const { ComponentLibrary } = require('../src/core/component-library');
const { ComponentReview } = require('../src/core/component-review');
const backends = require('../src/core/backend-manager');
const optionalGraphics = require('../src/core/optional-graphics');
const sceneFeed = require('../src/core/mfg-scene-feed');

const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const digest = file => sha(fs.readFileSync(file));

function temp(t, prefix = 'nf-scenefeed-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

function makeFakePayload(root) {
  const payloadDir = path.join(root, 'payload');
  const licensePack = catalog.packs.find(p => p.id === 'mfg-license');
  const intelPack = catalog.packs.find(p => p.id === 'xemfg-intel');
  const fakeLicense = Buffer.from('MIT License synthetic test notice');
  const fakeIntel = {};

  for (const item of licensePack.files) {
    const dest = path.join(payloadDir, item.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, fakeLicense);
  }
  const intelSpecs = [];
  for (const item of intelPack.files) {
    const dest = path.join(payloadDir, item.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const data = item.path.endsWith('.dll')
      ? (() => { writePe(dest, { text: path.basename(item.path) }); return fs.readFileSync(dest); })()
      : Buffer.from('synthetic license ' + path.basename(item.path));
    fs.writeFileSync(dest, data);
    fakeIntel[item.path] = { size: data.length, sha256: sha(data) };
    intelSpecs.push({ ...item, size: data.length, sha256: sha(data) });
  }
  return { payloadDir, licenseItem: { ...licensePack.files[0], size: fakeLicense.length, sha256: sha(fakeLicense) }, intelSpecs };
}

// Temporarily patch the catalog entry & engine descriptor metadata in-memory ONLY
// inside this offline test process so full end-to-end transaction/backup/restore
// logic executes without weakening any production hash check.
async function withSynthetic180(t, root, options = {}) {
  const userDataDir = path.join(root, 'profile');
  const { payloadDir, licenseItem, intelSpecs } = makeFakePayload(root);

  const srcDir = path.join(root, 'pkg180-src');
  const dllPath = writePe(path.join(srcDir, 'MFGUnlocker.dll'), { text: 'MFGUnlocker synthetic 1.8.0' });
  const interposerPath = path.join(srcDir, 'RTXMFG-Streamline/sl.interposer.dll');
  writeProvider(interposerPath, ['slInit', 'slShutdown', 'slGetFeatureFunction']);
  // Populate export directory module Name field so strict moduleName check passes.
  {
    const buf = fs.readFileSync(interposerPath);
    buf.writeUInt32LE(0x1000 + 0x180, 0x200 + 12);
    buf.write('sl.interposer.dll', 0x200 + 0x180);
    fs.writeFileSync(interposerPath, buf);
  }
  const lic1Path = path.join(srcDir, 'RTXMFG-Streamline/LICENSE-Streamline.txt');
  const lic2Path = path.join(srcDir, 'RTXMFG-Streamline/Streamline-3rd-party-licenses.md');
  fs.writeFileSync(lic1Path, 'NVIDIA Streamline synthetic license\n');
  fs.writeFileSync(lic2Path, 'Streamline 3rd party synthetic licenses\n');

  const dllBytes = fs.readFileSync(dllPath);
  const streamlineSpecs = [
    { name: 'RTXMFG-Streamline/sl.interposer.dll', path: interposerPath },
    { name: 'RTXMFG-Streamline/LICENSE-Streamline.txt', path: lic1Path },
    { name: 'RTXMFG-Streamline/Streamline-3rd-party-licenses.md', path: lic2Path },
  ].map(({ name, path: file }) => ({ name, size: fs.statSync(file).size, sha256: digest(file) }));

  const noticePack = catalog.packs.find(p => p.id === 'mfg-license');
  const intelPack = catalog.packs.find(p => p.id === 'xemfg-intel');
  const origNotice = noticePack.files[0];
  const origIntel = intelPack.files;
  const origDescribe = engines.describe;
  const origByVersion = engines.byVersion;

  const syntheticMeta = {
    version: '1.8.0',
    size: dllBytes.length,
    sha256: sha(dllBytes),
    verified: true,
    compatible: true,
    recommended: false,
    optionalUpdate: true,
    streamlineFiles: streamlineSpecs,
    capabilities: {
      neuralStrengths: true,
      neuralPresets: true,
      dx11NeuralRendering: true,
      diagnosticLogging: true,
      xeMfgStreamline: true,
      modFolder: true,
      sceneFeed: true,
      sceneFeedStreamline: true,
      xemfgOffFrame: true,
      blockHudless: true,
      optiScalerPluginApi: true,
    },
  };

  noticePack.files[0] = licenseItem;
  intelPack.files = intelSpecs;
  // Also mutate cached module metadata references inside mfg-scene-feed via runtime-catalog object identity
  engines.describe = (component, pkg, ...rest) => {
    if (component === 'mfg-universal') {
      const files = pkg?.files || [];
      const dll = files.find(f => f.rel.toLowerCase() === 'mfgunlocker.dll');
      if (dll && dll.sha256 === syntheticMeta.sha256 && dll.size === syntheticMeta.size) {
        for (const item of files) {
          if (item.rel.toLowerCase() === 'mfgunlocker.dll') continue;
          const spec = streamlineSpecs.find(s => s.name.toLowerCase() === item.rel.replace(/\\/g, '/').toLowerCase());
          if (!spec || spec.size !== item.size || spec.sha256 !== item.sha256) {
            return { ...syntheticMeta, compatible: false, streamlineMismatch: true, reason: '配套文件不一致：' + item.rel };
          }
        }
        const hasAllStreamline = streamlineSpecs.every(spec =>
          files.some(f => f.rel.replace(/\\/g, '/').toLowerCase() === spec.name.toLowerCase() && f.sha256 === spec.sha256 && f.size === spec.size)
        );
        return { ...syntheticMeta, capabilities: { ...syntheticMeta.capabilities, sceneFeedStreamline: hasAllStreamline } };
      }
    }
    return origDescribe.call(engines, component, pkg, ...rest);
  };
  engines.byVersion = (component, version, expectedSha, ...rest) => {
    if (component === 'mfg-universal' && version === '1.8.0' && expectedSha === syntheticMeta.sha256) {
      return { ...syntheticMeta };
    }
    return origByVersion.call(engines, component, version, expectedSha, ...rest);
  };
  t.after(() => {
    noticePack.files[0] = origNotice;
    intelPack.files = origIntel;
    engines.describe = origDescribe;
    engines.byVersion = origByVersion;
  });

  const lib = new ComponentLibrary(userDataDir);
  const pkgFiles = {
    'MFGUnlocker.dll': dllPath,
    ...(options.omitStreamline ? {} : {
      'RTXMFG-Streamline/sl.interposer.dll': interposerPath,
      'RTXMFG-Streamline/LICENSE-Streamline.txt': lic1Path,
      'RTXMFG-Streamline/Streamline-3rd-party-licenses.md': lic2Path,
    }),
  };
  const pkg = await lib.importPackage({ component: 'mfg-universal', version: '1.8.0', files: pkgFiles });
  return { userDataDir, payloadDir, lib, pkg, syntheticMeta, streamlineSpecs, intelSpecs };
}

test('sceneFeedReason gates platforms/APIs strictly and never makes mfg-scene-feed default-recommended', () => {
  const dx11Ok = { bitness: 64, api: 'dxgi', apiLabel: 'DirectX 11', hasNativeDlss: false, hasNativeDlssFg: false, hasGameStreamlineFg: false };
  const dx12Ok = { ...dx11Ok, apiLabel: 'DirectX 12' };
  assert.equal(routes.sceneFeedReason(dx11Ok), null);
  assert.equal(routes.sceneFeedReason(dx12Ok), null);
  assert.ok(routes.componentRoutesFor(dx11Ok).includes('mfg-scene-feed'));
  assert.ok(routes.componentRoutesFor(dx12Ok).includes('mfg-scene-feed'));

  // Never auto-recommended over classic routes OR when it is the ONLY selectable route
  assert.notEqual(routes.availableRecommendation(['feeder', 'mfg-scene-feed'], 'feeder', null).route, 'mfg-scene-feed');
  assert.equal(routes.availableRecommendation(['mfg-scene-feed'], '', '').route, '');
  assert.equal(routes.availableRecommendation(['mfg-scene-feed'], 'mfg-scene-feed', 'any').route, '');
  assert.equal(routes.preferredAvailableRoute(['mfg-scene-feed'], ''), '');
  assert.equal(routes.preferredAvailableRoute(['xemfg', 'mfg-scene-feed'], ''), 'xemfg');
  assert.equal(routes.preferredAvailableRoute(['anr', 'mfg-scene-feed'], ''), 'anr');

  // Strict rejections
  assert.ok(routes.sceneFeedReason({ ...dx12Ok, api: 'vulkan', apiLabel: 'Vulkan' }));
  assert.ok(routes.sceneFeedReason({ ...dx11Ok, api: 'd3d9', apiLabel: 'DirectX 9' }));
  assert.ok(routes.sceneFeedReason({ ...dx11Ok, apiLabel: 'DirectX 10' }));
  assert.ok(routes.sceneFeedReason({ ...dx11Ok, bitness: 32 }));
  assert.ok(routes.sceneFeedReason({ ...dx11Ok, emulator: { key: 'pcsx2', name: 'PCSX2' } }));
  assert.ok(routes.sceneFeedReason({ ...dx11Ok, antiCheatWarning: true }));
  assert.ok(routes.sceneFeedReason({ ...dx11Ok, launcherProtected: true }));
  assert.ok(routes.sceneFeedReason({ ...dx12Ok, hasNativeDlss: true }));
  assert.ok(routes.sceneFeedReason({ ...dx12Ok, hasNativeDlssFg: true }));
  assert.ok(routes.sceneFeedReason({ ...dx12Ok, hasGameStreamlineFg: true }));
  assert.ok(routes.sceneFeedReason({ ...dx12Ok, hasOptiScalerConfig: true }));
  assert.ok(routes.sceneFeedReason({ ...dx12Ok, optiFgHost: true }));
  assert.ok(routes.sceneFeedReason({ ...dx12Ok, xeMfgOptiHost: 'dx12' }));
});

test('runtime-payload requiredPacks, sceneFeedGpuPlan, and preset-contract agree on GPU capability and packs', () => {
  const rtx = { gpuName: 'NVIDIA GeForce RTX 4070', nvidiaPresent: true };
  const amd = { gpuName: 'AMD Radeon RX 7800 XT', nvidiaPresent: false };
  const arc = { gpuName: 'Intel Arc B580', nvidiaPresent: false };
  assert.equal(routes.sceneFeedGpuPlan({ name: rtx.gpuName, nvidiaPresent: rtx.nvidiaPresent }).vendor, 'nvidia');
  assert.equal(routes.sceneFeedGpuPlan({ name: amd.gpuName, nvidiaPresent: amd.nvidiaPresent }).vendor, 'xemfg');
  assert.equal(routes.sceneFeedGpuPlan({ name: arc.gpuName, nvidiaPresent: arc.nvidiaPresent }).vendor, 'xemfg');

  // Unknown, contradictory, or unsupported GPUs are consistently rejected
  for (const bad of [
    { name: 'NVIDIA GeForce GTX 1080', nvidiaPresent: undefined },
    { name: 'NVIDIA GeForce GTX 1080', nvidiaPresent: true },
    { name: '', nvidiaPresent: true },
    { name: '', nvidiaPresent: false },
    { name: 'NVIDIA GeForce RTX 4070', nvidiaPresent: undefined },
    { name: 'NVIDIA GeForce RTX 4070', nvidiaPresent: false },
    { name: 'AMD Radeon RX 7800 XT', nvidiaPresent: true },
    { name: 'AMD Radeon RX 7800 XT', nvidiaPresent: undefined },
    { name: 'Intel UHD Graphics 630', nvidiaPresent: false },
    { name: 'AMD Radeon RX 580', nvidiaPresent: false },
  ]) {
    const plan = routes.sceneFeedGpuPlan(bad);
    assert.equal(plan.vendor, null, JSON.stringify(bad));
    assert.ok(plan.reason, JSON.stringify(bad));
    assert.equal(routes.routeGpuReason('mfg-scene-feed', bad), plan.reason);
  }

  assert.deepEqual(
    runtimePayload.requiredPacks({ route: 'mfg-scene-feed', config: rtx }),
    ['mfg-license'],
  );
  assert.deepEqual(
    runtimePayload.requiredPacks({ route: 'mfg-scene-feed', config: amd }),
    ['mfg-license', 'xemfg-intel'],
  );
  assert.deepEqual(
    runtimePayload.requiredPacks({ route: 'mfg-scene-feed', config: arc }),
    ['mfg-license', 'xemfg-intel'],
  );
  assert.deepEqual(
    runtimePayload.requiredPacks({ route: 'mfg-scene-feed', config: { ...amd, graphics: { intelPackageId: 'a'.repeat(64) } } }),
    ['mfg-license'],
  );
  // Contradictory/unknown GPU must NEVER request Intel XeSS packs for NVIDIA or vice versa
  assert.deepEqual(
    runtimePayload.requiredPacks({ route: 'mfg-scene-feed', config: { gpuName: 'NVIDIA GeForce GTX 1080', nvidiaPresent: undefined } }),
    ['mfg-license'],
  );

  const preset = presets.createPreset({
    name: 'Scene Feed RTX',
    gameName: 'Synthetic DX11',
    route: 'mfg-scene-feed',
    settings: { graphics: { mfgPackageId: 'b'.repeat(64), multiplier: 4 } },
  });
  const parsed = presets.parsePreset(presets.encodePreset(preset));
  assert.equal(parsed.route, 'mfg-scene-feed');
  assert.equal(parsed.settings.graphics.mfgPackageId, 'b'.repeat(64));
  assert.equal(parsed.settings.graphics.multiplier, 4);
  assert.throws(() => presets.createPreset({
    name: 'Bad', gameName: 'G', route: 'mfg-scene-feed', settings: { graphics: { multiplier: 7 } },
  }));
});

test('mfg-scene-feed backend installs RTX Streamline path on DX11/DX12, supports preview/drift/reapply/restore, and preserves player files', async t => {
  const root = temp(t);
  const env = await withSynthetic180(t, root);
  const gameDir = path.join(root, 'GameDX11');
  const exePath = writePe(path.join(gameDir, 'game.exe'), { text: 'D3D11CreateDevice' });
  fs.writeFileSync(path.join(gameDir, 'player.txt'), 'keep me');

  // Preview mode must not write files
  const reviews = new ComponentReview(env.userDataDir);
  const opts = {
    gameDir, exePath, payloadDir: env.payloadDir, userDataDir: env.userDataDir,
    nvidiaPresent: true, gpuName: 'NVIDIA GeForce RTX 4080',
    route: 'mfg-scene-feed', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 11',
    target: { hasNativeDlss: false, hasNativeDlssFg: false, hasGameStreamlineFg: false },
    graphics: { mfgPackageId: env.pkg.id },
  };
  const plan = await reviews.run(gameDir, { kind: 'enhanced', config: opts }, () => backends.install(opts));
  assert.equal(fs.existsSync(path.join(gameDir, 'version.dll')), false);
  assert.equal(fs.existsSync(path.join(gameDir, 'RTXMFG-Streamline')), false);

  // Post-preview external modification to a tracked/target file rejects before writing
  fs.writeFileSync(path.join(gameDir, 'version.dll'), 'external tool appeared');
  await assert.rejects(
    reviews.run(gameDir, { kind: 'enhanced', config: opts }, () => backends.install(opts), plan.preview.token),
  );
  assert.equal(fs.readFileSync(path.join(gameDir, 'version.dll'), 'utf8'), 'external tool appeared');
  fs.unlinkSync(path.join(gameDir, 'version.dll'));

  // Fresh preview & apply succeeds
  const plan2 = await reviews.run(gameDir, { kind: 'enhanced', config: opts }, () => backends.install(opts));
  await reviews.run(gameDir, { kind: 'enhanced', config: opts }, () => backends.install(opts), plan2.preview.token);
  assert.equal(digest(path.join(gameDir, 'version.dll')), env.syntheticMeta.sha256);
  assert.ok(fs.existsSync(path.join(gameDir, 'MFG-Unlocker-LICENSE.txt')));
  for (const spec of env.streamlineSpecs) {
    assert.equal(digest(path.join(gameDir, spec.name)), spec.sha256);
  }
  assert.equal(fs.existsSync(path.join(gameDir, 'RTXMFG-XeSS')), false);
  const controlFile = path.join(gameDir, 'MFG-Unlocker/RTXMFG-Universal.json');
  assert.ok(fs.existsSync(controlFile));

  const inspected = optionalGraphics.inspect(gameDir, backends.readManifest(gameDir), env.userDataDir);
  assert.equal(inspected.route, 'mfg-scene-feed');
  assert.equal(inspected.vendor, 'nvidia');
  assert.equal(inspected.streamlineInstalled, true);
  assert.equal(inspected.xeMfgInstalled, false);
  assert.equal(inspected.filesPresent, true);
  assert.equal(inspected.providerVersion, '1.8.0');

  // Reapply with multiplier preserves unrelated user control fields
  const currentJson = JSON.parse(fs.readFileSync(controlFile, 'utf8'));
  fs.writeFileSync(controlFile, JSON.stringify({ ...currentJson, userFlag: true }) + '\n');
  await backends.install({ ...opts, graphics: { mfgPackageId: env.pkg.id, multiplier: 4 } });
  const updatedJson = JSON.parse(fs.readFileSync(controlFile, 'utf8'));
  assert.equal(updatedJson.userFlag, true);
  assert.equal(updatedJson.multiplier, 4);
  assert.equal(updatedJson.followGame, false);
  assert.equal(updatedJson.mode, 'fixed');

  // Restore removes owned files while preserving player files and userFlag
  await backends.restore(gameDir);
  assert.equal(fs.existsSync(path.join(gameDir, 'version.dll')), false);
  assert.equal(fs.existsSync(path.join(gameDir, 'RTXMFG-Streamline/sl.interposer.dll')), false);
  assert.equal(fs.readFileSync(path.join(gameDir, 'player.txt'), 'utf8'), 'keep me');
  assert.equal(JSON.parse(fs.readFileSync(controlFile, 'utf8')).userFlag, true);
});

test('scene feed restores edited root JSON once, keeps player fields and rejects a stale restore preview', async t => {
  const root = temp(t);
  const env = await withSynthetic180(t, root);
  const gameDir = path.join(root, 'EditedSceneFeed');
  const exePath = writePe(path.join(gameDir, 'game.exe'), { text: 'D3D11CreateDevice' });
  const opts = {
    gameDir, exePath, payloadDir: env.payloadDir, userDataDir: env.userDataDir,
    nvidiaPresent: true, gpuName: 'NVIDIA GeForce RTX 4080',
    route: 'mfg-scene-feed', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 11',
    target: { hasNativeDlss: false, hasNativeDlssFg: false, hasGameStreamlineFg: false },
    graphics: { mfgPackageId: env.pkg.id, multiplier: 3 },
  };
  const original = path.join(gameDir, 'RTXMFG-Universal.json');
  const moved = path.join(gameDir, 'MFG-Unlocker/RTXMFG-Universal.json');
  const initial = { followGame: true, mode: 'follow', multiplier: 1, user: 73 };
  fs.writeFileSync(original, JSON.stringify(initial) + '\r\n');
  await backends.install(opts);
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(moved, JSON.stringify({ ...read(moved), user: 91 }));
  await backends.install({ ...opts, graphics: { ...opts.graphics, multiplier: 4 } });
  const reviews = new ComponentReview(env.userDataDir);
  const request = { kind: 'restore' };
  const work = () => backends.restore(gameDir);
  const plan = await reviews.run(gameDir, request, work);
  assert.deepEqual(plan.preview.conflicts, []);
  assert.equal(fs.existsSync(original), false);
  fs.writeFileSync(moved, JSON.stringify({ ...read(moved), user: 93 }));
  await assert.rejects(reviews.run(gameDir, request, work, plan.preview.token), { code: 'errPreviewChanged' });
  assert.equal(read(moved).user, 93);
  assert.equal(fs.existsSync(original), false);
  const next = await reviews.run(gameDir, request, work);
  await reviews.run(gameDir, request, work, next.preview.token);
  assert.deepEqual(read(original), { ...initial, user: 93 });
  assert.equal(fs.existsSync(moved), false);
  assert.equal(fs.existsSync(path.join(gameDir, 'version.dll')), false);
  await backends.install(opts);
  assert.equal(read(moved).user, 93);
  await work();
  assert.equal(fs.existsSync(moved), false);
  assert.deepEqual(read(original), { ...initial, user: 93 });
});

test('mfg-scene-feed AMD/Intel path deploys RTXMFG-XeSS and NEVER installs NVIDIA RTXMFG-Streamline', async t => {
  const root = temp(t);
  const env = await withSynthetic180(t, root, { omitStreamline: true });
  const gameDir = path.join(root, 'GameAMD');
  const exePath = writePe(path.join(gameDir, 'game.exe'), { text: 'D3D12CreateDevice' });

  const opts = {
    gameDir, exePath, payloadDir: env.payloadDir, userDataDir: env.userDataDir,
    nvidiaPresent: false, gpuName: 'AMD Radeon RX 7800 XT',
    route: 'mfg-scene-feed', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12',
    target: { hasNativeDlss: false, hasNativeDlssFg: false, hasGameStreamlineFg: false },
    graphics: { mfgPackageId: env.pkg.id, multiplier: 3 },
  };
  await backends.install(opts);
  assert.equal(digest(path.join(gameDir, 'version.dll')), env.syntheticMeta.sha256);
  assert.equal(fs.existsSync(path.join(gameDir, 'RTXMFG-Streamline')), false, 'must NEVER deploy NVIDIA Streamline on AMD/Intel');
  for (const spec of env.intelSpecs) {
    assert.equal(digest(path.join(gameDir, 'RTXMFG-XeSS', path.basename(spec.path))), spec.sha256);
  }
  const inspected = optionalGraphics.inspect(gameDir, backends.readManifest(gameDir), env.userDataDir);
  assert.equal(inspected.vendor, 'xemfg');
  assert.equal(inspected.streamlineInstalled, false);
  assert.equal(inspected.xeMfgInstalled, true);
  assert.equal(inspected.multiplier, 3);
  assert.equal(inspected.enabled, true);

  // Switching vendor without restoring first must fail closed
  await assert.rejects(backends.install({
    ...opts, nvidiaPresent: true, gpuName: 'NVIDIA GeForce RTX 4070',
  }), /其他显卡路径/);

  await backends.restore(gameDir);
  assert.equal(fs.existsSync(path.join(gameDir, 'version.dll')), false);
  assert.equal(fs.existsSync(path.join(gameDir, 'RTXMFG-XeSS/libxess_fg.dll')), false);
});

test('mfg-scene-feed fails closed on missing/tampered companions, foreign same-name files, native DLSS, conflicts, and non-1.8.0 packages', async t => {
  const root = temp(t);
  const env = await withSynthetic180(t, root);
  const baseDir = path.join(root, 'GameGuard');
  const baseExe = writePe(path.join(baseDir, 'game.exe'), { text: 'D3D11CreateDevice' });
  const baseOpts = {
    gameDir: baseDir, exePath: baseExe, payloadDir: env.payloadDir, userDataDir: env.userDataDir,
    nvidiaPresent: true, gpuName: 'NVIDIA GeForce RTX 4090',
    route: 'mfg-scene-feed', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 11',
    target: { hasNativeDlss: false, hasNativeDlssFg: false, hasGameStreamlineFg: false },
    graphics: { mfgPackageId: env.pkg.id },
  };

  // Missing mfgPackageId
  await assert.rejects(backends.install({ ...baseOpts, graphics: {} }), /明确选择/);
  // Invalid mfgPackageId
  await assert.rejects(backends.install({ ...baseOpts, graphics: { mfgPackageId: 'not-a-hash' } }), /明确选择/);
  // Intel packageId forbidden on NVIDIA path
  await assert.rejects(backends.install({ ...baseOpts, graphics: { mfgPackageId: env.pkg.id, intelPackageId: 'c'.repeat(64) } }), /不需选择 Intel/);

  // Real filesystem DLSS detection blocks even if caller spoofs hasNativeDlss: false
  const dlssDir = path.join(root, 'GameWithDlss');
  const dlssExe = writePe(path.join(dlssDir, 'game.exe'), { text: 'D3D12CreateDevice' });
  writePe(path.join(dlssDir, 'nvngx_dlss.dll'), { version: '310.1.0.0' });
  await assert.rejects(backends.install({
    ...baseOpts, gameDir: dlssDir, exePath: dlssExe, apiLabel: 'DirectX 12',
    target: { hasNativeDlss: false, hasNativeDlssFg: false, hasGameStreamlineFg: false },
  }), /原生 DLSS/);

  // Foreign same-name RTXMFG-Streamline/sl.interposer.dll blocks before writing version.dll
  const foreignDir = path.join(root, 'GameForeignSl');
  const foreignExe = writePe(path.join(foreignDir, 'game.exe'), { text: 'D3D11CreateDevice' });
  fs.mkdirSync(path.join(foreignDir, 'RTXMFG-Streamline'));
  fs.writeFileSync(path.join(foreignDir, 'RTXMFG-Streamline/sl.interposer.dll'), 'foreign user dll');
  await assert.rejects(backends.install({
    ...baseOpts, gameDir: foreignDir, exePath: foreignExe,
  }), /RTXMFG-Streamline/);
  assert.equal(fs.existsSync(path.join(foreignDir, 'version.dll')), false);

  // OptiScaler config conflict
  const optiDir = path.join(root, 'GameOpti');
  const optiExe = writePe(path.join(optiDir, 'game.exe'), { text: 'D3D12CreateDevice' });
  fs.writeFileSync(path.join(optiDir, 'OptiScaler.ini'), '[FrameGen]\n');
  await assert.rejects(backends.install({
    ...baseOpts, gameDir: optiDir, exePath: optiExe, apiLabel: 'DirectX 12',
  }), /OptiScaler/);

  // Package without RTXMFG-Streamline fails closed on NVIDIA RTX
  const noSlRoot = temp(t, 'nf-nosl-');
  const noSlEnv = await withSynthetic180(t, noSlRoot, { omitStreamline: true });
  await assert.rejects(backends.install({
    ...baseOpts, userDataDir: noSlEnv.userDataDir, payloadDir: noSlEnv.payloadDir,
    graphics: { mfgPackageId: noSlEnv.pkg.id },
  }), /RTXMFG-Streamline/);
  assert.equal(fs.existsSync(path.join(baseDir, 'version.dll')), false);

  // Tampered library file fails closed before writing
  const libFile = path.join(env.userDataDir, 'component-library-v1/packages', env.pkg.id, 'RTXMFG-Streamline/LICENSE-Streamline.txt');
  fs.writeFileSync(libFile, 'tampered!');
  await assert.rejects(backends.install(baseOpts), /已变化|指纹|损坏|不匹配/);
  assert.equal(fs.existsSync(path.join(baseDir, 'version.dll')), false);

  // Helper export check
  assert.equal(sceneFeed.ROUTE, 'mfg-scene-feed');
});

test('mfg-scene-feed enforces real scan veto (32-bit/Vulkan stale config), preview->apply EXE swap, GPU guards, xemfgFrames=1 Off, and migration parity', async t => {
  const root = temp(t, 'nf-sf-veto-');
  const env = await withSynthetic180(t, root);
  const dllOnlyRoot = temp(t, 'nf-sf-dllonly-');
  const dllOnlyEnv = await withSynthetic180(t, dllOnlyRoot, { omitStreamline: true });

  // Package completeness metadata: full 4-file 1.8.0 has sceneFeedStreamline=true, DLL-only has sceneFeedStreamline=false
  assert.equal(engines.describe('mfg-universal', env.pkg, env.userDataDir).capabilities.sceneFeedStreamline, true);
  const dllOnlyDesc = engines.describe('mfg-universal', dllOnlyEnv.pkg, dllOnlyEnv.userDataDir);
  assert.equal(dllOnlyDesc.compatible, true);
  assert.equal(dllOnlyDesc.capabilities.sceneFeed, true);
  assert.equal(dllOnlyDesc.capabilities.sceneFeedStreamline, false);

  const makeOpts = (dir, exe, extra = {}) => ({
    gameDir: dir, exePath: exe, payloadDir: env.payloadDir, userDataDir: env.userDataDir,
    nvidiaPresent: true, gpuName: 'NVIDIA GeForce RTX 4070',
    route: 'mfg-scene-feed', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12',
    target: { hasNativeDlss: false, hasNativeDlssFg: false, hasGameStreamlineFg: false },
    graphics: { mfgPackageId: env.pkg.id },
    ...extra,
  });

  // 1a. Stale 64-bit DX12 config when real EXE on disk is 32-bit -> vetoed with zero writes
  const dir32 = path.join(root, 'Stale32');
  const exe32 = writePe(path.join(dir32, 'game.exe'), { bitness: 32, text: 'D3D12CreateDevice' });
  await assert.rejects(backends.install(makeOpts(dir32, exe32)), /64 位/);
  assert.equal(fs.existsSync(path.join(dir32, 'version.dll')), false);

  // 1b. Stale 64-bit DX12 config (and forced apiOverride='d3d12') when real EXE is Vulkan -> vetoed with zero writes
  const dirVk = path.join(root, 'StaleVk');
  const exeVk = writePe(path.join(dirVk, 'game.exe'), { text: 'vulkan-1.dll\0vkCreateInstance\0' });
  await assert.rejects(backends.install(makeOpts(dirVk, exeVk)), /DirectX 11 或 DirectX 12/);
  await assert.rejects(backends.install(makeOpts(dirVk, exeVk, { apiOverride: 'd3d12' })), /DirectX 11 或 DirectX 12/);
  assert.equal(fs.existsSync(path.join(dirVk, 'version.dll')), false);

  // 1c. Preview -> apply when EXE is replaced between preview and commit (both Vulkan swap & different DX12 EXE)
  const dirSwap = path.join(root, 'ExeSwap');
  const exeSwap = writePe(path.join(dirSwap, 'game.exe'), { text: 'D3D12CreateDevice v1' });
  const reviews = new ComponentReview(env.userDataDir);
  const swapOpts = makeOpts(dirSwap, exeSwap);
  const plan1 = await reviews.run(dirSwap, { kind: 'enhanced', config: swapOpts }, () => backends.install(swapOpts));
  writePe(exeSwap, { text: 'D3D12CreateDevice v2 changed binary' });
  await assert.rejects(
    reviews.run(dirSwap, { kind: 'enhanced', config: swapOpts }, () => backends.install(swapOpts), plan1.preview.token),
    /已变化|重新/,
  );
  assert.equal(fs.existsSync(path.join(dirSwap, 'version.dll')), false);

  const plan2 = await reviews.run(dirSwap, { kind: 'enhanced', config: swapOpts }, () => backends.install(swapOpts));
  writePe(exeSwap, { bitness: 32, text: 'D3D12CreateDevice' });
  await assert.rejects(
    reviews.run(dirSwap, { kind: 'enhanced', config: swapOpts }, () => backends.install(swapOpts), plan2.preview.token),
    /64 位/,
  );
  assert.equal(fs.existsSync(path.join(dirSwap, 'version.dll')), false);

  // 2. GPU rejection before writing: GTX 1080 (nvidiaPresent=undefined), empty gpuName (nvidiaPresent=true), contradictory vendor
  const dirGpu = path.join(root, 'GpuChecks');
  const exeGpu = writePe(path.join(dirGpu, 'game.exe'), { text: 'D3D12CreateDevice' });
  await assert.rejects(backends.install(makeOpts(dirGpu, exeGpu, { gpuName: 'NVIDIA GeForce GTX 1080', nvidiaPresent: undefined })), /RTX 20|不支持/);
  await assert.rejects(backends.install(makeOpts(dirGpu, exeGpu, { gpuName: '', nvidiaPresent: true })), /未识别到具体显卡型号/);
  await assert.rejects(backends.install(makeOpts(dirGpu, exeGpu, { gpuName: 'AMD Radeon RX 7800 XT', nvidiaPresent: true })), /冲突/);
  assert.equal(fs.existsSync(path.join(dirGpu, 'version.dll')), false);

  // 3. v1.8.0 xemfgFrames=1 (Off) on AMD/Intel scene feed: inspect -> reconfigure 3x -> restore preserves custom user key
  const dirOff = path.join(root, 'OffSceneFeed');
  const exeOff = writePe(path.join(dirOff, 'game.exe'), { text: 'D3D12CreateDevice' });
  const amdOpts = makeOpts(dirOff, exeOff, { gpuName: 'AMD Radeon RX 7800 XT', nvidiaPresent: false });
  await backends.install(amdOpts);
  const modCfg = path.join(dirOff, 'MFG-Unlocker/RTXMFG-Universal.json');
  const savedCfg = JSON.parse(fs.readFileSync(modCfg, 'utf8'));
  fs.writeFileSync(modCfg, JSON.stringify({ ...savedCfg, xemfgFrames: 1, user: 2 }));
  const offState = optionalGraphics.inspect(dirOff, backends.readManifest(dirOff), env.userDataDir);
  assert.equal(offState.error, undefined);
  assert.equal(offState.enabled, false);
  assert.equal(offState.multiplier, null);
  await backends.install({ ...amdOpts, graphics: { mfgPackageId: env.pkg.id, multiplier: 3 } });
  const after3x = JSON.parse(fs.readFileSync(modCfg, 'utf8'));
  assert.equal(after3x.xemfgFrames, 3);
  assert.equal(after3x.user, 2);
  await backends.restore(dirOff);
  assert.equal(JSON.parse(fs.readFileSync(modCfg, 'utf8')).user, 2);

  // 4. Migration parity on mfg-scene-feed: pre-existing root JSON direct restore, dual-path refusal, recreated root protection
  const dirMig = path.join(root, 'MigSceneFeed');
  const exeMig = writePe(path.join(dirMig, 'game.exe'), { text: 'D3D11CreateDevice' });
  const rootCfg = path.join(dirMig, 'RTXMFG-Universal.json');
  const modCfgMig = path.join(dirMig, 'MFG-Unlocker/RTXMFG-Universal.json');
  const rawRoot = '{"followGame":true,"mode":"follow","multiplier":1,"user":73}\r\n';
  fs.writeFileSync(rootCfg, rawRoot);
  await backends.install(makeOpts(dirMig, exeMig, { apiLabel: 'DirectX 11' }));
  assert.equal(fs.existsSync(rootCfg), false);
  assert.equal(JSON.parse(fs.readFileSync(modCfgMig, 'utf8')).user, 73);
  await backends.restore(dirMig);
  assert.equal(fs.readFileSync(rootCfg, 'utf8'), rawRoot);
  assert.equal(fs.existsSync(modCfgMig), false);

  // Recreated root after install: reapply refuses, restore preserves recreated file
  await backends.install(makeOpts(dirMig, exeMig, { apiLabel: 'DirectX 11' }));
  const recreated = '{"followGame":true,"mode":"follow","multiplier":1,"recreated":88}\n';
  fs.writeFileSync(rootCfg, recreated);
  await assert.rejects(backends.install(makeOpts(dirMig, exeMig, { apiLabel: 'DirectX 11', graphics: { mfgPackageId: env.pkg.id, multiplier: 4 } })), /同时检测到/);
  await backends.restore(dirMig);
  assert.equal(fs.readFileSync(rootCfg, 'utf8'), recreated);

  // 5. UI ini direct-restore parity and preview-after-change protection on mfg-scene-feed
  const dirUi = path.join(root, 'UiSceneFeed');
  const exeUi = writePe(path.join(dirUi, 'game.exe'), { text: 'D3D11CreateDevice' });
  const rootUi = path.join(dirUi, 'RTX40MFG-UI.ini');
  const modUi = path.join(dirUi, 'MFG-Unlocker/RTX40MFG-UI.ini');
  const rawUi = '[Menu]\r\nAlwaysVisible=1\r\n; player comment\r\n';
  fs.writeFileSync(rootUi, rawUi);
  const uiOpts = makeOpts(dirUi, exeUi, { apiLabel: 'DirectX 11' });
  const uiPlan = await reviews.run(dirUi, { kind: 'enhanced', config: uiOpts }, () => backends.install(uiOpts));
  // External edit to root RTX40MFG-UI.ini after preview must abort before writing
  fs.writeFileSync(rootUi, rawUi + 'Drifted=1\r\n');
  await assert.rejects(
    reviews.run(dirUi, { kind: 'enhanced', config: uiOpts }, () => backends.install(uiOpts), uiPlan.preview.token),
    /已变化|重新/,
  );
  assert.equal(fs.existsSync(modUi), false);
  fs.writeFileSync(rootUi, rawUi);
  const uiPlan2 = await reviews.run(dirUi, { kind: 'enhanced', config: uiOpts }, () => backends.install(uiOpts));
  await reviews.run(dirUi, { kind: 'enhanced', config: uiOpts }, () => backends.install(uiOpts), uiPlan2.preview.token);
  assert.equal(fs.existsSync(rootUi), false);
  assert.equal(fs.readFileSync(modUi, 'utf8'), rawUi);
  await backends.restore(dirUi);
  assert.equal(fs.readFileSync(rootUi, 'utf8'), rawUi);
  assert.equal(fs.existsSync(modUi), false);
});

test('combined entry & inspectCombinedStatus clear DX11 UNSUPPORTED_API_FOR_MFG only for 64-bit DX11 mfg-scene-feed without hiding real conflicts', async t => {
  const root = temp(t, 'nf-sf-combined-');
  const env = await withSynthetic180(t, root);
  const combined = require('../src/core/combined-manager');
  const guards = require('../src/core/install-guards');

  let activeGpu = 'NVIDIA GeForce RTX 4070';
  let activeNvidia = true;
  t.mock.method(guards, 'queryNvidiaSmi', async () => {
    if (!activeNvidia) throw new Error('no NVIDIA');
    return `${activeGpu}, 590.00, 12288, 1024, 11264, 200, 225`;
  });
  t.mock.method(guards, 'displayAdapters', async () => ({ name: activeGpu, nvidiaPresent: activeNvidia }));
  t.mock.method(guards, 'assertGameClosed', async () => {});

  const cases = [
    { name: 'RTX-DX11', gpu: 'NVIDIA GeForce RTX 4070', nvidia: true, api11: true, expectedPacks: ['mfg-license'] },
    { name: 'AMD-DX11', gpu: 'AMD Radeon RX 7800 XT', nvidia: false, api11: true, expectedPacks: ['mfg-license', 'xemfg-intel'] },
    { name: 'Intel-DX12', gpu: 'Intel Arc B580', nvidia: false, api11: false, expectedPacks: ['mfg-license', 'xemfg-intel'] },
  ];

  for (const item of cases) {
    activeGpu = item.gpu;
    activeNvidia = item.nvidia;
    const hardware = await combined.detectHardwareEnvironment(true);
    assert.equal(hardware.gpu.name, item.gpu);

    const gameDir = path.join(root, item.name);
    const exePath = writePe(path.join(gameDir, 'bin/game.exe'), { text: item.api11 ? 'D3D11CreateDevice' : 'D3D12CreateDevice' });
    const bin = path.dirname(exePath);

    // Before installing mfg-scene-feed on DX11, classic inspection MUST still flag UNSUPPORTED_API_FOR_MFG
    if (item.api11) {
      const pre = await combined.inspectCombinedStatus(gameDir, { userDataDir: env.userDataDir, payloadDir: env.payloadDir, exePath, detectedHardware: hardware });
      assert.ok(pre.mfg.conflicts.some(c => c.code === 'UNSUPPORTED_API_FOR_MFG'), item.name + ': classic DX11 must retain UNSUPPORTED_API_FOR_MFG');
    }

    const cfg = {
      route: 'mfg-scene-feed',
      userDataDir: env.userDataDir,
      payloadDir: env.payloadDir,
      exePath,
      graphics: { mfgPackageId: env.pkg.id, multiplier: 3 },
    };
    const requirePayload = async req => {
      assert.deepEqual(runtimePayload.requiredPacks(req), item.expectedPacks);
    };
    const review = new ComponentReview(env.userDataDir);
    const request = { kind: 'enhanced', config: cfg };
    const run = () => combined.applyCombinedConfiguration(gameDir, { ...cfg, requirePayload });
    const { preview } = await review.run(gameDir, request, run);
    assert.deepEqual(preview.conflicts, []);
    assert.equal((await review.run(gameDir, request, run, preview.token)).ok, true);

    const status = await combined.inspectCombinedStatus(gameDir, { userDataDir: env.userDataDir, payloadDir: env.payloadDir, exePath, detectedHardware: hardware });
    assert.equal(status.graphicsRoute.route, 'mfg-scene-feed');
    assert.equal(status.graphicsRoute.filesPresent, true);
    assert.equal(status.graphicsRoute.providerVersion, '1.8.0');
    assert.equal(status.mfg.currentConfig.mode, 'x3');
    assert.equal(status.mfg.currentConfig.multiplier, 3);
    assert.equal(status.mfg.status, 'experimental');
    assert.equal(status.diagnostics.combinedStatus, 'experimental');
    assert.notEqual(status.diagnostics.combinedStatus, 'verified');
    assert.equal(status.mfg.conflicts.some(c => c.code === 'UNSUPPORTED_API_FOR_MFG'), false);
    assert.equal(status.diagnostics.dllConflicts.some(c => c.code === 'UNSUPPORTED_API_FOR_MFG'), false);

    // Reapply via combined entry -> 4x
    assert.equal((await combined.applyCombinedConfiguration(gameDir, { ...cfg, graphics: { multiplier: 4 }, requirePayload })).ok, true);
    const after4x = await combined.inspectCombinedStatus(gameDir, { userDataDir: env.userDataDir, payloadDir: env.payloadDir, exePath, detectedHardware: hardware });
    assert.equal(after4x.mfg.currentConfig.mode, 'x4');
    assert.equal(after4x.diagnostics.combinedStatus, 'experimental');

    // Real conflict (e.g., third-party dlssg_to_fsr3 hijack DLL) MUST NOT be hidden on DX11 mfg-scene-feed!
    if (item.name === 'RTX-DX11') {
      const hijack = path.join(bin, 'dlssg_to_fsr3_amd_is_better.dll');
      fs.writeFileSync(hijack, 'fake');
      const conflicted = await combined.inspectCombinedStatus(gameDir, { userDataDir: env.userDataDir, payloadDir: env.payloadDir, exePath, detectedHardware: hardware });
      assert.ok(conflicted.mfg.conflicts.some(c => c.code === 'CONFLICT_DLSSG_TO_FSR3'));
      assert.ok(conflicted.diagnostics.dllConflicts.some(c => c.code === 'CONFLICT_DLSSG_TO_FSR3'));
      assert.equal(conflicted.diagnostics.combinedStatus, 'incompatible');
      fs.unlinkSync(hijack);

      // A different DX11 EXE in the same directory must NOT inherit the mfg-scene-feed DX11 exception!
      const otherExe = writePe(path.join(bin, 'other.exe'), { text: 'D3D11CreateDevice' });
      const otherStatus = await combined.inspectCombinedStatus(gameDir, { userDataDir: env.userDataDir, payloadDir: env.payloadDir, exePath: otherExe, detectedHardware: hardware });
      assert.equal(otherStatus.graphicsRoute, null);
      assert.ok(otherStatus.mfg.conflicts.some(c => c.code === 'UNSUPPORTED_API_FOR_MFG'));
      assert.equal(otherStatus.mfg.status, 'incompatible');
      fs.unlinkSync(otherExe);
    }

    // AMD/Intel 1.8.0 xemfgFrames=1 (Off) inspects cleanly via combined status
    if (!item.nvidia) {
      const modCfg = path.join(bin, 'MFG-Unlocker/RTXMFG-Universal.json');
      fs.writeFileSync(modCfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(modCfg, 'utf8')), xemfgFrames: 1 }));
      const offStatus = await combined.inspectCombinedStatus(gameDir, { userDataDir: env.userDataDir, payloadDir: env.payloadDir, exePath, detectedHardware: hardware });
      assert.equal(offStatus.mfg.currentConfig.mode, 'off');
      assert.equal(offStatus.mfg.currentConfig.multiplier, null);
    }

    await backends.restore(gameDir);
    assert.equal(fs.existsSync(path.join(bin, 'version.dll')), false);
  }
});
