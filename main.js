'use strict';
// NeuralFrame
// Finds the games already on the machine and installs DLSS 5 Neural
// Rendering into them, using the scanners in src/core.
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu, Tray, nativeImage, screen } = require('electron');
const { version: applicationVersion, distribution: releaseDistribution } = require('./package.json');
const devUI = app.isPackaged === false && typeof process.send === 'function' && process.argv.includes('--dev-ui');
if (devUI) process.once('disconnect', () => app.quit());
const previewFs = require('./src/core/preview-fs');
const fs = previewFs.fs;
const atomicJsonSync = require('./src/core/atomic-json-sync');
const { ComponentReview } = require('./src/core/component-review');
const { deploymentDetails } = require('./src/core/deployment-result');
let componentReview;
const checkMovedDirectory = dir => require('./src/core/moved-games').assertMoveComplete(loadState(), dir);
const reviews = () => componentReview || (componentReview = new ComponentReview(app.getPath('userData'), checkMovedDirectory, scanDeployment, {
  checks:gamePreflight.review, confirmInstall,
}));
let unifiedComponents, componentUpdates, runtimeCache;
// Development uses the same verified, on-demand cache as packaged builds.
// Full offline payload checkouts can explicitly opt out for fixture testing.
const onDemandPayload = () => app.isPackaged || process.env.DLSS5_LIGHTWEIGHT !== '0';
function runtimes() {
  return runtimeCache ||= new (require('./src/core/runtime-payload').RuntimePayload)(app.getPath('userData'), {
    bundledRoot: app.isPackaged ? path.join(process.resourcesPath,'payload') : path.join(__dirname,'dist/runtime-bootstrap'),
    fetcher: (...args) => require('electron').net.fetch(...args)
  });
}
async function requireRuntime(options) {
  const model = options.modelDownload;
  const onDemand = onDemandPayload();
  if (!onDemand && !model) return;
  const ids = onDemand ? require('./src/core/runtime-payload').requiredPacks(options) : [];
  await runtimes().require(ids, model);
}
function components() {
  return unifiedComponents ||= new (require('./src/core/component-library').ComponentLibrary)(app.getPath('userData'), {
    payloadDir: resolvePayloadRoot(), bundledRoot: onDemandPayload() ? runtimes().bundledRoot : undefined,
    overlayDir: app.isPackaged ? path.join(process.resourcesPath, 'overlay') : path.join(__dirname, 'dist/overlay'),
    gameDirectories: () => {
      const state = loadState();
      return [...knownFolders(state, lastGames).map(game => game.dir), ...(state.hidden || [])];
    }
  });
}
let githubAccess;
function componentAccess() {
  return githubAccess ||= require('./src/core/component-access').createAccess(app.getPath('userData'),require('electron').safeStorage);
}
function createComponentUpdates(onProgress) {
  const { ComponentUpdates } = require('./src/core/component-updates');
  return new ComponentUpdates(components(),{
    fetcher:(...args)=>require('electron').net.fetch(...args),onProgress,
    publicRepository:releaseDistribution?.releaseRepository,access:componentAccess()
  });
}
function updates() { return componentUpdates ||= createComponentUpdates(); }
async function managedReview(event, dir, request, work, token, enginePolicyPatch = null) {
  const library = components();
  const componentDeploy = require('./src/core/component-deploy');
  const { selected: savedSelection, policies: previousPolicies } = library.profile(dir);
  if (request.kind === 'enhanced' && request.config?.performanceMonitor === undefined && !request.config?.route && backends.readManifest(dir)?.route === 'encore')
    request = {...request,config:{...request.config,route:'encore'}};
  if (request.kind === 'enhanced' && request.config?.route === 'encore' && request.config.performanceMonitor === undefined &&
      savedSelection['dlss-nr'] && request.config.encore?.runtimeFiles === undefined && !request.config.exePath) {
    const target = (await scanDeployment(dir)).chosen;
    if (target) request = {...request,config:{...request.config,exePath:target.path}};
  }
  const resolved = componentDeploy.resolveManagedSelection(library, savedSelection, request, dir);
  const selected = resolved.selection;
  const hasSelection = Object.keys(selected).length > 0;
  // Two policies may resolve to the same bytes. Bind both the preference we
  // reviewed and the one we intend to save to the single-use review token.
  const plan = {...resolved.request, previousPolicies, enginePolicyPatch, ...(hasSelection && {componentSelection:selected}),
    ...(resolved.clearComponentModel && {clearComponentModel:resolved.clearComponentModel})};
  const install = () => work(resolved.request.config);
  const deploy = hasSelection
    ? () => componentDeploy.managed(library, dir, selected, install)
    : install;
  // The base install, F8 files and selected component versions commit together.
  const result = await reviews().run(dir, plan, () => journal.group(dir, async () => {
    const installed = await deploy();
    if (installed?.ok !== false && (resolved.clearComponentModel || enginePolicyPatch)) {
      const preview = previewFs.active();
      const changes = resolved.clearComponentModel ? {'dlss-nr':''} : {};
      await journal.transaction(dir, async () => {
        if (resolved.clearComponentModel) {
          const manifest = backends.readManifest(dir);
          if (manifest?.componentSelection?.['dlss-nr']) {
            delete manifest.componentSelection['dlss-nr'];
            await saveActiveManifest(dir, manifest);
          }
          preview?.notices.add('应用后将清除此游戏原先指定的神经渲染组件版本。');
        }
        if (!preview) await library.savePresetChoices(dir, changes, savedSelection, enginePolicyPatch);
      });
    }
    return installed;
  }), token);
  if (result.ok && !result.preview) {
    try {
      const manifest = backends.readManifest(dir);
      if (manifest) saveOperation(dir, manifest, 'install', e => event.sender.send('job', { ...e, dir }));
    } catch (error) {
      result.recordWarning = [result.recordWarning, error.message].filter(Boolean).join('\n');
    }
  }
  return result;
}
const path = require('path');
const { pathKey, hasUniquePathSpelling } = require('./src/core/path-key');
const userProfile = require('./src/core/user-profile');
const { pathToFileURL, fileURLToPath } = require('url');
const crypto = require('crypto');

const { scanGame, scanSource, findSourceAddon } = require('./src/core/scan.js');
let gameInspection, deploymentInspection;
function inspections() {
  return gameInspection ||= new (require('./src/core/game-inspection').GameInspection)();
}
function scanDeployment(dir, preferredExe) {
  // A worker cannot see in-memory changes made by a simulated deployment.
  if (previewFs.active()?.touched.size) return scanGame(dir, preferredExe);
  // Keep confirmation reads independent of browsing jobs and their PE cache.
  deploymentInspection ||= new (require('./src/core/game-inspection').GameInspection)();
  return deploymentInspection.run('scan', dir, {preferredExe});
}
function inspectInventory(dir) {
  return inspections().run('inventory', dir, {userDataDir: app.getPath('userData')});
}
function inspectForUi(dir, profileOverride, priority, phase) {
  const state = loadState();
  return inspections().run('inspect', dir, {
    payloadDir: resolvePayloadRoot(),
    userDataDir: app.getPath('userData'),
    hardwareProfile: profileOverride,
    apiOverrides: state.apiOverrides || {}
  }, priority, phase);
}
const { dedupe, isInside, steam } = require('./src/library');
const { contextForSteamGame, createSetupRunner } = require('./src/core/proton');
const art = require('./src/steamart');
const artCache = require('./src/art-cache');
const { saveActiveManifest, writeTracked, recoverableManifest } = require('./src/core/apply.js');
const pe = require('./src/core/pe.js');
const { isInternalAddon } = require('./src/core/addon-policy');
const { ensureLumenite, ensureDgVoodoo, missingVCRuntime } = require('./src/core/runtime-components.js');
// A component that downloaded and verified, then vanished before it could be
// used, is a security tool quarantining it - never the connection. Saying
// "check your connection" there sends people after the wrong thing.
const componentCode = (error, fallback) => (error && error.code === 'componentRemoved' ? 'componentQuarantined' : fallback);
const installRoutes = require('./src/shared/install-routes');
const renderingApi = require('./src/shared/rendering-api');
const { projectUrl } = require('./src/core/project-links');
const optiscaler = require('./src/core/optiscaler');
const { missingPayload } = require('./src/core/payload-guidance');
const backends = require('./src/core/backend-manager');
const journal = require('./src/core/file-journal');
const guards = require('./src/core/install-guards');
const compatibility = require('./src/core/compatibility');
const installConsent = require('./src/core/install-consent');
const featureI18n = require('./src/shared/feature-i18n');
const featureText = (key, ...args) => featureI18n.t(desktopLanguage(), key, ...args);
const vulkanLayer = require('./src/core/vulkan-layer');
const { HistoryStore, knownFolders, fromManifests } = require('./src/core/history');
const gameMenu = require('./src/core/game-menu');
let historyStore;
const history = () => historyStore || (historyStore = new HistoryStore(path.join(app.getPath('userData'), 'history.jsonl')));
const gameName = dir => lastGames.find(game => pathKey(game.dir) === pathKey(dir))?.name || path.basename(dir);
function saveOperation(dir, manifest, action, send) {
  if (previewFs.active()) return;
  try { history().record(dir, manifest, action, gameName(dir)); }
  catch (error) {
    // The game operation succeeded. Report the separate history write failure.
    // HistoryStore retains the row in memory for a later retry.
    send({ code: 'historySaveWarning', params: { error: error.message } });
  }
  if (['install', 'component-update', 'component-rollback'].includes(action)) {
    try { rememberGame(dir); }
    catch (error) { send({ code: 'historySaveWarning', params: { error: error.message } }); }
  }
}

// ---------- add-on builds ----------
// The integrated RenoDX build is always installed and is not presented as an
// optional add-on. Other bundled or user-added builds still appear in the
// Add-ons screen, and an `addons` folder beside the executable remains valid.
function addonFolders() {
  if (!app.isPackaged) return [path.join(__dirname, 'addons')];
  return [
    path.join(process.resourcesPath, 'addons'),
    path.join(path.dirname(app.getPath('exe')), 'addons')
  ];
}

// What each build is, keyed by the hash of its contents so a build keeps its
// description wherever the file is moved or renamed to. The bullet lists are
// the authors' own release notes from the RenoDX Discord, kept verbatim and
// untranslated for the same reason a changelog is: they are a quote, not our
// wording. Anything unrecognised falls back to the folder it sits in.
const KNOWN = {
  // The build that used to ship. Recognised if someone adds it by hand, but
  // it is no longer the one bundled.
  '189efdee6a327833': { name: 'Stable (previous)' },
  // Superseded by the v4.7 that now ships. Kept recognised so a hand-added copy
  // is still named rather than showing up as its folder.
  '0c0a02578d2aadf2': { name: 'v4.6 (previous)' },
  // Bundled: the build the in-game overlay's adapter is fingerprinted against.
  '88116071ef689864': {
    name: 'v4.7',
    shipped: true
  }
};

// An add-on's identity is the hash of its contents, and the add-ons page asks
// for it every time it is opened - which meant reading and hashing several
// megabytes per file on each visit. Keep the answer while its filesystem
// identity, size and modification/change times are unchanged.
const describedFiles = new Map();

function describe(file, label) {
  if (isInternalAddon(file)) return null;
  let stat;
  try { stat = fs.statSync(file); } catch { return null; }
  if (!stat.isFile()) return null;
  const key = pathKey(file);
  // Archive extraction can preserve both size and modification time while
  // replacing a build. File identity/change time must invalidate its metadata.
  const stamp = [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
  const remembered = describedFiles.get(key);
  let id, version, size;
  if (remembered && remembered.stamp === stamp) {
    ({ id, version, size } = remembered);
  } else {
    let buf;
    try { buf = fs.readFileSync(file); } catch { return null; }
    version = pe.getFileVersion(file);
    id = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);
    size = buf.length;
    describedFiles.set(key, { stamp, id, version, size });
  }
  // This former bundled companion duplicates capabilities now provided by the
  // integrated RenoDX and Feeder routes and can conflict when loaded beside
  // them. Hide stale copies left behind by an older installation too.
  if (id === '76e8a0c90a6b99a7') return null;
  const known = KNOWN[id] || {};
  return {
    ...known,
    // Identity is the content, not the path: the same build sits both in the
    // app payload and loose in the project root, and listing it twice would
    // invite someone to "switch" to the build already running.
    id,
    path: file,
    file: path.basename(file),
    label: known.name || label || path.basename(file),
    size,
    // A build with no version resource reports 0.0.0.0, which says nothing.
    version: version && version !== '0.0.0.0' ? version : null
  };
}

// The folder a build sits in is the only description we have of it, and it is
// the one the person writing it chose - "RE Engine games", "dx12 dx 11 dx 9".
function addonLibrary() {
  const found = [];
  const seen = new Set();
  const add = (file, label, own) => {
    if (typeof file !== 'string' || !/\.addon(64)?$/i.test(file) || isInternalAddon(file)) return;
    let row = describe(file, label);
    if (!row && own && !fs.existsSync(file)) {
      row = { path: file, file: path.basename(file), missing: true };
    }
    if (row && own) {
      row.custom = true;
      // Hand-added builds are listed exactly as given. Nearly every build is
      // called renodx-dlss.addon64 and several share their contents, so
      // matching on either would refuse files the person deliberately picked.
      // Only the path decides, and the row is always theirs to delete.
      row.id = 'custom:' + pathKey(file);
      // A hand-added build is described only by what the person typed. It used
      // to fall back on the recognised build's entry, so an add-on named
      // "tajriba" came back wearing somebody else's release notes and warning.
      row.label = own.name || path.basename(path.dirname(file));
      row.notes = own.notes && own.notes.length ? own.notes : null;
      row.warn = own.tag || null;
      row.caution = null;
      row.shipped = false;
    }
    if (row && !seen.has(row.id)) { seen.add(row.id); found.push(row); }
  };

  const integrated = findSourceAddon(resolvePayloadRoot());
  const integratedId = integrated && describe(integrated, null)?.id;

  for (const box of addonFolders()) {
    let dropped = [];
    try { dropped = fs.readdirSync(box); } catch { continue; /* no such folder is normal */ }
    for (const f of dropped) add(path.join(box, f), null);
  }

  for (const row of loadState().addonFiles || []) add(row.path, null, row);

  // The shipped build is the base, not a choice, so it is not offered.
  const base = path.basename(integrated || require('./src/core/renodx-release').CONSUMER.file).toLowerCase();
  const chosen = new Set(storedAddons(loadState()).map(file => keyFor(file)));
  return found
    .filter((r) => !r.shipped && (r.custom || r.id !== integratedId))
    .map((r) => ({
      ...r,
      active: chosen.has(keyFor(r.path)),
      // Same file name as the base means it overwrites it rather than joining.
      replaces: path.basename(r.path).toLowerCase() === base
    }));
}

function payload() {
  const dir = resolvePayloadRoot();
  const probe = scanSource(dir);
  if (!probe.ok) return null;
  const setup = fs.readdirSync(dir).find((f) => /^ReShade_Setup_.*_Addon\.exe$/i.test(f));
  // Point at the chosen build instead of copying files around: the payload
  // folder is what a build ships, and switching must not rewrite it.
  // Only a same-named build changes what applySwap installs; a differently
  // named one is copied in afterwards, beside the base.
  if (probe.addon) probe.addon = replacementAddon(probe.addon) || probe.addon;
  if (probe.feeder) {
    const enhDir = path.join(dir, 'enhanced', 'feeder-1.19.0');
    const enhAddon32 = path.join(enhDir, 'dlss5-feed.addon32');
    const enhAddon64 = path.join(enhDir, 'dlss5-feed.addon64');
    const enhHost64 = path.join(enhDir, 'host64', 'dlss5-feed-host64.exe');
    const enhFeedFx = path.join(enhDir, 'reshade-shaders', 'Shaders', 'DLSS5_Feed.fx');
    if (fs.existsSync(enhAddon32)) probe.feeder.addon32 = enhAddon32;
    if (fs.existsSync(enhAddon64)) probe.feeder.addon64 = enhAddon64;
    if (fs.existsSync(enhHost64)) probe.feeder.host64 = enhHost64;
    if (fs.existsSync(enhFeedFx)) probe.feeder.feedShader = enhFeedFx;
    if (fs.existsSync(enhAddon32) || fs.existsSync(enhAddon64)) probe.feeder.version = '1.19.0';
  }
  return { source: probe, reshadeSetup: setup ? path.join(dir, setup) : null };
}

let win = null;

const stateFile = () => path.join(app.getPath('userData'), 'library.json');
const posterDir = () => path.join(app.getPath('userData'), 'posters');
const hashPath = value => crypto.createHash('sha1').update(value).digest('hex').slice(0, 16);
const legacyKeyFor = dir => hashPath(path.resolve(dir).toLowerCase());
// The prefix keeps even an entirely lowercase Linux path separate from the
// shared key written by older versions for every spelling of that directory.
const keyFor = dir => process.platform === 'win32' ? legacyKeyFor(dir) : 'p-' + hashPath(path.resolve(dir));
function gameCacheEntry(state, section, dir) {
  const records = state[section];
  if (!records) return;
  const current = records[keyFor(dir)];
  if (current !== undefined || process.platform === 'win32') return current;
  const oldKey = legacyKeyFor(dir);
  const legacy = records[oldKey];
  if (legacy === undefined) return;
  if (typeof legacy?.dir === 'string') {
    return path.resolve(legacy.dir) === path.resolve(dir) ? legacy : undefined;
  }
  const scannedDir = state.scans?.[oldKey]?.dir;
  if (typeof scannedDir === 'string' && path.resolve(scannedDir) !== path.resolve(dir)) return;
  return hasUniquePathSpelling(dir) ? legacy : undefined;
}
const tileFile = dir => path.join(app.getPath('userData'), 'art', keyFor(dir) + '-tile.jpg');
const witcherArt = appid => String(appid) === '292030';
function legacyCatalogTile(record, appid) { return witcherArt(appid || record?.appid) && !!record?.tile && !record.tileSource; }
function cachedTile(record, appid) { return !legacyCatalogTile(record, appid) && onDisk(record?.tile) ? record.tile : null; }
const localArtworkUrl = file => typeof file === 'string' && fs.existsSync(file) ? pathToFileURL(file).href : null;
// Bump when scan metadata or detection changes so an old wrong result is not
// kept forever merely because the folder was scanned by an earlier release.
const SCAN_RULES = 12;

// One live object, not a fresh snapshot per call. Every handler used to parse
// the file, hold that copy across an await, and write the whole thing back:
// two scans running at once each wrote their own stale copy, and whichever
// finished last silently dropped the other's result. Sharing the object means
// every write carries everything already known.
let liveState = null;
let libraryGeneration = 0;
const artworkOwners = new Map();
let artworkOwnerSequence = 0;

function invalidateLibraryView() {
  libraryGeneration++;
  artworkOwners.clear();
  gameInspection?.invalidate?.();
  lastRoots = [];
  lastGames = [];
  gameByDirectory.clear();
  inspectedSteamGames.clear();
}

function readState() {
  const defaults = { folders: [], excludedRoots: [], manual: [], posters: {}, hidden: [], scans: {} };
  let contents;
  try {
    contents = fs.readFileSync(stateFile(), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return defaults;
    throw error;
  }
  const value = JSON.parse(contents.replace(/^\uFEFF/, ''));
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Error('Invalid library.json: expected a settings object.');
  }
  // Older libraries may have saved preferences before their first scan.
  for (const [key, fallback] of Object.entries(defaults)) {
    // These optional indexes are created by the first cover or folder edit.
    if (!(key in value) && (key === 'posters' || key === 'excludedRoots')) continue;
    const field = value[key];
    if (!field || typeof field !== 'object' || Array.isArray(field) !== Array.isArray(fallback)) value[key] = fallback;
    else if (Array.isArray(fallback)) value[key] = field.filter(dir => typeof dir === 'string' && dir.trim());
  }
  for (const key of ['excludedFolders', 'favorites', 'addons']) {
    if (!Array.isArray(value[key])) delete value[key];
    else value[key] = value[key].filter(file => typeof file === 'string' && file.trim());
  }
  for (const key of ['art', 'apiOverrides', 'reshadeProxy', 'optiscalerVersion']) {
    if (!value[key] || typeof value[key] !== 'object' || Array.isArray(value[key])) delete value[key];
  }
  if (!Array.isArray(value.recents)) delete value.recents;
  else value.recents = value.recents.filter(item => typeof item?.dir === 'string' && item.dir.trim());
  if (!Array.isArray(value.addonFiles)) delete value.addonFiles;
  else value.addonFiles = value.addonFiles
    .map(item => typeof item === 'string' ? {path:item} : item)
    .filter(item => typeof item?.path === 'string' && item.path.trim())
    .map(item => ({
      ...item, name: typeof item.name === 'string' ? item.name : null,
      tag: typeof item.tag === 'string' ? item.tag : null,
      notes: Array.isArray(item.notes) ? item.notes.filter(note => typeof note === 'string') : null
    }));
  if (!Array.isArray(value.presetMoves)) delete value.presetMoves;
  else value.presetMoves = value.presetMoves.filter(item => typeof item?.from === 'string' && typeof item?.to === 'string');
  return value;
}

function loadState() {
  if (!liveState) liveState = readState();
  return liveState;
}

function saveState(state) {
  // A failed write or explicit reset invalidates outstanding handlers' snapshots.
  if (!state || state !== liveState) return false;
  try {
    atomicJsonSync(fs, stateFile(), state, {space:2});
    return true;
  } catch { liveState = null; return false; }
}

// A choice belongs to one executable, not every launcher in the same folder.
const { readGamePreference, writeGamePreference, setupTarget } = require('./src/core/game-api');
function apiPreference(state, dir, exe) {
  const value = readGamePreference(state.apiOverrides, dir, exe);
  return renderingApi.valid(value) ? value : 'auto';
}
function setupRoutes(target) {
  return [...installRoutes.routesFor(target), ...installRoutes.componentRoutesFor(target)];
}
function gameProtonContext(dir, useLibrary = false) {
  const key = pathKey(dir);
  const game = (useLibrary && inspectedSteamGames.get(key)) || steam().find(item => pathKey(item.dir) === key);
  return contextForSteamGame(game);
}
function requireProtonContext(dir) {
  const context = gameProtonContext(dir);
  if (!context) throw Object.assign(new Error('This installer supports Windows games launched through Steam Proton. Launch the game once with Proton, then try again.'), {code:'errProtonRequired'});
  return context;
}
function installPlatformContext(dir, api, route) {
  if (process.platform !== 'linux') return null;
  const context = requireProtonContext(dir);
  if (!installRoutes.platformAllowsRoute(true, api, route))
    throw Object.assign(new Error('The ReShade Vulkan layer requires Windows. Select a DirectX renderer for this Proton game.'), {code:'errLinuxVulkanUnsupported'});
  return context;
}
// #328: which file ReShade goes in as, per executable. dxgi.dll unless the
// person chose d3d11.dll for a DirectX 11 game that never loads dxgi.dll.
function reshadeProxyPreference(state, dir, exe) {
  return readGamePreference(state.reshadeProxy, dir, exe) === 'd3d11' ? 'd3d11' : 'dxgi';
}

// Renderer can only load what it is handed a URL for.
function posterUrl(game, state) {
  const custom = gameCacheEntry(state, 'posters', game.dir);
  if (custom && fs.existsSync(custom)) return { url: `${pathToFileURL(custom).href}?v=${fs.statSync(custom).mtimeMs}`, tall: true, custom: true };
  // Art fetched earlier is already on disk; use it before the
  // launcher's own cache, which is often only a wide header.
  const candidate = gameCacheEntry(state, 'art', game.dir);
  const identity = artCache.sourceIdentity(game.name, game.launcher === 'Steam' ? game.id : null);
  const record = artCache.matchesIdentity(candidate, identity) ? candidate : null;
  const saved = artCache.usable(record, onDisk);
  const local = game.poster && fs.existsSync(game.poster.file) ? game.poster : null;
  if (identity === 'steam:292030' && local?.tall) return {url:pathToFileURL(local.file).href,tall:true,custom:false};
  if (saved.cover) return { url: saved.cover, tall: true, custom: false };
  // Prefer a Steam portrait already on disk over an older cached wide fallback;
  // otherwise a perfectly usable local cover would trigger a new CDN request.
  if (local?.tall) return {url:pathToFileURL(local.file).href,tall:true,custom:false};
  // A game too new for a portrait capsule still has a banner. The grid knows
  // how to show a wide image, which beats falling back to two initials.
  if (saved.hero) return { url: saved.hero, tall: false, custom: false };
  if (local) return { url: pathToFileURL(local.file).href, tall: local.tall, custom: false };
  return null;
}
function desktopLanguage() { return /^en(?:[-_]|$)/i.test(loadState().lang || '') ? 'en' : 'zh'; }
function uiText(zh, en) { return desktopLanguage() === 'en' ? en : zh; }

// The tray. Closing the window puts the app here rather than ending it, which
// is what #255 asked for: people close a window out of habit and then wonder
// why the overlay stopped answering in the game they are still playing.
let tray = null;
const desktopIcon = path.join(__dirname, 'assets', 'neuralframe', 'mark-ui.png');
// The main process has no translations of its own, so the renderer hands these
// over the way it already does for the game context menu.
let trayLabels = { show: 'Open NeuralFrame', quit: 'Quit' };

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function buildTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: trayLabels.show, click: showWindow },
    { type: 'separator' },
    // The only way out that means it: everything else hides the window.
    { label: trayLabels.quit, click: () => app.quit() }
  ]));
}

function ensureTray() {
  if (tray && !tray.isDestroyed()) return tray;
  const source = nativeImage.createFromPath(desktopIcon);
  // A 16px tray icon on Windows; an empty image would throw, so a full-size
  // fallback is better than no tray at all.
  const icon = source.isEmpty() ? source : source.resize({ width: 16, height: 16, quality: 'good' });
  try { tray = new Tray(icon); } catch { return null; }
  tray.setToolTip('NeuralFrame');
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  buildTrayMenu();
  return tray;
}

// The portable build runs from a folder it extracts into %TEMP% on each launch;
// an installed copy runs from where it was installed. Which one is speaking
// changes what the person should do about a missing payload.
const runningPortable = () =>
  Boolean(process.env.PORTABLE_EXECUTABLE_DIR) ||
  /[\/]Temp[\/]/i.test(process.resourcesPath || '');

const payloadMissing = () => missingPayload({
  packaged: app.isPackaged,
  resourcesPath: process.resourcesPath || __dirname,
  appRoot: __dirname,
  portable: runningPortable()
});

let windowSaveTimer;
function saveWindowState() {
  clearTimeout(windowSaveTimer);
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  const state = liveState;
  if (!state?.rememberWindow) return;
  state.windowState = { ...win.getNormalBounds(), maximized: win.isMaximized() };
  saveState(state);
}
function createWindow() {
  const state = loadState();
  const saved = state.rememberWindow ? require('./src/core/window-state').restoreBounds(state.windowState, screen.getAllDisplays(), screen.getPrimaryDisplay()) : null;
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    ...(saved ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height } : {}),
    minWidth: Math.min(960, saved?.width || 960),
    minHeight: Math.min(640, saved?.height || 640),
    backgroundColor: '#191919',
    icon: desktopIcon,
    // The window draws its own title bar, so the frame comes off.
    frame: false,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });
  win.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
  win.webContents.on?.('will-navigate', event => event.preventDefault());
  require('./src/core/window-state').bindRendererVisibility(win);
  win.loadFile(path.join(__dirname, devUI ? 'dist/dev-ui' : 'src/ui-dist', 'index.html'));
  // Native activation is authoritative in Electron; renderer focus events can
  // be absent when another native window/dialog takes focus.
  for (const [event, focused] of [['focus', true], ['blur', false]]) {
    win.on(event, () => { if (win && !win.isDestroyed()) win.webContents.send('window-focus', focused); });
  }
  for (const [event, maximized] of [['maximize', true], ['unmaximize', false]]) {
    win.on(event, () => { if (win && !win.isDestroyed()) win.webContents.send('window-maximized', maximized); });
  }
  win.once('ready-to-show', () => {
    // Windows can add a non-client inset while creating a frameless window.
    // Apply the requested outer bounds once the native window exists to avoid
    // growing its saved size on every launch (especially at fractional DPI).
    win.show();
    if (saved) win.setBounds({ x: saved.x, y: saved.y, width: saved.width, height: saved.height });
    if (saved?.maximized) win.maximize();
  });
  for (const event of ['move', 'resize', 'maximize', 'unmaximize']) win.on(event, () => {
    clearTimeout(windowSaveTimer);
    windowSaveTimer = setTimeout(saveWindowState, 250);
  });
  // Close minimizes to tray by default unless closeToTray is explicitly disabled.
  win.on('close', (event) => {
    saveWindowState();
    if (!quitRequested && liveState?.closeToTray !== false && ensureTray()) {
      event.preventDefault();
      win.hide();
    } else {
      waitForMutationOnQuit(event);
    }
  });
  win.on('closed', () => {
    win = null;
    // The overlay bridge holds an offscreen window, so the window list is
    // never empty and window-all-closed never arrives: without this the
    // process stayed in Task Manager with nothing on screen.
    if (!quitting) app.quit();
  });
}

// Windows groups taskbar entries and attributes shortcuts by this id. Without
// it the window is filed under whatever launched it - "Electron" when run from
// source - instead of under the app.

app.setAppUserModelId(require('./src/core/distribution').applicationId(applicationVersion, releaseDistribution));

// A second copy of the app is not just wasted memory: it writes its own
// overlay endpoint over the first one's and listens on its own pipe, so the
// panel in the game would be driven by whichever window happened to start
// last. Opening the app again raises the window that is already running.
//
// The lock is asked for defensively - the IPC handlers in this file are also
// exercised outside Electron, where app is a stand-in that has no such call.
const debugRestart = app.isPackaged === false && process.argv.includes('--restart-debug');
const devHandoff = debugRestart && process.argv.includes('--handoff-dev');
let singleInstance = false;
try {
  singleInstance = userProfile.claimApplicationProfile(app, debugRestart ? { debugProject: __dirname, devHandoff } : {}, devHandoff);
} catch (error) {
  dialog.showErrorBox('NeuralFrame', '无法打开用户数据目录。请关闭使用该目录的程序并检查磁盘空间与目录权限，然后重新启动。\n\n' + error.message);
  process.exitCode = 1;
}
if (!singleInstance || devHandoff) {
  app.quit();
} else {
  // Opening the app again raises the window - including when it is in the tray
  // rather than merely minimised.
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    if (app.isPackaged || typeof data?.debugProject !== 'string' || pathKey(data.debugProject) !== pathKey(__dirname)) return showWindow();
    if (quitRequested || quitting) return;
    if (mutationBusy) {
      showWindow();
      void dialog.showMessageBox(win, {
        type: 'info',
        message: uiText('当前操作正在进行。完成后重新运行调试启动脚本即可加载新版。',
          'An operation is in progress. Run the debug launcher again when it finishes.')
      });
      return;
    }
    quitting = true;
    // The development launcher supplies the new Electron IPC channel and Vite server.
    if (data.devHandoff) app.releaseSingleInstanceLock();
    else app.relaunch();
    app.quit();
  });
}


// The same overlay library the Overlay page manages, so an install picks up
// exactly the build shown there.
function overlayLibrary() {
  const { createOverlayLibrary } = require('./src/overlays');
  const root = path.resolve(__dirname);
  const builtin = app.isPackaged
    ? path.join(process.resourcesPath, 'overlay', 'dlss5-lab-overlay.addon64')
    : path.join(root, 'dist/overlay/dlss5-lab-overlay.addon64');
  return createOverlayLibrary(path.join(app.getPath('userData'), 'overlay-library'), builtin,
    [root, app.isPackaged ? path.dirname(app.getPath('exe')) : root]);
}

// The in-game overlay draws its panel in an offscreen window here and streams
// the frames over a local pipe, so the bridge lives as long as the app does.
let overlayBridge;
let quitting = false;
let quitRequested = false;

// Keep the renderer and inspection workers available until the active operation
// has finished writing or rolling back. Repeated close/quit events share one retry.
function waitForMutationOnQuit(event) {
  const pending = mutationFinished;
  if (pending) {
    event.preventDefault();
    if (!quitRequested) void pending.then(() => app.quit());
  }
  quitRequested = true;
  return !!pending;
}

// #365: on some machines the window repaints with stale tiles - rows from
// before a scroll stay on screen, in every version and at every scale. That is
// Chromium's GPU compositor, not the page. A switch in Settings turns hardware
// acceleration off for this window, which costs nothing here: it draws text,
// cards and pictures. It has to be read before the app is ready, because that
// is the last moment the flag can still be set.
let safeGraphicsAtStartup = false;
if (singleInstance && !devHandoff) {
  try {
    safeGraphicsAtStartup = loadState().safeGraphics === true;
    if (safeGraphicsAtStartup) app.disableHardwareAcceleration();
  } catch { /* a default is fine */ }
}

app.whenReady().then(async () => {
  // app.quit() is asynchronous, so a copy that lost the lock still reaches
  // this point: without the guard it would create a window and take over the
  // overlay endpoint on its way out.
  if (!singleInstance || devHandoff) return;
  while (!quitting) {
    try { loadState(); break; }
    catch (error) {
      const { response } = await dialog.showMessageBox({
        type: 'error', title: 'NeuralFrame',
        message: '无法读取游戏库配置 / Unable to read the library settings',
        detail: stateFile() + '\n\n' + error.message,
        buttons: ['重试 / Retry', '退出 / Quit'], defaultId: 0, cancelId: 1
      });
      if (response !== 0) { app.quit(); return; }
    }
  }
  if (quitting) return;
  require('./src/core/component-patches').useProfile(app.getPath('userData'));
  // Registered here rather than at load: main.js is exercised in a plain vm
  // context by the tests, where src modules are stubbed and cannot be called.
  require('./src/overlay-ipc')({ app, ipcMain, dialog, shell, window: () => win, bridge: () => overlayBridge, language: desktopLanguage, exclusiveMutation });
  createWindow();
  // The icon is there from launch, not only after the first close - somebody
  // who wants the app parked in the tray wants to see that it is.
  if (loadState().closeToTray !== false) ensureTray();
  try {
    overlayBridge = await require('./src/overlay-bridge')({
      BrowserWindow, devUI, userData: app.getPath('userData'), language: desktopLanguage,
      safeGraphics: () => safeGraphicsAtStartup || loadState().safeGraphics === true,
      legacyProfile: process.platform === 'win32' && !process.env.NEURALFRAME_USER_DATA ? userProfile.migratedLegacyDir(app.getPath('userData')) : null,
    });
    overlayBridge.refreshPreferences?.();
    if (quitting) overlayBridge.close();
  } catch (error) {
    if (!quitting) console.error('Overlay bridge:', error.message);
  }
});
// The overlay bridge keeps an offscreen window of its own, so closing the
// visible one no longer emptied the window list and window-all-closed never
// arrived: the process stayed in Task Manager with nothing on screen. Quitting
// follows the window the person actually closed.
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (waitForMutationOnQuit(event)) return;
  softwareUpdates.onQuit();
  quitting = true;
  saveWindowState();
  overlayBridge?.close();
  void gameInspection?.close();
  void deploymentInspection?.close();
});

// ---------- library ----------

ipcMain.handle('bundled-dlss-version', () => inspections().run('bundled-dlss-version', null, {payloadDir:resolvePayloadRoot()}));

ipcMain.handle('boot', () => {
  const state = loadState();
  return {
    version: applicationVersion,
    distribution: require('./package.json').distribution || null,
    // Said at launch rather than at the moment somebody presses Install. The
    // app used to look completely healthy right up until it could not work.
    payloadMissing: (() => {
      // Never let a probe stop the app opening: a launch that fails because it
      // could not check its own files is worse than the missing files.
      try { return onDemandPayload() || payload() ? null : payloadMissing().message; } catch { return null; }
    })(),
    theme: state.theme || 'light',
    // Which of the two skins draws the app. Theme 1 is the original design and
    // stays the default; theme 2 is the modern one.
    skin: state.skin === 'two' ? 'two' : 'one',
    // Theme 2 can keep the sidebar as a rail of icons that opens on hover.
    rail: state.rail === 'on' ? 'on' : 'off',
    lang: desktopLanguage(),
    safeGraphics: safeGraphicsAtStartup || state.safeGraphics === true,
    maximized: !!(win && !win.isDestroyed() && win.isMaximized()),
    groupGamesByStore: state.groupGamesByStore !== false
  };
});

ipcMain.handle('set-lang', (_event, lang) => {
  const normalized = typeof lang === 'string' && /^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i.test(lang) ? lang : 'zh';
  const state = loadState();
  state.lang = normalized;
  if (!saveState(state)) throw Error('Could not save settings');
  overlayBridge?.refreshPreferences?.();
  return normalized;
});

// Theme 2's game page has a Play button. Steam games are started through the
// launcher that owns them; anything else opens its own executable. Nothing is
// installed or changed by this - it is the same double click the person would
// do in their library.
ipcMain.handle('launch-game', async (_event, dir, requestedExe) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return { ok: false, message: 'errApiChoice' };
  const known = lastGames.find((game) => pathKey(game.dir) === pathKey(dir));
  if (known && known.appid) {
    await shell.openExternal(`steam://rungameid/${String(known.appid).replace(/[^0-9]/g, '')}`);
    return { ok: true, via: 'steam' };
  }
  try {
    let preferredExe = null;
    if (requestedExe !== undefined && requestedExe !== null) {
      if (typeof requestedExe !== 'string' || !path.isAbsolute(requestedExe)) throw Error('errApiChoice');
      preferredExe = journal.safePath(dir, path.relative(dir, requestedExe));
    }
    const scan = await scanGame(dir, preferredExe);
    let chosen = preferredExe
      ? scan.exeCandidates.find(item => path.relative(item.path, preferredExe) === '') || null
      : null;
    if (preferredExe && (!chosen || !fs.statSync(preferredExe, {throwIfNoEntry:false})?.isFile()))
      return {ok:false, message:uiText('所选游戏程序已变化，请重新选择。','The selected executable has changed. Please select it again.')};
    if (!chosen && !scan.install && Array.isArray(scan.exeCandidates) && scan.exeCandidates.length > 1) {
      const state = loadState();
      const configured = scan.exeCandidates.filter(item =>
        readGamePreference(state.apiOverrides, dir, item.path) !== undefined ||
        readGamePreference(state.reshadeProxy, dir, item.path) !== undefined
      );
      if (configured.length === 1) chosen = configured[0];
    }
    chosen ||= scan.chosen;
    const exe = chosen && chosen.path;
    if (!exe) return { ok: false, message: 'No game executable found' };
    const error = await shell.openPath(exe);
    return error ? { ok: false, message: error } : { ok: true, via: 'exe', exe };
  } catch (error) { return { ok: false, message: error.message }; }
});
ipcMain.handle('set-rail', (_event, rail) => {
  const state = loadState();
  state.rail = rail === 'on' ? 'on' : 'off';
  return saveState(state) ? { ok: true, rail: state.rail } : { ok: false, rail: state.rail };
});
ipcMain.handle('set-skin', (_event, skin) => {
  const state = loadState();
  state.skin = skin === 'two' ? 'two' : 'one';
  return saveState(state) ? { ok: true, skin: state.skin } : { ok: false, skin: state.skin };
});
ipcMain.handle('set-theme', (_event, theme) => {
  const normalized = theme === 'light' ? 'light' : 'dark';
  const state = loadState();
  state.theme = normalized;
  if (!saveState(state)) throw Error('Could not save settings');
  return normalized;
});

// Import legacy backups from known locations only. Do not scan all drives.
ipcMain.handle('history', () => {
  let warning = false;
  const rows = history().list(mutationBusy ? [] : knownFolders(loadState(), lastGames), () => { warning = true; });
  return { rows, warning };
});
ipcMain.handle('history-clear', () => {
  if (mutationBusy) return { ok: false, code: 'busy' };
  try { history().clear(); return { ok: true }; }
  catch (error) { return { ok: false, code: 'historyClearFailed', message: error.message }; }
});

// One file with everything a report needs: the app's own log, the game's
// ReShade and Feeder logs, the install manifest, the driver. Asking for those
// one at a time costs a round trip per report and half arrive incomplete.
//
// Nothing is gathered silently. The person is shown every file that would go in
// and where it came from, and chooses where to save it.
require('./src/diagnostics-ipc')({
  app, ipcMain, BrowserWindow, dialog, uiText, applicationVersion,
  runtime:typeof process === 'undefined' ? undefined : process,
  scanGame, guards, readManifest:dir => backends.readManifest(dir),
  hasPendingRecovery:dir => journal.hasPendingRecovery(dir),
  probeEnvironment:() => require('./src/core/environment-preflight').probeEnvironment(),
  lastFailure:dir => reviews().lastFailure(dir),
});

ipcMain.handle('preset-export', async (event, value) => {
  try {
    const {parsePreset,encodePreset} = require('./src/core/preset-contract');
    const preset = parsePreset(JSON.stringify(value));
    const encoded = encodePreset(preset);
    const safeName = preset.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').slice(0, 60) || 'preset';
    const picked = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
      title:uiText('导出配置预设', 'Export configuration preset'),
      defaultPath:path.join(app.getPath('documents'), `NeuralFrame-${safeName}.json`),
      filters:[{name:'NeuralFrame preset', extensions:['json']}],
    });
    if (picked.canceled || !picked.filePath) return {ok:false, cancelled:true};
    const temp = picked.filePath + '.' + crypto.randomUUID() + '.tmp';
    try {
      await fs.promises.writeFile(temp, encoded, {flag:'wx'});
      await fs.promises.rename(temp, picked.filePath);
    } finally { await fs.promises.rm(temp, {force:true}); }
    return {ok:true, file:picked.filePath};
  } catch (error) { return {ok:false, message:error.message}; }
});
ipcMain.handle('preset-import', async event => {
  try {
    const picked = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title:uiText('导入配置预设', 'Import configuration preset'), properties:['openFile'],
      filters:[{name:'NeuralFrame preset', extensions:['json']}],
    });
    if (picked.canceled || !picked.filePaths[0]) return {ok:false, cancelled:true};
    const file = picked.filePaths[0], stat = await fs.promises.stat(file);
    const {parsePreset,MAX_PRESET_BYTES} = require('./src/core/preset-contract');
    if (!stat.isFile() || stat.size > MAX_PRESET_BYTES) throw Error('预设文件超过大小限制');
    const preset = parsePreset(await fs.promises.readFile(file, 'utf8'));
    return {ok:true, preset};
  } catch (error) { return {ok:false, message:error.message}; }
});

ipcMain.handle('copy-text', (_event, text) => {
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text, 'utf8') > 16 * 1024 * 1024) return false;
  try { clipboard.writeText(text); return true; } catch { return false; }
});

ipcMain.handle('game-menu', async (event, dir, options) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return null;
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed()) return null;
  return gameMenu.show({ Menu, dialog, window, dir, name: gameName(dir),
    labels: options?.labels, position: options?.position, busy: mutationBusy || options?.busy === true });
});

ipcMain.handle('restore-status', async (_event, dir) => ({
  canRestore: typeof dir === 'string' && path.isAbsolute(dir) &&
    await gameMenu.backupForView(dir, target => inspections().run('restore-status', target, {userDataDir:app.getPath('userData')}))
}));

ipcMain.handle('settings', () => {
  const state = loadState();
  let posterCount = 0;
  try { posterCount = fs.readdirSync(posterDir()).length; } catch {}
  return {
    folders: state.folders || [], stateFile: stateFile(), posterDir: posterDir(), posterCount,
    roots: lastRoots,
    excludedRoots: state.excludedRoots || [],
    hidden: [...(state.hidden || [])],
    autoScanDrives: state.autoScanDrives === true,
    groupGamesByStore: state.groupGamesByStore !== false,
    closeToTray: state.closeToTray !== false,
    safeGraphics: state.safeGraphics === true,
    rememberWindow: state.rememberWindow === true,
    skin: state.skin === 'two' ? 'two' : 'one'
  };
});

ipcMain.handle('set-safe-graphics', (_event, enabled) => {
  const state = loadState();
  state.safeGraphics = enabled === true;
  // Stop desktop optics immediately. A process started without hardware
  // acceleration can only restore the accelerated renderer after restart.
  if (!saveState(state)) return { ok: false, on: !state.safeGraphics };
  overlayBridge?.refreshPreferences?.();
  return { ok: true, on: state.safeGraphics, effective: safeGraphicsAtStartup || state.safeGraphics };
});
ipcMain.handle('set-remember-window', (_event, enabled) => {
  const state = loadState();
  state.rememberWindow = enabled === true;
  if (!state.rememberWindow) delete state.windowState;
  if (!saveState(state)) throw Error('Could not save settings');
  if (state.rememberWindow) saveWindowState();
  return state.rememberWindow;
});
ipcMain.handle('restore-scan-root', (_event, dir) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
  const state = loadState();
  const matches = item => pathKey(item) === pathKey(dir);
  const previousFolder = state.excludedFolders?.find(matches);
  if (previousFolder && !state.folders.some(matches)) state.folders.push(previousFolder);
  state.excludedFolders = (state.excludedFolders || []).filter(item => !matches(item));
  state.excludedRoots = (state.excludedRoots || []).filter(item => !matches(item));
  if (!saveState(state)) throw Error('Could not save settings');
  return true;
});
ipcMain.handle('reset-library', () => {
  const state = loadState();
  Object.assign(state, { folders: [], excludedRoots: [], manual: [], hidden: [], scans: {}, posters: {}, recents: [] });
  delete state.excludedFolders;
  if (!saveState(state)) throw Error('Could not save settings');
  invalidateLibraryView();
  return true;
});
ipcMain.handle('set-close-to-tray', (_event, enabled) => {
  const state = loadState();
  state.closeToTray = enabled === true;
  if (!saveState(state)) throw Error('Could not save settings');
  if (state.closeToTray) ensureTray();
  // Turning it off leaves the icon alone: the window is open, and taking the
  // tray away under a menu somebody may have just opened is worse than a
  // harmless icon that does the same two things.
  return state.closeToTray;
});

ipcMain.handle('set-tray-labels', (_event, labels) => {
  if (labels && typeof labels.show === 'string' && typeof labels.quit === 'string') {
    trayLabels = { show: labels.show, quit: labels.quit };
    buildTrayMenu();
  }
  return true;
});

ipcMain.handle('set-group-games-by-store', (_event, enabled) => {
  const state = loadState();
  state.groupGamesByStore = enabled === true;
  if (!saveState(state)) throw Error('Could not save settings');
  return state.groupGamesByStore;
});

ipcMain.handle('set-auto-scan-drives', (_event, enabled) => {
  const state = loadState();
  state.autoScanDrives = enabled === true;
  if (!saveState(state)) throw Error('Could not save settings');
  if (!state.autoScanDrives) lastRoots = [];
  return state.autoScanDrives;
});

// Both the native picker and a desktop drop add a single game directory.
function addGameDirectory(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
  const state = loadState();
  if (!state.manual.some(item => pathKey(item) === pathKey(dir))) {
    state.manual.push(dir);
    if (!saveState(state)) throw Error(uiText('无法保存游戏目录', 'Could not save the game directory'));
  }
  return dir;
}
ipcMain.handle('add-game-path', (_event, dir) => addGameDirectory(dir));

// The roots found on the drives, kept so Settings can show what was searched
// without paying for the sweep twice.
let lastRoots = [];
let lastGames = [];
const gameByDirectory=new Map();
const inspectedSteamGames = new Map();

function titleKey(game) {
  if (!game || game.launcher==='Steam' || game.searchAliases?.length) return null;
  return hashPath(JSON.stringify([game.launcher,game.storeId,game.name]));
}
function hasTitleEvidence(scan,key) {
  return scan.titleKey===key && Object.hasOwn(scan,'titleLookup');
}
function cachedCard(scan,game) {
  if (scan?.rules!==SCAN_RULES) return null;
  const key=titleKey(game);
  if (!key || !scan.exe) return scan.searchAliases ? {...scan,searchAliases:undefined} : scan;
  if (!hasTitleEvidence(scan,key)) return {...scan,searchAliases:undefined,titlePending:true};
  // Keep the corroborated lookup string, not a translation that can go stale.
  // A new offline catalog can add, correct or retire a title without disk I/O
  // in the game folder, even if the previous catalog had no match.
  const names=scan.titleLookup && require('./src/core/game-search-aliases').verifiedTitle(scan.titleLookup);
  return {...scan,searchAliases:names?.length ? names : undefined};
}

function discoveryOptions(state) {
  return {
    folders: [...state.folders],
    scanDrives: state.autoScanDrives === true,
    excludedRoots: [...(state.excludedRoots || [])]
  };
}

ipcMain.handle('library', async () => {
  const generation = libraryGeneration;
  let found;
  // A folder can be added or excluded while the worker is reading launcher files.
  // Publish only a result for the current roots, and respect an explicit library reset.
  for (;;) {
    const options = discoveryOptions(loadState());
    found = await inspections().run('discover', null, options);
    while (mutationFinished) await mutationFinished;
    if (generation !== libraryGeneration) return lastGames;
    if (JSON.stringify(options) === JSON.stringify(discoveryOptions(loadState()))) break;
  }
  const state = loadState();
  lastRoots = found.roots;
  if (process.platform === 'linux') {
    inspectedSteamGames.clear();
    for (const game of found.games) if (game.steamRoot) inspectedSteamGames.set(pathKey(game.dir),game);
  }
  const games = dedupe(found.games.concat(
    state.manual
      .filter((dir) => fs.existsSync(dir))
      .map((dir) => ({ launcher: 'Added by hand', id: null, name: path.basename(dir), dir, poster: null }))
  ));

  const movedResult = require('./src/core/moved-games').followMovedGames({
    state,
    games,
    keyFor, persist: saveState,
    userData: app.getPath('userData')
  });
  if (movedResult.shouldSave && !saveState(state)) throw Error('Could not save settings');

  const hidden = new Set(state.hidden.map(pathKey));
  const favorites = new Set((state.favorites || []).map(pathKey));
  const presetMovesByDest = new Map((state.presetMoves || []).map(item => [pathKey(item.to), item.from]));
  lastGames = games
    .filter((g) => !hidden.has(pathKey(g.dir)))
    .map((g) => {
      const owner = claimArtwork(g.dir,g.name,g.launcher === 'Steam' ? g.id : null,true);
      const record = artworkRecord(owner);
      const appid = g.launcher === 'Steam' ? g.id : null;
      const storeId = g.storeId ?? (g.id != null ? String(g.id) : null);
      const localTile = localArtworkUrl(g.artwork?.tile), localHero = localArtworkUrl(g.artwork?.hero);
      const tile = cachedTile(record,appid), hero = artCache.usable(record, onDisk).hero;
      const scan = gameCacheEntry(state, 'scans', g.dir);
      const movedFrom = presetMovesByDest.get(pathKey(g.dir));
      const searchAliases=require('./src/core/game-search-aliases').searchAliases(g);
      return {
      key: keyFor(g.dir),
      launcher: g.launcher,
      // Steam records the app id, so its games never need a name search.
      appid,
      storeId,
      favorite: favorites.has(pathKey(g.dir)),
      ...(movedFrom && { movedFrom }),
      name: g.name,
      searchAliases,
      dir: g.dir,
      poster: posterUrl(g, state),
      tile: witcherArt(appid) ? localTile || tile : tile || localTile,
      hero: witcherArt(appid) ? localHero || hero : hero || localHero,
      // Whatever the last scan found, so cards can render before rescanning.
      cached: cachedCard(scan,{name:g.name,launcher:g.launcher,storeId,searchAliases})
    }; });
  gameByDirectory.clear();
  for (const game of lastGames) gameByDirectory.set(pathKey(game.dir),game);
  return lastGames;
});

ipcMain.handle('toggle-favorite', (_event, dir, on) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return { ok: false, message: '无效的游戏目录' };
  const state = loadState();
  const wanted = pathKey(dir);
  const current = Array.isArray(state.favorites) ? state.favorites : [];
  const exists = current.some(item => pathKey(item) === wanted);
  const nextFavorite = typeof on === 'boolean' ? on : !exists;
  state.favorites = nextFavorite
    ? (exists ? current : [...current, dir])
    : current.filter(item => pathKey(item) !== wanted);
  if (!saveState(state)) return { ok: false, message: uiText('无法保存收藏设置', 'Could not save favorite setting') };
  const target = lastGames.find(game => pathKey(game.dir) === wanted);
  if (target) target.favorite = nextFavorite;
  return { ok: true, favorite: nextFavorite };
});

ipcMain.handle('acknowledge-preset-moves', (_event, dirs) => {
  if (!Array.isArray(dirs) || !dirs.length) return { ok: true };
  const state = loadState();
  if (!Array.isArray(state.presetMoves) || !state.presetMoves.length) return { ok: true };
  const done = new Set(dirs.filter(d => typeof d === 'string').map(pathKey));
  const remaining = state.presetMoves.filter(item => !done.has(pathKey(item.to)));
  if (remaining.length !== state.presetMoves.length) {
    if (remaining.length) state.presetMoves = remaining;
    else delete state.presetMoves;
    if (!saveState(state)) return {ok:false, message:'Could not save settings'};
  }
  return { ok: true };
});

// A batch scan is one background task: the request returns the task at once,
// rows stream in over 'batch-scan-progress', and a reload can reattach to the
// running task instead of starting from nothing.
const batchScanReport = require('./src/core/compatibility-report');
const BATCH_SCAN_CHANNEL = 'batch-scan-progress';
let batchScanTask = null;
let batchScanControl = null;

function batchScanSnapshot(task) {
  return task ? {...task, rows: [...task.rows], rowDirs: [...(task.rowDirs || [])]} : null;
}

// The renderer can be destroyed between two rows, and a failed send must not
// abort a scan that is still making progress.
function sendBatchScanEvent(sender, payload) {
  if (!sender) return;
  try {
    if (typeof sender.isDestroyed === 'function' && sender.isDestroyed()) return;
    sender.send(BATCH_SCAN_CHANNEL, payload);
  } catch { /* the window went away while scanning */ }
}

// Settles a running task exactly once: partial reports keep the expected total
// so the UI can say how many games were skipped.
function finishBatchScan(task, control, status, message) {
  if (!task || task.status !== 'running') return task;
  task.status = status;
  task.currentGame = null;
  task.finishedAt = new Date().toISOString();
  if (message) task.message = message;
  task.report = batchScanReport.createReport(task.rows, task.finishedAt,
    status === 'done' ? {} : {complete:false, total:task.total, scanStatus:status});
  if (control && control.task === task)
    sendBatchScanEvent(control.sender, {taskId:task.id, status, task:batchScanSnapshot(task)});
  return task;
}

async function runBatchScan(task, control, games) {
  let hardware = null;
  try { hardware = await combinedManager.detectHardwareEnvironment(); } catch { hardware = null; }
  // A replacement task settles this one before it can publish anything else.
  if (task !== batchScanTask || task.status !== 'running') return;
  const state = loadState();
  const linux = process.platform === 'linux';
  const steamGames = linux && new Map(steam().map(game => [pathKey(game.dir), game]));
  const userDataDir = app.getPath('userData');
  for (const {name, dir} of games) {
    if (control.stopped) break;
    task.currentGame = name;
    sendBatchScanEvent(control.sender, {
      taskId:task.id, status:'running', total:task.total, index:task.rows.length, currentGame:name,
    });
    let row;
    try {
      const scan = await inspections().run('scan', dir, {userDataDir});
      if (task !== batchScanTask || task.status !== 'running') return;
      const warning = compatibility.antiCheatDetails(dir, scan.chosen?.path);
      const target = scan.chosen && {
        ...setupTarget(dir, scan, scan.chosen, apiPreference(state, dir, scan.chosen.path)), ...warning,
      };
      // Normalize once so streamed rows and the final report share one shape.
      row = batchScanReport.createReport([batchScanReport.assess({
        name, dir, scan, target, hardware, antiCheat:warning.antiCheatWarning,
        installIssue:target && compatibility.targetIssue(dir, target.path),
        linux, proton:linux && contextForSteamGame(steamGames.get(pathKey(dir))),
      })]).rows[0];
    } catch {
      if (task !== batchScanTask || task.status !== 'running') return;
      row = batchScanReport.createReport([
        {name, status:'error', message:'扫描失败，请在游戏详情中重新检测。'},
      ]).rows[0];
    }
    task.rows.push(row);
    task.rowDirs.push(dir);
    task.currentGame = null;
    sendBatchScanEvent(control.sender, {
      taskId:task.id, status:'running', total:task.total, index:task.rows.length, currentGame:null, row, dir,
    });
    // A stop request is honoured between items; the one already in flight is
    // still reported, then the task settles with the rows it actually finished.
  }
  if (task !== batchScanTask || task.status !== 'running') return;
  finishBatchScan(task, control, control.stopped ? 'stopped' : 'done');
}

ipcMain.handle('games-batch-scan', (event, dirs) => {
  if (!Array.isArray(dirs) || dirs.length > 500) return {ok:false, message:'批量扫描最多支持 500 个游戏'};
  if (dirs.some(dir => typeof dir !== 'string' || !dir)) return {ok:false, message:'游戏库已变化，请刷新后重新扫描'};
  const known = new Map(lastGames.map(game => [pathKey(game.dir), game]));
  const games = [...new Set(dirs.map(pathKey))].map(key => known.get(key));
  if (games.some(game => !game)) return {ok:false, message:'游戏库已变化，请刷新后重新扫描'};
  // A replaced task is settled first, so its partial report is delivered before
  // this task exists and late progress cannot be mixed in.
  if (batchScanTask && batchScanTask.status === 'running' && batchScanControl) {
    batchScanControl.stopped = true;
    finishBatchScan(batchScanTask, batchScanControl, 'stopped');
  }
  const task = {
    id:crypto.randomUUID(), status:'running', total:games.length,
    startedAt:new Date().toISOString(), finishedAt:null, currentGame:null, rows:[], rowDirs:[],
  };
  const control = {task, sender:event?.sender, stopped:false};
  batchScanTask = task;
  batchScanControl = control;
  if (games.length) {
    runBatchScan(task, control, games).catch(() => {
      if (task.status === 'running') finishBatchScan(task, control, 'error', '扫描任务失败，请重试。');
    });
  } else {
    // An empty scan reports immediately and skips the hardware probe entirely.
    finishBatchScan(task, control, 'done');
  }
  return {ok:true, task:batchScanSnapshot(task)};
});
ipcMain.handle('games-batch-scan-state', () => ({ok:true, task:batchScanSnapshot(batchScanTask)}));
ipcMain.handle('games-batch-scan-stop', (_event, taskId) => {
  if (!batchScanTask || batchScanTask.status !== 'running' || !batchScanControl || batchScanTask.id !== taskId)
    return {ok:false, message:'没有正在运行的批量扫描'};
  batchScanControl.stopped = true;
  return {ok:true, stopping:true};
});
ipcMain.handle('games-export-scan', async (event, value, format) => {
  try {
    const contract=require('./src/core/compatibility-report'),report=contract.parseReport(value);
    const csv=format==='csv',picked=await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender),{
      title:uiText('导出只读兼容性报告','Export read-only compatibility report'),
      defaultPath:path.join(app.getPath('documents'),`NeuralFrame-compatibility-${Date.now()}.${csv?'csv':'json'}`),
      filters:[{name:csv?'CSV':'JSON',extensions:[csv?'csv':'json']}],
    });
    if(picked.canceled||!picked.filePath)return{ok:false,cancelled:true};
    await fs.promises.writeFile(picked.filePath,csv?contract.csv(report):JSON.stringify(report,null,2)+'\n','utf8');
    return{ok:true,file:picked.filePath};
  }catch(error){return{ok:false,message:error.message};}
});

function feederHostRuntime(dir, exe, name) {
  if (exe?.bitness !== 32) return null;
  const file = path.join(path.dirname(exe.path), 'host64', name);
  if (pe.getBitness(file, {dllOnly:true}) !== 64 || !pe.matchesNvidiaFeature(file,pe.nvidiaFeatureForName(name))) return null;
  return {path:file, rel:path.relative(dir,file), name, version:pe.getFileVersion(file), bitness:64};
}

function cardTitles(game,key,evidence,exe) {
  if (!key) return {};
  const titleLookup=evidence.clientTitle ||
    require('./src/core/game-search-aliases').executableTitle(game,evidence.productName,exe);
  return {titleKey:key,titleLookup};
}

async function scanLibraryCard(dir,previous) {
  try {
    const game=gameByDirectory.get(pathKey(dir));
    const key=titleKey(game);
    if (key && previous?.rules===SCAN_RULES && previous.exe && !hasTitleEvidence(previous,key)) {
      const evidence=await inspections().run('title',dir,{exe:previous.exe,userDataDir:app.getPath('userData')});
      const row={...previous,...cardTitles(game,key,evidence,previous.exe)};
      delete row.searchAliases;
      return row;
    }
    const scan = await inspections().run('scan', dir, { userDataDir: app.getPath('userData'),readProduct:!!key });
    const dlss = scan.primaryDlss || feederHostRuntime(dir, scan.chosen, 'nvngx_dlss.dll');
    // Reuse the completed scan. Only the chosen executable is a selection,
    // while the other candidates contribute filenames for local search.
    const exes = [...new Set((scan.exeCandidates || [])
      .filter(item => typeof item?.rel === 'string' && item.rel !== scan.chosen?.rel && /\.exe$/i.test(item.rel))
      .map(item => path.basename(item.rel)))];
    const result = {
      dir,
      ok: Boolean(scan.chosen),
      installable: installRoutes.routesFor(scan.chosen).length > 0,
      api: scan.chosen ? scan.chosen.apiLabel : null,
      bitness: scan.chosen ? scan.chosen.bitness : null,
      dx12: Boolean(scan.chosen && scan.chosen.apiLabel === 'DirectX 12'),
      exe: scan.chosen ? scan.chosen.rel : null,
      ...(exes.length ? { exes } : {}),
      ...cardTitles(game,key,scan,scan.chosen?.rel),
      reason: scan.emptyReason || null,
      dlss: dlss ? dlss.version : null,
      hasDlss: Boolean(dlss),
      managed: Boolean(scan.install),
      addon: Boolean(scan.addonPresent),
      optiscaler: Boolean(scan.install?.optiscaler?.installed),
      reshade: scan.reshade.installed ? scan.reshade.version : null,
      scannedAt: Date.now(),
      rules: SCAN_RULES
    };
    return result;
  } catch (err) {
    return { dir, ok:false, api:null, dx12:false, reason:'error', error:err.message };
  }
}

async function scanLibraryCards(dirs, manual = false) {
  if (!Array.isArray(dirs) || dirs.length > 16 || dirs.some(dir => typeof dir !== 'string' || !path.isAbsolute(dir)))
    throw Error('无效的游戏扫描目录');
  const generation = libraryGeneration;
  const prior = dirs.map(dir => loadState().scans[keyFor(dir)]);
  const rows = await Promise.all(dirs.map((dir,i)=>scanLibraryCard(dir,manual ? undefined : prior[i])));
  if (generation === libraryGeneration) {
    const state = loadState();
    let dirty = false;
    for (const [index,row] of rows.entries()) {
      const key = keyFor(row.dir);
      if (!manual && state.scans[key] !== prior[index]) {
        if (state.scans[key]) rows[index] = state.scans[key];
      } else if (row.reason !== 'error') {
        state.scans[key] = row;
        dirty = true;
      }
    }
    if (dirty) saveState(state);
  }
  return rows.map(row=>row.titleKey ? cachedCard(row,gameByDirectory.get(pathKey(row.dir))) : row);
}
ipcMain.handle('scan', async (_event, dir) => (await scanLibraryCards([dir],true))[0]);
ipcMain.handle('scan-cards', (_event, dirs) => scanLibraryCards(dirs));

// ---------- editing the library ----------

ipcMain.handle('add-folder', async () => {
  const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: uiText('扫描游戏文件夹', 'Scan this folder for games') });
  if (res.canceled) return null;
  const state = loadState();
  if (!state.folders.some(folder => pathKey(folder) === pathKey(res.filePaths[0]))) state.folders.push(res.filePaths[0]);
  state.excludedFolders = (state.excludedFolders || []).filter(folder => pathKey(folder) !== pathKey(res.filePaths[0]));
  state.excludedRoots = (state.excludedRoots || []).filter(
    (root) => pathKey(root) !== pathKey(res.filePaths[0])
  );
  if (!saveState(state)) throw Error(uiText('无法保存扫描目录', 'Could not save the scan folder'));
  return res.filePaths[0];
});

function excludeScanRoot(_event, dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
  const state = loadState();
  const matches = item => pathKey(item) === pathKey(dir);
  const folder = state.folders.find(matches);
  if (folder) {
    state.excludedFolders ||= [];
    if (!state.excludedFolders.some(matches)) state.excludedFolders.push(folder);
  }
  state.excludedRoots ||= [];
  if (!state.excludedRoots.some(matches)) state.excludedRoots.push(dir);
  state.folders = state.folders.filter(item => !matches(item));
  if (!saveState(state)) throw Error('Could not save settings');
  lastRoots = lastRoots.filter(item => !matches(item));
  return true;
}
ipcMain.handle('exclude-root', excludeScanRoot);
ipcMain.handle('remove-folder', excludeScanRoot);

ipcMain.handle('add-game', async () => {
  const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: uiText('添加游戏目录', 'Add one game') });
  if (res.canceled) return null;
  return addGameDirectory(res.filePaths[0]);
});

ipcMain.handle('set-poster', async (_event, dir) => {
  const res = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    title: uiText('选择游戏封面', 'Choose a game cover'),
    filters: [{ name: uiText('图片', 'Images'), extensions: ['jpg', 'jpeg', 'png', 'webp'] }]
  });
  if (res.canceled) return null;

  // Keep the previous cover reachable until the updated index is on disk.
  const state = loadState();
  const folder = posterDir(), key = keyFor(dir), source = res.filePaths[0];
  const previous = state.posters?.[key];
  fs.mkdirSync(folder, { recursive: true });
  const dest = path.join(folder, key + '-' + crypto.randomUUID() + path.extname(source));
  try {
    fs.copyFileSync(source, dest);
    state.posters ||= {};
    state.posters[key] = dest;
    if (!saveState(state)) throw Error(uiText('无法保存封面设置', 'Could not save the cover setting'));
  } catch (error) {
    fs.rmSync(dest, { force: true });
    throw error;
  }
  if (typeof previous === 'string' && path.dirname(previous) === folder &&
      new RegExp('^' + key + '(?:-[a-f0-9-]{36})?\\.(?:png|jpe?g|webp)$', 'i').test(path.basename(previous))) {
    try { fs.unlinkSync(previous); } catch { /* The old cover may already be gone. */ }
  }
  return pathToFileURL(dest).href;
});

ipcMain.handle('hide', (_event, dir) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
  const state = loadState();
  if (!state.hidden.some(item => pathKey(item) === pathKey(dir))) state.hidden.push(dir);
  if (!saveState(state)) throw Error('Could not save settings');
  return true;
});

// Hiding a game only takes it out of the list, so it has to be possible to
// put it back. Without this the only way out was resetting the whole library.
ipcMain.handle('unhide', (_event, dir) => {
  const state = loadState();
  const wanted = pathKey(String(dir));
  state.hidden = (state.hidden || []).filter((item) => pathKey(item) !== wanted);
  if (!saveState(state)) throw Error('Could not save settings');
  return true;
});

function resetApplicationSettings() {
  componentAccess().clear();
  try { fs.unlinkSync(stateFile()); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  // Clear the in-memory object too; otherwise the next setting save resurrects
  // the configuration that was just reset on disk.
  liveState = null;
  softwareUpdates.onReset();
  invalidateLibraryView();
  overlayBridge?.refreshPreferences();
  return true;
}
ipcMain.handle('reset', resetApplicationSettings);

ipcMain.handle('open', async (_event, dir) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return 'Invalid directory path';
  if (pathKey(dir) === pathKey(posterDir())) await fs.promises.mkdir(dir, { recursive: true });
  try {
    const stat = await fs.promises.stat(dir);
    if (!stat.isDirectory()) return 'Path is not a directory';
  } catch (error) {
    return error.message;
  }
  return shell.openPath(dir);
});
ipcMain.handle('open-component-folder', async (_event, dir, rel, scope) => {
  try {
    if (typeof dir !== 'string' || !lastGames.some(game => pathKey(game.dir) === pathKey(dir))) throw Error('无效的游戏目录');
    const shared = userProfile.vulkanDirectory(app.getPath('userData'));
    let file;
    if (scope === 'game') file = journal.safePath(dir, rel);
    else if (scope === 'shared' && typeof rel === 'string' && path.resolve(path.dirname(rel)) === shared && /^ReShade(32|64)\.dll$/i.test(path.basename(rel))) {
      file = journal.safePath(shared, path.basename(rel));
    } else throw Error('无效的组件路径');
    if (!(await fs.promises.stat(file)).isFile()) throw Error('文件缺失');
    const message = await shell.openPath(path.dirname(file));
    return {ok: !message, message};
  } catch (error) { return {ok:false, message:error.code === 'ENOENT' ? '文件缺失' : error.message}; }
});
ipcMain.handle('open-project', async (_event, destination) => {
  const url = projectUrl(destination);
  if (!url) return false;
  try { await shell.openExternal(url); return true; } catch { return false; }
});

// The home page lists the last games touched, newest first.
function rememberGame(dir) {
  const state = loadState();
  state.recents = [{ dir, at: Date.now() }]
    .concat((Array.isArray(state.recents) ? state.recents : []).filter(r => typeof r?.dir === 'string' && pathKey(r.dir) !== pathKey(dir)))
    .slice(0, 12);
  saveState(state);
  return state.recents;
}
ipcMain.handle('touch', (_event, dir) => rememberGame(dir));

// Before anything has been installed in this session, the row is filled from
// the backup manifests already sitting in the game folders - real installs
// with real dates rather than an empty shelf.
function recentsFromManifests(state) {
  const latest = new Map();
  for (const row of fromManifests(knownFolders(state, lastGames))) {
    const key = pathKey(row.dir);
    const at = Date.parse(row.date);
    if (!latest.has(key) || latest.get(key).at < at) latest.set(key, { dir: row.dir, at });
  }
  return [...latest.values()].sort((a, b) => b.at - a.at).slice(0, 12);
}

ipcMain.handle('recents', () => {
  const state = loadState();
  const excluded = state.excludedRoots || [];
  const manual = new Set((state.manual || []).map(pathKey));
  const saved = (state.recents || []).filter((r) =>
    fs.existsSync(r.dir) && (
      manual.has(pathKey(r.dir)) || !excluded.some((root) => isInside(r.dir, root))
    )
  );
  const rows = saved.length ? saved : recentsFromManifests(state);
  const known = new Set(lastGames.map(game => pathKey(game.dir)));
  let enriched = 0;
  return rows.map(row => {
    if (enriched >= 9 || !known.has(pathKey(row.dir))) return row;
    enriched += 1;
    try {
      const manifest = backends.readManifest(row.dir);
      return { ...row, route: manifest?.route, managed: Boolean(manifest) };
    } catch {
      // Unreadable deployment metadata must not hide the recent games.
      return row;
    }
  });
});

// ---------- artwork ----------

// Which builds are switched on. Any number can be, because ReShade loads every
// .addon64 in the folder. `state.addon` was a single path in earlier versions.
function storedAddons(state) {
  return (state.addons || (state.addon ? [state.addon] : [])).filter(file => typeof file === 'string' && file);
}

// The one that takes the base's place, if any: same file name means the same
// file on disk, so it lands on top rather than beside it.
function replacementAddon(addon) {
  if (!addon) return null;
  const base = path.basename(addon).toLowerCase();
  return storedAddons(loadState()).find(f => path.basename(f).toLowerCase() === base && describe(f, null)) || null;
}

// The rest ride along with the base. Two builds sharing a file name cannot both
// be written, so the first switched on keeps the name.
function companionAddons(addon) {
  if (!addon) return [];
  const taken = new Set([path.basename(addon).toLowerCase()]);
  const out = [];
  for (const f of storedAddons(loadState())) {
    const name = path.basename(f).toLowerCase();
    if (taken.has(name) || !describe(f, null)) continue;
    taken.add(name);
    out.push(f);
  }
  return out;
}

ipcMain.handle('window', (_event, action) => {
  if (!win || win.isDestroyed()) return;
  if (action === 'minimize') win.minimize();
  else if (action === 'close') win.close();
  else if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
  return { maximized: !!(win && !win.isDestroyed() && win.isMaximized()) };
});

// #229, #258, #104: the driver warning was a line in the install log, and
// every line after it said "added" and "done". Three people spent days on a
// driver the app had already named. It is a question now - answered once per
// driver version, never a block: the install is still theirs to make.
ipcMain.handle('driver-neural-fault', async () => {
  const rows = await guards.gpuInfo();
  if (!rows || !guards.driverNeuralFault(rows)) return { fault: false };
  const names = guards.driverNames(rows);
  const state = loadState();
  return { fault: true, names, acknowledged: (state.driverAcknowledged || []).includes(names) };
});

ipcMain.handle('acknowledge-driver', (_event, names) => {
  if (typeof names !== 'string' || !names) return false;
  const state = loadState();
  const seen = state.driverAcknowledged || [];
  // Keyed by the exact adapter-and-version string, so a driver change asks
  // again and a reinstall of the same one does not.
  if (!seen.includes(names)) { state.driverAcknowledged = [...seen, names].slice(-8); saveState(state); }
  return true;
});

// Which OptiScaler build a game uses, and the ones it may choose between. Only
// names from the pinned list are accepted - the folder is still hash-verified
// and still puts back anything swapped into it by hand (#191).
function listOptiPolicyBuilds(userData = app.getPath('userData')) {
  const { getOptiBuild } = require('./src/shared/optiscaler-builds');
  const status = updates().optiscalerStatus();
  const available = optiscaler.buildAvailability(userData, status).filter(({withdrawn}) => !withdrawn);
  return available.map(({release,cached,stale,prerelease}) => {
    const meta = getOptiBuild(release.version);
    return {
      version: release.version,
      label: release.label || release.version,
      cached, stale, prerelease,
      optionalUpdate: Boolean(release.optionalUpdate),
      channel: meta?.channel || 'original',
      upstreamVersion: meta?.upstreamVersion || release.version,
      size: Number(release.size) || 0,
    };
  });
}
function resolvedOptiVersionForGame(dir, strict = false, builds) {
  const defaultVersion = optiscaler.RELEASE.version;
  if (!dir || typeof dir !== 'string' || !path.isAbsolute(dir)) return defaultVersion;
  const { normalizePolicies, resolveOptiScalerVersion } = require('./src/shared/game-version-policy');
  const previous = readGamePreference(loadState().optiscalerVersion, dir);
  let policy;
  try {
    const saved = fs.existsSync(dir) ? components().profile(dir).policies : {};
    policy = normalizePolicies(saved, {}, previous, defaultVersion).optiscaler;
  } catch (error) {
    // Keep inspection and recovery available when the game profile is damaged.
    if (strict) throw error;
    return previous || defaultVersion;
  }
  if (!policy || policy.mode === 'recommended') return defaultVersion;
  const target = resolveOptiScalerVersion({policy, builds:builds ?? listOptiPolicyBuilds(), defaultVersion}).planned;
  if (target) return target.buildVersion;
  if (strict) throw Error(uiText('所选 OptiScaler 版本当前不可用，请重新选择。','The selected OptiScaler build is unavailable. Choose another version.'));
  return policy.buildVersion || defaultVersion;
}
function gameOptiBuilds(dir) {
  const builds = listOptiPolicyBuilds();
  return {current:resolvedOptiVersionForGame(dir, false, builds), builds};
}
ipcMain.handle('optiscaler-builds', (_event, dir) => gameOptiBuilds(dir));

ipcMain.handle('set-optiscaler-build', (_event, dir, version) => {
  if (typeof dir !== 'string' || !dir) return null;
  if (mutationBusy) throw Error(uiText('另一项操作正在进行，请稍后重试。','Another operation is in progress. Try again shortly.'));
  if (!listOptiPolicyBuilds().some(build => build.version === version))
    throw Error(uiText('此版本当前不可选，请刷新组件库。','This version is unavailable. Refresh the component library.'));
  checkMovedDirectory(dir);
  // Both pickers use one atomic record. Read old state preferences only for migration.
  components().savePolicies(dir,{optiscaler:{mode:'pinned',buildVersion:version}});
  gameInspection?.invalidate();
  return version;
});

ipcMain.handle('addons', () => addonLibrary());
ipcMain.handle('save-monitor-addon', async (event, bitness) => {
  if (![32,64].includes(bitness)) return {ok:false, message:'无效的插件位数。'};
  const name = 'dlss5-zh-cn.addon' + bitness;
  const item = runtimes().pack('localization').files.find(file => path.basename(file.path) === name);
  try {
    const picked = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
      title:uiText('保存 F7 插件文件', 'Save F7 add-on'), defaultPath:path.join(app.getPath('downloads'), name),
      filters:[{name:'ReShade add-on', extensions:['addon' + bitness]}]
    });
    if (picked.canceled || !picked.filePath) return {ok:false, cancelled:true};
    const bytes = await fs.promises.readFile(path.join(runtimes().bundledRoot, item.path));
    if (bytes.length !== item.size || crypto.createHash('sha256').update(bytes).digest('hex') !== item.sha256)
      throw Error('内置 F7 插件校验失败。');
    const temp = path.join(path.dirname(picked.filePath), '.neuralframe-' + crypto.randomUUID() + '.tmp');
    try {
      await fs.promises.writeFile(temp, bytes, {flag:'wx'});
      await fs.promises.rename(temp, picked.filePath);
    } finally { await fs.promises.rm(temp, {force:true}); }
    return {ok:true};
  } catch (error) { return {ok:false, message:error.message}; }
});

// Switching one on leaves the others alone. The single exception is a build
// that would be written under a name another switched-on build already claims:
// only one file can hold that name, so the older choice steps aside.
ipcMain.handle('addon-toggle', (_event, file, on) => {
  const state = loadState();
  let list = storedAddons(state);
  let clash;

  if (!on) {
    list = list.filter((f) => keyFor(f) !== keyFor(file));
  } else {
    const row = addonLibrary().find((r) => keyFor(r.path) === keyFor(file));
    if (!row || row.missing) return { ok: false, message: 'That build is no longer there' };
    const name = path.basename(file).toLowerCase();
    clash = list.find((f) => keyFor(f) !== keyFor(file) && path.basename(f).toLowerCase() === name);
    list = list.filter((f) => path.basename(f).toLowerCase() !== name);
    list.push(row.path);
  }
  delete state.addon;
  state.addons = list;
  if (!saveState(state)) return { ok: false, message: 'Could not save add-on settings' };
  return clash ? { ok: true, replaced: path.basename(clash) } : { ok: true };
});

// Picking only reports what was chosen; nothing is stored until the dialog in
// the window is filled in and confirmed.
ipcMain.handle('addon-pick', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: uiText('添加附加组件', 'Add an add-on build'),
    filters: [{ name: 'ReShade add-on', extensions: ['addon64', 'addon'] }],
    properties: ['openFile']
  });
  if (res.canceled || !res.filePaths.length) return null;

  const file = res.filePaths[0];
  const row = describe(file, null);
  if (!row) return { error: 'unreadable' };
  return {
    path: file,
    file: row.file,
    size: row.size,
    version: row.version,
    // The folder is a better first guess than the file name, which is the same
    // for every build.
    suggestedName: path.basename(path.dirname(file))
  };
});

ipcMain.handle('addon-save', (_event, entry) => {
  if (!entry || typeof entry.path !== 'string' || !/\.addon(64)?$/i.test(entry.path) || !describe(entry.path, null)) throw Error('That build is no longer there');
  const state = loadState();
  const list = state.addonFiles || [];
  state.addonFiles = [
    ...list.filter((e) => keyFor(e.path) !== keyFor(entry.path)),
    {
      path: entry.path,
      name: (entry.name || '').trim() || null,
      tag: (entry.tag || '').trim() || null,
      notes: String(entry.description || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
    }
  ];
  return saveState(state);
});

ipcMain.handle('addon-remove', (_event, file) => {
  const state = loadState();
  const list = state.addonFiles || [];
  state.addonFiles = list.filter((e) => keyFor(e.path) !== keyFor(file));
  // Removing the one that was switched on falls back to the built-in add-on.
  state.addons = storedAddons(state).filter((f) => keyFor(f) !== keyFor(file));
  delete state.addon;
  return saveState(state);
});

ipcMain.handle('art-status', () => ({ available: art.available() }));

// Bumped whenever the art picked for a game could change, so folders cached
// under the old rule fetch again instead of keeping a bad banner forever.
const ART_RULES = artCache.RULES;

const onDisk = url => {
  if (typeof url !== 'string' || !url.startsWith('file:')) return false;
  try { return fs.existsSync(fileURLToPath(url)); } catch { return false; }
};
const artworkRequests = new Map();
const artworkLookups = new Map();
function claimArtwork(dir, name, appid, discovered = false) {
  const key = keyFor(dir), identity = artCache.sourceIdentity(name,appid);
  if (!discovered) {
    const known = lastGames.find(game => game.key === key);
    // A delayed renderer request cannot undo a newer library discovery.
    if (known && artCache.sourceIdentity(known.name,known.appid) !== identity) return null;
  }
  let owner = artworkOwners.get(key);
  if (!owner || owner.identity !== identity || owner.generation !== libraryGeneration) {
    owner = {key,dir,identity,generation:libraryGeneration,sequence:++artworkOwnerSequence};
    artworkOwners.set(key,owner);
  }
  return owner;
}
function currentArtwork(owner) {
  return owner && owner.generation === libraryGeneration && artworkOwners.get(owner.key) === owner;
}
function artworkRecord(owner) {
  if (!currentArtwork(owner)) return null;
  const record = gameCacheEntry(loadState(), 'art', owner.dir);
  return artCache.matchesIdentity(record,owner.identity) ? record : null;
}
function artworkRequestKey(owner, kind) { return `${owner.generation}:${owner.key}:${owner.sequence}:${kind}`; }
function rememberArtwork(owner, patch, attempted = {}) {
  if (!currentArtwork(owner)) return {};
  const latest = loadState();
  latest.art ||= {};
  // Cover and banner may finish in either order. Merge against the live index,
  // never the snapshot taken before a network request.
  const previous = artworkRecord(owner) || {};
  const record = {...previous, ...patch, rules:ART_RULES, fetchedAt:Date.now(),
    sourceIdentity:owner.identity,
    attempted:{...previous.attempted, ...attempted}};
  latest.art[owner.key] = record;
  // saveState reloads the last published index on failure. Only expose an
  // image once its index entry is committed; the old entry remains usable.
  return saveState(latest) ? record : artworkRecord(owner) || {};
}
function artworkLookup(name, appid, owner, details = false) {
  const requestKey = artworkRequestKey(owner,details ? 'details' : 'images');
  if (artworkLookups.has(requestKey)) return artworkLookups.get(requestKey);
  const pending = Promise.resolve().then(() => currentArtwork(owner)
    ? art.look(name, appid || artworkRecord(owner)?.appid, {details}) : null);
  artworkLookups.set(requestKey, pending);
  pending.finally(() => artworkLookups.delete(requestKey)).catch(() => {});
  return pending;
}
async function downloadArtwork(url, file, owner) {
  if (!url) return null;
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    await art.download(url, tmp);
    if (!currentArtwork(owner)) return null;
    // Distinct bytes get distinct cache paths. Replacing a fixed filename
    // before saving library.json could make an old identity point at a new
    // game's image if the index cannot be saved (for example, a full disk).
    const fingerprint = crypto.createHash('sha256').update(fs.readFileSync(tmp)).digest('hex');
    const published = file.replace(/\.jpg$/, `-${fingerprint}.jpg`);
    fs.renameSync(tmp, published);
    return `${pathToFileURL(published).href}?v=${fs.statSync(published).mtimeMs}`;
  } finally { fs.rmSync(tmp, {force:true}); }
}
function artworkMetadata(hit, full = false) {
  if (!hit) return {};
  // A fast image request has no optional store metadata. Do not erase details
  // collected by an older client or a simultaneous full lookup.
  return Object.fromEntries(Object.entries(hit).filter(([key,value]) =>
    !['cover','hero','tile','attempted','sourceIdentity'].includes(key) &&
    (full || (value != null && (!Array.isArray(value) || value.length)))));
}
function reusableArtwork(record, kind, options = {}) {
  // Only an exact URL owned by this identity can invalidate a positive cache.
  // Explicit retry bypasses a negative result, never a usable image.
  if (typeof options?.invalidUrl === 'string' && record?.[kind] === options.invalidUrl) return false;
  if (options?.retry === true && !onDisk(record?.[kind])) return false;
  return artCache.reusableImage(record,kind,onDisk);
}
async function fetchArtworkPart(dir, name, appid, kind, owner, knownHit, options = {}) {
  if (!currentArtwork(owner)) return {};
  const key = owner.key, requestKey = artworkRequestKey(owner,kind);
  const cached = artworkRecord(owner);
  if (reusableArtwork(cached,kind,options)) return {...cached,...artCache.usable(cached,onDisk)};
  if (artworkRequests.has(requestKey)) return artworkRequests.get(requestKey);
  const pending = (async () => {
    let hit, image = null, error;
    try {
      hit = knownHit === undefined ? await artworkLookup(name,appid,owner) : knownHit;
      if (!currentArtwork(owner)) return {};
      const file = path.join(app.getPath('userData'),'art',key+`-${kind}.jpg`);
      const tried = new Set();
      const grab = async url => {
        if (!url || tried.has(url) || !currentArtwork(owner)) return null;
        tried.add(url);
        try { return await downloadArtwork(url,file,owner); }
        catch (e) { error = e.message; return null; }
      };
      image = await grab(hit?.[kind+'Url']);
      if (!image && kind === 'hero') {
        image = await grab(hit?.heroFallbackUrl);
        if (!image && hit?.appid && art.heroFallbackUrl && currentArtwork(owner))
          image = await grab(await art.heroFallbackUrl(hit.appid));
      }
    } catch (e) { error = e.message; }
    if (!currentArtwork(owner)) return {};
    const previous = artCache.usable(artworkRecord(owner),onDisk);
    const record = rememberArtwork(owner,{...artworkMetadata(hit),[kind]:image || previous[kind] || null},{[kind]:Date.now()});
    return {...record,...artCache.usable(record,onDisk),...(error && !image ? {error} : {})};
  })();
  artworkRequests.set(requestKey,pending);
  try { return await pending; }
  finally { artworkRequests.delete(requestKey); }
}
async function fetchHomeTile(dir, name, appid, owner, options = {}) {
  if (!currentArtwork(owner)) return {};
  const cached = artworkRecord(owner), existing = cachedTile(cached,appid);
  if (!legacyCatalogTile(cached,appid) && reusableArtwork(cached,'tile',options)) return existing ? {tile:existing} : {};
  const file = tileFile(dir), requestKey = artworkRequestKey(owner,'tile');
  if (artworkRequests.has(requestKey)) return artworkRequests.get(requestKey);
  const pending = (async () => {
    let hit;
    try {
      let urls = art.tileUrls(name, appid || cached?.appid);
      if (!urls.length) {
        hit = await artworkLookup(name,appid,owner);
        urls = art.tileUrls(name,hit?.appid);
      }
      for (const url of urls) {
        if (!currentArtwork(owner)) return {};
        try {
          const tile = await downloadArtwork(url,file,owner);
          if (tile) {
            const record = rememberArtwork(owner,{...artworkMetadata(hit),tile,tileSource:url},{tile:Date.now()});
            const published = cachedTile(record,appid);
            return published ? {tile:published} : {};
          }
        } catch { /* Try the next official artwork source. */ }
      }
    } catch { /* A missing lookup should be cached just like a missing image. */ }
    const previous = cachedTile(artworkRecord(owner),appid);
    rememberArtwork(owner,{...artworkMetadata(hit),tile:previous},{tile:Date.now()});
    return previous ? {tile:previous} : {};
  })();
  artworkRequests.set(requestKey, pending);
  try { return await pending; }
  finally { artworkRequests.delete(requestKey); }
}

ipcMain.handle('art-fetch', async (_event, dir, name, appid, kind, options = {}) => {
  options = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const owner = claimArtwork(dir,name,appid);
  if (!owner) return {};
  let cached = artworkRecord(owner);
  if (cached && !cached.sourceIdentity) {
    cached = {...cached, sourceIdentity:owner.identity};
    const state = loadState();
    state.art[owner.key] = cached;
    saveState(state);
  }
  if (kind === 'tile') return fetchHomeTile(dir,name,appid,owner,options);
  if (kind === 'cover' || kind === 'hero') return fetchArtworkPart(dir,name,appid,kind,owner,undefined,options);
  const complete = !cached?.attempted || (cached.attempted.cover != null && cached.attempted.hero != null && cached.detailsFetchedAt != null);
  if (complete && artCache.reusable(cached, onDisk)) return { ...cached, ...artCache.usable(cached, onDisk) };
  const requestKey = artworkRequestKey(owner,'all');
  if (artworkRequests.has(requestKey)) return artworkRequests.get(requestKey);
  const pending = (async () => {
    let hit;
    try { hit = await artworkLookup(name,appid,owner,true); }
    catch { hit = null; }
    if (!currentArtwork(owner)) return {};
    await Promise.all(['cover','hero'].map(part => fetchArtworkPart(dir,name,appid,part,owner,hit)));
    if (!currentArtwork(owner)) return {};
    const record = rememberArtwork(owner,{...artworkMetadata(hit,true),detailsFetchedAt:Date.now()});
    return {...record,...artCache.usable(record,onDisk)};
  })();
  artworkRequests.set(requestKey,pending);
  try { return await pending; }
  finally { artworkRequests.delete(requestKey); }
});

// Nothing wrote the app's own failures down anywhere, so a crash left the
// person with nothing to report but a description. Keep the last few in
// userData, bounded, and let the diagnostics file carry them.
function recordCrash(kind, error) {
  try {
    const file = path.join(app.getPath('userData'), 'crash.log');
    const entry = `[${new Date().toISOString()}] ${kind}: ${error && error.stack ? error.stack : String(error)}\n\n`;
    let previous = '';
    try { previous = fs.readFileSync(file, 'utf8'); } catch { /* first one */ }
    // Newest last, oldest dropped: 256 KB is plenty and cannot grow unbounded.
    const combined = (previous + entry).slice(-256 * 1024);
    fs.writeFileSync(file, combined, 'utf8');
  } catch { /* a failure to record a failure is not worth a second one */ }
}
// Guarded because main.js is also evaluated in test sandboxes that are not a
// real process; a module should not install global handlers regardless.
if (typeof process !== 'undefined' && typeof process.on === 'function') {
  process.on('uncaughtException', (error) => recordCrash('uncaughtException', error));
  process.on('unhandledRejection', (reason) => recordCrash('unhandledRejection', reason));
}

const softwareUpdates = require('./src/software-update-ipc')({
  ipcMain, app, shell, net:require('electron').net, getWindow:() => win,
  applicationVersion, releaseDistribution, loadState, saveState,
  exclusiveMutation, recordCrash, uiText, runtime:typeof process === 'undefined' ? undefined : process,
  restart(current) {
    app.relaunch({execPath:current, args:[]});
    quitRequested = true;
    setTimeout(() => app.quit(), 250);
  },
});

// ---------- installing ----------
ipcMain.handle('details', async (_event, dir, priority) => {
  let inspection;
  try {
    inspection = await inspectForUi(dir, undefined, priority, 'details');
  } catch (error) {
    if (error.code === 'SELECTION_SUPERSEDED') return { ok: false, cancelled: true };
    throw error;
  }
  const { scan, newDlss, setupTargets } = inspection;
  // Opening game details must not change permissions or configuration files.
  const state = loadState();
  const hostDlssFiles = ['nvngx_dlss.dll','nvngx_dlssnr.dll']
    .map(name => feederHostRuntime(dir, scan.chosen, name)).filter(Boolean);
  const effectivePrimaryDlss = scan.primaryDlss || hostDlssFiles.find(file => file.name === 'nvngx_dlss.dll');
  const files = [...scan.dlssFiles, ...hostDlssFiles, ...scan.streamlineFiles, ...(scan.upscalerFiles || [])]
    .map((f) => ({ rel: f.rel, name: f.name, version: f.version, featureMismatch:f.featureMismatch }));
  const antiCheatDirectories = new Map();
  const exes = scan.exeCandidates.map(exe => {
    const apiOverride = apiPreference(state, dir, exe.path);
    const inspected = setupTargets?.[exe.path];
    const target = { ...(inspected && inspected.apiOverride === apiOverride ? inspected.target : setupTarget(dir, scan, exe, apiOverride)),
      ...compatibility.antiCheatDetails(dir, exe.path, antiCheatDirectories) };
    const recommendation = installRoutes.routeRecommendation(scan,target);
    return {
      rel: exe.rel, path: exe.path, apiLabel: exe.apiLabel, api: exe.api,
      bitness: exe.bitness, size: exe.size, via: exe.via, emulator: exe.emulator,
      installIssue: compatibility.targetIssue(dir, exe.path),
      antiCheatWarning: target.antiCheatWarning, antiCheatComponents: target.antiCheatComponents,
      hasNativeDlss: target.hasNativeDlss, hasNativeUpscaler: target.hasNativeUpscaler,
      hasXeMfgDx12Upscaler: target.hasXeMfgDx12Upscaler, hasXeMfgVkUpscaler: target.hasXeMfgVkUpscaler,
      hasXeMfgDlssSrDx12: target.hasXeMfgDlssSrDx12, hasXeMfgDlssSrVk: target.hasXeMfgDlssSrVk,
      hasXeMfgDlssRrDx12: target.hasXeMfgDlssRrDx12, hasXeMfgDlssRrVk: target.hasXeMfgDlssRrVk,
      hasXeMfgDlssFgDx12: target.hasXeMfgDlssFgDx12,
      hasGameStreamlineFg: target.hasGameStreamlineFg, steamMiles:target.steamMiles, sm86NativeKinds:target.sm86NativeKinds,
      xeMfgHostCurrent:target.xeMfgHostCurrent,
      xeMfgOptiHost: target.xeMfgOptiHost, hasOptiScalerConfig: target.hasOptiScalerConfig,
      optiFgHost: target.optiFgHost, hasOptiFgDx12Upscaler: target.hasOptiFgDx12Upscaler, optiFgInputs: target.optiFgInputs,
      hasNativeDlssFg: target.hasNativeDlssFg, hasNativeFg: target.hasNativeFg, hasAnrAddonHost: target.hasAnrAddonHost,
      classicMfgBackend: target.classicMfgBackend, classicMfgIssue: target.classicMfgIssue,
      launcherProtected: target.launcherProtected, performanceMonitor: exe.performanceMonitor,
      apiOverride, reshadeProxy: reshadeProxyPreference(state, dir, exe.path),
      apiChoices: exe.apiChoices || [{ api: exe.api, label: exe.apiLabel }],
      routes: target.launcherProtected ? ['wuwa-proxy'] : setupRoutes(target),
      recommendedRoute: recommendation.route, recommendationReason: recommendation.reason
    };
  });
  const chosen = exes.find(exe => exe.path === scan.chosen?.path);
  return {
    ok: Boolean(scan.chosen),
    targetPreflightId: gamePreflight.bindTargets(dir, exes),
    reason: scan.chosen ? null : (scan.emptyReason || null),
    exe: scan.chosen ? scan.chosen.rel : null,
    exePath: scan.chosen ? scan.chosen.path : null,
    api: scan.chosen ? scan.chosen.apiLabel : null,
    apiKey: scan.chosen ? scan.chosen.api : null,
    bitness: scan.chosen ? scan.chosen.bitness : null,
    via: scan.chosen ? scan.chosen.via : null,
    emulator: scan.emulator,
    installedRoute: scan.install && scan.install.route,
    launcherProtected: chosen?.launcherProtected || false,
    ...compatibility.antiCheatDetails(dir, scan.chosen?.path, antiCheatDirectories),
    installedApi: scan.install && scan.install.api,
    installedApiLabel: scan.install?.apiLabel,
    installedExe: scan.install && scan.install.exe,
    installedReShadeProxy: scan.install?.reshadeProxy,
    previousReShadeRoute: scan.install && scan.install.previousReShadeRoute,
    optiscaler: scan.install?.optiscaler && { ...scan.install.optiscaler,
      presets:await require('./src/core/optiscaler-presets').inspect(dir,scan.install) },
    preferredOptiVersion: resolvedOptiVersionForGame(dir),
    recommendedRoute: chosen?.recommendedRoute || null,
    linux: process.platform === 'linux',
    protonRequired: process.platform === 'linux' && !gameProtonContext(dir,true),
    exes,
    files,
    currentDlss: effectivePrimaryDlss ? {
      rel: effectivePrimaryDlss.rel,
      version: effectivePrimaryDlss.version,
      bitness: effectivePrimaryDlss.bitness
    } : null,
    addon: scan.addonPresent,
    reshade: scan.reshade,
    hasBackup: scan.hasBackup || fs.existsSync(journal.pendingPath(dir)),
    foreignInstalls: require('./src/core/foreign-installs').inspectForeignInstalls(dir, {
      scan,
      hasOwnManifest: Boolean(scan.install || scan.hasBackup)
    }),
    newDlss
  };
});

let mutationBusy = false;
let mutationFinished;
let selectionWriteDir;
const libraryReads = new Map();
ipcMain.handle('set-api-override', async (_event, dir, exePath, value) => {
  if (mutationBusy) return { ok: false, code: 'errJobBusy' };
  if (!renderingApi.valid(value) || typeof dir !== 'string' || !path.isAbsolute(dir) || typeof exePath !== 'string') {
    return { ok: false, code: 'errApiChoice' };
  }
  const scan = await scanGame(dir);
  if (mutationBusy) return { ok: false, code: 'errJobBusy' };
  if (!scan.exeCandidates.some(exe => exe.path === exePath)) return { ok: false, code: 'errApiChoice' };
  const state = loadState();
  state.apiOverrides = state.apiOverrides && typeof state.apiOverrides === 'object' && !Array.isArray(state.apiOverrides)
    ? state.apiOverrides : {};
  writeGamePreference(state.apiOverrides, dir, exePath, value, 'auto');
  return saveState(state) ? { ok: true } : { ok: false, code: 'errApiSave' };
});
ipcMain.handle('set-reshade-proxy', async (_event, dir, exePath, value) => {
  if (mutationBusy) return { ok: false, code: 'errJobBusy' };
  if (!['dxgi', 'd3d11'].includes(value) || typeof dir !== 'string' || !path.isAbsolute(dir) || typeof exePath !== 'string') {
    return { ok: false, code: 'errApiChoice' };
  }
  const scan = await scanGame(dir);
  if (mutationBusy) return { ok: false, code: 'errJobBusy' };
  if (!scan.exeCandidates.some(exe => exe.path === exePath)) return { ok: false, code: 'errApiChoice' };
  const state = loadState();
  state.reshadeProxy = state.reshadeProxy && typeof state.reshadeProxy === 'object' && !Array.isArray(state.reshadeProxy)
    ? state.reshadeProxy : {};
  writeGamePreference(state.reshadeProxy, dir, exePath, value, 'dxgi');
  return saveState(state) ? { ok: true } : { ok: false, code: 'errApiSave' };
});
async function exclusiveMutation(work, selectionDir) {
  if (quitRequested || quitting) return { ok: false, code: 'errJobBusy', message: uiText('正在退出软件。', 'The application is closing.') };
  if (mutationBusy) return { ok: false, code: 'errJobBusy', message: uiText('另一项操作正在进行，请稍后重试。', 'Another operation is in progress. Try again shortly.') };
  mutationBusy = true;
  selectionWriteDir = typeof selectionDir === 'string' && path.isAbsolute(selectionDir)
    ? pathKey(selectionDir) : undefined;
  let release;
  mutationFinished = new Promise(resolve => { release = resolve; });
  try {
    // Finish snapshots and first-use catalog seeding before publishing new files.
    if (libraryReads.size) await Promise.allSettled([...libraryReads.values()]);
    return await work();
  }
  catch (err) { return { ok: false, code: err.code, message: err.message, dependencies: err.dependencies, downloads: err.downloads, ...deploymentDetails(err) }; }
  finally { mutationBusy = false; mutationFinished = undefined; selectionWriteDir = undefined; gameInspection?.invalidate(); release(); }
}

function attachOptiDownloads(err) {
  if (!err?.dependencies?.length || err.downloads?.length) return err;
  const optiList = optiscaler.releases(app.getPath('userData'));
  const downloads = err.dependencies
    .filter(dep => typeof dep === 'string' && dep.startsWith('optiscaler:'))
    .map(dep => optiList.find(r => 'optiscaler:' + r.version === dep))
    .filter(Boolean)
    .map(r => ({ name: 'OptiScaler ' + r.version, size: r.size }));
  if (downloads.length) err.downloads = downloads;
  return err;
}

ipcMain.handle('install', (event, dir, exePath, requestedRoute, requestedApi, reviewToken, optiSettings) => exclusiveMutation(async () => {
  const optiVersionRequest = requestedRoute === 'optiscaler' ? resolvedOptiVersionForGame(dir, true) : undefined;
  let routeEnginePolicyPatch = null;
  let routeEngineConfigPatch = null;
  if (requestedRoute === 'encore' || installRoutes.componentRoutes.includes(requestedRoute)) {
    const resolvedEngine = await resolveEngineApplyConfig(dir, { route: requestedRoute, exePath });
    if (!resolvedEngine.ok) return resolvedEngine;
    routeEngineConfigPatch = resolvedEngine.config;
    routeEnginePolicyPatch = resolvedEngine.policyPatch;
  }
  let result;
  try {
    result = await managedReview(event, dir, {
      kind: 'install', exePath, requestedRoute, requestedApi, optiSettings,
      ...(optiVersionRequest && { optiVersion: optiVersionRequest }),
      ...(routeEngineConfigPatch?.encorePackageId !== undefined && { encorePackageId: routeEngineConfigPatch.encorePackageId }),
      ...(routeEngineConfigPatch?.graphics?.mfgPackageId !== undefined && { mfgPackageId: routeEngineConfigPatch.graphics.mfgPackageId }),
    }, async () => {
  const scan = await scanDeployment(dir, exePath);
  const detected = exePath
    ? scan.exeCandidates.find(e => typeof exePath === 'string' && path.isAbsolute(exePath) && path.relative(e.path, exePath) === '')
    : scan.chosen;
  if (!detected) return exePath
    ? { ok:false, code:'errSelectedExeMissing', message:uiText('所选游戏程序已不在扫描列表中，请刷新后重新选择。', 'The selected executable is no longer in the scan. Refresh and select it again.') }
    : { ok:false, message:uiText('未找到游戏主程序。','No game executable found.') };
  const selection = requestedApi ?? apiPreference(loadState(), dir, detected.path);
  const target = setupTarget(dir, scan, detected, selection);
  compatibility.assertSafeTarget(dir, target.path);
  if (target.launcherProtected) return {ok:false, code:'errWutheringWaves', message:uiText(
    '鸣潮使用独立加载器，请在游戏页的画质与补帧面板预览应用。',
    'Wuthering Waves uses its standalone loader. Preview the change in the game’s Graphics and Frame Generation panel.'
  )};
  const api = target.api;
  const protectedRouteReason = requestedRoute === 'encore' ? installRoutes.encoreReason : Object.hasOwn(installRoutes.graphicsRouteReasons, requestedRoute)
    ? installRoutes.graphicsRouteReasons[requestedRoute] : null;
  if (protectedRouteReason) {
    target.antiCheatWarning = compatibility.hasAntiCheat(dir, target.path);
    const issue = protectedRouteReason(target);
    if (issue) return {ok:false, code:'errSelectedRouteUnavailable', message:issue};
  }
  const availableRoutes = setupRoutes(target);
  const routeSpecified = requestedRoute != null && requestedRoute !== '';
  if (routeSpecified && !availableRoutes.includes(requestedRoute)) {
    if (requestedRoute === 'optiscaler') {
      const code = installRoutes.optiReason(target, api) || 'optiUnsupported';
      return { ok: false, code, message: featureText(code) };
    }
    return { ok: false, code: 'errSelectedRouteUnavailable', message: uiText(
      '所选安装路线已不适用于当前游戏程序和图形 API。请刷新游戏详情，重新选择安装路线。',
      'The selected install route is unavailable for this executable and graphics API. Refresh the game details and select a route again.'
    ) };
  }
  if (!availableRoutes.length) return { ok: false, code: 'unsupportedRendererHint', message: 'This rendering API is not supported. Select the game’s DirectX 11 mode where available.' };
  const route = routeSpecified ? requestedRoute : installRoutes.recommendedRoute(scan, target);
  if (previewFs.active()) previewFs.active().installTarget = {route, exe:target.path, bitness:target.bitness};
  if (['native','feeder','renodx','optiscaler'].includes(route)) {
    const hardware = await combinedManager.detectHardwareEnvironment();
    if (previewFs.active()) previewFs.active().installTarget.gpu = hardware.gpu;
    if (hardware.gpu.nvidiaPresent === false) return {ok:false,code:'errNeuralGpuUnsupported',message:uiText(
      '此安装方式需要 NVIDIA 显卡运行 DLSS 神经渲染。已检测到的显示适配器均非 NVIDIA。',
      'This route uses NVIDIA DLSS neural rendering. All detected display adapters are from other vendors.'
    )};
  }

  // ReShade Setup is a Windows executable. On Linux, support Windows games
  // launched with Steam Play by using their existing Proton prefix; native
  // Linux games do not load the Windows DLSS/ReShade payload.
  const proton = installPlatformContext(dir, api, route);
  const optiRelease = route === 'optiscaler' ? optiscaler.releaseFor(optiVersionRequest || resolvedOptiVersionForGame(dir, true),app.getPath('userData')) : null;
  if (optiSettings!==undefined && !require('./src/shared/optiscaler-controls').valid(optiSettings,optiRelease?.version))
    return {ok:false,code:'errOptiSettings',message:uiText('OptiScaler 构建或参数已变化，请刷新后重新预览。','Refresh and preview the current OptiScaler build and settings.')};

  const send = (e) => { if (!previewFs.active()) event.sender.send('job', { ...e, dir }); };
  await guards.assertGameClosed(dir, target.path);
  if (route === 'encore' || installRoutes.componentRoutes.includes(route)) {
    const consent = await reviewInstallation(dir,target,route);
    if (consent.cancelled) return {ok:false,cancelled:true};
    return combinedManager.applyCombinedConfiguration(dir, {
      ...(routeEngineConfigPatch || {}),
      route,exePath:target.path,apiOverride:selection,
      antiCheatAcknowledged:consent.antiCheatAcknowledged,payloadDir:resolvePayloadRoot(),userDataDir:app.getPath('userData'),requirePayload:requireRuntime
    },send);
  }
  if (!optiRelease?.optionalModel) await requireRuntime({kind:'install',route,target,scan});
  const p = payload() || (optiRelease?.optionalModel ? {source:{payload:[]}} : null);
  if (!p) return {ok:false,...payloadMissing()};
  if (journal.hasPendingRecovery(dir)) return { ok: false, code: 'errBackendRecovery' };
  const old = backends.readManifest(dir);
  const sameTarget = old && old.game.api === api && pathKey(path.resolve(dir, old.game.exe)) === pathKey(target.path);
  const changed = old && (old.route !== route || !sameTarget);
  const reuseMonitorLayer = old?.route === 'hud' && sameTarget;
  if (changed && !reuseMonitorLayer && (old.game.api === 'vulkan' || api === 'vulkan')) return { ok: false, code: 'errBackendVulkanSwitch' };
  const settingsOnly = route === 'optiscaler' && optiSettings && sameTarget && old.route===route &&
    old.optiscaler?.version===optiRelease.version && old.game.apiLabel===target.apiLabel;
  const consent = await reviewInstallation(dir,target,route,settingsOnly ? undefined : optiRelease?.version);
  if (consent.cancelled) return {ok:false,cancelled:true};
  const {antiCheatAcknowledged} = consent;
  if (antiCheatAcknowledged) send({code:'antiCheatRiskAccepted',params:{}});
  // The ReShade and Feeder routes both drive the RenoDX neural consumer, which
  // upstream has measured faulting inside NVIDIA's runtime on a known driver
  // range. Say so before the work starts; it never stops the install.
  if (route === 'native' || route === 'feeder') {
    // Advice only: nothing about reading the driver may decide whether an
    // install runs.
    try {
      const rows = await guards.gpuInfo();
      if (guards.driverNeuralFault(rows)) send({ code: 'driverNeuralFault', params: { gpu: guards.driverNames(rows) } });
    } catch {}
  }

  let optiRoot = null;
  let optiVersion = null;
  if (route === 'optiscaler') {
    if (settingsOnly) {
      if (previewFs.active()) previewFs.active().settingsOnly = true;
      return backends.install({gameDir:dir,exePath:target.path,api,route,antiCheatAcknowledged,optiSettings,optiSettingsOnly:true,
        payloadDir:resolvePayloadRoot(),requirePayload:requireRuntime});
    }
    optiscaler.checkConflicts(dir, target.path, old, api, optiRelease);
    if (api === 'vulkan' && await vulkanLayer.existing(vulkanLayer.defaultRunner)) return { ok: false, code: 'errOptiVulkanLayer' };
    const blocker = runtimeBlocker(64,path.dirname(target.path),'OptiScaler',['msvcp140_atomic_wait.dll']);
    if (blocker) return blocker;
    send({ code: 'optiDownloading', params: {} });
    // A game may name an older pinned build. #238: No Man's Sky runs on
    // 0.1.1.5 and crashes on 0.2.0-patch1, and until now the only way back was
    // to keep an old copy of the whole app.
    const release = optiRelease;
    optiVersion = release.version;
    try { optiRoot = await optiscaler.ensureOptiScaler(app.getPath('userData'), release.version); }
    catch (err) { return { ok: false, code: componentCode(err, 'errOptiDownload'), message: err.message }; }
    send({ code: 'optiVerified', params: { version: release.version } });
  }

  // Check before restoring or touching the game: these DLLs are imported by
  // Feeder and its helper. Never report a working installation if absent.
  if (route === 'feeder') {
    if (!p.source.feeder || !(target.bitness === 32 ? p.source.feeder.ok32 : p.source.feeder.ok64)) {
      return { ok: false, message: 'Feeder payload is incomplete or from mixed releases. Reinstall the updated NeuralFrame package.' };
    }
    const checks = [[target.bitness, path.dirname(target.path)]];
    if (target.bitness === 32) checks.push([64, path.join(path.dirname(target.path), 'host64')]);
    for (const [bits, folder] of checks) {
      const blocker = runtimeBlocker(bits,folder,'Feeder');
      if (blocker) return blocker;
    }
    // DirectDraw goes through dgVoodoo exactly as DX8 and DX9 do - apply.js
    // refuses a ddraw install without it - and it was never downloaded for one,
    // so every DirectDraw install failed with errDgVoodooMissing (#292, #279).
    if (api === 'd3d8' || api === 'd3d9' || api === 'ddraw') {
      try {
        p.source.feeder.dgVoodooDir = await ensureDgVoodoo(app.getPath('userData'), undefined, {payloadDir:resolvePayloadRoot()});
        send({ code: 'legacyWrapperReady', params: { api, bitness: target.bitness } });
      } catch (error) {
        return { ok: false, code: componentCode(error, 'legacyDownloadHint'), message: error.message };
      }
    }
  }

  if (route === 'feeder') {
    try {
      p.source.feeder.lumeniteRoot = await ensureLumenite(app.getPath('userData'), undefined, {optional:true, payloadDir:resolvePayloadRoot()});
      send({ code: 'motionProviderReady', params: { provider: p.source.feeder.lumeniteRoot ? 'LumeniteFX Kernel 2.0' : 'vort_Motion' } });
    } catch (err) {
      if (err.code === 'errPreviewChanged') throw err;
      // VORT is bundled under MIT as an offline fallback. The install remains
      // usable even when GitHub is unavailable.
      p.source.feeder.lumeniteRoot = null;
      send({ code: 'motionProviderFallback', params: { error: err.message } });
    }
  }

  // Only user-selected companion builds are installed. Leave unrelated
  // add-ons alone; all managed copies now participate in the transaction.
  const companions = route === 'native' && target.bitness === 64 ? companionAddons(p.source.addon) : [];

  // The in-game overlay rides along with the install when it is switched on and
  // the executable is one it supports. Prepared before anything is written, so
  // an unsupported build refuses the install rather than half-finishing it.
  const gameOverlay = require('./src/game-overlay');
  let overlayWanted = false;
  // An unreadable preference means the overlay is off. A DLSS install must not
  // fail because of it.
  try { overlayWanted = require('./src/overlay-preferences').read(app.getPath('userData')).enabled === true; } catch {}

  let overlayPlan = null;
  if (overlayWanted) {
    try {
      if (gameOverlay.routes(target).includes(route)) {
        overlayPlan = gameOverlay.prepare({ library: overlayLibrary(), target, route });
      } else {
        // Never silently. A route or an API the panel cannot ride on produced
        // an install with no overlay file and no line saying why, which is
        // indistinguishable from a bug.
        // The one reason that applies, in words: "does not attach on
        // renodx/DirectX 11" read as a fault on every route (#338).
        const why = target.bitness !== 64 ? 'bits' : route === 'renodx' ? 'multipass' : route === 'optiscaler' ? 'optiscaler' : 'api';
        send({ code: 'overlayNotForRoute', params: { why, api: target.apiLabel || target.api } });
      }
    } catch (error) {
      // DLSS is the job; the overlay rides along. A missing or conflicting
      // overlay build is reported and skipped - the switch defaults to on, so
      // failing here would break every install on a machine without one.
      send({ code: 'overlaySkipped', params: { error: error.message } });
    }
  }

  try {
    // A game could have been launched while the component download ran.
    await guards.assertGameClosed(dir, target.path);
    // Preserve the previous snapshot before a repeat install changes it.
    if (!previewFs.active()) history().list([{ dir, name: gameName(dir) }], error => send({ code: 'historySaveWarning', params: { error: error.message } }));
    const manifest = await backends.install({
      gameDir: dir,
      exePath: target.path,
      api,
      apiLabel: target.apiLabel,
      bitness: target.bitness,
      route,
      antiCheatAcknowledged,
      emulator: target.emulator,
      source: p.source,
      payloadDir: resolvePayloadRoot(),
      userDataDir: app.getPath('userData'),
      optiRoot,
      optiVersion,
      optiSettings,
      requirePayload:requireRuntime,
      companions,
      reshadeSetup: p.reshadeSetup,
      setupRunner: proton ? createSetupRunner(proton) : undefined,
      vulkanLayerTarget: userProfile.vulkanDirectory(app.getPath('userData')),
      // DirectX 11 (#328) and the wrapped DirectX 8/9 titles that become
      // DirectX 11 inside dgVoodoo (#343). Not DirectX 12, which never loads
      // d3d11.dll, and not OptiScaler, which has no ReShade of its own.
      reshadeProxy: ['dxgi', 'd3d8', 'd3d9', 'ddraw'].includes(api) && target.apiLabel !== 'DirectX 12' && route !== 'optiscaler'
        ? reshadeProxyPreference(loadState(), dir, target.path) : 'dxgi',
      installReShade: true,
      addMissingDlss: true,
      addStreamline: false,
      upgradeReShade: false
    }, send);
    // Preflight can skip an unavailable overlay. Once file changes start, a
    // failure must reach the transaction that also owns the base install.
    if (overlayPlan) {
      const exeDir = path.dirname(target.path);
      // Feeder's own config template omits two upstream defaults the overlay
      // reads; fill them without touching a choice already made.
      if (route === 'feeder') {
        const cfg = path.join(exeDir, 'dlss5-feed.cfg');
        if (fs.existsSync(cfg)) {
          await journal.transaction(dir, () => writeTracked(manifest, dir, cfg,
            gameOverlay.completeFeederConfig(fs.readFileSync(cfg, 'utf8')), { kind: 'config' }));
        }
      }
      await gameOverlay.attach({
        library: overlayLibrary(), target, gameDir: dir, manifest,
        saveManifest: saveActiveManifest, plan: overlayPlan
      });
      send({ code: 'addonInstalled', params: { name: 'DLSS 5 Overlay (F8)' } });
    }
    return { ok: true, replaced: manifest.replaced.length, added: manifest.added.length };
  } catch (err) {
    return { ok: false, code: err.code, message: err.message, dependencies:err.dependencies, downloads:err.downloads, ...deploymentDetails(err) };
  }
}, reviewToken, routeEnginePolicyPatch);
  } catch (err) {
    throw attachOptiDownloads(err);
  }
  return result?.dependencies ? attachOptiDownloads(result) : result;
}));

async function restoreGameFiles(event, dir) {
  let restoredManifest = null;
  const send = (e) => {
    if (e.code === 'restoreDone') restoredManifest = e.params;
    if (!previewFs.active() && !event.sender.isDestroyed?.()) event.sender.send('job', { ...e, dir });
  };
  try {
    let old = null;
    const pending = fs.existsSync(journal.pendingPath(dir));
    const hasCheckpoint = require('./src/core/journal-recovery').hasRestoreCheckpoint(dir);
    try { old = backends.readManifest(dir); } catch (error) { if (!pending && !hasCheckpoint) throw error; }
    if (!old && !pending && !hasCheckpoint) old = recoverableManifest(dir)?.manifest;
    // Recovery belongs to the manifest/journal, not the graphics scanner.
    // A missing/updated/unrecognised executable must not strand our hooks.
    if (!old && !pending && !hasCheckpoint) return { ok: false, code: 'errNoBackup' };
    let exe = null;
    if (old) {
      try { exe = journal.safePath(dir, old.game?.exe); } catch (error) { if (!pending && !hasCheckpoint) throw error; }
    }
    await guards.assertGameClosed(dir, exe);
    if (!previewFs.active()) history().list([{ dir, name: gameName(dir) }], error => send({ code: 'historySaveWarning', params: { error: error.message } }));
    let clearedSelections = 0;
    const restoreOptions = { userDataDir:app.getPath('userData'), vulkanLayerTarget: userProfile.vulkanDirectory(app.getPath('userData')),
      finishRestore: async () => {
        clearedSelections = await components().clearSelection(dir);
        if (!previewFs.active()) {
          const state = loadState();
          if (readGamePreference(state.optiscalerVersion, dir)) {
            const map = { ...(state.optiscalerVersion || {}) };
            writeGamePreference(map, dir, null, optiscaler.RELEASE.version, optiscaler.RELEASE.version);
            state.optiscalerVersion = map;
            saveState(state);
          }
        }
      } };
    if (!await backends.restore(dir, send, manifest => { restoredManifest = manifest; }, restoreOptions)) return { ok: false, code: 'errNoBackup' };
    const result = previewFs.active() ? { ok: true, inventoryManifest: restoredManifest, clearedSelections } : { ok: true };
    if (restoredManifest?.labOverlay) {
      try {
        const dirOfExe = path.dirname(journal.safePath(dir, restoredManifest.game.exe));
        require('./src/game-overlay').cleanupMissing(overlayLibrary(), dirOfExe);
      } catch (error) {
        result.recordWarning = error.message;
      }
    }
    saveOperation(dir, restoredManifest || {}, restoredManifest ? 'restore' : 'recovery', send);
    return result;
  } catch (err) {
    return { ok: false, code: err.code, message: err.message };
  }
}
ipcMain.handle('restore', async (event, dir, reviewToken) => {
  const result = await exclusiveMutation(() =>
    reviews().run(dir, {kind:'restore'}, () => restoreGameFiles(event, dir), reviewToken), dir);
  if (!result.ok && (['errBackendRecovery','errRecoveryProcess','errBackupInvalid','errPreviewChanged','errPreviewExpired'].includes(result.code) ||
      (result.code !== 'errJobBusy' && typeof dir === 'string' && path.isAbsolute(dir) && journal.hasPendingRecovery(dir)))) {
    result.recoveryBlocked = true;
  }
  return result;
});

// ---------- Enhanced Modules (DLSS 5 Neural Rendering + RTX 40 MFG + Diagnostics) ----------
const neuralModels = require('./src/core/neural-models');
const combinedManager = require('./src/core/combined-manager');

function resolvePayloadRoot() {
  return onDemandPayload() ? runtimes().payloadDir : require('./src/core/payload-root').resolvePayloadDir(undefined, process.resourcesPath, __dirname);
}

const gamePreflight = require('./src/hardware-ipc')({
  ipcMain, screen, shell, window: () => win, inspections,
  payloadRoot: resolvePayloadRoot, userData: () => app.getPath('userData')
});

ipcMain.handle('enhanced-import-model', (_event, filePath, meta) => exclusiveMutation(async () => {
  try {
    let targetPath = filePath;
    if (!targetPath) {
      const res = await dialog.showOpenDialog(win, {
        title: meta?.expectedModelId
          ? uiText(`为 ${meta.expectedModelId} 选择 nvngx_dlssnr.dll`, `Choose nvngx_dlssnr.dll for ${meta.expectedModelId}`)
          : uiText('选择模型文件 nvngx_dlssnr.dll', 'Choose the model file nvngx_dlssnr.dll'),
        filters: [{ name: 'DLSS 5 Neural Rendering DLL', extensions: ['dll'] }],
        properties: ['openFile']
      });
      if (res.canceled || !res.filePaths.length) return { ok: false, cancelled: true };
      targetPath = res.filePaths[0];
    }
    const record = neuralModels.importNeuralModel(targetPath, app.getPath('userData'), meta || {});
    await components().importPackage({component:'dlss-nr',version:record.version,files:{'nvngx_dlssnr.dll':record.filePath},source:'手动导入'});
    const hw = await combinedManager.detectHardwareEnvironment();
    const activeProfile = combinedManager.resolveHardwareProfile(null, hw.gpu.name, null, null, hw.gpu.vramTotalMB);
    const compat = neuralModels.evaluateModelGpuCompatibility(record, hw.gpu.name, activeProfile);
    return { ok: true, model: { ...record, compatibility: compat } };
  } catch (err) {
    return { ok: false, code: err.code || 'errInvalidNeuralModel', message: err.message, details: err.details || null };
  }
}));

ipcMain.handle('enhanced-status', async (_event, dir, profileOverride, priority) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) {
    return { ok: false, message: '无效的游戏目录' };
  }
  try {
    return gamePreflight.attach(dir, (await inspectForUi(dir, profileOverride, priority)).status);
  } catch (err) {
    if (err.code === 'SELECTION_SUPERSEDED') return { ok: false, cancelled: true };
    return { ok: false, message: err.message };
  }
});

function confirmInstall(dir,facts) {
  return installConsent.confirm(dir,facts,{
    language:desktopLanguage(),text:featureText,show:options=>dialog.showMessageBox(win,options),
  });
}
function reviewInstallation(dir,target,route,optiVersion) {
  return installConsent.review({dir,target,route,optiVersion},{guards,compatibility,text:featureText,confirm:confirmInstall});
}

// Previews use the per-architecture prerequisite list. A runtime removed
// after confirmation must still block the write, without another download prompt.
function runtimeBlocker(bits,folder,feature,extra) {
  if (previewFs.active()) return;
  const files = missingVCRuntime(bits,folder,process.env.SystemRoot,extra);
  if (!files.length) return;
  const arch = bits===32 ? 'x86' : 'x64';
  const reason = featureText('runtimeRequiredHint')+' ('+arch+')';
  return {ok:false,code:'errPrerequisite',outcome:'notStarted',message:reason,checks:[
    {id:'vc-'+feature.toLowerCase()+'-'+arch+'-missing',feature,level:'block',action:'vcRuntime',files,reason}
  ]};
}
async function policyCatalog(library, dir, enginesOnly = false) {
  const view = await library.list(dir, {includeCache:false});
  view.updates = updates().status(view.packages,{enginesOnly});
  view.runtimePacks = runtimes().list(view.packages);
  return view;
}
async function resolveEngineApplyConfig(dir, config) {
  if (!config || typeof config !== 'object' || config.performanceMonitor !== undefined) {
    return { ok: true, config, policyPatch: null };
  }
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || !fs.existsSync(dir)) {
    return { ok: true, config, policyPatch: null };
  }
  const { optionValueToPolicy, resolveEngineVersion, LATEST_OPTION_VALUE, CANDIDATE_PREFIX, PACK_PREFIX } = require('./src/shared/game-version-policy');
  const existing = backends.readManifest(dir);
  const route = config.route || existing?.route;
  const isEncore = route === 'encore';
  const isMfgGraphics = ['xemfg', 'xemfg-optiscaler', 'mfg-scene-feed'].includes(route);
  const isWuwaMfg = (!route || route === 'wuwa-proxy') &&
    (route === 'wuwa-proxy' || require('./src/core/wuthering-waves').gameRoot(dir,config.exePath));
  if (config.applyEnginePolicy === true) {
    const expectedRoute = isWuwaMfg ? 'wuwa-proxy' : route;
    const target = existing?.game?.exe;
    if ((!isEncore && !isMfgGraphics && !isWuwaMfg) || existing?.route !== expectedRoute ||
        typeof target !== 'string' || !target || typeof config.exePath !== 'string' || !path.isAbsolute(config.exePath) ||
        pathKey(path.resolve(dir, target)) !== pathKey(config.exePath)) {
      return {ok:false,code:'errPreviewExpired',message:uiText('安装路线或游戏程序已改变，请刷新后重新预览。','The installed route or executable changed. Refresh and preview again.')};
    }
  }
  if (!isEncore && !isMfgGraphics && !isWuwaMfg) return { ok: true, config, policyPatch: null };

  const component = isEncore ? 'encore' : 'mfg-universal';
  const explicit = isEncore ? config.encorePackageId : isMfgGraphics ? config.graphics?.mfgPackageId : config.mfgPackageId;
  const alreadyInstalled = isEncore
    ? existing?.route === 'encore'
    : isMfgGraphics
      ? existing?.route === route
      : Boolean(existing?.mfgLoader || existing?.mfg?.backend);
  const wantsPolicy = explicit !== undefined || config.applyEnginePolicy === true || !alreadyInstalled;
  if (!wantsPolicy) return { ok: true, config, policyPatch: null };

  const library = components();
  const profile = library.profile(dir);
  const savedPolicy = profile.policies?.[component];
  // Scene input requires a deliberate provider selection for the first deployment.
  if (route === 'mfg-scene-feed' && !alreadyInstalled && explicit === undefined)
    return {ok:true,config,policyPatch:null};
  const policy = explicit !== undefined
    ? (explicit === '' ? { mode: 'recommended' } : optionValueToPolicy(component, explicit))
    : (savedPolicy || { mode: 'recommended' });
  const isSymbolic = typeof explicit === 'string' && (explicit === LATEST_OPTION_VALUE || explicit.startsWith(CANDIDATE_PREFIX) || explicit.startsWith(PACK_PREFIX));
  if (explicit === undefined && policy.mode === 'recommended' && config.applyEnginePolicy !== true) {
    return { ok: true, config, policyPatch: null };
  }
  // A direct cached 64-hex packageId or '' with no symbolic resolution still validates cleanly via existing paths.
  if (explicit !== undefined && !isSymbolic && config.applyEnginePolicy !== true) {
    const cleanPolicy = explicit === ''
      ? { mode: 'recommended' }
      : { mode: 'pinned', packageId: explicit };
    return { ok: true, config, policyPatch: { [component]: cleanPolicy } };
  }

  const catalogView = await policyCatalog(library, dir, true);
  const isSceneFeed = route === 'mfg-scene-feed';
  const xeMfg = isMfgGraphics && !isSceneFeed;
  let requireStreamline = false;
  if (isSceneFeed) {
    const hardware = await combinedManager.detectHardwareEnvironment();
    requireStreamline = hardware.gpu.nvidiaPresent !== false;
  }
  const resolved = resolveEngineVersion({
    component,
    policy,
    library: catalogView,
    xeMfg,
    sceneFeed: isSceneFeed,
    requireStreamline,
  });
  if (resolved.unavailable || !resolved.planned) {
    return { ok: false, message: uiText('所选引擎版本当前不可用，请刷新组件库后重试。', 'Selected engine version is unavailable. Refresh the component library and try again.') };
  }
  if (resolved.needsDownload) {
    return {
      ok: false,
      code: 'errRuntimeComponents',
      message: uiText('需要先准备所选引擎组件缓存（不会修改游戏）。', 'Prepare required engine cache before preview (game files will not be modified).'),
      dependencies: [resolved.needsDownload.dependency],
      downloads: [{ name: resolved.needsDownload.name, size: resolved.needsDownload.size }],
    };
  }
  const targetPackageId = resolved.mode === 'recommended' ? '' : resolved.planned.packageId;
  const { applyEnginePolicy: _stripPolicyFlag, ...restConfig } = config;
  const nextConfig = isEncore
    ? { ...restConfig, encorePackageId: targetPackageId }
    : isMfgGraphics
      ? { ...restConfig, graphics: { ...(restConfig.graphics || {}), mfgPackageId: targetPackageId } }
      : { ...restConfig, mfgPackageId: targetPackageId };
  const persistedPolicy = resolved.mode === 'latest'
    ? { mode: 'latest' }
    : resolved.mode === 'recommended'
      ? { mode: 'recommended' }
      : { mode: 'pinned', packageId: resolved.planned.packageId, version: resolved.planned.version };
  return { ok: true, config: nextConfig, policyPatch: { [component]: persistedPolicy } };
}

ipcMain.handle('enhanced-apply', (event, dir, config, reviewToken) => exclusiveMutation(async () => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return { ok: false, message: '无效的游戏目录' };
  const prepared = await resolveEngineApplyConfig(dir, config);
  if (!prepared.ok) return prepared;
  const result = await managedReview(event, dir, { kind: 'enhanced', config: prepared.config }, async (resolvedConfig) => {
    const state = loadState();
    const send = (e) => { if (!previewFs.active()) event.sender.send('job', { ...e, dir }); };
    return combinedManager.applyCombinedConfiguration(dir, {
      ...resolvedConfig,
      scanDeployment,
      preferencesForExe: exe => ({apiOverride: apiPreference(state, dir, exe), reshadeProxy: reshadeProxyPreference(state, dir, exe)}),
      platformSetup: process.platform === 'linux' ? (api, route) => createSetupRunner(installPlatformContext(dir, api, route)) : undefined,
      antiCheatAcknowledged:resolvedConfig?.performanceMonitor !== undefined || resolvedConfig?.route === 'hud' || resolvedConfig?.route === 'encore' || installRoutes.componentRoutes.includes(resolvedConfig?.route),
      payloadDir: resolvePayloadRoot(),
      userDataDir: app.getPath('userData'),
      requirePayload: requireRuntime
    }, send);
  }, reviewToken, prepared.policyPatch);
  return result;
}, reviewToken && config?.replaceComponentModel === true ? dir : undefined));

ipcMain.handle('component-inventory', async (_event, dir) => {
  if (mutationBusy) return { ok: false, message: '安装操作进行中，请完成后再刷新组件清单。' };
  try { return await inspectInventory(dir); }
  catch (error) { return { ok: false, message: error.message, code: error.code }; }
});
async function readLibraryComponents(dir, view) {
  try {
    const result = await components().list(dir, {includeCache: !view});
    result.updates = updates().status(result.packages, {enginesOnly: view === 'engines'});
    result.runtimePacks = runtimes().list(result.packages);
    if (dir) {
      const { normalizePolicies } = require('./src/shared/game-version-policy');
      const prefOpti = readGamePreference(loadState().optiscalerVersion, dir);
      if (result.profile) {
        result.profile = {
          ...result.profile,
          policies: normalizePolicies(result.profile.policies, result.profile.selected, prefOpti, optiscaler.RELEASE.version),
        };
      }
      result.optiscalerBuilds = listOptiPolicyBuilds(app.getPath('userData'));
      result.defaultOptiVersion = optiscaler.RELEASE.version;
      result.inventory = await inspectInventory(dir);
      result.rollback = backends.readManifest(dir)?.componentHistory?.at(-1) || null;
    }
    return result;
  } catch (error) {
    return { ok: false, code: error.code, message: error.message };
  }
}
ipcMain.handle('library-components', async (_event, dir, view) => {
  if ((dir != null && typeof dir !== 'string') ||
      (view !== undefined && (dir || !['catalog', 'engines'].includes(view)))) {
    return {ok:false, code:'errComponentLibrary', message:'组件读取方式无效'};
  }
  // A seeded global catalog and update index are atomically published snapshots.
  // They remain readable during a long download or game install.
  if (dir || !components().initialized) {
    while (mutationFinished) await mutationFinished;
  }
  const key = JSON.stringify([dir || '', view]);
  if (!libraryReads.has(key)) {
    libraryReads.set(key, readLibraryComponents(dir, view).finally(() => libraryReads.delete(key)));
  }
  return libraryReads.get(key);
});
ipcMain.handle('library-selection', async (_event, dir, includePresetRollback) => {
  try {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw Error('无效的游戏目录');
    const target = pathKey(dir);
    while (selectionWriteDir === target) await mutationFinished;
    const key = JSON.stringify(['selection',target,includePresetRollback===true]);
    if (!libraryReads.has(key)) {
      const read = components().profileForView(dir).then(({selected,policies})=>{
        const revision = includePresetRollback === true && backends.readManifest(dir)?.componentHistory?.at(-1);
        const presetRollback = revision?.preset?.name && revision.files?.length
          ? {id:revision.id, name:revision.preset.name, files:revision.files.length} : undefined;
        return {ok:true,selected,...(policies && {policies}),...(presetRollback && {presetRollback})};
      });
      libraryReads.set(key,read.finally(()=>libraryReads.delete(key)));
    }
    return await libraryReads.get(key);
  } catch (error) { return {ok:false, message:error.message, code:error.code}; }
});
ipcMain.handle('library-select', (_event, dir, selection) => exclusiveMutation(() => {
  checkMovedDirectory(dir);
  return components().select(dir,selection);
},dir));
ipcMain.handle('library-save-policies', (_event, dir, patch) => exclusiveMutation(async () => {
  checkMovedDirectory(dir);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('无效的组件版本策略');
  const library = components();
  await library.init();
  const userData = app.getPath('userData');
  const { validatePolicyEntry, resolveEngineVersion, resolveReplaceableVersion,
    ENGINE_COMPONENTS, OPTISCALER_COMPONENT } = require('./src/shared/game-version-policy');
  const definitions = require('./src/core/component-definitions').DEFINITIONS;
  const cleanPatch = {};
  let catalog, inventory, hardware;
  for (const [component, entry] of Object.entries(patch)) {
    if (!Object.hasOwn(definitions, component) && component !== OPTISCALER_COMPONENT) throw Error('无效的组件版本策略');
    const policy = validatePolicyEntry(component, entry) || {mode:'recommended'};
    cleanPatch[component] = policy;
    if (policy.mode === 'recommended') continue;
    if (component === OPTISCALER_COMPONENT) {
      const { resolveOptiScalerVersion } = require('./src/shared/game-version-policy');
      const version = resolveOptiScalerVersion({policy, builds:listOptiPolicyBuilds(userData), defaultVersion:optiscaler.RELEASE.version});
      if (version.unavailable)
        throw Error(uiText('所选 OptiScaler 版本未通过核验，无法保存。', 'Selected OptiScaler build is not verified.'));
      continue;
    }
    catalog ||= await policyCatalog(library, dir);
    const engine = ENGINE_COMPONENTS.includes(component);
    if (!engine) {
      inventory ||= await inspectInventory(dir);
      if (!inventory?.ok) throw Error(inventory?.message || '组件清单读取失败');
      if (component === 'dlss-nr') hardware = await combinedManager.detectHardwareEnvironment();
    }
    const resolved = engine ? resolveEngineVersion({component, policy, library:catalog}) :
      resolveReplaceableVersion({component, policy, library:catalog, rows:inventory.rows,
        gpuSm:hardware?.gpu?.architecture?.sm, nvidiaPresent:hardware?.gpu?.nvidiaPresent});
    if (!resolved.planned || resolved.unavailable) throw Error('所选组件版本当前不可用，请重新选择。');
    if (policy.mode === 'pinned') {
      const target = resolved.planned;
      cleanPatch[component] = target.packageId ? {mode:'pinned', packageId:target.packageId, version:target.version}
        : {...policy, version:target.version};
    }
  }
  return library.savePolicies(dir, cleanPatch);
}, dir));
ipcMain.handle('library-check-runtime', (_event, id) => exclusiveMutation(async () => {
  await runtimes().require([id]);
  return { ok: true };
}));
ipcMain.handle('library-github-token', (event,value) => {
  if (!win || event.sender!==win.webContents || event.senderFrame!==win.webContents.mainFrame)
    return {ok:false,code:'storage'};
  return updates().configureAccess(value);
});
ipcMain.handle('library-check', async (_event, manual) => {
  // Update metadata is published atomically. Checking it doesn't change games or the package catalog.
  try { return await updates().check({published:manual === true}); }
  catch (error) { return { ok: false, code: error.code, message: error.message }; }
});
function downloadSourceOptions(value) {
  return typeof value === 'string' ? {mirror:value,priority:'mirror'} : {mirror:typeof value?.mirror === 'string' ? value.mirror : '',priority:value?.priority === 'official' ? 'official' : 'mirror'};
}
// A confirmation belongs to one download phase of one file in this request.
// Invalidate it here before publishing a file/stage change to the renderer.
function sendTransferProgress(transfer, channel, fileId, progress) {
  const receivedAllBytes = progress.total > 0 && progress.loaded >= progress.total;
  if (progress.stage !== 'download' || !fileId || receivedAllBytes || transfer.cancelled) {
    transfer.download = null;
  } else if (transfer.download?.fileId !== fileId) {
    transfer.download = {fileId, token:crypto.randomUUID()};
  }
  if (!transfer.sender.isDestroyed()) {
    transfer.sender.send(channel, transfer.download ? {...progress, discardToken:transfer.download.token} : progress);
  }
}
function staleDiscard(transfer, sender, options) {
  return options?.discard === true && (!transfer || !options.discardToken || transfer.sender !== sender ||
    transfer.download?.token !== options.discardToken);
}
let libraryTransfer;
ipcMain.handle('library-download', (event, id, source) => {
  const transfer = {sender:event.sender, cancelled:false};
  // Reserve cancellation before the mutation waits for pending catalog reads.
  // A rejected competing request must neither replace nor clear this owner.
  if (!mutationBusy) libraryTransfer = transfer;
  return exclusiveMutation(async () => {
    if (transfer.cancelled) return {ok:false, cancelled:true};
    const updater = updates();
    try {
      await components().init();
      // First-use seeding can also outlive a cancellation from the row button.
      if (transfer.cancelled) return {ok:false, cancelled:true};
      updater.onProgress = p => sendTransferProgress(transfer, 'library-progress', id, p);
      transfer.updater = updater;
      return await updater.download(id, downloadSourceOptions(source));
    }
    finally { transfer.download = null; updater.onProgress = () => {}; }
  }).finally(() => { if (libraryTransfer === transfer) libraryTransfer = null; });
});
ipcMain.handle('library-cancel', (event, options) => {
  if (staleDiscard(libraryTransfer, event.sender, options)) return {ok:false, code:'transferChanged'};
  if (!libraryTransfer) return updates().cancel(); // Cancel a version check.
  if (libraryTransfer.sender !== event.sender) return {ok:false, code:'transferChanged'};
  libraryTransfer.cancelled = true;
  libraryTransfer.download = null;
  return libraryTransfer.updater?.cancel({discard:options?.discard === true}) || {ok:true};
});
function recordComponentChange(dir, result, action) {
  if (!result.ok || !result.historyManifest) return;
  saveOperation(dir, result.historyManifest, action, ({ params }) => {
    const warning = uiText('未能写入操作历史', 'Could not save operation history') + ' · ' + params.error;
    result.recordWarning = [result.recordWarning, warning].filter(Boolean).join('\n');
  });
  delete result.historyManifest;
}
ipcMain.handle('library-apply', (_event, dir, token, draft, mode, presetName) => exclusiveMutation(async () => {
  const library = components();
  const profile = library.profile(dir);
  const previous = profile.selected;
  const savedPolicies = profile.policies || {};
  const {
    optionValueToPolicy, resolveReplaceableVersion,
    LATEST_OPTION_VALUE, CANDIDATE_PREFIX, PACK_PREFIX,
    ENGINE_COMPONENTS, OPTISCALER_COMPONENT,
  } = require('./src/shared/game-version-policy');
  const isSpecialComponent = key => ENGINE_COMPONENTS.includes(key) || key === OPTISCALER_COMPONENT;
  let effectiveDraft = draft;
  let resolvedPolicies = null;

  if (mode === 'patch' && (!draft || typeof draft !== 'object' || Array.isArray(draft) ||
      Object.values(draft).some(value => typeof value !== 'string') ||
      Object.keys(draft).some(isSpecialComponent))) throw Error('无效的版本选择');
  const symbolic = value => typeof value === 'string' &&
    (value === LATEST_OPTION_VALUE || value.startsWith(CANDIDATE_PREFIX) || value.startsWith(PACK_PREFIX));
  const candidateComponents = new Set();
  if (mode === 'patch') {
    // Only a component explicitly addressed by a preset may be changed by it.
    if (presetName === undefined) {
      for (const [component, entry] of Object.entries(savedPolicies)) {
        if (isSpecialComponent(component) || Object.hasOwn(draft, component)) continue;
        if (entry.mode !== 'pinned' || entry.packageId !== previous[component] || entry.candidateId || entry.packId)
          candidateComponents.add(component);
      }
    }
    for (const [component, value] of Object.entries(draft)) {
      if (symbolic(value)) candidateComponents.add(component);
      else if (savedPolicies[component]) {
        // A manual choice supersedes a saved "latest" policy, even when the
        // selected bytes happen to be identical to the previous deployment.
        (resolvedPolicies ||= {})[component] = value ? {mode:'pinned',packageId:value} : {mode:'recommended'};
      }
    }
  }
  if (candidateComponents.size) {
    const catalogView = await policyCatalog(library, dir);
    const inventory = await inspectInventory(dir);
    if (!inventory?.ok) throw Error(inventory?.message || '组件清单读取失败');
    if (inventory.lock) throw Error('当前组合已锁定，请先解除锁定。');
    let gpuSm = null, nvidiaPresent = null;
    if (candidateComponents.has('dlss-nr')) {
      try {
        const hardware = await combinedManager.detectHardwareEnvironment();
        gpuSm = hardware?.gpu?.architecture?.sm || null;
        nvidiaPresent = hardware?.gpu?.nvidiaPresent ?? null;
      } catch { /* Hardware check falls back to strict package validation in apply(). */ }
    }

    const missingDependencies = [];
    const missingDownloads = [];
    const seenDeps = new Set();
    const nextDraft = {...draft};
    const nextPolicies = resolvedPolicies || {};
    const defs = require('./src/core/component-definitions').DEFINITIONS;

    for (const component of candidateComponents) {
      const policy = Object.hasOwn(draft, component)
        ? optionValueToPolicy(component, draft[component]) : savedPolicies[component];
      const resolved = resolveReplaceableVersion({
        component,
        policy,
        library: catalogView,
        rows: inventory.rows,
        gpuSm,
        nvidiaPresent,
      });
      if (resolved.unavailable) {
        throw Error(`所选组件版本当前不可用：${defs[component]?.name || component}`);
      }
      if (resolved.needsDownload) {
        if (!seenDeps.has(resolved.needsDownload.dependency)) {
          seenDeps.add(resolved.needsDownload.dependency);
          missingDependencies.push(resolved.needsDownload.dependency);
          missingDownloads.push({ name: resolved.needsDownload.name, size: resolved.needsDownload.size });
        }
        continue;
      }
      if (resolved.mode === 'recommended') {
        nextDraft[component] = '';
        nextPolicies[component] = { mode: 'recommended' };
      } else if (resolved.planned?.packageId) {
        nextDraft[component] = resolved.planned.packageId;
        nextPolicies[component] = resolved.mode === 'latest'
          ? { mode: 'latest' }
          : { mode: 'pinned', packageId: resolved.planned.packageId, version: resolved.planned.version };
      }
    }
    if (missingDependencies.length) {
      return {
        ok: false,
        code: 'errRuntimeComponents',
        message: uiText('需要先准备所选组件缓存（不会修改游戏）。', 'Prepare required component cache before preview (game files will not be modified).'),
        dependencies: missingDependencies,
        downloads: missingDownloads,
      };
    }
    effectiveDraft = nextDraft;
    resolvedPolicies = nextPolicies;
  }

  let selection = effectiveDraft === undefined ? previous : effectiveDraft;
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) throw Error('无效的版本选择');
  if (mode === 'patch') {
    if (!effectiveDraft || Object.values(effectiveDraft).some(value => typeof value !== 'string')) throw Error('无效的版本选择');
    // An empty string clears only this component. Bind the merged profile and
    // its baseline to the preview token so concurrent edits require a new preview.
    selection = Object.fromEntries(Object.entries({ ...previous, ...effectiveDraft }).filter(([, id]) => id !== ''));
  } else if (mode !== undefined) throw Error('无效的版本选择');
  let installSelection = selection;
  let preset;
  if (presetName !== undefined) {
    if (mode !== 'patch' || typeof presetName !== 'string' || !presetName.trim() || presetName.length > 80) throw Error('无效的预设名称');
    const choices = Object.fromEntries(Object.entries(effectiveDraft).filter(([key, id]) => (previous[key] || '') !== id));
    // A preset must never redeploy an unrelated saved selection that drifted on disk.
    installSelection = Object.fromEntries(Object.entries(choices).filter(([, id]) => id));
    preset = {name:presetName, choices};
  }
  const hasSelection = Object.keys(installSelection).length > 0;
  if (!Object.keys(selection).length && !Object.keys(previous).length && !resolvedPolicies) throw Error('请先选择组件版本');
  const request = { kind: 'component-update', selection, previous, previousPolicies:savedPolicies, ...(preset && {preset}), ...(resolvedPolicies && {policies:resolvedPolicies}) };
  const profileChoices = effectiveDraft === undefined ? {} : Object.fromEntries(
    Object.keys({...previous,...selection}).filter(key => previous[key] !== selection[key]).map(key => [key,selection[key] || '']));
  const install = () => hasSelection
    ? library.apply(dir, installSelection, { strict: true, previousSelection: effectiveDraft === undefined ? undefined : previous, profileChoices, ...(preset && {preset}) })
    : Promise.resolve({ ok: true, changed: 0 });
  const work = effectiveDraft === undefined ? install : () => journal.group(dir, async () => {
    const result = await install();
    if (result.ok && !previewFs.active()) {
      if (preset) await library.savePresetChoices(dir,preset.choices,previous,resolvedPolicies);
      else await library.select(dir,selection,{changes:profileChoices,expected:previous,policies:resolvedPolicies});
    }
    return result;
  });
  const result = await reviews().run(dir, request, work, token);
  if (result.ok && !result.preview && effectiveDraft !== undefined) {
    try { await library.markUsed(installSelection); }
    catch {
      result.recordWarning = [result.recordWarning, uiText('未能保存组件使用时间。','Could not record component usage time.')].filter(Boolean).join('\n');
    }
  }
  recordComponentChange(dir, result, 'component-update');
  return result;
}, token && draft !== undefined ? dir : undefined));
ipcMain.handle('library-rollback', (_event,dir,id,token) => exclusiveMutation(async()=>{
  const library = components();
  const {selected,policies} = library.profile(dir);
  const result=await reviews().run(dir,{kind:'component-rollback',id,selected,policies},()=>library.rollback(dir,id),token);
  recordComponentChange(dir, result, 'component-rollback');
  return result;
}, token ? dir : undefined));
function componentRemovalContext() {
  const gameDirs = [...trackedDeploymentLocations([]).values()].filter(row => row.deployed).map(row => row.dir);
  const policyOpti = components().referencedOptiScalerVersions();
  return {gameDirs, optiVersions:[...new Set([...Object.values(loadState().optiscalerVersion || {}), ...policyOpti])]};
}
function manageLibraryVersions(ids) {
  return require('./src/core/component-version-removal').manageVersions(components(), runtimes(), componentRemovalContext(), ids);
}
async function componentCacheOperation(options, clean) {
  const library = components(), context = componentRemovalContext();
  const reasons = await require('./src/core/component-version-removal').cacheProtections(library, runtimes(), context);
  if (!clean) return {ok:true, cache:library.cacheInfo(context.gameDirs, undefined, reasons)};
  return library.cleanCache({
    component: typeof options?.component === 'string' ? options.component : '',
    olderThanDays: Number(options?.olderThanDays) || 0,
    extraGameDirectories:context.gameDirs, protectedReasons:reasons,
  });
}
ipcMain.handle('library-cache-info', () => exclusiveMutation(() => componentCacheOperation(null,false)));
ipcMain.handle('library-clean-cache', (_event, options) => exclusiveMutation(() => componentCacheOperation(options,true)));
ipcMain.handle('library-removal-versions', () => exclusiveMutation(() => manageLibraryVersions()));
ipcMain.handle('library-remove-versions', (_event, ids) => exclusiveMutation(() => manageLibraryVersions(ids ?? null)));
const { DeploymentReset, deploymentLocations, deploymentCandidates } = require('./src/core/reset-deployments');
function trackedDeploymentLocations(folders) {
  const records = history().read(error => { throw error; }).rows;
  return deploymentLocations(app.getPath('userData'), folders, [...records, ...history().pending.values()]);
}
function currentGameFolders() {
  const state = loadState();
  return knownFolders(state, [...lastGames, ...(state.hidden || []).map(dir => ({dir}))]);
}
function findResetDeployments() {
  return deploymentCandidates(trackedDeploymentLocations(currentGameFolders()), overlayLibrary().installedRecords());
}
async function rememberGameBackups() {
  // Legacy installations may have only a game-local manifest and a manual library entry.
  const store = reviews();
  for (const {dir} of currentGameFolders()) {
    if (!gameMenu.hasBackup(dir)) continue;
    const record = store.read(dir);
    if (record.backupObservedAt && (!record.lastApplied || record.backupObservedAt > record.lastApplied.at)) continue;
    await store.save(dir, {...record, backupObservedAt:new Date().toISOString()});
  }
}

let deploymentReset;
let managedGameUpdates;
ipcMain.handle('reshade-early-load', (_event, dir, token) => exclusiveMutation(() =>
  reviews().run(dir, { kind: 'reshade-early-load' }, () => require('./src/core/foreign-installs').applyReShadeEarlyLoad(dir), token)));
ipcMain.handle('preview-managed-updates', () => exclusiveMutation(async () => {
  const { ManagedGameUpdates } = require('./src/core/managed-updates');
  managedGameUpdates = new ManagedGameUpdates({
    discoverGames: () => {
      const state = loadState();
      return knownFolders(state, [...(state.hidden || []).map(dir => ({dir})), ...lastGames])
        .map(game => ({...game, name:game.name || path.basename(game.dir) || game.dir}));
    },
    getLibrary: () => components(),
    getReviews: () => reviews(),
    withdrawnPackages: () => updates().withdrawnPackageIds(),
    onApplied: (dir, result) => recordComponentChange(dir, result, 'component-update')
  });
  return managedGameUpdates.preview();
}));
ipcMain.handle('apply-managed-updates', (event, token, selectedDirs) => exclusiveMutation(async () => {
  if (!managedGameUpdates) return { ok: false, message: uiText('批量升级预览已过期，请重新检查。', 'Managed update preview expired. Please check again.') };
  return managedGameUpdates.apply(token, selectedDirs, progress => {
    if (!event.sender.isDestroyed?.()) event.sender.send('managed-updates-progress', progress);
  });
}));
ipcMain.handle('preview-reset-deployments', event => exclusiveMutation(async () => {
  const restore = target => async () => {
    const overlays = overlayLibrary();
    for (const record of target.overlays) {
      // An offline game must retain its overlay receipt for retry.
      if (!fs.existsSync(record.directory)) throw Error('找不到游戏目录或还原备份');
      if (fs.realpathSync(record.directory) !== record.directory) throw Error('游戏目录已变化，请重新检查。');
      if (fs.existsSync(record.file) && require('./src/overlays').readNative(record.file).sha256 !== record.sha256)
        throw Error('叠加层文件已被修改：' + record.file);
      if (!target.gameFiles) reviews().assertUnlockedWithin(record.directory);
    }
    if (!target.gameFiles) await guards.assertGameClosed(target.dir);
    const result = target.gameFiles ? await restoreGameFiles(event, target.dir) : {ok:true};
    if (result.ok && target.overlays.length) {
      const remaining = new Set(overlays.installedRecords().map(row => row.id));
      for (const record of target.overlays) if (remaining.has(record.id)) overlays.uninstall(record.id);
    }
    return result;
  };
  deploymentReset = new DeploymentReset(findResetDeployments,
    target => reviews().plan(target.dir, {kind:'restore'}, restore(target)),
    (target, signature) => reviews().confirmReviewed(target.dir, {kind:'restore'}, restore(target), signature));
  return deploymentReset.preview();
}));
ipcMain.handle('reset-with-cache', (event, token) => exclusiveMutation(async () => {
  let games = [];
  if (token !== undefined) {
    if (!deploymentReset) return {ok:false, message:'还原预览已失效，请重新检查。'};
    const restored = await deploymentReset.apply(token, progress => {
      if (!event.sender.isDestroyed?.()) event.sender.send('reset-progress', progress);
    });
    if (!restored.ok) return restored;
    games = restored.games;
  } else {
    await rememberGameBackups();
  }
  // The cleaner needs the current game index to protect installed and rollback versions.
  let result;
  try { result = await componentCacheOperation(null,true); }
  catch (error) { return {ok:false, games, message:error.message}; }
  if (!result.ok) return {...result, games};
  if (result.warning) return {ok:false, games, message:uiText(
    '部分组件缓存未能清理，已保留当前设置。请稍后重试。',
    'Some component cache files could not be removed. Settings were kept. Please try again.'
  )};
  try {
    resetApplicationSettings();
  } catch (error) {
    return {ok:false, games, message:uiText('缓存已清理，恢复设置失败。', 'Cache cleared, but settings could not be reset.') + ' ' + error.message};
  }
  return {ok:true, games, removedPackages:result.removedPackages, removedBytes:result.removedBytes};
}));
ipcMain.handle('library-import', (_event, component) => exclusiveMutation(async () => {
  const { DEFINITIONS } = require('./src/core/component-definitions');
  const definition = Object.hasOwn(DEFINITIONS, component) && DEFINITIONS[component];
  if (!definition || definition.pinned || definition.internal) throw Error('这个内部组件由程序维护');
  if (!definition.files.length && component !== 'optiscaler') throw Error('该组件需要通过配套包或组件发布记录入库');
  const chosen = await dialog.showOpenDialog({
    title: '导入组件文件或完整 ZIP 包', properties: ['openFile'],
    filters: [{ name: '组件文件', extensions: ['zip', 'dll', 'addon64', 'addon32'] }],
  });
  if (chosen.canceled) return { ok: false, cancelled: true };
  const file = chosen.filePaths[0];
  const library = components();
  await library.init();
  const spec = { component, source: '手动导入', trustedAdapter: false };
  if (!/\.zip$/i.test(file)) {
    if (definition.files.length !== 1) throw Error('该组件需要完整 ZIP 配套包');
    return { ok: true, package: await library.importPackage({ ...spec, files: { [definition.files[0]]: file } }) };
  }
  const { unpack, mapFiles } = require('./src/core/component-archive');
  const staging = require('./src/core/component-library').safe(library.root, 'imports/' + crypto.randomUUID());
  await fs.promises.mkdir(staging, { recursive: true });
  try {
    await unpack(file, staging);
    const files = await mapFiles(staging, component);
    return { ok: true, package: await library.importPackage({ ...spec, files }) };
  } finally {
    await fs.promises.rm(staging, { recursive: true, force: true });
  }
}));
let runtimeDetector;
ipcMain.handle('component-runtime', async (_event, dir) => {
  try {
    runtimeDetector ||= new (require('./src/core/runtime-status').RuntimeStatus)();
    const result = await runtimeDetector.inspect(dir);
    if (result.processState !== 'running') return result;
    // Share the same receipt with the lightweight graphics read. Do not
    // rescan the entire inventory or return the stored deployment request.
    try {
      const lastApplied = reviews().lastApplication(dir);
      return lastApplied ? {...result, lastApplied} : result;
    } catch (cause) {
      // Keep the raw process values, but never advertise verified output
      // when we could not establish the last configuration boundary.
      return {...result,lastApplied:{at:''},warnings:[...(result.warnings || []),cause.message]};
    }
  } catch (error) { return { ok: false, message: error.message }; }
});
ipcMain.handle('component-lock', (_event, dir, enabled) => exclusiveMutation(async () => {
  if (typeof enabled !== 'boolean') throw new Error('无效的锁定状态');
  return reviews().setLock(dir, enabled);
}));
let preparation;
ipcMain.handle('component-cancel-prepare', (event, options) => {
  if (staleDiscard(preparation, event.sender, options)) return {ok:false, code:'transferChanged'};
  if (preparation?.sender !== event.sender) return {ok:false, code:'transferChanged'};
  preparation.cancelled = true;
  preparation.discardOnAbort ||= options?.discard === true;
  preparation.download = null;
  preparation.controller.abort();
  preparation.cache?.cancel({discard:options?.discard === true});
  return {ok:true};
});
ipcMain.handle('component-prepare', (event, dependencies, source) => {
  const request = {sender:event.sender, controller:new AbortController()};
  if (!mutationBusy) preparation = request;
  return exclusiveMutation(() => prepareComponents(request, dependencies, source))
    .finally(() => { if (preparation === request) preparation = null; });
});
async function prepareComponents(request, dependencies, source) {
  const {controller:{signal}} = request;
  if (signal.aborted) return {ok:false, cancelled:true};
  if (!Array.isArray(dependencies) || dependencies.length > 24) throw new Error('无效的缓存准备请求');
  const cache = runtimes();
  const send = (p, fileId = p.id) => sendTransferProgress(request, 'component-progress', fileId, p);
  cache.onProgress = send;
  try {
    const selected = [...new Set(dependencies)];
    const runtimeIds = selected.filter(d => typeof d === 'string' && d.startsWith('runtime:')).map(d => d.slice(8));
    if (runtimeIds.length) {
      send({stage:'prepare', name:cache.pack(runtimeIds[0]).name});
      request.cache = cache;
      try {
        const result = await cache.prepare(runtimeIds, downloadSourceOptions(source));
        if (!result.ok) return result;
      } finally {
        // Earlier packs may have been published before a later one failed or was paused.
        if (unifiedComponents) unifiedComponents.initialized = false;
        request.download = null;
        request.cache = null;
      }
    }
    const dir = app.getPath('userData');
    for (const dependency of selected) {
      signal.throwIfAborted();
      if (typeof dependency === 'string' && dependency.startsWith('runtime:')) continue;
      const model = require('./src/core/neural-models').MODEL_DATABASE.find(entry => entry.downloadId && dependency === 'model:' + entry.downloadId);
      if (model) {
        // Component checks and game preparation have independent progress and cancellation owners.
        const updater = createComponentUpdates(progress => send({...progress,name:model.name}, dependency));
        request.cache = updater;
        const result = await updater.download(model.downloadId, downloadSourceOptions(source));
        request.download = null;
        request.cache = null;
        if (!result.ok) return result;
        continue;
      }
      if (typeof dependency === 'string' && dependency.startsWith('library:')) {
        const candidateId = dependency.slice(8);
        const {downloadableOption} = require('./src/shared/game-version-policy');
        const view = await components().list(undefined,{includeCache:false});
        signal.throwIfAborted();
        const candidate = updates().status(view.packages).candidates.find(c => c.id === candidateId);
        if (!downloadableOption(candidate)) throw new Error('所选组件版本当前不可用，请重新选择。');
        const defs = require('./src/core/component-definitions').DEFINITIONS;
        const label = [defs[candidate.component]?.name || candidate.component, candidate.version || candidate.tag].filter(Boolean).join(' ');
        const updater = createComponentUpdates(progress => send({ ...progress, name: label }, dependency));
        request.cache = updater;
        const result = await updater.download(candidateId, downloadSourceOptions(source));
        request.download = null;
        request.cache = null;
        if (!result.ok) return result;
        continue;
      }
      send({stage:'prepare', name:dependency});
      const options = {...downloadSourceOptions(source), payloadDir:resolvePayloadRoot(), onProgress:send, purgeOnAbort:() => request.discardOnAbort === true,
        fetcher:(...args) => require('electron').net.fetch(...args)};
      if (dependency === 'dgvoodoo') await ensureDgVoodoo(dir, signal, options);
      else if (dependency === 'lumenite') await ensureLumenite(dir, signal, options);
      else if (typeof dependency === 'string' && optiscaler.releases(dir).some(r => dependency === 'optiscaler:' + r.version))
        await optiscaler.ensureOptiScaler(dir, dependency.slice(11), signal, options);
      else throw new Error('未知的缓存组件');
    }
    signal.throwIfAborted();
    return {ok:true};
  } catch (error) {
    if (signal.aborted) return {ok:false, cancelled:true};
    throw error;
  } finally { cache.onProgress = () => {}; request.download = null; request.cache = null; }
}

