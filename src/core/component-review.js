'use strict';
const fs = require('fs');
const path = require('path');
const {vulkanDirectory} = require('./user-profile');
const crypto = require('crypto');
const preview = require('./preview-fs');
const pe = require('./pe');
const { digest } = require('./component-library');
const journal = require('./file-journal');
const { scanGame } = require('./scan');
const { readManifest } = require('./backend-manager');
const { componentRecordPath } = require('./component-record-path');
const { pathKey } = require('./path-key');
const { binary, isLockableFile } = require('../shared/component-files');
const { isDeployment, buildVerificationTargets, verifyDeployment, readTarget, verificationError } = require('./deployment-verification');
const { collectTargets, targetHints, withWriteChecks } = require('./target-preflight');
const { deploymentDetails } = require('./deployment-result');
const proxies = require('./reserved-proxies');
const yanyun = require('./rtxmanager-yanyun');
const key = p => path.resolve(p).toLowerCase();
const relKey = p => path.normalize(p).toLowerCase();
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const known = name => /^(nvngx|_nvngx|sl\.|libxess|amd_fidelityfx|ffx_fsr|renodx|dlss5|ReShade|OptiScaler|RTXMFG|MFGUnlocker|dxgi\.dll$|d3d\d+\.dll$|opengl32\.dll$|dinput8\.dll$|winmm\.dll$|version\.dll$)/i.test(name);
const category = name => /nvngx_dlssnr/i.test(name) ? '神经模型' : /\.addon|\.asi/i.test(name) ? '插件' : /\.(ini|cfg|jsonc?)$/i.test(name) ? '配置' : /\.(fx|fxh|png|dds)$/i.test(name) ? '着色器 / 资源' : binary(name) ? '运行库 / 加载器' : '辅助文件';
// Functional impact is what the change means for the game, not just which
// files move. Every statement is derived from the reviewed plan itself (rows,
// request kind, purposes and scopes) and is folded into the plan signature, so
// a preview never describes work that confirmation would reject.
const impactPatterns = [
  [/^nvngx_dlssnr\.dll$/, 'model', 'DLSS'],
  [/^(?:nvngx_dlssg|sl\.dlss_g)\.dll$/, 'frame-generation', 'DLSS-G'],
  [/^libxess_fg\.dll$/, 'frame-generation', 'XeSS FG'],
  [/^(?:ffx_fsr3frameinterpolation(?!_?swapchain)\w*|amd_fidelityfx_framegeneration_(?:dx12|vk))\.dll$/, 'frame-generation', 'FSR FG'],
  [/^lumenite_kernel\.fx$/, 'motion', 'LumeniteFX'],
  [/^vort_motion\.fx$/, 'motion', 'vort_Motion'],
  [/^(?:nvngx_dlss|nvngx_dlssd)\.dll$/, 'runtime', 'DLSS'],
  [/^sl\.[a-z0-9_]+\.dll$/, 'runtime', 'Streamline'],
  [/^(?:libxess|libxess_dx11)\.dll$/, 'runtime', 'XeSS'],
  [/^(?:ffx_fsr2\w*|ffx_fsr3upscaler\w*|amd_fidelityfx_(?:dx12|vk|upscaler\w*))\.dll$/, 'runtime', 'FSR'],
  [/^reshade(?:32|64)\.dll$/, 'runtime', 'ReShade'],
  [/^optiscaler\.(?:asi|dll)$/, 'runtime', 'OptiScaler'],
  [/^(?:dxgi|d3d9|d3d11|d3d12|opengl32|dinput8|winmm|version)\.dll$/, 'loader'],
];
// Files that ship as part of a known component are described by the metadata
// that component already carries, so the summary does not re-guess their role.
const componentImpact = {
  feeder: ['input', 'Feeder'],
  'renodx-nr': ['plugin', 'RenoDX'],
  'renodx-multipass': ['plugin', 'RenoDX'],
  'mfg-renodx': ['frame-generation', 'RenoDX'],
  'mfg-universal': ['frame-generation', 'MFG Unlocker'],
  localization: ['plugin', 'NeuralFrame'],
  overlay: ['plugin', 'NeuralFrame'],
  encore: ['runtime', 'RTX Encore'],
};
let componentFiles;
function definedImpact(lower) {
  if (!componentFiles) {
    const { DEFINITIONS } = require('./component-definitions');
    componentFiles = new Map();
    for (const [component, [role, provider]] of Object.entries(componentImpact))
      for (const file of DEFINITIONS[component]?.files || []) componentFiles.set(file.toLowerCase(), { role, provider });
    // Universal releases through v1.4.x shipped this older DLL name.
    componentFiles.set('rtxmfg.dll', { role: 'frame-generation', provider: 'MFG Unlocker' });
  }
  return componentFiles.get(lower) || null;
}
// A generic PE extension alone cannot identify a file's role in the game.
function impactRole(name, scope) {
  const lower = String(name).toLowerCase();
  const defined = definedImpact(lower);
  if (defined) return defined;
  for (const [pattern, role, provider] of impactPatterns)
    if (pattern.test(lower)) return provider ? { role, provider } : { role };
  if (scope === 'shared' && lower === 'installs.json') return { role: 'record' };
  // dgVoodoo writes `.conf`, which the coarse category calls an auxiliary file.
  if (/\.(?:conf|ini|cfg|jsonc?|toml|ya?ml)$/i.test(lower)) return { role: 'config' };
  if (/\.(?:fx|fxh|png|dds)$/.test(lower)) return { role: 'shader' };
  if (/\.(?:asi|addon(?:32|64)?)$/.test(lower)) return { role: 'plugin' };
  return null;
}
// A kept file was not written; purpose 'reuse' additionally says the plan
// deliberately reuses the game's own copy instead of installing one.
function impactAction(row, kind) {
  if (row.action === 'add' || row.action === 'replace')
    return ['restore', 'component-rollback'].includes(kind) ? 'restore' : 'write';
  if (row.action === 'remove') return 'remove';
  return row.purpose === 'reuse' ? 'reuse' : 'keep';
}
function impactFor(kind, rows, sharedRoot) {
  const empty = () => ({ write: 0, restore: 0, remove: 0, reuse: 0, keep: 0 });
  const counts = { game: empty(), shared: empty() }, entries = [];
  let unclassified = 0;
  for (const row of rows) {
    const action = impactAction(row, kind), outsideGame = row.scope === 'shared';
    const changesFile = row.action !== 'keep';
    // Only the manager's shared layer is cross-game. Another path outside the
    // game (settings, cache) is not a shared component and gets no claim.
    if (outsideGame && key(path.dirname(String(row.rel))) !== key(sharedRoot)) {
      if (changesFile) unclassified += 1;
      continue;
    }
    const scope = outsideGame ? 'shared' : 'game';
    counts[scope][action] += 1;
    if (action === 'keep') continue;
    const file = scope === 'game' ? row.rel : (row.name || path.basename(row.rel));
    const target = impactRole(path.basename(file), scope);
    if (!target) {
      if (changesFile) unclassified += 1;
      continue;
    }
    const info = action === 'write' || action === 'restore' ? row.after : row.before;
    entries.push({ role: target.role, scope, action, file, path: String(row.rel),
      ...(target.provider && { provider: target.provider }),
      ...(info?.version && { version: info.version }) });
  }
  const shared = counts.shared;
  // Reusing or keeping a shared file changes nothing for the other games, so
  // only actual writes, restores and removals count as a cross-game change.
  return { schema: 'neuralframe-preview-impact', version: 1, kind, entries, counts, unclassified,
    sharedChanges: shared.write + shared.restore + shared.remove };
}
const err = (code, message) => Object.assign(new Error(message), { code });
function regularFile(file) {
  const stat = fs.lstatSync(file, {throwIfNoEntry:false});
  if (!stat) return null;
  if (stat.isSymbolicLink() || !stat.isFile()) throw err('errUnsafeTarget', `目标不是普通文件：${file}`);
  return stat;
}
function fileMetadata(file, size, sha256) {
  const version = binary(file) ? pe.getFileVersion(file) : null;
  return {size, sha256, version:version && version !== '0.0.0.0' ? version : null};
}
function diskInfo(file) {
  const stat = regularFile(file);
  if (!stat) return null;
  const fd = fs.openSync(file, 'r'), h = crypto.createHash('sha256'), buf = Buffer.allocUnsafe(1024 * 1024);
  try { let n; while ((n = fs.readSync(fd, buf, 0, buf.length, null))) h.update(buf.subarray(0, n)); }
  finally { fs.closeSync(fd); }
  return fileMetadata(file, stat.size, h.digest('hex'));
}
// Previews, confirmations and version locks run on Electron's main thread.
// Yield during file reads, including the fresh digest taken after a write.
async function readDiskInfo(file) {
  const before = regularFile(file);
  if (!before) return null;
  const sha256 = await digest(file);
  const after = regularFile(file);
  if (!after || ['dev','ino','size','mtimeMs','ctimeMs'].some(field => before[field] !== after[field]))
    throw err('errPreviewChanged', `校验期间文件已变化，请重新检查：${file}`);
  return fileMetadata(file, after.size, sha256);
}
function applicationEvidence(applied) {
  if (!applied) return null;
  const exePath = applied.request?.config?.exePath || applied.request?.exePath;
  return {at:applied.at, restartRequired:!!applied.restartRequired,
    ...(typeof exePath === 'string' && {exePath})};
}
class ComponentReview {
  constructor(userData, checkDirectory, scan = scanGame, {checks, waitForFiles, confirmInstall} = {}) {
    this.root = path.join(userData, 'component-management-v1');
    this.pending = new Map();
    this.checkDirectory = checkDirectory;
    this.scan = scan;
    this.checks = checks;
    this.confirmInstall = confirmInstall;
    this.waitForFiles = waitForFiles;
    this.failures = new Map();
  }
  lastFailure(dir) { return this.failures.get(pathKey(dir)); }
  file(dir) { return componentRecordPath(this.root, dir); }
  read(dir) {
    this.checkDirectory?.(dir);
    const file = this.file(dir);
    if (!fs.existsSync(file)) return { version: 1, dir: path.resolve(dir), lock: null, receipts: {} };
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data?.version !== 1 || typeof data.dir !== 'string' || !path.isAbsolute(data.dir) || pathKey(data.dir) !== pathKey(dir) || !data.receipts) throw err('errComponentRecord', '组件记录损坏，请先修复记录；不会自动解除版本锁定。');
    return data;
  }
  async save(dir, record) { await journal.atomicJson(this.file(dir), record); }
  lastApplication(dir) {
    return applicationEvidence(this.read(dir).lastApplied);
  }
  async inventory(dir, inspectFile = readDiskInfo, recoveredManifest, includeTargets = true, plannedFolders = []) {
    if (!path.isAbsolute(dir) || !fs.existsSync(dir)) throw err('errUnsafeTarget', '无效的游戏目录');
    const record = this.read(dir);
    const manifest = recoveredManifest === undefined ? readManifest(dir) : recoveredManifest;
    const installedExe = manifest?.game?.exe && journal.safePath(dir, manifest.game.exe);
    const scan = await this.scan(dir, installedExe);
    const files = new Map();
    const add = rel => { const file = journal.safePath(dir, rel); files.set(key(file), file); };
    const deploy = require('./component-deploy'), pinned = deploy.routeFileHashes(manifest);
    const nativeRuntime = includeTargets && deploy.nativeRuntimeTargets(scan,manifest);
    const candidates = new Set();
    for (const file of deploy.candidateFiles(dir, scan, manifest, known)) {
      if (fs.existsSync(file) && !fs.statSync(file).isFile()) continue;
      add(path.relative(dir, file));
      candidates.add(key(file));
    }
    const scannedRoles = new Map();
    for (const item of [...(scan.dlssFiles || []), ...(scan.streamlineFiles || []), ...(scan.upscalerFiles || [])]) {
      add(path.relative(dir, item.path));
      scannedRoles.set(key(item.path), !!item.featureMismatch);
    }
    for (const rel of Object.keys(record.receipts)) add(rel);
    for (const rel of Object.keys(record.lock?.files || {})) add(rel);
    const exeDir = scan.chosen ? path.dirname(scan.chosen.path) : null;
    const kitDirs = [...plannedFolders, ...Array.from(files.values()).filter(yanyun.isKitFile).map(file => path.dirname(file))];
    if (exeDir) kitDirs.push(exeDir);
    const kitOwners = yanyun.readOwners(dir, kitDirs);
    for (const file of kitOwners.keys()) if (!files.has(key(file))) add(path.relative(dir, file));
    const rhiRecords = require('./foreign-installs').rhiCustomDlls(dir, [...plannedFolders, exeDir,
      ...Array.from(files.values(), file => path.dirname(file))]);
    for (const {file} of rhiRecords.values()) add(path.relative(dir, file));
    const wuwa = require('./wuthering-waves'), protectedRoot = exeDir && wuwa.gameRoot(dir, scan.chosen.path);
    const isProtected = includeTargets && wuwa.protectedComponentFiles(protectedRoot);
    const originals = new Map((manifest?.replaced || []).map(row => [relKey(row.rel), row]));
    const added = new Set((manifest?.added || []).map(relKey));
    const receipts = new Map(Object.entries(record.receipts).map(([rel, value]) => [relKey(rel), value]));
    const nativeFile = file => {
      const id = relKey(file.rel);
      return scan.chosen?.bitness === 64 && file.bitness === 64 && !file.featureMismatch &&
        !added.has(id) && !originals.has(id) && !pinned.has(id) && !receipts.has(id) &&
        !kitOwners.has(pathKey(file.path)) && !rhiRecords.has(pathKey(file.path));
    };
    const plugins = new Map(scan.streamlineFiles.filter(file => /^sl\.dlss_nr\.dll$/i.test(file.name) && nativeFile(file))
      .map(file => [pathKey(path.dirname(file.path)), file.path]));
    const nativePair = new Set();
    for (const model of scan.dlssFiles) {
      if (!/^nvngx_dlssnr\.dll$/i.test(model.name) || !nativeFile(model)) continue;
      const plugin = plugins.get(pathKey(path.dirname(model.path)));
      if (plugin) { nativePair.add(pathKey(plugin)); nativePair.add(pathKey(model.path)); }
    }
    const locks = new Map(Object.entries(record.lock?.files || {}).map(([rel, value]) => [relKey(rel), value]));
    const proxyOwners = new Map();
    for (const [route, files] of [['encore', manifest?.encore?.files], [manifest?.route, manifest?.graphicsRoute?.files]]) {
      for (const [rel, sha256] of Object.entries(files || {})) proxyOwners.set(relKey(rel), {route, sha256});
    }
    const rows = [];
    for (const file of files.values()) {
      const rel = path.relative(dir, file), id = relKey(rel);
      const info = await inspectFile(file), receipt = receipts.get(id), lock = locks.get(id);
      const original = originals.get(id);
      const rhi = rhiRecords.get(pathKey(file));
      const externalOwner = kitOwners.get(pathKey(file)) || (rhi && (info && rhi.sha256 && info.sha256 !== rhi.sha256
        ? `RHI · ${rhi.source}（文件指纹已变化）` : `RHI · ${rhi.source}`));
      let backup = null;
      if (original) {
        const saved = require('./apply').originalPath(dir, manifest, rel);
        if (fs.existsSync(saved)) backup = { version: original.oldVersion || pe.getFileVersion(saved) || null };
      }
      const featureMismatch = !!info && !pinned.has(id) && (scannedRoles.get(key(file)) ?? deploy.hasFeatureMismatch(file));
      let proxyRoute;
      if (info && /^(dxgi|winmm|dinput8|version)\.dll$/i.test(path.basename(file))) {
        const owner = proxyOwners.get(id);
        if (owner && owner.sha256 === info.sha256) proxyRoute = owner.route;
        else if (!owner && manifest?.route === 'feeder' && manifest?.game?.bitness === 32 &&
          exeDir && key(file) === key(path.join(exeDir, 'winmm.dll')) && added.has(id) &&
          receipt?.sha256 === info.sha256) proxyRoute = 'feeder';
      }
      const product = info && !proxyRoute && !externalOwner && !added.has(id) && !original &&
        receipt?.sha256 !== info.sha256 && proxies.product(file);
      rows.push({ rel, scope:'game', name: path.basename(file), category: category(file), ...info, present: !!info, featureMismatch,
        proxyRoute, externalOwner, nativeNeural: nativePair.has(pathKey(file)) || undefined,
        routeSha256: pinned.get(id),
        nativeRuntimeTarget: nativeRuntime && nativeRuntime.has(path.resolve(file).toLowerCase()) || undefined,
        receiptSha256: receipt?.sha256,
        recordedVersion: original?.newVersion || undefined,
        selectionTarget: includeTargets && !!scan.chosen && (!installedExe || key(scan.chosen.path) === key(installedExe)) &&
          candidates.has(key(file)) && !externalOwner && !featureMismatch && !pinned.has(id) && !isProtected(file),
        bitness: includeTargets && info && binary(file) ? pe.getBitness(file, {dllOnly:true}) : null,
        source: externalOwner || (product ? `文件标识 · ${product}` : receipt && receipt.sha256 === info?.sha256 ? receipt.source : original ? '游戏原有文件（曾由管理器替换）' : added.has(id) ? '管理器安装记录' : '现有文件，来源未记录'),
        writtenAt: receipt && receipt.sha256 === info?.sha256 ? receipt.writtenAt : null,
        loaded: 'unknown', backup,
        lockState: lock ? (lock.sha256 === info?.sha256 ? 'match' : 'drift') : null });
    }
    const sharedRoot = vulkanDirectory(path.dirname(this.root));
    const sharedNames = new Set(Object.keys(record.lock?.sharedFiles || {}).map(file=>{
      if (key(path.dirname(file))!==key(sharedRoot) || !/^ReShade(32|64)\.dll$/i.test(path.basename(file))) throw err('errComponentRecord','共享组件锁定路径无效');
      return path.basename(file);
    }));
    if (manifest?.vulkanLayer?.owned && key(manifest.vulkanLayer.dir) === key(sharedRoot)) {
      sharedNames.add('ReShade64.dll'); sharedNames.add('ReShade32.dll');
    }
      for (const name of sharedNames) {
        const file = journal.safePath(sharedRoot,name), info = await inspectFile(file), pin = record.lock?.sharedFiles?.[file];
        if (!info && !pin) continue;
        rows.push({rel:file,scope:'shared',name,category:'共享 Vulkan 图层',...info,present:!!info,loaded:'unknown',source:'管理器共享组件；可能供多个游戏使用',lockState:pin?(pin.sha256===info?.sha256?'match':'drift'):null});
      }
    rows.sort((a, b) => a.category.localeCompare(b.category) || a.rel.localeCompare(b.rel));
    return { ok: true, dir, exePath: scan.chosen?.path, rows, lock: record.lock, lastApplied: applicationEvidence(record.lastApplied) };
  }
  async setLock(dir, enabled) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir) || !fs.existsSync(dir)) throw err('errUnsafeTarget', '无效的游戏目录');
    const record = this.read(dir);
    if (enabled) {
      if (record.lock) throw err('errVersionLocked', '已经锁定；如要改用其他组合，请先明确解除锁定。');
      const info = await this.inventory(dir), files = {}, sharedFiles = {};
      for (const row of info.rows) if (isLockableFile(row)) (row.scope==='shared'?sharedFiles:files)[row.rel] = { sha256: row.sha256, version: row.version, size: row.size };
      if (!Object.keys(files).length && !Object.keys(sharedFiles).length) throw err('errNoComponents', '没有可锁定的已安装组件。请先安装并在游戏中验证。');
      record.lock = { at: new Date().toISOString(), files, sharedFiles, configuration: record.lastApplied?.request || null };
    } else record.lock = null;
    await this.save(dir, record);
    for (const [id, plan] of this.pending) if (plan.dir === pathKey(dir)) this.pending.delete(id);
    return { ok: true, lock: record.lock };
  }
  assertUnlockedWithin(directory) {
    let dir = path.resolve(directory);
    while (true) {
      this.checkDirectory?.(dir);
      if (fs.existsSync(this.file(dir)) && this.read(dir).lock) throw err('errVersionLocked', '此游戏已锁定组件版本，请先在游戏组件清单中手动解锁。');
      const parent = path.dirname(dir); if (parent === dir) break; dir = parent;
    }
  }
  async lockConflicts(dir, rows, request, inspectFile = readDiskInfo) {
    const lock = this.read(dir).lock;
    const conflicts = [];
    // A shared Vulkan DLL must also respect locks belonging to other games.
    const sharedRoot = vulkanDirectory(path.dirname(this.root));
    const sharedChanges = rows.filter(row => row.scope === 'shared' && row.action !== 'keep' &&
      key(path.dirname(row.rel)) === key(sharedRoot) && /^ReShade(32|64)\.dll$/i.test(path.basename(row.rel)));
    if (sharedChanges.length && fs.existsSync(this.root)) for (const name of fs.readdirSync(this.root).filter(n=>/^[a-f0-9]{64}\.json$/.test(n))) {
      let record;
      try {
        record = JSON.parse(fs.readFileSync(path.join(this.root,name),'utf8'));
        if (!record || record.version !== 1 || path.basename(this.file(record.dir)) !== name || !record.receipts) throw Error();
      } catch {
        throw err('errComponentRecord', '无法核实共享 Vulkan 组件的版本锁定，请检查组件记录。');
      }
      if (!record.lock || (request.kind==='restore' && pathKey(record.dir)===pathKey(dir))) continue;
      for (const [file,pin] of Object.entries(record.lock.sharedFiles || {})) {
        const row = sharedChanges.find(r=>key(r.rel)===key(file));
        if (row && row.after?.sha256!==pin.sha256) conflicts.push(`${file}：受 ${path.basename(record.dir)} 的共享组件锁保护`);
      }
    }
    if (!lock || request.kind === 'restore') return conflicts;
    for (const [file,pin] of Object.entries(lock.sharedFiles || {})) if((await inspectFile(file))?.sha256!==pin.sha256) conflicts.push(`${file}：共享组件已偏离锁定版本`);
    const gameRows = new Map(rows.filter(row => row.scope === 'game').map(row => [relKey(row.rel), row]));
    for (const [rel, expected] of Object.entries(lock.files)) {
      const now = await inspectFile(journal.safePath(dir, rel));
      if (now?.sha256 !== expected.sha256) conflicts.push(`${rel}：磁盘文件已偏离锁定版本`);
      const planned = gameRows.get(relKey(rel));
      if (planned && planned.after?.sha256 !== expected.sha256) conflicts.push(`${rel}：本次操作会更换或移除锁定版本`);
    }
    const pins = new Set(Object.keys(lock.files).map(relKey));
    for (const [id, row] of gameRows) if (binary(row.rel) && row.after && !pins.has(id)) conflicts.push(`${row.rel}：本次操作会增加锁定组合以外的组件`);
    return conflicts;
  }
  async plan(dir, request, work, confirming) {
    const { state, result } = await preview.simulate(async () => {
      const value = await work();
      if (value?.ok !== false && this.checks && isDeployment(request.kind))
        preview.active().plannedManifest = readManifest(dir);
      return value;
    });
    if (result?.ok === false) throw Object.assign(err(result.code || 'errPreview', result.message || result.code || '无法生成预览'),
      {dependencies:result.dependencies, downloads:result.downloads}, deploymentDetails(result));
    const rows = [], internal = [];
    let backupBytes = 0;
    // A confirmation runs a fresh plan. Share file fingerprints only within this pass.
    const fingerprints = new Map();
    const inspectFile = file => {
      const id = key(file);
      if (!fingerprints.has(id)) fingerprints.set(id, readDiskInfo(file));
      return fingerprints.get(id);
    };
    for (const [k, file] of state.touched) {
      const next = state.entries.get(k);
      if (next?.directory || (!next && fs.existsSync(file) && fs.statSync(file).isDirectory())) continue;
      const rel = path.relative(dir, file), scope = rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel) ? 'game' : 'shared';
      if (scope === 'game' && /^_DLSS5_Backup[\\/]/i.test(rel)) {
        internal.push(rel);
        // Count new copies retained after the simulated transaction (originals and revisions).
        if (next?.origin && !fs.existsSync(file)) backupBytes += preview.stats(next).size;
        continue;
      }
      if (scope === 'game' && /^\.dlss5_write_test_/.test(path.basename(rel))) { internal.push(rel); continue; }
      const before = await inspectFile(file);
      if (!before && !next) continue;
      const after = next ? next.buffer ? { sha256: hash(next.buffer), size: next.buffer.length, version: null } : await inspectFile(next.source) : null;
      const action = !before ? 'add' : !after ? 'remove' : before.sha256 === after.sha256 ? 'keep' : 'replace';
      rows.push({ rel: scope === 'game' ? rel : file, scope, category: category(file), action, before, after, source: next?.origin || (next?.buffer ? '管理器生成的配置' : next?.source) || null });
    }
    // Include existing components deliberately left alone (e.g. the game's
    // own Streamline ABI), not just files that happened to receive a write.
    let recoveredManifest;
    const pendingFile = journal.pendingPath(dir);
    if (request.kind === 'restore' && state.entries.get(key(pendingFile)) === null && fs.existsSync(pendingFile)) {
      // The disk still holds the interrupted write. Use the manifest validated
      // by the simulated restore; a rolled-back first install can yield null.
      recoveredManifest = result?.inventoryManifest;
      if (recoveredManifest === undefined) {
        const recovery = await preview.simulate(async () => {
          await journal.recover(dir);
          return readManifest(dir);
        });
        recoveredManifest = recovery.result;
      }
    }
    const kitDirs = rows.filter(row => row.scope === 'game' && yanyun.isKitFile(row.rel))
      .map(row => path.dirname(journal.safePath(dir, row.rel)));
    const dllFolders = rows.filter(row => row.scope === 'game' && /\.dll$/i.test(row.rel))
      .map(row => path.dirname(journal.safePath(dir, row.rel)));
    const inventory = await this.inventory(dir, inspectFile, recoveredManifest, false, [...new Set([...kitDirs, ...dllFolders])]);
    const wuwa = require('./wuthering-waves');
    const gameRoot = wuwa.gameRoot(dir, inventory.exePath);
    if (gameRoot) wuwa.checkPreview(gameRoot, dir, rows, state, request.kind, path.dirname(this.root));
    require('./encore').checkPreview(dir, rows, request.kind);
    if (['component-update','component-rollback'].includes(request.kind)) {
      const record = readManifest(dir);
      const owned = new Set(Object.keys({...record?.graphicsRoute?.files,...record?.performanceMonitor?.files}).map(rel => path.normalize(rel).toLowerCase()));
      if (rows.some(row =>
        row.scope === 'game' && row.action !== 'keep' && owned.has(path.normalize(row.rel).toLowerCase())))
        throw err('errGraphicsRoute', '此运行库由已安装路线管理，请在游戏页修改。');
    }
    const plannedFiles = new Map(rows.map(row => [row.scope + ':' + relKey(row.rel), row]));
    const ownershipConflicts = [];
    if (request.kind !== 'restore') {
      for (const row of rows) if (row.scope === 'game' && ['add','replace'].includes(row.action)) {
        const file = journal.safePath(dir, row.rel);
        let reason = proxies.reservation(file);
        // A named product is only a hint. The previous receipt or a verified
        // game-specific pair must actually match the DLL being replaced.
        if (!reason && isDeployment(request.kind) && row.action === 'replace' &&
            /^(?:version|winmm)\.dll$/i.test(path.basename(file)) &&
            !(gameRoot && state.wuwaEnginePair?.get(key(file)) === row.after.sha256)) {
          const old = inventory.rows.find(r => r.scope === 'game' && relKey(r.rel) === relKey(row.rel));
          const recorded = readManifest(dir)?.installedFileHashes;
          const installedHash = Object.entries(recorded || {}).find(([rel]) => relKey(rel) === relKey(row.rel))?.[1];
          if (!old?.externalOwner && !old?.proxyRoute &&
              ![old?.receiptSha256, old?.routeSha256, installedHash].includes(row.before.sha256))
            reason = `${proxies.occupied(file)} 将保留现有文件 ${row.rel}。`;
        }
        if (reason) ownershipConflicts.push(reason);
      }
    }
    for (const row of inventory.rows) {
      const planned = plannedFiles.get(row.scope + ':' + relKey(row.rel));
      // Only explicit simulated writes/removals conflict. Observed keep rows
      // added below never claim ownership, even in a different subdirectory.
      if (planned && row.externalOwner) ownershipConflicts.push(`${row.externalOwner} · ${planned.rel}`);
      if (planned) planned.backup = row.backup || (row.present && planned.action === 'replace' ? { version: row.version, create: true } : null);
      else if (row.present) {
        const info = { sha256: row.sha256, size: row.size, version: row.version };
        rows.push({ rel: row.rel, scope:row.scope, category:row.category, action:'keep', before:info, after:info, source:row.source, backup:row.backup });
      }
    }
    if (state.purposes.size) {
      const gameRows = new Map(rows.filter(row=>row.scope==='game').map(row=>[relKey(row.rel),row]));
      for (const [file,purpose] of state.purposes) {
        const rel = path.relative(dir,file);
        const row = gameRows.get(relKey(rel));
        if (row) row.purpose = purpose;
        else if (purpose === 'reuse') {
          const info = await inspectFile(journal.safePath(dir,rel));
          if (info) rows.push({rel,scope:'game',category:category(file),action:'keep',purpose,before:info,after:info});
        }
      }
    }
    rows.sort((a, b) => a.rel.localeCompare(b.rel));
    const conflicts = await this.lockConflicts(dir, rows, request, inspectFile);
    conflicts.push(...ownershipConflicts);
    const installRisk = state.installRisk;
    let antiCheat = installRisk?.antiCheat;
    if (['enhanced', 'component-update', 'component-rollback'].includes(request.kind) &&
        rows.some(row => row.scope === 'game' && (row.action === 'add' || row.action === 'replace'))) {
      // A reviewed backend switch may target another executable while the
      // on-disk manifest (and inventory scan) still points at the old one.
      // Only the enhanced installer validates a requested target; component
      // updates and rollback keep using the installed executable.
      const requestedExe = request.kind === 'enhanced' && (request.config?.exePath || request.exePath);
      let exePath = inventory.exePath;
      if (requestedExe) {
        if (typeof requestedExe !== 'string' || !path.isAbsolute(requestedExe)) throw err('errUnsafeTarget', '无效的游戏程序路径');
        exePath = journal.safePath(dir, path.relative(dir, requestedExe));
      }
      const details = require('./compatibility').antiCheatDetails(dir, exePath);
      if (details.antiCheatWarning) antiCheat = { components: details.antiCheatComponents.sort() };
    }
    const optionalDependencies = [...state.optionalDependencies];
    const lock = inventory.lock;
    const notices = [...state.notices];
    let checks = [];
    if (isDeployment(request.kind)) {
      if (confirming) confirming.targets = collectTargets(dir, state, path.dirname(this.root));
      if (state.touched.size) checks.push(...targetHints(dir));
      if (this.checks) checks.push(...await this.checks({dir, request, state, result, inventory, rows, confirming:!!confirming}));
      checks = deploymentDetails({checks}).checks || [];
    }
    const impact = impactFor(request.kind, rows, vulkanDirectory(path.dirname(this.root)));
    // 清单、事务日志和检查点不展示为游戏文件，但确认时必须仍对应同一次还原。
    const restoreRecords = request.kind === 'restore' ? await Promise.all([
      'manifest.json', 'pending-switch.json', 'restore-checkpoint.json'
    ].map(async name => (await inspectFile(journal.safePath(dir, path.join('_DLSS5_Backup', name))))?.sha256)) : undefined;
    const observedTargetExe = state.observedTargetExe
      ? await inspectFile(state.observedTargetExe)
      : undefined;
    const signature = hash(JSON.stringify({ request, restoreRecords, rows: rows.map(r => [r.rel, r.action, r.before?.sha256, r.after?.sha256, r.source,r.purpose]), optionalDependencies, ownershipConflicts, notices, externalSteps: state.externalSteps, antiCheat, backupBytes,
      installRisk, ...(observedTargetExe && { observedTargetExe: [path.relative(dir, state.observedTargetExe), observedTargetExe.sha256, observedTargetExe.size] }),
      restoreLock:request.kind === 'restore' ? lock : undefined, impact }));
    return { rows, conflicts, optionalDependencies, ...(checks.length && {checks}), ...(notices.length && {notices}), ...(result?.clearedSelections && {clearedSelections:result.clearedSelections}),
      ...(ownershipConflicts.length && {ownershipConflicts}), ...(kitDirs.length && {kitDirs}),
      signature, lock, impact, externalSteps: state.externalSteps, internalFiles: new Set(internal).size, antiCheat, installRisk, backupBytes };
  }
  async run(dir, request, work, token) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir) || !fs.existsSync(dir)) throw err('errUnsafeTarget', '无效的游戏目录');
    const now = Date.now();
    for (const [id, value] of this.pending) if (value.expires < now) this.pending.delete(id);
    if (token) {
      const prior = this.pending.get(token);
      if (prior?.dir === pathKey(dir)) this.pending.delete(token);
      if (!prior || prior.expires < now || prior.dir !== pathKey(dir) || JSON.stringify(prior.request) !== JSON.stringify(request)) throw err('errPreviewExpired', '预览已失效或操作参数已改变，请重新预览。');
      // A blocked preview was never eligible for approval, even if someone
      // repairs a prerequisite while the old review is still open.
      if (prior.blocked) throw err('errPreviewChanged', '安装前检查未通过，请解决后重新预览。');
      // Ask once, outside the game lock. Rebuild the entire signed plan after
      // the user responds so edits during the native dialog cannot slip in.
      if (prior.consent) {
        if (!this.confirmInstall || !await this.confirmInstall(dir,prior.consent)) return {ok:false,cancelled:true};
        if (prior.expires < Date.now()) throw err('errPreviewExpired','预览已失效，请重新预览。');
      }
      return this.confirmReviewed(dir, request, work, prior.signature);
    }
    const plan = await this.plan(dir, request, work);
    const id = crypto.randomUUID();
    if (this.pending.size >= 8) this.pending.delete(this.pending.keys().next().value);
    const consent = (plan.installRisk?.antiCheat || plan.installRisk?.opti) && structuredClone(plan.installRisk);
    const blocked = plan.checks?.some(check => check.level === 'block');
    this.pending.set(id, { dir: pathKey(dir), request, consent, blocked, signature: plan.signature, expires: now + 10 * 60 * 1000 });
    return { ok: true, preview: { ...plan, token: id, dir, kind: request.kind, expires: now + 10 * 60 * 1000 } };
  }
  async confirmReviewed(dir, request, work, signature) {
    const remember = failure => {
      const {issues, outcome} = deploymentDetails(failure);
      if (!issues?.length && !outcome) return;
      this.failures.delete(pathKey(dir));
      if (this.failures.size >= 32) this.failures.delete(this.failures.keys().next().value);
      this.failures.set(pathKey(dir), {
        issues, outcome, code:failure.code,
        phase:outcome === 'notStarted' ? 'preflight' : undefined,
        route:request.config?.route || request.requestedRoute,
        api:request.config?.apiOverride || request.requestedApi,
      });
    };
    try {
      const result = await require('./wuthering-waves').withRtxLock(dir, () => this.confirm(dir, request, work, signature));
      if (result?.ok) this.failures.delete(pathKey(dir));
      else remember(result);
      return result;
    } catch (error) {
      remember(error);
      throw error;
    }
  }
  async confirm(dir, request, work, signature, locked = false) {
    const confirming = {};
    const plan = await this.plan(dir, request, work, confirming);
    if (plan.ownershipConflicts?.length) throw err('errExternalOwnership', plan.ownershipConflicts.join('\n'));
    if (plan.signature !== signature) throw err('errPreviewChanged', '游戏文件、组件来源或安装选择已变化，请重新查看预览后再应用。');
    if (plan.conflicts.length) throw err('errVersionLocked', '版本锁定已阻止组件变更。请在组件清单中查看差异并手动解锁。');
    const blocked = plan.checks?.find(check => check.level === 'block');
    if (blocked) return {ok:false, code:'errPrerequisite', outcome:'notStarted', checks:plan.checks, message:blocked.reason};
    if (!locked && process.platform === 'win32' && plan.kitDirs?.length) {
      const folders = [...new Set(plan.kitDirs.map(pathKey))].filter(folder =>
        ['wwm.exe', 'yysls.exe'].some(name => fs.existsSync(path.join(folder, name)))).sort();
      if (folders.length) {
        // RTXManager can install its first kit between preview and confirmation.
        // Repeat inspection with the upstream game mutex held through the write.
        const {withRtxDirectoryLock} = require('./wuthering-waves');
        const confirm = folders.reduceRight((next, folder) => () => withRtxDirectoryLock(folder, next,
          message => err('errExternalOwnership', message)), () => this.confirm(dir, request, work, signature, true));
        return confirm();
      }
    }
    const execute = () => preview.withReviewedFallbacks(plan.optionalDependencies, work, plan.installRisk);
    // Restore must be able to open a pending journal. Only reviewed deployments
    // own this outer boundary, including calls made directly by batch updates.
    const targets = confirming.targets && buildVerificationTargets(dir, plan.rows);
    const result = targets
      ? await withWriteChecks(dir, confirming.targets,
        plan.rows.filter(row => row.scope === 'game' && row.action === 'replace' && binary(row.rel)),
        beforeWrite => journal.group(dir, execute, {
          beforeWrite,
          beforeCommit: targets.size ? captured => verifyDeployment(dir, targets, captured, readDiskInfo, this.waitForFiles) : undefined
        }))
      : await execute();
    if (result?.ok === false) return result;
    // The journal may already have handed off external registrations. A new
    // discrepancy here must be reported without claiming we rolled it back.
    const verified = new Map(), issues = [];
    if (targets) for (const target of targets.values()) {
      const {actual, issue} = await readTarget(dir, target, readDiskInfo, 'afterCommit');
      verified.set(relKey(target.rel), actual);
      if (issue) issues.push(issue);
    }
    const failure = issues.length && verificationError(issues);
    try {
      const record = this.read(dir), at = new Date().toISOString();
      const receiptKeys = new Map(Object.keys(record.receipts).map(rel => [relKey(rel), rel]));
      for (const row of plan.rows.filter(row => row.scope === 'game')) {
        if (row.action === 'keep') continue; // Observed/preserved is not a new write.
        const actual = verified.has(relKey(row.rel)) ? verified.get(relKey(row.rel)) : await readDiskInfo(journal.safePath(dir, row.rel));
        const previous = receiptKeys.get(relKey(row.rel));
        if (previous && previous !== row.rel) delete record.receipts[previous];
        if (actual && actual.sha256 === row.after?.sha256) record.receipts[row.rel] = { ...actual, source: row.source || '管理器', writtenAt: at };
        else delete record.receipts[row.rel];
      }
      // Reusing the same files leaves the current session and its evidence valid.
      const changedDeployment = plan.rows.some(row => row.action !== 'keep') || plan.externalSteps?.length;
      if (failure) delete record.lastApplied;
      else if (changedDeployment || request.kind === 'restore')
        record.lastApplied = { at, request, restartRequired: request.kind !== 'restore' };
      if (request.kind === 'restore') record.lock = null;
      await this.save(dir, record);
    } catch (error) {
      if (!failure) result.recordWarning = `操作完成，但组件记录未保存：${error.message}`;
    }
    if (failure) return {ok:false, code:failure.code, message:failure.message, ...deploymentDetails(failure)};
    return result;
  }
}
module.exports = { ComponentReview, diskInfo, category, binary };
