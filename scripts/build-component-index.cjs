'use strict';
const fs=require('node:fs');
const {repositories,optionalRepository,modelRepo,modelPath,modelProvider,endpoint,compactRelease,validateIndex,MAX_BYTES}=require('../src/core/component-index');
const {PROVIDERS}=require('../src/core/component-sources');

async function github(url) {
  const api=new URL(url).origin==='https://api.github.com';
  const headers={Accept:api?'application/vnd.github+json':'text/plain','User-Agent':'NeuralFrame-Index'};
  if (api && process.env.GITHUB_TOKEN) headers.Authorization='Bearer '+process.env.GITHUB_TOKEN;
  for (let attempt=0;;attempt++) {
    const response=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(30000)});
    if (response.ok || (!api && response.status===404)) return response;
    await response.body?.cancel();
    if (attempt===2 || response.status<500) throw Error('Component metadata HTTP '+response.status);
    await new Promise(resolve=>setTimeout(resolve,1500*(attempt+1)));
  }
}

async function releaseRows(repo,keys,read) {
  const single=!!PROVIDERS[keys[0]].releaseTag;
  const rows=[];
  for (let page=1;;page++) {
    if (page>100) throw Error('Unexpected page count for '+repo);
    const response=await read(endpoint(repo)+(page===1?'':'&page='+page));
    if (!response.ok) throw Error('Release metadata unavailable for '+repo);
    const data=await response.json();
    const list=single?[data]:data;
    if (!Array.isArray(list)) throw Error('Invalid releases for '+repo);
    for (const row of list) if (!row.draft) rows.push(compactRelease(repo,row));
    const next=/<([^>]+)>;\s*rel="next"/i.exec(response.headers.get('link')||'');
    if (!next) break;
    if (single || Number(new URL(next[1]).searchParams.get('page'))!==page+1)
      throw Error('Incomplete releases for '+repo);
  }
  console.log(repo,rows.length);
  return rows;
}

async function buildIndex(read=github) {
  const repos={},pointers=Object.create(null);
  const index={schema:2,repos,pointers};
  for (const [repo,keys] of repositories) {
    try {
      repos[repo]=await releaseRows(repo,keys,read);
    } catch (error) {
      if (repo!==optionalRepository) throw error;
      console.warn('Optional distribution unavailable:',repo);
      index.unavailable=repo;
    }
  }
  // Older releases may ship the model as a Git LFS pointer instead of a release asset.
  for (const row of repos[modelRepo]) {
    const tag=row.tag_name;
    if (row.prerelease || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(tag) || tag.split('/').some(p=>p==='.'||p==='..') ||
        row.assets.some(a=>PROVIDERS[modelProvider].asset.test(a.name) && a.digest)) continue;
    const response=await read('https://raw.githubusercontent.com/'+modelPath(tag));
    if (response.status===404) {await response.body?.cancel();continue;}
    if (!response.ok || Number(response.headers.get('content-length'))>16384) throw Error('Invalid model pointer response');
    const pointer=(await response.text()).trimEnd().replaceAll('\r\n','\n');
    if (pointer.startsWith('version https://git-lfs.github.com/spec/v1')) pointers[tag]=pointer;
  }
  index.generatedAt=new Date().toISOString();
  // A broken downstream manifest must not prevent direct upstream releases
  // from refreshing. Never interpret a failed request as an empty catalog.
  try {validateIndex(index);}
  catch (error) {
    if (!repos[optionalRepository]) throw error;
    delete repos[optionalRepository];
    index.unavailable=optionalRepository;
    validateIndex(index);
    console.warn('Invalid optional distribution omitted:',optionalRepository);
  }
  if (Buffer.byteLength(JSON.stringify(index))>MAX_BYTES) throw Error('Public component index is too large');
  return index;
}
// v1 readers reject unknown assets and require every original repository.
// Leave their previous successful file untouched if a repository is missing.
function legacyIndex(index) {
  if (index.unavailable) return null;
  const repos={...index.repos};
  for (const key of ['shyvortex-presr','feeder-presr']) delete repos[PROVIDERS[key].repo];
  for (const repo of [PROVIDERS.sm86.repo,optionalRepository]) {
    repos[repo]=repos[repo].map(r=>({...r,assets:r.assets.filter(a=>!/-bugfix/i.test(a.name))}));
  }
  return {...index,schema:1,repos};
}
module.exports={buildIndex,legacyIndex};
if (require.main===module) {
  buildIndex().then(index=>{
    fs.writeFileSync(process.argv[2]||'versions-v2.json',JSON.stringify(index));
    const legacy=legacyIndex(index);
    if (process.argv[3] && legacy) fs.writeFileSync(process.argv[3],JSON.stringify(legacy));
  })
    .catch(error=>{console.error(error.message);process.exitCode=1;});
}
