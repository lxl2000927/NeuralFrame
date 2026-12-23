'use strict';
// Works out everything the swap needs to know about a game folder:
// which executable is the game, which rendering API it uses, where the
// existing DLSS/Streamline files live, and whether ReShade is already there.
const fs = require('./preview-fs').fs;
const os = require('os');
const path = require('path');
const pe = require('./pe');
const emulators = require('./emulators');
const crypto = require('crypto');
const feederRelease = require('./feeder-release');
const { safePath } = require('./file-journal');
const installRoutes = require('../shared/install-routes');
const {isReporter, isSteamMiles} = require('./steam-identity');

const SKIP_DIRS = new Set([
  '_dlss5_backup', 'reshade-shaders', 'host64', 'node_modules', '.git',
  // Private component folders can also ship helper EXEs and render libraries.
  'dlssg_sm86', 'optiscaler', 'rtx-encore-runtimes', 'rtxmfg-xess', 'rtxmfg-streamline', 'mfg-unlocker',
  '.rtx-fg-nr', '.rtx-fg-runtimes', '.rtx-fg-v3', 'apex neural rendering fg',
  // Asset trees contain tens of thousands of files but never the runtime DLL
  // or executable we need. Skipping them lets packaged Unreal games be scanned
  // deeper without making every library refresh slower.
  'paks', 'movies', 'screenshots', 'saved', 'logs', 'artbookost',
  'mods', 'bepinex', 'melonloader', 'downloads', 'overwrite', 'profiles',
  '_redist', 'prerequisites', 'directx', 'redist', 'redistributable',
  'redistributables', '_commonredist', 'dotnet',
  // Shipped installers and vendor helpers keep their own executables around.
  'installer_resources', 'installer', 'installers', 'support', 'vcredist',
  '_support', 'directx_redist', 'eaanticheat', 'easyanticheat', 'battleye',
  // Never touch copies the user (or another tool) parked as a backup.
  'backup', 'backups', '_backup', 'bak', 'old', 'original', 'originals'
]);
const MAX_SCAN_DEPTH = 12;
const bundledUtilities = new Set([
  'unrealcefsubprocess.exe','qtwebengineprocess.exe','msedgewebview2.exe','elevated_tracing_service.exe','notification_helper.exe',
  'krwebview.exe','krwebclient.exe','krwebrender.exe','krinstallexternal.exe','clearthirdparty.exe','hpatchz.exe',
  'redprelauncher.exe','d3d12stateobjectcompiler.exe','d3dconfig.exe','7za.exe','createdump.exe','crashpad_handler.exe',
  'unitycrashhandler32.exe','unitycrashhandler64.exe','ace-service64.exe','ace-setup64.exe','start_protected_game.exe',
  'epicwebhelper.exe','modengine2_launcher.exe','yafsml.exe','ermodsmanager.exe','eldenringsavecopy.exe',
  'eldenringrandomizer.exe','smithbox.exe'
]);
const dotnetInstaller = /^(?:windowsdesktop-runtime|dotnet-(?:runtime|sdk))-[\d.]+(?:-[\w.]+)*-win-(?:x64|x86|arm64)\.exe$/i;

// Installers, launchers, crack loader stubs and anti-cheat helpers are never the game itself.
const NOT_A_GAME = /^(unins|setup|install|vcredist|vc_redist|dxsetup|dxwebsetup|oalinst|uninstall|crashreport|crashhandler|bugreport|testapp|easyanticheat|eac|battleye|be_service|launcher|activation|patch|update|revupdat|dotnetfx|touchup|rapidcrc|autorun|autoplay|quicksfv|readme|config|benchmark|report|helper|service|cleanup|modorganizer|redlauncher|skse\d*_loader|hlds\b|hltv\b|srcds\b|steamerrorreporter|dgvoodoocpl|reshade_setup|steamclient_loader|smartsteamloader|epic_emu_launcher|language_?changer|language_?selector)/i;

const DLSS_FILE = /^(nvngx_dlss[a-z_]*\.dll|nvngx\.dll|_nvngx\.dll)$/i;
const STREAMLINE_FILE = /^sl\.[a-z_]+\.dll$/i;
const UPSCALER_FILE = /^(libxess(?:_dx11|_fg)?\.dll|amd_fidelityfx_[a-z0-9_]+\.dll|ffx_fsr[23][a-z0-9_]*\.dll|ffx_(?:backend_dx12|frameinterpolation)_x64\.dll)$/i;
// Both supported OptiScaler builds look up the legacy upscaler context in
// one module and its DirectX interface in a separate named backend.
const optiFgLegacy = new Map([
  ['ffx_fsr2_api_x64.dll', {kind:'fsr2', context:'ffxFsr2Context',
    backend:'ffx_fsr2_api_dx12_x64.dll', dx12:'ffxFsr2GetInterfaceDX12'}],
  ['ffx_fsr3upscaler_x64.dll', {kind:'fsr3', context:'ffxFsr3UpscalerContext',
    backend:'ffx_backend_dx12_x64.dll', dx12:'ffxGetInterfaceDX12'}],
]);
const ngxLifecycle = ['CreateFeature','EvaluateFeature','ReleaseFeature'];
const ngxDx12 = ngxLifecycle.map(fn => 'NVSDK_NGX_D3D12_' + fn);
const ngxVk = ngxLifecycle.map(fn => 'NVSDK_NGX_VULKAN_' + fn);
const RESHADE_HOOKS = ['dxgi.dll', 'd3d12.dll', 'd3d11.dll', 'd3d9.dll', 'opengl32.dll', 'dinput8.dll'];

function isDlss1xVersion(version) {
  return /^1\./.test(String(version || '').trim());
}

async function walk(root, onFile, maxDepth = 8, options = {}) {
  const queue = [{ dir: root, depth: 0 }];
  for (let head = 0; head < queue.length; head++) {
    const { dir, depth } = queue[head];
    queue[head] = null;
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    if (options.selectEntries) entries = options.selectEntries(dir, entries, depth);
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const lower = entry.name.toLowerCase();
        // Unreal's Content tree is assets-only and enormous, but modern Xbox
        // installs put the entire accessible game under <Game>\Content.
        const skipContent = lower === 'content' && !options.includeContent;
        if (depth < maxDepth && !skipContent && !SKIP_DIRS.has(lower)) {
          queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
        }
      } else if (entry.isFile()) {
        await onFile(path.join(dir, entry.name), entry.name, depth);
      }
    }
  }
}

// The version resource of an Addon build looks identical to a plain one, so
// the only honest test is whether the binary carries the add-on loader itself.
function hasAddonSupport(file) {
  return pe.findMarkers(file, ['Searching for add-ons']).size > 0;
}

// ReShade proxies itself as a system DLL, so a d3d12.dll/dxgi.dll sitting next
// to the game is either ReShade or something else entirely — the version
// resource is what tells them apart. Modded games (GTA V with an ASI loader)
// instead run it as ReShade.asi, which must not be doubled up with a proxy.
function installedReShadeProxy(manifest) {
  const file = manifest.reshade?.file;
  if (typeof file !== 'string' || !/^(dxgi|d3d11)\.dll$/i.test(file)) return;
  // Earlier repeat Feeder installs could reset the flag even for a hook in the added-file ledger.
  if (!manifest.reshade.installedByUs) {
    if (typeof manifest.game?.exe !== 'string') return;
    const rel = path.join(path.dirname(manifest.game.exe), file);
    const same = item => typeof item === 'string' && path.relative(rel, item) === '';
    if (!Array.isArray(manifest.added) || !manifest.added.some(same) ||
        !Array.isArray(manifest.replaced) || manifest.replaced.some(item => same(item?.rel))) return;
  }
  return file.slice(0, -4).toLowerCase();
}

function inspectReShade(exeDir, candidates) {
  let names = candidates;
  if (!names) {
    names = [...RESHADE_HOOKS];
    try {
      names.push(...fs.readdirSync(exeDir).filter((f) => /\.asi$/i.test(f)));
    } catch {}
    names.push('ReShade32.dll', 'ReShade64.dll');
  }

  for (const name of names) {
    const file = path.join(exeDir, name);
    if (!fs.existsSync(file)) continue;
    if (pe.versionMentions(file, 'ReShade')) {
      return {
        installed: true,
        file: name,
        kind: /\.asi$/i.test(name) ? 'asi' : /^ReShade(?:32|64)\.dll$/i.test(name) ? 'preloader' : 'proxy',
        version: pe.getFileVersion(file),
        addonSupport: hasAddonSupport(file)
      };
    }
  }
  return { installed: false, file: null, kind: null, version: null, addonSupport: false };
}

// Entry points a game asks for by name when it loads Direct3D at runtime.
const API_MARKERS = [
  // Agility SDK games can export only the SDK path/version from the launcher
  // executable and resolve D3D12 in the engine later. Dying Light: The Beast
  // is one such layout, so those exports are authoritative D3D12 evidence too.
  'D3D12CreateDevice', 'D3D12SDKPath', 'D3D12SDKVersion',
  'D3D11CreateDevice', 'D3D10CreateDevice',
  // DirectDraw's two entry points. Without them a Genesis emulator reads as
  // having no 3D in it at all (#150).
  'DirectDrawCreateEx', 'DirectDrawCreate',
  'Direct3DCreate9', 'Direct3DCreate8', 'CreateDXGIFactory', 'vkCreateInstance', 'wglCreateContext'
];

// A Direct3D DLL sitting beside the executable that is really DXVK or vkd3d:
// the game calls Direct3D, the wrapper turns it into Vulkan, and the frame
// is presented by Vulkan. Both halves of the app need to agree on this - the
// installer already refused to overwrite such a file, while the scanner
// still called the game DirectX and offered a route that could not work.
function isVulkanWrapper(file, bitness) {
  if (!bitness || pe.getBitness(file, { dllOnly:true }) !== bitness || pe.versionMentions(file, 'ReShade')) return false;
  if (pe.versionMentions(file, 'DXVK') || pe.versionMentions(file, 'vkd3d')) return true;
  const markers = pe.findMarkers(file, ['DXVK', 'vkd3d', 'vkGetInstanceProcAddr', 'ReShade']);
  return !markers.has('ReShade') && markers.has('vkGetInstanceProcAddr') &&
    (markers.has('DXVK') || markers.has('vkd3d'));
}

// Which DLL a game of each API would be calling, so only the file that could
// be a wrapper is opened.
const WRAPPED_BY_API = {
  dxgi: ['d3d12.dll', 'd3d11.dll', 'dxgi.dll'],
  d3d10: ['d3d10.dll', 'd3d10_1.dll'],
  d3d9: ['d3d9.dll'],
  d3d8: ['d3d8.dll'],
  ddraw: ['ddraw.dll']
};
function vulkanWrapperBeside(file, api, bitness, label, lookup = findCaseInsensitive) {
  const dir = path.dirname(file);
  const wrapped = name => {
    const candidate = lookup(dir, name);
    try { return !!candidate && isVulkanWrapper(candidate, bitness); } catch { return false; }
  };
  if (api === 'dxgi' && label === 'DirectX 11/12') {
    return wrapped('dxgi.dll') || (wrapped('d3d11.dll') && wrapped('d3d12.dll'));
  }
  const names = api === 'dxgi' && label === 'DirectX 11' ? ['d3d11.dll', 'dxgi.dll']
    : api === 'dxgi' && label === 'DirectX 12' ? ['d3d12.dll', 'dxgi.dll'] : WRAPPED_BY_API[api] || [];
  return names.some(wrapped);
}

function rendererFields(file, bitness, detected, choices, lookup) {
  const native = { api:detected.api, label:detected.label };
  const wrapped = !choices && detected.api !== 'vulkan' &&
    vulkanWrapperBeside(file, detected.api, bitness, detected.label, lookup);
  return {
    api: wrapped ? 'vulkan' : detected.api,
    apiLabel: wrapped ? 'Vulkan' : detected.label,
    via: wrapped ? 'vulkan-wrapper' : detected.via,
    dx12: !wrapped && detected.label === 'DirectX 12',
    apiChoices: choices || (wrapped ? [{api:'vulkan',label:'Vulkan'},native] : [native])
  };
}
function apiFromNames(imports) {
  const has = (n) => imports.includes(n);
  if (has('d3d12.dll')) return { api: 'dxgi', label: 'DirectX 12' };
  if (has('d3d11.dll')) return { api: 'dxgi', label: 'DirectX 11' };
  if (has('d3d10.dll') || has('d3d10_1.dll')) return { api: 'd3d10', label: 'DirectX 10' };
  if (has('dxgi.dll')) return { api: 'dxgi', label: 'DirectX (DXGI)' };
  if (has('vulkan-1.dll')) return { api: 'vulkan', label: 'Vulkan' };
  if (has('d3d9.dll')) return { api: 'd3d9', label: 'DirectX 9' };
  if (has('d3d8.dll')) return { api: 'd3d8', label: 'DirectX 8' };
  // DirectDraw. dgVoodoo translates it the same way it does DX8 and DX9, and
  // it is what the Genesis and other pre-Direct3D emulators draw through -
  // reported as "No 3D executable found" on #150, because nothing looked.
  if (has('ddraw.dll')) return { api: 'ddraw', label: 'DirectDraw' };
  if (has('opengl32.dll')) return { api: 'opengl', label: 'OpenGL' };
  return null;
}

function apiFromMarkers(file, markers = pe.findMarkers(file, API_MARKERS)) {
  if (markers.has('D3D12CreateDevice') || markers.has('D3D12SDKPath') || markers.has('D3D12SDKVersion')) {
    return { api: 'dxgi', label: 'DirectX 12' };
  }
  if (markers.has('D3D11CreateDevice')) return { api: 'dxgi', label: 'DirectX 11' };
  if (markers.has('D3D10CreateDevice')) return { api: 'd3d10', label: 'DirectX 10' };
  if (markers.has('CreateDXGIFactory')) return { api: 'dxgi', label: 'DirectX (DXGI)' };
  if (markers.has('Direct3DCreate9')) return { api: 'd3d9', label: 'DirectX 9' };
  if (markers.has('Direct3DCreate8')) return { api: 'd3d8', label: 'DirectX 8' };
  if (markers.has('DirectDrawCreateEx') || markers.has('DirectDrawCreate')) return { api: 'ddraw', label: 'DirectDraw' };
  if (markers.has('vkCreateInstance')) return { api: 'vulkan', label: 'Vulkan' };
  if (markers.has('wglCreateContext')) return { api: 'opengl', label: 'OpenGL' };
  return null;
}

function findCaseInsensitive(dir, wanted) {
  try {
    const name = fs.readdirSync(dir).find((entry) => entry.toLowerCase() === wanted.toLowerCase());
    return name ? path.join(dir, name) : null;
  } catch {
    return null;
  }
}

function xmlAttributes(text) {
  const out = {};
  for (const match of String(text).matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/g)) {
    out[match[1].toLowerCase()] = match[3];
  }
  return out;
}

// GDK executables may remain encrypted even in a modifiable flat-file install,
// so PE inspection can fail. MicrosoftGame.config is the package's authority
// for the executable path and architecture and remains readable.
function xboxExecutables(gameDir, lookup = findCaseInsensitive) {
  const configs = [
    lookup(gameDir, 'MicrosoftGame.config'),
    lookup(path.join(gameDir, 'Content'), 'MicrosoftGame.config')
  ].filter(Boolean);
  const found = [];
  for (const config of configs) {
    let text;
    try {
      safePath(gameDir, path.relative(gameDir,config));
      text = fs.readFileSync(config, 'utf8');
    } catch { continue; }
    for (const match of text.matchAll(/<Executable\b([^>]*)\/?\s*>/gi)) {
      const attrs = xmlAttributes(match[1]);
      if (!/\.exe$/i.test(attrs.name) || /^gamelaunchhelper\.exe$/i.test(path.win32.basename(attrs.name))) continue;
      const full = path.resolve(path.dirname(config), attrs.name.replace(/[\\/]/g, path.sep));
      const rel = path.relative(gameDir, full);
      try { safePath(gameDir, rel); } catch { continue; }
      const architecture = String(attrs.architecture || '').toLowerCase();
      found.push({
        config,
        path: full,
        rel,
        name: path.basename(full),
        bitness: architecture === 'x64' ? 64 : architecture === 'x86' ? 32 : null,
        arm64: architecture === 'arm64',
        id: attrs.id || null
      });
    }
  }
  return found;
}

// Some games deliberately ship one executable per renderer. Far Cry 3 is a
// common example (farcry3_d3d11.exe), and those small dispatcher binaries may
// not import the graphics API themselves. The explicit renderer suffix is a
// useful final signal, after imports and binary markers have been exhausted.
function apiFromFileName(file) {
  const name = path.basename(file).toLowerCase();
  if (/(?:^|[_-])(?:d3d|dx)12(?:[_-]|\.|$)/.test(name)) return { api: 'dxgi', label: 'DirectX 12' };
  if (/(?:^|[_-])(?:d3d|dx)11(?:[_-]|\.|$)/.test(name)) return { api: 'dxgi', label: 'DirectX 11' };
  if (/(?:^|[_-])(?:d3d|dx)10(?:[_-]|\.|$)/.test(name)) return { api: 'd3d10', label: 'DirectX 10' };
  if (/(?:^|[_-])(?:d3d|dx)9(?:[_-]|\.|$)/.test(name)) return { api: 'd3d9', label: 'DirectX 9' };
  if (/(?:^|[_-])(?:d3d|dx)8(?:[_-]|\.|$)/.test(name)) return { api: 'd3d8', label: 'DirectX 8' };
  if (/(?:^|[_-])ddraw(?:[_-]|\.|$)/.test(name)) return { api: 'ddraw', label: 'DirectDraw' };
  if (/(?:^|[_-])vulkan(?:[_-]|\.|$)/.test(name)) return { api: 'vulkan', label: 'Vulkan' };
  if (/(?:^|[_-])(?:ogl|opengl)(?:[_-]|\.|$)/.test(name)) return { api: 'opengl', label: 'OpenGL' };
  return null;
}

// Where RDR2 keeps its own graphics settings. The executable is byte-for-byte
// the same under DX12 and Vulkan, so this file is the only place the answer
// exists, and people who switch the renderer for a Vulkan-only ReShade add-on
// were left looking at a card that still said DirectX 12.
function rdr2SettingsFiles() {
  const home = process.env.USERPROFILE || os.homedir();
  const rel = path.join('Rockstar Games', 'Red Dead Redemption 2', 'Settings', 'system.xml');
  // Documents is often redirected into OneDrive, which leaves the original
  // path empty rather than missing.
  const roots = [path.join(home, 'Documents'), path.join(home, 'OneDrive', 'Documents')];
  if (process.env.OneDrive) roots.push(path.join(process.env.OneDrive, 'Documents'));
  return roots.map((root) => path.join(root, rel));
}

// Deliberately one-way: only an explicit Vulkan setting moves the answer. A
// missing, unreadable or unrecognised file keeps the DirectX 12 this profile
// has always reported, so a wrong guess here can never take a working game
// away from someone.
function rdr2Renderer(files = rdr2SettingsFiles()) {
  for (const file of files) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const setting = /<API[^>]*>([^<]*)<\/API>/i.exec(text);
    if (setting && /vulkan/i.test(setting[1])) return { api: 'vulkan', label: 'Vulkan' };
    if (setting) return { api: 'dxgi', label: 'DirectX 12' };
  }
  return { api: 'dxgi', label: 'DirectX 12' };
}

// A few engines keep compatibility or launcher code for an API they never use
// to render the game. RDR2 carries a Direct3D 9 marker even though its only PC
// renderers are DX12 and Vulkan, so binary-string guessing is actively wrong
// for this executable. Profiles are intentionally exact-name and expose every
// renderer the user can select instead of pretending the first marker wins.
function gameApiProfile(file, renderer = rdr2Renderer) {
  if (/^rdr2\.exe$/i.test(path.basename(file))) {
    return {
      detected: { ...renderer(), via: 'game-profile' },
      choices: [
        { api: 'dxgi', label: 'DirectX 12' },
        { api: 'vulkan', label: 'Vulkan' }
      ]
    };
  }
  return null;
}

// Three ways a game can reach Direct3D, tried in order of certainty:
//   1. it imports the API itself;
//   2. it is a protected build that resolves the API with LoadLibrary, so only
//      the entry-point names survive as strings (GTA V Enhanced);
//   3. the renderer lives in one of the game's own DLLs and the executable just
//      imports that (Control ships d3d_rmdwin10_f.dll, which imports d3d12).
function unityPlayerApi(file, imports) {
  const markers = pe.findMarkers(file, API_MARKERS);
  const dx11 = imports.includes('d3d11.dll') || markers.has('D3D11CreateDevice');
  const dx12 = imports.includes('d3d12.dll') || markers.has('D3D12CreateDevice');
  // The shared Unity player can ship both backends regardless of which one
  // the title uses. Both use DXGI, but only DX12 qualifies for native FG.
  if (dx11 && dx12) return {api:'dxgi',label:'DirectX 11/12'};
  return apiFromMarkers(file,markers) || apiFromNames(imports);
}

function detectApi(file, imports, lookup) {
  const direct = apiFromNames(imports);
  if (direct) return { ...direct, via: 'imports' };

  const engine = detectEngineApi(file, lookup);
  if (engine) return engine;

  const dynamic = apiFromMarkers(file);
  if (dynamic) return { ...dynamic, via: 'strings' };

  const dir = path.dirname(file);
  const bitness = imports.length ? pe.getBitness(file, { exeOnly:true }) : null;
  for (const name of imports.slice(0, 80)) {
    if (path.basename(name) !== name || /[\\/:]/.test(name)) continue;
    if (excludedRenderer(name) || NOT_OFFERED.test(name)) continue;
    const sibling = lookup(dir, name);
    // System DLLs live in System32; only the game's own modules sit here.
    if (!sibling || !bitness || pe.getBitness(sibling, { dllOnly:true }) !== bitness) continue;
    // UnityPlayer.dll statically imports opengl32.dll for legacy fallback while
    // resolving D3D11CreateDevice / D3D12CreateDevice dynamically at runtime.
    const inner = /^unityplayer\.dll$/i.test(name)
      ? unityPlayerApi(sibling,pe.getImports(sibling))
      : (apiFromNames(pe.getImports(sibling)) || apiFromMarkers(sibling));
    if (inner) return { ...inner, via: 'module:' + name };
  }

  const named = apiFromFileName(file);
  if (named) return { ...named, via: 'filename' };
  return null;
}

// Small Source/GoldSrc dispatchers and several Ubisoft/UE2/Remedy MAX-FX games load their
// renderer dynamically from a separate module, not the executable's imports.
// Only inspect modules belonging to these entry points, with matching PE
// architecture and actual API evidence. A random DLL beside a tool is not
// evidence that the tool is a game; injected graphics proxies are never used.
function detectEngineApi(file, lookup) {
  const exeDir = path.dirname(file);
  const bitness = pe.getBitness(file);
  const modules = {
    'hl.exe': ['hw.dll'],
    'hl2.exe': ['bin/shaderapidx9.dll', 'bin/engine.dll', 'bin/x64/shaderapidx9.dll', 'bin/x64/engine.dll'],
    'left4dead2.exe': ['bin/shaderapidx9.dll', 'bin/engine.dll'],
    'killingfloor.exe': ['D3D9Drv.dll', 'D3DDrv.dll', 'OpenGLDrv.dll'],
    'farcry5.exe': ['FC_m64.dll'],
    'watch_dogs.exe': ['Disrupt_b64.dll'],
    'kingdomcome.exe': ['WHGame.dll'],
    // X-Ray picks its renderer at startup and loads it with LoadLibrary, so
    // xrEngine.exe imports no Direct3D and reads as having no 3D in it at all.
    // R1 is DX8/9 fixed-function, R2 DX9, R3 DX10, R4 DX11 - whichever is
    // present answers. Reported as "No 3D executable found" on #232.
    'xrengine.exe': ['xrRender_R4.dll', 'xrRender_R3.dll', 'xrRender_R2.dll', 'xrRender_R1.dll'],
    // Source games each ship their own executable name. shaderapidx9.dll is
    // the engine's renderer and its filename is specific enough to be
    // evidence; Portal 2 is the one on #217.
    'portal2.exe': ['bin/shaderapidx9.dll', 'bin/x64/shaderapidx9.dll'],
    'csgo.exe': ['bin/shaderapidx9.dll'],
    'garrysmod.exe': ['bin/shaderapidx9.dll', 'bin/win64/shaderapidx9.dll'],
    'maxpayne.exe': ['e2driver/e2_d3d8_driver_mfc.dll'],
    'maxpayne2.exe': ['e2driver/e2_d3d8_driver_mfc.dll']
  }[path.basename(file).toLowerCase()];
  if (modules) {
    for (const rel of modules) {
      let module = exeDir;
      for (const part of rel.split('/')) {
        module = lookup(module, part);
        if (!module) break;
      }
      if (!module || !bitness || pe.getBitness(module, { dllOnly:true }) !== bitness) continue;
      const api = apiFromNames(pe.getImports(module)) || apiFromMarkers(module) || apiFromFileName(module);
      if (api) return { ...api, via: 'engine-module:' + rel };
    }
  }
  // Generic renderer driver subdirectory check (e.g. Remedy MAX-FX e2driver/e2_d3d8_driver_mfc.dll,
  // custom launcher names, or driver plugin folders):
  for (const subName of ['e2driver', 'drivers', 'driver', 'renderers']) {
    const subDir = lookup(exeDir, subName);
    if (!subDir) continue;
    let entries = [];
    try { entries = fs.readdirSync(subDir); } catch { continue; }
    for (const entry of entries) {
      if (!/\.dll$/i.test(entry) || NOT_A_RENDERER.test(entry) || NOT_OFFERED.test(entry)) continue;
      const namedApi = apiFromFileName(entry);
      if (!namedApi) continue;
      const full = path.join(subDir, entry);
      if (!bitness || pe.getBitness(full, { dllOnly:true }) !== bitness) continue;
      const verified = apiFromNames(pe.getImports(full)) || apiFromMarkers(full);
      if (verified && verified.api === namedApi.api) {
        return { ...verified, via: `engine-module:${subName}/${entry}` };
      }
    }
  }
  return null;
}

// Libraries that mention Direct3D without being a game's renderer: browser
// engines, video/audio codecs (Bink/Miles/FMOD/OpenAL), physics engines, shader
// compilers, the graphics runtimes themselves, and the files this app and the
// mods it sits beside put there. None of them is evidence that a folder holds a game.
const NOT_A_RENDERER = /^(?:libglesv2|libegl|libcef|chrome_elf|cef|sciter.*|coherent.*|ultralight.*|awesomium.*|webview2loader|bink.*|smackw32|mss32|mss64|winmm|fmod.*|openal32|wrap_oal|xaudio2_.*|dsound|ak.*|cri_ware.*|avcodec.*|avformat.*|avutil.*|swscale.*|libvlc.*|physx.*|nxcharacter.*|apex_.*|cudart.*|havok.*|embree.*|tbb.*|xinput.*|dinput.*|sdl2_.*|dbghelp|symsrv|bugsplat.*|crash.*|sysinfo.*|xlive|gfwlivesdk|paul|uplay_.*|ubiorbitapi.*|d3dcompiler_\d+|dxcompiler|dxil|vulkan-1|opengl32|d3d\d+|d3d\d+core|dxgi|ddraw|d3dimm|nvngx.*|sl\..*|amd_.*|ffx_.*|reshade\d*|dlss5.*|dgvoodoo.*|qt\d.*|mono.*|steam_api.*|galaxy.*|eossdk.*|discord.*|gameoverlayrenderer.*|renodx.*)\.dll$/i;
// Source 2 loads rendersystemdx11.dll itself, and installing into Dota 2 broke
// it (#199). Its renderer is named so the reason is honest, but never offered.
const NOT_OFFERED = /^rendersystem/i;
function excludedRenderer(name) {
  return NOT_A_RENDERER.test(name) || /^(?:_nvngx|libxess(?:_\w+)?|libxell)\.dll$/i.test(name);
}
function mayBeRenderer(name) {
  return /\.dll$/i.test(name) && !excludedRenderer(name);
}

function scoreRendererModuleCandidate(name, api, fromImports, size = 0, exeNames = []) {
  let score = fromImports ? 2000 : 200;
  if (api && api.api !== 'ddraw') score += 500;
  if (/(?:engine|render|d3d|dx\d*|gfx|graphic|shader|video|client)/i.test(name)) score += 1000;
  const lower = name.toLowerCase();
  for (const exeName of exeNames) {
    const stem = path.basename(exeName, '.exe').toLowerCase().replace(/[_-]?f$/, '');
    if (stem.length >= 3 && lower.includes(stem)) {
      score += 800;
      break;
    }
  }
  score += Math.min(400, Math.floor((size || 0) / (64 * 1024)));
  return score;
}

// The graphics evidence a game keeps in one of its own libraries rather than
// in the executable. Bounded hard: this runs only when a scan already found
// nothing, and it must not turn that into a long walk.
function rendererEvidence(gameDir, budget = 60) {
  const queue = [[gameDir, 0]];
  let best = null;
  for (let head = 0; head < queue.length && budget > 0; head++) {
    const [dir, depth] = queue[head];
    queue[head] = null;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      // Prey keeps its renderer four folders down: Binaries/Danielle/x64/Release.
      if (entry.isDirectory()) {
        if (depth < 4 && !SKIP_DIRS.has(entry.name.toLowerCase())) queue.push([path.join(dir, entry.name), depth + 1]);
        continue;
      }
      if (!entry.isFile() || !mayBeRenderer(entry.name)) continue;
      if (budget-- <= 0) return best;
      const full = path.join(dir, entry.name);
      try {
        const bitness = pe.getBitness(full, { dllOnly:true });
        if (!bitness) continue;
        const impApi = apiFromNames(pe.getImports(full));
        const api = impApi || apiFromMarkers(full);
        if (!api) continue;
        let size = 0;
        try { size = fs.statSync(full).size; } catch {}
        const score = scoreRendererModuleCandidate(entry.name, api, Boolean(impApi), size);
        const candidate = { file: full, name: entry.name, api: api.api, label: api.label, bitness, score };
        if (!best || candidate.score > best.score) best = candidate;
      } catch { /* an unreadable module is not evidence */ }
    }
  }
  return best;
}

function rendererModule(gameDir, budget = 60) {
  const found = rendererEvidence(gameDir, budget);
  return found ? found.name : null;
}

// The same evidence, but only from a library in an executable's own folder and
// built for the same architecture. A DLL elsewhere in the tree says nothing
// about which executable it belongs to, and Source 2 is never offered (#199).
function rendererBeside(exes, directoryNames, budget = 60) {
  const byDir = new Map();
  for (const exe of exes) {
    const dir = path.dirname(exe.path);
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(exe);
  }
  const matches = new Map();
  for (const [dir, here] of byDir) {
    if (budget <= 0) break;
    const names = directoryNames.get(dir)?.dlls;
    if (!names) continue;
    const exeNames = here.map((e) => e.name || path.basename(e.path));
    const best = new Map();
    for (const item of here) {
      const other = best.get(item.bitness);
      if (!other || (playableRoleScore(item) - playableRoleScore(other) || item.size - other.size) > 0)
        best.set(item.bitness,item);
    }
    for (const name of names) {
      if (!mayBeRenderer(name) || NOT_OFFERED.test(name) || budget-- <= 0) continue;
      const file = path.join(dir, name);
      const bitness = pe.getBitness(file, { dllOnly:true });
      if (!bitness) continue;
      let impApi = null;
      let api = null;
      try {
        const imports = pe.getImports(file);
        impApi = apiFromNames(imports);
        api = name.toLowerCase() === 'unityplayer.dll' ? unityPlayerApi(file,imports) : impApi || apiFromMarkers(file);
      } catch { continue; }
      if (!api) continue;
      const exe = best.get(bitness);
      if (exe) {
        let size = 0;
        try { size = fs.statSync(file).size; } catch {}
        const score = scoreRendererModuleCandidate(name, api, Boolean(impApi), size, exeNames);
        const previous = matches.get(exe);
        if (!previous || score > previous.score)
          matches.set(exe, { exe, detected:{...api, via:'renderer-module:' + name}, score });
      }
    }
  }
  return [...matches.values()].sort((a,b) => b.score - a.score);
}

function pathDistance(a, b) {
  const left = path.resolve(a).toLowerCase().split(path.sep).filter(Boolean);
  const right = path.resolve(b).toLowerCase().split(path.sep).filter(Boolean);
  let common = 0;
  while (common < left.length && common < right.length && left[common] === right[common]) common++;
  return (left.length - common) + (right.length - common);
}

function selectPrimaryDlss(files, chosen) {
  const compatible = files.filter(file => !file.featureMismatch && file.bitness !== null &&
    (!chosen?.bitness || file.bitness === undefined || file.bitness === chosen.bitness));
  // nvngx.dll and _nvngx.dll supply the NGX core and can be present for
  // other features. Only the SR feature runtime belongs in the SR slot.
  const candidates = compatible.filter((file) => /^nvngx_dlss\.dll$/i.test(file.name));
  if (!candidates.length) return null;
  const exeDir = chosen ? path.dirname(chosen.path) : null;
  return [...candidates].sort((a, b) => {
    const score = (file) => {
      let value = 0;
      if (file.version) value += 10000;
      if (chosen && file.bitness === chosen.bitness) value += 2000;
      if (chosen && new RegExp(`(?:^|[\\\\/])win${chosen.bitness}(?:[\\\\/]|$)`, 'i').test(file.rel)) value += 500;
      if (exeDir) value -= pathDistance(path.dirname(file.path), exeDir);
      return value;
    };
    return score(b) - score(a) || a.rel.localeCompare(b.rel);
  })[0];
}

// Prefer the executable a player normally launches. Several older games ship
// separate SP and MP/Online programs in the same folder; installing beside the
// multiplayer binary makes ReShade appear missing in the single-player game.
// How many unreadable executables a folder may add to the picker. Enough for
// a launcher, a script extender and a couple of engine binaries; not a menu
// of every tool an installer left behind.
const UNDETECTED_LIMIT = 8;

function playableRoleScore(exe) {
  const rel = String(exe.rel || exe.path || '').toLowerCase();
  let score = 0;
  if (/(?:^|[\\/])singleplayer(?:[\\/]|$)/.test(rel)) score += 4;
  if (/sp(?:[_-][^\\/]*)?\.exe$/.test(rel)) score += 2;
  if (/(?:^|[\\/])(?:multiplayer|online)(?:[\\/]|$)/.test(rel)) score -= 4;
  if (/mp(?:[_-][^\\/]*)?\.exe$/.test(rel)) score -= 2;
  // 降低地图/任务/关卡编辑器 (如 dfxmed.exe / Df2med.exe / *_editor.exe) 的优先级，确保正式游戏主程序优先胜出
  if (/(?:^|[\\/])(?:[a-z0-9]{2,}med|(?:[a-z0-9_-]*[_-])?editor|(?:map|world|level|mission)edit(?:or)?)\.exe$/.test(rel)) score -= 5;
  // Crack patches frequently rename the original DRM-protected executable to
  // <Game>_org.exe / <Game>_orig.exe / <Game>_bak.exe while placing the active
  // cracked executable at <Game>.exe. Penalize backup suffixes so the active
  // executable always wins.
  if (/[_-](?:org|orig|original|backup|bak|unpacked)\.exe$/.test(rel)) score -= 6;
  return score;
}

// Only keep names consulted by the renderer, Xbox and ReShade probes. Assets in
// the same directory as an executable can outnumber library files by thousands.
const indexedName = /(?:\.dll$|^(?:MicrosoftGame\.config|bin|x64|win64|e2driver|drivers?|renderers)$)/i;
function scanDirectory(entries, selected) {
  const names = new Map(), dlls = [], asi = [];
  let setup = false, archive = false, exe = false, content;
  for (const entry of entries) {
    const name = entry.name;
    if (entry.isDirectory()) {
      selected?.push(entry);
      if (/^content$/i.test(name)) content = name;
      else if (indexedName.test(name)) names.set(name.toLowerCase(), name);
      continue;
    }
    if (!/\.(?:dll|asi|exe|addon(?:32|64)?|bin|rar|iso|zip|config|part\d+)$/i.test(name) || !entry.isFile()) continue;
    if (/\.(?:exe|dll|addon(?:32|64)?)$/i.test(name)) selected?.push(entry);
    if (indexedName.test(name)) {
      const key = name.toLowerCase();
      names.set(key, name);
      if (key.endsWith('.dll')) dlls.push(name);
    } else if (/\.asi$/i.test(name)) asi.push(name);
    else if (/\.exe$/i.test(name)) {
      exe = true;
      if (/^setup\.exe$/i.test(name)) setup = true;
    } else if (!archive && /\.(bin|rar|iso|zip|part\d+)$/i.test(name)) archive = true;
  }
  return {names, dlls, asi, exe, content, packed:setup && archive};
}

async function scanGame(gameDir, preferredExe) {
  const directoryNames = new Map();
  function lookup(dir, name) {
    // A PE can import a library with an unconventional extension. Preserve that
    // fallback without indexing every texture, sound or language file.
    if (!indexedName.test(name)) return findCaseInsensitive(dir, name);
    if (!directoryNames.has(dir)) {
      let entries = [];
      try { entries = fs.readdirSync(dir,{withFileTypes:true}); } catch { /* missing or unreadable */ }
      directoryNames.set(dir, scanDirectory(entries));
    }
    const actual = directoryNames.get(dir).names.get(name.toLowerCase());
    return actual ? path.join(dir, actual) : null;
  }
  const exeCandidates = [];
  // Executables that are real PE binaries but name no rendering API. Kept
  // aside rather than thrown away: see the fallback below.
  const undetectedExes = [];
  let dlssFiles = [];
  let streamlineFiles = [];
  let upscalerFiles = [];
  const addonPaths = [];
  let xboxDeclared = [];
  const walkOptions = {
    includeContent: /(?:^|[\\/])xboxgames(?:[\\/]|$)/i.test(path.resolve(gameDir)),
    selectEntries(dir, entries, depth) {
      const selected = [];
      const summary = scanDirectory(entries,selected);
      if (!depth || summary.exe) directoryNames.set(dir,summary);
      if (!depth) {
        xboxDeclared = xboxExecutables(gameDir, (folder, name) => {
          if (folder === gameDir) return lookup(folder, name);
          if (!summary.content) return null;
          const content = path.join(gameDir,summary.content);
          // On Windows probe just the known path. Enumerating the entire
          // Unreal Content tree for an Xbox config defeats the skip above.
          return process.platform === 'win32' ? path.join(content,name) : lookup(content,name);
        });
        if (xboxDeclared.length) walkOptions.includeContent = true;
      }
      return selected;
    }
  };

  await walk(gameDir, async (full, name, depth) => {
    const lower = name.toLowerCase();
    if (lower.endsWith('.exe')) {
      if (NOT_A_GAME.test(lower) || bundledUtilities.has(lower) || isReporter(lower) || dotnetInstaller.test(lower)) return;
      let size = 0;
      try { size = (await fs.promises.stat(full)).size; } catch { return; }
      const bitness = pe.getBitness(full, { exeOnly: true });
      if (!bitness) return;
      let emulator = emulators.profileFor(full);
      let observedApi;
      // Play.exe is also a common game executable. Prefer its renderer evidence
      // when it contradicts Play!'s profile and version metadata does not identify Play!.
      if (emulator?.key === 'play' && !pe.versionMentions(full, 'Play!')) {
        observedApi = detectApi(full, pe.getImports(full), lookup);
        if (observedApi && !emulator.apis.includes(observedApi.api)) emulator = null;
      }
      const gameProfile = emulator ? null : gameApiProfile(full);
      const detected = emulator
        ? { ...emulators.apiChoices(emulator)[0], via: 'emulator-profile' }
        : (gameProfile ? gameProfile.detected : observedApi || detectApi(full, pe.getImports(full), lookup));
      if (!detected) {
        undetectedExes.push({ path: full, rel: path.relative(gameDir, full), name, size, depth, bitness });
        return;
      }
      // DXVK and vkd3d present the frame with Vulkan even though the game asks
      // for Direct3D, so that is the renderer to report and to install for.
      const choices = emulator ? emulators.apiChoices(emulator) : gameProfile?.choices;
      // File size is not a game classifier. Genuine engine dispatchers can be
      // only a few KB; retain them when PE/API evidence above is available.
      exeCandidates.push({
        path: full,
        rel: path.relative(gameDir, full),
        name,
        size,
        depth,
        ...rendererFields(full, bitness, detected, choices, lookup),
        dynamic: detected.via !== 'imports',
        bitness,
        emulator: emulator ? {
          key: emulator.key, name: emulator.name, system: emulator.system,
          hint: emulator.hint
        } : null
      });
    } else if (DLSS_FILE.test(name) || STREAMLINE_FILE.test(name)) {
      const item = {
        path: full,
        rel: path.relative(gameDir, full),
        name,
        version: pe.getFileVersion(full),
        bitness: pe.getBitness(full, { dllOnly: true }),
        depth
      };
      const feature = pe.nvidiaFeatureForName(lower);
      if (feature && !pe.matchesNvidiaFeature(full, feature)) item.featureMismatch = true;
      if (item.bitness === 64 && !item.featureMismatch && !isDlss1xVersion(item.version) && ['nvngx_dlss.dll','nvngx_dlssd.dll'].includes(lower)) {
        const kind = lower === 'nvngx_dlss.dll' ? 'sr' : 'rr';
        if (pe.hasExports(full,ngxDx12)) {
          item.xeMfgNgxDx12 = kind;
          if (kind === 'sr') item.optiFgDx12Input = 'dlss';
        }
        if (pe.hasExports(full,ngxVk)) item.xeMfgNgxVk = kind;
      }
      if (item.bitness === 64 && !item.featureMismatch && lower === 'nvngx_dlssg.dll' && pe.hasExports(full,ngxDx12)) item.xeMfgNgxDx12 = 'fg';
      if (item.bitness === 64 && !item.featureMismatch && lower === 'sl.dlss_g.dll' && pe.hasExports(full,['slGetPluginFunction']) &&
          pe.findMarkers(full,['slDLSSGGetState','slDLSSGSetOptions']).size === 2)
        item.xeMfgNgxDx12 = 'fg';
      (STREAMLINE_FILE.test(name) ? streamlineFiles : dlssFiles).push(item);
    } else if (UPSCALER_FILE.test(name)) {
      const rel = path.relative(gameDir, full);
      const bitness = pe.getBitness(full, { dllOnly: true });
      const xess = /^libxess\.dll$/i.test(name);
      const fidelity = /^amd_fidelityfx_(?:upscaler_)?(dx12|vk)\.dll$/i.exec(lower)?.[1];
      const matchesName = pe.matchesUpscalerName(full, lower);
      const ffxInput = matchesName && bitness === 64 && fidelity && pe.hasExports(full, ['ffxCreateContext','ffxDestroyContext','ffxConfigure','ffxDispatch']);
      const genericFfx = /^amd_fidelityfx_(?:dx12|vk)\.dll$/.test(lower);
      const xeMfgDx12Input = !!(ffxInput && fidelity === 'dx12') || (matchesName && bitness === 64 && xess && pe.hasExports(full, ['xessD3D12Execute','xessGetVersion']));
      let optiFgDx12Input = null;
      if (xeMfgDx12Input && xess && pe.hasExports(full,['xessD3D12CreateContext','xessD3D12Init','xessDestroyContext']))
        optiFgDx12Input = 'xess';
      if (xeMfgDx12Input && fidelity && pe.hasExports(full,['ffxQuery'])) optiFgDx12Input = 'ffx';
      upscalerFiles.push({
        path: full, rel, name, depth,
        ...(!matchesName || (genericFfx && !ffxInput) ? {featureMismatch:true} : {}),
        version: pe.getFileVersion(full),
        bitness,
        xeMfgDx12Input, optiFgDx12Input,
        ...(matchesName && bitness === 64 && lower === 'amd_fidelityfx_framegeneration_dx12.dll' &&
          pe.hasExports(full,['ffxCreateContext','ffxDestroyContext','ffxConfigure','ffxDispatch']) ? {classicFgInput:'fsrfg'} : {}),
        ...(matchesName && bitness === 64 && lower === 'libxess_fg.dll' &&
          pe.hasExports(full,['xefgSwapChainD3D12TagFrameResource','xefgSwapChainSetEnabled','xefgSwapChainGetVersion']) ? {classicFgInput:'xefg'} : {}),
        xeMfgVkInput: !!(ffxInput && fidelity === 'vk') || (matchesName && bitness === 64 && xess && pe.hasExports(full, ['xessVKExecute','xessGetVersion']))
      });
    } else if (lower.endsWith('.addon64') || lower.endsWith('.addon32') || lower.endsWith('.addon')) {
      addonPaths.push(full);
    }
  }, MAX_SCAN_DEPTH, walkOptions);

  // A relocated OptiScaler runtime is still private. Its copy of Streamline
  // must not become a game's native FG input or a destination for DLL updates.
  const privateFolders = new Set();
  const dirKey = file => process.platform === 'win32' ? file.toLowerCase() : file;
  for (const dir of new Set(exeCandidates.map(exe => path.dirname(exe.path)))) {
    const ini = path.join(dir,'OptiScaler.ini');
    if (!fs.existsSync(ini)) continue;
    try {
      const text = require('./xemfg-optiscaler').configText(ini,{libraries:['optidllpath']});
      const configured = text && require('./feeder-config').getIni(text,'Libraries','OptiDllPath');
      if (configured == null || configured.toLowerCase() === 'auto') continue;
      if (!exeCandidates.some(exe => path.dirname(exe.path) === dir &&
          (require('./anr').hasReShadeHost(exe.path) || require('./anr').hasMfgAsiHost(exe.path,exe.api)))) continue;
      const root = path.resolve(dir,configured.replace(/[\\/]/g,path.sep));
      if (path.relative(root,dir)) privateFolders.add(dirKey(root));
      privateFolders.add(dirKey(path.join(root,'streamline')));
    } catch { /* Invalid settings cannot establish an alternate private directory. */ }
  }
  if (privateFolders.size) {
    const gameRuntime = file => !privateFolders.has(dirKey(path.dirname(file.path)));
    dlssFiles = dlssFiles.filter(gameRuntime);
    streamlineFiles = streamlineFiles.filter(gameRuntime);
    upscalerFiles = upscalerFiles.filter(gameRuntime);
  }

  // Add manifest-declared executables that could not be inspected as PE files.
  // DXGI is the safe fallback for a GDK PC title when no readable module gives
  // a stronger answer: the same ReShade hook serves DirectX 11 and DirectX 12.
  for (const declared of xboxDeclared) {
    if (declared.arm64 || isReporter(declared.path)) continue;
    const candidate = exeCandidates.find(item => path.relative(item.path, declared.path) === '');
    if (candidate) {
      candidate.declared = true;
      continue;
    }
    let stat;
    try { stat = fs.statSync(declared.path); } catch { continue; }
    if (!stat.isFile()) continue;
    const bitness = pe.getBitness(declared.path, { exeOnly: true });
    // Only unreadable/encrypted headers need the manifest fallback. A readable
    // DLL or ARM executable cannot load our x86/x64 runtime.
    if (!bitness && pe.getBitness(declared.path)) continue;
    const detected = detectApi(declared.path, pe.getImports(declared.path), lookup) || {
      api: 'dxgi', label: 'DirectX 11/12', via: 'MicrosoftGame.config'
    };
    exeCandidates.push({
      ...declared,
      size: stat.size,
      depth: declared.rel.split(path.sep).length - 1,
      api: detected.api,
      apiLabel: detected.label,
      via: detected.via,
      dynamic: true,
      bitness: bitness || declared.bitness || 64,
      declared: true,
      encrypted: bitness === null,
      dx12: detected.label === 'DirectX 12'
    });
  }

  // Phantom Blade Zero ships two PBZ.exe files. The shallow Steam binary
  // launches the renderer. An old manifest can still restore that directory.
  if (path.basename(gameDir).toLowerCase() === 'pbz' && fs.existsSync(path.join(gameDir, 'Engine')) && fs.statSync(path.join(gameDir, 'Engine')).isDirectory()) {
    const rel = exe => exe.rel.replace(/\\/g, '/').toLowerCase();
    const renderer = [...exeCandidates, ...undetectedExes].find(exe =>
      exe.bitness === 64 && rel(exe) === 'platform/steam/pbz.exe');
    if (renderer) {
      if (undetectedExes.includes(renderer)) {
        undetectedExes.splice(undetectedExes.indexOf(renderer),1);
        exeCandidates.push({...renderer,api:null,apiLabel:null,via:'pbz-layout',apiChoices:[],dynamic:true,dx12:false});
      }
      for (const list of [exeCandidates, undetectedExes]) {
        const index = list.findIndex(exe => rel(exe) === 'steam/pbz.exe');
        if (index >= 0) list.splice(index, 1);
      }
    }
  }
  // A DX12 binary beats DX11, a shallow one beats a buried one, and a bigger
  // one beats a smaller one. Copies of the same executable that a crack or a
  // backup folder left behind are dropped, keeping the shallowest.
  exeCandidates.sort((a, b) => ((b.emulator ? 1 : 0) - (a.emulator ? 1 : 0)) ||
    ((b.declared ? 1 : 0) - (a.declared ? 1 : 0)) ||
    (b.dx12 - a.dx12) || (playableRoleScore(b) - playableRoleScore(a)) ||
    (a.depth - b.depth) || (b.size - a.size));
  // A game that ships a DX11 build and a DX12 build names both executables the
  // same, and dropping by name alone hid one of them for good - the picker had
  // no way to reach it (#355). A copy a crack or a backup left behind is the
  // same bytes and the same renderer; a real variant differs in one of them.
  // Cap copies within one architecture/renderer, not across distinct builds:
  // equal-size DX9, DX11 and Vulkan executables are still different targets.
  const seenNames = new Set();
  const perVariant = new Map();
  const unique = [];
  const hiddenCopies = [];
  for (const exe of exeCandidates) {
    const name = exe.name.toLowerCase();
    const variant = `${name}|${exe.bitness}|${exe.api}|${exe.apiLabel}`;
    const key = `${variant}|${exe.size}`;
    const seen = perVariant.get(variant) || 0;
    if (seenNames.has(key) || seen >= 2) {
      hiddenCopies.push(exe);
      continue;
    }
    seenNames.add(key);
    perVariant.set(variant, seen + 1);
    unique.push(exe);
  }
  exeCandidates.length = 0;
  exeCandidates.push(...unique);

  // Prey, Titanfall 2, Call of Duty 2 and Max Payne keep Direct3D out of the
  // executable altogether: the renderer is a DLL the engine loads by name, so
  // nothing above names an API and the folder read as having no game in it
  // (#259, #249). When a library in the executable's own folder names one, at
  // the same bitness, that executable is offered with that API.
  if (undetectedExes.length) {
    // A renderer can establish another build's API in its own directory.
    // In a directory already identified, it could instead belong to the known game.
    const buildDir = exe => path.dirname(exe.path) + '|' + exe.bitness;
    const classified = new Set([...exeCandidates, ...hiddenCopies].map(buildDir));
    for (const {exe, detected} of rendererBeside(undetectedExes.filter(item => !classified.has(buildDir(item))),directoryNames)) {
      exeCandidates.push({
        ...exe, ...rendererFields(exe.path, exe.bitness, detected, undefined, lookup), dynamic:true, emulator:null
      });
    }
  }

  // Executables that named no API at all. Protected builds, script extenders
  // and launchers that start the real engine resolve Direct3D in a way that
  // leaves no import and no string behind, and dropping them silently is what
  // "no 3D executable" and "my game's exe is not in the list" come from.
  //
  // They are offered only once the folder is already known to be a game -
  // either something else named an API, or the folder ships a graphics feature
  // for one of the executables' architectures -
  // so an ordinary folder of tools is still not a game. The renderer is left
  // unknown rather than guessed; the person picks it with the API override.
  if (undetectedExes.length) {
    const bits = new Set(undetectedExes.map(exe => exe.bitness));
    const features = [
      ...dlssFiles.filter(file => pe.nvidiaFeatureForName(file.name)),
      ...streamlineFiles,
      ...upscalerFiles.filter(file => file.xeMfgDx12Input || file.xeMfgVkInput ||
        (file.name.toLowerCase() === 'libxess_fg.dll' && pe.hasExports(file.path,['xefgSwapChainGetVersion','xefgSwapChainDestroy'])))
    ].filter(file => !file.featureMismatch && bits.has(file.bitness));
    const binsWithFeatures = new Set(features.map(file => path.dirname(file.path) + '|' + file.bitness));
    const besideFeature = exe => binsWithFeatures.has(path.dirname(exe.path) + '|' + exe.bitness);
    const offered = [];
    const classified = new Set([...exeCandidates, ...hiddenCopies].map(exe => exe.path));
    // A renderer inside Game/ or Project/Binaries establishes that game,
    // not silent save editors or launchers in unrelated sibling mod packs.
    const branchOf = exe => path.dirname(exe.rel).split(path.sep)[0].toLowerCase();
    const rendererBranches = new Set(exeCandidates.map(branchOf));
    const buildNames = new Set(exeCandidates.map(exe => exe.name.toLowerCase()));
    const silentVariants = new Set();
    const candidates = exeCandidates.length || features.length ? [...undetectedExes] : [];
    for (const exe of candidates.sort((a, b) =>
      (playableRoleScore(b) - playableRoleScore(a)) || (besideFeature(b) - besideFeature(a)) || (a.depth - b.depth) || (b.size - a.size))) {
      const key = exe.name.toLowerCase() + '|' + exe.bitness;
      if (classified.has(exe.path)) continue;
      const silent = {
        ...exe, api: null, apiLabel: null, via: 'undetected',
        dynamic: true, dx12: false, emulator: null, apiChoices: []
      };
      const branch = branchOf(exe);
      const unrelated = rendererBranches.size > 0 && !rendererBranches.has('.') && branch !== '.' &&
        !rendererBranches.has(branch) && !buildNames.has(exe.name.toLowerCase()) && !besideFeature(exe) &&
        !/-(?:win(?:32|64)-)?shipping\.exe$/i.test(exe.name);
      if (unrelated || silentVariants.has(key) || offered.length >= UNDETECTED_LIMIT) hiddenCopies.push(silent);
      else { silentVariants.add(key); offered.push(silent); }
    }
    // Always after the ones that did name an API, so the automatic choice is
    // never taken away from a game that was being detected correctly.
    exeCandidates.push(...offered);
  }

  // When nothing turned up, say which kind of folder this actually is instead
  // of leaving the user to guess.
  let emptyReason = null;
  if (!exeCandidates.length) {
    const top = directoryNames.get(gameDir);
    if (xboxDeclared.length || /(?:^|[\\/])windowsapps(?:[\\/]|$)/i.test(path.resolve(gameDir))) emptyReason = 'xbox-protected';
    else if (top?.packed) emptyReason = 'installer';
    else if (!top?.exe) emptyReason = 'no-exe';
    // "No 3D executable" was true and useless: it came out both for a folder
    // with no game in it and for X-Ray, Source and Source 2, whose executables
    // load a renderer with LoadLibrary and so import no Direct3D themselves
    // (#232, #199, #150). Those two need different answers, and the game's own
    // DLLs say which one this is.
    else emptyReason = rendererModule(gameDir) ? 'renderer-in-dll' : 'no-graphics-exe';
  }
  // An update can make two previously distinct candidates indistinguishable
  // to the picker. Keep the exact scanned EXE when it was already selected.
  const retainTarget = file => {
    if (!file) return null;
    const matches = exe => path.relative(exe.path, file) === '';
    const shown = exeCandidates.find(matches);
    if (shown) return shown;
    const scanned = hiddenCopies.find(matches);
    if (scanned) exeCandidates.push(scanned);
    return scanned;
  };
  let install = null, installedExe = null;
  const activeManifest = path.join(gameDir, '_DLSS5_Backup', 'manifest.json');
  if (fs.existsSync(activeManifest)) {
    try {
      const data = JSON.parse(fs.readFileSync(activeManifest, 'utf8'));
      if (data.version === 1 && Array.isArray(data.added) && Array.isArray(data.replaced) &&
          typeof data.game?.exe === 'string' && !path.isAbsolute(data.game.exe)) {
        installedExe = retainTarget(path.resolve(gameDir, data.game.exe));
      }
      const replaced = new Set((Array.isArray(data.replaced) ? data.replaced : [])
        .filter(entry => typeof entry?.rel === 'string').map(entry => entry.rel.replace(/\\/g,'/').toLowerCase()));
      install = {
        route: data.route || (data.game && data.game.bitness === 32 ? 'feeder' : 'native'),
        api: data.game && data.game.api,
        apiLabel: data.game?.apiLabel,
        exe: data.game && data.game.exe,
        previousReShadeRoute: data.previousReShadeRoute || null,
        reshadeProxy: installedReShadeProxy(data),
        optiscaler: data.route === 'optiscaler' ? data.optiscaler : null,
        added: Array.isArray(data.added) ? data.added.filter(item => typeof item === 'string' &&
          !replaced.has(item.replace(/\\/g,'/').toLowerCase())) : [],
        vulkanLayer: data.vulkanLayer || null
      };
      if (install.optiscaler) {
        install.optiscaler.installed = installedExe?.bitness === 64 &&
          require('./optiscaler').installed(installedExe.path, install.api, install.optiscaler);
        if (install.optiscaler.installed) {
          Object.assign(install.optiscaler,require('./optiscaler-settings').inspect(installedExe.path,install.optiscaler.version,install.api));
          const missing=require('./optiscaler-acceleration').missing(installedExe.path,install.optiscaler.version,install.optiscaler.settings);
          if (missing.length) install.optiscaler.missingAcceleration=missing;
        }
      }
    } catch {}
  }
  const fileKey = rel => rel.replace(/\\/g,'/').toLowerCase();
  const managerFiles = new Set((install?.added || []).map(fileKey));
  const byPath = new Map(upscalerFiles.map(file => [fileKey(file.rel),file]));
  for (const file of upscalerFiles) {
    if (file.featureMismatch || managerFiles.has(fileKey(file.rel))) { file.optiFgDx12Input = null; continue; }
    if (file.bitness === 64 && file.name.toLowerCase() === 'ffx_frameinterpolation_x64.dll') {
      const backend = byPath.get(fileKey(path.join(path.dirname(file.rel),'ffx_backend_dx12_x64.dll')));
      if (backend?.bitness === 64 && !backend.featureMismatch && !managerFiles.has(fileKey(backend.rel)) &&
          pe.hasExports(backend.path,['ffxReplaceSwapchainForFrameinterpolationDX12','ffxSetFrameGenerationConfigToSwapchainDX12']) &&
          pe.hasExports(file.path,['ffxFrameInterpolationContextCreate','ffxFrameInterpolationDispatch','ffxFrameInterpolationContextDestroy']))
        file.classicFgInput = 'fsrfg30';
    }
    const spec = optiFgLegacy.get(file.name.toLowerCase());
    if (!spec || file.bitness !== 64) continue;
    const backend = byPath.get(fileKey(path.join(path.dirname(file.rel), spec.backend)));
    if (!backend || backend.featureMismatch || backend.bitness !== 64 || managerFiles.has(fileKey(backend.rel))) continue;
    if (pe.hasExports(file.path,['Create','Dispatch','Destroy'].map(suffix => spec.context + suffix)) &&
        pe.hasExports(backend.path,[spec.dx12])) file.optiFgDx12Input = spec.kind;
  }
  let recoverable = null;
  if (!fs.existsSync(activeManifest)) {
    try { recoverable = require('./apply').recoverableManifest(gameDir); } catch {}
  }
  const chosen = retainTarget(preferredExe) || installedExe || exeCandidates[0] || null;
  // A game's Engine/Plugins can be a sibling of its Binaries/Win64. Keep
  // that subtree with its own renderers, while allowing shared root plugins.
  const candidateDirs = new Set([...exeCandidates, ...hiddenCopies].map(exe => path.dirname(exe.path)));
  const scopes = new Set();
  for (let dir of candidateDirs) {
    while (!scopes.has(dir)) {
      scopes.add(dir);
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  const chosenDir = chosen && path.dirname(chosen.path);
  const inside = (folder, file) => {
    const rel = path.relative(folder, file);
    return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  };
  const owners = new Map();
  const belongsTo = (file, targetDir) => {
    if (candidateDirs.size < 2) return true;
    const parent = path.dirname(file);
    if (candidateDirs.has(parent)) return parent === targetDir;
    if (!owners.has(parent)) {
      let scope = parent;
      // In a packaged Unreal game Engine/Plugins serves the project beside
      // Engine, even when Engine/Binaries also contains an executable.
      const folders = path.relative(gameDir,parent).split(path.sep);
      const engine = folders.findLastIndex((name,i) => name.toLowerCase() === 'engine' && folders[i+1]?.toLowerCase() === 'plugins');
      if (engine >= 0) scope = path.resolve(gameDir,...folders.slice(0,engine));
      else while (!scopes.has(scope) && path.dirname(scope) !== scope) scope = path.dirname(scope);
      owners.set(parent, scope);
    }
    return inside(owners.get(parent), targetDir);
  };
  const forChosen = file => belongsTo(file, chosenDir);
  const localDlss = dlssFiles.filter(file => forChosen(file.path));
  const localUpscalers = upscalerFiles.filter(file => forChosen(file.path));
  const localStreamline = streamlineFiles.filter(file => forChosen(file.path));
  const capabilities = new Map();
  const routeCandidates = exeCandidates.map(exe => {
    const dir = path.dirname(exe.path);
    const key = exe.bitness + ':' + dir;
    if (!capabilities.has(key)) {
      const runtimes = dir === chosenDir ? localDlss : dlssFiles.filter(file => belongsTo(file.path, dir));
      const target = {
        chosen: exe,
        primaryDlss: selectPrimaryDlss(runtimes, exe),
        dlssFiles: runtimes,
        streamlineFiles: dir === chosenDir ? localStreamline : streamlineFiles.filter(file => belongsTo(file.path, dir)),
        upscalerFiles: dir === chosenDir ? localUpscalers : upscalerFiles.filter(file => belongsTo(file.path, dir)),
        install,
      };
      const optiFgInputs = exe.bitness === 64 ? [...new Set([...runtimes, ...target.upscalerFiles]
        .filter(file => file.optiFgDx12Input && !managerFiles.has(fileKey(file.rel)))
        .map(file => file.optiFgDx12Input))] : [];
      const gameNgx = exe.bitness === 64 ? [...runtimes,...target.streamlineFiles].filter(file => !managerFiles.has(fileKey(file.rel))) : [];
      const gameUpscalers = target.upscalerFiles.filter(file => exe.bitness === 64 && !managerFiles.has(fileKey(file.rel)));
      const hasNativeDlssFg = installRoutes.nativeFgPresent(target, 'dlss');
      const nativeFsrFg = installRoutes.nativeFgPresent(target, 'fsr');
      const nativeXessFg = installRoutes.nativeFgPresent(target, 'xess');
      const nativeGroups = require('./sm86-native').available(target);
      capabilities.set(key, {
        sm86NativeKinds:Object.keys(nativeGroups).filter(kind=>nativeGroups[kind].length),
        hasNativeDlss: installRoutes.nativeDlssPresent(target),
        hasNativeUpscaler: installRoutes.nativeUpscalerPresent(target),
        hasXeMfgDx12Upscaler: installRoutes.nativeXeMfgDx12UpscalerPresent(target),
        hasOptiFgDx12Upscaler: optiFgInputs.length > 0,
        optiFgInputs,
        hasGameStreamlineFg:gameNgx.some(file => file.name.toLowerCase() === 'sl.dlss_g.dll' && file.xeMfgNgxDx12 === 'fg'),
        classicFgInputs:[...new Set(gameUpscalers.map(file => file.classicFgInput).filter(Boolean))],
        classicVkUpscalerInputs:[...new Set(gameUpscalers.filter(file => file.xeMfgVkInput).map(file => /^libxess/i.test(file.name) ? 'xess' : 'ffx'))],
        gameDlssgProviders:runtimes.filter(file => file.name.toLowerCase() === 'nvngx_dlssg.dll').map(file => file.path),
        hasXeMfgDlssSrDx12: gameNgx.some(file => file.xeMfgNgxDx12 === 'sr'),
        hasXeMfgDlssSrVk: gameNgx.some(file => file.xeMfgNgxVk === 'sr'),
        hasXeMfgDlssRrDx12: gameNgx.some(file => file.xeMfgNgxDx12 === 'rr'),
        hasXeMfgDlssRrVk: gameNgx.some(file => file.xeMfgNgxVk === 'rr'),
        hasXeMfgDlssFgDx12: gameNgx.some(file => file.xeMfgNgxDx12 === 'fg'),
        hasXeMfgVkUpscaler: installRoutes.nativeXeMfgVkUpscalerPresent(target),
        hasNativeFg: hasNativeDlssFg || nativeFsrFg || nativeXessFg || installRoutes.nativeFgPresent(target, 'fsr-combined'),
        hasNativeDlssFg, nativeFsrFg, nativeXessFg,
      });
    }
    // Two renderers in one directory can import different OptiScaler proxies.
    const rootOptiConfig = fs.existsSync(path.join(dir,'OptiScaler.ini'));
    const hasOptiScalerConfig = rootOptiConfig || fs.existsSync(path.join(dir,'OptiScaler','OptiScaler.ini'));
    const examineHost = exe.bitness === 64 && rootOptiConfig;
    const hostInfo = examineHost ? require('./xemfg-optiscaler').hostFile(exe.path) : null;
    const xeMfgOptiHost = hostInfo?.support || null;
    const optiFgHost = examineHost && !xeMfgOptiHost && require('./optifg').detectHost(exe.path);
    return { ...exe, ...capabilities.get(key), steamMiles:process.platform==='win32' && isSteamMiles(exe.path),
      hasOptiScalerConfig, xeMfgOptiHost, xeMfgHostCurrent:!!hostInfo?.paired, optiFgHost };
  });
  const hookDir = chosen ? path.dirname(chosen.path) : gameDir;
  const indexed = directoryNames.get(hookDir);
  const hookName = name => indexed.names.get(name.toLowerCase()) || name;
  let reshade = inspectReShade(hookDir, indexed && [
    ...RESHADE_HOOKS.map(hookName), ...indexed.asi, hookName('ReShade32.dll'), hookName('ReShade64.dll')
  ]);
  if (!reshade.installed && chosen && installedExe?.path === chosen.path && install?.vulkanLayer &&
      fs.existsSync(install.vulkanLayer.manifest || '')) {
    reshade = {
      installed: true, file: 'Vulkan layer', kind: 'vulkan-layer',
      version: '6.8.0', addonSupport: true
    };
  }

  return {
    gameDir,
    gameName: path.basename(gameDir),
    exeCandidates: routeCandidates,
    chosen: chosen ? routeCandidates.find(exe => exe.path === chosen.path) || chosen : null,
    emulator: chosen ? chosen.emulator : null,
    dlssFiles: localDlss,
    primaryDlss: selectPrimaryDlss(localDlss, chosen),
    streamlineFiles: localStreamline,
    upscalerFiles: localUpscalers,
    addonPresent: addonPaths.filter(forChosen).map(file => path.relative(gameDir, file)).at(-1) || null,
    emptyReason,
    reshade,
    install,
    // A retired manifest whose files are still in the game counts: the button
    // used to go dead in exactly the case where it is needed most (#325).
    hasBackup: fs.existsSync(activeManifest) || require('./file-journal').hasPendingRecovery(gameDir) || Boolean(recoverable)
  };
}

// Browsing the add-on list needs the consumer only. Keep release verification
// in scanSource so every actual installation still checks the payload.
function findSourceAddon(sourceDir) {
  // The native route's consumer, chosen by name. It used to be "the first
  // .addon64 in the folder", and 2.2.5 shipped the multipass consumer,
  // renodx-dlss.addon64, at the root where it sorts ahead of
  // renodx-dlss5.addon64 - so every native install became a multipass one. The
  // multipass file is never this: it has its own route and its own path.
  for (const dir of [sourceDir, path.join(sourceDir, 'streamline')]) {
    try {
      const files = fs.readdirSync(dir).filter((f) => /\.addon64$/i.test(f) && !/^renodx-dlss\.addon64$/i.test(f));
      const found = files.find((f) => /^renodx-dlss5\.addon64$/i.test(f)) || files[0];
      if (found) return path.join(dir, found);
    } catch {}
  }
  // A 2.2.5 payload carries only the multipass file at its root. The ordinary
  // consumer is still there: the same verified file the Feeder route installs.
  const hostConsumer = path.join(sourceDir, 'feeder', 'host64', 'renodx-dlss5.addon64');
  return fs.existsSync(hostConsumer) ? hostConsumer : null;
}

// Validates the folder holding the new DLSS 5 payload (streamline\ + addon).
function scanSource(sourceDir) {
  const streamlineDir = fs.existsSync(path.join(sourceDir, 'streamline'))
    ? path.join(sourceDir, 'streamline')
    : sourceDir;
  let files;
  try {
    files = fs.readdirSync(streamlineDir).filter((f) => DLSS_FILE.test(f) || STREAMLINE_FILE.test(f));
  } catch {
    return { ok: false, reason: 'sourceMissing' };
  }
  const addon = findSourceAddon(sourceDir);
  const feederDir = path.join(sourceDir, 'feeder');
  const payload = files.map((name) => ({
    name,
    path: path.join(streamlineDir, name),
    version: pe.getFileVersion(path.join(streamlineDir, name))
  }));

  const nr = payload.find((f) => /^nvngx_dlssnr\.dll$/i.test(f.name));
  const feeder = {
    version: feederRelease.version,
    addon64: path.join(feederDir, 'dlss5-feed.addon64'),
    addon32: path.join(feederDir, 'dlss5-feed.addon32'),
    host64: path.join(feederDir, 'dlss5-feed-host64.exe'),
    feedShader: path.join(feederDir, 'reshade-shaders', 'Shaders', 'DLSS5_Feed.fx'),
    shaderRoot: path.join(feederDir, 'reshade-shaders'),
    hostAddon: path.join(feederDir, 'host64', 'renodx-dlss5.addon64'),
    // ShortFuse's DLSS Tool build, carrying the multipass control (#251).
    // Optional: a payload built without it simply does not offer the route.
    multipassAddon: path.join(feederDir, 'host64', 'renodx-dlss.addon64'),
    dgVoodooDir: path.join(feederDir, 'dgvoodoo'),
    preloader32: path.join(sourceDir, 'enhanced', 'zh-cn', 'winmm.dll'),
    vulkanLayerDir: path.join(sourceDir, 'reshade-vulkan'),
    // Feeder's interop layer, one folder per architecture, copied beside a
    // Vulkan game so it can be launched with the layer when needed.
    feedLayer64: path.join(feederDir, 'layer-x64'),
    feedLayer32: path.join(feederDir, 'layer-x86')
  };
  feeder.releaseVerified = Object.entries(feederRelease.hashes).every(([rel, expected]) => {
    try {
      return crypto.createHash('sha256').update(fs.readFileSync(path.join(feederDir, rel))).digest('hex') === expected;
    } catch { return false; }
  });
  feeder.ok32 = [feeder.addon32, feeder.host64, feeder.feedShader, feeder.hostAddon]
    .concat([
      path.join(feeder.shaderRoot, 'Shaders', 'vort_Motion.fx'),
      path.join(feeder.shaderRoot, 'Shaders', 'ReShade.fxh'),
      path.join(feeder.shaderRoot, 'Shaders', 'ReShadeUI.fxh'),
      path.join(feeder.shaderRoot, 'Shaders', 'Includes', 'vort_Defs.fxh'),
      path.join(feeder.shaderRoot, 'Textures', 'vort_BlueNoise.png')
    ]).every((file) => fs.existsSync(file));
  feeder.ok64 = [feeder.addon64, feeder.feedShader, feeder.hostAddon]
    .concat([
      path.join(feeder.shaderRoot, 'Shaders', 'vort_Motion.fx'),
      path.join(feeder.shaderRoot, 'Shaders', 'ReShade.fxh'),
      path.join(feeder.shaderRoot, 'Shaders', 'ReShadeUI.fxh')
    ]).every((file) => fs.existsSync(file));
  feeder.vulkanOk = ['ReShade64.dll', 'ReShade64.json', 'ReShade32.dll', 'ReShade32.json']
    .every((name) => fs.existsSync(path.join(feeder.vulkanLayerDir, name)));
  feeder.ok32 = feeder.ok32 && feeder.releaseVerified;
  feeder.ok64 = feeder.ok64 && feeder.releaseVerified;
  feeder.ok = feeder.ok32 && feeder.ok64;
  return {
    ok: payload.length > 0,
    reason: payload.length ? null : 'sourceEmpty',
    dir: streamlineDir,
    payloadRoot:sourceDir,
    addon,
    payload,
    // The add-on refuses to run without nvngx_dlssnr.dll beside it.
    hasNeuralRendering: Boolean(nr),
    feeder,
    dlssVersion: (payload.find((f) => /^nvngx_dlss\.dll$/i.test(f.name)) || {}).version || null
  };
}

module.exports = {
  scanGame, scanSource, findSourceAddon, walk, selectPrimaryDlss, xboxExecutables, playableRoleScore, inspectReShade, installedReShadeProxy,
  isVulkanWrapper, vulkanWrapperBeside, isDlss1xVersion,
  gameApiProfile, rdr2Renderer, rdr2SettingsFiles
};
