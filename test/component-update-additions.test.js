'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {ComponentUpdates} = require('../src/core/component-updates');
const {PROVIDERS} = require('../src/core/component-definitions');
const journal = require('../src/core/file-journal');

const rank = PROVIDERS['rhi-nr'].repo, mfg = PROVIDERS.mfg.repo;
const payloads = PROVIDERS['sm86-delta'].repo;
const limit = 'GitHub 请求已限流';
function fixture(t,fetcher) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nf-update-additions-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return new ComponentUpdates({root,catalog:()=>({packages:[]})},{fetcher});
}
function release(repo,tag,names,id=1,sha='a') {
  return {id,tag_name:tag,assets:names.map((name,offset)=>({id:id+offset,name,size:12,
    digest:'sha256:'+sha.repeat(64),browser_download_url:'https://github.com/'+repo+'/releases/download/'+tag+'/'+name}))};
}
function rest(handler) {
  return async url => {
    const [,repo] = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\//.exec(url);
    return (await handler(repo,url)) || Response.json([]);
  };
}

test('independent first baselines, persistent additions, file variants and model-only history',async t=>{
  let rankRows=[release(rank,'v1',['nvngx_dlssnr_v1.zip'])], mfgRows=null;
  let payload=release(payloads,'payloads',['rtxfg-3.2.0-dx12-vulkan-r2-complete-aaaa.zip']);
  const updates=fixture(t,rest(repo=>{
    if(repo===rank) return Response.json(rankRows);
    if(repo===payloads) return Response.json(payload);
    if(repo===mfg) return mfgRows ? Response.json(mfgRows) : new Response(null,{status:503});
  }));
  const check=()=>updates.refreshReleases(updates.readIndex());
  const baseline=await updates.check();
  assert.equal(baseline.initialCheck,true);
  assert.deepEqual(baseline.freshAdditions,[]);
  assert.equal(baseline.recentAdditions,undefined);

  mfgRows=[release(mfg,'past',['renodx-mfgunlock.addon64'])];
  rankRows=[release(rank,'v1',['nvngx_dlssnr_v1.zip','nvngx_dlssnr_fast.zip'],20,'b')];
  payload=release(payloads,'payloads',['rtxfg-3.2.0-dx12-vulkan-r2-complete-bbbb.zip',
    'rtxfg-3.2.0-dx12-vulkan-r2-hf1-complete-abcd.zip']);
  const changed=await check();
  assert.equal(changed.initialCheck,false);
  assert.deepEqual(changed.freshAdditions.map(row=>row.assetName).sort(),
    ['nvngx_dlssnr_fast.zip','rtxfg-3.2.0-dx12-vulkan-r2-hf1-complete-abcd.zip']);
  const modelBatch=changed.recentModelAdditions;
  assert.deepEqual(modelBatch.items,[{component:'dlss-nr',repo:rank,tag:'v1',version:'v1',
    assetName:'nvngx_dlssnr_fast.zip',assetUrl:'https://github.com/'+rank+'/releases/download/v1/nvngx_dlssnr_fast.zip'}]);
  assert.equal(changed.freshAdditions[1].version,'3.2.0+rtxfg.2.hf1');
  assert.deepEqual(changed.recentAdditions.items,changed.freshAdditions);
  assert.equal(changed.additionHistory,undefined);
  mfgRows.push(release(mfg,'v2',['renodx-mfgunlock.addon64']));
  const fg=await check();
  assert.deepEqual(fg.freshAdditions.map(item=>item.tag),['v2']);
  assert.deepEqual(fg.recentModelAdditions,modelBatch);
  rankRows=[];
  mfgRows=null;
  const incomplete=await check();
  assert.deepEqual(incomplete.freshAdditions,[]);
  assert.deepEqual(incomplete.recentAdditions,fg.recentAdditions);
  rankRows=[release(rank,'v1',['nvngx_dlssnr_fast.zip'],40)];
  const recovered=await check();
  assert.deepEqual(recovered.freshAdditions,[]);
  const restarted=new ComponentUpdates(updates.lib);
  const cached=await restarted.check();
  assert.equal(cached.cached,true);
  assert.deepEqual(cached.freshAdditions,[]);
  assert.deepEqual(restarted.status().recentAdditions,fg.recentAdditions);
  assert.deepEqual(restarted.status().recentModelAdditions,modelBatch);
});

test('legacy successful and empty source baselines migrate without counting restored history',async t=>{
  const updates=fixture(t,rest(repo=>{
    if(repo===mfg) return Response.json([release(mfg,'v2',['renodx-mfgunlock.addon64']),release(mfg,'v1',['renodx-mfgunlock.addon64'])]);
    if(repo===rank) return Response.json([release(rank,'v1',['nvngx_dlssnr_old.zip'])]);
    if(repo===PROVIDERS.reshade.repo) return Response.json([{name:'v6.8.1'}]);
  }));
  await journal.atomicJson(updates.cache,{sourcesVersion:6,checkedAt:'2026-11-01T00:00:00.000Z',nextCheckAt:0,
    candidates:[{id:'cached-rest-id',component:'mfg-renodx',provider:'mfg',repo:mfg,tag:'v1',name:'renodx-mfgunlock.addon64'}],
    errors:[{provider:'rhi-nr',message:'503'}]});
  const result=await updates.check();
  assert.equal(result.initialCheck,false);
  assert.deepEqual(result.freshAdditions.map(item=>item.tag).sort(),['v2','v6.8.1']);
  assert.equal(result.recentModelAdditions,undefined);
  const tag=result.freshAdditions.find(item=>item.repo===PROVIDERS.reshade.repo);
  assert.deepEqual(tag,{component:'reshade',repo:'crosire/reshade',tag:'v6.8.1',version:'6.8.1'});
});

test('release-page and REST transports share discoveries, partial first history does not flood recovery',async t=>{
  const name='renodx-mfgunlock.addon64';
  let tag='v1';
  const restRows=()=>[tag,'old'].map((v,i)=>release(mfg,v,[name],i+100));
  const updates=fixture(t,async(url,options)=>{
    if(url.startsWith('https://api.github.com/')) return rest(repo=>repo===mfg ? Response.json(restRows()) : null)(url);
    if(url.endsWith('/releases/latest')) return new Response('<meta property="og:url" content="/'+mfg+'/releases/tag/'+tag+'">');
    if(options.method==='HEAD') return new Response(null,{headers:{'content-length':'12'}});
    return new Response('<li><a href="/'+mfg+'/releases/download/'+tag+'/'+name+'"></a><input value="sha256:'+ 'a'.repeat(64)+'"></li>');
  });
  async function published(index) {
    await journal.atomicJson(updates.cache,{...index,errors:[{provider:'mfg',message:limit}],publishedCheck:undefined,nextCheckAt:Date.now()+600000});
    return updates.check({published:true});
  }
  const first=await published(updates.readIndex());
  assert.equal(first.initialCheck,true);
  assert.deepEqual(first.freshAdditions,[]);
  tag='v2';
  const latest=await published(updates.readIndex());
  assert.deepEqual(latest.freshAdditions.map(item=>item.tag),['v2']);
  const recovered=await updates.refreshReleases(updates.readIndex());
  assert.deepEqual(recovered.freshAdditions,[]);
  assert.deepEqual(recovered.recentAdditions,latest.recentAdditions);
  tag='v3';
  const api=await updates.refreshReleases(updates.readIndex());
  assert.deepEqual(api.freshAdditions.map(item=>item.tag),['v3']);
  assert.deepEqual((await published(updates.readIndex())).freshAdditions,[]);
});

test('first full REST history after a latest-only check reports the newer tag and keeps old backfill quiet',async t=>{
  const name='renodx-mfgunlock.addon64';
  const updates=fixture(t,async(url,options)=>{
    if(url.startsWith('https://api.github.com/')) return rest(repo=>repo===mfg ?
      Response.json(['v2','v1','archive'].map((tag,i)=>release(mfg,tag,[name],i+1))) : null)(url);
    if(url.endsWith('/latest')) return new Response('<meta property="og:url" content="/'+mfg+'/releases/tag/v1">');
    if(options.method==='HEAD') return new Response(null,{headers:{'content-length':'12'}});
    return new Response('<li><a href="/'+mfg+'/releases/download/v1/'+name+'"></a><input value="sha256:'+'a'.repeat(64)+'"></li>');
  });
  await journal.atomicJson(updates.cache,{...updates.readIndex(),errors:[{provider:'mfg',message:limit}],nextCheckAt:Date.now()+600000});
  assert.deepEqual((await updates.check({published:true})).freshAdditions,[]);
  const partial=updates.readIndex();
  const full=await updates.refreshReleases(partial);
  assert.deepEqual(full.freshAdditions.map(item=>item.tag),['v2']);
  assert.deepEqual((await updates.refreshReleases(updates.readIndex())).freshAdditions,[]);
  updates.fetcher=rest(repo=>repo===mfg ? Response.json(['v3','v0'].map((tag,i)=>release(mfg,tag,[name],i+5))) : null);
  assert.deepEqual((await updates.refreshReleases(partial)).freshAdditions.map(item=>item.tag),['v3']);
});

test('authoritative payload tag removes withdrawn and repacked URLs during API cooldown',async t=>{
  const name=stamp=>'rtxfg-3.2.0-dx12-vulkan-r2-complete-'+stamp+'.zip';
  let listed=name('bbbb'), sha='b'.repeat(64);
  const updates=fixture(t,async(url,options)=>{
    if(url.startsWith('https://api.github.com/')) return rest(repo=>repo===payloads ?
      Response.json(release(payloads,'payloads',[name('aaaa')])) : null)(url);
    if(url.endsWith('/tag/payloads')) return new Response('<meta property="og:url" content="/'+payloads+'/releases/tag/payloads">');
    if(options.method==='HEAD') return new Response(null,{headers:{'content-length':'12'}});
    return new Response(listed ? '<li><a href="/'+payloads+'/releases/download/payloads/'+listed+'"></a><input value="sha256:'+sha+'"></li>' :
      '<li><a href="/'+payloads+'/archive/refs/tags/payloads.zip">Source code</a></li>');
  });
  const first=await updates.check(), original=first.candidates.find(c=>c.name===name('aaaa'));
  async function check(){
    await journal.atomicJson(updates.cache,{...updates.readIndex(),errors:[{provider:'sm86-delta',message:limit}],
      publishedCheck:undefined,nextCheckAt:Date.now()+600000});
    return updates.check({published:true});
  }
  const replacement=await check();
  assert.deepEqual(replacement.candidates.map(c=>c.name),[name('bbbb')]);
  assert.deepEqual(replacement.freshAdditions,[]);
  await assert.rejects(updates.download(original.id),/下载记录无效/);
  sha='';
  assert.equal((await check()).candidates[0].downloadable,false);
  listed=null;
  assert.deepEqual((await check()).candidates,[]);
});

test('cancelling the public fallback also discards partial REST discoveries from this check',async t=>{
  let check=0, waiting;
  const fallback=new Promise(resolve=>{waiting=resolve;});
  const updates=fixture(t,async(url,{signal})=>{
    if(!url.startsWith('https://api.github.com/')) {
      waiting();
      return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
    }
    if(url.includes('/'+mfg+'/')) return Response.json(check ? [release(mfg,'v2',['renodx-mfgunlock.addon64'])] : []);
    if(check && url.includes('/'+PROVIDERS.universal.repo+'/')) return new Response(null,{status:429});
    return Response.json([]);
  });
  await updates.check();
  const before={...updates.readIndex(),nextCheckAt:0};
  await journal.atomicJson(updates.cache,before);
  check++;
  const pending=updates.check({published:true});
  await fallback;
  updates.cancel();
  const cancelled=await pending;
  assert.equal(cancelled.cancelled,true);
  assert.deepEqual(cancelled.freshAdditions,[]);
  assert.deepEqual(updates.readIndex(),before);
});

test('only active channels announce new versions from mixed publisher releases',async t=>{
  const requests=[];
  let revision=1;
  const updates=fixture(t,rest(repo=>{
    requests.push(repo);
    if (repo===PROVIDERS['smartergamers-nr'].repo)
      return Response.json([release(repo,'v'+revision,['nvngx_dlssnr.dll'],revision,String(revision))]);
    if (repo===rank) return Response.json([release(rank,'v'+revision,['nvngx_dlssnr_v'+revision+'.zip'])]);
    if (repo===payloads) return Response.json(release(payloads,'payloads',[
      'dlssg-0.4.'+revision+'-complete-aaaa.zip',
      'optiscaler-nr-0.10.'+revision+'-base-abcd.zip',
      'rtxfg-3.2.0-dx12-vulkan-r'+revision+'-complete-aaaa.zip'
    ]));
  }));
  const baseline=await updates.check();
  assert.equal(baseline.initialCheck,true);
  assert.deepEqual(baseline.freshAdditions,[]);
  revision++;
  const changed=await updates.refreshReleases(updates.readIndex());
  assert.ok(!requests.includes(PROVIDERS['smartergamers-nr'].repo));
  assert.deepEqual(changed.candidates.map(c=>c.provider).sort(),['optiscaler-presr','rhi-nr','sm86-delta']);
  assert.deepEqual(changed.freshAdditions.map(row=>row.component).sort(),['dlss-nr','optiscaler','sm86-delta']);
  const restarted=new ComponentUpdates(updates.lib);
  assert.deepEqual(restarted.status().recentModelAdditions.items.map(item=>item.repo),[rank]);
  assert.deepEqual(restarted.status().recentAdditions.items,changed.freshAdditions);
  assert.deepEqual((await updates.refreshReleases(updates.readIndex())).freshAdditions,[]);
});

test('offline status and refresh prune retired sources from a mixed cache without false withdrawals',async t=>{
  const modelRepo=PROVIDERS['smartergamers-nr'].repo;
  const bundledSha='8270b350cd82de5ce89806872cdd6b6a9249b80836b91bbeb3573470744cc206';
  const updates=fixture(t,rest(()=>null));
  const bogus=tag=>({component:'dlss-nr',repo:modelRepo,tag,version:tag,assetName:'nvngx_dlssnr.dll',
    assetUrl:`https://media.githubusercontent.com/media/${modelRepo}/refs/tags/${tag}/resources/payload/streamline/nvngx_dlssnr.dll`});
  const mfgItem={component:'mfg-renodx',repo:mfg,tag:'v2',version:'v2',assetName:'renodx-mfgunlock.addon64',
    assetUrl:`https://github.com/${mfg}/releases/download/v2/renodx-mfgunlock.addon64`};
  const modelCandidate=(tag,i)=>({
    id:'sg-'+tag,component:'dlss-nr',provider:'smartergamers-nr',repo:modelRepo,tag,name:'nvngx_dlssnr.dll',
    url:`https://media.githubusercontent.com/media/${modelRepo}/refs/tags/${tag}/resources/payload/streamline/nvngx_dlssnr.dll`,
    releaseUrl:`https://github.com/${modelRepo}/releases/tag/${tag}`,publishedAt:`2026-12-0${5-i}T00:00:00Z`,
    sha256:bundledSha,size:165840496,downloadable:true
  });
  await journal.atomicJson(updates.cache,{
    sourcesVersion:9,checkedAt:'2026-12-05T00:00:00.000Z',nextCheckAt:Date.now()+600000,
    candidates:['v2.4.4','v2.4.3','v2.4.2','v2.4.1'].map(modelCandidate),
    errors:[{provider:'sm86-complete',message:'offline'},{provider:'smartergamers-nr',message:'offline'}],
    trackedReleases:[{provider:'sm86-complete',component:'sm86',tag:'payloads',packageId:'legacy',withdrawn:true}],
    recentAdditions:{checkedAt:'2026-12-05T00:00:00.000Z',items:[bogus('v2.4.4'),{...mfgItem,repo:payloads,component:'sm86'},mfgItem]},
    recentModelAdditions:{checkedAt:'2026-12-05T00:00:00.000Z',items:[bogus('v2.4.4'),bogus('v2.4.3'),bogus('v2.4.2')]},
  });
  const mixed=updates.status();
  assert.deepEqual(mixed.candidates,[]);
  assert.deepEqual(mixed.withdrawn,[]);
  assert.deepEqual(mixed.errors,[]);
  assert.deepEqual(mixed.recentAdditions.items,[mfgItem]);
  await updates.refreshReleases(updates.readIndex());
  assert.deepEqual(JSON.parse(fs.readFileSync(updates.cache)).recentAdditions.items,[mfgItem]);
  assert.equal(mixed.recentModelAdditions,undefined);

  await journal.atomicJson(updates.cache,{
    sourcesVersion:9,checkedAt:'2026-12-05T00:00:00.000Z',nextCheckAt:Date.now()+600000,
    candidates:['v2.4.4','v2.4.3','v2.4.2','v2.4.1'].map(modelCandidate),
    errors:[],
    recentAdditions:{checkedAt:'2026-12-05T00:00:00.000Z',items:[bogus('v2.4.4'),bogus('v2.4.3'),bogus('v2.4.2')]},
    recentModelAdditions:{checkedAt:'2026-12-05T00:00:00.000Z',items:[bogus('v2.4.4'),bogus('v2.4.3'),bogus('v2.4.2')]},
  });
  const onlyBogus=updates.status();
  assert.equal(onlyBogus.recentAdditions,undefined);
  assert.equal(onlyBogus.recentModelAdditions,undefined);
});
