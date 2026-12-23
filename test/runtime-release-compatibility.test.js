'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {zip}=require('./fixtures/component-zip');
const {writePe,writeNr}=require('./fixtures/pe');
const {root:payloadDir}=require('./fixtures/payload');
const {ComponentLibrary,digest}=require('../src/core/component-library');
const {ComponentUpdates,candidates}=require('../src/core/component-updates');
const {ComponentReview}=require('../src/core/component-review');
const policy=require('../src/core/runtime-release-policy');
const patches=require('../src/core/component-patches');
const {componentCompatibility,modelRequirements}=require('../src/core/component-compatibility');
const {PROVIDERS}=require('../src/core/component-definitions');
const {atomicJson}=require('../src/core/file-journal');
const backends=require('../src/core/backend-manager');
const packs=require('../src/core/runtime-catalog.json').packs;
const sdk=packs.find(p=>p.id==='xemfg-intel');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function release(provider,tag,name,hash,size) {
  const url='https://github.com/'+PROVIDERS[provider].repo+'/releases/download/'+tag+'/'+name;
  return candidates([{id:tag,tag_name:tag,assets:[{id:1,name,size,digest:'sha256:'+hash,browser_download_url:url}]}],provider)[0];
}
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nf-runtime-check-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const profile=path.join(root,'profile'), gameDir=path.join(root,'game'), exePath=writePe(path.join(gameDir,'game.exe'),{text:'D3D12CreateDevice'});
  const library=new ComponentLibrary(profile), archives=new Map(), rows=[],reviews=new ComponentReview(profile);
  const updates=new ComponentUpdates(library,{fetcher:async (url,{headers})=>{
    const bytes=archives.get(url); assert.ok(bytes,'unexpected download');
    const range=/^bytes=(\d+)-(\d+)$/.exec(headers?.Range || '');
    if (!range) return new Response(bytes,{headers:{'content-length':String(bytes.length)}});
    const start=Number(range[1]),end=Number(range[2]);
    return new Response(bytes.subarray(start,end+1),{status:206,headers:{'content-length':String(end-start+1),'content-range':`bytes ${start}-${end}/${bytes.length}`}});
  }});
  async function add(provider,tag,name,bytes) {
    const row=release(provider,tag,name,sha(bytes),bytes.length); rows.push(row); archives.set(row.url,bytes);
    await atomicJson(updates.cache,{sourcesVersion:8,candidates:rows,errors:[]});return row;
  }
  return {root,profile,gameDir,exePath,library,archives,updates,add,reviews};
}
test('new official runtime releases require matching family, tag, asset, checksum and release status',()=>{
  const hash='a'.repeat(64);
  for (const [provider,stem] of [['rhi-sr','dlss'],['rhi-fg','dlssg'],['rhi-rr','dlssd'],['intel-xefg','XeSS_SDK']]) {
    const intel=provider==='intel-xefg', version=intel?'3.0.3':'310.9.17',tag=intel?'v'+version:stem+'-'+version;
    const row=release(provider,tag,(intel ? stem : 'nvngx_'+stem)+'_'+version+'.zip',hash,100);
    assert.ok(policy.offer(row));assert.equal(componentCompatibility(row).assessment,'verify');
    for (const change of [{tag:'other'},{sha256:null},{version:'next'},{size:0},{url:row.url+'?other'},{component:'anr'},
      {repo:'other/repo'},{prerelease:true},{withdrawn:true},{stale:true}]) assert.equal(policy.offer({...row,...change}),null);
  }
  const major=release('intel-xefg','v4.0.0','XeSS_SDK_4.0.0.zip',hash,100);
  assert.equal(policy.offer(major),null);assert.equal(componentCompatibility(major).assessment,'route-version');
  assert.ok(!componentCompatibility({...major,sha256:sdk.sha256}).gameSelectable);
  assert.equal(componentCompatibility(release('intel-xefg','v3.0.3','XeSS_SDK_3.0.3.zip',sdk.sha256,sdk.size)).assessment,'verify');
  const stream=release('rhi-streamline','streamline-2.14.16.0-v2','streamline_2.14.16.0-v2.zip',hash,100);
  assert.equal(stream.version,'2.14.16.0-v2');assert.equal(componentCompatibility(stream).ready,false);
  assert.ok(!release('rhi-streamline','streamline-2.14.16.0','streamline_2.14.16.0-v2.zip',hash,100));
  for (const id of ['anr','anr-addon']) {
    const pack=packs.find(p=>p.id===id);
    assert.equal(componentCompatibility({component:id,sha256:pack.sha256}).gameSelectable,true);
    assert.equal(componentCompatibility({component:id,sha256:hash}).assessment,'route-version');
    const name=path.basename(pack.url), verified=release(id,'FG-V.B20',name,pack.sha256,pack.size);
    assert.ok(componentCompatibility(verified).gameSelectable);
    assert.equal(componentCompatibility(release(id,'FG-V.B21',name.replace('B20','B21'),pack.sha256,pack.size)).assessment,'unsupported');
  }
});
test('payload: verified RR download is reusable after restart and updates only matching native files on confirmation',async t=>{
  const f=fixture(t),name='nvngx_dlssd.dll', source=path.join(payloadDir,'enhanced/rr-310.9.16',name);
  const target=path.join(f.gameDir,name),oldSource=path.join(payloadDir,'streamline',name);
  fs.copyFileSync(oldSource,target);
  const old=await digest(target), next=await digest(source), dll=fs.readFileSync(source);
  const row=await f.add('rhi-rr','dlssd-310.9.16','nvngx_dlssd_310.9.16.zip',zip([[name,dll]]));
  assert.equal(f.updates.status().candidates[0].compatibility.assessment,'verify');
  const result=await f.updates.download(row.id,{priority:'github'});assert.ok(result.compatibility.nativeOnly);
  assert.equal(await digest(target),old);assert.deepEqual(f.library.profile(f.gameDir).selected,{});
  const restarted=new ComponentLibrary(f.profile),entry=(await restarted.list(f.gameDir)).packages.find(p=>p.id===result.package.id);
  assert.ok(entry.present && entry.compatibility.ready);assert.equal(entry.version,'310.9.16');
  f.archives.clear();assert.equal((await f.updates.download(row.id)).package.id,entry.id);
  const selection={'dlss-rr':entry.id},request={kind:'components',selection},work=()=>restarted.apply(f.gameDir,selection,{strict:true});
  const inventory=()=>f.reviews.inventory(f.gameDir);
  assert.ok((await inventory()).rows.find(r=>r.name===name).nativeRuntimeTarget);
  const scan=await require('../src/core/scan').scanGame(f.gameDir);
  const targets=require('../src/core/component-deploy').nativeRuntimeTargets;
  assert.equal(targets(scan,{route:'native',neuralRendering:{mode:'latest_compatible'}}).size,0);
  const recommend=require('../src/core/managed-updates').recommendedSelectionForGame;
  const file={name,bitness:64,present:true,selectionTarget:true};
  assert.deepEqual(recommend(restarted,f.gameDir,[entry],[file],selection),{});
  assert.deepEqual(recommend(restarted,f.gameDir,[entry],[{...file,nativeRuntimeTarget:true}],{}),selection);
  const plan=(await f.reviews.run(f.gameDir,request,work)).preview;
  assert.equal(await digest(target),old);assert.ok(plan.rows.some(r=>r.after?.sha256===next));
  await f.reviews.run(f.gameDir,request,work,plan.token);assert.equal(await digest(target),next);
  fs.writeFileSync(path.join(f.gameDir,'OptiScaler.ini'),'[Demo]\n');
  assert.ok(!(await inventory()).rows.find(r=>r.name===name).nativeRuntimeTarget);
  await assert.rejects(work(),/路线/);
  const extra=await f.add('rhi-rr','dlssd-310.9.17','nvngx_dlssd_310.9.17.zip',zip([[name,dll],['new-helper.dll','unknown']]));
  const bad=await f.updates.download(extra.id);
  assert.equal(bad.compatibility.assessment,'unsupported');assert.equal(bad.package.files[0].rel,extra.name);
  assert.ok(!restarted.compatibility(bad.package).ready);
  await assert.rejects(restarted.validateSelection({'dlss-rr':bad.package.id}),/无法单独替换（验证未通过）/);
});
test('payload: an FG patch with changed bytes must pass publisher and PE version checks and cannot feed classic MFG',async t=>{
  const f=fixture(t),name='nvngx_dlssg.dll';
  const bytes=fs.readFileSync(path.join(payloadDir,'enhanced/streamline-2.14.16',name));
  const fixed=Buffer.from([0xbd,4,0xef,0xfe]);let at=-1;
  while ((at=bytes.indexOf(fixed,at+1))>=0 && (bytes.readUInt32LE(at+8)!==310*65536+9 || bytes.readUInt32LE(at+12)!==16*65536)) {}
  assert.ok(at>=0);bytes.writeUInt16LE(17,at+14);
  const root=path.join(f.root,'extracted');fs.mkdirSync(root);fs.writeFileSync(path.join(root,name),bytes);
  const row=release('rhi-fg','dlssg-310.9.17','nvngx_dlssg_310.9.17.zip','b'.repeat(64),bytes.length);
  const plan=policy.offer(row);assert.equal((await policy.assess(plan,root,undefined,async()=>false)).issue,'signer');
  const verified=await policy.assess(plan,root,undefined,async()=>true);
  assert.ok(verified.members);await patches.save(f.profile,row,verified);
  const pkg=await f.library.importPackage({component:'dlss-fg',version:plan.version,files:{[name]:path.join(root,name)},archiveSha256:row.sha256});
  assert.ok(f.library.compatibility(pkg).nativeOnly);
  const deploy=require('../src/core/component-deploy'),selection={'dlss-fg':pkg.id};
  await assert.rejects(deploy.managed(f.library,f.gameDir,selection,()=>{
    assert.equal(deploy.resolveSource(f.gameDir,'bundled.dll',path.join(f.gameDir,name)),'bundled.dll');
    deploy.claimClassicMfgFiles(f.gameDir,'x3');
  }),/原生帧生成/);
  assert.deepEqual(fs.readdirSync(f.gameDir),['game.exe']);
  bytes.writeUInt16LE(18,at+14);fs.writeFileSync(path.join(root,name),bytes);
  assert.equal((await policy.assess(plan,root,undefined,async()=>true)).issue,'binary');
});
test('payload: a published archive under a different NGX version must pass its own check and cannot invalidate the original',async t=>{
  const f=fixture(t),name='nvngx_dlssd.dll';
  const archive=zip([[name,fs.readFileSync(path.join(payloadDir,'enhanced/rr-310.9.16',name))]]);
  const add=version=>f.add('rhi-rr','dlssd-'+version,'nvngx_dlssd_'+version+'.zip',archive);
  const original=await add('310.9.16'), good=await f.updates.download(original.id);
  // Before release-scoped checks, the archive digest alone named the record.
  const checks=path.join(f.library.root,'patch-contracts-v1');
  const scoped=path.join(checks,fs.readdirSync(checks)[0]);
  const legacy=path.join(checks,original.component+'-'+original.sha256+'.json');
  const proof=JSON.parse(fs.readFileSync(scoped,'utf8'));
  fs.renameSync(scoped,legacy);
  assert.ok(f.updates.status().candidates[0].compatibility.gameSelectable);
  const mislabeled=await add('310.9.17');
  assert.equal(f.updates.status().candidates[1].compatibility.assessment,'verify');
  const denied=await f.updates.download(mislabeled.id);
  assert.equal(denied.compatibility.assessment,'unsupported');assert.ok(denied.package.files[0].rel.endsWith('.zip'));
  const restarted=new ComponentUpdates(new ComponentLibrary(f.profile));
  assert.deepEqual(restarted.status().candidates.map(row=>row.compatibility.assessment),['supported','unsupported']);
  assert.equal((await restarted.download(original.id)).package.id,good.package.id);
  assert.equal((await restarted.download(mislabeled.id)).compatibility.assessment,'unsupported');
  await patches.save(f.profile,original,proof.result);
  fs.writeFileSync(legacy,JSON.stringify({...proof,result:{issue:'binary'}}));
  assert.ok(restarted.status().candidates[0].compatibility.gameSelectable);
  assert.deepEqual(fs.readdirSync(f.gameDir),['game.exe']);
});
test('older model caches recover architectures from matching local bytes',async t=>{
  const f=fixture(t),file=writeNr(path.join(f.root,'model.dll'),'310.9.19.0',86);
  const p=await f.library.importPackage({component:'dlss-nr',files:{'nvngx_dlssnr.dll':file}});
  assert.deepEqual(modelRequirements(p),{source:'binary',architectures:['86']});
  const old=f.library.catalog();delete old.packages[0].files[0].architectures;
  await atomicJson(path.join(f.library.root,'catalog.json'),old);
  const item=(await new ComponentLibrary(f.profile).list()).packages[0];
  assert.equal(item.id,p.id);assert.deepEqual(item.modelRequirements.architectures,['86']);
});
for (const [provider,component,folder,pin,tagPrefix,filePrefix,nextVersion] of [
  ['renodx','renodx-nr','',require('../src/core/renodx-release').CONSUMER,'renodx-dlss5-','renodx-dlss5_','8.5.1'],
  ['multipass','renodx-multipass','feeder/host64',require('../src/core/renodx-release').MULTIPASS,'renodx-dlss-SF-','renodx-dlss_SF_','26.1004.2350']
]) test('payload: '+component+' accepts a reviewed add-on repack but retains changed add-ons and new companion files for review',async t=>{
  const f=fixture(t), file=path.join(payloadDir,folder,pin.file), bytes=fs.readFileSync(file);
  const bundled=await f.library.importPackage({component,version:pin.version,files:{[pin.file]:file}});
  const name=filePrefix+nextVersion+'.zip', tag=tagPrefix+nextVersion;
  const repack=await f.add(provider,tag,name,zip([[pin.file,bytes],['README.md','updated notes']]));
  assert.equal(f.updates.status().candidates[0].compatibility.assessment,'verify');
  const good=await f.updates.download(repack.id);
  assert.ok(good.compatibility.ready);assert.equal(good.package.id,bundled.id);assert.equal(good.componentVersion,nextVersion);
  const visible=(await new ComponentLibrary(f.profile).list()).packages.find(p=>p.id===bundled.id);
  assert.deepEqual(visible.compatibility.releaseVersions,[nextVersion]);
  await f.library.cleanCache({component});
  const repaired=await f.updates.download(repack.id);
  assert.equal(repaired.package.version,nextVersion);
  const republishedVersion=nextVersion.replace(/\d+$/,n=>String(Number(n)+1));
  const republished=await f.add(provider,tagPrefix+republishedVersion,filePrefix+republishedVersion+'.zip',f.archives.get(repack.url));
  assert.equal(f.updates.status().candidates.at(-1).compatibility.assessment,'verify');
  assert.equal((await f.updates.download(republished.id)).package.id,repaired.package.id);
  const afterRestart=(await new ComponentLibrary(f.profile).list()).packages.find(p=>p.id===repaired.package.id);
  assert.deepEqual(new Set([afterRestart.version,...afterRestart.compatibility.releaseVersions]),new Set([nextVersion,republishedVersion]));
  // A publisher can replace an asset under the same tag. Each archive gets its own verdict.
  const modified=await f.add(provider,tag,name,zip([[pin.file,Buffer.concat([bytes,Buffer.from('changed')])]]));
  const changed=await f.updates.download(modified.id);
  assert.equal(changed.compatibility.assessment,'unsupported');assert.match(changed.compatibility.reason,/指纹/);
  const extra=await f.add(provider,tag,name,zip([[pin.file,bytes],['helper.dll','companion']]));
  const extraResult=await f.updates.download(extra.id);
  assert.equal(extraResult.compatibility.assessment,'unsupported');assert.equal(extraResult.package.files[0].rel,name);
  assert.deepEqual(f.updates.status().candidates.map(c=>c.compatibility.assessment),['supported','supported','unsupported','unsupported']);
  assert.deepEqual(fs.readdirSync(f.gameDir),['game.exe']);
});
test('payload: Feeder repacks inherit an exact stack only when the full functional bundle matches',async t=>{
  const f=fixture(t), base=path.join(payloadDir,'enhanced/feeder-1.19.0');
  const members=['dlss5-feed.addon32','dlss5-feed.addon64','host64/dlss5-feed-host64.exe','reshade-shaders/Shaders/DLSS5_Feed.fx',
    'dlss5-feed-helper.addon64','Verify-DLSS5Feeder.ps1',...Object.keys(require('../src/core/feeder-release').hashes).filter(rel=>rel.startsWith('layer-'))];
  const entries=members.map(rel=>[rel,fs.readFileSync(path.join(base,rel))]);
  const repack=await f.add('feeder','v1.19.1','DLSS5-Feeder-1.19.1.zip',zip([...entries,['READ-ME-FIRST.txt','revised release notes']]));
  assert.equal(f.updates.status().candidates[0].compatibility.assessment,'verify');
  const good=await f.updates.download(repack.id);
  assert.ok(good.compatibility.gameSelectable);assert.equal(good.compatibility.ready,false);assert.match(good.compatibility.reason,/Feeder 1\.19\.0/);
  const modified=entries.map(([name,bytes])=>[name,name==='layer-x64/VkLayer_feed_vk.json' ? Buffer.from('{}') : bytes]);
  const other=await f.add('feeder','v1.19.2','DLSS5-Feeder-1.19.2.zip',zip(modified));
  const bad=await f.updates.download(other.id);
  assert.equal(bad.compatibility.assessment,'unsupported');assert.equal(bad.package.files[0].rel,other.name);
  await assert.rejects(f.library.validateSelection({feeder:good.package.id}),/在游戏页通过对应安装路线应用/);
  f.archives.clear();
  const again=await f.updates.download(other.id);assert.ok(!again.compatibility.gameSelectable);
  assert.deepEqual(f.updates.status().candidates.map(c=>c.compatibility.assessment),['route','unsupported']);
  const unreviewed=await f.add('feeder','v2.0.0','DLSS5-Feeder-2.0.0.zip',zip([['new-host.exe','changed host protocol']]));
  const retained=await f.updates.download(unreviewed.id);
  assert.equal(retained.compatibility.assessment,'unsupported');assert.equal(retained.package.files[0].rel,unreviewed.name);
  assert.deepEqual(fs.readdirSync(f.gameDir),['game.exe']);
});
test('an unknown SDK series stays downloadable as an archive without offering individual DLLs',async t=>{
  const f=fixture(t),row=await f.add('intel-xefg','v4.0.0','XeSS_SDK_4.0.0.zip',zip([['vendor/new-runtime.dll','unknown layout']]));
  const downloaded=await f.updates.download(row.id);
  assert.equal(downloaded.componentName,'Intel XeSS 帧生成与 XeLL');
  assert.equal(downloaded.compatibility.assessment,'unsupported');
  assert.equal(downloaded.package.files[0].rel,row.name);
  assert.ok(!downloaded.compatibility.gameSelectable);
  await assert.rejects(f.library.validateSelection({'xemfg-intel':downloaded.package.id}),/无法单独替换（未验证）/);
});
// Use the full official SDK when available. Regular regression runs also exercise
// paired selection, ownership and restoration below using the shipped members.
const reference=process.env.NEURALFRAME_TEST_XESS_SDK;
test('the real Intel SDK and an equivalent follow-up pass; changed headers, extra dependencies or licenses stay pending',{skip:!reference},async t=>{
  const f=fixture(t), bytes=fs.readFileSync(reference);assert.equal(sha(bytes),sdk.sha256);
  const comment=Buffer.from('Repack fixture');
  assert.equal(bytes.readUInt32LE(bytes.length-22),0x06054b50);bytes.writeUInt16LE(comment.length,bytes.length-2);
  const url=await f.add('intel-xefg','v3.0.3','XeSS_SDK_3.0.3.zip',Buffer.concat([bytes,comment]));
  const result=await f.updates.download(url.id);assert.ok(result.compatibility.gameSelectable);
  assert.equal(result.package.files.length,4);assert.equal(result.package.version,'3.0.3');assert.deepEqual(fs.readdirSync(f.gameDir),['game.exe']);
  f.archives.clear();assert.equal((await f.updates.download(url.id)).package.id,result.package.id);
  const root=path.join(f.root,'sdk');fs.mkdirSync(root);
  await require('../src/core/component-archive').unpack(reference,root);
  const plan=policy.offer(url);
  const headers=['inc/xell','inc/xess_fg'].flatMap(dir=>fs.readdirSync(path.join(root,dir)).map(name=>dir+'/'+name));
  const entries=[...plan.paths,...headers].map(rel=>[rel,fs.readFileSync(path.join(root,rel))]);
  const repack=await f.add('intel-xefg','v3.0.4','XeSS_SDK_3.0.4.zip',zip([...entries,['samples/LICENSE.txt','sample license']]));
  assert.ok((await f.updates.download(repack.id)).compatibility.gameSelectable);
  await f.library.cleanCache({component:'xemfg-intel'});
  const repaired=await f.updates.download(repack.id);
  assert.equal(repaired.package.version,'3.0.4');
  assert.deepEqual(repaired.package.files,result.package.files);
  const addon=path.join(root,'bin/extra.dll');fs.writeFileSync(addon,'new');assert.equal((await policy.assess(plan,root)).issue,'layout');fs.unlinkSync(addon);
  const data=path.join(root,'bin/xe-model.bin');fs.writeFileSync(data,'new');assert.equal((await policy.assess(plan,root)).issue,'layout');fs.unlinkSync(data);
  const header=path.join(root,'inc/xell/xell.h'),original=fs.readFileSync(header);fs.appendFileSync(header,'change');
  assert.equal((await policy.assess(plan,root)).issue,'files');fs.writeFileSync(header,original);
  fs.appendFileSync(path.join(root,'LICENSE.txt'),'change');assert.equal((await policy.assess(plan,root)).issue,'files');
});
test('payload: standalone XeMFG retains a checked Intel pair, preserves external files and rejects partial packages',async t=>{
  const f=fixture(t),files=Object.fromEntries(sdk.files.map(x=>[path.basename(x.path),path.join(payloadDir,x.path)]));
  const pkg=await f.library.importPackage({component:sdk.component,version:sdk.version,files});
  assert.equal(f.library.compatibility(pkg).gameSelectable,true);assert.equal(f.library.compatibility(pkg).ready,false);
  const rel='RTXMFG-XeSS/libxell.dll',existing=path.join(f.gameDir,rel);
  fs.mkdirSync(path.dirname(existing));fs.copyFileSync(files['libxell.dll'],existing);
  const graphics={intelPackageId:pkg.id},request={kind:'enhanced',config:{route:'xemfg',graphics}};
  const options={gameDir:f.gameDir,exePath:f.exePath,userDataDir:f.profile,payloadDir,api:'dxgi',apiLabel:'DirectX 12',bitness:64,route:'xemfg',
    gpuName:'AMD Radeon RX 7800 XT',target:{hasXeMfgDx12Upscaler:true},graphics};
  const work=async()=>({ok:true,manifest:await backends.install(options)});
  const {preview}=await f.reviews.run(f.gameDir,request,work);assert.deepEqual(preview.conflicts,[]);
  assert.deepEqual(fs.readdirSync(path.dirname(existing)),['libxell.dll']);
  await f.reviews.run(f.gameDir,request,work,preview.token);
  assert.equal(backends.readManifest(f.gameDir).graphicsRoute.files[path.normalize(rel)],undefined);
  await backends.install({...options,graphics:{multiplier:3}});
  const state=require('../src/core/xemfg').inspect(f.gameDir,backends.readManifest(f.gameDir));
  assert.ok(state.filesPresent);assert.equal(state.intelPackageId,pkg.id);
  assert.ok(!require('../src/core/runtime-payload').requiredPacks({route:'xemfg',config:{graphics}}).includes('xemfg-intel'));
  await backends.restore(f.gameDir);assert.deepEqual(fs.readdirSync(path.dirname(existing)),['libxell.dll']);
  fs.appendFileSync(path.join(f.library.directory(pkg),'libxell.dll'),'changed');
  await assert.rejects(work(),/变化|缺失/);
  assert.deepEqual(fs.readdirSync(path.dirname(existing)),['libxell.dll']);
});
