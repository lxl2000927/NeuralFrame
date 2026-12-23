'use strict';
// A public snapshot is release metadata only. Rebuild download URLs here and
// run the same provider/compatibility rules on every client as for REST.
const {PROVIDERS}=require('./component-sources');
const optionalRepository=PROVIDERS['optiscaler-presr'].repo;
const repositories=new Map();
for (const [key,{repo}] of Object.entries(PROVIDERS)) {
  if (!repositories.has(repo)) repositories.set(repo,[]);
  repositories.get(repo).push(key);
}
const MAX_BYTES=8*1024*1024;
const MAX_AGE=24*60*60*1000;
const modelProvider='smartergamers-nr';
const modelRepo=PROVIDERS[modelProvider].repo;
function modelPath(tag) {
  return modelRepo+'/refs/tags/'+tag+'/resources/payload/streamline/nvngx_dlssnr.dll';
}
function endpoint(repo) {
  const def=PROVIDERS[repositories.get(repo)[0]];
  return 'https://api.github.com/repos/'+repo+(def.releaseTag ? '/releases/tags/'+encodeURIComponent(def.releaseTag)
    : (def.versionTag ? '/tags' : '/releases')+'?per_page=100');
}
function check(ok) {
  if (!ok) throw Error('Invalid public component index');
}
function validTag(tag) {
  return typeof tag==='string' && tag.length>0 && tag.length<=256 &&
    !/[\x00-\x1f\x7f\\]/.test(tag) && tag.split('/').every(p=>p && p!=='.' && p!=='..');
}
function timestamp(s) {
  check(typeof s==='string' && s.length<=40 && Number.isFinite(Date.parse(s)));
  return s;
}
const id=n=>Number.isSafeInteger(n) && n>0;
const fileName=name=>typeof name==='string' && name.length>0 && name.length<=255 && !/[\x00-\x1f\x7f\\/]/.test(name);
function matches(repo,name) {
  return repositories.get(repo).some(key=>PROVIDERS[key].asset?.test(name));
}
function assetUrl(repo,tag,name) {
  return 'https://github.com/'+repo+'/releases/download/'+encodeURIComponent(tag)+'/'+encodeURIComponent(name);
}
function compactRelease(repo,row) {
  const def=PROVIDERS[repositories.get(repo)[0]];
  if (def.versionTag) return {name:row.name};
  check(!row.draft && Array.isArray(row.assets));
  const assets=[];
  for (const a of row.assets) {
    check(fileName(a.name));
    if (!matches(repo,a.name)) continue;
    const url=new URL(a.browser_download_url);
    check(url.origin==='https://github.com' && !url.username && !url.password && !url.search && !url.hash &&
      decodeURIComponent(url.pathname)==='/'+repo+'/releases/download/'+row.tag_name+'/'+a.name);
    assets.push({id:a.id,name:a.name,size:a.size,digest:a.digest ?? null,created_at:a.created_at});
  }
  return {id:row.id,tag_name:row.tag_name,prerelease:row.prerelease,published_at:row.published_at,
    hasAssets:row.assets.length>0,assets};
}
function validateIndex(data,now=Date.now()) {
  check(data?.schema===2 && data.repos && data.pointers && typeof data.pointers==='object' && !Array.isArray(data.pointers));
  check(data.unavailable===undefined || (data.unavailable===optionalRepository && !Object.hasOwn(data.repos,optionalRepository)));
  const at=Date.parse(timestamp(data.generatedAt));
  check(at<=now+300000);
  if (at<now-MAX_AGE) throw Object.assign(Error('Invalid public component index'),{code:'INDEX_EXPIRED'});
  const repos=new Map();
  for (const [repo,keys] of repositories) {
    if (repo===data.unavailable) continue;
    const def=PROVIDERS[keys[0]],rows=data.repos[repo],seen=new Set();
    check(Array.isArray(rows) && rows.length>0 && rows.length<=10000);
    if (def.releaseTag) check(rows.length===1 && rows[0]?.tag_name===def.releaseTag);
    const parsed=rows.map(row=>{
      const tag=def.versionTag?row.name:row.tag_name;
      check(validTag(tag) && !seen.has(tag));
      seen.add(tag);
      if (def.versionTag) return {name:tag};
      check(id(row.id) && typeof row.prerelease==='boolean' && typeof row.hasAssets==='boolean' &&
        Array.isArray(row.assets) && (row.hasAssets || !row.assets.length));
      const names=new Set();
      const assets=row.assets.map(a=>{
        check(id(a.id) && fileName(a.name) && matches(repo,a.name) && !names.has(a.name) &&
          Number.isSafeInteger(a.size) && a.size>=0 && (a.digest===null || typeof a.digest === 'string' && /^sha256:[a-f0-9]{64}$/i.test(a.digest)));
        names.add(a.name);
        return {id:a.id,name:a.name,size:a.size,digest:a.digest,created_at:timestamp(a.created_at),
          browser_download_url:assetUrl(repo,tag,a.name)};
      });
      return {id:row.id,tag_name:tag,prerelease:row.prerelease,published_at:timestamp(row.published_at),
        hasAssets:row.hasAssets,assets};
    });
    repos.set(repo,parsed);
  }
  const pointers=new Map();
  const knownTags=new Set(repos.get(modelRepo).map(row=>row.tag_name));
  for (const [tag,pointer] of Object.entries(data.pointers)) {
    check(knownTags.has(tag) && /^[\w.-]+(?:\/[\w.-]+)*$/.test(tag) &&
      typeof pointer==='string' && pointer.length<256 &&
      /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:[a-f0-9]{64}\nsize [1-9]\d{0,8}$/.test(pointer));
    pointers.set(tag,pointer);
  }
  return {repos,pointers,generatedAt:data.generatedAt};
}
function indexUrl(repository) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repository) || repository.endsWith('/..') || repository.endsWith('/.')) return null;
  return 'https://raw.githubusercontent.com/'+repository+'/component-index/versions-v2.json';
}
module.exports={repositories,optionalRepository,modelRepo,modelPath,modelProvider,endpoint,compactRelease,validateIndex,indexUrl,MAX_BYTES,MAX_AGE};
