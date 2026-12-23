'use strict';

const path=require('node:path');
const {fs}=require('./preview-fs');
const ini=require('./feeder-config');
const journal=require('./file-journal');
const {nrFields,passesSupported,passState,supported,valid,accelerationFields,accelerationSupported}=require('../shared/optiscaler-controls');
const lowerKeys=obj=>Object.keys(obj).map(key=>key.toLowerCase());
const configKeys=version=>({
  dlssnr:lowerKeys(nrFields(version)),
  ...(passesSupported(version) && {upscalers:['vulkanupscaler']}),
  ...(accelerationSupported(version) && {dlssg:lowerKeys(accelerationFields)})
});
const invalid=(message='OptiScaler 构建或参数已变化，请刷新后重新预览。')=>Object.assign(Error(message),{code:'errOptiSettings'});

// Parse a validated section once. A native preset is sparse, whereas a missing
// setting in the live INI is an inherited value. Never round custom values.
function readNr(text,version,preset=false) {
  const raw=new Map();
  let inSection=false;
  for (const line of text.split(/\r?\n/)) {
    if (line.trimStart().startsWith('[')) inSection=line.trim().toLowerCase()==='[dlssnr]';
    else if (inSection) {
      const i=line.indexOf('=');
      if (i>0) raw.set(line.slice(0,i).trim().toLowerCase(),line.slice(i+1).trim().toLowerCase());
    }
  }
  const result={};
  for (const [key,options] of Object.entries(nrFields(version))) {
    let value=raw.get(key.toLowerCase());
    if (value==null && preset) continue;
    value??='auto';
    if (options.includes('true')) {
      if (value==='1') value='true';
      if (value==='0') value='false';
    } else if (/^-?\d+(?:\.\d+)?$/.test(value)) value=String(Number(value));
    if (options.includes(value)) result[key]=value;
    else if (!preset) result[key]='custom';
  }
  return result;
}
const nativeVulkan=text=>!/_12$/i.test(ini.getIni(text,'Upscalers','VulkanUpscaler') || '');
function inspect(exePath,version,api) {
  if (!supported(version)) return;
  try {
    const file=journal.safePath(path.dirname(exePath),'OptiScaler.ini');
    const text=require('./xemfg-optiscaler').configText(file,configKeys(version));
    if (!text) return;
    const result=readNr(text,version);
    if (accelerationSupported(version)) for (const [key,options] of Object.entries(accelerationFields)) {
      const raw=ini.getIni(text,'DLSSG',key)?.toLowerCase() ?? 'auto';
      result[key]=raw==='auto' ? raw : options.find(value=>value.toLowerCase()===raw) || 'custom';
    }
    return {settings:result,nativeVulkan:api==='vulkan' && nativeVulkan(text)};
  } catch { return; }
}

function read(exePath,version) { return inspect(exePath,version)?.settings; }

function checkPasses(text,change,api) {
  const keys=Object.keys(change.values);
  if (!passesSupported(change.version) || !keys.some(key=>key==='Passes' || /^Pass[23]/.test(key))) return;
  const values=readNr(text,change.version);
  const {count,borrowing,independent}=passState(values);
  for (const n of [2,3]) {
    const prefix='Pass'+n;
    const edited=keys.filter(key=>key.startsWith(prefix));
    if (n>count) {
      if (edited.length) throw invalid('请先增加渲染次数，再修改对应轮次的参数。');
      continue;
    }
    if (values[prefix+'Reapply']==='true') {
      if (edited.some(key=>key!==prefix+'Reapply' && !['false','auto'].includes(values[key])))
        throw invalid('重复上一轮改动时不会运行模型，请先关闭重复。');
      continue;
    }
    if (values[prefix+'WorkingScale']==='0.25' && values[prefix+'SpatialCompression']==='true')
      throw invalid('工作分辨率为 25% 时，请关闭外围压缩，或提高工作分辨率。');
    if (api==='vulkan' && nativeVulkan(text) && ['2','4'].includes(values[prefix+'Transfer']))
      throw invalid('独立超分放大模式需要 DX12 或桥接到 DX12。');
  }
  if (borrowing && independent) throw invalid('计算复用要求所有轮次沿用首轮分辨率和缩放设置。');
  if (borrowing && api==='vulkan' && nativeVulkan(text))
    throw invalid('原生 Vulkan 不支持计算复用，请使用 DX12 或桥接到 DX12。');
}
function apply(text,change,version,api) {
  if (change===undefined) return text;
  if (!valid(change,version)) throw invalid();
  // Reject ambiguous duplicate keys and section headers that cannot be
  // edited in place. Preserve the user's BOM, other fields and line endings.
  const bom=text.startsWith('\uFEFF') ? '\uFEFF' : '';
  let out=require('./xemfg-optiscaler').parseConfig(text.slice(bom.length),configKeys(version));
  if (!out) throw invalid();
  for (const [key,value] of Object.entries(change.values))
    out=ini.editIniField(out,Object.hasOwn(nrFields(version),key)?'DlssNr':'DLSSG',key,value);
  checkPasses(out,change,api);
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
    const bytes=fs.readFileSync(file);
    const expectedBefore=require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    const text=bytes.toString('utf8');
    const next=apply(text,change,receipt.version,api);
    const filesChanged=await require('./optiscaler-acceleration').sync(manifest,{...options,gameDir,exePath,optiSettings:change});
    if (next!==text) await require('./apply').writeTracked(manifest,gameDir,file,next,{kind:'config',expectedBefore});
    else if (filesChanged) await require('./apply').assertFileState(gameDir,file,expectedBefore);
    return {ok:true,restartRequired:filesChanged || next!==text};
  });
}
module.exports={read,readNr,inspect,apply,update};
