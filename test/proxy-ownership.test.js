'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const {writePe} = require('./fixtures/pe');
const {ComponentReview} = require('../src/core/component-review');
const proxies = require('../src/core/reserved-proxies');
const preview = require('../src/core/preview-fs');
const apply = require('../src/core/apply');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-proxies-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const game = path.join(root,'Game');
  const local = name => path.join(game,name);
  writePe(local('Game.exe'), {text:'D3D12CreateDevice'});
  const review = new ComponentReview(path.join(root,'profile'));
  return {game,local,review};
}

function proxy(file,name) {
  writePe(file,{version:'1.0.0.0'});
  const bytes=fs.readFileSync(file);
  bytes.writeUInt32LE(256,0x264);
  bytes.write('ProductName\0'+name+'\0',0x340,'utf16le');
  fs.writeFileSync(file,bytes);
}

test('a DLL product hint neither grants ownership nor exposes arbitrary product strings',async t=>{
  const {game,local,review}=fixture(t);
  proxy(local('VERSION.DLL'),'Ultimate ASI Loader');
  proxy(local('winmm.dll'),'Private C:\\Users\\somebody');
  assert.equal(proxies.product(local('VERSION.DLL')),'Ultimate ASI Loader');
  assert.equal(proxies.product(local('winmm.dll')),null);
  assert.doesNotMatch(proxies.occupied(local('winmm.dll')),/Private|Users/);
  const version=(await review.inventory(game)).rows.find(r=>r.name==='VERSION.DLL');
  assert.match(version.source,/Ultimate ASI Loader/);
  assert.equal(version.proxyRoute,undefined);
  assert.equal(version.externalOwner,undefined);
  const work=async()=>{await preview.fs.promises.writeFile(local('setting.ini'),'user');return {ok:true};};
  const {preview:plan}=await review.run(game,{kind:'enhanced'},work);
  assert.deepEqual(plan.conflicts,[]);
  assert.equal(plan.rows.filter(r=>r.action==='keep'&&/version|winmm/i.test(r.rel)).length,2);
});

for(const name of ['version.dll','winmm.dll'])test('unowned '+name+' cannot be replaced by a reviewed deployment',async t=>{
  const {game,local,review}=fixture(t);
  const target=local(name);
  fs.writeFileSync(target,'external');
  const request={kind:'enhanced'};
  const work=async()=>{await preview.fs.promises.writeFile(target,'different');return {ok:true};};
  const {preview:plan}=await review.run(game,request,work);
  assert.ok(plan.ownershipConflicts.some(c=>c.includes(name)));
  await assert.rejects(review.run(game,request,work,plan.token),{code:'errExternalOwnership'});
  assert.equal(fs.readFileSync(target,'utf8'),'external');
});

test('fallback selection reports a full chain and never silently reuses a foreign hook',t=>{
  const {game,local}=fixture(t);
  for(const name of ['dxgi.dll','dinput8.dll','d3d12.dll']) fs.writeFileSync(local(name),'foreign');
  assert.equal(apply.selectSafeReShadeHook(game,'dxgi','DirectX 12').hook,'d3d11.dll');
  fs.writeFileSync(local('d3d11.dll'),'foreign');
  assert.equal(apply.selectSafeReShadeHook(game,'dxgi','DirectX 12').unavailable,true);
  assert.equal(proxies.unavailable(local('winmm.dll')),null);
  writePe(local('Cyberpunk2077.exe'));
  assert.match(proxies.unavailable(local('winmm.dll')),/RED4ext/);
});
