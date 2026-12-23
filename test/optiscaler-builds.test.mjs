import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import {
  DEFAULT_OPTI_BUILD_ID,
  OPTI_BUILDS,
  getOptiBuild,
  optiBuildIdFor,
  optiPairFor,
  isOptiChannelVersion,
} from '../src/shared/optiscaler-builds.js';
import {
  supported,
  presetsSupported,
  passesSupported,
  accelerationSupported,
  xemfgGameMaxFramesSupported,
  valid,
} from '../src/shared/optiscaler-controls.js';
import { projectEvidence } from '../src/shared/component-evidence.js';
import {
  buildLabel,
  sourceRoles,
  versionProjectEvidence,
  versionSources,
} from '../ui/src/features/libraryCatalog.ts';

const require = createRequire(import.meta.url);
const opti = require('../src/core/optiscaler.js');
const shyvortex = require('../src/core/optiscaler-shyvortex.json');
const { PROVIDERS } = require('../src/core/component-sources.js');

const SHY = 'ShyVortex/OptiScaler-NR-PreSR-MFG';
const RTX = 'pandaligx/RTX-FG-Manager';
const DAGHERBOU = 'Dagherbou/OptiScaler_DLSSNR';
const FEEDER = 'jlrouzies-fr/OptiScaler-DLSSNR-PreSR-Multipass';

const makeRow = (repo, version, extra = {}) => ({
  id: `${repo}:${version}`,
  packages: [],
  releases: [{
    repo,
    component: 'optiscaler',
    version,
    downloadable: true,
    releaseUrl: `https://github.com/${repo}/releases/tag/${repo === RTX ? 'payloads' : 'v' + version}`,
    ...extra,
  }],
});

test('manifest stays pure, frontend-safe, deeply frozen, and pinned to the 14 existing builds', () => {
  const source = fs.readFileSync(new URL('../src/shared/optiscaler-builds.js', import.meta.url), 'utf8');
  const code = source.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    (_, str) => str || ''
  );
  assert.doesNotMatch(code, /\brequire\s*\(|\bimport\s+|https?:\/\/|[a-f0-9]{64}|\.zip\b/i);
  assert.equal(DEFAULT_OPTI_BUILD_ID, '0.2.0-patch1');
  assert.equal(OPTI_BUILDS.length, 14);
  assert.equal(OPTI_BUILDS[0].id, DEFAULT_OPTI_BUILD_ID);
  assert.ok(Object.isFrozen(OPTI_BUILDS));

  const ids = new Set();
  const sourceVersions = new Set();
  const channelVersions = new Set();
  for (const entry of OPTI_BUILDS) {
    assert.ok(Object.isFrozen(entry));
    assert.ok(Object.isFrozen(entry.capabilities));
    assert.ok(!ids.has(entry.id), `duplicate id: ${entry.id}`);
    ids.add(entry.id);
    const sv = JSON.stringify([entry.provider, entry.upstreamVersion]);
    assert.ok(!sourceVersions.has(sv), `duplicate source/version: ${sv}`);
    sourceVersions.add(sv);
    const cv = JSON.stringify([entry.channel, entry.upstreamVersion]);
    assert.ok(!channelVersions.has(cv), `duplicate channel/version: ${cv}`);
    channelVersions.add(cv);
    assert.equal(PROVIDERS[entry.provider]?.repo, entry.repo, entry.id);
  }
  assert.throws(() => { OPTI_BUILDS.push(OPTI_BUILDS[0]); }, TypeError);
  assert.throws(() => { getOptiBuild('0.10.16').capabilities.acceleration = false; }, TypeError);
  assert.throws(() => { optiPairFor('0.10.16').localized = null; }, TypeError);
});

test('real RELEASES and shyvortex manifest match the shared build manifest contract', () => {
  assert.equal(opti.RELEASE.version, DEFAULT_OPTI_BUILD_ID);
  assert.equal(opti.RELEASES.length, OPTI_BUILDS.length);
  assert.deepEqual(opti.RELEASES.map(r => r.version), OPTI_BUILDS.map(b => b.id));

  for (const release of opti.RELEASES) {
    const meta = getOptiBuild(release.version);
    assert.ok(meta, `missing build metadata for ${release.version}`);
    assert.equal(meta.id, release.version);
    assert.equal(meta.label ?? undefined, release.label);
    assert.equal(meta.optionalUpdate, !!release.optionalUpdate);
    assert.equal(meta.optionalModel, !!release.optionalModel);
    assert.equal(meta.capabilities.nativeVulkanNr, !!release.nativeVulkanNr);
    assert.ok(
      release.url.startsWith(`https://github.com/${meta.repo}/releases/download/`),
      `${release.version} url ${release.url} does not match ${meta.repo}`
    );
    assert.equal(optiBuildIdFor(meta.provider, meta.upstreamVersion), release.version);
    assert.equal(optiBuildIdFor(meta.repo, meta.upstreamVersion), release.version);
    assert.equal(optiBuildIdFor(meta.repo.toUpperCase(), meta.upstreamVersion), release.version);
  }

  for (const raw of shyvortex.releases) {
    const id = optiBuildIdFor('shyvortex-presr', raw.version);
    assert.ok(id, `unmapped shyvortex release ${raw.version}`);
    const release = opti.RELEASES.find(r => r.version === id);
    assert.ok(release, `missing release for ${id}`);
    assert.equal(release.sha256, raw.sha256);
    assert.equal(release.url, raw.url);
  }
});

test('historical legacy bare IDs and modern +rtxfg IDs stay strictly separated', () => {
  for (const legacy of ['0.9.97', '0.10.0']) {
    assert.equal(optiBuildIdFor('optiscaler-presr', legacy), legacy);
    assert.equal(optiBuildIdFor(RTX, legacy), legacy);
    assert.equal(optiBuildIdFor('shyvortex-presr', legacy), legacy + '+shyvortex');
    assert.equal(optiBuildIdFor(SHY, legacy), legacy + '+shyvortex');
    assert.deepEqual(optiPairFor(legacy), { original: legacy + '+shyvortex', localized: legacy });
    assert.equal(isOptiChannelVersion(legacy), true);
    assert.equal(getOptiBuild(legacy).channel, 'localized');
    assert.equal(getOptiBuild(legacy + '+shyvortex').channel, 'original');
  }
  for (const modern of ['0.10.10', '0.10.11', '0.10.16']) {
    assert.equal(optiBuildIdFor('shyvortex-presr', modern), modern);
    assert.equal(optiBuildIdFor(SHY, modern), modern);
    assert.equal(optiBuildIdFor('optiscaler-presr', modern), modern + '+rtxfg');
    assert.equal(optiBuildIdFor(RTX, modern), modern + '+rtxfg');
    assert.deepEqual(optiPairFor(modern), { original: modern, localized: modern + '+rtxfg' });
    assert.equal(isOptiChannelVersion(modern), true);
    assert.equal(getOptiBuild(modern).channel, 'original');
    assert.equal(getOptiBuild(modern + '+rtxfg').channel, 'localized');
  }
  assert.equal(optiBuildIdFor('shyvortex-presr', '0.10.17'), '0.10.17');
  assert.equal(optiBuildIdFor(SHY, '0.10.17'), '0.10.17');
  assert.equal(optiBuildIdFor('optiscaler-presr', '0.10.17'), null);
  assert.equal(optiBuildIdFor(RTX, '0.10.17'), null);
  assert.deepEqual(optiPairFor('0.10.17'), { original: '0.10.17', localized: null });
  assert.equal(isOptiChannelVersion('0.10.17'), true);
  assert.equal(getOptiBuild('0.10.17').channel, 'original');
  assert.equal(getOptiBuild('0.10.17+rtxfg'), null);
  assert.equal(optiBuildIdFor('feeder-presr', '0.8.92'), '0.8.92-presr');
  assert.equal(optiBuildIdFor(FEEDER, '0.8.92'), '0.8.92-presr');
  assert.equal(optiBuildIdFor('optiscaler', '0.2.0-patch1'), '0.2.0-patch1');
  assert.equal(optiBuildIdFor(DAGHERBOU, '0.1.1.5-dlssnr'), '0.1.1.5-dlssnr');
  for (const nonChannel of ['0.2.0-patch1', '0.8.92', '0.8.92-presr', '0.1.1.5-dlssnr', '0.10.16+rtxfg', '0.9.97+shyvortex', 'MFG 1.7.2']) {
    assert.equal(optiPairFor(nonChannel), null, nonChannel);
    assert.equal(isOptiChannelVersion(nonChannel), false, nonChannel);
  }
});

test('capabilities, controls, Vulkan dlss_12 bridge, and evidence map from the same manifest', () => {
  // Pin the reviewed contract independently. A check against another reader
  // of the same manifest cannot catch an accidentally broadened capability.
  const authors = ['0.9.97+shyvortex', '0.10.0+shyvortex', '0.10.10', '0.10.11', '0.10.16', '0.10.17'];
  const localized = ['0.9.97', '0.10.0', '0.10.10+rtxfg', '0.10.11+rtxfg', '0.10.16+rtxfg'];
  const reviewed = {
    controls: [...authors, ...localized],
    presets: ['0.10.11', '0.10.11+rtxfg', '0.10.16', '0.10.16+rtxfg', '0.10.17'],
    passes: ['0.10.16', '0.10.16+rtxfg', '0.10.17'],
    acceleration: ['0.10.11', '0.10.16', '0.10.17'],
    dlss12VulkanBridge: ['0.8.92-presr'],
    nativeVulkanNr: [...authors, '0.2.0-patch1', '0.8.92-presr'],
    xemfgGameMaxFrames: ['0.10.17'],
  };
  for (const meta of OPTI_BUILDS) {
    const { capabilities: c } = meta;
    const expected = Object.fromEntries(Object.entries(reviewed).map(([key, ids]) => [key, ids.includes(meta.id)]));
    assert.deepEqual(c, expected, meta.id);
    assert.equal(meta.evidenceId, expected.controls && meta.id !== '0.9.97' ? meta.id : null, meta.id);
    const accepts = values => valid({version: meta.id, values}, meta.id);
    assert.equal(accepts({WorkingScale: '0.67'}), expected.controls, meta.id);
    assert.equal(accepts({Pass2BorrowLevel: '16'}), expected.passes, meta.id);
    assert.equal(accepts({AmpereMfgRrMode: 'Performance'}), expected.acceleration, meta.id);
    assert.equal(supported(meta.id), c.controls, meta.id);
    assert.equal(presetsSupported(meta.id), c.presets, meta.id);
    assert.equal(passesSupported(meta.id), c.passes, meta.id);
    assert.equal(accelerationSupported(meta.id), c.acceleration, meta.id);
    assert.equal(xemfgGameMaxFramesSupported(meta.id), c.xemfgGameMaxFrames, meta.id);

    const configured = opti.configure(
      '[DlssNr]\nEnabled=false\n[Upscalers]\nVulkanUpscaler=dlss_12\n',
      { exePath: 'C:\\Games\\Game.exe', optiVersion: meta.id, neuralOff: true }
    );
    const expectedBridge = c.dlss12VulkanBridge ? 'dlss_12' : 'ffx_12';
    assert.match(configured, new RegExp(`VulkanUpscaler=${expectedBridge}\\b`), meta.id);

    const evidence = projectEvidence('optiscaler', meta.evidenceId || '');
    if (meta.evidenceId) {
      assert.ok(evidence.checkedAt, `${meta.id} should have recorded evidence`);
    } else {
      assert.equal(evidence.checkedAt, null, `${meta.id} should have no fabricated evidence`);
      assert.deepEqual(evidence.sources, []);
    }
  }

  for (const version of ['0.9.97', '0.10.0', '0.10.10', '0.10.11', '0.10.16', '0.10.17']) {
    const stock = makeRow(SHY, version);
    const localized = makeRow(RTX, version);
    const other = makeRow('someone/other', version);
    const stockMeta = getOptiBuild(optiBuildIdFor(SHY, version));
    const localId = optiBuildIdFor(RTX, version);
    const localMeta = localId ? getOptiBuild(localId) : null;

    assert.equal(buildLabel(stock), '作者发布');
    assert.deepEqual(versionSources(stock), [SHY]);
    assert.deepEqual(versionProjectEvidence(stock), projectEvidence('optiscaler', stockMeta.evidenceId || ''));
    if (localMeta) {
      assert.equal(buildLabel(localized), '中文构建');
      assert.deepEqual(sourceRoles(localized).map(r => r.role), ['上游项目', '定制与分发']);
      assert.deepEqual(versionProjectEvidence(localized), projectEvidence('optiscaler', localMeta.evidenceId || ''));
    } else {
      // Unpaired original-only version (e.g. 0.10.17) must not claim localized provenance or borrowed evidence.
      assert.equal(buildLabel(localized), '定制构建');
      assert.deepEqual(versionSources(localized), [RTX]);
      assert.equal(versionProjectEvidence(localized).checkedAt, null);
    }
    assert.equal(versionProjectEvidence(other).checkedAt, null);
    assert.equal(versionProjectEvidence({ id: 'norepo', packages: [], releases: [{ component: 'optiscaler', version }] }).checkedAt, null);
  }

  const host = makeRow('dashdogy/OptiScaler', 'MFG 1.7.2');
  assert.ok(versionProjectEvidence(host).checkedAt, 'non-manifest OptiScaler host evidence must still resolve');
});

test('unknown IDs, future versions, +nf.* IDs, and prototype keys never inherit reviewed capabilities', () => {
  const nf = '0.10.16+nf.' + 'a'.repeat(64);
  for (const bad of [
    undefined, null, '', 'unknown', '0.10.18', '0.10.99', 'v0.10.16', 'v0.10.17', '0.10.16 ', '0.10.17 ',
    '0.10.16-beta', '0.10.16+shyvortex', '0.10.17+shyvortex', '0.10.17+rtxfg', '0.9.97+rtxfg', nf,
    '__proto__', 'constructor', 'toString', 'hasOwnProperty', 42, {}, [],
  ]) {
    assert.equal(getOptiBuild(bad), null, String(bad));
    assert.equal(optiPairFor(bad), null, String(bad));
    assert.equal(isOptiChannelVersion(bad), false, String(bad));
    assert.equal(supported(bad), false, String(bad));
    assert.equal(presetsSupported(bad), false, String(bad));
    assert.equal(passesSupported(bad), false, String(bad));
    assert.equal(accelerationSupported(bad), false, String(bad));
    assert.equal(xemfgGameMaxFramesSupported(bad), false, String(bad));
    assert.equal(valid({ version: bad, values: { Passes: '2' } }, bad), false, String(bad));
  }

  for (const [source, version] of [
    ['unknown', '0.10.16'],
    ['someone/other', '0.10.16'],
    [SHY, 'v0.10.16'],
    [SHY, '0.10.16+shyvortex'],
    [SHY, 'v0.10.17'],
    [SHY, '0.10.17+shyvortex'],
    [SHY, '0.10.18'],
    [RTX, '0.10.16+rtxfg'],
    [RTX, '0.10.17'],
    [RTX, '0.10.17+rtxfg'],
    [RTX, '0.10.18'],
    [RTX, nf],
    [DAGHERBOU, '0.10.16'],
    [FEEDER, '0.8.92-presr'],
    ['__proto__', '0.10.16'],
    [SHY, 'constructor'],
    [null, '0.10.16'],
    [SHY, null],
  ]) {
    assert.equal(optiBuildIdFor(source, version), null, `${source}:${version}`);
  }

  // Existing main-process fallback rules stay intact.
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-opti-builds-'));
  try {
    assert.equal(opti.releaseFor('unknown-future-build', emptyRoot).version, DEFAULT_OPTI_BUILD_ID);
    assert.equal(opti.releaseFor(undefined, emptyRoot).version, DEFAULT_OPTI_BUILD_ID);
    assert.throws(() => opti.releaseFor(nf, emptyRoot), { code: 'errOptiPayload' });
  } finally {
    fs.rmSync(emptyRoot, { recursive: true, force: true });
  }
});

test('adding a future original-only build runs real indexing and catalog queries without a companion, Chinese provenance, or borrowed evidence', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-opti-future-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const copy = rel => {
    const dest = path.join(root, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, rel), dest);
    return dest;
  };

  const futureVersion = '99.0.0';
  const buildsFile = copy('src/shared/optiscaler-builds.js');
  const rawBuilds = fs.readFileSync(buildsFile, 'utf8');
  // Insert a real ShyVortex row beside the other originals in this copy only.
  const firstOriginal = /^\s*shyBuild\('/m.exec(rawBuilds);
  assert.ok(firstOriginal, 'expected an original build in the pinned list');
  const entry = `  shyBuild('${futureVersion}', { evidenceId: null, capabilities: { controls: false } }),\n`;
  fs.writeFileSync(buildsFile, rawBuilds.slice(0, firstOriginal.index) + entry + rawBuilds.slice(firstOriginal.index));

  // Use the real evidence table. An unrelated row with the same version must
  // not appear unless this build explicitly names it as evidence.
  const evidenceFile = copy('src/shared/component-evidence.js');
  fs.appendFileSync(evidenceFile,
    `\nadd('optiscaler', ['${futureVersion}'], 'fixture', 'fixture', [], [], '2099-01-01');\n`);

  copy('src/shared/component-addition.js');
  copy('src/shared/component-version-order.js');
  copy('ui/src/features/componentVerification.ts');
  copy('src/shared/sm86-modes.js');
  copy('ui/src/features/componentSpecs.ts');
  const catalogFile = copy('ui/src/features/libraryCatalog.ts');

  const isolatedBuilds = require(buildsFile);
  const isolatedEvidence = require(evidenceFile);
  const isolatedCatalog = await import(pathToFileURL(catalogFile).href);

  // Confirm the isolated fixture itself is active (guards against vacuous checks).
  assert.equal(isolatedEvidence.projectEvidence('optiscaler', futureVersion).checkedAt, '2099-01-01');

  assert.equal(isolatedBuilds.OPTI_BUILDS.length, OPTI_BUILDS.length + 1);
  assert.equal(isolatedBuilds.DEFAULT_OPTI_BUILD_ID, '0.2.0-patch1');
  assert.equal(isolatedBuilds.optiBuildIdFor('shyvortex-presr', futureVersion), futureVersion);
  assert.equal(isolatedBuilds.optiBuildIdFor(SHY, futureVersion), futureVersion);
  assert.equal(isolatedBuilds.optiBuildIdFor('optiscaler-presr', futureVersion), null);
  assert.equal(isolatedBuilds.optiBuildIdFor(RTX, futureVersion), null);
  assert.deepEqual(isolatedBuilds.optiPairFor(futureVersion), { original: futureVersion, localized: null });
  assert.equal(isolatedBuilds.isOptiChannelVersion(futureVersion), true);
  assert.equal(isolatedBuilds.getOptiBuild(futureVersion).evidenceId, null);
  assert.deepEqual(isolatedBuilds.getOptiBuild(futureVersion).capabilities, {
    controls: false,
    presets: false,
    passes: false,
    acceleration: false,
    dlss12VulkanBridge: false,
    nativeVulkanNr: true,
    xemfgGameMaxFrames: false,
  });

  const stock = makeRow(SHY, futureVersion);
  const custom = makeRow(RTX, futureVersion);
  const other = makeRow('someone/other', futureVersion);

  assert.equal(isolatedCatalog.buildLabel(stock), '作者发布');
  assert.deepEqual(isolatedCatalog.versionSources(stock), [SHY]);
  assert.equal(isolatedCatalog.versionProjectEvidence(stock).checkedAt, null);

  assert.equal(isolatedCatalog.buildLabel(custom), '定制构建');
  assert.deepEqual(isolatedCatalog.versionSources(custom), [RTX]);
  assert.equal(isolatedCatalog.versionProjectEvidence(custom).checkedAt, null);

  assert.equal(isolatedCatalog.versionProjectEvidence(other).checkedAt, null);
});
