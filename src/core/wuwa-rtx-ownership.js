'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const { fs } = require('./preview-fs');
const journal = require('./file-journal');
const apply = require('./apply');

const CLIENT = 'Client/Binaries/Win64/Client-Win64-Shipping.exe';
const PROXY = 'version.dll';
const CONTROL = 'RTXMFG-Universal.json';
const UI_CONFIG = 'RTX40MFG-UI.ini';
const MOD_FOLDER = 'MFG-Unlocker';
const MOD_CONTROL = MOD_FOLDER + '/' + CONTROL;
const MOD_UI_CONFIG = MOD_FOLDER + '/' + UI_CONFIG;
const ENGINE_RECEIPT = '.rtx-fg-v3/install.json';
const MODEL = 'nvngx_dlssnr.dll';
const MODEL_RECEIPT = '.rtx-fg-nr/ownership.json';
const MODEL_ORIGINAL = '.rtx-fg-nr/original.dll';

// Signed RTXManager builds are recognized in place, independently of the original packages.
const RTX_PROXY_HASH = 'e476ce87b215bc987c5ca0dddcd5b4e3ca4fd05c764a6c446863e04fceba8e83';
const RTX_PROXY_171_HASH = 'a6b51a6fff2035acfe902c817ca32c7f93e1635c9efb04804c5b2e6bf588d129';
const RTX_PROXY_172_HASH = 'e0fd9fa55d08b2dc62a3ea95f5149dd4d57fbac3e00eb9293e8b83c9fbf16f34';
const RTX_PROXY_HASHES = new Set([RTX_PROXY_HASH, RTX_PROXY_171_HASH, RTX_PROXY_172_HASH]);

const key = (p) => path.resolve(p).toLowerCase();
const isSha256 = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isSingleSegmentName = (name) =>
  typeof name === 'string' && name.length > 0 && path.basename(name) === name && name !== '.' && name !== '..' &&
  !name.includes('/') && !name.includes('\\');

function lstatOrNull(file) {
  try { return fs.lstatSync(file); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

function isRegularFile(file) {
  try {
    const st = fs.lstatSync(file);
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

function digestBytes(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function hasDigest(file, expected) {
  if (!isSha256(expected) || !isRegularFile(file)) return false;
  try {
    return digestBytes(fs.readFileSync(file)) === expected;
  } catch {
    return false;
  }
}

function safeChildKey(bin, name) {
  if (!isSingleSegmentName(name)) return null;
  try {
    return key(journal.safePath(bin, name));
  } catch {
    return null;
  }
}

function safeResolveInDir(dir, rel) {
  if (typeof rel !== 'string' || !rel.length) return null;
  try {
    return journal.safePath(dir, rel);
  } catch {
    return null;
  }
}

function addFileKeys(target, bin, names) {
  for (const name of names) {
    if (name.includes('/')) {
      try { target.add(key(journal.safePath(bin, name))); } catch { /* ignore invalid */ }
      continue;
    }
    const k = safeChildKey(bin, name);
    if (k) target.add(k);
  }
}

const EXE_TARGET_FIELDS = ['game_exe', 'gameExe', 'exe', 'game'];
const DIR_TARGET_FIELDS = ['directory', 'game_dir', 'gameDir', 'install_dir', 'installDir'];

function hasMatchingAbsoluteTargets(record, expectedExe, expectedBin) {
  for (const field of EXE_TARGET_FIELDS) {
    if (!Object.hasOwn(record, field) || record[field] === undefined) continue;
    const value = record[field];
    if (typeof value !== 'string' || !value.length || !path.isAbsolute(value) || key(value) !== key(expectedExe))
      return false;
  }
  for (const field of DIR_TARGET_FIELDS) {
    if (!Object.hasOwn(record, field) || record[field] === undefined) continue;
    const value = record[field];
    if (typeof value !== 'string' || !value.length || !path.isAbsolute(value) || key(value) !== key(expectedBin))
      return false;
  }
  return true;
}

// A missing receipt and an inaccessible one have different meanings. Repeat
// the same path/size checks after asynchronous package preparation.
function receiptBytes(bin, rel) {
  const file = journal.safePath(bin, rel);
  const parent = lstatOrNull(path.dirname(file));
  if (!parent) return null;
  if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error('Invalid receipt directory');
  const stat = lstatOrNull(file);
  if (!stat) return null;
  const limit = rel === ENGINE_RECEIPT ? 65536 : 16384;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) throw new Error('Invalid receipt file');
  const bytes = fs.readFileSync(file);
  if (bytes.length > limit) throw new Error('Receipt size changed');
  return bytes;
}

function receiptUnchanged(bin, rel, previous) {
  try {
    const bytes = receiptBytes(bin, rel);
    return bytes === null ? !previous.present : previous.valid && digestBytes(bytes) === previous.receiptHash;
  } catch {
    return false;
  }
}

function readReceipt(bin, rel, protectedNames) {
  const file = journal.safePath(bin, rel);
  const absent = { present: false, valid: false, status: 'absent', path: file, record: null,
    receiptHash: null, files: new Set(), reason: null };
  let record, bytes;
  try {
    bytes = receiptBytes(bin, rel);
    if (bytes === null) return absent;
    record = JSON.parse(bytes.toString('utf8'));
  } catch {
    // Unknown ownership still protects the files this kind of receipt controls.
  }
  const files = new Set([key(file)]);
  addFileKeys(files, bin, protectedNames);
  if (!isPlainObject(record)) {
    return { ...absent, present: true, status: 'unreadable', files,
      reason: `无法读取 RTXManager 归属记录（${rel}）。请检查权限，或在 RTXManager 中修复或还原后重试。` };
  }
  return { ...absent, present: true, status: 'unverified', files, record, receiptHash: digestBytes(bytes) };
}

function readEngineReceipt(bin, proxyHash) {
  const receipt = readReceipt(bin, ENGINE_RECEIPT, [PROXY, CONTROL, UI_CONFIG, MOD_CONTROL, MOD_UI_CONFIG]);
  if (!receipt.record) return receipt;
  const { record, files } = receipt;
  let invalidEntry = false;
  if (isPlainObject(record.hashes)) {
    for (const name of Object.keys(record.hashes)) {
      const k = safeChildKey(bin, name);
      if (k) files.add(k);
      else invalidEntry = true;
    }
  }
  const proxies = record.proxies ?? (record.proxy !== undefined ? [record.proxy] : null);
  if (Array.isArray(proxies)) {
    for (const name of proxies) {
      const k = safeChildKey(bin, name);
      if (k) files.add(k);
    }
  }

  const expectedExe = path.join(bin, path.basename(CLIENT));
  const schemaValid = !Object.hasOwn(record, 'schema') || record.schema === undefined || record.schema === 3;
  const targetsValid = hasMatchingAbsoluteTargets(record, expectedExe, bin);
  const loaderValid =
    !invalidEntry &&
    record.backend === 'rtx40mfg' &&
    Array.isArray(proxies) &&
    proxies.length > 0 &&
    proxies.every((name) => name === PROXY) &&
    isPlainObject(record.hashes) &&
    isSha256(proxyHash) &&
    record.hashes[PROXY] === proxyHash;

  if (!schemaValid || !targetsValid) {
    return { ...receipt, status: 'invalid',
      reason: 'RTXManager 加载器记录的格式版本或目标游戏路径不匹配。请先在 RTXManager 中修复或还原后重试。' };
  }
  if (!loaderValid) {
    return { ...receipt, status: 'other-loader',
      reason: 'RTXManager 的加载器记录与当前 version.dll 不匹配，或使用了其他加载器。请先在 RTXManager 中还原该方案。' };
  }
  return { ...receipt, status: 'valid', valid: true,
    reason: 'RTXManager 正在管理加载器及其配置。请先在 RTXManager 中还原对应组件，再用 NeuralFrame 安装。' };
}

function readModelReceipt(bin) {
  const receipt = readReceipt(bin, MODEL_RECEIPT, [MODEL, CONTROL, MOD_CONTROL]);
  if (!receipt.record) return receipt;
  const { record } = receipt;
  const modelPath = journal.safePath(bin, MODEL);
  const originalPath = journal.safePath(bin, MODEL_ORIGINAL);
  const expectedExe = path.join(bin, path.basename(CLIENT));
  const valid =
    record.schema === 1 &&
    typeof record.game === 'string' &&
    typeof record.directory === 'string' &&
    hasMatchingAbsoluteTargets(record, expectedExe, bin) &&
    isSha256(record.installed) &&
    hasDigest(modelPath, record.installed) &&
    [record.previous, record.original].every((value) => value == null || isSha256(value)) &&
    (!record.original || hasDigest(originalPath, record.original));

  if (!valid) {
    return { ...receipt, status: 'invalid', record: null, receiptHash: null,
      reason: 'RTXManager 的模型归属记录无效或与当前文件不匹配。请先在 RTXManager 中修复或还原后重试。' };
  }
  return { ...receipt, status: 'valid', valid: true,
    reason: 'RTXManager 正在管理神经渲染模型及其配置。请先在 RTXManager 中还原对应组件，再用 NeuralFrame 安装。' };
}

function inspectOwnership(bin, proxyHash) {
  const engine = readEngineReceipt(bin, proxyHash);
  const model = readModelReceipt(bin);
  const signedRtxProxy = isSha256(proxyHash) && RTX_PROXY_HASHES.has(proxyHash);
  const signedProxyFiles = new Set();
  if (signedRtxProxy) addFileKeys(signedProxyFiles, bin, [PROXY, CONTROL, UI_CONFIG, MOD_CONTROL, MOD_UI_CONFIG]);
  const allFiles = new Set([...engine.files, ...model.files, ...signedProxyFiles]);

  return {
    bin,
    proxyHash: proxyHash || null,
    engine,
    model,
    signedRtxProxy,
    signedProxyFiles,
    allFiles,
    ownerFor(file, { proxyTrackedByNeuralFrame = false } = {}) {
      const k = key(file);
      const inEngine = engine.files.has(k);
      const inModel = model.files.has(k);
      if (inEngine && inModel) {
        return {
          owner: 'both',
          engine,
          model,
          reason: `${engine.reason}\n${model.reason}`
        };
      }
      if (inEngine) return { owner: 'engine', engine, reason: engine.reason };
      if (inModel) return { owner: 'model', model, reason: model.reason };
      if (signedRtxProxy && !proxyTrackedByNeuralFrame && signedProxyFiles.has(k)) {
        return {
          owner: 'signed-proxy',
          reason: '检测到 RTXManager 独立加载器 version.dll，找不到 NeuralFrame 的历史安装记录。请先在 RTXManager 中还原后再应用。'
        };
      }
      return null;
    }
  };
}

function readActiveManifestSafe(dir) {
  const manifestPath = path.join(apply.backupRoot(dir), 'manifest.json');
  let stat;
  try {
    stat = lstatOrNull(manifestPath);
  } catch {
    return null;
  }
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return isPlainObject(manifest) ? manifest : null;
  } catch {
    return null;
  }
}

function isValidLegacyManifest(dir, manifest, exe) {
  if (!isPlainObject(manifest)) return false;
  if (manifest.version !== 1 || manifest.route !== 'wuwa-proxy') return false;
  if (!Array.isArray(manifest.added) || !Array.isArray(manifest.replaced)) return false;
  if (typeof manifest.game?.exe !== 'string' || !manifest.game.exe.length) return false;
  if (manifest.backupPrefix && !/^originals\/[a-f0-9-]+$/.test(manifest.backupPrefix)) return false;
  const manifestExe = safeResolveInDir(dir, manifest.game.exe);
  return Boolean(manifestExe && key(manifestExe) === key(exe));
}

function findTrackedEntry(dir, manifest, targetPath) {
  const targetKey = key(targetPath);
  const added = manifest.added.some((rel) => {
    const resolved = safeResolveInDir(dir, rel);
    return resolved && key(resolved) === targetKey;
  });
  const replacedItem = manifest.replaced.find((item) => {
    const resolved = safeResolveInDir(dir, item?.rel);
    return resolved && key(resolved) === targetKey;
  }) || null;
  return { added, replacedItem };
}

function verifyBackupDigest(dir, manifest, item, expected) {
  if (!item || !isSha256(expected)) return false;
  if (item.originalSha256 !== undefined && item.originalSha256 !== expected) return false;
  let backup;
  try {
    backup = apply.originalPath(dir, manifest, item.rel);
  } catch {
    return false;
  }
  return hasDigest(backup, expected);
}

function hasValidOriginalBackup(dir, manifest, item) {
  if (!item) return false;
  let backup;
  try {
    backup = apply.originalPath(dir, manifest, item.rel);
  } catch {
    return false;
  }
  if (!isRegularFile(backup)) return false;
  if (item.originalSha256 !== undefined) return hasDigest(backup, item.originalSha256);
  return true;
}

function checkLegacySwap(dir, manifest, manifestValid, targetA, targetB, swap, keys, extraCheck) {
  const unlinked = { linked: false, currentMatches: false, brokenBackup: false };
  if (!manifestValid || !isPlainObject(swap)) return unlinked;
  const beforeA = swap[keys.beforeA];
  const beforeB = swap[keys.beforeB];
  const afterA = swap[keys.afterA];
  const afterB = swap[keys.afterB];
  if (![beforeA, beforeB, afterA, afterB].every(isSha256)) return unlinked;
  const entryA = findTrackedEntry(dir, manifest, targetA);
  const entryB = findTrackedEntry(dir, manifest, targetB);
  if (entryA.added || entryB.added || !entryA.replacedItem || !entryB.replacedItem ||
      (extraCheck && !extraCheck(swap))) return unlinked;

  // Restore only intact pairs. Preserve an externally changed pair, but
  // report damage when the installed pair is intact and its backup is not.
  const currentMatches = hasDigest(targetA, afterA) && hasDigest(targetB, afterB);
  const linked =
    verifyBackupDigest(dir, manifest, entryA.replacedItem, beforeA) &&
    verifyBackupDigest(dir, manifest, entryB.replacedItem, beforeB);
  return { linked, currentMatches, brokenBackup: currentMatches && !linked };
}

function inspectLegacyLinkage(dir, root, manifest, bin, ownership) {
  const exe = journal.safePath(root, CLIENT);
  const manifestValid = isValidLegacyManifest(dir, manifest, exe);
  const proxyPath = journal.safePath(bin, PROXY);
  const engineReceiptPath = journal.safePath(bin, ENGINE_RECEIPT);
  const modelPath = journal.safePath(bin, MODEL);
  const modelReceiptPath = journal.safePath(bin, MODEL_RECEIPT);
  const controlPath = journal.safePath(bin, CONTROL);

  const proxy = checkLegacySwap(
    dir, manifest, manifestValid, proxyPath, engineReceiptPath,
    manifest?.rtxProxySwap,
    { beforeA: 'proxyBefore', beforeB: 'receiptBefore', afterA: 'proxyAfter', afterB: 'receiptAfter' },
    (swap) => !manifest.mfgLoader || manifest.mfgLoader.sha256 === swap.proxyAfter
  );

  const model = checkLegacySwap(
    dir, manifest, manifestValid, modelPath, modelReceiptPath,
    manifest?.rtxModelSwap,
    { beforeA: 'modelBefore', beforeB: 'receiptBefore', afterA: 'modelAfter', afterB: 'receiptAfter' }
  );

  const controlEntry = manifestValid ? findTrackedEntry(dir, manifest, controlPath) : { added: false, replacedItem: null };
  const controlPresent = isRegularFile(controlPath);
  const hasControlHashProp = Boolean(manifest && Object.hasOwn(manifest, 'rtxControlHash') && manifest.rtxControlHash !== undefined);
  const controlHashValid = isSha256(manifest?.rtxControlHash);
  const controlMatches = controlHashValid && hasDigest(controlPath, manifest.rtxControlHash);
  const controlBackupOk = hasValidOriginalBackup(dir, manifest, controlEntry.replacedItem);
  const controlTrackedValid =
    (controlEntry.added && !controlEntry.replacedItem) ||
    (!controlEntry.added && Boolean(controlEntry.replacedItem) && controlBackupOk);

  const proxyEntry = manifestValid ? findTrackedEntry(dir, manifest, proxyPath) : { added: false, replacedItem: null };
  const engineReceiptEntry = manifestValid ? findTrackedEntry(dir, manifest, engineReceiptPath) : { added: false, replacedItem: null };
  const proxyHash = ownership?.proxyHash;
  const proxyControlOnlyEligible = Boolean(
    manifestValid &&
    !manifest?.rtxProxySwap &&
    ownership?.engine.present &&
    ownership.engine.valid &&
    !proxyEntry.added &&
    !proxyEntry.replacedItem &&
    !engineReceiptEntry.added &&
    !engineReceiptEntry.replacedItem &&
    isSha256(manifest.mfgLoader?.sha256) &&
    isSha256(proxyHash) &&
    manifest.mfgLoader.sha256 === proxyHash &&
    controlHashValid &&
    controlTrackedValid
  );
  const proxyControlOnly = {
    linked: proxyControlOnlyEligible && controlMatches,
    externalChanged: proxyControlOnlyEligible && !controlMatches
  };
  const proxyTrackedByNeuralFrame = Boolean(
    manifestValid && (
      (proxy.linked && proxy.currentMatches && (!ownership?.engine.present || ownership.engine.valid)) ||
      (!ownership?.engine.present && proxyEntry.added && !proxyEntry.replacedItem && isSha256(proxyHash) && manifest.mfgLoader?.sha256 === proxyHash)
    )
  );

  return {
    proxy,
    proxyControlOnly,
    model,
    control: {
      present: controlPresent,
      hasHashProp: hasControlHashProp,
      hashValid: controlHashValid,
      trackedValid: controlTrackedValid,
      matches: Boolean(controlMatches)
    },
    proxyTrackedByNeuralFrame
  };
}

function conflictMessageForFile(rel, ownerInfo) {
  if (!ownerInfo) return null;
  if (ownerInfo.owner === 'both') {
    return `RTXManager 的加载器和模型都在使用 ${rel}。请先在 RTXManager 中还原这两项。`;
  }
  if (ownerInfo.owner === 'signed-proxy') {
    return `${rel} 属于 RTXManager 独立加载器。${ownerInfo.reason}`;
  }
  const receipt = ownerInfo.owner === 'engine' ? ownerInfo.engine : ownerInfo.model;
  if (receipt.status === 'invalid' || receipt.status === 'unreadable' || receipt.status === 'other-loader') {
    return `为保护 ${rel}，已停止写入。${receipt.reason}`;
  }
  return `${rel} 由 RTXManager 管理。请先在 RTXManager 中还原对应组件后重试。`;
}

module.exports = {
  CLIENT,
  PROXY,
  CONTROL,
  UI_CONFIG,
  MOD_FOLDER,
  MOD_CONTROL,
  MOD_UI_CONFIG,
  ENGINE_RECEIPT,
  MODEL,
  MODEL_RECEIPT,
  RTX_PROXY_HASH,
  RTX_PROXY_171_HASH,
  RTX_PROXY_172_HASH,
  receiptUnchanged,
  lstatOrNull,
  isRegularFile,
  hasDigest,
  readEngineReceipt,
  readModelReceipt,
  inspectOwnership,
  readActiveManifestSafe,
  inspectLegacyLinkage,
  conflictMessageForFile
};
