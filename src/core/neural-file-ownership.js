'use strict';
const path = require('node:path');
const {fs} = require('./preview-fs');
const apply = require('./apply');
const journal = require('./file-journal');
const replace = require('./replace-file');
const pe = require('./pe');
const {fileLayer,hash,sameRel} = require('./runtime-file-layer');
const sr = fileLayer('DLSS 超分','.nr-sr-before');
const isModel = rel => path.basename(rel).toLowerCase() === 'nvngx_dlssnr.dll';
const isSr = rel => path.basename(rel).toLowerCase() === 'nvngx_dlss.dll';

function componentWrite(manifest, rel) {
  for (const revision of [...(manifest.componentHistory || [])].reverse()) {
    const file = revision.files?.find(item => sameRel(item.rel, rel));
    if (file) return {at:revision.at, hash:file.after};
  }
}

// Older Off operations released model files but kept their install receipts. A game patch may now supply a different file at that path.
function migrateOff(manifest) {
  const nr = manifest.neuralRendering;
  if (nr?.mode !== 'off' || nr.filesReleased || ![undefined,null,'native','renodx','feeder','optiscaler'].includes(manifest.route)) return manifest;
  const keep = rel => {
    if (!isModel(rel)) return true;
    const component = componentWrite(manifest,rel);
    return component && (!nr.updatedAt || component.at >= nr.updatedAt);
  };
  return {...manifest, added:manifest.added.filter(keep),
    replaced:(Array.isArray(manifest.replaced) ? manifest.replaced : []).filter(row => !['runtime',undefined].includes(row.kind) || keep(row.rel))};
}

function srFiles(dir, manifest) {
  if (manifest.neuralSrFiles) return manifest.neuralSrFiles;
  const files = manifest.neuralSrFiles = {};
  const nr = manifest.neuralRendering;
  if (!nr || nr.mode === 'off' || manifest.route === 'optiscaler') return files;
  const known = require('./runtime-catalog.json').packs.filter(pack => ['sr-baseline','sr-modern'].includes(pack.id))
    .flatMap(pack => pack.files.filter(file => isSr(file.path)).map(file => file.sha256));
  for (const rel of new Set([...manifest.added,...manifest.replaced.map(row => row.rel)])) {
    if (!isSr(rel) || componentWrite(manifest,rel)) continue;
    const target = journal.safePath(dir,rel);
    const replacement = manifest.replaced.find(row => sameRel(row.rel,rel));
    const installed = hash(target);
    const currentVersion = pe.getFileVersion(target);
    const expectedVersion = replacement?.newVersion || require('./neural-models').RUNTIME_STACKS.find(
      stack => (!nr.runtimeStack || stack.id === nr.runtimeStack) && stack.dlssVersion === currentVersion)?.dlssVersion;
    if (!installed || (replacement ? replacement.kind !== 'runtime' || !expectedVersion ||
      currentVersion !== expectedVersion : !known.includes(installed))) continue;
    const original = replacement ? hash(apply.originalPath(dir,manifest,rel)) : null;
    if (replacement && !original) throw Error('DLSS 超分原件备份缺失：' + rel);
    files[rel] = {original,installed};
  }
  return files;
}

function componentOwnsCurrent(dir, manifest, rel, record) {
  const revision = componentWrite(manifest,rel);
  return revision && revision.hash !== record.installed && hash(journal.safePath(dir,rel)) === revision.hash;
}

async function adoptComponent(dir, manifest, files, rel) {
  const record = files[rel];
  if (!record || !componentOwnsCurrent(dir,manifest,rel,record)) return;
  // Its revision now owns the installed bytes and the full-install original.
  if (record.priorAdded || record.priorReplacement) {
    const backup = apply.originalPath(dir,manifest,path.join('.nr-sr-before',rel));
    if (fs.existsSync(backup)) {
      await journal.capture(dir,backup);
      await replace.makeWritable(backup);
      await fs.promises.unlink(backup);
    }
  }
  delete files[rel];
}

function assertSrFiles(dir, manifest) {
  for (const [rel,record] of Object.entries(manifest.neuralSrFiles || {})) {
    if (!isSr(rel)) throw Error('无效的 DLSS 超分备份记录：' + rel);
    if (!componentOwnsCurrent(dir,manifest,rel,record)) sr.assertOwnedFiles(dir,manifest,{[rel]:record});
  }
}

function modelRecords(dir, manifest, destNr) {
  const nr = manifest.neuralRendering;
  if (nr?.modelFiles) return {...nr.modelFiles};
  const files = {};
  if (!nr?.sha256 || nr.mode === 'off') return files;
  for (const rel of [...manifest.added,...manifest.replaced.map(row => row.rel)]) {
    if (!isModel(rel) || manifest.route === 'optiscaler' && !sameRel(journal.safePath(dir,rel),destNr)) continue;
    files[path.normalize(rel).toLowerCase()] = nr.sha256;
  }
  return files;
}

async function checkModel(dir, manifest, rel, replacement) {
  const nr = manifest.neuralRendering;
  if (!isModel(rel) || !nr || nr.mode === 'off') return;
  const expected = nr.modelFiles ? nr.modelFiles[path.normalize(rel).toLowerCase()] : nr.sha256;
  const target = journal.safePath(dir,rel);
  if (!expected || !fs.existsSync(target)) return;
  const {digest} = require('./component-deploy');
  const current = await digest(target);
  if (current === expected || componentWrite(manifest,rel)?.hash === current) return;
  const original = replacement && apply.originalPath(dir,manifest,replacement.rel);
  if (original && fs.existsSync(original) && await digest(original) === current) return;
  throw Error('神经渲染模型已被其他工具更改：' + rel);
}

module.exports = {sr, srFiles, adoptComponent, assertSrFiles, checkModel, modelRecords, migrateOff};
