import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { crc32 } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PROVIDERS } = require('../src/core/component-definitions');
const { indexV3Url } = require('../src/core/component-index-v3');
const { indexUrl } = require('../src/core/component-index');
const { buildIndexV3 } = require('../scripts/build-component-index-v3.cjs');
const engines = require('../src/core/engine-packages');
const optiscaler = require('../src/core/optiscaler');
const runtimeCatalog = require('../src/core/runtime-catalog.json');
const { writePe, writeProvider } = require('./fixtures/pe');
const checker = require('../scripts/check-upstream-compatibility.cjs');

const CLI = path.resolve(import.meta.dirname, '../scripts/check-upstream-compatibility.cjs');
const sha = data => crypto.createHash('sha256').update(data).digest('hex');

function makeTemp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-upstream-compat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const { name, data = Buffer.alloc(0), isDir = false } of entries) {
    const buf = isDir ? Buffer.alloc(0) : (Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'));
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(buf) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(buf.length, 18);
    local.writeUInt32LE(buf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, buf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(buf.length, 20);
    central.writeUInt32LE(buf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    if (isDir) central.writeUInt32LE(0x10, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + buf.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

// Construct a valid, non-executable 64-bit PE DLL with real Export, Import, and Version Resource directories.
function writeRichPeDll(filePath, {
  version = [2, 5, 2, 0],
  exportName = 'rtx-encore.dll',
  exports = ['DirectInput8Create', 'GetFileVersionInfoW'],
  imports = { 'kernel32.dll': ['GetModuleHandleW', 'LoadLibraryW'], 'dxgi.dll': ['CreateDXGIFactory1'] },
  text = '',
} = {}) {
  const buf = Buffer.alloc(0x8000);
  const peOff = 0x80;
  const optOff = peOff + 24;
  const optSize = 240;
  const ddOff = optOff + 112;
  const secOff = optOff + optSize;

  // DOS + PE header
  buf.writeUInt16LE(0x5a4d, 0);
  buf.writeUInt32LE(peOff, 0x3c);
  buf.writeUInt32LE(0x00004550, peOff);
  buf.writeUInt16LE(0x8664, peOff + 4); // AMD64
  buf.writeUInt16LE(1, peOff + 6); // 1 section
  buf.writeUInt16LE(optSize, peOff + 20);
  buf.writeUInt16LE(0x2022, peOff + 22); // DLL + executable image flag
  buf.writeUInt16LE(0x20b, optOff); // PE32+

  // Single section mapping RVA 0x1000..0x8000 -> raw 0x0400..0x7400
  const secRva = 0x1000;
  const secRaw = 0x0400;
  const secSize = 0x7000;
  buf.write('.rdata', secOff, 'ascii');
  buf.writeUInt32LE(secSize, secOff + 8);
  buf.writeUInt32LE(secRva, secOff + 12);
  buf.writeUInt32LE(secSize, secOff + 16);
  buf.writeUInt32LE(secRaw, secOff + 20);

  const toRva = raw => secRva + (raw - secRaw);
  let cursor = secRaw;
  const alloc = (len, align = 8) => {
    cursor = (cursor + (align - 1)) & ~(align - 1);
    const at = cursor;
    cursor += len;
    return at;
  };
  const putStr = s => {
    const at = alloc(s.length + 1, 2);
    buf.write(s, at, 'latin1');
    buf[at + s.length] = 0;
    return toRva(at);
  };

  // Export directory (data dir 0)
  const expHdr = alloc(40, 8);
  const expFuncTable = alloc(exports.length * 4, 4);
  const expNameTable = alloc(exports.length * 4, 4);
  const expOrdTable = alloc(exports.length * 2, 2);
  const expModRva = putStr(exportName);

  buf.writeUInt32LE(expModRva, expHdr + 12);
  buf.writeUInt32LE(1, expHdr + 16); // ordinal base
  buf.writeUInt32LE(exports.length, expHdr + 20);
  buf.writeUInt32LE(exports.length, expHdr + 24);
  buf.writeUInt32LE(toRva(expFuncTable), expHdr + 28);
  buf.writeUInt32LE(toRva(expNameTable), expHdr + 32);
  buf.writeUInt32LE(toRva(expOrdTable), expHdr + 36);
  const expNameRvas = exports.map(name => putStr(name));
  const expEnd = cursor;
  const codeStub = alloc(16, 16);
  buf[codeStub] = 0xc3; // ret (outside export dir, never executed)
  for (let i = 0; i < exports.length; i++) {
    buf.writeUInt32LE(toRva(codeStub), expFuncTable + i * 4);
    buf.writeUInt32LE(expNameRvas[i], expNameTable + i * 4);
    buf.writeUInt16LE(i, expOrdTable + i * 2);
  }
  buf.writeUInt32LE(toRva(expHdr), ddOff + 0);
  buf.writeUInt32LE(expEnd - expHdr, ddOff + 4);

  // Import directory (data dir 1)
  const modEntries = Object.entries(imports);
  const impTable = alloc((modEntries.length + 1) * 20, 8);
  for (let i = 0; i < modEntries.length; i++) {
    const [mod, syms] = modEntries[i];
    const thunk = alloc((syms.length + 1) * 8, 8);
    for (let j = 0; j < syms.length; j++) {
      const hintName = alloc(2 + syms[j].length + 1, 2);
      buf.writeUInt16LE(0, hintName);
      buf.write(syms[j], hintName + 2, 'latin1');
      buf.writeBigUInt64LE(BigInt(toRva(hintName)), thunk + j * 8);
    }
    const desc = impTable + i * 20;
    buf.writeUInt32LE(toRva(thunk), desc + 0);
    buf.writeUInt32LE(putStr(mod), desc + 12);
    buf.writeUInt32LE(toRva(thunk), desc + 16);
  }
  buf.writeUInt32LE(toRva(impTable), ddOff + 8);
  buf.writeUInt32LE((modEntries.length + 1) * 20, ddOff + 12);

  // Resource directory (data dir 2) -> RT_VERSION with VS_FIXEDFILEINFO
  const rsrcBase = alloc(0x180, 16);
  const verBlob = alloc(64, 4);
  buf.writeUInt16LE(1, rsrcBase + 0x00 + 14);
  buf.writeUInt32LE(16, rsrcBase + 0x10);
  buf.writeUInt32LE(0x80000020, rsrcBase + 0x14);
  buf.writeUInt16LE(1, rsrcBase + 0x20 + 14);
  buf.writeUInt32LE(1, rsrcBase + 0x30);
  buf.writeUInt32LE(0x80000040, rsrcBase + 0x34);
  buf.writeUInt16LE(1, rsrcBase + 0x40 + 14);
  buf.writeUInt32LE(1033, rsrcBase + 0x50);
  buf.writeUInt32LE(0x60, rsrcBase + 0x54);
  buf.writeUInt32LE(toRva(verBlob), rsrcBase + 0x60);
  buf.writeUInt32LE(64, rsrcBase + 0x64);
  buf.writeUInt32LE(0xfeef04bd, verBlob);
  buf.writeUInt32LE(((version[0] << 16) | version[1]) >>> 0, verBlob + 8);
  buf.writeUInt32LE(((version[2] << 16) | version[3]) >>> 0, verBlob + 12);
  buf.writeUInt32LE(toRva(rsrcBase), ddOff + 16);
  buf.writeUInt32LE(0x180, ddOff + 20);

  if (text) {
    const strAt = alloc(Buffer.byteLength(text, 'utf8') + 2, 16);
    buf.write(text, strAt, 'utf8');
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buf);
  return filePath;
}

test('index-driven discovery identifies newer unadapted MFG, Encore, and OptiScaler releases while skipping baselines and falling back v3 -> v2 without credentials', async t => {
  const dir = makeTemp(t);
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const publicRepo = 'example/NeuralFrame';
  const v3Url = indexV3Url(publicRepo);
  const v2Url = indexUrl(publicRepo);

  const mfg181 = engines.byVersion('mfg-universal', '1.8.1');
  const encore252 = engines.byVersion('encore', '2.5.2');
  const opti17 = optiscaler.RELEASES.find(r => r.version === '0.10.17');
  const mfgAddon = runtimeCatalog.packs.find(p => p.id === 'mfg-renodx').files.find(f=>f.path.endsWith('.addon64'));

  const releaseRow = (repo, tag, id, name, digest, size = 4096) => ({
    id,
    tag_name: tag,
    prerelease: tag === 'payloads',
    published_at: iso,
    assets: [{
      id: id + 100,
      name,
      size,
      digest: 'sha256:' + digest,
      created_at: iso,
      browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
    }],
  });

  const digestNew = 'd'.repeat(64);
  const digestDrift = 'e'.repeat(64);
  const knownRelease = (provider, version, id) => {
    const { url, sha256, size } = optiscaler.RELEASES.find(r => r.version === version);
    const [tag, asset] = url.split('/').slice(-2);
    return [PROVIDERS[provider].repo, [releaseRow(PROVIDERS[provider].repo, tag, id, asset, sha256, size)]];
  };
  const upstreamMap = new Map([
    knownRelease('feeder-presr', '0.8.92-presr', 600),
    [PROVIDERS.optiscaler.repo, ['0.2.0-patch1','0.1.1.5-dlssnr'].map((v,i)=>knownRelease('optiscaler',v,700+i)[1][0])],
    [PROVIDERS.universal.repo, [
      releaseRow(PROVIDERS.universal.repo, 'v1.8.2', 101, 'MFGUnlocker-v1.8.2.zip', digestNew),
      releaseRow(PROVIDERS.universal.repo, 'v1.8.1', 100, 'MFGUnlocker-v1.8.1.zip', mfg181.archiveSha256),
      releaseRow(PROVIDERS.universal.repo, 'v1.6.9', 99, 'MFGUnlocker-v1.6.9.zip', '1'.repeat(64)),
    ]],
    [PROVIDERS.mfg.repo, [
      releaseRow(PROVIDERS.mfg.repo, '1.6.0', 201, 'renodx-mfgunlock.addon64', digestNew),
      releaseRow(PROVIDERS.mfg.repo, '1.5.5', 200, 'renodx-mfgunlock.addon64', mfgAddon.sha256),
    ]],
    [PROVIDERS.encore.repo, [
      releaseRow(PROVIDERS.encore.repo, 'v2.7.0', 301, 'RTX-Encore-v2.7.0.zip', digestNew),
      releaseRow(PROVIDERS.encore.repo, 'v2.5.2', 300, 'RTX-Encore-v2.5.2.zip', encore252.archiveSha256),
      releaseRow(PROVIDERS.encore.repo, 'v2.2.0', 299, 'RTX-Encore-v2.2.0.zip', '2'.repeat(64)),
    ]],
    [PROVIDERS['shyvortex-presr'].repo, [
      releaseRow(PROVIDERS['shyvortex-presr'].repo, 'v0.10.18', 401, 'OptiScaler-NR-v0.10.18.zip', digestNew),
      releaseRow(PROVIDERS['shyvortex-presr'].repo, 'v0.10.17', 400, 'OptiScaler-NR-v0.10.17.zip', opti17.sha256, opti17.size),
    ]],
    [PROVIDERS['optiscaler-presr'].repo, {
      id: 500,
      tag_name: 'payloads',
      prerelease: true,
      published_at: iso,
      assets: [
        {
          id: 501,
          name: `optiscaler-nr-0.10.17-base-${digestNew.slice(0, 12)}.zip`,
          size: 4096,
          digest: 'sha256:' + digestNew,
          created_at: iso,
          browser_download_url: `https://github.com/${PROVIDERS['optiscaler-presr'].repo}/releases/download/payloads/optiscaler-nr-0.10.17-base-${digestNew.slice(0, 12)}.zip`,
        },
        {
          id: 502,
          name: `optiscaler-nr-0.10.16-base-${digestDrift.slice(0, 12)}.zip`,
          size: 4096,
          digest: 'sha256:' + digestDrift,
          created_at: iso,
          browser_download_url: `https://github.com/${PROVIDERS['optiscaler-presr'].repo}/releases/download/payloads/optiscaler-nr-0.10.16-base-${digestDrift.slice(0, 12)}.zip`,
        },
      ],
    }],
  ]);

  const v3Index = await buildIndexV3(async url => {
    for (const [repo, payload] of upstreamMap) {
      if (url.includes(`/repos/${repo}/`)) return Response.json(payload);
    }
    if (url.includes('/tags?')) return Response.json([{ name: 'v6.8.0' }]);
    return Response.json([{ id: 1, tag_name: 'v1.0.0', prerelease: false, published_at: iso, assets: [] }]);
  }, { now: () => now });

  const v3File = path.join(dir, 'versions-v3.json');
  fs.writeFileSync(v3File, JSON.stringify(v3Index));

  // Offline metadata-only scan from local v3 file
  const scan = await checker.runCompatibilityScan({
    indexFile: v3File,
    targets: 'mfg,encore,optiscaler',
    noDownload: true,
  });
  assert.equal(scan.readOnly, true);
  assert.equal(scan.executedBinaries, false);
  assert.equal(scan.autoApproved, false);
  assert.equal(scan.activated, false);
  assert.equal(scan.ok, true, JSON.stringify(scan.errors));

  const byProvider = new Map(scan.providers.map(p => [p.provider, p]));
  for(const provider of ['optiscaler','feeder-presr','mfg']) {
    assert.equal(byProvider.get(provider).driftedKnownCount,0,provider+' must match original release digests and tags');
  }
  assert.doesNotMatch(checker.formatMarkdownReport(scan), /undefined/);
  assert.deepEqual(byProvider.get('universal').selectedForStaticCheck.map(x => x.version), ['1.8.2']);
  assert.deepEqual(byProvider.get('mfg').selectedForStaticCheck.map(x => x.version), ['1.6.0']);
  assert.deepEqual(byProvider.get('encore').selectedForStaticCheck.map(x => x.version), ['2.7.0']);
  assert.deepEqual(byProvider.get('shyvortex-presr').selectedForStaticCheck.map(x => x.version), ['0.10.18']);
  assert.deepEqual(
    byProvider.get('optiscaler-presr').selectedForStaticCheck.map(x => `${x.version}:${x.reason}`).sort(),
    ['0.10.16:known_version_digest_changed', '0.10.17:newer_than_baseline']
  );

  // Verify v3 -> v2 fallback and credential isolation in loadIndexRows
  const seenRequests = [];
  const loaded = await checker.loadIndexRows({
    publicRepository: publicRepo,
    fetcher: async (url, opts) => {
      seenRequests.push({ url, auth: opts?.headers?.Authorization, cred: opts?.credentials });
      if (url === v3Url) return new Response(null, { status: 404 });
      if (url === v2Url) {
        // Minimal valid v2 fallback test: return v3 error -> fallback fails cleanly if invalid; here verify v3 tried first
        return new Response(null, { status: 503 });
      }
      throw new Error('unexpected url: ' + url);
    },
  }).catch(err => ({ error: err }));
  assert.ok(loaded.error);
  assert.deepEqual(seenRequests.map(r => r.url), [v3Url, v2Url]);
  assert.ok(seenRequests.every(r => r.auth === undefined && r.cred === 'omit'));
});

test('static analysis of Encore 2.7.0-shaped archive vs 2.5.2 baseline reports PE ABI, config tokens, notice diff, and rollback review without executing binaries', async t => {
  const dir = makeTemp(t);
  const baseDll = writeRichPeDll(path.join(dir, 'base-encore.dll'), {
    version: [2, 5, 2, 0],
    exportName: 'rtx-encore.dll',
    exports: ['GetFileVersionInfoW', 'VerQueryValueW'],
    imports: { 'kernel32.dll': ['GetModuleHandleW', 'LoadLibraryW'], 'dxgi.dll': ['CreateDXGIFactory1'] },
    text: 'RTX Encore configVersion nrPass1Placement nrPass4Placement spatialAaQuality dlssCustomScale sl.interposer.dll rtx-encore.jsonc',
  });
  const candDll = writeRichPeDll(path.join(dir, 'cand-encore.dll'), {
    version: [2, 7, 0, 0],
    exportName: 'rtx-encore.dll',
    exports: ['GetFileVersionInfoW', 'VerQueryValueW', 'EncoreDiagExport'],
    imports: {
      'kernel32.dll': ['GetModuleHandleW', 'LoadLibraryW', 'VirtualProtect'],
      'dxgi.dll': ['CreateDXGIFactory1'],
      'vulkan-1.dll': ['vkGetInstanceProcAddr'],
    },
    text: 'RTX Encore configVersion nrPass1Placement nrPass4Placement spatialAaQuality dlssCustomScale sl.interposer.dll rtx-encore.jsonc rrPerformance rrEncore192 dlssRrPreset antiTearing libxess_fg.dll',
  });
  const proxyDll = writePe(path.join(dir, 'proxy-version.dll'), { bitness: 64, version: [2, 7, 0, 0] });

  const baseZip = path.join(dir, 'RTX-Encore-v2.5.2.zip');
  fs.writeFileSync(baseZip, createStoredZip([
    { name: 'rtx-encore.dll', data: fs.readFileSync(baseDll) },
    { name: 'THIRD-PARTY-NOTICES.md', data: '# Notices\nStreamline 2.14\nDear ImGui\n' },
    { name: 'alternative-proxies/version.dll', data: fs.readFileSync(proxyDll) },
  ]));
  const candZip = path.join(dir, 'RTX-Encore-v2.7.0.zip');
  fs.writeFileSync(candZip, createStoredZip([
    { name: 'rtx-encore.dll', data: fs.readFileSync(candDll) },
    { name: 'THIRD-PARTY-NOTICES.md', data: '# Notices\nStreamline 2.14\nDear ImGui\nIntel XeSS SDK 3.0\n' },
    { name: 'alternative-proxies/version.dll', data: fs.readFileSync(proxyDll) },
    { name: 'rtx-encore-extra.jsonc', data: '{"configVersion":4,"rayReconstruction":{"rrPerformance":true}}' },
  ]));

  const report = await checker.analyzeLocalPackage({
    provider: 'encore',
    archivePath: candZip,
    version: '2.7.0',
    baselineArchivePath: baseZip,
  });

  assert.equal(report.readOnly, true);
  assert.equal(report.executedBinaries, false);
  assert.equal(report.autoApproved, false);
  assert.equal(report.activated, false);
  assert.equal(report.ok, true);
  assert.equal(report.patchPolicy.offered, false);
  assert.equal(report.hostBinary.pe.bitness, 64);
  assert.equal(report.hostBinary.pe.fileVersion, '2.7.0.0');
  assert.equal(report.hostBinary.diffVsBaseline.abiChanged, true);
  assert.deepEqual(report.hostBinary.diffVsBaseline.exports.added, ['EncoreDiagExport']);
  assert.deepEqual(report.hostBinary.diffVsBaseline.importModules.added, ['vulkan-1.dll']);
  assert.deepEqual(report.hostBinary.diffVsBaseline.importSymbols['kernel32.dll'].added, ['VirtualProtect']);
  assert.ok(report.configTokensDiff.added.includes('rrPerformance'));
  assert.ok(report.configTokensDiff.added.includes('rrEncore192'));
  assert.ok(report.configTokensDiff.added.includes('antiTearing'));
  assert.equal(report.noticeDiff.changed, true);
  assert.ok(report.noticeDiff.lineSummary.addedSample.includes('Intel XeSS SDK 3.0'));
  assert.deepEqual(report.layout.diff.added.map(f => f.path), ['rtx-encore-extra.jsonc']);
  assert.ok(report.reviewItems.some(i => i.category === 'encore-config'));
  assert.ok(report.reviewItems.some(i => i.category === 'rollback'));
  assert.ok(report.reviewItems.some(i => i.category === 'license'));
  assert.ok(report.reviewItems.some(i => i.category === 'abi'));

  const md = checker.formatMarkdownReport({
    schema: 1,
    generatedAt: new Date().toISOString(),
    providers: [],
    analyses: [report],
    errors: [],
  });
  assert.match(md, /executedBinaries=false/);
  assert.match(md, /autoApproved=false/);
  assert.match(md, /rrPerformance/);
});

test('static analysis covers MFG Universal (with RTXMFG-Streamline companion check) and standalone MFG RenoDX addon64', async t => {
  const dir = makeTemp(t);
  const mfgDll = writeRichPeDll(path.join(dir, 'MFGUnlocker.dll'), {
    version: [1, 8, 2, 0],
    exportName: 'MFGUnlocker.dll',
    exports: ['GetFileVersionInfoW'],
    text: 'MFGUnlocker xemfgStandalone xemfgStreamline xemfgFrames followGame sl.interposer.dll dlss5Preset dlss5BlendStrength dlss5ColorStrength intervalLogging MFG-Unlocker RTXMFG-Universal.json blockHudless xemfgDynamic RTX40MFG-UI.ini RTXMFG-XeSS RTXMFG-Streamline SceneFeed',
  });
  const slInterposer = writeRichPeDll(path.join(dir, 'sl.interposer.dll'), {
    version: [2, 14, 16, 0],
    exportName: 'sl.interposer.dll',
    exports: ['slInit', 'slShutdown', 'slGetFeatureFunction'],
  });

  const mfgZip = path.join(dir, 'MFGUnlocker-v1.8.2.zip');
  fs.writeFileSync(mfgZip, createStoredZip([
    { name: 'MFGUnlocker.dll', data: fs.readFileSync(mfgDll) },
    { name: 'MFG-Unlocker-LICENSE.txt', data: 'MIT License modified' },
    { name: 'Only for games without DLSS/RTXMFG-Streamline/sl.interposer.dll', data: fs.readFileSync(slInterposer) },
    { name: 'Only for games without DLSS/RTXMFG-Streamline/LICENSE-Streamline.txt', data: 'NVIDIA Streamline' },
    { name: 'Only for games without DLSS/RTXMFG-Streamline/Streamline-3rd-party-licenses.md', data: 'Notices' },
  ]));

  const mfgReport = await checker.analyzeLocalPackage({
    provider: 'universal',
    archivePath: mfgZip,
    version: '1.8.2',
  });
  assert.equal(mfgReport.family, 'mfg');
  assert.equal(mfgReport.autoApproved, false);
  assert.equal(mfgReport.executedBinaries, false);
  assert.equal(mfgReport.markers.missingRequired.length, 0);
  assert.equal(mfgReport.streamlineCheck.missing.length, 0);
  assert.equal(mfgReport.streamlineCheck.changed.length, 3);
  assert.equal(mfgReport.streamlineCheck.invalidInterposer, false);
  assert.ok(mfgReport.reviewItems.some(i => i.category === 'streamline'));
  assert.ok(mfgReport.reviewItems.some(i => i.category === 'rollback'));

  // Standalone .addon64 check for mavismmg/MFGAdaUnlock-RenoDx
  const addonPath = writeRichPeDll(path.join(dir, 'renodx-mfgunlock.addon64'), {
    version: [1, 6, 0, 0],
    exportName: 'renodx-mfgunlock.addon64',
    exports: ['AddonInit'],
    text: 'ReShade sl.dlss_g.dll nvngx_dlssg.dll MFGAdaUnlock',
  });
  const addonReport = await checker.analyzeLocalPackage({
    provider: 'mfg',
    archivePath: addonPath,
    version: '1.6.0',
  });
  assert.equal(addonReport.family, 'mfg');
  assert.equal(addonReport.hostBinary.pe.bitness, 64);
  assert.equal(addonReport.hostBinary.pe.fileVersion, '1.6.0.0');
  assert.equal(addonReport.markers.missingRequired.length, 0);
});

test('static analysis reuses OptiScaler offline checker for ShyVortex and inspects RTXManager localized packages with INI diff', async t => {
  const dir = makeTemp(t);
  const baseIniPath = path.join(dir, 'base.ini');
  fs.writeFileSync(baseIniPath, '[XeMFG]\nUnlockMFG=auto\nSource=Game\nMaxInterpolatedFrames=3\n[DlssNr]\nEnabled=auto\n');
  const nextIni = '[XeMFG]\nUnlockMFG=auto\nSource=Game\nMaxInterpolatedFrames=4\nNewOptiKey=true\n[DlssNr]\nEnabled=auto\n';

  const optiDll = writeRichPeDll(path.join(dir, 'dxgi.dll'), {
    version: [0, 10, 17, 0],
    exportName: 'dxgi.dll',
    exports: ['CreateDXGIFactory'],
    text: 'DlssNr OptiScaler.ini ProcessFilter EnableDlssInputs sl.interposer.dll XeMFG MaxInterpolatedFrames',
  });

  const localizedZip = path.join(dir, 'optiscaler-nr-0.10.17-base-123456abcdef.zip');
  fs.writeFileSync(localizedZip, createStoredZip([
    { name: 'dxgi.dll', data: fs.readFileSync(optiDll) },
    { name: 'OptiScaler.ini', data: nextIni },
    { name: 'setup_windows.bat', data: 'echo should be blocked' },
  ]));

  const optiReport = await checker.analyzeLocalPackage({
    provider: 'optiscaler-presr',
    archivePath: localizedZip,
    version: '0.10.17',
    baselineIniPath: baseIniPath,
  });
  assert.equal(optiReport.family, 'optiscaler');
  assert.equal(optiReport.autoApproved, false);
  assert.equal(optiReport.executedBinaries, false);
  assert.deepEqual(optiReport.layout.blockedFiles.map(f => f.path), ['setup_windows.bat']);
  assert.deepEqual(optiReport.iniDiff.addedKeys, [{ section: 'XeMFG', key: 'NewOptiKey', value: 'true' }]);
  assert.deepEqual(optiReport.iniDiff.changedDefaults, [{ section: 'XeMFG', key: 'MaxInterpolatedFrames', oldValue: '3', newValue: '4' }]);
  assert.ok(optiReport.reviewItems.some(i => i.category === 'ini'));
  assert.ok(optiReport.reviewItems.some(i => i.category === 'security'));
});

test('security boundaries reject digest mismatch, traversal zips, untrusted download hosts, and enforce read-only CLI output', async t => {
  const dir = makeTemp(t);
  const badZip = path.join(dir, 'traversal.zip');
  fs.writeFileSync(badZip, createStoredZip([{ name: '../escape.dll', data: 'bad' }]));
  await assert.rejects(
    checker.analyzeLocalPackage({ provider: 'encore', archivePath: badZip, version: '2.7.0' }),
    /无效的组件路径|invalid relative path|Unsafe/i
  );

  const okDll = writePe(path.join(dir, 'rtx-encore.dll'), { bitness: 64, text: 'RTX Encore' });
  const zipPath = path.join(dir, 'RTX-Encore-v2.7.0.zip');
  const zipBytes = createStoredZip([{ name: 'rtx-encore.dll', data: fs.readFileSync(okDll) }]);
  fs.writeFileSync(zipPath, zipBytes);

  const badDigest = await checker.analyzeLocalPackage({
    provider: 'encore',
    archivePath: zipPath,
    version: '2.7.0',
    candidate: {
      provider: 'encore',
      component: 'encore',
      repo: PROVIDERS.encore.repo,
      tag: 'v2.7.0',
      name: 'RTX-Encore-v2.7.0.zip',
      size: zipBytes.length,
      sha256: '0'.repeat(64),
      url: `https://github.com/${PROVIDERS.encore.repo}/releases/download/v2.7.0/RTX-Encore-v2.7.0.zip`,
      downloadable: true,
    },
  });
  assert.equal(badDigest.integrity.ok, false);
  assert.equal(badDigest.ok, false);
  assert.ok(badDigest.reviewItems.some(i => i.severity === 'blocker' && i.category === 'integrity'));

  // Host & redirect allowlist check
  await assert.rejects(
    checker.downloadOfficialAsset(
      { repo: PROVIDERS.encore.repo, tag: 'v2.7.0', name: 'RTX-Encore-v2.7.0.zip', url: 'https://evil.example/RTX-Encore-v2.7.0.zip' },
      path.join(dir, 'out1.zip')
    ),
    /Blocked non-official asset URL/
  );
  await assert.rejects(
    checker.downloadOfficialAsset(
      { repo: PROVIDERS.encore.repo, tag: 'v2.7.0', name: 'RTX-Encore-v2.7.0.zip', url: `https://github.com/${PROVIDERS.encore.repo}/releases/download/v2.7.0/RTX-Encore-v2.7.0.zip` },
      path.join(dir, 'out2.zip'),
      { fetcher: async () => new Response(null, { status: 302, headers: { location: 'https://untrusted.example/file.zip' } }) }
    ),
    /Blocked redirect\/download host/
  );

  const existing = path.join(dir, 'existing.zip');
  fs.writeFileSync(existing, 'keep this file');
  const source = { repo: PROVIDERS.encore.repo, tag: 'v2.7.0', name: 'RTX-Encore-v2.7.0.zip',
    url: 'https://github.com/' + PROVIDERS.encore.repo + '/releases/download/v2.7.0/RTX-Encore-v2.7.0.zip' };
  await assert.rejects(checker.downloadOfficialAsset(source, existing, {
    fetcher: async () => new Response('new download'),
  }), { code: 'EEXIST' });
  assert.ok(fs.existsSync(existing), 'download cleanup removed a pre-existing archive after EEXIST');
  assert.equal(fs.readFileSync(existing, 'utf8'), 'keep this file');

  // CLI local archive mode writes JSON & Markdown reports without mutating repo files
  const jsonOut = path.join(dir, 'report.json');
  const mdOut = path.join(dir, 'report.md');
  const cliRes = spawnSync(process.execPath, [
    CLI, '--provider', 'encore', '--zip', zipPath, '--version', '2.7.0', '--json-out', jsonOut, '--markdown-out', mdOut,
  ], { encoding: 'utf8' });
  assert.equal(cliRes.status, 1, "A missing baseline file must fail the CLI check");
  const parsedOut = JSON.parse(fs.readFileSync(jsonOut, 'utf8'));
  assert.equal(parsedOut.readOnly, true);
  assert.equal(parsedOut.ok, false);
  assert.ok(parsedOut.analyses[0].reviewItems.some(i => i.category === "layout" && i.severity === "blocker"));
  assert.equal(parsedOut.autoApproved, false);
  assert.equal(parsedOut.executedBinaries, false);
  assert.match(fs.readFileSync(mdOut, 'utf8'), /上游新版兼容性静态检查报告/);
});

if (process.env.NEURALFRAME_MFG_ARCHIVES_DIR) {
  test('upstream scan maps original MFG 1.8.1 archive paths to all three checked deployment companions',async () => {
    const archivePath = path.join(process.env.NEURALFRAME_MFG_ARCHIVES_DIR, 'MFGUnlocker-v1.8.1.zip');
    const report = await checker.analyzeLocalPackage({provider:'universal',archivePath,version:'1.8.1'});
    assert.equal(report.archive.sha256, engines.byVersion('mfg-universal','1.8.1').archiveSha256);
    assert.equal(report.baselineVersion,'1.8.1');
    assert.equal(report.ok,true,JSON.stringify(report.reviewItems));
    assert.deepEqual(report.layout.diff.missing,[]);
    assert.equal(report.streamlineCheck.presentFiles.length,3);
    assert.deepEqual(report.streamlineCheck.missing,[]);
    assert.equal(report.streamlineCheck.invalidInterposer,false);
    assert.equal(report.autoApproved,false);
  });
}

test('standalone upstream compatibility workflow enforces read-only Linux static execution without touching release or index branches', () => {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const yml = fs.readFileSync(path.join(rootDir, '.github/workflows/upstream-compatibility.yml'), 'utf8');

  assert.match(yml, /permissions:\s*\r?\n\s*contents:\s*read\b/);
  assert.doesNotMatch(yml, /contents:\s*write\b/);
  assert.match(yml, /runs-on:\s*ubuntu-latest\b/);
  assert.match(yml, /schedule:/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /npm ci --ignore-scripts/);
  assert.match(yml, /scripts\/check-upstream-compatibility\.cjs/);
  assert.match(yml, /GITHUB_STEP_SUMMARY/);
  assert.match(yml, /actions\/upload-artifact@[a-f0-9]{40}/);
  assert.doesNotMatch(yml, /git push|gh release|electron-builder|refs\/heads\/component-index/);
});
