'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createBackgroundCheck,loadedOverlays} = require('../src/core/overlay-evidence');
const {RuntimeStatus} = require('../src/core/runtime-status');

test('only exact names loaded in an identifiable session are evidence',()=>{
  const proc={pid:71,processBirth:'1234',modules:[
    {path:'C:\\Private\\RTSSHooks64.DLL'}, {name:'rtsshooks.dll'},
    {name:'DiscordHook64.dll'}, {name:'rtsshooks64.dll.old'}, {name:'GamePP.exe'},
    {name:'MSIAfterburner.exe'}, {name:'unknown.dll'}, {name:'pretend-specialk64.dll'}
  ]};
  const result=loadedOverlays(proc,123);
  assert.deepEqual(result,{status:'ok',checkedAt:123,loaded:['RTSS','Discord'],background:[]});
  assert.equal(loadedOverlays({...proc,processBirth:undefined},123).status,'unknown');
  assert.equal(loadedOverlays({...proc,modules:[]},123).status,'unreadable');
  assert.deepEqual(loadedOverlays({...proc,moduleError:'denied'},123).loaded,[]);
});

test('a manual process check only returns known tool labels, merges concurrent reads, expires and never inspects modules',async()=>{
  let now=1000,calls=0;
  const check=createBackgroundCheck({platform:'win32',clock:()=>now,read:async()=>{
    calls++;
    return ['Rtss','rtss.exe',' DiscordPTB ', 'msiafterburner','nvidia overlay','private-client','discord-fake'];
  }});
  assert.equal(calls,0);
  const [first,second]=await Promise.all([check(),check()]);
  assert.equal(calls,1);
  assert.deepEqual(first,second);
  assert.deepEqual(first,{status:'ok',checkedAt:now,loaded:[],background:['RTSS','Discord','MSI Afterburner','NVIDIA Overlay']});
  now+=4999;
  assert.equal((await check()).checkedAt,1000);
  now++;
  assert.equal((await check()).checkedAt,now);
  assert.equal(calls,2);
  assert.equal((await createBackgroundCheck({platform:'linux',read:()=>assert.fail()})()).status,'unknown');
  assert.equal((await createBackgroundCheck({platform:'win32',read:async()=>{throw Error('private');}})()).status,'unreadable');
});

test('game probes reuse one snapshot, never borrow from another path or a recycled PID, and discard ambiguous samples',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nf-overlays-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const exe=path.join(root,'game.exe'),module=name=>({name,path:path.join(root,name)});
  let now=Date.now(),calls=0;
  const current={pid:87,exe,startedAt:new Date(now-3000).toISOString(),processBirth:'101',
    modules:[module('game.exe'),module('SpecialK64.dll')]};
  const unrelated={...current,exe:path.join(root,'mod','game.exe'),pid:66,modules:[module('DiscordHook.dll')]};
  let processes=[current,unrelated];
  const reader=new RuntimeStatus({temp:root,clock:()=>now,scanGame:async()=>({chosen:{path:exe,bitness:64}}),
    query:async names=>{calls++;assert.deepEqual(names,[exe]);return {processes};}});
  const [first,second]=await Promise.all([reader.inspect(root),reader.inspect(root)]);
  assert.deepEqual(first.overlays.loaded,['Special K']);
  assert.deepEqual(second.overlays.loaded,['Special K']);
  assert.equal(calls,1);
  const next=async rows=>{now+=3000;processes=rows;return reader.inspect(root);};
  const recycled={...current,processBirth:'102',modules:[module('game.exe')]};
  assert.deepEqual((await next([recycled])).overlays.loaded,[]);
  assert.equal((await next([{...recycled,moduleError:'access_denied'}])).overlays.status,'unreadable');
  assert.equal((await next([recycled,{...current,pid:32}])).overlays,undefined);
  assert.equal((await next([])).overlays,undefined);
  assert.equal(calls,5);
});
