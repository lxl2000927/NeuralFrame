'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const { finished } = require('node:stream/promises');
const publishFile = require('./publish-file');
const pe=require('./pe'),journal=require('./file-journal');
const {DEFINITIONS,builtins,requiredPackageFiles}=require('./component-definitions');
const {componentCompatibility,modelRequirements,selectionBlockReason}=require('./component-compatibility');
const {validatePolicyEntry,normalizePolicies,ENGINE_COMPONENTS,OPTISCALER_COMPONENT}=require('../shared/game-version-policy');
const { componentRecordPath } = require('./component-record-path');
const { pathKey } = require('./path-key');
const {catalogPresence,validMember}=require('./catalog-presence');
const key=p=>path.resolve(p).toLowerCase();
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const fail=m=>Object.assign(Error(m),{code:'errComponentLibrary'});
function presetMarker(dir,id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw fail('游戏组件选择记录损坏');
  return journal.safePath(dir,`_DLSS5_Backup/.transactions/${id}/preset-committed.json`);
}
async function digest(file) {
  const hash = crypto.createHash('sha256');
  const input = fs.createReadStream(file, { highWaterMark: 1024 * 1024 });
  const closed = finished(input, { cleanup: true });
  input.on('data', chunk => hash.update(chunk));
  await closed;
  return hash.digest('hex');
}

function read(file,fallback){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw fail('组件记录损坏：'+path.basename(file));}}
function readSeed(file) {
  try {
    const seed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return seed && typeof seed === 'object' && !Array.isArray(seed) ? seed : null;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}
function safe(root,rel){if(!validMember(rel))throw fail('无效的组件路径');return journal.safePath(root,rel);}
function temporaryCacheDirectories(root) {
  return ['partial-downloads', 'runtime/partial-downloads', 'downloads', 'staging'].map(rel => safe(root, rel));
}
function directoryBytes(directory) {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(directory, {withFileTypes:true})) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) total += directoryBytes(file);
      else if (entry.isFile()) total += fs.lstatSync(file).size;
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return total;
}
function runtimeCaches(userData) {
  const root = path.join(userData, 'components');
  if (!fs.lstatSync(root, {throwIfNoEntry:false})?.isDirectory()) return [];
  const {DGVOODOO, LUMENITE} = require('./runtime-components');
  const specs = [
    ['dgVoodoo2', DGVOODOO.version], ['LumeniteFX', LUMENITE.commit.slice(0,8)],
    ...require('./optiscaler').releases(userData).map(release => ['OptiScaler', release.version]),
  ];
  const rows = [];
  for (const [name, version] of specs) {
    const base = name + '-' + version;
    const runtimeFiles = [];
    let size = 0, modified = 0;
    for (const filename of [base, base + '.zip']) {
      const file = path.join(root, filename);
      const stat = fs.lstatSync(file, {throwIfNoEntry:false});
      if (filename === base ? !stat?.isDirectory() : !stat?.isFile()) continue;
      runtimeFiles.push(filename);
      size += stat.isDirectory() ? directoryBytes(file) : stat.size;
      modified = Math.max(modified, stat.mtimeMs);
      if (stat.isDirectory()) {
        const proof = fs.lstatSync(path.join(file, '.preview-proof.json'), {throwIfNoEntry:false});
        if (proof?.isFile()) modified = Math.max(modified, proof.mtimeMs);
      }
    }
    if (runtimeFiles.length) rows.push({id:'runtime-' + base, component:name === 'OptiScaler' ? 'optiscaler' : name,
      version, source:name, at:new Date(modified).toISOString(), size, selected:false, bundled:false,
      redownloadable:true, removable:true, protectedReason:'', runtimeFiles});
  }
  return rows;
}
function installedPackageReferences(manifest) {
  const refs = [];
  const revisions = manifest.componentHistory || [];
  for (const selection of [manifest.componentSelection,...revisions.flatMap(entry=>[entry.previousSelection,entry.previousInstalledSelection])]) {
    for (const [component,id] of Object.entries(selection || {})) refs.push({component,id});
  }
  if (manifest.route === 'encore' || (!manifest.route && manifest.mfg?.backend === 'encore')) {
    const engine = manifest.encore || {};
    const bin = path.posix.dirname(String(manifest.game?.exe || '').replace(/\\/g,'/'));
    const proxy = path.posix.join(bin,engine.proxy || 'version.dll').toLowerCase();
    const file = Object.entries(engine.files || {}).find(([rel])=>rel.replace(/\\/g,'/').toLowerCase()===proxy);
    refs.push({component:'encore',id:engine.packageId || manifest.encorePackageId,sha:file?.[1]});
  }
  if (manifest.route === 'wuwa-proxy' || (!manifest.route && manifest.mfg?.backend === 'wuwa-proxy')) {
    const loader = manifest.mfgLoader || {};
    refs.push({component:'mfg-universal',id:loader.packageId || manifest.mfg?.packageId || manifest.mfgPackageId,sha:loader.sha256 || manifest.mfg?.sha256});
  }
  if (manifest.neuralRendering?.sha256) refs.push({component:'dlss-nr',sha:manifest.neuralRendering.sha256});
  if (manifest.graphicsRoute?.mfgPackageId) refs.push({component:'mfg-universal',id:manifest.graphicsRoute.mfgPackageId});
  if (manifest.graphicsRoute?.intelPackageId) refs.push({component:'xemfg-intel',id:manifest.graphicsRoute.intelPackageId});
  return refs;
}
class ComponentLibrary {
  constructor(userData,{payloadDir,bundledRoot,overlayDir,gameDirectories=()=>[]}={}){this.userData=userData;this.root=path.join(userData,'component-library-v1');this.payloadDir=payloadDir;this.bundledRoot=bundledRoot;this.overlayDir=overlayDir;this.gameDirectories=gameDirectories;this.manifestRefs=new Map();this.initialized=false;this.ready=null;}
  catalog(){const data=read(path.join(this.root,'catalog.json'),{schema:1,packages:[]});if(data.schema!==1||!Array.isArray(data.packages))throw fail('不支持的组件目录格式');return data;}
  async init(){if(this.initialized)return;if(this.ready)return this.ready;this.ready=(async()=>{
    const marker=path.join(this.root,'seed.json'),previous=readSeed(marker);
    const previousContents=JSON.stringify(previous),seed=previous || {};
    this.warnings=[];
    const candidates=this.payloadDir?builtins(this.payloadDir,this.overlayDir,this.bundledRoot):[];
    const adapted = new Map(this.catalog().packages.filter(p => p.trustedAdapter).map(p => [p.id, p]));
    // Only seed on explicit library use. An app update appends new snapshots;
    // it never overwrites existing packages or game selections.
    for (const spec of candidates) {
      const key = spec.component + spec.version;
      const stamp = hash(JSON.stringify(Object.entries(spec.files).map(([name, file]) => {
        const stat = fs.statSync(file);
        return [name, file, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs];
      })));
      // Older seed records only held the stamp, even if a manual import had
      // won deduplication. Reconcile those records once against the actual bytes.
      const cached = adapted.get(seed[key]?.id);
      // The runtime view and library snapshot are separate copies. An intact
      // runtime cache must not conceal a deleted or changed library file.
      // Remember verified metadata so normal startup does not rehash every DLL.
      const localStamp = cached && this.cacheStamp(cached);
      if (seed[key]?.stamp === stamp && localStamp && seed[key].localStamp === localStamp) continue;
      let installed;
      try { installed = await this.importPackage(spec); }
      catch (error) {
        if (!error.noticeMismatch) throw error;
        this.warnings.push(error.message); continue;
      }
      seed[key] = { stamp, id: installed.id, localStamp: this.cacheStamp(installed) };
    }
    await this.importLegacyModels(seed);
    for (const pkg of this.catalog().packages) {
      if (pkg.component!=='dlss-nr' || modelRequirements(pkg)) continue;
      const file=pkg.files.find(f=>f.rel==='nvngx_dlssnr.dll');
      if (!file) continue;
      const source=safe(this.directory(pkg),file.rel);
      const info=require('./neural-models').inspectNeuralModelBinary(source);
      if (info.valid && info.sha256===file.sha256)
        await this.importPackage({...pkg,files:{[file.rel]:source}});
    }
    if (JSON.stringify(seed) !== previousContents) await journal.atomicJson(marker, seed);
    this.initialized=true;
  })();try{await this.ready;}finally{this.ready=null;}}
  async importLegacyModels(seed) {
    const warnings = require('./user-profile').migrationWarnings(this.userData);
    this.warnings.push(...new Set(warnings));
    let rows;
    try {
      rows = require('./neural-models').readCustomModelsIndex(this.userData);
    } catch {
      if (!warnings.length) this.warnings.push('旧模型索引无法读取，可从原 DLL 重新导入。');
      return;
    }
    const migrated = {};
    const packages = new Map(this.catalog().packages.filter(p => p.component === 'dlss-nr').map(p => [p.id, p]));
    for (const row of rows) {
      if (typeof row?.filePath !== 'string' || !path.isAbsolute(row.filePath)) {
        if (!this.warnings.includes('旧模型索引含无效路径。')) this.warnings.push('旧模型索引含无效路径。');
        continue;
      }
      try {
        const id = hash(key(row.filePath));
        const previous = seed.legacyModels?.[id];
        const stat = fs.lstatSync(row.filePath);
        const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
        const cached = packages.get(previous?.id);
        if (stat.isFile() && previous?.stamp === stamp && cached && previous.localStamp && previous.localStamp === this.cacheStamp(cached)) {
          migrated[id] = previous;
          continue;
        }
        const imported = await this.importPackage({component:'dlss-nr', version:row.version, files:{'nvngx_dlssnr.dll':row.filePath}, source:'从旧模型库迁入'});
        migrated[id] = {stamp, id:imported.id, localStamp:this.cacheStamp(imported)};
      } catch {
        this.warnings.push('旧模型未迁入：' + row.filePath);
      }
    }
    seed.legacyModels = migrated;
  }
  package(id){if(!/^[a-f0-9]{64}$/.test(String(id)))throw fail('无效的组件版本');const p=this.catalog().packages.find(p=>p.id===id);if(!p||!DEFINITIONS[p.component])throw fail('组件版本不存在');return p;}
  directory(p){return safe(path.join(this.root,'packages'),p.id);}
  cacheStamp(p){
    try {
      return hash(JSON.stringify(p.files.map(f => {
        const stat = fs.lstatSync(safe(this.directory(p), f.rel));
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== f.size) throw fail('组件缓存已变化');
        return [f.rel, f.sha256, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs];
      })));
    } catch { return null; }
  }
  async verify(p){for(const f of p.files){const file=safe(this.directory(p),f.rel);if(!fs.existsSync(file)||await digest(file)!==f.sha256)throw fail('组件文件已变化或缺失，请重新下载：'+f.rel);}return p;}
  compatibility(p,snapshot){return componentCompatibility(p,this.userData,snapshot);}
  importPackage(spec, signal){
    // First-use seeding can overlap a manual import already in flight. Each
    // publication reads and replaces the catalog, so keep these writes ordered.
    const pending = (this.importPending || Promise.resolve()).then(() => this.importOnePackage(spec, signal));
    this.importPending = pending.catch(() => {});
    return pending;
  }
  async importOnePackage(spec, signal){
    signal?.throwIfAborted();
    const def=DEFINITIONS[spec.component];if(!def)throw fail('未知组件');
    if(!spec.files||!Object.keys(spec.files).length||Object.keys(spec.files).length>200)throw fail('无效的组件清单');
    const names=Object.keys(spec.files);
    const archiveOnly=spec.patchArchive && names.length===1 && /\.zip$/i.test(names[0]) && /^[a-f0-9]{64}$/.test(spec.archiveSha256);
    const expected=archiveOnly ? [] : requiredPackageFiles(spec.component,names);
    if(expected.length&&expected.some(n=>!spec.files[n]))throw fail('组件包不完整，缺少配套文件');
    if(expected.length&&Object.keys(spec.files).some(n=>!expected.includes(n)&&!def.optionalFiles?.includes(n)))throw fail('组件包含未声明文件');
    const entries=[];
    for(const [rel,file] of Object.entries(spec.files).sort(([a],[b])=>a.localeCompare(b))){safe(this.root,rel);const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>512*1024*1024)throw fail('无效或过大的组件文件');
      const binary=/\.(dll|asi|addon32|addon64|exe)$/i.test(rel);
      const bits=pe.getBitness(file,{dllOnly:binary&&!/\.exe$/i.test(rel)});
      if(binary&&!bits)throw fail('不是有效的 Windows 二进制：'+rel);
      if(binary&&/32|winmm/i.test(rel)&&bits!==32)throw fail('需要 32 位组件：'+rel);
      if(binary&&!/32|winmm/i.test(rel)&&bits!==64)throw fail('需要 64 位组件：'+rel);
      let sha256,architectures;
      if (binary && (spec.component === 'dlss-nr' || spec.component === 'dlss-fg')) {
        const isModel = spec.component === 'dlss-nr';
        const info = isModel ? require('./neural-models').inspectNeuralModelBinary(file, {fresh:true}) : require('./mfg-manager').inspectDlssgBinary(file);
        if (!info.valid) throw fail(isModel ? '不是有效的神经渲染模型' : '不是有效的 NVIDIA 帧生成运行库');
        sha256 = info.sha256;
        if (isModel) architectures=info.architectures;
      }
      if (binary && (spec.component === 'dlss-sr' || spec.component === 'dlss-rr')) {
        const feature = spec.component === 'dlss-sr' ? 'sr' : 'rr';
        const product = feature === 'sr' ? 'DLSS Super Resolution' : 'DLSS Ray Reconstruction';
        const identified = pe.matchesNvidiaFeature(file, feature) && (pe.versionMentions(file, product) ||
          require('./neural-models').identifyNgxBuffer(await fs.promises.readFile(file)).kind === 'dlss_' + feature);
        if (!identified) throw fail(feature === 'sr' ? '不是有效的 DLSS 超分运行库' : '不是有效的 DLSS 光线重建运行库');
      }
      entries.push({rel,sha256:sha256 || await digest(file),size:st.size,version:binary?pe.getFileVersion(file):null,bitness:bits||null,...(architectures && {architectures})});
    }
    if (entries.length===1 && /\.zip$/i.test(entries[0].rel) && spec.archiveSha256 && entries[0].sha256!==spec.archiveSha256)
      throw fail('组件压缩包校验失败');
    const describeEngine=['encore','mfg-universal'].includes(spec.component) ? files=>require('./engine-packages').describe(spec.component,{files},this.userData) : null;
    const assessed=describeEngine?.(entries);
    if (assessed?.noticeMismatch || assessed?.streamlineMismatch) throw Object.assign(fail(assessed.reason),{noticeMismatch:true});
    // Adding the upstream notice to an existing engine does not create a
    // second engine identity or invalidate saved game package selections.
    const identityEntries=entries.filter(f=>!def.optionalFiles?.includes(f.rel));
    const id=hash(JSON.stringify([spec.component,identityEntries.map(f=>[f.rel,f.sha256])])),catalog=this.catalog();
    const existing=catalog.packages.find(p=>p.id===id);
    let updated = existing && !existing.trustedAdapter && spec.trustedAdapter === true
      ? { ...existing, trustedAdapter: true, version: String(spec.version || existing.version).slice(0,100), source: String(spec.source || '已适配组件缓存').slice(0,200) }
      : null;
    if(existing){
      if (entries[0]?.architectures && !existing.files[0].architectures)
        updated={...(updated || existing),files:entries};
      if (spec.archiveSha256 && spec.archiveSha256 !== existing.archiveSha256 &&
          !existing.releaseArchives?.some(a => a.sha256 === spec.archiveSha256)) {
        const archive = {sha256:spec.archiveSha256, releaseUrl:spec.releaseUrl || null};
        updated = {...(updated || existing), releaseArchives:[...(existing.releaseArchives || []), archive]};
      }
      let valid = !describeEngine?.(existing.files).noticeMismatch && !describeEngine?.(existing.files).streamlineMismatch;
      try { await this.verify(existing); } catch { valid = false; }
      if(entries.some(f=>def.optionalFiles?.includes(f.rel)&&!existing.files.some(old=>old.rel===f.rel&&old.sha256===f.sha256)))valid=false;
      signal?.throwIfAborted();
      if (valid) {
        if (!updated) return existing;
        // The catalog is the publication point. If it fails, seeding retries
        // on the next read, without copying or duplicating identical binaries.
        await journal.atomicJson(safe(this.directory(existing), 'package.json'), updated);
        catalog.packages[catalog.packages.indexOf(existing)] = updated;
        await journal.atomicJson(path.join(this.root, 'catalog.json'), catalog);
        return updated;
      }
    }
    const retained=[];
    for (const file of existing?.files || []) {
      if (!def.optionalFiles?.includes(file.rel) || entries.some(f=>f.rel===file.rel)) continue;
      const checkRetained=describeEngine?.([...entries,file]);
      if (checkRetained?.noticeMismatch || checkRetained?.streamlineMismatch) continue;
      const previous=safe(this.directory(existing),file.rel);
      if (fs.existsSync(previous) && await digest(previous)===file.sha256) retained.push(file);
    }
    const temp=path.join(this.root,'staging',crypto.randomUUID());await fs.promises.mkdir(temp,{recursive:true});
    try{for(const f of entries){const dest=safe(temp,f.rel);await fs.promises.mkdir(path.dirname(dest),{recursive:true});await fs.promises.copyFile(spec.files[f.rel],dest);if(await digest(dest)!==f.sha256)throw fail('复制期间组件发生变化');}
      const p=existing?{...(updated || existing),files:[...entries,...retained]}:{id,component:spec.component,version:String(spec.version||entries[0]?.version||'手动导入').slice(0,100),files:entries,source:String(spec.source||'手动导入').slice(0,200),releaseUrl:spec.releaseUrl||null,archiveSha256:spec.archiveSha256||null,at:new Date().toISOString(),trustedAdapter:spec.trustedAdapter===true};
      await journal.atomicJson(path.join(temp,'package.json'),p);
      const dest=this.directory(p);await fs.promises.mkdir(path.dirname(dest),{recursive:true});
      // Publication cannot be interrupted once the first file has been committed.
      signal?.throwIfAborted();
      if(fs.existsSync(dest)){
        for(const f of entries){const target=safe(dest,f.rel);await fs.promises.mkdir(path.dirname(target),{recursive:true});await publishFile(safe(temp,f.rel),target);}
        await publishFile(path.join(temp,'package.json'),safe(dest,'package.json'));
      }else await fs.promises.rename(temp,dest);
      if(existing)catalog.packages[catalog.packages.indexOf(existing)]=p;else catalog.packages.push(p);
      await journal.atomicJson(path.join(this.root,'catalog.json'),catalog);return p;
    }finally{await fs.promises.rm(temp,{recursive:true,force:true});}
  }
  profileFile(dir){if(typeof dir!=='string'||!path.isAbsolute(dir)||!fs.existsSync(dir))throw fail('无效的游戏目录');return componentRecordPath(path.join(this.root,'games'),dir);}
  profile(dir) {
    const p = read(this.profileFile(dir), {schema:1,dir:path.resolve(dir),selected:{},history:[]});
    return this.resolveProfile(dir,p);
  }
  // Slow or disconnected game volumes must not block the desktop while the
  // editor reads the selected versions. Mutations still use profile() above.
  async profileForView(dir) {
    if(typeof dir!=='string'||!path.isAbsolute(dir)) throw fail('无效的游戏目录');
    const stat=await fs.promises.stat(dir).catch(()=>null);
    if (!stat?.isDirectory()) throw fail('无效的游戏目录');
    const file=componentRecordPath(path.join(this.root,'games'),dir);
    let p;
    try { p=JSON.parse(await fs.promises.readFile(file,'utf8')); }
    catch(error) {
      if (error.code!=='ENOENT') throw fail('组件记录损坏：'+path.basename(file));
      p={schema:1,dir:path.resolve(dir),selected:{},history:[]};
    }
    return this.resolveProfile(dir,p);
  }
  resolveProfile(dir,p) {
    if (p?.schema !== 1 || typeof p.dir !== 'string' || !path.isAbsolute(p.dir) ||
        pathKey(p.dir) !== pathKey(dir) || !p.selected || !Array.isArray(p.history) ||
        (p.policies !== undefined && (!p.policies || typeof p.policies !== 'object' || Array.isArray(p.policies))))
      throw fail('游戏组件选择记录损坏');
    let profile = p;
    if (p.pendingPreset) {
      const {pendingPreset, ...rest} = p;
      profile = {...rest};
      const pending = read(journal.safePath(dir,'_DLSS5_Backup/pending-switch.json'),null);
      if (!(pending?.folder === '_DLSS5_Backup/.transactions/' + pendingPreset.id && pending.phase !== 'external-commit')) {
        const marker = read(presetMarker(dir,pendingPreset.id),null);
        if (marker === pendingPreset.id) {
          profile.selected = pendingPreset.selected;
          if (pendingPreset.policies !== undefined) profile.policies = pendingPreset.policies;
        }
      }
    }
    const rawPolicies = profile.policies && typeof profile.policies === 'object' ? profile.policies : undefined;
    return {...profile, policies: normalizePolicies(rawPolicies, profile.selected)};
  }
  mergePolicies(basePolicies, selected, choices = {}, policyPatch = {}) {
    const policies = { ...basePolicies };
    for (const [component, id] of Object.entries(choices)) {
      if (id) policies[component] = {mode:'pinned',packageId:id};
      else delete policies[component];
    }
    for (const [component, entry] of Object.entries(policyPatch || {})) {
      if (!Object.hasOwn(DEFINITIONS,component) && component !== OPTISCALER_COMPONENT)
        throw fail('无效的组件版本策略');
      const clean = validatePolicyEntry(component,entry);
      // Keep the explicit default while it masks a previously deployed pin
      // or an older OptiScaler preference in settings.json.
      if (clean && clean.mode !== 'recommended') policies[component] = clean;
      else if (selected[component] || component === OPTISCALER_COMPONENT) policies[component] = {mode:'recommended'};
      else delete policies[component];
    }
    return policies;
  }
  savePolicies(dir, patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw fail('无效的组件版本策略');
    const profile = this.profile(dir);
    const policies = this.mergePolicies(profile.policies,profile.selected,{},patch);
    require('./atomic-json-sync')(fs,this.profileFile(dir),{...profile,policies});
    return {ok:true,policies};
  }
  async clearSelection(dir) {
    const file = this.profileFile(dir);
    const raw = read(file, {schema:1,dir:path.resolve(dir),selected:{},history:[]});
    const profile = this.resolveProfile(dir, raw);
    const cleared = new Set([
      ...Object.keys(profile.selected),
      ...Object.entries(profile.policies || {}).filter(([, entry]) => entry?.mode && entry.mode !== 'recommended').map(([k]) => k),
    ]);
    const hasRawPolicies = Boolean(raw.policies && Object.keys(raw.policies).length);
    if (cleared.size || hasRawPolicies) {
      await journal.atomicJson(file, {...profile, selected:{}, policies:{}});
    }
    return cleared.size;
  }
  async savePresetChoices(dir, choices, expected, policyPatch) {
    // Only the choices bound to this reviewed operation belong to the preset.
    const file = this.profileFile(dir);
    const raw = read(file, {schema:1,dir:path.resolve(dir),selected:{},history:[]});
    const profile = this.resolveProfile(dir, raw);
    for (const key of Object.keys(choices)) {
      if ((profile.selected[key] || '') !== (expected[key] || ''))
        throw fail('预设应用后组件版本选择已改变，请查看组件清单。');
    }
    const selected = Object.fromEntries(Object.entries({...profile.selected,...choices}).filter(([,id]) => id));
    const policies = this.mergePolicies(profile.policies, selected, choices, policyPatch);
    const id = journal.afterSettlement(dir, async () => {
      if (read(file,null)?.pendingPreset?.id !== id) return;
      await journal.atomicJson(file,this.profile(dir));
      if (read(marker,null) === id) {
        await fs.promises.unlink(marker);
        await fs.promises.rmdir(path.dirname(marker));
      }
    });
    if (!id) {
      await journal.atomicJson(file,{...profile,selected,policies});
      return;
    }
    // Only the trusted profile supplies the selections. The game-local marker
    // participates in the same rollback as the DLLs and contains just a UUID.
    const marker = presetMarker(dir,id);
    await journal.capture(dir,marker);
    await journal.atomicJson(marker,id);
    await journal.atomicJson(file,{...profile,pendingPreset:{id,selected,policies}});
  }
  async validateSelection(selection) {
    if (!selection || typeof selection !== 'object' || Array.isArray(selection)) throw fail('无效的版本选择');
    const clean = {};
    for (const [component,id] of Object.entries(selection)) {
      if (!id) continue;
      const p = this.package(id);
      const blocked = selectionBlockReason(component, p, this.compatibility(p));
      if (blocked) throw fail(blocked);
      await this.verify(p);
      clean[component]=id;
    }
    return clean;
  }
  async markUsed(selection) {
    const used = new Set(Object.values(selection).filter(Boolean));
    if (used.size) {
      const catalog = this.catalog();
      const at = new Date().toISOString();
      for (const pkg of catalog.packages) if (used.has(pkg.id)) pkg.lastUsedAt = at;
      await journal.atomicJson(path.join(this.root,'catalog.json'),catalog);
    }
  }
  async select(dir, selection, reviewed) {
    const clean = await this.validateSelection(selection);
    // A reviewed deployment records usage only after confirmation and disk
    // verification. The local marker keeps the selection tied to rollback.
    if (reviewed) await this.savePresetChoices(dir,reviewed.changes,reviewed.expected,reviewed.policies);
    else {
      const file = this.profileFile(dir);
      const raw = read(file, {schema:1,dir:path.resolve(dir),selected:{},history:[]});
      const profile = this.resolveProfile(dir, raw);
      const preserved = {};
      for (const [component, entry] of Object.entries(profile.policies || {})) {
        if (ENGINE_COMPONENTS.includes(component) || component === OPTISCALER_COMPONENT) preserved[component] = entry;
      }
      for (const [component, id] of Object.entries(clean)) {
        preserved[component] = { mode: 'pinned', packageId: id };
      }
      await journal.atomicJson(file,{...profile,selected:clean,policies:preserved});
      await this.markUsed(clean);
    }
    return {ok:true};
  }
  referencedOptiScalerVersions() {
    const versions = new Set();
    const directory = path.join(this.root, 'games');
    let files;
    try { files = fs.readdirSync(directory, {withFileTypes:true}); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    for (const file of files) {
      if (!file.isFile() || !/^[a-f0-9]{64}\.json$/i.test(file.name)) continue;
      try {
        const profile = JSON.parse(fs.readFileSync(path.join(directory, file.name), 'utf8'));
        const version = profile?.policies?.optiscaler?.buildVersion;
        if (typeof version === 'string' && version) versions.add(version);
      } catch {
        // Damaged records are handled conservatively by referencedPackages.
      }
    }
    return [...versions];
  }
  referencedPackages(packages, extraGameDirectories = [], inspectManifest) {
    const known = new Set(packages.map(p => p.id)), referenced = new Set(), uncertain = new Set();
    const dirs = new Set(extraGameDirectories);
    const directory = path.join(this.root, 'games');
    let files;
    try { files = fs.readdirSync(directory, {withFileTypes:true}); }
    catch (error) { if (error.code === 'ENOENT') files=[]; else throw error; }
    const collect = value => {
      if (typeof value === 'string') { if (known.has(value)) referenced.add(value); return; }
      if (!value || typeof value !== 'object') return;
      for (const child of Object.values(value)) collect(child);
    };
    for (const file of files) {
      if (!file.isFile() || !/^[a-f0-9]{64}\.json$/i.test(file.name)) continue;
      try {
        const profile=JSON.parse(fs.readFileSync(path.join(directory,file.name),'utf8'));
        collect(profile);
        if (typeof profile.dir==='string' && path.isAbsolute(profile.dir)) dirs.add(profile.dir);
      }
      catch {
        // Damaged evidence must fail closed: keep every package rather than
        // guessing which game selection or rollback record still references it.
        return {referenced,uncertain:known};
      }
    }
    const engineFile = {encore:'rtx-encore.dll','mfg-universal':'mfgunlocker.dll','dlss-nr':'nvngx_dlssnr.dll'};
    if (!packages.length) return {referenced,uncertain};
    const byIdentity=new Map(),byDigest=new Map();
    for (const p of packages) {
      byIdentity.set(p.component+':'+p.id,p.id);
      const file=p.files.find(f=>f.rel.toLowerCase()===engineFile[p.component]);
      if (file) byDigest.set(p.component+':'+file.sha256,p.id);
    }
    const mark=(refs,destination)=>{
      for (const ref of refs) {
        const id=byIdentity.get(ref.component+':'+ref.id) || byDigest.get(ref.component+':'+ref.sha);
        if (id) destination.add(id);
      }
    };
    let unreadableGames=false;
    try { for (const dir of this.gameDirectories()) if (typeof dir==='string' && path.isAbsolute(dir)) dirs.add(dir); }
    catch { unreadableGames=true; }
    const volumes=new Map();
    for (const dir of dirs) {
      const file=path.join(require('./apply').backupRoot(dir),'manifest.json');
      try {
        const stat=fs.lstatSync(file,{throwIfNoEntry:false});
        let stored=this.manifestRefs.get(file);
        if (!stat) {
          if (inspectManifest && extraGameDirectories.includes(dir) && !fs.statSync(dir,{throwIfNoEntry:false})) unreadableGames = true;
          if (!stored) {
            // On first startup a missing receipt on a disconnected drive says
            // nothing about its packages. Probe each volume once per cleanup.
            const volume=path.parse(dir).root;
            if (!volumes.has(volume)) volumes.set(volume,!!fs.statSync(volume,{throwIfNoEntry:false}));
            if (!volumes.get(volume)) unreadableGames=true;
            continue;
          }
          if (!fs.statSync(dir,{throwIfNoEntry:false})) {
            mark(stored.refs,uncertain);
            if (inspectManifest) unreadableGames=true;
          }
          else this.manifestRefs.delete(file);
          continue;
        }
        const stamp=[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
        if (!stored || stored.stamp!==stamp || inspectManifest) {
          const manifest=require('./backend-manager').readManifest(dir);
          if (!manifest) { this.manifestRefs.delete(file); continue; }
          inspectManifest?.(dir,manifest);
          stored={stamp,refs:installedPackageReferences(manifest)};
          if (this.manifestRefs.size>=512) this.manifestRefs.delete(this.manifestRefs.keys().next().value);
          this.manifestRefs.set(file,stored);
        }
        mark(stored.refs,referenced);
      } catch {
        // Unreadable receipts can also contain component selections needed for rollback.
        unreadableGames=true;
      }
    }
    return {referenced,uncertain:unreadableGames ? known : uncertain};
  }
  cacheInfo(extraGameDirectories, packages = this.catalog().packages, protectedReasons) {
    const {referenced,uncertain} = this.referencedPackages(packages, extraGameDirectories);
    const rows = packages.map(p => {
      const size = p.files.reduce((sum, file) => sum + (file.size || 0), 0);
      const selected = referenced.has(p.id), bundled = p.trustedAdapter === true;
      const redownloadable = !!(p.archiveSha256 || p.releaseArchives?.length);
      return {id:p.id, component:p.component, version:p.version, source:p.source, at:p.at || null,lastUsedAt:p.lastUsedAt || null,
        size, selected, bundled, redownloadable,
        removable:!selected && !bundled && redownloadable && !uncertain.has(p.id),
        protectedReason:selected ? '游戏选择或历史记录正在引用' : bundled ? '随软件维护的内置适配组件' : uncertain.has(p.id) ? '部分游戏安装或版本选择记录无法读取' : redownloadable ? '' : '手动导入组件需要原文件才能恢复'};
    });
    rows.push(...runtimeCaches(this.userData));
    for (const row of rows) {
      const reason = protectedReasons?.get(row.id);
      if (reason) { row.removable = false; row.protectedReason = reason; }
    }
    const partialBytes = temporaryCacheDirectories(this.root).reduce((bytes, directory) => bytes + directoryBytes(directory), 0);
    return {packages:rows, totalBytes:rows.reduce((sum, row) => sum + row.size, partialBytes),
      removableBytes:rows.filter(row => row.removable).reduce((sum, row) => sum + row.size, 0) + partialBytes,
      partialBytes};
  }
  async cleanCache({component='',olderThanDays=0,extraGameDirectories=[],protectedReasons}={}) {
    const cutoff=Number(olderThanDays)>0?Date.now()-Number(olderThanDays)*86400000:0;
    const before = this.cacheInfo(extraGameDirectories, undefined, protectedReasons), removed = before.packages.filter(row => row.removable &&
      (!component || row.component===component) && (!cutoff || Date.parse(row.lastUsedAt || row.at || '') < cutoff));
    const includeTemporary=!component&&!cutoff;
    const sources = removed.flatMap(row => row.runtimeFiles
      ? row.runtimeFiles.map(name => safe(this.userData, 'components/' + name))
      : [this.directory(this.package(row.id))]);
    const warning = await this.removeCacheFiles(sources, new Set(removed.map(row=>row.id)), includeTemporary);
    return {ok:true, removedPackages:removed.length, removedBytes:removed.reduce((sum,row)=>sum+row.size,0)+(includeTemporary?before.partialBytes:0),
      warning, cache:this.cacheInfo(extraGameDirectories, undefined, protectedReasons)};
  }
  async removeCacheFiles(sources, packageIds, includeTemporary = false) {
    const trash = safe(this.userData, path.relative(this.userData, path.join(this.root, 'cleanup-' + crypto.randomUUID())));
    await fs.promises.mkdir(trash, {recursive:true});
    const moved = [];
    let committed = false;
    try {
      for (const source of new Set(sources)) {
        safe(this.userData, path.relative(this.userData,source));
        if (!fs.existsSync(source)) continue;
        const staged = path.join(trash, String(moved.length));
        await fs.promises.rename(source, staged);
        moved.push({source, staged});
      }
      const catalog = this.catalog();
      catalog.packages = catalog.packages.filter(p => !packageIds.has(p.id));
      await journal.atomicJson(path.join(this.root, 'catalog.json'), catalog);
      committed = true;
    } catch (error) {
      if (!committed) for (const row of moved.reverse()) {
        if (fs.existsSync(row.staged)) await fs.promises.rename(row.staged, row.source);
      }
      throw error;
    }
    let warning = '';
    try {
      const directories = includeTemporary ? [trash, ...temporaryCacheDirectories(this.root)] : [trash];
      await Promise.all(directories.map(directory => fs.promises.rm(directory, {recursive:true,force:true})));
    } catch { warning = '组件记录已更新，部分临时文件稍后重试清理。'; }
    return warning;
  }
  async list(dir,{includeCache=true}={}) {
    await this.init();
    const checks=require('./component-patches').index(this.userData);
    const root=path.join(this.root,'packages');
    const present=catalogPresence(root);
    const packages=this.catalog().packages.map(p=>{
      const base=validMember(p.id) && path.join(root,p.id);
      return {...p,compatibility:this.compatibility(p,checks),
        engine:['encore','mfg-universal'].includes(p.component)
          ? require('./engine-packages').describe(p.component,p,this.userData,checks) : undefined,
        modelRequirements:modelRequirements(p),
        present:!!base && p.files.every(f=>present(base,f.rel,f.size))};
    });
    return {ok:true,root:this.root,definitions:DEFINITIONS,packages,warnings:this.warnings||[],profile:dir?this.profile(dir):null,
      ...(!dir && includeCache && {cache:this.cacheInfo(undefined, packages)})};
  }
  async apply(dir,selection,options){return require('./component-deploy').applySelection(this,dir,selection,options);}
  async rollback(dir,snapshotId){return require('./component-deploy').rollback(this,dir,snapshotId);}
}
module.exports={ComponentLibrary,digest,read,safe,hash,fail,runtimeCaches,installedPackageReferences};
