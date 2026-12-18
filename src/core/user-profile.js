'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {fileURLToPath, pathToFileURL} = require('node:url');
const {version, distribution} = require('../../package.json');
const {isPreview, previewProfile} = require('./distribution');
const preview = isPreview(version, distribution);
const userDataDirectory = preview ? previewProfile : distribution.userDataDirectory;
const legacyName = 'dlss5-swapper-enhanced';
const migrationFile = '.neuralframe-profile-migration-v1';
const ignored = new Set(['lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'DevToolsActivePort',
  'overlay-bridge.endpoint', 'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'GrShaderCache', 'GraphiteDawnCache', 'ShaderCache', 'Crashpad', 'Crash Reports', 'blob_storage']);
const chromiumState = new Set(['Local State', 'Preferences', 'Network', 'Local Storage', 'Session Storage',
  'SharedStorage', 'SharedStorage-wal', 'Shared Dictionary', 'Dictionaries']);

function defaultAppData() {
  if (process.platform === 'win32') return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support');
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}

function userDataPath(appData = defaultAppData()) {
  const override = process.env.NEURALFRAME_USER_DATA;
  if (!override) return path.join(appData, userDataDirectory);
  if (!preview) return override;
  // A launcher may pass the same environment to both channels. Keep a
  // custom test root isolated too, without nesting under a regular profile.
  if (['NeuralFrame', legacyName].some(name => path.relative(path.join(appData, name), override) === '')) {
    return path.join(appData, userDataDirectory);
  }
  return path.join(override, userDataDirectory);
}

function directoryEntries(dir) {
  const stat = fs.lstatSync(dir, {throwIfNoEntry:false});
  if (!stat) return null;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Expected a profile directory: ' + dir);
  return fs.readdirSync(dir);
}

function hasAppData(entries) {
  return entries?.some(name => !ignored.has(name) && !chromiumState.has(name));
}

// Read-only tooling may run before the desktop's first migration.
function existingUserDataPath(appData = defaultAppData()) {
  const target = userDataPath(appData), old = path.join(appData, legacyName);
  if (preview || process.env.NEURALFRAME_USER_DATA || hasAppData(directoryEntries(target))) return target;
  return hasAppData(directoryEntries(old)) ? old : target;
}

function migrationInfo(dir) {
  const file = path.join(dir, migrationFile);
  const stat = fs.lstatSync(file, {throwIfNoEntry:false});
  if (!stat?.isFile() || stat.size > 512) return null;
  try {
    const info = JSON.parse(fs.readFileSync(file, 'utf8'));
    return info?.from === legacyName && typeof info.pinnedVulkan === 'boolean' ? info : null;
  } catch { return null; }
}

function migratedLegacyDir(profile) {
  if (preview || path.basename(profile) !== userDataDirectory || !migrationInfo(profile)) return null;
  const old = path.join(path.dirname(profile), legacyName);
  const stat = fs.lstatSync(old, {throwIfNoEntry:false});
  return stat?.isDirectory() && !stat.isSymbolicLink() ? old : null;
}

// Game manifests and Windows' Vulkan registry contain this absolute path.
// Continue servicing an already registered layer until the last game releases it.
function vulkanDirectory(profile) {
  const current = path.join(profile, 'reshade-vulkan');
  if (preview || path.basename(profile) !== userDataDirectory || !migrationInfo(profile)?.pinnedVulkan || fs.existsSync(path.join(current, 'installs.json'))) return current;
  const old = path.join(path.dirname(profile), legacyName);
  const layer = path.join(old, 'reshade-vulkan');
  if (fs.lstatSync(old, {throwIfNoEntry:false})?.isDirectory() &&
      fs.lstatSync(layer, {throwIfNoEntry:false})?.isDirectory() &&
      fs.lstatSync(path.join(layer, 'installs.json'), {throwIfNoEntry:false})?.isFile()) return layer;
  return current;
}

function relocateIndex(file, source, target, pinnedVulkan) {
  if (!fs.existsSync(file)) return;
  const contents = fs.readFileSync(file, 'utf8');
  let changed = false;
  const index = JSON.parse(contents.replace(/^\uFEFF/, ''), (_key, value) => {
    if (typeof value !== 'string') return value;
    let url;
    let original = value;
    if (/^file:/i.test(value)) {
      try { url = new URL(value); original = fileURLToPath(url); } catch { return value; }
    }
    if (!path.isAbsolute(original)) return value;
    const rel = path.relative(source, original);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return value;
    if (pinnedVulkan && rel.split(path.sep)[0].toLowerCase() === 'reshade-vulkan') return value;
    changed = true;
    const relocated = path.join(target, rel);
    return url ? pathToFileURL(relocated).href + url.search + url.hash : relocated;
  });
  if (changed) fs.writeFileSync(file, JSON.stringify(index, null, 2), 'utf8');
}

// The caller holds the old Electron singleton while taking the snapshot.
// Publish it by one same-volume rename. Never move or overwrite the original
// files: older games and a rollback to the previous app can still use them.
function migrateProfile(appData) {
  if (preview) return;
  const source = path.join(appData, legacyName), target = path.join(appData, userDataDirectory);
  const existing = directoryEntries(target);
  if (hasAppData(existing)) return;
  const entries = directoryEntries(source);
  if (!entries?.some(name => !ignored.has(name))) return;
  const stage = path.join(appData, '.' + userDataDirectory + '-profile-staging');
  const staged = directoryEntries(stage);
  if (staged) {
    if (staged.length && !migrationInfo(stage)) {
      throw Error('Unrecognized migration directory: ' + stage);
    }
    fs.rmSync(stage, {recursive:true});
  }
  const pinnedVulkan = fs.lstatSync(path.join(source, 'reshade-vulkan'), {throwIfNoEntry:false})?.isDirectory() === true &&
    fs.lstatSync(path.join(source, 'reshade-vulkan', 'installs.json'), {throwIfNoEntry:false})?.isFile() === true;
  // Publish the ownership marker before copying any data. A power loss while
  // creating it can leave only a tiny scratch directory, never a partial profile.
  const scratch = fs.mkdtempSync(stage + '-');
  try {
    fs.writeFileSync(path.join(scratch, migrationFile), JSON.stringify({from:legacyName, pinnedVulkan}), {flag:'wx'});
    fs.renameSync(scratch, stage);
  } finally { fs.rmSync(scratch, {recursive:true, force:true}); }
  try {
    for (const name of entries) {
      if (ignored.has(name) || name === migrationFile || (name === 'reshade-vulkan' && pinnedVulkan)) continue;
      fs.cpSync(path.join(source, name), path.join(stage, name), {
        recursive:true, force:false, errorOnExist:true, preserveTimestamps:true, mode:fs.constants.COPYFILE_FICLONE,
        filter(file) {
          if (fs.lstatSync(file).isSymbolicLink()) throw Error('Linked entry in profile: ' + file);
          return true;
        },
      });
    }
    relocateIndex(path.join(stage, 'library.json'), source, target, pinnedVulkan);
    relocateIndex(path.join(stage, 'neural-models', 'index.json'), source, target, pinnedVulkan);
    const atPublish = directoryEntries(target);
    if (hasAppData(atPublish)) throw Error('The destination profile changed during migration: ' + target);
    if (atPublish?.length) {
      // Electron can create Chromium state before main.js runs.
      const backup = fs.mkdtempSync(path.join(appData, '.' + userDataDirectory + '-pre-migration-'));
      fs.renameSync(target, path.join(backup, 'profile'));
      try { fs.renameSync(stage, target); }
      catch (error) { fs.renameSync(path.join(backup, 'profile'), target); throw error; }
    } else {
      if (atPublish) fs.rmdirSync(target);
      fs.renameSync(stage, target);
    }
  } finally {
    if (migrationInfo(stage)) fs.rmSync(stage, {recursive:true});
  }
}

function claimApplicationProfile(app, data, handoff = false) {
  const claim = () => app.requestSingleInstanceLock?.(data) ?? true;
  if (!app.setPath) return claim();
  const appData = app.getPath('appData');
  const target = userDataPath(appData), old = path.join(appData, legacyName);
  if (!preview && !process.env.NEURALFRAME_USER_DATA && !hasAppData(directoryEntries(target)) && directoryEntries(old)) {
    app.setPath('userData', old);
    if (!claim()) return false;
    try {
      if (handoff) return true;
      migrateProfile(appData);
    } finally { app.releaseSingleInstanceLock?.(); }
  }
  app.setPath('userData', target);
  app.setPath('sessionData', target);
  return claim();
}

module.exports = {userDataPath, defaultAppData, existingUserDataPath, legacyName, migrateProfile, claimApplicationProfile, migratedLegacyDir, relocateIndex, vulkanDirectory};
