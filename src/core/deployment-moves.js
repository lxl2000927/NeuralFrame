'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {pathKey} = require('./path-key');
const journal = require('./file-journal');
const {safePath} = journal;

// Keep verified moves with the deployment records. Clearing library preferences
// or acknowledging a renderer preset migration must not forget an active owner.
function readMoves(userData) {
  if (!userData) return [];
  try {
    const moves = JSON.parse(fs.readFileSync(safePath(userData,'deployment-moves-v1.json'), 'utf8'));
    const absolute = dir => typeof dir === 'string' && path.isAbsolute(dir);
    if (!Array.isArray(moves) || moves.some(move => !move || !absolute(move.from) ||
        !absolute(move.to) || !Number.isFinite(move.at) || typeof move.id !== 'string' ||
        (move.registry && (!absolute(move.registry.owner) || typeof move.registry.exe !== 'string' ||
          typeof move.registry.backup !== 'string'))))
      throw Error('游戏挪盘记录损坏');
    return moves;
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(value), {flag:'wx', flush:true});
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, {force:true}); }
}

function historicDirectory(moves, dir, at) {
  for (const move of moves) {
    if (at <= move.at && pathKey(dir) === pathKey(move.from)) dir = move.to;
  }
  return dir;
}

function registryOwner(moves, dir, manifest) {
  const key = pathKey(dir);
  const last = moves.findLast(move => pathKey(move.from) === key || pathKey(move.to) === key);
  const proof = last?.registry;
  if (!proof || pathKey(last.to) !== key || proof.exe !== manifest?.game?.exe ||
      proof.backup !== (manifest.backupPrefix || '')) return null;
  // A later installation at the original location can subsequently move too.
  // Its private registry key has the same path hash; the older receipt no
  // longer owns it, even when the original directory is absent again.
  if (moves.findLast(move => move.registry && pathKey(move.registry.owner) === pathKey(proof.owner)) !== last) return null;
  return proof.owner;
}

function manifestAtMove(dir) {
  if (journal.hasPendingRecovery(dir)) {
    const pending = safePath(dir, path.relative(dir, journal.pendingPath(dir)));
    const state = JSON.parse(fs.readFileSync(pending, 'utf8'));
    // A pre-commit journal restores its saved manifest before Restore detaches
    // external owners. The active copy can be incomplete or even unreadable.
    if (state.phase !== 'external-commit') {
      const rel = path.join('_DLSS5_Backup','manifest.json');
      const i = state.files.findIndex(item => path.normalize(item.rel) === rel);
      if (i >= 0) {
        const item = state.files[i];
        if (!item.existed) return null;
        if (!/^_DLSS5_Backup\/[.]transactions\/[a-f0-9-]+$/.test(state.folder) ||
            item.snapshot !== state.folder + '/' + i + '.bin') throw Error('游戏事务记录损坏');
        return JSON.parse(fs.readFileSync(safePath(dir, item.snapshot),'utf8'));
      }
    }
  }
  return require('./backend-manager').readManifest(dir) || require('./apply').recoverableManifest(dir)?.manifest;
}

function recordDeploymentMove(userData, from, to, id, at) {
  if (!userData) return;
  const moves = readMoves(userData);
  const alreadyRecorded = id ? moves.some(move => move.id === id)
    : pathKey(historicDirectory(moves,from,0)) === pathKey(to);
  if (alreadyRecorded) return;
  const move = {id:id || randomUUID(), at, from, to};
  const manifest = manifestAtMove(to);
  if (manifest?.legacyRegistry) {
    const registry = require('./legacy-installscript');
    const origin = manifest.legacyRegistry.key === registry.namespace(from) ? from : registryOwner(moves, from, manifest);
    const backup = manifest.backupPrefix ?? '';
    if (origin && typeof manifest.game?.exe === 'string' && typeof backup === 'string' &&
        manifest.legacyRegistry.version === 1 && manifest.legacyRegistry.owned === true &&
        manifest.legacyRegistry.key === registry.namespace(origin)) {
      safePath(to, manifest.game.exe);
      move.registry = {owner:origin, exe:manifest.game.exe, backup};
    }
  }
  if (manifest?.vulkanLayer?.owned) {
    const vulkan = require('./vulkan-layer');
    const layerDir = require('./user-profile').vulkanDirectory(userData);
    const target = safePath(path.dirname(layerDir), 'reshade-vulkan');
    vulkan.checkOwnedTarget(manifest.vulkanLayer, target);
    const receipt = safePath(target, 'installs.json');
    const games = vulkan.readUsers(target);
    if (games.some(game => pathKey(game) === pathKey(from))) {
      const others = games.filter(game => pathKey(game) !== pathKey(from) && pathKey(game) !== pathKey(to));
      writeJson(receipt, {version:1, games:[...others, to]});
    }
  }
  writeJson(safePath(userData, 'deployment-moves-v1.json'), [...moves, move]);
}

module.exports = {readMoves, historicDirectory, registryOwner, recordDeploymentMove};
