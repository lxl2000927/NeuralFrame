'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { writePe } = require('./fixtures/pe');
const { zip } = require('./fixtures/component-zip');
const payload = require('./fixtures/payload');
const engines = require('../src/core/engine-packages');
const policy = require('../src/core/component-patch-policy');
const cfgPaths = require('../src/core/mfg-config-paths');
const { ComponentLibrary } = require('../src/core/component-library');
const { ComponentReview } = require('../src/core/component-review');
const { unpack, mapFiles } = require('../src/core/component-archive');
const mfg = require('../src/core/mfg-manager');
const wuwa = require('../src/core/wuthering-waves');
const xemfg = require('../src/core/xemfg');
const apply = require('../src/core/apply');
const backends = require('../src/core/backend-manager');
const { RuntimeStatus, parseMfgStatus } = require('../src/core/runtime-status');
const diagnostics = require('../src/core/diagnostics');

const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const digest = (file, alg = 'sha256') => crypto.createHash(alg).update(fs.readFileSync(file)).digest('hex');

function temp(t, prefix = 'nf-mfg180-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test('engine metadata registers v1.8.0 and v1.8.1 as optional, keeps v1.7.2 recommended, and isolates 1.8.x patch policy', () => {
  const rec = engines.recommended('mfg-universal');
  assert.equal(rec.version, '1.7.2');
  assert.equal(rec.recommended, true);

  const v173 = engines.byVersion('mfg-universal', '1.7.3');
  assert.equal(v173.optionalUpdate, true);
  assert.equal(!!v173.capabilities.modFolder, false);

  const v180 = engines.identify('mfg-universal', 'a47812c928da82cb759a4bb1da013d8a6cb3ccbbe75115b362f7b681f072f795');
  assert.equal(v180.version, '1.8.0');
  assert.equal(v180.compatible, true);
  assert.equal(v180.recommended, false);
  assert.equal(v180.optionalUpdate, true);
  assert.equal(v180.size, 18035712);
  assert.equal(v180.archiveSha256, 'c8a63cc6a20f42398d264d2af706adb47127389059e6ff4f0d64b71511e4189f');
  assert.equal(v180.capabilities.modFolder, true);
  assert.equal(v180.capabilities.sceneFeed, true);
  assert.equal(v180.capabilities.blockHudless, true);
  assert.equal(v180.capabilities.xeMfgStreamline, true);
  assert.equal(v180.capabilities.diagnosticLogging, true);
  assert.equal(v180.streamlineFiles.length, 3);

  const v181 = engines.identify('mfg-universal', '9e2173a119684b0352f3390cd762905239ffcc23ad52b1011949700c5d1e8fa7');
  assert.equal(v181.version, '1.8.1');
  assert.equal(v181.compatible, true);
  assert.equal(v181.recommended, false);
  assert.equal(v181.optionalUpdate, true);
  assert.equal(v181.size, 18609664);
  assert.equal(v181.archiveSha256, '76c935760981f9870f63d5d0295ae75d4eeb69c97ccc6bdfc32fcdfab414fd1a');
  assert.equal(v181.capabilities.modFolder, true);
  assert.equal(v181.capabilities.sceneFeed, true);
  assert.equal(v181.capabilities.sceneFeedStreamline, true);
  assert.equal(v181.capabilities.xemfgOffFrame, true);
  assert.equal(v181.capabilities.blockHudless, true);
  assert.equal(v181.capabilities.xeMfgStreamline, true);
  assert.equal(v181.capabilities.diagnosticLogging, true);
  assert.equal(v181.streamlineFiles.length, 3);
  assert.equal(engines.describe('mfg-universal', {
    provider: 'universal', tag: 'v1.8.1', name: 'MFGUnlocker-v1.8.1.zip', sha256: v181.archiveSha256,
  }).version, '1.8.1');

  for (const v18 of [v180, v181]) {
    // Tampered DLL rejected even when archiveSha256 matches v1.8.x
    assert.equal(engines.describe('mfg-universal', {
      archiveSha256: v18.archiveSha256,
      files: [{ rel: 'MFGUnlocker.dll', sha256: 'f'.repeat(64), size: v18.size }],
    }).compatible, false, v18.version);

    // Valid v1.8.x DLL with valid Streamline companions passes and sets sceneFeedStreamline=true
    const goodFiles = [
      { rel: 'MFGUnlocker.dll', sha256: v18.sha256, size: v18.size },
      ...v18.streamlineFiles.map(item => ({ rel: item.name, sha256: item.sha256, size: item.size })),
    ];
    const goodDesc = engines.describe('mfg-universal', { files: goodFiles });
    assert.equal(goodDesc.compatible, true, v18.version);
    assert.equal(goodDesc.capabilities.sceneFeedStreamline, true, v18.version);
    assert.equal(goodDesc.capabilities.xemfgOffFrame, true, v18.version);

    // Local DLL-only v1.8.x package stays compatible for regular routes / AMD-Intel, but marks sceneFeedStreamline=false
    const dllOnlyDesc = engines.describe('mfg-universal', {
      files: [{ rel: 'MFGUnlocker.dll', sha256: v18.sha256, size: v18.size }],
    });
    assert.equal(dllOnlyDesc.compatible, true, v18.version);
    assert.equal(dllOnlyDesc.capabilities.sceneFeed, true, v18.version);
    assert.equal(dllOnlyDesc.capabilities.sceneFeedStreamline, false, v18.version);

    // Tampered Streamline interposer rejected
    const badFiles = goodFiles.map(f => f.rel.endsWith('sl.interposer.dll') ? { ...f, sha256: '0'.repeat(64) } : f);
    const badDesc = engines.describe('mfg-universal', { files: badFiles });
    assert.equal(badDesc.compatible, false, v18.version);
    assert.equal(badDesc.streamlineMismatch, true, v18.version);
  }
  assert.equal(Boolean(rec.capabilities.xemfgOffFrame), false);

  // v1.7.2 rejects attached RTXMFG-Streamline files
  const v172Bad = engines.describe('mfg-universal', {
    files: [
      { rel: 'MFGUnlocker.dll', sha256: rec.sha256, size: rec.size },
      { rel: v180.streamlineFiles[0].name, sha256: v180.streamlineFiles[0].sha256, size: v180.streamlineFiles[0].size },
    ],
  });
  assert.equal(v172Bad.compatible, false);
  assert.equal(v172Bad.streamlineMismatch, true);

  const mkCandidate = ver => ({
    provider: 'universal',
    component: 'mfg-universal',
    repo: 'dashdogy/MFG-Unlocker',
    tag: 'v' + ver,
    name: `MFGUnlocker-v${ver}.zip`,
    url: `https://github.com/dashdogy/MFG-Unlocker/releases/download/v${ver}/MFGUnlocker-v${ver}.zip`,
    sha256: 'a'.repeat(64),
    size: 1000,
  });
  // Pinned releases (1.7.3, 1.8.0, 1.8.1) and cross-branch releases (1.6.9, 1.9.0, 2.0.0) are never offered as patches
  for (const ver of ['1.6.9', '1.7.3', '1.8.0', '1.8.1', '1.9.0', '2.0.0']) {
    assert.equal(policy.offer(mkCandidate(ver)), null, ver);
  }
  // Future 1.8.x patches (1.8.2+) match the dedicated 1.8.1-anchored rule, never inheriting 1.7.x
  const offer174 = policy.offer(mkCandidate('1.7.4'));
  const offer182 = policy.offer(mkCandidate('1.8.2'));
  assert.equal(offer174.rule.branch, '1.7');
  assert.equal(offer174.rule.anchor, '1.7.3');
  assert.equal(offer182.rule.branch, '1.8');
  assert.equal(offer182.rule.anchor, '1.8.1');
  assert.notEqual(offer182.rule.shape, offer174.rule.shape);
  assert.notEqual(offer182.rule.abi, offer174.rule.abi);
  assert.equal(policy.expectedFiles(offer182.rule).length, 4);
  assert.equal(policy.expectedFiles(offer174.rule).length, 1);
});

test('evaluateMfgGpuSupport allows verified 1.7.3, 1.8.0 and 1.8.1 on Turing/Ampere and blocks unverified versions', () => {
  for (const ver of ['1.7.0', '1.7.1', '1.7.2', '1.7.3', '1.8.0', '1.8.0.134', '1.8.1', '1.8.1.72']) {
    const { sha256 } = engines.byVersion('mfg-universal', ver.split('.').slice(0, 3).join('.'));
    const engine = { ...engines.identify('mfg-universal', sha256), version: ver };
    const res = mfg.evaluateMfgGpuSupport('NVIDIA GeForce RTX 3080', '', null, engine, true);
    assert.equal(res.modeBadges.x3.status, 'experimental', ver);
    for (const wrongHash of [undefined, 'f'.repeat(64)]) {
      const unknown = mfg.evaluateMfgGpuSupport('NVIDIA GeForce RTX 3080', '', null, { ...engine, sha256: wrongHash }, true);
      assert.equal(unknown.modeBadges.x3.status, 'incompatible', ver);
    }
  }
  for (const ver of ['1.8.1', '1.8.2', '1.9.0', '2.0.0']) {
    const res = mfg.evaluateMfgGpuSupport('NVIDIA GeForce RTX 3080', '', null,
      { component: 'mfg-universal', verified: true, compatible: true, version: ver }, true);
    assert.equal(res.modeBadges.x3.status, 'incompatible', ver);
  }
});

test('component archive mapFiles preserves Only for games without DLSS/RTXMFG-Streamline optional paths', async t => {
  const root = temp(t);
  const archive = path.join(root, 'MFGUnlocker-test.zip');
  const dll = fs.readFileSync(writePe(path.join(root, 'src.dll'), { bitness: 64, text: 'MFGUnlocker' }));
  const sl = fs.readFileSync(writePe(path.join(root, 'sl.dll'), { bitness: 64, text: 'slInit' }));
  fs.writeFileSync(archive, zip([
    ['MFGUnlocker.dll', dll],
    ['Only for games without DLSS/RTXMFG-Streamline/sl.interposer.dll', sl],
    ['Only for games without DLSS/RTXMFG-Streamline/LICENSE-Streamline.txt', 'MIT license'],
    ['Only for games without DLSS/RTXMFG-Streamline/Streamline-3rd-party-licenses.md', '# Notices'],
  ]));
  const unpacked = path.join(root, 'unpacked');
  await unpack(archive, unpacked);
  const mapped = await mapFiles(unpacked, 'mfg-universal');
  assert.deepEqual(Object.keys(mapped).sort(), [
    'MFGUnlocker.dll',
    'RTXMFG-Streamline/LICENSE-Streamline.txt',
    'RTXMFG-Streamline/Streamline-3rd-party-licenses.md',
    'RTXMFG-Streamline/sl.interposer.dll',
  ]);
  const lib = new ComponentLibrary(path.join(root, 'profile'));
  // Importing optional Streamline files onto an unrecognized DLL leaves it pending (never authorized).
  const pkg = await lib.importPackage({ component: 'mfg-universal', version: '1.8.0', files: mapped });
  assert.equal(lib.compatibility(pkg).kind, 'pending');
  // Package ID depends only on MFGUnlocker.dll, so DLL-only import matches the same ID.
  const dllOnly = await lib.importPackage({ component: 'mfg-universal', version: '1.8.0', files: { 'MFGUnlocker.dll': mapped['MFGUnlocker.dll'] } });
  assert.equal(dllOnly.id, pkg.id);
});

test('MFG menu migration leaves independently edited root and subdirectory files untouched', t => {
  const dir = temp(t, 'nf-ui-two-paths-');
  const local = rel => path.join(dir, rel);
  const rootUi = local(cfgPaths.UI_CONFIG);
  const modUi = local(cfgPaths.MOD_UI_CONFIG);
  fs.mkdirSync(path.dirname(modUi), { recursive: true });
  const rootText = '[Compatibility]\r\nGpuNameOverride=RTX 4090\r\n[Overlay]\r\nToggleKey=120\r\n';
  const modText = '[Diagnostics]\nLogging=1\n[Compatibility]\nRtx30FlipMetering=1\nGpuNameOverride=RTX 5090\n';
  fs.writeFileSync(rootUi, rootText);
  fs.writeFileSync(modUi, modText);
  for (const targetModFolder of [true, false]) {
    assert.throws(() => cfgPaths.planUiMigration({
      local, old: { controlRel: cfgPaths.MOD_CONTROL }, targetModFolder,
    }), /同时检测到/);
    assert.equal(fs.readFileSync(rootUi, 'utf8'), rootText);
    assert.equal(fs.readFileSync(modUi, 'utf8'), modText);
  }
});

test('Wuthering Waves synthetic v1.7.2 -> v1.8.0 migration, switch-back, drift detection, user-file retention and restore', async t => {
  const root = temp(t, 'nf-wuwa-180-');
  const dir = path.join(root, 'Game');
  const gameRoot = path.join(dir, 'Wuthering Waves Game');
  const userDataDir = path.join(root, 'profile');
  const payloadDir = path.join(root, 'packs');
  const exe = writePe(path.join(gameRoot, 'Client/Binaries/Win64/Client-Win64-Shipping.exe'), { text: 'D3D12CreateDevice', size: 131072 });
  fs.writeFileSync(path.join(gameRoot, 'Wuthering Waves.exe'), 'launcher');
  const sr = writePe(path.join(gameRoot, 'Engine/DLSS/nvngx_dlss.dll'), { version: [310, 5, 0, 0] });
  const fg = writePe(path.join(gameRoot, 'Engine/StreamlineCore/nvngx_dlssg.dll'), { version: [310, 6, 0, 0] });
  fs.writeFileSync(path.join(gameRoot, 'LocalGameResources.json'), JSON.stringify({
    resource: [exe, sr, fg].map(f => ({ dest: path.relative(gameRoot, f), size: fs.statSync(f).size, md5: digest(f, 'md5') })),
  }));
  const bin = path.dirname(exe);
  const src172 = writePe(path.join(payloadDir, 'v172.dll'), { text: 'MFGUnlocker 1.7.2', version: [1, 7, 2, 0] });
  const src180 = writePe(path.join(payloadDir, 'v180.dll'), { text: 'MFGUnlocker 1.8.0', version: [1, 8, 0, 134] });
  const h172 = digest(src172), h180 = digest(src180);
  const pkg172 = '1'.repeat(64), pkg180 = '2'.repeat(64);
  const map = new Map([
    [pkg172, { version: '1.7.2', sha256: h172, size: fs.statSync(src172).size, filePath: src172, packageId: pkg172,
      verified: true, compatible: true, recommended: true, capabilities: { neuralStrengths: true, diagnosticLogging: true, xeMfgStreamline: true } }],
    [pkg180, { version: '1.8.0', sha256: h180, size: fs.statSync(src180).size, filePath: src180, packageId: pkg180,
      verified: true, compatible: true, recommended: false, capabilities: { neuralStrengths: true, diagnosticLogging: true, xeMfgStreamline: true, modFolder: true } }],
  ]);
  const byHash = new Map([[h172, map.get(pkg172)], [h180, map.get(pkg180)]]);
  t.mock.method(engines, 'resolve', async ({ packageId }) => map.get(packageId || pkg172));
  t.mock.method(engines, 'identify', (component, hash) => component === 'mfg-universal' && byHash.get(hash) || { verified: false, compatible: false, capabilities: {} });

  const scan = { chosen: { path: exe, bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12' } };
  const reviews = new ComponentReview(userDataDir);
  const rootControl = path.join(bin, 'RTXMFG-Universal.json');
  const modControl = path.join(bin, 'MFG-Unlocker', 'RTXMFG-Universal.json');
  const rootUi = path.join(bin, 'RTX40MFG-UI.ini');
  const modUi = path.join(bin, 'MFG-Unlocker', 'RTX40MFG-UI.ini');
  const userPreset = path.join(bin, 'MFG-Unlocker', 'RTXMFG-Dlss5Presets.txt');

  // 1. Install 1.7.2
  await wuwa.configure(dir, gameRoot, scan, { payloadDir, userDataDir, mfgMode: 'x3', mfgPackageId: pkg172,
    mfgAdvanced: { diagnosticLogging: true } }, () => {});
  assert.ok(fs.existsSync(rootControl));
  assert.ok(fs.existsSync(rootUi));
  assert.equal(fs.existsSync(modControl), false);
  const data172 = JSON.parse(fs.readFileSync(rootControl, 'utf8'));
  fs.writeFileSync(rootControl, JSON.stringify({ ...data172, customUserKey: 'keep-me' }));
  fs.writeFileSync(rootUi, fs.readFileSync(rootUi, 'utf8') + '[Compatibility]\r\nGpuNameOverride=RTX 4090\r\n');

  // 2. Preview upgrade 1.7.2 -> 1.8.0 and test post-preview change rejection
  const upgradeCfg = { payloadDir, userDataDir, mfgMode: 'x4', mfgPackageId: pkg180, mfgAdvanced: { diagnosticLogging: false } };
  const upgradeWork = () => wuwa.configure(dir, gameRoot, scan, upgradeCfg, () => {});
  const plan = await reviews.run(dir, { kind: 'enhanced', config: upgradeCfg }, upgradeWork);
  assert.equal(fs.existsSync(modControl), false, 'preview must not write');
  fs.writeFileSync(rootControl, JSON.stringify({ ...data172, customUserKey: 'drifted' }));
  await assert.rejects(reviews.run(dir, { kind: 'enhanced', config: upgradeCfg }, upgradeWork, plan.preview.token), /变化|重新预览/);

  // 3. Re-preview and commit upgrade 1.7.2 -> 1.8.0
  const plan2 = await reviews.run(dir, { kind: 'enhanced', config: upgradeCfg }, upgradeWork);
  await reviews.run(dir, { kind: 'enhanced', config: upgradeCfg }, upgradeWork, plan2.preview.token);
  assert.equal(fs.existsSync(rootControl), false, 'stale root control must be removed so v1.8.0 does not overwrite MFG-Unlocker/');
  assert.equal(fs.existsSync(rootUi), false, 'stale root UI ini must be merged and removed');
  assert.equal(fs.existsSync(path.join(bin, 'RTXMFG-Streamline')), false, 'WuWa must NOT install RTXMFG-Streamline');
  const data180 = JSON.parse(fs.readFileSync(modControl, 'utf8'));
  assert.equal(data180.multiplier, 4);
  assert.equal(data180.customUserKey, 'drifted');
  const ini = require('../src/core/feeder-config');
  const ui180 = fs.readFileSync(modUi, 'utf8');
  assert.equal(ini.getIni(ui180, 'Diagnostics', 'Logging'), '0');
  assert.equal(ini.getIni(ui180, 'Compatibility', 'GpuNameOverride'), 'RTX 4090');

  // Repeated apply is idempotent and keeps v1.8.0 folder intact
  await wuwa.configure(dir, gameRoot, scan, { payloadDir, userDataDir, mfgMode: 'x4' }, () => {});
  assert.equal(JSON.parse(fs.readFileSync(modControl, 'utf8')).customUserKey, 'drifted');
  assert.equal(fs.existsSync(rootControl), false);

  // User creates another file inside MFG-Unlocker/ (must survive switch-back and restore!)
  fs.writeFileSync(userPreset, 'user-preset-data');

  // Inspect reads v1.8.0 MFG-Unlocker/ path accurately
  const status180 = wuwa.inspectProxy(bin, backends.readManifest(dir), userDataDir);
  assert.equal(status180.mfg.version, '1.8.0');
  assert.equal(status180.mfg.mode, 'x4');
  assert.equal(status180.mfg.controlRel, 'MFG-Unlocker/RTXMFG-Universal.json');
  assert.equal(status180.mfg.advanced.diagnosticLogging, false);

  // 4. Switch back 1.8.0 -> 1.7.2: preserves settings & userPreset, syncs back to root
  await wuwa.configure(dir, gameRoot, scan, { payloadDir, userDataDir, mfgMode: 'x2', mfgPackageId: pkg172 }, () => {});
  assert.equal(fs.existsSync(modControl), false);
  assert.equal(fs.existsSync(modUi), false);
  assert.equal(fs.readFileSync(userPreset, 'utf8'), 'user-preset-data');
  assert.equal(JSON.parse(fs.readFileSync(rootControl, 'utf8')).multiplier, 2);
  assert.equal(JSON.parse(fs.readFileSync(rootControl, 'utf8')).customUserKey, 'drifted');
  assert.equal(ini.getIni(fs.readFileSync(rootUi, 'utf8'), 'Compatibility', 'GpuNameOverride'), 'RTX 4090');

  // 5. Switch to 1.8.0 again and fully restore
  await wuwa.configure(dir, gameRoot, scan, { payloadDir, userDataDir, mfgMode: 'x3', mfgPackageId: pkg180 }, () => {});
  assert.ok(await apply.restore(dir));
  assert.equal(fs.existsSync(path.join(bin, 'version.dll')), false);
  assert.equal(fs.existsSync(modControl), false);
  assert.equal(fs.existsSync(modUi), false);
  assert.equal(fs.existsSync(rootControl), false);
  assert.equal(fs.existsSync(rootUi), false);
  assert.equal(fs.readFileSync(userPreset, 'utf8'), 'user-preset-data', 'unrelated user files inside MFG-Unlocker/ must survive restore');
});

test('XeMFG standalone migrates control file between root and MFG-Unlocker/ across v1.7.2 <-> v1.8.0 without installing RTXMFG-Streamline', async t => {
  const root = temp(t, 'nf-xemfg-180-');
  const gameDir = path.join(root, 'game');
  const exePath = writePe(path.join(gameDir, 'bin/game.exe'), { text: 'D3D12CreateDevice' });
  const bin = path.dirname(exePath);
  const fakePayload = path.join(root, 'payload');
  const catalog = require('../src/core/runtime-catalog.json');
  const writeFake = (pack, item, bytes) => {
    const dest = path.join(fakePayload, item.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
    return { size: bytes.length, sha256: sha(bytes) };
  };
  const mfgPack = catalog.packs.find(p => p.id === 'mfg-universal');
  const licPack = catalog.packs.find(p => p.id === 'mfg-license');
  const intelPack = catalog.packs.find(p => p.id === 'xemfg-intel');
  const savedItems = [];
  const patchItem = (item, bytes) => {
    savedItems.push({ item, size: item.size, sha256: item.sha256 });
    Object.assign(item, writeFake(null, item, bytes));
  };
  t.after(() => { for (const s of savedItems) Object.assign(s.item, { size: s.size, sha256: s.sha256 }); });
  patchItem(mfgPack.files[0], fs.readFileSync(writePe(path.join(root, 'v172.dll'), { text: 'MFGUnlocker 1.7.2', version: [1, 7, 2, 0] })));
  patchItem(licPack.files[0], Buffer.from('MIT test license'));
  for (const item of intelPack.files) patchItem(item, Buffer.from('intel-fixture-' + path.basename(item.path)));

  const src180 = writePe(path.join(root, 'v180.dll'), { text: 'MFGUnlocker 1.8.0', version: [1, 8, 0, 134] });
  const h180 = digest(src180), s180 = fs.statSync(src180).size;
  const pkg180 = '3'.repeat(64);
  const info180 = { version: '1.8.0', sha256: h180, size: s180, filePath: src180, packageId: pkg180,
    verified: true, compatible: true, recommended: false, capabilities: { xeMfgStreamline: true, modFolder: true } };
  const h172 = mfgPack.files[0].sha256;
  const info172 = { version: '1.7.2', sha256: h172, size: mfgPack.files[0].size,
    verified: true, compatible: true, recommended: true, capabilities: { xeMfgStreamline: true } };
  const origXe = engines.xeMfgSelection, origByVer = engines.byVersion, origId = engines.identify;
  t.mock.method(engines, 'xeMfgSelection', async id => id === pkg180 ? info180 : origXe(id));
  t.mock.method(engines, 'byVersion', (comp, ver, hash, ud) => hash === h180 ? info180 : hash === h172 ? info172 : origByVer(comp, ver, hash, ud));
  t.mock.method(engines, 'identify', (comp, hash, ud) => hash === h180 ? info180 : hash === h172 ? info172 : origId(comp, hash, ud));

  const rootControl = path.join(bin, 'RTXMFG-Universal.json');
  const modControl = path.join(bin, 'MFG-Unlocker', 'RTXMFG-Universal.json');
  const options = { gameDir, exePath, payloadDir: fakePayload, userDataDir: path.join(root, 'profile'),
    gpuName: 'AMD Radeon RX 7800 XT', route: 'xemfg', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12',
    target: { hasXeMfgDx12Upscaler: true } };

  // Install 1.7.2 first with custom v1.8-style field
  fs.writeFileSync(rootControl, JSON.stringify({ followGame: true, mode: 'follow', multiplier: 1, xemfgBlockHudless: true, custom: 42 }));
  await backends.install(options);
  assert.ok(fs.existsSync(rootControl));
  assert.equal(fs.existsSync(modControl), false);

  // Upgrade to 1.8.0
  await backends.install({ ...options, graphics: { mfgPackageId: pkg180, multiplier: 4 } });
  assert.equal(fs.existsSync(rootControl), false, 'stale root control must be removed on upgrade');
  assert.equal(fs.existsSync(path.join(bin, 'RTXMFG-Streamline')), false, 'XeMFG must NOT install RTXMFG-Streamline');
  const modData = JSON.parse(fs.readFileSync(modControl, 'utf8'));
  assert.equal(modData.xemfgFrames, 4);
  assert.equal(modData.xemfgBlockHudless, true);
  assert.equal(modData.custom, 42);
  const inspected180 = xemfg.inspect(gameDir, backends.readManifest(gameDir), options.userDataDir);
  assert.equal(inspected180.providerVersion, '1.8.0');
  assert.equal(inspected180.controlRel, 'MFG-Unlocker/RTXMFG-Universal.json');

  // The original receives the edited fields. Only the migrated copy is removed.
  fs.writeFileSync(modControl, JSON.stringify({ ...modData, custom: 99 }));
  const editedReceipt = backends.readManifest(gameDir);
  assert.equal(xemfg.isSharedConfig(gameDir, editedReceipt, path.relative(gameDir, rootControl)), true);
  assert.equal(xemfg.isSharedConfig(gameDir, editedReceipt, path.relative(gameDir, modControl)), false);
  const reviews = new ComponentReview(options.userDataDir);
  const { preview } = await reviews.run(gameDir, { kind: 'restore' }, () => backends.restore(gameDir));
  assert.deepEqual(preview.conflicts, []);
  assert.equal(fs.existsSync(rootControl), false);
  assert.equal(JSON.parse(fs.readFileSync(modControl, 'utf8')).custom, 99);

  // Switch back to recommended 1.7.2
  await backends.install({ ...options, graphics: { mfgPackageId: '', multiplier: 3 } });
  assert.equal(fs.existsSync(modControl), false);
  assert.equal(fs.existsSync(path.join(bin, 'MFG-Unlocker')), false, 'empty MFG-Unlocker folder cleaned up');
  const backData = JSON.parse(fs.readFileSync(rootControl, 'utf8'));
  assert.equal(backData.xemfgFrames, 3);
  assert.equal(backData.custom, 99);

  // Full restore restores the original external root control untouched
  await backends.restore(gameDir);
  assert.deepEqual(JSON.parse(fs.readFileSync(rootControl, 'utf8')),
    { followGame: true, mode: 'follow', multiplier: 1, xemfgBlockHudless: true, custom: 99 });
});

test('runtime-status and diagnostics discover MFG-Unlocker/ protocol 41 status and hashed logs safely', async t => {
  const dir = temp(t, 'nf-status-180-');
  const modDir = path.join(dir, 'MFG-Unlocker');
  fs.mkdirSync(modDir);
  const exe = path.join(dir, 'Game.exe');
  let now = Date.now();
  const proc = { pid: 99, exe, startedAt: new Date(now - 5000).toISOString(), processBirth: '134067000000000099', modules: [], moduleError: null };
  const statusFile = path.join(modDir, 'RTXMFG-Universal.status.json');
  const statusJson = JSON.stringify({
    version: 41, pid: 99, processBirth: proc.processBirth,
    getStateSeen: true, getStateResult: 0, dlssgStatus: 0,
    stateSampleAgeMs: 10, actualFramesPresented: 4, appliedMultiplier: 4, multiplier: 4,
    mode: 'fixed', appliedMode: 'fixed', followGame: false,
  });
  fs.writeFileSync(statusFile, statusJson);
  const logFile = path.join(modDir, 'RTXMFG-game-0123456789abcdef.log');
  fs.writeFileSync(logFile, new Date(now).toISOString() + ' session started\n');

  // parseMfgStatus handles protocol 41 cleanly
  const parsed = parseMfgStatus({ file: statusFile, text: statusJson, mtime: now, size: statusJson.length }, proc, now);
  assert.equal(parsed.state, 'active');
  assert.equal(parsed.providerPresentations, 4);

  const reader = new RuntimeStatus({ scanGame: async () => ({ chosen: { path: exe } }), query: async () => ({ processes: [proc] }), clock: () => now, temp: dir });
  const inspected = await reader.inspect(dir);
  assert.equal(inspected.mfg.state, 'active');
  assert.equal(inspected.mfg.source, statusFile);

  // Diagnostics includes MFG-Unlocker status and hashed log
  const sources = diagnostics.sources({ gameDir: dir, exeDir: dir });
  assert.ok(sources.some(s => s.file === statusFile));
  assert.ok(sources.some(s => s.file === logFile));
});

test('conflict guards detect MFG-Unlocker/RTXMFG-Universal.json across optifg and component-deploy', t => {
  const root = temp(t, 'nf-conflicts-180-');
  const exe = writePe(path.join(root, 'game.exe'), { text: 'D3D12CreateDevice' });
  const modControl = path.join(root, 'MFG-Unlocker', 'RTXMFG-Universal.json');
  fs.mkdirSync(path.dirname(modControl));
  fs.writeFileSync(modControl, '{}');
  const deploy = require('../src/core/component-deploy');
  const targets = deploy.nativeRuntimeTargets({ chosen: { path: exe, bitness: 64 }, dlssFiles: [] }, null);
  assert.equal(targets.size, 0);
});

function createXeMigrationHarness(t) {
  const root = temp(t, 'nf-xemfg-mig-');
  const fakePayload = path.join(root, 'payload');
  const catalog = require('../src/core/runtime-catalog.json');
  const savedItems = [];
  const patchItem = (item, bytes) => {
    const dest = path.join(fakePayload, item.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
    savedItems.push({ item, size: item.size, sha256: item.sha256 });
    Object.assign(item, { size: bytes.length, sha256: sha(bytes) });
  };
  t.after(() => { for (const s of savedItems) Object.assign(s.item, { size: s.size, sha256: s.sha256 }); });
  patchItem(catalog.packs.find(p => p.id === 'mfg-universal').files[0],
    fs.readFileSync(writePe(path.join(root, 'v172.dll'), { text: 'MFGUnlocker 1.7.2', version: [1, 7, 2, 0] })));
  patchItem(catalog.packs.find(p => p.id === 'mfg-license').files[0], Buffer.from('MIT test license'));
  for (const item of catalog.packs.find(p => p.id === 'xemfg-intel').files)
    patchItem(item, Buffer.from('intel-' + path.basename(item.path)));

  const src173 = writePe(path.join(root, 'v173.dll'), { text: 'MFGUnlocker 1.7.3', version: [1, 7, 3, 0] });
  const src180 = writePe(path.join(root, 'v180.dll'), { text: 'MFGUnlocker 1.8.0', version: [1, 8, 0, 134] });
  const pkg173 = '4'.repeat(64), pkg180 = '5'.repeat(64);
  const info173 = { version: '1.7.3', sha256: digest(src173), size: fs.statSync(src173).size, filePath: src173, packageId: pkg173,
    verified: true, compatible: true, recommended: false, capabilities: { xeMfgStreamline: true } };
  const info180 = { version: '1.8.0', sha256: digest(src180), size: fs.statSync(src180).size, filePath: src180, packageId: pkg180,
    verified: true, compatible: true, recommended: false, capabilities: { xeMfgStreamline: true, modFolder: true, xemfgOffFrame: true } };
  const origXe = engines.xeMfgSelection, origByVer = engines.byVersion, origId = engines.identify;
  t.mock.method(engines, 'xeMfgSelection', async id => id === pkg180 ? info180 : id === pkg173 ? info173 : origXe(id));
  t.mock.method(engines, 'byVersion', (c, v, h, ud) => h === info180.sha256 ? info180 : h === info173.sha256 ? info173 : origByVer(c, v, h, ud));
  t.mock.method(engines, 'identify', (c, h, ud) => h === info180.sha256 ? info180 : h === info173.sha256 ? info173 : origId(c, h, ud));

  const userDataDir = path.join(root, 'profile');
  const initialJson = '\n{ "multiplier":1,"mode":"follow", "followGame":true, "custom":72 }\r\n';
  function makeGame(name) {
    const gameDir = path.join(root, name);
    const exePath = writePe(path.join(gameDir, 'bin/game.exe'), { text: 'D3D12CreateDevice' });
    const bin = path.dirname(exePath);
    const base = { gameDir, exePath, payloadDir: fakePayload, userDataDir, gpuName: 'AMD Radeon RX 7800 XT',
      route: 'xemfg', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12', target: { hasXeMfgDx12Upscaler: true } };
    return {
      gameDir, bin, exePath,
      rootCfg: path.join(bin, 'RTXMFG-Universal.json'),
      modCfg: path.join(bin, 'MFG-Unlocker/RTXMFG-Universal.json'),
      rootUi: path.join(bin, 'RTX40MFG-UI.ini'),
      modUi: path.join(bin, 'MFG-Unlocker/RTX40MFG-UI.ini'),
      proxy: path.join(bin, 'version.dll'),
      install: (pkgId, extra = {}) => backends.install({ ...base, graphics: { mfgPackageId: pkgId, ...extra } }),
      restore: () => backends.restore(gameDir),
    };
  }

  return { makeGame, pkg173, pkg180, initialJson, userDataDir };
}

test('XeMFG restore keeps player JSON byte for byte when all managed fields are already gone', async t => {
  const { makeGame, pkg180, initialJson } = createXeMigrationHarness(t);
  for (const moved of [false, true]) {
    const g = makeGame(moved ? 'moved' : 'same');
    const origin = moved ? g.rootCfg : g.modCfg;
    fs.mkdirSync(path.dirname(origin), { recursive: true });
    fs.writeFileSync(origin, initialJson);
    await g.install(pkg180, { multiplier: 3 });
    const edited = initialJson.replace('72', '991');
    fs.writeFileSync(g.modCfg, edited);
    await g.restore();
    assert.equal(fs.readFileSync(origin, 'utf8'), edited);
    assert.equal(fs.existsSync(moved ? g.modCfg : g.rootCfg), false);
  }
});

test('XeMFG edited control returns to the original slot after reapply, downgrade or old receipt recovery', async t => {
  const { makeGame, pkg173, pkg180, initialJson, userDataDir } = createXeMigrationHarness(t);
  for (const scenario of ['direct', 'reapply', 'downgrade', 'legacy']) {
    const g = makeGame(scenario);
    const reverse = scenario === 'downgrade';
    const origin = reverse ? g.modCfg : g.rootCfg;
    const active = reverse ? g.rootCfg : g.modCfg;
    fs.mkdirSync(path.dirname(origin), { recursive: true });
    fs.writeFileSync(origin, initialJson);
    await g.install(pkg180, { multiplier: 3 });
    const modified = { ...JSON.parse(fs.readFileSync(g.modCfg, 'utf8')), custom: 331, xemfgFrames: 5 };
    fs.writeFileSync(g.modCfg, JSON.stringify(modified));
    if (reverse) await g.install(pkg173);
    if (scenario === 'reapply') await g.install(pkg180, { multiplier: 4 });
    if (scenario === 'legacy') {
      const receipt = backends.readManifest(g.gameDir);
      delete receipt.graphicsRoute.control.originRel;
      fs.writeFileSync(path.join(apply.backupRoot(g.gameDir), 'manifest.json'), JSON.stringify(receipt));
    }
    const reviews = new ComponentReview(userDataDir);
    const request = { kind: 'restore' };
    const plan = await reviews.run(g.gameDir, request, g.restore);
    assert.deepEqual(plan.preview.conflicts, []);
    assert.equal(fs.existsSync(origin), false, 'preview wrote a second copy');
    assert.ok(fs.existsSync(active));
    await reviews.run(g.gameDir, request, g.restore, plan.preview.token);
    assert.ok(fs.existsSync(origin), scenario + ': original config location missing');
    assert.equal(fs.existsSync(active), false, scenario + ': duplicate config');
    assert.deepEqual(JSON.parse(fs.readFileSync(origin, 'utf8')),
      { ...JSON.parse(initialJson), custom: 331, xemfgFrames: 5 }, scenario + ': only managed fields should be undone');
    assert.equal(fs.existsSync(g.proxy), false);
    await g.install(pkg180);
    assert.equal(JSON.parse(fs.readFileSync(g.modCfg, 'utf8')).custom, 331);
    await g.restore();
    assert.equal(fs.existsSync(g.modCfg) && fs.existsSync(g.rootCfg), false);
  }
});

test('XeMFG refuses conflicting edits, malformed moved controls and damaged original backups without changing either file', async t => {
  const { makeGame, pkg180, initialJson } = createXeMigrationHarness(t);
  for (const scenario of ['conflict', 'malformed', 'backup']) {
    const g = makeGame(scenario);
    fs.writeFileSync(g.rootCfg, initialJson);
    await g.install(pkg180);
    const edited = scenario === 'malformed' ? '{"unfinished":' :
      JSON.stringify({ ...JSON.parse(fs.readFileSync(g.modCfg, 'utf8')), custom: 319 });
    fs.writeFileSync(g.modCfg, edited);
    if (scenario === 'conflict') fs.writeFileSync(g.rootCfg, '{"multiplier":1,"external":73}');
    if (scenario === 'backup') {
      const receipt = backends.readManifest(g.gameDir);
      const backup = apply.originalPath(g.gameDir, receipt, path.relative(g.gameDir, g.rootCfg));
      fs.appendFileSync(backup, ' ');
    }
    const before = digest(g.proxy);
    await assert.rejects(g.restore(), scenario === 'conflict' ? /同时存在/ : scenario === 'malformed' ? /格式/ : /备份/);
    assert.equal(fs.readFileSync(g.modCfg, 'utf8'), edited);
    if (scenario === 'conflict') assert.equal(fs.readFileSync(g.rootCfg, 'utf8'), '{"multiplier":1,"external":73}');
    else assert.equal(fs.existsSync(g.rootCfg), false);
    assert.equal(digest(g.proxy), before);
    assert.ok(backends.readManifest(g.gameDir));
  }
});

test('XeMFG rechecks migration sources and vacant targets while committing the install', async t => {
  const { makeGame, pkg180, initialJson } = createXeMigrationHarness(t);
  const copy = apply.copyTracked, write = apply.writeTracked;
  let onCopy, onWrite;
  t.mock.method(apply, 'copyTracked', async (...args) => {
    const result = await copy(...args);
    onCopy?.();
    return result;
  });
  t.mock.method(apply, 'writeTracked', async (...args) => {
    const result = await write(...args);
    onWrite?.(args[2]);
    return result;
  });
  for (const [key, after] of [['rootCfg'], ['modCfg'], ['rootUi'], ['modUi'], ['rootCfg', 'modCfg'], ['rootUi', 'modUi']]) {
    const g = makeGame(key + (after || ''));
    fs.writeFileSync(g.rootCfg, initialJson);
    fs.writeFileSync(g.rootUi, '[Menu]\r\nScale=1\r\n');
    const edit = key.endsWith('Ui') ? '[Menu]\r\nScale=2\r\n' : initialJson.replace('72', '456');
    let injected = false;
    function update() {
      if (injected) return;
      injected = true;
      fs.mkdirSync(path.dirname(g[key]), { recursive: true });
      fs.writeFileSync(g[key], edit);
    }
    onCopy = after ? null : update;
    onWrite = file => { if (file === g[after]) update(); };
    await assert.rejects(g.install(pkg180, { multiplier: 3 }), { code: 'errPreviewChanged' });
    assert.ok(injected, key);
    assert.equal(fs.readFileSync(g[key], 'utf8'), edit);
    assert.equal(fs.existsSync(g.proxy), false);
    assert.ok(!backends.readManifest(g.gameDir));
  }
});

test('XeMFG rollback leaves an external edit made after capture in place on install and restore', async t => {
  const { makeGame, pkg180, initialJson } = createXeMigrationHarness(t);
  const journal = require('../src/core/file-journal');
  const capture = journal.capture;
  const edit = initialJson.replace('72', '681');
  let target;
  t.mock.method(journal, 'capture', async (...args) => {
    const result = await capture(...args);
    if (args[1] === target) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, edit);
      target = null;
    }
    return result;
  });
  for (const phase of ['install', 'restore', 'restore-edited']) {
    for (const key of ['modCfg', 'rootCfg', 'proxy']) {
      const g = makeGame(phase + key);
      fs.writeFileSync(g.rootCfg, initialJson);
      const installing = phase === 'install';
      if (!installing) await g.install(pkg180, { multiplier: 3 });
      if (phase === 'restore-edited') {
        fs.writeFileSync(g.modCfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(g.modCfg)), custom: 901 }));
      }
      const before = fs.existsSync(g[key]) ? fs.readFileSync(g[key]) : null;
      target = g[key];
      await assert.rejects(installing ? g.install(pkg180, { multiplier: 3 }) : g.restore());
      assert.equal(target, null, phase + key);
      assert.equal(fs.readFileSync(g[key], 'utf8'), edit);
      assert.equal(Boolean(backends.readManifest(g.gameDir)), !installing);
      assert.equal(journal.hasPendingRecovery(g.gameDir), false);
      // Once the player resolves the conflict, the original receipt remains usable.
      if (before) fs.writeFileSync(g[key], before);
      else fs.unlinkSync(g[key]);
      if (installing) await g.install(pkg180, { multiplier: 3 });
      await g.restore();
      assert.equal(fs.existsSync(g.proxy), false);
      assert.equal(JSON.parse(fs.readFileSync(g.rootCfg)).custom, phase === 'restore-edited' ? 901 : 72);
    }
  }
});

test('XeMFG restores a missing original JSON without duplicating a manually moved file', async t => {
  const { makeGame, pkg180, initialJson } = createXeMigrationHarness(t);
  for (const moved of [false, true]) {
    const g = makeGame('missing-' + moved);
    fs.mkdirSync(path.dirname(g.modCfg), { recursive: true });
    fs.writeFileSync(g.modCfg, initialJson);
    await g.install(pkg180, { multiplier: 3 });
    fs.unlinkSync(g.modCfg);
    if (moved) fs.writeFileSync(g.rootCfg, initialJson.replace('72', '814'));
    await g.restore();
    assert.equal(fs.existsSync(g.modCfg), !moved);
    assert.equal(fs.readFileSync(moved ? g.rootCfg : g.modCfg, 'utf8'), moved ? initialJson.replace('72', '814') : initialJson);
  }
});

test('XeMFG refuses to migrate an oversized or truncated menu on restore without losing the active copy', async t => {
  const { makeGame, pkg180 } = createXeMigrationHarness(t);
  const valid = '[Menu]\r\nScale=1\r\n';
  for (const bytes of [Buffer.alloc(65537, 65), Buffer.from([0xff, 0xfe, 0x61])]) {
    const g = makeGame('bad-menu-' + bytes.length);
    fs.writeFileSync(g.rootUi, valid);
    await g.install(pkg180);
    fs.writeFileSync(g.modUi, bytes);
    await assert.rejects(g.restore(), /UI 配置文件/);
    assert.deepEqual(fs.readFileSync(g.modUi), bytes);
    assert.equal(fs.existsSync(g.rootUi), false);
    assert.ok(backends.readManifest(g.gameDir));
    fs.writeFileSync(g.modUi, valid);
    await g.restore();
    assert.equal(fs.readFileSync(g.rootUi, 'utf8'), valid);
  }
});

test('XeMFG refuses a late external write to a vacant JSON or menu destination', async t => {
  const { makeGame, pkg180, initialJson } = createXeMigrationHarness(t);
  const g = makeGame('late-origin');
  fs.writeFileSync(g.rootCfg, initialJson);
  fs.writeFileSync(g.rootUi, '[Menu]\r\nShow=1\r\n');
  await g.install(pkg180);
  fs.writeFileSync(g.modCfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(g.modCfg, 'utf8')), custom: 219 }));
  fs.appendFileSync(g.modUi, '[Player]\r\nKey=17\r\n');
  const manifest = backends.readManifest(g.gameDir);
  const journal = require('../src/core/file-journal');
  const external = 'other program wrote after the last read';
  for (const [origin, active] of [[g.rootCfg, g.modCfg], [g.rootUi, g.modUi]]) {
    const before = fs.readFileSync(active);
    const rel = path.relative(g.gameDir, origin);
    assert.equal(xemfg.isSharedConfig(g.gameDir, manifest, rel), true);
    // Deterministically inject an external file as the shared restore awaits capture.
    const capture = t.mock.method(journal, 'capture', async (dir, dest) => {
      assert.equal(dir, g.gameDir);
      assert.equal(dest, origin);
      fs.writeFileSync(dest, external, { flag: 'wx' });
    });
    try {
      await assert.rejects(xemfg.restoreSharedConfig(g.gameDir, manifest, rel), /已变化|EEXIST/);
      assert.equal(capture.mock.callCount(), 1);
      assert.equal(fs.readFileSync(origin, 'utf8'), external);
      assert.deepEqual(fs.readFileSync(active), before);
    } finally {
      capture.mock.restore();
    }
  }
});

test('XeMFG migration regression: direct restore, dual-path conflict, recreated root, migrated-root protection, and UI ini roundtrip', async t => {
  const { makeGame, pkg173, pkg180, initialJson, userDataDir } = createXeMigrationHarness(t);
  // Case 1a: direct install of 1.8.0 over existing root JSON -> restore returns exact original root bytes
  const g1 = makeGame('direct-restore');
  fs.writeFileSync(g1.rootCfg, initialJson);
  fs.writeFileSync(path.join(g1.bin, 'readme.mine'), 'unrelated');
  await g1.install(pkg180);
  assert.equal(fs.existsSync(g1.rootCfg), false);
  assert.equal(JSON.parse(fs.readFileSync(g1.modCfg, 'utf8')).custom, 72);
  await g1.restore();
  assert.equal(fs.existsSync(g1.proxy), false);
  assert.equal(fs.existsSync(g1.modCfg), false);
  assert.equal(fs.readFileSync(g1.rootCfg, 'utf8'), initialJson);
  assert.equal(fs.readFileSync(path.join(g1.bin, 'readme.mine'), 'utf8'), 'unrelated');

  // Case 1b: player recreates root JSON AFTER 1.8.0 migration -> restore must NEVER overwrite it
  const g1b = makeGame('restore-keeps-recreated');
  fs.writeFileSync(g1b.rootCfg, initialJson);
  await g1b.install(pkg180);
  const recreated = '{"multiplier":1,"mode":"follow","followGame":true,"recreated":99}\n';
  fs.writeFileSync(g1b.rootCfg, recreated);
  await g1b.restore();
  assert.equal(fs.readFileSync(g1b.rootCfg, 'utf8'), recreated);

  // Case 2: both root and MFG-Unlocker JSON exist simultaneously -> refuse without modifying either
  const g2 = makeGame('dual-paths');
  fs.writeFileSync(g2.rootCfg, initialJson);
  fs.mkdirSync(path.dirname(g2.modCfg), { recursive: true });
  const modContent = '{"multiplier":1,"mode":"follow","followGame":true,"second":44}';
  fs.writeFileSync(g2.modCfg, modContent);
  await assert.rejects(g2.install(pkg180), /同时检测到/);
  assert.equal(fs.readFileSync(g2.rootCfg, 'utf8'), initialJson);
  assert.equal(fs.readFileSync(g2.modCfg, 'utf8'), modContent);

  // Case 3: player recreates root JSON after 1.8.0 is active -> reapply must fail closed
  const g3 = makeGame('recreated-before-reapply');
  await g3.install(pkg180);
  const manualRoot = '{"multiplier":1,"mode":"follow","followGame":true,"manual":5}';
  fs.writeFileSync(g3.rootCfg, manualRoot);
  await assert.rejects(g3.install(pkg180, { multiplier: 6 }), /同时检测到/);
  assert.equal(fs.readFileSync(g3.rootCfg, 'utf8'), manualRoot);

  // Case 4: RTX40MFG-UI.ini migrated to MFG-Unlocker/ by 1.8.0 & edited -> downgrade to 1.7.3 & restore keep edits
  const g4 = makeGame('ui-roundtrip');
  fs.writeFileSync(g4.rootUi, '[Menu]\r\nFoo=old\r\n');
  await g4.install(pkg173);
  await g4.install(pkg180);
  assert.equal(fs.existsSync(g4.rootUi), false);
  assert.equal(fs.readFileSync(g4.modUi, 'utf8'), '[Menu]\r\nFoo=old\r\n');
  fs.writeFileSync(g4.modUi, '[Menu]\r\nFoo=edited\r\n');
  await g4.install(pkg173);
  assert.ok(fs.existsSync(g4.rootUi), 'legacy root RTX40MFG-UI.ini must exist after downgrade');
  assert.equal(fs.existsSync(g4.modUi), false);
  assert.match(fs.readFileSync(g4.rootUi, 'utf8'), /Foo=edited/);
  await g4.restore();
  assert.match(fs.readFileSync(g4.rootUi, 'utf8'), /Foo=edited/);
  assert.equal(fs.existsSync(g4.modUi), false);

  // Case 5a: v1.8.0 xemfgFrames=1 (Off) inspects cleanly, reconfigures to 3x, and restores custom key
  const g5 = makeGame('off-frame-180');
  await g5.install(pkg180);
  fs.writeFileSync(g5.modCfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(g5.modCfg, 'utf8')), xemfgFrames: 1, user: 2 }));
  const offInspect = xemfg.inspect(g5.gameDir, backends.readManifest(g5.gameDir), userDataDir);
  assert.equal(offInspect.error, undefined);
  assert.equal(offInspect.enabled, false);
  assert.equal(offInspect.multiplier, null);
  await g5.install(pkg180, { multiplier: 3 });
  assert.equal(JSON.parse(fs.readFileSync(g5.modCfg, 'utf8')).xemfgFrames, 3);
  assert.equal(JSON.parse(fs.readFileSync(g5.modCfg, 'utf8')).user, 2);
  await g5.restore();
  assert.equal(JSON.parse(fs.readFileSync(g5.modCfg, 'utf8')).user, 2);

  // Case 5b: Downgrading from v1.8.0 Off (xemfgFrames=1) to v1.7.3 translates cleanly to 1.7.3-valid Off
  const g5d = makeGame('off-frame-downgrade');
  await g5d.install(pkg180);
  fs.writeFileSync(g5d.modCfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(g5d.modCfg, 'utf8')), xemfgFrames: 1, keepKey: 9 }));
  await g5d.install(pkg173);
  const downgraded = JSON.parse(fs.readFileSync(g5d.rootCfg, 'utf8'));
  assert.equal(downgraded.xemfgStandalone, 0);
  assert.notEqual(downgraded.xemfgFrames, 1);
  assert.equal(downgraded.keepKey, 9);
  const downInspect = xemfg.inspect(g5d.gameDir, backends.readManifest(g5d.gameDir), userDataDir);
  assert.equal(downInspect.error, undefined);
  assert.equal(downInspect.enabled, false);

  // Case 5c: Legacy 1.7.3 MUST still reject xemfgFrames=1 (never loosen older version validation)
  const g5old = makeGame('off-frame-173-rejected');
  await g5old.install(pkg173);
  fs.writeFileSync(g5old.rootCfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(g5old.rootCfg, 'utf8')), xemfgFrames: 1 }));
  const oldInspect = xemfg.inspect(g5old.gameDir, backends.readManifest(g5old.gameDir), userDataDir);
  assert.match(oldInspect.error || '', /2–6/);

  // Case 6a: Unowned MFG-Unlocker/RTX40MFG-UI.ini stays untouched on fresh 1.7.3 install & restore
  const playerIni = '[Menu]\r\nAlwaysVisible=1\r\n; player comment\r\n[Controls]\r\nBackspace=1\r\n';
  const g6a = makeGame('unowned-mod-ui-legacy');
  fs.mkdirSync(path.dirname(g6a.modUi), { recursive: true });
  fs.writeFileSync(g6a.modUi, playerIni);
  await g6a.install(pkg173);
  assert.equal(fs.existsSync(g6a.rootUi), false, 'fresh 1.7.3 install must not move unowned MFG-Unlocker/RTX40MFG-UI.ini');
  assert.equal(fs.readFileSync(g6a.modUi, 'utf8'), playerIni);
  await g6a.restore();
  assert.equal(fs.existsSync(g6a.rootUi), false);
  assert.equal(fs.readFileSync(g6a.modUi, 'utf8'), playerIni);

  // Case 6b: Both root and MFG-Unlocker UI ini exist before fresh 1.7.3 -> neither overwritten or deleted
  const g6b = makeGame('unowned-both-ui-legacy');
  fs.mkdirSync(path.dirname(g6b.modUi), { recursive: true });
  fs.writeFileSync(g6b.modUi, playerIni);
  fs.writeFileSync(g6b.rootUi, '[Menu]\nAlwaysVisible=0\n');
  await g6b.install(pkg173);
  assert.equal(fs.readFileSync(g6b.modUi, 'utf8'), playerIni);
  assert.equal(fs.readFileSync(g6b.rootUi, 'utf8'), '[Menu]\nAlwaysVisible=0\n');
  await g6b.restore();
  assert.equal(fs.readFileSync(g6b.modUi, 'utf8'), playerIni);
  assert.equal(fs.readFileSync(g6b.rootUi, 'utf8'), '[Menu]\nAlwaysVisible=0\n');

  // Case 6c: Pre-existing root RTX40MFG-UI.ini (with CRLF & comments) migrated by 1.8.0 -> direct restore returns exact original bytes
  const g6c = makeGame('ui-direct-restore-exact');
  fs.writeFileSync(g6c.rootUi, playerIni);
  fs.writeFileSync(g6c.rootCfg, initialJson);
  await g6c.install(pkg180);
  assert.equal(fs.existsSync(g6c.rootUi), false);
  assert.equal(fs.readFileSync(g6c.modUi, 'utf8'), playerIni);
  await g6c.restore();
  assert.equal(fs.readFileSync(g6c.rootUi, 'utf8'), playerIni);
  assert.equal(fs.existsSync(g6c.modUi), false);
  assert.equal(fs.readFileSync(g6c.rootCfg, 'utf8'), initialJson);

  // Case 6d: Pre-existing root RTX40MFG-UI.ini migrated by 1.8.0 -> player edits MFG-Unlocker/RTX40MFG-UI.ini -> direct restore preserves edits at root
  const g6d = makeGame('ui-direct-restore-edited');
  fs.writeFileSync(g6d.rootUi, playerIni);
  await g6d.install(pkg180);
  const editedIni = playerIni + '[Custom]\r\nKey=42\r\n';
  fs.writeFileSync(g6d.modUi, editedIni);
  await g6d.restore();
  assert.equal(fs.readFileSync(g6d.rootUi, 'utf8'), editedIni);
  assert.equal(fs.existsSync(g6d.modUi), false);

  // Case 6e: Both recreated root UI AND edited mod UI on restore -> refuse cleanly without overwriting either
  const g6e = makeGame('ui-restore-conflict-refused');
  fs.writeFileSync(g6e.rootUi, playerIni);
  await g6e.install(pkg180);
  fs.writeFileSync(g6e.modUi, editedIni);
  fs.writeFileSync(g6e.rootUi, '[Menu]\r\nRecreated=1\r\n');
  await assert.rejects(g6e.restore(), /无法安全还原界面设置/);
  assert.equal(fs.readFileSync(g6e.rootUi, 'utf8'), '[Menu]\r\nRecreated=1\r\n');
  assert.equal(fs.readFileSync(g6e.modUi, 'utf8'), editedIni);

  // Case 7a: Pre-existing MFG-Unlocker/RTX40MFG-UI.ini (UTF-16LE with Chinese) survives multi-round 1.8.0 <-> 1.7.3 and restores to exact original path & bytes
  const utf16Ini = Buffer.from('\uFEFF[菜单]\r\nAlwaysVisible=1\r\n; 玩家备注\r\n[Controls]\r\nBackspace=1\r\n', 'utf16le');
  const utf16Edited = Buffer.from('\uFEFF[菜单]\r\nAlwaysVisible=2\r\n; edited\r\n[Controls]\r\nBackspace=1\r\n', 'utf16le');
  for (const [label, seq] of [['down', [pkg180, pkg173]], ['round', [pkg180, pkg173, pkg180]], ['round2', [pkg180, pkg173, pkg180, pkg173]]]) {
    const g7 = makeGame('uiNew-' + label);
    fs.mkdirSync(path.dirname(g7.modUi), { recursive: true });
    fs.writeFileSync(g7.modUi, utf16Ini);
    for (const p of seq) await g7.install(p);
    await g7.restore();
    assert.equal(fs.existsSync(g7.rootUi), false, label + ': root UI must not remain');
    assert.ok(fs.existsSync(g7.modUi), label + ': original MFG-Unlocker UI must survive');
    assert.equal(digest(g7.modUi), sha(utf16Ini), label + ': exact UTF-16LE bytes must be preserved');
  }

  // Case 7b: Root UTF-16LE UI -> 1.8.0 -> edit at MFG-Unlocker -> 1.7.3 -> 1.8.0 -> restore keeps latest edited UTF-16LE bytes at root
  const g7b = makeGame('edited-ui-restore-multiple');
  fs.writeFileSync(g7b.rootUi, utf16Ini);
  await g7b.install(pkg180);
  fs.writeFileSync(g7b.modUi, utf16Edited);
  await g7b.install(pkg173);
  await g7b.install(pkg180);
  await g7b.restore();
  assert.equal(digest(g7b.rootUi), sha(utf16Edited));
  assert.equal(fs.existsSync(g7b.modUi), false);

  // Case 7c: No pre-existing UI -> 1.8.0 -> menu creates MFG-Unlocker UI -> 1.7.3 -> 1.8.0 -> restore preserves menu-created UI
  const g7c = makeGame('menu-created-ui-roundtrip');
  await g7c.install(pkg180);
  fs.writeFileSync(g7c.modUi, utf16Edited);
  await g7c.install(pkg173);
  assert.equal(digest(g7c.rootUi), sha(utf16Edited));
  assert.equal(fs.existsSync(g7c.modUi), false);
  await g7c.install(pkg180);
  assert.equal(digest(g7c.modUi), sha(utf16Edited));
  assert.equal(fs.existsSync(g7c.rootUi), false);
  await g7c.restore();
  assert.equal(digest(g7c.modUi), sha(utf16Edited));
  assert.equal(fs.existsSync(g7c.rootUi), false);
});

test('Wuthering Waves no-index refuses unowned root UI migration before writing while allowing managed upgrades', async t => {
  const root = temp(t, 'nf-wuwa-noindex-ui-');
  const dir = path.join(root, 'Game');
  const gameRoot = path.join(dir, 'Wuthering Waves Game');
  const userDataDir = path.join(root, 'profile');
  const payloadDir = path.join(root, 'packs');
  const exe = writePe(path.join(gameRoot, 'Client/Binaries/Win64/Client-Win64-Shipping.exe'), { text: 'D3D12CreateDevice', size: 131072 });
  fs.writeFileSync(path.join(gameRoot, 'Wuthering Waves.exe'), 'launcher');
  const bin = path.dirname(exe);
  const src173 = writePe(path.join(payloadDir, 'v173.dll'), { text: 'MFGUnlocker 1.7.3', version: [1, 7, 3, 0] });
  const src180 = writePe(path.join(payloadDir, 'v180.dll'), { text: 'MFGUnlocker 1.8.0', version: [1, 8, 0, 134] });
  const pkg173 = '8'.repeat(64), pkg180 = '9'.repeat(64);
  const info173 = { version: '1.7.3', sha256: digest(src173), size: fs.statSync(src173).size, filePath: src173, packageId: pkg173,
    verified: true, compatible: true, recommended: false, capabilities: { neuralStrengths: true, diagnosticLogging: true, xeMfgStreamline: true } };
  const info180 = { version: '1.8.0', sha256: digest(src180), size: fs.statSync(src180).size, filePath: src180, packageId: pkg180,
    verified: true, compatible: true, recommended: false, capabilities: { neuralStrengths: true, diagnosticLogging: true, xeMfgStreamline: true, modFolder: true } };
  t.mock.method(engines, 'resolve', async ({ packageId }) => packageId === pkg180 ? info180 : info173);
  t.mock.method(engines, 'identify', (c, h) => h === info180.sha256 ? info180 : h === info173.sha256 ? info173 : { verified: false, compatible: false, capabilities: {} });

  const scan = { chosen: { path: exe, bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12' } };
  const rootUi = path.join(bin, 'RTX40MFG-UI.ini');
  const modUi = path.join(bin, 'MFG-Unlocker/RTX40MFG-UI.ini');
  const foreignIni = '[Menu]\r\nAlwaysVisible=1\r\n';
  fs.writeFileSync(rootUi, foreignIni);

  // No-index game with unowned root UI: 1.8.0 must refuse before writing anything (no duplicate created)
  await assert.rejects(
    wuwa.configure(dir, gameRoot, scan, { payloadDir, userDataDir, mfgMode: 'x3', mfgPackageId: pkg180 }, () => {}),
    /没有官方资源清单|无法迁移/,
  );
  assert.equal(fs.existsSync(modUi), false);
  assert.equal(fs.existsSync(path.join(bin, 'version.dll')), false);
  assert.equal(fs.readFileSync(rootUi, 'utf8'), foreignIni);

  // Clean managed no-index upgrade & downgrade still succeeds
  fs.unlinkSync(rootUi);
  await wuwa.configure(dir, gameRoot, scan, { payloadDir, userDataDir, mfgMode: 'x3', mfgPackageId: pkg173, mfgAdvanced: { diagnosticLogging: true } }, () => {});
  assert.ok(fs.existsSync(rootUi));
  await wuwa.configure(dir, gameRoot, scan, { payloadDir, userDataDir, mfgMode: 'x4', mfgPackageId: pkg180 }, () => {});
  assert.equal(fs.existsSync(rootUi), false);
  assert.ok(fs.existsSync(modUi));
  await wuwa.configure(dir, gameRoot, scan, { payloadDir, userDataDir, mfgMode: 'x2', mfgPackageId: pkg173 }, () => {});
  assert.ok(fs.existsSync(rootUi));
  assert.equal(fs.existsSync(modUi), false);
  assert.ok(await apply.restore(dir));
  assert.equal(fs.existsSync(rootUi), false);
  assert.equal(fs.existsSync(modUi), false);
});

test('Wuthering Waves 1.8.0 preserves menu-edited MFG-Unlocker/RTXMFG-Universal.json on restore while deleting untouched copies', async t => {
  const root = temp(t, 'nf-wuwa-modctrl-');
  const dir = path.join(root, 'Game');
  const gameRoot = path.join(dir, 'Wuthering Waves Game');
  const userDataDir = path.join(root, 'profile');
  const payloadDir = path.join(root, 'packs');
  const exe = writePe(path.join(gameRoot, 'Client/Binaries/Win64/Client-Win64-Shipping.exe'), { text: 'D3D12CreateDevice', size: 131072 });
  fs.writeFileSync(path.join(gameRoot, 'Wuthering Waves.exe'), 'launcher');
  const sr = writePe(path.join(gameRoot, 'Engine/DLSS/nvngx_dlss.dll'), { version: [310, 5, 0, 0] });
  const fg = writePe(path.join(gameRoot, 'Engine/StreamlineCore/nvngx_dlssg.dll'), { version: [310, 6, 0, 0] });
  fs.writeFileSync(path.join(gameRoot, 'LocalGameResources.json'), JSON.stringify({
    resource: [exe, sr, fg].map(f => ({ dest: path.relative(gameRoot, f), size: fs.statSync(f).size, md5: digest(f, 'md5') })),
  }));
  const bin = path.dirname(exe);
  const src180 = writePe(path.join(payloadDir, 'v180.dll'), { text: 'MFGUnlocker 1.8.0', version: [1, 8, 0, 134] });
  const h180 = digest(src180), pkg180 = '7'.repeat(64);
  const info180 = { version: '1.8.0', sha256: h180, size: fs.statSync(src180).size, filePath: src180, packageId: pkg180,
    verified: true, compatible: true, recommended: false, capabilities: { neuralStrengths: true, diagnosticLogging: true, xeMfgStreamline: true, modFolder: true } };
  t.mock.method(engines, 'resolve', async () => info180);
  t.mock.method(engines, 'identify', (c, h) => h === h180 ? info180 : { verified: false, compatible: false, capabilities: {} });

  const scan = { chosen: { path: exe, bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12' } };
  const modControl = path.join(bin, 'MFG-Unlocker/RTXMFG-Universal.json');
  const modUi = path.join(bin, 'MFG-Unlocker/RTX40MFG-UI.ini');
  const install = () => wuwa.configure(dir, gameRoot, scan, { payloadDir, userDataDir, mfgMode: 'x3', mfgPackageId: pkg180,
    mfgAdvanced: { diagnosticLogging: true } }, () => {});
  await install();
  assert.ok(fs.existsSync(modControl) && fs.existsSync(modUi));
  assert.ok(await apply.restore(dir));
  assert.ok(!fs.existsSync(modControl), 'restore must remove an untouched generated control file');
  assert.ok(!fs.existsSync(modUi), 'restore must remove an untouched generated menu file');
  await install();
  const playerIni = '[Menu]\r\nAlwaysVisible=1\r\n';
  fs.writeFileSync(modUi, playerIni);
  const playerJson = JSON.stringify({ ...JSON.parse(fs.readFileSync(modControl, 'utf8')), customUserKey: 199 }, null, 2) + '\r\n';
  fs.writeFileSync(modControl, playerJson);
  assert.ok(await apply.restore(dir));
  assert.equal(fs.existsSync(path.join(bin, 'version.dll')), false);
  assert.ok(fs.existsSync(modControl), 'restore must preserve the player-edited JSON file');
  assert.ok(fs.existsSync(modUi), 'restore must preserve the player-edited menu file');
  assert.equal(fs.readFileSync(modControl, 'utf8'), playerJson);
  assert.equal(fs.readFileSync(modUi, 'utf8'), playerIni);
});

test('Wuthering Waves refuses dual control JSON files before writing anything', async t => {
  const root = temp(t, 'nf-wuwa-dual-');
  const dir = path.join(root, 'Game');
  const gameRoot = path.join(dir, 'Wuthering Waves Game');
  const userDataDir = path.join(root, 'profile');
  const payloadDir = path.join(root, 'packs');
  const exe = writePe(path.join(gameRoot, 'Client/Binaries/Win64/Client-Win64-Shipping.exe'), { text: 'D3D12CreateDevice', size: 131072 });
  fs.writeFileSync(path.join(gameRoot, 'Wuthering Waves.exe'), 'launcher');
  const sr = writePe(path.join(gameRoot, 'Engine/DLSS/nvngx_dlss.dll'), { version: [310, 5, 0, 0] });
  const fg = writePe(path.join(gameRoot, 'Engine/StreamlineCore/nvngx_dlssg.dll'), { version: [310, 6, 0, 0] });
  fs.writeFileSync(path.join(gameRoot, 'LocalGameResources.json'), JSON.stringify({
    resource: [exe, sr, fg].map(f => ({ dest: path.relative(gameRoot, f), size: fs.statSync(f).size, md5: digest(f, 'md5') })),
  }));
  const bin = path.dirname(exe);
  const src180 = writePe(path.join(payloadDir, 'v180.dll'), { text: 'MFGUnlocker 1.8.0', version: [1, 8, 0, 134] });
  const h180 = digest(src180), pkg180 = '6'.repeat(64);
  const info180 = { version: '1.8.0', sha256: h180, size: fs.statSync(src180).size, filePath: src180, packageId: pkg180,
    verified: true, compatible: true, recommended: false, capabilities: { neuralStrengths: true, diagnosticLogging: true, xeMfgStreamline: true, modFolder: true } };
  t.mock.method(engines, 'resolve', async () => info180);
  t.mock.method(engines, 'identify', (c, h) => h === h180 ? info180 : { verified: false, compatible: false, capabilities: {} });

  const rootControl = path.join(bin, 'RTXMFG-Universal.json');
  const modControl = path.join(bin, 'MFG-Unlocker/RTXMFG-Universal.json');
  fs.writeFileSync(rootControl, '{"followGame":true,"mode":"follow","multiplier":1,"a":1}');
  fs.mkdirSync(path.dirname(modControl), { recursive: true });
  fs.writeFileSync(modControl, '{"followGame":true,"mode":"follow","multiplier":1,"b":2}');
  const scan = { chosen: { path: exe, bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12' } };
  await assert.rejects(wuwa.configure(dir, gameRoot, scan, { payloadDir, userDataDir, mfgMode: 'x4', mfgPackageId: pkg180 }, () => {}), /同时检测到/);
  assert.equal(JSON.parse(fs.readFileSync(rootControl, 'utf8')).a, 1);
  assert.equal(JSON.parse(fs.readFileSync(modControl, 'utf8')).b, 2);
});

function createIndexedWuwaHarness(t, prefix) {
  const root = temp(t, prefix);
  const userDataDir = path.join(root, 'profile');
  const payloadDir = path.join(root, 'packs');
  const src173 = writePe(path.join(payloadDir, 'v173.dll'), { text: 'MFGUnlocker 1.7.3', version: [1, 7, 3, 0] });
  const src180 = writePe(path.join(payloadDir, 'v180.dll'), { text: 'MFGUnlocker 1.8.0', version: [1, 8, 0, 134] });
  const h173 = digest(src173), h180 = digest(src180);
  const pkg173 = 'a'.repeat(64), pkg180 = 'b'.repeat(64);
  const info173 = { version: '1.7.3', sha256: h173, size: fs.statSync(src173).size, filePath: src173, packageId: pkg173,
    verified: true, compatible: true, recommended: false, capabilities: { neuralStrengths: true, diagnosticLogging: true, xeMfgStreamline: true } };
  const info180 = { version: '1.8.0', sha256: h180, size: fs.statSync(src180).size, filePath: src180, packageId: pkg180,
    verified: true, compatible: true, recommended: false, capabilities: { neuralStrengths: true, diagnosticLogging: true, xeMfgStreamline: true, modFolder: true } };
  t.mock.method(engines, 'resolve', async ({ packageId }) => packageId === pkg180 ? info180 : info173);
  t.mock.method(engines, 'identify', (c, h) => h === h180 ? info180 : h === h173 ? info173 : { verified: false, compatible: false, capabilities: {} });

  let n = 0;
  return () => {
    const dir = path.join(root, `Game-${++n}`);
    const gameRoot = path.join(dir, 'Wuthering Waves Game');
    const exe = writePe(path.join(gameRoot, 'Client/Binaries/Win64/Client-Win64-Shipping.exe'), { text: 'D3D12CreateDevice', size: 131072 });
    fs.writeFileSync(path.join(gameRoot, 'Wuthering Waves.exe'), 'launcher');
    const sr = writePe(path.join(gameRoot, 'Engine/DLSS/nvngx_dlss.dll'), { version: [310, 5, 0, 0] });
    const fg = writePe(path.join(gameRoot, 'Engine/StreamlineCore/nvngx_dlssg.dll'), { version: [310, 6, 0, 0] });
    fs.writeFileSync(path.join(gameRoot, 'LocalGameResources.json'), JSON.stringify({
      resource: [exe, sr, fg].map(f => ({ dest: path.relative(gameRoot, f), size: fs.statSync(f).size, md5: digest(f, 'md5') })),
    }));
    const bin = path.dirname(exe);
    const scan = { chosen: { path: exe, bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12' } };
    const reviews = new ComponentReview(userDataDir);
    const deploy = async (ver, mfgMode = 'x3', logging) => {
      const config = {
        payloadDir, userDataDir, mfgMode, mfgPackageId: ver === '1.8.0' ? pkg180 : pkg173,
        ...(logging !== undefined ? { mfgAdvanced: { diagnosticLogging: logging } } : {}),
      };
      const req = { kind: 'enhanced', config };
      const work = () => wuwa.configure(dir, gameRoot, scan, config, () => {});
      const plan = await reviews.run(dir, req, work);
      assert.deepEqual(plan.preview.conflicts, []);
      return reviews.run(dir, req, work, plan.preview.token);
    };
    const restore = async beforeConfirm => {
      const req = { kind: 'restore' };
      const work = () => apply.restore(dir);
      const plan = await reviews.run(dir, req, work);
      assert.deepEqual(plan.preview.conflicts, []);
      beforeConfirm?.();
      return reviews.run(dir, req, work, plan.preview.token);
    };
    return {
      dir, gameRoot, bin, deploy, restore,
      proxy: path.join(bin, 'version.dll'),
      rootControl: path.join(bin, 'RTXMFG-Universal.json'),
      modControl: path.join(bin, 'MFG-Unlocker/RTXMFG-Universal.json'),
      rootUi: path.join(bin, 'RTX40MFG-UI.ini'),
      modUi: path.join(bin, 'MFG-Unlocker/RTX40MFG-UI.ini'),
    };
  };
}

test('Wuthering Waves keeps player edits made after downgrading 1.8.0, including on a later upgrade', async t => {
  const makeGame = createIndexedWuwaHarness(t, 'nf-wuwa-after-down-');
  for (const next of [null, '1.7.3', '1.8.0']) {
    const g = makeGame();
    fs.mkdirSync(path.dirname(g.modUi), { recursive: true });
    fs.writeFileSync(g.modControl, '{"followGame":true,"mode":"follow","multiplier":1,"customUserKey":7}');
    fs.writeFileSync(g.modUi, '[Menu]\r\nScale=1\r\n');
    await g.deploy('1.8.0');
    await g.deploy('1.7.3');
    const data = JSON.parse(fs.readFileSync(g.rootControl, 'utf8'));
    fs.writeFileSync(g.rootControl, JSON.stringify({ ...data, customUserKey: 925 }));
    const menu = '[Menu]\r\nScale=2\r\n';
    fs.writeFileSync(g.rootUi, menu);
    if (next) await g.deploy(next, 'x4');
    await g.restore();
    assert.equal(JSON.parse(fs.readFileSync(g.modControl, 'utf8')).customUserKey, 925, next || 'restore');
    assert.equal(fs.readFileSync(g.modUi, 'utf8'), menu);
    assert.equal(fs.existsSync(g.rootControl), false);
    assert.equal(fs.existsSync(g.rootUi), false);
    assert.equal(fs.existsSync(g.proxy), false);
  }
});

test('Wuthering Waves (with resource index) preserves 1.8.0 UI.ini edits across downgrade, roundtrip and direct restore without duplicates', async t => {
  const makeGame = createIndexedWuwaHarness(t, 'nf-wuwa-idx-ui-');
  const baseIni = Buffer.from('[Menu]\r\nAlwaysVisible=1\r\n; player comment\r\n[Controls]\r\nBackspace=1\r\n', 'utf8');
  const editedIni = Buffer.from(baseIni.toString('utf8') + '[User]\r\nmyValue=37\r\n', 'utf8');

  for (const start of ['rootUi', 'modUi']) {
    for (const [label, seq] of [['direct', ['1.8.0']], ['again', ['1.8.0', '1.8.0']], ['down', ['1.8.0', '1.7.3']], ['round', ['1.8.0', '1.7.3', '1.8.0']]]) {
      for (const editAfter180 of [false, true]) {
        const g = makeGame();
        fs.mkdirSync(path.dirname(g[start]), { recursive: true });
        fs.writeFileSync(g[start], baseIni);

        for (const [i, ver] of seq.entries()) {
          await g.deploy(ver, 'x3');
          assert.equal(fs.existsSync(g.rootUi) && fs.existsSync(g.modUi), false, `${start}/${label}/${editAfter180}: no duplicate UI after ${ver}`);
          if (editAfter180 && i === 0) fs.writeFileSync(g.modUi, editedIni);
        }

        await g.restore();
        assert.equal(fs.existsSync(g.proxy), false);
        assert.equal(apply.recoverableManifest(g.dir), null, `${start}/${label}/${editAfter180}: no phantom archived recovery`);
        assert.equal(fs.existsSync(g.rootUi) && fs.existsSync(g.modUi), false, `${start}/${label}/${editAfter180}: restore must never leave duplicate UI files`);

        if (editAfter180) {
          const kept = [g.rootUi, g.modUi].filter(f => fs.existsSync(f));
          assert.equal(kept.length, 1, `${start}/${label}: exactly one edited UI file must remain`);
          assert.equal(kept[0], g[start], `${start}/${label}: edited UI must return to its original path`);
          assert.ok(fs.readFileSync(kept[0]).equals(editedIni), `${start}/${label}: player UI edit must survive restore`);
          // Subsequent 1.8.0 reinstall must succeed cleanly without dual-path conflict.
          await g.deploy('1.8.0', 'x4');
          assert.ok(fs.readFileSync(g.modUi).equals(editedIni));
        } else {
          const other = start === 'rootUi' ? g.modUi : g.rootUi;
          assert.equal(fs.existsSync(other), false, `${start}/${label}: untouched restore must not leave counterpart UI`);
          assert.ok(fs.readFileSync(g[start]).equals(baseIni), `${start}/${label}: untouched restore must recover exact original UI bytes`);
        }
      }
    }
  }

  // Also cover pre-existing modUi touched via diagnosticLogging=true on 1.8.0, then edited and downgraded to 1.7.3.
  const gModLogged = makeGame();
  fs.mkdirSync(path.dirname(gModLogged.modUi), { recursive: true });
  fs.writeFileSync(gModLogged.modUi, baseIni);
  await gModLogged.deploy('1.8.0', 'x3', true);
  const editedLogged = Buffer.from(fs.readFileSync(gModLogged.modUi, 'utf8') + '[User]\r\nmyValue=37\r\n', 'utf8');
  fs.writeFileSync(gModLogged.modUi, editedLogged);
  await gModLogged.deploy('1.7.3', 'x3');
  await gModLogged.restore();
  assert.equal(fs.existsSync(gModLogged.rootUi), false, 'downgraded restore must only retain the original menu path');
  assert.ok(fs.readFileSync(gModLogged.modUi).equals(editedLogged));
  assert.equal(apply.recoverableManifest(gModLogged.dir), null);
});

test('Wuthering Waves (with resource index) preserves 1.8.0 control JSON edits across reapply, downgrade, roundtrip and direct restore without duplicates', async t => {
  const makeGame = createIndexedWuwaHarness(t, 'nf-wuwa-idx-json-');
  const origCtrl = '{"followGame":true,"mode":"follow","multiplier":1,"customUserKey":15}\r\n';

  for (const start of ['none', 'rootControl', 'modControl']) {
    for (const [label, seq] of [['direct', ['1.8.0']], ['again', ['1.8.0', '1.8.0']], ['down', ['1.8.0', '1.7.3']], ['round', ['1.8.0', '1.7.3', '1.8.0']]]) {
      const g = makeGame();
      if (start !== 'none') {
        fs.mkdirSync(path.dirname(g[start]), { recursive: true });
        fs.writeFileSync(g[start], origCtrl);
      }

      for (const [i, ver] of seq.entries()) {
        await g.deploy(ver, 'x3');
        assert.equal(fs.existsSync(g.rootControl) && fs.existsSync(g.modControl), false, `${start}/${label}: no duplicate JSON after ${ver}`);
        if (i === 0) {
          const next = { ...JSON.parse(fs.readFileSync(g.modControl, 'utf8')), customUserKey: 331 };
          fs.writeFileSync(g.modControl, JSON.stringify(next));
        }
      }

      await g.restore();
      assert.equal(fs.existsSync(g.proxy), false);
      assert.equal(apply.recoverableManifest(g.dir), null, `${start}/${label}: no phantom archived recovery`);
      assert.equal(fs.existsSync(g.rootControl) && fs.existsSync(g.modControl), false, `${start}/${label}: restore must never leave duplicate JSON files`);
      const kept = [g.rootControl, g.modControl].filter(f => fs.existsSync(f));
      assert.equal(kept.length, 1, `${start}/${label}: exactly one edited JSON file must remain`);
      if (start !== 'none') assert.equal(kept[0], g[start], `${start}/${label}: edited JSON must return to its original path`);
      assert.equal(JSON.parse(fs.readFileSync(kept[0], 'utf8')).customUserKey, 331, `${start}/${label}: player JSON edit must survive restore`);

      // Subsequent reinstall (both 1.8.0 and 1.7.3) must succeed without dual-path conflict.
      await g.deploy('1.8.0', 'x4');
      assert.equal(JSON.parse(fs.readFileSync(g.modControl, 'utf8')).customUserKey, 331);
    }

    // Untouched rotation must restore exact original bytes (or delete clean generated config for start='none').
    const gClean = makeGame();
    if (start !== 'none') {
      fs.mkdirSync(path.dirname(gClean[start]), { recursive: true });
      fs.writeFileSync(gClean[start], origCtrl);
    }
    await gClean.deploy('1.8.0', 'x3');
    await gClean.deploy('1.7.3', 'x3');
    await gClean.deploy('1.8.0', 'x4');
    await gClean.restore();
    assert.equal(fs.existsSync(gClean.proxy), false);
    if (start === 'none') {
      assert.equal(fs.existsSync(gClean.rootControl), false);
      assert.equal(fs.existsSync(gClean.modControl), false);
    } else {
      const other = start === 'rootControl' ? gClean.modControl : gClean.rootControl;
      assert.equal(fs.existsSync(other), false);
      assert.equal(fs.readFileSync(gClean[start], 'utf8'), origCtrl);
    }
  }

  // Traditional 1.7.x-only route (never used 1.8.0) keeps legacy restore semantics.
  const gLegacy = makeGame();
  fs.writeFileSync(gLegacy.rootControl, origCtrl);
  await gLegacy.deploy('1.7.3', 'x3');
  fs.writeFileSync(gLegacy.rootControl, JSON.stringify({ ...JSON.parse(fs.readFileSync(gLegacy.rootControl, 'utf8')), customUserKey: 777 }));
  await gLegacy.restore();
  assert.equal(fs.readFileSync(gLegacy.rootControl, 'utf8'), origCtrl);
  assert.equal(fs.existsSync(gLegacy.modControl), false);
});

test('Wuthering Waves keeps Chinese menu bytes when switching versions and preserves the BOM when changing diagnostics', async t => {
  const makeGame = createIndexedWuwaHarness(t, 'nf-wuwa-menu-bytes-');
  for (const encoding of ['utf16le', 'utf8']) {
    const g = makeGame();
    const initial = '\uFEFF; 玩家设置\r\n[Menu]\r\nAlwaysVisible=1\r\n';
    const edited = Buffer.from(initial + '[User]\r\nmyValue=37\r\n', encoding);
    fs.writeFileSync(g.rootUi, Buffer.from(initial, encoding));
    await g.deploy('1.8.0');
    assert.deepEqual(fs.readFileSync(g.modUi), Buffer.from(initial, encoding));
    fs.writeFileSync(g.modUi, edited);
    await g.deploy('1.7.3');
    assert.deepEqual(fs.readFileSync(g.rootUi), edited);
    await g.deploy('1.8.0', 'x3', true);
    const updated = fs.readFileSync(g.modUi);
    assert.ok(updated.toString(encoding).startsWith(edited.toString(encoding)));
    assert.match(updated.toString(encoding), /\[Diagnostics\]\r\nLogging=1/);
    await g.restore();
    assert.deepEqual(fs.readFileSync(g.rootUi), updated);
    assert.equal(fs.existsSync(g.modUi), false);
  }
});

test('Wuthering Waves edited migration rejects stale restore previews and returns current player config to its first path', async t => {
  const g = createIndexedWuwaHarness(t, 'nf-wuwa-preview-move-')();
  fs.writeFileSync(g.rootControl, '{"followGame":true,"mode":"follow","multiplier":1,"customUserKey":15}\r\n');
  fs.writeFileSync(g.rootUi, '[Menu]\r\nAlwaysVisible=1\r\n');
  await g.deploy('1.8.0');
  const edited = { ...JSON.parse(fs.readFileSync(g.modControl, 'utf8')), customUserKey: 331 };
  fs.writeFileSync(g.modControl, JSON.stringify(edited));
  fs.appendFileSync(g.modUi, '[User]\r\nmyValue=37\r\n');
  await g.deploy('1.8.0', 'x4');
  const menu = fs.readFileSync(g.modUi);
  const current = JSON.parse(fs.readFileSync(g.modControl, 'utf8'));
  const fresh = JSON.stringify({ ...current, customUserKey: 332 }, null, 2) + '\r\n';
  await assert.rejects(g.restore(() => {
    assert.equal(fs.existsSync(g.rootControl), false);
    assert.equal(fs.existsSync(g.rootUi), false);
    fs.writeFileSync(g.modControl, fresh);
  }), { code: 'errPreviewChanged' });
  assert.ok(fs.existsSync(g.proxy));
  assert.equal(fs.readFileSync(g.modControl, 'utf8'), fresh);
  assert.equal(fs.existsSync(g.rootControl), false);
  await g.restore();
  assert.equal(fs.existsSync(g.modControl) || fs.existsSync(g.modUi), false);
  assert.equal(fs.readFileSync(g.rootControl, 'utf8'), fresh);
  assert.deepEqual(fs.readFileSync(g.rootUi), menu);
  assert.equal(apply.recoverableManifest(g.dir), null);
});

test('Wuthering Waves restore refuses safely when both root and MFG-Unlocker files are externally modified, while preserving single recreated root', async t => {
  const makeGame = createIndexedWuwaHarness(t, 'nf-wuwa-idx-dual-restore-');
  const origCtrl = '{"followGame":true,"mode":"follow","multiplier":1,"customUserKey":15}\r\n';
  const origIni = '[Menu]\r\nAlwaysVisible=1\r\n';

  // 1. Dual externally modified control JSON (edited mod + recreated root): restore must refuse without overwriting either.
  const gDualJson = makeGame();
  fs.writeFileSync(gDualJson.rootControl, origCtrl);
  await gDualJson.deploy('1.8.0', 'x3');
  const editedModJson = JSON.stringify({ ...JSON.parse(fs.readFileSync(gDualJson.modControl, 'utf8')), customUserKey: 331 });
  const recreatedRootJson = JSON.stringify({ followGame: false, mode: 'fixed', multiplier: 2, customUserKey: 999 });
  fs.writeFileSync(gDualJson.modControl, editedModJson);
  fs.writeFileSync(gDualJson.rootControl, recreatedRootJson);
  await assert.rejects(gDualJson.restore(), /同时检测到被修改的/);
  assert.equal(fs.readFileSync(gDualJson.modControl, 'utf8'), editedModJson);
  assert.equal(fs.readFileSync(gDualJson.rootControl, 'utf8'), recreatedRootJson);
  assert.ok(fs.existsSync(gDualJson.proxy));

  // 2. Dual externally modified UI INI (edited mod + recreated root): restore must refuse without overwriting either.
  const gDualUi = makeGame();
  fs.writeFileSync(gDualUi.rootUi, origIni);
  await gDualUi.deploy('1.8.0', 'x3');
  const editedModIni = origIni + '[User]\r\nmyValue=37\r\n';
  const recreatedRootIni = '[Menu]\r\nAlwaysVisible=0\r\n[User]\r\nmyValue=99\r\n';
  fs.writeFileSync(gDualUi.modUi, editedModIni);
  fs.writeFileSync(gDualUi.rootUi, recreatedRootIni);
  await assert.rejects(gDualUi.restore(), /同时检测到被修改的/);
  assert.equal(fs.readFileSync(gDualUi.modUi, 'utf8'), editedModIni);
  assert.equal(fs.readFileSync(gDualUi.rootUi, 'utf8'), recreatedRootIni);
  assert.ok(fs.existsSync(gDualUi.proxy));

  // 3. Downgraded with sticky edit + externally recreated mod JSON: restore must refuse without overwriting either.
  const gDownDual = makeGame();
  fs.writeFileSync(gDownDual.rootControl, origCtrl);
  await gDownDual.deploy('1.8.0', 'x3');
  fs.writeFileSync(gDownDual.modControl, JSON.stringify({ ...JSON.parse(fs.readFileSync(gDownDual.modControl, 'utf8')), customUserKey: 331 }));
  await gDownDual.deploy('1.7.3', 'x3');
  const recreatedModJson = JSON.stringify({ followGame: false, mode: 'fixed', multiplier: 4, customUserKey: 888 });
  fs.mkdirSync(path.dirname(gDownDual.modControl), { recursive: true });
  fs.writeFileSync(gDownDual.modControl, recreatedModJson);
  await assert.rejects(gDownDual.restore(), /同时检测到被修改的/);
  assert.equal(JSON.parse(fs.readFileSync(gDownDual.rootControl, 'utf8')).customUserKey, 331);
  assert.equal(fs.readFileSync(gDownDual.modControl, 'utf8'), recreatedModJson);

  // 4. Untouched 1.8.0 mod JSON + player recreated root JSON: restore removes untouched mod JSON and keeps recreated root.
  const gRecreated = makeGame();
  fs.writeFileSync(gRecreated.rootControl, origCtrl);
  await gRecreated.deploy('1.8.0', 'x3');
  fs.writeFileSync(gRecreated.rootControl, recreatedRootJson);
  await gRecreated.restore();
  assert.equal(fs.existsSync(gRecreated.proxy), false);
  assert.equal(fs.existsSync(gRecreated.modControl), false);
  assert.equal(fs.readFileSync(gRecreated.rootControl, 'utf8'), recreatedRootJson);
});
