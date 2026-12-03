'use strict';

// LumeniteFX's licence requires redistribution through the author's official
// links. It is therefore sourced from the upstream GitHub repository
// on first use, verified, cached locally, and never bundled in our release.
const fs = require('./preview-fs').fs;
const path = require('path');
const crypto = require('crypto');
const extractZip = require('extract-zip');
const pe = require('./pe');

// 2.87.5 exists because 2.87.4 is flagged by antivirus engines - upstream
// titled the release "Hopefully an AV-undetected version" - and people were
// left with a wrapper their own machine quarantined (#390). Same archive
// layout, so the install path is unchanged.
const DGVOODOO = {
  version: '2.87.5',
  size: 9268078,
  url: 'https://github.com/dege-diosg/dgVoodoo2/releases/download/v2.87.5/dgVoodoo2_87_5.zip',
  sha256: '5ffde6927f7355ca3fdd5d785b581256a8e6539fa13e395a891ade6ba1040850'
};

// 优先从内置离线 payload 查找已验证 SHA-256 的组件压缩包（彻底免除国内用户的 GitHub 网络依赖）
function findBundledComponent(fileName, expectedSha256) {
  const os = require('os');
  const tempDirs = [];
  try {
    const tmp = os.tmpdir();
    for (const name of fs.readdirSync(tmp)) {
      if (/^DLSS5-Swapper/i.test(name)) {
        tempDirs.push(path.join(tmp, name, 'resources', 'payload', 'enhanced', 'components', fileName));
      } else if (/^ns[a-z0-9]+\.tmp$/i.test(name)) {
        tempDirs.push(path.join(tmp, name, 'app', 'resources', 'payload', 'enhanced', 'components', fileName));
        tempDirs.push(path.join(tmp, name, '7z-out', 'resources', 'payload', 'enhanced', 'components', fileName));
      }
    }
  } catch {}
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'payload', 'enhanced', 'components', fileName) : null,
    path.resolve(__dirname, '..', '..', 'payload', 'enhanced', 'components', fileName),
    process.env.PORTABLE_EXECUTABLE_DIR ? path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'payload', 'enhanced', 'components', fileName) : null,
    process.env.PORTABLE_EXECUTABLE_DIR ? path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'resources', 'payload', 'enhanced', 'components', fileName) : null,
    ...tempDirs,
    path.join('E:\\DLSS5-Swapper-Enhanced\\payload\\enhanced\\components', fileName)
  ].filter(Boolean);
  for (const cand of candidates) {
    if (fs.existsSync(cand) && cached(cand, expectedSha256)) return cand;
  }
  return null;
}

async function ensureDgVoodoo(cacheRoot, signal, options) {
  const base = path.join(path.resolve(cacheRoot), 'components', `dgVoodoo2-${DGVOODOO.version}`);
  const archive = base + '.zip';
  if (require('./preview-fs').active()) {
    if (cached(archive, DGVOODOO.sha256) && require('./cache-proof').valid(base, DGVOODOO.sha256)) return base;
    require('./preview-fs').external('需要先准备 dgVoodoo 缓存（不会修改游戏）', 'dgvoodoo');
  }
  if (!cached(archive, DGVOODOO.sha256)) {
    const bundled = findBundledComponent(`dgVoodoo2-${DGVOODOO.version}.zip`, DGVOODOO.sha256);
    if (bundled) {
      await fs.promises.mkdir(path.dirname(archive), { recursive: true });
      await fs.promises.copyFile(bundled, archive);
    } else {
      await downloadRuntimeFile(DGVOODOO, archive, cacheRoot, signal, options);
    }
  }
  // Re-extract the verified archive, never trust previously cached loose DLLs.
  signal?.throwIfAborted();
  await extractZip(archive, { dir: base });
  require('./cache-proof').save(base, DGVOODOO.sha256);
  return base;
}

function missingVCRuntime(bitness, exeDir, systemRoot = process.env.SystemRoot, extra = []) {
  if (!systemRoot) return [];
  const systemDir = path.join(systemRoot, bitness === 32 ? 'SysWOW64' : 'System32');
  const names = ['msvcp140.dll', 'vcruntime140.dll', ...(bitness === 64 ? ['vcruntime140_1.dll'] : []), ...extra];
  return names.filter(name => {
    const local = exeDir && path.join(exeDir, name);
    const file = local && fs.existsSync(local) ? local : path.join(systemDir, name);
    return pe.getBitness(file) !== bitness;
  });
}

const LUMENITE = {
  commit: 'f8cbbb4eccfcb7adf0d74bb358ba349272e3c1e9',
  size: 321062,
  url: 'https://codeload.github.com/umar-afzaal/LumeniteFX/zip/f8cbbb4eccfcb7adf0d74bb358ba349272e3c1e9',
  sha256: '43220f99fc0ffa0216e01ebd657180f8c9d043c939f760283b896ea257f1b6a2'
};

function digest(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// A cached component counts only when it is still on disk and still the pinned
// bytes; an unreadable or removed file simply means "download it again".
function cached(file, expected) {
  try { return digest(file) === expected; } catch { return false; }
}

function networkFetch(url, options) {
  return process.versions.electron && process.type === 'browser'
    ? require('electron').net.fetch(url, options) : fetch(url, options);
}

// Stage with the library downloads so interrupted transfers use the same
// hash-addressed ranges and cache cleanup as models and runtime packs.
async function downloadRuntimeFile(asset, file, userData, signal, options = {}) {
  const {safe, digest:storedDigest} = require('./component-library');
  const root = safe(userData, 'component-library-v1');
  const staging = safe(root, 'downloads/' + crypto.randomUUID());
  const destination = path.join(staging, 'download');
  const name = path.basename(file);
  const progress = (stage, loaded, source, sourceReason, connections) =>
    options.onProgress?.({id:asset.sha256, name, stage, loaded, total:asset.size, source, sourceReason, connections});
  await fs.promises.mkdir(staging, {recursive:true});
  try {
    await require('./download-sources').downloadWithSources(asset, {
      ...options, cacheRoot:root, destination, signal, fetcher:options.fetcher || networkFetch,
      onProgress:(...args) => progress('download', ...args),
    });
    signal?.throwIfAborted();
    progress('verify', asset.size);
    await fs.promises.mkdir(path.dirname(file), {recursive:true});
    signal?.throwIfAborted();
    await require('./publish-file')(destination, file);
    if (await storedDigest(file).catch(() => null) !== asset.sha256)
      throw componentError('componentRemoved', path.dirname(file));
  } finally {
    await fs.promises.rm(staging, {recursive:true, force:true});
  }
}

async function fetchBytes(url, signal, headers = {}) {
  const timeout = AbortSignal.timeout(600000);
  const response = await networkFetch(url, {
    headers: { 'User-Agent': 'NeuralFrame', ...headers },
    // A component is tens of megabytes. Two minutes was a timeout for the
    // connection, not for the transfer, and slow or filtered links lost
    // OptiScaler every time (#370, #373).
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout
  });
  if (!response.ok) throw new Error(`Download failed (${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}

async function download(url, file) {
  const data = await fetchBytes(url);
  const temp = file + '.part';
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(temp, data);
  await fs.promises.rename(temp, file);
}

function componentError(code, message) { return Object.assign(new Error(message), { code }); }

// Three different failures used to arrive as one message about the network.
// The bytes are checked in memory first, so a bad transfer is told apart
// from a file that was verified and then taken away - which is what a
// security tool quarantining dgVoodoo2's wrapper DLLs looks like from here,
// and no amount of retrying the connection fixes it.
// The two steps are injectable so the quarantine case - bytes that verify and
// then are not there - can be exercised without a real antivirus.
async function fetchVerified(url, expected, file, deps = {}) {
  const fetcher = deps.fetchBytes || fetchBytes;
  const read = deps.digest || digest;
  let data;
  // One stalled attempt is not proof that the network is gone. Only the
  // transfer is retried; a checksum that does not match is still final.
  const attempts = deps.attempts || 3;
  for (let attempt = 1; ; attempt++) {
    deps.signal?.throwIfAborted();
    try { data = await fetcher(url, deps.signal); break; }
    catch (cause) {
      deps.signal?.throwIfAborted();
      if (attempt >= attempts) throw componentError('componentNetwork', cause.message);
      await new Promise((resolve) => setTimeout(resolve, attempt * 400));
    }
  }
  deps.signal?.throwIfAborted();
  const received = crypto.createHash('sha256').update(data).digest('hex');
  if (received !== expected) {
    throw componentError('componentChecksum', `expected ${expected}, received ${received}`);
  }
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + crypto.randomUUID() + '.part';
  try {
    await fs.promises.writeFile(temp, data);
    deps.signal?.throwIfAborted();
    await fs.promises.rename(temp, file);
  } finally { await fs.promises.rm(temp, {force:true}).catch(() => {}); }
  let stored = null;
  try { stored = read(file); } catch { stored = null; }
  if (stored !== expected) throw componentError('componentRemoved', path.dirname(file));
}


async function ensureLumenite(cacheRoot, signal, {optional = false, ...options} = {}) {
  const base = path.join(cacheRoot, 'components', `LumeniteFX-${LUMENITE.commit.slice(0, 8)}`);
  const archive = base + '.zip';
  const marker = path.join(base, '.verified');
  let verifiedRoot;
  if (fs.existsSync(marker) && require('./cache-proof').valid(base, LUMENITE.sha256)) {
    try {
      verifiedRoot = fs.readdirSync(base).map(name => path.join(base, name)).find(item => fs.existsSync(path.join(item, 'Shaders')));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (optional && require('./preview-fs').optionalFallback('lumenite', !!verifiedRoot)) return null;
  if (verifiedRoot) {
    if (!require('./preview-fs').active()) {
      const now = new Date();
      await fs.promises.utimes(base, now, now).catch(() => {});
    }
    return verifiedRoot;
  }

  require('./preview-fs').external('需要先准备 LumeniteFX 缓存（不会修改游戏）', 'lumenite');
  if (!cached(archive, LUMENITE.sha256)) {
    try { await fs.promises.unlink(archive); } catch {}
    const bundled = findBundledComponent(`LumeniteFX-${LUMENITE.commit.slice(0, 8)}.zip`, LUMENITE.sha256);
    if (bundled) {
      await fs.promises.mkdir(path.dirname(archive), { recursive: true });
      await fs.promises.copyFile(bundled, archive);
    } else {
      await downloadRuntimeFile(LUMENITE, archive, cacheRoot, signal, options);
    }
  }

  signal?.throwIfAborted();
  await fs.promises.rm(base, { recursive: true, force: true });
  await extractZip(archive, { dir: base });
  const folders = fs.readdirSync(base);
  const root = folders.map((name) => path.join(base, name)).find((item) => fs.existsSync(path.join(item, 'Shaders')));
  if (!root) throw new Error('LumeniteFX archive layout is invalid');
  await fs.promises.writeFile(marker, LUMENITE.sha256, 'utf8');
  require('./cache-proof').save(base, LUMENITE.sha256);
  return root;
}

module.exports = { DGVOODOO_VERSION: DGVOODOO.version, LUMENITE, DGVOODOO, ensureLumenite, ensureDgVoodoo, missingVCRuntime, digest, download, downloadRuntimeFile, fetchBytes, fetchVerified, cached };
