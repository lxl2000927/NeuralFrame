import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {ComponentLibrary,hash} from '../src/core/component-library.js';
import {ComponentUpdates} from '../src/core/component-updates.js';
import {RANKFTW_NR_SFV2 as pinned} from '../src/core/component-definitions.js';

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'library-views-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const library=new ComponentLibrary(root);
  fs.mkdirSync(library.root,{recursive:true});
  library.initialized=true;
  return {root,library,updater:new ComponentUpdates(library)};
}

test('concurrent component views deduplicate per mode and keep engine metadata and cleanup separate',async t=>{
  const {root,library,updater}=fixture(t);
  const main=createRequire(import.meta.url).resolve('../main.js');
  const realRequire=createRequire(main), handlers=new Map();
  const electron={app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>root},
    ipcMain:{handle:(name,handler)=>handlers.set(name,handler)}};
  const context=vm.createContext({require:name=>name==='electron'?electron:realRequire(name),__dirname:path.dirname(main),
    process,Buffer,console,library,updater});
  vm.runInContext(fs.readFileSync(main,'utf8'),context,{filename:main});
  vm.runInContext('unifiedComponents=library;componentUpdates=updater;runtimeCache={list:()=>[{id:"runtime"}]}',context);
  const list=t.mock.method(library,'list'), cache=t.mock.method(library,'cacheInfo'), catalog=t.mock.method(library,'catalog');
  const candidates=['encore','dlss-sr','encore','mfg-universal','encore'].map((component,i)=>({
    component,id:String(i),provider:'fixture',name:'engine.zip',tag:'v'+i,stale:i===0}));
  fs.writeFileSync(updater.cache,JSON.stringify({sourcesVersion:9,candidates,errors:[],checkedAt:null}));
  const read=(view,dir)=>handlers.get('library-components')({},dir,view);
  const [a,b,c,d,e]=await Promise.all([read('engines'),read('catalog'),read(),read('engines'),read('catalog')]);
  assert.equal(list.mock.callCount(),3);
  assert.equal(catalog.mock.callCount(),3);
  assert.equal(cache.mock.callCount(),1);
  assert.equal(a,d);
  assert.equal(b,e);
  assert.equal(a.cache,undefined);
  assert.equal(b.cache,undefined);
  assert.ok(c.cache);
  assert.equal(a.runtimePacks[0].id,'runtime');
  assert.deepEqual(a.updates.candidates,c.updates.candidates.filter(row=>['2','3'].includes(row.id)));
  assert.deepEqual(b.updates,c.updates);
  assert.equal((await read('engines',root)).ok,false);
  assert.equal((await read('unknown')).ok,false);
  assert.equal(list.mock.callCount(),3);
  await read();
  assert.equal(cache.mock.callCount(),2);
});

test('async selection observes pending preset commits, rejects mismatched profiles and never requires a game EXE',async t=>{
  const {root,library}=fixture(t);
  const game=path.join(root,'game');
  fs.mkdirSync(game);
  const file=library.profileFile(game);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const id='12345678-1234-1234-1234-123456789abc';
  const profile={...library.profile(game),selected:{plugin:'old'},pendingPreset:{id,selected:{plugin:'new'}}};
  fs.writeFileSync(file,JSON.stringify(profile));
  const backup=path.join(game,'_DLSS5_Backup'),transaction=path.join(backup,'.transactions',id);
  fs.mkdirSync(transaction,{recursive:true});
  fs.writeFileSync(path.join(transaction,'preset-committed.json'),JSON.stringify(id));
  fs.writeFileSync(path.join(backup,'pending-switch.json'),JSON.stringify({folder:'_DLSS5_Backup/.transactions/'+id}));
  assert.equal((await library.profileForView(game)).selected.plugin,'old');
  fs.unlinkSync(path.join(backup,'pending-switch.json'));
  assert.equal((await library.profileForView(game)).selected.plugin,'new');
  assert.deepEqual(await library.profileForView(game),library.profile(game));
  fs.writeFileSync(file,JSON.stringify({...profile,dir:root}));
  await assert.rejects(library.profileForView(game),{code:'errComponentLibrary'});
  await assert.rejects(library.profileForView(path.join(root,'unknown')),{code:'errComponentLibrary'});
});

test('catalog presence is rechecked per read, rejects traversal and redirected parents',async t=>{
  const {library}=fixture(t);
  const pkg={id:hash('pkg'),component:'dlss-sr',files:[{rel:'sub/test.dll',sha256:hash('test'),size:4}]};
  const dir=library.directory(pkg);
  const folder=path.join(dir,'sub'),dll=path.join(folder,'test.dll');
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(dll,'test');
  fs.writeFileSync(path.join(library.root,'catalog.json'),JSON.stringify({schema:1,packages:[
    pkg,{...pkg,id:'../packages/'+pkg.id},{...pkg,files:[{rel:'sub/../sub/test.dll'}]}]}));
  const present=async()=> (await library.list(undefined,{includeCache:false})).packages.map(p=>p.present);
  assert.deepEqual(await present(),[true,false,false]);
  fs.truncateSync(dll,2);
  assert.deepEqual(await present(),[false,false,false]);
  fs.writeFileSync(dll,'test');
  fs.renameSync(folder,folder+'-original');
  assert.deepEqual(await present(),[false,false,false]);
  fs.symlinkSync(folder+'-original',folder,'junction');
  assert.deepEqual(await present(),[false,false,false]);
});

test('large catalog matches the linear resolver for pinned models, verified packages, archives and direct DLLs',t=>{
  const {updater}=fixture(t);
  const component='mfg-renodx', name='renodx-mfgunlock.addon64';
  const pkg=(id,rel,sha256,extra={})=>({id,component,files:[{rel,sha256,size:12}],...extra});
  const packages=[
    pkg('retained','old.zip',hash('zip'),{archiveSha256:hash('zip')}),
    pkg('adapted',name,hash('dll'),{releaseArchives:[{sha256:hash('zip')}]}),
    pkg('other',name.toUpperCase(),hash('new')),
    pkg('model','nvngx_dlssnr.dll',pinned.modelSha256,{component:'dlss-nr'}),
    pkg('other-component',name,hash('miss'),{component:'dlss-sr'}),
    pkg('retained-only','only.zip',hash('only'),{archiveSha256:hash('only')}),
  ];
  const candidates=[{name,component,sha256:hash('new')},{name:'old.zip',component,sha256:hash('zip')},
    {name,component,sha256:hash('miss')},{name,component,sha256:null},{name:'only.zip',component,sha256:hash('only')},pinned];
  const expected=updater.withLocalModels({candidates},packages).candidates;
  assert.deepEqual(expected.map(c=>c.cachedPackageId),['other','adapted',undefined,undefined,'retained-only','model']);
  const large=packages.concat(Array.from({length:256},(_,i)=>pkg(i,name,hash(i+''))));
  const repeated=Array.from({length:16},()=>candidates).flat();
  const result=updater.withLocalModels({candidates:repeated},large).candidates;
  assert.deepEqual(result,Array.from({length:16},()=>expected).flat());
  large.splice(1,1);
  assert.equal(updater.withLocalModels({candidates:repeated},large).candidates[1].cachedPackageId,'retained');
});
