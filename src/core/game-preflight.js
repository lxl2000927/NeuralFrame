'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {safePath} = require('./file-journal');
const {isDeployment} = require('./deployment-verification');
const {deploymentDetails} = require('./deployment-result');
const {evaluateRequirements} = require('./route-requirements');
const {probeEnvironment, cachedEnvironment, buildEnvironmentSnapshot} = require('./environment-preflight');

const dlssBackends = new Set(['renodx-mfgunlock','mfg-unlocker-asi','wuwa-proxy','encore']);
const activeMode = mode => /^(x[2-6]|dynamic)$/.test(mode);
const usesOpti = route => ['optiscaler','optifg','xemfg-optiscaler','anr-addon'].includes(route);
const classicRoutes = new Set(['native','feeder','optiscaler','renodx','encore','wuwa-proxy']);

function contextFor({kind, route, exe, bitness, gpu, dlssG, useHost}) {
  const exeDir = exe && path.dirname(exe);
  return {
    kind, route, exeDir, bitness, helperDir:exeDir && path.join(exeDir,'host64'),
    requiresDlssG:!!dlssG, requiresOptiScaler:useHost && usesOpti(route),
    requiresFeeder:useHost && route === 'feeder', driverVersion:gpu?.driver,
    gpuName:gpu?.name, vramTotalMB:gpu?.vramTotalMB
  };
}

// The simulated backend resolves automatic choices, inherited settings, and
// game-specific overrides. Never trust a client-supplied "requires" flag.
function reviewContext({dir, request, state, result, inventory, rows}) {
  const {kind, config = {}} = request;
  if (!isDeployment(kind) || config.performanceMonitor !== undefined || config.route === 'hud' || state.settingsOnly) return null;
  const manifest = state.plannedManifest;
  const route = manifest?.route || state.installTarget?.route;
  const updates = kind === 'component-update' || kind === 'managed-batch-update';
  const changes = rows.filter(r => r.scope === 'game' && (r.action === 'add' || r.action === 'replace'));
  const host = changes.some(row => /^(?:dlss5-feed.*|optiscaler)\.(?:dll|exe|asi|addon(?:32|64))$/i.test(path.basename(row.rel)));
  // Exchanging an unrelated component or turning a feature off is not an
  // activation of whatever happened to be configured before the operation.
  if (updates && !host) return null;
  const selected = config.mfgMode ?? config.encore?.mfgMode;
  const active = manifest?.mfg;
  const dlssG = !updates && (kind === 'install' || activeMode(selected)) &&
    dlssBackends.has(active?.backend) && activeMode(active.mode);
  const useHost = host || (kind === 'install' && changes.length > 0);
  if (!dlssG && !host && (!changes.length || (selected === 'off' && !config.neuralMode))) return null;
  const exe = manifest?.game?.exe ? safePath(dir,manifest.game.exe) : state.installTarget?.exe || inventory.exePath;
  const status = result?.status;
  return contextFor({kind,route,exe,dlssG,useHost,
    bitness:manifest?.game?.bitness ?? state.installTarget?.bitness ?? status?.bitness,
    gpu:status?.hardware?.gpu || state.deploymentGpu || state.installTarget?.gpu});
}

function statusContext(dir, status) {
  const route = status.installedRoute;
  const mfg = status.mfg?.currentConfig;
  // An external standalone XeMFG loader shares the WuWa proxy and can leave
  // old NVIDIA multiplier fields in its control file.
  const externalXe = mfg?.backend === 'wuwa-proxy' && mfg.settings?.xemfgStandalone === 1;
  const exe = status.exePath && safePath(dir,path.relative(dir,status.exePath));
  return contextFor({kind:'diagnostics', route, exe, bitness:status.bitness, gpu:status.hardware?.gpu,
    useHost:!!exe, dlssG:!externalXe && mfg?.installed === true && dlssBackends.has(mfg.backend) && activeMode(mfg.mode)});
}

// Game switching stays on the existing fast path. Only opening a diagnostic
// panel requests the full snapshot. A short-lived opaque ID binds the reply
// to the selected game/EXE without accepting arbitrary paths over IPC.
function createGamePreflight({probe = probeEnvironment, cached = cachedEnvironment, display, platform = process.platform} = {}) {
  const contexts = new Map();
  const targets = new Map();
  function remember(map, value) {
    const id = randomUUID();
    if (map.size >= 64) map.delete(map.keys().next().value);
    map.set(id, value);
    return id;
  }
  async function evaluate(ctx) {
    if (!ctx || platform !== 'win32' || ctx.route === 'hud') return [];
    // Only explicit DLSS-G needs Windows build information at apply time.
    // VC++ files are checked directly each time, even with a cached snapshot.
    const full = ctx.kind === 'diagnostics' || ctx.requiresDlssG;
    const [snapshot, screen] = await Promise.all([
      full ? Promise.resolve().then(probe).catch(() => null) : cached(),
      ctx.vramTotalMB > 0 && ctx.vramTotalMB <= 8192 && display
        ? Promise.resolve().then(display).catch(() => null) : null
    ]);
    const checks = evaluateRequirements({...ctx,resolution:screen?.resolution},snapshot);
    return deploymentDetails({checks}).checks || [];
  }
  // A draft is a hint for the editor only. Accept an index into this scan's
  // candidate list, never a path or a client-supplied dependency. No WMI,
  // display enumeration or install simulation when switching games.
  function inspectSelection(id, selection) {
    const entry = targets.get(id);
    if (!entry || !Number.isSafeInteger(selection?.index)) return [];
    const target = entry.exes[selection.index];
    const {route, mfgMode} = selection;
    if (!target?.routes.includes(route)) return [];
    const dlssG = classicRoutes.has(route) && typeof mfgMode === 'string' && activeMode(mfgMode);
    if (!dlssG && route !== 'feeder' && !usesOpti(route)) return [];
    const exe = safePath(entry.dir, path.relative(entry.dir, target.path));
    const context = contextFor({kind:'graphics',route,exe,bitness:target.bitness,dlssG,useHost:true});
    const snapshot = cached() || buildEnvironmentSnapshot({}, {platform});
    const checks = evaluateRequirements(context, snapshot).filter(check => check.level === 'block');
    return deploymentDetails({checks}).checks || [];
  }
  return {
    review: info => evaluate(reviewContext(info)),
    attach(dir,status) {
      if (platform !== 'win32' || !status?.ok || !status.diagnostics) return status;
      const id = remember(contexts,statusContext(dir,status));
      return {...status, diagnostics:{...status.diagnostics, preflightId:id}};
    },
    bindTargets(dir, exes) {
      if (platform !== 'win32' || !exes.length) return undefined;
      return remember(targets, {dir, exes:exes.map(({path,bitness,routes}) => ({path,bitness,routes:[...routes]}))});
    },
    async inspect(id, selection) {
      return selection === undefined ? evaluate(contexts.get(id)) : inspectSelection(id, selection);
    }
  };
}

module.exports = {createGamePreflight, reviewContext, statusContext};
