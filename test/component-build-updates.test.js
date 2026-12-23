'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {componentCompatibility} = require('../src/core/component-compatibility');
const {ComponentUpdates,candidates} = require('../src/core/component-updates');
const {ComponentLibrary} = require('../src/core/component-library');
const {RuntimePayload,requiredPacks} = require('../src/core/runtime-payload');
const {ComponentReview} = require('../src/core/component-review');
const engines = require('../src/core/engine-packages');
const opti = require('../src/core/optiscaler');
const {sm86Pack} = require('../src/core/sm86-builds');
const {writePe} = require('./fixtures/pe');
const payload = require('./fixtures/payload');
const backends = require('../src/core/backend-manager');
const graphics = require('../src/core/optional-graphics');

const mfg = engines.byVersion('mfg-universal','1.7.3'), encore = engines.byVersion('encore','2.5.2');
const optiBuild = opti.releaseFor('0.10.0');
const variants = ['sm86-043-stock','sm86-043','sm86-delta-043'].map(id=>sm86Pack(id.includes('delta') ? 'sm86-delta' : 'sm86',id));
const archives = [
  ['mfg-universal','universal','v1.7.3','MFGUnlocker-v1.7.3.zip',mfg.archiveSha256],
  ['encore','encore','v2.5.2','RTX-Encore-v2.5.2.zip',encore.archiveSha256],
  ...variants.filter(p=>p.id!=='sm86-043').map(p=>[p.component,p.component,p.component==='sm86' ? '0.4.3' : 'payloads',path.basename(p.url),p.sha256]),
  ['optiscaler','optiscaler-presr','payloads',path.basename(optiBuild.url),optiBuild.sha256],
];
const {PROVIDERS} = require('../src/core/component-definitions');
function releaseRows(directory) {
  return archives.map(([component,provider,tag,name,sha])=>{
    const url = 'https://github.com/'+PROVIDERS[provider].repo+'/releases/download/'+tag+'/'+name;
    const known=[...variants,optiBuild].find(p=>p.sha256===sha);
    const asset = {id:7,name,browser_download_url:url,size:directory ? fs.statSync(path.join(directory,name)).size : known?.size ?? 100,digest:'sha256:'+sha};
    const [row] = candidates([{tag_name:tag,assets:[asset]}],provider);
    assert.equal(row?.component,component);
    return row;
  });
}
test('update discovery grants active release assets a route only by verified identity',()=>{
  for (const row of releaseRows()) {
    assert.ok(row.downloadable);
    const verdict = componentCompatibility(row);
    assert.equal(verdict.gameSelectable,true,row.name);
    assert.equal(verdict.ready,false,'route-owned packages cannot be copied as loose overrides');
    for (const sha256 of [null,'f'.repeat(64)]) assert.ok(!componentCompatibility({...row,sha256}).gameSelectable,row.name);
  }
  for (const [component,version] of [['mfg-universal',mfg],['encore',encore]]) {
    assert.ok(!componentCompatibility({component,archiveSha256:version.archiveSha256,files:[{rel:component==='encore'?'rtx-encore.dll':'MFGUnlocker.dll',sha256:'a'.repeat(64)}]}).gameSelectable);
  }
  assert.equal(engines.recommended('mfg-universal').version,'1.7.2');
  assert.equal(engines.recommended('encore').version,'2.5.1');
  assert.equal(new Set(variants.map(p=>p.files.find(f=>f.path.endsWith('/version.dll')).sha256)).size,3);
  assert.throws(()=>requiredPacks({route:'sm86',config:{graphics:{buildId:'sm86-delta-043'}}}),/路线/);
  assert.deepEqual(requiredPacks({route:'xemfg',config:{graphics:{mfgPackageId:'selected'}}}),['mfg-license','xemfg-intel']);
  assert.deepEqual(requiredPacks({route:'sm86'}),['sm86-043-bugfix2-stock']);
  assert.deepEqual(requiredPacks({route:'sm86',config:{graphics:{buildId:'sm86'}}}),['sm86']);
});

test('a future build that republishes a pinned archive must establish the claimed version separately',()=>{
  for (const row of releaseRows()) {
    const base=row.provider==='encore' ? '2.5.2' : row.provider==='universal' ? '1.7.3' : row.component==='optiscaler' ? '0.10.0' : '0.4.3';
    const next=base.split('.').slice(0,2).concat(Number(base.split('.')[2])+1).join('.');
    const rename=s=>s?.replaceAll(base,next);
    const offered={...row,name:rename(row.name),version:rename(row.version),tag:rename(row.tag),url:rename(row.url)};
    assert.equal(componentCompatibility(offered).assessment,'verify',row.name);
    assert.equal(componentCompatibility(row).gameSelectable,true);
  }
});
test('route presets retain adapted package choices without changing host-managed frame settings',()=>{
  const {createPreset,parsePreset}=require('../src/core/preset-contract');
  const roundtrip=(route,graphics)=>parsePreset(JSON.stringify(createPreset({route,name:'Local build',gameName:'Test game',settings:{graphics}}))).settings.graphics;
  const settings={buildId:'sm86-043-stock',rrMode:'Mixed',srMode:'Auto-PERF',dlssQuality:'Quality'};
  assert.deepEqual(roundtrip('sm86',settings),settings);
  assert.throws(()=>roundtrip('sm86-delta',settings),/路线/);
  assert.throws(()=>roundtrip('sm86',{srMode:'Auto-PERF'}),/srMode/);
  assert.deepEqual(roundtrip('xemfg-optiscaler',{multiplier:4,mfgPackageId:'local-173'}),{mfgPackageId:'local-173'});
  assert.deepEqual(roundtrip('xemfg',{mfgPackageId:''}),{mfgPackageId:''});
});

// Optional redistributable upstream ZIPs (over 750 MB in total) are supplied
// by the acceptance job. Normal CI still exercises discovery and route policy.
const directory = process.env.NEURALFRAME_COMPONENT_UPDATE_FIXTURES;
test('a rejected release can supply its original archive for offline preparation under the correct version',{skip:!directory},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nf-reused-release-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const good=releaseRows(directory)[0], tag='v1.7.4', name='MFGUnlocker-v1.7.4.zip';
  const bad=candidates([{id:8,tag_name:tag,assets:[{id:8,name,size:good.size,digest:'sha256:'+good.sha256,
    browser_download_url:'https://github.com/'+good.repo+'/releases/download/'+tag+'/'+name}]}],good.provider)[0];
  const archive=fs.readFileSync(path.join(directory,good.name)), library=new ComponentLibrary(root);
  const updates=new ComponentUpdates(library,{fetcher:async (url,{headers})=>{
    assert.equal(url,bad.url);
    const range=/^bytes=(\d+)-(\d+)$/.exec(headers?.Range || '');
    if (!range) return new Response(archive,{headers:{'content-length':String(archive.length)}});
    const start=Number(range[1]),end=Number(range[2]);
    return new Response(archive.subarray(start,end+1),{status:206,headers:{'content-range':`bytes ${start}-${end}/${archive.length}`,'content-length':String(end-start+1)}});
  }});
  await require('../src/core/file-journal').atomicJson(updates.cache,{sourcesVersion:8,candidates:[bad,good],errors:[]});
  assert.equal((await updates.download(bad.id,{priority:'github'})).compatibility.assessment,'unsupported');
  const offline=new ComponentUpdates(new ComponentLibrary(root),{fetcher:()=>assert.fail('the original archive is cached')});
  const listed=offline.status().candidates;
  assert.equal(listed[0].compatibility.assessment,'unsupported');
  assert.ok(listed[1].cachedPackageId);assert.equal(listed[1].compatibility.assessment,'verify');
  const result=await offline.download(good.id);
  assert.equal(result.compatibility.gameSelectable,true);
  assert.ok(result.package.files.some(file=>file.rel==='MFGUnlocker.dll' && file.sha256===mfg.sha256));
  assert.ok(offline.status().candidates[1].compatibility.gameSelectable);
});
test('real component downloads, cache reuse, explicit game previews, upgrades and restore',{skip:!directory},async t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nf-release-adapters-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:120}));
  const oldLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = path.join(root,'local');
  fs.mkdirSync(process.env.LOCALAPPDATA);
  t.after(()=>{if (oldLocal) process.env.LOCALAPPDATA=oldLocal; else delete process.env.LOCALAPPDATA;});
  const userDataDir=path.join(root,'profile'), library=new ComponentLibrary(userDataDir);
  const offersBuild=(current,installed)=>opti.availableBuilds(userDataDir,current,installed).some(r=>r.version===optiBuild.version);
  assert.equal(offersBuild(),false);
  assert.equal(offersBuild(undefined,'0.10.0'),true);
  const rows=releaseRows(directory), downloads=[];
  const oldCache=path.join(userDataDir,'components','OptiScaler-'+optiBuild.version);
  fs.mkdirSync(oldCache,{recursive:true});
  fs.copyFileSync(path.join(directory,'private-streamline.zip'),path.join(oldCache,'private-streamline.zip'));
  const fetcher=async (url,{headers})=>{
    const name = path.basename(new URL(url).pathname);
    const file=path.join(directory,name), size=fs.statSync(file).size;
    const range=/^bytes=(\d+)-(\d+)$/.exec(headers?.Range || '');
    downloads.push(name);
    if (!range) return new Response(fs.createReadStream(file),{headers:{'content-length':String(size)}});
    const start=Number(range[1]),end=Number(range[2]);
    return new Response(fs.createReadStream(file,{start,end}),{status:206,headers:{'content-range':`bytes ${start}-${end}/${size}`,'content-length':String(end-start+1)}});
  };
  const updates=new ComponentUpdates(library,{fetcher});
  await require('../src/core/file-journal').atomicJson(updates.cache,{sourcesVersion:7,candidates:rows,errors:[]});
  const ids={};
  for (const row of rows) {
    const result=await updates.download(row.id,{priority:'github'});
    assert.equal(result.ok,true,row.name);
    assert.ok(result.compatibility.gameSelectable,row.name);
    ids[row.provider]=result.package.id;
  }
  assert.ok(downloads.every(name=>rows.some(row=>row.name===name)),'reused the existing private runtime offline');
  assert.equal(offersBuild(),true);
  assert.ok(updates.status().candidates.every(row=>row.cachedPackageId && row.compatibility.gameSelectable));
  // Simulate a retained ZIP from a previous client, never a new release download.
  const legacy=sm86Pack('sm86','sm86-043'),name=path.basename(legacy.url);
  const oldPackage=await library.importPackage({component:'sm86',version:legacy.version,files:{[name]:path.join(directory,name)},
    source:legacy.repository,archiveSha256:legacy.sha256,patchArchive:true});
  assert.equal(library.compatibility(oldPackage).legacyOnly,true);
  const calls=downloads.length;
  assert.ok((await updates.download(rows.at(-1).id)).ok);
  assert.equal(downloads.length,calls);
  const runtime=new RuntimePayload(userDataDir,{bundledRoot:payload.root,legacyRoots:[payload.root],fetcher:()=>assert.fail('network access during deployment')});
  for (const pack of variants) {
    await assert.rejects(runtime.require([pack.id]),err=>err.dependencies.includes('runtime:'+pack.id) && !err.downloads.length);
    await runtime.prepare([pack.id]);
    await runtime.require([pack.id]);
  }
  await runtime.prepare(['sm86']);
  const reviews=new ComponentReview(userDataDir);
  function game(route,relative='game.exe') {
    const gameDir=path.join(root,'games',route),exePath=writePe(path.join(gameDir,relative),{text:'D3D12CreateDevice'});
    return {gameDir,exePath,userDataDir,route,api:'dxgi',apiLabel:'DirectX 12',bitness:64,gpuName:'NVIDIA GeForce RTX 4070',payloadDir:payload.root,
      antiCheatAcknowledged:true,target:{hasNativeDlssFg:true,hasXeMfgDx12Upscaler:true}};
  }
  async function confirm(options) {
    const {gameDir,route}=options;
    const before=backends.readManifest(gameDir);
    const request={kind:'enhanced',config:{route,exePath:options.exePath,graphics:options.graphics,encorePackageId:options.encorePackageId}};
    const work=async()=>({ok:true,manifest:await backends.install(options)});
    const {preview}=await reviews.run(gameDir,request,work);
    assert.deepEqual(preview.conflicts,[]);
    assert.deepEqual(backends.readManifest(gameDir),before,'preview alone must leave the installed version intact');
    assert.ok((await reviews.run(gameDir,request,work,preview.token)).ok);
    return backends.readManifest(gameDir);
  }
  for (const route of ['sm86','sm86-delta']) {
    const g=game(route,route==='sm86' ? 'game.exe' : 'Binaries/Win64/DeltaForceClient-Win64-Shipping.exe');
    for (const pack of variants.filter(p=>p.component===route)) {
      const manifest=await confirm({...g,payloadDir:runtime.payloadDir,graphics:{buildId:pack.id,dlssQuality:'Performance',rrMode:'Mixed',srMode:'Auto-PERF'}});
      const current=graphics.inspect(g.gameDir,manifest);
      assert.equal(current.filesPresent,true);
      assert.equal(current.providerVersion,pack.version);
      assert.equal(current.srMode,'Auto-PERF');assert.equal(current.rrMode,'Mixed');assert.equal(current.dlssQuality,'Performance');
      if (pack.id==='sm86-043-stock') {
        const proxy=path.join(path.dirname(g.exePath),'version.dll'),bytes=fs.readFileSync(proxy);
        const changed=Buffer.from(bytes);changed[changed.length-1]^=1;
        fs.writeFileSync(proxy,changed);
        assert.equal(graphics.inspect(g.gameDir,manifest).filesPresent,false);
        fs.writeFileSync(proxy,bytes);
      }
    }
    if (route==='sm86') {
      const options={...g,payloadDir:runtime.payloadDir,graphics:{buildId:route}};
      await assert.rejects(backends.install(options),/超分模式/);
      assert.equal(graphics.inspect(g.gameDir,backends.readManifest(g.gameDir)).buildId,'sm86-043');
      await confirm({...options,graphics:{buildId:route,srMode:'Off'}});
      for (const name of ['rr_kernels.dll','nvngx_dlssd.dll']) assert.ok(!fs.existsSync(path.join(g.gameDir,'dlssg_sm86','rr',name)));
    }
    await backends.restore(g.gameDir);
    assert.deepEqual(fs.readdirSync(path.dirname(g.exePath)).filter(name=>/\.(?:dll|ini)$/i.test(name)),[]);
  }
  const xe=game('xemfg');
  await confirm({...xe,graphics:{mfgPackageId:ids.universal}});
  assert.equal(graphics.inspect(xe.gameDir,backends.readManifest(xe.gameDir)).providerVersion,'1.7.3');
  await confirm({...xe,graphics:{multiplier:3}});
  assert.equal(backends.readManifest(xe.gameDir).graphicsRoute.mfgPackageId,ids.universal);
  await backends.restore(xe.gameDir);
  const plugin=game('xemfg-optiscaler'),hostDir=path.join(plugin.gameDir,'OptiScaler');
  fs.mkdirSync(hostDir);
  fs.writeFileSync(path.join(plugin.gameDir,'OptiScaler.ini'),'[Libraries]\nOptiDllPath=auto\n[Plugins]\nLoadAsiPlugins=false\n');
  fs.copyFileSync(path.join(payload.root,'streamline/nvngx_dlss.dll'),path.join(plugin.gameDir,'nvngx_dlss.dll'));
  fs.copyFileSync(path.join(payload.root,'enhanced/components/XeMFG-OptiScaler-v1.7.1.dll'),path.join(plugin.gameDir,'winmm.dll'));
  for (const name of ['libxell.dll','libxess_fg.dll']) fs.copyFileSync(path.join(payload.root,'enhanced/xemfg-intel',name),path.join(hostDir,name));
  const target=(await require('../src/core/scan').scanGame(plugin.gameDir,plugin.exePath)).chosen;
  await confirm({...plugin,target,graphics:{mfgPackageId:ids.universal}});
  assert.equal(graphics.inspect(plugin.gameDir,backends.readManifest(plugin.gameDir)).providerVersion,'1.7.3');
  await backends.restore(plugin.gameDir);
  assert.ok(fs.existsSync(path.join(plugin.gameDir,'winmm.dll')));
  assert.ok(!fs.existsSync(path.join(hostDir,'plugins/MFGUnlocker.asi')));
  const en=game('encore');
  const installed=await confirm({...en,encorePackageId:ids.encore,encoreSettings:{...require('../src/core/encore-config').DEFAULTS,runtimeFiles:[]}});
  assert.equal(installed.encore.version,'2.5.2');await backends.restore(en.gameDir);
  const g=game('optiscaler'),optiRoot=path.join(userDataDir,'components','OptiScaler-'+optiBuild.version);
  const manifest=await confirm({...g,source:{payload:[]},optiVersion:optiBuild.version,optiRoot});
  assert.equal(manifest.optiscaler.version,'0.10.0');
  assert.ok(fs.existsSync(path.join(g.gameDir,'OptiScaler/streamline/sl.interposer.dll')));
  assert.ok(!fs.existsSync(path.join(g.gameDir,'nvngx_dlssnr.dll')));
  await backends.restore(g.gameDir);
});
