import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtimeReadings, runtimeOverlayEvidence, runtimeSnapshot, runtimeModuleIndex, savedFrameMode, newestRuntime, differentProcess } from '../ui/src/features/runtimeReadings.ts';

const now = Date.parse('2026-01-01T10:00:00Z');
const dir = 'D:\\QA\\Game', target = dir + '\\Game.exe';
function probe() {
  return {
    ok:true, checkedAt:now, processState:'running',
    process:{pid:7348,exe:'d:/qa/game/game.exe',startedAt:new Date(now-40_000).toISOString()},
    nr:{state:'loaded',label:'Only loaded'},
    mfg:{state:'active',label:'Output',at:now-100,fpsAt:now-200,
      requestedMultiplier:3, appliedMultiplier:2, sourceFps:60, reportedOutputFps:119.8},
    modules:[{name:'nvngx_dlssg.dll',path:dir+'\\nvngx_dlssg.dll'}, {name:'dxgi.dll',path:''}],
  };
}

test('frame output, an accepted request and an on-disk preference stay distinct', () => {
  const runtime = probe();
  const status = {exePath:target,mfg:{currentConfig:{mode:'x4'}}};
  const inventory = {ok:true,exePath:target,rows:[
    {present:true,rel:'nvngx_dlssg.dll',version:'1.2'},
    {present:true,rel:'Plugins\\nvngx_dlssg.dll',version:'3.4'}]};
  const {files} = runtimeModuleIndex(runtime.modules,dir,inventory,target);
  const snapshot = runtimeSnapshot({runtime,status,target,now,modules:files});
  assert.equal(snapshot.savedMode,'x4');
  assert.equal(snapshot.requested,3);
  assert.equal(snapshot.applied,2);
  assert.equal(snapshot.fps.ratio.toFixed(2),'2.00');
  assert.equal(snapshot.nr,undefined);
  assert.equal(snapshot.pid,7348);
  assert.equal(snapshot.modules.length,1);
  assert.equal(snapshot.modules[0].version,'1.2');
  runtime.mfg.sourceFps = 25;
  runtime.modules[0].path = 'other.dll';
  inventory.rows[0].version = '999';
  assert.equal(snapshot.fps.source,60);
  assert.equal(snapshot.modules[0].path,dir+'\\nvngx_dlssg.dll');
  assert.equal(snapshot.modules[0].version,'1.2');
  const index = runtimeModuleIndex(runtime.modules,dir);
  assert.equal(index.paths.size,0);
  assert.ok(index.unverifiedNames.has('dxgi.dll'));
});

test('process identity and all three timestamps gate output independently', () => {
  for (const update of [{processState:'stopped'}, {process:{exe:dir+'\\Other.exe'}},
    {ok:false}, {process:null}, {process:{exe:''}}, {checkedAt:now-30_001}, {checkedAt:now+2_001}]) {
    const runtime = {...probe(),...update};
    const state = runtimeReadings(runtime,target,now);
    assert.equal(state.matched,false);
    assert.equal(state.fps,null);
    assert.equal(state.mfg.mode,undefined);
    assert.equal(runtimeSnapshot({runtime,target,now,modules:[]}),null);
  }
  for (const at of [undefined,NaN,Infinity,now-30_001,now+2001]) {
    const runtime = probe();
    runtime.mfg.fpsAt = at;
    const state = runtimeReadings(runtime,target,now);
    assert.equal(state.mfg.output,true);
    assert.equal(state.fps,null);
    runtime.mfg.at = at;
    runtime.mfg.fpsAt = now;
    assert.equal(runtimeReadings(runtime,target,now).fps,null);
    assert.equal(runtimeReadings(runtime,target,now).mfg.mode,undefined);
  }
  const runtime = probe();
  assert.equal(runtimeReadings(runtime,undefined,now).matched,false);
  assert.equal(runtimeReadings(runtime,target,now).matched,true);
  runtime.process.startedAt = new Date(now-1000).toISOString();
  runtime.mfg.fpsAt = now-8000;
  assert.equal(runtimeReadings(runtime,target,now).fps,null);
  runtime.mfg.at = now-9000;
  assert.equal(runtimeReadings(runtime,target,now).mfg.output,false);
});

test('process birth, applied configuration and FPS boundaries agree in the panel and the frozen snapshot', () => {
  const started=now-5000, runtime=probe();
  runtime.process.startedAt=new Date(started).toISOString();
  for(const delta of [-2001,-2000,-1000,-1,0,1]){
    runtime.mfg.at=runtime.mfg.fpsAt=runtime.nr.at=started+delta;
    runtime.nr.state='active';
    runtime.standalone={at:runtime.nr.at};
    const live=runtimeReadings(runtime,target,now);
    const copy=runtimeSnapshot({runtime,target,now,modules:[]});
    assert.equal(live.restart,false);
    assert.equal(live.nr.output,delta>=0);
    assert.equal(!!live.standalone,delta>=0);
    assert.equal(live.mfg.output,delta>=0);
    assert.equal(!!copy.fps,delta>=0);
    assert.equal(!!copy.applied,delta>=0);
    if(delta<0) assert.match(live.mfg.pending,/早于本次启动/);
  }
  runtime.mfg.at=now;
  runtime.mfg.fpsAt=started-1;
  assert.equal(runtimeReadings(runtime,target,now).mfg.output,true);
  assert.match(runtimeReadings(runtime,target,now).fpsPending,/早于本次启动/);
  runtime.mfg.fpsAt=runtime.mfg.at=now-1000;
  const inventory={ok:true,exePath:target,lastApplied:{at:new Date(now-500).toISOString(),restartRequired:false}};
  const context={inventory};
  assert.match(runtimeReadings(runtime,target,now,context).mfg.pending,/早于本次配置/);
  assert.equal(runtimeSnapshot({runtime,target,now,modules:[],...context}).fps,null);
  runtime.mfg.at=runtime.mfg.fpsAt=now-500;
  assert.ok(runtimeReadings(runtime,target,now,context).fps);
  inventory.lastApplied.restartRequired=true;
  assert.equal(runtimeReadings(runtime,target,now,context).restart,true);
  assert.equal(runtimeSnapshot({runtime,target,now,modules:[],...context}).fps,null);
  runtime.lastApplied={...inventory.lastApplied,exePath:target};
  assert.equal(runtimeReadings(runtime,target,now).restart,true);
  runtime.lastApplied.exePath=inventory.exePath=dir+'\\Other.exe';
  assert.ok(runtimeReadings(runtime,target,now,context).fps);
  assert.equal(runtimeReadings(runtime,target,now,{appliedAt:now-1}).restart,true);
  delete runtime.process.startedAt;
  assert.ok(!runtimeReadings(runtime,target,now).mfg.output);
  assert.equal(runtimeReadings(runtime,target,now).restart,false);
});

test('cached process probes accept later receipts without relabeling measurements or mixing EXEs', () => {
  const first=probe(), next=probe();
  next.lastApplied={at:new Date(now-50).toISOString(),restartRequired:true,exePath:target};
  const updated=newestRuntime(first,next);
  assert.equal(updated.mfg,first.mfg);
  assert.equal(runtimeReadings(updated,target,now).restart,true);
  assert.equal(runtimeReadings(updated,target,now).fps,null);
  const inventory={ok:true,exePath:target,lastApplied:{...next.lastApplied,exePath:dir+'\\Alt\\Game.exe'}};
  assert.ok(runtimeReadings(first,target,now,{inventory}).fps);
  const bad={...first,lastApplied:{at:''}};
  assert.equal(runtimeReadings(bad,target,now,{inventory}).fps,null);
  assert.match(runtimeReadings(bad,target,now,{inventory}).mfg.pending,/写入时间/);
  const undated={...first,process:{...first.process,startedAt:undefined}};
  assert.equal(newestRuntime(undated,first),first);
});

test('late responses never replace a newer PID, and PID reuse marks a cross-process comparison', () => {
  const first=probe(), next=probe();
  next.process.pid++;
  next.checkedAt++;
  assert.equal(newestRuntime(first,next),next);
  assert.equal(newestRuntime(next,first),next);
  assert.equal(newestRuntime(next,{...first,checkedAt:NaN}),next);
  assert.equal(newestRuntime(next,{...first,ok:false}),next);
  const snapshot=runtime=>runtimeSnapshot({runtime,target,now,modules:[]});
  const frozen=snapshot(first);
  assert.equal(differentProcess(frozen,snapshot(next)),true);
  next.process.pid=first.process.pid;
  assert.equal(differentProcess(frozen,snapshot(next)),false);
  next.process.startedAt=new Date(now-10_000).toISOString();
  assert.equal(differentProcess(frozen,snapshot(next)),true);
  assert.equal(newestRuntime(next,{...first,checkedAt:next.checkedAt}),next);
  assert.equal(frozen.pid,7348);
});

test('an error, a loaded DLL or a zero denominator is not a measured multiplier', () => {
  const runtime = probe();
  for (const state of ['error','loaded','waiting','off','idle','restart']) {
    runtime.mfg.state = state;
    assert.equal(runtimeReadings(runtime,target,now).fps,null);
  }
  runtime.mfg.state = 'active';
  runtime.mfg.sourceFps = 0;
  assert.equal(runtimeReadings(runtime,target,now).fps.ratio,null);
  for (const value of [-1,Infinity,NaN,null]) {
    runtime.mfg.sourceFps = value;
    assert.equal(runtimeReadings(runtime,target,now).fps,null);
  }
});

test('plug-in reports keep automatic controls, 1x samples and driver preferences distinct', () => {
  const runtime = probe();
  runtime.mfg.requestedMode = 'follow';
  runtime.mfg.appliedMultiplier = 1;
  const live = runtimeReadings(runtime,target,now);
  assert.equal(live.requested,'follow');
  assert.equal(live.applied,'x1');
  const status = {graphicsRoute:{driverDefault:true}, mfg:{currentConfig:{mode:'follow'}}};
  assert.equal(savedFrameMode(status),1);
  status.mfg.currentConfig.mode='off';
  assert.equal(savedFrameMode(status),'off');
  runtime.mfg.appliedMode='dynamic';
  assert.equal(runtimeReadings(runtime,target,now).applied,'dynamic');
  runtime.mfg.appliedMode='fixed';
  for(const appliedMultiplier of [0,-1,NaN,Infinity]) {
    runtime.mfg.appliedMultiplier=appliedMultiplier;
    assert.equal(runtimeReadings(runtime,target,now).applied,undefined);
  }
});

test('module indexing deduplicates paths and excludes failed inventory reads', () => {
  const module = probe().modules[0];
  const modules = [module,{...module,path:module.path.toUpperCase()}, {name:'dxgi.dll',path:dir+'\\dxgi.dll'}];
  const row = {present:true,rel:module.name,version:'3.1'};
  const result=runtimeModuleIndex(modules,dir,{ok:false,exePath:target,rows:[row]},target);
  assert.equal(result.files.length,2);
  assert.equal(result.paths.size,2);
  assert.ok(!result.files.some(file=>file.version));
});

test('a different target never contributes disk data or a same-name version to a snapshot', () => {
  const other = dir+'\\Other.exe';
  const runtime=probe();
  const inventory={ok:true,exePath:other,rows:[{present:true,rel:'nvngx_dlssg.dll',version:'999'}]};
  const {files} = runtimeModuleIndex(runtime.modules,dir,inventory,target);
  const snap = runtimeSnapshot({target,now,runtime,modules:files,
    status:{exePath:other,mfg:{currentConfig:{mode:'x4'}}}});
  assert.equal(snap.savedMode,undefined);
  assert.equal(snap.modules[0].version,undefined);
});

test('runtimeOverlayEvidence ties structured overlay evidence to matched processes and separates unreadable vs loaded vs background', () => {
  const runtime = probe();
  runtime.overlays = {
    status: 'ok',
    loaded: ['RTSSHooks64.dll', 'RTSSHooks64.dll', 'DiscordHook64.dll'],
    background: ['Discord.exe', 'RTSS.exe'],
    checkedAt: now - 1000,
  };
  const live = runtimeReadings(runtime, target, now);
  assert.ok(live.overlays);
  assert.equal(live.overlays.status, 'ok');
  assert.equal(live.overlays.stale, false);
  assert.deepEqual(live.overlays.loaded, ['RTSSHooks64.dll', 'DiscordHook64.dll']);
  assert.deepEqual(live.overlays.background, ['Discord.exe', 'RTSS.exe']);

  // Unreadable status stays explicit (never collapsed to ok/empty).
  const unreadable = { ...probe(), overlays: { status: 'unreadable', loaded: [], background: [], checkedAt: now } };
  assert.equal(runtimeOverlayEvidence(unreadable, target, now)?.status, 'unreadable');

  // Unmatched executable, stopped process, or expired probe never leaks stale overlay evidence.
  assert.equal(runtimeOverlayEvidence(runtime, dir + '\\Other.exe', now), null);
  assert.equal(runtimeOverlayEvidence({ ...runtime, processState: 'stopped' }, target, now), null);
  assert.equal(runtimeOverlayEvidence({ ...runtime, checkedAt: now - 35_000 }, target, now), null);

  // Stale overlay timestamp is flagged separately while keeping matched process identity.
  const staleOverlay = { ...runtime, overlays: { ...runtime.overlays, checkedAt: now - 40_000 } };
  assert.equal(runtimeOverlayEvidence(staleOverlay, target, now)?.stale, true);
});
