'use strict';
const fs = require('./preview-fs').fs;
const realFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const journal = require('./file-journal');
const feederConfig = require('./feeder-config');
const { pathKey } = require('./path-key');

const MAX_JSON_BYTES = 512 * 1024;
const MAX_LOG_TAIL = 256 * 1024;
const MAX_EXTERNAL_FILES = 128;

// A ProductName is a hint for the user, never authority to replace a DLL.
// Don't expose arbitrary resource strings or infer an owner from a neighbour.
const proxyProducts = new Map([
  ['ultimate asi loader', 'Ultimate ASI Loader'], ['special k', 'Special K'],
  ['reframework', 'REFramework'], ['script hook v', 'Script Hook V'],
  ['cyber engine tweaks', 'Cyber Engine Tweaks'], ['red4ext', 'RED4ext'],
  ['reshade', 'ReShade'], ['optiscaler', 'OptiScaler'], ['rtx encore', 'RTX Encore'],
  ['dxvk', 'DXVK'], ['dgvoodoo', 'dgVoodoo']
]);
function proxyProduct(file) {
  const name = require('./pe').productName(file);
  return name && proxyProducts.get(name.toLowerCase()) || null;
}

function defaultLocalAppData() {
  if (process.platform === 'win32') {
    return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  }
  return null;
}

function readBoundedJson(file, maxBytes = MAX_JSON_BYTES) {
  try {
    const stat = realFs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > maxBytes) return null;
    return JSON.parse(realFs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isInsideDir(targetPath, rootDir) {
  try {
    const rel = path.relative(path.resolve(rootDir), path.resolve(targetPath));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

function recordedRootForGame(exePath, gameDir) {
  if (typeof exePath !== 'string' || !exePath.trim()) return null;
  try {
    const fullExe = path.resolve(exePath);
    const resolvedGame = path.resolve(gameDir);
    if (isInsideDir(fullExe, resolvedGame)) return resolvedGame;
    const folderName = path.basename(resolvedGame).toLowerCase();
    for (let cur = path.dirname(fullExe); cur && path.dirname(cur) !== cur; cur = path.dirname(cur)) {
      if (path.basename(cur).toLowerCase() === folderName) {
        const rel = path.relative(cur, fullExe);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && realFs.existsSync(path.join(resolvedGame, rel))) {
          return cur;
        }
        return null;
      }
    }
  } catch { /* ignore malformed foreign path */ }
  return null;
}

function rebaseForeignPath(targetPath, recordedRoot, gameDir) {
  try {
    const rel = path.relative(path.resolve(recordedRoot), path.resolve(targetPath));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return journal.safePath(gameDir, rel);
  } catch {
    return null;
  }
}

function readDlss5MasterInstall(gameDir) {
  const manifestFile = path.join(gameDir, '_DLSS5Master_Backup', 'manifest.json');
  const data = readBoundedJson(manifestFile);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const route = String(data.Route ?? data.route ?? '').trim() || null;
  const exe = String(data.Exe ?? data.exe ?? '').trim() || null;
  const date = typeof (data.Date ?? data.date) === 'string' ? (data.Date ?? data.date) : null;
  const replaced = Array.isArray(data.Replaced ?? data.replaced) ? (data.Replaced ?? data.replaced).length : 0;
  const added = Array.isArray(data.Added ?? data.added) ? (data.Added ?? data.added).length : 0;
  const filesCount = replaced + added;
  return {
    id: 'dlss5-master',
    tool: 'DLSS 5 Master',
    route,
    exe,
    date,
    filesCount,
    summary: route
      ? `检测到 DLSS 5 Master 安装记录（路线：${route}，涉及 ${filesCount} 个文件）。`
      : `检测到 DLSS 5 Master 安装记录（涉及 ${filesCount} 个文件）。`
  };
}

function readDlss5ManagerInstalls(gameDir, localAppData) {
  if (!localAppData) return [];
  const installsDir = path.join(localAppData, 'DLSS5Manager', 'Installs');
  let entries;
  try { entries = realFs.readdirSync(installsDir, { withFileTypes: true }); }
  catch { return []; }
  const found = [];
  let count = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
    if (++count > MAX_EXTERNAL_FILES) break;
    const data = readBoundedJson(path.join(installsDir, entry.name), 256 * 1024);
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
    const exePath = typeof data.ExecutablePath === 'string' ? data.ExecutablePath : '';
    const recordedRoot = recordedRootForGame(exePath, gameDir);
    if (!recordedRoot) continue;
    const files = Array.isArray(data.Files) ? data.Files : [];
    let existingTargets = 0;
    for (const item of files) {
      const target = typeof item?.TargetPath === 'string' ? rebaseForeignPath(item.TargetPath, recordedRoot, gameDir) : null;
      if (target && realFs.existsSync(target)) existingTargets++;
    }
    if (files.length > 0 && existingTargets === 0) continue;
    const relExe = path.relative(recordedRoot, path.resolve(exePath));
    found.push({
      id: 'dlss5-manager',
      tool: 'DLSS5Manager',
      route: null,
      exe: relExe && !relExe.startsWith('..') ? relExe : null,
      date: typeof data.InstalledAtUtc === 'string' ? data.InstalledAtUtc : null,
      filesCount: existingTargets || files.length,
      summary: `检测到 DLSS5Manager 安装记录（当前目录存在 ${existingTargets || files.length} 个关联文件）。`
    });
  }
  return found;
}

// RHI records the original DLL name separately from its installed proxy name.
// The per-folder marker also survives a moved game or an unavailable RHI profile.
function rhiCustomDlls(gameDir, folders = [], localAppData = defaultLocalAppData()) {
  const records = new Map();
  const directories = new Set([gameDir, ...folders.filter(Boolean)]);
  const dllName = name => typeof name === 'string' && /^[^\\/:*?"<>|\x00-\x1f]{1,240}\.dll$/i.test(name);
  function record(dir, name, source, digest) {
    if (!dllName(name) || !dllName(source) || typeof dir !== 'string' || !path.isAbsolute(dir) || !isInsideDir(dir, gameDir)) return;
    try {
      const file = journal.safePath(gameDir, path.relative(gameDir, path.join(dir, name)));
      const id = pathKey(file), prior = records.get(id);
      // A local marker is authoritative about the name after a move or rename.
      records.set(id, {file, source, sha256: typeof digest === 'string' && /^[a-f0-9]{64}$/i.test(digest) ? digest.toLowerCase()
        : prior?.source.toLowerCase() === source.toLowerCase() ? prior.sha256 : null});
      directories.add(dir);
    } catch { /* Out-of-tree records and links never own game files. */ }
  }
  if (localAppData) {
    const data = readBoundedJson(path.join(localAppData, 'RHI', 'custom_dll_installs.json'), 4 * 1024 * 1024);
    for (const rows of Object.values(data || {})) if (Array.isArray(rows)) {
      for (const row of rows) if (row) record(row.InstallPath, row.InstalledAs, row.Source, row.Sha256);
    }
  }
  for (const dir of directories) {
    if (!isInsideDir(dir, gameDir)) continue;
    let marker;
    try { marker = journal.safePath(gameDir, path.relative(gameDir, path.join(dir, 'rhi_install.txt'))); }
    catch { continue; }
    const components = readBoundedJson(marker)?.components;
    for (const [component, entry] of Object.entries(components || {})) {
      if (!component.toLowerCase().startsWith('customdll:') || !Array.isArray(entry?.files)) continue;
      for (const name of entry.files) record(dir, name, component.slice('CustomDll:'.length));
    }
  }
  return records;
}

function readRhiInstalls(gameDir, localAppData, exePath) {
  const matchedComponents = new Set();
  for (const fileName of localAppData ? ['installed.json', 'aux_installed.json'] : []) {
    const data = readBoundedJson(path.join(localAppData, 'RHI', fileName));
    if (!data) continue;
    const rows = Array.isArray(data) ? data : (Array.isArray(data.Records) ? data.Records : Object.values(data));
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const installPath = row.InstallPath ?? row.installPath ?? row.GamePath ?? row.gamePath;
      if (typeof installPath !== 'string' || !installPath.trim()) continue;
      if (!isInsideDir(installPath, gameDir) && pathKey(installPath) !== pathKey(gameDir)) continue;
      const fileRel = row.InstalledFileName ?? row.installedFileName ?? row.AddonFileName ?? row.FileName;
      if (typeof fileRel === 'string' && fileRel.trim()) {
        try {
          const candidate = path.join(path.resolve(installPath), path.basename(fileRel));
          if (isInsideDir(candidate, gameDir) && !realFs.existsSync(candidate)) continue;
        } catch { continue; }
      }
      const label = String(row.AuxType ?? row.ModName ?? row.Component ?? fileRel ?? 'Mod').trim();
      if (label) matchedComponents.add(label);
    }
  }
  for (const row of rhiCustomDlls(gameDir, exePath ? [path.dirname(exePath)] : [], localAppData).values()) {
    matchedComponents.add(`${row.source} → ${path.relative(gameDir, row.file)}`);
  }
  if (!matchedComponents.size) return [];
  const list = [...matchedComponents].slice(0, 4).join(' / ');
  return [{
    id: 'rhi',
    tool: 'RHI',
    route: list,
    exe: null,
    date: null,
    filesCount: matchedComponents.size,
    summary: `检测到 RHI 部署记录（${list}）。`
  }];
}

function inspectForeignInstalls(gameDir, { scan = null, hasOwnManifest = false, localAppData = defaultLocalAppData() } = {}) {
  if (typeof gameDir !== 'string' || !path.isAbsolute(gameDir)) return [];
  const results = [];
  const master = readDlss5MasterInstall(gameDir);
  if (master) results.push(master);
  results.push(...readDlss5ManagerInstalls(gameDir, localAppData));
  results.push(...readRhiInstalls(gameDir, localAppData, scan?.chosen?.path));

  if (!hasOwnManifest && results.length === 0 && scan) {
    if (scan.reshade?.installed && scan.reshade.kind !== 'vulkan-layer') {
      const hook = scan.reshade.file || 'ReShade';
      const ver = scan.reshade.version ? ` ${scan.reshade.version}` : '';
      results.push({
        id: 'unrecorded-reshade',
        tool: '外部 ReShade',
        route: hook,
        exe: scan.chosen?.rel || null,
        date: null,
        filesCount: 1,
        summary: `检测到非本软件记录的 ReShade${ver}（${hook}），应用配置前建议核对备份预览。`
      });
    } else if (scan.chosen?.hasOptiScalerConfig) {
      results.push({
        id: 'unrecorded-optiscaler',
        tool: '外部 OptiScaler',
        route: 'OptiScaler.ini',
        exe: scan.chosen.rel || null,
        date: null,
        filesCount: 1,
        summary: '检测到非本软件记录的 OptiScaler 配置文件（OptiScaler.ini）。'
      });
    }
  }
  return results;
}

function parseEarlyLoadCandidatesFromLog(logText) {
  const addons = new Set();
  for (const line of String(logText || '').split(/\r?\n/)) {
    if (!/\b1114\b/.test(line)) continue;
    const match = /Failed to load\s+(?:add-on from\s+)?(["'])(.+?\.addon(?:32|64))\1\s+with error code 1114\b/i.exec(line);
    if (!match) continue;
    const base = path.win32.basename(match[2]);
    if (/^(?:renodx-dlss[\w.-]*\.addon64|(?:renodx-mfgunlock|dlss5-feed[\w.-]*|gitc-uplift)\.addon(?:32|64)|neuralmaster(?:-nvngx\.dll)?\.addon64)$/i.test(base)) addons.add(base);
  }
  return [...addons];
}

function alreadyEarlyAddons(iniText) {
  const raw = feederConfig.getIni(iniText, 'ADDON', 'LoadFromDllMain') || '';
  return new Set(
    raw.split(',')
      .map(item => item.trim().replace(/^\.[\\/]/, '').toLowerCase())
      .filter(Boolean)
  );
}

function readLogTail(file, sinceMs = 0) {
  let fd;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    if (sinceMs > 0 && stat.mtimeMs < sinceMs - 2000) return null;
    fd = fs.openSync(file, 'r');
    const length = Math.min(stat.size, MAX_LOG_TAIL);
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, Math.max(0, stat.size - length));
    return buf.toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function inspectReShadeEarlyLoad(gameDir, scan, manifest) {
  if (typeof gameDir !== 'string' || !path.isAbsolute(gameDir)) {
    return { needed: false, addons: [], targets: [] };
  }
  let exePath = null;
  if (manifest?.game?.exe) {
    try { exePath = journal.safePath(gameDir, manifest.game.exe); } catch { exePath = null; }
  }
  if (!exePath && scan?.chosen?.path) exePath = scan.chosen.path;

  const exeDir = exePath ? path.dirname(exePath) : path.resolve(gameDir);
  const candidateDirs = [exeDir];
  const host64Dir = path.join(exeDir, 'host64');
  if (fs.existsSync(host64Dir)) candidateDirs.push(host64Dir);

  const sinceMs = manifest?.date ? (Date.parse(manifest.date) || 0) : 0;
  const targets = [];
  const allAddons = new Set();

  for (const folder of candidateDirs) {
    const logFile = path.join(folder, 'ReShade.log');
    const text = readLogTail(logFile, sinceMs);
    if (!text) continue;
    const failing = parseEarlyLoadCandidatesFromLog(text)
      .filter(name => fs.existsSync(path.join(folder, name)));
    if (!failing.length) continue;
    const iniFile = journal.safePath(gameDir, path.relative(gameDir, path.join(folder, 'ReShade.ini')));
    const iniText = feederConfig.readText(iniFile);
    const early = alreadyEarlyAddons(iniText);
    const missing = failing.filter(name => !early.has(name.toLowerCase()));
    if (!missing.length) continue;
    targets.push({
      iniPath: iniFile,
      iniRel: path.relative(gameDir, iniFile),
      addons: missing
    });
    for (const addon of missing) allAddons.add(addon);
  }

  return {
    needed: targets.length > 0,
    addons: [...allAddons],
    targets
  };
}

async function applyReShadeEarlyLoad(gameDir) {
  const backends = require('./backend-manager');
  const apply = require('./apply');
  const guards = require('./install-guards');
  const { scanGame } = require('./scan');

  const manifest = backends.readManifest(gameDir);
  const preferredExe = manifest?.game?.exe ? journal.safePath(gameDir, manifest.game.exe) : undefined;
  const scan = await scanGame(gameDir, preferredExe);
  const exePath = preferredExe || scan.chosen?.path;
  const check = inspectReShadeEarlyLoad(gameDir, scan, manifest);
  if (!check.needed) {
    return { ok: true, changed: 0, addons: [] };
  }
  await guards.assertGameClosed(gameDir, exePath);

  return journal.transaction(gameDir, async () => {
    const activeManifest = manifest
      ? apply.beginManifest(gameDir, exePath || path.join(gameDir, 'Game.exe'), manifest.game?.api || scan.chosen?.api || 'dxgi')
      : null;
    for (const target of check.targets) {
      let iniText = feederConfig.readText(target.iniPath);
      for (const addon of target.addons) {
        iniText = feederConfig.setEarlyAddon(iniText, addon, true);
      }
      if (activeManifest) {
        await apply.writeTracked(activeManifest, gameDir, target.iniPath, iniText, { kind: 'config' });
      } else {
        await journal.capture(gameDir, target.iniPath);
        await fs.promises.mkdir(path.dirname(target.iniPath), { recursive: true });
        await require('./replace-file').writeText(target.iniPath, iniText);
      }
    }
    if (activeManifest) {
      await apply.saveActiveManifest(gameDir, activeManifest);
    }
    return { ok: true, changed: check.targets.length, addons: check.addons };
  });
}

module.exports = {
  proxyProduct,
  rhiCustomDlls,
  inspectForeignInstalls,
  inspectReShadeEarlyLoad,
  applyReShadeEarlyLoad,
  parseEarlyLoadCandidatesFromLog,
  recordedRootForGame
};
