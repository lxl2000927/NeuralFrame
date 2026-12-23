'use strict';
// Pinned route dependencies are separate from optional upstream version updates.
// Browsing/status reads never download. Only explicit preparation writes cache;
// existing transaction previews and version locks remain responsible for games.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { digest, safe } = require('./component-library');
const { allowedAsset, downloadWithSources } = require('./download-sources');
const { sweepPartials } = require('./asset-download');
const { unpack } = require('./component-archive');
const publishFile = require('./publish-file');
const routes = require('../shared/install-routes');
const catalog = require('./runtime-catalog.json');
const {componentCompatibility,modelRequirements}=require('./component-compatibility');
const error = message => Object.assign(new Error(message), {code:'errRuntimeComponents'});
const nonempty = value => value !== undefined && value !== 'off';

// A pack can consist of individual publisher files, an archive, or an
// archive plus separate notices. The manifest is built into NeuralFrame.
// No URL supplied by an index, renderer or personal token is used here.
function validOrigin(p,repository) {
  const direct=p.direct || {};
  const entries=Object.entries(direct);
  if (p.direct && (!entries.length || Array.isArray(direct) || p.bundled)) return false;
  const github='https://github.com/'+repository+'/releases/';
  const paths=new Set(p.files.map(f=>f.path.toLowerCase()));
  if (paths.size!==p.files.length) return false;
  for (const [rel,url] of entries) {
    if (!p.files.some(f=>f.path===rel) || typeof url!=='string') return false;
    if (/^https:\/\/raw\.githubusercontent\.com\/NVIDIA\/DLSS\/[0-9a-f]{40}\/(?:lib\/Windows_x86_64\/rel\/nvngx_dlss[dg]?\.dll|LICENSE\.txt)$/.test(url)) {
      if (repository!=='NVIDIA/DLSS' || path.basename(rel).replace(/^NVIDIA-/,'')!==path.basename(url)) return false;
    } else if (/^https:\/\/raw\.githubusercontent\.com\/NVIDIA-RTX\/Streamline\/[0-9a-f]{40}\/license\.txt$/.test(url)) {
      if (repository!=='RankFTW/rhi-repo' || path.basename(rel)!=='RTXFG-Streamline-LICENSE.txt') return false;
    } else {
      // Bind all release assets to the exact repository AND tag on the
      // displayed release page. Do not accept branch URLs or redirects here.
      const name=path.basename(rel).replace(/^LICENSE\.txt$/,'LICENSE');
      if (!allowedAsset(url,repository) || url!==p.url?.replace('/releases/tag/','/releases/download/')+'/'+name) return false;
    }
  }
  if (p.bundled) return true;
  const total=transferSize(p);
  if (!Number.isSafeInteger(p.size) || p.size<=0 || total>512*1024*1024) return false;
  if (entries.length===p.files.length)
    return !p.sha256 && !p.archive && p.url?.startsWith(github+'tag/') && /^[a-z0-9][\w.-]*$/i.test(p.url.slice(github.length+4)) &&
      p.size===p.files.reduce((sum,f)=>sum+f.size,0);
  return allowedAsset(p.url,repository) && /^[a-f0-9]{64}$/.test(p.sha256);
}
function transferSize(p) {
  return (p.size || 0) + (p.sha256 && p.direct ? p.files.reduce((sum,f)=>sum+(p.direct[f.path]?f.size:0),0) : 0);
}

function requiredPacks({kind, config = {}, route, mfgRoute, target, scan = {}, customModel = false, modelDownload, reuseSr = false, reuseProxy = false} = {}) {
  if (kind === 'restore' || route === 'optifg') return [];
  if (kind === 'optiscaler-acceleration' && route === 'optiscaler') return [require('./optiscaler-acceleration').packId];
  if (route === 'mfg-scene-feed') {
    const gpuPlan = routes.sceneFeedGpuPlan({ name: config.gpuName, nvidiaPresent: config.nvidiaPresent });
    return ['mfg-license', ...(gpuPlan.vendor === 'xemfg' && !config.graphics?.intelPackageId ? ['xemfg-intel'] : [])];
  }
  if (route === 'xemfg' || route === 'xemfg-optiscaler') {
    return [...(config.graphics?.mfgPackageId ? [] : ['mfg-universal']), 'mfg-license',
      ...(route === 'xemfg' ? (config.graphics?.intelPackageId ? [] : ['xemfg-intel']) : config.graphics?.upgradeHost ? ['xemfg-opti-host'] : [])];
  }
  if (route === 'sm86' || route === 'sm86-delta') {
    const native = require('./sm86-native');
    return [require('./sm86-builds').sm86Pack(route,config.graphics?.buildId,config.userDataDir).id,...native.validate(config.graphics?.nativeRuntimes ?? []).map(kind=>native.packIds[kind])];
  }
  if (route === 'anr' && config.graphics?.neural)
    return ['anr','renodx-nr',...(!customModel && !modelDownload ? ['nr-3108'] : []),config.runtimeStack === 'oct2026-310.9.16' ? 'sr-modern' : 'sr-baseline','localization','reshade'];
  if (route === 'hud') return ['localization', 'reshade'];
  if (routes.componentRoutes.includes(route)) return [route];
  const ids = new Set();
  if (route === 'encore') {
    // A retained engine or a library selection is verified by its route. Do
    // not download/replace the recommended engine when only settings change.
    if (!reuseProxy && !config.encorePackageId) ids.add('encore');
    const encore = config.encore || {};
    const files = require('../shared/encore-runtimes').selected({
      ...encore, mfgMode:config.mfgMode ?? encore.mfgMode ?? 'off', neuralMode:config.neuralMode ?? encore.neuralMode ?? 'off',
    });
    if (files.includes('fg')) {
      ids.add('sl-modern'); ids.add('fg-modern');
    }
    if (files.includes('sr') && !reuseSr) ids.add('sr-modern');
    if (files.includes('nr') && !customModel && !modelDownload) ids.add('nr-3108');
    return [...ids];
  }
  if (route === 'wuwa-proxy') {
    if (!reuseProxy && !config.mfgPackageId) ids.add('mfg-universal');
    if (!reuseProxy || config.mfgPackageId !== undefined) ids.add('mfg-license');
    if (nonempty(config.neuralMode) && !customModel && !modelDownload) ids.add('nr-3108');
    return [...ids];
  }
  const gpuArch = config.gpuName ? require('./neural-models').detectGpuArchitecture(config.gpuName) : null;
  const modern = config.runtimeStack === 'oct2026-310.9.16' ||
    (!config.runtimeStack && (gpuArch?.code === 'blackwell' || config.hardwareProfile === 'rtx50_desktop'));
  const stack = modern ? 'modern' : 'baseline';
  const nr = kind === 'install' || nonempty(config.neuralMode);
  const mfgTarget = target || scan.chosen;
  const mfg = kind === 'enhanced' && nonempty(config.mfgMode) && (!mfgTarget || routes.supportsMfg(mfgTarget));
  if(nr || mfg) ids.add('localization');
  if (nr) {
    if (!customModel && !modelDownload) ids.add('nr-3108');
    if (route !== 'optiscaler') {
      ids.add('sr-'+stack);
      if (route === 'renodx') {
        const hostInterposer = scan.streamlineFiles?.some(file => /^sl\.interposer\.dll$/i.test(file.name) &&
          !file.featureMismatch && file.bitness === (target || scan.chosen)?.bitness);
        // A setup change can restore the previous installation after this scan,
        // including its interposer. The NR settings path retains the current host.
        if (!hostInterposer || (kind === 'install' && scan.install)) ids.add('sl-baseline');
      }
      ids.add('renodx-nr');
      ids.add('reshade');
    }
    if (route === 'feeder') {
      ids.add('feeder');
      // Feeder's initial host bootstrap uses scanSource's baseline directory;
      // the selected newer stack is applied by the model installer afterwards.
      ids.add('sr-baseline');
    }
    if (route === 'renodx') ids.add('renodx-multipass');
  }
  if (mfg) {
    const opti = config.backend === 'mfg-unlocker-asi' || (config.backend !== 'renodx-mfgunlock' && (mfgRoute || route) === 'optiscaler');
    ids.add(opti ? 'mfg-optiscaler-170' : 'mfg-renodx');
    if (opti) ids.add('mfg-license');
    // Adding RenoDX can change the auto backend in an existing OptiScaler-INI
    // setup. Keep both small unlockers available for that mixed transition.
    if(opti && nr && route !== 'optiscaler')ids.add('mfg-renodx');
    ids.add('fg-'+stack);
    if (!opti) ids.add('reshade');
  }
  return [...ids];
}

class RuntimePayload {
  constructor(userData, {manifest = catalog, bundledRoot, legacyRoots = [], fetcher = globalThis.fetch, onProgress = () => {}} = {}) {
    this.userData = path.resolve(userData);
    this.root = path.join(this.userData,'component-library-v1','runtime');
    this.catalog = manifest; this.bundledRoot = bundledRoot; this.legacyRoots = legacyRoots;
    this.fetcher = fetcher; this.onProgress = onProgress; this.controller = null; this.discardOnAbort = false;
    this.proofs = new Map();
    if (manifest.schema !== 1 || !Array.isArray(manifest.packs)) throw error('无效的组件清单');
    this.packs = new Map(manifest.packs.map(p => [p.id,p]));
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(manifest.packs.map(p=>[p.id,p.contentId]))).digest('hex').slice(0,20);
    this.payloadDir = path.join(this.root,'views',fingerprint);
    for (const p of manifest.packs) {
      if (!/^[a-z0-9-]+$/.test(p.id) || !/^[a-f0-9]{64}$/.test(p.contentId) || !p.files?.length) throw error('无效的组件标识');
      for (const f of p.files) { safe(this.payloadDir,f.path); if (!/^[a-f0-9]{64}$/.test(f.sha256) || !(Number.isSafeInteger(f.size) && f.size > 0)) throw error('无效的组件文件'); }
      for (const f of p.files) if (f.archivePath) safe(this.payloadDir, f.archivePath);
      if (!validOrigin(p,p.repository || manifest.repository)) throw error('组件下载地址或校验值无效');
    }
  }
  patchPacks() { return this.catalog===catalog ? require('./component-patches').index(this.userData).packs : new Map(); }
  pack(id) { const p=this.packs.get(id) || this.patchPacks().get(id); if (!p) throw error('未知的配套组件：'+id); return p; }
  directory(p) { return safe(this.root,'packs/'+p.contentId); }
  async valid(file, f) {
    try {
      const s=await fs.promises.lstat(file,{bigint:true});
      if (!s.isFile() || s.isSymbolicLink() || s.size !== BigInt(f.size)) return false;
      const stamp=[f.sha256,s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
      if (this.proofs.get(file)===stamp) return true;
      if (await digest(file)!==f.sha256) return false;
      this.proofs.set(file,stamp); return true;
    } catch { return false; }
  }
  async complete(base,p) { for(const f of p.files) if(!await this.valid(safe(base,f.path),f)) return false; return true; }
  list(packages = []) {
    const root = path.resolve(this.root);
    const present = require('./catalog-presence').catalogPresence(root);
    const availability = p => {
      // Adding a pack creates a new view, while unchanged content remains in
      // the same store. A listing never publishes files or skips deployment checks.
      const downloaded = p.files.every(f=>present(this.payloadDir,f.path,f.size));
      const previous = path.join(root,'packs',p.contentId);
      const stored = !downloaded && p.files.every(f=>present(previous,f.path,f.size));
      return {downloaded,stored,cacheRoot:stored ? previous : this.payloadDir};
    };
    const checks=require('./component-patches').index(this.userData);
    const optional=this.catalog===catalog ? [...checks.packs.values()] : [];
    return [...this.packs.values(),...optional].filter(p=>!p.bundled).map(p=>({
      id:p.id,name:p.name,component:p.component,version:p.version,size:transferSize(p),repository:p.repository || this.catalog.repository,
      url:p.url,sha256:p.sha256,files:p.files,upstreams:p.upstreams || [],
      compatibility:componentCompatibility({...p, trustedAdapter:true},this.userData,checks),
      ...(['encore','mfg-universal'].includes(p.component) ? {engine:require('./engine-packages').describe(p.component,p,this.userData,checks)} : {}),
      modelRequirements:modelRequirements(p),
      // Match all package files by name and digest, never by displayed version.
      // A route pack can contain several complete local packages (e.g. Feeder).
      packageIds:packages.filter(local=>local.component===p.component && local.files?.length &&
        ((local.files.length===1 && /\.zip$/i.test(local.files[0].rel) && local.files[0].sha256===p.sha256 && local.files[0].size===p.size) ||
        local.files.every(f=>p.files.some(file=>path.basename(file.path).toLowerCase()===f.rel.toLowerCase() && file.sha256===f.sha256)))).map(local=>local.id),
      ...availability(p)
    }));
  }
  async require(ids, modelDownload) {
    const missing=[];
    for(const id of new Set(ids)) { const p=this.pack(id); if(!await this.complete(this.payloadDir,p)) missing.push(p); }
    const dependencies = missing.map(pack => 'runtime:' + pack.id);
    const downloads = [];
    let index;
    for (const pack of missing.filter(p => !p.bundled)) {
      if (await this.complete(this.directory(pack), pack)) continue;
      index ??= await this.localCandidates();
      const {size}=await this.plan(pack,index);
      if (size) downloads.push({name:pack.name,size});
    }
    if (modelDownload) {
      dependencies.push('model:' + modelDownload.downloadId);
      downloads.push({name:modelDownload.name,size:modelDownload.downloadSize});
    }
    if (dependencies.length) throw Object.assign(error('请先准备配套组件，已有缓存将优先复用。'),{dependencies,downloads});
  }
  cancel({discard=false}={}) { if(discard)this.discardOnAbort=true;this.controller?.abort(); return {ok:true}; }
  async localCandidates() {
    const index = new Map();
    const add = (sha256,file) => {
      if (!index.has(sha256)) index.set(sha256,new Set());
      index.get(sha256).add(file);
    };
    // Different route packs may ship identical files under different paths.
    // Include the target paths up front so later packs in one preparation can
    // also reuse files published earlier in that preparation.
    for (const pack of this.packs.values()) {
      for (const f of pack.files) {
        add(f.sha256,path.join(this.root,'packs',pack.contentId,f.path));
        add(f.sha256,path.join(this.payloadDir,f.path));
      }
    }
    // Existing component versions are reusable by fingerprint, never selected
    // merely because a file happens to have the same name. Keep every source:
    // a stale duplicate must not hide a valid copy earlier in the catalogue.
    try {
      const root=path.join(this.userData,'component-library-v1');
      const old=JSON.parse(await fs.promises.readFile(path.join(root,'catalog.json'),'utf8'));
      for(const p of old.packages||[]) if(/^[a-f0-9]{64}$/.test(p.id)) for(const f of p.files||[]) if(/^[a-f0-9]{64}$/.test(f.sha256)) {
        try { add(f.sha256,safe(path.join(root,'packages',p.id),f.rel)); } catch { /* ignore invalid migration records */ }
      }
    } catch { /* An empty profile has no component catalogue. */ }
    try { const old=JSON.parse((await fs.promises.readFile(path.join(this.userData,'neural-models/index.json'),'utf8')).replace(/^\uFEFF/,''));
      for(const f of old) if(/^[a-f0-9]{64}$/.test(f.sha256)&&path.isAbsolute(f.filePath||'')) add(f.sha256,f.filePath);
    } catch {}
    const original=this.packs.get('nr-3108')?.files.find(f=>/nvngx_dlssnr\.dll$/.test(f.path));
    if(original)add(original.sha256,path.join(this.userData,'neural-models/bundled-310.8.SF-v2.dll'));
    return index;
  }
  checkCancelled() { if(this.controller?.signal.aborted) throw error('组件下载已取消，游戏文件未修改。'); }
  async copy(source,dest) {
    await fs.promises.mkdir(path.dirname(dest),{recursive:true});
    // Never hard-link to a user-owned source: later changes to that source must
    // not silently alter a validated cache or an older game's rollback source.
    await fs.promises.copyFile(source,dest);
  }
  async localFile(f,index) {
    const candidates=[...(index.get(f.sha256) || []),...([this.bundledRoot,...this.legacyRoots].filter(Boolean).map(r=>safe(r,f.path)))];
    for (const file of candidates) {
      const rel = path.relative(this.root,file);
      if (!path.isAbsolute(rel) && !rel.startsWith('..' + path.sep)) {
        try { safe(this.root,rel); } catch { continue; }
      }
      if (await this.valid(file,f)) return file;
    }
    return null;
  }
  async localArchive(pack,index) {
    for (const file of index.get(pack.sha256) || []) if (await this.valid(file,pack)) return file;
    return null;
  }
  async plan(p,index) {
    const copies=[],direct=[],archived=[];
    for (const f of p.files) {
      const local=await this.localFile(f,index);
      if (local) copies.push({file:local,rel:f.path});
      else if (p.direct?.[f.path]) direct.push({...f,url:p.direct[f.path]});
      else archived.push(f);
    }
    const archive=archived.length && !p.bundled ? await this.localArchive(p,index) : null;
    const size=direct.reduce((n,f)=>n+f.size,0)+(archived.length && !archive ? p.size || 0 : 0);
    return {copies,direct,archived,archive,size};
  }
  async obtain(p,index,temp,position={}) {
    const total=transferSize(p);
    const tag={id:p.id,name:p.name,index:position.index,count:position.count,overallTotal:position.overallTotal || total};
    const plan=await this.plan(p,index);
    this.checkCancelled();
    if(p.bundled && plan.archived.length) throw error('中文适配组件不完整，请重新下载管理器。');
    let offset=total-plan.size;
    const download=async (asset,destination)=>{
      this.checkCancelled();
      await fs.promises.mkdir(path.dirname(destination),{recursive:true});
      try {
        await downloadWithSources(asset,{
          cacheRoot:this.root,destination,fetcher:this.fetcher,signal:this.controller.signal,
          mirror:position.mirror || '',priority:position.priority || 'mirror',
          purgeOnAbort:()=>this.discardOnAbort,
          onProgress:(loaded,source,sourceReason,connections)=>this.onProgress({stage:'download',...tag,loaded:offset+loaded,total,
            source,sourceReason,connections,overallLoaded:(position.overallLoaded || 0)+offset+loaded})
        });
      } catch (cause) { throw error('无法下载 '+p.name+'：'+cause.message); }
      offset+=asset.size;
    };
    for (const source of plan.copies) {
      this.checkCancelled();
      await this.copy(source.file,safe(temp,source.rel));
    }
    for (const f of plan.direct) await download(f,safe(temp,f.path));
    if (!plan.archived.length) return;
    const archive=safe(temp,'__archive.zip');
    if (plan.archive) await this.copy(plan.archive,archive);
    else await download(p,archive);
    this.checkCancelled();this.onProgress({stage:'verify',...tag,loaded:total,total});
    const extracted=safe(temp,'__unpacked');await fs.promises.mkdir(extracted);await unpack(archive,extracted,this.controller.signal);
    for(const f of plan.archived) {
      this.checkCancelled();
      const source=safe(extracted,f.archivePath || f.path);
      if(!await this.valid(source,f))throw error('组件压缩包内容与固定清单不一致');
      await this.copy(source,safe(temp,f.path));
    }
  }
  async prepare(ids,{mirror='',priority='mirror'}={}) {
    if(this.controller)throw error('组件准备正在进行');
    const packs=[...new Set(ids)].map(id=>this.pack(id));
    const overallTotal=packs.reduce((sum,p)=>sum+transferSize(p),0);
    let overallLoaded=0;
    this.controller=new AbortController();
    try {
      await this.sweepStale();
      const index=await this.localCandidates();
      for(const [position,p] of packs.entries()) {
        const at={index:position+1,count:packs.length,mirror,priority,overallLoaded,overallTotal};
        this.checkCancelled();
        this.onProgress({stage:'verify',id:p.id,name:p.name,loaded:0,total:transferSize(p),...at});
        const ready=await this.complete(this.payloadDir,p);
        this.checkCancelled();
        if(ready){overallLoaded+=transferSize(p);continue;}
        const stored=this.directory(p);
        const storedReady=await this.complete(stored,p);
        this.checkCancelled();
        if(!storedReady) {
          const temp=safe(this.root,'staging/'+crypto.randomUUID());await fs.promises.mkdir(temp,{recursive:true});
          try {
            this.onProgress({stage:'prepare',id:p.id,name:p.name,loaded:0,total:transferSize(p),...at});
            await this.obtain(p,index,temp,at);this.checkCancelled();
            if(!await this.complete(temp,p))throw error('组件缓存校验失败');
            // Hashing can outlive a cancel click; do not publish that result.
            this.checkCancelled();
            await fs.promises.mkdir(stored,{recursive:true});
            for(const f of p.files) {const dest=safe(stored,f.path);await fs.promises.mkdir(path.dirname(dest),{recursive:true});await publishFile(safe(temp,f.path),dest);}
          } finally {await fs.promises.rm(temp,{recursive:true,force:true});}
        }
        for(const f of p.files) {
          const source=safe(stored,f.path),dest=safe(this.payloadDir,f.path);
          const viewReady=await this.valid(dest,f);
          this.checkCancelled();
          if(viewReady)continue;
          await fs.promises.mkdir(path.dirname(dest),{recursive:true});
          const pending=dest+'.'+crypto.randomUUID()+'.pending';
          try {try{await fs.promises.link(source,pending);}catch{await fs.promises.copyFile(source,pending);}this.checkCancelled();await publishFile(pending,dest);}
          finally {await fs.promises.rm(pending,{force:true});}
        }
        // A completed rename remains cached, but a late stop must not report ready.
        this.checkCancelled();
        this.onProgress({stage:'ready',id:p.id,name:p.name,loaded:transferSize(p),total:transferSize(p),...at,overallLoaded:overallLoaded+transferSize(p)});
        overallLoaded+=transferSize(p);
      }
      this.checkCancelled();
      return {ok:true};
    } catch(e) {
      // A cancellation is a normal outcome the caller reports in place, not a
      // failure that has to reach the person as an error string.
      if(this.controller.signal.aborted) return {ok:false,cancelled:true,discarded:this.discardOnAbort,message:this.discardOnAbort?'组件下载已取消，临时分段已清理，游戏文件未修改。':'组件下载已暂停，已保留进度；再次准备将继续，游戏文件未修改。'};
      throw e;
    }
    finally {
      this.controller=null;
      this.discardOnAbort=false;
      // The parent is only a container; leaving an empty one behind invites
      // the next crash to look like a leak.
      await fs.promises.rmdir(safe(this.root,'staging')).catch(()=>{});
    }
  }
  // staging/ only exists for the run that created it, and partial ranges are
  // reusable for a day. Anything older is the remains of a killed process.
  async sweepStale() {
    await fs.promises.rm(safe(this.root,'staging'),{recursive:true,force:true}).catch(()=>{});
    await sweepPartials(this.root).catch(()=>{});
  }
}
module.exports={RuntimePayload,requiredPacks};
