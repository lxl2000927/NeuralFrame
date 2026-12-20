'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const {fs} = require('./preview-fs');
const apply = require('./apply');
const journal = require('./file-journal');
const replace = require('./replace-file');
const pe = require('./pe');
const {resolveSource,digest} = require('./component-deploy');

const hash = file => fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
const readHash = file => fs.existsSync(file) ? digest(file) : null;
const sameRel = (a, b) => path.relative(a, b) === '';
function fileLayer(label, beforeFolder) {
  const changed = rel => new Error(label + '文件已被其他工具更改，请先核对：' + rel);
  function recordFor(files, rel) {
    const record = files[rel];
    if (record && (!/^[a-f0-9]{64}$/.test(record.installed) ||
        (record.original !== null && !/^[a-f0-9]{64}$/.test(record.original)))) throw changed(rel);
    return record;
  }

  // Keep the immediately preceding owner separate from the full-install original.
  function snapshot(dir, manifest, rel, layered) {
    return apply.originalPath(dir, manifest, layered ? path.join(beforeFolder, rel) : rel);
  }

  function canLowerProvider(dir, manifest, files, rel, version) {
    const record = recordFor(files, rel);
    if (!record || !version || record.installed === record.original ||
        hash(journal.safePath(dir, rel)) !== record.installed) return false;
    if (record.original === null) return true;
    const backup = snapshot(dir, manifest, rel, record.priorAdded || !!record.priorReplacement);
    const originalVersion = pe.getFileVersion(backup);
    return !!originalVersion && hash(backup) === record.original && apply.compareVersions(originalVersion, version) <= 0;
  }

  function assertOwnedFiles(dir, manifest, files) {
    for (const rel of Object.keys(files)) {
      const target = journal.safePath(dir, rel);
      const record = recordFor(files, rel);
      if (!record) throw changed(rel);
      const current = hash(target);
      if (current && current !== record.installed && current !== record.original &&
          !(record.priorReplacement && current === hash(snapshot(dir, manifest, rel, false)))) throw changed(rel);
      // A full restore uses the installation's first backup. The separate
      // layer snapshot belongs to the feature that installed this version.
      if (record.original && !record.priorAdded && !record.priorReplacement &&
          hash(snapshot(dir, manifest, rel, false)) !== record.original)
        throw Error(label + '原件备份缺失或已变化：' + rel);
    }
  }

  async function install(dir, manifest, files, src, dest, meta) {
    const rel = path.relative(dir, dest);
    journal.safePath(dir, rel);
    const source = resolveSource(dir, src, dest);
    const [current,next] = await Promise.all([readHash(dest),readHash(source)]);
    const existing = recordFor(files, rel);
    if (existing && existing.installed !== current) throw changed(rel);
    if (current === next && next) return;
    const priorAdded = manifest.added.some(item => sameRel(item, rel));
    const priorReplacement = manifest.replaced.find(item => sameRel(item.rel, rel));
    const record = existing || {original:current, priorAdded, priorReplacement:priorReplacement && {...priorReplacement}};
    if (!existing && current) {
      const layered = priorAdded || !!priorReplacement;
      const backup = snapshot(dir, manifest, rel, layered);
      if (layered) {
        await journal.capture(dir, backup);
        await fs.promises.mkdir(path.dirname(backup), {recursive:true});
        await replace.copyFile(dest, backup, {clearReadOnly:true});
      } else if (fs.existsSync(backup) && await readHash(backup) !== current) {
        throw Error(label + '原件与备份不一致：' + rel);
      }
    }
    await apply.copyTracked(manifest, dir, src, dest, meta);
    if (!existing && current && await readHash(snapshot(dir, manifest, rel, priorAdded || !!priorReplacement)) !== current) throw changed(rel);
    if (!existing && !current && !manifest.added.some(item => sameRel(item, rel))) throw changed(rel);
    if (await readHash(dest) !== next) throw changed(rel);
    files[rel] = {...record, installed:next};
  }

  async function release(dir, manifest, files, rel) {
    const record = recordFor(files, rel);
    if (!record) return;
    const target = journal.safePath(dir, rel);
    const current = await readHash(target);
    // Legacy layers infer both hashes from the files currently on disk.
    // Independent deployment and first-backup receipts take precedence.
    const installed = Object.entries(manifest.installedFileHashes || {}).find(([key]) => sameRel(key, rel))?.[1];
    if (current !== record.original && (current !== record.installed ||
        (installed !== undefined && current !== installed))) throw changed(rel);
    if (!record.priorAdded && !record.priorReplacement) {
      const first = manifest.replaced.find(item => sameRel(item.rel, rel));
      if (first?.originalSha256 !== undefined && first.originalSha256 !== record.original) {
        throw Error(label + '原件备份与首次备份记录不一致：' + rel);
      }
    }
    const backup = snapshot(dir, manifest, rel, record.priorAdded || !!record.priorReplacement);
    if (record.original && await readHash(backup) !== record.original) throw Error(label + '原件备份缺失或已变化：' + rel);
    if (current !== record.original) {
      await journal.capture(dir, target);
      if (record.original) {
        await replace.copyFile(backup, target, {clearReadOnly:true});
        if (await readHash(target) !== record.original) throw changed(rel);
      }
      else {
        await replace.makeWritable(target);
        await fs.promises.unlink(target);
      }
    }
    manifest.added = manifest.added.filter(item => !sameRel(item, rel));
    manifest.replaced = manifest.replaced.filter(item => !sameRel(item.rel, rel));
    if (record.priorAdded) manifest.added.push(rel);
    if (record.priorReplacement) manifest.replaced.push({...record.priorReplacement, rel});
    // 恢复上一层归属时同步已验证的文件指纹，不能继续使用已停用组件的指纹。
    apply.setInstalledHash(manifest, rel, record.priorAdded || record.priorReplacement ? record.original : null);
    if (record.original) {
      await journal.capture(dir, backup);
      await replace.makeWritable(backup);
      await fs.promises.unlink(backup);
    }
    delete files[rel];
  }
  return {install, release, assertOwnedFiles, canLowerProvider, changed};
}

module.exports = {fileLayer, hash, sameRel};
