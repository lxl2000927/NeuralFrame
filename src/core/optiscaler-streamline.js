'use strict';

// Older localized archives omit their six private runtime DLLs. Resolve these
// from the same pinned inputs as native-runtime updates, or from verified
// embedded copies in built-in ShyVortex builds cached under the same root,
// without consulting the distributor's application source or mixing unverified
// versions.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {safePath} = require('./file-journal');
const {pathKey} = require('./path-key');
const publishFile = require('./publish-file');
const {cached,downloadRuntimeFile} = require('./runtime-components');
const {packs} = require('./runtime-catalog.json');
const shyvortex = require('./optiscaler-shyvortex.json');
const {optiBuildIdFor} = require('../shared/optiscaler-builds');
const fg = packs.find(p=>p.id==='sm86-native-fg');
const sl = packs.find(p=>p.id==='sm86-native-streamline');
const notice = path.resolve(__dirname,'../../assets/licenses/Streamline-FG-NOTICES.txt');
const names = ['nvngx_dlssg.dll','sl.interposer.dll','sl.common.dll','sl.dlss_g.dll','sl.reflex.dll','sl.pcl.dll'];
const privateDlls = new Set(names);
const openReadFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
const copyChunkBytes = 256 * 1024;

function payloadError(message, cause) {
  return Object.assign(new Error(message), {code:'errOptiPayload', ...(cause ? {cause} : {})});
}

function isValidEntry(entry) {
  return !!entry && typeof entry.path === 'string' &&
    Number.isSafeInteger(entry.size) && entry.size > 0 &&
    typeof entry.sha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.sha256);
}

function sameIdentity(a, b) {
  return a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs;
}

function shyvortexCandidates(item) {
  if (!isValidEntry(item)) return [];
  const baseName = path.posix.basename(item.path);
  if (!privateDlls.has(baseName) || item.path !== 'OptiScaler/streamline/' + baseName) return [];
  if (!Array.isArray(shyvortex?.common) || !Array.isArray(shyvortex?.releases)) return [];
  const results = [];
  for (const release of shyvortex.releases) {
    // A matching file manifest alone never enrolls a new donor build. Resolve
    // the exact author identity, including legacy IDs, through the shared list.
    const id = optiBuildIdFor('shyvortex-presr', release?.version);
    if (!id || !Array.isArray(release.files)) continue;
    const matches = [...shyvortex.common, ...release.files].filter(
      entry => entry && typeof entry.path === 'string' && entry.path === item.path
    );
    if (matches.length !== 1) continue;
    const entry = matches[0];
    if (!isValidEntry(entry)) continue;
    if (entry.to !== undefined && entry.to !== entry.path) continue;
    if (entry.size !== item.size || entry.sha256 !== item.sha256) continue;
    const dirRel = path.join('components', 'OptiScaler-' + id);
    results.push({dirRel, rel:path.join(dirRel, ...item.path.split('/'))});
  }
  return results;
}

async function digestFile(file, expectedSize) {
  const handle = await fs.promises.open(file, openReadFlags);
  try {
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(copyChunkBytes, Math.max(1, expectedSize)));
    let total = 0;
    while (true) {
      const {bytesRead} = await handle.read(buffer, 0, buffer.length, total);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > expectedSize) return null;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return total === expectedSize ? hash.digest('hex') : null;
  } finally {
    await handle.close().catch(() => {});
  }
}

async function inspectTarget(file, expected) {
  let stat;
  try {
    stat = await fs.promises.lstat(file, {bigint:true});
  } catch (error) {
    if (error.code === 'ENOENT') return 'missing';
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return 'unsafe';
  if (stat.size !== BigInt(expected.size)) return 'invalid';
  let actual = null;
  try { actual = await digestFile(file, expected.size); } catch { return 'invalid'; }
  if (actual !== expected.sha256) return 'invalid';
  return stat.nlink > 1n ? 'linked' : 'independent';
}

async function copyStreamVerified(source, dest, expected, signal, {skipMissing = false, skipCorrupt = false, base} = {}) {
  signal?.throwIfAborted();
  let lstatBefore;
  try {
    lstatBefore = await fs.promises.lstat(source, {bigint:true});
  } catch (error) {
    if (skipMissing && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false;
    throw payloadError('复用源不可访问或已被删除。', error);
  }
  if (!lstatBefore.isFile() || lstatBefore.isSymbolicLink()) {
    if (skipMissing) return false;
    throw payloadError('复用源不是普通文件。');
  }
  if (lstatBefore.size !== BigInt(expected.size)) {
    if (skipCorrupt) return false;
    throw payloadError('复用源大小与清单不一致。');
  }
  if (base) safePath(base, path.relative(base, dest));
  let destStat = null;
  try {
    destStat = await fs.promises.lstat(dest);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (destStat && (!destStat.isFile() || destStat.isSymbolicLink())) {
    throw payloadError('目标路径不是可写入的普通文件。');
  }
  let inHandle = null;
  try {
    inHandle = await fs.promises.open(source, openReadFlags);
  } catch (error) {
    if (skipMissing && (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'ELOOP')) return false;
    throw payloadError('复用源在复制前不可访问或已被删除。', error);
  }
  let outHandle = null;
  let temp = null;
  let published = false;
  try {
    let fdStatBefore;
    try {
      fdStatBefore = await inHandle.stat({bigint:true});
    } catch (error) {
      throw payloadError('复用源在复制期间变化或被删除。', error);
    }
    if (!fdStatBefore.isFile() || !sameIdentity(lstatBefore, fdStatBefore)) {
      throw payloadError('复用源在复制前发生变化。');
    }
    temp = path.join(path.dirname(dest), '.' + path.basename(dest) + '.' + crypto.randomUUID() + '.tmp');
    outHandle = await fs.promises.open(temp, 'wx');
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(copyChunkBytes, Math.max(1, expected.size)));
    let total = 0;
    while (true) {
      signal?.throwIfAborted();
      let bytesRead;
      try {
        ({bytesRead} = await inHandle.read(buffer, 0, buffer.length, total));
      } catch (error) {
        throw payloadError('复用源在复制期间读取失败。', error);
      }
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > expected.size) throw payloadError('复用源在复制期间发生变化。');
      const slice = buffer.subarray(0, bytesRead);
      hash.update(slice);
      let written = 0;
      while (written < slice.length) {
        const {bytesWritten} = await outHandle.write(slice, written, slice.length - written);
        if (!bytesWritten || bytesWritten <= 0) throw payloadError('写入目标副本失败。');
        written += bytesWritten;
      }
    }
    let fdStatAfter, lstatAfter;
    try {
      fdStatAfter = await inHandle.stat({bigint:true});
      lstatAfter = await fs.promises.lstat(source, {bigint:true});
    } catch (error) {
      throw payloadError('复用源在复制期间变化或被删除。', error);
    }
    const sourceUnchanged = fdStatAfter.isFile() &&
      lstatAfter.isFile() &&
      !lstatAfter.isSymbolicLink() &&
      sameIdentity(fdStatBefore, fdStatAfter) &&
      sameIdentity(fdStatBefore, lstatAfter);
    if (!sourceUnchanged) throw payloadError('复用源在复制期间变化或被删除。');
    if (total !== expected.size || hash.digest('hex') !== expected.sha256) {
      if (skipCorrupt) return false;
      throw payloadError('复用源内容校验失败。');
    }
    await inHandle.close(); inHandle = null;
    await outHandle.close(); outHandle = null;
    signal?.throwIfAborted();
    if (base) safePath(base, path.relative(base, dest));
    await publishFile(temp, dest);
    published = true;
    return true;
  } finally {
    if (inHandle) await inHandle.close().catch(() => {});
    if (outHandle) await outHandle.close().catch(() => {});
    if (temp && !published) await fs.promises.rm(temp, {force:true}).catch(() => {});
  }
}

async function copyFromShyVortex(cacheRoot, resolvedBase, item, dest, signal) {
  const resolvedCache = path.resolve(cacheRoot);
  for (const candidate of shyvortexCandidates(item)) {
    signal?.throwIfAborted();
    let sourceDir, sourceFile;
    try {
      sourceDir = safePath(resolvedCache, candidate.dirRel);
      sourceFile = safePath(resolvedCache, candidate.rel);
    } catch (error) {
      if (error.code === 'errUnsafeTarget') continue;
      throw error;
    }
    if (pathKey(sourceDir) === pathKey(resolvedBase)) continue;
    const copied = await copyStreamVerified(sourceFile, dest, item, signal, {
      skipMissing:true,
      skipCorrupt:true,
      base:resolvedBase,
    });
    if (copied) return true;
  }
  return false;
}

function resolveFiles(companion) {
  if (companion?.files?.length!==names.length+1) return null;
  const plan=[];
  for (const name of names) {
    const pack=name.startsWith('sl.') ? sl : fg;
    const item=companion.files.find(f=>f.path==='OptiScaler/streamline/'+name);
    const source=pack.files.find(f=>path.basename(f.path)===name);
    if (!source || !item || source.sha256!==item.sha256 || source.size!==item.size) return null;
    plan.push({source,item,pack});
  }
  const license=companion.files.find(f=>f.path==='OptiScaler/streamline/RTXFG-Streamline-LICENSE.txt');
  if (!license || !Number.isSafeInteger(license.size) || license.size<=0 || !cached(notice,license.sha256)) return null;
  try {
    const stat = fs.lstatSync(notice);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== license.size) return null;
  } catch { return null; }
  return {plan,license};
}

async function prepare(cacheRoot,base,companion,signal,options) {
  const resolved=resolveFiles(companion);
  if (!resolved) throw payloadError('私有运行库版本或许可文件与清单不一致。');
  signal?.throwIfAborted();
  const resolvedCache=path.resolve(cacheRoot);
  const resolvedBase=path.resolve(base);
  const baseRel=path.relative(resolvedCache,resolvedBase);
  if (baseRel && baseRel!=='..' && !baseRel.startsWith('..'+path.sep) && !path.isAbsolute(baseRel)) {
    safePath(resolvedCache,baseRel);
  }
  const {unpack}=require('./component-archive');
  const legacy=safePath(resolvedBase,'private-streamline.zip');
  const out=safePath(resolvedBase,'OptiScaler/streamline');
  await fs.promises.mkdir(out,{recursive:true});
  if (cached(legacy,companion.sha256)) {
    await unpack(legacy,out,signal);
    return;
  }
  const {RuntimePayload}=require('./runtime-payload');
  const runtime=new RuntimePayload(resolvedCache);
  const index=await runtime.localCandidates();
  let extracted;
  try {
    for (const {item,source,pack} of resolved.plan) {
      signal?.throwIfAborted();
      const dest=safePath(resolvedBase,item.path);
      const state=await inspectTarget(dest,item);
      if (state==='unsafe') throw payloadError('目标路径不是普通文件。');
      if (state==='independent') continue;
      if (state==='linked') {
        await copyStreamVerified(dest,dest,item,signal,{base:resolvedBase});
        continue;
      }
      let local=await runtime.localFile(source,index);
      if (local) {
        await copyStreamVerified(local,dest,item,signal,{base:resolvedBase});
        continue;
      }
      if (await copyFromShyVortex(resolvedCache,resolvedBase,item,dest,signal)) continue;
      if (pack===fg) {
        await downloadRuntimeFile({...source,url:fg.direct[source.path]},dest,resolvedCache,signal,options);
        continue;
      }
      if (!extracted) {
        const archive=safePath(resolvedBase,sl.archive);
        if (!cached(archive,sl.sha256)) await downloadRuntimeFile(sl,archive,resolvedCache,signal,options);
        extracted=await fs.promises.mkdtemp(safePath(resolvedBase,'sl-extract-'));
        await unpack(archive,extracted,signal);
      }
      local=safePath(extracted,source.archivePath);
      await copyStreamVerified(local,dest,item,signal,{base:resolvedBase});
    }
    signal?.throwIfAborted();
    const licenseDest=safePath(resolvedBase,resolved.license.path);
    const licenseState=await inspectTarget(licenseDest,resolved.license);
    if (licenseState==='unsafe') throw payloadError('许可文件路径不是普通文件。');
    if (licenseState==='linked') {
      await copyStreamVerified(licenseDest,licenseDest,resolved.license,signal,{base:resolvedBase});
    } else if (licenseState!=='independent') {
      await copyStreamVerified(notice,licenseDest,resolved.license,signal,{base:resolvedBase});
    }
    // The verification worker checks every file before saving the cache proof.
  } finally {
    if (extracted) await fs.promises.rm(extracted,{recursive:true,force:true});
  }
}
module.exports={resolveFiles,prepare};
