'use strict';
// Real-archive integration test for MFG-Unlocker 1.8.0 scene feed route (mfg-scene-feed)
// and dashdogy OptiScaler 1.7.2 vs 1.8.0 host comparison.
// Skips cleanly in offline CI when NEURALFRAME_MFG_ARCHIVES_DIR is not set.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { writePe } = require('./fixtures/pe');
const payload = require('./fixtures/payload');
const catalog = require('../src/core/runtime-catalog.json');
const { unpack, mapFiles } = require('../src/core/component-archive');
const { ComponentLibrary } = require('../src/core/component-library');
const { ComponentReview } = require('../src/core/component-review');
const backends = require('../src/core/backend-manager');
const optionalGraphics = require('../src/core/optional-graphics');
const xemfgOpti = require('../src/core/xemfg-optiscaler');

const archivesDir = process.env.NEURALFRAME_MFG_ARCHIVES_DIR || null;
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function temp(t, prefix = 'nf-sf-real-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

function buildRealPayload(root, xessZip) {
  const tempPayload = path.join(root, 'payload');
  const mfgLicense = catalog.packs.find(p => p.id === 'mfg-license');
  for (const item of mfgLicense.files) {
    const dest = path.join(tempPayload, item.path);
    const src = path.join(payload.root, item.path);
    const fallback = path.resolve(__dirname, '../assets/licenses/MFG-Unlocker-LICENSE.txt');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(fs.existsSync(src) ? src : fallback, dest);
  }
  return {
    tempPayload,
    async addIntel() {
      const sdkDir = path.join(root, 'xess-sdk');
      await unpack(xessZip, sdkDir);
      const intelPack = catalog.packs.find(p => p.id === 'xemfg-intel');
      for (const item of intelPack.files) {
        const dest = path.join(tempPayload, item.path);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(sdkDir, item.archivePath), dest);
      }
      return sdkDir;
    },
  };
}

test('real MFGUnlocker-v1.8.0.zip deploys mfg-scene-feed on DX11 RTX (3 Streamline files) and AMD/Intel (RTXMFG-XeSS only)',
  { skip: !archivesDir || !fs.existsSync(path.join(archivesDir, 'MFGUnlocker-v1.8.0.zip')) }, async t => {
    const root = temp(t);
    const zip180 = path.join(archivesDir, 'MFGUnlocker-v1.8.0.zip');
    const xessZip = path.join(archivesDir, 'XeSS_SDK_3.0.2.zip');
    const userDataDir = path.join(root, 'profile');
    const lib = new ComponentLibrary(userDataDir);

    const unpacked = path.join(root, 'unpacked-180');
    await unpack(zip180, unpacked);
    const mapped = await mapFiles(unpacked, 'mfg-universal');
    const pkg180 = await lib.importPackage({ component: 'mfg-universal', version: '1.8.0', files: mapped, archiveSha256: sha(zip180) });
    assert.equal(pkg180.files.length, 4);

    const rp = buildRealPayload(root, xessZip);
    const reviews = new ComponentReview(userDataDir);

    // 1. NVIDIA RTX DX11 game without DLSS
    const rtxDir = path.join(root, 'RealRtxDx11');
    const rtxExe = writePe(path.join(rtxDir, 'game.exe'), { text: 'D3D11CreateDevice' });
    fs.writeFileSync(path.join(rtxDir, 'save.dat'), 'user save');
    const rtxOpts = {
      gameDir: rtxDir, exePath: rtxExe, payloadDir: rp.tempPayload, userDataDir,
      nvidiaPresent: true, gpuName: 'NVIDIA GeForce RTX 4080',
      route: 'mfg-scene-feed', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 11',
      target: { hasNativeDlss: false, hasNativeDlssFg: false, hasGameStreamlineFg: false },
      graphics: { mfgPackageId: pkg180.id },
    };
    const plan = await reviews.run(rtxDir, { kind: 'enhanced', config: rtxOpts }, () => backends.install(rtxOpts));
    await reviews.run(rtxDir, { kind: 'enhanced', config: rtxOpts }, () => backends.install(rtxOpts), plan.preview.token);
    assert.equal(sha(path.join(rtxDir, 'version.dll')), 'a47812c928da82cb759a4bb1da013d8a6cb3ccbbe75115b362f7b681f072f795');
    assert.equal(sha(path.join(rtxDir, 'RTXMFG-Streamline/sl.interposer.dll')), '8c87c9499461da561edd529aa9bf7831d67d7b94ebb1c1a5ed54ef4934e1ea4c');
    assert.equal(sha(path.join(rtxDir, 'RTXMFG-Streamline/LICENSE-Streamline.txt')), '7b6f23e7d6f3ad6292f9308d2b42cdc3d82ae4e9b2abb55f230279d83bedd43d');
    assert.equal(sha(path.join(rtxDir, 'RTXMFG-Streamline/Streamline-3rd-party-licenses.md')), 'cb251639994465f31d2178c16acedf1ff4f9cef1c370a09782ed36d4c86c1dca');
    assert.equal(fs.existsSync(path.join(rtxDir, 'RTXMFG-XeSS')), false);
    const rtxStatus = optionalGraphics.inspect(rtxDir, backends.readManifest(rtxDir), userDataDir);
    assert.equal(rtxStatus.providerVersion, '1.8.0');
    assert.equal(rtxStatus.filesPresent, true);
    assert.equal(rtxStatus.streamlineInstalled, true);
    await backends.restore(rtxDir);
    assert.equal(fs.existsSync(path.join(rtxDir, 'version.dll')), false);
    assert.equal(fs.existsSync(path.join(rtxDir, 'RTXMFG-Streamline/sl.interposer.dll')), false);
    assert.equal(fs.readFileSync(path.join(rtxDir, 'save.dat'), 'utf8'), 'user save');

    // 2. AMD/Intel DX12 game without DLSS (NO NVIDIA Streamline files!)
    if (fs.existsSync(xessZip)) {
      await rp.addIntel();
      const amdDir = path.join(root, 'RealAmdDx12');
      const amdExe = writePe(path.join(amdDir, 'game.exe'), { text: 'D3D12CreateDevice' });
      const amdOpts = {
        gameDir: amdDir, exePath: amdExe, payloadDir: rp.tempPayload, userDataDir,
        nvidiaPresent: false, gpuName: 'AMD Radeon RX 7900 XTX',
        route: 'mfg-scene-feed', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12',
        target: { hasNativeDlss: false, hasNativeDlssFg: false, hasGameStreamlineFg: false },
        graphics: { mfgPackageId: pkg180.id, multiplier: 4 },
      };
      await backends.install(amdOpts);
      assert.equal(sha(path.join(amdDir, 'version.dll')), 'a47812c928da82cb759a4bb1da013d8a6cb3ccbbe75115b362f7b681f072f795');
      assert.equal(fs.existsSync(path.join(amdDir, 'RTXMFG-Streamline')), false);
      assert.ok(fs.existsSync(path.join(amdDir, 'RTXMFG-XeSS/libxess_fg.dll')));
      assert.ok(fs.existsSync(path.join(amdDir, 'RTXMFG-XeSS/libxell.dll')));
      assert.equal(optionalGraphics.inspect(amdDir, backends.readManifest(amdDir), userDataDir).multiplier, 4);
      await backends.restore(amdDir);
      assert.equal(fs.existsSync(path.join(amdDir, 'version.dll')), false);
      assert.equal(fs.existsSync(path.join(amdDir, 'RTXMFG-XeSS/libxess_fg.dll')), false);
    }
  });

test('real dashdogy OptiScaler 1.7.2 host retains Vulkan support while 1.8.0 restricts Vulkan and refuses downgrade',
  { skip: !archivesDir || !fs.existsSync(path.join(archivesDir, '172-OptiScaler.dll')) || !fs.existsSync(path.join(archivesDir, 'OptiScaler.dll')) || !fs.existsSync(path.join(archivesDir, 'XeSS_SDK_3.0.2.zip')) }, async t => {
    const root = temp(t, 'nf-hostcmp-real-');
    const host172 = path.join(archivesDir, '172-OptiScaler.dll');
    const host180 = path.join(archivesDir, 'OptiScaler.dll');
    assert.equal(sha(host172), '473f7a3aef9632f797e7ab39492d5ad827822e80331103b53e12addee58a7bc1');
    assert.equal(sha(host180), 'faf0047d4cb4f420da9688aef240f3bf6d9c94524c80eeccdb0f85c456eac4c6');

    const sdkDir = path.join(root, 'xess-sdk');
    await unpack(path.join(archivesDir, 'XeSS_SDK_3.0.2.zip'), sdkDir);
    const intelPack = catalog.packs.find(p => p.id === 'xemfg-intel');

    function setupHost(name, dllFile) {
      const dir = path.join(root, name);
      const exe = writePe(path.join(dir, 'game.exe'), { text: 'D3D12CreateDevice' });
      fs.mkdirSync(path.join(dir, 'OptiScaler'));
      fs.writeFileSync(path.join(dir, 'OptiScaler.ini'), '[Libraries]\r\nOptiDllPath=auto\r\n[Plugins]\r\nLoadAsiPlugins=false\r\n[FrameGen]\r\nFGInput=auto\r\nFGOutput=auto\r\n');
      fs.copyFileSync(dllFile, path.join(dir, 'winmm.dll'));
      for (const item of ['libxell.dll', 'libxess_fg.dll']) {
        const spec = intelPack.files.find(f => path.basename(f.path) === item);
        fs.copyFileSync(path.join(sdkDir, spec.archivePath), path.join(dir, 'OptiScaler', item));
      }
      return { dir, exe };
    }

    const g172 = setupHost('h172', host172);
    const info172 = xemfgOpti.hostFile(g172.exe, false);
    assert.ok(info172);
    assert.equal(info172.support, 'dx12-vulkan');
    assert.equal(info172.paired, true);

    const g180 = setupHost('h180', host180);
    const info180 = xemfgOpti.hostFile(g180.exe, false);
    assert.ok(info180);
    assert.equal(info180.hostVersion, 'mfgunlocker-v1.8.0');
    assert.equal(info180.support, 'dx12');
    assert.equal(info180.paired, false);
  });

test('real MFGUnlocker-v1.8.1.zip and a simulated 1.8.2 patch deploy mfg-scene-feed on DX11 RTX and AMD/Intel and restore cleanly',
  { skip: !archivesDir || !fs.existsSync(path.join(archivesDir, 'MFGUnlocker-v1.8.1.zip')) }, async t => {
    const root = temp(t, 'nf-sf181-real-');
    const { zip } = require('./fixtures/component-zip');
    const { ComponentUpdates, candidates } = require('../src/core/component-updates');
    const patches = require('../src/core/component-patches');
    const { PROVIDERS } = require('../src/core/component-definitions');
    const hashBuf = data => crypto.createHash('sha256').update(data).digest('hex');

    const zip181 = path.join(archivesDir, 'MFGUnlocker-v1.8.1.zip');
    const xessZip = path.join(archivesDir, 'XeSS_SDK_3.0.2.zip');
    const userDataDir = path.join(root, 'profile');
    const lib = new ComponentLibrary(userDataDir);

    const unpacked = path.join(root, 'unpacked-181');
    await unpack(zip181, unpacked);
    const mapped = await mapFiles(unpacked, 'mfg-universal');
    const pkg181 = await lib.importPackage({ component: 'mfg-universal', version: '1.8.1', files: mapped, archiveSha256: sha(zip181) });
    assert.equal(pkg181.files.length, 4);

    // Simulate a future 1.8.2 patch using the verified 1.8.1 files
    const dll181 = fs.readFileSync(path.join(unpacked, 'MFGUnlocker.dll'));
    const dll182 = Buffer.from(dll181);
    const sig = Buffer.from([0xbd, 0x04, 0xef, 0xfe]);
    let at = -1, patched = false;
    while ((at = dll182.indexOf(sig, at + 1)) !== -1) {
      if (dll182.readUInt32LE(at + 8) === (1 * 65536 + 8) && (dll182.readUInt32LE(at + 12) >>> 16) === 1) {
        dll182.writeUInt16LE(2, at + 14);
        patched = true;
        break;
      }
    }
    assert.ok(patched);
    const slRel = 'Only for games without DLSS/RTXMFG-Streamline/sl.interposer.dll';
    const licRel = 'Only for games without DLSS/RTXMFG-Streamline/LICENSE-Streamline.txt';
    const thirdRel = 'Only for games without DLSS/RTXMFG-Streamline/Streamline-3rd-party-licenses.md';
    const zip182Bytes = zip([
      ['MFGUnlocker.dll', dll182],
      [slRel, fs.readFileSync(path.join(unpacked, slRel))],
      [licRel, fs.readFileSync(path.join(unpacked, licRel))],
      [thirdRel, fs.readFileSync(path.join(unpacked, thirdRel))],
    ]);
    const url182 = 'https://github.com/' + PROVIDERS.universal.repo + '/releases/download/v1.8.2/MFGUnlocker-v1.8.2.zip';
    const row182 = candidates([{ tag_name: 'v1.8.2', assets: [{ id: 1, name: 'MFGUnlocker-v1.8.2.zip',
      browser_download_url: url182, digest: 'sha256:' + hashBuf(zip182Bytes), size: zip182Bytes.length }] }], 'universal')[0];
    const updates = new ComponentUpdates(lib, {
      fetcher: async (url) => {
        assert.equal(url, url182);
        return new Response(zip182Bytes, { headers: { 'content-length': String(zip182Bytes.length) } });
      },
    });
    await require('../src/core/file-journal').atomicJson(updates.cache, { sourcesVersion: 8, candidates: [row182], errors: [] });
    const dl182 = await updates.download(row182.id, { priority: 'github' });
    assert.equal(dl182.compatibility.gameSelectable, true);
    assert.equal(dl182.compatibility.engine.capabilities.sceneFeedStreamline, true);

    patches.useProfile(userDataDir);
    t.after(() => patches.useProfile(undefined));
    const rp = buildRealPayload(root, xessZip);
    if (fs.existsSync(xessZip)) await rp.addIntel();
    const reviews = new ComponentReview(userDataDir);

    for (const [ver, pkgId, dllSha] of [
      ['1.8.1', pkg181.id, '9e2173a119684b0352f3390cd762905239ffcc23ad52b1011949700c5d1e8fa7'],
      ['1.8.2', dl182.package.id, hashBuf(dll182)],
    ]) {
      const rtxDir = path.join(root, 'RealRtxDx11-' + ver);
      const rtxExe = writePe(path.join(rtxDir, 'game.exe'), { text: 'D3D11CreateDevice' });
      const rtxOpts = {
        gameDir: rtxDir, exePath: rtxExe, payloadDir: rp.tempPayload, userDataDir,
        nvidiaPresent: true, gpuName: 'NVIDIA GeForce RTX 4080',
        route: 'mfg-scene-feed', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 11',
        target: { hasNativeDlss: false, hasNativeDlssFg: false, hasGameStreamlineFg: false },
        graphics: { mfgPackageId: pkgId },
      };
      const plan = await reviews.run(rtxDir, { kind: 'enhanced', config: rtxOpts }, () => backends.install(rtxOpts));
      await reviews.run(rtxDir, { kind: 'enhanced', config: rtxOpts }, () => backends.install(rtxOpts), plan.preview.token);
      assert.equal(sha(path.join(rtxDir, 'version.dll')), dllSha);
      assert.equal(sha(path.join(rtxDir, 'RTXMFG-Streamline/sl.interposer.dll')), '8c87c9499461da561edd529aa9bf7831d67d7b94ebb1c1a5ed54ef4934e1ea4c');
      assert.equal(fs.existsSync(path.join(rtxDir, 'RTXMFG-XeSS')), false);
      const rtxStatus = optionalGraphics.inspect(rtxDir, backends.readManifest(rtxDir), userDataDir);
      assert.equal(rtxStatus.providerVersion, ver);
      assert.equal(rtxStatus.filesPresent, true);
      assert.equal(rtxStatus.streamlineInstalled, true);
      await backends.restore(rtxDir);
      assert.equal(fs.existsSync(path.join(rtxDir, 'version.dll')), false);
      assert.equal(fs.existsSync(path.join(rtxDir, 'RTXMFG-Streamline/sl.interposer.dll')), false);

      if (fs.existsSync(xessZip)) {
        const amdDir = path.join(root, 'RealAmdDx12-' + ver);
        const amdExe = writePe(path.join(amdDir, 'game.exe'), { text: 'D3D12CreateDevice' });
        await backends.install({
          gameDir: amdDir, exePath: amdExe, payloadDir: rp.tempPayload, userDataDir,
          nvidiaPresent: false, gpuName: 'AMD Radeon RX 7900 XTX',
          route: 'mfg-scene-feed', bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12',
          target: { hasNativeDlss: false, hasNativeDlssFg: false, hasGameStreamlineFg: false },
          graphics: { mfgPackageId: pkgId, multiplier: 4 },
        });
        assert.equal(sha(path.join(amdDir, 'version.dll')), dllSha);
        assert.equal(fs.existsSync(path.join(amdDir, 'RTXMFG-Streamline')), false);
        assert.ok(fs.existsSync(path.join(amdDir, 'RTXMFG-XeSS/libxess_fg.dll')));
        assert.equal(optionalGraphics.inspect(amdDir, backends.readManifest(amdDir), userDataDir).providerVersion, ver);
        await backends.restore(amdDir);
        assert.equal(fs.existsSync(path.join(amdDir, 'version.dll')), false);
      }
    }
  });
