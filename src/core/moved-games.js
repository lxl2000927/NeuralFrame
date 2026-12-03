'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pathKey } = require('./path-key');
const { apiPreferenceKey } = require('./game-api');
const { componentRecordPath } = require('./component-record-path');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const FOLLOWABLE_LAUNCHERS = new Set(['steam', 'epic games', 'gog', 'ubisoft', 'xbox']);
const EXE_SKIP_DIRS = new Set([
  '_dlss5_backup', '_dlss5master_backup', 'reshade-shaders', 'host64', 'node_modules', '.git',
  'paks', 'movies', 'screenshots', 'saved', 'logs', 'mods', '_redist', 'redist', 'directx'
]);

function followableIdentity(game) {
  if (!game || typeof game.launcher !== 'string') return null;
  const launcher = game.launcher.trim().toLowerCase();
  const id = game.storeId ?? game.id ?? (launcher === 'steam' ? game.appid : null);
  if (FOLLOWABLE_LAUNCHERS.has(launcher)) {
    const clean = String(id ?? '').trim();
    return clean ? `${launcher}:${clean.toLowerCase()}` : null;
  }
  return null;
}

function linuxVolumes(mountinfo) {
  const mounts = mountinfo.trim().split('\n').map(line => {
    const [, , device, root, mount] = line.split(' ');
    if (!mount) return null;
    const point = mount.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal,8)));
    return {point, id:[device, root, point].join('|')};
  }).filter(Boolean).sort((a,b) => b.point.length - a.point.length);
  return dir => mounts.find(({point}) => point === '/' || dir === point || dir.startsWith(point + '/'))?.id;
}

function volumeLookup() {
  if (process.platform !== 'linux') return dir => {
    const root = path.parse(path.resolve(dir)).root;
    return fs.existsSync(root) ? root.toLowerCase() : undefined;
  };
  try { return linuxVolumes(fs.readFileSync('/proc/self/mountinfo','utf8')); }
  catch { return () => undefined; }
}

function driveMounted(dir, recorded, volumeFor = volumeLookup()) {
  const current = volumeFor(dir);
  return !!current && (recorded ? current === recorded : process.platform === 'win32');
}

function collectRelativeExes(rootDir, maxDepth = 6) {
  const found = [];
  const queue = [{ dir: rootDir, depth: 0 }];
  let examined = 0;
  while (queue.length && examined < 2500) {
    const { dir, depth } = queue.shift();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { continue; }
    for (const entry of entries) {
      if (++examined > 2500) break;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (depth < maxDepth && !EXE_SKIP_DIRS.has(entry.name.toLowerCase())) {
          queue.push({ dir: full, depth: depth + 1 });
        }
      } else if (entry.isFile() && /\.exe$/i.test(entry.name)) {
        const rel = path.relative(rootDir, full);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) found.push(rel);
      }
    }
  }
  return found;
}

function hasAnySettingsForDir(state, keyFor, userData, dir, exeRels = null) {
  const key = keyFor(dir);
  if (state.posters?.[key]) return true;
  if ((state.favorites || []).some(item => pathKey(item) === pathKey(dir))) return true;
  const dirPrefKey = apiPreferenceKey(dir);
  for (const map of [state.optiscalerVersion, state.apiOverrides, state.reshadeProxy]) {
    if (map && Object.hasOwn(map, dirPrefKey)) return true;
  }
  if (exeRels && (state.apiOverrides || state.reshadeProxy)) {
    for (const rel of exeRels) {
      const exeKey = apiPreferenceKey(dir, path.join(dir, rel));
      if ((state.apiOverrides && Object.hasOwn(state.apiOverrides, exeKey)) ||
          (state.reshadeProxy && Object.hasOwn(state.reshadeProxy, exeKey))) return true;
    }
  }
  if (userData) {
    for (const folder of ['component-management-v1', 'component-library-v1/games']) {
      try {
        if (fs.existsSync(componentRecordPath(path.join(userData, folder), dir))) return true;
      } catch { /* ignore invalid path */ }
    }
  }
  return false;
}

function rebasePreferenceMap(map, fromDir, toDir, exeRels) {
  if (!map || typeof map !== 'object') return false;
  let changed = false;
  const oldRootKey = apiPreferenceKey(fromDir);
  const newRootKey = apiPreferenceKey(toDir);
  if (Object.hasOwn(map, oldRootKey) && !Object.hasOwn(map, newRootKey)) {
    map[newRootKey] = map[oldRootKey];
    delete map[oldRootKey];
    changed = true;
  }
  for (const rel of exeRels) {
    const oldKey = apiPreferenceKey(fromDir, path.join(fromDir, rel));
    if (!Object.hasOwn(map, oldKey)) continue;
    const newKey = apiPreferenceKey(toDir, path.join(toDir, rel));
    if (!Object.hasOwn(map, newKey)) map[newKey] = map[oldKey];
    delete map[oldKey];
    changed = true;
  }
  return changed;
}

function migrateComponentRecords(userData, fromDir, toDir) {
  if (!userData) return;
  const sources = [];
  for (const folder of ['component-management-v1', 'component-library-v1/games']) {
    const root = path.join(userData, folder);
    const oldFile = componentRecordPath(root, fromDir);
    const newFile = componentRecordPath(root, toDir);
    let record;
    try {
      record = JSON.parse(fs.readFileSync(oldFile, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (typeof record?.dir !== 'string' || pathKey(record.dir) !== pathKey(fromDir))
      throw Error('组件记录与原游戏目录不匹配');
    record.dir = path.resolve(toDir);
    for (const request of [record.lastApplied?.request, record.lock?.configuration]) {
      if (typeof request?.exePath !== 'string') continue;
      const rel = path.relative(fromDir, request.exePath);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) request.exePath = path.join(toDir, rel);
    }
    if (fs.existsSync(newFile)) {
      if (!isDeepStrictEqual(JSON.parse(fs.readFileSync(newFile, 'utf8')), record))
        throw Error('新目录已有不同的组件记录');
    } else {
      const temp = newFile + '.' + randomUUID() + '.tmp';
      try {
        fs.writeFileSync(temp, JSON.stringify(record), {flag:'wx', flush:true});
        fs.renameSync(temp, newFile);
      } finally { fs.rmSync(temp, {force:true}); }
    }
    sources.push(oldFile);
  }
  // Keep both originals until every destination record (including the lock) is durable.
  for (const source of sources) fs.unlinkSync(source);
}

function assertMoveComplete(state, dir) {
  if (Object.values(state.knownGames || {}).some(entry => entry?.movingTo && pathKey(entry.movingTo) === pathKey(dir)))
    throw Error('游戏挪盘记录尚未迁移完成，请刷新游戏库后重试。');
}

function migrateStateForMove(state, keyFor, fromDir, toDir, exeRels) {
  let changed = false;
  const oldKey = keyFor(fromDir);
  const newKey = keyFor(toDir);
  if (oldKey !== newKey) {
    for (const section of ['posters', 'art']) {
      if (state[section]?.[oldKey] !== undefined && state[section]?.[newKey] === undefined) {
        state[section][newKey] = state[section][oldKey];
        delete state[section][oldKey];
        changed = true;
      }
    }
    if (state.scans?.[oldKey] !== undefined && state.scans?.[newKey] === undefined) {
      state.scans[newKey] = { ...state.scans[oldKey], dir: toDir };
      delete state.scans[oldKey];
      changed = true;
    }
  }
  const fromPathKey = pathKey(fromDir);
  const toPathKey = pathKey(toDir);
  for (const listName of ['favorites', 'hidden']) {
    const list = state[listName];
    if (!Array.isArray(list)) continue;
    const idx = list.findIndex(item => typeof item === 'string' && pathKey(item) === fromPathKey);
    if (idx >= 0) {
      if (list.some(item => typeof item === 'string' && pathKey(item) === toPathKey)) list.splice(idx, 1);
      else list[idx] = toDir;
      changed = true;
    }
  }
  if (Array.isArray(state.recents)) {
    const idx = state.recents.findIndex(item => typeof item?.dir === 'string' && pathKey(item.dir) === fromPathKey);
    if (idx >= 0) {
      if (state.recents.some(item => typeof item?.dir === 'string' && pathKey(item.dir) === toPathKey)) {
        state.recents.splice(idx, 1);
      } else {
        state.recents[idx] = { ...state.recents[idx], dir: toDir };
      }
      changed = true;
    }
  }
  if (rebasePreferenceMap(state.optiscalerVersion, fromDir, toDir, [])) changed = true;
  if (rebasePreferenceMap(state.apiOverrides, fromDir, toDir, exeRels)) changed = true;
  if (rebasePreferenceMap(state.reshadeProxy, fromDir, toDir, exeRels)) changed = true;
  return changed;
}

function followMovedGames({ state, games, keyFor, userData, persist, volumeFor = volumeLookup() }) {
  if (!state || !Array.isArray(games)) return { moves: [], shouldSave: false };
  const previousKnown = state.knownGames && typeof state.knownGames === 'object' && !Array.isArray(state.knownGames)
    ? state.knownGames
    : {};
  const currentByPath = new Map();
  const uniqueByIdentity = new Map();
  for (const game of games) {
    if (!game || typeof game.dir !== 'string') continue;
    currentByPath.set(pathKey(game.dir), game);
    const identity = followableIdentity(game);
    if (!identity) continue;
    uniqueByIdentity.set(identity, uniqueByIdentity.has(identity) ? null : game);
  }

  // Earlier builds kept verified moves only until the renderer acknowledged
  // local presets. Recover those still available before that acknowledgment.
  for (const move of state.presetMoves || []) {
    if (!userData || typeof move?.from !== 'string' || typeof move?.to !== 'string' ||
        !path.isAbsolute(move.from) || !path.isAbsolute(move.to)) continue;
    const target = currentByPath.get(pathKey(move.to)), identity = followableIdentity(target);
    if (!identity || uniqueByIdentity.get(identity) !== target ||
        followableIdentity(previousKnown[keyFor(move.to)]) !== identity || previousKnown[keyFor(move.from)] ||
        fs.existsSync(move.from) || !fs.existsSync(move.to)) continue;
    require('./deployment-moves').recordDeploymentMove(userData, move.from, move.to, null, Date.now());
  }

  // Record which (identity, path) pairs already existed before this scan so a second
  // pre-existing copy of the same game is never mistaken for the destination of a move.
  const priorPlaces = new Set();
  const ambiguous = new Set();
  const priorIdentities = new Set();
  for (const entry of Object.values(previousKnown)) {
    if (!entry || typeof entry.dir !== 'string') continue;
    const identity = followableIdentity(entry);
    if (identity) {
      if (priorIdentities.has(identity)) ambiguous.add(identity);
      priorIdentities.add(identity);
      priorPlaces.add(`${identity}|${pathKey(entry.dir)}`);
    }
  }

  const moves = [];
  const claimedTargets = new Set();
  for (const entry of Object.values(previousKnown)) {
    if (!entry || typeof entry.dir !== 'string') continue;
    const fromDir = entry.dir;
    const fromPathKey = pathKey(fromDir);
    if (currentByPath.has(fromPathKey)) continue;
    // Never treat an existing folder (e.g. hidden/excluded) or an unplugged volume as moved.
    if (fs.existsSync(fromDir) || !driveMounted(fromDir, entry.volume, volumeFor)) continue;
    const identity = followableIdentity(entry);
    if (!identity || ambiguous.has(identity)) continue;
    const target = uniqueByIdentity.get(identity);
    if (!target) continue;
    const toPathKey = pathKey(target.dir);
    if (toPathKey === fromPathKey || claimedTargets.has(toPathKey)) continue;
    if (priorPlaces.has(`${identity}|${toPathKey}`)) continue;
    const exeRels = collectRelativeExes(target.dir);
    if (entry.movingTo && pathKey(entry.movingTo) !== toPathKey) continue;
    if (!entry.movingTo || !entry.moveId) {
      if (!entry.movingTo && hasAnySettingsForDir(state, keyFor, userData, target.dir, exeRels)) continue;
      entry.movingTo = target.dir;
      entry.moveId = randomUUID();
      entry.moveTime = Date.now();
      // Persist intent before copying either record. A restart can resume a partial copy.
      if (persist && !persist(state)) throw Error('Could not save settings');
    }
    claimedTargets.add(toPathKey);
    try {
      migrateComponentRecords(userData, fromDir, target.dir);
      require('./deployment-moves').recordDeploymentMove(userData, fromDir, target.dir, entry.moveId, entry.moveTime);
    } catch {
      continue; // Retain the old identity and block writes to this destination until retry.
    }

    migrateStateForMove(state, keyFor, fromDir, target.dir, exeRels);
    moves.push({ from: fromDir, to: target.dir, identity });
  }

  const nextKnown = { ...previousKnown };
  for (const move of moves) delete nextKnown[keyFor(move.from)];
  const pendingDestinations = new Set(Object.values(nextKnown).filter(entry => entry?.movingTo).map(entry => pathKey(entry.movingTo)));
  let shouldSave = moves.length > 0;
  for (const game of games) {
    const identity = followableIdentity(game);
    if (!identity || pendingDestinations.has(pathKey(game.dir)) || !fs.existsSync(game.dir)) continue;
    const k = keyFor(game.dir);
    const entry = {
      dir: game.dir,
      launcher: game.launcher,
      storeId: game.storeId ?? game.id ?? (game.launcher === 'Steam' ? game.appid : null) ?? null,
      name: game.name,
      volume: volumeFor(game.dir)
    };
    const known = nextKnown[k];
    if (!known || Object.entries(entry).some(([field,value]) => known[field] !== value)) {
      nextKnown[k] = entry;
      shouldSave = true;
    }
  }
  state.knownGames = nextKnown;
  if (moves.length > 0) {
    const existing = Array.isArray(state.presetMoves) ? state.presetMoves : [];
    for (const move of moves) {
      const chainedIdx = existing.findIndex(item => typeof item?.to === 'string' && pathKey(item.to) === pathKey(move.from));
      if (chainedIdx >= 0) existing[chainedIdx] = { from: existing[chainedIdx].from, to: move.to };
      else existing.push({ from: move.from, to: move.to });
    }
    state.presetMoves = existing;
  }
  return { moves, shouldSave };
}

module.exports = {
  assertMoveComplete,
  followableIdentity,
  driveMounted,
  linuxVolumes,
  collectRelativeExes,
  followMovedGames
};
