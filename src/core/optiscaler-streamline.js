'use strict';

// Older localized archives omit their six private runtime DLLs. Resolve these
// from the same pinned inputs as native-runtime updates, without consulting the
// distributor's application source or mixing unverified versions.
const fs = require('node:fs');
const path = require('node:path');
const {safePath} = require('./file-journal');
const {cached,downloadRuntimeFile} = require('./runtime-components');
const {packs} = require('./runtime-catalog.json');
const fg = packs.find(p=>p.id==='sm86-native-fg');
const sl = packs.find(p=>p.id==='sm86-native-streamline');
const notice = path.resolve(__dirname,'../../assets/licenses/Streamline-FG-NOTICES.txt');
const names = ['nvngx_dlssg.dll','sl.interposer.dll','sl.common.dll','sl.dlss_g.dll','sl.reflex.dll','sl.pcl.dll'];

function resolveFiles(companion) {
  if (companion?.files?.length!==names.length+1) return null;
  const plan=[];
  for (const name of names) {
    const pack=name.startsWith('sl.') ? sl : fg;
    const item=companion.files.find(f=>f.path==='OptiScaler/streamline/'+name);
    const source=pack.files.find(f=>path.basename(f.path)===name);
    if (!source || !item || source.sha256!==item.sha256 || source.size!==item.size) return null;
    plan.push({source,item,pack});
  }
  const license=companion.files.find(f=>f.path==='OptiScaler/streamline/RTXFG-Streamline-LICENSE.txt');
  if (!license || !cached(notice,license.sha256)) return null;
  return {plan,license};
}

async function prepare(cacheRoot,base,companion,signal,options) {
  const resolved=resolveFiles(companion);
  if (!resolved) throw Object.assign(Error('私有运行库版本或许可文件与清单不一致。'),{code:'errOptiPayload'});
  const {unpack}=require('./component-archive');
  const legacy=safePath(base,'private-streamline.zip');
  const out=safePath(base,'OptiScaler/streamline');
  await fs.promises.mkdir(out,{recursive:true});
  if (cached(legacy,companion.sha256)) {
    await unpack(legacy,out,signal);
    return;
  }
  const {RuntimePayload}=require('./runtime-payload');
  const runtime=new RuntimePayload(cacheRoot);
  const index=await runtime.localCandidates();
  let extracted;
  try {
    for (const {item,source,pack} of resolved.plan) {
      signal?.throwIfAborted();
      const dest=safePath(base,item.path);
      if (await runtime.valid(dest,item)) continue;
      let local=await runtime.localFile(source,index);
      if (!local && pack===fg) {
        await downloadRuntimeFile({...source,url:fg.direct[source.path]},dest,cacheRoot,signal,options);
        continue;
      }
      if (!local) {
        if (!extracted) {
          const archive=safePath(base,sl.archive);
          if (!cached(archive,sl.sha256)) await downloadRuntimeFile(sl,archive,cacheRoot,signal,options);
          extracted=await fs.promises.mkdtemp(safePath(base,'sl-extract-'));
          await unpack(archive,extracted,signal);
        }
        local=safePath(extracted,source.archivePath);
      }
      await fs.promises.copyFile(local,dest);
    }
    await fs.promises.copyFile(notice,safePath(base,resolved.license.path));
    // The verification worker checks every file before saving the cache proof.
  } finally {
    if (extracted) await fs.promises.rm(extracted,{recursive:true,force:true});
  }
}
module.exports={resolveFiles,prepare};
