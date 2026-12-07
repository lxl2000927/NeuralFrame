'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {digest, safe, fail, runtimeCaches, installedPackageReferences} = require('./component-library');
const {DEFINITIONS} = require('./component-definitions');

const inUse = '游戏选择或历史记录正在引用';
const unverified = '部分游戏安装或版本选择记录无法读取';
const builtIn = '随软件维护的内置适配组件';
const binary = /\.(dll|exe|asi|addon32|addon64)$/i;

// Older game receipts often record the destination name but no package ID.
// Compare the deployed bytes, including DLLs renamed to a game-specific loader.
async function gameFingerprints(dir, manifest, sizes) {
  const hashes = new Set();
  const files = [...(manifest.added || []), ...(manifest.replaced || []).map(row => row.rel)];
  for (const rel of new Set(files)) {
    const file = safe(dir, rel);
    const stat = await fs.promises.stat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stat?.isFile() && sizes.has(stat.size)) hashes.add(await digest(file));
  }
  return hashes;
}

async function versionInventory(library, runtime, {gameDirs = [], optiVersions = []} = {}) {
  await library.init();
  const packages = library.catalog().packages;
  const byId = new Map(packages.map(p => [p.id,p]));
  const packs = runtime.list(packages);
  const optiReleases = require('./optiscaler').releases(library.userData);
  const versions = [];
  const paired = new Set();
  for (const pack of packs) {
    const spec = runtime.pack(pack.id);
    const stored = fs.existsSync(runtime.directory(spec));
    const archives = pack.packageIds.filter(id => byId.get(id).files.some(f =>
      /\.zip$/i.test(f.rel) && f.sha256 === spec.sha256));
    if (!pack.downloaded && !stored && !archives.length) continue;
    const packageIds = pack.downloaded || stored ? pack.packageIds : archives;
    versions.push({id:'runtime:' + pack.id, component:pack.component, name:pack.name, version:pack.version,
      packageIds, archives, pack:spec, downloaded:pack.downloaded, stored, source:pack.repository,
      files:spec.files.map(f => ({...f, rel:f.path}))});
    for (const id of packageIds) paired.add(id);
  }
  for (const p of packages) {
    if (paired.has(p.id)) continue;
    const opti = p.component === 'optiscaler' && optiReleases.find(release =>
      p.archiveSha256 === release.sha256 || p.files.some(f => f.sha256 === release.sha256));
    versions.push({id:p.id, component:p.component, version:p.version, name:DEFINITIONS[p.component]?.name,
      source:p.source, optiVersion:opti?.version,
      packageIds:[p.id], files:p.files, reason:DEFINITIONS[p.component]?.internal || p.trustedAdapter ? builtIn
        : p.source === '从旧模型库迁入' ? '由旧模型库维护' : ''});
  }
  for (const row of runtimeCaches(library.userData)) {
    const match = row.component === 'optiscaler' && versions.find(v => v.optiVersion === row.version);
    if (match) { match.legacyFiles = row.runtimeFiles; match.legacyId = row.id; continue; }
    versions.push({id:row.id, component:row.component, name:row.source, version:row.version,
      packageIds:[], files:[], legacyFiles:row.runtimeFiles});
  }

  const receipts = [];
  const refs = library.referencedPackages([...packages, ...versions.filter(v => v.pack || v.legacyFiles)],
    gameDirs, (dir, manifest) => receipts.push({dir, manifest}));
  const identityFiles = new Map(versions.map(v => {
    const binaries = v.files.filter(f => binary.test(f.rel));
    return [v.id, binaries.length ? binaries : v.files];
  }));
  const sizes = new Set([...identityFiles.values()].flat().map(f => f.size));
  const hashes = new Set(), usedOpti = new Set(optiVersions);
  const usedBuilds = new Set();
  const usedLegacy = new Set();
  let unreadable = false;
  for (const {dir, manifest} of receipts) {
    for (const ref of installedPackageReferences(manifest)) if (ref.sha) hashes.add(ref.sha);
    for (const revision of manifest.componentHistory || []) {
      for (const file of revision.files || []) {
        hashes.add(file.sha256);
        hashes.add(file.after);
      }
    }
    try {
      for (const sha of await gameFingerprints(dir, manifest, sizes)) hashes.add(sha);
    } catch { unreadable = true; }
    if (manifest.optiscaler?.version) usedOpti.add(manifest.optiscaler.version);
    if (manifest.graphicsRoute?.buildId) usedBuilds.add(manifest.graphicsRoute.buildId);
    const deployed = [...(manifest.added || []), ...(manifest.replaced || []).map(f => f.rel)];
    if (deployed.some(rel => /(?:^|[\\/])dgVoodoo\.(conf|exe)$|dgVoodooCpl\.exe$/i.test(rel))) usedLegacy.add('dgVoodoo2');
    if (deployed.some(rel => /(?:^|[\\/])lumenite[_-]/i.test(rel))) usedLegacy.add('LumeniteFX');
  }
  for (const v of versions) {
    const ids = [v.id,...v.packageIds];
    if (unreadable || ids.some(id => refs.uncertain.has(id))) v.reason = unverified;
    else if (ids.some(id => refs.referenced.has(id)) || identityFiles.get(v.id).some(f => hashes.has(f.sha256)) ||
        usedBuilds.has(v.pack?.id) || (v.component === 'optiscaler' && (usedOpti.has(v.version) || usedOpti.has(v.optiVersion))) ||
        usedLegacy.has(v.component)) v.reason = inUse;
  }
  return versions;
}

async function manageVersions(library, runtime, options, ids) {
  const rows = await versionInventory(library, runtime, options);
  if (ids === undefined) return {ok:true, versions:rows.map(({id,name,component,version,reason,source}) =>
    ({id,name:name || component,version,reason:reason || '',source}))};
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string')) throw fail('请选择要删除的版本');
  const chosen = new Set(ids);
  const selected = rows.filter(v => chosen.has(v.id));
  if (selected.length !== chosen.size) throw fail('版本列表已变化，请重新选择');
  const blocked = selected.find(v => v.reason);
  if (blocked) throw fail([blocked.name, blocked.version, blocked.reason].join(' · '));

  const remaining = rows.filter(v => !chosen.has(v.id));
  const retainedPackages = new Set(remaining.flatMap(v => v.packageIds));
  const packageIds = new Set(selected.flatMap(v => v.packageIds).filter(id => !retainedPackages.has(id)));
  const sources = [...packageIds].map(id => library.directory(library.package(id)));
  const shared = new Set([...runtime.packs.values()].filter(p => p.bundled).flatMap(p => p.files.map(f => f.path)));
  for (const row of remaining) if (row.pack && (row.downloaded || row.stored)) for (const f of row.pack.files) shared.add(f.path);
  for (const row of selected) {
    if (row.pack) {
      const exclusive = row.pack.files.filter(f => !shared.has(f.path));
      if ((row.downloaded && !exclusive.length) || row.archives.some(id => retainedPackages.has(id)))
        throw fail('该版本与其他版本共用缓存，请一起选择');
      if (!remaining.some(v => v.pack?.contentId === row.pack.contentId))
        sources.push(runtime.directory(row.pack));
      for (const f of exclusive) sources.push(safe(runtime.payloadDir,f.path));
    }
    for (const file of row.legacyFiles || []) sources.push(safe(library.userData,'components/' + file));
  }
  const warning = await library.removeCacheFiles(sources, packageIds);
  return {ok:true, removedVersions:selected.length, warning};
}
async function cacheProtections(library,runtime,context) {
  const reasons = new Map();
  for (const v of await versionInventory(library,runtime,context)) {
    if (!v.reason) continue;
    for (const id of [v.id,...v.packageIds]) reasons.set(id,v.reason);
    if (v.legacyId) reasons.set(v.legacyId,v.reason);
  }
  return reasons;
}
module.exports = {manageVersions,cacheProtections};
