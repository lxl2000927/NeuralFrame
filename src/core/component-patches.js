'use strict';
// Local records bind a checked release archive to one reviewed loader contract.
// Retain these small records when a cache is cleared so installed receipts can
// still be inspected. Availability always comes from the actual package cache.
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const {offer,expectedFiles,bundledMember,reasons} = require('./component-patch-policy');
const {PROVIDERS} = require('./component-definitions');
const hex=/^[a-f0-9]{64}$/;
const profiles=new Map();
let activeProfile;
function useProfile(userData) { activeProfile=userData; }
function describe(c,result) {
  const plan=offer(c);
  if (!plan || !result) return null;
  if (Object.hasOwn(reasons,result.issue)) return {issue:result.issue};
  if (plan.runtime) return require('./runtime-release-policy').describe(plan,result.members);
  const {rule,version,prefix}=plan;
  const expected=expectedFiles(rule);
  if (!Array.isArray(result.members) || result.members.length!==expected.length) return null;
  const files=[];
  for (const [i,f] of expected.entries()) {
    const m=result.members[i];
    if (!m || typeof m.rel!=='string' || bundledMember(m.rel,prefix)!==f.key || !hex.test(m.sha256) ||
        !Number.isSafeInteger(m.size) || m.size<=0 || m.size>512*1024*1024 ||
        (((f.sha256 && m.sha256!==f.sha256) || (f.size && m.size!==f.size)) && f.key!==rule.host && !(rule.template && f.dest==='dlssg_sm86/backend/sm86_backend.dll'))) return null;
    files.push({path:f.dest,archivePath:m.rel,sha256:m.sha256,size:m.size});
  }
  const host=files[expected.findIndex(f=>f.key===rule.host)];
  const details={component:rule.component,version,archiveSha256:c.sha256};
  if (rule.template) {
    const id=rule.component+'-patch-'+c.sha256;
    const variant=c.provider==='sm86'?'原版':c.provider==='sm86-delta'?'Delta':'标准版';
    return {pack:{id,name:'Dlssg_for_sm86 '+version+' · '+variant,...details,contentId:c.sha256,repository:PROVIDERS[c.provider].repo,
      sha256:c.sha256,size:c.size,url:c.url,bundled:false,files:files.map(f=>({...f,path:'enhanced/'+id+'/'+f.path}))}};
  }
  if (rule.component==='optiscaler') {
    const streamline=require('./optiscaler-0997.json').streamline;
    return {release:{version:version+'+nf.'+c.sha256,label:version+' · NR / Pre-SR / MFG',optionalUpdate:true,optionalModel:true,
      sha256:c.sha256,size:c.size,url:c.url,host,layout:{files:[...files,...streamline.files],streamline}}};
  }
  const anchor=require('./engine-packages').byVersion(rule.component,rule.anchor || (rule.component==='encore'?'2.5.2':'1.7.3'));
  return {engine:{...details,sha256:host.sha256,size:host.size,capabilities:anchor.capabilities,notice:anchor.notice,
    ...(anchor.streamlineFiles && {streamlineFiles:anchor.streamlineFiles}),optionalUpdate:true,autoVerified:true}};
}
const empty=()=>({claims:new Map(),byArchive:new Map(),archive:new Map(),engines:new Map(),packs:new Map(),releases:new Map()});
function claimKey(c) {
  return JSON.stringify([c.component,c.provider,c.tag,c.name,c.url,c.version || '',c.size,c.sha256]);
}
function claimFile(c,key) {
  return c.component+'-'+crypto.createHash('sha256').update(key).digest('hex')+'.json';
}
function releaseRecord(snapshot,c) {
  if (!c.prerelease && !c.withdrawn) return snapshot.claims.get(claimKey(c));
}
function directory(root) { return path.join(root,'component-library-v1','patch-contracts-v1'); }
function index(root=activeProfile) {
  if (!root) return emptyIndex;
  const dir=directory(root);
  let stamp,names;
  try {
    const stat=fs.lstatSync(dir,{throwIfNoEntry:false,bigint:true});
    if (!stat?.isDirectory()) return emptyIndex;
    stamp=[stat.dev,stat.ino,stat.mtimeNs,stat.ctimeNs].join(':');
    const previous=profiles.get(dir);
    if (previous?.stamp===stamp) return previous.data;
    names=fs.readdirSync(dir);
  } catch {
    // Losing read access invalidates cached evidence. Retry on the next listing.
    profiles.delete(dir);
    return emptyIndex;
  }
  const data=empty();
  const saved=new Map();
  for (const filename of names) {
    if (!/^[a-z0-9-]+-[a-f0-9]{64}\.json$/.test(filename)) continue;
    try {
      const full=path.join(dir,filename), st=fs.lstatSync(full);
      if (!st.isFile() || st.size>64*1024) continue;
      const {candidate,result}=JSON.parse(fs.readFileSync(full,'utf8'));
      const claim=claimKey(candidate), scoped=filename===claimFile(candidate,claim);
      // Existing profiles used an archive-only filename. If both exist, the
      // latest check for this particular release supersedes the old record.
      if (!scoped && (filename!==candidate.component+'-'+candidate.sha256+'.json' || saved.has(claim))) continue;
      const record=describe(candidate,result);
      if (!record) continue;
      saved.set(claim,{candidate,record});
    } catch { /* An unreadable or obsolete check cannot grant compatibility. */ }
  }
  for (const [claim,{candidate,record}] of saved) {
    const archive=candidate.component+'/'+candidate.sha256;
    data.claims.set(claim,record);
    if (!data.byArchive.has(archive)) data.byArchive.set(archive,[]);
    data.byArchive.get(archive).push(record);
    if (!record.issue || !data.archive.has(archive)) data.archive.set(archive,record);
    if (record.engine) data.engines.set(record.engine.component+'/'+record.engine.sha256,record.engine);
    if (record.pack) data.packs.set(record.pack.id,record.pack);
    if (record.release) data.releases.set(record.release.version,record.release);
  }
  profiles.set(dir,{data,stamp});
  return data;
}
const emptyIndex=empty();
async function save(root,c,result) {
  if (!describe(c,result)) throw Error('组件兼容性核验记录无效');
  const {component,provider,name,tag,size,sha256,url,version}=c;
  const candidate={component,provider,name,tag,size,sha256,url,version};
  const journal=require('./file-journal');
  const file=journal.safePath(root,'component-library-v1/patch-contracts-v1/'+claimFile(candidate,claimKey(candidate)));
  await journal.atomicJson(file,{candidate,result});
  profiles.delete(directory(root));
}
module.exports={index,describe,save,useProfile,releaseRecord};
