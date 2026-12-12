'use strict';
// Shared by the public index and the desktop release parser. Keep this file data-only.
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
  'shyvortex-presr':{repo:'ShyVortex/OptiScaler-NR-PreSR-MFG',asset:/^OptiScaler-NR-v(\d+\.\d+\.\d+)\.zip$/i,keepArchive:true,versionedTag:true},
  'feeder-presr':{repo:'jlrouzies-fr/OptiScaler-DLSSNR-PreSR-Multipass',asset:/^OptiScaler-NR-v(\d+\.\d+\.\d+)\.zip$/i,keepArchive:true,versionedTag:true},
  anr:{repo:'apex-compute/ANR',asset:/^anr-fg-V\.B\d+-full\.zip$/i, keepArchive:true},
  'anr-addon':{repo:'apex-compute/ANR',asset:/^anr-fg-V\.B\d+-addon\.zip$/i, keepArchive:true},
  'intel-xefg':{repo:'intel/xess',asset:/^XeSS_SDK[_-](?:[2-9]|[1-9]\d+)\.\d+\.\d+\.zip$/i},
  sm86:{repo:'sdli1995/dlssg_for_sm86',asset:/^dlssg-release-(\d+\.\d+\.\d+(?:-bugfix(?:[1-9]\d{0,3})?)?)-x64\.zip$/i, keepArchive:true, includePrerelease:true, recordTag:/^\d+\.\d+\.\d+$/},
  // Optional downstream builds. Discover independent projects first, even on a limited connection.
  'optiscaler-presr':{repo:'pandaligx/RTX-FG-Manager',releaseTag:'payloads',asset:/^optiscaler-nr-(\d+\.\d+\.\d+)-base-[a-f\d]+\.zip$/i,keepArchive:true},
  'sm86-complete':{repo:'pandaligx/RTX-FG-Manager',releaseTag:'payloads',asset:/^dlssg-(\d+\.\d+\.\d+(?:-bugfix(?:[1-9]\d{0,3})?)?)-complete-[a-f\d]+\.zip$/i, keepArchive:true},
  'sm86-delta':{repo:'pandaligx/RTX-FG-Manager',releaseTag:'payloads',asset:/^rtxfg-(\d+\.\d+\.\d+)-dx12-vulkan(?:-r(\d+))?(?:-hf(\d+))?-complete-[a-f\d]+\.zip$/i, keepArchive:true}
});
module.exports={PROVIDERS};
