'use strict';

// Read-only upstream compatibility review checker for MFG, RTX Encore, and OptiScaler.
// Reuses NeuralFrame's public index, release parser, compatibility rules, patch policy,
// PE reader, archive unpacker, and OptiScaler offline checker.
// Strictly static analysis: never executes downloaded binaries/scripts, never auto-approves
// or activates releases, and never mutates manifests, engine rules, or game directories.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');

const { PROVIDERS } = require('../src/core/component-definitions');
const { indexUrl, validateIndex, MAX_BYTES } = require('../src/core/component-index');
const { indexV3Url, parseIndexV3 } = require('../src/core/component-index-v3');
const { candidates, allowedAsset } = require('../src/core/component-updates');
const { componentCompatibility } = require('../src/core/component-compatibility');
const patchPolicy = require('../src/core/component-patch-policy');
const engines = require('../src/core/engine-packages');
const optiscaler = require('../src/core/optiscaler');
const optiBuilds = require('../src/shared/optiscaler-builds');
const runtimeCatalog = require('../src/core/runtime-catalog.json');
const pe = require('../src/core/pe');
const { unpack, filesIn } = require('../src/core/component-archive');
const { bounded } = require('../src/core/download-sources');
const { githubReader } = require('./build-component-index.cjs');
const { releaseRowsV3 } = require('./build-component-index-v3.cjs');
const optiChecker = require('./check-optiscaler-release.cjs');
const packageJson = require('../package.json');


const DEFAULT_PUBLIC_REPO = packageJson.distribution?.releaseRepository || 'lxl2000927/NeuralFrame';
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_SCAN_STRING_BYTES = 64 * 1024 * 1024;
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);
const BLOCKED_SCRIPT_PATTERN = /(?:^|\/)(?:setup_windows\.bat|setup_linux\.sh|get_streamline\.ps1|nvngx\.dll_dlssnr\.dll|.*\.(?:bat|ps1|sh|cmd|vbs|msi|exe))$/i;
const DOC_IGNORED_PATTERN = /\.(?:md|png|svg|html|jpg|jpeg|webp)$/i;
const LICENSE_NAME_PATTERN = /(?:license|notice|third[_-]party|attribution)/i;

// Keep the inspection inputs tied to the app's shipped versions and contracts.
const reviewed = component => engines.reviewedVersions(component)
  .sort((a,b) => compareSemver(b.version, a.version));
const engineBaseline = component => {
  const versions = reviewed(component);
  return { latest: versions[0], recommended: engines.recommended(component),
    knownVersions: versions.map(v=>v.version),
    knownArchives: new Map(versions.filter(v=>v.archiveSha256).map(v=>[v.archiveSha256,v.version])) };
};
const PATCH_BASELINES = Object.freeze({
  universal: Object.freeze({
    ...patchPolicy.reviewBaseline('universal', reviewed('mfg-universal')[0].version),
    extendedMarkers: Object.freeze([
      'RTXMFG-Universal.json', 'MFG-Unlocker', 'RTXMFG-Streamline', 'RTXMFG-XeSS',
      'xemfgDynamic', 'blockHudless', 'sceneFeed', 'OptiScaler',
    ]),
  }),
  encore: Object.freeze({
    ...patchPolicy.reviewBaseline('encore', reviewed('encore')[0].version),
    extendedMarkers: Object.freeze([
      'rtx-encore.jsonc', 'rtx-encore-logs', 'rtx-encore-status.json', 'rtx-encore-runtimes',
      'nrPlacement', 'nrWithoutGameDlss', 'nrPasses', 'nrResolution', 'nrResolutionScale',
      'dlssWithoutGameDlss', 'dlssWithoutGameDlssEngine', 'dlssWithoutGameDlssOutput',
      'dlssRenderScale', 'presentOpticalFlow', 'frameGenerationWithoutGameFg',
      'frameGenerationEngine', 'flipMeteringBypass', 'smoothMotionEnabled',
      'spatialSharpness', 'spatialAa', 'spatialAaPlacement',
      'rrPerformance', 'rrEncore192', 'dlssRrPreset', 'rayReconstruction',
      'antiTearing', 'dlssgPreset', 'xefg', 'libxess_fg.dll', 'libxell.dll',
    ]),
  }),
  'optiscaler-presr': Object.freeze({
    ...patchPolicy.reviewBaseline('optiscaler-presr'),
    extendedMarkers: Object.freeze(['XeMFG', 'MaxInterpolatedFrames', 'AmpereMfgSrMode', 'AmpereMfgRrMode', 'BorrowTransformer']),
  }),
  'shyvortex-presr': Object.freeze({
    host: 'OptiScaler.dll',
    markers: Object.freeze(['DlssNr', 'OptiScaler.ini', 'ProcessFilter', 'EnableDlssInputs', 'sl.interposer.dll']),
    extendedMarkers: Object.freeze(['XeMFG', 'MaxInterpolatedFrames', 'AmpereMfgSrMode', 'AmpereMfgRrMode', 'BorrowTransformer', 'nvsmooth30.dll']),
  }),
  'feeder-presr': Object.freeze({
    host: 'OptiScaler.dll',
    markers: Object.freeze(['DlssNr', 'OptiScaler.ini', 'ProcessFilter', 'EnableDlssInputs']),
    extendedMarkers: Object.freeze(['RunBeforeSR', 'WorkingScale', 'Passes']),
  }),
  optiscaler: Object.freeze({
    host: 'OptiScaler.dll',
    markers: Object.freeze(['DlssNr', 'OptiScaler.ini', 'ProcessFilter', 'EnableDlssInputs']),
    extendedMarkers: Object.freeze(['nvngx.dll_dlssnr.dll']),
  }),
  mfg: Object.freeze({
    host: 'renodx-mfgunlock.addon64',
    markers: Object.freeze(['ReShade', 'sl.dlss_g.dll']),
    extendedMarkers: Object.freeze(['nvngx_dlssg.dll', 'MFGAdaUnlock']),
  }),
});

const TARGET_FAMILIES = Object.freeze({
  mfg: Object.freeze(['universal', 'mfg']),
  encore: Object.freeze(['encore']),
  optiscaler: Object.freeze(['shyvortex-presr', 'optiscaler-presr', 'feeder-presr', 'optiscaler']),
});

const ALL_TARGET_PROVIDERS = Object.freeze(
  Object.values(TARGET_FAMILIES).flat()
);

function familyForProvider(provider) {
  for (const [family, list] of Object.entries(TARGET_FAMILIES)) {
    if (list.includes(provider)) return family;
  }
  return null;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    let size = 0;
    stream.on('data', chunk => {
      size += chunk.length;
      hash.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve({ size, sha256: hash.digest('hex') }));
  });
}

function parseSemverTuple(raw) {
  const match = /(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(raw || ''));
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? Number(match[4]) : 0];
}

function compareSemver(a, b) {
  const ta = parseSemverTuple(a);
  const tb = parseSemverTuple(b);
  if (!ta || !tb) return String(a || '').localeCompare(String(b || ''), 'en', { numeric: true });
  for (let i = 0; i < 4; i++) {
    if (ta[i] !== tb[i]) return ta[i] - tb[i];
  }
  return 0;
}

function extractCandidateVersion(c) {
  // Dagherbou publishes patch names in the tag. The Feeder suffix belongs
  // to our local build ID only, not to its upstream version.
  if (c.provider === 'optiscaler' && /^v?\d+\.\d+\.\d+(?:[.-][\w.-]+)?$/i.test(c.tag || ''))
    return c.tag.replace(/^v/i,'');
  if (c.provider === 'feeder-presr' && c.version) return String(c.version).replace(/-presr$/,'');
  if (c.version) return String(c.version);
  const fromName = /(\d+\.\d+\.\d+(?:\.\d+)?)/.exec(c.name || '');
  if (fromName) return fromName[1];
  const fromTag = /(\d+\.\d+\.\d+(?:\.\d+)?)/.exec(c.tag || '');
  if (fromTag) return fromTag[1];
  return c.tag || 'unknown';
}

function baselineCatalogForProvider(provider) {
  if (provider === 'universal') {
    const { latest, recommended, knownVersions, knownArchives } = engineBaseline('mfg-universal');
    const expectedFiles = [
      { path: 'MFGUnlocker.dll', size: latest.size, sha256: latest.sha256 },
      ...PATCH_BASELINES.universal.companions.map(({key:path, size, sha256})=>({path,size,sha256})),
    ];
    return {
      family: 'mfg',
      provider,
      component: 'mfg-universal',
      repo: PROVIDERS[provider].repo,
      latestSupportedVersion: latest.version,
      recommendedVersion: recommended.version,
      knownVersions,
      knownArchives,
      latestArchiveSha256: latest.archiveSha256,
      hostPath: 'MFGUnlocker.dll',
      expectedFiles,
      notice: null, // The MIT notice is supplied separately by the app.
      patchBaseline: PATCH_BASELINES.universal,
    };
  }
  if (provider === 'mfg') {
    const pack = runtimeCatalog.packs.find(p => p.id === 'mfg-renodx');
    const file = pack?.files?.find(f => path.basename(f.path).toLowerCase() === 'renodx-mfgunlock.addon64');
    return {
      family: 'mfg',
      provider,
      component: 'mfg-renodx',
      repo: PROVIDERS[provider].repo,
      latestSupportedVersion: pack?.version || '1.5.5',
      recommendedVersion: pack?.version || '1.5.5',
      knownVersions: [pack?.version || '1.5.5'],
      knownArchives: new Map(file?.sha256 ? [[file.sha256, pack.version]] : []),
      latestArchiveSha256: file?.sha256 || null,
      hostPath: 'renodx-mfgunlock.addon64',
      expectedFiles: file ? [{ path: 'renodx-mfgunlock.addon64', size: file.size, sha256: file.sha256 }] : [],
      notice: null,
      patchBaseline: PATCH_BASELINES.mfg,
    };
  }
  if (provider === 'encore') {
    const { latest, recommended, knownVersions, knownArchives } = engineBaseline('encore');
    const expectedFiles = [
      { path: 'rtx-encore.dll', size: latest.size, sha256: latest.sha256 },
      ...(latest.notice ? [{ path: latest.notice.name, size: latest.notice.size, sha256: latest.notice.sha256 }] : []),
    ];
    return {
      family: 'encore',
      provider,
      component: 'encore',
      repo: PROVIDERS[provider].repo,
      latestSupportedVersion: latest.version,
      recommendedVersion: recommended.version,
      knownVersions,
      knownArchives,
      latestArchiveSha256: latest.archiveSha256,
      hostPath: 'rtx-encore.dll',
      expectedFiles,
      notice: latest.notice || null,
      patchBaseline: PATCH_BASELINES.encore,
    };
  }
  if (['shyvortex-presr', 'optiscaler-presr', 'feeder-presr', 'optiscaler'].includes(provider)) {
    const matchingBuilds = optiBuilds.OPTI_BUILDS.filter(b => b.provider === provider);
    const matchingReleases = matchingBuilds
      .map(b => ({ build: b, release: optiscaler.RELEASES.find(r => r.version === b.id) }))
      .filter(row => row.release);
    matchingReleases.sort((a, b) => compareSemver(b.build.upstreamVersion, a.build.upstreamVersion));
    const latest = matchingReleases[0];
    const knownArchives = new Map(matchingReleases.map(row => [row.release.sha256, row.build.upstreamVersion]));
    const knownVersions = matchingReleases.map(row => row.build.upstreamVersion);
    let expectedFiles = [];
    if (latest?.release?.layout?.files) {
      const layout = latest.release.layout;
      // Some localized builds take their private runtime from a second package.
      const separate = new Set(provider === 'optiscaler-presr' ? layout.streamline?.files.map(f=>f.path) : []);
      expectedFiles = layout.files.filter(f=>!separate.has(f.path)).map(({path,size,sha256})=>({path,size,sha256}));
    } else if (latest?.release?.host) {
      expectedFiles = [{ path: 'OptiScaler.dll', size: latest.release.host.size, sha256: latest.release.host.sha256 }];
      if (latest.release.forwarder) {
        expectedFiles.push({ path: 'nvngx.dll_dlssnr.dll', size: latest.release.forwarder.size, sha256: latest.release.forwarder.sha256 });
      }
    }
    return {
      family: 'optiscaler',
      provider,
      component: 'optiscaler',
      repo: PROVIDERS[provider].repo,
      latestSupportedVersion: latest?.build.upstreamVersion || '0.0.0',
      latestBuildId: latest?.build.id || null,
      recommendedVersion: provider === 'optiscaler' ? '0.2.0-patch1' : (latest?.build.id || null),
      knownVersions,
      knownArchives,
      latestArchiveSha256: latest?.release.sha256 || null,
      hostPath: provider === 'optiscaler-presr' ? 'dxgi.dll' : 'OptiScaler.dll',
      expectedFiles,
      notice: null,
      patchBaseline: PATCH_BASELINES[provider],
    };
  }
  throw new Error('Unsupported provider for upstream compatibility check: ' + provider);
}

// Pure-JS static PE export + import inspector (never executes or loads binaries).
function readAt(fd, size, pos) {
  const buf = Buffer.alloc(size);
  const n = fs.readSync(fd, buf, 0, size, pos);
  return n === size ? buf : buf.subarray(0, n);
}

function readPeHeaders(fd) {
  const dos = readAt(fd, 0x40, 0);
  if (dos.length < 0x40 || dos.readUInt16LE(0) !== 0x5a4d) return null;
  const peOff = dos.readUInt32LE(0x3c);
  const coff = readAt(fd, 24, peOff);
  if (coff.length < 24 || coff.readUInt32LE(0) !== 0x00004550) return null;
  const numSections = coff.readUInt16LE(6);
  const optSize = coff.readUInt16LE(20);
  const optOff = peOff + 24;
  const opt = readAt(fd, optSize, optOff);
  if (opt.length < 2) return null;
  const magic = opt.readUInt16LE(0);
  if (magic !== 0x10b && magic !== 0x20b) return null;
  const is64 = magic === 0x20b;
  const ddOff = is64 ? 112 : 96;
  const dirs = [];
  for (let i = 0; i < 16; i++) {
    const o = ddOff + i * 8;
    if (o + 8 > opt.length) break;
    dirs.push({ rva: opt.readUInt32LE(o), size: opt.readUInt32LE(o + 4) });
  }
  const secTable = readAt(fd, numSections * 40, optOff + optSize);
  const sections = [];
  for (let i = 0; i < numSections; i++) {
    const o = i * 40;
    if (o + 40 > secTable.length) break;
    sections.push({
      virtualSize: secTable.readUInt32LE(o + 8),
      virtualAddress: secTable.readUInt32LE(o + 12),
      rawSize: secTable.readUInt32LE(o + 16),
      rawOffset: secTable.readUInt32LE(o + 20),
    });
  }
  return {
    is64,
    machine: coff.readUInt16LE(4),
    isDll: (coff.readUInt16LE(22) & 0x2000) !== 0,
    dirs,
    sections,
  };
}

function rvaToOffset(h, rva, rawBytes = 0) {
  for (const s of h.sections) {
    const distance = rva - s.virtualAddress;
    if (distance < 0 || distance >= Math.max(s.virtualSize, s.rawSize)) continue;
    if (rawBytes && distance + rawBytes > s.rawSize) continue;
    return s.rawOffset + distance;
  }
  return null;
}

function readCString(fd, pos) {
  const buf = readAt(fd, 256, pos);
  const end = buf.indexOf(0);
  return buf.subarray(0, end === -1 ? buf.length : end).toString('latin1');
}

function inspectPeStatic(filePath) {
  const bitness = pe.getBitness(filePath);
  const fileVersion = pe.getFileVersion(filePath);
  const productName = pe.productName(filePath);
  const interfaceDigest = pe.interfaceDigest(filePath);
  const importModules = pe.getImports(filePath).sort();

  const detail = {
    bitness,
    isDll: false,
    machine: null,
    fileVersion,
    productName,
    interfaceDigest,
    exportModuleName: null,
    exportCount: 0,
    namedExports: [],
    importModules,
    importSymbols: {},
  };

  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const h = readPeHeaders(fd);
    if (!h) return detail;
    detail.isDll = h.isDll;
    detail.machine = '0x' + h.machine.toString(16);
    const size = fs.fstatSync(fd).size;

    const table = (rva, bytes) => {
      const offset = rvaToOffset(h, rva, bytes);
      if (!rva || offset === null || offset + bytes > size) return null;
      return readAt(fd, bytes, offset);
    };
    const strAt = rva => {
      const offset = rvaToOffset(h, rva, 1);
      if (offset === null) return null;
      const value = readCString(fd, offset);
      return value && value.length < 256 && /^[\x21-\x7e]+$/.test(value) ? value : null;
    };

    // Exports
    const expDir = h.dirs[0];
    if (expDir?.rva) {
      const header = table(expDir.rva, 40);
      if (header) {
        detail.exportModuleName = strAt(header.readUInt32LE(12));
        const funcCount = header.readUInt32LE(20);
        const namedCount = header.readUInt32LE(24);
        detail.exportCount = funcCount;
        if (namedCount > 0 && namedCount <= 8192) {
          const namePtrs = table(header.readUInt32LE(32), namedCount * 4);
          if (namePtrs) {
            const names = [];
            for (let i = 0; i < namedCount; i++) {
              const name = strAt(namePtrs.readUInt32LE(i * 4));
              if (name) names.push(name);
            }
            detail.namedExports = names.sort();
          }
        }
      }
    }

    // Normal + delay-load imports with symbol names (64-bit)
    if (h.is64) {
      for (const [dirIdx, stride] of [[1, 20], [13, 32]]) {
        const dir = h.dirs[dirIdx];
        if (!dir?.rva || dir.size < stride || dir.size > 65536) continue;
        const descriptors = table(dir.rva, dir.size);
        if (!descriptors) continue;
        for (let pos = 0; pos + stride <= descriptors.length; pos += stride) {
          const desc = descriptors.subarray(pos, pos + stride);
          if (desc.every(b => b === 0)) break;
          const delay = dirIdx === 13;
          if (delay && desc.readUInt32LE(0) !== 1) continue;
          const modName = strAt(desc.readUInt32LE(delay ? 4 : 12));
          if (!modName) continue;
          const modKey = (delay ? 'delay:' : '') + modName.toLowerCase();
          const thunk = desc.readUInt32LE(delay ? 16 : 0) || (!delay && desc.readUInt32LE(16));
          if (!thunk) continue;
          const syms = [];
          for (let i = 0; i < 4096; i++) {
            const slot = table(thunk + i * 8, 8);
            if (!slot) break;
            const val = slot.readBigUInt64LE(0);
            if (!val) break;
            if (val >> 63n) {
              syms.push('#' + Number(val & 0xffffn));
            } else if (val <= 0xffffffffn) {
              const sym = strAt(Number(val) + 2);
              if (sym) syms.push(sym);
            }
          }
          detail.importSymbols[modKey] = syms.sort();
        }
      }
    }
  } catch {
    // Non-fatal: keep partial PE metadata.
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
  return detail;
}

function diffPeStatic(baselinePe, candidatePe) {
  if (!baselinePe || !candidatePe) return null;
  const setDiff = (before, after) => {
    const bSet = new Set(before || []);
    const aSet = new Set(after || []);
    return {
      added: [...aSet].filter(x => !bSet.has(x)).sort(),
      removed: [...bSet].filter(x => !aSet.has(x)).sort(),
    };
  };
  const exportsDiff = setDiff(baselinePe.namedExports, candidatePe.namedExports);
  const modulesDiff = setDiff(baselinePe.importModules, candidatePe.importModules);
  const symbolChanges = {};
  const allMods = new Set([
    ...Object.keys(baselinePe.importSymbols || {}),
    ...Object.keys(candidatePe.importSymbols || {}),
  ]);
  for (const mod of [...allMods].sort()) {
    const diff = setDiff(baselinePe.importSymbols?.[mod] || [], candidatePe.importSymbols?.[mod] || []);
    if (diff.added.length || diff.removed.length) symbolChanges[mod] = diff;
  }
  return {
    abiChanged: baselinePe.interfaceDigest !== candidatePe.interfaceDigest,
    fileVersionChanged: baselinePe.fileVersion !== candidatePe.fileVersion,
    exports: exportsDiff,
    importModules: modulesDiff,
    importSymbols: symbolChanges,
  };
}

// Static token extraction for config/protocol drift without executing binaries.
const CONFIG_TOKEN_PATTERNS = Object.freeze({
  encore: /\b(?:configVersion|rrPerformance|rrEncore192|dlssRrPreset|rayReconstruction|antiTearing|dlssgPreset|presetC|nrPass\dPlacement|nrPlacement|nrWithoutGameDlss|nrPasses|nrResolution(?:Scale)?|dlssWithoutGameDlss(?:Engine|Output)?|dlssRenderScale|dlssCustomScale|presentOpticalFlow|frameGeneration(?:WithoutGameFg|Engine)|flipMetering(?:Bypass|Learned)|smoothMotionEnabled|spatialSharpness|spatialAa(?:Placement|Quality)?|xefg[A-Za-z0-9_]*|rr[A-Z][A-Za-z0-9_]{2,40}|nr[A-Z][A-Za-z0-9_]{2,40}|dlss[A-Z][A-Za-z0-9_]{2,40}|rtx-encore(?:\.jsonc|-runtimes|-logs|-status\.json|-hub)?)\b/g,
  universal: /\b(?:xemfg[A-Za-z0-9_]{2,40}|dlss5[A-Za-z0-9_]{2,40}|blockHudless|followGame|intervalLogging|sceneFeed[A-Za-z0-9_]*|RTXMFG-[A-Za-z0-9_.-]+|MFG-Unlocker|RTX40MFG-UI\.ini|sl\.interposer\.dll)\b/g,
  mfg: /\b(?:renodx[A-Za-z0-9_.-]*|MFGAdaUnlock[A-Za-z0-9_.-]*|sl\.dlss_g\.dll|nvngx_dlssg\.dll)\b/g,
  optiscaler: /\b(?:OptiScaler\.ini|DlssNr|RunBeforeSR|WorkingScale|BorrowTransformer|BorrowBelow|BorrowLevel|AmpereMfgSrMode|AmpereMfgRrMode|MaxInterpolatedFrames|UnlockMFG|ForceUIRecomposition|ExtraPacing|DynamicMFG|EnableDlssInputs|ProcessFilter|TargetProcessName|nvsmooth30\.dll|dlssg_sm86\.ini)\b/g,
});

function extractStaticTokens(filePath, provider) {
  const key = CONFIG_TOKEN_PATTERNS[provider] ? provider : familyForProvider(provider);
  const pattern = CONFIG_TOKEN_PATTERNS[key];
  if (!pattern) return [];
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_SCAN_STRING_BYTES) return [];
  const raw = fs.readFileSync(filePath).toString('latin1');
  const found = new Set();
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(raw)) !== null) {
    found.add(match[0]);
    if (found.size >= 512) break;
  }
  return [...found].sort();
}

function readUtf8Bounded(filePath, maxBytes = MAX_TEXT_BYTES) {
  const stat = fs.statSync(filePath);
  if (stat.size > maxBytes) return { text: null, oversized: true };
  const buf = fs.readFileSync(filePath);
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), oversized: false };
  } catch {
    return { text: null, invalidUtf8: true };
  }
}

function diffLinesSummary(beforeText, afterText, maxSamples = 40) {
  const beforeLines = new Set(beforeText.replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(Boolean));
  const afterLines = new Set(afterText.replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(Boolean));
  const added = [...afterLines].filter(l => !beforeLines.has(l));
  const removed = [...beforeLines].filter(l => !afterLines.has(l));
  return {
    addedCount: added.length,
    removedCount: removed.length,
    addedSample: added.slice(0, maxSamples),
    removedSample: removed.slice(0, maxSamples),
  };
}

function layoutShapeHash(relPaths) {
  const nonDoc = relPaths
    .filter(p => !(DOC_IGNORED_PATTERN.test(p) && !LICENSE_NAME_PATTERN.test(p)))
    .sort();
  return sha256Buffer(Buffer.from(JSON.stringify(nonDoc)));
}

async function collectDirectoryEntries(rootDir) {
  const map = new Map();
  let totalBytes = 0;
  for (const fullPath of filesIn(rootDir)) {
    const rel = path.relative(rootDir, fullPath).split(path.sep).join('/');
    const info = await sha256File(fullPath);
    totalBytes += info.size;
    map.set(rel, { path: rel, fullPath, size: info.size, sha256: info.sha256 });
  }
  return { entries: map, fileCount: map.size, totalBytes };
}

function compareFileMaps(baselineFiles, actualEntries, { exactExpectedOnly = false } = {}) {
  const baselineMap = new Map(baselineFiles.map(f => [f.path, f]));
  const missing = [];
  const changed = [];
  const unchanged = [];
  const added = [];

  for (const [rel, expected] of baselineMap) {
    const actual = actualEntries.get(rel);
    if (!actual) {
      missing.push({ path: rel, expectedSize: expected.size, expectedSha256: expected.sha256 });
    } else if (actual.size !== expected.size || actual.sha256 !== expected.sha256) {
      changed.push({
        path: rel,
        old: { size: expected.size, sha256: expected.sha256 },
        new: { size: actual.size, sha256: actual.sha256 },
      });
    } else {
      unchanged.push(rel);
    }
  }

  for (const [rel, actual] of actualEntries) {
    if (!baselineMap.has(rel)) {
      added.push({ path: rel, size: actual.size, sha256: actual.sha256 });
    }
  }

  return {
    exactExpectedOnly,
    baselineCount: baselineMap.size,
    unchangedCount: unchanged.length,
    changed: changed.sort((a, b) => a.path.localeCompare(b.path)),
    missing: missing.sort((a, b) => a.path.localeCompare(b.path)),
    added: added.sort((a, b) => a.path.localeCompare(b.path)),
  };
}

function buildReviewItems({
  provider,
  baseline,
  version,
  candidateCompatibility,
  patchPolicyResult,
  integrity,
  layoutDiff,
  shapeMatch,
  blockedFiles,
  hostPe,
  peDiff,
  abiMatch,
  markers,
  configTokensDiff,
  noticeDiff,
  optiReport,
  iniDiff,
  streamlineCheck,
}) {
  const items = [];
  const add = (severity, category, detail) => items.push({ severity, category, detail });

  if (integrity && !integrity.ok) {
    add('blocker', 'integrity', integrity.reason || '发布包摘要与上游元数据不一致，必须停止并人工核实来源。');
  }
  if (candidateCompatibility && !candidateCompatibility.gameSelectable) {
    add('info', 'gate', `现有兼容性规则判定：${candidateCompatibility.label}（${candidateCompatibility.assessment}），未自动放行。`);
  }
  if (patchPolicyResult) {
    if (!patchPolicyResult.offered) {
      add('review', 'policy', `超出当前 patch-policy 自动核验范围（${patchPolicyResult.reason || '跨分支/未登记渠道'}），需要人工评估后再决定是否接入。`);
    } else if (patchPolicyResult.issue) {
      add('review', 'policy', `patch-policy 静态核验未通过（issue=${patchPolicyResult.issue}）：${patchPolicyResult.issueReason || ''}`);
    } else {
      add('info', 'policy', 'patch-policy 静态核验成员匹配，但 CI 绝不自动放行，仍需人工确认发布说明与配置影响。');
    }
  }

  if (blockedFiles.length) {
    add('review', 'security', `包内包含被部署规则排除的脚本/可执行/废弃文件（${blockedFiles.map(f => f.path).join(', ')}），确认不会进入部署白名单。`);
  }
  if (shapeMatch === false) {
    add('review', 'layout', '归档文件布局摘要（shape）与已核验基线不一致，需检查新增/删除文件及部署清单。');
  }
  if (layoutDiff.missing.length) {
    add('blocker', 'layout', `缺失 ${layoutDiff.missing.length} 个基线关键文件：${layoutDiff.missing.map(f => f.path).join(', ')}。`);
  }
  if (layoutDiff.added.length) {
    const bins = layoutDiff.added.filter(f => /\.(?:dll|asi|addon64|cubin|bin|jsonc?|ini)$/i.test(f.path));
    if (bins.length) {
      add('review', 'layout', `新增 ${bins.length} 个二进制/配置文件：${bins.map(f => f.path).join(', ')}，需核对归属与卸载回滚清理清单。`);
    }
  }

  if (hostPe) {
    if (hostPe.bitness !== 64) {
      add('blocker', 'binary', `主二进制架构异常（bitness=${hostPe.bitness}，期望 64 位 PE32+）。`);
    }
    if (abiMatch === false || peDiff?.abiChanged) {
      add('review', 'abi', '主二进制导入/导出接口摘要（PE ABI）相对已支持基线发生变化，需核对加载器代理导出与系统/运行库依赖。');
    }
    if (peDiff?.importModules?.added?.length) {
      add('review', 'abi', `新增 PE 导入模块：${peDiff.importModules.added.join(', ')}。`);
    }
    if (peDiff?.exports?.added?.length || peDiff?.exports?.removed?.length) {
      add('review', 'abi', `PE 导出表变化：+${peDiff.exports.added.length} / -${peDiff.exports.removed.length}，需核对代理入口兼容性。`);
    }
  }

  if (markers.missingRequired.length) {
    add('blocker', 'protocol', `缺少基线配置/身份标记：${markers.missingRequired.join(', ')}。`);
  }

  if (configTokensDiff?.added?.length) {
    add('review', 'config', `二进制/配置中发现新增协议或字段标记（${configTokensDiff.added.slice(0, 12).join(', ')}${configTokensDiff.added.length > 12 ? '…' : ''}），需核对读写校验、未知字段保留与降级回滚行为。`);
  }

  if (provider === 'encore') {
    const newEncoreTokens = (markers.presentExtended || []).filter(k => ['rrPerformance', 'rrEncore192', 'antiTearing', 'dlssRrPreset', 'rayReconstruction', 'xefg', 'libxess_fg.dll'].includes(k));
    if (newEncoreTokens.length) {
      add('review', 'encore-config', `检测到新增/演进的 Encore 能力标记（${newEncoreTokens.join(', ')}）：核对 rtx-encore.jsonc 的 configVersion 协议、旧字段迁移（如 rrEncore192 -> rrPerformance）、以及降级回退到 2.5.x 时的未知字段与默认行为影响。`);
    }
    add('review', 'rollback', '核对 Encore 升级与回退链路：src/core/engine-packages.js、src/core/encore-config.js（configVersion=4 与能力门控）、src/core/encore.js（代理与配套运行库/RTX-Encore-NOTICES.md 归属清理）。');
  }

  if (provider === 'universal') {
    if (streamlineCheck) {
      if (streamlineCheck.missing.length) {
        add('review', 'streamline', `RTXMFG-Streamline 缺失文件：${streamlineCheck.missing.join(', ')}。`);
      }
      if (streamlineCheck.changed.length) {
        add('review', 'streamline', `RTXMFG-Streamline 配套文件发生变化（${streamlineCheck.changed.join(', ')}），需核对 MFG_180_STREAMLINE 指纹与场景输入路线兼容。`);
      }
      if (streamlineCheck.invalidInterposer) {
        add('blocker', 'streamline', 'RTXMFG-Streamline/sl.interposer.dll 缺少必要的 Streamline 导出或非 64 位 DLL。');
      }
    }
    add('review', 'rollback', '核对 MFG Unlocker 升级与回退链路：src/core/engine-packages.js、src/core/mfg-config-paths.js（根目录与 MFG-Unlocker/ 双配置冲突/迁移）、src/core/mfg-scene-feed.js 与 src/core/wuthering-waves.js。');
  }

  if (provider === 'mfg') {
    add('review', 'rollback', '核对 MFGAdaUnlock-RenoDx 变更：确认 ReShade Add-on ABI、支持驱动与 DLSS-G/Streamline 组合（src/core/mfg-manager.js、src/core/runtime-catalog.json）。');
  }

  if (familyForProvider(provider) === 'optiscaler') {
    if (optiReport?.reviewItems?.length) {
      for (const note of optiReport.reviewItems) add('review', 'optiscaler', note);
    }
    if (iniDiff && (iniDiff.addedKeys.length || iniDiff.removedKeys.length || iniDiff.changedDefaults.length)) {
      add('review', 'ini', `OptiScaler.ini 关注区块发生变化（+${iniDiff.addedKeys.length} 键 / -${iniDiff.removedKeys.length} 键 / ${iniDiff.changedDefaults.length} 默认值变化），需核对 src/shared/optiscaler-controls.js 与 src/core/optiscaler-settings.js。`);
    }
    add('review', 'rollback', '核对 OptiScaler 切版与回退：src/shared/optiscaler-builds.js、src/core/optiscaler.js、src/core/optiscaler-shyvortex.json（禁止就地修改 common[]），并验证无废弃 forwarder 残留。');
  }

  if (noticeDiff?.changed) {
    add('review', 'license', `许可/声明文件发生变化（${noticeDiff.path}），需核对 THIRD_PARTY_NOTICES.md 与分发清单。`);
  }

  return items;
}

// Statically inspect one local archive (.zip) or standalone binary (.addon64/.dll).
async function analyzeLocalPackage({
  provider,
  archivePath,
  version = null,
  candidate = null,
  baselineArchivePath = null,
  baselineIniPath = null,
  signal = undefined,
}) {
  if (!PROVIDERS[provider]) throw new Error('Unknown provider: ' + provider);
  if (!archivePath) throw new Error('Missing archivePath');
  const stat = await fs.promises.lstat(archivePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error('Archive must be a regular file (not a symlink or directory): ' + archivePath);
  }
  const archiveInfo = await sha256File(archivePath);
  const baseline = baselineCatalogForProvider(provider);
  const knownVersion = baseline.knownArchives.get(archiveInfo.sha256);
  const resolvedVersion = version || (candidate ? extractCandidateVersion(candidate) :
    knownVersion || extractCandidateVersion({ name: path.basename(archivePath), tag: '' }));

  // Verify integrity against upstream candidate digest when present.
  let integrity = { ok: true, digestVerified: false, expectedSha256: candidate?.sha256 || null, actualSha256: archiveInfo.sha256 };
  if (candidate?.sha256) {
    if (candidate.sha256.toLowerCase() !== archiveInfo.sha256) {
      integrity = {
        ok: false,
        digestVerified: false,
        expectedSha256: candidate.sha256,
        actualSha256: archiveInfo.sha256,
        reason: `归档 SHA-256 校验失败（期望 ${candidate.sha256}，实际 ${archiveInfo.sha256}）。`,
      };
    } else if (Number.isSafeInteger(candidate.size) && candidate.size > 0 && candidate.size !== archiveInfo.size) {
      integrity = {
        ok: false,
        digestVerified: false,
        expectedSha256: candidate.sha256,
        actualSha256: archiveInfo.sha256,
        reason: `归档大小校验失败（期望 ${candidate.size}，实际 ${archiveInfo.size}）。`,
      };
    } else {
      integrity.digestVerified = true;
    }
  }

  if (integrity.ok && ((knownVersion && knownVersion !== resolvedVersion) ||
      (!knownVersion && baseline.knownVersions.includes(resolvedVersion)))) {
    integrity = {...integrity,ok:false,reason:'发布版本和已登记的文件指纹不一致，请核实是否为重打包或上游替换。'};
  }
  const synthCandidate = candidate || {
    provider,
    component: baseline.component,
    repo: baseline.repo,
    tag: PROVIDERS[provider].releaseTag || ('v' + resolvedVersion),
    version: resolvedVersion,
    name: path.basename(archivePath),
    size: archiveInfo.size,
    sha256: archiveInfo.sha256,
    url: `https://github.com/${baseline.repo}/releases/download/${PROVIDERS[provider].releaseTag || ('v' + resolvedVersion)}/${path.basename(archivePath)}`,
    downloadable: true,
    prerelease: !!PROVIDERS[provider].releaseTag,
  };
  const candidateCompatibility = componentCompatibility(synthCandidate);

  const isZip = /\.zip$/i.test(archivePath);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-upstream-check-'));
  let baselineTempRoot = null;

  try {
    let entries;
    let fileCount;
    let totalBytes;
    const unpackDir = path.join(tempRoot, 'candidate');
    fs.mkdirSync(unpackDir, { recursive: true });

    if (isZip) {
      await unpack(archivePath, unpackDir, signal);
      ({ entries, fileCount, totalBytes } = await collectDirectoryEntries(unpackDir));
    } else {
      const name = path.basename(archivePath);
      const copyDest = path.join(unpackDir, name);
      await fs.promises.copyFile(archivePath, copyDest);
      entries = new Map([[name, { path: name, fullPath: copyDest, size: archiveInfo.size, sha256: archiveInfo.sha256 }]]);
      fileCount = 1;
      totalBytes = archiveInfo.size;
    }

    // Optional baseline archive unpacking for direct byte-to-byte PE / notice / INI / layout diffing.
    let baselineEntries = null;
    if (baselineArchivePath) {
      baselineTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-upstream-base-'));
      if (/\.zip$/i.test(baselineArchivePath)) {
        await unpack(baselineArchivePath, baselineTempRoot, signal);
        baselineEntries = (await collectDirectoryEntries(baselineTempRoot)).entries;
      } else {
        const bName = path.basename(baselineArchivePath);
        const bDest = path.join(baselineTempRoot, bName);
        await fs.promises.copyFile(baselineArchivePath, bDest);
        const bInfo = await sha256File(bDest);
        baselineEntries = new Map([[bName, { path: bName, fullPath: bDest, size: bInfo.size, sha256: bInfo.sha256 }]]);
      }
    }

    const relPaths = [...entries.keys()].sort();
    const layoutShape = layoutShapeHash(relPaths);
    const shapeMatch = baseline.patchBaseline?.shape ? layoutShape === baseline.patchBaseline.shape : null;

    // Compare file list against baseline archive (if provided) or recorded manifest entries.
    const compareSource = baselineEntries
      ? [...baselineEntries.values()].map(v => ({ path: v.path, size: v.size, sha256: v.sha256 }))
      : baseline.expectedFiles;
    const layoutDiff = compareFileMaps(compareSource, entries, { exactExpectedOnly: !baselineEntries });

    const blockedFiles = relPaths
      .filter(rel => BLOCKED_SCRIPT_PATTERN.test(rel))
      .map(rel => ({ path: rel, size: entries.get(rel).size, sha256: entries.get(rel).sha256 }));

    // Re-use check-optiscaler-release.cjs for ShyVortex OptiScaler archives.
    let optiReport = null;
    if (provider === 'shyvortex-presr' && isZip) {
      const effectiveBaselineIni = baselineIniPath || baselineEntries?.get('OptiScaler.ini')?.fullPath || null;
      optiReport = await optiChecker.inspectRelease({
        archivePath,
        version: /^\d+\.\d+\.\d+$/.test(resolvedVersion) ? resolvedVersion : null,
        baselineIniPath: effectiveBaselineIni,
      });
    }

    // Check embedded SHA256SUMS.txt if present (for non-ShyVortex packages too).
    let sha256sums = optiReport?.sha256sums || null;
    if (!sha256sums) {
      const sumsEntry = [...entries.values()].find(e => e.path.toLowerCase() === 'sha256sums.txt');
      if (sumsEntry) {
        const read = readUtf8Bounded(sumsEntry.fullPath);
        sha256sums = read.text !== null
          ? optiChecker.verifySha256Sums(read.text, entries, sumsEntry.path)
          : { present: true, ok: false, oversized: !!read.oversized, invalidUtf8: !!read.invalidUtf8 };
      }
    }

    // Host PE static inspection.
    const hostEntry = entries.get(baseline.hostPath) ||
      [...entries.values()].find(e => path.basename(e.path).toLowerCase() === path.basename(baseline.hostPath).toLowerCase()) ||
      null;
    const hostPe = hostEntry ? inspectPeStatic(hostEntry.fullPath) : null;
    const abiMatch = hostPe && baseline.patchBaseline?.abi
      ? hostPe.interfaceDigest === baseline.patchBaseline.abi
      : null;

    const baselineHostEntry = baselineEntries
      ? (baselineEntries.get(baseline.hostPath) || [...baselineEntries.values()].find(e => path.basename(e.path).toLowerCase() === path.basename(baseline.hostPath).toLowerCase()))
      : null;
    const baselineHostPe = baselineHostEntry ? inspectPeStatic(baselineHostEntry.fullPath) : null;
    const peDiff = diffPeStatic(baselineHostPe, hostPe);

    // Static marker & protocol token scan (never executes DLLs).
    const requiredMarkers = baseline.patchBaseline?.markers || [];
    const extendedMarkers = baseline.patchBaseline?.extendedMarkers || [];
    const allWatchMarkers = [...new Set([...requiredMarkers, ...extendedMarkers])];
    const foundMarkersSet = hostEntry ? pe.findMarkers(hostEntry.fullPath, allWatchMarkers) : new Set();
    const markers = {
      presentRequired: requiredMarkers.filter(m => foundMarkersSet.has(m)),
      missingRequired: requiredMarkers.filter(m => !foundMarkersSet.has(m)),
      presentExtended: extendedMarkers.filter(m => foundMarkersSet.has(m)),
    };

    const candidateTokens = hostEntry ? extractStaticTokens(hostEntry.fullPath, provider) : [];
    let configTokensDiff = null;
    if (baselineHostEntry && hostEntry) {
      const baseTokens = new Set(extractStaticTokens(baselineHostEntry.fullPath, provider));
      const candSet = new Set(candidateTokens);
      configTokensDiff = {
        added: [...candSet].filter(t => !baseTokens.has(t)).sort(),
        removed: [...baseTokens].filter(t => !candSet.has(t)).sort(),
      };
    }

    // OptiScaler INI summary & diff (for all OptiScaler providers).
    let iniSummary = optiReport?.iniSummary || null;
    let iniDiff = optiReport?.iniDiff || null;
    if (familyForProvider(provider) === 'optiscaler' && !iniSummary) {
      const iniEntry = entries.get('OptiScaler.ini');
      if (iniEntry) {
        const read = readUtf8Bounded(iniEntry.fullPath);
        if (read.text !== null) {
          iniSummary = optiChecker.summarizeIni(read.text);
          const baseIniFile = baselineIniPath || baselineEntries?.get('OptiScaler.ini')?.fullPath || null;
          if (baseIniFile && fs.existsSync(baseIniFile)) {
            const baseRead = readUtf8Bounded(baseIniFile);
            if (baseRead.text !== null) iniDiff = optiChecker.diffIni(baseRead.text, read.text);
          }
        }
      }
    }

    // Notice / license comparison.
    let noticeDiff = null;
    if (baseline.notice) {
      const noticeEntry = entries.get(baseline.notice.name) ||
        [...entries.values()].find(e => path.basename(e.path).toLowerCase() === baseline.notice.name.toLowerCase()) ||
        null;
      if (!noticeEntry) {
        noticeDiff = { path: baseline.notice.name, present: false, changed: true, expectedSha256: baseline.notice.sha256 };
      } else {
        const changed = noticeEntry.sha256 !== baseline.notice.sha256 || noticeEntry.size !== baseline.notice.size;
        let lineSummary = null;
        const baseNoticeFile = baselineEntries?.get(noticeEntry.path)?.fullPath || null;
        if (changed && baseNoticeFile) {
          const bRead = readUtf8Bounded(baseNoticeFile);
          const cRead = readUtf8Bounded(noticeEntry.fullPath);
          if (bRead.text !== null && cRead.text !== null) lineSummary = diffLinesSummary(bRead.text, cRead.text);
        }
        noticeDiff = {
          path: noticeEntry.path,
          present: true,
          changed,
          expectedSize: baseline.notice.size,
          expectedSha256: baseline.notice.sha256,
          actualSize: noticeEntry.size,
          actualSha256: noticeEntry.sha256,
          ...(lineSummary ? { lineSummary } : {}),
        };
      }
    }

    // MFG-Unlocker 1.8+ Streamline companion validation.
    let streamlineCheck = null;
    if (provider === 'universal') {
      const baseStreamline = baseline.patchBaseline.companions;
      const foundStreamline = relPaths.filter(p => /(?:^|\/)RTXMFG-Streamline\//i.test(p));
      if (baseStreamline.length || foundStreamline.length) {
        const missing = [];
        const changed = [];
        let invalidInterposer = false;
        for (const spec of baseStreamline) {
          const actual = entries.get(spec.key);
          if (!actual) {
            missing.push(spec.key);
          } else {
            if (actual.sha256 !== spec.sha256 || actual.size !== spec.size) changed.push(spec.key);
            if (path.basename(spec.key).toLowerCase() === 'sl.interposer.dll') {
              const valid = pe.getBitness(actual.fullPath, { dllOnly: true }) === 64 &&
                pe.hasExports(actual.fullPath, ['slInit', 'slShutdown', 'slGetFeatureFunction'], 'sl.interposer.dll');
              if (!valid) invalidInterposer = true;
            }
          }
        }
        streamlineCheck = {
          presentFiles: foundStreamline,
          missing,
          changed,
          invalidInterposer,
        };
      }
    }

    // Reuse existing patch-policy dry-run (purely read-only; never executes Authenticode on Linux).
    const policyPlan = patchPolicy.offer(synthCandidate);
    let patchPolicyResult;
    if (!policyPlan) {
      patchPolicyResult = {
        offered: false,
        reason: `不在 ${provider} 当前 patch-policy 分支/补丁放行范围内`,
      };
    } else if (PROVIDERS[provider].releaseTag && process.platform !== 'win32') {
      patchPolicyResult = {
        offered: true,
        skippedOnNonWindows: true,
        reason: '该渠道需要 Windows Authenticode 签名核验，Linux 静态检查仅保留布局/PE/标记对比。',
      };
    } else {
      const assessed = await patchPolicy.assess(synthCandidate, unpackDir, { signal });
      patchPolicyResult = {
        offered: true,
        ok: !assessed?.issue,
        issue: assessed?.issue || null,
        issueReason: assessed?.issue ? (patchPolicy.reasons[assessed.issue] || assessed.issue) : null,
        memberCount: assessed?.members?.length || 0,
      };
    }

    // Additional Encore companion proxy inspection (e.g. alternative-proxies/*.dll).
    let proxyBinaries = null;
    if (provider === 'encore') {
      const proxies = relPaths.filter(p => /^alternative-proxies\//i.test(p));
      if (proxies.length) {
        proxyBinaries = proxies.map(rel => {
          const entry = entries.get(rel);
          const isPe = /\.(?:dll|asi)$/i.test(rel);
          const peInfo = isPe ? inspectPeStatic(entry.fullPath) : null;
          return {
            path: rel,
            size: entry.size,
            sha256: entry.sha256,
            ...(peInfo ? { bitness: peInfo.bitness, fileVersion: peInfo.fileVersion, interfaceDigest: peInfo.interfaceDigest, exportCount: peInfo.exportCount } : {}),
          };
        });
      }
    }

    const original = baseline.knownArchives.get(archiveInfo.sha256) === resolvedVersion && integrity.ok;
    const reviewItems = original && !baselineArchivePath && !baselineIniPath ? [
      {severity:'info', category:'identity', detail:'归档与当前支持目录中该版本的原包逐字节一致。'}
    ] : buildReviewItems({
      provider,
      baseline,
      version: resolvedVersion,
      candidateCompatibility,
      patchPolicyResult,
      integrity,
      layoutDiff,
      shapeMatch,
      blockedFiles,
      hostPe,
      peDiff,
      abiMatch,
      markers,
      configTokensDiff,
      noticeDiff,
      optiReport,
      iniDiff,
      streamlineCheck,
    });

    return {
      readOnly: true,
      executedBinaries: false,
      autoApproved: false,
      activated: false,
      family: baseline.family,
      provider,
      component: baseline.component,
      repo: baseline.repo,
      version: resolvedVersion,
      baselineVersion: baseline.latestSupportedVersion,
      recommendedVersion: baseline.recommendedVersion,
      archive: {
        name: path.basename(archivePath),
        size: archiveInfo.size,
        sha256: archiveInfo.sha256,
        fileCount,
        totalUncompressedBytes: totalBytes,
        url: candidate?.url || null,
      },
      integrity,
      existingCompatibility: {
        assessment: candidateCompatibility.assessment,
        label: candidateCompatibility.label,
        gameSelectable: !!candidateCompatibility.gameSelectable,
        patchCheck: !!candidateCompatibility.patchCheck,
        reason: candidateCompatibility.reason,
      },
      patchPolicy: patchPolicyResult,
      layout: {
        shapeSha256: layoutShape,
        matchesPolicyShape: shapeMatch,
        files: relPaths.map(rel => ({ path: rel, size: entries.get(rel).size, sha256: entries.get(rel).sha256 })),
        diff: layoutDiff,
        blockedFiles,
      },
      hostBinary: hostEntry ? {
        path: hostEntry.path,
        size: hostEntry.size,
        sha256: hostEntry.sha256,
        pe: hostPe,
        matchesPolicyAbi: abiMatch,
        ...(peDiff ? { diffVsBaseline: peDiff } : {}),
      } : null,
      markers,
      staticConfigTokens: candidateTokens,
      ...(configTokensDiff ? { configTokensDiff } : {}),
      ...(noticeDiff ? { noticeDiff } : {}),
      ...(streamlineCheck ? { streamlineCheck } : {}),
      ...(proxyBinaries ? { proxyBinaries } : {}),
      ...(sha256sums ? { sha256sums } : {}),
      ...(iniSummary ? { iniSummary } : {}),
      ...(iniDiff ? { iniDiff } : {}),
      ...(optiReport ? {
        optiScalerCheck: {
          ok: optiReport.ok,
          baselineVersion: optiReport.baselineVersion,
          common: optiReport.common,
          release: optiReport.release,
          untrackedCandidates: optiReport.untrackedCandidates,
          blockedFiles: optiReport.blockedFiles,
        },
      } : {}),
      reviewItems,
      ok: integrity.ok && (sha256sums ? sha256sums.ok : true) && !reviewItems.some(item=>item.severity==='blocker'),
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    if (baselineTempRoot) fs.rmSync(baselineTempRoot, { recursive: true, force: true });
  }
}

// Discover newer / drifted upstream candidates from v3/v2 public index or live API rows.
function selectTargetProviders(targetsArg) {
  if (!targetsArg || targetsArg === 'all') return [...ALL_TARGET_PROVIDERS];
  const tokens = String(targetsArg).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const selected = new Set();
  for (const token of tokens) {
    if (TARGET_FAMILIES[token]) {
      for (const p of TARGET_FAMILIES[token]) selected.add(p);
    } else if (ALL_TARGET_PROVIDERS.includes(token)) {
      selected.add(token);
    } else {
      throw new Error('Unknown target or provider: ' + token);
    }
  }
  return [...selected];
}

function classifyCandidates(rowsByRepo, targetProviders, { includeHistorical = false, maxPerProvider = 2 } = {}) {
  const providerSummaries = [];
  const toInspect = [];

  for (const provider of targetProviders) {
    const baseline = baselineCatalogForProvider(provider);
    const repoRows = rowsByRepo.get(baseline.repo) || [];
    const parsed = candidates(repoRows, provider);
    const supported = [];
    const newerCandidates = [];
    const driftedKnown = [];
    const historicalUnsupported = [];

    for (const c of parsed) {
      const version = extractCandidateVersion(c);
      const exactKnownVersion = baseline.knownArchives.get(c.sha256) || null;
      const versionRegistered = baseline.knownVersions.includes(version);

      if (exactKnownVersion && exactKnownVersion !== version) {
        driftedKnown.push({candidate:c,version,reason:'known_digest_version_mismatch'});
        continue;
      }
      if (exactKnownVersion) {
        supported.push({ version, tag: c.tag, name: c.name, sha256: c.sha256 });
        continue;
      }
      if (versionRegistered && !exactKnownVersion) {
        driftedKnown.push({ candidate: c, version, reason: 'known_version_digest_changed' });
        continue;
      }
      const cmp = compareSemver(version, baseline.latestSupportedVersion);
      if (cmp > 0) {
        newerCandidates.push({ candidate: c, version, reason: 'newer_than_baseline' });
      } else {
        historicalUnsupported.push({ candidate: c, version, reason: 'historical_unsupported' });
      }
    }

    newerCandidates.sort((a, b) => compareSemver(b.version, a.version));
    const chosen = [
      ...driftedKnown,
      ...newerCandidates,
      ...(includeHistorical ? historicalUnsupported : []),
    ].slice(0, maxPerProvider);

    for (const item of chosen) toInspect.push({ provider, ...item });

    providerSummaries.push({
      family: baseline.family,
      provider,
      component: baseline.component,
      repo: baseline.repo,
      latestSupportedVersion: baseline.latestSupportedVersion,
      recommendedVersion: baseline.recommendedVersion,
      discoveredCount: parsed.length,
      supportedCount: supported.length,
      newerCount: newerCandidates.length,
      driftedKnownCount: driftedKnown.length,
      selectedForStaticCheck: chosen.map(item => ({ version: item.version, tag: item.candidate.tag, name: item.candidate.name, reason: item.reason })),
    });
  }

  return { providerSummaries, toInspect };
}

async function loadIndexRows({ indexFile = null, indexUrlOverride = null, publicRepository = DEFAULT_PUBLIC_REPO, liveApi = false, targetProviders = ALL_TARGET_PROVIDERS, fetcher = globalThis.fetch } = {}) {
  if (indexFile) {
    const raw = JSON.parse(await fs.promises.readFile(indexFile, 'utf8'));
    const parsed = raw?.schema === 3 ? parseIndexV3(raw) : validateIndex(raw);
    return {
      source: 'file:' + path.resolve(indexFile),
      schema: raw?.schema || 2,
      generatedAt: parsed.generatedAt,
      rowsByRepo: parsed.repos,
    };
  }

  if (liveApi) {
    const read = githubReader({ fetcher });
    const rowsByRepo = new Map();
    const repos = [...new Set(targetProviders.map(p => PROVIDERS[p].repo))];
    for (const repo of repos) {
      const keys = Object.keys(PROVIDERS).filter(k => PROVIDERS[k].repo === repo);
      rowsByRepo.set(repo, await releaseRowsV3(repo, keys, read));
    }
    return {
      source: 'github-live-api',
      schema: 'live',
      generatedAt: new Date().toISOString(),
      rowsByRepo,
    };
  }

  const feeds = indexUrlOverride
    ? [{ url: indexUrlOverride, schema: /\/versions-v3\.json$/.test(indexUrlOverride) ? 3 : 2 }]
    : [
      { url: indexV3Url(publicRepository), schema: 3 },
      { url: indexUrl(publicRepository), schema: 2 },
    ].filter(f => f.url);

  let lastError = null;
  for (const feed of feeds) {
    try {
      const res = await fetcher(feed.url, {
        headers: { Accept: 'application/json', 'User-Agent': 'NeuralFrame-Upstream-Compatibility' },
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        await res.body?.cancel?.();
        lastError = new Error(`HTTP ${res.status} from ${feed.url}`);
        continue;
      }
      const bytes = await bounded(res, MAX_BYTES);
      const raw = JSON.parse(bytes.toString('utf8'));
      const parsed = feed.schema === 3 ? parseIndexV3(raw) : validateIndex(raw);
      return {
        source: feed.url,
        schema: feed.schema,
        generatedAt: parsed.generatedAt,
        rowsByRepo: parsed.repos,
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('Unable to load public component index');
}

// Credential-isolated, host-restricted download of an official GitHub release asset.
async function downloadOfficialAsset(candidate, destPath, { fetcher = globalThis.fetch, signal = undefined } = {}) {
  if (!allowedAsset(candidate.url, candidate.repo, candidate.tag, candidate.name)) {
    throw new Error('Blocked non-official asset URL: ' + candidate.url);
  }
  if (Number.isSafeInteger(candidate.size) && candidate.size > MAX_ARCHIVE_BYTES) {
    throw new Error(`Archive exceeds ${MAX_ARCHIVE_BYTES} byte safety limit: ${candidate.name}`);
  }
  // Large release archives can take more than two minutes. Bound the whole
  // operation, including redirects, rather than resetting the timer per hop.
  const timeout = AbortSignal.timeout(300_000);
  const downloadSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let currentUrl = candidate.url;
  let response = null;
  for (let hops = 0; hops < 5; hops++) {
    const parsedUrl = new URL(currentUrl);
    if (parsedUrl.protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(parsedUrl.hostname)) {
      throw new Error('Blocked redirect/download host: ' + parsedUrl.hostname);
    }
    response = await fetcher(currentUrl, {
      headers: { 'User-Agent': 'NeuralFrame-Upstream-Compatibility' },
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      signal: downloadSignal,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel?.();
      if (!location) throw new Error('Redirect without Location header');
      currentUrl = new URL(location, currentUrl).href;
      continue;
    }
    break;
  }
  if (!response?.ok) {
    await response?.body?.cancel?.();
    throw new Error(`Asset download HTTP ${response?.status || 'unknown'} for ${candidate.name}`);
  }
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > MAX_ARCHIVE_BYTES) {
    await response.body?.cancel?.();
    throw new Error(`Asset Content-Length exceeds safety limit: ${contentLength}`);
  }

  let written = 0;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(destPath, { flags: 'wx' });
  let created = false;
  out.once('open', () => { created = true; });
  try {
    await pipeline(response.body, async function* (chunks) {
      for await (const chunk of chunks) {
        written += chunk.length;
        if (written > MAX_ARCHIVE_BYTES) throw new Error('Downloaded asset exceeds safety limit');
        hash.update(chunk);
        yield chunk;
      }
    }, out);
  } catch (error) {
    // An exclusive open can fail because another process already owns this path.
    if (created) await fs.promises.rm(destPath, { force: true }).catch(() => {});
    throw error;
  }
  return { size: written, sha256: hash.digest('hex') };
}

async function runCompatibilityScan({
  targets = 'mfg,encore,optiscaler',
  indexFile = null,
  indexUrlOverride = null,
  publicRepository = DEFAULT_PUBLIC_REPO,
  liveApi = false,
  noDownload = false,
  includeHistorical = false,
  maxPerProvider = 2,
  localArchives = new Map(),
  fetcher = globalThis.fetch,
} = {}) {
  const targetProviders = selectTargetProviders(targets);
  const indexMeta = await loadIndexRows({
    indexFile,
    indexUrlOverride,
    publicRepository,
    liveApi,
    targetProviders,
    fetcher,
  });

  const { providerSummaries, toInspect } = classifyCandidates(indexMeta.rowsByRepo, targetProviders, {
    includeHistorical,
    maxPerProvider,
  });

  const tempDownloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-upstream-dl-'));
  const analyses = [];
  const errors = providerSummaries.filter(p=>!p.discoveredCount).map(p=>({
    provider:p.provider, name:p.repo, message:'索引中缺少该来源的可识别发布记录。'
  }));

  try {
    for (const item of toInspect) {
      const { provider, candidate, version, reason } = item;
      const localMatch = localArchives.get(candidate.name) || localArchives.get(`${provider}:${version}`) || null;

      if (noDownload && !localMatch) {
        const baseline = baselineCatalogForProvider(provider);
        const compat = componentCompatibility(candidate);
        analyses.push({
          readOnly: true,
          executedBinaries: false,
          autoApproved: false,
          activated: false,
          metadataOnly: true,
          discoveryReason: reason,
          family: baseline.family,
          provider,
          component: baseline.component,
          repo: baseline.repo,
          version,
          baselineVersion: baseline.latestSupportedVersion,
          archive: { name: candidate.name, size: candidate.size, sha256: candidate.sha256, url: candidate.url },
          existingCompatibility: {
            assessment: compat.assessment,
            label: compat.label,
            gameSelectable: !!compat.gameSelectable,
            patchCheck: !!compat.patchCheck,
            reason: compat.reason,
          },
          patchPolicy: { offered: Boolean(patchPolicy.offer(candidate)), reason:'仅检查发布信息' },
          reviewItems: [
            { severity: 'review', category: 'download-skipped', detail: '仅执行元数据对比（--no-download），请下载原包执行完整静态布局/PE/配置分析。' },
          ],
          ok: true,
        });
        continue;
      }

      try {
        let archivePath = localMatch;
        if (!archivePath) {
          const targetDir = await fs.promises.mkdtemp(path.join(tempDownloadDir, provider + '-'));
          archivePath = path.join(targetDir, path.basename(candidate.name));
          await downloadOfficialAsset(candidate, archivePath, { fetcher });
        }
        const report = await analyzeLocalPackage({ provider, archivePath, version, candidate });
        analyses.push({ discoveryReason: reason, ...report });
      } catch (error) {
        errors.push({
          provider,
          version,
          name: candidate.name,
          message: error.message,
        });
      }
    }
  } finally {
    fs.rmSync(tempDownloadDir, { recursive: true, force: true });
  }

  const hasIntegrityFailure = analyses.some(a => a.ok === false);
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    readOnly: true,
    executedBinaries: false,
    autoApproved: false,
    activated: false,
    index: {
      source: indexMeta.source,
      schema: indexMeta.schema,
      generatedAt: indexMeta.generatedAt,
    },
    targets: targetProviders,
    providers: providerSummaries,
    analyses,
    errors,
    ok: !hasIntegrityFailure && errors.length === 0,
  };
}

function formatMarkdownReport(report) {
  const lines = [
    '# 上游新版兼容性静态检查报告',
    '',
    `- **模式**：只读静态分析（\`readOnly=true\` · \`executedBinaries=false\` · \`autoApproved=false\` · \`activated=false\`）`,
    `- **生成时间**：\`${report.generatedAt}\``,
  ];
  if (report.index) {
    lines.push(`- **索引来源**：\`${report.index.source}\`（schema: \`${report.index.schema}\`，索引时间 \`${report.index.generatedAt}\`）`);
  }
  lines.push('');

  if (Array.isArray(report.providers) && report.providers.length) {
    lines.push('## 基线与新版本发现概览', '');
    lines.push('| 家族 | 渠道 | 仓库 | 已支持基线 | 推荐版 | 新于基线 | 已注册摘要漂移 | 本次静态分析 |');
    lines.push('| --- | --- | --- | --- | --- | ---: | ---: | --- |');
    for (const p of report.providers) {
      const selected = p.selectedForStaticCheck.length
        ? p.selectedForStaticCheck.map(s => `\`${s.version}\``).join(', ')
        : '无';
      lines.push(`| ${p.family} | \`${p.provider}\` | \`${p.repo}\` | \`${p.latestSupportedVersion}\` | \`${p.recommendedVersion || '-'}\` | ${p.newerCount} | ${p.driftedKnownCount} | ${selected} |`);
    }
    lines.push('');
  }

  const items = Array.isArray(report.analyses) ? report.analyses : [report];
  if (!items.length) {
    lines.push('## 静态分析详情', '', '当前所有目标渠道均无新于已支持基线的待复核版本。', '');
  } else {
    lines.push('## 静态分析与实际差异', '');
    for (const a of items) {
      lines.push(`### ${a.family.toUpperCase()} · \`${a.provider}\` · \`${a.version}\`（基线 \`${a.baselineVersion}\`）`, '');
      lines.push(`- **归档**：\`${a.archive.name}\`（${a.archive.size} bytes，SHA-256: \`${a.archive.sha256 || 'N/A'}\`）`);
      lines.push(`- **现有门控**：${a.existingCompatibility.label}（\`${a.existingCompatibility.assessment}\`，\`gameSelectable=${a.existingCompatibility.gameSelectable}\`）`);
      if (a.patchPolicy) {
        const status = a.metadataOnly ? (a.patchPolicy.offered ? '下载后才能核验' : '当前规则未覆盖')
          : a.patchPolicy.offered ? (a.patchPolicy.ok ? '静态检查通过，仍需人工复核' : '未通过 · ' + (a.patchPolicy.issue || a.patchPolicy.reason || '请检查文件'))
            : a.patchPolicy.reason || '当前规则未覆盖';
        lines.push('- **补丁核验** ' + status);
      }
      if (a.layout) {
        lines.push(`- **布局差异**：文件数 ${a.archive.fileCount}，变更 ${a.layout.diff.changed.length}、新增 ${a.layout.diff.added.length}、缺失 ${a.layout.diff.missing.length}，shape \`${a.layout.shapeSha256.slice(0, 12)}\`（匹配 patch-policy 基线: \`${a.layout.matchesPolicyShape}\`）`);
        if (a.layout.diff.changed.length) {
          lines.push(`  - 变更文件：${a.layout.diff.changed.map(f => `\`${f.path}\``).join(', ')}`);
        }
        if (a.layout.diff.added.length) {
          lines.push(`  - 新增文件：${a.layout.diff.added.slice(0, 15).map(f => `\`${f.path}\``).join(', ')}${a.layout.diff.added.length > 15 ? ` 等共 ${a.layout.diff.added.length} 项` : ''}`);
        }
        if (a.layout.diff.missing.length) {
          lines.push(`  - 缺失基线文件：${a.layout.diff.missing.map(f => `\`${f.path}\``).join(', ')}`);
        }
        if (a.layout.blockedFiles.length) {
          lines.push(`  - 排除脚本/危险文件：${a.layout.blockedFiles.map(f => `\`${f.path}\``).join(', ')}`);
        }
      }
      if (a.hostBinary) {
        const peInfo = a.hostBinary.pe;
        lines.push(`- **主二进制 PE**：\`${a.hostBinary.path}\`（${peInfo.bitness}-bit，FileVersion \`${peInfo.fileVersion || 'N/A'}\`，ABI \`${peInfo.interfaceDigest ? peInfo.interfaceDigest.slice(0, 12) : 'N/A'}\`，匹配基线 ABI: \`${a.hostBinary.matchesPolicyAbi}\`，导出 ${peInfo.exportCount} 项，导入 ${peInfo.importModules.length} 模块）`);
        if (a.hostBinary.diffVsBaseline) {
          const d = a.hostBinary.diffVsBaseline;
          lines.push(`  - PE 对比基线：ABI 变化 \`${d.abiChanged}\`，新增导入模块 [${d.importModules.added.join(', ') || '无'}]，移除导入模块 [${d.importModules.removed.join(', ') || '无'}]，导出 +${d.exports.added.length}/-${d.exports.removed.length}`);
        }
      }
      if (a.markers) {
        lines.push(`- **静态标记**：必需命中 ${a.markers.presentRequired.length}/${a.markers.presentRequired.length + a.markers.missingRequired.length}（缺失: ${a.markers.missingRequired.join(', ') || '无'}）；扩展命中 ${a.markers.presentExtended.length} 项`);
      }
      if (a.configTokensDiff && (a.configTokensDiff.added.length || a.configTokensDiff.removed.length)) {
        lines.push(`- **配置/协议标记变化**：新增 [${a.configTokensDiff.added.join(', ') || '无'}]，移除 [${a.configTokensDiff.removed.join(', ') || '无'}]`);
      }
      if (a.noticeDiff) {
        lines.push(`- **第三方许可声明**：\`${a.noticeDiff.path}\` ${a.noticeDiff.changed ? `已变更（SHA-256 \`${(a.noticeDiff.actualSha256 || '').slice(0, 12)}\`）` : '与基线一致'}`);
      }
      if (a.iniDiff) {
        lines.push(`- **OptiScaler.ini 差异**：+${a.iniDiff.addedKeys.length} 键 / -${a.iniDiff.removedKeys.length} 键 / ${a.iniDiff.changedDefaults.length} 默认值变化`);
      }
      if (a.reviewItems?.length) {
        lines.push('- **待人工复核项**：');
        for (const item of a.reviewItems) {
          lines.push(`  - [${item.severity.toUpperCase()}/${item.category}] ${item.detail}`);
        }
      }
      lines.push('');
    }
  }

  if (report.errors?.length) {
    lines.push('## 检查异常', '');
    for (const err of report.errors) {
      lines.push(`- \`${err.provider}\` \`${err.version}\` (\`${err.name}\`): ${err.message}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function parseArgs(argv) {
  const args = {
    targets: 'mfg,encore,optiscaler',
    publicRepository: DEFAULT_PUBLIC_REPO,
    liveApi: false,
    noDownload: false,
    includeHistorical: false,
    maxPerProvider: 2,
    json: false,
    failOnNew: false,
  };
  const requireVal = (flag, i) => {
    const val = argv[i + 1];
    if (val === undefined || val === '' || val.startsWith('--')) throw new Error('Missing value for ' + flag);
    return val;
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--targets') { args.targets = requireVal(token, i); i++; }
    else if (token === '--provider') { args.provider = requireVal(token, i); i++; }
    else if (token === '--zip') { args.zip = path.resolve(requireVal(token, i)); i++; }
    else if (token === '--baseline-zip') { args.baselineZip = path.resolve(requireVal(token, i)); i++; }
    else if (token === '--baseline-ini') { args.baselineIni = path.resolve(requireVal(token, i)); i++; }
    else if (token === '--version') { args.version = requireVal(token, i); i++; }
    else if (token === '--index-file') { args.indexFile = path.resolve(requireVal(token, i)); i++; }
    else if (token === '--index-url') { args.indexUrlOverride = requireVal(token, i); i++; }
    else if (token === '--public-repo') { args.publicRepository = requireVal(token, i); i++; }
    else if (token === '--max-per-provider') { args.maxPerProvider = Number(requireVal(token, i)); i++; }
    else if (token === '--json-out') { args.jsonOut = path.resolve(requireVal(token, i)); i++; }
    else if (token === '--markdown-out') { args.markdownOut = path.resolve(requireVal(token, i)); i++; }
    else if (token === '--live-api') args.liveApi = true;
    else if (token === '--no-download') args.noDownload = true;
    else if (token === '--include-historical') args.includeHistorical = true;
    else if (token === '--fail-on-new') args.failOnNew = true;
    else if (token === '--json') args.json = true;
    else if (token === '--help' || token === '-h') args.help = true;
    else throw new Error('Unknown argument: ' + token);
  }
  if (!Number.isSafeInteger(args.maxPerProvider) || args.maxPerProvider < 1 || args.maxPerProvider > 20) {
    throw new Error('--max-per-provider must be an integer between 1 and 20');
  }
  return args;
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log([
      'Usage:',
      '  Index scan mode:',
      '    node scripts/check-upstream-compatibility.cjs [--targets mfg,encore,optiscaler] [--index-file path | --index-url url | --live-api] [--no-download] [--max-per-provider 2] [--json-out path] [--markdown-out path] [--json]',
      '  Local archive mode:',
      '    node scripts/check-upstream-compatibility.cjs --provider <encore|universal|mfg|shyvortex-presr|optiscaler-presr|feeder-presr|optiscaler> --zip <path> [--version X.Y.Z] [--baseline-zip <path>] [--baseline-ini <path>] [--json-out path] [--markdown-out path] [--json]',
    ].join('\n'));
    return;
  }

  let report;
  if (args.zip) {
    if (!args.provider) throw new Error('--zip requires --provider');
    const analysis = await analyzeLocalPackage({
      provider: args.provider,
      archivePath: args.zip,
      version: args.version || null,
      baselineArchivePath: args.baselineZip || null,
      baselineIniPath: args.baselineIni || null,
    });
    report = {
      schema: 1,
      generatedAt: new Date().toISOString(),
      readOnly: true,
      executedBinaries: false,
      autoApproved: false,
      activated: false,
      targets: [args.provider],
      providers: [],
      analyses: [analysis],
      errors: [],
      ok: analysis.ok,
    };
  } else {
    report = await runCompatibilityScan(args);
  }

  const markdown = formatMarkdownReport(report);
  if (args.jsonOut) {
    fs.mkdirSync(path.dirname(args.jsonOut), { recursive: true });
    fs.writeFileSync(args.jsonOut, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  if (args.markdownOut) {
    fs.mkdirSync(path.dirname(args.markdownOut), { recursive: true });
    fs.writeFileSync(args.markdownOut, markdown + '\n', 'utf8');
  }

  console.log(args.json ? JSON.stringify(report, null, 2) : markdown);

  if (!report.ok || (args.failOnNew && report.analyses.length > 0)) {
    process.exitCode = 1;
  }
}

module.exports = {
  TARGET_FAMILIES,
  ALL_TARGET_PROVIDERS,
  PATCH_BASELINES,
  familyForProvider,
  baselineCatalogForProvider,
  compareSemver,
  inspectPeStatic,
  diffPeStatic,
  extractStaticTokens,
  classifyCandidates,
  loadIndexRows,
  downloadOfficialAsset,
  analyzeLocalPackage,
  runCompatibilityScan,
  formatMarkdownReport,
  parseArgs,
};

if (require.main === module) {
  main().catch(error => {
    console.error('Error:', error.message);
    process.exitCode = 1;
  });
}
