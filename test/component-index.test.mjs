import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {PROVIDERS} from '../src/core/component-definitions.js';
import {ComponentUpdates} from '../src/core/component-updates.js';
import {indexV3Url} from '../src/core/component-index-v3.js';
import {repositories,endpoint,validateIndex,indexUrl,MAX_AGE,modelProvider,optionalRepository} from '../src/core/component-index.js';
import {createAccess,metadataFetcher} from '../src/core/component-access.js';
import {buildIndex,legacyIndex,githubReader} from '../scripts/build-component-index.cjs';

const publicRepository='example/NeuralFrame';
const feed=indexUrl(publicRepository);
const api='https://api.github.com';
const token='github_pat_'+'a'.repeat(40);
const stamp=new Date().toISOString();
const digest='a'.repeat(64);
const ptr='version https://git-lfs.github.com/spec/v1\noid sha256:'+digest+'\nsize 800';
const mfg=PROVIDERS.mfg.repo;
const url=endpoint(mfg);
function release(tag) {
  const name='renodx-mfgunlock.addon64';
  return {tag_name:tag,id:43,prerelease:false,published_at:stamp,assets:[
    {id:31,name,size:1234,digest:'sha256:'+digest,created_at:stamp,
      browser_download_url:'https://github.com/'+mfg+'/releases/download/'+tag+'/'+name}
  ]};
}
const inputs=new Map();
for (const [repo,keys] of repositories) {
  const p=PROVIDERS[keys[0]];
  const row={id:45,tag_name:p.releaseTag || 'v1.0',published_at:stamp,prerelease:false,assets:[]};
  inputs.set(endpoint(repo),repo===mfg ? [release('v1.0')] : p.releaseTag ? row :
    p.versionTag ? [{name:'v6.7.1'}] : [row]);
}
const upstream=async url=>inputs.has(url) ? Response.json(inputs.get(url)) :
  url.startsWith('https://raw.githubusercontent.com/'+PROVIDERS[modelProvider].repo+'/') ?
    new Response(ptr) : new Response(null,{status:404});
const fixture=await buildIndex(upstream);
const root=t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'neuralframe-public-index-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  return folder;
};
// Exercise the production fallback when the project still only publishes v2.
const beforeV3=fetcher=>(url,options)=>url===indexV3Url(publicRepository)
  ? new Response(null,{status:404}) : fetcher(url,options);
function client(t,fetcher,access,packages=[]) {
  return new ComponentUpdates({root:root(t),catalog:()=>({packages})},{publicRepository,fetcher:beforeV3(fetcher),access});
}
function seed(c,patch) {
  fs.writeFileSync(c.cache,JSON.stringify({...c.readIndex(),...patch}));
}
const credential={status:()=>({configured:true,available:true}),read:()=>({token,revision:'test'})};

test('the generator bounds retries across 429, timeout, stalled bodies and the job deadline',async()=>{
  let time=Date.parse('2026-01-01T00:00:00Z');
  const delays=[];
  const actions=[];
  const read=githubReader({now:()=>time,sleep:async ms=>{time+=ms;delays.push(ms);},
    fetcher:async(_url,options)=>{
      assert.equal(options.redirect,'error');
      assert.ok(options.signal);
      return actions.shift()();
    }});
  const http=(status,retry)=>()=>new Response(null,{status,headers:retry ? {'retry-after':retry} : {}});
  const timeout=()=>{throw new DOMException('time limit','TimeoutError');};
  actions.push(http(429,'4'),()=>({ok:true,headers:new Headers(),text:timeout}),()=>Response.json([42]));
  assert.deepEqual(await (await read(url)).json(),[42]);
  assert.deepEqual(delays.splice(0),[4000,3000]);
  actions.push(http(503,new Date(time+6000).toUTCString()),timeout,http(502));
  await assert.rejects(read(url),/502/);
  assert.deepEqual(delays.splice(0),[6000,3000]);
  actions.push(http(429,'3600'),http(403),()=>new Response('not json'));
  await assert.rejects(read(url),/429/);
  await assert.rejects(read(url),/403/);
  await assert.rejects((await read(url)).json(),SyntaxError);
  time+=582000;
  actions.push(http(429,'3'));
  await assert.rejects(read(url),/429/);
  time+=2000;
  await assert.rejects(read(url),/budget/);
  assert.deepEqual(delays,[]);
  assert.equal(actions.length,0);
});
const quotaHeaders={'x-ratelimit-limit':'5000','x-ratelimit-remaining':'4950',
  'x-ratelimit-reset':String(Math.floor(Date.now()/1000)+3600)};

test('discover direct Pre-SR builds and both hotfix channels without leaking new assets into v1',async t=>{
  const fixtures=new Map();
  for(const [key,tag,name] of [
    ['sm86','0.4.3-bugfix2','dlssg-release-0.4.3-bugfix2-x64.zip'],
    ['sm86-complete','payloads','dlssg-0.4.3-bugfix2-complete-55151c3745e3.zip'],
    ['shyvortex-presr','v0.10.10','OptiScaler-NR-v0.10.10.zip'],
    ['feeder-presr','v0.8.93','OptiScaler-NR-v0.8.93.zip'],
  ]) {
    const def=PROVIDERS[key],row=release(tag);
    row.assets[0].name=name;
    row.assets[0].browser_download_url='https://github.com/'+def.repo+'/releases/download/'+tag+'/'+name;
    row.prerelease=!!def.releaseTag;
    fixtures.set(endpoint(def.repo),def.releaseTag ? row : [row]);
  }
  const read=u=>fixtures.has(u) ? Response.json(fixtures.get(u)) : upstream(u);
  const index=await buildIndex(read);
  const v1=legacyIndex(index);
  assert.equal(index.schema,2);
  assert.equal(v1.schema,1);
  assert(!v1.repos[PROVIDERS['shyvortex-presr'].repo]);
  assert.equal(v1.repos[PROVIDERS.sm86.repo][0].assets.length,0);
  assert.equal(v1.repos[optionalRepository][0].assets.length,0);
  const personal=await client(t,read,credential).check();
  const aggregated=await client(t,async()=>Response.json(index)).check();
  assert.deepEqual(aggregated.candidates,personal.candidates);
  assert.ok(index.repos[optionalRepository][0].assets.some(a=>a.name.startsWith('dlssg-0.4.3-bugfix2-complete-')));
  assert.deepEqual(aggregated.candidates.filter(r=>r.version==='0.4.3-bugfix2').map(r=>r.provider),['sm86']);
  assert.ok(aggregated.candidates.some(r=>r.version==='0.10.10' && r.provider==='shyvortex-presr'));
  assert.ok(aggregated.candidates.some(r=>r.version==='0.8.93-presr'));
  for (const beforeRelease of [true,false]) {
    const migrating=client(t,async()=>Response.json(index));
    const full={full:true,latest:false,seen:[]};
    seed(migrating,{sourcesVersion:8,checkedAt:new Date(Date.parse(stamp)+(beforeRelease ? -60000 : 60000)).toISOString(),
      additionHistory:{sm86:full,'sm86-complete':full}});
    const first=await migrating.check();
    assert.equal(first.freshAdditions.filter(r=>r.version==='0.4.3-bugfix2').length,beforeRelease?1:0);
    assert(!first.freshAdditions.some(r=>r.component==='optiscaler'));
    assert((await migrating.check()).cached);
  }
});

test('a missing optional distributor preserves its cached records without stopping the independent feed',async t=>{
  const index=await buildIndex(u=>u===endpoint(optionalRepository) ? new Response(null,{status:404}) : upstream(u));
  assert.equal(index.unavailable,optionalRepository);
  assert.equal(legacyIndex(index),null);
  assert.throws(()=>validateIndex({...index,unavailable:mfg}));
  assert.throws(()=>validateIndex({...fixture,unavailable:optionalRepository}));
  const c=client(t,async()=>Response.json(index));
  seed(c,{candidates:[{id:'prior',provider:'optiscaler-presr',component:'optiscaler',tag:'payloads'}]});
  const result=await c.check();
  assert.equal(result.versionSource,'public');
  assert.equal(result.candidates.find(i=>i.id==='prior')?.stale,true);
  assert.ok(result.candidates.some(i=>i.repo===mfg && !i.stale));
  assert.deepEqual(result.errors.map(e=>e.provider),['optiscaler-presr','sm86-delta']);
  assert.equal(result.optionalSourceStaleCount,1);
  assert.deepEqual(result.unavailableRepos,[optionalRepository]);
  assert.equal(c.status().optionalSourceStaleCount,1);
  const cold=client(t,async()=>Response.json(index));
  assert.equal((await cold.check()).optionalSourceStaleCount,0);
  const limited={provider:'sm86-delta',message:'GitHub 请求已限流'};
  const other={provider:'sm86',message:'offline'};
  for (const error of [limited,other]) {
    seed(c,{errors:[...result.errors,error]});
    assert.equal(c.status().optionalSourceStaleCount,undefined);
  }
});

for (const added of [true,false]) test('an older publication fills a missing distributor without undoing an independent ' +
    (added ? 'addition' : 'withdrawal') + ' after restart', async t => {
  const name='renodx-mfgunlock.addon64', sha='b'.repeat(64);
  const pkg={id:'local-v2',component:'mfg-renodx',files:[{rel:name,sha256:sha}]};
  const base=fixture.repos[mfg][0];
  const next={...base,tag_name:'v2.0',id:44,assets:[{...base.assets[0],id:33,digest:'sha256:'+sha}]};
  const make=(age,include,offline=false)=>{
    const repos={...fixture.repos,[mfg]:include?[next,base]:[base]};
    if (offline) delete repos[optionalRepository];
    return {...fixture,repos,generatedAt:new Date(Date.now()-age*60000).toISOString(),
      ...(offline && {unavailable:optionalRepository})};
  };
  const initial=make(150,!added), recent=make(30,added,true), late=make(90,!added);
  let data=initial;
  const fetcher=async (u,{headers})=>{
    assert.equal(u,feed);
    assert.equal(headers['If-None-Match'],undefined);
    return Response.json(data,{headers:{etag:'"snapshot"'}});
  };
  const c=client(t,fetcher,undefined,[pkg]);
  const check=async client=>{seed(client,{nextCheckAt:0,indexCheckedAt:0,indexEtag:undefined});return client.check();};
  await check(c);
  data=recent;
  const latest=await check(c);
  assert.equal(latest.candidates.some(item=>item.tag==='v2.0'),added);
  assert.equal(latest.withdrawn.some(item=>item.packageId===pkg.id),!added);
  data=late;
  const reopened=new ComponentUpdates(c.lib,{publicRepository,fetcher:beforeV3(fetcher)});
  const result=await check(reopened);
  assert.equal(result.candidates.some(item=>item.tag==='v2.0'),added);
  assert.equal(result.withdrawn.some(item=>item.packageId===pkg.id),!added);
  assert.deepEqual(result.freshAdditions,[]);
  assert.deepEqual(result.errors,[]);
  assert.equal(result.repositoryChecks[mfg].completeAt,recent.generatedAt);
  assert.equal(result.repositoryChecks[optionalRepository].completeAt,late.generatedAt);
  assert.equal(reopened.readIndex().indexEtag,undefined);
  data=make(10,!added);
  const fresh=await check(reopened);
  assert.equal(fresh.candidates.some(item=>item.tag==='v2.0'),!added);
  assert.equal(fresh.withdrawn.some(item=>item.packageId===pkg.id),added);
  assert.equal(reopened.readIndex().indexEtag,'"snapshot"');
});

test('the public generator follows pagination, reconstructs official links and rejects partial or stale data',async()=>{
  const paged=await buildIndex(async u=>{
    if (u===url) return Response.json(inputs.get(url),{headers:{link:'<'+url+'&page=2>; rel="next"'}});
    if (u===url+'&page=2') return Response.json([release('v0.9')]);
    return upstream(u);
  });
  assert.equal(validateIndex(paged).repos.get(mfg).length,2);
  const a=paged.repos[mfg][0].assets[0];
  assert.equal(a.browser_download_url,undefined);
  a.browser_download_url='https://untrusted.example/file';
  assert.equal(validateIndex(paged).repos.get(mfg)[0].assets[0].browser_download_url,release('v1.0').assets[0].browser_download_url);
  assert.throws(()=>validateIndex(fixture,Date.parse(fixture.generatedAt)+MAX_AGE+1));
  assert.throws(()=>validateIndex(fixture,Date.parse(fixture.generatedAt)-300001));
  assert.throws(()=>validateIndex({...fixture,repos:{}}));
  assert.throws(()=>validateIndex({...fixture,pointers:{bad:ptr}}));
  for (const bad of [{name:'../bad'},{id:-1},{digest:'md5:BAD'},{size:-1}]) {
    const copy=structuredClone(fixture);
    Object.assign(copy.repos[mfg][0].assets[0],bad);
    assert.throws(()=>validateIndex(copy));
  }
  await assert.rejects(buildIndex(async u=>u===url ? new Response(null,{status:502}) : upstream(u)));
  const unsafe=release('v1');
  unsafe.assets[0].browser_download_url='https://untrusted.example/file';
  await assert.rejects(buildIndex(async u=>u===url ? Response.json([unsafe]) : upstream(u)));
  assert.equal(indexUrl('invalid/../other'),null);
});

test('anonymous checks bypass a shared-IP cooldown with one request and revalidate the fresh feed with its ETag',async t=>{
  const calls=[];
  const c=client(t,async (u,options)=>{
    calls.push([u,options.headers]);
    if (calls.length===1) return Response.json(fixture,{headers:{etag:'"v1"'}});
    return new Response(null,{status:304});
  });
  seed(c,{nextCheckAt:Date.now()+3600000,errors:[{provider:'mfg',message:'GitHub 请求已限流'}]});
  const [a,b]=await Promise.all([c.check({published:true}),c.check()]);
  assert.equal(a.versionSource,'public');
  assert.deepEqual(a.candidates,b.candidates);
  assert.deepEqual(a.errors,[]);
  assert.deepEqual(a.freshAdditions,[]);
  assert.equal(a.candidates.length,2);
  assert.equal(a.candidates.filter(i=>i.downloadable).length,1);
  assert.ok((await c.check()).cached);
  assert.deepEqual(calls,[[feed,{Accept:'application/json'}]]);
  seed(c,{nextCheckAt:0,indexCheckedAt:0});
  const again=await c.check();
  assert.equal(calls.length,2);
  assert.equal(calls[1][1]['If-None-Match'],'"v1"');
  assert.equal(again.versionSource,'public');
  // A JSON cache roundtrip omits optional fields whose value was undefined.
  assert.equal(JSON.stringify(again.candidates),JSON.stringify(a.candidates));
  assert.deepEqual(again.freshAdditions,[]);
});

test('a slow first public connection still populates the library with one unauthenticated request',async t=>{
  // Simulate a cold connection taking 11 seconds without delaying the suite.
  const elapsed=11_000;
  const timeout=t.mock.method(AbortSignal,'timeout',ms=>ms<=elapsed
    ? AbortSignal.abort(new DOMException('Timed out','TimeoutError')) : new AbortController().signal);
  const calls=[];
  const c=client(t,async (url,{signal,headers})=>{
    calls.push({url,headers});
    signal.throwIfAborted();
    return url===feed ? Response.json(fixture) : new Response(null,{status:503});
  });
  const result=await c.check();
  assert.equal(result.versionSource,'public');
  assert.equal(result.candidates.length,2);
  assert.deepEqual(calls,[{url:feed,headers:{Accept:'application/json'}}]);
  assert.ok(timeout.mock.calls[0].arguments[0]<=30_000);
});

test('invalid public data falls back to REST with the same candidates, then keeps cached metadata offline',async t=>{
  const c=client(t,async u=>u===feed ? Response.json({schema:0}) : upstream(u));
  const direct=await c.check();
  const shared=await client(t,async()=>Response.json(fixture)).check();
  assert.equal(direct.versionSource,'anonymous');
  assert.equal(direct.indexProblem,'invalid');
  assert.ok(direct.lastCompleteAt && !direct.indexUnavailable);
  assert.deepEqual(direct.candidates,shared.candidates);
  seed(c,{nextCheckAt:0,indexCheckedAt:0});
  c.fetcher=async()=>{throw Error('offline');};
  const offline=await c.check();
  assert.equal(offline.indexProblem,'unavailable');
  assert.equal(offline.lastCompleteAt,direct.lastCompleteAt);
  assert.deepEqual(offline.errors.map(e=>e.provider).sort(),Object.keys(PROVIDERS).filter(k=>![modelProvider,'sm86-complete'].includes(k)).sort());
  assert.ok(offline.candidates.every(i=>i.stale));
  assert.deepEqual(offline.candidates.map(i=>i.id),direct.candidates.map(i=>i.id));
});

test('expired feed plus REST cooldown preserves observations without recommending or withdrawing old builds',async t=>{
  const history=[];
  const c=client(t,async u=>{
    history.push(u);
    assert.equal(u,feed);
    if (history.length===1) return Response.json(fixture,{headers:{etag:'good'}});
    if (history.length===2) return Response.json({...fixture,generatedAt:new Date(Date.now()-MAX_AGE-10).toISOString()});
    return new Response(null,{status:304});
  });
  await c.check();
  const fresh=c.status();
  const deadline=Date.now()+3600000;
  seed(c,{nextCheckAt:0,apiNextCheckAt:deadline});
  const before=c.readIndex();
  const cached=await c.check();
  assert.equal(cached.indexProblem,'expired');
  assert.ok(cached.cached && cached.indexUnavailable && cached.candidates.length && cached.candidates.every(row=>row.stale));
  assert.equal(cached.lastCompleteAt,fresh.lastCompleteAt);
  assert.equal(cached.apiNextCheckAt,deadline);
  assert.deepEqual(cached.freshAdditions,[]);
  for(const key of ['repositoryChecks','trackedReleases','checkedAt','indexGeneratedAt','candidates'])
    assert.deepEqual(c.readIndex()[key],before[key]);
  assert.equal(c.status().indexProblem,'expired');
  assert.equal((await c.check()).indexProblem,'expired');
  assert.equal(history.length,2);
  seed(c,{nextCheckAt:0});
  const recovered=await c.check();
  assert.equal(recovered.indexProblem,undefined);
  assert.deepEqual(recovered.candidates,fresh.candidates);
  assert.equal(history.length,3);
});

test('a rate-limited first run reports no last success and can recover using only the feed',async t=>{
  const c=client(t,async u=>u===feed ? new Response('!') :
    new Response(null,{status:429,headers:{'retry-after':'3600'}}));
  const failed=await c.check();
  assert.equal(failed.indexProblem,'invalid');
  assert.equal(failed.lastCompleteAt,undefined);
  assert.ok(failed.apiNextCheckAt>Date.now()+300000);
  assert.deepEqual(failed.candidates,[]);
  seed(c,{indexCheckedAt:0});
  c.fetcher=beforeV3(async u=>{assert.equal(u,feed);return Response.json(fixture);});
  const recovered=await c.check();
  assert.equal(recovered.indexProblem,undefined);
  assert.ok(recovered.lastCompleteAt && recovered.candidates.length);
});

test('an interrupted feed check cannot overwrite the prior release cache',async t=>{
  const c=client(t,async (_u,{signal})=>new Promise((_,reject)=>
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true})));
  seed(c,{checkedAt:stamp,nextCheckAt:0});
  const before=c.readIndex();
  const pending=c.check();
  c.cancel();
  assert.equal((await pending).cancelled,true);
  assert.deepEqual(c.readIndex(),before);
});

test('when upstream is paused a feed outage keeps the prior time and backs off until the next public check',async t=>{
  let calls=0;
  const c=client(t,async u=>{
    assert.equal(u,feed);
    calls++;
    return calls===2 ? new Response(null,{status:503}) : Response.json(fixture);
  });
  const fresh=await c.check();
  const deadline=Date.now()+3600000;
  seed(c,{nextCheckAt:0,apiNextCheckAt:deadline});
  const offline=await c.check();
  assert.ok(offline.cached && offline.indexUnavailable && offline.nextCheckAt>Date.now());
  assert.equal(offline.checkedAt,fresh.checkedAt);
  assert.equal(offline.candidates.length,2);
  assert.equal((await c.check()).indexUnavailable,true);
  assert.equal(calls,2);
  seed(c,{nextCheckAt:0});
  const recovered=await c.check();
  assert.equal(recovered.indexUnavailable,undefined);
  assert.equal(recovered.apiNextCheckAt,deadline);
  assert.equal(calls,3);
});

test('switching to the default source cannot roll back a newer live result or consume anonymous quota',async t=>{
  const c=client(t,upstream,credential);
  const live=await c.check();
  assert.equal(live.versionSource,'token');
  c.access=undefined;
  const calls=[];
  c.fetcher=beforeV3(async u=>{calls.push(u);return Response.json({...fixture,generatedAt:new Date(Date.now()-60000).toISOString()});});
  const cached=await c.check();
  assert.equal(cached.checkedAt,live.checkedAt);
  assert.equal(cached.cached,true);
  assert.deepEqual(calls,[feed]);
});

test('v2 keeps LFS pointers for older clients while the desktop ignores them without withdrawing local models',async t=>{
  const pkg={component:'dlss-nr',id:'model',files:[{rel:'nvngx_dlssnr.dll',sha256:digest,size:800}]};
  const c=client(t,async()=>Response.json(fixture),undefined,[pkg]);
  assert.equal(fixture.pointers['v1.0'],ptr);
  seed(c,{trackedReleases:[{provider:modelProvider,component:'dlss-nr',tag:'v1.0',packageId:'model',taggedModel:true,withdrawn:false}]});
  const first=await c.check();
  assert.ok(!first.candidates.some(r=>r.provider===modelProvider));
  assert.ok(!c.readIndex().trackedReleases.some(r=>r.taggedModel));
  seed(c,{nextCheckAt:0,indexCheckedAt:0});
  c.fetcher=beforeV3(async()=>Response.json({...fixture,pointers:{}}));
  const result=await c.check();
  assert.ok(!result.candidates.some(i=>i.provider===modelProvider));
  assert.deepEqual(result.withdrawn,[]);
});

test('partial authenticated checks retain newer upstream releases and use the index for failed repositories only',async t=>{
  const calls=[];
  const c=client(t,async (u,{headers,redirect})=>{
    calls.push({u,headers,redirect});
    if (u===feed) return Response.json(fixture);
    if (u===url) return Response.json([release('v2.0')],{headers:quotaHeaders});
    return new Response(null,{status:502});
  },credential);
  const result=await c.check();
  assert.equal(result.versionSource,'mixed');
  assert.equal(result.candidates.find(c=>c.provider==='mfg').tag,'v2.0');
  assert.equal(result.candidates.length,2);
  assert.deepEqual(result.errors,[]);
  assert.equal(result.quota.remaining,4950);
  assert.ok(calls.filter(r=>r.u.startsWith(api)).every(r=>r.headers.Authorization==='Bearer '+token && r.redirect==='error'));
  assert.equal(calls.at(-1).u,feed);
  assert.equal(calls.at(-1).headers.Authorization,undefined);
  assert.equal(JSON.stringify([result,c.readIndex()]).includes(token),false);
});

test('a revoked token reports the problem, stops scheduling REST calls and still populates the library',async t=>{
  let attempts=0;
  const c=client(t,async u=>{
    if (u===feed) return Response.json(fixture);
    attempts++;
    return new Response(null,{status:401});
  },credential);
  const result=await c.check();
  assert.ok(attempts>0 && attempts<=3);
  assert.equal(result.accessProblem,'invalid');
  assert.equal(result.versionSource,'public');
  assert.equal(result.candidates.length,2);
  assert.deepEqual(result.errors,[]);
});

test('a later public check keeps a newer direct observation after a restart, including its source',async t=>{
  const first={...fixture,generatedAt:new Date(Date.now()-120*60000).toISOString()};
  const c=client(t,async u=>u===feed ? Response.json(first) :
    u===url ? Response.json([release('v2.0')]) : new Response(null,{status:502}),credential);
  const mixed=await c.check();
  const second={...fixture,generatedAt:new Date(Date.now()-60*60000).toISOString()};
  seed(c,{nextCheckAt:0,apiNextCheckAt:0,indexCheckedAt:0});
  const reopened=new ComponentUpdates(c.lib,{publicRepository,fetcher:beforeV3(async u=>{
    assert.equal(u,feed);
    return Response.json(second,{headers:{etag:'"second"'}});
  })});
  const result=await reopened.check();
  assert.equal(result.candidates.find(c=>c.provider==='mfg').tag,'v2.0');
  assert.equal(result.repositoryChecks[mfg].completeAt,mixed.checkedAt);
  assert.equal(result.repositoryChecks[optionalRepository].completeAt,second.generatedAt);
  assert.equal(result.indexGeneratedAt,second.generatedAt);
  assert.equal(result.versionSource,'mixed');
  assert.equal(result.indexEtag,undefined);
  assert.deepEqual(result.freshAdditions,[]);
});

test('partial pages cannot resurrect a withdrawn release or duplicate an asset with a new API id',async t=>{
  const pkg={id:'local-v2',component:'mfg-renodx',files:[{rel:'renodx-mfgunlock.addon64',sha256:'b'.repeat(64)}]};
  const row=(tag,id,key)=>{
    const r=release(tag);
    r.id=id; r.assets[0].id=id+100; r.assets[0].digest='sha256:'+key.repeat(64);
    return r;
  };
  const one=row('v1.0',1,'a'), two=row('v2.0',2,'b'), three=row('v3.0',3,'c');
  let rows=[two,one], partial=false;
  const c=client(t,async u=>{
    if (u===url) return Response.json(rows,{headers:partial ? {link:'<'+url+'&page=2>; rel="next"'} : {}});
    if (u===url+'&page=2' || u===feed) return new Response(null,{status:503});
    return upstream(u);
  },credential,[pkg]);
  const check=async()=>{seed(c,{nextCheckAt:0,apiNextCheckAt:0,indexCheckedAt:0});return c.check();};
  await check();
  rows=[one];
  const complete=await check();
  assert.equal(complete.withdrawn[0].packageId,pkg.id);
  rows=[three,two,row('v1.0',91,'a')];
  partial=true;
  const result=await check();
  assert.equal(result.repositoryChecks[mfg].coverage,'partial');
  assert.equal(result.repositoryChecks[mfg].completeAt,complete.checkedAt);
  assert.equal(result.withdrawn[0].packageId,pkg.id);
  assert.deepEqual(result.candidates.filter(c=>c.provider==='mfg').map(c=>c.tag),['v3.0','v1.0']);
  assert.deepEqual(result.freshAdditions.map(r=>r.tag),['v3.0']);
  partial=false;
  const verified=await check();
  assert.deepEqual(verified.withdrawn,[]);
  assert.deepEqual(verified.candidates.filter(c=>c.provider==='mfg').map(c=>c.tag),['v3.0','v2.0','v1.0']);
  assert.deepEqual(verified.freshAdditions,[]);
});

test('a successful public fallback fills a missing second page without dropping a new first-page result',async t=>{
  const snapshot={...fixture,generatedAt:new Date(Date.now()-60*60000).toISOString()};
  const local={id:'updated',component:'mfg-renodx',files:[{rel:'renodx-mfgunlock.addon64',sha256:'b'.repeat(64)}]};
  const fresh=release('v2.0');
  fresh.id=57;
  fresh.assets[0].digest='sha256:'+'b'.repeat(64);
  const c=client(t,async u=>{
    if (u===url) return Response.json([fresh],{headers:{link:'<'+url+'&page=2>; rel="next"'}});
    if (u===feed) return Response.json(snapshot);
    return new Response(null,{status:503});
  },credential,[local]);
  const result=await c.check();
  assert.equal(result.versionSource,'mixed');
  assert.deepEqual(result.candidates.filter(c=>c.provider==='mfg').map(c=>c.tag),['v2.0','v1.0']);
  assert.deepEqual(result.withdrawn,[]);
  assert.equal(result.repositoryChecks[mfg].coverage,'partial');
  assert.equal(result.repositoryChecks[mfg].completeAt,snapshot.generatedAt);
  assert.equal(result.repositoryChecks[mfg].at,result.checkedAt);
  assert.equal(result.indexEtag,undefined);
});

test('exhausted personal quota is reported once and does not block public refreshes',async t=>{
  let requests=0,feeds=0;
  const c=client(t,async (u,options)=>{
    if (u===feed) {
      feeds++;
      assert.equal(options.headers.Authorization,undefined);
      return Response.json(fixture);
    }
    requests++;
    return new Response(null,{status:403,headers:{...quotaHeaders,'x-ratelimit-remaining':'0'}});
  },credential);
  const result=await c.check({published:true});
  assert.equal(result.versionSource,'public');
  assert.equal(result.quota.remaining,0);
  assert.equal(result.errors.length,0);
  const before=requests;
  assert.ok(requests>0 && requests<=3);
  assert.ok(c.readIndex().apiNextCheckAt>result.nextCheckAt);
  seed(c,{nextCheckAt:0});
  const refreshed=await c.check({published:true});
  assert.equal(requests,before);
  assert.equal(feeds,2);
  assert.equal(refreshed.quota.remaining,0);
});

test('reset during verification cannot resurrect a token after the settings were cleared',async t=>{
  const access=createAccess(root(t),{isEncryptionAvailable:()=>true,encryptString:()=>Buffer.from('ciphertext')},'win32');
  const saving=access.update(token,async()=>new Response(null,{headers:quotaHeaders}));
  access.clear();
  assert.equal((await saving).ok,false);
  assert.equal(access.status().configured,false);
});

test('secrets are verified before storage, encrypted locally, excluded from metadata and removable',async t=>{
  const folder=root(t);
  const storage={isEncryptionAvailable:()=>true,encryptString:()=>Buffer.from('ciphertext'),
    decryptString:blob=>{assert.equal(String(blob),'ciphertext');return token;}};
  const access=createAccess(folder,storage,'win32');
  const check=async (u,options)=>{
    assert.equal(u,api+'/rate_limit');
    assert.equal(options.headers.Authorization,'Bearer '+token);
    return new Response(null,{headers:quotaHeaders});
  };
  assert.equal((await access.update('invalid',check)).code,'invalid');
  const result=await access.update(token,check);
  assert.equal(result.ok,true);
  assert.ok(!JSON.stringify(result).includes(token));
  const secret=access.read();
  assert.equal(secret.token,token);
  assert.ok(access.current(secret.revision));
  const data=JSON.parse(fs.readFileSync(path.join(folder,'component-github.json')));
  assert.equal(Buffer.from(data.encrypted,'base64').toString(),'ciphertext');
  assert.equal((await access.update(token+'x',async()=>new Response(null,{status:401}))).code,'invalid');
  assert.deepEqual(access.read(),secret);
  const c=client(t,async()=>Response.json(fixture),access);
  seed(c,{accessRevision:secret.revision,quota:result.quota,accessProblem:'invalid',nextCheckAt:Date.now()+9999});
  assert.equal(c.status().accessRevision,undefined);
  await c.configureAccess(null);
  assert.equal(c.status().accessProblem,undefined);
  assert.equal(c.status().quota,undefined);
  assert.equal(c.status().nextCheckAt,0);
  assert.equal((await c.check()).versionSource,'public');
  assert.deepEqual(fs.readdirSync(folder),[]);
});

test('no plaintext fallback or credential forwarding to raw assets, mirrors or unrelated APIs',async t=>{
  const access=createAccess(root(t),{isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'basic_text'},'linux');
  assert.equal((await access.update(token,upstream)).code,'locked');
  const request=metadataFetcher(async (u,o)=>o.headers?.Authorization,token);
  for (const target of [feed,'https://mirror.example/repos/abc','https://api.github.com.example/repos/x',api+'/user','https://github.com/x']) {
    assert.equal(await request(target),undefined);
  }
  const failing=metadataFetcher(async()=>{throw Error(token);},token);
  await assert.rejects(failing(url),e=>!e.message.includes(token));
});
