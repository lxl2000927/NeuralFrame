'use strict';
// Does the actual work: backs up, swaps the DLLs in place, drops the add-on
// next to the executable, and installs ReShade headlessly.
//
// Nothing here writes user-facing prose. Every step reports a code plus its
// values, and the renderer turns that into whichever language is selected.
const fs = require('./preview-fs').fs;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const waitForSetup = require('./setup-process');
const pe = require('./pe');
const { scanGame, inspectReShade } = require('./scan');
const feederConfig = require('./feeder-config');
const vulkanLayer = require('./vulkan-layer');
const journal = require('./file-journal');
const replaceFile = require('./replace-file');
const compatibility = require('./compatibility');
const legacyRegistry = require('./legacy-installscript');
const legacyCompat = require('./legacy-compat');
const crypto = require('crypto');
const { pathKey } = require('./path-key');

const BACKUP_DIR = '_DLSS5_Backup';
const MANIFEST = 'manifest.json';

function backupRoot(gameDir) {
  return path.join(gameDir, BACKUP_DIR);
}

function originalPath(gameDir, manifest, rel) {
  const prefix = manifest.backupPrefix || '';
  if (prefix && !/^originals\/[a-f0-9-]+$/.test(prefix)) throw fail('errBackupInvalid');
  return journal.safePath(backupRoot(gameDir), path.join(prefix, rel));
}

const relKey = (rel) => path.normalize(String(rel)).toLowerCase();
const receiptKey = rel => process.platform === 'win32' ? relKey(rel) : path.normalize(rel);
const nrConsumer = /^(?:renodx-dlss5?\.addon64|dlss5-feed\.addon(?:32|64))$/i;

function checkNeuralConsumer(gameDir, manifest, rel, replacement, legacy = false) {
  const name = path.basename(rel).toLowerCase();
  if (!nrConsumer.test(name)) return;
  const expected = manifest.neuralConsumers?.[relKey(rel)];
  if (!expected && !legacy) return;
  const target = journal.safePath(gameDir,rel);
  if (!fs.existsSync(target)) return;
  const {digest} = require('./runtime-components');
  const current = digest(target);
  if (expected === current) return;
  const original = replacement && originalPath(gameDir,manifest,replacement.rel);
  if (original && fs.existsSync(original) && digest(original) === current) return;
  if (!expected) {
    const revision = manifest.componentHistory?.findLast(item => item.files?.some(file => relKey(file.rel) === relKey(rel)));
    const installed = revision?.files.find(file => relKey(file.rel) === relKey(rel))?.after;
    if (installed ? installed === current : require('./runtime-catalog.json').packs.some(pack =>
      pack.files.some(file => path.basename(file.path).toLowerCase() === name && file.sha256 === current))) return;
  }
  throw new Error('神经渲染插件已被其他工具更改：' + rel);
}

// An active manifest describes the machine state from before the first swap,
// not merely the most recent click on Install. Reusing it is what makes a
// second install (or an upgrade to a newer payload) still restore the genuine
// originals instead of forgetting files that were already up to date.
function beginManifest(gameDir, exePath, api, {requireSameExe = false} = {}) {
  const manifestPath = path.join(backupRoot(gameDir), MANIFEST);
  let previous = null;
  if (fs.existsSync(manifestPath)) {
    try {
      previous = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      throw fail('errBackupInvalid');
    }
    if (!previous || previous.version !== 1) throw fail('errBackupInvalid');
    if (Array.isArray(previous.added)) previous = require('./neural-file-ownership').migrateOff(previous);
    if (previous.restorePhase) throw fail('errBackendRecovery');
    if (requireSameExe && previous.game?.exe && path.relative(path.resolve(gameDir, previous.game.exe), exePath) !== '') {
      throw new Error('请先在安装方式中切换到所选游戏程序，再修改图形参数。');
    }
  }

  return {
    ...(previous || {}),
    version: 1,
    backupPrefix: previous ? (previous.backupPrefix || '') : `originals/${crypto.randomUUID()}`,
    date: new Date().toISOString(),
    game: { dir: gameDir, exe: path.relative(gameDir, exePath), api },
    replaced: Array.isArray(previous && previous.replaced) ? [...previous.replaced] : [],
    added: Array.isArray(previous && previous.added) ? [...previous.added] : [],
    addedDirs: Array.isArray(previous && previous.addedDirs) ? [...previous.addedDirs] : [],
    reshade: {
      installedByUs: false,
      file: null,
      filesAdded: [],
      ...((previous && previous.reshade) || {})
    }
  };
}

async function saveActiveManifest(gameDir, manifest) {
  await journal.capture(gameDir, path.join(backupRoot(gameDir), MANIFEST));
  await fs.promises.mkdir(backupRoot(gameDir), { recursive: true });
  await journal.atomicJson(path.join(backupRoot(gameDir), MANIFEST), manifest);
}

function captureReShadeAttempt(manifest, exeDir, known, hook, hookExisted) {
  const created = newReShadeFiles(exeDir, known);
  manifest.reshade.filesAdded = [...new Set([
    ...(manifest.reshade.filesAdded || []),
    ...created
  ])];
  if (fs.existsSync(path.join(exeDir, hook))) {
    if (!hookExisted) {
      manifest.reshade.installedByUs = true;
      manifest.reshade.file = hook;
    }
    created.push(hook);
  }
  for (const name of created) {
    const rel = path.relative(manifest.game.dir, path.join(exeDir, name));
    const installed = journal.safePath(manifest.game.dir, rel);
    if (fs.statSync(installed).isFile()) {
      rememberAdded(manifest, rel);
      setInstalledHash(manifest, rel, require('./runtime-components').digest(installed));
    }
  }
}

function wasAdded(manifest, rel) {
  const key = relKey(rel);
  return manifest.added.some((item) => relKey(item) === key);
}

function rememberAdded(manifest, rel) {
  const key = relKey(rel);
  if (!wasAdded(manifest, rel) && !manifest.replaced.some(entry => relKey(entry.rel) === key)) manifest.added.push(rel);
}

// Keep the first oldVersion forever: it is the version in the backup. Later
// installs may update newVersion, but must never turn an app-added file into a
// replacement or replace the identity of the user's original file.
function rememberReplacement(manifest, item) {
  if (wasAdded(manifest, item.rel)) return;
  const key = relKey(item.rel);
  const previous = manifest.replaced.find((row) => relKey(row.rel) === key);
  if (previous) {
    previous.newVersion = item.newVersion;
    if (item.kind && (!previous.kind || previous.kind === 'optiscaler-shared-config')) previous.kind = item.kind;
    return;
  }
  manifest.replaced.push(item);
}

function fail(code, params) {
  const error = new Error(code);
  error.code = code;
  error.params = params || {};
  return error;
}

function parseVersion(text) {
  const m = String(text || '').match(/(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?/);
  return m ? m.slice(1).map(part => Number(part || 0)) : null;
}

// Positive when a is newer than b.
function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

const { canWrite } = require('./target-preflight');

async function copyToVacant(gameDir, src, dest) {
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  await assertFileState(gameDir, dest, null);
  await journal.guardedWrite(gameDir, dest, () => fs.promises.copyFile(src, dest, fs.constants.COPYFILE_EXCL), true);
  await fs.promises.chmod(dest, 0o666).catch(() => {});
}

async function copyOver(src, dest) {
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  // Windows carries the source's read-only attribute across a copy, and the
  // payload inside an installed app is read-only. A read-only ReShade.ini is
  // exactly what "Unable to save configuration" on the game's screen means,
  // and a read-only DLL makes the next install or restore fail on overwrite.
  await replaceFile.copyFile(src, dest, { writable: true, clearReadOnly: true });
}

async function runSetup(setupExe, args, log) {
  require('./preview-fs').external('此安装需要外部 ReShade 安装器，无法生成完整文件预览。请使用包含离线 ReShade DLL 的完整便携包。');
  log('runningSetup', { setup: path.basename(setupExe), args: args.slice(1).join(' ') });
  return waitForSetup(spawn(setupExe, args, { windowsHide: true }));
}

// Files the ReShade installer creates on its own. Anything it drops that was
// not there before is ours to clean up on restore.
function listDir(dir) {
  try {
    return new Set(fs.readdirSync(dir));
  } catch {
    return new Set();
  }
}

function newReShadeFiles(dir, known) {
  return fs.readdirSync(dir).filter((f) => !known.has(f) && /^ReShade|^reshade-shaders$/i.test(f));
}

// The installer writes a blank preset at whatever path ReShade.ini names, so a
// preset the user already tuned has to be copied aside first.
async function saveOriginal(gameDir, manifest, source, backup) {
  const rel = path.relative(gameDir, source);
  const prior = manifest.replaced.find(row => receiptKey(row.rel) === receiptKey(rel));
  const { digest } = require('./component-deploy');
  // 重装不能用已部署文件重建遗失的原件，也不能把损坏的备份重新认作可信原件。
  if (prior && !fs.existsSync(backup)) throw fail('errBackupInvalid', { rel });
  const expected = prior ? prior.originalSha256 : await digest(source);
  if (!fs.existsSync(backup)) {
    await journal.capture(gameDir, backup, undefined, { deferWrite: true });
    await copyToVacant(gameDir, source, backup);
  }
  const sha256 = await digest(backup);
  if (expected !== undefined && expected !== sha256) throw fail('errBackupInvalid', { rel });
  return sha256;
}

async function backupReShadeConfig(gameDir, exeDir, manifest) {
  const ini = path.join(exeDir, 'ReShade.ini');
  const targets = [ini];
  if (fs.existsSync(ini)) {
    const text = fs.readFileSync(ini, 'utf8');
    const preset = (text.match(/^PresetPath=(.+)$/m) || [])[1];
    if (preset) targets.push(path.resolve(exeDir, preset.trim()));
  }
  for (const target of targets) {
    if (!fs.existsSync(target)) continue;
    const rel = path.relative(gameDir, target);
    if (rel.startsWith('..')) continue;
    const backupPath = originalPath(gameDir, manifest, rel);
    if (wasAdded(manifest, rel)) continue;
    const originalSha256 = await saveOriginal(gameDir, manifest, target, backupPath);
    rememberReplacement(manifest, { rel, kind: 'config', originalSha256 });
  }
}

function rememberAddedDir(manifest, rel) {
  const key = relKey(rel);
  if (!manifest.addedDirs.some((item) => relKey(item) === key)) manifest.addedDirs.push(rel);
}

// Record every parent folder that this install creates. Restore removes these
// only when empty, so a user's files can never be swept up with our payload.
function rememberMissingParents(manifest, gameDir, target) {
  const missing = [];
  let current = path.dirname(target);
  const root = path.resolve(gameDir);
  while (path.resolve(current).toLowerCase() !== root.toLowerCase()) {
    const rel = path.relative(root, current);
    if (rel.startsWith('..') || path.isAbsolute(rel)) break;
    if (!fs.existsSync(current)) missing.push(rel);
    current = path.dirname(current);
  }
  for (const rel of missing.reverse()) rememberAddedDir(manifest, rel);
}

function setInstalledHash(manifest, rel, hash) {
  if (hash) (manifest.installedFileHashes ||= {})[receiptKey(rel)] = hash;
  else delete manifest.installedFileHashes?.[receiptKey(rel)];
}

// An install may spend seconds copying other files after planning a migration.
// null requires a vacant slot. Omission keeps the existing unguarded contract.
async function assertFileState(gameDir, target, expected) {
  const rel = path.relative(gameDir, target);
  journal.safePath(gameDir, rel);
  if (fs.existsSync(target)) {
    if (expected && fs.lstatSync(target).isFile() &&
        await require('./component-deploy').digest(target) === expected) return;
  } else if (expected === null) return;
  throw Object.assign(fail('errPreviewChanged', { rel }), { message: '校验期间文件已变化，请重新检查：' + rel });
}

async function trackBeforeWrite(manifest, gameDir, target, meta = {}, expected) {
  const rel = path.relative(gameDir, target);
  journal.safePath(gameDir, rel);
  if (rel.split(path.sep)[0].toLowerCase() === BACKUP_DIR.toLowerCase()) throw fail('errUnsafeTarget', { rel });
  if (meta.expectedBefore !== undefined) await assertFileState(gameDir, target, meta.expectedBefore);
  await journal.capture(gameDir, target, expected, { deferWrite: meta.expectedBefore !== undefined });
  if (meta.expectedBefore !== undefined) await assertFileState(gameDir, target, meta.expectedBefore);
  setInstalledHash(manifest, rel, null);
  rememberMissingParents(manifest, gameDir, target);
  if (fs.existsSync(target)) {
    if (!wasAdded(manifest, rel)) {
      const backupPath = originalPath(gameDir, manifest, rel);
      // Older NR Off receipts can leave the former original in this slot.
      // A newly claimed game model must back up the bytes it is replacing now.
      let originalSha256;
      if (path.basename(rel).toLowerCase() === 'nvngx_dlssnr.dll' && fs.existsSync(backupPath) &&
          !manifest.replaced.some(row => relKey(row.rel) === relKey(rel))) {
        const { digest } = require('./component-deploy');
        originalSha256 = await digest(target);
        await journal.capture(gameDir,backupPath);
        await copyOver(target,backupPath);
        if (await digest(backupPath) !== originalSha256) throw fail('errBackupInvalid', { rel });
      } else originalSha256 = await saveOriginal(gameDir, manifest, target, backupPath);
      rememberReplacement(manifest, {
        rel, originalSha256,
        oldVersion: meta.oldVersion === undefined ? pe.getFileVersion(target) : meta.oldVersion,
        newVersion: meta.newVersion,
        kind: meta.kind
      });
    }
  } else {
    rememberAdded(manifest, rel);
  }
  return rel;
}

async function retireVulkanDxgi(manifest, gameDir, exeDir) {
  const file = path.join(exeDir, 'dxgi.dll');
  if (!fs.existsSync(file) || !pe.versionMentions(file, 'ReShade')) return;
  // Full restore needs a long-lived original, beyond the current transaction.
  const rel = await trackBeforeWrite(manifest, gameDir, file, { kind: 'reshade' });
  await replaceFile.makeWritable(file).catch(() => {});
  await fs.promises.unlink(file);
  manifest.added = manifest.added.filter(item => relKey(item) !== relKey(rel));
  const hook = manifest.reshade;
  if (hook) {
    hook.filesAdded = (hook.filesAdded || []).filter(name => relKey(name) !== 'dxgi.dll');
    if (relKey(hook.file || '') === 'dxgi.dll') {
      hook.file = null;
      hook.installedByUs = false;
    }
  }
}

function checkRuntimeRole(gameDir, dest, src) {
  const role = pe.nvidiaFeatureForName(dest);
  if (role && ((src && !pe.matchesNvidiaFeature(src, role)) ||
      (fs.existsSync(dest) && !pe.matchesNvidiaFeature(dest, role)))) {
    const rel = path.relative(gameDir, dest);
    throw Object.assign(new Error('DLSS 运行库的组件身份与目标文件名不符：' + rel), {code:'errRuntimeIdentity', params:{rel}});
  }
}
async function copyTracked(manifest, gameDir, src, dest, meta = {}) {
  // Component rollback has already verified the saved and installed hashes.
  // A historical snapshot can contain the user's original mislabeled DLL.
  if (meta.kind !== 'component-rollback') {
    if (!meta.fixedSource) src = require('./component-deploy').resolveSource(gameDir, src, dest);
    checkRuntimeRole(gameDir, dest, src);
  }
  if (meta.runtimeBitness && (pe.getBitness(src, {dllOnly:true}) !== meta.runtimeBitness ||
      (fs.existsSync(dest) && pe.getBitness(dest, {dllOnly:true}) !== meta.runtimeBitness))) {
    throw fail('errRuntimeArchitecture', { rel: path.relative(gameDir, dest) });
  }
  if (meta.newVersion) meta = { ...meta, newVersion: pe.getFileVersion(src) };
  const installed = await require('./component-deploy').digest(src);
  const rel = await trackBeforeWrite(manifest, gameDir, dest, meta, installed);
  setInstalledHash(manifest, rel, installed);
  if (nrConsumer.test(path.basename(dest))) {
    (manifest.neuralConsumers ||= {})[relKey(rel)] = installed;
  }
  await saveActiveManifest(gameDir, manifest);
  if (meta.expectedBefore === null) {
    await copyToVacant(gameDir, src, dest);
  } else if (meta.expectedBefore !== undefined) {
    await assertFileState(gameDir, dest, meta.expectedBefore);
    await journal.guardedWrite(gameDir, dest, () => replaceFile.copyFile(src, dest, { writable: true, clearReadOnly: true }));
  } else await copyOver(src, dest);
  return rel;
}

async function writeTracked(manifest, gameDir, dest, text, meta = {}) {
  const installed = crypto.createHash('sha256').update(text).digest('hex');
  const rel = await trackBeforeWrite(manifest, gameDir, dest, meta, installed);
  setInstalledHash(manifest, rel, installed);
  await saveActiveManifest(gameDir, manifest);
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  if (meta.expectedBefore !== undefined) {
    await assertFileState(gameDir, dest, meta.expectedBefore);
    const exclusive = meta.expectedBefore === null;
    await journal.guardedWrite(gameDir, dest, () => exclusive
      ? fs.promises.writeFile(dest, text, { flag: 'wx' })
      : replaceFile.writeText(dest, text), exclusive);
  } else await replaceFile.writeText(dest, text);
  return rel;
}

async function copyTreeTracked(manifest, gameDir, srcRoot, destRoot, log) {
  const queue = [''];
  while (queue.length) {
    const relDir = queue.shift();
    const srcDir = path.join(srcRoot, relDir);
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      const rel = path.join(relDir, entry.name);
      if (entry.isDirectory()) queue.push(rel);
      else if (entry.isFile()) {
        const dest = path.join(destRoot, rel);
        const installedRel = await copyTracked(manifest, gameDir, path.join(srcRoot, rel), dest, { kind: 'shader' });
        log('added', { rel: installedRel, version: null });
      }
    }
  }
}

function isAddonReShade(file) {
  try {
    const binary = fs.readFileSync(file);
    const identifiesAsReShade = pe.versionMentions(file, 'ReShade') || binary.includes(Buffer.from('ReShade'));
    return identifiesAsReShade && binary.includes(Buffer.from('Searching for add-ons'));
  } catch {
    return false;
  }
}

function hookForApi(api, proxy) {
  if (api === 'opengl') return 'opengl32.dll';
  if (api === 'dxgi') {
    const cleanProxy = String(proxy || '').replace(/\.dll$/i, '').toLowerCase();
    // #328: a DirectX 11 game that never loads dxgi.dll still loads d3d11.dll.
    // Crack patches and mod loaders that occupy dxgi.dll can fall back to
    // d3d12.dll, d3d11.dll, or dinput8.dll without overwriting the crack DLL.
    if (cleanProxy === 'd3d11') return 'd3d11.dll';
    if (cleanProxy === 'd3d12') return 'd3d12.dll';
    if (cleanProxy === 'dinput8') return 'dinput8.dll';
  }
  if (api === 'd3d9') {
    const cleanProxy = String(proxy || '').replace(/\.dll$/i, '').toLowerCase();
    if (cleanProxy === 'dinput8') return 'dinput8.dll';
    return 'd3d9.dll';
  }
  return 'dxgi.dll';
}

function isForeignProxyDll(filePath) {
  if (!fs.existsSync(filePath)) return false;
  if (isAddonReShade(filePath) || pe.versionMentions(filePath, 'ReShade')) return false;
  return true;
}

function selectSafeReShadeHook(exeDir, api = 'dxgi', apiLabel = '', requestedProxy = 'dxgi') {
  const isWrappedLegacy = ['d3d8', 'd3d9', 'ddraw'].includes(api);
  const effectiveApi = (isWrappedLegacy || api === 'd3d10') ? 'dxgi' : api;
  const preferred = hookForApi(effectiveApi, requestedProxy);
  const preferredIsForeign = isForeignProxyDll(path.join(exeDir, preferred));
  const existingReShade = inspectReShade(exeDir);
  if (existingReShade.installed && existingReShade.kind === 'proxy' && existingReShade.file &&
      !(isWrappedLegacy && /^(d3d8|d3d9|ddraw)\.dll$/i.test(existingReShade.file))) {
    return {
      hook: existingReShade.file,
      proxy: existingReShade.file.replace(/\.dll$/i, '').toLowerCase(),
      avoidedConflict: preferredIsForeign && existingReShade.file.toLowerCase() !== preferred.toLowerCase() ? preferred : null
    };
  }
  if (!preferredIsForeign) {
    return {
      hook: preferred,
      proxy: preferred.replace(/\.dll$/i, '').toLowerCase(),
      avoidedConflict: null
    };
  }
  const fallbacks = isWrappedLegacy ? ['d3d11.dll'] : effectiveApi === 'dxgi'
    ? (String(apiLabel || '').includes('12')
        ? ['d3d12.dll', 'dinput8.dll', 'd3d11.dll']
        : ['d3d11.dll', 'dinput8.dll', 'd3d12.dll'])
    : ['dinput8.dll'];
  for (const candidate of fallbacks) {
    if (candidate.toLowerCase() === preferred.toLowerCase()) continue;
    if (!isForeignProxyDll(path.join(exeDir, candidate))) {
      return {
        hook: candidate,
        proxy: candidate.replace(/\.dll$/i, '').toLowerCase(),
        avoidedConflict: preferred
      };
    }
  }
  // Status queries can still describe the conflict. A write must never fall
  // back to overwriting the preferred DLL when every usable name is taken.
  return {hook: preferred, proxy: preferred.replace(/\.dll$/i, '').toLowerCase(),
    avoidedConflict: null, unavailable: true};
}

// Microsoft Store/GDK executables may remain encrypted even in an otherwise
// writable XboxGames flat-file install. ReShade Setup cannot inspect those
// executables, so ask it to extract the correct 64-bit add-on build beside our
// own readable helper executable, then copy only the resulting proxy to the
// selected game. This does not bypass WindowsApps permissions or encryption.
async function installReShadeFromHelper(options) {
  const {
    gameDir, exeDir, api, bitness, source, reshadeSetup,
    setupRunner, manifest, log
  } = options;
  const helper = source && source.feeder && source.feeder.host64;
  if (bitness !== 64 || !helper || !fs.existsSync(helper)) return null;

  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dlss5-reshade-'));
  try {
    const probeExe = path.join(tempDir, 'dlss5-reshade-host64.exe');
    await copyOver(helper, probeExe);
    const runner = setupRunner || runSetup;
    const result = await runner(reshadeSetup, [probeExe, '--api', api, '--headless'], log);
    const hook = hookForApi(api);
    const extracted = path.join(tempDir, hook);
    if (!fs.existsSync(extracted) || !isAddonReShade(extracted)) {
      return { ok: false, result };
    }

    const destination = path.join(exeDir, hook);
    await trackBeforeWrite(manifest, gameDir, destination, { kind: 'reshade' });
    await copyOver(extracted, destination);
    log('reshadeXboxFallback', { file: hook });
    return {
      ok: true,
      reshade: {
        installed: true,
        file: hook,
        kind: 'proxy',
        version: pe.getFileVersion(extracted),
        addonSupport: true
      }
    };
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  }
}

async function installReShadeAt(options) {
  const {
    gameDir, exePath, api, manifest, reshadeSetup, setupRunner,
    log, gameInstance, bitness, source
  } = options;
  const exeDir = path.dirname(exePath);
  // Use the already bundled, architecture-checked Addon build directly. A
  // headless setup against host64 can choose/leave the wrong proxy.
  const bundled = source && source.feeder && source.feeder.vulkanLayerDir
    ? path.join(source.feeder.vulkanLayerDir, `ReShade${bitness}.dll`) : null;
  const direct = Boolean(bundled && fs.existsSync(bundled));
  // Only the bundled copy can go in under d3d11.dll (#328); ReShade Setup
  // names its own file.
  const hook = hookForApi(api, direct ? options.reshadeProxy : null);
  const hookPath = path.join(exeDir, hook);
  if (gameInstance && isForeignProxyDll(hookPath)) {
    throw Object.assign(new Error(require('./reserved-proxies').occupied(hookPath)), {code:'errLoaderConflict'});
  }
  if (direct) {
    if (pe.getBitness(bundled) !== bitness || !isAddonReShade(bundled)) throw fail('errReShadeArchitecture');
    const existed = fs.existsSync(hookPath);
    if (gameInstance) await backupReShadeConfig(gameDir, exeDir, manifest);
    await copyTracked(manifest, gameDir, bundled, hookPath, { kind: 'reshade' });
    if (gameInstance) {
      manifest.reshade.installedByUs = !existed || wasAdded(manifest, path.relative(gameDir, hookPath));
      manifest.reshade.file = hook;
    }
    await saveActiveManifest(gameDir, manifest);
    log('reshadeInstalled', { version: pe.getFileVersion(hookPath), file: hook, bitness });
    return hookPath;
  }
  if (isAddonReShade(hookPath) && (!bitness || !pe.getBitness(hookPath) || pe.getBitness(hookPath) === bitness)) {
    log('reshadeAlreadyThere', {
      version: pe.getFileVersion(hookPath), file: hook, kind: 'proxy', addonSupport: true
    });
    return hookPath;
  }
  if (!reshadeSetup || !fs.existsSync(reshadeSetup)) throw fail('errReShadeSetupMissing');

  const hookExisted = fs.existsSync(hookPath);
  const known = listDir(exeDir);
  await backupReShadeConfig(gameDir, exeDir, manifest);
  await trackBeforeWrite(manifest, gameDir, hookPath, { kind: 'reshade' });
  const ini = path.join(exeDir, 'ReShade.ini');
  if (!fs.existsSync(ini)) await trackBeforeWrite(manifest, gameDir, ini, { kind: 'config' });
  const defaultPreset = path.join(exeDir, 'ReShadePreset.ini');
  if (!fs.existsSync(defaultPreset)) await trackBeforeWrite(manifest, gameDir, defaultPreset, { kind: 'config' });

  const runner = setupRunner || runSetup;
  // Keep a recoverable checkpoint before launching an external installer. If
  // it exits half-way through, Restore originals must still be available.
  await saveActiveManifest(gameDir, manifest);
  let result;
  try {
    result = await runner(reshadeSetup, [exePath, '--api', api, '--headless'], log);
  } catch (error) {
    captureReShadeAttempt(manifest, exeDir, known, hook, hookExisted);
    await saveActiveManifest(gameDir, manifest);
    throw error;
  }
  if (!fs.existsSync(hookPath) || !isAddonReShade(hookPath)) {
    captureReShadeAttempt(manifest, exeDir, known, hook, hookExisted);
    await saveActiveManifest(gameDir, manifest);
    throw fail('errReShadeInstall', { exit: result && result.code, output: result && result.output });
  }
  if (gameInstance) {
    manifest.reshade.installedByUs = !hookExisted;
    manifest.reshade.file = hook;
  }
  captureReShadeAttempt(manifest, exeDir, known, hook, hookExisted);
  await saveActiveManifest(gameDir, manifest);
  log('reshadeInstalled', { version: pe.getFileVersion(hookPath), file: hook });
  return hookPath;
}

async function applyFeeder(config, log) {
  const {
    gameDir, exePath, api, source, reshadeSetup, setupRunner,
    bitness: requestedBitness, vulkanLayerTarget, registryRunner, emulator, reshadeProxy
  } = config;
  const bitness = requestedBitness || pe.getBitness(exePath);
  const exeDir = path.dirname(exePath);
  if (!canWrite(exeDir)) throw fail('errNoWriteAccess');
  if (!source.hasNeuralRendering) throw fail('errNoNeuralRuntime');
  const feederReady = source.feeder && (bitness === 32
    ? (source.feeder.ok32 ?? source.feeder.ok)
    : (source.feeder.ok64 ?? source.feeder.ok));
  if (!feederReady) {
    throw fail('errFeederSupportMissing');
  }
  // DirectDraw, like DX8, exists only as a 32-bit wrapper: dgVoodoo ships
  // DDraw.dll under MS\x86 and nowhere else, because no 64-bit game ever used
  // it. #150 is the Genesis emulators this reaches. DirectX 10 presents via
  // DXGI (dxgi.dll), which ReShade hooks identically to DirectX 11.
  if (!['dxgi', 'ddraw', 'd3d8', 'd3d9', 'd3d10', 'opengl', 'vulkan'].includes(api) ||
      ((api === 'd3d8' || api === 'ddraw') && bitness !== 32)) {
    throw fail('errFeederApiUnsupported', { api, bitness });
  }
  if (api === 'vulkan' && (!source.feeder.vulkanOk || !vulkanLayerTarget)) {
    throw fail('errVulkanSupportMissing');
  }

  // The in-process consumer and the separate host for 32-bit games both load x64 NGX DLLs.
  const hostDir = bitness === 32 ? path.join(exeDir, 'host64') : exeDir;
  for (const name of ['nvngx_dlss.dll', 'nvngx_dlssnr.dll']) {
    const dest = path.join(hostDir, name);
    checkRuntimeRole(gameDir, dest);
    if (fs.existsSync(dest) && pe.getBitness(dest, {dllOnly:true}) !== 64) {
      throw fail('errRuntimeArchitecture', { rel: path.relative(gameDir, dest) });
    }
  }
  const manifest = beginManifest(gameDir, exePath, api);
  manifest.route = 'feeder';
  manifest.game.bitness = bitness;
  manifest.game.apiLabel = config.apiLabel;
  manifest.game.emulator = emulator || null;

  await retireOldShaderCompiler(manifest, gameDir, exeDir, log);
  const payloadByName = new Map(source.payload.map((file) => [file.name.toLowerCase(), file]));
  const neural = payloadByName.get('nvngx_dlssnr.dll');
  const dlss = payloadByName.get('nvngx_dlss.dll');
  if (!neural || !dlss) throw fail('errNoNeuralRuntime');

  // D3D8/9 is translated to D3D11 first. ReShade must then hook DXGI; d3d9.dll
  // belongs to dgVoodoo and using ReShade under that same name would bypass it.
  // D3D10 creates its swapchain through DXGI directly.
  let reshadeApi = api === 'd3d10' ? 'dxgi' : api;
  if (api === 'd3d8' || api === 'd3d9' || api === 'ddraw') {
    const dg = source.feeder.dgVoodooDir;
    if (!dg) throw fail('errDgVoodooMissing');
    const dllName = api === 'd3d8' ? 'D3D8.dll' : api === 'ddraw' ? 'DDraw.dll' : 'D3D9.dll';
    const officialDll = path.join(dg, 'MS', bitness === 32 ? 'x86' : 'x64', dllName);
    // Retain compatibility with old x86 payload/test layouts, never use that
    // x86 fallback for SWTOR's 64-bit executable.
    const dgDll = fs.existsSync(officialDll) || bitness === 64 ? officialDll : path.join(dg, dllName);
    const dgConf = path.join(dg, 'dgVoodoo.conf');
    const dgCpl = path.join(dg, 'dgVoodooCpl.exe');
    if (![dgDll, dgConf, dgCpl].every((file) => fs.existsSync(file))) throw fail('errDgVoodooMissing');
    if (pe.getBitness(dgDll) && pe.getBitness(dgDll) !== bitness) throw fail('errReShadeArchitecture');
    // A DirectDraw title reaches Direct3D 7 through D3DImm, and dgVoodoo ships
    // the pair together. Without it, a game that uses both gets half a wrapper.
    const immediate = api === 'ddraw' ? path.join(path.dirname(dgDll), 'D3DImm.dll') : null;
    const activeDgDlls = new Set([dllName.toLowerCase(), ...(immediate ? ['d3dimm.dll'] : [])]);
    for (const staleName of ['DDraw.dll', 'D3DImm.dll', 'D3D8.dll', 'D3D9.dll']) {
      if (activeDgDlls.has(staleName.toLowerCase())) continue;
      const stalePath = path.join(exeDir, staleName);
      if (fs.existsSync(stalePath) && pe.versionMentions(stalePath, 'dgVoodoo')) {
        await trackBeforeWrite(manifest, gameDir, stalePath, { kind: 'disabled-component' });
        await saveActiveManifest(gameDir, manifest);
        await replaceFile.makeWritable(stalePath);
        await fs.promises.unlink(stalePath);
      }
    }
    for (const src of [dgDll, dgCpl, ...(immediate && fs.existsSync(immediate) ? [immediate] : [])]) {
      const rel = await copyTracked(manifest, gameDir, src, path.join(exeDir, path.basename(src)), { kind: 'dgvoodoo' });
      log('added', { rel, version: pe.getFileVersion(src) });
    }
    const confPath = path.join(exeDir, 'dgVoodoo.conf');
    const baseConf = fs.existsSync(confPath)
      ? feederConfig.readText(confPath)
      : feederConfig.readText(dgConf);
    const configuredDg = feederConfig.configureDgVoodoo(baseConf, { bitness, api, preserveExisting: fs.existsSync(confPath) });
    await writeTracked(manifest, gameDir, confPath, configuredDg, { kind: 'config' });
    for (const subDirName of ['e2driver', 'drivers', 'driver', 'renderers']) {
      const subDir = path.join(exeDir, subDirName);
      if (fs.existsSync(subDir) && fs.statSync(subDir).isDirectory()) {
        const subConfig = path.join(subDir, 'dgVoodoo.conf');
        const subText = fs.existsSync(subConfig)
          ? feederConfig.configureDgVoodoo(feederConfig.readText(subConfig), { bitness, api, preserveExisting: true }) : configuredDg;
        await writeTracked(manifest, gameDir, subConfig, subText, { kind: 'config' });
      }
    }
  }
  let legacyRegistration;
  let preloaderInstalled = false;
  if (legacyCompat.supported(bitness, api)) {
    // Use the selected payload, including during a dry-run. The location of
    // the game (e.g. a temporary test directory) must not change the plan.
    // Existing third-party winmm proxies remain owned by the user.
    const winmmSrc = source.feeder.preloader32;
    const winmmDest = path.join(exeDir, 'winmm.dll');
    if (winmmSrc && fs.existsSync(winmmSrc) &&
        (!fs.existsSync(winmmDest) || wasAdded(manifest, path.relative(gameDir, winmmDest)))) {
      if (pe.getBitness(winmmSrc) !== 32) throw fail('errReShadeArchitecture');
      const rel = await copyTracked(manifest, gameDir, winmmSrc, winmmDest, { kind: 'dgvoodoo' });
      log('added', { rel, version: pe.getFileVersion(winmmSrc) });
      preloaderInstalled = true;
      if (process.platform === 'win32' || registryRunner) {
        legacyRegistration = await legacyRegistry.prepare(gameDir, exeDir, manifest.legacyRegistry, registryRunner,
          config.userDataDir, manifest);
        if (legacyRegistration.info) manifest.legacyRegistry = legacyRegistration.info;
      }
      const configPath = path.join(exeDir, legacyCompat.CONFIG);
      await writeTracked(manifest, gameDir, configPath,
        legacyCompat.configure(feederConfig.readText(configPath), exePath, legacyRegistration?.info), { kind: 'config' });
    } else if (winmmSrc && fs.existsSync(winmmSrc) && fs.existsSync(winmmDest)) {
      const reason = require('./reserved-proxies').occupied(winmmDest);
      require('./preview-fs').active()?.notices.add(`${reason} 已保留原文件，跳过可选的 32 位预加载器。`);
    }
  }
  if (['d3d8', 'd3d9', 'ddraw'].includes(api)) reshadeApi = 'dxgi';

  if (api === 'vulkan') {
    manifest.vulkanLayer = await vulkanLayer.register({
      sourceDir: source.feeder.vulkanLayerDir,
      targetDir: vulkanLayerTarget,
      gameDir,
      bitness,
      runner: registryRunner
    });
    await saveActiveManifest(gameDir, manifest);
    log('vulkanLayerInstalled', { global: true, manifest: manifest.vulkanLayer.manifest });
  } else {
    const installedHookPath = await installReShadeAt({
      gameDir, exePath, api: reshadeApi, manifest, reshadeSetup, setupRunner, log, gameInstance: true, bitness, source,
      // A wrapped DirectX 8/9 game becomes a DirectX 11 one inside dgVoodoo, and
      // which name that layer loads is not the same on every setup: some load
      // dxgi.dll, some only d3d11.dll, and where it is the latter ReShade never
      // starts at all, so nothing downstream of it does either - no overlay, no
      // feed, no log to explain it (#343, #374). The name is the person's
      // choice there too now. dxgi.dll stays the default, so nothing changes
      // for an install that already works.
      reshadeProxy
    });
    if (preloaderInstalled && api === 'opengl') {
      const target = path.join(exeDir, 'ReShade32.dll');
      if (fs.existsSync(target) && !wasAdded(manifest, path.relative(gameDir, target)) &&
          (!pe.versionMentions(target, 'ReShade') || pe.getBitness(target) !== 32)) throw fail('errLoaderConflict');
      await copyTracked(manifest, gameDir, installedHookPath, target, { kind: 'reshade' });
    }
  }

  const addonRel = await copyTracked(
    manifest, gameDir, bitness === 32 ? source.feeder.addon32 : source.feeder.addon64,
    path.join(exeDir, bitness === 32 ? 'dlss5-feed.addon32' : 'dlss5-feed.addon64'), { kind: 'feeder' }
  );
  log('addonInstalled', { name: path.basename(addonRel) });
  await copyTreeTracked(
    manifest, gameDir, source.feeder.shaderRoot,
    path.join(exeDir, 'reshade-shaders'), log
  );
  if (
    source.feeder.feedShader &&
    fs.existsSync(source.feeder.feedShader) &&
    path.resolve(source.feeder.feedShader) !== path.resolve(path.join(source.feeder.shaderRoot, 'Shaders', 'DLSS5_Feed.fx'))
  ) {
    await copyTracked(
      manifest, gameDir, source.feeder.feedShader,
      path.join(exeDir, 'reshade-shaders', 'Shaders', 'DLSS5_Feed.fx'),
      { kind: 'shader' }
    );
  }
  const provider = (bitness === 32 || !source.feeder.lumeniteRoot) ? 2 : 3;
  if (source.feeder.lumeniteRoot) {
    // 仅复制 DLSS5_Feed 实际用到的 lumenite_Kernel.fx 与 include 头文件目录，
    // 剔除 7 个未使用的重型光追/AO/反射着色器（避免每次切换分辨率或启动时并发编译 10 个大着色器导致卡死）
    for (const unusedFx of [
      'lumenite_AnamorphicBloom.fx', 'lumenite_LSAO.fx', 'lumenite_QuantAO.fx',
      'lumenite_QuantMotion.fx', 'lumenite_RTAO.fx', 'lumenite_SSSR.fx', 'lumenite_TRAA.fx'
    ]) {
      const staleFx = path.join(exeDir, 'reshade-shaders', 'Shaders', unusedFx);
      if (fs.existsSync(staleFx)) {
        await trackBeforeWrite(manifest, gameDir, staleFx, { kind: 'disabled-component' });
        await saveActiveManifest(gameDir, manifest);
        await replaceFile.makeWritable(staleFx);
        await fs.promises.unlink(staleFx);
      }
    }
    const kernelSrc = path.join(source.feeder.lumeniteRoot, 'Shaders', 'lumenite_Kernel.fx');
    if (fs.existsSync(kernelSrc)) {
      await copyTracked(
        manifest, gameDir, kernelSrc,
        path.join(exeDir, 'reshade-shaders', 'Shaders', 'lumenite_Kernel.fx'), { kind: 'shader' }
      );
    }
    const includeSrc = path.join(source.feeder.lumeniteRoot, 'Shaders', 'include');
    if (fs.existsSync(includeSrc)) {
      await copyTreeTracked(
        manifest, gameDir, includeSrc,
        path.join(exeDir, 'reshade-shaders', 'Shaders', 'include'), log
      );
    }
    await copyTreeTracked(
      manifest, gameDir, path.join(source.feeder.lumeniteRoot, 'Textures'),
      path.join(exeDir, 'reshade-shaders', 'Textures'), log
    );
    for (const name of ['LICENSE.md', 'NOTICE']) {
      const src = path.join(source.feeder.lumeniteRoot, name);
      if (fs.existsSync(src)) await copyTracked(
        manifest, gameDir, src,
        path.join(exeDir, 'reshade-shaders', 'Licenses', `LumeniteFX-${name}`), { kind: 'license' }
      );
    }
  }
  manifest.feeder = { version: source.feeder.version || 'unknown', provider };
  const verifier = path.join(path.dirname(source.feeder.feedShader), '..', '..', 'Verify-DLSS5Feeder.ps1');
  if (fs.existsSync(verifier)) await copyTracked(manifest, gameDir, verifier, path.join(exeDir, 'Verify-DLSS5Feeder.ps1'), { kind: 'diagnostics' });
  const installedShaders = [
    path.join(exeDir, 'reshade-shaders', 'Shaders', 'DLSS5_Feed.fx'),
    path.join(exeDir, 'reshade-shaders', 'Shaders', provider === 3 ? 'lumenite_Kernel.fx' : 'vort_Motion.fx'),
    path.join(exeDir, 'reshade-shaders', 'Shaders', 'ReShade.fxh'),
    path.join(exeDir, 'reshade-shaders', 'Shaders', 'ReShadeUI.fxh'),
    path.join(exeDir, 'reshade-shaders', 'Shaders', 'Includes', 'vort_Defs.fxh'),
    path.join(exeDir, 'reshade-shaders', 'Textures', 'vort_BlueNoise.png')
  ];
  if (!installedShaders.every((file) => fs.existsSync(file))) throw fail('errShaderInstall');

  const gameIniPath = path.join(exeDir, 'ReShade.ini');
  let gameIni = feederConfig.configureGameReShade(feederConfig.readText(gameIniPath), provider);
  const xenia = emulator && emulator.key === 'xenia';
  if (bitness === 64) gameIni = feederConfig.configureConsumer(gameIni, { xenia });
  let preset = feederConfig.presetPath(exeDir, gameIni);
  const presetRel = path.relative(gameDir, preset);
  if (presetRel.startsWith('..') || path.isAbsolute(presetRel)) {
    // Do not modify a shared/global preset outside the selected game. Use a
    // local install preset for this session; restore puts the original INI back.
    gameIni = feederConfig.setIni(gameIni, 'GENERAL', 'PresetPath', '.\\ReShadePreset.ini');
    preset = path.join(exeDir, 'ReShadePreset.ini');
  }
  await writeTracked(manifest, gameDir, gameIniPath, gameIni, { kind: 'config' });
  await writeTracked(
    manifest, gameDir, preset,
    feederConfig.configurePreset(feederConfig.readText(preset), provider, { xenia }), { kind: 'config' }
  );
  const cfgPath = path.join(exeDir, 'dlss5-feed.cfg');
  await writeTracked(
    manifest, gameDir, cfgPath,
    feederConfig.configureFeed(feederConfig.readText(cfgPath)), { kind: 'config' }
  );

  // The Feeder's consumer is always the ordinary one: the Feeder recognises
  // renodx-dlss5*, and the multipass build is a route of its own (#251). A
  // per-game switch could once swap it in here, unseen and unreachable from the
  // app - which is how a game ended up with a multipass nobody had chosen.
  const consumerName = 'renodx-dlss5.addon64';
  const consumerFile = source.feeder.hostAddon;

  await setAsideRivalConsumers(manifest, gameDir, hostDir, consumerName, log);
  const hostExe = bitness === 32 ? path.join(hostDir, 'dlss5-feed-host64.exe') : null;
  const hostFiles = bitness === 32 ? [
    [source.feeder.host64, hostExe, 'feeder'],
    [consumerFile, path.join(hostDir, consumerName), 'addon'],
    [neural.path, path.join(hostDir, neural.name), 'runtime'],
    [dlss.path, path.join(hostDir, dlss.name), 'runtime']
  ] : [
    [consumerFile, path.join(exeDir, consumerName), 'addon'],
    [neural.path, path.join(exeDir, neural.name), 'runtime'],
    [dlss.path, path.join(exeDir, dlss.name), 'runtime']
  ];
  for (const [src, dest, kind] of hostFiles) {
    // The same rule as the native route: a newer DLSS already beside the game
    // stays where it is (#329).
    if (kind === 'runtime' && fs.existsSync(dest)) {
      if (path.basename(dest).toLowerCase() === 'nvngx_dlssnr.dll' && path.relative(src,dest) === '') {
        const rel = path.relative(gameDir,dest);
        const owned = manifest.added.includes(rel) || manifest.replaced.some(row=>row.rel===rel);
        require('./preview-fs').filePurpose(dest,owned ? 'required' : 'reuse');
        continue;
      }
      const current = pe.getFileVersion(dest), ours = pe.getFileVersion(src);
      if (current && ours && compareVersions(current, ours) > 0) {
        log('skipNewerVersion', { rel: path.relative(gameDir, dest), version: current, ours });
        continue;
      }
    }
    const rel = await copyTracked(manifest, gameDir, src, dest, { kind, newVersion: pe.getFileVersion(src) });
    log(kind === 'addon' ? 'addonInstalled' : 'added', { rel, name: path.basename(dest), version: pe.getFileVersion(src) });
  }
  if (bitness === 32) {
    await installReShadeAt({
      gameDir, exePath: hostExe, api: 'dxgi', manifest, reshadeSetup, setupRunner, log, gameInstance: false, bitness: 64, source
    });
    const hostIniPath = path.join(hostDir, 'ReShade.ini');
    await writeTracked(
      manifest, gameDir, hostIniPath,
      feederConfig.configureHostReShade(feederConfig.readText(hostIniPath)), { kind: 'config' }
    );
  }

  // A Vulkan game reaches the helper through the KHR external-interop
  // extensions. Some drivers and emulators do not expose them, and the
  // install then looks perfect and does nothing at all. Feeder ships a loader
  // layer that turns them on for a single launch, so it is placed beside the
  // game with its launcher: no registry key, nothing global, and Restore
  // originals takes it away again.
  if (api === 'vulkan') {
    const layerRoot = bitness === 32 ? source.feeder.feedLayer32 : source.feeder.feedLayer64;
    let layerFiles = [];
    try { layerFiles = fs.readdirSync(layerRoot); } catch { layerFiles = []; }
    const layerDir = path.join(exeDir, 'dlss5-feed-vk-layer');
    for (const name of layerFiles) {
      await copyTracked(manifest, gameDir, path.join(layerRoot, name), path.join(layerDir, name), { kind: 'feeder' });
    }
    if (layerFiles.length) {
      const launcher = layerFiles.find(name => name.toLowerCase().endsWith('.bat'));
      log('feedVkLayerReady', { rel: path.relative(gameDir, path.join(layerDir, launcher || '')) });
    }
  }
  await enableAddonInIni(exeDir, bitness === 32 ? 'dlss5-feed.addon32' : 'dlss5-feed.addon64', log, gameDir, manifest, source.payloadRoot);
  await enableAddonInIni(hostDir, consumerName, log, gameDir, manifest, source.payloadRoot);
  await saveActiveManifest(gameDir, manifest);
  if (legacyRegistration?.commit && !journal.deferExternal(gameDir, 'legacy-registry', legacyRegistration.commit)) await legacyRegistration.commit();
  log('applyDone');
  return manifest;
}

// Keeps ReShade from starting with our add-on switched off, and clears stale
// multi-pass NRPasses>1 left behind by an earlier renodx-dlss.addon64 run.
async function enableAddonInIni(exeDir, addons, log, gameDir, manifest, payloadRoot) {
  const names = Array.isArray(addons) ? addons : [addons];
  if (!names.length) return;
  const localization = /\.addon32$/i.test(names[0]) ? 'dlss5-zh-cn.addon32' : 'dlss5-zh-cn.addon64';
  // 自动同步部署游戏内 Home 菜单全量简体中文化与 32 位神经渲染面板插件 (dlss5-zh-cn.addon64 / dlss5-zh-cn.addon32)
  const tmpRoot = path.resolve(require('os').tmpdir()).toLowerCase();
  const normExeDir = path.resolve(exeDir).toLowerCase();
  const isRealGameDir = !normExeDir.startsWith(tmpRoot);
  if ((payloadRoot || isRealGameDir) && gameDir && manifest) {
    const source = path.join(require('./payload-root').resolvePayloadDir(payloadRoot), 'enhanced', 'zh-cn', localization);
    if (fs.existsSync(source) && fs.existsSync(exeDir)) {
      await copyTracked(manifest, gameDir, source, path.join(exeDir, localization), { kind: 'addon' });
    }
  }

  const ini = path.join(exeDir, 'ReShade.ini');
  if (!fs.existsSync(ini)) return;
  let text = fs.readFileSync(ini, 'utf8');
  let changed = false;
  const enabled = feederConfig.enableAddons(text, [...names,
    ...(fs.existsSync(path.join(exeDir, localization)) ? [localization] : [])]);
  if (enabled !== text) {
    text = enabled;
    changed = true;
    log('addonEnabledInIni');
  }
  if (names.some(name => /^renodx-dlss5\.addon64$/i.test(name))) {
    const isDesktopProfile = manifest && (
      manifest.neuralRendering?.resourceTier === 'full' ||
      manifest.hardwareProfile === 'rtx40_desktop' ||
      manifest.hardwareProfile === 'rtx50_desktop'
    );
    if (!isDesktopProfile) {
      for (const sec of ['RenoDX DLSS', 'RenoDX.DLSS5']) {
        const nrPasses = feederConfig.getIni(text, sec, 'NRPasses');
        if (nrPasses && Number(nrPasses) > 1) {
          text = feederConfig.setIni(text, sec, 'NRPasses', '1');
          changed = true;
        }
      }
    }
    const uiLang = feederConfig.getIni(text, 'RenoDX.DLSS5', 'UiLanguage');
    if ((uiLang && uiLang !== 'zh-Hans' && uiLang !== 'auto') || (isRealGameDir && uiLang !== 'zh-Hans')) {
      text = feederConfig.setIni(text, 'RenoDX.DLSS5', 'UiLanguage', 'zh-Hans');
      changed = true;
    }
  }
  if (isRealGameDir) {
    if (feederConfig.getIni(text, 'OVERLAY', 'UiLanguage') !== 'zh-Hans') {
      text = feederConfig.setIni(text, 'OVERLAY', 'UiLanguage', 'zh-Hans');
      changed = true;
    }
    if (feederConfig.getIni(text, 'RenoDX.DLSS5', 'UiLanguage') !== 'zh-Hans') {
      text = feederConfig.setIni(text, 'RenoDX.DLSS5', 'UiLanguage', 'zh-Hans');
      changed = true;
    }
  }
  if (changed) {
    await writeTracked(manifest, gameDir, ini, text, { kind: 'config' });
  }
}

// Two RenoDX neural consumers in one folder is the fault 2.2.5 shipped: both
// register as "RenoDX DLSS", ReShade keeps whichever loads first and drops the
// other, and which one wins follows the order of the file names rather than the
// route that was picked. Before a consumer goes in, every other renodx-dlss*
// add-on beside it is moved into the backup - tracked like any replaced file,
// so Restore puts the person's own build back - and one this app left there
// itself is simply removed.
const RENODX_CONSUMER = /^renodx-dlss.*\.addon64$/i;
async function setAsideRivalConsumers(manifest, gameDir, dir, keep, log) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (!RENODX_CONSUMER.test(name) || name.toLowerCase() === keep.toLowerCase()) continue;
    const file = path.join(dir, name);
    const ours = wasAdded(manifest, path.relative(gameDir, file));
    const rel = await trackBeforeWrite(manifest, gameDir, file, { kind: 'addon' });
    await saveActiveManifest(gameDir, manifest);
    await replaceFile.makeWritable(file).catch(() => {});
    await fs.promises.unlink(file);
    log(ours ? 'deleted' : 'rivalConsumerSetAside', { rel, name });
  }
}

// A game that ships its own D3DCompiler_47.dll from before the Windows 10 SDK
// cannot compile the neural pass, which is built as cs_5_1: Windows loads the
// game-local copy first, the pass compiles to nothing, and every other sign -
// the install, the add-on, the frame counter - still says it worked. Spider-Man
// Remastered carries 6.3.9600.16384 from 2013 and does exactly that.
//
// Telling the person is not enough, so the file is retired into the backup the
// same way any replaced file is, and Restore puts it back. Only ever when
// Windows has a newer copy of its own to fall back on.
async function retireOldShaderCompiler(manifest, gameDir, exeDir, log, readVersion = pe.getFileVersion) {
  const stale = compatibility.oldShaderCompiler(exeDir, readVersion);
  if (!stale) return false;
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'D3DCompiler_47.dll');
  // Without a working copy in Windows, removing the game's own would leave the
  // game unable to compile anything at all. Leave it and say nothing.
  if (!fs.existsSync(system) || compatibility.oldShaderCompiler(path.dirname(system), readVersion)) return false;

  const rel = await trackBeforeWrite(manifest, gameDir, stale.file, { oldVersion: stale.version, kind: 'shaderCompiler' });
  await saveActiveManifest(gameDir, manifest);
  await replaceFile.makeWritable(stale.file).catch(() => {});
  await fs.promises.unlink(stale.file);
  log('oldShaderCompiler', { rel, version: stale.version });
  return true;
}

const streamlinePlugin = /^sl\.[a-z_]+\.dll$/i;

async function installMultipassStreamline(gameDir, exeDir, bitness, scan, payload, manifest, log) {
  const own = (scan.streamlineFiles || []).some(file => /^sl\.interposer\.dll$/i.test(file.name) && file.bitness === bitness);
  if (own) { log('streamlineKept'); return; }
  for (const item of payload.filter(file => streamlinePlugin.test(file.name))) {
    const dest = path.join(exeDir, item.name);
    if (fs.existsSync(dest) || pe.getBitness(item.path) !== bitness) continue;
    const rel = await copyTracked(manifest, gameDir, item.path, dest, {kind:'streamline',newVersion:item.version});
    (manifest.renodxStreamline ||= {})[rel] = require('./runtime-components').digest(dest);
    log('added', {rel, version:item.version});
  }
}

async function releaseMultipassStreamline(gameDir, exeDir, manifest, log) {
  // Old manifests only listed paths. For these, require a matching shipped
  // fingerprint in addition to the route, executable directory and added entry.
  const known = require('./runtime-catalog.json').packs.filter(p => ['sl-baseline','sl-modern'].includes(p.id))
    .flatMap(p => p.files);
  for (const rel of [...manifest.added]) {
    const name = path.basename(rel);
    if (!streamlinePlugin.test(name) || path.relative(exeDir,path.dirname(path.resolve(gameDir,rel))) !== '') continue;
    const expected = manifest.renodxStreamline?.[rel];
    const legacy = known.filter(f => path.basename(f.path).toLowerCase() === name.toLowerCase());
    if (!expected && !legacy.length) continue;
    if (manifest.replaced.some(item => relKey(item.rel) === relKey(rel))) continue;
    const dest = journal.safePath(gameDir,rel);
    if (fs.existsSync(dest)) {
      const actual = require('./runtime-components').digest(dest);
      if (expected ? actual === expected : legacy.some(f => f.sha256 === actual)) {
        await journal.capture(gameDir,dest);
        await replaceFile.makeWritable(dest);
        await fs.promises.unlink(dest);
        log('neuralModelDisabled',{rel});
      }
    }
    // A game or another tool may have taken over the path since installation.
    // Full restore must not delete that replacement later.
    manifest.added = manifest.added.filter(item => relKey(item) !== relKey(rel));
    setInstalledHash(manifest, rel, null);
  }
  delete manifest.renodxStreamline;
}

async function applySwap(config, onLog) {
  const log = (code, params) => onLog && onLog({ code, params: params || {} });
  const bitness = config.bitness || pe.getBitness(config.exePath);
  if (bitness === 32 || config.route === 'feeder') return applyFeeder(config, log);
  const {
    gameDir, exePath, api, source, reshadeSetup, setupRunner,
    installReShade, addMissingDlss, upgradeReShade, reshadeProxy
  } = config;
  const exeDir = path.dirname(exePath);

  if (!canWrite(exeDir)) throw fail('errNoWriteAccess');
  if (!source.hasNeuralRendering) throw fail('errNoNeuralRuntime');

  // #251: ShortFuse's DLSS Tool is the same shape of install as the native
  // route - ReShade, the neural runtime, one RenoDX add-on beside the game -
  // with a different add-on and two settings of its own. It is not a variant
  // of the Feeder: the Feeder looks for a consumer named renodx-dlss5*,
  // deep-fried-chicken or alexs-toolkit, and this one is none of those.
  const multipass = config.route === 'renodx' &&
    Boolean(source.feeder && source.feeder.multipassAddon) && fs.existsSync(source.feeder.multipassAddon);
  if (config.route === 'renodx' && !multipass) throw fail('errMultipassMissing');

  const scan = await scanGame(gameDir, exePath);
  for (const file of scan.dlssFiles) {
    if (file.featureMismatch && /^nvngx_dlss(?:nr)?\.dll$/i.test(file.name) && file.bitness === bitness)
      checkRuntimeRole(gameDir, file.path);
  }
  const manifest = beginManifest(gameDir, exePath, api);
  manifest.route = multipass ? 'renodx' : 'native';
  manifest.game.apiLabel = config.apiLabel;
  const setup = setupRunner || runSetup;

  await retireOldShaderCompiler(manifest, gameDir, exeDir, log);

  const payloadByName = new Map(source.payload.map((f) => [f.name.toLowerCase(), f]));
  const existing = scan.dlssFiles.filter(file => /^nvngx_dlss(?:nr)?\.dll$/i.test(file.name));

  // Streamline plugins/interposer belong to the game's SDK integration; a
  // newer DLL is not necessarily a drop-in ABI match. Leave SL/FG/RR intact.
  // Upgrade SR/NR only, including Unreal's nested ThirdParty path, and never
  // copy the x64 payload over an x86 tool or secondary executable's runtime.
  for (const file of existing) {
    const replacement = payloadByName.get(file.name.toLowerCase());
    if (!replacement) continue;
    if (file.bitness !== bitness || pe.getBitness(replacement.path, {dllOnly:true}) !== bitness) {
      log('skipRuntimeArchitecture', { rel: file.rel });
      continue;
    }
    if (replacement.version && replacement.version === file.version) {
      log('skipSameVersion', { rel: file.rel, version: file.version });
      continue;
    }
    // Never go backwards (#329). A game, or the person, may carry a newer
    // DLSS than this app ships; it used to be replaced with ours because the
    // versions merely differed. The neural runtime does not need the older one.
    if (replacement.version && file.version && compareVersions(file.version, replacement.version) > 0) {
      log('skipNewerVersion', { rel: file.rel, version: file.version, ours: replacement.version });
      continue;
    }
    await copyTracked(manifest, gameDir, replacement.path, file.path, { oldVersion: file.version, newVersion: replacement.version });
    log('replaced', { rel: file.rel, from: file.version, to: replacement.version });
  }

  // 2) Files that have to sit beside the executable no matter what the game
  //    shipped: the add-on, and the neural-rendering runtime it loads.
  const beside = ['nvngx_dlssnr.dll'];
  if (addMissingDlss && !existing.some(file => /^nvngx_dlss\.dll$/i.test(file.name) && file.bitness === bitness)) beside.push('nvngx_dlss.dll');

  for (const name of new Set(beside)) {
    const item = payloadByName.get(name.toLowerCase());
    if (!item) continue;
    if (pe.getBitness(item.path, {dllOnly:true}) !== bitness) throw fail('errReShadeArchitecture');
    const dest = path.join(exeDir, name);
    const rel = path.relative(gameDir, dest);
    if (fs.existsSync(dest)) {
      if (pe.getBitness(dest, {dllOnly:true}) !== bitness) throw fail('errRuntimeArchitecture', { rel });
      const current = pe.getFileVersion(dest);
      if (current === item.version) {
        log('skipSameVersion', { rel, version: current });
        continue;
      }
      if (current && item.version && compareVersions(current, item.version) > 0) {
        log('skipNewerVersion', { rel, version: current, ours: item.version });
        continue;
      }
      log('replaced', { rel, from: current, to: item.version });
    } else {
      rememberAdded(manifest, rel);
      log('added', { rel, version: item.version });
    }
    await copyTracked(manifest, gameDir, item.path, dest, { newVersion: item.version });
  }

  // 2b) The multipass consumer reaches the neural runtime through NVIDIA's
  //     Streamline. A game with DLSS of its own ships that layer; one without
  //     it does not, and there the tool loaded and never started: "Streamline
  //     interposer not found: sl.interposer.dll" (#336, #239). The app always
  //     carried the files; this route never copied them. A game's own
  //     Streamline is its SDK integration and is never touched or overwritten.
  if (multipass) {
    await installMultipassStreamline(gameDir,exeDir,bitness,scan,source.payload,manifest,log);
  }

  // 3) The RenoDX add-on itself - and no other beside it.
  const addonSource = multipass ? source.feeder.multipassAddon : source.addon;
  const addonName = addonSource ? path.basename(addonSource) : null;
  if (addonName) await setAsideRivalConsumers(manifest, gameDir, exeDir, addonName, log);
  if (addonSource) {
    const dest = path.join(exeDir, addonName);
    await copyTracked(manifest, gameDir, addonSource, dest, { kind: 'addon', newVersion: pe.getFileVersion(addonSource) });
    // Nothing is written into the add-on's own configuration. It ships with
    // defaults that work, it writes its own file on first run, and every value
    // this app set from the outside turned out to be a value it had chosen
    // better for itself. A game installed this way gets the add-on exactly as
    // its author shipped it.
    log('addonInstalled', { name: addonName });
  }

  // 4) ReShade - the add-on is loaded by ReShade, so without it nothing runs.
  const before = inspectReShade(exeDir);
  const setupVersion = reshadeSetup ? path.basename(reshadeSetup).match(/\d+\.\d+\.\d+/)?.[0] : null;
  const setupIsNewer = before.installed && compareVersions(setupVersion, before.version) > 0;
  const haveSetup = reshadeSetup && fs.existsSync(reshadeSetup);
  manifest.reshade.file = before.file;

  // A modded game loads ReShade as an .asi through its own loader. Installing a
  // dxgi.dll proxy on top of that gives the game two ReShades at once, so the
  // only safe move is to upgrade the .asi in place.
  const upgradingAsi = upgradeReShade && before.kind === 'asi' && setupIsNewer;
  const upgradingProxy = upgradeReShade && before.kind === 'proxy' && setupIsNewer;
  const installingFresh = installReShade && (!before.installed || (before.kind === 'proxy' && !before.addonSupport));

  const directProxy = source.feeder && fs.existsSync(path.join(source.feeder.vulkanLayerDir || '', `ReShade${bitness}.dll`));
  if (installingFresh && directProxy) {
    await installReShadeAt({ gameDir, exePath, api, bitness, source, manifest, reshadeSetup, setupRunner, log, gameInstance: true, reshadeProxy });
  } else if (!haveSetup && (installingFresh || upgradingAsi || upgradingProxy)) {
    log('reshadeSetupMissing');
  } else if (upgradingAsi) {
    const proxyPath = path.join(exeDir, 'dxgi.dll');
    if (fs.existsSync(proxyPath)) throw Object.assign(new Error(require('./reserved-proxies').occupied(proxyPath)), {code:'errLoaderConflict'});
    const target = path.join(exeDir, before.file);
    const rel = await trackBeforeWrite(manifest, gameDir, target, { oldVersion: before.version, newVersion: setupVersion });
    await backupReShadeConfig(gameDir, exeDir, manifest);
    const known = listDir(exeDir);
    await journal.capture(gameDir, proxyPath);
    await saveActiveManifest(gameDir, manifest);
    const result = await setup(reshadeSetup, [exePath, '--api', api, '--headless'], log);
    manifest.reshade.filesAdded = newReShadeFiles(exeDir, known);
    if (!fs.existsSync(proxyPath)) {
      throw fail('errReShadeExtract', { exit: result.code, output: result.output });
    }
    const installed = await require('./component-deploy').digest(proxyPath);
    setInstalledHash(manifest, rel, installed);
    await journal.capture(gameDir, target, installed);
    await saveActiveManifest(gameDir, manifest);
    await copyOver(proxyPath, target);
    await fs.promises.unlink(proxyPath);
    log('asiUpgraded', { file: before.file, from: before.version, to: setupVersion });
  } else if (upgradingProxy) {
    const target = path.join(exeDir, before.file);
    const rel = await trackBeforeWrite(manifest, gameDir, target, { oldVersion: before.version, newVersion: setupVersion });
    await backupReShadeConfig(gameDir, exeDir, manifest);
    const known = listDir(exeDir);
    await saveActiveManifest(gameDir, manifest);
    const result = await setup(reshadeSetup, [exePath, '--api', api, '--headless'], log);
    manifest.reshade.filesAdded = newReShadeFiles(exeDir, known);
    const after = inspectReShade(exeDir);
    if (!after.installed || relKey(after.file) !== relKey(before.file)) throw fail('errReShadeUpgrade', { exit: result.code, output: result.output });
    setInstalledHash(manifest, rel, await require('./component-deploy').digest(target));
    rememberReplacement(manifest, { rel, newVersion: after.version });
    log('proxyUpgraded', { from: before.version, to: after.version });
  } else if (installingFresh) {
    await backupReShadeConfig(gameDir, exeDir, manifest);
    const known = listDir(exeDir);
    const hookPath = path.join(exeDir, hookForApi(api));
    const hookExisted = fs.existsSync(hookPath);
    await trackBeforeWrite(manifest, gameDir, hookPath, { kind: 'reshade' });
    await saveActiveManifest(gameDir, manifest);
    let result;
    try {
      result = await setup(reshadeSetup, [exePath, '--api', api, '--headless'], log);
    } catch (error) {
      captureReShadeAttempt(manifest, exeDir, known, path.basename(hookPath), hookExisted);
      await saveActiveManifest(gameDir, manifest);
      throw error;
    }
    let after = inspectReShade(exeDir);

    // An encrypted Xbox executable is still a valid install target, but the
    // official ReShade installer cannot identify it. Extract with our readable
    // x64 helper and deploy the exact same proxy into the writable game folder.
    if (!after.installed || !after.addonSupport) {
      const fallback = await installReShadeFromHelper({
        gameDir, exeDir, api, bitness, source, reshadeSetup,
        setupRunner, manifest, log
      });
      if (fallback && fallback.ok) after = fallback.reshade;
    }
    if (after.installed && after.addonSupport) {
      manifest.reshade.installedByUs = !hookExisted;
      manifest.reshade.file = after.file;
      manifest.reshade.filesAdded = newReShadeFiles(exeDir, known);
      log('reshadeInstalled', { version: after.version, file: after.file });
    } else if (after.installed) {
      log('reshadeNoAddonSupport');
    } else {
      captureReShadeAttempt(manifest, exeDir, known, path.basename(hookPath), hookExisted);
      await saveActiveManifest(gameDir, manifest);
      throw fail('errReShadeInstall', { exit: result.code, output: result.output });
    }
    captureReShadeAttempt(manifest, exeDir, known, path.basename(hookPath), hookExisted);
    await saveActiveManifest(gameDir, manifest);
  } else if (before.installed) {
    log('reshadeAlreadyThere', {
      version: before.version,
      file: before.file,
      kind: before.kind,
      addonSupport: before.addonSupport
    });
    if (setupIsNewer) log('reshadeNewerAvailable', { version: setupVersion });
  }

  // Enable exactly the installed files together, including the chosen consumer.
  // Localization and ReShade.ini only need one tracked update per directory.
  const installedAddons = addonName ? [addonName] : [];
  for (const companion of config.route === 'native' ? (config.companions || []) : []) {
    const name = path.basename(companion);
    await copyTracked(manifest, gameDir, companion, path.join(exeDir, name), { kind: 'addon' });
    installedAddons.push(name);
  }
  await enableAddonInIni(exeDir, installedAddons, log, gameDir, manifest, source.payloadRoot);
  // The multipass tool's settings are not on ReShade's Home tab, where "No
  // effect files found" sends people looking in the wrong place (#336).
  if (multipass) log('multipassNext', { dlss: existing.some((file) => /^nvngx_dlss\.dll$/i.test(file.name)) ? 'yes' : 'no' });

  await saveActiveManifest(gameDir, manifest);

  log('applyDone');
  return manifest;
}

async function checkedOriginalHash(gameDir, manifest, item) {
  const file = originalPath(gameDir, manifest, item.rel);
  journal.safePath(gameDir, path.relative(gameDir, file));
  if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) {
    throw Object.assign(fail('errBackupInvalid'), { message: '缺少原始文件备份：' + item.rel });
  }
  const sha256 = await require('./component-deploy').digest(file);
  if (item.originalSha256 !== undefined && item.originalSha256 !== sha256) {
    throw Object.assign(fail('errBackupInvalid'), { message: '原始备份与首次备份记录不一致，请检查：' + item.rel });
  }
  return sha256;
}

async function restoreTargetHash(gameDir, rel) {
  const file = journal.safePath(gameDir, rel);
  if (!fs.existsSync(file)) return null;
  if (!fs.lstatSync(file).isFile()) throw fail('errUnsafeTarget', { rel });
  return require('./component-deploy').digest(file);
}

function changedRestoreTarget(rel) {
  return Object.assign(fail('errBackendRecovery'), { message: '目标文件在恢复期间已被外部修改，已保留当前文件：' + rel });
}

function isSharedConfigItem(gameDir, manifest, item) {
  return require('./optiscaler-shared-config').isExternalConfig(gameDir, manifest, item) ||
    require('./optional-graphics').isSharedConfig(gameDir, manifest, item.rel);
}

async function verifyAwaitingDetachState(gameDir, restoreCheckpoint, beforeDetach) {
  const journalRecovery = require('./journal-recovery');
  if (restoreCheckpoint) {
    await journalRecovery.verifyRestoreCheckpoint(gameDir);
    return;
  }
  const manifestPath = journal.safePath(gameDir, path.join(BACKUP_DIR, MANIFEST));
  const live = journalRecovery.readReceipt(gameDir, manifestPath);
  if (!['detach-vulkan', 'detach-external'].includes(live.restorePhase)) {
    throw Object.assign(fail('errBackendRecovery'), { message: '活动清单未处于预期的外部清理阶段。' });
  }
  let checked = require('./wuthering-waves').restoreManifest(gameDir, live, false, false);
  checked = require('./neural-file-ownership').migrateOff(checked);
  checked = require('./optiscaler').preserveTunedConfig(gameDir, checked);
  require('./optiscaler-shared-config').recoverLegacyConfig(gameDir, checked);
  const originals = new Set(checked.replaced.map(item => relKey(item.rel)));
  const observed = new Map();
  for (const item of checked.replaced) {
    if (isSharedConfigItem(gameDir, checked, item)) continue;
    const target = journal.safePath(gameDir, item.rel);
    if (!fs.existsSync(target) || !fs.lstatSync(target).isFile()) {
      throw Object.assign(fail('errBackendRecovery'), { message: '外部清理继续前目标原件缺失或异常：' + item.rel });
    }
    const key = receiptKey(item.rel);
    const actual = await require('./component-deploy').digest(target);
    const installed = journalRecovery.knownInstalledHash(checked, item.rel);
    // A game may save settings or patch a restored file between attempts. Only
    // accept a distinct binary patch when both original and deployed hashes
    // are known, and require the same patch throughout this cleanup attempt.
    if (actual !== installed && item.kind === 'config' && !require('./deployment-verification').binary(item.rel)) continue;
    // Old detach receipts predate both the original hash and the local restore summary.
    const expected = item.originalSha256 ?? live.restoreTargetHashes?.[key]
      ?? await checkedOriginalHash(gameDir, checked, item);
    const patch = item.originalSha256 && installed && actual !== installed;
    if (actual !== expected && !(patch && (!beforeDetach || beforeDetach.get(key) === actual))) {
      throw Object.assign(fail('errBackendRecovery'), { message: '外部清理期间目标文件与已还原原件不一致：' + item.rel });
    }
    observed.set(key, actual);
  }
  for (const rel of checked.added) {
    if (originals.has(relKey(rel))) continue;
    if (require('./optional-graphics').isSharedConfig(gameDir, checked, rel)) continue;
    const target = journal.safePath(gameDir, rel);
    if (fs.existsSync(target)) {
      throw Object.assign(fail('errBackendRecovery'), { message: '外部清理继续前应移除的文件仍然存在：' + rel });
    }
  }
  return observed;
}

async function restoreFiles(gameDir, manifest, onLog, { archived = false, skipLegacyRegistry = false, registryRunner, userDataDir, bindRestoreOriginals = false, expectedOriginals = null, expectedAdded = [] } = {}) {
  const log = (code, params) => onLog && onLog({ code, params: params || {} });
  if (manifest.version !== 1 || !Array.isArray(manifest.replaced) || !Array.isArray(manifest.added)) throw fail('errBackupInvalid');
  const expectedOriginalsMap = expectedOriginals?.length
    ? new Map(expectedOriginals.map(entry => [pathKey(journal.safePath(gameDir, entry.rel)), entry]))
    : null;
  if (expectedOriginals?.length) {
    for (const entry of expectedOriginals) {
      const saved = journal.safePath(gameDir, entry.backup);
      if (!fs.existsSync(saved) || !fs.lstatSync(saved).isFile() ||
          await require('./component-deploy').digest(saved) !== entry.sha256) {
        throw Object.assign(fail('errBackendRecovery'), { message: '原始文件备份与中断记录不一致：' + entry.rel });
      }
    }
  }
  manifest = require('./wuthering-waves').restoreManifest(gameDir, manifest, archived, true, onLog);
  const neuralOwnership = require('./neural-file-ownership');
  manifest = neuralOwnership.migrateOff(manifest);
  neuralOwnership.assertSrFiles(gameDir,manifest);
  require('./encore').assertOwnedFiles(gameDir, manifest);
  require('./mfg-files').assertOwnedFiles(gameDir, manifest);
  require('./optiscaler').assertOwnedFiles(gameDir, manifest);
  manifest = require('./optiscaler').preserveTunedConfig(gameDir, manifest);
  if (archived) {
    // The game may have changed after discovery, preview, or a beforeFiles hook.
    const fullArchiveManifest = manifest;
    manifest = archivedFiles(gameDir, manifest);
    if (expectedOriginals?.length) {
      manifest = reconcileArchivedCheckpoint(gameDir, fullArchiveManifest, manifest, expectedOriginals);
    }
    if (!manifest) return { directRestores: [], sharedRestores: [], removed: [] };
  }
  require('./optional-graphics').checkOwned(gameDir, manifest);
  // Validate every path and backup before restoring the first file.
  const originals = new Map();
  const restoreOriginals = [];
  const restoreOriginalsByKey = new Map();
  for (const item of manifest.replaced) {
    originals.set(relKey(item.rel),item);
    const target = journal.safePath(gameDir, item.rel);
    checkNeuralConsumer(gameDir,manifest,item.rel,item);
    await neuralOwnership.checkModel(gameDir,manifest,item.rel,item);
    const backupPath = originalPath(gameDir, manifest, item.rel);
    const backupRel = path.relative(gameDir, backupPath);
    const sha256 = await checkedOriginalHash(gameDir, manifest, item);
    const expected = expectedOriginalsMap?.get(pathKey(target));
    if (expected && (pathKey(journal.safePath(gameDir, expected.backup)) !== pathKey(backupPath) || sha256 !== expected.sha256)) {
      throw Object.assign(fail('errBackendRecovery'), { message: '原始文件备份与中断记录不一致：' + item.rel });
    }
    const binding = { rel: item.rel, backup: backupRel, sha256 };
    restoreOriginals.push(binding);
    restoreOriginalsByKey.set(pathKey(target), binding);
  }
  for (const rel of manifest.added) {
    journal.safePath(gameDir,rel);
    checkNeuralConsumer(gameDir,manifest,rel,originals.get(relKey(rel)));
    await neuralOwnership.checkModel(gameDir,manifest,rel,originals.get(relKey(rel)));
  }
  for (const dir of manifest.addedDirs || []) journal.safePath(gameDir,dir);
  journal.safePath(gameDir, manifest.game.exe);
  // Legacy ASI receipts use the active universal JSON to identify an owned INI
  // field. Read it before restoring any of the originals.
  require('./optiscaler-shared-config').recoverLegacyConfig(gameDir, manifest);
  const alreadyOriginalKeys = new Set();
  const { knownInstalledHash } = require('./journal-recovery');
  const { binary } = require('./deployment-verification');
  const observed = new Map();
  const addedBindings = new Map(expectedAdded.map(entry => [receiptKey(entry.rel), entry]));
  // 先固定整批目标的状态，包括尚未写入事务快照的旧版清单文件。
  async function observe(rel, original, shared = false) {
    const key = pathKey(journal.safePath(gameDir, rel));
    if (observed.has(key)) return;
    const current = await restoreTargetHash(gameDir, rel);
    observed.set(key, current);
    // Shared settings can contain player edits. Bind the live bytes without treating them as deployed binaries.
    if (!current || shared) return;
    const expected = expectedOriginalsMap?.get(key);
    if (original && current === original.sha256) {
      if (expected) alreadyOriginalKeys.add(key);
      return;
    }
    const installed = knownInstalledHash(manifest, rel);
    if (original && bindRestoreOriginals && !archived) original.deployedSha256 = current;
    if (archived || (installed && binary(rel)) || (original && expectedOriginalsMap)) {
      if (current === installed || current === expected?.deployedSha256) return;
      if (original && !installed && !expected?.deployedSha256) {
        throw Object.assign(fail('errBackendRecovery'), { message: '旧记录缺少目标指纹，请先核对并另存该文件，再移出游戏目录后重新预览：' + rel });
      }
      throw changedRestoreTarget(rel);
    }
  }
  async function ensureUnchanged(rel) {
    const key = pathKey(journal.safePath(gameDir, rel));
    if (observed.has(key) && await restoreTargetHash(gameDir, rel) !== observed.get(key)) throw changedRestoreTarget(rel);
  }
  for (const item of manifest.replaced) {
    const original = restoreOriginalsByKey.get(pathKey(journal.safePath(gameDir, item.rel)));
    await observe(item.rel, original, isSharedConfigItem(gameDir, manifest, item));
  }
  for (const rel of manifest.added) {
    if (originals.has(relKey(rel))) continue;
    const shared = require('./optional-graphics').isSharedConfig(gameDir, manifest, rel);
    await observe(rel, undefined, shared);
    if (shared) continue;
    // 旧清单没有安装指纹时，续恢复也只能删除上次已经核对过的插件。
    if (bindRestoreOriginals && !archived && binary(rel) && !knownInstalledHash(manifest, rel)) {
      const current = observed.get(pathKey(journal.safePath(gameDir, rel)));
      const prior = addedBindings.get(receiptKey(rel));
      if (current && !prior && expectedOriginalsMap) {
        throw Object.assign(fail('errBackendRecovery'), { message: '旧恢复记录没有该插件的指纹，请先核对并另存该文件，再移出游戏目录后重新预览：' + rel });
      }
      if (prior && current && current !== prior.sha256) throw changedRestoreTarget(rel);
      if (!prior) addedBindings.set(receiptKey(rel), { rel, sha256: current });
    }
  }
  const exeDir = path.dirname(path.join(gameDir, manifest.game.exe));
  const leftovers = new Set(manifest.reshade?.filesAdded || []);
  if (!archived && manifest.reshade?.installedByUs && manifest.reshade.file) {
    for (const name of [manifest.reshade.file, 'ReShade.ini', 'ReShadePreset.ini', 'ReShade.log']) leftovers.add(name);
  }
  const tracked = new Set([...originals.keys(), ...manifest.added.map(relKey)]);
  for (const name of leftovers) {
    const rel = path.relative(gameDir, path.join(exeDir, name));
    const target = journal.safePath(gameDir, rel);
    if (tracked.has(relKey(rel)) || (fs.existsSync(target) && fs.lstatSync(target).isDirectory())) continue;
    await observe(rel);
  }
  if (!archived) legacyRegistry.checkOwned(manifest.legacyRegistry, gameDir, userDataDir, manifest);
  if (!archived) await require('./anr').removeGeneratedLoader(gameDir, manifest);
  if (!archived && !skipLegacyRegistry && manifest.legacyRegistry) {
    const info = manifest.legacyRegistry;
    const detach = () => legacyRegistry.detach(info, gameDir, registryRunner, userDataDir, manifest);
    if (!journal.deferExternal(gameDir, 'legacy-registry', detach, 'legacy-registry')) await detach();
  }
  if (bindRestoreOriginals) {
    const boundOriginals = [...restoreOriginals];
    const boundKeys = new Set(boundOriginals.map(entry => pathKey(journal.safePath(gameDir, entry.rel))));
    for (const entry of expectedOriginals || []) {
      const key = pathKey(journal.safePath(gameDir, entry.rel));
      if (boundKeys.has(key)) continue;
      boundKeys.add(key);
      boundOriginals.push({ rel: entry.rel, backup: entry.backup, sha256: entry.sha256 });
    }
    if (boundOriginals.length || addedBindings.size) {
      await journal.recordRestoreOriginals(gameDir, boundOriginals, [...addedBindings.values()]);
    }
  }
  const directRestores = [];
  const sharedRestores = [];
  const removed = [];
  for (const item of manifest.replaced) {
    const backupPath = originalPath(gameDir, manifest, item.rel);
    const target = journal.safePath(gameDir, item.rel);
    const targetKey = pathKey(target);
    const planned = restoreOriginalsByKey.get(targetKey);
    journal.safePath(gameDir, path.relative(gameDir, backupPath));
    if (!fs.existsSync(backupPath) || !fs.lstatSync(backupPath).isFile()) {
      throw Object.assign(fail('errBackendRecovery'), { message: 'Missing original backup: ' + item.rel });
    }
    if (alreadyOriginalKeys.has(targetKey)) {
      const backupHash = await require('./component-deploy').digest(backupPath);
      if (planned && backupHash !== planned.sha256) {
        throw Object.assign(fail('errBackendRecovery'), { message: '原始文件备份在还原期间已变化：' + item.rel });
      }
      if (!fs.existsSync(target) || !fs.lstatSync(target).isFile() ||
          await require('./component-deploy').digest(target) !== backupHash) {
        throw Object.assign(fail('errBackendRecovery'), { message: '目标文件在恢复期间已变化，已保留当前文件：' + item.rel });
      }
      directRestores.push({ rel: item.rel, sha256: backupHash });
      continue;
    }
    const backupHash = await checkedOriginalHash(gameDir, manifest, item);
    if (backupHash !== planned.sha256) {
      throw Object.assign(fail('errBackendRecovery'), { message: '原始文件备份在还原期间已变化：' + item.rel });
    }
    await ensureUnchanged(item.rel);
    const external = require('./optiscaler-shared-config').isExternalConfig(gameDir, manifest, item);
    const shared = external || require('./optional-graphics').isSharedConfig(gameDir, manifest, item.rel);
    // Shared handlers can also decide to keep an edited file without writing it.
    const before = observed.get(targetKey);
    await journal.capture(gameDir, target, shared ? undefined : backupHash, { deferWrite: true });
    await ensureUnchanged(item.rel);
    if (!shared) {
      if (before === null) await copyToVacant(gameDir, backupPath, target);
      else await journal.guardedWrite(gameDir, target, () => copyOver(backupPath, target));
      if (await require('./component-deploy').digest(target) !== backupHash) {
        throw Object.assign(fail('errBackendRecovery'), { message: '还原后的文件与原始备份指纹不一致：' + item.rel });
      }
      directRestores.push({ rel: item.rel, sha256: backupHash });
    } else {
      const handled = external
        ? await require('./optiscaler-shared-config').restoreExternal(gameDir, manifest, item)
        : await require('./optional-graphics').restoreSharedConfig(gameDir, manifest, item.rel);
      if (!handled) throw changedRestoreTarget(item.rel);
      sharedRestores.push(item.rel);
    }
    log('restored', { rel: item.rel, version: item.oldVersion || null, kind: item.kind || null });
  }
  // Older manifests can mark the same file both ways. Its saved original wins.
  for (const rel of new Set(manifest.added)) {
    if (originals.has(relKey(rel))) continue;
    await ensureUnchanged(rel);
    if (await require('./optional-graphics').restoreSharedConfig(gameDir, manifest, rel)) continue;
    const target = journal.safePath(gameDir, rel);
    removed.push(rel);
    if (fs.existsSync(target)) {
      await journal.capture(gameDir, target, undefined, { deferWrite: true });
      await ensureUnchanged(rel);
      await journal.guardedWrite(gameDir, target, () => fs.promises.unlink(target));
      log('deleted', { rel });
    }
  }

  for (const rel of [...(manifest.addedDirs || [])].sort((a, b) => b.length - a.length)) {
    const target = journal.safePath(gameDir, rel);
    if (await journal.removeEmptyDirectory(gameDir, target)) log('deleted', { rel });
  }

  for (const name of leftovers) {
    const relFromGame = path.relative(gameDir, path.join(exeDir, name));
    const target = journal.safePath(gameDir, relFromGame);
    if (tracked.has(relKey(relFromGame))) continue;
    if (!fs.existsSync(target)) continue;
    if (fs.statSync(target).isDirectory()) {
      if (!await journal.removeEmptyDirectory(gameDir, target)) continue;
    } else {
      if (!observed.has(pathKey(target))) throw changedRestoreTarget(relFromGame);
      await ensureUnchanged(relFromGame);
      await journal.capture(gameDir, target, undefined, { deferWrite: true });
      await ensureUnchanged(relFromGame);
      await journal.guardedWrite(gameDir, target, () => fs.promises.unlink(target));
      removed.push(relFromGame);
    }
    log('deleted', { rel: name });
  }

  // Final integrity verification while the transaction can still roll back:
  // every direct-copy original must exist on disk with its exact expected
  // digest, and every removed plugin/leftover must remain absent.
  const sharedKeys = new Set(sharedRestores.map(rel => pathKey(journal.safePath(gameDir, rel))));
  const verifiedTargetKeys = new Set();
  for (const item of directRestores) {
    const target = journal.safePath(gameDir, item.rel);
    if (!fs.existsSync(target) || !fs.lstatSync(target).isFile() ||
        await require('./component-deploy').digest(target) !== item.sha256) {
      throw Object.assign(fail('errBackendRecovery'), { message: '还原提交前目标文件缺失或内容已变化：' + item.rel });
    }
    verifiedTargetKeys.add(pathKey(target));
  }
  for (const entry of expectedOriginals || []) {
    const target = journal.safePath(gameDir, entry.rel);
    const key = pathKey(target);
    if (sharedKeys.has(key) || verifiedTargetKeys.has(key)) continue;
    if (!fs.existsSync(target) || !fs.lstatSync(target).isFile() ||
        await require('./component-deploy').digest(target) !== entry.sha256) {
      throw Object.assign(fail('errBackendRecovery'), { message: '还原提交前检查点目标文件未达到预期原件状态：' + entry.rel });
    }
  }
  for (const rel of removed) {
    const target = journal.safePath(gameDir, rel);
    if (fs.existsSync(target)) {
      throw Object.assign(fail('errBackendRecovery'), { message: '还原提交前应移除的文件仍然存在：' + rel });
    }
  }
  return { directRestores, sharedRestores, removed };
}

// #325: a finished restore renames the manifest aside, and everything that
// decides whether the game has anything installed reads the live one. So a
// folder that still carries our files with no live manifest - a restore that
// was interrupted after the rename, a game folder copied or moved, a second
// install written by a build that then rolled back - shows "nothing installed"
// and a dead Restore button, with the files still in the game. The retired
// manifests never went anywhere. The newest one that still describes files
// present in the game is offered instead, and restoring from it is the same
// operation with the same backups: nothing is guessed at.
function retiredManifests(gameDir, onReadError) {
  const root = backupRoot(gameDir);
  let names = [];
  try { names = fs.readdirSync(root); } catch (error) { onReadError?.(error); return []; }
  return names
    .filter((name) => /^manifest\.json\.done(?:-\d+)?$/.test(name))
    .map((name) => {
      const full = path.join(root, name);
      let at = 0;
      try {
        const stat = fs.lstatSync(journal.safePath(gameDir, path.relative(gameDir, full)));
        if (!stat.isFile()) return null;
        at = stat.mtimeMs;
      } catch (error) { onReadError?.(error); return null; }
      return { name, path: full, at };
    })
    .filter(Boolean)
    .sort((a, b) => b.at - a.at);
}
// A retired manifest no longer owns these paths. Select each residual by its
// installed bytes; a matching sibling or a PE version cannot identify it.
function archivedFiles(gameDir, manifest, onReadError) {
  const hashes = new Map();
  for (const records of [manifest.encore?.files, manifest.graphicsRoute?.files, manifest.optiscaler?.fixedFiles,
    manifest.performanceMonitor?.files, manifest.neuralSrFiles, manifest.mfg?.files, manifest.neuralRendering?.modelFiles]) {
    for (const [rel, record] of Object.entries(records || {})) hashes.set(receiptKey(rel), record?.installed ?? record);
  }
  if (process.platform === 'win32') {
    for (const [rel, hash] of Object.entries(manifest.neuralConsumers || {})) hashes.set(receiptKey(rel), hash);
  }
  for (const revision of manifest.componentHistory || []) {
    for (const file of revision.files || []) hashes.set(receiptKey(file.rel), file.after);
  }
  for (const [rel, hash] of Object.entries(manifest.installedFileHashes || {})) hashes.set(receiptKey(rel), hash);
  const {digest} = require('./runtime-components');
  function matches(rel, replaced) {
    const expected = hashes.get(receiptKey(rel));
    if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) return false;
    try {
      const target = journal.safePath(gameDir, rel);
      if (!fs.statSync(target).isFile() || digest(target) !== expected) return false;
      return !replaced || digest(originalPath(gameDir, manifest, rel)) !== expected;
    } catch (error) { onReadError?.(error); return false; }
  }
  const originals = new Set(manifest.replaced.map(item => receiptKey(item.rel)));
  const replaced = manifest.replaced.filter(item => matches(item.rel, true));
  const added = manifest.added.filter(rel => !originals.has(receiptKey(rel)) && matches(rel, false));
  if (!added.length && !replaced.length) return null;
  return { ...manifest, replaced, added, addedDirs: [], reshade: { ...manifest.reshade, filesAdded: [] } };
}
function reconcileArchivedCheckpoint(gameDir, fullManifest, residual, expectedOriginals) {
  if (!expectedOriginals?.length) return residual;
  const fullReplacedByKey = new Map(
    fullManifest.replaced.map(item => [pathKey(journal.safePath(gameDir, item.rel)), item])
  );
  const replaced = residual ? [...residual.replaced] : [];
  const added = residual ? [...residual.added] : [];
  const includedKeys = new Set(replaced.map(item => pathKey(journal.safePath(gameDir, item.rel))));
  const { digest } = require('./runtime-components');
  for (const entry of expectedOriginals) {
    const target = journal.safePath(gameDir, entry.rel);
    const key = pathKey(target);
    const row = fullReplacedByKey.get(key);
    if (!row) {
      throw Object.assign(fail('errBackendRecovery'), { message: '归档备份清单缺少检查点记录的原件项：' + entry.rel });
    }
    if (includedKeys.has(key)) continue;
    if (!fs.existsSync(target)) {
      // Missing direct-copy target under an active checkpoint: restore it from
      // the verified original backup instead of silently skipping it.
      replaced.push(row);
      includedKeys.add(key);
      continue;
    }
    if (fs.lstatSync(target).isFile() && digest(target) === entry.sha256) continue;
    // Target exists with neither deployed nor original bytes (external edit):
    // never overwrite an external edit to force a digest match; fail closed.
    throw Object.assign(fail('errBackendRecovery'), { message: '目标文件在恢复期间已被外部修改，已保留当前文件：' + entry.rel });
  }
  return { ...fullManifest, replaced, added, addedDirs: [], reshade: { ...fullManifest.reshade, filesAdded: [] } };
}
function inspectArchivedManifestEntry(gameDir, entry, onReadError, expectedOriginals = null) {
  let rawManifest = null;
  try { rawManifest = JSON.parse(fs.readFileSync(entry.path, 'utf8')); } catch (error) { onReadError?.(error); return null; }
  if (!rawManifest || rawManifest.version !== 1 || !Array.isArray(rawManifest.added) || !Array.isArray(rawManifest.replaced)) return null;
  try { journal.safePath(gameDir, rawManifest.game?.exe); } catch { return null; }
  let manifest = require('./wuthering-waves').restoreManifest(gameDir, rawManifest, true);
  manifest = require('./neural-file-ownership').migrateOff(manifest);
  const evidence = require('./optiscaler').preserveTunedConfig(gameDir, manifest, {checkingArchive:true});
  let residual = archivedFiles(gameDir, evidence, onReadError);
  if (expectedOriginals?.length) {
    residual = reconcileArchivedCheckpoint(gameDir, evidence, residual, expectedOriginals);
  }
  return residual ? { ...entry, manifest: residual, rawManifest } : null;
}
function recoverableManifest(gameDir, onReadError) {
  for (const entry of retiredManifests(gameDir, onReadError)) {
    const found = inspectArchivedManifestEntry(gameDir, entry, onReadError);
    if (found) return found;
  }
  return null;
}
async function verifiedArchivedManifest(gameDir, expectedArchive, expectedOriginals = null) {
  if (!expectedArchive || typeof expectedArchive.name !== 'string' ||
      !/^manifest\.json\.done(?:-\d+)?$/.test(expectedArchive.name) ||
      typeof expectedArchive.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedArchive.sha256)) {
    throw Object.assign(new Error('归档恢复记录无效。'), { code: 'errBackendRecovery' });
  }
  const archivePath = journal.safePath(gameDir, path.join(BACKUP_DIR, expectedArchive.name));
  const stat = fs.existsSync(archivePath) ? fs.lstatSync(archivePath) : null;
  if (!stat?.isFile() || await require('./component-deploy').digest(archivePath) !== expectedArchive.sha256) {
    throw Object.assign(new Error('归档备份清单缺失或与中断记录不一致。'), { code: 'errBackendRecovery' });
  }
  const recovered = inspectArchivedManifestEntry(gameDir, { name: expectedArchive.name, path: archivePath, at: stat.mtimeMs }, undefined, expectedOriginals);
  if (!recovered) throw Object.assign(new Error('归档备份清单与当前游戏文件不匹配，请重新检查。'), { code: 'errBackendRecovery' });
  return recovered;
}

async function restore(gameDir, onLog, onRestored, { beforeFiles, finishRestore, vulkanLayerTarget, registryRunner, milesDriver, userDataDir, expectedArchive, expectedOriginals, restoreCheckpoint = null } = {}) {
  const log = (code, params) => onLog && onLog({ code, params: params || {} });
  const journalRecovery = require('./journal-recovery');
  if (!restoreCheckpoint && journalRecovery.hasRestoreCheckpoint(gameDir)) {
    restoreCheckpoint = await journalRecovery.verifyRestoreCheckpoint(gameDir);
    if (!expectedArchive && restoreCheckpoint?.archiveRestore) expectedArchive = restoreCheckpoint.archiveRestore;
    if (!expectedOriginals && restoreCheckpoint?.originals) expectedOriginals = restoreCheckpoint.originals;
  }
  if (restoreCheckpoint?.phase === 'committed' && !restoreCheckpoint.detachPending) {
    require('./preview-fs').active()?.notices.add('上次还原已完成，本次仅清理剩余的还原检查点与安全副本，不会改写游戏文件。');
    await journalRecovery.clearRestoreCheckpoint(gameDir, restoreCheckpoint);
    return true;
  }
  if (expectedOriginals?.length && restoreCheckpoint?.phase !== 'committed') {
    for (const entry of expectedOriginals) {
      const saved = journal.safePath(gameDir, entry.backup);
      if (!fs.existsSync(saved) || !fs.lstatSync(saved).isFile() ||
          await require('./component-deploy').digest(saved) !== entry.sha256) {
        throw Object.assign(fail('errBackendRecovery'), { message: '原始文件备份与中断记录不一致：' + entry.rel });
      }
    }
  }
  const manifestPath = journal.safePath(gameDir, path.join(BACKUP_DIR, MANIFEST));
  let manifest = null;
  let restoreSourceManifest = null;
  let archiveRestore = null;
  const liveManifestExists = fs.existsSync(manifestPath);
  if ((expectedArchive || restoreCheckpoint?.kind === 'archive') && liveManifestExists) {
    throw Object.assign(fail('errBackendRecovery'), { message: '检测到与归档还原检查点冲突的活动部署清单，已保留两边现场。' });
  }
  if (restoreCheckpoint?.kind === 'live') {
    const expectedManifestSha = restoreCheckpoint.phase === 'committed' && restoreCheckpoint.detachPending
      ? restoreCheckpoint.detachManifestSha256
      : restoreCheckpoint.manifestSha256;
    if (!liveManifestExists || !fs.lstatSync(manifestPath).isFile() ||
        await require('./component-deploy').digest(manifestPath) !== expectedManifestSha) {
      throw Object.assign(fail('errBackendRecovery'), { message: '部署清单缺失或与还原检查点不一致。' });
    }
  }
  const archived = !liveManifestExists;
  if (!archived) {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } else {
    const recovered = expectedArchive
      ? await verifiedArchivedManifest(gameDir, expectedArchive, expectedOriginals)
      : recoverableManifest(gameDir);
    if (!recovered) throw fail('errNoBackup');
    manifest = recovered.manifest;
    restoreSourceManifest = recovered.rawManifest || recovered.manifest;
    archiveRestore = {
      name: recovered.name,
      sha256: expectedArchive ? expectedArchive.sha256 : await require('./component-deploy').digest(recovered.path),
    };
    log('restoreRecovered', { date: manifest.date, route: manifest.route || null });
  }
  const detachOwnedLayer = !archived && vulkanLayer.checkOwnedTarget(manifest.vulkanLayer, vulkanLayerTarget);
  const detachOwnedRegistry = !archived && legacyRegistry.checkOwned(manifest.legacyRegistry, gameDir, userDataDir, manifest);
  const detachDelta = !archived && manifest.route === 'sm86-delta' && manifest.graphicsRoute?.deltaCache?.owned;
  const detachMiles = !archived && (manifest.graphicsRoute?.milesProfile || require('./miles-profile').owns(gameDir,milesDriver?.base));
  const needsDetach = detachOwnedLayer || detachOwnedRegistry || detachDelta || detachMiles;
  const awaitingDetach = !archived && needsDetach && ['detach-vulkan', 'detach-external'].includes(manifest.restorePhase);
  if (restoreCheckpoint?.phase === 'committed' && restoreCheckpoint.detachPending && !awaitingDetach) {
    throw Object.assign(fail('errBackendRecovery'), { message: '活动清单未处于预期的外部清理阶段。' });
  }
  delete manifest.restorePhase;
  delete manifest.restoreTargetHashes;
  async function retireManifest() {
    const retired = require('./optiscaler').preserveTunedConfig(gameDir, manifest);
    if (retired !== manifest) await saveActiveManifest(gameDir, retired);
    let serial = Date.now();
    let archive;
    do { archive = path.join(backupRoot(gameDir), `${MANIFEST}.done-${serial++}`); } while (fs.existsSync(archive));
    await journal.capture(gameDir, archive);
    await fs.promises.rename(manifestPath, archive);
    return { name: path.basename(archive), sha256: await require('./component-deploy').digest(archive) };
  }
  let beforeDetach = new Map();
  if (!awaitingDetach) {
    await journal.transaction(gameDir, async () => {
      if (beforeFiles) await beforeFiles();
      const summary = await restoreFiles(gameDir, archived ? restoreSourceManifest : manifest, onLog, {
        archived, skipLegacyRegistry: true, userDataDir, bindRestoreOriginals: true, expectedOriginals,
        expectedAdded: restoreCheckpoint?.restoreAdded
      });
      let retiredArchive = null;
      let detachManifestSha256 = null;
      if (needsDetach) {
        // The registry and shared layer are outside the game transaction. Keep
        // a live, retryable record after committing the local restore.
        // Pin the bytes just verified even for legacy originals without a first-backup digest.
        const restoreTargetHashes = Object.fromEntries(summary.directRestores.map(({rel, sha256}) => [receiptKey(rel), sha256]));
        await saveActiveManifest(gameDir, { ...manifest, restoreTargetHashes,
          restorePhase: detachOwnedRegistry || detachDelta || detachMiles ? 'detach-external' : 'detach-vulkan' });
        detachManifestSha256 = await require('./component-deploy').digest(manifestPath);
      } else if (!archived) {
        retiredArchive = await retireManifest();
      }
      if (restoreCheckpoint) {
        await journal.capture(gameDir, journalRecovery.checkpointPath(gameDir));
        restoreCheckpoint = await journalRecovery.markRestoreCheckpointCommitted(gameDir, restoreCheckpoint, {
          retiredArchive,
          detachPending: needsDetach,
          detachManifestSha256,
          removed: summary?.removed || [],
          shared: summary?.sharedRestores || [],
        });
      }
      if (!needsDetach) await finishRestore?.();
    }, { ...(archiveRestore && { archiveRestore }), allowRestoreCheckpoint: true });
    if (restoreCheckpoint && !needsDetach) {
      await journalRecovery.clearRestoreCheckpoint(gameDir, restoreCheckpoint);
      restoreCheckpoint = null;
    }
  } else {
    beforeDetach = await verifyAwaitingDetachState(gameDir, restoreCheckpoint);
  }
  if (detachOwnedLayer) {
    const removed = await vulkanLayer.detach(detachOwnedLayer, gameDir, registryRunner);
    log(removed ? 'vulkanLayerRemoved' : 'vulkanLayerKept');
  } else if (manifest.vulkanLayer) log('vulkanLayerKept');
  if (detachDelta) await require('./delta-cache').detach(gameDir, manifest);
  if (detachMiles) await require('./miles-profile').detach(gameDir,milesDriver);
  if (detachOwnedRegistry) await legacyRegistry.detach(detachOwnedRegistry, gameDir, registryRunner, userDataDir, manifest);
  if (needsDetach) {
    await journal.transaction(gameDir, async () => {
      await verifyAwaitingDetachState(gameDir, restoreCheckpoint, beforeDetach);
      await saveActiveManifest(gameDir, manifest);
      const retiredArchive = await retireManifest();
      if (restoreCheckpoint) {
        await journal.capture(gameDir, journalRecovery.checkpointPath(gameDir));
        restoreCheckpoint = await journalRecovery.markRestoreCheckpointCommitted(gameDir, restoreCheckpoint, {
          retiredArchive,
          detachPending: false,
          removed: restoreCheckpoint.removed,
          shared: restoreCheckpoint.shared,
        });
      }
      await finishRestore?.();
    }, { allowRestoreCheckpoint: true });
    if (restoreCheckpoint) {
      await journalRecovery.clearRestoreCheckpoint(gameDir, restoreCheckpoint);
      restoreCheckpoint = null;
    }
  }
  log('restoreDone', { date: manifest.date, route: manifest.route, game: manifest.game,
    replaced: manifest.replaced.length, added: manifest.added.length });
  onRestored?.(manifest);
  return true;
}

// #155: a ReShade.ini left read-only by an install from before this was fixed
// stays read-only until the next install rewrites it - and updating the app is
// not an install. ReShade then covers the game with an error banner it cannot
// dismiss. Clearing the attribute needs no install and cannot lose anything:
// the file's contents are untouched, only Windows' refusal to let ReShade
// rewrite them is lifted.
async function makeReShadeConfigWritable(exeDir) {
  const cleared = [];
  for (const name of ['ReShade.ini', 'ReShadePreset.ini']) {
    const file = path.join(exeDir, name);
    try {
      const stat = await fs.promises.stat(file);
      // 0o200 is the owner-write bit; Windows clears it for a read-only file.
      if (stat.mode & 0o200) continue;
      if (await replaceFile.makeWritable(file)) cleared.push(name);
    } catch { /* absent, or not ours to change */ }
  }
  return cleared;
}

module.exports = { hookForApi, selectSafeReShadeHook, makeReShadeConfigWritable, applySwap, restore, restoreFiles, checkedOriginalHash, recoverableManifest, retireVulkanDxgi, retireOldShaderCompiler, setAsideRivalConsumers, installMultipassStreamline, releaseMultipassStreamline, checkNeuralConsumer, canWrite, backupRoot, compareVersions, beginManifest, originalPath, copyTracked, writeTracked, saveActiveManifest, enableAddonInIni, trackBeforeWrite, assertFileState, setInstalledHash };
