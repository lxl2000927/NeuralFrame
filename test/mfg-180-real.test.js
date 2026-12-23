'use strict';
// Real-archive integration test for dashdogy/MFG-Unlocker v1.8.0 and its
// dedicated OptiScaler host (mfgunlocker-v1.8.0). Skips cleanly in offline CI
// when NEURALFRAME_MFG_ARCHIVES_DIR is not set.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { writePe } = require('./fixtures/pe');
const payload = require('./fixtures/payload');
const engines = require('../src/core/engine-packages');
const { unpack, mapFiles } = require('../src/core/component-archive');
const { ComponentLibrary } = require('../src/core/component-library');
const { ComponentReview } = require('../src/core/component-review');
const wuwa = require('../src/core/wuthering-waves');
const backends = require('../src/core/backend-manager');
const xemfg = require('../src/core/xemfg');
const xemfgOpti = require('../src/core/xemfg-optiscaler');
const apply = require('../src/core/apply');

const archivesDir = process.env.NEURALFRAME_MFG_ARCHIVES_DIR || null;
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function temp(t, prefix = 'nf-mfg180-real-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test('real MFGUnlocker-v1.8.0.zip verifies every file, imports cleanly, upgrades/switches Wuthering Waves & XeMFG, and restores',
  { skip: !archivesDir || !fs.existsSync(path.join(archivesDir, 'MFGUnlocker-v1.8.0.zip')) }, async t => {
    const root = temp(t);
    const zip180 = path.join(archivesDir, 'MFGUnlocker-v1.8.0.zip');
    const zip172 = path.join(archivesDir, 'MFGUnlocker-v1.7.2.zip');
    const zip173 = path.join(archivesDir, 'MFGUnlocker-v1.7.3.zip');
    assert.equal(fs.statSync(zip180).size, 6536720);
    assert.equal(sha(zip180), 'c8a63cc6a20f42398d264d2af706adb47127389059e6ff4f0d64b71511e4189f');

    const userDataDir = path.join(root, 'profile');
    const lib = new ComponentLibrary(userDataDir);

    async function importZip(zipPath, label) {
      const dest = path.join(root, 'unpacked-' + label);
      await unpack(zipPath, dest);
      const mapped = await mapFiles(dest, 'mfg-universal');
      return lib.importPackage({ component: 'mfg-universal', version: label, files: mapped, archiveSha256: sha(zipPath) });
    }

    const pkg180 = await importZip(zip180, '1.8.0');
    assert.equal(lib.compatibility(pkg180).engine.version, '1.8.0');
    assert.equal(lib.compatibility(pkg180).engine.compatible, true);
    assert.equal(lib.compatibility(pkg180).engine.recommended, false);
    assert.equal(pkg180.files.length, 4, 'should retain MFGUnlocker.dll + 3 RTXMFG-Streamline companion files');
    const resolved180 = await engines.resolve({ component: 'mfg-universal', packageId: pkg180.id, userDataDir, payloadDir: payload.root });
    assert.equal(resolved180.sha256, 'a47812c928da82cb759a4bb1da013d8a6cb3ccbbe75115b362f7b681f072f795');
    assert.equal(resolved180.capabilities.modFolder, true);

    const has172 = fs.existsSync(zip172);
    const has173 = fs.existsSync(zip173);
    const pkg172 = has172 ? await importZip(zip172, '1.7.2') : null;
    if (pkg172) assert.equal(lib.compatibility(pkg172).engine.recommended, true);
    if (has173) {
      const pkg173 = await importZip(zip173, '1.7.3');
      assert.equal(lib.compatibility(pkg173).engine.version, '1.7.3');
      assert.equal(lib.compatibility(pkg173).engine.compatible, true);
    }

    // Isolated synthetic Wuthering Waves game
    const gameDir = path.join(root, 'WuWa');
    const gameRoot = path.join(gameDir, 'Wuthering Waves Game');
    const exe = writePe(path.join(gameRoot, 'Client/Binaries/Win64/Client-Win64-Shipping.exe'), { text: 'D3D12CreateDevice', size: 131072 });
    fs.writeFileSync(path.join(gameRoot, 'Wuthering Waves.exe'), 'launcher');
    const bin = path.dirname(exe);
    const scan = { chosen: { path: exe, bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12' } };
    const reviews = new ComponentReview(userDataDir);

    if (pkg172) {
      await wuwa.configure(gameDir, gameRoot, scan, { payloadDir: payload.root, userDataDir, mfgMode: 'x2', mfgPackageId: pkg172.id,
        mfgAdvanced: { diagnosticLogging: true } }, () => {});
      assert.ok(fs.existsSync(path.join(bin, 'RTXMFG-Universal.json')));
    }
    const cfg180 = { payloadDir: payload.root, userDataDir, mfgMode: 'x4', mfgPackageId: pkg180.id, mfgAdvanced: { diagnosticLogging: false } };
    const work180 = () => wuwa.configure(gameDir, gameRoot, scan, cfg180, () => {});
    const plan = await reviews.run(gameDir, { kind: 'enhanced', config: cfg180 }, work180);
    await reviews.run(gameDir, { kind: 'enhanced', config: cfg180 }, work180, plan.preview.token);
    assert.equal(sha(path.join(bin, 'version.dll')), resolved180.sha256);
    assert.ok(fs.existsSync(path.join(bin, 'MFG-Unlocker/RTXMFG-Universal.json')));
    assert.equal(fs.existsSync(path.join(bin, 'RTXMFG-Universal.json')), false);
    assert.equal(fs.existsSync(path.join(bin, 'RTXMFG-Streamline')), false);
    assert.equal(wuwa.inspectProxy(bin, backends.readManifest(gameDir), userDataDir).mfg.version, '1.8.0');
    assert.ok(await apply.restore(gameDir));
    assert.equal(fs.existsSync(path.join(bin, 'version.dll')), false);
    assert.equal(fs.existsSync(path.join(bin, 'MFG-Unlocker/RTXMFG-Universal.json')), false);

    // Isolated synthetic XeMFG standalone game (extract Intel SDK from archivesDir if present)
    const xessZip = path.join(archivesDir, 'XeSS_SDK_3.0.2.zip');
    const intelPack = require('../src/core/runtime-catalog.json').packs.find(p => p.id === 'xemfg-intel');
    const tempPayload = path.join(root, 'payload');
    if (fs.existsSync(xessZip) && intelPack) {
      const sdkDir = path.join(root, 'xess-sdk');
      await unpack(xessZip, sdkDir);
      for (const item of intelPack.files) {
        const dest = path.join(tempPayload, item.path);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(sdkDir, item.archivePath), dest);
      }
      const mfgLicense = require('../src/core/runtime-catalog.json').packs.find(p => p.id === 'mfg-license');
      for (const item of mfgLicense.files) {
        const dest = path.join(tempPayload, item.path);
        const src = path.join(payload.root, item.path);
        const fallback = path.resolve(__dirname, '../assets/licenses/MFG-Unlocker-LICENSE.txt');
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(fs.existsSync(src) ? src : fallback, dest);
      }
      const xeDir = path.join(root, 'XeGame');
      const xeExe = writePe(path.join(xeDir, 'game.exe'), { text: 'D3D12CreateDevice' });
      const opts = { gameDir: xeDir, exePath: xeExe, payloadDir: tempPayload, userDataDir,
        gpuName: 'AMD Radeon RX 7800 XT', route: 'xemfg', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12',
        target: { hasXeMfgDx12Upscaler: true }, graphics: { mfgPackageId: pkg180.id, multiplier: 4 } };
      await backends.install(opts);
      assert.equal(sha(path.join(xeDir, 'version.dll')), resolved180.sha256);
      assert.ok(fs.existsSync(path.join(xeDir, 'MFG-Unlocker/RTXMFG-Universal.json')));
      assert.equal(fs.existsSync(path.join(xeDir, 'RTXMFG-Streamline')), false);
      assert.equal(xemfg.inspect(xeDir, backends.readManifest(xeDir), userDataDir).providerVersion, '1.8.0');
      await backends.restore(xeDir);
      assert.equal(fs.existsSync(path.join(xeDir, 'version.dll')), false);
    }
  });

for (const [version, filename, size, digest] of [
  ['1.8.0','OptiScaler.dll',30161408,'faf0047d4cb4f420da9688aef240f3bf6d9c94524c80eeccdb0f85c456eac4c6'],
  ['1.8.1','181-OptiScaler.dll',30163968,'4851a6933f039a6048ff4adc04fc360782848dc2b15f94636aa23f09ffa13484'],
]) test(`real dashdogy OptiScaler mfgunlocker-v${version} host is recognized as DX12-only and refuses Vulkan XeFG and downgrade`,
  { skip: !archivesDir || !fs.existsSync(path.join(archivesDir, filename)) || !fs.existsSync(path.join(archivesDir, 'XeSS_SDK_3.0.2.zip')) }, async t => {
    const root = temp(t, 'nf-host-real-');
    const hostFile = path.join(archivesDir, filename);
    assert.equal(fs.statSync(hostFile).size, size);
    assert.equal(sha(hostFile), digest);

    const sdkDir = path.join(root, 'xess-sdk');
    await unpack(path.join(archivesDir, 'XeSS_SDK_3.0.2.zip'), sdkDir);
    const intelPack = require('../src/core/runtime-catalog.json').packs.find(p => p.id === 'xemfg-intel');
    const gameDir = path.join(root, 'game');
    const exePath = writePe(path.join(gameDir, 'game.exe'), { text: 'D3D12CreateDevice' });
    fs.mkdirSync(path.join(gameDir, 'OptiScaler'));
    fs.writeFileSync(path.join(gameDir, 'OptiScaler.ini'), '[Libraries]\r\nOptiDllPath=auto\r\n[Plugins]\r\nLoadAsiPlugins=false\r\n[FrameGen]\r\nFGInput=auto\r\nFGOutput=auto\r\n');
    fs.copyFileSync(hostFile, path.join(gameDir, 'winmm.dll'));
    for (const name of ['libxell.dll', 'libxess_fg.dll']) {
      const item = intelPack.files.find(f => path.basename(f.path) === name);
      fs.copyFileSync(path.join(sdkDir, item.archivePath), path.join(gameDir, 'OptiScaler', name));
    }
    const info = xemfgOpti.hostFile(exePath, false);
    assert.ok(info, 'reviewed host should be recognized');
    assert.equal(info.hostVersion, 'mfgunlocker-v' + version);
    assert.equal(info.support, 'dx12', 'host must NOT advertise Vulkan FGOutput=XeFG support');
    assert.equal(info.paired, false);
    assert.equal(info.pluginFgInput, true);
    assert.equal(info.legacyDynamicDlssg, false);

    // Vulkan FGOutput=XeFG must be refused cleanly.
    await assert.rejects(backends.install({
      gameDir, exePath, payloadDir: payload.root, userDataDir: path.join(root, 'profile'),
      gpuName: 'AMD Radeon RX 6800', route: 'xemfg-optiscaler', bitness: 64, api: 'vulkan', apiLabel: 'Vulkan',
      target: { hasXeMfgDlssSrVk: true, xeMfgOptiHost: 'dx12' },
    }), /兼容|不匹配/);

    // upgradeHost must refuse to downgrade to v1.7.2 before writing anything.
    await assert.rejects(backends.install({
      gameDir, exePath, payloadDir: payload.root, userDataDir: path.join(root, 'profile'),
      gpuName: 'AMD Radeon RX 6800', route: 'xemfg-optiscaler', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12',
      target: { hasXeMfgDx12Upscaler: true, xeMfgOptiHost: 'dx12' }, graphics: { upgradeHost: true },
    }), /不自动降级/);
    assert.equal(fs.existsSync(path.join(gameDir, 'OptiScaler/plugins/MFGUnlocker.asi')), false);
    const proxy = path.join(gameDir,'winmm.dll');
    assert.equal(sha(proxy),digest);
    const changed = fs.readFileSync(proxy);
    changed[changed.length - 1] ^= 1;
    fs.writeFileSync(proxy,changed);
    assert.equal(xemfgOpti.hostFile(exePath, false),null,'same size is insufficient');
  });

function patchPeVersion(bytes, [oldMajor, oldMinor, oldPatch], newPatch) {
  const copy = Buffer.from(bytes);
  const sig = Buffer.from([0xbd, 0x04, 0xef, 0xfe]);
  let at = -1;
  while ((at = copy.indexOf(sig, at + 1)) !== -1) {
    if (copy.readUInt32LE(at + 8) !== oldMajor * 65536 + oldMinor || (copy.readUInt32LE(at + 12) >>> 16) !== oldPatch) continue;
    copy.writeUInt16LE(newPatch, at + 14);
    return copy;
  }
  throw Error('Fixture DLL is missing VS_FIXEDFILEINFO for ' + [oldMajor, oldMinor, oldPatch].join('.'));
}

test('real MFGUnlocker-v1.8.1.zip verifies every file, deploys WuWa/XeMFG, and checks a simulated 1.8.2 patch and failure cases',
  { skip: !archivesDir || !fs.existsSync(path.join(archivesDir, 'MFGUnlocker-v1.8.1.zip')) }, async t => {
    const root = temp(t, 'nf-mfg181-real-');
    const { zip } = require('./fixtures/component-zip');
    const { ComponentUpdates, candidates } = require('../src/core/component-updates');
    const policy = require('../src/core/component-patch-policy');
    const patches = require('../src/core/component-patches');
    const mfg = require('../src/core/mfg-manager');
    const { PROVIDERS } = require('../src/core/component-definitions');
    const hashBuf = data => crypto.createHash('sha256').update(data).digest('hex');

    const zip181 = path.join(archivesDir, 'MFGUnlocker-v1.8.1.zip');
    const zip180 = path.join(archivesDir, 'MFGUnlocker-v1.8.0.zip');
    const zip172 = path.join(archivesDir, 'MFGUnlocker-v1.7.2.zip');
    assert.equal(fs.statSync(zip181).size, 6731253);
    assert.equal(sha(zip181), '76c935760981f9870f63d5d0295ae75d4eeb69c97ccc6bdfc32fcdfab414fd1a');

    const userDataDir = path.join(root, 'profile');
    const lib = new ComponentLibrary(userDataDir);

    const unpacked181 = path.join(root, 'unpacked-181');
    await unpack(zip181, unpacked181);
    const mapped181 = await mapFiles(unpacked181, 'mfg-universal');
    const pkg181 = await lib.importPackage({ component: 'mfg-universal', version: '1.8.1', files: mapped181, archiveSha256: sha(zip181) });
    assert.equal(pkg181.files.length, 4);
    const compat181 = lib.compatibility(pkg181);
    assert.equal(compat181.engine.version, '1.8.1');
    assert.equal(compat181.engine.compatible, true);
    assert.equal(compat181.engine.recommended, false);
    assert.equal(compat181.engine.optionalUpdate, true);
    assert.equal(compat181.engine.capabilities.modFolder, true);
    assert.equal(compat181.engine.capabilities.sceneFeed, true);
    assert.equal(compat181.engine.capabilities.sceneFeedStreamline, true);
    assert.equal(engines.recommended('mfg-universal').version, '1.7.2');

    const resolved181 = await engines.resolve({ component: 'mfg-universal', packageId: pkg181.id, userDataDir, payloadDir: payload.root });
    assert.equal(resolved181.size, 18609664);
    assert.equal(resolved181.sha256, '9e2173a119684b0352f3390cd762905239ffcc23ad52b1011949700c5d1e8fa7');
    assert.equal(mfg.evaluateMfgGpuSupport('NVIDIA GeForce RTX 3080', '', null, resolved181, true, userDataDir).modeBadges.x3.status, 'experimental');

    // Direct baseline assessment on real unpacked v1.8.1 passes with zero mocks
    const mkRow = (tag, name, bytes) => {
      const digest = hashBuf(bytes);
      const url = 'https://github.com/' + PROVIDERS.universal.repo + '/releases/download/' + tag + '/' + name;
      return candidates([{ tag_name: tag, assets: [{ id: 1, name, browser_download_url: url, digest: 'sha256:' + digest, size: bytes.length }] }], 'universal')[0];
    };
    const row181 = mkRow('v1.8.1', 'MFGUnlocker-v1.8.1.zip', fs.readFileSync(zip181));
    assert.equal(policy.offer(row181), null, 'pinned 1.8.1 must not trigger patch offer');
    assert.equal((await policy.assess(row181, unpacked181)).members.length, 4, 'real 1.8.1 matches 1.8 anchor contract');

    // Wuthering Waves: 1.7.2 -> 1.8.1 -> 1.7.2 -> restore
    const pkg172 = fs.existsSync(zip172) ? await (async () => {
      const d = path.join(root, 'unpacked-172');
      await unpack(zip172, d);
      return lib.importPackage({ component: 'mfg-universal', version: '1.7.2', files: await mapFiles(d, 'mfg-universal'), archiveSha256: sha(zip172) });
    })() : null;
    const gameDir = path.join(root, 'WuWa181');
    const gameRoot = path.join(gameDir, 'Wuthering Waves Game');
    const exe = writePe(path.join(gameRoot, 'Client/Binaries/Win64/Client-Win64-Shipping.exe'), { text: 'D3D12CreateDevice', size: 131072 });
    fs.writeFileSync(path.join(gameRoot, 'Wuthering Waves.exe'), 'launcher');
    const bin = path.dirname(exe);
    const scan = { chosen: { path: exe, bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12' } };
    const reviews = new ComponentReview(userDataDir);

    if (pkg172) {
      await wuwa.configure(gameDir, gameRoot, scan, { payloadDir: payload.root, userDataDir, mfgMode: 'x2', mfgPackageId: pkg172.id }, () => {});
      assert.ok(fs.existsSync(path.join(bin, 'RTXMFG-Universal.json')));
    }
    const cfg181 = { payloadDir: payload.root, userDataDir, mfgMode: 'x4', mfgPackageId: pkg181.id };
    const work181 = () => wuwa.configure(gameDir, gameRoot, scan, cfg181, () => {});
    const plan181 = await reviews.run(gameDir, { kind: 'enhanced', config: cfg181 }, work181);
    await reviews.run(gameDir, { kind: 'enhanced', config: cfg181 }, work181, plan181.preview.token);
    assert.equal(sha(path.join(bin, 'version.dll')), resolved181.sha256);
    assert.ok(fs.existsSync(path.join(bin, 'MFG-Unlocker/RTXMFG-Universal.json')));
    assert.equal(fs.existsSync(path.join(bin, 'RTXMFG-Universal.json')), false);
    assert.equal(fs.existsSync(path.join(bin, 'RTXMFG-Streamline')), false);
    assert.equal(wuwa.inspectProxy(bin, backends.readManifest(gameDir), userDataDir).mfg.version, '1.8.1');
    assert.ok(await apply.restore(gameDir));
    assert.equal(fs.existsSync(path.join(bin, 'version.dll')), false);

    // Simulate a future 1.8.2 archive using the verified 1.8.1 binaries.
    const realDll181 = fs.readFileSync(path.join(unpacked181, 'MFGUnlocker.dll'));
    const realDll182 = patchPeVersion(realDll181, [1, 8, 1], 2);
    const slRel = 'Only for games without DLSS/RTXMFG-Streamline/sl.interposer.dll';
    const licRel = 'Only for games without DLSS/RTXMFG-Streamline/LICENSE-Streamline.txt';
    const thirdRel = 'Only for games without DLSS/RTXMFG-Streamline/Streamline-3rd-party-licenses.md';
    const realSl = fs.readFileSync(path.join(unpacked181, slRel));
    const realLic = fs.readFileSync(path.join(unpacked181, licRel));
    const realThird = fs.readFileSync(path.join(unpacked181, thirdRel));

    const archives = new Map();
    const rows = [];
    const addZip = (tag, name, entries) => {
      const bytes = zip(entries);
      const row = mkRow(tag, name, bytes);
      archives.set(row.url, bytes);
      rows.push(row);
      return row;
    };
    const row182 = addZip('v1.8.2', 'MFGUnlocker-v1.8.2.zip', [
      ['MFGUnlocker.dll', realDll182], [slRel, realSl], [licRel, realLic], [thirdRel, realThird],
    ]);
    const bad17Layout = addZip('v1.8.3', 'MFGUnlocker-v1.8.3.zip', [['MFGUnlocker.dll', patchPeVersion(realDll181, [1, 8, 1], 3)]]);
    const badSl = addZip('v1.8.4', 'MFGUnlocker-v1.8.4.zip', [
      ['MFGUnlocker.dll', patchPeVersion(realDll181, [1, 8, 1], 4)],
      [slRel, Buffer.concat([realSl.subarray(0, -1), Buffer.from([realSl.at(-1) ^ 1])])],
      [licRel, realLic], [thirdRel, realThird],
    ]);
    const badLic = addZip('v1.8.5', 'MFGUnlocker-v1.8.5.zip', [
      ['MFGUnlocker.dll', patchPeVersion(realDll181, [1, 8, 1], 5)],
      [slRel, realSl], [licRel, Buffer.concat([realLic, Buffer.from(' ')])], [thirdRel, realThird],
    ]);
    const badVer = addZip('v1.8.6', 'MFGUnlocker-v1.8.6.zip', [
      ['MFGUnlocker.dll', realDll181], [slRel, realSl], [licRel, realLic], [thirdRel, realThird],
    ]);
    const abiDriftDll = patchPeVersion(realDll181, [1, 8, 1], 7);
    const sym = Buffer.from('GetModuleHandleW\0');
    let pos = 0, at;
    while ((at = abiDriftDll.indexOf(sym, pos)) !== -1) { abiDriftDll[at] = 0x58; pos = at + sym.length; }
    assert.ok(pos > 0);
    const badAbi = addZip('v1.8.7', 'MFGUnlocker-v1.8.7.zip', [
      ['MFGUnlocker.dll', abiDriftDll], [slRel, realSl], [licRel, realLic], [thirdRel, realThird],
    ]);
    if (fs.existsSync(zip180)) {
      const u180 = path.join(root, 'unpacked-180-cmp');
      await unpack(zip180, u180);
      const bad180Abi = addZip('v1.8.8', 'MFGUnlocker-v1.8.8.zip', [
        ['MFGUnlocker.dll', patchPeVersion(fs.readFileSync(path.join(u180, 'MFGUnlocker.dll')), [1, 8, 0], 8)],
        [slRel, realSl], [licRel, realLic], [thirdRel, realThird],
      ]);
      rows.bad180Abi = bad180Abi;
    }

    const fetcher = async (url, { headers } = {}) => {
      const bytes = archives.get(url);
      assert.ok(bytes, 'unexpected network fetch: ' + url);
      const range = /^bytes=(\d+)-(\d+)$/.exec(headers?.Range || '');
      if (!range) return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
      const s = Number(range[1]), e = Number(range[2]);
      return new Response(bytes.subarray(s, e + 1), { status: 206, headers: { 'content-length': String(e - s + 1), 'content-range': `bytes ${s}-${e}/${bytes.length}` } });
    };
    const updates = new ComponentUpdates(lib, { fetcher });
    await require('../src/core/file-journal').atomicJson(updates.cache, { sourcesVersion: 8, candidates: rows, errors: [] });

    // Positive auto-verification: 1.8.2 succeeds with all 4 files and full 1.8.1 capabilities
    const dl182 = await updates.download(row182.id, { priority: 'github' });
    assert.equal(dl182.compatibility.gameSelectable, true);
    assert.equal(dl182.package.files.length, 4);
    assert.equal(dl182.compatibility.engine.version, '1.8.2');
    assert.equal(dl182.compatibility.engine.autoVerified, true);
    assert.equal(dl182.compatibility.engine.capabilities.modFolder, true);
    assert.equal(dl182.compatibility.engine.capabilities.sceneFeed, true);
    assert.equal(dl182.compatibility.engine.capabilities.sceneFeedStreamline, true);
    assert.equal(mfg.evaluateMfgGpuSupport('NVIDIA GeForce RTX 3080', '', null, dl182.compatibility.engine, true, userDataDir).modeBadges.x3.status, 'experimental');

    // Negative tamper tests all fail closed and keep only the raw ZIP
    for (const [row, issue] of [
      [bad17Layout, 'layout'],
      [badSl, 'files'],
      [badLic, 'files'],
      [badVer, 'binary'],
      [badAbi, 'binary'],
      ...(rows.bad180Abi ? [[rows.bad180Abi, 'binary']] : []),
    ]) {
      const blocked = await updates.download(row.id, { priority: 'github' });
      assert.ok(!blocked.compatibility.gameSelectable, row.name);
      assert.equal(blocked.compatibility.assessment, 'unsupported', row.name);
      assert.equal(blocked.compatibility.reason, policy.reasons[issue], row.name);
      assert.equal(blocked.package.files[0].rel, row.name, row.name);
    }

    // Deploy auto-verified 1.8.2 in Wuthering Waves and restore cleanly
    patches.useProfile(userDataDir);
    t.after(() => patches.useProfile(undefined));
    const cfg182 = { payloadDir: payload.root, userDataDir, mfgMode: 'x3', mfgPackageId: dl182.package.id };
    const work182 = () => wuwa.configure(gameDir, gameRoot, scan, cfg182, () => {});
    const plan182 = await reviews.run(gameDir, { kind: 'enhanced', config: cfg182 }, work182);
    await reviews.run(gameDir, { kind: 'enhanced', config: cfg182 }, work182, plan182.preview.token);
    assert.equal(sha(path.join(bin, 'version.dll')), hashBuf(realDll182));
    assert.equal(wuwa.inspectProxy(bin, backends.readManifest(gameDir), userDataDir).mfg.version, '1.8.2');
    assert.ok(await apply.restore(gameDir));
    assert.equal(fs.existsSync(path.join(bin, 'version.dll')), false);

    // Deploy 1.8.1 and auto-verified 1.8.2 in XeMFG standalone if Intel SDK archive is present
    const xessZip = path.join(archivesDir, 'XeSS_SDK_3.0.2.zip');
    const intelPack = require('../src/core/runtime-catalog.json').packs.find(p => p.id === 'xemfg-intel');
    if (fs.existsSync(xessZip) && intelPack) {
      const tempPayload = path.join(root, 'payload');
      const sdkDir = path.join(root, 'xess-sdk');
      await unpack(xessZip, sdkDir);
      for (const item of intelPack.files) {
        const dest = path.join(tempPayload, item.path);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(sdkDir, item.archivePath), dest);
      }
      const mfgLicense = require('../src/core/runtime-catalog.json').packs.find(p => p.id === 'mfg-license');
      for (const item of mfgLicense.files) {
        const dest = path.join(tempPayload, item.path);
        const src = path.join(payload.root, item.path);
        const fallback = path.resolve(__dirname, '../assets/licenses/MFG-Unlocker-LICENSE.txt');
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(fs.existsSync(src) ? src : fallback, dest);
      }
      for (const [ver, pkgId, dllSha] of [['1.8.1', pkg181.id, resolved181.sha256], ['1.8.2', dl182.package.id, hashBuf(realDll182)]]) {
        const xeDir = path.join(root, 'XeGame-' + ver);
        const xeExe = writePe(path.join(xeDir, 'game.exe'), { text: 'D3D12CreateDevice' });
        await backends.install({
          gameDir: xeDir, exePath: xeExe, payloadDir: tempPayload, userDataDir,
          gpuName: 'AMD Radeon RX 7800 XT', route: 'xemfg', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12',
          target: { hasXeMfgDx12Upscaler: true }, graphics: { mfgPackageId: pkgId, multiplier: 4 },
        });
        assert.equal(sha(path.join(xeDir, 'version.dll')), dllSha);
        assert.equal(xemfg.inspect(xeDir, backends.readManifest(xeDir), userDataDir).providerVersion, ver);
        await backends.restore(xeDir);
        assert.equal(fs.existsSync(path.join(xeDir, 'version.dll')), false);
      }
    }
  });
