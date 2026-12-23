'use strict';

// ShyVortex v0.10.11, v0.10.16 and v0.10.17 (identical sm86 host hashes)
// package_sm86_srrr_addon.ps1 select these files in
// sdli1995's 0.4.3-bugfix2 archive. Do not resolve them by DLL basename,
// stage a second signed distribution or touch the game's native runtimes.
const path=require('node:path');
const preview=require('./preview-fs');
const {fs}=preview;
const journal=require('./file-journal');
const {matches}=require('./xemfg-optiscaler');
const {accelerationSupport,accelerationChanges,accelerationSupported,accelerationFields}=require('../shared/optiscaler-controls');
const packId='sm86-043-bugfix2-stock';
const pack=require('./runtime-catalog.json').packs.find(row=>row.id===packId);
const folder='OptiScaler/dlssg_sm86/';
const groups={AmpereMfgSrMode:'sr',AmpereMfgRrMode:'rr'};
const fail=(message,code='errOptiConflict')=>Object.assign(Error(message),{code});

function filesFor(key) {
  const group=groups[key];
  const files=pack.files.filter(f=>f.archivePath?.startsWith('dlssg_sm86/'+group+'/'));
  if (!group || files.length!==2 || pack.sha256!=='032735c063d372d52961ca4583d449fa2f800be74d5d6373da3ee9b574bc0860')
    throw fail('SR/RR 加速组件清单与宿主不匹配。','errOptiPayload');
  return files;
}
function relative(gameDir,exePath,item) {
  return path.relative(gameDir,path.join(path.dirname(exePath),folder,item.archivePath));
}

// Preserve the uninstall guard on a repair of the same build. No unknown
// filenames are carried from an old manifest into the new host's file list.
function retain(gameDir,exePath,receipt,version) {
  const kept={};
  if (accelerationSupported(version) && version===receipt?.version)
    for (const key of Object.keys(groups)) for (const item of filesFor(key)) {
      const rel=relative(gameDir,exePath,item);
      if (receipt.fixedFiles?.[rel]===item.sha256) kept[rel]=item.sha256;
    }
  return kept;
}

// Save a route profile, not a second copy of the active INI. Removing the
// managed files must not turn the modes back on in a different host later.
function profileText(gameDir,exePath,manifest,text) {
  if (!accelerationSupported(manifest.optiscaler?.version)) return text;
  const ini=require('./feeder-config');
  for (const key of Object.keys(groups)) {
    const mode=ini.getIni(text,'DLSSG',key)?.toLowerCase();
    if (!mode || mode==='off' || !accelerationFields[key].some(value=>value.toLowerCase()===mode)) continue;
    if (filesFor(key).some(item=>{
      const rel=relative(gameDir,exePath,item);
      return manifest.added.includes(rel) && manifest.optiscaler.fixedFiles?.[rel]===item.sha256;
    })) text=ini.editIniField(text,'DLSSG',key,'Off');
  }
  return text;
}

// Cheap presence check for the picker. Preview and confirmation still verify
// every byte, including the companion kernel for each requested mode.
function missing(exePath,version,settings) {
  if (!accelerationSupported(version) || !settings) return [];
  return Object.keys(groups).filter(key=>{
    if (!settings[key] || ['Off','auto','custom'].includes(settings[key])) return false;
    return filesFor(key).some(item=>{
      try {
        const file=journal.safePath(path.dirname(exePath),folder+item.archivePath);
        const info=fs.lstatSync(file);
        return !info.isFile() || info.size!==item.size;
      } catch { return true; }
    });
  });
}

async function sync(manifest,{gameDir,exePath,optiSettings:change,payloadDir,requirePayload}) {
  const keys=accelerationChanges(change);
  if (!keys.length) return false;
  if (change.version!==manifest.optiscaler.version) throw fail('SR/RR 加速组件清单与宿主不匹配。');
  const enabling=keys.filter(key=>change.values[key]!=='Off');
  if (enabling.length) {
    const cards=await require('./install-guards').gpuInfo();
    if (!cards?.some(gpu=>{
      const supported=accelerationSupport(change.version,process.platform==='win32',gpu);
      return enabling.every(key=>supported[groups[key]]);
    })) throw fail('SR/RR 加速仅支持 Windows 上的 RTX 20 / 30 系列，RR 需要 580 或更新的驱动。','errOptiAccelGpu');
    const release=require('./optiscaler').releaseFor(change.version);
    for (const item of release.layout.files) {
      if (item.path.startsWith(folder) && !item.path.endsWith('.ini') &&
          !matches(journal.safePath(path.dirname(exePath),item.path),item,false))
        throw fail('OptiScaler 私有 sm86 文件缺失或已修改。');
    }
  }
  const {copyTracked,trackBeforeWrite,saveActiveManifest,assertFileState}=require('./apply');
  const fixed=manifest.optiscaler.fixedFiles ||= {};
  const actions=[];
  for (const key of keys) for (const item of filesFor(key)) {
    const rel=relative(gameDir,exePath,item);
    const owned=manifest.added.includes(rel) && fixed[rel]===item.sha256;
    const remove=change.values[key]==='Off';
    if (remove && !owned) continue;
    const file=journal.safePath(gameDir,rel);
    const exists=fs.existsSync(file);
    if (exists && !matches(file,item,false)) throw fail('OptiScaler 配套文件已被修改：'+rel);
    if (!remove && exists) {
      preview.filePurpose(file,owned?'optional':'reuse');
      continue;
    }
    actions.push({remove,exists,item,rel,file});
  }
  if (!actions.length) return false;
  // Missing dependencies are presented through the ordinary cache review,
  // before a single file is retired or copied. Disabling works offline.
  if (actions.some(a=>!a.remove)) await requirePayload?.({kind:'optiscaler-acceleration',route:'optiscaler'});
  for (const action of actions) if (!action.remove) {
    if (!payloadDir) throw fail('SR/RR 加速组件尚未准备。','errOptiPayload');
    action.from=journal.safePath(payloadDir,action.item.path);
    if (!matches(action.from,action.item,false)) throw fail('SR/RR 加速组件校验失败。','errOptiPayload');
  }
  for (const {remove,exists,item,rel,file,from} of actions) {
    preview.filePurpose(file,'optional');
    if (remove) {
      const expectedBefore=exists ? item.sha256 : null;
      await trackBeforeWrite(manifest,gameDir,file,{kind:'optiscaler',expectedBefore});
      await assertFileState(gameDir,file,expectedBefore);
      if (exists) await journal.guardedWrite(gameDir,file,()=>fs.promises.unlink(file));
      manifest.added=manifest.added.filter(value=>value!==rel);
      delete fixed[rel];
    } else {
      if (fs.existsSync(file)) throw fail('OptiScaler 配套文件已变化：'+rel);
      await copyTracked(manifest,gameDir,from,file,{kind:'optiscaler',fixedSource:true,expectedBefore:null});
      if (!matches(file,item,false)) throw fail('SR/RR 加速组件校验失败。','errOptiPayload');
      fixed[rel]=item.sha256;
    }
  }
  await saveActiveManifest(gameDir,manifest);
  return true;
}
module.exports={packId,filesFor,retain,sync,profileText,missing};
