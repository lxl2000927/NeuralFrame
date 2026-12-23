'use strict';

// Offline maintenance checker for ShyVortex OptiScaler-NR-PreSR-MFG archives.
// Strictly read-only: streams ZIP entries through yauzl without extracting DLLs,
// executing binaries, contacting the network, activating builds, or mutating any
// manifest, cache, or game directory.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const yauzl = require('yauzl');

const DEFAULT_MANIFEST = path.resolve(__dirname, '../src/core/optiscaler-shyvortex.json');
const MAX_ENTRIES = 4096;
const MAX_UNPACKED_BYTES = 2 * 1024 ** 3;
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;
const BLOCKED_PATTERN = /^(?:setup_windows\.bat|setup_linux\.sh|get_streamline\.ps1|nvngx\.dll_dlssnr\.dll|.*\.(?:bat|ps1|sh|exe))$/i;
const DOC_PREFIXES = ['docs/', 'tests/', 'OptiScaler/dlssg_sm86/docs/', 'images/'];
const INI_SECTIONS_OF_INTEREST = ['XeMFG', 'DlssNr', 'DLSSG', 'Upscalers'];
const XEMFG_WATCH_KEYS = ['UnlockMFG', 'Source', 'MaxInterpolatedFrames', 'DynamicMFG', 'ExtraPacing', 'ForceUIRecomposition'];

function classifyRole(relPath) {
  if (relPath === 'OptiScaler.dll') return 'host';
  if (relPath === 'OptiScaler.ini') return 'ini';
  if (relPath === 'OptiScaler/nvsmooth30.dll') return 'nvsmooth30';
  if (relPath.startsWith('OptiScaler/dlssg_sm86/')) return 'sm86';
  if (relPath.startsWith('OptiScaler/streamline/')) return 'streamline';
  if (/(?:^|\/)(?:licenses?|third[_-]party[_-]notices)/i.test(relPath)) return 'license';
  if (relPath.startsWith('OptiScaler/nvfp4/')) return 'nvfp4';
  return 'runtime';
}

function parseVersionFromName(filePath) {
  const match = /OptiScaler-NR-v(\d+\.\d+\.\d+)\.zip$/i.exec(path.basename(filePath));
  return match ? match[1] : null;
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

function readStreamHashed(stream, captureText, maxTextBytes = MAX_TEXT_BYTES) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const chunks = captureText ? [] : null;
    let size = 0;
    let oversized = false;
    stream.on('data', chunk => {
      size += chunk.length;
      hash.update(chunk);
      if (chunks && !oversized) {
        if (size > maxTextBytes) {
          oversized = true;
          chunks.length = 0;
        } else {
          chunks.push(chunk);
        }
      }
    });
    stream.on('error', reject);
    stream.on('end', () => {
      let text = null;
      let invalidUtf8 = false;
      if (chunks && !oversized) {
        const buf = Buffer.concat(chunks);
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
        } catch {
          invalidUtf8 = true;
        }
      }
      resolve({
        size,
        sha256: hash.digest('hex'),
        text,
        oversized,
        invalidUtf8
      });
    });
  });
}

function parseIniSections(text) {
  const sections = new Map();
  let current = '';
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      current = line.slice(1, -1).trim();
      if (!sections.has(current)) sections.set(current, new Map());
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0 || !current) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    sections.get(current).set(key, value);
  }
  return sections;
}

function summarizeIni(text) {
  const sections = parseIniSections(text);
  const xe = sections.get('XeMFG') || new Map();
  const xemfg = {};
  for (const key of XEMFG_WATCH_KEYS) {
    if (xe.has(key)) xemfg[key] = xe.get(key);
  }
  const sectionKeys = {};
  for (const name of INI_SECTIONS_OF_INTEREST) {
    const map = sections.get(name);
    sectionKeys[name] = map ? [...map.keys()] : [];
  }
  return { xemfg, sectionKeys };
}

function diffIni(baselineText, candidateText) {
  const before = parseIniSections(baselineText);
  const after = parseIniSections(candidateText);
  const addedKeys = [];
  const removedKeys = [];
  const changedDefaults = [];
  for (const name of INI_SECTIONS_OF_INTEREST) {
    const b = before.get(name) || new Map();
    const a = after.get(name) || new Map();
    for (const [k, v] of a) {
      if (!b.has(k)) addedKeys.push({ section: name, key: k, value: v });
      else if (b.get(k) !== v) changedDefaults.push({ section: name, key: k, oldValue: b.get(k), newValue: v });
    }
    for (const k of b.keys()) {
      if (!a.has(k)) removedKeys.push({ section: name, key: k });
    }
  }
  return { addedKeys, removedKeys, changedDefaults };
}

function normalizeChecksumPath(rawPath) {
  if (!rawPath || !rawPath.trim() || rawPath.includes('\0')) return null;
  const slashed = rawPath.replace(/\\/g, '/');
  if (slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed) || slashed.endsWith('/')) {
    return null;
  }
  if (slashed.split('/').includes('..')) return null;
  const norm = path.posix.normalize(slashed);
  if (!norm || norm === '.' || norm.startsWith('../') || norm.endsWith('/')) return null;
  return norm;
}

function verifySha256Sums(sumsText, entryMap, sumsEntryPath = 'SHA256SUMS.txt') {
  const sumsLower = sumsEntryPath.toLowerCase();
  const expectedEntries = new Map();
  for (const [rel, meta] of entryMap) {
    if (rel.toLowerCase() === sumsLower) continue;
    expectedEntries.set(rel, meta);
  }
  const expectedCount = expectedEntries.size;
  const rawLines = sumsText.replace(/^\uFEFF/, '').split(/\r?\n/);
  const lines = rawLines.filter(line => line.trim().length > 0);
  const mismatches = [];
  const missing = [];
  const duplicates = [];
  const unparsed = [];
  const seenLower = new Set();
  const covered = new Set();
  let checked = 0;

  for (const line of lines) {
    const clean = line.replace(/\r$/, '');
    if (clean.includes('\0')) {
      unparsed.push(clean.replace(/\0/g, '\\0').trim());
      continue;
    }
    const match = /^([a-fA-F0-9]{64})[ \t]+\*?(.+)$/.exec(clean);
    if (!match) {
      unparsed.push(clean.trim());
      continue;
    }
    const expectedHash = match[1].toLowerCase();
    const rel = normalizeChecksumPath(match[2]);
    if (!rel || rel.toLowerCase() === sumsLower) {
      unparsed.push(clean.trim());
      continue;
    }
    const relLower = rel.toLowerCase();
    if (seenLower.has(relLower)) {
      duplicates.push(rel);
      continue;
    }
    seenLower.add(relLower);
    checked++;
    const actual = expectedEntries.get(rel);
    if (!actual) {
      missing.push(rel);
    } else {
      covered.add(rel);
      if (actual.sha256 !== expectedHash) {
        mismatches.push({ path: rel, expected: expectedHash, actual: actual.sha256 });
      }
    }
  }

  const uncovered = [];
  for (const rel of expectedEntries.keys()) {
    if (!covered.has(rel)) uncovered.push(rel);
  }
  uncovered.sort();
  const empty = lines.length === 0;
  const ok = !empty &&
    mismatches.length === 0 &&
    missing.length === 0 &&
    uncovered.length === 0 &&
    duplicates.length === 0 &&
    unparsed.length === 0;

  return {
    present: true,
    ok,
    oversized: false,
    invalidUtf8: false,
    empty,
    expectedCount,
    checked,
    mismatches,
    missing,
    uncovered,
    duplicates,
    unparsed
  };
}

async function scanArchive(archivePath, { capturePaths = new Set(), maxTextBytes = MAX_TEXT_BYTES } = {}) {
  const stat = await fs.promises.lstat(archivePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error('Archive must be a regular file (not a symlink or directory).');
  }
  const archiveDigest = await sha256File(archivePath);
  const zip = await yauzl.openPromise(archivePath, { autoClose: false });
  const entries = new Map();
  const seenLower = new Map();
  const captureLower = new Set([...capturePaths].map(p => p.toLowerCase()));
  const capturedFiles = new Map();
  let totalBytes = 0;
  let fileCount = 0;
  try {
    if (zip.entryCount > MAX_ENTRIES) {
      throw new Error(`Archive exceeds entry limit (${MAX_ENTRIES}).`);
    }
    for await (const entry of zip.eachEntry()) {
      const rel = entry.fileName.replace(/\\/g, '/').replace(/\/$/, '');
      if (!rel || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel) || rel.split('/').includes('..')) {
        throw new Error(`Unsafe archive path: ${entry.fileName}`);
      }
      const fileType = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (fileType === 0xa000) throw new Error(`Archive must not contain symlinks: ${entry.fileName}`);
      if (fileType && fileType !== 0x4000 && fileType !== 0x8000) {
        throw new Error(`Unsupported archive entry type: ${entry.fileName}`);
      }
      if (entry.isEncrypted()) throw new Error(`Encrypted archive entries are not supported: ${entry.fileName}`);
      const key = rel.toLowerCase();
      if (seenLower.has(key)) throw new Error(`Duplicate archive path: ${rel}`);
      const isDir = entry.fileName.endsWith('/') || fileType === 0x4000 ||
        (!fileType && !!(entry.externalFileAttributes & 0x10));
      seenLower.set(key, isDir);
      if (isDir) {
        if (entry.uncompressedSize) throw new Error(`Invalid directory entry with data: ${rel}`);
        continue;
      }
      totalBytes += entry.uncompressedSize;
      if (totalBytes > MAX_UNPACKED_BYTES) {
        throw new Error(`Archive exceeds uncompressed size limit (${MAX_UNPACKED_BYTES} bytes).`);
      }
      fileCount++;
      const wantText = captureLower.has(key);
      const stream = await zip.openReadStreamPromise(entry);
      const result = await readStreamHashed(stream, wantText, maxTextBytes);
      entries.set(rel, { path: rel, size: result.size, sha256: result.sha256 });
      if (wantText) {
        capturedFiles.set(key, {
          path: rel,
          size: result.size,
          text: result.text,
          oversized: result.oversized,
          invalidUtf8: result.invalidUtf8
        });
      }
    }
    for (const key of seenLower.keys()) {
      for (let i = key.indexOf('/'); i !== -1; i = key.indexOf('/', i + 1)) {
        if (seenLower.get(key.slice(0, i)) === false) {
          throw new Error(`Archive file/directory collision near: ${key}`);
        }
      }
    }
  } finally {
    zip.close();
  }
  return { ...archiveDigest, fileCount, totalBytes, entries, capturedFiles };
}

function compareWhitelist(list, entryMap, scope) {
  const missing = [];
  const changed = [];
  const unchanged = [];
  for (const expected of list) {
    const actual = entryMap.get(expected.path);
    if (!actual) {
      missing.push({ scope, path: expected.path, role: classifyRole(expected.path), expectedSize: expected.size, expectedSha256: expected.sha256 });
      continue;
    }
    if (actual.size !== expected.size || actual.sha256 !== expected.sha256) {
      changed.push({
        scope,
        path: expected.path,
        role: classifyRole(expected.path),
        old: { size: expected.size, sha256: expected.sha256 },
        new: { size: actual.size, sha256: actual.sha256 }
      });
    } else {
      unchanged.push(expected.path);
    }
  }
  return { missing, changed, unchanged };
}

async function inspectRelease({ archivePath, version = null, baselineVersion = null, manifestPath = DEFAULT_MANIFEST, baselineIniPath = null, maxTextBytes = MAX_TEXT_BYTES }) {
  if (!archivePath) throw new Error('Missing required archive path (--zip <path>).');
  const manifest = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.common) || !Array.isArray(manifest.releases) || !manifest.releases.length) {
    throw new Error(`Invalid manifest structure: ${manifestPath}`);
  }
  if (version !== null && (typeof version !== 'string' || !SEMVER_PATTERN.test(version))) {
    throw new Error(`Invalid --version value: ${version} (expected X.Y.Z).`);
  }
  if (baselineVersion !== null && (typeof baselineVersion !== 'string' || !SEMVER_PATTERN.test(baselineVersion))) {
    throw new Error(`Invalid --baseline value: ${baselineVersion} (expected X.Y.Z).`);
  }
  const baseline = baselineVersion
    ? manifest.releases.find(r => r.version === baselineVersion)
    : manifest.releases[0];
  if (!baseline) throw new Error(`Baseline release not found in manifest: ${baselineVersion}`);

  const filenameVersion = parseVersionFromName(archivePath);
  const filenameKnownRelease = filenameVersion
    ? manifest.releases.find(r => r.version === filenameVersion) || null
    : null;
  const requestedKnownRelease = version
    ? manifest.releases.find(r => r.version === version) || null
    : null;

  let versionConflict = null;
  let knownRelease = null;
  let resolvedVersion = version || filenameVersion || 'UNSPECIFIED';
  if (filenameKnownRelease && version !== null && version !== filenameVersion) {
    versionConflict = {
      filenameVersion,
      requestedVersion: version,
      knownInManifest: true,
      message: `Archive filename indicates known release ${filenameVersion}, which conflicts with --version ${version}.`
    };
    knownRelease = filenameKnownRelease;
    resolvedVersion = filenameVersion;
  } else {
    knownRelease = requestedKnownRelease || filenameKnownRelease || null;
  }

  const scanned = await scanArchive(archivePath, {
    capturePaths: new Set(['SHA256SUMS.txt', 'OptiScaler.ini']),
    maxTextBytes
  });

  const sumsCapture = scanned.capturedFiles.get('sha256sums.txt') || null;
  let sha256sums;
  if (!sumsCapture) {
    sha256sums = {
      present: false,
      ok: true,
      oversized: false,
      invalidUtf8: false,
      empty: false,
      expectedCount: scanned.entries.size,
      checked: 0,
      mismatches: [],
      missing: [],
      uncovered: [],
      duplicates: [],
      unparsed: []
    };
  } else if (sumsCapture.oversized || sumsCapture.invalidUtf8) {
    const expectedCount = Math.max(0, scanned.entries.size - 1);
    sha256sums = {
      present: true,
      ok: false,
      oversized: sumsCapture.oversized,
      invalidUtf8: sumsCapture.invalidUtf8,
      empty: false,
      expectedCount,
      checked: 0,
      mismatches: [],
      missing: [],
      uncovered: [],
      duplicates: [],
      unparsed: []
    };
  } else {
    sha256sums = verifySha256Sums(sumsCapture.text, scanned.entries, sumsCapture.path);
  }

  const commonDiff = compareWhitelist(manifest.common, scanned.entries, 'common');
  const releaseDiff = compareWhitelist(baseline.files, scanned.entries, 'release');
  let knownReleaseCheck = null;
  if (knownRelease) {
    const knownDiff = knownRelease.version === baseline.version
      ? releaseDiff
      : compareWhitelist(knownRelease.files, scanned.entries, 'known');
    const sizeMatch = scanned.size === knownRelease.size;
    const sha256Match = scanned.sha256 === knownRelease.sha256;
    knownReleaseCheck = {
      version: knownRelease.version,
      expectedSize: knownRelease.size,
      actualSize: scanned.size,
      sizeMatch,
      expectedSha256: knownRelease.sha256,
      actualSha256: scanned.sha256,
      sha256Match,
      missing: knownDiff.missing,
      changed: knownDiff.changed,
      ok: sizeMatch && sha256Match &&
        commonDiff.missing.length === 0 && commonDiff.changed.length === 0 &&
        knownDiff.missing.length === 0 && knownDiff.changed.length === 0
    };
  }
  const whitelistPaths = new Set([...manifest.common, ...baseline.files].map(item => item.path));

  const blockedFiles = [];
  const untrackedCandidates = [];
  for (const [rel, meta] of scanned.entries) {
    if (whitelistPaths.has(rel)) continue;
    if (BLOCKED_PATTERN.test(rel)) {
      blockedFiles.push({ path: rel, size: meta.size, sha256: meta.sha256 });
      continue;
    }
    if (DOC_PREFIXES.some(prefix => rel.startsWith(prefix))) continue;
    untrackedCandidates.push({ path: rel, size: meta.size, sha256: meta.sha256, role: classifyRole(rel) });
  }

  const iniCapture = scanned.capturedFiles.get('optiscaler.ini') || null;
  const iniText = iniCapture && !iniCapture.oversized && !iniCapture.invalidUtf8 ? iniCapture.text : null;
  const iniSummary = iniText !== null ? summarizeIni(iniText) : null;
  let iniDiff = null;
  if (iniText !== null && baselineIniPath) {
    const baselineIniText = await fs.promises.readFile(baselineIniPath, 'utf8');
    iniDiff = diffIni(baselineIniText, iniText);
  }

  const allChanged = [...commonDiff.changed, ...releaseDiff.changed];
  const allMissing = [...commonDiff.missing, ...releaseDiff.missing];
  const changedRoles = new Set(allChanged.map(item => item.role));
  const reviewItems = [];
  if (versionConflict) {
    reviewItems.push(
      `Version conflict: archive filename indicates known release ${versionConflict.filenameVersion}, but --version ${versionConflict.requestedVersion} was specified; known release ${versionConflict.filenameVersion} whole-archive check was still enforced.`
    );
  }
  if (knownReleaseCheck && !knownReleaseCheck.ok) {
    if (!knownReleaseCheck.sizeMatch || !knownReleaseCheck.sha256Match) {
      reviewItems.push(
        `Known release ${knownReleaseCheck.version} archive mismatch (expected ${knownReleaseCheck.expectedSize}/${knownReleaseCheck.expectedSha256.slice(0, 12)}, got ${knownReleaseCheck.actualSize}/${knownReleaseCheck.actualSha256.slice(0, 12)}) — possible repack or modified ZIP metadata.`
      );
    }
    if (knownReleaseCheck.missing.length || knownReleaseCheck.changed.length) {
      reviewItems.push(
        `Known release ${knownReleaseCheck.version} whitelist mismatch: ${knownReleaseCheck.changed.length} changed, ${knownReleaseCheck.missing.length} missing.`
      );
    }
  }
  if (!sha256sums.present) {
    reviewItems.push('SHA256SUMS.txt is absent from this archive: upstream checksum verification was skipped.');
  } else if (!sha256sums.ok) {
    const reasons = [];
    if (sha256sums.oversized) reasons.push(`exceeds size limit (${maxTextBytes} bytes)`);
    if (sha256sums.invalidUtf8) reasons.push('invalid UTF-8 encoding');
    if (sha256sums.empty) reasons.push('empty checksum table');
    if (sha256sums.mismatches.length) reasons.push(`${sha256sums.mismatches.length} digest mismatch(es)`);
    if (sha256sums.missing.length) reasons.push(`${sha256sums.missing.length} listed file(s) missing from archive`);
    if (sha256sums.uncovered.length) reasons.push(`${sha256sums.uncovered.length} archive file(s) uncovered`);
    if (sha256sums.duplicates.length) reasons.push(`${sha256sums.duplicates.length} duplicate entry/entries`);
    if (sha256sums.unparsed.length) reasons.push(`${sha256sums.unparsed.length} invalid/unparsed line(s)`);
    reviewItems.push(`SHA256SUMS.txt verification failed (${reasons.join(', ')}) — stop and verify archive integrity.`);
  }
  if (iniCapture && (iniCapture.oversized || iniCapture.invalidUtf8)) {
    reviewItems.push('OptiScaler.ini could not be parsed (oversized or invalid UTF-8); inspect manually.');
  }

  const isVerifiedKnown = Boolean(knownReleaseCheck?.ok && !versionConflict);
  if (!isVerifiedKnown) {
    if (commonDiff.changed.length || commonDiff.missing.length) {
      reviewItems.push('Common files changed or missing: do NOT mutate shared common[] entries in place; split version-specific overrides.');
    }
    if (!knownRelease && releaseDiff.missing.length) {
      reviewItems.push(`Whitelisted release files missing (${releaseDiff.missing.length}): confirm removal or path move before updating manifest.`);
    }
    if (!knownRelease) {
      if (changedRoles.has('host')) {
        reviewItems.push('OptiScaler.dll changed: review release notes, [XeMFG] defaults/behavior, and ABI compatibility before activating.');
      }
      if (changedRoles.has('nvsmooth30')) {
        reviewItems.push('OptiScaler/nvsmooth30.dll changed: note new digest and review upstream changelog.');
      }
      if (changedRoles.has('sm86')) {
        reviewItems.push('OptiScaler/dlssg_sm86/* changed: re-verify SR/RR acceleration compatibility before enabling acceleration capability.');
      }
      if (changedRoles.has('streamline')) {
        reviewItems.push('OptiScaler/streamline/* changed: re-verify Streamline cache reuse and runtime-catalog compatibility.');
      }
      if (changedRoles.has('ini')) {
        reviewItems.push('OptiScaler.ini changed: inspect new/removed keys, [XeMFG] MaxInterpolatedFrames default, and pass/preset control mappings.');
      }
      if (changedRoles.has('license')) {
        reviewItems.push('License/notice file changed: review THIRD_PARTY_NOTICES.md obligations.');
      }
      if (untrackedCandidates.some(item => /\.(?:dll|cubin|bin)$/i.test(item.path))) {
        reviewItems.push('New binary candidates found outside whitelist: review whether deployment whitelist needs updating.');
      }
      if (resolvedVersion !== 'UNSPECIFIED') {
        reviewItems.push(`Before activating ${resolvedVersion}: add projectEvidence in src/shared/component-evidence.js, i18n label in ui/src/locales/en.json, and targeted offline tests.`);
      }
    }
  }

  const draftRelease = {
    version: resolvedVersion,
    url: resolvedVersion === 'UNSPECIFIED'
      ? null
      : `https://github.com/ShyVortex/OptiScaler-NR-PreSR-MFG/releases/download/v${resolvedVersion}/OptiScaler-NR-v${resolvedVersion}.zip`,
    sha256: scanned.sha256,
    size: scanned.size,
    files: baseline.files.map(item => {
      const actual = scanned.entries.get(item.path);
      return {
        path: item.path,
        ...(item.to ? { to: item.to } : {}),
        ...(actual ? { size: actual.size, sha256: actual.sha256 } : { missing: true })
      };
    })
  };

  const ok = !versionConflict &&
    sha256sums.ok &&
    (knownReleaseCheck ? knownReleaseCheck.ok : allMissing.length === 0);

  return {
    draftOnly: true,
    activated: false,
    archive: {
      path: path.resolve(archivePath),
      size: scanned.size,
      sha256: scanned.sha256,
      fileCount: scanned.fileCount,
      totalUncompressedBytes: scanned.totalBytes
    },
    version: resolvedVersion,
    baselineVersion: baseline.version,
    versionConflict,
    knownReleaseCheck,
    sha256sums,
    common: {
      total: manifest.common.length,
      unchangedCount: commonDiff.unchanged.length,
      missing: commonDiff.missing,
      changed: commonDiff.changed
    },
    release: {
      total: baseline.files.length,
      unchangedCount: releaseDiff.unchanged.length,
      missing: releaseDiff.missing,
      changed: releaseDiff.changed
    },
    blockedFiles,
    untrackedCandidates,
    iniSummary,
    ...(iniDiff ? { iniDiff } : {}),
    reviewItems,
    draftRelease,
    ok
  };
}

function formatSha256SumsLine(s) {
  if (!s.present) return 'SHA256SUMS.txt: not present (no upstream checksum table in archive)';
  if (s.oversized) return 'SHA256SUMS.txt: FAILED (exceeds size limit)';
  if (s.invalidUtf8) return 'SHA256SUMS.txt: FAILED (invalid UTF-8)';
  return `SHA256SUMS.txt: ${s.ok ? 'OK' : 'FAILED'} (checked ${s.checked}/${s.expectedCount}, mismatches ${s.mismatches.length}, missing ${s.missing.length}, uncovered ${s.uncovered.length}, duplicates ${s.duplicates.length}, unparsed ${s.unparsed.length}${s.empty ? ', empty' : ''})`;
}

function formatTextReport(report) {
  const lines = [
    `OptiScaler offline maintenance check (READ-ONLY, draftOnly=true, activated=false)`,
    `Archive: ${report.archive.path}`,
    `Size: ${report.archive.size} bytes | SHA-256: ${report.archive.sha256}`,
    `Version: ${report.version} | Baseline: ${report.baselineVersion} | Files: ${report.archive.fileCount}`
  ];
  if (report.versionConflict) {
    lines.push(`Version conflict: filename=${report.versionConflict.filenameVersion} vs --version=${report.versionConflict.requestedVersion}`);
  }
  lines.push(
    `Known release check: ${report.knownReleaseCheck ? `${report.knownReleaseCheck.version} ${report.knownReleaseCheck.ok ? 'OK' : 'MISMATCH'} (size ${report.knownReleaseCheck.sizeMatch ? 'match' : 'mismatch'}, sha256 ${report.knownReleaseCheck.sha256Match ? 'match' : 'mismatch'}, whitelist changed ${report.knownReleaseCheck.changed.length}, missing ${report.knownReleaseCheck.missing.length})` : 'not in manifest (new/draft)'}`,
    formatSha256SumsLine(report.sha256sums),
    `Common whitelist: ${report.common.unchangedCount}/${report.common.total} unchanged, ${report.common.changed.length} changed, ${report.common.missing.length} missing`,
    `Release whitelist: ${report.release.unchangedCount}/${report.release.total} unchanged, ${report.release.changed.length} changed, ${report.release.missing.length} missing`
  );
  for (const item of [...report.common.changed, ...report.release.changed]) {
    lines.push(`  CHANGED [${item.scope}/${item.role}] ${item.path}: ${item.old.size}/${item.old.sha256.slice(0, 12)} -> ${item.new.size}/${item.new.sha256.slice(0, 12)}`);
  }
  for (const item of [...report.common.missing, ...report.release.missing]) {
    lines.push(`  MISSING [${item.scope}/${item.role}] ${item.path}`);
  }
  if (report.iniSummary) {
    lines.push(`INI [XeMFG]: ${JSON.stringify(report.iniSummary.xemfg)}`);
  }
  if (report.blockedFiles.length) {
    lines.push(`Excluded scripts/forwarder (${report.blockedFiles.length}): ${report.blockedFiles.map(f => f.path).join(', ')}`);
  }
  if (report.untrackedCandidates.length) {
    lines.push(`Untracked non-doc candidates (${report.untrackedCandidates.length}): ${report.untrackedCandidates.map(f => f.path).join(', ')}`);
  }
  if (report.reviewItems.length) {
    lines.push('Review required:');
    for (const item of report.reviewItems) lines.push(`  - ${item}`);
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  const args = { json: false, manifestPath: DEFAULT_MANIFEST, version: null, baselineVersion: null };
  const requireValue = (flag, index) => {
    const value = argv[index + 1];
    if (value === undefined || value === '' || value.startsWith('--')) {
      throw new Error(`Missing value for ${flag}`);
    }
    return value;
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--zip') { args.archivePath = requireValue(token, i); i++; }
    else if (token === '--version') {
      const value = requireValue(token, i);
      if (!SEMVER_PATTERN.test(value)) throw new Error(`Invalid --version value: ${value} (expected X.Y.Z).`);
      args.version = value;
      i++;
    } else if (token === '--baseline') {
      const value = requireValue(token, i);
      if (!SEMVER_PATTERN.test(value)) throw new Error(`Invalid --baseline value: ${value} (expected X.Y.Z).`);
      args.baselineVersion = value;
      i++;
    } else if (token === '--manifest') { args.manifestPath = path.resolve(requireValue(token, i)); i++; }
    else if (token === '--baseline-ini') { args.baselineIniPath = path.resolve(requireValue(token, i)); i++; }
    else if (token === '--json') args.json = true;
    else if (token === '--help' || token === '-h') args.help = true;
    else throw new Error(`Unknown argument: ${token}`);
  }
  return args;
}

module.exports = {
  inspectRelease,
  formatTextReport,
  parseArgs,
  classifyRole,
  parseIniSections,
  summarizeIni,
  diffIni,
  normalizeChecksumPath,
  verifySha256Sums
};

if (require.main === module) {
  Promise.resolve()
    .then(() => {
      const args = parseArgs(process.argv.slice(2));
      if (args.help || !args.archivePath) {
        console.log('Usage: node scripts/check-optiscaler-release.cjs --zip <OptiScaler-NR-vX.Y.Z.zip> [--version X.Y.Z] [--baseline X.Y.Z] [--manifest path] [--baseline-ini path] [--json]');
        if (!args.help) process.exitCode = 2;
        return null;
      }
      return inspectRelease(args).then(report => {
        console.log(args.json ? JSON.stringify(report, null, 2) : formatTextReport(report));
        if (!report.ok) {
          process.exitCode = 1;
        }
      });
    })
    .catch(error => {
      console.error('Error:', error.message);
      process.exitCode = 1;
    });
}
