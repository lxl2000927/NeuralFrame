'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const preview = require('./preview-fs');
const journal = require('./file-journal');
const { pathKey } = require('./path-key');
const { writeFailure, denied } = require('./deployment-result');

const probes = new AsyncLocalStorage();
const protectedLocation = dir => /(?:^|[\\/])(?:WindowsApps|Program Files(?: \(x86\))?)(?:[\\/]|$)/i.test(dir);
function targetHints(dir) {
  if (process.platform !== 'win32' || !protectedLocation(dir)) return [];
  return [{id:'protectedDirectory', feature:'游戏目录', level:'info', reason:'目录可能受系统保护，确认后将检查实际写入权限。'}];
}

function probe(dir) {
  const file = path.join(dir, '.dlss5_write_test_' + crypto.randomUUID());
  // Exclusive creation is also the ownership check for cleanup.
  const fd = fs.openSync(file, 'wx');
  try {
    if (fs.writeSync(fd, 'x') !== 1) throw new Error('无法完成写入检查。');
  }
  finally {
    try { fs.closeSync(fd); }
    finally {
      for (let attempt = 0; ; attempt++) {
        try { fs.unlinkSync(file); break; }
        catch (cause) {
          if (cause.code === 'ENOENT') break;
          if (!attempt && denied.has(cause.code)) continue;
          // Surface the owned probe's name if a directory allows creation
          // but forbids deletion. Do not expose profile paths over IPC.
          throw Object.assign(new Error('无法清理写入检查文件。', {cause}), {probeFile:file});
        }
      }
    }
  }
}

function probeFailure(gameDir, rel, cause) {
  if (!cause.probeFile) return writeFailure(rel, cause);
  const file = within(gameDir, cause.probeFile)
    ? path.relative(gameDir, cause.probeFile) : path.basename(cause.probeFile);
  const failure = writeFailure(file, cause);
  failure.message = '无法清理写入检查文件，已停止应用。请检查删除权限或文件占用。';
  return failure;
}

function canWrite(dir) {
  if (preview.active()) return true;
  const checked = probes.getStore();
  const key = pathKey(dir);
  if (checked?.dirs.has(key)) return true;
  try {
    probe(dir);
    checked?.dirs.add(key);
    return true;
  } catch (cause) {
    if (!checked) return false;
    throw probeFailure(checked.gameDir, path.relative(checked.gameDir, dir) || '.', cause);
  }
}

// Use the simulated writes, including internal backups, never inventory-only
// rows or paths supplied separately by the renderer.
function collectTargets(dir, state, profile) {
  const dirs = new Map();
  for (const [key, file] of state.touched) {
    if (state.entries.get(key)?.directory) continue;
    const parent = path.dirname(file);
    const local = within(dir, parent);
    if (!local && !within(profile, parent)) continue;
    const root = local ? dir : profile;
    dirs.set(pathKey(parent), {root, parent, rel:local ? path.relative(dir, parent) || '.' : '共享组件'});
  }
  return [...dirs.values()];
}

function within(root, file) {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function existingParent(root, parent) {
  // safePath checks all existing junctions up to and including the root.
  journal.safePath(root, path.relative(root, path.join(parent, '.probe')));
  for (;;) {
    const stat = fs.lstatSync(parent, {throwIfNoEntry:false});
    if (stat?.isDirectory()) return parent;
    if (stat || pathKey(root) === pathKey(parent)) throw Object.assign(new Error('无效的目标目录'), {code:'errUnsafeTarget'});
    parent = path.dirname(parent);
  }
}

function withWriteChecks(gameDir, targets, replacements, work) {
  const dirs = new Set();
  function check() {
    for (const {root, parent, rel} of targets) {
      let checkedRel = rel;
      try {
        const dir = existingParent(root, parent);
        if (dirs.has(pathKey(dir))) continue;
        // New subdirectories do not exist yet. If their nearest existing
        // parent denies creation, report the folder actually checked.
        if (root === gameDir) checkedRel = path.relative(gameDir, dir) || '.';
        probe(dir);
        dirs.add(pathKey(dir));
      } catch (cause) {
        if (cause.code === 'errUnsafeTarget') throw cause;
        throw probeFailure(gameDir, checkedRel, cause);
      }
    }
    // A creatable directory can still contain a locked binary. Opening an
    // existing file without truncation leaves its contents intact. Read-only
    // and multiply linked destinations have a separate replacement policy.
    for (const row of replacements) {
      try {
        const file = journal.safePath(gameDir, row.rel);
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.nlink > 1 || !(stat.mode & 0o200)) continue;
        fs.closeSync(fs.openSync(file, 'r+'));
      } catch (cause) {
        if (denied.has(cause.code)) throw writeFailure(row.rel, cause);
        throw cause;
      }
    }
  }
  return probes.run({gameDir, dirs}, () => work(check));
}

module.exports = {canWrite, collectTargets, targetHints, withWriteChecks};
