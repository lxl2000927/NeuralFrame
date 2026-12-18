'use strict';

const path=require('node:path');
const {fs}=require('./preview-fs');
const ini=require('./feeder-config');
const journal=require('./file-journal');
const {fields,supported,valid,accelerationFields,accelerationSupported}=require('../shared/optiscaler-controls');
const keys={dlssnr:Object.keys(fields).map(key=>key.toLowerCase())};
const withModes={...keys,dlssg:Object.keys(accelerationFields).map(key=>key.toLowerCase())};
const configKeys=version=>accelerationSupported(version)?withModes:keys;
const invalid=()=>Object.assign(Error('OptiScaler 构建或参数已变化，请刷新后重新预览。'),{code:'errOptiSettings'});

function read(exePath,version) {
  if (!supported(version)) return;
  try {
    const file=journal.safePath(path.dirname(exePath),'OptiScaler.ini');
    const text=require('./xemfg-optiscaler').configText(file,configKeys(version));
    if (!text) return;
    const result=Object.fromEntries(Object.entries(fields).map(([key,options])=>{
      const raw=ini.getIni(text,'DlssNr',key)?.toLowerCase() ?? 'auto';
      const value=/^\d+(?:\.\d+)?$/.test(raw) ? String(Number(raw)) : raw;
      return [key,options.includes(value) ? value : 'custom'];
    }));
    if (accelerationSupported(version)) for (const [key,options] of Object.entries(accelerationFields)) {
      const raw=ini.getIni(text,'DLSSG',key)?.toLowerCase() ?? 'auto';
      result[key]=raw==='auto' ? raw : options.find(value=>value.toLowerCase()===raw) || 'custom';
    }
    return result;
  } catch { return; }
}

function apply(text,change,version) {
  if (change===undefined) return text;
  if (!valid(change,version)) throw invalid();
  // Reject ambiguous duplicate keys and section headers that cannot be
  // edited in place. Preserve the user's BOM, other fields and line endings.
  const bom=text.startsWith('\uFEFF') ? '\uFEFF' : '';
  let out=require('./xemfg-optiscaler').parseConfig(text.slice(bom.length),configKeys(version));
  if (!out) throw invalid();
  for (const [key,value] of Object.entries(change.values))
    out=ini.editIniField(out,Object.hasOwn(fields,key)?'DlssNr':'DLSSG',key,value);
  return bom+out;
}

// A settings-only edit requires the same recorded, verified host. It never
// stages a release, changes model state or adopts a pre-existing external INI.
async function update(gameDir,exePath,api,change,options={}) {
  return journal.transaction(gameDir,async()=>{
    const {readManifest}=require('./backend-manager');
    const manifest=readManifest(gameDir),receipt=manifest?.optiscaler;
    if (manifest?.route!=='optiscaler' || manifest.game.api!==api ||
        path.relative(journal.safePath(gameDir,manifest.game.exe),exePath)!=='' ||
        !valid(change,receipt?.version) || !require('./optiscaler').installed(exePath,api,receipt)) throw invalid();
    const file=journal.safePath(path.dirname(exePath),'OptiScaler.ini');
    const rel=path.relative(gameDir,file);
    if (!manifest.added.includes(rel) && !manifest.replaced.some(r=>r.rel===rel)) throw invalid();
    const text=fs.readFileSync(file,'utf8');
    const next=apply(text,change,receipt.version);
    const filesChanged=await require('./optiscaler-acceleration').sync(manifest,{...options,gameDir,exePath,optiSettings:change});
    if (next!==text) await require('./apply').writeTracked(manifest,gameDir,file,next,{kind:'config'});
    return {ok:true,restartRequired:filesChanged || next!==text};
  });
}
module.exports={read,apply,update};
