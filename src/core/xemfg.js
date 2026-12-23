'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { fs, active: previewActive } = require('./preview-fs');
const pe = require('./pe');
const catalog = require('./runtime-catalog.json');
const routes = require('../shared/install-routes');
const apply = require('./apply');
const journal = require('./file-journal');
const compatibility = require('./compatibility');
const cfgPaths = require('./mfg-config-paths');

const CONTROL = cfgPaths.CONTROL;
const MOD_CONTROL = cfgPaths.MOD_CONTROL;
const PROXY = 'version.dll';
const engine = catalog.packs.find(pack => pack.id === 'mfg-universal');
const notice = catalog.packs.find(pack => pack.id === 'mfg-license');
const intel = catalog.packs.find(pack => pack.id === 'xemfg-intel');
const releases = [
  { pack: engine, item: engine.files.find(file => file.path.endsWith('/MFGUnlocker.dll')), name: PROXY },
  { pack: notice, item: notice.files[0], name: path.basename(notice.files[0].path) },
  ...intel.files.map(item => ({ pack: intel, item, name: path.join('RTXMFG-XeSS', path.basename(item.path)) })),
];
const otherProxyNames = ['dinput8', 'winmm', 'd3d9', 'd3d10', 'd3d11', 'd3d12', 'dxgi', 'dsound',
  'wininet', 'winhttp', 'binkw64', 'bink2w64', 'xinput1_1', 'xinput1_2', 'xinput1_3',
  'xinput1_4', 'xinput9_1_0', 'xinputuap'].map(stem => stem + '.dll');
const conflicting = ['MFGUnlocker.asi', 'OptiScaler/plugins/MFGUnlocker.asi', 'OptiScaler.ini',
  'OptiScaler/OptiScaler.ini', 'renodx-mfgunlock.addon64', 'dlssg_sm86.ini', 'rtx-encore.jsonc', 'dlss5-feed.cfg'];
const neutral = { followGame: true, mode: 'follow', multiplier: 1 };
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const fail = message => Object.assign(new Error(message), { code: 'errGraphicsRoute' });
const conflict = name => fail('目标已由游戏或其他插件使用：' + name);
const validFrames = value => Number.isInteger(value) && value >= 2 && value <= 6;
const statusCache = new Map();
const competingLoaders = [releases[0].item, catalog.packs.find(pack => pack.id === 'mfg-optiscaler-170').files[0],
  catalog.packs.find(pack => pack.id === 'encore').files.find(item => item.path.endsWith('/rtx-encore.dll')),
  catalog.packs.find(pack => pack.id === 'anr').files.find(item => item.path.endsWith('/dxgi.dll'))];

async function intelSelection(id,userData) {
  if (!id) return null;
  if (!userData || !/^[a-f0-9]{64}$/.test(id)) throw fail('请选择已核验的 Intel XeSS 帧生成与 XeLL 组合。');
  const {ComponentLibrary,safe}=require('./component-library');
  const library=new ComponentLibrary(userData), pkg=library.package(id);
  if (pkg.component!==intel.component || !library.compatibility(pkg).gameSelectable)
    throw fail('请选择已核验的 Intel XeSS 帧生成与 XeLL 组合。');
  await library.verify(pkg);
  return {version:pkg.version,files:Object.fromEntries(pkg.files.map(f=>[f.rel,{sha256:f.sha256,size:f.size}])),
    source:name=>safe(library.directory(pkg),name)};
}

function localPath(gameDir, exePath, name) {
  return journal.safePath(gameDir, path.relative(gameDir, path.join(path.dirname(exePath), name)));
}

function matches(file, item, diagnostics = false) {
  if (!fs.existsSync(file)) return false;
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size !== item.size) return false;
  if (!diagnostics || previewActive()) return hash(fs.readFileSync(file)) === item.sha256;
  const stamp = [stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size].join('/');
  let entry = statusCache.get(file);
  if (!entry || entry.stamp !== stamp) {
    entry = { stamp, sha: hash(fs.readFileSync(file)) };
    if (statusCache.size >= 64) statusCache.delete(statusCache.keys().next().value);
    statusCache.set(file, entry);
  }
  return entry.sha === item.sha256;
}

function planControl(current, previous, multiplier, startingLoader, streamMode, { readAllowOff = false, writeAllowOff = false } = {}) {
  const data = { ...current?.data };
  const fields = { ...previous?.fields };
  function set(key, value) {
    if (data[key] === value) return;
    const saved = fields[key];
    if (saved && data[key] === saved.value) fields[key] = { ...saved, value };
    else fields[key] = Object.hasOwn(data, key) ? { before: data[key], value } : { value };
    if (value === undefined) delete data[key];
    else data[key] = value;
  }
  // The native parser requires multiplier even when the standalone host is the
  // only active backend. A missing followGame on a legacy file means "fixed".
  if (!current) for (const [key, value] of Object.entries(neutral)) set(key, value);
  cfgPaths.validateControlJson(data, { allowXemfgOffFrame: readAllowOff, label: CONTROL });
  if (startingLoader && (data.dlss5 === true || (!data.followGame && (data.mode === 'dynamic' || data.multiplier > 1))))
    throw fail('现有配置已开启 NVIDIA 帧生成或神经渲染，请先在原配置中关闭。');
  if (!previous || multiplier !== undefined || !current) {
    set('xemfgStandalone', 1);
    set('xemfgFrames', multiplier ?? 2);
    set('xemfgDynamic', 0);
  } else if (!writeAllowOff && data.xemfgFrames === 1) {
    // 1.8.0 menu Off (xemfgFrames=1) is rejected by 1.7.x; translate to 1.7.x-valid Off on downgrade.
    set('xemfgStandalone', 0);
    const prior = fields.xemfgFrames?.before;
    set('xemfgFrames', validFrames(prior) ? prior : undefined);
  }
  if (streamMode !== undefined) set('xemfgStreamline', streamMode === 'compatibility' ? 2 : undefined);
  cfgPaths.validateControlJson(data, { allowXemfgOffFrame: writeAllowOff, label: CONTROL });
  const changed = !current || Object.keys(data).some(key => data[key] !== current.data[key]) ||
    Object.keys(current.data).some(key => !Object.hasOwn(data, key));
  const text = changed ? cfgPaths.serializeControlJson(data, CONTROL) : null;
  return { text, record: { fields, created: previous?.created ?? !current,
    edited: !!(previous?.edited || (previous && current?.sha !== previous.installed)),
    installed: changed ? hash(text) : current.sha } };
}

async function install(options) {
  const { gameDir, exePath, api, apiLabel, bitness, graphics = {}, target = {} } = options;
  const local = name => localPath(gameDir, exePath, name);
  journal.safePath(gameDir, path.relative(gameDir, exePath));
  const reason = routes.xemfgReason({ ...target, api, apiLabel, bitness,
    launcherProtected: target.launcherProtected || !!require('./wuthering-waves').gameRoot(gameDir, exePath),
    antiCheatWarning: target.antiCheatWarning || compatibility.hasAntiCheat(gameDir, exePath) });
  if (reason) throw fail(reason);
  if (graphics.multiplier !== undefined && !validFrames(graphics.multiplier)) throw fail('独立 XeMFG 固定倍率需要为 2–6 的整数。');
  if (graphics.xeMode !== undefined && (!['auto','compatibility'].includes(graphics.xeMode) ||
      apiLabel !== 'DirectX 12' || !target.hasGameStreamlineFg || !/\bRTX\s*(?:20|30|40|50)\d\d/i.test(options.gpuName || '')))
    throw fail('游戏内帧生成开关需要 RTX 20–50 系列、DX12 和原生 Streamline 帧生成。');
  if (graphics.neural === true || (graphics.engine !== undefined && graphics.engine !== 'XeSS'))
    throw fail('独立 XeMFG 仅支持 XeSS 帧生成。');
  return journal.transaction(gameDir, async () => {
    const manifest = apply.beginManifest(gameDir, exePath, api, { requireSameExe: true });
    if (manifest.route && manifest.route !== 'xemfg') throw conflict(manifest.route);
    const old = manifest.graphicsRoute;
    const reserved = require('./reserved-proxies').reservation(local(PROXY));
    if (reserved && !old) throw fail(reserved);
    const packageId = graphics.mfgPackageId ?? old?.mfgPackageId;
    const selected = await require('./engine-packages').xeMfgSelection(packageId,options);
    const intelPackageId=graphics.intelPackageId ?? old?.intelPackageId;
    const sdk=await intelSelection(intelPackageId,options.userDataDir);
    if (old || manifest.performanceMonitor) require('./optional-graphics').checkOwned(gameDir, manifest);
    for (const name of conflicting) if (fs.existsSync(local(name))) throw conflict(name);
    for (const name of otherProxyNames) {
      const file = local(name);
      if (fs.existsSync(file) && (competingLoaders.some(item => matches(file, item)) ||
          ['MFG Unlocker', 'MFGUnlocker.dll', 'RTXMFG.dll', 'OptiScaler'].some(marker => pe.versionMentions(file, marker))))
        throw conflict(name);
    }
    const files = { ...old?.files };
    const pending = [];
    for (const release of releases) {
      const {pack,name} = release;
      const member=path.basename(name);
      const item = name === PROXY && selected ? selected : pack===intel && sdk ? sdk.files[member] : release.item;
      const dest = local(name);
      if (matches(dest, item)) continue;
      const rel = path.relative(gameDir,dest);
      const owned=old?.files?.[rel];
      const exists = fs.existsSync(dest);
      if (exists && !(owned && (name===PROXY && require('./engine-packages').identify('mfg-universal',owned,options.userDataDir).verified ||
          pack===intel && owned===(old.intelPackageId ? old.intelFiles?.[member]?.sha256 : release.item.sha256)))) {
        if (name === PROXY) throw fail(require('./reserved-proxies').occupied(dest) + ' XeMFG 需要此入口，请在原工具中核对。');
        throw conflict(name);
      }
      const src = name === PROXY && selected ? selected.filePath : pack===intel && sdk ? sdk.source(member) : journal.safePath(options.payloadDir, item.path);
      if (!matches(src, item)) {
        throw Object.assign(fail('请重新准备组件：' + pack.name), { dependencies: ['runtime:' + pack.id] });
      }
      pending.push({ src, dest, item, expectedBefore: exists ? owned : null });
      files[path.relative(gameDir, dest)] = item.sha256;
    }
    const controlName = cfgPaths.controlRelName(cfgPaths.usesModFolder(selected));
    const otherName = cfgPaths.controlRelName(!cfgPaths.usesModFolder(selected));
    const control = local(controlName);
    const otherControl = local(otherName);
    const rel = path.relative(gameDir, control);
    const otherExists = fs.existsSync(otherControl);
    const targetExists = fs.existsSync(control);
    cfgPaths.assertNoDualControlConflict(otherName === CONTROL ? otherExists : targetExists, otherName === MOD_CONTROL ? otherExists : targetExists);
    const oldControlName = old?.controlRel || CONTROL;
    const migrating = otherExists && (!targetExists || oldControlName !== controlName);
    const sourceControl = migrating ? otherControl : (targetExists ? control : otherControl);
    const prevEngine = old && require('./engine-packages').byVersion('mfg-universal', old.version, old.providerSha256 || old.files?.[path.relative(gameDir, local(PROXY))], options.userDataDir);
    const writeAllowOff = Boolean(selected?.capabilities?.xemfgOffFrame);
    const readAllowOff = Boolean(writeAllowOff || prevEngine?.capabilities?.xemfgOffFrame || oldControlName === MOD_CONTROL || sourceControl === local(MOD_CONTROL));
    const current = cfgPaths.readControlJson(sourceControl, CONTROL);
    const { text, record } = planControl(
      current,
      old?.control,
      graphics.multiplier,
      !fs.existsSync(local(PROXY)),
      graphics.xeMode,
      { readAllowOff, writeAllowOff },
    );
    record.originRel = cfgPaths.resolveControlOriginRel({
      gameDir, manifest, exePath, old, controlName, otherName, migrating, created: record.created,
    });
    const targetModFolder = cfgPaths.usesModFolder(selected);
    const uiPlan = cfgPaths.planUiMigration({ local, old, prevEngine, targetModFolder });
    const migratedFrom = new Set(Array.isArray(old?.migratedFrom) ? old.migratedFrom : []);
    migratedFrom.delete(controlName);
    if (migrating && otherExists) migratedFrom.add(otherName);
    manifest.route = 'xemfg';
    Object.assign(manifest.game, { bitness, apiLabel });
    manifest.graphicsRoute = { files, settings: [rel], control: record, controlRel: controlName, version: selected?.version || engine.version,
      ...(migratedFrom.size && { migratedFrom: [...migratedFrom] }),
      ...(uiPlan.uiControl && { uiControl: uiPlan.uiControl }),
      ...(sdk && {intelPackageId,intelVersion:sdk.version,intelFiles:sdk.files}),
      ...(packageId && {mfgPackageId:packageId,providerSha256:selected.sha256}), proxy: PROXY };
    for (const { src, dest, item, expectedBefore } of pending) {
      await apply.copyTracked(manifest, gameDir, src, dest, { kind: 'addon', expectedBefore });
      if (!matches(dest, item)) throw fail('部署后组件指纹不匹配：' + path.basename(dest));
    }
    await cfgPaths.commitControl({
      manifest, gameDir, control, otherControl, current, text, migrating,
    });
    await cfgPaths.commitUiMigration({ manifest, gameDir, uiPlan });
    if (!targetModFolder) cfgPaths.removeEmptyModFolder(path.dirname(exePath));
    await apply.saveActiveManifest(gameDir, manifest);
    return manifest;
  });
}

function inspect(gameDir, manifest, userDataDir) {
  if (manifest?.route !== 'xemfg') return null;
  const exePath = journal.safePath(gameDir, manifest.game.exe);
  const local = name => localPath(gameDir, exePath, name);
  const state = { route: 'xemfg', exePath, version: manifest.graphicsRoute?.version, mfgPackageId:manifest.graphicsRoute?.mfgPackageId,
    intelPackageId:manifest.graphicsRoute?.intelPackageId,intelVersion:manifest.graphicsRoute?.intelVersion || intel.version,
    engine: 'XeSS', neural: false, multiplier: null, dynamic: null, enabled: null, filesPresent: false };
  try {
    const receipt=manifest.graphicsRoute;
    const old = require('./engine-packages').byVersion('mfg-universal',state.version,receipt?.providerSha256 || receipt?.files?.[path.relative(gameDir,local(PROXY))],userDataDir);
    const intact = (!state.mfgPackageId || !!old) && releases.every(({ pack,item,name }) => {
      const expected=name===PROXY && old ? old : pack===intel && state.intelPackageId ? receipt.intelFiles?.[path.basename(name)] : item;
      return !!expected && matches(local(name),expected,true);
    });
    if (intact) state.providerVersion = old?.version || engine.version;
    const controlName = receipt?.controlRel || (cfgPaths.usesModFolder(old) ? MOD_CONTROL : CONTROL);
    const resolved = fs.existsSync(local(controlName)) ? local(controlName)
      : (controlName === MOD_CONTROL && fs.existsSync(local(CONTROL)) ? local(CONTROL) : local(controlName));
    state.filesPresent = intact && fs.existsSync(resolved);
    state.controlRel = path.relative(path.dirname(exePath), resolved).split(path.sep).join('/');
    const control = cfgPaths.readControlJson(resolved, CONTROL);
    if (!control) throw fail('缺少 ' + controlName);
    const allowOffFrame = Boolean(old?.capabilities?.xemfgOffFrame);
    cfgPaths.validateControlJson(control.data, { allowXemfgOffFrame: allowOffFrame, label: CONTROL });
    const data = control.data;
    return { ...state, xeMode:data.xemfgStreamline===2 ? 'compatibility' : 'auto', ...cfgPaths.readXemfgState(data, allowOffFrame) };
  } catch (error) { return { ...state, error: error.message }; }
}

const { isSharedConfig, restoreSharedConfig } = cfgPaths.createSharedConfigHandlers('xemfg', CONTROL);

module.exports = { install, inspect, isSharedConfig, restoreSharedConfig };
