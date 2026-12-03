'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const {hasUniquePathSpelling} = require('./path-key');
const installRoutes = require('../shared/install-routes');
const renderingApi = require('../shared/rendering-api');

// The Windows keys are also the legacy Linux keys. Keep a separate namespace
// on Linux so even an entirely lowercase target cannot claim a legacy record.
function preferenceKey(dir, exe, folded) {
  const root = path.resolve(dir);
  const name = folded ? root.toLowerCase() : root;
  let key = name;
  if (exe) {
    const rel = path.relative(root, exe);
    key = crypto.createHash('sha256').update(name).update('\0').update(folded ? rel.toLowerCase() : rel).digest('hex');
  }
  return folded ? key : 'case:' + key;
}

const apiPreferenceKey = (dir, exe) => preferenceKey(dir, exe, process.platform === 'win32');

function readGamePreference(map, dir, exe) {
  if (!map) return;
  const key = apiPreferenceKey(dir, exe);
  if (Object.hasOwn(map, key)) return map[key];
  if (process.platform === 'win32') return;
  const old = preferenceKey(dir, exe, true);
  if (Object.hasOwn(map, old) && hasUniquePathSpelling(exe || dir)) return map[old];
}

function writeGamePreference(map, dir, exe, value, defaultValue) {
  const key = apiPreferenceKey(dir, exe);
  // An explicit default masks any unowned legacy setting for this target only.
  if (value === defaultValue && (process.platform === 'win32' || !Object.hasOwn(map, preferenceKey(dir, exe, true)))) delete map[key];
  else map[key] = value;
}

function withGameApi(scan, override) {
  if (!scan.chosen || !override || override === 'auto') return scan;
  return { ...scan, chosen: renderingApi.effective(scan.chosen, override) };
}

function setupTarget(dir, scan, exe, override) {
  const local = scan.chosen && path.relative(scan.chosen.path,exe.path) === '' ? scan : null;
  const target = {
    ...renderingApi.effective(exe, override),
    hasNativeDlss: exe.hasNativeDlss ?? installRoutes.nativeDlssPresent(local),
    hasNativeUpscaler: exe.hasNativeUpscaler ?? installRoutes.nativeUpscalerPresent(local),
    hasXeMfgDx12Upscaler: exe.hasXeMfgDx12Upscaler ?? installRoutes.nativeXeMfgDx12UpscalerPresent(local),
    hasNativeDlssFg: exe.hasNativeDlssFg ?? installRoutes.nativeFgPresent(local, true),
    hasNativeFg: exe.hasNativeFg ?? installRoutes.nativeFgPresent(local),
    launcherProtected: !!require('./wuthering-waves').gameRoot(dir, exe.path)
  };
  target.hasAnrAddonHost = target.bitness === 64 && target.hasNativeDlssFg &&
    (target.api === 'vulkan' || target.apiLabel === 'DirectX 12') &&
    require('./anr').hasAddonHost(exe.path, target.api);
  if (installRoutes.supportsMfg(target) && !target.launcherProtected) {
    const installed = scan.install?.exe && path.relative(path.resolve(dir,scan.install.exe),exe.path) === '' ? scan.install : null;
    const preflight = require('./mfg-manager').classicMfgTarget(target, installed,'auto',true);
    target.classicMfgBackend = preflight.backend;
    target.classicMfgIssue = preflight.issue;
  }
  return target;
}
module.exports = { apiPreferenceKey, readGamePreference, writeGamePreference, withGameApi, setupTarget };
