'use strict';

const { componentVersionParts, compareVersionStrings } = require('./component-version-order');
const POLICY_MODES = Object.freeze(['recommended', 'latest', 'pinned']);
const LATEST_OPTION_VALUE = '__latest__';
const CANDIDATE_PREFIX = 'candidate:';
const PACK_PREFIX = 'pack:';
const ENGINE_COMPONENTS = Object.freeze(['encore', 'mfg-universal']);
const OPTISCALER_COMPONENT = 'optiscaler';
const SHA256_RE = /^[a-f0-9]{64}$/i;
const COMPONENT_RE = /^[a-z0-9-]+$/;
const PACK_ID_RE = /^[a-z0-9._-]+$/i;
const CONTROL_RE = /[\x00-\x1f\x7f]/;

function cleanText(value, maxLen = 120) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || CONTROL_RE.test(trimmed)) return undefined;
  return trimmed.slice(0, maxLen);
}

function validatePolicyEntry(component, entry) {
  if (typeof component !== 'string' || !component || component.length > 64 || !COMPONENT_RE.test(component)) {
    throw new Error('无效的组件版本策略');
  }
  if (entry === null || entry === undefined) return null;
  if (typeof entry !== 'object' || Array.isArray(entry)) throw new Error('无效的组件版本策略');
  const mode = entry.mode;
  if (!POLICY_MODES.includes(mode)) throw new Error('无效的组件版本策略');
  if (mode === 'recommended') return { mode };
  if (mode === 'latest') return { mode: 'latest' };
  const fields = ['candidateId', 'packageId', 'packId', 'buildVersion'].filter(key => Object.hasOwn(entry, key));
  if (fields.length !== 1) throw new Error('无效的组件版本策略');
  const version = cleanText(entry.version, 100);
  const label = cleanText(entry.label, 140);
  if (component === OPTISCALER_COMPONENT) {
    const buildVersion = cleanText(entry.buildVersion, 100);
    if (!buildVersion || buildVersion.includes('/') || buildVersion.includes('\\') || buildVersion.includes('..')) {
      throw new Error('无效的组件版本策略');
    }
    return { mode: 'pinned', buildVersion, ...(version && { version }), ...(label && { label }) };
  }
  if (typeof entry.packageId === 'string' && SHA256_RE.test(entry.packageId)) {
    return { mode: 'pinned', packageId: entry.packageId.toLowerCase(), ...(version && { version }), ...(label && { label }) };
  }
  if (typeof entry.candidateId === 'string') {
    const candidateId = cleanText(entry.candidateId, 256);
    if (!SHA256_RE.test(candidateId || '')) throw new Error('无效的组件版本策略');
    return { mode: 'pinned', candidateId, ...(version && { version }), ...(label && { label }) };
  }
  if (typeof entry.packId === 'string') {
    const packId = cleanText(entry.packId, 128);
    if (!packId || !PACK_ID_RE.test(packId)) throw new Error('无效的组件版本策略');
    return { mode: 'pinned', packId, ...(version && { version }), ...(label && { label }) };
  }
  throw new Error('无效的组件版本策略');
}

function normalizePolicies(rawPolicies, legacySelected, optiPreference, defaultOptiVersion = '0.2.0-patch1') {
  const out = {};
  if (rawPolicies && typeof rawPolicies === 'object' && !Array.isArray(rawPolicies)) {
    for (const [component, entry] of Object.entries(rawPolicies)) {
      try {
        const clean = validatePolicyEntry(component, entry);
        if (clean) out[component] = clean;
      } catch {
        // Ignore malformed legacy/stale policy entries when reading.
      }
    }
  }
  if (legacySelected && typeof legacySelected === 'object' && !Array.isArray(legacySelected)) {
    for (const [component, packageId] of Object.entries(legacySelected)) {
      if (out[component] || typeof packageId !== 'string' || !SHA256_RE.test(packageId)) continue;
      if (!COMPONENT_RE.test(component)) continue;
      out[component] = { mode: 'pinned', packageId: packageId.toLowerCase() };
    }
  }
  if (!out[OPTISCALER_COMPONENT] &&
      typeof optiPreference === 'string' && optiPreference && optiPreference !== defaultOptiVersion) {
    try {
      const clean = validatePolicyEntry(OPTISCALER_COMPONENT, { mode: 'pinned', buildVersion: optiPreference });
      if (clean) out[OPTISCALER_COMPONENT] = clean;
    } catch {
      // Ignore invalid preference string.
    }
  }
  return out;
}

function policyToOptionValue(component, policy) {
  if (!policy || policy.mode === 'recommended') return '';
  if (policy.mode === 'latest') return LATEST_OPTION_VALUE;
  if (component === OPTISCALER_COMPONENT) return policy.buildVersion || '';
  if (policy.packageId) return policy.packageId;
  if (policy.candidateId) return CANDIDATE_PREFIX + policy.candidateId;
  if (policy.packId) return PACK_PREFIX + policy.packId;
  return '';
}

function optionValueToPolicy(component, value, meta = {}) {
  if (!value) return { mode: 'recommended' };
  if (value === LATEST_OPTION_VALUE) return { mode: 'latest' };
  const version = cleanText(meta.version, 100);
  const label = cleanText(meta.label, 140);
  if (component === OPTISCALER_COMPONENT) {
    return validatePolicyEntry(component, { mode: 'pinned', buildVersion: value, version, label });
  }
  if (typeof value === 'string' && value.startsWith(CANDIDATE_PREFIX)) {
    return { mode: 'pinned', candidateId: value.slice(CANDIDATE_PREFIX.length), ...(version && { version }), ...(label && { label }) };
  }
  if (typeof value === 'string' && value.startsWith(PACK_PREFIX)) {
    return validatePolicyEntry(component, { mode: 'pinned', packId: value.slice(PACK_PREFIX.length), version, label });
  }
  // Existing profiles can contain stale references. The picker can display them so
  // the user can clear them. IPC validates every value before it is persisted.
  return { mode: 'pinned', packageId: value, ...(version && { version }), ...(label && { label }) };
}

function policiesEqual(a, b) {
  const left = a && a.mode ? a : { mode: 'recommended' };
  const right = b && b.mode ? b : { mode: 'recommended' };
  if (left.mode !== right.mode) return false;
  if (left.mode !== 'pinned') return true;
  return (left.packageId || '') === (right.packageId || '') &&
    (left.candidateId || '') === (right.candidateId || '') &&
    (left.packId || '') === (right.packId || '') &&
    (left.buildVersion || '') === (right.buildVersion || '');
}

function canTargetFileRow(row) {
  return Boolean(row && row.present && row.selectionTarget && !row.featureMismatch && !row.externalOwner);
}

function targetFileSets(rows = []) {
  const targets = rows.filter(row => canTargetFileRow(row) && (row.bitness === 32 || row.bitness === 64));
  const key = row => row.name.toLowerCase() + '/' + row.bitness;
  return {
    targets,
    all: new Set(targets.map(key)),
    native: new Set(targets.filter(row => row.nativeRuntimeTarget).map(key)),
  };
}

function inferredCandidateBitness(candidate, filename) {
  const lower = [candidate?.name, filename].filter(Boolean).join('.').toLowerCase();
  if (/\.addon32$/i.test(lower) || /(?:^|[_.-])(?:x86|win32|32bit)(?:[_.-]|$)/i.test(lower)) return [32];
  if (/\.addon64$/i.test(lower) || /nvngx_dlss/i.test(lower) || /(?:^|[_.-])(?:x64|win64|64bit)(?:[_.-]|$)/i.test(lower)) return [64];
  return [64, 32];
}

function candidateTargetKeys(candidate, definition, pairedPack) {
  const keys = [];
  if (pairedPack?.files?.length) {
    for (const file of pairedPack.files) {
      const name = String(file.path || '').split(/[\\/]/).pop().toLowerCase();
      const bitness = file.bitness === 32 || file.bitness === 64 ? [file.bitness] : inferredCandidateBitness(candidate, name);
      for (const bits of bitness) keys.push(name + '/' + bits);
    }
    return keys;
  }
  const files = definition?.files || [];
  for (const rel of files) {
    const name = rel.toLowerCase();
    for (const bits of inferredCandidateBitness(candidate, name)) keys.push(name + '/' + bits);
  }
  return keys;
}

function sortOptions(options) {
  return [...options].sort((a, b) => {
    const cmp = compareVersionStrings(b.version, a.version);
    if (cmp !== 0) return cmp;
    if (Boolean(a.prerelease) !== Boolean(b.prerelease)) return a.prerelease ? 1 : -1;
    if (Boolean(a.cached) !== Boolean(b.cached)) return a.cached ? -1 : 1;
    if (Boolean(a.recommended) !== Boolean(b.recommended)) return a.recommended ? -1 : 1;
    if (Boolean(a.trustedAdapter) !== Boolean(b.trustedAdapter)) return a.trustedAdapter ? -1 : 1;
    return String(a.optionValue || '').localeCompare(String(b.optionValue || ''));
  });
}

function acceptedBuild(entry) {
  const state = entry?.compatibility;
  return Boolean(entry && !entry.withdrawn && !entry.stale && !entry.releaseOnly &&
    !state?.verificationIssue && !state?.legacyOnly &&
    !['unsupported', 'verify', 'route-version'].includes(state?.assessment));
}

function downloadableOption(c) {
  if (!acceptedBuild(c) || c.downloadable !== true || !SHA256_RE.test(c.sha256 || '') || c.prerelease) return false;
  if (c.component === 'dlss-nr' && !['fingerprint','binary'].includes(c.modelRequirements?.source)) return false;
  if (ENGINE_COMPONENTS.includes(c.component))
    return Boolean(c.compatibility?.gameSelectable && engineMatchesConstraints(c.engine));
  return c.compatibility?.ready === true;
}

function localReleaseFlags(pkg, library) {
  const records = (library.updates?.candidates || []).filter(c => c.component === pkg.component && c.cachedPackageId === pkg.id);
  return {
    prerelease: Boolean(pkg.prerelease || (records.length && records.every(row => row.prerelease))),
    stale: Boolean(pkg.stale || (records.length && records.every(row => row.stale))),
  };
}

function stableOption(option) {
  const { version, stage } = componentVersionParts(option.version);
  return Boolean(version && stage >= 0 && !option.prerelease && !option.stale && !option.withdrawn);
}

function modelMatches(record, gpuSm, nvidiaPresent) {
  if (record.component !== 'dlss-nr') return true;
  const arch = record.modelRequirements?.architectures;
  return nvidiaPresent !== false && (!arch?.length || !gpuSm || arch.includes(gpuSm));
}

// Resolve a reviewed archive to its exact local package after preparation.
// Candidate IDs include the upstream asset digest. Never infer a match from a label.
function pinnedOption(policy, options, library, component) {
  if (policy.packageId) return options.find(o => o.packageId === policy.packageId);
  if (policy.candidateId) {
    const release = library?.updates?.candidates?.find(c => c.component === component && c.id === policy.candidateId);
    if (!release || !acceptedBuild(release) || release.prerelease) return undefined;
    if (release.cachedPackageId) return options.find(o => o.packageId === release.cachedPackageId);
    return options.find(o => o.candidateId === release.id || (release.pairedPackId && o.packId === release.pairedPackId));
  }
  if (policy.packId) {
    const pack = library?.runtimePacks?.find(p => p.component === component && p.id === policy.packId);
    if (!pack || !acceptedBuild(pack)) return undefined;
    return options.find(o => o.packageId && pack.packageIds?.includes(o.packageId)) ||
      options.find(o => o.packId === pack.id);
  }
}

function collectReplaceableOptions({ component, library, rows = [], gpuSm = null, nvidiaPresent = null }) {
  if (!library || !component) return [];
  const sets = targetFileSets(rows);
  const definition = library.definitions?.[component];
  const withdrawnIds = new Set((library.updates?.withdrawn || []).filter(w => w.component === component).map(w => w.packageId));
  const packs = (library.runtimePacks || []).filter(p => p.component === component);
  const packPackageIds = new Set(packs.flatMap(p => p.packageIds || []));
  const options = [];
  const seenCachedIds = new Set();
  const seenPackIds = new Set();
  const seenSha = new Set();

  for (const pkg of library.packages || []) {
    if (pkg.component !== component || !pkg.present || !pkg.compatibility?.ready || !acceptedBuild(pkg)) continue;
    if (!modelMatches(pkg, gpuSm, nvidiaPresent)) continue;
    const allowed = pkg.compatibility.nativeOnly ? sets.native : sets.all;
    const keys = (pkg.files || []).map(file => file.rel.toLowerCase() + '/' + file.bitness);
    if (!keys.some(key => allowed.has(key))) continue;
    const recommended = Boolean(pkg.trustedAdapter === true || packPackageIds.has(pkg.id));
    seenCachedIds.add(pkg.id);
    for (const file of pkg.files || []) if (file.sha256) seenSha.add(file.sha256.toLowerCase());
    options.push({
      kind: 'package',
      component,
      optionValue: pkg.id,
      packageId: pkg.id,
      version: pkg.version,
      releaseVersions: pkg.compatibility.releaseVersions || [],
      source: pkg.source || '',
      cached: true,
      recommended,
      trustedAdapter: Boolean(pkg.trustedAdapter),
      ...localReleaseFlags(pkg, library),
      withdrawn: withdrawnIds.has(pkg.id),
      nativeOnly: Boolean(pkg.compatibility.nativeOnly),
      targetKeys: keys,
      files: pkg.files || [],
      pkg,
    });
  }

  for (const pack of packs) {
    if (pack.downloaded || !pack.compatibility?.ready || !acceptedBuild(pack)) continue;
    if ((pack.packageIds || []).some(id => seenCachedIds.has(id))) continue;
    if (!modelMatches(pack, gpuSm, nvidiaPresent)) continue;
    const allowed = pack.compatibility.nativeOnly ? sets.native : sets.all;
    const keys = candidateTargetKeys({ name: pack.name }, definition, pack);
    if (!keys.some(k => allowed.has(k))) continue;
    seenPackIds.add(pack.id);
    if (pack.sha256) seenSha.add(pack.sha256.toLowerCase());
    options.push({
      kind: 'pack',
      component,
      optionValue: PACK_PREFIX + pack.id,
      packId: pack.id,
      version: pack.version,
      source: pack.repository || '内置推荐',
      cached: false,
      recommended: true,
      trustedAdapter: true,
      prerelease: Boolean(pack.prerelease),
      withdrawn: false,
      nativeOnly: Boolean(pack.compatibility.nativeOnly),
      targetKeys: keys,
      size: Number(pack.size) || 0,
      sha256: pack.sha256 || null,
      dependency: 'runtime:' + pack.id,
      downloadName: pack.name || ((definition?.name || component) + ' ' + pack.version),
      pack,
    });
  }

  for (const c of library.updates?.candidates || []) {
    if (c.component !== component) continue;
    if (c.cachedPackageId || !downloadableOption(c) || !modelMatches(c, gpuSm, nvidiaPresent)) continue;
    if (component === 'dlss-nr' && (!gpuSm || !c.modelRequirements?.architectures?.includes(gpuSm))) continue;
    if (c.pairedPackId && seenPackIds.has(c.pairedPackId)) continue;
    if (seenSha.has(c.sha256.toLowerCase())) continue;
    const pairedPack = c.pairedPackId ? packs.find(p => p.id === c.pairedPackId) : null;
    const allowed = c.compatibility.nativeOnly ? sets.native : sets.all;
    const keys = candidateTargetKeys(c, definition, pairedPack);
    if (!keys.some(k => allowed.has(k))) continue;
    const version = c.version || c.tag;
    options.push({
      kind: 'candidate',
      component,
      optionValue: CANDIDATE_PREFIX + c.id,
      candidateId: c.id,
      version,
      source: c.repo || '',
      cached: false,
      recommended: false,
      trustedAdapter: false,
      prerelease: Boolean(c.prerelease),
      withdrawn: false,
      nativeOnly: Boolean(c.compatibility.nativeOnly),
      targetKeys: keys,
      size: Number(c.size) || 0,
      sha256: c.sha256,
      dependency: 'library:' + c.id,
      downloadName: (definition?.name || component) + ' ' + version,
      candidate: c,
    });
  }

  return sortOptions(options);
}

function optionTargetsRow(option, row) {
  if (!canTargetFileRow(row) || (row.bitness !== 32 && row.bitness !== 64) ||
      (option.nativeOnly && !row.nativeRuntimeTarget)) return false;
  return Boolean(option.targetKeys?.includes(row.name.toLowerCase() + '/' + row.bitness));
}

function installedComponentInfo({ component, library, rows = [], options = [], nativeOnly = false }) {
  const definition = library?.definitions?.[component];
  const fileNames = new Set((definition?.files || []).map(f => f.toLowerCase()));
  // A 32-bit copy, a route-owned file and a native 64-bit target can all
  // share a name. Summarize only copies the selector can actually change.
  const matching = rows.filter(row => canTargetFileRow(row) && (!nativeOnly || row.nativeRuntimeTarget) &&
    (options.length ? options.some(option => optionTargetsRow(option, row)) : fileNames.has(row.name.toLowerCase())));
  const versions = [...new Set(matching.map(r => r.version).filter(Boolean))];
  const hashes = [...new Set(matching.map(r => r.sha256?.toLowerCase()).filter(Boolean))];
  let primaryVersion = versions[0] || null;
  if (versions.length > 1) {
    primaryVersion = [...versions].sort((a, b) => compareVersionStrings(b, a))[0];
  }
  if (!primaryVersion && hashes.length && options.length) {
    const matchedPkg = options.find(opt => opt.cached && (opt.files || []).some(f => f.sha256 && hashes.includes(f.sha256.toLowerCase())));
    if (matchedPkg) primaryVersion = matchedPkg.version;
  }
  return {
    present: matching.length > 0,
    rows: matching,
    versions,
    hashes,
    version: primaryVersion,
    label: versions.length ? versions.join(' / ') : primaryVersion,
  };
}

function optionMatchesInstalled(option, installed) {
  if (!option || !installed?.present) return false;
  const targetRows = installed.rows.filter(row => optionTargetsRow(option, row));
  if (!targetRows.length) return false;
  if (option.cached && option.files?.length) {
    return targetRows.every(row => {
      const f = option.files.find(file => file.rel.toLowerCase() === row.name.toLowerCase() && file.bitness === row.bitness);
      return Boolean(f?.sha256 && row.sha256 && f.sha256.toLowerCase() === row.sha256.toLowerCase());
    });
  }
  // A release digest often identifies a zip. A matching version label alone
  // cannot establish that each deployed binary has the reviewed bytes.
  const expected = option.pack?.files || [];
  if (expected.length) {
    return targetRows.every(row => expected.some(file =>
      file.path.split(/[\\/]/).pop().toLowerCase() === row.name.toLowerCase() &&
      row.sha256 && file.sha256?.toLowerCase() === row.sha256.toLowerCase()));
  }
  return Boolean(option.candidate?.name && option.sha256 && targetRows.every(row =>
    option.candidate.name.toLowerCase() === row.name.toLowerCase() &&
    row.sha256?.toLowerCase() === option.sha256.toLowerCase()));
}

function resolveReplaceableVersion({ component, policy, library, rows = [], gpuSm = null, nvidiaPresent = null }) {
  const effectivePolicy = policy && policy.mode ? policy : { mode: 'recommended' };
  const options = collectReplaceableOptions({ component, library, rows, gpuSm, nvidiaPresent });
  const stable = options.filter(o => stableOption(o) && (component !== 'dlss-nr' ||
    (gpuSm && (o.pkg || o.pack || o.candidate)?.modelRequirements?.architectures?.includes(gpuSm))));
  const latestCompatible = stable[0] || null;
  const recommended = stable.find(o => o.recommended) || null;
  // The default clears the manual override. It has no standalone file target.
  const planned = effectivePolicy.mode === 'recommended' ? null :
    effectivePolicy.mode === 'latest' ? latestCompatible : pinnedOption(effectivePolicy, options, library, component) || null;
  const unavailable = effectivePolicy.mode !== 'recommended' && (!planned || Boolean(planned.withdrawn));

  const installed = installedComponentInfo({ component, library, rows, options, nativeOnly: Boolean(planned?.nativeOnly) });
  const needsDownload = planned && !planned.cached
    ? { dependency: planned.dependency, name: planned.downloadName, size: planned.size }
    : null;
  const alreadyInstalled = planned ? optionMatchesInstalled(planned, installed) : false;
  const hasChange = Boolean(effectivePolicy.mode !== 'recommended' && planned && !alreadyInstalled);
  const hasUpdate = Boolean(hasChange && installed.version && compareVersionStrings(planned.version, installed.version) > 0);
  const availableUpdate = latestCompatible &&
    !optionMatchesInstalled(latestCompatible, installed) &&
    (!installed.version || compareVersionStrings(latestCompatible.version, installed.version) > 0)
    ? latestCompatible
    : null;

  return {
    component,
    mode: effectivePolicy.mode,
    policy: effectivePolicy,
    options,
    installed,
    recommended,
    latestCompatible,
    planned,
    unavailable,
    needsDownload,
    alreadyInstalled,
    hasChange,
    hasUpdate,
    availableUpdate,
  };
}

function engineMatchesConstraints(engine, { xeMfg = false, sceneFeed = false, requireStreamline = false } = {}) {
  if (!engine || !engine.compatible || !engine.verified) return false;
  if (xeMfg && !engine.capabilities?.xeMfgStreamline) return false;
  if (sceneFeed && !engine.capabilities?.sceneFeed) return false;
  if (requireStreamline && !engine.capabilities?.sceneFeedStreamline) return false;
  return true;
}

function collectEngineOptions({ component, library, xeMfg = false, sceneFeed = false, requireStreamline = false }) {
  if (!library || !ENGINE_COMPONENTS.includes(component)) return [];
  const constraints = { xeMfg, sceneFeed, requireStreamline };
  const definition = library.definitions?.[component];
  const withdrawnIds = new Set((library.updates?.withdrawn || []).filter(w => w.component === component).map(w => w.packageId));
  const packs = (library.runtimePacks || []).filter(p => p.component === component);
  const options = [];
  const seenCachedIds = new Set();
  const seenPackIds = new Set();
  const seenSha = new Set();

  for (const pkg of library.packages || []) {
    if (pkg.component !== component || !pkg.present || !acceptedBuild(pkg)) continue;
    if (!engineMatchesConstraints(pkg.engine, constraints)) continue;
    seenCachedIds.add(pkg.id);
    if (pkg.archiveSha256) seenSha.add(pkg.archiveSha256.toLowerCase());
    options.push({
      kind: 'package',
      component,
      optionValue: pkg.id,
      packageId: pkg.id,
      version: pkg.engine.version || pkg.version,
      source: pkg.source || '',
      cached: true,
      recommended: Boolean(pkg.engine.recommended),
      trustedAdapter: Boolean(pkg.trustedAdapter),
      ...localReleaseFlags(pkg, library),
      withdrawn: withdrawnIds.has(pkg.id),
      engine: pkg.engine,
      pkg,
    });
  }

  for (const pack of packs) {
    if (pack.downloaded || !acceptedBuild(pack)) continue;
    if ((pack.packageIds || []).some(id => seenCachedIds.has(id))) continue;
    if (!engineMatchesConstraints(pack.engine, constraints)) continue;
    seenPackIds.add(pack.id);
    if (pack.sha256) seenSha.add(pack.sha256.toLowerCase());
    options.push({
      kind: 'pack',
      component,
      optionValue: PACK_PREFIX + pack.id,
      packId: pack.id,
      version: pack.engine.version || pack.version,
      source: pack.repository || '内置推荐',
      cached: false,
      recommended: Boolean(pack.engine.recommended),
      trustedAdapter: true,
      prerelease: Boolean(pack.prerelease),
      withdrawn: false,
      size: Number(pack.size) || 0,
      sha256: pack.sha256 || null,
      dependency: 'runtime:' + pack.id,
      downloadName: pack.name || ((definition?.name || component) + ' ' + (pack.engine.version || pack.version)),
      engine: pack.engine,
      pack,
    });
  }

  for (const c of library.updates?.candidates || []) {
    if (c.component !== component) continue;
    if (c.cachedPackageId || !downloadableOption(c)) continue;
    if (!engineMatchesConstraints(c.engine, constraints)) continue;
    if (c.pairedPackId && seenPackIds.has(c.pairedPackId)) continue;
    if (seenSha.has(c.sha256.toLowerCase())) continue;
    const version = c.engine.version || c.version || c.tag;
    options.push({
      kind: 'candidate',
      component,
      optionValue: CANDIDATE_PREFIX + c.id,
      candidateId: c.id,
      version,
      source: c.repo || '',
      cached: false,
      recommended: Boolean(c.engine.recommended),
      trustedAdapter: false,
      prerelease: Boolean(c.prerelease),
      withdrawn: false,
      size: Number(c.size) || 0,
      sha256: c.sha256,
      dependency: 'library:' + c.id,
      downloadName: (definition?.name || component) + ' ' + version,
      engine: c.engine,
      candidate: c,
    });
  }

  return sortOptions(options);
}

function engineOptionMatchesCurrent(option, current) {
  if (!option || !current?.version) return false;
  if (option.engine?.sha256 && current.sha256) return option.engine.sha256 === current.sha256;
  if (option.packageId && current.packageId) return option.packageId === current.packageId;
  return compareVersionStrings(option.version, current.version) === 0;
}

function resolveEngineVersion({ component, policy, library, current = null, xeMfg = false, sceneFeed = false, requireStreamline = false }) {
  const effectivePolicy = policy && policy.mode ? policy : { mode: 'recommended' };
  const options = collectEngineOptions({ component, library, xeMfg, sceneFeed, requireStreamline });
  const stable = options.filter(stableOption);
  const latestCompatible = stable[0] || null;
  const recommended = stable.find(o => o.recommended) || null;
  const installed = {
    present: Boolean(current?.version),
    version: current?.version || null,
    packageId: current?.packageId || null,
    recommended: Boolean(current?.recommended),
    label: current?.version || null,
  };

  const planned = effectivePolicy.mode === 'recommended' ? recommended :
    effectivePolicy.mode === 'latest' ? latestCompatible : pinnedOption(effectivePolicy, options, library, component) || null;
  const unavailable = !planned || Boolean(planned.withdrawn);

  const alreadyInstalled = planned ? engineOptionMatchesCurrent(planned, current) : false;
  const needsDownload = planned && !planned.cached
    ? { dependency: planned.dependency, name: planned.downloadName, size: planned.size }
    : null;
  const hasChange = Boolean(planned && installed.present && !alreadyInstalled);
  const hasUpdate = Boolean(planned && installed.present && !alreadyInstalled && compareVersionStrings(planned.version, installed.version) > 0);
  const availableUpdate = latestCompatible && installed.present &&
    compareVersionStrings(latestCompatible.version, installed.version) > 0 ? latestCompatible : null;

  return {
    component,
    mode: effectivePolicy.mode,
    policy: effectivePolicy,
    options,
    installed,
    recommended,
    latestCompatible,
    planned,
    unavailable,
    needsDownload,
    alreadyInstalled,
    hasChange,
    hasUpdate,
    availableUpdate,
  };
}

function collectOptiScalerOptions({ builds = [], defaultVersion = '0.2.0-patch1' }) {
  const mapped = (builds || []).filter(b => b && typeof b.version === 'string' && b.version).map(b => ({
    kind: 'optiscaler',
    component: OPTISCALER_COMPONENT,
    optionValue: b.version,
    buildVersion: b.version,
    version: b.upstreamVersion || b.version,
    displayVersion: b.version,
    label: b.label || b.version,
    channel: b.channel || 'original',
    prerelease: Boolean(b.prerelease),
    withdrawn: Boolean(b.withdrawn),
    stale: Boolean(b.stale),
    cached: Boolean(b.cached),
    optionalUpdate: Boolean(b.optionalUpdate),
    recommended: b.version === defaultVersion,
    size: Number(b.size) || 0,
    dependency: 'optiscaler:' + b.version,
    downloadName: 'OptiScaler ' + b.version,
  }));
  return mapped.sort((a, b) => {
    const cmp = compareVersionStrings(b.version, a.version);
    if (cmp !== 0) return cmp;
    const aOrig = a.channel === 'original' ? 1 : 0;
    const bOrig = b.channel === 'original' ? 1 : 0;
    if (aOrig !== bOrig) return bOrig - aOrig;
    if (a.cached !== b.cached) return a.cached ? -1 : 1;
    if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
    return a.buildVersion.localeCompare(b.buildVersion);
  });
}

function resolveOptiScalerVersion({ policy, builds = [], installedVersion = null, defaultVersion = '0.2.0-patch1' }) {
  const effectivePolicy = policy && policy.mode ? policy : { mode: 'recommended' };
  const options = collectOptiScalerOptions({ builds, defaultVersion });
  const recommended = options.find(o => o.buildVersion === defaultVersion) || null;
  const latestCompatible = options.find(stableOption) || null;
  const installed = {
    present: Boolean(installedVersion),
    version: installedVersion || null,
    label: installedVersion || null,
  };

  let planned = null;
  let unavailable = false;
  if (effectivePolicy.mode === 'recommended') {
    planned = recommended;
  } else if (effectivePolicy.mode === 'latest') {
    planned = latestCompatible;
    if (!planned) unavailable = true;
  } else if (effectivePolicy.mode === 'pinned') {
    planned = options.find(o => o.buildVersion === effectivePolicy.buildVersion) || null;
    if (!planned) unavailable = true;
  }

  // A stale release feed is not grounds for silently changing an explicit
  // build pin. Only verified builds enter this list. Auto-selection still
  // requires a current, stable record.
  if (!planned || planned.withdrawn || (planned.stale && effectivePolicy.mode === 'latest')) {
    unavailable = true;
    planned = null;
  }
  const alreadyInstalled = Boolean(planned && installedVersion && planned.buildVersion === installedVersion);
  const needsDownload = planned && !planned.cached
    ? { dependency: planned.dependency, name: planned.downloadName, size: planned.size }
    : null;
  const hasChange = Boolean(planned && installedVersion && !alreadyInstalled);
  const hasUpdate = Boolean(planned && installedVersion && !alreadyInstalled && compareVersionStrings(planned.version, installedVersion) > 0);
  const availableUpdate = latestCompatible && installedVersion &&
    compareVersionStrings(latestCompatible.version, installedVersion) > 0 ? latestCompatible : null;

  return {
    component: OPTISCALER_COMPONENT,
    mode: effectivePolicy.mode,
    policy: effectivePolicy,
    options,
    installed,
    recommended,
    latestCompatible,
    planned,
    unavailable,
    needsDownload,
    alreadyInstalled,
    hasChange,
    hasUpdate,
    availableUpdate,
  };
}

module.exports = {
  POLICY_MODES,
  LATEST_OPTION_VALUE,
  CANDIDATE_PREFIX,
  PACK_PREFIX,
  ENGINE_COMPONENTS,
  OPTISCALER_COMPONENT,
  compareVersionStrings,
  validatePolicyEntry,
  normalizePolicies,
  policyToOptionValue,
  optionValueToPolicy,
  policiesEqual,
  downloadableOption,
  collectReplaceableOptions,
  optionTargetsRow,
  resolveReplaceableVersion,
  collectEngineOptions,
  resolveEngineVersion,
  collectOptiScalerOptions,
  resolveOptiScalerVersion,
};
