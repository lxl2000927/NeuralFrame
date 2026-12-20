'use strict';

// Restart-only checks. Never persist executable commands or accept an external
// target from the journal. Resolve each operation again from an owned receipt.
const path = require('node:path');
const crypto = require('node:crypto');
const {fs, active} = require('./preview-fs');
const {safePath, atomicJson, pendingPath, validRestoreAdded} = require('./file-journal');
const {pathKey} = require('./path-key');
const {digest} = require('./component-deploy');
const registry = require('./legacy-installscript');
const delta = require('./delta-cache');
const backup = '_DLSS5_Backup';
const manifestRel = path.join(backup, 'manifest.json');
const checkpointRel = path.join(backup, 'restore-checkpoint.json');
const relKey = rel => process.platform === 'win32' ? path.normalize(String(rel)).toLowerCase() : path.normalize(String(rel));

function incomplete(cause, message = 'errBackendRecovery') {
  return Object.assign(new Error(message, {cause}), {code:'errBackendRecovery'});
}

function readReceipt(gameDir, file) {
  let receipt;
  try { receipt = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (cause) { throw incomplete(cause); }
  if (receipt?.version !== 1 || !receipt.game?.exe || !Array.isArray(receipt.replaced) ||
      !Array.isArray(receipt.added) || !Array.isArray(receipt.addedDirs ?? [])) throw incomplete();
  safePath(gameDir, receipt.game.exe);
  for (const item of receipt.replaced) safePath(gameDir, item?.rel);
  for (const rel of [...receipt.added, ...(receipt.addedDirs || [])]) safePath(gameDir, rel);
  return receipt;
}

// Used only if both the active receipt and the normal process query are
// unavailable. A path in an old, unverified journal is insufficient evidence.
async function previousExecutable(gameDir) {
  const pending = safePath(gameDir, path.relative(gameDir, pendingPath(gameDir)));
  if (fs.existsSync(pending)) {
    const state = JSON.parse(await fs.promises.readFile(pending, 'utf8'));
    const first = state?.files?.[0];
    if (state?.version !== 2 || !first ||
        !/^_DLSS5_Backup\/\.transactions\/[a-f0-9-]+$/.test(state.folder) ||
        first.snapshot !== state.folder + '/0.bin' ||
        pathKey(safePath(gameDir, first.rel)) !== pathKey(path.join(gameDir,manifestRel))) return null;
    if (first.existed) {
      if (!first.sha256) return null;
      const file = safePath(gameDir, first.snapshot);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile() || await digest(file) !== first.sha256) return null;
      return safePath(gameDir, readReceipt(gameDir, file).game.exe);
    }
    const archive = state.archiveRestore;
    if (!archive || typeof archive.name !== 'string' || !/^manifest\.json\.done(?:-\d+)?$/.test(archive.name) ||
        typeof archive.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(archive.sha256)) return null;
    const archiveFile = safePath(gameDir, path.join(backup, archive.name));
    if (!fs.existsSync(archiveFile) || !fs.statSync(archiveFile).isFile() || await digest(archiveFile) !== archive.sha256) return null;
    return safePath(gameDir, readReceipt(gameDir, archiveFile).game.exe);
  }
  if (!hasRestoreCheckpoint(gameDir)) return null;
  let checkpoint;
  try { checkpoint = readRestoreCheckpoint(gameDir); } catch { return null; }
  if (!checkpoint) return null;
  if (checkpoint.kind === 'archive') {
    const archiveFile = safePath(gameDir, path.join(backup, checkpoint.archiveRestore.name));
    if (!fs.existsSync(archiveFile) || !fs.lstatSync(archiveFile).isFile() ||
        await digest(archiveFile) !== checkpoint.archiveRestore.sha256) return null;
    return safePath(gameDir, readReceipt(gameDir, archiveFile).game.exe);
  }
  if (checkpoint.phase === 'committed' && checkpoint.retiredArchive) {
    const retiredFile = safePath(gameDir, path.join(backup, checkpoint.retiredArchive.name));
    if (!fs.existsSync(retiredFile) || !fs.lstatSync(retiredFile).isFile() ||
        await digest(retiredFile) !== checkpoint.retiredArchive.sha256) return null;
    return safePath(gameDir, readReceipt(gameDir, retiredFile).game.exe);
  }
  const manifestFile = safePath(gameDir, manifestRel);
  const expectedManifestHash = checkpoint.phase === 'committed' && checkpoint.detachPending
    ? checkpoint.detachManifestSha256
    : checkpoint.manifestSha256;
  if (!fs.existsSync(manifestFile) || !fs.lstatSync(manifestFile).isFile() ||
      await digest(manifestFile) !== expectedManifestHash) return null;
  return safePath(gameDir, readReceipt(gameDir, manifestFile).game.exe);
}

// A committed installation restores from its permanent originals, not the
// short-lived rollback snapshots. Bind both to the same handoff.
async function handoff(gameDir, state) {
  const file = safePath(gameDir, manifestRel);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw incomplete(null, '当前部署清单缺失。');
  const manifestSha256 = await digest(file);
  if (state?.version === 2 && manifestSha256 !== state.manifestSha256)
    throw incomplete(null, '当前部署清单与中断记录不一致。');
  const current = readReceipt(gameDir, file);
  const originalSha256 = [];
  if (state?.version === 2 && (!Array.isArray(state.originalSha256) ||
      state.originalSha256.length !== current.replaced.length)) throw incomplete();
  for (const item of current.replaced) {
    const saved = require('./apply').originalPath(gameDir, current, item.rel);
    if (!fs.existsSync(saved) || !fs.statSync(saved).isFile()) throw incomplete(null, '缺少原始文件备份。');
    if (state?.version === 1) continue;
    const hash = await digest(saved);
    if ((item.originalSha256 !== undefined && item.originalSha256 !== hash) ||
        (state && hash !== state.originalSha256[originalSha256.length]))
      throw incomplete(null, '原始文件备份的指纹与中断记录不一致。');
    originalSha256.push(hash);
  }
  return {file,current,manifestSha256,originalSha256};
}
async function recordHandoff(gameDir) {
  const {manifestSha256,originalSha256} = await handoff(gameDir);
  return {manifestSha256,originalSha256};
}
async function checkHandoff(gameDir, state, options) {
  const {file,current,manifestSha256} = await handoff(gameDir, state);
  require('./optional-graphics').checkOwned(gameDir, current);
  delta.checkOwned(gameDir, current, {strict:true});
  registry.checkOwned(current.legacyRegistry, gameDir, options.userDataDir, current);
  if ('vulkanLayerTarget' in options)
    require('./vulkan-layer').checkOwnedTarget(current.vulkanLayer, options.vulkanLayerTarget);
  const entry = state.files.find(item => pathKey(path.resolve(gameDir,item.rel)) === pathKey(file));
  if (!entry) throw incomplete();
  const prior = entry.existed ? readReceipt(gameDir, safePath(gameDir, entry.snapshot)) : null;
  const retiredRegistry = prior?.legacyRegistry && !current.legacyRegistry;
  const retiredDelta = prior?.route === 'sm86-delta' && prior.graphicsRoute?.deltaCache?.owned &&
    prior.graphicsRoute.deltaCache.id !== current.graphicsRoute?.deltaCache?.id;
  // v1 lacked a task list. Only a previously recorded, independently verified
  // owner can justify an idempotent detach. Never replay registration.
  const tasks = state.version === 1
    ? [retiredRegistry && 'legacy-registry', retiredDelta && 'delta-cache'].filter(Boolean)
    : state.cleanup;
  if (!Array.isArray(tasks) || new Set(tasks).size !== tasks.length) throw incomplete();
  const work = [];
  for (const task of tasks) {
    if (task === 'legacy-registry' && retiredRegistry) {
      registry.checkOwned(prior.legacyRegistry, gameDir, options.userDataDir, prior);
      work.push(() => registry.detach(prior.legacyRegistry, gameDir, options.registryRunner, options.userDataDir, prior));
    } else if (task === 'delta-cache' && retiredDelta) {
      delta.checkOwned(gameDir, prior, {strict:true});
      work.push(() => delta.detach(gameDir, prior, {strict:true}));
    } else throw incomplete();
  }
  return {work, file, manifestSha256};
}

async function preserveChanges(gameDir, state, files = state.files) {
  const external = state.phase === 'external-commit';
  for (const item of files) {
    const target = safePath(gameDir, item.rel);
    const rel = path.relative(gameDir, target);
    if (/^_DLSS5_Backup[\\/]/i.test(rel) || !fs.existsSync(target)) continue;
    const hash = await digest(target);
    if (state.version === 2 && (hash === item.expected || (!external && hash === item.sha256))) continue;
    // The content-addressed destination also makes a second interrupted
    // recovery safe. Never replace a previous copy, including an edited one.
    const folder = path.join(backup, 'recovery-copies', path.basename(state.folder));
    for (let n = 0; ; n++) {
      if (n >= 64) throw incomplete();
      const copy = safePath(gameDir, path.join(folder, n ? hash + '-' + n : hash, rel));
      if (fs.existsSync(copy)) {
        if (fs.statSync(copy).isFile() && await digest(copy) === hash) break;
        continue;
      }
      await fs.promises.mkdir(path.dirname(copy), {recursive:true});
      await fs.promises.copyFile(target, copy, fs.constants.COPYFILE_EXCL);
      if (await digest(copy) !== hash) throw incomplete();
      break;
    }
    active()?.notices.add('有文件内容与中断记录不符或缺少校验信息。恢复前会先将当前版本另存并校验，副本保留在 _DLSS5_Backup/recovery-copies。');
  }
}

function resolveVerifiedReceipt(gameDir, state) {
  if (state.archiveRestore) {
    const archiveFile = safePath(gameDir, path.join(backup, state.archiveRestore.name));
    if (!fs.existsSync(archiveFile) || !fs.lstatSync(archiveFile).isFile()) {
      throw incomplete(null, '归档备份清单缺失或与中断记录不一致。');
    }
    return { file: archiveFile, receipt: readReceipt(gameDir, archiveFile), archived: true };
  }
  const manifestKey = pathKey(safePath(gameDir, manifestRel));
  const manifestEntry = state.files.find(item => pathKey(safePath(gameDir, item.rel)) === manifestKey);
  if (!manifestEntry || !manifestEntry.existed) return null;
  const snapshotFile = safePath(gameDir, manifestEntry.snapshot);
  if (!fs.existsSync(snapshotFile) || !fs.lstatSync(snapshotFile).isFile()) {
    throw incomplete(null, '部署清单快照缺失。');
  }
  return { file: snapshotFile, receipt: readReceipt(gameDir, snapshotFile), archived: false };
}

async function verifySingleOriginal(gameDir, receipt, matchedRow, expectedBackupRel, expectedSha256) {
  const expectedPath = require('./apply').originalPath(gameDir, receipt, matchedRow.rel);
  const verifiedBackup = safePath(gameDir, path.relative(gameDir, expectedPath));
  if (expectedBackupRel !== null) {
    const claimedBackup = safePath(gameDir, expectedBackupRel);
    if (pathKey(claimedBackup) !== pathKey(verifiedBackup)) {
      throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
    }
  }
  if (!fs.existsSync(verifiedBackup) || !fs.lstatSync(verifiedBackup).isFile()) {
    throw incomplete(null, '缺少原始文件备份或备份路径无效：' + matchedRow.rel);
  }
  const actualSha256 = await digest(verifiedBackup);
  if ((matchedRow.originalSha256 !== undefined && actualSha256 !== matchedRow.originalSha256) ||
      (expectedSha256 && actualSha256 !== expectedSha256)) {
    throw incomplete(null, '原始文件备份与中断记录不一致：' + matchedRow.rel);
  }
  return {
    rel: matchedRow.rel,
    backup: path.relative(gameDir, verifiedBackup),
    sha256: actualSha256,
  };
}

async function recheckOriginal(gameDir, entry) {
  const verifiedBackup = safePath(gameDir, entry.backup);
  if (!fs.existsSync(verifiedBackup) || !fs.lstatSync(verifiedBackup).isFile()) {
    throw incomplete(null, '原始文件备份在恢复期间消失：' + entry.rel);
  }
  if (await digest(verifiedBackup) !== entry.sha256) {
    throw incomplete(null, '原始文件备份在恢复期间发生变化：' + entry.rel);
  }
}

function checkpointPath(gameDir) {
  return path.join(gameDir, checkpointRel);
}

function hasRestoreCheckpoint(gameDir) {
  return fs.existsSync(checkpointPath(gameDir));
}

function knownInstalledHash(receipt, rel) {
  if (!receipt || typeof receipt !== 'object') return null;
  const targetKey = relKey(rel);
  const sources = [
    receipt.encore?.files,
    receipt.graphicsRoute?.files,
    receipt.optiscaler?.fixedFiles,
    receipt.performanceMonitor?.files,
    receipt.neuralSrFiles,
    receipt.mfg?.files,
    receipt.neuralRendering?.modelFiles,
  ];
  let found = null;
  for (const records of sources) {
    for (const [entryRel, record] of Object.entries(records || {})) {
      if (relKey(entryRel) === targetKey) found = record?.installed ?? record;
    }
  }
  if (process.platform === 'win32') {
    for (const [entryRel, hash] of Object.entries(receipt.neuralConsumers || {})) {
      if (relKey(entryRel) === targetKey) found = hash;
    }
  }
  for (const revision of receipt.componentHistory || []) {
    for (const file of revision.files || []) {
      if (relKey(file.rel) === targetKey) found = file.after;
    }
  }
  for (const [entryRel, hash] of Object.entries(receipt.installedFileHashes || {})) {
    if (relKey(entryRel) === targetKey) found = hash;
  }
  return typeof found === 'string' && /^[a-f0-9]{64}$/.test(found) ? found : null;
}

function assertInsideDir(rootDir, candidatePath) {
  const relative = path.relative(path.resolve(rootDir), path.resolve(candidatePath));
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
  }
}

function validArchiveRef(ref) {
  return !!ref && typeof ref === 'object' && !Array.isArray(ref) && Object.keys(ref).length === 2 &&
    typeof ref.name === 'string' && /^manifest\.json\.done(?:-\d+)?$/.test(ref.name) &&
    typeof ref.sha256 === 'string' && /^[a-f0-9]{64}$/.test(ref.sha256);
}

function validRelList(gameDir, list) {
  if (!Array.isArray(list)) return false;
  const seen = new Set();
  for (const rel of list) {
    if (typeof rel !== 'string' || !rel) return false;
    const key = pathKey(safePath(gameDir, rel));
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function readRestoreCheckpoint(gameDir) {
  const file = safePath(gameDir, checkpointRel);
  if (!fs.existsSync(file)) return null;
  if (!fs.lstatSync(file).isFile()) throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' }); }
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      data.version !== 1 ||
      typeof data.id !== 'string' || !/^restore-[a-f0-9-]+$/.test(data.id) ||
      !['live', 'archive'].includes(data.kind) ||
      (data.phase !== undefined && data.phase !== 'committed') ||
      !Array.isArray(data.originals) || (!data.originals.length && !data.restoreAdded) ||
      (Object.hasOwn(data, 'restoreAdded') && (data.kind !== 'live' || !validRestoreAdded(gameDir, data.restoreAdded)))) {
    throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
  }
  const committed = data.phase === 'committed';
  let allowedKeys;
  if (!committed) {
    allowedKeys = data.kind === 'archive'
      ? ['version', 'id', 'kind', 'archiveRestore', 'originals']
      : ['version', 'id', 'kind', 'manifestSha256', 'originals'];
  } else if (data.kind === 'archive') {
    allowedKeys = ['version', 'id', 'kind', 'phase', 'archiveRestore', 'originals', 'removed', 'shared'];
  } else if (data.detachPending === true) {
    allowedKeys = ['version', 'id', 'kind', 'phase', 'manifestSha256', 'detachPending', 'detachManifestSha256', 'originals', 'removed', 'shared'];
  } else {
    allowedKeys = ['version', 'id', 'kind', 'phase', 'manifestSha256', 'retiredArchive', 'originals', 'removed', 'shared'];
  }
  if (data.restoreAdded) allowedKeys.push('restoreAdded');
  const actualKeys = Object.keys(data);
  if (actualKeys.length !== allowedKeys.length || !allowedKeys.every(k => Object.hasOwn(data, k))) {
    throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
  }
  if (data.kind === 'archive') {
    if (!validArchiveRef(data.archiveRestore)) {
      throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
    }
  } else {
    if (typeof data.manifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(data.manifestSha256)) {
      throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
    }
    if (committed) {
      if (data.detachPending === true) {
        if (typeof data.detachManifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(data.detachManifestSha256)) {
          throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
        }
      } else if (!validArchiveRef(data.retiredArchive)) {
        throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
      }
    }
  }
  const copyRoot = safePath(gameDir, path.join(backup, 'recovery-copies', data.id));
  const seen = new Set();
  for (const entry of data.originals) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
    }
    const entryKeys = Object.keys(entry);
    const validEntryKeys = entryKeys.length >= 4 && entryKeys.length <= 5 &&
      entryKeys.every(k => ['rel', 'backup', 'sha256', 'preserved', 'deployedSha256'].includes(k));
    if (!validEntryKeys ||
        typeof entry.rel !== 'string' || !entry.rel ||
        typeof entry.backup !== 'string' || !entry.backup ||
        typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256) ||
        typeof entry.preserved !== 'string' || !entry.preserved ||
        (Object.hasOwn(entry, 'deployedSha256') && (typeof entry.deployedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.deployedSha256)))) {
      throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
    }
    const key = pathKey(safePath(gameDir, entry.rel));
    if (seen.has(key)) throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
    seen.add(key);
    safePath(gameDir, entry.backup);
    const preservedPath = safePath(gameDir, entry.preserved);
    assertInsideDir(copyRoot, preservedPath);
  }
  if (committed) {
    if (!validRelList(gameDir, data.removed) || !validRelList(gameDir, data.shared)) {
      throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
    }
    for (const rel of data.shared) {
      if (!seen.has(pathKey(safePath(gameDir, rel)))) {
        throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
      }
    }
  }
  return data;
}

async function stageRestoreCheckpoint(gameDir, state, verifiedOriginals) {
  if (!verifiedOriginals?.length && !state.restoreAdded) return null;
  let kind, archiveRestore, manifestSha256;
  if (state.archiveRestore) {
    kind = 'archive';
    archiveRestore = { name: state.archiveRestore.name, sha256: state.archiveRestore.sha256 };
  } else {
    const manifestKey = pathKey(safePath(gameDir, manifestRel));
    const manifestEntry = state.files.find(item => pathKey(safePath(gameDir, item.rel)) === manifestKey);
    if (!manifestEntry?.existed || !manifestEntry.sha256) {
      throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
    }
    kind = 'live';
    manifestSha256 = manifestEntry.sha256;
  }

  const existing = readRestoreCheckpoint(gameDir);
  if (existing) {
    if (existing.kind !== kind ||
        (kind === 'archive' && (existing.archiveRestore.name !== archiveRestore.name || existing.archiveRestore.sha256 !== archiveRestore.sha256)) ||
        (kind === 'live' && existing.manifestSha256 !== manifestSha256)) {
      throw incomplete(null, '已有未完成的还原检查点与当前中断记录不一致。');
    }
  }

  let restoreAdded = existing?.restoreAdded || state.restoreAdded;
  if (restoreAdded) {
    const {receipt} = resolveVerifiedReceipt(gameDir, state);
    const added = new Set(receipt.added.map(relKey));
    if (restoreAdded.some(item => !added.has(relKey(item.rel)))) throw incomplete();
    if (existing?.restoreAdded && state.restoreAdded && JSON.stringify(existing.restoreAdded) !== JSON.stringify(state.restoreAdded)) {
      throw incomplete(null, '已有未完成的还原检查点与当前中断记录不一致。');
    }
  }
  const id = existing ? existing.id : 'restore-' + crypto.randomUUID();
  const copyRoot = safePath(gameDir, path.join(backup, 'recovery-copies', id));
  const preRestoreShaByKey = new Map();
  for (const item of state.files || []) {
    if (item?.existed && typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256)) {
      preRestoreShaByKey.set(pathKey(safePath(gameDir, item.rel)), item.sha256);
    }
  }
  if (kind === 'live' && !restoreAdded && !existing) {
    // Older journals only captured a plugin once removal began. Reuse the
    // verified snapshot, never a file that appeared during the interruption.
    const {receipt} = resolveVerifiedReceipt(gameDir, state);
    const {binary} = require('./deployment-verification');
    const recorded = new Map();
    for (const rel of receipt.added) {
      if (!binary(rel) || knownInstalledHash(receipt, rel)) continue;
      const key = pathKey(safePath(gameDir, rel));
      const sha256 = preRestoreShaByKey.get(key);
      if (sha256) recorded.set(key, {rel, sha256});
    }
    if (recorded.size) restoreAdded = [...recorded.values()];
  }
  const mergedByKey = new Map();
  if (existing) {
    for (const entry of existing.originals) {
      mergedByKey.set(pathKey(safePath(gameDir, entry.rel)), { ...entry });
    }
  }
  for (const entry of verifiedOriginals) {
    const key = pathKey(safePath(gameDir, entry.rel));
    const prev = mergedByKey.get(key);
    // 未轮到写入的旧清单文件没有事务快照，使用首次还原前绑定的目标指纹。
    const observedDeployed = preRestoreShaByKey.get(key) || entry.deployedSha256;
    const deployedSha256 = observedDeployed && observedDeployed !== entry.sha256 ? observedDeployed : undefined;
    if (prev) {
      if (prev.sha256 !== entry.sha256 || pathKey(safePath(gameDir, prev.backup)) !== pathKey(safePath(gameDir, entry.backup))) {
        throw incomplete(null, '原始备份指纹与已有还原检查点不一致：' + entry.rel);
      }
      if (!prev.deployedSha256 && deployedSha256) prev.deployedSha256 = deployedSha256;
    } else {
      mergedByKey.set(key, {
        rel: entry.rel,
        backup: entry.backup,
        sha256: entry.sha256,
        preserved: path.join(backup, 'recovery-copies', id, entry.sha256, entry.rel),
        ...(deployedSha256 && { deployedSha256 }),
      });
    }
  }

  const createdFiles = [];
  const originals = [];
  try {
    for (const entry of mergedByKey.values()) {
      const preservedPath = safePath(gameDir, entry.preserved);
      assertInsideDir(copyRoot, preservedPath);
      if (fs.existsSync(preservedPath)) {
        if (!fs.lstatSync(preservedPath).isFile() || await digest(preservedPath) !== entry.sha256) {
          throw incomplete(null, '已留存的原始备份副本损坏：' + entry.rel);
        }
      } else {
        const sourcePath = safePath(gameDir, entry.backup);
        if (!fs.existsSync(sourcePath) || !fs.lstatSync(sourcePath).isFile() || await digest(sourcePath) !== entry.sha256) {
          throw incomplete(null, '原始文件备份在留存前已变化：' + entry.rel);
        }
        await fs.promises.mkdir(path.dirname(preservedPath), { recursive: true });
        await fs.promises.copyFile(sourcePath, preservedPath, fs.constants.COPYFILE_EXCL);
        createdFiles.push(preservedPath);
        if (await digest(preservedPath) !== entry.sha256) {
          throw incomplete(null, '原始文件安全副本校验失败：' + entry.rel);
        }
      }
      originals.push({
        rel: entry.rel,
        backup: entry.backup,
        sha256: entry.sha256,
        preserved: entry.preserved,
        ...(entry.deployedSha256 && { deployedSha256: entry.deployedSha256 }),
      });
    }

    const checkpoint = kind === 'archive'
      ? { version: 1, id, kind, archiveRestore, originals }
      : { version: 1, id, kind, manifestSha256, originals, ...(restoreAdded && {restoreAdded}) };
    await atomicJson(safePath(gameDir, checkpointRel), checkpoint);
    return checkpoint;
  } catch (cause) {
    for (const file of createdFiles) {
      await fs.promises.unlink(file).catch(() => {});
    }
    if (!existing) {
      const recoveryRoot = safePath(gameDir, path.join(backup, 'recovery-copies'));
      for (const file of createdFiles) {
        let dir = path.dirname(file);
        while (pathKey(dir) !== pathKey(recoveryRoot)) {
          try { await fs.promises.rmdir(dir); } catch { break; }
          const parent = path.dirname(dir);
          if (pathKey(parent) === pathKey(dir)) break;
          dir = parent;
        }
      }
      try { await fs.promises.rmdir(copyRoot); } catch {}
      try { await fs.promises.rmdir(recoveryRoot); } catch {}
    }
    throw cause;
  }
}

async function markRestoreCheckpointCommitted(gameDir, checkpoint, { retiredArchive = null, detachPending = false, detachManifestSha256 = null, removed = [], shared = [] } = {}) {
  if (!checkpoint) return null;
  const dedupeRels = list => {
    const seen = new Set();
    const out = [];
    for (const rel of list || []) {
      const key = pathKey(safePath(gameDir, rel));
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(rel);
    }
    return out;
  };
  const originalKeys = new Set(checkpoint.originals.map(entry => pathKey(safePath(gameDir, entry.rel))));
  const cleanRemoved = dedupeRels(removed);
  const cleanShared = dedupeRels(shared).filter(rel => originalKeys.has(pathKey(safePath(gameDir, rel))));
  let committed;
  if (checkpoint.kind === 'archive') {
    committed = {
      version: 1,
      id: checkpoint.id,
      kind: 'archive',
      phase: 'committed',
      archiveRestore: { name: checkpoint.archiveRestore.name, sha256: checkpoint.archiveRestore.sha256 },
      originals: checkpoint.originals,
      removed: cleanRemoved,
      shared: cleanShared,
    };
  } else if (detachPending) {
    committed = {
      version: 1,
      id: checkpoint.id,
      kind: 'live',
      phase: 'committed',
      manifestSha256: checkpoint.manifestSha256,
      detachPending: true,
      detachManifestSha256,
      originals: checkpoint.originals,
      removed: cleanRemoved,
      shared: cleanShared,
    };
  } else {
    committed = {
      version: 1,
      id: checkpoint.id,
      kind: 'live',
      phase: 'committed',
      manifestSha256: checkpoint.manifestSha256,
      retiredArchive: { name: retiredArchive.name, sha256: retiredArchive.sha256 },
      originals: checkpoint.originals,
      removed: cleanRemoved,
      shared: cleanShared,
    };
  }
  if (checkpoint.restoreAdded) committed.restoreAdded = checkpoint.restoreAdded;
  await atomicJson(safePath(gameDir, checkpointRel), committed);
  return committed;
}

async function verifyCommittedCheckpoint(gameDir, checkpoint) {
  const manifestFile = safePath(gameDir, manifestRel);
  if (checkpoint.kind === 'archive') {
    if (fs.existsSync(manifestFile)) {
      throw incomplete(null, '检测到与归档还原检查点冲突的活动部署清单，已保留两边现场。');
    }
    const archiveFile = safePath(gameDir, path.join(backup, checkpoint.archiveRestore.name));
    if (!fs.existsSync(archiveFile) || !fs.lstatSync(archiveFile).isFile() ||
        await digest(archiveFile) !== checkpoint.archiveRestore.sha256) {
      throw incomplete(null, '归档备份清单缺失或与已完成还原检查点不一致。');
    }
    readReceipt(gameDir, archiveFile);
  } else if (checkpoint.detachPending) {
    if (!fs.existsSync(manifestFile) || !fs.lstatSync(manifestFile).isFile() ||
        await digest(manifestFile) !== checkpoint.detachManifestSha256) {
      throw incomplete(null, '外部清理阶段的活动清单缺失或与还原检查点不一致。');
    }
    const receipt = readReceipt(gameDir, manifestFile);
    if (!['detach-vulkan', 'detach-external'].includes(receipt.restorePhase)) {
      throw incomplete(null, '活动清单未处于预期的外部清理阶段。');
    }
  } else {
    if (fs.existsSync(manifestFile)) {
      throw incomplete(null, '已完成还原检查点与当前活动部署清单冲突，已保留现场。');
    }
    const retiredFile = safePath(gameDir, path.join(backup, checkpoint.retiredArchive.name));
    if (!fs.existsSync(retiredFile) || !fs.lstatSync(retiredFile).isFile() ||
        await digest(retiredFile) !== checkpoint.retiredArchive.sha256) {
      throw incomplete(null, '退役清单缺失或与已完成还原检查点不一致。');
    }
    readReceipt(gameDir, retiredFile);
  }
  const sharedKeys = new Set(checkpoint.shared.map(rel => pathKey(safePath(gameDir, rel))));
  for (const entry of checkpoint.originals) {
    const target = safePath(gameDir, entry.rel);
    if (sharedKeys.has(pathKey(target))) continue;
    if (!fs.existsSync(target) || !fs.lstatSync(target).isFile() || await digest(target) !== entry.sha256) {
      throw incomplete(null, '已提交还原的目标文件缺失或与原件指纹不一致：' + entry.rel);
    }
  }
  for (const rel of checkpoint.removed) {
    const target = safePath(gameDir, rel);
    if (fs.existsSync(target)) {
      throw incomplete(null, '已提交还原应移除的文件仍然存在：' + rel);
    }
  }
  return checkpoint;
}

async function verifyRestoreCheckpoint(gameDir) {
  const checkpoint = readRestoreCheckpoint(gameDir);
  if (!checkpoint) return null;
  if (checkpoint.phase === 'committed') {
    return verifyCommittedCheckpoint(gameDir, checkpoint);
  }
  let receipt;
  const manifestFile = safePath(gameDir, manifestRel);
  if (checkpoint.kind === 'archive') {
    if (fs.existsSync(manifestFile)) {
      throw incomplete(null, '检测到与归档还原检查点冲突的活动部署清单，已保留两边现场。');
    }
    const archiveFile = safePath(gameDir, path.join(backup, checkpoint.archiveRestore.name));
    if (!fs.existsSync(archiveFile) || !fs.lstatSync(archiveFile).isFile() ||
        await digest(archiveFile) !== checkpoint.archiveRestore.sha256) {
      throw incomplete(null, '归档备份清单缺失或与还原检查点不一致。');
    }
    receipt = readReceipt(gameDir, archiveFile);
  } else {
    if (!fs.existsSync(manifestFile) || !fs.lstatSync(manifestFile).isFile() ||
        await digest(manifestFile) !== checkpoint.manifestSha256) {
      throw incomplete(null, '部署清单缺失或与还原检查点不一致。');
    }
    receipt = readReceipt(gameDir, manifestFile);
  }
  if (checkpoint.restoreAdded) {
    const added = new Set(receipt.added.map(relKey));
    if (checkpoint.restoreAdded.some(item => !added.has(relKey(item.rel)))) throw incomplete();
  }
  const replacedByKey = new Map(
    receipt.replaced.map(row => [pathKey(safePath(gameDir, row.rel)), row])
  );
  for (const entry of checkpoint.originals) {
    const matched = replacedByKey.get(pathKey(safePath(gameDir, entry.rel)));
    if (!matched) {
      throw incomplete(null, '还原检查点中的原始备份不属于当前清单：' + entry.rel);
    }
    await verifySingleOriginal(gameDir, receipt, matched, entry.backup, entry.sha256);
  }
  return checkpoint;
}

async function clearRestoreCheckpoint(gameDir, checkpoint) {
  const activeCheckpoint = checkpoint || readRestoreCheckpoint(gameDir);
  if (!activeCheckpoint) return;
  const file = safePath(gameDir, checkpointRel);
  if (fs.existsSync(file)) await fs.promises.unlink(file);
  const recoveryRoot = safePath(gameDir, path.join(backup, 'recovery-copies'));
  const copyRoot = safePath(gameDir, path.join(backup, 'recovery-copies', activeCheckpoint.id));
  assertInsideDir(recoveryRoot, copyRoot);
  const dirs = new Set();
  for (const entry of activeCheckpoint.originals) {
    const preservedPath = safePath(gameDir, entry.preserved);
    assertInsideDir(copyRoot, preservedPath);
    if (fs.existsSync(preservedPath)) {
      await fs.promises.unlink(preservedPath).catch(() => {});
    }
    let dir = path.dirname(preservedPath);
    while (pathKey(dir) !== pathKey(recoveryRoot)) {
      dirs.add(dir);
      const parent = path.dirname(dir);
      if (pathKey(parent) === pathKey(dir)) break;
      dir = parent;
    }
  }
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
    try { await fs.promises.rmdir(dir); } catch {}
  }
  try { await fs.promises.rmdir(copyRoot); } catch {}
  try { await fs.promises.rmdir(recoveryRoot); } catch {}
}

async function verifyRestoreOriginals(gameDir, state, options) {
  if (state.version !== 2 || state.phase) return null;
  const bound = state.archiveRestore?.originals || state.restoreOriginals || null;
  if (!bound && !state.archiveRestore) {
    // Compatibility for pre-binding live journals: never treat generic
    // item.expected as an original backup hash (installs and backend switches
    // store newly deployed hashes there, and always write installedFileHashes
    // into live manifest.json BEFORE overwriting the target file). When a
    // replaced target already holds item.expected without live manifest.json
    // proving it is a newly deployed file, treat it as a potential last good
    // original and require the owned backup to exist and match item.expected.
    if (!options?.forRestore) return null;
    const resolved = resolveVerifiedReceipt(gameDir, state);
    if (!resolved) return null;
    const replacedByKey = new Map(
      resolved.receipt.replaced.map(row => [pathKey(safePath(gameDir, row.rel)), row])
    );
    const liveManifestFile = safePath(gameDir, manifestRel);
    const manifestKey = pathKey(liveManifestFile);
    const manifestEntry = state.files.find(item => pathKey(safePath(gameDir, item.rel)) === manifestKey);
    let liveReceipt = null;
    let liveManifestDigest = null;
    if (fs.existsSync(liveManifestFile) && fs.lstatSync(liveManifestFile).isFile()) {
      try {
        liveManifestDigest = await digest(liveManifestFile);
        liveReceipt = readReceipt(gameDir, liveManifestFile);
      } catch {
        liveManifestDigest = null;
        liveReceipt = null;
      }
    }
    const liveManifestChanged = !!liveManifestDigest && !!manifestEntry?.sha256 &&
      liveManifestDigest !== manifestEntry.sha256;
    const legacyVerified = [];
    const legacyVerifiedKeys = new Set();
    for (const item of state.files) {
      if (!item.expected) continue;
      const target = safePath(gameDir, item.rel);
      const key = pathKey(target);
      const matched = replacedByKey.get(key);
      if (!matched) continue;
      if (!fs.existsSync(target) || await digest(target) !== item.expected) continue;
      // Normal reinstalls and backend switches call copyTracked/writeTracked,
      // which always rewrite live manifest.json (updating date and
      // installedFileHashes[rel] = expected) BEFORE writing target. Only skip
      // original-backup verification when live manifest.json actually changed
      // during this transaction AND records item.expected as installed.
      const liveInstalled = liveReceipt ? knownInstalledHash(liveReceipt, matched.rel) : null;
      if (liveManifestChanged && liveInstalled === item.expected) continue;
      const checked = await verifySingleOriginal(gameDir, resolved.receipt, matched, null, item.expected);
      legacyVerified.push(checked);
      legacyVerifiedKeys.add(key);
    }
    if (legacyVerified.length) {
      // Once at least one replaced target is identified as an interrupted
      // pre-binding live restore, also validate and stage any remaining
      // replaced originals in the same receipt before rolling back the first.
      for (const [key, row] of replacedByKey) {
        if (legacyVerifiedKeys.has(key)) continue;
        const checked = await verifySingleOriginal(gameDir, resolved.receipt, row, null, null);
        legacyVerified.push(checked);
        legacyVerifiedKeys.add(key);
      }
      return legacyVerified;
    }
    return null;
  }

  const resolved = resolveVerifiedReceipt(gameDir, state);
  if (!resolved) throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
  const replacedByKey = new Map(
    resolved.receipt.replaced.map(row => [pathKey(safePath(gameDir, row.rel)), row])
  );
  const verified = [];
  const verifiedByKey = new Map();

  if (bound) {
    const seen = new Set();
    for (const entry of bound) {
      const key = pathKey(safePath(gameDir, entry.rel));
      if (seen.has(key)) throw Object.assign(new Error('errBackupInvalid'), { code: 'errBackupInvalid' });
      seen.add(key);
      const matched = replacedByKey.get(key);
      if (!matched) {
        throw incomplete(null, '待恢复记录中的原始备份不属于当前清单：' + entry.rel);
      }
      const checked = await verifySingleOriginal(gameDir, resolved.receipt, matched, entry.backup, entry.sha256);
      if (entry.deployedSha256) checked.deployedSha256 = entry.deployedSha256;
      verified.push(checked);
      verifiedByKey.set(key, checked);
    }
  }

  for (const item of state.files) {
    const key = pathKey(safePath(gameDir, item.rel));
    const matched = replacedByKey.get(key);
    if (!matched) continue;
    const existing = verifiedByKey.get(key);
    if (existing) {
      if (item.expected && item.expected !== existing.sha256) {
        throw incomplete(null, '待恢复记录中的目标指纹与原始备份不一致：' + matched.rel);
      }
      continue;
    }
    if (bound) {
      throw incomplete(null, '待恢复记录缺少已写入文件的原始备份校验：' + matched.rel);
    }
    // Pre-binding archived restore journal: item.expected is recorded only for
    // direct-copy original restores (shared-config merges leave it undefined).
    const checked = await verifySingleOriginal(gameDir, resolved.receipt, matched, null, item.expected || null);
    verified.push(checked);
    verifiedByKey.set(key, checked);
  }

  return verified;
}

async function prepare(gameDir, state, options) {
  const commit = state.phase === 'external-commit' ? await checkHandoff(gameDir, state, options) : null;
  await preserveChanges(gameDir, state);
  if (!commit) return;
  for (const detach of commit.work) {
    await detach();
    if (state.version === 2) {
      state.cleanup.shift();
      await atomicJson(pendingPath(gameDir), state);
    }
  }
  if (!fs.existsSync(commit.file) || await digest(commit.file) !== commit.manifestSha256) throw incomplete();
}
module.exports = {
  recordHandoff, prepare, preserveChanges, previousExecutable, readReceipt, knownInstalledHash,
  verifyRestoreOriginals, recheckOriginal,
  checkpointPath, hasRestoreCheckpoint, readRestoreCheckpoint,
  stageRestoreCheckpoint, markRestoreCheckpointCommitted, verifyRestoreCheckpoint, clearRestoreCheckpoint,
};
