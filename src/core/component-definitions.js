'use strict';
// Component identities are independent of app versions and file version resources.
// Native panel adapters remain pinned until their ABI has been checked.
const DEFINITIONS = Object.freeze({
  anr: {name:'ANR FG', files:[], online:'anr', managedRoute:true},
  'xemfg-intel': {name:'Intel XeSS 帧生成与 XeLL', files:['libxess_fg.dll','libxell.dll','LICENSE.txt','third-party-programs.txt'], online:'intel-xefg', managedRoute:true},
  'anr-addon': {name:'ANR FG · OptiScaler Add-on', files:[], online:'anr-addon', managedRoute:true},
  sm86: {name:'Dlssg_for_sm86', files:[], online:'sm86', additionalOnline:['sm86-complete'], managedRoute:true},
  'sm86-delta': {name:'Dlssg_for_sm86 R3 · 三角洲 / 迈尔斯', files:[], online:'sm86-delta', managedRoute:true},
  encore: {name:'RTX Encore', files:['rtx-encore.dll'], optionalFiles:['THIRD-PARTY-NOTICES.md'], online:'encore', managedRoute:true},
  'dlss-sr': {name:'DLSS 超分辨率', files:['nvngx_dlss.dll'], online:'rhi-sr'},
  'dlss-fg': {name:'DLSS 帧生成运行库', files:['nvngx_dlssg.dll'], online:'rhi-fg'},
  'streamline': {name:'Streamline 配套运行库',files:[],managedRoute:true,online:'rhi-streamline'},
  'dlss-rr': {name:'DLSS 光线重建',files:['nvngx_dlssd.dll'],managedRoute:true,online:'rhi-rr'},
  'dlss-nr': {name:'DLSS 神经渲染模型', files:['nvngx_dlssnr.dll'], online:'rhi-nr', additionalOnline:['smartergamers-nr']},
  'renodx-nr': {name:'RenoDX 神经渲染插件', files:['renodx-dlss5.addon64'], online:'renodx'},
  'renodx-multipass': {name:'RenoDX 多通道插件', files:['renodx-dlss.addon64'], online:'multipass'},
  'mfg-renodx': {name:'MFG 多帧生成插件 · RenoDX', files:['renodx-mfgunlock.addon64'], online:'mfg'},
  'mfg-universal': {name:'MFG 多帧生成插件 · Universal', files:['MFGUnlocker.dll'], online:'universal', managedRoute:true},
  feeder: {name:'Feeder 配套组件', files:['dlss5-feed.addon32','dlss5-feed.addon64','dlss5-feed-host64.exe','DLSS5_Feed.fx'], online:'feeder'},
  reshade: {name:'ReShade 加载器', files:['ReShade32.dll','ReShade64.dll','ReShade32.json','ReShade64.json'],online:'reshade'},
  preloader: {name:'32 位老游戏预加载器', files:['winmm.dll'], internal:true},
  localization: {name:'中文面板适配层', files:['dlss5-zh-cn.addon32','dlss5-zh-cn.addon64'], pinned:true, internal:true},
  overlay: {name:'F8 紧凑叠加层', files:['dlss5-lab-overlay.addon64'], pinned:true, internal:true},
  optiscaler: {name:'OptiScaler', files:[], online:'optiscaler', additionalOnline:['optiscaler-presr'], managedRoute:true}
});
const PROVIDERS = Object.freeze({
  mfg:{repo:'mavismmg/MFGAdaUnlock-RenoDx',asset:/^renodx-mfgunlock\.addon64$/i},
  'smartergamers-nr':{repo:'SmarterGamers/SmarterGamers-DLSS5-Swapper',asset:/^nvngx_dlssnr(?:\.dll|(?:_[\w.-]+)?\.zip)$/i},
  universal:{repo:'dashdogy/MFG-Unlocker',asset:/^(?:MFGUnlocker|RTXMFG)-.+\.zip$/i},
  encore:{repo:'SilyNoMeta/rtx-encore',asset:/^RTX-Encore-v\d+\.\d+\.\d+\.zip$/i},
  renodx:{repo:'RankFTW/rhi-repo',asset:/^renodx-dlss5_[\w.-]+\.zip$/i},
  multipass:{repo:'RankFTW/rhi-repo',asset:/^renodx-dlss_SF_[\w.-]+\.zip$/i},
  'rhi-nr':{repo:'RankFTW/rhi-repo',asset:/^nvngx_dlssnr_[\w.-]+\.zip$/i},
  'rhi-sr':{repo:'RankFTW/rhi-repo',asset:/^nvngx_dlss_[\w.-]+\.zip$/i},
  'rhi-fg':{repo:'RankFTW/rhi-repo',asset:/^nvngx_dlssg_[\w.-]+\.zip$/i},
  'rhi-rr':{repo:'RankFTW/rhi-repo',asset:/^nvngx_dlssd_(\d+(?:\.\d+){1,3})\.zip$/i},
  'rhi-streamline':{repo:'RankFTW/rhi-repo',asset:/^streamline_(\d+(?:\.\d+){2,3}(?:-v\d+)?)\.zip$/i,keepArchive:true},
  reshade:{repo:'crosire/reshade',versionTag:/^v(\d+\.\d+\.\d+)$/},
  feeder:{repo:'jlrouzies-fr/DLSS5-Feeder',asset:/^DLSS5-Feeder-[\w.-]+\.zip$/i},
  optiscaler:{repo:'Dagherbou/OptiScaler_DLSSNR',asset:/^OptiScaler.*\.zip$/i, includePrerelease:true},
  'optiscaler-presr':{repo:'pandaligx/RTX-FG-Manager',releaseTag:'payloads',asset:/^optiscaler-nr-(\d+\.\d+\.\d+)-base-[a-f\d]+\.zip$/i,keepArchive:true},
  anr:{repo:'apex-compute/ANR',asset:/^anr-fg-V\.B\d+-full\.zip$/i, keepArchive:true},
  'anr-addon':{repo:'apex-compute/ANR',asset:/^anr-fg-V\.B\d+-addon\.zip$/i, keepArchive:true},
  'intel-xefg':{repo:'intel/xess',asset:/^XeSS_SDK[_-](?:[2-9]|[1-9]\d+)\.\d+\.\d+\.zip$/i},
  sm86:{repo:'sdli1995/dlssg_for_sm86',asset:/^dlssg-release-[\d.]+-x64\.zip$/i, keepArchive:true, includePrerelease:true, recordTag:/^\d+\.\d+\.\d+$/},
  'sm86-complete':{repo:'pandaligx/RTX-FG-Manager',releaseTag:'payloads',asset:/^dlssg-(\d+\.\d+\.\d+)-complete-[a-f\d]+\.zip$/i, keepArchive:true},
  'sm86-delta':{repo:'pandaligx/RTX-FG-Manager',releaseTag:'payloads',asset:/^rtxfg-(\d+\.\d+\.\d+)-dx12-vulkan(?:-r(\d+))?(?:-hf(\d+))?-complete-[a-f\d]+\.zip$/i, keepArchive:true}
});
function requiredPackageFiles(component, names) {
  // Universal releases through v1.4.x used this DLL name. Preserve it in the
  // library so the pinned adapter still identifies only its supported binaries.
  if (component === 'mfg-universal') {
    const available = new Set(names.map(name => name.toLowerCase()));
    if (available.has('rtxmfg.dll') && !available.has('mfgunlocker.dll')) return ['RTXMFG.dll'];
  }
  return DEFINITIONS[component].files;
}
// The release ZIP and the model DLL inside it have distinct fingerprints.
function rankFtwModel(version, integrity) {
  const repo = PROVIDERS['rhi-nr'].repo;
  const tag = 'dlssnr-' + version;
  const name = 'nvngx_dlssnr_' + version + '.zip';
  return Object.freeze({
    id:'rankftw-nr-' + version, provider:'rhi-nr', component:'dlss-nr', repo, tag, name, downloadable:true,
    url:`https://github.com/${repo}/releases/download/${tag}/${name}`,
    releaseUrl:`https://github.com/${repo}/releases/tag/${tag}`, ...integrity
  });
}
const RANKFTW_NR_SFV2 = rankFtwModel('310.8.SF-v2', {
  size:116693212,
  sha256:'1da35941894994eb087e017577829e492454e9bae3a6a9397027069ceb74955c',
  modelSha256:'6eb209e764f39872625debd6abaf45e2bb6322f6f270f781f70c059ae30b3927'
});
const RANKFTW_NR_310916 = rankFtwModel('310.9.16', {
  size:192378839,
  sha256:'dbeb1f2790b5c621887db99b1a56ac8bd5cb35207e8c074cbb806710f7460cab',
  modelSha256:'cdfa6c1ec784867182164c7836f324f087b5c9f374d0c9fe46f54999feabf3ed'
});
const engineVersionCache = new Map();
function builtins(payload, overlayDir, bundledRoot = payload) {
  const path=require('path'),fs=require('fs'),result=[];
  const add=(component,version,files)=>{if(Object.values(files).every(f=>fs.existsSync(f)))result.push({component,version,files,source:'已适配组件缓存',trustedAdapter:true});};
  const engineVersion = (component,file) => {
    if (!fs.existsSync(file)) return 'local';
    const stat=fs.statSync(file), stamp=`${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const old=engineVersionCache.get(file);
    if(old?.stamp===stamp)return old.version;
    const sha256 = require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const version=require('./engine-packages').identify(component,sha256).version || 'local';
    if(engineVersionCache.size>32)engineVersionCache.clear();
    engineVersionCache.set(file,{stamp,version});
    return version;
  };
  const encoreFile=path.join(payload,'enhanced/encore/rtx-encore.dll');
  const encoreFiles={'rtx-encore.dll':encoreFile}, encoreNotice=path.join(payload,'enhanced/encore/THIRD-PARTY-NOTICES.md');
  if(fs.existsSync(encoreNotice))encoreFiles['THIRD-PARTY-NOTICES.md']=encoreNotice;
  add('encore',engineVersion('encore',encoreFile),encoreFiles);
  for(const [folder,label] of [['streamline','310.9.1'],['enhanced/streamline-2.14.16','310.9.16']])for(const [id,name] of [['dlss-sr','nvngx_dlss.dll'],['dlss-fg','nvngx_dlssg.dll']])add(id,label,{[name]:path.join(payload,folder,name)});
  for (const pack of require('./runtime-catalog.json').packs.filter(p=>p.id==='rr-baseline' || p.id==='rr-modern' || p.id==='xemfg-intel')) {
    const names=DEFINITIONS[pack.component].files;
    const members=pack.files.filter(f=>names.includes(path.basename(f.path)));
    add(pack.component,pack.version,Object.fromEntries(members.map(f=>[path.basename(f.path),path.join(payload,f.path)])));
  }
  add('dlss-nr','310.8.SF-v2',{'nvngx_dlssnr.dll':path.join(payload,'streamline/nvngx_dlssnr.dll')});
  add('renodx-nr','8.5.0-rc10',{'renodx-dlss5.addon64':path.join(payload,'renodx-dlss5.addon64')});
  add('renodx-multipass','SF 26.1003.2350',{'renodx-dlss.addon64':path.join(payload,'feeder/host64/renodx-dlss.addon64')});
  add('mfg-renodx','1.5.5',{'renodx-mfgunlock.addon64':path.join(payload,'enhanced/mfg/renodx-mfgunlock.addon64')});
  const mfgFile=path.join(payload,'enhanced/mfg/MFGUnlocker.dll');
  add('mfg-universal',engineVersion('mfg-universal',mfgFile),{'MFGUnlocker.dll':mfgFile});
  const mfgOptiscalerFile=path.join(payload,'enhanced/mfg-optiscaler-170/MFGUnlocker.dll');
  add('mfg-universal',engineVersion('mfg-universal',mfgOptiscalerFile),{'MFGUnlocker.dll':mfgOptiscalerFile});
  for(const [folder,version] of [['feeder','1.17.0'],['enhanced/feeder-1.19.0','1.19.0']]) {
    const root=path.join(payload,folder);add('feeder',version,{
      'dlss5-feed.addon32':path.join(root,'dlss5-feed.addon32'),'dlss5-feed.addon64':path.join(root,'dlss5-feed.addon64'),
      'dlss5-feed-host64.exe':path.join(root,version==='1.19.0'?'host64/dlss5-feed-host64.exe':'dlss5-feed-host64.exe'),
      'DLSS5_Feed.fx':path.join(root,'reshade-shaders/Shaders/DLSS5_Feed.fx')});
  }
  add('reshade','6.8.0',Object.fromEntries(DEFINITIONS.reshade.files.map(n=>[n,path.join(payload,'reshade-vulkan',n)])));
  const localizationDir = path.join(bundledRoot,'enhanced/zh-cn');
  const preloaderPath = path.join(localizationDir,'winmm.dll');
  if (fs.existsSync(preloaderPath)) {
    const digest = require('crypto').createHash('sha256').update(fs.readFileSync(preloaderPath)).digest('hex');
    const current = require('./runtime-catalog.json').packs.find(p=>p.id==='localization').files.find(f=>f.path.endsWith('/winmm.dll'));
    const version = digest === current.sha256 ? '2.3.1-nf.1' : digest === 'd46783325e8c834bad740e1dc4b0296caabb9d193a9203905b2f52308c5660fa' ? 'bb72b7c' : 'local';
    add('preloader',version,{'winmm.dll':preloaderPath});
  }
  const localization = require('./runtime-catalog.json').packs.find(p=>p.id==='localization');
  const localizedFiles = Object.fromEntries(DEFINITIONS.localization.files.map(n=>[n,path.join(localizationDir,n)]));
  if (Object.values(localizedFiles).every(f=>fs.existsSync(f))) {
    const current = Object.entries(localizedFiles).every(([name,file])=>{
      const sha = require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      return localization.files.some(entry=>path.basename(entry.path)===name && entry.sha256===sha);
    });
    add('localization',current ? localization.version : 'local',localizedFiles);
  }
  if(overlayDir)add('overlay','zh1.10',{'dlss5-lab-overlay.addon64':path.join(overlayDir,'dlss5-lab-overlay.addon64')});
  return result;
}
module.exports={DEFINITIONS,PROVIDERS,RANKFTW_NR_SFV2,RANKFTW_NR_310916,builtins,requiredPackageFiles};
