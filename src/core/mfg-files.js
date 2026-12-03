'use strict';
const path = require('node:path');
const apply = require('./apply');
const journal = require('./file-journal');
const pe = require('./pe');
const {fileLayer,hash,sameRel} = require('./runtime-file-layer');
const layer = fileLayer('补帧','.mfg-before');
const {install,release,canLowerProvider,changed} = layer;

function assertOwnedFiles(dir, manifest) {
  if (manifest.mfg?.files) layer.assertOwnedFiles(dir, manifest, manifest.mfg.files);
  else legacyFiles(dir, manifest);
}

function latestComponentWrite(manifest, rel) {
  for (const revision of [...(manifest.componentHistory || [])].reverse()) {
    const file = revision.files?.find(row => sameRel(row.rel, rel));
    if (file) return {hash:file.after, at:Date.parse(revision.at)};
  }
  return null;
}

function legacyFile(dir, manifest, files, rel, digests, kind, revision) {
  const replacement = manifest.replaced.find(item => sameRel(item.rel, rel));
  const added = manifest.added.some(item => sameRel(item, rel));
  if (added && replacement) return;
  if (!added && replacement?.kind !== kind) return;
  const target = journal.safePath(dir, rel);
  const installed = hash(target);
  if (!installed) return;
  const original = replacement ? hash(apply.originalPath(dir, manifest, rel)) : null;
  if (replacement && !original) throw Error('补帧原件备份缺失或已变化：' + rel);
  if (replacement?.oldVersion && pe.getFileVersion(apply.originalPath(dir, manifest, rel)) !== replacement.oldVersion)
    throw Error('补帧原件备份缺失或已变化：' + rel);
  // Component revisions contain file digests, and rollback pops the revision.
  // A later MFG configuration may have installed a bundled build again.
  const expected = revision && revision.at >= Date.parse(manifest.mfg.updatedAt)
    ? [revision.hash] : [...digests, ...(revision ? [revision.hash] : [])];
  if (installed !== original && (!expected.includes(installed) ||
      (kind === 'runtime' && replacement?.newVersion && apply.compareVersions(pe.getFileVersion(target), replacement.newVersion) !== 0)))
    throw changed(rel);
  files[rel] = {original, installed};
}

function legacyFiles(dir, manifest) {
  const files = {};
  const backend = manifest.mfg?.backend;
  if (!['renodx-mfgunlock','mfg-unlocker-asi'].includes(backend)) return files;
  const {MFG_UNLOCKERS} = require('./mfg-manager');
  const renodx = backend === 'renodx-mfgunlock';
  const build = renodx ? MFG_UNLOCKERS.renodxAddon : MFG_UNLOCKERS.asiPlugin;
  const exe = journal.safePath(dir, manifest.game.exe);
  const plugin = path.relative(dir, path.join(path.dirname(exe), renodx ? build.fileName : 'OptiScaler/plugins/MFGUnlocker.asi'));
  legacyFile(dir, manifest, files, plugin, [build.sha256, build.previousSha256], renodx ? 'addon' : 'optiscaler-plugin',
    latestComponentWrite(manifest, plugin));
  // Combined routes and pre-existing component deployments can own their own
  // FG provider. A classic MFG-only install has no other provider owner.
  if (manifest.route || manifest.neuralRendering || manifest.componentOnlySince) return files;
  const hashes = require('./runtime-catalog.json').packs.filter(pack => ['fg-baseline','fg-modern'].includes(pack.id))
    .flatMap(pack => pack.files.filter(file => path.basename(file.path) === 'nvngx_dlssg.dll').map(file => file.sha256));
  for (const rel of [...manifest.added, ...manifest.replaced.map(row => row.rel)]) {
    if (path.basename(rel).toLowerCase() !== 'nvngx_dlssg.dll') continue;
    const revision = latestComponentWrite(manifest, rel);
    // Unrelated component changes that postdate MFG did not install this DLL.
    if (!revision && manifest.componentHistory?.some(write => !(Date.parse(write.at) > Date.parse(manifest.mfg.updatedAt)))) continue;
    legacyFile(dir, manifest, files, rel, hashes, 'runtime', revision);
  }
  return files;
}

module.exports = {install, release, legacyFiles, assertOwnedFiles, canLowerProvider};
