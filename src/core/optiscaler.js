'use strict';

const fs = require('./preview-fs').fs;
const replaceFile = require('./replace-file');
const path = require('path');
const {unpack} = require('./component-archive');
const pe = require('./pe');
const ini = require('./feeder-config');
const { cached, digest, downloadRuntimeFile, fetchBytes, fetchVerified } = require('./runtime-components');
const { safePath, guardedWrite } = require('./file-journal');
const { getOptiBuild, optiBuildIdFor } = require('../shared/optiscaler-builds');
const distribution = require('./optiscaler-0997.json');
const distribution0100 = require('./optiscaler-0100.json');
const upstream = require('./optiscaler-shyvortex.json');
const translated01010 = require('./optiscaler-01010-rtxfg.json');
const translated01011 = require('./optiscaler-01011-rtxfg.json');
const translated01016 = require('./optiscaler-01016-rtxfg.json');
// More than one pinned build, because upgrading one broke a game and there was
// no way back: No Man's Sky runs on 0.1.1.5 and crashes on 0.2.0-patch1, and
// the only cure anybody had was to keep an old copy of the whole app (#238).
//
// This is not the "put your own DLL in the components folder" that #191 asked
// for and that the folder deliberately refuses. Every entry here is pinned by
// URL and by digest exactly as the single one was; there is simply more than
// one, and a game may name it. Nothing unverified becomes installable.
//
// Two lineages, not one line of versions. Dagherbou's build reaches the model
// through a small forwarder DLL and carries its own colour work - the highlight
// proxy, multi-point exposure calibration, the game's live exposure. wilsjo2's
// pre-SR fork runs the model before the upscaler with independent controls per
// pass, squeezes the periphery to spend less on it, and rebuilds lighting and
// colour when the model runs below 100%; it opens the runtime directly, so it
// has no forwarder at all - and a leftover one from the other build stops its
// pass without saying so, which is why installing it clears one away. The build
// pinned here is the DLSS5-Feeder author's fork of it, which fixes what the
// model is handed below 100% and the motion-vector scale in games that upscale,
// the two things that made every resolution under 100% flicker.
const FORWARDED = Object.freeze({
  forwarder: 'nvngx.dll_dlssnr.dll',
  notes: 'READ ME - DLSS Neural Rendering.txt',
  licenses: Object.freeze(['DirectX_LICENSE.txt', 'FidelityFX_v2_LICENSE.md', 'RenoDX_ATTRIBUTION.txt', 'XeSS_LICENSE.txt'])
});
const DIRECT = Object.freeze({
  forwarder: null,
  notes: 'INSTALL-DLSSNR.md',
  // Its GPL text rides in the archive rather than being fetched beside it.
  gpl: 'LICENSE',
  licenses: Object.freeze(['DirectX_LICENSE.txt', 'FidelityFX_v1_LICENSE.md', 'FidelityFX_v2_LICENSE.md',
    'PeripheralWarp_LICENSE.txt', 'RenoDX_ATTRIBUTION.txt', 'XeSS_LICENSE.txt'])
});
function releaseMeta(id, { explicitOptionalUpdate = false } = {}) {
  const meta = getOptiBuild(id);
  if (!meta) throw fail('errOptiPayload', '未登记的 OptiScaler 构建：' + id);
  return {
    version: meta.id,
    ...(meta.label ? { label: meta.label } : {}),
    ...(explicitOptionalUpdate || meta.optionalUpdate ? { optionalUpdate: meta.optionalUpdate } : {}),
    ...(meta.optionalModel ? { optionalModel: true } : {}),
    ...(meta.capabilities.nativeVulkanNr ? { nativeVulkanNr: true } : {})
  };
}
const RELEASES = Object.freeze([
  Object.freeze({
    ...releaseMeta('0.2.0-patch1'),
    size: 130480693,
    host: {size:25863680, sha256:'114a1d18e79d90a011406b9467b4b6dc4d4948487c4b30289311def311174bce'},
    forwarder: {size:114688, sha256:'17cf51d25d142d0be15fcac945cc928c37849a1cb61011cb9c742d72df86647c'},
    url: 'https://github.com/Dagherbou/OptiScaler_DLSSNR/releases/download/v0.2.0-patch1/OptiScaler-DLSSNR-v0.2.0-onimusha-fix.zip',
    sha256: '5db547216fa8a7dbd8ab0a193da1e3bce0ea4bd71f91189afa4ed2ede8bb9561',
    licenseUrl: 'https://raw.githubusercontent.com/Dagherbou/OptiScaler_DLSSNR/393e070/LICENSE',
    licenseHash: '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986',
    layout: FORWARDED
  }),
  // The original builds include private Streamline files and explicitly retire
  // the old forwarder. Older version IDs already belong to signed distributions.
  ...upstream.releases.map(({version,files:unique,...archive})=>{
    const files=[...upstream.common,...unique];
    const id=optiBuildIdFor('shyvortex-presr',version);
    return Object.freeze({...archive,...releaseMeta(id,{explicitOptionalUpdate:true}),
      host:files.find(file=>file.path==='OptiScaler.dll'),
      layout:{files,streamline:{embedded:true,files:files.filter(f=>f.path.startsWith('OptiScaler/streamline/'))}}
    });
  }),
  // The pre-SR multipass fork, pinned at the Feeder author's fixed build.
  Object.freeze({
    ...releaseMeta('0.8.92-presr'),
    size: 130482960,
    host: {size:26477568, sha256:'696308c0af61800124dcf59fb0cc131372024d275e2cdf8500e5b28dd9e494a7'},
    url: 'https://github.com/jlrouzies-fr/OptiScaler-DLSSNR-PreSR-Multipass/releases/download/v0.8.92/OptiScaler-NR-v0.8.92.zip',
    sha256: '9605352af2378eeb5ef96aedf69c648b36152eea40a388cb5413ca6a408bf728',
    layout: DIRECT
  }),
  Object.freeze({
    ...releaseMeta('0.9.97'),
    url:'https://github.com/pandaligx/RTX-FG-Manager/releases/download/payloads/optiscaler-nr-0.9.97-base-78b7437958e2.zip',
    sha256:'78b7437958e2493a613da09edfd73b9cff0cd165a78d939975fbf18361ede353',size:175575365,
    host:distribution.files.find(file=>file.path==='dxgi.dll'),
    layout:{files:[...distribution.files,...distribution.streamline.files],streamline:distribution.streamline}
  }),
  Object.freeze({
    ...releaseMeta('0.10.0'),
    url:'https://github.com/pandaligx/RTX-FG-Manager/releases/download/payloads/optiscaler-nr-0.10.0-base-5f3016a8998d.zip',
    sha256:'5f3016a8998dadfe65414eacd749291a85ec786e712cac72601aaa16def2b096',size:175551372,
    host:distribution0100.files.find(file=>file.path==='dxgi.dll'),
    layout:{files:[...distribution0100.files,...distribution.streamline.files],streamline:distribution.streamline}
  }),
  Object.freeze({
    ...releaseMeta('0.10.16+rtxfg'),
    url:'https://github.com/pandaligx/RTX-FG-Manager/releases/download/payloads/optiscaler-nr-0.10.16-base-fb6e21051017.zip',
    sha256:'fb6e210510178ba1eaa38bfb15c1cc6ddacb493105754815652fa0eda4dcbb5e',size:181411578,
    host:translated01016.files.find(file=>file.path==='dxgi.dll'),
    layout:{files:[...translated01016.files,...distribution.streamline.files],streamline:distribution.streamline}
  }),
  Object.freeze({
    ...releaseMeta('0.10.11+rtxfg'),
    url:'https://github.com/pandaligx/RTX-FG-Manager/releases/download/payloads/optiscaler-nr-0.10.11-base-f132bbcaf1e7.zip',
    sha256:'f132bbcaf1e714dcb98f034d73b4f63be0c4c9786cdda4e93fd1bbeb25f909c4',size:181258188,
    host:translated01011.files.find(file=>file.path==='dxgi.dll'),
    layout:{files:[...translated01011.files,...distribution.streamline.files],streamline:distribution.streamline}
  }),
  Object.freeze({
    ...releaseMeta('0.10.10+rtxfg'),
    url:'https://github.com/pandaligx/RTX-FG-Manager/releases/download/payloads/optiscaler-nr-0.10.10-base-4127c43edb1f.zip',
    sha256:'4127c43edb1f43409b53d6c933d649ec25104c9f5b53e8351b08c8bdba7665f7',size:178766224,
    host:translated01010.files.find(file=>file.path==='dxgi.dll'),
    layout:{files:[...translated01010.files,...distribution.streamline.files],streamline:distribution.streamline}
  }),
  // What 2.2.1 shipped. Same archive layout, so it satisfies the same
  // validation; kept for the titles the newer build regressed on.
  Object.freeze({
    ...releaseMeta('0.1.1.5-dlssnr'),
    size: 130410246,
    host: {size:25712640, sha256:'365fd117fdcceedc9a75311243c0a3ef06d54252420547947d5782595aa35294'},
    forwarder: {size:108032, sha256:'528591737f2c049d1c88b42aa0a48398e3795d92ee786be3325879c89aa4d3ae'},
    url: 'https://github.com/Dagherbou/OptiScaler_DLSSNR/releases/download/v0.1.1.5-dlssnr/OptiScaler-DLSSNR-v0.1.1.5-dlssnr.zip',
    sha256: '735b10b4077bc187ba4d07d607e864349aca386344c6126aba61ced746d27ece',
    licenseUrl: 'https://raw.githubusercontent.com/Dagherbou/OptiScaler_DLSSNR/393e070/LICENSE',
    licenseHash: '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986',
    layout: FORWARDED
  })
]);
const RELEASE = RELEASES[0];
// An unknown name resolves to the current build rather than failing: a state
// file naming a version this app no longer carries must not stop an install.
function releases(root) { return [...RELEASES,...require('./component-patches').index(root).releases.values()]; }
function releaseFor(version,root) {
  const known=RELEASES.find(r=>r.version===version);
  if (known) return known;
  if (typeof version==='string' && version.includes('+nf.')) {
    const release=require('./component-patches').index(root).releases.get(version);
    if (!release) throw fail('errOptiPayload','找不到此构建的核验记录，请在组件页重新校验。');
    return release;
  }
  return RELEASE;
}
function libraryArchive(cacheRoot,release) {
  const {ComponentLibrary,safe}=require('./component-library');
  const library=new ComponentLibrary(cacheRoot);
  for (const pkg of library.catalog().packages) {
    if (pkg.component!=='optiscaler') continue;
    const entry=pkg.files.find(f=>f.sha256===release.sha256 && f.size===release.size && /\.zip$/i.test(f.rel));
    if (entry && library.cacheStamp(pkg)) return safe(library.directory(pkg),entry.rel);
  }
  return null;
}
// The game picker checks every build at once. Read the component catalog
// once per request and never use these inexpensive stamps for deployment.
function buildAvailability(cacheRoot, { candidates = [], withdrawn = new Set() } = {}) {
  const {ComponentLibrary}=require('./component-library');
  const library=new ComponentLibrary(cacheRoot);
  const archives=new Map();
  for (const pkg of library.catalog().packages) {
    if (pkg.component!=='optiscaler') continue;
    const cached=Boolean(library.cacheStamp(pkg));
    for (const file of pkg.files) {
      if (!/\.zip$/i.test(file.rel)) continue;
      const previous=archives.get(file.sha256);
      archives.set(file.sha256, {cached:cached || !!previous?.cached,
        withdrawn:withdrawn.has(pkg.id) && previous?.withdrawn !== false});
    }
  }
  return releases(cacheRoot).map(release=>{
    const records=candidates.filter(row=>row.sha256===release.sha256);
    const archive=archives.get(release.sha256);
    return {release, cached:isBuildCached(cacheRoot,release,!!archive?.cached),
      withdrawn:!!archive?.withdrawn && !records.some(row=>!row.stale && !row.prerelease),
      stale:records.length>0 && records.every(row=>row.stale),
      prerelease:records.length>0 && records.every(row=>row.prerelease)};
  });
}
function isBuildCached(cacheRoot, release, hasArchive) {
  if (!cacheRoot || !release) return false;
  const base=path.join(cacheRoot,'components','OptiScaler-'+release.version);
  const archive=fs.lstatSync(base+'.zip',{throwIfNoEntry:false});
  // This inexpensive availability check is for the picker. Preview and
  // confirmation verify the archive, companion runtime and deployed files.
  return Boolean((archive?.isFile() && archive.size===release.size && fs.existsSync(path.join(base,'.preview-proof.json'))) || (hasArchive ?? libraryArchive(cacheRoot,release)));
}
function availableBuilds(cacheRoot,current,installedVersion) {
  return releases(cacheRoot).filter(release=>{
    if (!release.optionalUpdate || release.version===current || release.version===installedVersion) return true;
    return isBuildCached(cacheRoot,release);
  }).map(release=>({version:release.version,label:release.label || release.version}));
}
const LIBRARIES = [
  'libxess.dll', 'libxess_dx11.dll', 'libxess_fg.dll', 'libxell.dll',
  'amd_fidelityfx_vk.dll', 'amd_fidelityfx_upscaler_dx12.dll',
  'amd_fidelityfx_loader_dx12.dll', 'amd_fidelityfx_framegeneration_dx12.dll',
  'D3D12_OptiScaler/D3D12Core.dll'
];
// The GPL text is written under one name whichever build supplied it.
const GPL_AS = 'OptiScaler/licenses/LICENSE.GPL-3.0.txt';
function fail(code, message = code) { return Object.assign(new Error(message), { code }); }
const inputKeys = {
  dlss:['EnableDlssInputs'], xess:['EnableXeSSInputs'], ffx:['EnableFfxInputs','UseFfxInputs'],
  fsr2:['EnableFsr2Inputs','UseFsr2Inputs'], fsr3:['EnableFsr3Inputs','UseFsr3Inputs']
};
const nrConfigKeys = {dlssnr:['enabled'], processfilter:['targetprocessname','processexclusionlist'],
  inputs:[...Object.values(inputKeys).flat().map(key => key.toLowerCase()),'usefsr2dx11inputs','usefsr2vulkaninputs'],
  upscalers:['dx11upscaler','vulkanupscaler']};
// The paired builds document Enabled=auto as false.
const disabled = value => /^(?:false|auto|0)$/i.test(value);
function validModel(file) {
  return pe.getBitness(file,{dllOnly:true}) === 64 && pe.matchesNvidiaFeature(file,'nr') &&
    require('./neural-models').inspectNeuralModelBinary(file).valid;
}
function hostConfig(exePath, api, receipt) {
  try {
    const {matches,configText,acceptsProcess} = require('./xemfg-optiscaler');
    const dir = path.dirname(exePath), cached = !require('./preview-fs').active();
    const hook = String(receipt.hook || '').toLowerCase();
    if (!['dxgi.dll','winmm.dll'].includes(hook) || (api && hook !== hookFor(api))) return false;
    const host = safePath(dir,hook);
    // An old receipt without a build can still identify the exact installed
    // release. An explicitly different build must not inherit its status.
    const legacy = receipt.version == null || receipt.version === '';
    const release = releases().find(r => (legacy || r.version === receipt.version) && matches(host,r.host,cached));
    if (!release) return false;
    if (release.layout.streamline && !release.layout.streamline.files.every(file =>
      matches(safePath(dir,file.path),file,cached))) return false;
    const forwarder = safePath(dir,FORWARDED.forwarder);
    if (release.forwarder ? !matches(forwarder,release.forwarder,cached) : fs.existsSync(forwarder)) return false;
    const config = configText(safePath(dir,'OptiScaler.ini'),nrConfigKeys);
    if (!config || !/^\s*\[(?:DlssNr|Upscalers|FrameGen|ProcessFilter|Plugins)\]\s*$/im.test(config) || !acceptsProcess(config,exePath)) return false;
    return {config, release};
  } catch { return false; }
}
function installed(exePath, api, receipt) {
  const host = hostConfig(exePath,api,receipt);
  if (!host) return false;
  const enabled = ini.getIni(host.config,'DlssNr','Enabled');
  if (enabled === null || disabled(enabled)) return true;
  try { return enabled.toLowerCase() === 'true' && validModel(safePath(path.dirname(exePath),'nvngx_dlssnr.dll')); }
  catch { return false; }
}
function dx11Inputs(scan) {
  const managed = new Set((scan.install?.added || []).map(rel => path.normalize(rel).toLowerCase()));
  const types = [];
  for (const file of [...scan.dlssFiles,...scan.upscalerFiles]) {
    if (file.bitness !== 64 || file.featureMismatch || managed.has(path.normalize(file.rel).toLowerCase())) continue;
    const name = file.name.toLowerCase();
    if (name === 'nvngx_dlss.dll' && !/^1\./.test(file.version || '') &&
        pe.hasExports(file.path,['NVSDK_NGX_D3D11_CreateFeature','NVSDK_NGX_D3D11_EvaluateFeature','NVSDK_NGX_D3D11_ReleaseFeature'])) types.push('dlss');
    if (name === 'libxess_dx11.dll' && pe.hasExports(file.path,['xessD3D11CreateContext','xessD3D11Init','xessD3D11Execute'])) types.push('xess');
  }
  return types;
}
function supportsNrOutput(field, value, release) {
  const output = value?.toLowerCase() || 'auto';
  if (field === 'Dx11Upscaler') return ['dlss_12','xess_12','fsr21_12','fsr22_12','ffx_12'].includes(output);
  if (['ffx_12','fsr21_12','fsr22_12'].includes(output)) return true;
  if (output === 'dlss_12') return getOptiBuild(release.version)?.capabilities.dlss12VulkanBridge === true;
  // The post-upscale Vulkan pass and the pre-SR native Vulkan pass arrive
  // after 0.1.1.5. That release evaluates NR in its D3D12 bridge.
  return !!release.nativeVulkanNr && ['auto','dlss','fsr21','fsr22','ffx','xess'].includes(output);
}
function assertNeuralTarget(scan, manifest) {
  const target = scan.chosen;
  const host = target && scan.install?.exe && path.relative(path.resolve(scan.gameDir,scan.install.exe),target.path) === '' &&
    hostConfig(target.path,target.api,manifest.optiscaler);
  if (!host) throw fail('errOptiPayload','当前游戏程序的 OptiScaler 宿主、配套文件或配置已变化，请重新应用安装方式。');
  const {config,release} = host;
  const api = target.api === 'vulkan' ? 'vulkan' : target.api === 'dxgi' ? target.apiLabel : null;
  let types = [];
  if (target.bitness === 64 && !target.emulator) {
    if (api === 'DirectX 12') types = target.optiFgInputs || [];
    if (api === 'DirectX 11') types = dx11Inputs(scan);
    if (api === 'vulkan') types = [...(target.classicVkUpscalerInputs || []), ...(target.hasXeMfgDlssSrVk ? ['dlss'] : [])];
  }
  const bridge = api === 'DirectX 11' ? 'Dx11Upscaler' : api === 'vulkan' ? 'VulkanUpscaler' : null;
  if (bridge && !supportsNrOutput(bridge,ini.getIni(config,'Upscalers',bridge),release))
    throw fail('errOptiPayload','当前 OptiScaler 的超分输出不能在所选渲染接口上运行神经渲染。');
  const enabled = kind => inputKeys[kind]?.every(key => ini.getIni(config,'Inputs',key)?.toLowerCase() !== 'false') &&
    (kind !== 'fsr2' || ['UseFsr2Dx11Inputs','UseFsr2VulkanInputs'].every(key => ini.getIni(config,'Inputs',key)?.toLowerCase() !== 'true'));
  if (!types.some(enabled)) throw fail('errOptiNeedsDlss','当前游戏程序和渲染接口缺少已启用的 OptiScaler 超分输入。');
}
function validatePayload(root, release = RELEASE) {
  const layout = release.layout;
  const {matches} = require('./xemfg-optiscaler'), cached = !require('./preview-fs').active();
  if (layout.files) {
    if (!layout.files.every(file => matches(safePath(root,file.path),file,cached))) throw fail('errOptiPayload');
    return;
  }
  if (!matches(safePath(root,'OptiScaler.dll'),release.host,cached) ||
      (release.forwarder && !matches(safePath(root,layout.forwarder),release.forwarder,cached))) throw fail('errOptiPayload');
  for (const name of LIBRARIES) {
    if (pe.getBitness(safePath(root, 'OptiScaler/' + name),{dllOnly:true}) !== 64) throw fail('errOptiPayload');
  }
  for (const rel of ['OptiScaler.ini', layout.notes, layout.gpl, ...layout.licenses.map(f => 'Licenses/' + f)].filter(Boolean)) {
    const file = safePath(root, rel);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw fail('errOptiPayload');
  }
}
// Cache files live outside the simulated game tree. Reuse verification only
// within this dry run; confirmation receives its own independent simulation.
const verifiedPreviews = new WeakMap();
async function verifyCache(base, release, mode) {
  const state = require('./preview-fs').active();
  const key = base + '/' + release.sha256;
  if (state && verifiedPreviews.get(state)?.has(key)) return true;
  const {Worker} = require('node:worker_threads');
  const valid = await new Promise((resolve,reject) => {
    const worker = new Worker(path.join(__dirname,'optiscaler-verify-worker.js'),{workerData:{base,release,mode}});
    worker.once('message',result=>result.error ? reject(fail('errOptiPayload',result.error)) : resolve(result.valid));
    worker.once('error',reject);
    worker.once('exit',code=>reject(Error('OptiScaler verification worker exited: '+code)));
  });
  if (valid && state && mode === 'cache') {
    if (!verifiedPreviews.has(state)) verifiedPreviews.set(state,new Set());
    verifiedPreviews.get(state).add(key);
  }
  return valid;
}
const preparations = new Map();
async function ensureOptiScaler(cacheRoot, version, signal, options = {}) {
  const release = options.checkedRelease || releaseFor(version,cacheRoot);
  const base = path.join(path.resolve(cacheRoot), 'components', `OptiScaler-${release.version}`);
  if (require('./preview-fs').active()) {
    if (await verifyCache(base,release,'cache')) return base;
    require('./preview-fs').external('需要先准备 OptiScaler 缓存（不会修改游戏）', 'optiscaler:' + release.version);
  }
  // Serialize writers to this build. Each caller retains its own cancellation signal.
  const previous = preparations.get(base);
  const pending = (async () => {
    await previous?.catch(()=>{});
    signal?.throwIfAborted();
    if (release.layout.files && await verifyCache(base,release,'cache')) return base;
    return prepareOptiScaler(cacheRoot,base,release,signal,options);
  })();
  preparations.set(base,pending);
  try { return await pending; }
  finally { if (preparations.get(base) === pending) preparations.delete(base); }
}
async function prepareOptiScaler(cacheRoot,base,release,signal,options) {
  const archive = base + '.zip';
  if (!await verifyCache(base,release,'archive')) {
    const source=options.archiveSource || libraryArchive(cacheRoot,release);
    if (source) {
      const temp=archive+'.'+require('node:crypto').randomUUID()+'.tmp';
      await fs.promises.mkdir(path.dirname(archive),{recursive:true});
      try {
        await fs.promises.copyFile(source,temp);
        if (await require('./component-library').digest(temp)!==release.sha256) throw fail('errOptiPayload');
        signal?.throwIfAborted();
        await require('./publish-file')(temp,archive);
      } finally { await fs.promises.rm(temp,{force:true}); }
    } else await downloadRuntimeFile(release, archive, cacheRoot, signal, options);
  }
  // Rebuild from the verified archive before deployment. Copy an
  // explicit file list, not unknown files that may have appeared in the cache.
  signal?.throwIfAborted();
  await unpack(archive,base,signal);
  const companion=release.layout.streamline;
  if (companion && !companion.embedded)
    await require('./optiscaler-streamline').prepare(cacheRoot,base,companion,signal,options);
  // One build publishes its licence beside the archive; the other carries it
  // inside. Either way what reaches the game is verified bytes.
  if (release.licenseUrl) {
    const license = path.join(base, 'OptiScaler-GPL-3.0.txt');
    if (!cached(license, release.licenseHash)) {
      try {
        await downloadRuntimeFile({url:release.licenseUrl, sha256:release.licenseHash, size:35149},
          license, cacheRoot, signal, options);
      } catch (error) {
        signal?.throwIfAborted();
        if (error.code && error.code !== 'componentNetwork') throw error;
        const api = 'https://api.github.com/repos/Dagherbou/OptiScaler_DLSSNR/contents/LICENSE?ref=393e070';
        await fetchVerified(api, release.licenseHash, license, {signal,
          fetchBytes:(url, abort) => fetchBytes(url, abort, {Accept:'application/vnd.github.raw+json'})});
      }
    }
  }
  await verifyCache(base,release,'prepare');
  return base;
}
function hookFor(api) { return api === 'vulkan' ? 'winmm.dll' : 'dxgi.dll'; }
const sm86Config = distribution.files.find(file => file.path.endsWith('/dlssg_sm86.ini'));
function sm86ConfigRel(manifest) {
  return path.join(path.dirname(manifest.game.exe),sm86Config.path);
}
function preserveTunedConfig(gameDir, manifest, {checkingArchive = false} = {}) {
  const release = releases().find(item=>item.version===manifest.optiscaler?.version);
  const configFile = release?.layout.files?.find(file=>file.path===sm86Config.path);
  if (!configFile) return manifest;
  const rel = sm86ConfigRel(manifest);
  if (!manifest.added.includes(rel)) return manifest;
  // An editable INI alone cannot prove a retired installation is still live,
  // even if the user has since reset its contents to the distributed defaults.
  if (!checkingArchive) {
    const file = safePath(gameDir,rel);
    if (!fs.existsSync(file) || cached(file,configFile.sha256)) return manifest;
  }
  return {...manifest, added:manifest.added.filter(item=>item!==rel)};
}
function checkForwarder(gameDir, exeDir, manifest, restoring = false) {
  const file = safePath(gameDir,path.relative(gameDir,path.join(exeDir,FORWARDED.forwarder)));
  if (!fs.existsSync(file)) return;
  const rel = path.relative(gameDir,file);
  const owned = manifest?.added?.includes(rel) || manifest?.replaced?.some(item=>item.rel===rel);
  if (restoring && !owned) return;
  const previous = RELEASES.find(build=>build.version===manifest?.optiscaler?.version);
  if (!owned || !previous?.forwarder || !cached(file,previous.forwarder.sha256))
    throw fail('errOptiConflict','OptiScaler 配套文件与所选构建不符：'+rel);
  return previous.forwarder.sha256;
}
function assertOwnedFiles(gameDir, manifest) {
  if (manifest.optiscaler)
    checkForwarder(gameDir,path.dirname(safePath(gameDir,manifest.game.exe)),manifest,true);
  const files = manifest.optiscaler?.fixedFiles;
  if (!files) return;
  const managed = new Set([...manifest.added,...manifest.replaced.map(row=>row.rel)]);
  for (const [rel,sha256] of Object.entries(files)) {
    if (!managed.has(rel) || rel === sm86ConfigRel(manifest)) continue;
    const file = safePath(gameDir,rel);
    if (fs.existsSync(file) && !cached(file,sha256)) throw fail('errOptiConflict','OptiScaler 配套文件已被修改：'+rel);
  }
}
function configure(text, target) {
  let out = text;
  for (const [section, key, value] of [
    ['DlssNr', 'Enabled', target.neuralOff ? 'false' : 'true'], ['Log', 'LogToFile', 'true'], ['Log', 'LogLevel', '2'],
    ['Spoofing', 'Dxgi', 'false'], ['Plugins', 'LoadAsiPlugins', target.keepAsi ? 'true' : 'false'],
    ['ProcessFilter', 'TargetProcessName', path.basename(target.exePath)]
  ]) out = ini.setIni(out, section, key, value);
  // Keep a supported custom backend. A game may change API via launch arguments.
  for (const field of ['Dx12Upscaler', 'Dx11Upscaler', 'VulkanUpscaler']) {
    const current = ini.getIni(out, 'Upscalers', field);
    const bridge = field !== 'Dx12Upscaler';
    if (!current || current === 'auto' || (bridge && !supportsNrOutput(field,current,releaseFor(target.optiVersion)))) {
      out = ini.setIni(out, 'Upscalers', field, bridge ? 'ffx_12' : 'dlss');
    }
  }
  return out;
}
function copyPlan(root, api, release = RELEASE) {
  const layout = release.layout;
  if (layout.files) return layout.files.filter(file=>file.path!=='OptiScaler.ini').map(file=>({
    from:safePath(root,file.path),to:file.path===release.host.path ? hookFor(api) : file.to || file.path, fingerprint:file
  }));
  return [
    ['OptiScaler.dll', hookFor(api)],
    ...(layout.forwarder ? [[layout.forwarder, layout.forwarder]] : []),
    ...LIBRARIES.map(f => ['OptiScaler/' + f, 'OptiScaler/' + f]),
    ...layout.licenses.map(f => ['Licenses/' + f, 'OptiScaler/licenses/' + f]),
    [layout.gpl || 'OptiScaler-GPL-3.0.txt', GPL_AS],
    [layout.notes, 'OptiScaler/README-DLSSNR.txt']
  ].map(([from, to]) => ({ from: safePath(root, from), to }));
}
function checkConflicts(gameDir, exePath, manifest, api, release = RELEASE) {
  // Inspect the baseline too: switching restores it before installing. Never
  // silently clobber another proxy, OptiScaler install or ASI loader.
  const { originalPath } = require('./apply');
  const exeDir = path.dirname(exePath);
  checkForwarder(gameDir,exeDir,manifest);
  const added = new Set((manifest?.added || []).map(f => f.toLowerCase()));
  const replacements = new Map((manifest?.replaced || []).map(f => [f.rel.toLowerCase(), f]));
  const names = new Set([...fs.readdirSync(exeDir), 'dxgi.dll', 'winmm.dll', 'OptiScaler.ini']);
  const hook = hookFor(api);
  for (const name of names) {
    if (!/^(?:dxgi|winmm|version|dbghelp|dbgcore|d3d12|d3d11|d3d9|opengl32|wininet|winhttp|nvngx|nvapi64|OptiScaler)\.(?:dll|ini|asi)$/i.test(name) && !/\.asi$/i.test(name)) continue;
    const rel = path.relative(gameDir, path.join(exeDir, name));
    if (added.has(rel.toLowerCase())) continue;
    const file = replacements.has(rel.toLowerCase()) ? originalPath(gameDir, manifest, rel) : safePath(gameDir, rel);
    if (!fs.existsSync(file)) continue;
    // A pre-existing ReShade under the selected proxy name can be replaced
    // with a tracked backup. Other proxies require explicit user cleanup.
    if (name.toLowerCase() === hook && pe.versionMentions(file, 'ReShade')) continue;
    // dbghelp/dbgcore are on the list because Ultimate ASI Loader ships under
    // those names - but they are also genuine Windows components that games
    // ship for their own crash reporting. Cyberpunk 2077 carries both, and
    // every OptiScaler install there was refused as "another loader/mod".
    // Microsoft own the real ones; the loaders do not claim to.
    if (/^dbg(?:help|core)\.dll$/i.test(name) && pe.versionMentions(file, 'Microsoft')) continue;
    throw fail('errOptiConflict', `Conflicting pre-existing file: ${path.join(exeDir, name)}. Restore/remove the other mod with its own installer first.`);
  }
  const pluginDir = path.join(exeDir, 'OptiScaler', 'plugins');
  if (fs.existsSync(pluginDir) && fs.readdirSync(pluginDir).some(f => /\.(dll|asi)$/i.test(f) && !added.has(path.relative(gameDir, path.join(pluginDir, f)).toLowerCase()))) throw fail('errOptiConflict', 'Existing OptiScaler plugins need to be removed with their original installer first.');
  for (const name of release.layout.files ? [] : LIBRARIES) {
    const rel = path.relative(gameDir, path.join(exeDir, 'OptiScaler', name));
    if (!added.has(rel.toLowerCase()) && fs.existsSync(safePath(gameDir, rel))) throw fail('errOptiConflict', `Pre-existing OptiScaler component: ${rel}`);
  }
}
// The forwarder belongs to one lineage only. Left beside a build that opens the
// runtime directly, the neural pass quietly does nothing - upstream lists it
// with FinishedPicture and a wrong TargetProcessName as the three settings that
// stop the pass without a word in any log. It is retired the way any replaced
// file is, so Restore originals still puts the game back exactly as it was.
async function retireForwarder(manifest, gameDir, exeDir, expectedBefore, log) {
  const { trackBeforeWrite, saveActiveManifest, assertFileState } = require('./apply');
  const file = path.join(exeDir, FORWARDED.forwarder);
  const rel = await trackBeforeWrite(manifest, gameDir, file, { kind: 'optiscaler', expectedBefore });
  await saveActiveManifest(gameDir, manifest);
  await assertFileState(gameDir, file, expectedBefore);
  await replaceFile.makeWritable(file).catch(() => {});
  await assertFileState(gameDir, file, expectedBefore);
  await guardedWrite(gameDir, file, () => fs.promises.unlink(file));
  log({ code: 'forwarderRetired', params: { rel } });
}
async function install(config, log) {
  const { beginManifest, copyTracked, writeTracked, saveActiveManifest, assertFileState } = require('./apply');
  const { gameDir, exePath, api, optiRoot, source } = config;
  // Which build this game asked for. #238 gave every game its own choice, and
  // the manifest recorded the default no matter what was installed.
  const release = releaseFor(config.optiVersion,config.userDataDir);
  const exeDir = path.dirname(exePath), model = safePath(exeDir,'nvngx_dlssnr.dll');
  const file = safePath(exeDir,'OptiScaler.ini');
  const configBefore = fs.existsSync(file) ? digest(file) : null;
  const plan = copyPlan(optiRoot, api, release);
  // Bind the hook and legacy destinations before cache verification or the first copy.
  // Other pinned files can only be reused unchanged or created in a vacant slot.
  await Promise.all(plan.map(async item => {
    item.expectedBefore = null;
    if (item.fingerprint && item.to !== hookFor(api)) return;
    const dest = safePath(exeDir, item.to);
    if (fs.existsSync(dest)) item.expectedBefore = await require('./component-deploy').digest(dest);
  }));
  await verifyCache(optiRoot,release,'payload');
  const manifest = beginManifest(gameDir, exePath, api);
  assertOwnedFiles(gameDir,manifest);
  const prior = config.profile?.[path.relative(gameDir, file)] ?? ini.readText(file);
  const currentEnabled = ini.getIni(prior,'DlssNr','Enabled');
  const neuralOff = currentEnabled == null
    ? !!release.optionalModel || Boolean(prior) || (manifest.route === 'optiscaler' && manifest.neuralRendering?.mode === 'off')
    : disabled(currentEnabled);
  const existing = fs.existsSync(model);
  let sourceModel;
  if (!neuralOff) {
    if (existing && !validModel(model)) throw fail('errInvalidNeuralModel','游戏目录中的 nvngx_dlssnr.dll 不是有效的 x64 神经渲染模型。');
    if (!existing) {
      const nr = source?.payload?.find(f => f.name.toLowerCase() === 'nvngx_dlssnr.dll');
      if (!nr) throw fail('errNoNeuralRuntime');
      sourceModel = require('./component-deploy').resolveSource(gameDir,nr.path,model);
      if (!validModel(sourceModel)) throw fail('errInvalidNeuralModel','选中的 nvngx_dlssnr.dll 不是有效的 x64 神经渲染模型。');
    }
  }
  const forwarderBefore = checkForwarder(gameDir, exeDir, manifest);
  manifest.route = 'optiscaler';
  manifest.game.bitness = 64;
  manifest.game.apiLabel = config.apiLabel;
  const acceleration=require('./optiscaler-acceleration');
  const previous=manifest.optiscaler;
  manifest.optiscaler = { version: release.version, hook: hookFor(api) };
  if (release.layout.files) manifest.optiscaler.fixedFiles = acceleration.retain(gameDir,exePath,previous,release.version);
  if (!release.layout.forwarder && forwarderBefore) await retireForwarder(manifest, gameDir, exeDir, forwarderBefore, log);
  for (const item of plan) {
    const dest = safePath(exeDir,item.to);
    if (item.to === sm86Config.path && fs.existsSync(dest)) {
      if (!fs.statSync(dest).isFile()) throw fail('errOptiConflict',item.to);
      continue;
    }
    if (item.fingerprint && item.to !== sm86Config.path) manifest.optiscaler.fixedFiles[path.relative(gameDir,dest)] = item.fingerprint.sha256;
    if (item.fingerprint && fs.existsSync(dest) && item.to !== hookFor(api)) {
      if (require('./xemfg-optiscaler').matches(dest,item.fingerprint,false)) {
        const owned = manifest.added.includes(path.relative(gameDir,dest)) || manifest.replaced.some(row=>row.rel===path.relative(gameDir,dest));
        require('./preview-fs').filePurpose(dest,owned ? 'required' : 'reuse');
        continue;
      }
      throw fail('errOptiConflict','OptiScaler 配套文件与所选构建不符：'+item.to);
    }
    if (item.fingerprint) require('./preview-fs').filePurpose(dest,'required');
    const rel = await copyTracked(manifest, gameDir, item.from, dest, {
      kind: 'optiscaler', fixedSource: !!item.fingerprint, expectedBefore: item.expectedBefore,
    });
    if (item.fingerprint && !require('./preview-fs').active() && !require('./xemfg-optiscaler').matches(dest,item.fingerprint,false)) throw fail('errOptiPayload');
    log({ code: 'added', params: { rel } });
  }
  // Players can have a different valid model for their hardware.
  if (!neuralOff && existing) {
    if (release.optionalModel) {
      const rel = path.relative(gameDir,model);
      const owned = manifest.added.includes(rel) || manifest.replaced.some(row=>row.rel===rel);
      require('./preview-fs').filePurpose(model,owned ? 'optional' : 'reuse');
    }
    log({ code: 'neuralModelKept', params: { rel: path.relative(gameDir, model) } });
  } else if (sourceModel) {
    if (release.optionalModel) require('./preview-fs').filePurpose(model,'optional');
    await copyTracked(manifest, gameDir, sourceModel, model, { kind: 'runtime', expectedBefore: null });
  }
  const keepAsi = manifest.mfg?.backend === 'mfg-unlocker-asi' && fs.existsSync(path.join(exeDir,'OptiScaler','plugins','MFGUnlocker.asi'));
  const configured=configure(prior || ini.readText(path.join(optiRoot, 'OptiScaler.ini')), {...config,keepAsi,neuralOff});
  const changed=require('./optiscaler-settings').apply(configured,config.optiSettings,release.version,api);
  await acceleration.sync(manifest,config);
  await writeTracked(manifest, gameDir, file, changed, { kind: 'config', expectedBefore: configBefore });
  if (!release.layout.forwarder) await assertFileState(gameDir, safePath(exeDir, FORWARDED.forwarder), null);
  await saveActiveManifest(gameDir, manifest);
  return manifest;
}
module.exports = { RELEASE, RELEASES, releases, releaseFor, buildAvailability, isBuildCached, availableBuilds, LIBRARIES, ensureOptiScaler, validatePayload, configure, copyPlan, hookFor, checkConflicts, installed, assertNeuralTarget, assertOwnedFiles, preserveTunedConfig, install };
