'use strict';

// A write-ahead, file-level journal. Never snapshot or recursively delete a
// whole game. A failed/interrupted backend switch can restore the exact files
// that were present immediately before it, including user-tuned settings.
const fs = require('./preview-fs').fs;
const path = require('path');
const crypto = require('crypto');
const replaceFile = require('./replace-file');
const publishFile = require('./publish-file');
const { pathKey } = require('./path-key');
const { AsyncLocalStorage } = require('node:async_hooks');
const ownership = new AsyncLocalStorage();
const active = new Map();
const pendingPath = dir => path.join(dir, '_DLSS5_Backup', 'pending-switch.json');
function error(code, message = code) { return Object.assign(new Error(message), { code }); }
function validRestoreOriginals(list) {
  if (!Array.isArray(list) || !list.length) return false;
  return list.every(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const keys = Object.keys(item);
    return (keys.length === 3 || (keys.length === 4 && typeof item.deployedSha256 === 'string' && /^[a-f0-9]{64}$/.test(item.deployedSha256))) &&
      typeof item.rel === 'string' && !!item.rel &&
      typeof item.backup === 'string' && !!item.backup &&
      typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256);
  });
}
function validArchiveRestore(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (![2, 3].includes(keys.length)) return false;
  if (typeof value.name !== 'string' || !/^manifest\.json\.done(?:-\d+)?$/.test(value.name) ||
      typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) return false;
  return keys.length === 2 || (Object.hasOwn(value, 'originals') && validRestoreOriginals(value.originals));
}

function safePath(root, rel) {
  if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || rel.includes(':')) throw error('errUnsafeTarget');
  const dest = path.resolve(root, rel);
  const relative = path.relative(path.resolve(root), dest);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw error('errUnsafeTarget');
  // Refuse junctions/symlinks, including the selected root. A lexical prefix
  // alone does not guarantee that a write stays in the selected game folder.
  const rootKey = pathKey(root);
  let item = dest;
  while (true) {
    try {
      if (fs.lstatSync(item).isSymbolicLink()) throw error('errUnsafeTarget');
    } catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
    if (pathKey(item) === rootKey) break;
    item = path.dirname(item);
  }
  return dest;
}
async function atomicJson(file, data) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const json = JSON.stringify(data, null, 2);
  if (require('./preview-fs').active()) {
    // The copy-on-write preview needs only the final bytes.
    await fs.promises.writeFile(file, json, 'utf8');
    return;
  }
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  const handle = await fs.promises.open(temp, 'wx');
  try {
    try {
      await handle.writeFile(json, 'utf8');
      await handle.sync();
    } finally { await handle.close(); }
    await publishFile(temp, file);
  } catch (cause) {
    await fs.promises.unlink(temp).catch(() => {});
    throw cause;
  }
}
const digest = file => require('./component-deploy').digest(file);
async function captureFile(gameDir, target, {state, captured, unwritten}, expected, deferred = false) {
  const rel = path.relative(gameDir, target);
  target = safePath(gameDir, rel);
  const key = pathKey(target);
  const first = captured.get(key);
  if (first) {
    if (!deferred) unwritten.delete(key);
    // Retain the first rollback point, but record the latest intended bytes
    // before a subsequent stage can overwrite the same file.
    if (expected && first.expected !== expected) {
      first.expected = expected;
      await atomicJson(pendingPath(gameDir), state);
    }
    return;
  }
  let parent = path.dirname(target);
  const rootKey = pathKey(gameDir);
  while (pathKey(parent) !== rootKey) {
    const dir = path.relative(gameDir, parent);
    if (!fs.existsSync(parent) && !state.dirs.includes(dir) && !state.removedDirs?.includes(dir)) state.dirs.push(dir);
    parent = path.dirname(parent);
  }
  const existed = fs.existsSync(target);
  if (existed && !fs.statSync(target).isFile()) throw error('errUnsafeTarget');
  const snapshot = `${state.folder}/${state.files.length}.bin`;
  const entry = { rel, existed, snapshot, expected };
  if (existed) {
    const copy = safePath(gameDir, snapshot);
    await fs.promises.mkdir(path.dirname(copy), { recursive: true });
    await fs.promises.copyFile(target, copy, fs.constants.COPYFILE_EXCL);
    entry.sha256 = await digest(copy);
  }
  state.files.push(entry);
  if (deferred) unwritten.add(key);
  await atomicJson(pendingPath(gameDir), state);
  captured.set(key, entry);
}
function owns(gameDir) {
  const owner = ownership.getStore();
  return !!owner && active.get(pathKey(gameDir)) === owner;
}
function hasPendingRecovery(gameDir) {
  return !owns(gameDir) && (fs.existsSync(pendingPath(gameDir)) || require('./journal-recovery').hasRestoreCheckpoint(gameDir));
}
function deferExternal(gameDir, key, work, cleanup) {
  if (!owns(gameDir) || !ownership.getStore().started) return false;
  ownership.getStore().external.set(key, { work, cleanup });
  return true;
}
// A profile may publish a durable choice conditional on a game-local journal
// marker. Once the journal settles it can compact that choice to a plain value.
function afterSettlement(gameDir, work) {
  const owner = ownership.getStore();
  if (!owns(gameDir) || !owner.started) return null;
  owner.afterSettlement.push(work);
  return path.basename(owner.state.folder);
}
async function startJournal(gameDir, owner) {
  safePath(gameDir, '_DLSS5_Backup/pending-switch.json');
  const manifest = path.join(gameDir, '_DLSS5_Backup', 'manifest.json');
  if (owner.state.archiveRestore && fs.existsSync(manifest)) throw error('errBackendRecovery', '归档还原期间出现新的部署清单。');
  owner.beforeWrite?.();
  await atomicJson(pendingPath(gameDir), owner.state);
  owner.published = true;
  await captureFile(gameDir, manifest, owner);
}
async function queueCapture(gameDir, save) {
  const owner = active.get(pathKey(gameDir));
  if (!owner) return;
  if (!owns(gameDir)) throw error('errJobBusy');
  owner.started ||= startJournal(gameDir, owner);
  // Concurrent writes in this operation must allocate distinct snapshot slots.
  owner.captures = (owner.captures || owner.started).then(() => save(owner));
  await owner.captures;
}
function capture(gameDir, target, expected, {deferWrite = false} = {}) {
  return queueCapture(gameDir, owner => captureFile(gameDir, target, owner, expected, deferWrite));
}

// Only the live transaction knows that a precondition failed before our
// first write. Never trust a disk receipt to opt out of restart recovery.
async function guardedWrite(gameDir, target, write, exclusive = false) {
  const owner = ownership.getStore();
  if (!owner || !owns(gameDir)) return write();
  const key = pathKey(target);
  const firstWrite = owner.unwritten.delete(key);
  try {
    return await write();
  } catch (cause) {
    // Exclusive creation cannot have touched a file that already existed.
    // Any other I/O failure may have left partial output and needs rollback.
    if (firstWrite && exclusive && cause.code === 'EEXIST') owner.unwritten.add(key);
    throw cause;
  }
}
function validRestoreAdded(gameDir, entries) {
  if (!Array.isArray(entries) || !entries.length) return false;
  const seen = new Set();
  for (const item of entries) {
    if (!item || Object.keys(item).length !== 2 || typeof item.rel !== 'string' ||
        !(item.sha256 === null || (typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256)))) return false;
    const key = pathKey(safePath(gameDir, item.rel));
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}
async function recordRestoreOriginals(gameDir, originals, added = []) {
  if (originals.length ? !validRestoreOriginals(originals) : !added.length) throw error('errBackupInvalid');
  if (added.length && !validRestoreAdded(gameDir, added)) throw error('errBackupInvalid');
  const seen = new Set();
  const normalized = originals.map(item => {
    const key = pathKey(safePath(gameDir, item.rel));
    if (seen.has(key)) throw error('errBackupInvalid');
    seen.add(key);
    safePath(gameDir, item.backup);
    return { rel: item.rel, backup: item.backup, sha256: item.sha256,
      ...(item.deployedSha256 && { deployedSha256: item.deployedSha256 }) };
  });
  await queueCapture(gameDir, async ({ state }) => {
    if (state.archiveRestore) {
      state.archiveRestore = { name: state.archiveRestore.name, sha256: state.archiveRestore.sha256, originals: normalized };
    } else {
      if (normalized.length) state.restoreOriginals = normalized;
      if (added.length) state.restoreAdded = added;
    }
    await atomicJson(pendingPath(gameDir), state);
  });
}
async function removeEmptyDirectory(gameDir, target) {
  const rel = path.relative(gameDir, target);
  safePath(gameDir, rel);
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory() || fs.readdirSync(target).length) return false;
  await queueCapture(gameDir, async ({state}) => {
    if (state.dirs.includes(rel) || state.removedDirs?.includes(rel)) return;
    (state.removedDirs ||= []).push(rel);
    await atomicJson(pendingPath(gameDir), state);
  });
  try {
    await fs.promises.rmdir(target);
    return true;
  } catch (cause) {
    if (['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(cause.code)) return false;
    throw cause;
  }
}
async function cleanup(gameDir, state) {
  // Only our numbered snapshots and now-empty transaction folder.
  for (const item of state.files) {
    const file = safePath(gameDir, item.snapshot);
    if (fs.existsSync(file)) await fs.promises.unlink(file);
  }
  try { await fs.promises.rmdir(safePath(gameDir, state.folder)); } catch {}
}
async function recover(gameDir, options = {}) {
  return !!(await recoverForRestore(gameDir, options));
}
async function recoverForRestore(gameDir, options = {}) {
  const key = pathKey(gameDir);
  if (active.has(key)) throw error('errJobBusy');
  active.set(key, {});
  try { return await recoverPending(gameDir, options); }
  finally { active.delete(key); }
}
async function recoverPending(gameDir, options) {
  const pending = pendingPath(gameDir);
  if (!fs.existsSync(pending)) return false;
  safePath(gameDir, path.relative(gameDir, pending));
  const json = await fs.promises.readFile(pending, 'utf8');
  let state;
  try { state = JSON.parse(json); }
  catch { throw error('errBackupInvalid'); }
  if (!state || ![1, 2].includes(state.version) || !Array.isArray(state.files) || !Array.isArray(state.dirs) ||
      (state.phase !== undefined && state.phase !== 'external-commit') ||
      (!state.phase && ['cleanup','originalSha256','manifestSha256'].some(field => Object.hasOwn(state, field))) ||
      (Object.hasOwn(state, 'archiveRestore') && (state.version !== 2 || state.phase || !validArchiveRestore(state.archiveRestore))) ||
      (Object.hasOwn(state, 'restoreOriginals') && (state.version !== 2 || state.phase || state.archiveRestore || !validRestoreOriginals(state.restoreOriginals))) ||
      (Object.hasOwn(state, 'restoreAdded') && (state.version !== 2 || state.phase || state.archiveRestore || !validRestoreAdded(gameDir, state.restoreAdded))) ||
      !/^_DLSS5_Backup\/\.transactions\/[a-f0-9-]+$/.test(state.folder)) throw error('errBackupInvalid');
  // Validate everything before changing anything. Missing rollback bytes are
  // not permission to silently discard the journal and report success.
  const targets = new Set([pathKey(pending)]);
  const manifest = pathKey(path.join(gameDir,'_DLSS5_Backup','manifest.json'));
  let expectManifest = false;
  for (const [index, item] of state.files.entries()) {
    // Both journal versions number the snapshots in write order.
    if (!item || typeof item.existed !== 'boolean' || item.snapshot !== state.folder + '/' + index + '.bin') throw error('errBackupInvalid');
    const target = safePath(gameDir, item.rel);
    const copy = safePath(gameDir, item.snapshot);
    if (pathKey(target) === manifest) expectManifest = item.existed;
    if (state.version === 2 && ((index === 0 && pathKey(target) !== manifest) ||
        (item.expected !== undefined && (typeof item.expected !== 'string' || !/^[0-9a-f]{64}$/.test(item.expected))) ||
        (!item.existed && item.sha256 !== undefined))) throw error('errBackupInvalid');
    for (const key of [pathKey(target), pathKey(copy)]) {
      if (targets.has(key)) throw error('errBackupInvalid');
      targets.add(key);
    }
    if (fs.existsSync(target) && !fs.statSync(target).isFile())
      throw error('errBackendRecovery');
    if (item.existed && (!fs.existsSync(copy) || !fs.statSync(copy).isFile()))
      throw error('errBackendRecovery','操作前的文件快照缺失。');
    if (state.version === 2 && item.existed && (!item.sha256 || item.sha256 !== await digest(copy)))
      throw error('errBackendRecovery','文件快照与操作前记录的指纹不一致。');
    if (!item.existed && fs.existsSync(copy)) throw error('errBackendRecovery');
  }
  const removedDirs = state.removedDirs ?? [];
  if (!Array.isArray(removedDirs)) throw error('errBackupInvalid');
  for (const dir of [...state.dirs, ...removedDirs]) safePath(gameDir, dir);
  if (state.archiveRestore) {
    if (expectManifest) throw error('errBackupInvalid');
    // 归档还原从不创建活动清单，不能按“原先不存在”回滚掉后来出现的部署。
    if (fs.existsSync(safePath(gameDir, '_DLSS5_Backup/manifest.json'))) {
      throw error('errBackendRecovery', '归档恢复与当前部署清单冲突，已保留两边现场。');
    }
    const archiveFile = safePath(gameDir, path.join('_DLSS5_Backup', state.archiveRestore.name));
    if (!fs.existsSync(archiveFile) || !fs.statSync(archiveFile).isFile() || await digest(archiveFile) !== state.archiveRestore.sha256)
      throw error('errBackendRecovery', '归档备份清单缺失或与中断记录不一致。');
    require('./journal-recovery').readReceipt(gameDir, archiveFile);
  }
  // Verify every applicable original backup before preserving external edits or
  // writing a single rollback snapshot over an already-restored original.
  const verifiedOriginals = await require('./journal-recovery').verifyRestoreOriginals(gameDir, state, options);
  // A delayed verifier can observe third-party changes even in the same
  // process. Preserve them just as we do when resuming after a restart.
  const unwritten = active.get(pathKey(gameDir))?.unwritten;
  const rollbackFiles = unwritten?.size
    ? state.files.filter(item => !unwritten.has(pathKey(safePath(gameDir, item.rel))))
    : state.files;
  if (options) await require('./journal-recovery').prepare(gameDir, { ...state, files: rollbackFiles }, options);
  // Once shared registration has started, the installed manifest owns its
  // cleanup. Preserve that manifest for Restore, including after a restart.
  if (state.phase === 'external-commit') {
    await fs.promises.unlink(pending);
    await cleanup(gameDir, state).catch(() => {});
    return {expectManifest:true};
  }
  // Before rolling back over a potentially restored original, durably stage
  // verified original copies and persist a restore checkpoint so a second crash
  // or backup drift between rollback and the follow-up restore cannot lose them.
  let restoreCheckpoint = null;
  if (options?.forRestore && (verifiedOriginals?.length || state.restoreAdded)) {
    restoreCheckpoint = await require('./journal-recovery').stageRestoreCheckpoint(gameDir, state, verifiedOriginals || []);
  }
  const originalsByKey = verifiedOriginals?.length
    ? new Map(verifiedOriginals.map(entry => [pathKey(safePath(gameDir, entry.rel)), entry]))
    : null;
  for (const item of [...rollbackFiles].reverse()) {
    const target = safePath(gameDir, item.rel);
    if (state.archiveRestore && pathKey(target) === manifest) {
      if (fs.existsSync(target)) throw error('errBackendRecovery', '归档恢复期间出现新的部署清单，已保留现场。');
      continue;
    }
    const boundOriginal = originalsByKey?.get(pathKey(target));
    if (boundOriginal) await require('./journal-recovery').recheckOriginal(gameDir, boundOriginal);
    // 初次保护与此文件实际回滚可能相隔多次异步写入，不能忽略期间的外部编辑。
    if (options) await require('./journal-recovery').preserveChanges(gameDir, state, [item]);
    if (item.existed) {
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      const snapshot = safePath(gameDir, item.snapshot);
      // Windows refuses to overwrite a read-only destination. Clear only the
      // owned target; copying the snapshot restores its original attribute.
      await replaceFile.copyFile(snapshot, target, { clearReadOnly: true });
      const plan = require('./preview-fs').active();
      // Preview entries use folded absolute paths for Windows game files.
      if (plan) (plan.recoveredSources ||= new Map()).set(target.toLowerCase(), snapshot.toLowerCase());
    } else if (fs.existsSync(target)) await fs.promises.unlink(target);
  }
  for (const dir of removedDirs) await fs.promises.mkdir(safePath(gameDir, dir), { recursive: true });
  for (const dir of [...state.dirs].sort((a, b) => b.length - a.length)) {
    try { await fs.promises.rmdir(safePath(gameDir, dir)); } catch {}
  }
  if (options?.verifyRollback && state.version === 2) {
    for (const item of rollbackFiles) {
      const target = safePath(gameDir, item.rel);
      if (item.existed ? await digest(target) !== item.sha256 : fs.existsSync(target))
        throw error('errBackendRecovery', '恢复后文件与快照不符，已保留恢复记录。');
    }
  }
  await fs.promises.unlink(pending);
  await cleanup(gameDir, state).catch(() => {});
  return {
    expectManifest,
    ...(state.archiveRestore && { archiveRestore: { name: state.archiveRestore.name, sha256: state.archiveRestore.sha256 } }),
    ...(verifiedOriginals?.length && { restoreOriginals: verifiedOriginals }),
    ...(restoreCheckpoint && { restoreCheckpoint })
  };
}
// A composite operation can perform read-only preflight before its first
// transactional stage. Stages belonging to this owner share one rollback point.
async function group(gameDir, work, {beforeWrite, beforeCommit, archiveRestore, allowRestoreCheckpoint = false} = {}) {
  if (archiveRestore !== undefined && !validArchiveRestore(archiveRestore)) throw error('errBackupInvalid');
  const key = pathKey(gameDir);
  if (owns(gameDir)) {
    const owner = ownership.getStore();
    if (archiveRestore) {
      if (owner.started || (owner.state.archiveRestore &&
          (owner.state.archiveRestore.name !== archiveRestore.name || owner.state.archiveRestore.sha256 !== archiveRestore.sha256))) {
        throw error('errBackupInvalid');
      }
      owner.state.archiveRestore = { name: archiveRestore.name, sha256: archiveRestore.sha256 };
    }
    try {
      const result = await work();
      if (owner.started && result?.ok === false) owner.failure ||= result;
      return result;
    } catch (cause) {
      // There is one rollback point. A caller catching a failed nested stage
      // cannot turn its partial writes into a successful outer commit.
      if (owner.started) owner.failure ||= { cause };
      throw cause;
    }
  }
  if (active.has(key)) throw error('errJobBusy');
  if (fs.existsSync(pendingPath(gameDir))) throw error('errBackendRecovery');
  if (!allowRestoreCheckpoint && require('./journal-recovery').hasRestoreCheckpoint(gameDir)) {
    throw error('errBackendRecovery');
  }
  const state = {
    version: 2, folder: `_DLSS5_Backup/.transactions/${crypto.randomUUID()}`, files: [], dirs: [],
    ...(archiveRestore && { archiveRestore: { name: archiveRestore.name, sha256: archiveRestore.sha256 } })
  };
  const owner = { state, captured: new Map(), unwritten: new Set(), external: new Map(), afterSettlement: [], beforeWrite };
  const recovery = beforeCommit || allowRestoreCheckpoint ? {verifyRollback:true} : undefined;
  active.set(key, owner);
  try {
    let result = await ownership.run(owner, work);
    if (owner.failure && result?.ok !== false) {
      if (owner.failure.ok === false) result = owner.failure;
      else throw owner.failure.cause;
    }
    if (owner.started) {
      await (owner.captures || owner.started);
      if (result?.ok === false) {
        if (beforeWrite) require('./deployment-result').describeWriteFailure(gameDir,result,owner.failure?.cause || result,owner.published);
        owner.recovering = result;
        if (!await recoverPending(gameDir, recovery)) throw error('errBackendRecovery');
        if (result.issues?.length) result.outcome = 'rolledBack';
      }
      else {
        // All nested writers have settled. Keep the original snapshots and
        // pending journal until critical game files pass the reviewed plan.
        if (beforeCommit) await beforeCommit(owner.captured);
        if (owner.external.size) {
          Object.assign(state, await require('./journal-recovery').recordHandoff(gameDir));
          state.cleanup = [...owner.external.values()].map(step => step.cleanup).filter(Boolean);
          state.phase = 'external-commit';
          await atomicJson(pendingPath(gameDir), state);
          owner.externalStarted = true;
          for (const {work, cleanup} of owner.external.values()) {
            await work();
            if (cleanup) {
              state.cleanup = state.cleanup.filter(item => item !== cleanup);
              await atomicJson(pendingPath(gameDir), state);
            }
          }
        }
        await fs.promises.unlink(pendingPath(gameDir));
        await cleanup(gameDir, state).catch(() => {});
      }
    }
    return result;
  } catch (cause) {
    if (beforeWrite && !owner.recovering) require('./deployment-result').describeWriteFailure(gameDir,cause,cause,owner.published);
    const original = owner.recovering || cause;
    const pending = recoveryError => Object.assign(error('errBackendRecovery'), {
      cause:original, recoveryError, outcome:'recoveryPending', ...(original.issues && {issues:original.issues})
    });
    if (owner.externalStarted || owner.recovering) throw pending(cause);
    // Promise.all can reject while another stage is still publishing a snapshot.
    // Settle that queue before reading or removing the on-disk journal.
    await (owner.captures || owner.started)?.catch(() => {});
    try {
      if (owner.published) {
        const restored = await recoverPending(gameDir, recovery);
        if (!restored) throw error('errBackendRecovery');
        if (cause.issues?.length) cause.outcome = 'rolledBack';
      }
    } catch (recoveryError) { throw pending(recoveryError); }
    throw cause;
  } finally {
    try {
      if (owner.afterSettlement.length && !fs.existsSync(pendingPath(gameDir))) {
        for (const settle of owner.afterSettlement) await settle().catch(() => {});
      }
    } finally { active.delete(key); }
  }
}
async function transaction(gameDir, work, options) {
  return group(gameDir, async () => {
    const owner = ownership.getStore();
    owner.started ||= startJournal(gameDir, owner);
    await owner.started;
    return work();
  }, options);
}
module.exports = { safePath, capture, guardedWrite, recordRestoreOriginals, validRestoreAdded, removeEmptyDirectory, group, transaction, recover, recoverForRestore, hasPendingRecovery, deferExternal, afterSettlement, pendingPath, atomicJson };
