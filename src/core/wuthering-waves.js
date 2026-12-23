'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const { fs, active: previewState } = require('./preview-fs');
const pe = require('./pe');
const journal = require('./file-journal');
const apply = require('./apply');
const models = require('./neural-models');
const profileAdapter = require('./wuwa-profile');
const ini = require('./feeder-config');
const rtx = require('./wuwa-rtx-ownership');
const cfgPaths = require('./mfg-config-paths');

const {
  CLIENT,
  PROXY,
  CONTROL,
  UI_CONFIG,
  MOD_CONTROL,
  MOD_UI_CONFIG,
  ENGINE_RECEIPT,
  MODEL,
  MODEL_RECEIPT,
  RTX_PROXY_HASH,
  RTX_PROXY_171_HASH,
  RTX_PROXY_172_HASH,
  hasDigest
} = rtx;
const INDEX = 'LocalGameResources.json';
const runtime = () => require('./mfg-manager').MFG_UNLOCKERS.asiPlugin;
const fail = (message) => Object.assign(new Error(message), { code: 'errWutheringWaves' });
const digest = (file, algorithm = 'sha256') =>
  crypto.createHash(algorithm).update(fs.readFileSync(file)).digest('hex');
const key = (p) => path.resolve(p).toLowerCase();

function gameRoot(dir, exe) {
  const candidates = [dir, path.join(dir, 'Wuthering Waves Game')];
  if (exe && /[\\/]Client[\\/]Binaries[\\/]Win64[\\/]Client-Win64-Shipping\.exe$/i.test(exe))
    candidates.push(path.resolve(path.dirname(exe), '../../..'));
  return candidates.find(
    (root) => fs.existsSync(path.join(root, 'Wuthering Waves.exe')) && fs.existsSync(path.join(root, CLIENT))
  );
}

function resourceList(text) {
  const { resource } = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!Array.isArray(resource) || !resource.length) throw Error('Missing resource list');
  return resource;
}

function resources(root) {
  const indexFile = journal.safePath(root, INDEX);
  let text;
  try { text = fs.readFileSync(indexFile, 'utf8'); }
  catch (error) {
    // Some distribution channels do not ship Kuro's launcher manifest. Only
    // a missing file permits additive deployment; unreadable files never do.
    if (error.code === 'ENOENT') return null;
    throw fail('无法读取鸣潮资源清单，请检查文件权限；未修改游戏文件。');
  }
  try {
    const resource = resourceList(text);
    const entries = new Map();
    for (const item of resource) {
      const rel = item.dest?.replace(/\\/g, '/');
      if (
        !rel ||
        rel.startsWith('/') ||
        /:/.test(rel) ||
        rel.split('/').includes('..') ||
        !/^[a-f\d]{32}$/i.test(item.md5) ||
        !(Number.isSafeInteger(item.size) && item.size >= 0)
      )
        throw Error();
      entries.set(key(path.join(root, rel)), item);
    }
    return entries;
  } catch {
    throw fail('鸣潮资源清单格式无效，无法确认受保护文件；请用对应渠道启动器校验游戏。');
  }
}

function addonPaths(root) {
  const bin = path.dirname(path.join(root, CLIENT));
  return new Set([PROXY, CONTROL, MOD_CONTROL, MODEL, 'MFG-Unlocker-LICENSE.txt', MODEL_RECEIPT, UI_CONFIG, MOD_UI_CONFIG, ENGINE_RECEIPT]
    .map(name => key(path.join(bin, name))));
}

function identifyEngine(hash, manifest, userDataDir) {
  if (!hash) return null;
  const engines = require('./engine-packages');
  let identity = engines.identify('mfg-universal', hash, userDataDir);
  if (hash === RTX_PROXY_172_HASH) {
    const {version, capabilities} = engines.byVersion('mfg-universal','1.7.2');
    identity = {verified:true, compatible:true, recommended:false, version, capabilities:{...capabilities}};
  }
  if (!identity?.verified) {
    const signed = hash === RTX_PROXY_HASH || hash === RTX_PROXY_171_HASH;
    if (hash !== runtime().sha256 && !signed) return null;
    const newer = hash === RTX_PROXY_171_HASH;
    identity = { verified: true, compatible: true,
      version: newer ? '1.7.1.177' : signed ? '1.7.0.1145' : runtime().version,
      recommended: false, capabilities: { neuralStrengths: true, neuralPresets: newer,
        dx11NeuralRendering: newer, diagnosticLogging: newer } };
  }
  const saved = manifest?.route === 'wuwa-proxy' && manifest.mfgLoader?.sha256 === hash ? manifest.mfgLoader : null;
  return { ...identity, sha256: hash, packageId: saved?.packageId ?? null };
}

// Use the same local, upstream and legacy fingerprints as the installed proxy scan.
function matchesStandaloneEngine(engine, userDataDir) {
  if (engine?.component !== 'mfg-universal' || !engine.verified || !engine.compatible ||
      typeof engine.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(engine.sha256) ||
      typeof engine.version !== 'string' || !/^(?:1\.[78]\.(?:0|[1-9]\d*))(?:\.\d+)?$/.test(engine.version)) return false;
  const identified = identifyEngine(engine.sha256, null, userDataDir);
  return !!identified?.compatible && (engine.version === identified.version ||
    engine.version.split('.').slice(0, 3).join('.') === identified.version);
}

function engineReceiptRecord(file, hash) {
  const receipt = rtx.readEngineReceipt(path.dirname(path.dirname(file)), hash);
  if (!receipt.present || receipt.status === 'unreadable')
    throw fail('无法读取 RTXManager 加载器归属记录。已保留现有文件。');
  if (!receipt.valid) throw fail(receipt.reason);
  return receipt.record;
}

function allowEnginePair(bin, proxyHash, receiptHash) {
  const state = previewState();
  if (state) state.wuwaEnginePair = new Map([
    [key(path.join(bin, PROXY)), proxyHash], [key(path.join(bin, ENGINE_RECEIPT)), receiptHash]
  ]);
}

function allowControlWrite(controlFile, nextHash) {
  const state = previewState();
  if (state) {
    if (!state.wuwaControlWrites) state.wuwaControlWrites = new Map();
    state.wuwaControlWrites.set(key(controlFile), nextHash);
  }
}

function allowDiagnosticWrite(uiFile, nextHash) {
  const state = previewState();
  if (state) {
    if (!state.wuwaDiagnosticWrites) state.wuwaDiagnosticWrites = new Map();
    state.wuwaDiagnosticWrites.set(key(uiFile), nextHash);
  }
}

function fileHashOrNull(file) {
  if (!rtx.isRegularFile(file)) return null;
  try { return require('./runtime-components').digest(file); } catch { return null; }
}

// An unreadable control or menu is not a vacant migration slot. Stop before
// planning any writes and keep the distinction between absence and a read error.
function configBytes(file) {
  const menu = path.basename(file) === UI_CONFIG;
  const limit = menu ? 65536 : 4096;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) throw Error();
    const bytes = fs.readFileSync(file);
    if (bytes.length !== stat.size) throw Error();
    return bytes;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw fail(menu ? '无法读取现有的独立加载器界面设置；已保留 RTX40MFG-UI.ini。' : '无法读取现有的 RTXMFG 配置。');
  }
}

function configHashOrNull(file) {
  const bytes = configBytes(file);
  return bytes === null ? null : crypto.createHash('sha256').update(bytes).digest('hex');
}

function fileStamp(file) {
  const st = rtx.lstatOrNull(file);
  if (!st || !st.isFile() || st.isSymbolicLink()) return null;
  return `${st.size}|${st.mtimeMs}|${st.ctimeMs}|${st.ino ?? ''}`;
}

function proxyHashSafe(bin) {
  return fileHashOrNull(path.join(bin, PROXY));
}

function engineReceiptUpdate(dir, bin, manifest, hash, nextHash) {
  const receipt = rtx.readEngineReceipt(bin, hash);
  const previous = manifest.rtxProxySwap;
  if (!receipt.present && !previous) return null;
  if (!previous)
    throw fail(receipt.reason || '检测到 RTXManager 管理的加载器归属记录，请重新预览或先在 RTXManager 中还原。');
  if (!receipt.present || !receipt.valid ||
      previous.proxyAfter !== hash || previous.receiptAfter !== receipt.receiptHash)
    throw fail('RTXManager 加载器或归属记录已变化，请刷新游戏配置后再应用。');
  for (const [target, expected] of [[path.join(bin, PROXY), previous.proxyBefore], [receipt.path, previous.receiptBefore]]) {
    const backup = apply.originalPath(dir, manifest, path.relative(dir, target));
    if (manifest.added.some(rel => key(path.join(dir, rel)) === key(target)) || !hasDigest(backup, expected))
      throw fail('现有备份与 RTXManager 的加载器不匹配，请先还原 NeuralFrame 的上次部署。');
  }
  if (nextHash === hash) return null;
  const json = JSON.stringify({ ...receipt.record, hashes: { ...receipt.record.hashes, [PROXY]: nextHash } }, null, 2);
  return { file: receipt.path, json, expected: receipt.receiptHash, swap: { proxyBefore: previous.proxyBefore, receiptBefore: previous.receiptBefore,
    proxyAfter: nextHash, receiptAfter: crypto.createHash('sha256').update(json).digest('hex') } };
}

function trackedAddon(manifest, dir, file) {
  return manifest?.route === 'wuwa-proxy' && [
    ...(manifest.added || []), ...(manifest.replaced || []).map(item => item.rel)
  ].some(rel => key(journal.safePath(dir, rel)) === key(file));
}

// An older install can leave a second copy beside the executable. Only paths
// listed by the launcher describe the game's own stack, including after updates.
let lastRuntimeIndex;
async function inspectNativeStack(root) {
  try {
    const index = journal.safePath(root, INDEX);
    const stat = await fs.promises.stat(index);
    const stamp = [index, stat.size, stat.ctimeMs, stat.mtimeMs].join('|');
    let paths = lastRuntimeIndex?.stamp === stamp ? lastRuntimeIndex.paths : null;
    if (!paths) {
      const list = resourceList(await fs.promises.readFile(index, 'utf8'));
      paths = list.map(item => item.dest).filter(rel => typeof rel === 'string' &&
        /(?:^|[\\/])(?:nvngx_dlssg?|sl\.(?:interposer|common))\.dll$/i.test(rel) &&
        !/(?:^|[\\/])win32[\\/]/i.test(rel));
      lastRuntimeIndex = { stamp, paths };
    }

    const files = new Map();
    for (const rel of paths) {
      const file = journal.safePath(root, rel.replace(/\\/g, '/'));
      const name = path.basename(file).toLowerCase();
      if (files.has(name) || !fs.existsSync(file) || pe.getBitness(file) === 32) continue;
      files.set(name, { rel, version: pe.getFileVersion(file) });
    }
    return { indexAvailable: true, sr: files.get('nvngx_dlss.dll'), fg: files.get('nvngx_dlssg.dll'),
      streamline: files.get('sl.interposer.dll') || files.get('sl.common.dll') };
  } catch (error) {
    return { indexAvailable: false, ...(error.code === 'ENOENT' ? { indexMissing: true } : {}) };
  }
}

function matchesResource(file, item) {
  return (
    fs.existsSync(file) &&
    fs.statSync(file).size === item.size &&
    digest(file, 'md5') === item.md5.toLowerCase()
  );
}

function rtxFiles(bin) {
  return rtx.inspectOwnership(bin, proxyHashSafe(bin)).allFiles;
}

// RTXManager serializes writes with a Win32 mutex keyed by the client directory.
// Hold the same mutex from confirmation-time reinspection through journal commit.
async function withRtxLock(dir, work) {
  const root = gameRoot(dir, path.join(dir, path.basename(CLIENT)));
  if (process.platform !== 'win32' || !root) return work();
  const bin = path.dirname(path.join(root, CLIENT));
  if (!fs.existsSync(path.join(bin, MODEL_RECEIPT)) && !fs.existsSync(path.join(bin, ENGINE_RECEIPT)))
    return work();
  return withRtxDirectoryLock(bin, work, fail);
}
async function withRtxDirectoryLock(bin, work, lockError) {
  const id = crypto.createHash('sha256').update(key(bin)).digest('hex');
  const script = [
    "$ErrorActionPreference='Stop'",
    `$m=[Threading.Mutex]::new($false,'Local\\RTXFG-v3-${id}')`,
    'try { $held=$m.WaitOne(0) } catch [Threading.AbandonedMutexException] { $held=$true }',
    'if (!$held) { exit 2 }',
    "try { [Console]::WriteLine('locked'); [Console]::Out.Flush(); [void][Console]::In.ReadLine() } finally { $m.ReleaseMutex(); $m.Dispose() }"
  ].join('; ');
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const child = require('node:child_process').spawn(shell, ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = require('node:events').once(child, 'close').then(([code]) => code, () => -1);
  const timer = setTimeout(() => child.kill(), 15000);
  let output;
  try {
    output = require('node:readline').createInterface({input:child.stdout});
    const {value, done} = await output[Symbol.asyncIterator]().next();
    if (value === 'locked') {
      clearTimeout(timer);
      return await work();
    }
    // A helper that printed an unexpected line may be waiting for stdin.
    // Only wait for an exit code here if stdout has already closed.
    if (done && await closed === 2) throw lockError('RTXManager 正在操作此游戏，请等它完成后再应用。');
    throw lockError('未能取得 RTXManager 的游戏写入锁。');
  } finally {
    output?.close();
    child.stdin?.end();
    await closed;
    clearTimeout(timer);
  }
}

// Permit only the two exact outputs of a validated RTXManager model switch.
// The final component plan can include other installers in the same transaction.
function allowModelPair(bin, modelHash, receiptHash) {
  const state = previewState();
  if (state) state.wuwaModelPair = new Map([
    [key(path.join(bin, MODEL)), modelHash],
    [key(path.join(bin, MODEL_RECEIPT)), receiptHash]
  ]);
}

function modelReceiptUpdate(dir, bin, manifest, nextHash) {
  const receipt = rtx.readModelReceipt(bin);
  const model = journal.safePath(bin, MODEL);
  const previous = manifest.rtxModelSwap;
  if (!receipt.present && !previous) return null;
  if (!previous)
    throw fail(receipt.reason || '检测到 RTXManager 管理的神经渲染模型归属记录，请重新预览或先在 RTXManager 中还原。');
  if (!receipt.present || !receipt.valid ||
      previous.modelAfter !== receipt.record.installed || previous.receiptAfter !== receipt.receiptHash)
    throw fail('RTXManager 模型或归属记录已变化，请刷新游戏配置后再应用。');
  for (const [target, expected] of [[model, previous.modelBefore], [receipt.path, previous.receiptBefore]]) {
    const rel = path.relative(dir, target);
    const backup = apply.originalPath(dir, manifest, rel);
    if (manifest.added.some(item => key(path.join(dir, item)) === key(target)) || !hasDigest(backup, expected))
      throw fail('现有备份与 RTXManager 的模型不匹配，请先还原 NeuralFrame 的上次部署。');
  }
  // A duplicate local source is not another model switch. Keep the original
  // previous-model chain and the receipt's exact bytes on a repeated apply.
  if (nextHash === receipt.record.installed) return null;
  // Match RTXManager's own switch format, retaining its original.dll chain.
  const json = JSON.stringify({ ...receipt.record, previous: receipt.record.installed, installed: nextHash }, null, 2);
  const swap = { modelBefore: previous.modelBefore, receiptBefore: previous.receiptBefore, modelAfter: nextHash,
    receiptAfter: crypto.createHash('sha256').update(json).digest('hex') };
  return { file: receipt.path, json, expected: receipt.receiptHash, swap };
}

// Rebuild these pairs from the live, validated layout for each restore. An
// archive or an on-disk receipt must never be able to supply a copy operation.
const editedMoves = Symbol('wuwaEditedMoves');

function planEditedMove(dir, manifest, filtered, index, source, original, owned) {
  const from = key(source), to = key(original);
  if (index.has(from) || index.has(to) || owned(from) || owned(to)) return;
  const added = manifest.added.find(rel => key(path.join(dir, rel)) === from);
  const backup = manifest.replaced.find(item => key(path.join(dir, item.rel)) === to);
  if (!added || backup?.kind !== 'config' || !backup.originalSha256 ||
      manifest.replaced.some(item => key(path.join(dir, item.rel)) === from)) return;
  // The player can still be using the settings during the preview.
  const active = journal.safePath(dir, added);
  const dest = journal.safePath(dir, backup.rel);
  if (fs.existsSync(dest) || !rtx.isRegularFile(active) || fs.statSync(active).size > 65536)
    throw fail('当前配置文件已变化或过大，已停止还原并保留现场。');
  if (path.basename(active).toLowerCase() === CONTROL.toLowerCase()) readControl(active);
  else readUiSettings(active);
  const plan = { from, to, added, target: backup.rel, sha256: digest(active) };
  (filtered[editedMoves] ??= []).push(plan);
  // Keep both entries in the transaction. The normal restore verifies the
  // original, then processes the additions only after every original is safe.
  filtered.replaced.push(backup);
  filtered.added.push(added);
}

function isSharedConfig(dir, manifest, rel) {
  return Boolean(manifest[editedMoves]?.some(move => move.to === key(path.join(dir, rel))));
}

async function restoreSharedConfig(dir, manifest, rel) {
  const file = key(path.join(dir, rel));
  const move = manifest[editedMoves]?.find(item => item.from === file || item.to === file);
  if (!move) return false;
  const source = journal.safePath(dir, move.added);
  const changed = () => fail('玩家配置在还原期间已变化，已停止还原并保留现场。');
  if (!hasDigest(source, move.sha256)) throw changed();
  if (move.from === file) {
    // Let the journal remove the added copy only after checking both ends.
    if (!hasDigest(journal.safePath(dir, move.target), move.sha256)) throw changed();
    return false;
  }
  const dest = journal.safePath(dir, rel);
  if (fs.existsSync(dest)) throw changed();
  await journal.capture(dir, dest, undefined, { deferWrite: true });
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  if (!hasDigest(source, move.sha256) || fs.existsSync(dest)) throw changed();
  await journal.guardedWrite(dir, dest, () => fs.promises.copyFile(source, dest, fs.constants.COPYFILE_EXCL), true);
  if (!hasDigest(dest, move.sha256)) throw changed();
  return true;
}

// An archived NeuralFrame install can mention the very same filename that
// RTXManager subsequently installed. Its existence is no longer evidence of
// a residual NeuralFrame file. A live configuration edit retains its backup.
function restoreManifest(dir, manifest, archived, checkOriginals = false, onLog) {
  const root = gameRoot(dir, path.join(dir, manifest.game?.exe || ''));
  if (!root) return manifest;
  const bin = path.dirname(path.join(root, CLIENT));
  const ownership = rtx.inspectOwnership(bin, proxyHashSafe(bin));
  const legacy = rtx.inspectLegacyLinkage(dir, root, archived ? null : manifest, bin, ownership);
  const swap = manifest.rtxModelSwap;
  const pair = new Set([key(path.join(bin, MODEL)), key(path.join(bin, MODEL_RECEIPT))]);
  const rootControl = path.join(bin, CONTROL);
  const modControl = path.join(bin, MOD_CONTROL);
  const control = path.join(bin, manifest.mfgControlRel || CONTROL);
  const otherControl = manifest.mfgControlRel === MOD_CONTROL ? rootControl : modControl;
  const rootUi = path.join(bin, UI_CONFIG);
  const modUi = path.join(bin, MOD_UI_CONFIG);
  const uiFile = path.join(bin, manifest.mfgUiConfigRel || UI_CONFIG);
  const otherUi = manifest.mfgUiConfigRel === MOD_UI_CONFIG ? rootUi : modUi;
  const controlKey = key(control);
  const otherControlKey = key(otherControl);
  const uiKey = key(uiFile);
  const otherUiKey = key(otherUi);
  const manifestTracks = (targetKey) =>
    manifest.added.some(rel => key(path.join(dir, rel)) === targetKey) ||
    manifest.replaced.some(item => key(path.join(dir, item.rel)) === targetKey);
  const keepChangedLoader = manifest.mfgLoader && !hasDigest(path.join(bin, PROXY), manifest.mfgLoader.sha256);
  const engineSwap = manifest.rtxProxySwap;
  const enginePair = new Set([key(path.join(bin, PROXY)), key(path.join(bin, ENGINE_RECEIPT))]);
  let restoreEnginePair = false;
  if (engineSwap && !archived && manifest.route === 'wuwa-proxy' && checkOriginals) {
    if (legacy.proxy.brokenBackup)
      throw fail('RTXManager 加载器的原始备份缺失或已变化，无法还原。');
    restoreEnginePair = legacy.proxy.linked && legacy.proxy.currentMatches &&
      (!ownership.engine.present || ownership.engine.valid);
    if (restoreEnginePair) allowEnginePair(bin, engineSwap.proxyBefore, engineSwap.receiptBefore);
  }
  let restorePair = false;
  if (swap && !archived && manifest.route === 'wuwa-proxy' && checkOriginals) {
    if (legacy.model.brokenBackup)
      throw fail('RTXManager 模型的原始备份缺失或已变化，无法还原。');
    restorePair = legacy.model.linked && legacy.model.currentMatches &&
      (!ownership.model.present || ownership.model.valid);
    if (restorePair) allowModelPair(bin, swap.modelBefore, swap.receiptBefore);
    else onLog?.({ code: 'wuwaExternalModelKept', params: { file: MODEL } });
  }
  const restoreControlOnly = Boolean(
    !archived && manifest.route === 'wuwa-proxy' && checkOriginals &&
    !engineSwap && legacy.proxyControlOnly.linked &&
    (!ownership.engine.present || ownership.engine.valid)
  );
  const engineAuthorized = restoreEnginePair || restoreControlOnly;
  const controlOwner = ownership.ownerFor(control, { proxyTrackedByNeuralFrame: legacy.proxyTrackedByNeuralFrame });
  const controlBlockedByUnlinked =
    (ownership.engine.files.has(key(control)) && !engineAuthorized) ||
    (ownership.model.files.has(key(control)) && !restorePair);
  const missingLinkedPair = Boolean(
    (manifest.rtxProxySwap && !restoreEnginePair) ||
    (manifest.rtxModelSwap && !restorePair)
  );
  const keepExternalControl =
    Boolean(manifest.rtxControlHash && (archived || !hasDigest(control, manifest.rtxControlHash))) ||
    Boolean(controlOwner && (archived || controlBlockedByUnlinked || !manifest.rtxControlHash)) ||
    Boolean(!archived && missingLinkedPair);
  const directModifiedModControl = Boolean(
    !archived &&
    manifest.route === 'wuwa-proxy' &&
    manifest.wuwaModControlHash &&
    fs.existsSync(control) &&
    !hasDigest(control, manifest.wuwaModControlHash)
  );
  const stickyModifiedModControl = Boolean(
    manifest.route === 'wuwa-proxy' &&
    manifest.wuwaModControlEdited
  );
  const keepModifiedModControl = directModifiedModControl || stickyModifiedModControl;
  const keepEditedControl = Boolean(
    keepModifiedModControl && (archived || fs.existsSync(control))
  );
  const directModifiedModUi = Boolean(
    !archived &&
    manifest.route === 'wuwa-proxy' &&
    (manifest.mfgUiConfigRel === MOD_UI_CONFIG || manifest.wuwaModControlHash) &&
    manifest.wuwaDiagnosticsHash &&
    fs.existsSync(uiFile) &&
    !hasDigest(uiFile, manifest.wuwaDiagnosticsHash)
  );
  const stickyModifiedModUi = Boolean(
    manifest.route === 'wuwa-proxy' &&
    manifest.wuwaModUiEdited
  );
  const keepModifiedModUi = directModifiedModUi || stickyModifiedModUi;
  const keepEditedUi = Boolean(
    keepModifiedModUi && (archived || fs.existsSync(uiFile))
  );
  if (!archived && checkOriginals && keepEditedControl && fs.existsSync(otherControl) &&
      (manifestTracks(controlKey) || manifestTracks(otherControlKey))) {
    throw fail('同时检测到被修改的 ' + CONTROL + ' 与 ' + MOD_CONTROL + '，已停止还原以避免覆盖玩家文件；请先保留需要的一份并移走另一份。');
  }
  if (!archived && checkOriginals && keepEditedUi && fs.existsSync(otherUi) &&
      (manifestTracks(uiKey) || manifestTracks(otherUiKey))) {
    throw fail('同时检测到被修改的 ' + UI_CONFIG + ' 与 ' + MOD_UI_CONFIG + '，已停止还原以避免覆盖玩家文件；请先保留需要的一份并移走另一份。');
  }
  const keepRecreatedMigratedRoot = (file) => Boolean(
    !archived && manifest.route === 'wuwa-proxy' && (
      (manifest.mfgControlRel === MOD_CONTROL && file === key(rootControl) && fs.existsSync(rootControl)) ||
      (manifest.mfgControlRel === CONTROL && file === key(modControl) && fs.existsSync(modControl) &&
        manifest.replaced.some(item => key(path.join(dir, item.rel)) === key(modControl))) ||
      (manifest.mfgUiConfigRel === MOD_UI_CONFIG && file === key(rootUi) && fs.existsSync(rootUi)) ||
      (manifest.mfgUiConfigRel === UI_CONFIG && file === key(modUi) && fs.existsSync(modUi) &&
        manifest.replaced.some(item => key(path.join(dir, item.rel)) === key(modUi)))
    )
  );
  const uiBlockedByUnlinked =
    Boolean(ownership.engine.files.has(uiKey) && !restoreEnginePair) ||
    Boolean(ownership.signedRtxProxy && !legacy.proxyTrackedByNeuralFrame && ownership.signedProxyFiles.has(uiKey));
  const keepDiagnostics = Boolean(manifest.wuwaDiagnosticsHash && (archived || !hasDigest(uiFile, manifest.wuwaDiagnosticsHash))) ||
    keepEditedUi || uiBlockedByUnlinked;
  const isOwnedForRestore = (file) => Boolean(
    ownership.ownerFor(file, { proxyTrackedByNeuralFrame: legacy.proxyTrackedByNeuralFrame })
  );
  const keep = (rel) => {
    const file = key(path.join(dir, rel));
    if (swap && pair.has(file)) return false;
    if (engineSwap && enginePair.has(file)) return false;
    if (keepChangedLoader && file === key(path.join(bin, PROXY))) return false;
    if (keepRecreatedMigratedRoot(file)) return false;
    if (keepEditedUi && (file === uiKey || file === otherUiKey)) return false;
    if (keepEditedControl && (file === controlKey || file === otherControlKey)) return false;
    if (file === uiKey) {
      if (keepDiagnostics) return false;
      if (!archived && restoreEnginePair) return true;
    }
    if (file === controlKey) {
      if (keepExternalControl || keepModifiedModControl) return false;
      if (!archived && (engineAuthorized || restorePair)) return true;
    }
    return !isOwnedForRestore(file);
  };
  const filtered = {
    ...manifest,
    added: manifest.added.filter(keep),
    replaced: manifest.replaced.filter(
      (item) => {
        const file = key(path.join(dir, item.rel));
        if (keepRecreatedMigratedRoot(file)) return false;
        if (keepEditedUi && (file === uiKey || file === otherUiKey)) return false;
        if (keepEditedControl && (file === controlKey || file === otherControlKey)) return false;
        return keep(item.rel) || (restorePair && pair.has(file)) ||
          (restoreEnginePair && enginePair.has(file)) ||
          (!archived && !keepDiagnostics && manifest.wuwaDiagnosticsHash && file === uiKey) ||
          (!archived && !keepExternalControl && !keepModifiedModControl && manifest.route === 'wuwa-proxy' && file === controlKey);
      }
    )
  };
  if (checkOriginals && !archived) {
    const state = previewState();
    if (state && !keepDiagnostics && !keepEditedUi && manifest.wuwaDiagnosticsHash) {
      const original = filtered.replaced.find(item => key(path.join(dir, item.rel)) === uiKey);
      const added = filtered.added.some(rel => key(path.join(dir, rel)) === uiKey);
      if (original || added) allowDiagnosticWrite(uiFile, original ?
        digest(apply.originalPath(dir, manifest, original.rel)) : null);
    }
    if (state && !keepExternalControl && !keepEditedControl && (engineAuthorized || restorePair) && manifest.rtxControlHash) {
      const original = filtered.replaced.find(item => key(path.join(dir, item.rel)) === controlKey);
      const added = filtered.added.some(rel => key(path.join(dir, rel)) === controlKey);
      if (original || added) allowControlWrite(control, original ?
        digest(apply.originalPath(dir, manifest, original.rel)) : null);
    }
  }
  if (checkOriginals) {
    const index = resources(root);
    if (!index) {
      // Without the official index we cannot validate legacy runtime backups.
      // A protected deployment only owns these adjacent add-on paths.
      const allowed = addonPaths(root);
      if (manifest.route !== 'wuwa-proxy' ||
          [...filtered.added, ...filtered.replaced.map(item => item.rel)]
            .some(rel => !allowed.has(key(journal.safePath(dir, rel)))))
        throw fail('当前渠道没有鸣潮官方资源清单，无法验证旧安装的运行库备份；已停止还原，保留现有文件。');
      return filtered;
    }
    // Only return an edited config to a known first-backup path. Keep a
    // plugin-created file in place if no pre-install counterpart existed.
    if (!archived && manifest.route === 'wuwa-proxy' && !missingLinkedPair) {
      if (keepEditedControl && !keepExternalControl &&
          [CONTROL, MOD_CONTROL].includes(manifest.mfgControlRel)) {
        planEditedMove(dir, manifest, filtered, index, control, otherControl, isOwnedForRestore);
      }
      if (keepEditedUi && !uiBlockedByUnlinked &&
          [UI_CONFIG, MOD_UI_CONFIG].includes(manifest.mfgUiConfigRel)) {
        planEditedMove(dir, manifest, filtered, index, uiFile, otherUi, isOwnedForRestore);
      }
    }
    // A game update can ship a new official DLL after our original backup.
    // Preserve the launcher's current bytes even when the old backup exists.
    const needsRestore = ({ rel }) => {
      const file = journal.safePath(dir, rel),
        item = index.get(key(file));
      if (!item) return true;
      if (matchesResource(file, item)) return false;
      if (!matchesResource(apply.originalPath(dir, manifest, rel), item))
        throw fail('备份与鸣潮当前版本不匹配，请先用启动器修复，再还原补丁：' + rel);
      return true;
    };
    filtered.replaced = filtered.replaced.filter(needsRestore);
    filtered.added = filtered.added.filter((rel) => !index.has(key(journal.safePath(dir, rel))));
  }
  return filtered;
}

// Standalone component updates may only touch files outside launcher and loader ownership.
function protectedComponentFiles(root) {
  if (!root) return () => false;
  try {
    const index = resources(root), bin = path.dirname(path.join(root, CLIENT));
    if (!index) return () => true;
    const owned = rtxFiles(bin);
    owned.add(key(path.join(root, INDEX)));
    owned.add(key(path.join(bin, ENGINE_RECEIPT)));
    return file => index.has(key(file)) || owned.has(key(file));
  } catch { return () => true; }
}
// Covers classic installs and component updates as well as the graphics page.
// Restoring an older deployment may legitimately write the exact official bytes.
function checkPreview(root, dir, rows, state, kind, userDataDir) {
  const index = resources(root);
  const bin = path.dirname(path.join(root, CLIENT));
  const ownership = rtx.inspectOwnership(bin, proxyHashSafe(bin));
  const rawManifest = rtx.readActiveManifestSafe(dir);
  const legacy = rtx.inspectLegacyLinkage(dir, root, rawManifest, bin, ownership);
  const allowedAddons = !index && addonPaths(root);
  const manifest = rawManifest;
  for (const row of rows) {
    if (row.scope !== 'game' || row.action === 'keep') continue;
    const file = key(path.join(dir, row.rel)),
      item = index?.get(file);
    const source = state.entries.get(file)?.source;
    const recoveredFile = kind === 'restore' && source &&
      state.recoveredSources?.get(file) === key(source);
    const recoveredModelFile = recoveredFile &&
      [key(path.join(bin, MODEL)), key(path.join(bin, MODEL_RECEIPT))].includes(file);
    const recoveredEngineFile = recoveredFile &&
      [key(path.join(bin, PROXY)), key(path.join(bin, ENGINE_RECEIPT))].includes(file);
    const enginePairWrite = ['enhanced', 'restore'].includes(kind) &&
      typeof row.after?.sha256 === 'string' && state.wuwaEnginePair?.get(file) === row.after.sha256 &&
      [key(path.join(bin, PROXY)), key(path.join(bin, ENGINE_RECEIPT))].includes(file);
    const modelPairWrite = ['enhanced', 'restore'].includes(kind) &&
      row.action === 'replace' && state.wuwaModelPair?.get(file) === row.after?.sha256 &&
      [key(path.join(bin, MODEL)), key(path.join(bin, MODEL_RECEIPT))].includes(file);
    const controlKeys = new Set([key(path.join(bin, CONTROL)), key(path.join(bin, MOD_CONTROL))]);
    const uiKeys = new Set([key(path.join(bin, UI_CONFIG)), key(path.join(bin, MOD_UI_CONFIG))]);
    const controlWrite = ['enhanced', 'restore'].includes(kind) &&
      controlKeys.has(file) &&
      state.wuwaControlWrites?.has(file) &&
      state.wuwaControlWrites.get(file) === (row.after?.sha256 ?? null);
    const diagnosticWrite = ['enhanced', 'restore'].includes(kind) &&
      uiKeys.has(file) &&
      state.wuwaDiagnosticWrites?.has(file) &&
      state.wuwaDiagnosticWrites.get(file) === (row.after?.sha256 ?? null);
    const allowed = ['enhanced', 'restore'].includes(kind) && (
      recoveredModelFile || recoveredEngineFile || recoveredFile || enginePairWrite || modelPairWrite ||
      controlWrite || diagnosticWrite
    );
    const ownerInfo = ownership.ownerFor(file, { proxyTrackedByNeuralFrame: legacy.proxyTrackedByNeuralFrame });
    if (ownerInfo && !allowed)
      throw fail(rtx.conflictMessageForFile(row.rel, ownerInfo));
    if (file === key(path.join(bin, ENGINE_RECEIPT)) && !enginePairWrite && !recoveredEngineFile)
      throw fail('加载器归属记录只能与已验证的独立加载器一起更新。');
    if (file === key(path.join(bin, MODEL_RECEIPT)) && !modelPairWrite && !recoveredModelFile)
      throw fail('模型归属记录只能与已验证的神经渲染模型一起更新。');
    if (!index) {
      const adjacentOnly = ['enhanced', 'restore'].includes(kind) && allowedAddons.has(file);
      const knownControl = controlKeys.has(file) && !ownerInfo && inspectProxy(bin, manifest, userDataDir);
      if (!adjacentOnly || (row.action === 'replace' &&
          !trackedAddon(manifest, dir, file) && !allowed && !knownControl))
        throw fail('当前渠道没有鸣潮官方资源清单，仅支持独立加载补丁文件；禁止修改游戏原有文件：' + row.rel);
      continue;
    }
    if (!item && file !== key(path.join(root, INDEX))) continue;
    const next = state.entries.get(file);
    if (kind === 'restore') {
      if (item && next?.source && matchesResource(next.source, item)) continue;
      throw fail('备份与鸣潮当前版本不匹配，请先用启动器修复，再还原补丁：' + row.rel);
    }
    throw fail(
      '此操作会改变鸣潮启动器校验的文件：' + row.rel + '。请从“画质与补帧”应用，并清除该组件的版本覆盖。'
    );
  }
}

function readControl(file) {
  const bytes = configBytes(file);
  if (bytes === null) return { followGame: true, mode: 'follow', multiplier: 1 };
  try {
    const value = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    /* Report a configuration error without overwriting the source. */
  }
  throw fail('无法读取现有的 RTXMFG 配置。');
}

function readUiSettings(file) {
  if (!fs.existsSync(file)) return { bytes: Buffer.alloc(0), encoding: 'utf8', bom: '', text: '' };
  try {
    return cfgPaths.readUiSettings(file);
  } catch { throw fail('无法读取现有的独立加载器界面设置；已保留 RTX40MFG-UI.ini。'); }
}

function proxyHash(bin) {
  const file = path.join(bin, PROXY);
  if (!fs.existsSync(file)) return null;
  return digest(file);
}

function frameMode(settings) {
  if (settings.followGame === true) return 'follow';
  if (settings.mode === 'dynamic') return 'dynamic';
  return [2, 3, 4, 5, 6].includes(settings.multiplier) ? 'x' + settings.multiplier : 'off';
}

async function releaseDisabledDlls(dir, bin, manifest, userDataDir, keepLoader) {
  const model = path.join(bin, MODEL), proxy = path.join(bin, PROXY);
  const modelSwap = manifest.rtxModelSwap, engineSwap = !keepLoader && manifest.rtxProxySwap;
  const hashes = new Map([[key(model), modelSwap?.modelAfter || manifest.wuwaModelHash]]);
  if (!keepLoader) hashes.set(key(proxy), engineSwap?.proxyAfter || manifest.mfgLoader?.sha256);
  if (modelSwap) hashes.set(key(path.join(bin, MODEL_RECEIPT)), modelSwap.receiptAfter);
  if (engineSwap) hashes.set(key(path.join(bin, ENGINE_RECEIPT)), engineSwap.receiptAfter);
  const relevant = rel => hashes.has(key(path.join(dir, rel)));
  // Reuse the full restore's ownership checks, including both sides of an
  // RTXManager swap. Other components and their backups stay in the manifest.
  const subset = {...manifest, rtxProxySwap:engineSwap, wuwaDiagnosticsHash:undefined,
    wuwaModControlHash:undefined, wuwaModControlEdited:undefined, wuwaModUiEdited:undefined,
    added:manifest.added.filter(relevant), replaced:manifest.replaced.filter(row => relevant(row.rel))};
  const allowed = restoreManifest(dir, subset, false, true);
  // A previously removed addition needs no write, but must no longer claim a
  // future DLL dropped at the same location by a different installer.
  const missing = new Set(subset.added.filter(rel => !fs.existsSync(journal.safePath(dir, rel))));
  manifest.added = manifest.added.filter(rel => !missing.has(rel));
  const release = require('./mfg-files').release;
  for (const rel of new Set([...allowed.added, ...allowed.replaced.map(row => row.rel)])) {
    const file = journal.safePath(dir, rel);
    let installed = hashes.get(key(file));
    if (!installed && key(file) === key(model) && userDataDir) {
      // Older releases dropped the model hash on an NR-only Off. The reviewed
      // install still records the exact bytes it published at this path.
      const review = new (require('./component-review').ComponentReview)(userDataDir);
      const entry = Object.entries(review.read(dir).receipts).find(([name]) => key(path.join(dir, name)) === key(file));
      installed = entry?.[1].sha256;
    }
    const replaced = allowed.replaced.some(row => row.rel === rel);
    if (!replaced && missing.has(rel)) continue;
    if (!installed) throw fail('无法验证独立加载组件的安装指纹，请核对文件：' + rel);
    const original = replaced ? digest(apply.originalPath(dir, manifest, rel)) : null;
    await release(dir, manifest, {[rel]:{installed, original}}, rel);
  }
  if (!trackedAddon(manifest, dir, model)) {
    delete manifest.rtxModelSwap;
    delete manifest.wuwaModelHash;
  }
  if (!keepLoader && !trackedAddon(manifest, dir, proxy)) {
    delete manifest.rtxProxySwap;
    delete manifest.mfgLoader;
  }
}

function inspectProxy(bin, manifest, userDataDir) {
  const hash = proxyHash(bin);
  const engine = identifyEngine(hash, manifest, userDataDir);
  if (!engine) return null;
  const modFolder = cfgPaths.usesModFolder(engine);
  const resolvedControl = cfgPaths.resolveControlForInspect(bin, modFolder);
  const resolvedUi = cfgPaths.resolveUiConfigForInspect(bin, modFolder);
  let settings;
  let logging = false;
  try {
    settings = readControl(resolvedControl.file);
    if (engine.capabilities.diagnosticLogging && fs.existsSync(resolvedUi.file))
      logging = ini.getIni(readUiSettings(resolvedUi.file).text, 'Diagnostics', 'Logging') === '1';
  } catch {
    return null;
  }
  const mode = frameMode(settings);
  return {
    nr: settings.dlss5 === true,
    mfg: {
      installed: true,
      backend: 'wuwa-proxy',
      backendName: `MFG Unlocker ${engine.version} · version.dll`,
      version: engine.version,
      packageId: engine.packageId,
      engine,
      controlRel: resolvedControl.rel,
      ...(resolvedControl.conflict && { legacyControlConflict: resolvedControl.conflict }),
      ...(resolvedControl.pendingMigration && { pendingConfigMigration: true }),
      advanced: profileAdapter.inspectAdvanced(settings, logging),
      mode,
      multiplier: mode.startsWith('x') ? settings.multiplier : null,
      settings
    }
  };
}

async function configure(dir, root, scan, config, onLog) {
  const { neuralMode, mfgMode, hardwareProfile, payloadDir, gpuName, userDataDir } = config;
  let advanced;
  try { advanced = profileAdapter.validateAdvanced(config.mfgAdvanced); } catch (error) { throw fail(error.message); }
  if (config.resetNeuralTuning !== undefined && typeof config.resetNeuralTuning !== 'boolean')
    throw fail('重置神经渲染设置必须是布尔值。');
  if (config.mfgPackageId !== undefined && (typeof config.mfgPackageId !== 'string' ||
      (config.mfgPackageId !== '' && !/^[a-f0-9]{64}$/.test(config.mfgPackageId))))
    throw fail('独立加载器版本选择无效。');
  if (
    (neuralMode !== undefined && !['off', 'legacy', 'latest_compatible'].includes(neuralMode)) ||
    (mfgMode !== undefined && !['off', 'x2', 'x3', 'x4', 'x5', 'x6', 'dynamic', 'follow'].includes(mfgMode))
  )
    throw fail('不支持此渲染模式或补帧倍率。');
  const enableNr = !!neuralMode && neuralMode !== 'off',
    enableFg = !!mfgMode && mfgMode !== 'off';
  if (enableNr) require('./install-guards').assertNeuralGpu(config.nvidiaPresent);
  // These controls select DLSS-G. Standalone XeMFG uses its own provider,
  // frame count and dynamic settings in an externally configured loader.
  if (enableFg && config.nvidiaPresent === false) throw fail('鸣潮独立加载器的 NVIDIA DLSS-G 设置需要 NVIDIA 显卡。');
  const exe = journal.safePath(dir, path.relative(dir, path.join(root, CLIENT)));
  if (key(exe) !== key(scan.chosen.path)) throw fail('请将鸣潮的目标程序设为 Client-Win64-Shipping.exe。');
  const targetIssue = require('../shared/install-routes').standaloneTargetIssue(scan.chosen);
  if ((enableNr || enableFg) && targetIssue) throw fail(targetIssue);
  const bin = path.dirname(exe),
    proxy = path.join(bin, PROXY),
    rootControl = path.join(bin, CONTROL),
    modControl = path.join(bin, MOD_CONTROL),
    rootUiFile = path.join(bin, UI_CONFIG),
    modUiFile = path.join(bin, MOD_UI_CONFIG),
    model = path.join(bin, MODEL);
  const index = resources(root);
  const rawManifest = rtx.readActiveManifestSafe(dir);
  const manifest = apply.beginManifest(dir, exe, scan.chosen.api);
  if (manifest.route && manifest.route !== 'wuwa-proxy')
    throw fail('鸣潮仍有旧部署记录，请先在 NeuralFrame 中还原原始文件，再应用独立加载配置。');
  const licenseDest = path.join(bin, 'MFG-Unlocker-LICENSE.txt');
  for (const file of [proxy, rootControl, modControl, model, licenseDest, rootUiFile, modUiFile]) {
    journal.safePath(dir, path.relative(dir, file));
    if (index?.has(key(file))) throw fail('加载位置属于鸣潮官方资源：' + path.basename(file));
  }
  const hash = proxyHash(bin);
  const ownership = rtx.inspectOwnership(bin, hash);
  const legacy = rtx.inspectLegacyLinkage(dir, root, rawManifest, bin, ownership);
  const proxyAllowed = legacy.proxy.linked || legacy.proxyControlOnly.linked;
  const control = cfgPaths.resolveControlForInspect(bin, false).file;
  if (ownership.engine.present && !proxyAllowed) {
    if (legacy.proxyControlOnly.externalChanged)
      throw fail('RTXMFG-Universal.json 已被外部工具修改。已保留当前文件，请刷新游戏配置或先还原后再应用。');
    throw fail(ownership.engine.reason);
  }
  if (ownership.model.present && !legacy.model.linked)
    throw fail(ownership.model.reason);
  if (ownership.signedRtxProxy && !legacy.proxyTrackedByNeuralFrame && !legacy.proxyControlOnly.linked)
    throw fail(ownership.ownerFor(proxy, { proxyTrackedByNeuralFrame: legacy.proxyTrackedByNeuralFrame }).reason);
  if (rawManifest?.rtxProxySwap && (!ownership.engine.present || !legacy.proxy.linked || !legacy.proxy.currentMatches || !ownership.engine.valid))
    throw fail('RTXManager 加载器或归属记录已变化，请刷新游戏配置后再应用。');
  if (rawManifest?.rtxModelSwap && (!ownership.model.present || !legacy.model.linked || !legacy.model.currentMatches || !ownership.model.valid))
    throw fail('RTXManager 模型或归属记录已变化，请刷新游戏配置后再应用。');
  const hasAnyLegacyRtxLink = legacy.proxy.linked || legacy.model.linked || legacy.proxyControlOnly.linked;
  if (hasAnyLegacyRtxLink) {
    if (legacy.control.hasHashProp && !legacy.control.hashValid)
      throw fail('RTXMFG-Universal.json 的归属摘要无效。已保留当前文件，请刷新游戏配置或先还原后再应用。');
    if (legacy.control.hashValid && !legacy.control.matches)
      throw fail('RTXMFG-Universal.json 已被外部工具修改。已保留当前文件，请刷新游戏配置或先还原后再应用。');
    if (!legacy.control.hasHashProp && legacy.control.present && !legacy.control.trackedValid)
      throw fail('RTXMFG-Universal.json 缺少归属摘要，历史安装也没有记录此文件。请先在原工具中还原后再应用。');
    if (!legacy.control.hasHashProp && legacy.control.present && ownership.ownerFor(control, { proxyTrackedByNeuralFrame: legacy.proxyTrackedByNeuralFrame }))
      throw fail('RTXMFG-Universal.json 缺少归属摘要，无法确认归属。已保留当前文件，请先还原后再应用。');
  }
  if (legacy.proxyControlOnly.linked && !legacy.proxy.linked) {
    if (config.mfgPackageId !== undefined || !hash)
      throw fail('当前旧联动仅授权修改 RTXMFG-Universal.json，不允许替换加载器 version.dll 或修改归属记录。');
    if (enableNr && !legacy.model.linked)
      throw fail('当前旧联动仅授权修改 RTXMFG-Universal.json，不允许安装或接管神经渲染模型 nvngx_dlssnr.dll。');
    if (advanced.diagnosticLogging !== undefined)
      throw fail('当前旧联动仅授权修改 RTXMFG-Universal.json，不允许修改诊断界面设置 RTX40MFG-UI.ini。');
  }
  const installedEngine = identifyEngine(hash, manifest, userDataDir);
  if (hash && !installedEngine)
    throw fail('version.dll 已被其他插件占用，请先在原管理器中还原。');
  if (!index && !hash && fs.existsSync(control) && !trackedAddon(manifest, dir, control))
    throw fail('当前渠道没有官方资源清单，且存在来源未确认的 RTXMFG 配置；已保留该文件，请先确认原加载器。');
  const disabling = neuralMode === 'off' || mfgMode === 'off';
  const missingManagedLoader = !hash && disabling && (trackedAddon(manifest, dir, model) || trackedAddon(manifest, dir, proxy));
  async function saveOffPreference() {
    const id = models.normalizeModelId(config.neuralModelId);
    if (neuralMode === 'off' && typeof id === 'string' && id && manifest.neuralRendering?.rememberedModelId !== id) {
      manifest.neuralRendering = {...manifest.neuralRendering, mode:'off', modelId:null,
        rememberedModelId:id, updatedAt:new Date().toISOString()};
      await journal.transaction(dir, () => apply.saveActiveManifest(dir, manifest));
    }
    return {ok:true, hardwareProfile};
  }
  if (!hash && !enableNr && !enableFg && !missingManagedLoader) {
    if (Object.keys(advanced).length || config.mfgPackageId !== undefined)
      throw fail('请先启用鸣潮独立加载，再应用高级设置或切换加载器版本。');
    return saveOffPreference();
  }
  const otherHook = [
    'renodx-mfgunlock.addon64',
    'renodx-dlss5.addon64',
    'renodx-dlss.addon64',
    'OptiScaler/plugins/MFGUnlocker.asi'
  ].find((name) => fs.existsSync(path.join(bin, name)));
  if (otherHook) throw fail('请先还原旧加载插件，再应用鸣潮独立加载配置：' + otherHook);
  const receipt = journal.safePath(bin, ENGINE_RECEIPT);
  if (fs.existsSync(receipt)) engineReceiptRecord(receipt, hash);
  if (hash && manifest.mfgLoader && trackedAddon(manifest, dir, proxy) && manifest.mfgLoader.sha256 !== hash)
    throw fail('现有独立加载器已被其他工具修改，请先还原或重新确认归属。');
  for (const item of index?.values() || []) {
    if (!/(?:^|[\\/])nvngx_dlssg?\.dll$/i.test(item.dest)) continue;
    if (!matchesResource(journal.safePath(root, item.dest), item))
      throw fail('鸣潮的原版 DLSS 文件已改变，请先还原旧补丁或用启动器修复：' + item.dest);
  }
  const initialControlRef = cfgPaths.resolveControlForInspect(bin, cfgPaths.usesModFolder(installedEngine));
  const settings = readControl(initialControlRef.file);
  const nr = manifest.neuralRendering;
  const preference = config.rememberNeuralModelOnly === true || (nr?.mode === 'off' && !!config.neuralModelId);
  if (preference && neuralMode === 'off' && settings.dlss5 !== true && !missingManagedLoader &&
      (nr?.mode === 'off' || (!nr && !trackedAddon(manifest,dir,model))) &&
      (mfgMode === undefined || (mfgMode === 'off' && frameMode(settings) === 'off' && (!manifest.mfg?.mode || manifest.mfg.mode === 'off'))) &&
      !Object.keys(advanced).length && config.mfgPackageId === undefined)
    return saveOffPreference();
  const bothOff = disabling && (neuralMode === undefined ? settings.dlss5 !== true : !enableNr) &&
    (mfgMode === undefined ? frameMode(settings) === 'off' : !enableFg);
  if (missingManagedLoader && !enableNr && !enableFg && !bothOff)
    throw fail('独立加载器缺失，请重新检查当前配置。');
  let chosen, modelDownload;
  if (enableNr) {
    const id =
      models.normalizeModelId(config.neuralModelId) ||
      (neuralMode === 'legacy' ? '310.8.0-RTX40' : '310.8.SF-v2');
    const installed = fs.existsSync(model) && models.inspectNeuralModelBinary(model, {fresh:true});
    chosen =
      installed?.valid &&
      models.matchesModelId(installed, id) &&
      (!config.neuralModelSha256 || installed.sha256 === config.neuralModelSha256)
        ? installed
        : models.findLocalModel(
            models.listNeuralModels({ payloadDir, userDataDir, gpuName, hardwareProfile }),
            id,
            config.neuralModelSha256
          );
    if (!chosen && id !== '310.8.SF-v2') {
      modelDownload = models.modelDownloadFor(id,config.neuralModelSha256,gpuName);
      if (!modelDownload || !config.requirePayload) throw fail('请先在模型库下载或导入所选神经渲染模型。');
    }
    if (!chosen && !config.requirePayload) throw fail('所选神经渲染模型尚未就绪。');
    if (chosen) {
      const inspected = models.inspectNeuralModelBinary(chosen.filePath, {fresh:true});
      if (!inspected.valid || inspected.sha256 !== chosen.sha256)
        throw fail('所选神经模型指纹已变化，请重新预览。');
      const compatible = models.evaluateModelGpuCompatibility(inspected, gpuName);
      if (!compatible.compatible) throw fail(compatible.reason);
    }
  }
  const indexFile = journal.safePath(root, INDEX);
  const manifestPath = path.join(apply.backupRoot(dir), 'manifest.json');
  const initial = {
    indexHash: fileHashOrNull(indexFile),
    manifestHash: fileHashOrNull(manifestPath),
    proxyHash: hash,
    licenseHash: fileHashOrNull(licenseDest),
    modelStamp: fileStamp(model),
    rootControlHash: configHashOrNull(rootControl),
    modControlHash: configHashOrNull(modControl),
    rootUiHash: configHashOrNull(rootUiFile),
    modUiHash: configHashOrNull(modUiFile)
  };
  const assertUnchangedBeforeWrite = () => {
    if (fileHashOrNull(indexFile) !== initial.indexHash ||
        fileHashOrNull(manifestPath) !== initial.manifestHash ||
        proxyHashSafe(bin) !== initial.proxyHash ||
        !rtx.receiptUnchanged(bin, ENGINE_RECEIPT, ownership.engine) ||
        !rtx.receiptUnchanged(bin, MODEL_RECEIPT, ownership.model) ||
        fileStamp(model) !== initial.modelStamp ||
        configHashOrNull(rootControl) !== initial.rootControlHash ||
        configHashOrNull(modControl) !== initial.modControlHash ||
        configHashOrNull(rootUiFile) !== initial.rootUiHash ||
        configHashOrNull(modUiFile) !== initial.modUiHash) {
      throw fail('游戏文件或归属记录在准备期间已变化，请重新预览后再应用。');
    }
  };
  if (config.requirePayload && !bothOff)
    await config.requirePayload({
      kind: 'enhanced',
      route: 'wuwa-proxy',
      config,
      reuseProxy: (!!hash && config.mfgPackageId === undefined) || !!config.mfgPackageId,
      customModel: !!chosen, modelDownload
    });
  if (enableNr && !chosen) throw fail('所选神经渲染模型尚未就绪。');
  const selectedEngine = !bothOff && (!hash || config.mfgPackageId !== undefined) ?
    await require('./engine-packages').resolve({ component: 'mfg-universal', packageId: config.mfgPackageId, userDataDir, payloadDir }) : null;
  const engine = selectedEngine || installedEngine;
  const targetModFolder = cfgPaths.usesModFolder(engine);
  const previousModFolder = cfgPaths.usesModFolder(installedEngine);
  const targetControlRel = cfgPaths.controlRelName(targetModFolder);
  const targetUiRel = cfgPaths.uiConfigRelName(targetModFolder);
  const targetControl = targetModFolder ? modControl : rootControl;
  const otherControl = targetModFolder ? rootControl : modControl;
  const targetUiFile = targetModFolder ? modUiFile : rootUiFile;
  const otherUiFile = targetModFolder ? rootUiFile : modUiFile;
  const targetControlInitialHash = targetModFolder ? initial.modControlHash : initial.rootControlHash;
  const otherControlInitialHash = targetModFolder ? initial.rootControlHash : initial.modControlHash;
  if (initial.rootControlHash !== null && initial.modControlHash !== null) {
    throw fail('同时检测到 ' + CONTROL + ' 与 ' + MOD_CONTROL + '，无法安全合并或覆盖；请先保留需要的一份并移走另一份。');
  }
  const migratingControl = otherControlInitialHash !== null && (
    (targetModFolder && (!targetControlInitialHash || previousModFolder === false)) ||
    (!targetModFolder && (!targetControlInitialHash || previousModFolder === true))
  );
  const activeSettingsSource = migratingControl
    ? otherControl
    : (targetControlInitialHash !== null ? targetControl : otherControl);
  const finalSettings = activeSettingsSource === initialControlRef.file ? settings : readControl(activeSettingsSource);
  if (targetModFolder && (ownership.engine.present || ownership.model.present || ownership.signedRtxProxy) &&
      !legacy.proxy.linked && otherControlInitialHash !== null)
    throw fail('当前 RTXManager 联动使用旧根目录配置，不支持自动迁移到 MFG-Unlocker/。请保留原版本或先在 RTXManager 中还原。');
  if (!index && otherControlInitialHash !== null && migratingControl &&
      !trackedAddon(manifest, dir, otherControl) && fs.existsSync(otherControl))
    throw fail('当前渠道没有官方资源清单，无法迁移来源未确认的旧配置文件：' + path.relative(bin, otherControl));
  const otherUiInitialHash = targetModFolder ? initial.rootUiHash : initial.modUiHash;
  const targetUiInitialHash = targetModFolder ? initial.modUiHash : initial.rootUiHash;
  if ((targetModFolder || previousModFolder === true || manifest.mfgUiConfigRel === MOD_UI_CONFIG || manifest.wuwaModUiEdited) &&
      initial.rootUiHash !== null && initial.modUiHash !== null)
    throw fail('同时检测到 ' + UI_CONFIG + ' 与 ' + MOD_UI_CONFIG + '，无法安全合并或覆盖；请先保留需要的一份并移走另一份。');
  // Keep tracking once the 1.8 layout has been used. A downgrade moves the
  // active settings back beside the executable, where the game can edit them.
  const trackModSettings = Boolean(targetModFolder || previousModFolder || manifest.wuwaModControlHash);
  const previousControlHash = manifest.mfgControlRel === MOD_CONTROL ? initial.modControlHash : initial.rootControlHash;
  const previousUiHash = manifest.mfgUiConfigRel === MOD_UI_CONFIG ? initial.modUiHash : initial.rootUiHash;
  const modControlWasEdited = manifest.wuwaModControlEdited || (manifest.wuwaModControlHash &&
    previousControlHash !== null && previousControlHash !== manifest.wuwaModControlHash);
  const modUiWasEdited = manifest.wuwaModUiEdited || ((previousModFolder || manifest.wuwaModControlHash) &&
    manifest.wuwaDiagnosticsHash &&
    previousUiHash !== null && previousUiHash !== manifest.wuwaDiagnosticsHash);
  const migrateUi = otherUiInitialHash !== null && (
    (targetModFolder && (previousModFolder === false || !targetUiInitialHash)) ||
    (!targetModFolder && previousModFolder === true)
  );
  if (!index && migrateUi && !trackedAddon(manifest, dir, otherUiFile) && fs.existsSync(otherUiFile))
    throw fail('当前渠道没有官方资源清单，无法迁移来源未确认的界面配置文件：' + path.relative(bin, otherUiFile));
  if (advanced.diagnosticLogging !== undefined && !engine?.capabilities.diagnosticLogging)
    throw fail('当前独立加载器不支持诊断日志开关，请选择已适配的 1.7.1 或更新版本。');
  if (advanced.diagnosticLogging !== undefined && !index && fs.existsSync(targetUiFile) &&
      !hash && !trackedAddon(manifest, dir, targetUiFile))
    throw fail('当前渠道没有官方资源清单，无法确认现有诊断设置的归属；已保留 ' + path.basename(targetUiFile) + '。');
  if (!index && chosen && key(chosen.filePath) !== key(model) && fs.existsSync(model) &&
      !trackedAddon(manifest, dir, model) && !fs.existsSync(path.join(bin, MODEL_RECEIPT)))
    throw fail('当前渠道没有官方资源清单，无法确认现有神经模型的归属；已保留 nvngx_dlssnr.dll，请先在原工具中还原。');
  assertUnchangedBeforeWrite();
  return journal.transaction(dir, async () => {
    assertUnchangedBeforeWrite();
    // Retain ownership across an NR-only Off while FG is still using the loader.
    if (trackedAddon(manifest, dir, model)) manifest.wuwaModelHash ||= manifest.neuralRendering?.sha256;
    if (selectedEngine && hash !== selectedEngine.sha256) {
      const source = selectedEngine.filePath;
      if (!fs.existsSync(source) || digest(source) !== selectedEngine.sha256)
        throw fail('独立加载器缺失或指纹不匹配，请重新准备 MFG Unlocker 组件。');
      const update = engineReceiptUpdate(dir, bin, manifest, hash, selectedEngine.sha256);
      if (update) {
        if (index?.has(key(update.file))) throw fail('加载器归属记录被鸣潮标记为官方资源。');
        await apply.writeTracked(manifest, dir, update.file, update.json, { kind: 'config', expectedBefore: update.expected });
      }
      await apply.copyTracked(manifest, dir, source, proxy, { kind: 'proxy', expectedBefore: initial.proxyHash });
      if (!hasDigest(proxy, selectedEngine.sha256)) throw fail('写入的独立加载器指纹与预览不一致。');
      if (update) {
        manifest.rtxProxySwap = update.swap;
        allowEnginePair(bin, update.swap.proxyAfter, update.swap.receiptAfter);
      }
      const license = selectedEngine.noticePath || (payloadDir && path.join(payloadDir, 'enhanced/mfg/licenses/MFG-Unlocker-LICENSE.txt'));
      if (license && fs.existsSync(license) && (index || !fs.existsSync(licenseDest) || trackedAddon(manifest, dir, licenseDest)))
        await apply.copyTracked(manifest, dir, license, licenseDest, { kind: 'license', expectedBefore: initial.licenseHash });
    }
    if (chosen && key(chosen.filePath) !== key(model)) {
      const update = modelReceiptUpdate(dir, bin, manifest, chosen.sha256);
      if (update) {
        if (index?.has(key(update.file))) throw fail('模型归属记录被鸣潮标记为官方资源。');
        await apply.writeTracked(manifest, dir, update.file, update.json, { kind: 'config', expectedBefore: update.expected });
      }
      await apply.copyTracked(manifest, dir, chosen.filePath, model, {
        kind: 'runtime',
        newVersion: chosen.version
      });
      manifest.wuwaModelHash = chosen.sha256;
      if (update) {
        if (!hasDigest(model, chosen.sha256)) throw fail('写入的神经模型指纹与预览不一致。');
        manifest.rtxModelSwap = update.swap;
        allowModelPair(bin, update.swap.modelAfter, update.swap.receiptAfter);
      }
    }
    if (neuralMode !== undefined || bothOff) {
      const targetTier = config.resourceTier || hardwareProfile;
      const previous = manifest.neuralRendering;
      if (enableNr) profileAdapter.configureNeural(finalSettings, targetTier, {
        previous, resourcePreset: config.resourcePreset, autoTier: config.autoResourceTier,
        reset: config.resetNeuralTuning === true
      });
      finalSettings.dlss5 = enableNr;
      manifest.neuralRendering = {
        mode: neuralMode ?? 'off',
        modelId: chosen?.modelId || chosen?.id,
        ...(!enableNr && {rememberedModelId: models.normalizeModelId(config.neuralModelId || previous?.rememberedModelId || previous?.modelId) || null}),
        sha256: chosen?.sha256,
        hardwareProfile,
        ...(config.resourcePreset ? { resourcePreset: config.resourcePreset } : {}),
        ...(config.resourceTier ? { resourceTier: config.resourceTier } : {}),
        profileAdapterVersion: 2,
        updatedAt: new Date().toISOString()
      };
    }
    if (mfgMode !== undefined || bothOff) {
      const dynamic = { dynamicTargetFrameRate: finalSettings.dynamicTargetFrameRate,
        dynamicExperimental56: finalSettings.dynamicExperimental56 };
      Object.assign(finalSettings, mfgMode === 'follow'
        ? { followGame: true, mode: 'follow', multiplier: 1 }
        : profileAdapter.mfgSettings(mfgMode ?? 'off'));
      if (mfgMode === 'dynamic') for (const [name, value] of Object.entries(dynamic))
        if (value !== undefined) finalSettings[name] = value;
      manifest.mfg = {
        mode: mfgMode ?? 'off',
        backend: 'wuwa-proxy',
        multiplier: finalSettings.multiplier,
        hardwareProfile,
        updatedAt: new Date().toISOString()
      };
    }
    profileAdapter.configureAdvanced(finalSettings, advanced);
    if (advanced.diagnosticLogging !== undefined || migrateUi) {
      if (configHashOrNull(targetUiFile) !== targetUiInitialHash || configHashOrNull(otherUiFile) !== otherUiInitialHash)
        throw fail('RTX40MFG-UI.ini 在准备期间已变化，请重新预览后再应用。');
      // A path change alone must preserve the player's encoding and comments.
      const { bytes, text, bom, encoding } = readUiSettings(migrateUi ? otherUiFile : targetUiFile);
      let next = bytes;
      if (advanced.diagnosticLogging !== undefined) {
        if (!Buffer.from(bom + text, encoding).equals(bytes))
          throw fail('无法无损修改 RTX40MFG-UI.ini 的文件编码，已保留原文件。');
        const edited = ini.setIni(text, 'Diagnostics', 'Logging', advanced.diagnosticLogging ? '1' : '0');
        next = Buffer.from(bom + edited, encoding);
        if (next.length > 65536) throw fail('独立加载器界面设置超出 64 KiB，已保留原文件。');
      }
      await apply.writeTracked(manifest, dir, targetUiFile, next, { kind: 'config', expectedBefore: targetUiInitialHash });
      manifest.wuwaDiagnosticsHash = crypto.createHash('sha256').update(next).digest('hex');
      await apply.assertFileState(dir, targetUiFile, manifest.wuwaDiagnosticsHash);
      allowDiagnosticWrite(targetUiFile, manifest.wuwaDiagnosticsHash);
      if (migrateUi) {
        if (configHashOrNull(otherUiFile) !== otherUiInitialHash)
          throw fail('RTX40MFG-UI.ini 在迁移期间已变化，已停止迁移并保留原文件。');
        await cfgPaths.removeMigratedControl(manifest, dir, otherUiFile, otherUiInitialHash);
        allowDiagnosticWrite(otherUiFile, null);
      }
    }
    if (engine) manifest.mfgLoader = { version: engine.version, packageId: engine.packageId ?? null, sha256: engine.sha256 };
    if (bothOff && manifest.route === 'wuwa-proxy')
      await releaseDisabledDlls(dir, bin, manifest, userDataDir, finalSettings.xemfgStandalone === 1);
    if (manifest.mfg) Object.assign(manifest.mfg, manifest.mfgLoader);
    // Upstream reads at most 4096 bytes from the control file.
    if (configHashOrNull(targetControl) !== targetControlInitialHash || configHashOrNull(otherControl) !== otherControlInitialHash)
      throw fail('RTXMFG-Universal.json 在准备期间已变化，请重新预览后再应用。');
    const json = JSON.stringify(finalSettings);
    if (Buffer.byteLength(json) > 4096) throw fail('RTXMFG 配置超出加载器的 4096 字节读取上限。');
    await apply.writeTracked(manifest, dir, targetControl, json, { kind: 'config', expectedBefore: targetControlInitialHash });
    const controlHash = crypto.createHash('sha256').update(json).digest('hex');
    if (ownership.engine.present || ownership.model.present || manifest.rtxModelSwap || manifest.rtxProxySwap || manifest.rtxControlHash) {
      manifest.rtxControlHash = controlHash;
    }
    if (trackModSettings) manifest.wuwaModControlHash = controlHash;
    if (modControlWasEdited) manifest.wuwaModControlEdited = true;
    if (modUiWasEdited) manifest.wuwaModUiEdited = true;
    await apply.assertFileState(dir, targetControl, controlHash);
    allowControlWrite(targetControl, controlHash);
    if (otherControlInitialHash !== null && (migratingControl || (targetModFolder && trackedAddon(manifest, dir, otherControl)))) {
      await cfgPaths.removeMigratedControl(manifest, dir, otherControl, otherControlInitialHash);
      allowControlWrite(otherControl, null);
    }
    if (!targetModFolder) cfgPaths.removeEmptyModFolder(bin);
    manifest.mfgControlRel = targetControlRel;
    if (advanced.diagnosticLogging !== undefined || migrateUi || fs.existsSync(targetUiFile))
      manifest.mfgUiConfigRel = targetUiRel;
    else if (!fs.existsSync(targetUiFile))
      delete manifest.mfgUiConfigRel;
    manifest.route = 'wuwa-proxy';
    manifest.resourceProtection = index ? 'launcher-index' : 'adjacent-only';
    manifest.hardwareProfile = hardwareProfile;
    if (config.resourcePreset) manifest.resourcePreset = config.resourcePreset;
    await apply.saveActiveManifest(dir, manifest);
    onLog({ code: 'wuwaProxyConfigured', params: { file: PROXY } });
    return { ok: true, hardwareProfile, neuralResult: manifest.neuralRendering, mfgResult: manifest.mfg };
  });
}
module.exports = { CLIENT, gameRoot, checkPreview, protectedComponentFiles, inspectNativeStack, inspectProxy, matchesStandaloneEngine, configure, restoreManifest, isSharedConfig, restoreSharedConfig, withRtxLock, withRtxDirectoryLock };
