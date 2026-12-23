'use strict';
const {fs, readSource}=require('./preview-fs'),path=require('path'),crypto=require('crypto');
const {AsyncLocalStorage}=require('async_hooks');
const context=new AsyncLocalStorage(),journal=require('./file-journal'),pe=require('./pe');
const {fail,safe,digest: diskDigest}=require('./component-library');
const {selectionBlockReason}=require('./component-compatibility');
function digest(file) {
  const source = readSource(file);
  return Buffer.isBuffer(source) ? crypto.createHash('sha256').update(source).digest('hex') : diskDigest(source);
}
const same=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
function updateMfgFingerprint(manifest, rel, before, after) {
  const owned = manifest.mfg?.files?.[rel];
  if (owned?.installed === before) owned.installed = after;
}
function executableStamp(file) {
  try {
    const stat = fs.lstatSync(file);
    return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, stat.isFile(), stat.isSymbolicLink()].join(':');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}
function encoreUsesModel(dir, config, userDataDir) {
  let settings = config.encore || {};
  if (dir && settings.runtimeFiles === undefined) {
    const manifest = require('./backend-manager').readManifest(dir);
    if (manifest?.route === 'encore') {
      const exe = journal.safePath(dir, manifest.game.exe);
      if (!config.exePath || same(config.exePath, exe)) {
        if (manifest.encore?.runtimeFiles !== undefined) settings = {...settings, runtimeFiles:manifest.encore.runtimeFiles};
        else if (config.neuralMode === undefined && settings.neuralMode === undefined) {
          const current = require('./encore').inspect(dir, {chosen:{path:exe}}, manifest, userDataDir);
          if (current.error) throw fail(current.error);
          settings = {...current.settings, ...settings};
        }
      }
    }
  }
  return require('../shared/encore-runtimes').selected({...settings, neuralMode:config.neuralMode ?? settings.neuralMode}).includes('nr');
}
function resolveManagedSelection(lib, selected, request, dir) {
  const config = request.config || {};
  const {replaceComponentModel, expectedComponentModel, ...cleanConfig} = config;
  const cleanRequest = replaceComponentModel === undefined && expectedComponentModel === undefined ? request : {...request, config:cleanConfig};
  const route = config.route || request.requestedRoute || request.route;
  const anrNeural = route === 'anr' && config.graphics?.neural === true;
  if (request.kind === 'enhanced' && route !== 'encore' &&
      config.neuralMode === 'off' && (!config.mfgMode || config.mfgMode === 'off')) {
    // A saved preference must not reapply a pinned SR DLL over a subsequent game update.
    const preference = config.rememberNeuralModelOnly === true || (dir && config.neuralModelId &&
      Object.keys(selected).some(key=>key!=='dlss-nr') && require('./backend-manager').readManifest(dir)?.neuralRendering?.mode === 'off');
    if (preference) selected = selected['dlss-nr'] ? {'dlss-nr':selected['dlss-nr']} : {};
  }
  if (config.performanceMonitor !== undefined || route === 'hud') return {selection:{}, request:cleanRequest};
  if (require('./optional-graphics').isRoute(route)) {
    if (!anrNeural) return {selection:{}, request:cleanRequest};
    selected = selected['dlss-nr'] ? {'dlss-nr':selected['dlss-nr']} : {};
  }
  if (route === 'encore' && Object.keys(selected).some(id => id !== 'dlss-nr'))
    throw fail('Encore 使用固定配套运行库，请先在组件与版本中清除其他组件的版本覆盖；原选择不会自动删除。');
  if (request.kind !== 'enhanced') {
    if (route === 'encore' && !encoreUsesModel(dir,{...config,exePath:request.exePath || config.exePath},lib.userData)) selected = {};
    return {selection:selected, request:cleanRequest};
  }
  // The graphics installer owns its model, including every deep copy and the
  // manifest identity. Never let the generic component pass overwrite it later.
  const { 'dlss-nr': packageId, ...selection } = selected;
  if (!packageId && expectedComponentModel === undefined) return {selection, request:cleanRequest};
  const usesModel = route === 'encore' ? encoreUsesModel(dir, config, lib.userData) : anrNeural || (config.neuralMode && config.neuralMode !== 'off');
  const rememberChoice = route !== 'encore' && !anrNeural && cleanConfig.neuralMode === 'off' &&
    replaceComponentModel === true && typeof cleanConfig.neuralModelId === 'string' && !!cleanConfig.neuralModelId;
  if (!usesModel && !rememberChoice) {
    return { selection, request: cleanRequest };
  }
  if (expectedComponentModel !== undefined && expectedComponentModel !== packageId)
    throw fail('此游戏的组件模型选择已改变，请刷新后重新预览。');
  if (!packageId) return {selection, request:cleanRequest};

  const models = require('./neural-models');
  const id = models.normalizeModelId(cleanConfig.neuralModelId || (route === 'encore' && cleanConfig.encore?.neuralModelId));
  const replacing = replaceComponentModel === true && typeof id === 'string' && !!id;
  let pkg;
  try { pkg = lib.package(packageId); }
  catch (error) {
    if (replacing && !lib.catalog().packages.some(item=>item.id===packageId))
      return {selection, clearComponentModel:packageId, request:cleanRequest};
    throw error;
  }
  const file = pkg.files.find(entry => entry.rel === 'nvngx_dlssnr.dll');
  if (pkg.component !== 'dlss-nr' || !file) throw fail('所选组件不包含神经渲染模型');
  if (replacing) {
    // The reviewed old package identity comes from the catalog. Switching away
    // from it does not need its old cached bytes to still be present.
    const identity = {id:models.MODEL_DATABASE.find(model=>model.sha256===file.sha256)?.id, sha256:file.sha256};
    if (!models.matchesModelId(identity,id) || (cleanConfig.neuralModelSha256 && cleanConfig.neuralModelSha256 !== file.sha256))
      return {selection, clearComponentModel:packageId, request:cleanRequest};
  }
  if (!usesModel) return {selection, request:cleanRequest};
  const info = models.inspectNeuralModelBinary(safe(lib.directory(pkg), file.rel));
  if (!info.valid || info.sha256 !== file.sha256) throw fail('组件库中的神经渲染模型已变化或缺失，请重新导入');
  const matches = id ? models.matchesModelId(info, id) : cleanConfig.neuralMode !== 'legacy' || models.isLegacyModel(info.knownModel);
  if (!matches || (cleanConfig.neuralModelSha256 && cleanConfig.neuralModelSha256 !== info.sha256)) {
    throw fail(`档位选择的神经模型（${id || cleanConfig.neuralMode}）与此游戏在组件库中选择的模型（${info.modelId}）不同。请将两处设为同一模型，或在组件库清除此游戏的模型选择。`);
  }
  return {
    selection,
    request: { ...request, config: { ...cleanConfig, neuralModelId: info.modelId, neuralModelSha256: info.sha256 } }
  };
}
function claimGraphicsModel(dir, config) {
  const owner = context.getStore();
  if (!owner || !same(owner.dir, dir) || !owner.selected['dlss-nr']) return config;
  const resolved = resolveManagedSelection(owner.lib, owner.selected, {kind:'enhanced',config}, dir);
  owner.packages = owner.packages.filter(pkg => pkg.component !== 'dlss-nr');
  owner.remaining = resolved.selection;
  return resolved.request.config;
}
// Classic MFG consumes these overrides at its checked destinations. A second
// generic pass would rewrite a newer provider or one just restored by Off.
function claimClassicMfgFiles(dir,mode) {
  const owner = context.getStore();
  if (!owner || !same(owner.dir, dir)) return;
  if (mode && mode!=='off' && owner.packages.some(p=>p.component==='dlss-fg' && p.nativeOnly))
    throw fail('此 DLSS-G 版本仅适用于游戏原生帧生成，请先在组件与版本中清除该覆盖。');
  owner.remaining = {...owner.remaining};
  for (const component of ['dlss-fg','mfg-renodx','mfg-universal']) delete owner.remaining[component];
}
async function prepare(lib,selection){
  const packages=[];
  for(const [component,id] of Object.entries(selection||{})){
    const p=lib.package(id), compatibility=lib.compatibility(p);
    const blocked=selectionBlockReason(component,p,compatibility);
    if(blocked)throw fail(blocked);
    await lib.verify(p);
    for (const file of p.files) {
      if (/\.(dll|asi|addon32|addon64)$/i.test(file.rel) &&
          !pe.getBitness(safe(lib.directory(p),file.rel),{dllOnly:true})) throw fail('不是有效的游戏 DLL 或插件：'+file.rel);
    }
    if(component==='dlss-fg'&&!compatibility.nativeOnly&&!/^310\.9\.(0|1|16)\.0$/.test(p.files[0].version||''))throw fail('当前 MFG 适配层不支持这个帧生成运行库');
    if(component==='dlss-nr'){
      const models=require('./neural-models'),info=models.inspectNeuralModelBinary(safe(lib.directory(p),p.files[0].rel));
      const rows=await require('./install-guards').gpuInfo();
      if(!rows?.some(g=>models.evaluateModelGpuCompatibility(info,g.name,null).compatible))throw fail('神经模型与当前 GPU 架构不匹配，或无法读取显卡信息');
    }
    packages.push(compatibility.nativeOnly ? {...p,nativeOnly:true} : p);
  }
  return packages;
}
function match(p,filename){const name=path.basename(filename).toLowerCase();return p.files.find(f=>f.rel.toLowerCase()===name||(p.component==='mfg-universal'&&name==='mfgunlocker.asi'));}
// Only the install call that owns this async context sees the selected versions.
// Configuration writes and the localized/F8 adapters keep their existing sources.
function resolveSource(gameDir,src,dest){const c=context.getStore();if(!c||!same(c.dir,gameDir)||/[_]DLSS5_Backup[\\/]/i.test(dest))return src;
  for(const p of c.packages){if(p.nativeOnly)continue;const f=match(p,dest);if(f&&pe.getBitness(src,{dllOnly:true})===f.bitness)return safe(c.lib.directory(p),f.rel);}return src;
}
async function managed(lib,dir,selection,work){
  const owner = {lib, dir, packages:await prepare(lib,selection), selected:selection || {}, remaining:selection};
  const result = await context.run(owner,work);
  if(result?.ok===false)return result;
  // Installers can intentionally skip a same/newer bundled version. Explicit
  // library choices must still be honored, including a user-selected downgrade.
  // This pass only touches features the route left installed, never enables one.
  const applied=Object.keys(owner.remaining || {}).length
    ? await applySelection(lib,dir,owner.remaining,{strict:false}) : {ok:true,changed:0};
  return result&&typeof result==='object'?{...result,componentUpdate:applied}:result;
}
function routeFileHashes(manifest) {
  return new Map(Object.entries({...manifest?.encore?.files,...manifest?.encore?.reusedFiles,...manifest?.optiscaler?.fixedFiles, ...manifest?.graphicsRoute?.files, ...manifest?.performanceMonitor?.files})
    .map(([rel, sha256]) => [path.normalize(rel).toLowerCase(), sha256]));
}
function nativeRuntimeTargets(scan,manifest) {
  const files=new Set();
  if (scan.chosen?.bitness!==64 || scan.chosen.hasOptiScalerConfig || (manifest?.route && manifest.route!=='native') ||
      manifest?.mfg?.backend || manifest?.mfg?.mode && manifest.mfg.mode!=='off' ||
      manifest?.neuralRendering?.mode && manifest.neuralRendering.mode!=='off') return files;
  const bin=path.dirname(scan.chosen.path);
  if (['renodx-mfgunlock.addon64','renodx-dlss5.addon64','renodx-dlss.addon64','dlss5-feed.cfg',
    'MFGUnlocker.asi','OptiScaler/plugins/MFGUnlocker.asi','RTXMFG-Universal.json','MFG-Unlocker/RTXMFG-Universal.json','rtx-encore.jsonc','dlssg_sm86.ini'].some(name=>fs.existsSync(path.join(bin,name)))) return files;
  for (const item of scan.dlssFiles || []) {
    const feature=pe.nvidiaFeatureForName(item.name);
    if (!['fg','rr','sr'].includes(feature) || item.featureMismatch || item.bitness!==64 ||
        (item.xeMfgNgxDx12!==feature && item.xeMfgNgxVk!==feature) ||
        /(?:^|[\\/])(?:OptiScaler|host64|dlssg_sm86|RTXMFG-XeSS|_DLSS5_Backup)(?:[\\/]|$)/i.test(item.rel) ||
        !pe.versionMentions(item.path,'NVIDIA')) continue;
    files.add(path.resolve(item.path).toLowerCase());
  }
  return files;
}
function candidateFiles(dir, scan, manifest, acceptsName) {
  const files=new Set((scan.dlssFiles||[]).map(f=>f.path));
  for(const rel of [...(manifest?.added||[]),...(manifest?.replaced||[]).map(f=>f.rel)])files.add(journal.safePath(dir,rel));
  if (!scan.chosen) return files;
  const base=path.dirname(scan.chosen.path);
  for (const folder of [base, path.join(base,'host64'), path.join(base,'OptiScaler/plugins')]) {
    if (!fs.existsSync(folder)) continue;
    journal.safePath(dir, path.relative(dir, path.join(folder, '.component-check')));
    for (const name of fs.readdirSync(folder)) {
      if (acceptsName(name)) files.add(journal.safePath(dir,path.relative(dir,path.join(folder,name))));
    }
  }
  return files;
}
async function targets(dir,packages){
  const manifest=require('./backend-manager').readManifest(dir);
  const installedExe = manifest && journal.safePath(dir,manifest.game.exe);
  const scan = await require('./scan').scanGame(dir,installedExe);
  if(!scan.chosen)throw fail('未找到游戏主程序');
  if (installedExe && path.relative(installedExe, scan.chosen.path) !== '') throw fail('原安装的游戏主程序已变化，请重新选择安装目标。');
  const files = candidateFiles(dir, scan, manifest, name => packages.some(p => match(p, name)));
  const wuwa = require('./wuthering-waves'), isProtected = wuwa.protectedComponentFiles(wuwa.gameRoot(dir, scan.chosen.path));
  const rows=[], pinnedPackages=new Set(), protectedPackages=new Set(), mismatchedPackages=new Set(), pins=routeFileHashes(manifest);
  const native=packages.some(p=>p.nativeOnly) && nativeRuntimeTargets(scan,manifest);
  for (const file of files) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
    for (const p of packages) {
      const f = match(p,file);
      if (!f || pe.getBitness(file,{dllOnly:true}) !== f.bitness) continue;
      if (isProtected(file)) protectedPackages.add(p.id);
      else if (pins.has(path.relative(dir,file).toLowerCase())) pinnedPackages.add(p.id);
      else if (hasFeatureMismatch(file)) mismatchedPackages.add(p.id);
      else if (p.nativeOnly && !native.has(path.resolve(file).toLowerCase())) pinnedPackages.add(p.id);
      else rows.push({file,p,f});
    }
  }
  return{scan,manifest,rows,pinnedPackages,protectedPackages,mismatchedPackages};
}
function hasFeatureMismatch(file) {
  const feature = pe.nvidiaFeatureForName(file);
  return !!feature && !pe.matchesNvidiaFeature(file, feature);
}
function updateModelIdentity(dir, manifest, paths) {
  if (!manifest.neuralRendering || manifest.neuralRendering.mode === 'off') return false;
  const models = paths.filter(file => path.basename(file).toLowerCase() === 'nvngx_dlssnr.dll');
  if (!models.length) return false;
  const exe = journal.safePath(dir, manifest.game.exe);
  const exeDir = path.dirname(exe);
  const candidates = [pe.getBitness(exe) === 32 ? path.join(exeDir, 'host64', 'nvngx_dlssnr.dll') : null,
    path.join(exeDir, 'nvngx_dlssnr.dll'), ...models];
  const model = candidates.filter(Boolean).map(file => journal.safePath(dir, path.relative(dir, file))).find(file => fs.existsSync(file));
  const info = require('./neural-models').inspectNeuralModelBinary(model);
  const identity = {
    modelId: info.valid ? info.modelId : null, modelVersion: info.valid ? info.version : null,
    sha256: info.sha256 || null, architectures: info.architectures || []
  };
  const changed = Object.entries(identity).some(([key,value]) =>
    JSON.stringify(manifest.neuralRendering[key]) !== JSON.stringify(value));
  if (changed) Object.assign(manifest.neuralRendering, identity);
  return changed;
}
function patchSelection(current, changes) {
  return Object.fromEntries(Object.entries({...current,...changes}).filter(([, id]) => id));
}
function undoSelection(current, previous, choices, preset = true) {
  const restore = {};
  for (const [component, expected] of Object.entries(choices)) {
    if ((current?.[component] || '') !== expected && (preset || current?.[component] !== previous?.[component]))
      throw fail(preset ? '预设应用后组件版本选择已改变，请查看组件清单。' : '组件更新后版本选择已改变，请查看组件清单。');
    restore[component] = previous?.[component] || '';
  }
  return patchSelection(current, restore);
}
async function applySelection(lib,dir,selection,{strict=false,previousSelection,upgradeOnly=false,preset,profileChoices={}}={}){
  const packages=await prepare(lib,selection),{scan,manifest,rows,pinnedPackages,protectedPackages,mismatchedPackages}=await targets(dir,packages);
  const missing=packages.filter(p=>!rows.some(r=>r.p.id===p.id));
  if (strict && missing.some(p=>protectedPackages.has(p.id))) throw fail('当前组件受游戏启动器保护，请通过游戏页管理。');
  if (strict && missing.some(p=>pinnedPackages.has(p.id))) throw fail('此运行库由已安装路线管理，请在游戏页修改。');
  if (strict && missing.some(p=>mismatchedPackages.has(p.id))) throw fail('已检测到同名文件，但组件身份不匹配。');
  if(strict&&missing.length)throw fail('请先通过安装路线启用这些组件，再独立更新：'+missing.map(p=>p.component).join('、'));
  const exeBefore = executableStamp(scan.chosen.path);
  const manifestBefore = JSON.stringify(manifest);
  const observed = [];
  for (const row of rows) observed.push({...row, beforeHash: await digest(row.file)});
  const changed = observed.filter(row => row.beforeHash !== row.f.sha256 &&
    (!upgradeOnly || require('./apply').compareVersions(row.f.version, pe.getFileVersion(row.file)) > 0));
  const sources = new Map(changed.map(row => [safe(lib.directory(row.p), row.f.rel), row.f.sha256]));
  const verifyInputs = async () => {
    for (const row of observed) {
      if (!fs.existsSync(row.file) || await digest(row.file) !== row.beforeHash)
        throw fail('游戏组件已被其他操作更改，请重新预览');
    }
    for (const [source, expected] of sources) {
      if (!fs.existsSync(source) || await digest(source) !== expected)
        throw fail('组件文件已变化或缺失，请重新下载：' + path.basename(source));
    }
    if (executableStamp(scan.chosen.path) !== exeBefore) throw fail('游戏主程序已变化，请重新预览');
    if (JSON.stringify(require('./backend-manager').readManifest(dir)) !== manifestBefore)
      throw fail('组件安装记录已变化，请重新预览');
    if (upgradeOnly) require('./compatibility').assertBatchUpdateAllowed(dir, scan.chosen.path);
  };
  if(!changed.length){
    if (!upgradeOnly && manifest && updateModelIdentity(dir, manifest, rows.map(row => row.file))) {
      await require('./install-guards').assertGameClosed(dir,scan.chosen.path);
      await verifyInputs();
      await journal.transaction(dir, () => require('./apply').saveActiveManifest(dir,manifest));
    }
    return{ok:true,changed:0,message:'已安装文件与所选版本一致。'};
  }
  await require('./install-guards').assertGameClosed(dir,scan.chosen.path);
  // The process check is asynchronous; none of its preflight inputs may drift
  // before committing the already-reviewed component replacement.
  await verifyInputs();
  return journal.transaction(dir,async()=>{
    const apply=require('./apply'),m=manifest||apply.beginManifest(dir,scan.chosen.path,scan.chosen.api||'dxgi');
    if (!manifest) m.componentOnlySince = m.date;
    const historyManifest = { date: m.date, game: m.game, route: 'component-library', replaced: [] };
    const involved = new Set([...changed.map(row=>row.p.component), ...Object.keys(preset?.choices || profileChoices)]);
    const prior = selection => Object.fromEntries(Object.entries(selection || {}).filter(([key])=>involved.has(key)));
    const revision={id:crypto.randomUUID(),at:new Date().toISOString(),files:[], profileChoices,
      previousSelection:prior(previousSelection ?? m.componentSelection),previousInstalledSelection:prior(m.componentSelection)};
    if (preset) revision.preset = preset;
    for(const [i,r] of changed.entries()){
      const rel=path.relative(dir,r.file),snapshot=`_DLSS5_Backup/component-revisions/${revision.id}/${i}.bin`,saved=journal.safePath(dir,snapshot);
      await journal.capture(dir,saved);await fs.promises.mkdir(path.dirname(saved),{recursive:true});await fs.promises.copyFile(r.file,saved);
      const beforeHash = await digest(saved);
      if (beforeHash !== r.beforeHash) throw fail('游戏组件已被其他操作更改，请重新预览');
      revision.files.push({rel,snapshot,sha256:beforeHash,after:r.f.sha256,component:r.p.component});
      historyManifest.replaced.push({ rel, oldVersion: pe.getFileVersion(saved), newVersion: r.f.version, beforeHash, afterHash: r.f.sha256 });
      await apply.copyTracked(m,dir,safe(lib.directory(r.p),r.f.rel),r.file,{kind:'component-library',newVersion:r.f.version});
      const {readTarget, verificationError} = require('./deployment-verification');
      const {issue} = await readTarget(dir,{rel,expected:r.f.sha256},
        async file => ({sha256:await digest(file)}), 'beforeCommit');
      if (issue) throw verificationError([issue]);
      updateMfgFingerprint(m, rel, beforeHash, r.f.sha256);
    }
    updateModelIdentity(dir, m, changed.map(row => row.file));
    m.componentHistory=[...(m.componentHistory||[]),revision];
    m.componentSelection=patchSelection(m.componentSelection, {
      ...Object.fromEntries(changed.map(row => [row.p.component,row.p.id])), ...(preset?.choices || profileChoices)
    });
    await apply.saveActiveManifest(dir,m);return{ok:true,changed:changed.length,restartRequired:true,historyManifest};
  });
}
async function rollback(lib,dir,snapshotId){
  const manifest=require('./backend-manager').readManifest(dir),revision=manifest?.componentHistory?.at(-1);
  if(!revision||revision.id!==snapshotId)throw fail('回滚记录已变化，请刷新列表');
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(revision.id) || !Array.isArray(revision.files) || !revision.files.length) throw fail('上一版组件快照损坏或缺失');
  const folder = `_DLSS5_Backup/component-revisions/${revision.id}`;
  const exe=journal.safePath(dir,manifest.game.exe),exeBefore=executableStamp(exe);
  await require('./install-guards').assertGameClosed(dir,exe);
  const definitions = require('./component-definitions').DEFINITIONS;
  const involved = new Set();
  for (const file of revision.files) {
    if (file?.component && Object.hasOwn(definitions,file.component)) involved.add(file.component);
    else if (typeof file?.rel === 'string') {
      // Older revisions only recorded paths. Limit their undo to identifiable components.
      const name = path.basename(file.rel).toLowerCase();
      if (['rtxmfg.dll','mfgunlocker.asi'].includes(name)) involved.add('mfg-universal');
      for (const [component,def] of Object.entries(definitions))
        if (def.files.some(f => f.toLowerCase() === name)) involved.add(component);
    }
  }
  const {selected:current,policies} = lib.profile(dir);
  const choices = revision.preset?.choices || revision.profileChoices || Object.fromEntries(
    [...involved].filter(key=>current[key] && current[key] === manifest.componentSelection?.[key])
      .map(key=>[key,current[key]]));
  const profileSelection = undoSelection(current,revision.previousSelection,choices,!!revision.preset);
  const restored = Object.fromEntries(Object.keys(choices).filter(key=>current[key] !== profileSelection[key])
    .map(key=>[key,profileSelection[key] || '']));
  if (Object.keys(restored).length) await lib.validateSelection(restored);
  const installedBefore = revision.previousInstalledSelection ?? revision.previousSelection ?? {};
  const installedSelection = revision.preset ? undoSelection(manifest.componentSelection,installedBefore,choices) :
    patchSelection(manifest.componentSelection,Object.fromEntries([...involved,...Object.keys(choices)].map(key=>[key,installedBefore[key] || ''])));
  // Process enumeration can take time. Validate the rollback inputs after it
  // completes, so an external edit during that wait cannot be overwritten.
  for(const [i,f] of revision.files.entries()){
    if(!f || f.snapshot !== folder + '/' + i + '.bin') throw fail('上一版组件快照损坏或缺失');
    const saved = journal.safePath(dir, f.snapshot), target = journal.safePath(dir, f.rel);
    if(!fs.existsSync(saved) || await digest(saved)!==f.sha256)throw fail('上一版组件快照损坏或缺失');
    if(!fs.existsSync(target) || await digest(target)!==f.after)throw fail('游戏组件已被其他操作更改，不能覆盖；请先查看组件清单');
  }
  if (executableStamp(exe) !== exeBefore) throw fail('游戏主程序已变化，请重新预览');
  if (JSON.stringify(require('./backend-manager').readManifest(dir)) !== JSON.stringify(manifest)) throw fail('回滚记录已变化，请刷新列表');
  const result = await journal.transaction(dir,async()=>{
    const apply = require('./apply');
    const historyManifest = { date: manifest.date, game: manifest.game, route: 'component-library', replaced: [] };
    for (const f of revision.files) {
      const saved = journal.safePath(dir, f.snapshot), target = journal.safePath(dir, f.rel);
      const oldVersion = pe.getFileVersion(target), newVersion = pe.getFileVersion(saved);
      historyManifest.replaced.push({ rel: f.rel, oldVersion, newVersion, beforeHash: f.after, afterHash: f.sha256 });
      await apply.copyTracked(manifest, dir, saved, target, { kind: 'component-rollback', newVersion });
      if(await digest(target)!==f.sha256)throw fail('复制期间回滚快照发生变化，已停止回滚');
      updateMfgFingerprint(manifest, f.rel, f.after, f.sha256);
      await journal.capture(dir, saved);
      await fs.promises.unlink(saved);
    }
    updateModelIdentity(dir, manifest, revision.files.map(row => journal.safePath(dir, row.rel)));
    manifest.componentHistory.pop();
    manifest.componentSelection=installedSelection;
    await apply.saveActiveManifest(dir,manifest);
    if (Object.keys(restored).length && !require('./preview-fs').active()) {
      // A save-only preference can be newer than the deployed revision. Keep
      // it separate from the pin that is being undone. Never read policies
      // out of the game-local manifest.
      const preserved = {};
      for (const key of Object.keys(restored)) {
        const policy = policies?.[key];
        if (policy && (policy.mode !== 'pinned' || policy.packageId !== current[key])) preserved[key] = policy;
      }
      await lib.savePresetChoices(dir, restored, choices, preserved);
    }
    return{ok:true,changed:revision.files.length,selection:profileSelection,...(revision.preset && {presetRollback:true}),restartRequired:true,historyManifest};
  });
  // Remove only an empty revision folder. User files and other revisions stay in place.
  try { await fs.promises.rmdir(journal.safePath(dir, folder)); } catch { /* An unused directory can remain. */ }
  return result;
}
module.exports={digest,prepare,resolveSource,resolveManagedSelection,claimGraphicsModel,claimClassicMfgFiles,managed,applySelection,rollback,candidateFiles,routeFileHashes,nativeRuntimeTargets,hasFeatureMismatch};
