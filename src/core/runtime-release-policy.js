'use strict';
const path = require('node:path');
const fs = require('node:fs');
const pe = require('./pe');
const {PROVIDERS} = require('./component-definitions');
const packs = require('./runtime-catalog.json').packs;
const intel = packs.find(p => p.id === 'xemfg-intel');
const feederPack=packs.find(p=>p.id==='feeder');
const feederArchives={
  '1.17.0':require('./feeder-release').archive[2],
  '1.19.0':'9cc19e28f8fb4e216ea61621fdf6443e207e338ec639979ab335503c75f48f36'
};
const feederPaths=['dlss5-feed.addon32','dlss5-feed.addon64','host64/dlss5-feed-host64.exe','reshade-shaders/Shaders/DLSS5_Feed.fx'];
function feederMember(version,rel) {
  const dest=version==='1.17.0' && rel===feederPaths[2] ? 'dlss5-feed-host64.exe' : rel;
  const prefix=version==='1.17.0' ? 'feeder/' : 'enhanced/feeder-1.19.0/';
  return feederPack.files.find(f=>f.path===prefix+dest);
}
function feederVersion(p) {
  for (const [version,hash] of Object.entries(feederArchives)) {
    const files=feederPaths.map(rel=>({...feederMember(version,rel),rel:path.basename(rel)}));
    if (!p.files && p.sha256===hash && (!p.provider || p.tag==='v'+version)) return version;
    if ((p.trustedAdapter || p.archiveSha256===hash || p.releaseArchives?.some(a=>a.sha256===hash)) && matches({component:'feeder',files},p)) return version;
  }
}
const nvidiaKey = '1V8o/2oqZqGMVmyccM3QSO3hzQ7C5m5Wmi1HtpngBKA=';
const intelKey = 'wk8c3omXdvodLrRj8nBY68o4i3VC+Nu1pjoNJpj5ehA=';
const reno=require('./renodx-release');
const plugins={
  renodx:{component:'renodx-nr',pin:reno.CONSUMER,name:/^renodx-dlss5_(\d+(?:\.\d+){2}(?:-rc\d+)?)\.zip$/,tag:'renodx-dlss5-'},
  multipass:{component:'renodx-multipass',pin:reno.MULTIPASS,name:/^renodx-dlss_SF_(\d+(?:\.\d+){2})\.zip$/,tag:'renodx-dlss-SF-'}
};
// Public import/export interfaces from the shipped, signed NGX and Intel DLLs.
const ngx = {
  'rhi-sr':{component:'dlss-sr',stem:'dlss',feature:'sr',abi:'f5a4a71ecafad6e21a567635583eeae2221cb794c010bf11ad8fc285e2b52d79'},
  'rhi-fg':{component:'dlss-fg',stem:'dlssg',feature:'fg',abi:'2fd8b14ba1858fb37e3229a755bbc2b8ed1c0df19a90aae3e74c31a81960bcc7'},
  'rhi-rr':{component:'dlss-rr',stem:'dlssd',feature:'rr',abi:'ada43c2d0d2d0935efe0902f1553a1012b7ae810ddc2b3501250a451202301ac'}
};
const intelDlls = {
  'bin/libxell.dll':{abi:'5894f9e40a4b1fdf7342972d2020135ecc61c7754b07e621cf3a47db186c4196',minimum:'1.3.2.10'},
  'bin/libxess_fg.dll':{abi:'95cfb88c133cccdae29b927737176436b86b533b7d672a139a857e3550155626',minimum:'1.3.1.78'}
};
// A PE export list alone cannot detect changed arguments or public struct layouts.
const headers = {
  'inc/xell/xell.h':'0a65a677001edf473156e6ed1d6cf97150fa12ff9930811bbaf4613b080c11b2',
  'inc/xell/xell_d3d12.h':'e3b07f2f3adc317416a6aaa2343ae9b56c7707a34bb0e56fbefea14463a76bce',
  'inc/xess_fg/xefg_swapchain.h':'39f20fc1eef0b5d3fd41e25a2c5c04734d1a2cbdcf3f3da1c86cefef181ce976',
  'inc/xess_fg/xefg_swapchain_d3d12.h':'1aa9a1c31214aaefb2c4ca4fd3bce29a166c8384148466d69f679ea554cf2dbc',
  'inc/xess_fg/xefg_swapchain_debug.h':'3600f2698fc747810948deb6fe568f105a8f40c003c73b6940262ae311f33aeb'
};
function offer(c) {
  if (c.prerelease || c.withdrawn || c.stale || !/^[a-f0-9]{64}$/.test(c.sha256) ||
      !Number.isSafeInteger(c.size) || c.size <= 0 || c.size > 512*1024*1024) return null;
  const repo=Object.hasOwn(PROVIDERS,c.provider) && PROVIDERS[c.provider].repo;
  if (!repo || (c.repo && c.repo!==repo) || c.url!=='https://github.com/'+repo+'/releases/download/'+c.tag+'/'+c.name) return null;
  const plugin=Object.hasOwn(plugins,c.provider) && plugins[c.provider];
  if (plugin) {
    const version=plugin.name.exec(c.name)?.[1];
    if (!version || c.component!==plugin.component || c.tag!==plugin.tag+version || (c.version && c.version!==version)) return null;
    return {runtime:true,component:c.component,version,plugin:plugin.pin,paths:[plugin.pin.file]};
  }
  const rule = Object.hasOwn(ngx,c.provider) && ngx[c.provider];
  const sdk = c.provider === 'intel-xefg', feeder=c.provider==='feeder';
  if ((!rule && !sdk && !feeder) || c.component !== (feeder ? 'feeder' : sdk ? intel.component : rule.component)) return null;
  const match = (feeder ? /^v(1\.(?:17|19)\.(?:0|[1-9]\d{0,4}))$/ : sdk ? /^v(3\.0\.(?:0|[1-9]\d{0,4}))$/ : /^(?:dlss|dlssg|dlssd)-(310\.9\.(?:0|[1-9]\d{0,4}))$/).exec(c.tag);
  if (!match) return null;
  const version = match[1];
  const name = feeder ? 'DLSS5-Feeder-'+version+'.zip' : sdk ? 'XeSS_SDK_'+version+'.zip' : 'nvngx_'+rule.stem+'_'+version+'.zip';
  if ((sdk && Number(version.split('.')[2])<2) || (rule && c.tag!==rule.stem+'-'+version) || c.name!==name ||
      (c.version && c.version!==version)) return null;
  if (feeder) return {runtime:true,component:'feeder',version,stackVersion:version.split('.').slice(0,2).join('.')+'.0',paths:feederPaths};
  return {runtime:true,component:c.component,version,rule,
    paths:sdk ? intel.files.map(f=>f.archivePath) : ['nvngx_'+rule.stem+'.dll']};
}
async function assess(plan,root,signal,publisherMatches) {
  const {digest} = require('./component-library');
  const files = new Map(require('./component-archive').filesIn(root).map(file=>[path.relative(root,file).split(path.sep).join('/'),file]));
  if (plan.paths.some(rel=>!files.has(rel))) return {issue:'layout'};
  if (plan.stackVersion) {
    // The overlay and IPC depend on private interfaces. Only a repack with
    // identical functional members can inherit the existing stack.
    const expected=new Set([...feederPaths,...Object.keys(require('./feeder-release').hashes).filter(p=>p.startsWith('layer-')),
      'Verify-DLSS5Feeder.ps1',...(plan.stackVersion==='1.19.0' ? ['dlss5-feed-helper.addon64'] : [])]);
    if ([...files.keys()].some(rel=>rel!=='READ-ME-FIRST.txt' && !expected.has(rel))) return {issue:'layout'};
    for (const rel of expected) {
      signal?.throwIfAborted();
      if (!files.has(rel) || await digest(files.get(rel))!==feederMember(plan.stackVersion,rel)?.sha256) return {issue:'files'};
    }
    return {members:feederPaths.map(rel=>({rel,sha256:feederMember(plan.stackVersion,rel).sha256,size:feederMember(plan.stackVersion,rel).size}))};
  } else if (plan.rule || plan.plugin) {
    // Anything besides the named DLL and plain-text release notes/licenses may be a new dependency.
    if ([...files.keys()].some(rel=>!plan.paths.includes(rel) && !/^(?:(?:NVIDIA[-_ ])?(?:LICENSE|NOTICE)|README|CHANGELOG)(?:\.(?:txt|md))?$/i.test(rel))) return {issue:'layout'};
  } else {
    const binFiles = new Set([...Object.keys(intelDlls),'bin/libxess.dll','bin/libxess_dx11.dll','bin/DroidSans.ttf']);
    const sample = /^bin\/(?:basic_sample_(?:frame_generation|low_latency|super_resolution_(?:dx11|dx12|vk))\.exe|basic_sample_shaders\/.+\.(?:spv|hlsl))$/;
    if ([...files.keys()].some(rel=>/^bin\//i.test(rel) && !binFiles.has(rel) && !sample.test(rel) ||
        /^inc\/(xell|xess_fg)\//i.test(rel) && !Object.hasOwn(headers,rel))) return {issue:'layout'};
    for (const [rel,sha] of Object.entries(headers)) {
      if (!files.has(rel) || await digest(files.get(rel))!==sha) return {issue:'files'};
    }
  }
  const members=[];
  for (const rel of plan.paths) {
    signal?.throwIfAborted();
    const file=files.get(rel), sha256=await digest(file), size=(await fs.promises.stat(file)).size;
    if (plan.plugin) {
      if (sha256!==plan.plugin.sha256) return {issue:'plugin'};
    } else if (rel.endsWith('.dll')) {
      const contract=plan.rule || intelDlls[rel], version=pe.getFileVersion(file);
      if (pe.getBitness(file,{dllOnly:true})!==64 || pe.interfaceDigest(file)!==contract.abi) return {issue:'binary'};
      if (plan.rule) {
        if (version!==plan.version+'.0' || !pe.matchesNvidiaFeature(file,contract.feature)) return {issue:'binary'};
      } else if (!/^1\.3\.\d+\.\d+$/.test(version || '') ||
          require('./apply').compareVersions(version,contract.minimum)<0 || !pe.versionMentions(file,path.basename(rel))) return {issue:'binary'};
      const known=packs.some(p=>p.component===plan.component && p.files.some(f=>path.basename(f.path)===path.basename(rel) && f.sha256===sha256));
      if (!known && !await publisherMatches(file,signal,plan.rule ? nvidiaKey : intelKey)) return {issue:'signer'};
    } else if (intel.files.find(f=>f.archivePath===rel)?.sha256!==sha256) return {issue:'files'};
    members.push({rel,sha256,size});
  }
  return {members};
}
function describe(plan,members) {
  if (!Array.isArray(members) || members.length!==plan.paths.length) return null;
  const files=[];
  for (const [i,rel] of plan.paths.entries()) {
    const m=members[i];
    if (m?.rel!==rel || !/^[a-f0-9]{64}$/.test(m.sha256) || !Number.isSafeInteger(m.size) || m.size<=0 || m.size>512*1024*1024) return null;
    if (plan.stackVersion) {
      const known=feederMember(plan.stackVersion,rel);
      if (known?.sha256!==m.sha256 || known.size!==m.size) return null;
    } else if (plan.plugin) {
      if (m.sha256!==plan.plugin.sha256) return null;
    } else if (!rel.endsWith('.dll') && intel.files.find(f=>f.archivePath===rel)?.sha256!==m.sha256) return null;
    files.push({rel:path.basename(rel),archivePath:rel,sha256:m.sha256,size:m.size});
  }
  return {runtime:{component:plan.component,version:plan.version,files,...(plan.stackVersion && {stackVersion:plan.stackVersion})}};
}
function matches(runtime,pkg) {
  return runtime?.component===pkg.component && Array.isArray(pkg.files) && pkg.files.length===runtime.files.length &&
    runtime.files.every(f=>pkg.files.some(local=>local.rel===f.rel && local.sha256===f.sha256 && local.size===f.size));
}
module.exports = {offer,assess,describe,matches,feederVersion};
