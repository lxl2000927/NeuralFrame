'use strict';
const fs=require('node:fs');
const {repositories,modelRepo,modelPath,modelProvider,endpoint,compactRelease,validateIndex,MAX_BYTES}=require('../src/core/component-index');
const {PROVIDERS}=require('../src/core/component-definitions');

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

async function buildIndex(read=github) {
  const repos={},pointers=Object.create(null);
  for (const [repo,keys] of repositories) {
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
    repos[repo]=rows;
    console.log(repo,rows.length);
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
  const index={schema:1,generatedAt:new Date().toISOString(),repos,pointers};
  validateIndex(index);
  if (Buffer.byteLength(JSON.stringify(index))>MAX_BYTES) throw Error('Public component index is too large');
  return index;
}
module.exports={buildIndex};
if (require.main===module) {
  buildIndex().then(index=>fs.writeFileSync(process.argv[2]||'versions-v1.json',JSON.stringify(index)))
    .catch(error=>{console.error(error.message);process.exitCode=1;});
}
