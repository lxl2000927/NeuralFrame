'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const {createGamePreflight,reviewContext,statusContext} = require('../src/core/game-preflight');
const {ManagedGameUpdates} = require('../src/core/managed-updates');
const {evaluateRequirements} = require('../src/core/route-requirements');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'nf-game-check-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const exe = path.join('bin','client.exe');
  fs.mkdirSync(path.join(dir,'bin'));
  const entry={scope:'game',action:'replace',rel:path.join('bin','adapter.dll')};
  const manifest={route:'encore',game:{exe,bitness:64},mfg:{backend:'encore',mode:'x3'}};
  const plan={dir,request:{kind:'enhanced',config:{mfgMode:'x3'}},inventory:{},rows:[entry],
    state:{plannedManifest:manifest},result:{status:{hardware:{gpu:{name:'RTX 4070',driver:'572.12',vramTotalMB:8192}}}}};
  return {dir,plan,manifest,exe:path.join(dir,exe)};
}

test('only resolved DLSS-G activations use the build gate, ignoring caller flags, other providers and off switches',async t=>{
  const {plan,manifest,exe}=fixture(t);
  const probe=async()=>({build:19040,hags:{preference:'enabled',effective:'unknown'}});
  const check=createGamePreflight({platform:'win32',probe});
  assert.equal(reviewContext(plan).exeDir,path.dirname(exe));
  plan.request.config.requiresDlssG=false;
  for (const backend of ['encore','wuwa-proxy','mfg-unlocker-asi','renodx-mfgunlock']) {
    manifest.mfg.backend=backend;
    assert.ok((await check.review(plan)).some(c=>c.id==='dlssg-windows-build' && c.level==='block'));
  }
  plan.request.config.requiresDlssG=true;
  for(const backend of ['xemfg','xemfg-optiscaler','optifg','anr','sm86','unknown']){
    manifest.mfg.backend=backend;
    assert.equal((await check.review(plan)).some(c=>c.level==='block'),false);
  }
  manifest.mfg.backend='encore';
  for(const config of [{mfgMode:'off'},{neuralMode:'legacy'},{performanceMonitor:{}},{route:'hud'}]){
    plan.request.config=config;
    assert.equal((await check.review(plan)).some(c=>c.level==='block'),false);
  }
  for(const kind of ['component-update','managed-batch-update','restore','component-rollback']){
    plan.request={kind,config:{mfgMode:'x3'}};
    assert.deepEqual(await check.review(plan),[]);
  }
});

test('environment requests are lazy, bound to the active executable and never accept arbitrary IPC paths',async t=>{
  const {dir,exe}=fixture(t);
  let reads=0,displays=0;
  const check=createGamePreflight({platform:'win32',probe:async()=>{reads++;return {build:22631,hags:{preference:'disabled',effective:'unknown'}};},
    display:async()=>{displays++;return {resolution:'2560x1440'};}});
  const status={ok:true,exePath:exe,bitness:64,installedRoute:'encore',diagnostics:{},hardware:{gpu:{vramTotalMB:8192}},
    mfg:{currentConfig:{installed:true,backend:'encore',mode:'x2'}}};
  const id=check.attach(dir,status).diagnostics.preflightId;
  assert.ok(id && !id.includes(dir));
  assert.equal(status.diagnostics.preflightId,undefined);
  assert.deepEqual(await check.inspect(exe),[]);
  assert.equal(reads,0);
  const checks=await check.inspect(id);
  assert.equal(reads,1);
  assert.equal(displays,1);
  assert.ok(checks.some(c=>c.id==='vram-high-res-low-vram'));
  assert.ok(checks.some(c=>c.id==='dlssg-hags-preference-disabled'));
  assert.ok(!checks.some(c=>c.level==='block'));
  assert.equal(statusContext(dir,{...status,installedRoute:'feeder'}).requiresFeeder,true);
  const external={installed:true,backend:'wuwa-proxy',mode:'x3',settings:{xemfgStandalone:1}};
  assert.equal(statusContext(dir,{...status,mfg:{currentConfig:external}}).requiresDlssG,false);
  assert.equal(statusContext(dir,{...status,mfg:{currentConfig:{...external,settings:{}}}}).requiresDlssG,true);
  for(let i=0;i<64;i++) check.attach(dir,status);
  assert.deepEqual(await check.inspect(id),[]);
  assert.equal(reads,1);
});

test('the graphics editor can only query this scan and uses confirmed blockers without any system probe',async t=>{
  const {dir,exe}=fixture(t);
  let probes=0, reads=0;
  let snapshot={build:19040,hags:{preference:'disabled',effective:'disabled'},hybridGraphics:true};
  const slow=()=>{probes++;};
  const check=createGamePreflight({platform:'win32',cached:()=>{reads++;return snapshot;},probe:slow,display:slow});
  const routes=['encore','xemfg','anr'];
  const id=check.bindTargets(dir,[{path:exe,bitness:64,routes}]);
  const requested={index:0,route:'encore',mfgMode:'x3'};
  assert.ok(id && !id.includes(dir));
  for (const override of [{index:'0'},{index:-1},{index:1},{index:0.1},{route:'native'},
    {mfgMode:'off'},{mfgMode:'bogus'},{route:'anr'},{route:'xemfg'}]) {
    assert.deepEqual(await check.inspect(id,{...requested,...override}),[]);
  }
  assert.deepEqual(await check.inspect(exe,requested),[]);
  assert.deepEqual(await check.inspect(id),[]);
  assert.equal(reads,0);
  const blocks=await check.inspect(id,{...requested,exePath:path.join(dir,'..','no.exe')});
  assert.deepEqual(blocks.map(c=>c.id),['dlssg-windows-build','dlssg-hags-disabled']);
  assert.ok(blocks.every(c=>c.level==='block'));
  snapshot={build:22631,hags:{preference:'disabled',effective:'unknown'}};
  assert.deepEqual(await check.inspect(id,requested),[]);
  assert.equal(probes,0);
  assert.equal(createGamePreflight({platform:'linux'}).bindTargets(dir,[{path:exe}]),undefined);
});

test('32-bit Feeder checks its helper and OptiScaler keeps its local runtime requirement',t=>{
  const {plan,manifest,exe}=fixture(t);
  plan.request={kind:'install'};
  manifest.route='feeder';
  manifest.game.bitness=32;
  manifest.mfg={mode:'off'};
  const calls=[];
  const inspectVCRuntime=(bits,dir,root,extra)=>{calls.push([bits,dir,extra]);return{missing:[],unreadable:[],wrongBitness:[]};};
  evaluateRequirements(reviewContext(plan),null,{inspectVCRuntime});
  assert.deepEqual(calls,[[32,path.dirname(exe),[]],[64,path.join(path.dirname(exe),'host64'),[]]]);
  manifest.route='optiscaler';
  manifest.game.bitness=64;
  evaluateRequirements(reviewContext(plan),null,{inspectVCRuntime});
  assert.deepEqual(calls.at(-1),[64,path.dirname(exe),['msvcp140_atomic_wait.dll']]);
  plan.state.settingsOnly=true;
  assert.equal(reviewContext(plan)?.requiresOptiScaler??false,false);
});

test('unrelated reviews never launch the slow system query, even on a cold cache',async t=>{
  const {plan,manifest}=fixture(t);
  let queries=0;
  const env=createGamePreflight({platform:'win32',cached:()=>null,probe:async()=>{queries++;return {build:19040};}});
  for(const config of [{neuralMode:'legacy'},{mfgMode:'off'},{performanceMonitor:{}},{route:'hud'}]) {
    plan.request.config=config;
    assert.deepEqual(await env.review(plan),[]);
  }
  plan.request={kind:'managed-batch-update'};
  assert.deepEqual(await env.review(plan),[]);
  assert.equal(queries,0);
  manifest.mfg.backend='wuwa-proxy';
  plan.request={kind:'enhanced',config:{mfgMode:'x3'}};
  const checks=await env.review(plan);
  assert.equal(checks[0].level,'block');
  assert.equal(queries,1);
});

test('driver advice belongs to the selected GPU and the display budget uses both axes',()=>{
  const ctx={requiresOptiScaler:true,driverVersion:'572.16',vramTotalMB:8192};
  const env={adapters:[{kind:'discrete',name:'RTX 4070'},{kind:'discrete',name:'RTX 5080'}]};
  const check=overrides=>evaluateRequirements({...ctx,...overrides},env,{inspectVCRuntime:()=>({missing:[],wrongBitness:[],unreadable:[]})}).map(c=>c.id);
  assert.deepEqual(check({gpuName:'RTX 4070',resolution:'1080x1920'}),[]);
  assert.deepEqual(check({resolution:'2560x1080'}),[]);
  assert.deepEqual(check({gpuName:'RTX 5080',resolution:'1440×2560'}),['driver-optiscaler-blackwell','vram-high-res-low-vram']);
});

test('batch counts only verified results and preserves each failed game’s outcome and safe relative paths',async t=>{
  const {dir}=fixture(t);
  const rows=['one','two','three'].map(name=>{
    const folder=path.join(dir,name);fs.mkdirSync(folder);
    return {dir:folder, name, status:'ready', request:{kind:'managed-batch-update'},selection:{},previousSelection:{},files:2};
  });
  for(const outcome of ['recoveryPending','rolledBack','changedAfterCommit','notStarted']){
    const ok=[];
    const issue={rel:'bin\\dxgi.dll',kind:outcome==='notStarted'?'notWritable':'changed',
      phase:outcome==='changedAfterCommit'?'afterCommit':outcome==='notStarted'?'preflight':'beforeCommit'};
    const reviews={confirmReviewed:async folder=>{
      if(folder!==rows[1].dir) return {ok:true,changed:2};
      const error={ok:false,message:'test failure',outcome,issues:[{...issue,unsafe:'secret'},{...issue,rel:'..\\secret'}]};
      if(outcome==='recoveryPending'||outcome==='rolledBack') throw Object.assign(Error('test'),error);
      return error;
    }};
    const batch=new ManagedGameUpdates({getLibrary:()=>({}),getReviews:()=>reviews,onApplied:folder=>ok.push(folder)});
    batch.pending={token:'accepted',expires:Date.now()+10000,rows};
    const response=await batch.apply('accepted',rows.map(row=>row.dir));
    assert.equal(response.ok,false);
    assert.equal(response.updatedCount,2);
    assert.deepEqual(ok,[rows[0].dir,rows[2].dir]);
    assert.deepEqual(response.games.map(item=>item.updated),[true,false,true]);
    assert.deepEqual(response.games[1].issues,[issue]);
    assert.equal(response.games[1].outcome,outcome);
    assert.equal((await batch.apply('accepted',[rows[1].dir])).ok,false);
  }
});
