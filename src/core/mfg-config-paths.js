'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { fs } = require('./preview-fs');

const MOD_FOLDER = 'MFG-Unlocker';
const CONTROL = 'RTXMFG-Universal.json';
const STATUS = 'RTXMFG-Universal.status.json';
const UI_CONFIG = 'RTX40MFG-UI.ini';
const MOD_CONTROL = MOD_FOLDER + '/' + CONTROL;
const MOD_UI_CONFIG = MOD_FOLDER + '/' + UI_CONFIG;
const STREAMLINE_FOLDER = 'RTXMFG-Streamline';

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const routeFail = message => Object.assign(new Error(message), { code: 'errGraphicsRoute' });
const validXemfgFrames = (value, allowOff = false) =>
  Number.isInteger(value) && value >= (allowOff ? 1 : 2) && value <= 6;

function usesModFolder(engine) {
  return Boolean(engine?.capabilities?.modFolder);
}

function controlRelName(modFolder) {
  return modFolder ? MOD_CONTROL : CONTROL;
}

function uiConfigRelName(modFolder) {
  return modFolder ? MOD_UI_CONFIG : UI_CONFIG;
}

function statusCandidates(bin) {
  return [
    path.join(bin, MOD_FOLDER, STATUS),
    path.join(bin, STATUS),
  ];
}

// Match upstream diagnostic_paths.h: MFG-Unlocker/RTXMFG-<stem>-<hash>.log
// (up to 40-char sanitized stem + 16 hex path hash), bounded and symlink-free.
function isModLogName(name) {
  return /^RTXMFG-[a-z0-9_-]+-[a-f0-9]{16}\.log$/i.test(name) || /^RTXMFG-Universal\.log$/i.test(name);
}

function discoverModLogs(base, limit = 3) {
  const folder = path.join(base, MOD_FOLDER);
  const candidates = [];
  let handle;
  try {
    const stat = fs.lstatSync(folder);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return [];
    handle = fs.opendirSync(folder);
    for (let budget = 256; budget > 0; budget--) {
      const entry = handle.readSync();
      if (!entry) break;
      if (!entry.isFile() || !isModLogName(entry.name)) continue;
      const file = path.join(folder, entry.name);
      const info = fs.lstatSync(file);
      if (info.isFile() && !info.isSymbolicLink()) {
        candidates.push({ file, name: entry.name, rel: path.join(MOD_FOLDER, entry.name), at: info.mtimeMs });
      }
    }
  } catch { /* Folder absent or unreadable during rotation. */ }
  finally { handle?.closeSync(); }
  candidates.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
  return candidates.slice(0, limit);
}

function isRegularFile(file) {
  try {
    const st = fs.lstatSync(file);
    return st.isFile() && !st.isSymbolicLink();
  } catch { return false; }
}

// Read one bounded snapshot for both validation and migration. In particular,
// never decode/re-encode a player's INI just because its parent folder changed.
function readUiSettings(file) {
  if (!isRegularFile(file)) throw routeFail('UI 配置文件不是普通文件。');
  const fd = fs.openSync(file, 'r');
  let bytes;
  try {
    const size = fs.fstatSync(fd).size;
    if (size > 65536) throw routeFail('UI 配置文件超出 64 KiB 限制。');
    bytes = Buffer.alloc(size);
    if ((size && fs.readSync(fd, bytes, 0, size, 0) !== size) || fs.fstatSync(fd).size !== size)
      throw routeFail('UI 配置文件在读取期间已变化。');
  } finally { fs.closeSync(fd); }
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8';
  if (encoding === 'utf16le' && bytes.length % 2) throw routeFail('UI 配置文件的 UTF-16 数据不完整。');
  const raw = bytes.toString(encoding);
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = raw.slice(bom.length);
  if (text.includes('\0')) throw routeFail('UI 配置文件包含无效的空字节。');
  return { bytes, text, bom, encoding };
}

function removeEmptyModFolder(bin) {
  const folder = path.join(bin, MOD_FOLDER);
  try {
    const stat = fs.lstatSync(folder);
    if (stat.isDirectory() && !stat.isSymbolicLink() && fs.readdirSync(folder).length === 0) {
      fs.rmdirSync(folder);
      return true;
    }
  } catch { /* Non-empty, absent, or protected — leave untouched. */ }
  return false;
}

function resolveControlForInspect(bin, modFolder) {
  const modFile = path.join(bin, MOD_FOLDER, CONTROL);
  const rootFile = path.join(bin, CONTROL);
  const hasMod = isRegularFile(modFile);
  const hasRoot = isRegularFile(rootFile);
  if (modFolder) {
    if (hasMod) return { file: modFile, rel: MOD_CONTROL, conflict: hasRoot ? CONTROL : null };
    if (hasRoot) return { file: rootFile, rel: CONTROL, pendingMigration: true };
    return { file: modFile, rel: MOD_CONTROL };
  }
  if (hasRoot) return { file: rootFile, rel: CONTROL, conflict: hasMod ? MOD_CONTROL : null };
  if (hasMod) return { file: modFile, rel: MOD_CONTROL, pendingMigration: true };
  return { file: rootFile, rel: CONTROL };
}

function resolveUiConfigForInspect(bin, modFolder) {
  const modFile = path.join(bin, MOD_FOLDER, UI_CONFIG);
  const rootFile = path.join(bin, UI_CONFIG);
  const hasMod = isRegularFile(modFile);
  const hasRoot = isRegularFile(rootFile);
  if (modFolder) {
    if (hasMod) return { file: modFile, rel: MOD_UI_CONFIG, conflict: hasRoot ? UI_CONFIG : null };
    if (hasRoot) return { file: rootFile, rel: UI_CONFIG, pendingMigration: true };
    return { file: modFile, rel: MOD_UI_CONFIG };
  }
  if (hasRoot) return { file: rootFile, rel: UI_CONFIG, conflict: hasMod ? MOD_UI_CONFIG : null };
  if (hasMod) return { file: modFile, rel: MOD_UI_CONFIG, pendingMigration: true };
  return { file: rootFile, rel: UI_CONFIG };
}

function readControlJson(file, label = CONTROL) {
  if (!fs.existsSync(file)) return null;
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) {
    throw routeFail(label + ' 超出上游配置格式或 4096 字节限制。');
  }
  const bytes = fs.readFileSync(file);
  let text, data;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    data = JSON.parse(text);
  } catch { throw routeFail(label + ' 不是有效的 UTF-8 JSON 配置。'); }
  // The native parser accepts a flat JSON object with unique, unescaped keys.
  const keys = [...text.matchAll(/"((?:[^"\\]|\\.)*)"\s*(:)?/g)].filter(match => match[2]).map(match => match[1]);
  if (!data || Array.isArray(data) || typeof data !== 'object' || keys.some(key => key.includes('\\')) ||
      keys.length !== Object.keys(data).length || Object.values(data).some(value => value !== null && typeof value === 'object')) {
    throw routeFail(label + ' 包含上游不支持的配置字段。');
  }
  return { data, bytes, sha: hash(bytes) };
}

function validateControlJson(data, { allowXemfgOffFrame = false, label = CONTROL } = {}) {
  if (!Number.isInteger(data.multiplier) || data.multiplier < 1 || data.multiplier > 6 ||
      (Object.hasOwn(data, 'followGame') && typeof data.followGame !== 'boolean') ||
      (Object.hasOwn(data, 'mode') && !['fixed', 'dynamic', ...(data.followGame ? ['follow'] : [])].includes(data.mode)) ||
      (Object.hasOwn(data, 'dlss5') && typeof data.dlss5 !== 'boolean')) {
    throw routeFail(label + ' 的通用倍率或模式无效。');
  }
  for (const key of ['xemfgStandalone', 'xemfgDynamic']) {
    if (Object.hasOwn(data, key) && ![0, 1].includes(data[key])) {
      throw routeFail(label + ' 的 ' + key + ' 需要为 0 或 1。');
    }
  }
  if (Object.hasOwn(data, 'xemfgFrames') && !validXemfgFrames(data.xemfgFrames, allowXemfgOffFrame)) {
    throw routeFail(label + ' 的 xemfgFrames 需要为 ' + (allowXemfgOffFrame ? '1–6' : '2–6') + '。');
  }
}

function serializeControlJson(data, label = CONTROL) {
  const text = JSON.stringify(data) + '\n';
  if (Buffer.byteLength(text) > 4096) throw routeFail(label + ' 超出上游 4096 字节限制。');
  return text;
}

function readXemfgState(data, allowXemfgOffFrame = false) {
  if (allowXemfgOffFrame && data.xemfgFrames === 1) {
    return { multiplier: null, dynamic: false, enabled: false };
  }
  return {
    multiplier: data.xemfgFrames ?? (data.followGame ? 2 : Math.max(2, data.multiplier)),
    dynamic: data.xemfgDynamic === 1,
    enabled: data.xemfgStandalone === 1,
  };
}

function assertNoDualControlConflict(rootExists, modExists) {
  if (rootExists && modExists) {
    throw routeFail('同时检测到 ' + CONTROL + ' 与 ' + MOD_CONTROL + '，无法安全合并或覆盖；请先保留需要的一份并移走另一份。');
  }
}

async function removeMigratedControl(manifest, gameDir, file, expected, backup = true) {
  const apply = require('./apply');
  const journal = require('./file-journal');
  const rel = path.relative(gameDir, file);
  if (backup) {
    // A later switch must never recreate a missing original from an edited config.
    await apply.trackBeforeWrite(manifest, gameDir, file, { kind: 'config', expectedBefore: expected });
    manifest.added = manifest.added.filter(item => path.normalize(item).toLowerCase() !== rel.toLowerCase());
  } else {
    // A game-generated menu needs rollback protection, but no original on restore.
    await apply.assertFileState(gameDir, file, expected);
    await journal.capture(gameDir, file, undefined, { deferWrite: true });
  }
  await apply.assertFileState(gameDir, file, expected);
  await journal.guardedWrite(gameDir, file, () => fs.promises.unlink(file));
  apply.setInstalledHash(manifest, rel, null);
}

async function commitControl({ manifest, gameDir, control, otherControl, current, text, migrating }) {
  const apply = require('./apply');
  const before = current?.sha ?? null;
  await apply.assertFileState(gameDir, otherControl, migrating ? before : null);
  if (text !== null || migrating) {
    // Preserve the exact input bytes when only the location changes.
    await apply.writeTracked(manifest, gameDir, control, text ?? current.bytes, {
      kind: 'config', expectedBefore: migrating ? null : before,
    });
  }
  await apply.assertFileState(gameDir, control, manifest.graphicsRoute.control.installed);
  if (migrating) await removeMigratedControl(manifest, gameDir, otherControl, before);
  else await apply.assertFileState(gameDir, otherControl, null);
}

// Track UI config provenance immutably from first contact across any number of
// 1.8.0 <-> 1.7.x switches:
//   origin: 'root' | 'mod' | 'none' (where player's pre-existing file lived)
//   originRel: UI_CONFIG | MOD_UI_CONFIG | null
//   originSha: SHA-256 of pre-existing bytes (null if origin === 'none')
//   rel: current active path after this install
//   installed: SHA-256 of bytes last observed/written at rel
//   edited: sticky latch set true once player edits or game creates UI
function planUiMigration({ local, old, prevEngine, targetModFolder }) {
  const rootUi = local(UI_CONFIG);
  const modUi = local(MOD_UI_CONFIG);
  const rootExists = fs.existsSync(rootUi);
  const modExists = fs.existsSync(modUi);
  const wasManagedModFolder = Boolean(old && (old.controlRel === MOD_CONTROL || usesModFolder(prevEngine)));
  const prev = old?.uiControl || null;

  const refuseDualUi = () => {
    throw routeFail('同时检测到 ' + UI_CONFIG + ' 与 ' + MOD_UI_CONFIG + '，无法安全合并或覆盖；请先保留需要的一份并移走另一份。');
  };

  if (targetModFolder) {
    if (rootExists && modExists) refuseDualUi();
    if (rootExists && !modExists) {
      const { bytes: rawBytes } = readUiSettings(rootUi);
      const curSha = hash(rawBytes);
      const origin = prev ? prev.origin : 'root';
      const originRel = prev ? prev.originRel : UI_CONFIG;
      const originSha = prev ? prev.originSha : curSha;
      const edited = prev
        ? Boolean(prev.edited || prev.origin === 'none' || (prev.installed && curSha !== prev.installed) || (originSha && curSha !== originSha))
        : false;
      return {
        action: 'to-mod',
        from: rootUi,
        to: modUi,
        rawBytes,
        backupUnownedFrom: origin === 'root',
        uiControl: { origin, originRel, originSha, rel: MOD_UI_CONFIG, installed: curSha, edited },
      };
    }
    if (modExists && !rootExists) {
      const curSha = hash(readUiSettings(modUi).bytes);
      if (!prev) {
        return {
          action: 'none',
          uiControl: { origin: 'mod', originRel: MOD_UI_CONFIG, originSha: curSha, rel: MOD_UI_CONFIG, installed: curSha, edited: false },
        };
      }
      const edited = Boolean(prev.edited || prev.origin === 'none' || (prev.installed && curSha !== prev.installed) || (prev.originSha && curSha !== prev.originSha));
      return {
        action: 'none',
        uiControl: { ...prev, rel: MOD_UI_CONFIG, installed: curSha, edited },
      };
    }
    return {
      action: 'none',
      uiControl: prev || { origin: 'none', originRel: null, originSha: null, rel: null, installed: null, edited: false },
    };
  }

  // Target is < 1.8.0 (root): never move, delete, or merge unowned UI files on fresh <1.8.0 install.
  if (!wasManagedModFolder) {
    return { action: 'none', uiControl: prev };
  }
  if (rootExists && modExists) refuseDualUi();
  if (modExists && !rootExists) {
    const { bytes: rawBytes } = readUiSettings(modUi);
    const curSha = hash(rawBytes);
    const origin = prev ? prev.origin : 'none';
    const originRel = prev ? prev.originRel : null;
    const originSha = prev ? prev.originSha : null;
    const edited = !prev || Boolean(prev.edited || origin === 'none' || (prev.installed && curSha !== prev.installed) || (originSha && curSha !== originSha));
    return {
      action: 'to-root',
      from: modUi,
      to: rootUi,
      rawBytes,
      backupUnownedFrom: origin === 'mod',
      uiControl: { origin, originRel, originSha, rel: UI_CONFIG, installed: curSha, edited },
    };
  }
  if (rootExists && !modExists && prev) {
    const curSha = hash(readUiSettings(rootUi).bytes);
    const edited = Boolean(prev.edited || prev.origin === 'none' || (prev.installed && curSha !== prev.installed) || (prev.originSha && curSha !== prev.originSha));
    return { action: 'none', uiControl: { ...prev, rel: UI_CONFIG, installed: curSha, edited } };
  }
  return { action: 'none', uiControl: prev };
}

async function commitUiMigration({ manifest, gameDir, uiPlan }) {
  if (!uiPlan || uiPlan.action === 'none') return;
  const apply = require('./apply');
  const expected = uiPlan.uiControl.installed;
  await apply.assertFileState(gameDir, uiPlan.from, expected);
  await apply.writeTracked(manifest, gameDir, uiPlan.to, uiPlan.rawBytes, { kind: 'config', expectedBefore: null });
  await apply.assertFileState(gameDir, uiPlan.to, expected);
  const fromRel = path.relative(gameDir, uiPlan.from).toLowerCase();
  const isTracked = manifest.added.some(item => path.normalize(item).toLowerCase() === fromRel) ||
    manifest.replaced.some(item => path.normalize(item.rel).toLowerCase() === fromRel);
  await removeMigratedControl(manifest, gameDir, uiPlan.from, expected, uiPlan.backupUnownedFrom || isTracked);
}

// A legacy receipt may predate originRel. Only a backed-up control file
// beside this executable can serve as the pre-install location.
function controlOrigin(gameDir, manifest, exePath, old, active, fallback) {
  const saved = old?.control;
  if (!saved) return fallback;
  if (saved.originRel !== undefined) {
    if (saved.originRel === null || [CONTROL, MOD_CONTROL].includes(saved.originRel)) return saved.originRel;
    throw routeFail('无法确认原始 MFG 配置位置，已停止还原并保留现有文件。');
  }
  if (saved.created) return null;
  const originals = new Set((manifest.replaced || []).map(item => path.normalize(item.rel).toLowerCase()));
  for (const name of [active, active === MOD_CONTROL ? CONTROL : MOD_CONTROL]) {
    const rel = path.relative(gameDir, path.join(path.dirname(exePath), name));
    if (originals.has(path.normalize(rel).toLowerCase())) return name;
  }
  return fallback;
}

function resolveControlOriginRel({ gameDir, manifest, exePath, old, controlName, otherName, migrating, created }) {
  if (created) return null;
  return controlOrigin(gameDir, manifest, exePath, old, old?.controlRel || controlName,
    migrating ? otherName : controlName);
}

function createSharedConfigHandlers(route, defaultControl = CONTROL) {
  const journal = require('./file-journal');
  const localPath = (gameDir, exePath, name) =>
    journal.safePath(gameDir, path.relative(gameDir, path.join(path.dirname(exePath), name)));

  function isMigratedOldControl(gameDir, manifest, rel) {
    const migratedFrom = Array.isArray(manifest.graphicsRoute?.migratedFrom) ? manifest.graphicsRoute.migratedFrom : [];
    const activeRel = manifest.graphicsRoute?.controlRel || defaultControl;
    const exePath = journal.safePath(gameDir, manifest.game.exe);
    for (const name of migratedFrom) {
      if (name === activeRel || ![CONTROL, MOD_CONTROL].includes(name)) continue;
      const file = localPath(gameDir, exePath, name);
      if (path.relative(gameDir, file) === rel) return file;
    }
    return null;
  }

  function verifyOriginBackup(gameDir, manifest, originItem, originRelName) {
    const apply = require('./apply');
    if (!originItem) {
      throw routeFail('原始配置备份记录缺失，无法安全还原：' + originRelName);
    }
    const backupPath = apply.originalPath(gameDir, manifest, originItem.rel);
    if (!isRegularFile(backupPath)) {
      throw routeFail('原始配置备份缺失或异常，无法安全还原：' + originRelName);
    }
    let original;
    try {
      original = readControlJson(backupPath, originRelName);
    } catch {
      throw routeFail('原始配置备份格式异常，无法安全还原：' + originRelName);
    }
    if (!original || (originItem.originalSha256 !== undefined && original.sha !== originItem.originalSha256))
      throw routeFail('原始配置备份指纹不匹配，无法安全还原：' + originRelName);
  }

  // Copy to a *vacant* first-install slot. Never replace a file recreated by
  // the player while the journal or destination directory was being prepared.
  async function restoreMovedFile(gameDir, source, sourceHash, destination, bytes) {
    const expected = hash(bytes);
    // In a restore journal "expected" is reserved for the original backup.
    // The merged bytes are checked locally and may contain player edits.
    await journal.capture(gameDir, destination, undefined, { deferWrite: true });
    await fs.promises.mkdir(path.dirname(destination), { recursive: true });
    journal.safePath(gameDir, path.relative(gameDir, destination));
    journal.safePath(gameDir, path.relative(gameDir, source));
    if (fs.existsSync(destination) || !isRegularFile(source) || hash(fs.readFileSync(source)) !== sourceHash)
      throw routeFail('配置文件在还原期间已变化，已停止还原并保留现场。');
    await journal.guardedWrite(gameDir, destination, () => fs.promises.writeFile(destination, bytes, { flag: 'wx' }), true);
    if (hash(fs.readFileSync(destination)) !== expected)
      throw routeFail('配置文件在写入后已变化，已停止还原并保留现场。');
    return true;
  }

  function computeRevertedControl(saved, current, label) {
    const data = { ...current.data };
    for (const [k, field] of Object.entries(saved.fields || {})) {
      if (data[k] !== field.value) continue;
      if (Object.hasOwn(field, 'before')) data[k] = field.before;
      else delete data[k];
    }
    if (saved.created && !Object.keys(data).length) return { emptyCreated: true, data };
    if (saved.created) {
      if (!Object.hasOwn(data, 'followGame')) data.followGame = current.data.followGame ?? true;
      if (!Object.hasOwn(data, 'multiplier')) data.multiplier = current.data.multiplier ?? 1;
    }
    // When the player has already reverted our fields, keep the original spelling and whitespace.
    const changed = !isDeepStrictEqual(data, current.data);
    return { changed, bytes: changed ? Buffer.from(serializeControlJson(data, label)) : current.bytes };
  }

  function handleControlRestore(gameDir, manifest, rel, applyWrite) {
    const saved = manifest.graphicsRoute?.control;
    if (!saved) return null;
    const exePath = journal.safePath(gameDir, manifest.game.exe);
    const activeRelName = manifest.graphicsRoute?.controlRel || defaultControl;
    if (![CONTROL, MOD_CONTROL].includes(activeRelName)) throw routeFail('无法确认当前 MFG 配置位置，已停止还原。');
    const activeFile = localPath(gameDir, exePath, activeRelName);
    const activeRel = path.relative(gameDir, activeFile);
    const originRelName = controlOrigin(gameDir, manifest, exePath, manifest.graphicsRoute, activeRelName, null);
    const originFile = originRelName ? localPath(gameDir, exePath, originRelName) : null;
    const originRel = originFile ? path.relative(gameDir, originFile) : null;
    const normRel = path.normalize(rel).toLowerCase();
    const isActive = path.normalize(activeRel).toLowerCase() === normRel;
    const isOrigin = Boolean(originRel && path.normalize(originRel).toLowerCase() === normRel);
    if (!isActive && !isOrigin) return null;

    const sameSlot = Boolean(isActive && isOrigin);

    // Created by NeuralFrame (no pre-existing file) or still sitting at its original pre-install path.
    if (!originRel || sameSlot) {
      const counterpartName = activeRelName === MOD_CONTROL ? CONTROL : MOD_CONTROL;
      const counterpartFile = localPath(gameDir, exePath, counterpartName);
      const counterpartExists = fs.existsSync(counterpartFile);
      let current;
      try {
        current = readControlJson(activeFile, path.basename(activeFile));
      } catch (error) {
        if (error.code === 'errGraphicsRoute') {
          if (counterpartExists) {
            throw routeFail('无法安全还原配置：同时存在外部新建的 ' + counterpartName + ' 与格式异常的 ' + activeRelName + '，请先手动合并后再还原。');
          }
          return true;
        }
        throw error;
      }
      // A missing file in its original slot still has a restorable backup.
      // Never create a duplicate when the player moved it to the other slot.
      if (!current) return !sameSlot || counterpartExists;
      const isEdited = Boolean(saved.edited || saved.installed !== current.sha);
      if (!isEdited) return false;
      if (counterpartExists) {
        throw routeFail('无法安全还原配置：同时存在已修改的 ' + activeRelName + ' 与外部新建的 ' + counterpartName + '，请先手动合并后再还原。');
      }
      let reverted;
      try {
        reverted = computeRevertedControl(saved, current, path.basename(activeFile));
      } catch (error) {
        if (error.code === 'errGraphicsRoute') return true;
        throw error;
      }
      if (reverted.emptyCreated) return false;
      if (!applyWrite || !reverted.changed) return true;
      return (async () => {
        await journal.capture(gameDir, activeFile, undefined, { deferWrite: true });
        if (!isRegularFile(activeFile) || hash(fs.readFileSync(activeFile)) !== current.sha)
          throw routeFail('配置文件在还原期间已变化，已保留玩家的修改。');
        await journal.guardedWrite(gameDir, activeFile, () => require('./replace-file').writeText(activeFile, reverted.bytes));
        return true;
      })();
    }

    // Cross-path migration (originRel !== activeRel):
    // originRel is in manifest.replaced; activeRel is in manifest.added.
    const originExists = fs.existsSync(originFile);
    const activeExists = fs.existsSync(activeFile);
    const originItem = manifest.replaced.find(
      item => path.normalize(item.rel).toLowerCase() === path.normalize(originRel).toLowerCase()
    ) || null;

    if (isOrigin) {
      if (!activeExists) {
        // Active relocated file is absent (already removed in a prior detach pass or removed by user).
        // Preserve any file present at origin; otherwise let apply.js restore the original backup.
        return originExists;
      }
      let current;
      let activeInvalid = false;
      try {
        current = readControlJson(activeFile, activeRelName);
        if (current) validateControlJson(current.data, { allowXemfgOffFrame: true, label: activeRelName });
      } catch (error) {
        if (error.code === 'errGraphicsRoute') activeInvalid = true;
        else throw error;
      }
      if (!current && !activeInvalid) throw routeFail('配置文件在还原期间已变化，请重新预览。');
      const isEdited = !activeInvalid && Boolean(saved.edited || saved.installed !== current.sha);
      if (originExists) {
        if (isEdited || activeInvalid) {
          throw routeFail('无法安全还原配置：同时存在外部新建的 ' + originRelName + ' 与已修改的 ' + activeRelName + '，请先手动合并后再还原。');
        }
        // Active file is untouched tool output; preserve player's externally recreated origin file.
        return true;
      }
      if (activeInvalid) {
        throw routeFail('当前配置文件格式无效或不可信，无法安全迁移还原到 ' + originRelName + '；已保留现有文件：' + activeRelName);
      }
      if (!isEdited) {
        // Untouched across migrations: let apply.js restore exact original bytes from backup.
        return false;
      }
      // Single active managed edited file with empty origin slot: verify backup, revert our untouched fields, write to origin.
      verifyOriginBackup(gameDir, manifest, originItem, originRelName);
      const reverted = computeRevertedControl(saved, current, originRelName);
      if (!applyWrite) return true;
      return restoreMovedFile(gameDir, activeFile, current.sha, originFile, reverted.bytes);
    }

    // isActive (in manifest.added) when originRel !== activeRel:
    if (!activeExists) return true;
    // Loop 1 (isOrigin) has either restored original bytes, written reverted+edited JSON back to originFile,
    // kept an externally recreated originFile (when active is untouched), or thrown on conflict/corruption.
    // Returning false lets apply.js unlink the relocated active file cleanly.
    if (originItem) return false;
    let current;
    try {
      current = readControlJson(activeFile, activeRelName);
    } catch (error) {
      if (error.code === 'errGraphicsRoute') return true;
      throw error;
    }
    if (!saved.edited && saved.installed === current.sha) return false;
    throw routeFail('原始配置备份记录缺失，无法安全还原已修改的 ' + activeRelName + '。');
  }

  function isPreservedUiConfig(gameDir, manifest, rel) {
    const list = Array.isArray(manifest.graphicsRoute?.preservedUiConfigs) ? manifest.graphicsRoute.preservedUiConfigs : [];
    if (!list.some(item => item.toLowerCase() === rel.toLowerCase())) return false;
    return fs.existsSync(journal.safePath(gameDir, rel));
  }

  function inspectUiState(gameDir, manifest, rel) {
    const ui = manifest.graphicsRoute?.uiControl;
    if (!ui) return null;
    const exePath = journal.safePath(gameDir, manifest.game.exe);
    const originRelName = ui.originRel || ui.migratedFrom || null;
    if ([originRelName, ui.rel].some(name => name && ![UI_CONFIG, MOD_UI_CONFIG].includes(name)))
      throw routeFail('无法确认 MFG 界面配置位置，已停止还原。');
    const originFile = originRelName ? localPath(gameDir, exePath, originRelName) : null;
    const originRel = originFile ? path.relative(gameDir, originFile) : null;
    const activeFile = ui.rel ? localPath(gameDir, exePath, ui.rel) : null;
    const activeRel = activeFile ? path.relative(gameDir, activeFile) : null;
    const isOrigin = Boolean(originRel && originRel.toLowerCase() === rel.toLowerCase());
    const isActive = Boolean(activeRel && activeRel.toLowerCase() === rel.toLowerCase());
    if (!isOrigin && !isActive) return null;
    const originExists = Boolean(originFile && fs.existsSync(originFile));
    const activeExists = Boolean(activeFile && fs.existsSync(activeFile));
    const activeBytes = activeExists && ui.origin !== 'none' ? readUiSettings(activeFile).bytes : null;
    const activeSha = activeBytes ? hash(activeBytes) : null;
    const isEdited = Boolean(
      ui.edited ||
      ui.origin === 'none' ||
      (activeSha && ui.installed && activeSha !== ui.installed) ||
      (activeSha && ui.originSha && activeSha !== ui.originSha)
    );
    return {
      ui, originRelName, originFile, originRel, activeFile, activeRel,
      isOrigin, isActive, originExists, activeExists, activeBytes, isEdited,
      sameSlot: Boolean(originRel && activeRel && originRel.toLowerCase() === activeRel.toLowerCase()),
    };
  }

  function handleUiRestore(gameDir, manifest, rel, applyWrite) {
    const info = inspectUiState(gameDir, manifest, rel);
    if (!info) return null;
    // Game/player-created UI with no pre-existing file before install: always keep intact.
    if (info.ui.origin === 'none') return true;
    // File is currently sitting at its original pre-install path.
    if (info.sameSlot) return info.isEdited;
    // File was moved away from originRel -> activeRel.
    if (info.isOrigin) {
      if (info.originExists && info.isEdited) {
        throw routeFail('无法安全还原界面设置：同时存在新建的 ' + info.originRelName + ' 与已修改的 ' + info.ui.rel + '，请先手动合并后再还原。');
      }
      if (info.originExists) return true;
      if (info.isEdited && info.activeBytes) {
        if (!applyWrite) return true;
        return restoreMovedFile(gameDir, info.activeFile, hash(info.activeBytes), info.originFile, info.activeBytes);
      }
      return false;
    }
    // Active relocated file in manifest.added: keep only if edited and no origin backup slot will carry edits back.
    const hasOriginSlot = Boolean(info.originRel && manifest.replaced.some(item => item.rel.toLowerCase() === info.originRel.toLowerCase()));
    return info.isEdited && !hasOriginSlot;
  }

  function isSharedConfig(gameDir, manifest, rel) {
    if (manifest?.route !== route) return false;
    if (isPreservedUiConfig(gameDir, manifest, rel)) return true;
    const uiHandled = handleUiRestore(gameDir, manifest, rel, false);
    if (uiHandled !== null) return uiHandled;
    const controlHandled = handleControlRestore(gameDir, manifest, rel, false);
    if (controlHandled !== null) return controlHandled;
    const migratedOld = isMigratedOldControl(gameDir, manifest, rel);
    if (migratedOld) return fs.existsSync(migratedOld);
    return false;
  }

  async function restoreSharedConfig(gameDir, manifest, rel) {
    if (manifest?.route !== route) return false;
    if (isPreservedUiConfig(gameDir, manifest, rel)) return true;
    const uiHandled = handleUiRestore(gameDir, manifest, rel, true);
    if (uiHandled !== null) return await uiHandled;
    const controlHandled = handleControlRestore(gameDir, manifest, rel, true);
    if (controlHandled !== null) return await controlHandled;
    const migratedOld = isMigratedOldControl(gameDir, manifest, rel);
    if (migratedOld) return fs.existsSync(migratedOld);
    return false;
  }

  return { isSharedConfig, restoreSharedConfig };
}

module.exports = {
  MOD_FOLDER,
  CONTROL,
  STATUS,
  UI_CONFIG,
  MOD_CONTROL,
  MOD_UI_CONFIG,
  STREAMLINE_FOLDER,
  usesModFolder,
  controlRelName,
  uiConfigRelName,
  statusCandidates,
  discoverModLogs,
  removeEmptyModFolder,
  resolveControlForInspect,
  resolveUiConfigForInspect,
  readControlJson,
  readUiSettings,
  validateControlJson,
  serializeControlJson,
  readXemfgState,
  assertNoDualControlConflict,
  removeMigratedControl,
  commitControl,
  planUiMigration,
  commitUiMigration,
  resolveControlOriginRel,
  createSharedConfigHandlers,
};
