'use strict';

// Restart-only checks. Never persist executable commands or accept an external
// target from the journal. Resolve each operation again from an owned receipt.
const path = require('node:path');
const {fs, active} = require('./preview-fs');
const {safePath, atomicJson, pendingPath} = require('./file-journal');
const {pathKey} = require('./path-key');
const {digest} = require('./component-deploy');
const registry = require('./legacy-installscript');
const delta = require('./delta-cache');
const backup = '_DLSS5_Backup';
const manifestRel = path.join(backup, 'manifest.json');

function incomplete(cause, message = 'errBackendRecovery') {
  return Object.assign(new Error(message, {cause}), {code:'errBackendRecovery'});
}

function readReceipt(gameDir, file) {
  let receipt;
  try { receipt = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (cause) { throw incomplete(cause); }
  if (receipt?.version !== 1 || !receipt.game?.exe || !Array.isArray(receipt.replaced) ||
      !Array.isArray(receipt.added) || !Array.isArray(receipt.addedDirs ?? [])) throw incomplete();
  safePath(gameDir, receipt.game.exe);
  for (const item of receipt.replaced) safePath(gameDir, item?.rel);
  for (const rel of [...receipt.added, ...(receipt.addedDirs || [])]) safePath(gameDir, rel);
  return receipt;
}

// Used only if both the active receipt and the normal process query are
// unavailable. A path in an old, unverified journal is insufficient evidence.
async function previousExecutable(gameDir) {
  const pending = safePath(gameDir, path.relative(gameDir, pendingPath(gameDir)));
  const state = JSON.parse(await fs.promises.readFile(pending, 'utf8'));
  const first = state?.files?.[0];
  if (state?.version !== 2 || !first?.existed || !first.sha256 ||
      !/^_DLSS5_Backup\/\.transactions\/[a-f0-9-]+$/.test(state.folder) ||
      first.snapshot !== state.folder + '/0.bin' ||
      pathKey(safePath(gameDir, first.rel)) !== pathKey(path.join(gameDir,manifestRel))) return null;
  const file = safePath(gameDir, first.snapshot);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile() || await digest(file) !== first.sha256) return null;
  return safePath(gameDir, readReceipt(gameDir, file).game.exe);
}

// A committed installation restores from its permanent originals, not the
// short-lived rollback snapshots. Bind both to the same handoff.
async function handoff(gameDir, state) {
  const file = safePath(gameDir, manifestRel);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw incomplete(null, '当前部署清单缺失。');
  const manifestSha256 = await digest(file);
  if (state?.version === 2 && manifestSha256 !== state.manifestSha256)
    throw incomplete(null, '当前部署清单与中断记录不一致。');
  const current = readReceipt(gameDir, file);
  const originalSha256 = [];
  if (state?.version === 2 && (!Array.isArray(state.originalSha256) ||
      state.originalSha256.length !== current.replaced.length)) throw incomplete();
  for (const item of current.replaced) {
    const saved = require('./apply').originalPath(gameDir, current, item.rel);
    if (!fs.existsSync(saved) || !fs.statSync(saved).isFile()) throw incomplete(null, '缺少原始文件备份。');
    if (state?.version === 1) continue;
    const hash = await digest(saved);
    if (state && hash !== state.originalSha256[originalSha256.length])
      throw incomplete(null, '原始文件备份的指纹与中断记录不一致。');
    originalSha256.push(hash);
  }
  return {file,current,manifestSha256,originalSha256};
}
async function recordHandoff(gameDir) {
  const {manifestSha256,originalSha256} = await handoff(gameDir);
  return {manifestSha256,originalSha256};
}
async function checkHandoff(gameDir, state, options) {
  const {file,current,manifestSha256} = await handoff(gameDir, state);
  require('./optional-graphics').checkOwned(gameDir, current);
  delta.checkOwned(gameDir, current, {strict:true});
  registry.checkOwned(current.legacyRegistry, gameDir, options.userDataDir, current);
  if ('vulkanLayerTarget' in options)
    require('./vulkan-layer').checkOwnedTarget(current.vulkanLayer, options.vulkanLayerTarget);
  const entry = state.files.find(item => pathKey(path.resolve(gameDir,item.rel)) === pathKey(file));
  if (!entry) throw incomplete();
  const prior = entry.existed ? readReceipt(gameDir, safePath(gameDir, entry.snapshot)) : null;
  const retiredRegistry = prior?.legacyRegistry && !current.legacyRegistry;
  const retiredDelta = prior?.route === 'sm86-delta' && prior.graphicsRoute?.deltaCache?.owned &&
    prior.graphicsRoute.deltaCache.id !== current.graphicsRoute?.deltaCache?.id;
  // v1 lacked a task list. Only a previously recorded, independently verified
  // owner can justify an idempotent detach. Never replay registration.
  const tasks = state.version === 1
    ? [retiredRegistry && 'legacy-registry', retiredDelta && 'delta-cache'].filter(Boolean)
    : state.cleanup;
  if (!Array.isArray(tasks) || new Set(tasks).size !== tasks.length) throw incomplete();
  const work = [];
  for (const task of tasks) {
    if (task === 'legacy-registry' && retiredRegistry) {
      registry.checkOwned(prior.legacyRegistry, gameDir, options.userDataDir, prior);
      work.push(() => registry.detach(prior.legacyRegistry, gameDir, options.registryRunner, options.userDataDir, prior));
    } else if (task === 'delta-cache' && retiredDelta) {
      delta.checkOwned(gameDir, prior, {strict:true});
      work.push(() => delta.detach(gameDir, prior, {strict:true}));
    } else throw incomplete();
  }
  return {work, file, manifestSha256};
}

async function preserveChanges(gameDir, state) {
  const external = state.phase === 'external-commit';
  for (const item of state.files) {
    const target = safePath(gameDir, item.rel);
    const rel = path.relative(gameDir, target);
    if (/^_DLSS5_Backup[\\/]/i.test(rel) || !fs.existsSync(target)) continue;
    const hash = await digest(target);
    if (state.version === 2 && (hash === item.expected || (!external && hash === item.sha256))) continue;
    // The content-addressed destination also makes a second interrupted
    // recovery safe. Never replace a previous copy, including an edited one.
    const folder = path.join(backup, 'recovery-copies', path.basename(state.folder));
    for (let n = 0; ; n++) {
      if (n >= 64) throw incomplete();
      const copy = safePath(gameDir, path.join(folder, n ? hash + '-' + n : hash, rel));
      if (fs.existsSync(copy)) {
        if (fs.statSync(copy).isFile() && await digest(copy) === hash) break;
        continue;
      }
      await fs.promises.mkdir(path.dirname(copy), {recursive:true});
      await fs.promises.copyFile(target, copy, fs.constants.COPYFILE_EXCL);
      if (await digest(copy) !== hash) throw incomplete();
      break;
    }
    active()?.notices.add('有文件内容与中断记录不符或缺少校验信息。恢复前会先将当前版本另存并校验，副本保留在 _DLSS5_Backup/recovery-copies。');
  }
}

async function prepare(gameDir, state, options) {
  const commit = state.phase === 'external-commit' ? await checkHandoff(gameDir, state, options) : null;
  await preserveChanges(gameDir, state);
  if (!commit) return;
  for (const detach of commit.work) {
    await detach();
    if (state.version === 2) {
      state.cleanup.shift();
      await atomicJson(pendingPath(gameDir), state);
    }
  }
  if (!fs.existsSync(commit.file) || await digest(commit.file) !== commit.manifestSha256) throw incomplete();
}
module.exports = {recordHandoff, prepare, previousExecutable};
