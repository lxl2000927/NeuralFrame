'use strict';

// GitHub's public /releases/latest link points to the latest published tag.
// Electron net.fetch drops the final URL, so inspect the first HEAD redirect
// and stop there. Never follow a login, a repository move or a foreign tag.
function latestTag(net,repository) {
  const root='https://github.com/'+repository+'/releases/';
  return new Promise((resolve,reject)=>{
    const request=net.request({url:root+'latest',method:'HEAD',redirect:'manual',credentials:'omit'});
    const timeout=setTimeout(()=>finish(),12000);
    let done=false;
    function finish(tag) {
      if (done) return;
      done=true;
      clearTimeout(timeout);
      if (tag) resolve(tag);
      else reject(Error('无法确认最新正式版。'));
      request.abort();
    }
    request.on('error',()=>finish());
    request.once('response',()=>finish());
    request.once('redirect',(status,method,url)=>{
      const prefix=root+'tag/';
      const tag=typeof url==='string' && url.startsWith(prefix) ? url.slice(prefix.length) : '';
      finish([301,302,303,307,308].includes(status) && method==='HEAD' &&
        /^v?\d+\.\d+\.\d+$/.test(tag) ? tag : null);
    });
    try { request.end(); } catch { finish(); }
  });
}

function createLookup(net,repository,current,independent) {
  let retryAt=0;
  return async function latest() {
    if (Date.now()>=retryAt) {
      const response=await net.fetch('https://api.github.com/repos/'+repository+'/releases/latest',{
        headers:{'User-Agent':'NeuralFrame/'+current,Accept:'application/vnd.github+json'},
        credentials:'omit',signal:AbortSignal.timeout(8000)
      });
      if (response.ok) return {release:await response.json()};
      // Only use the public link for confirmed API quota exhaustion. Do
      // not reinterpret an arbitrary HTTP 403 or an invalid API response.
      if (![403,429].includes(response.status) || response.headers?.get('x-ratelimit-remaining')!=='0')
        throw Error(String(response.status));
      const reset=Number(response.headers.get('x-ratelimit-reset'))*1000;
      const retry=response.headers.get('retry-after');
      const after=retry && /^\d+$/.test(retry) ? Date.now()+Number(retry)*1000 : Date.parse(retry);
      retryAt=Math.max(Number.isFinite(reset) ? reset : 0,Number.isFinite(after) ? after : 0);
      if (retryAt<=Date.now()) retryAt=Date.now()+60000;
    }
    if (!independent) throw Error('GitHub 请求已限流');
    return {release:{tag_name:await latestTag(net,repository)},fromPage:true};
  };
}

// The fallback only supplies canonical URLs and measured lengths. The normal
// channel resolver must still find and verify the tagged checksum metadata.
async function publishedAssets(tag,names,{repository,fetchImpl}) {
  const root='https://github.com/'+repository+'/releases/download/'+tag+'/';
  return Promise.all(names.map(async name=>{
    const url=root+name;
    const response=await fetchImpl(url,{method:'HEAD',credentials:'omit',signal:AbortSignal.timeout(12000)});
    const length=response.headers.get('content-length');
    if (response.status!==200 || !/^[1-9]\d*$/.test(length) || !Number.isSafeInteger(Number(length)))
      throw Error('无法核对正式版文件大小。');
    return {name,size:Number(length),browser_download_url:url};
  }));
}
module.exports={createLookup,publishedAssets};
