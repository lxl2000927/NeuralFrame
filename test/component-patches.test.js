'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'), crypto=require('node:crypto');
const {zip}=require('./fixtures/component-zip');
const payload=require('./fixtures/payload');
const {writePe}=require('./fixtures/pe');
const {ComponentLibrary}=require('../src/core/component-library');
const {ComponentUpdates,candidates}=require('../src/core/component-updates');
const {ComponentReview}=require('../src/core/component-review');
const engines=require('../src/core/engine-packages');
const patches=require('../src/core/component-patches');
const policy=require('../src/core/component-patch-policy');
const {componentCompatibility}=require('../src/core/component-compatibility');
const {PROVIDERS}=require('../src/core/component-definitions');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function candidate(provider,tag,name,sha256,size=10) {
  const url='https://github.com/'+PROVIDERS[provider].repo+'/releases/download/'+tag+'/'+name;
  // Old patch receipts still need their original archive contract after discovery stops.
  if (provider==='sm86-complete') return {provider,component:'sm86',repo:PROVIDERS[provider].repo,
    version:PROVIDERS[provider].asset.exec(name)[1],tag,name,sha256,size,url};
  return candidates([{tag_name:tag,assets:[{id:2,name,browser_download_url:url,digest:'sha256:'+sha256,size}]}],provider)[0];
}
function temp(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nf-patch-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  return root;
}
test('only newer stable patches on each reviewed channel qualify for inspection',()=>{
  const sha='a'.repeat(64), suffix=sha.slice(0,12);
  const rows=[
    candidate('universal','v1.7.4','MFGUnlocker-v1.7.4.zip',sha),
    candidate('universal','v1.8.2','MFGUnlocker-v1.8.2.zip',sha),
    candidate('encore','v2.5.3','RTX-Encore-v2.5.3.zip',sha),
    candidate('sm86','0.4.4','dlssg-release-0.4.4-x64.zip',sha),
    candidate('sm86-complete','payloads','dlssg-0.4.4-complete-'+suffix+'.zip',sha),
    candidate('sm86-delta','payloads','rtxfg-0.4.3-dx12-vulkan-r1-hf2-complete-'+suffix+'.zip',sha),
    candidate('optiscaler-presr','payloads','optiscaler-nr-0.10.1-base-'+suffix+'.zip',sha)
  ];
  for (const row of rows) {
    assert.ok(policy.offer(row),row.name);
    assert.equal(componentCompatibility(row).patchCheck,true);
    assert.ok(!componentCompatibility(row).gameSelectable);
    for (const edit of [{prerelease:true},{stale:true},{withdrawn:true},{url:row.url+'?other'},{repo:'another/owner'},{sha256:null},{tag:'unrelated'}])
      assert.equal(policy.offer({...row,...edit}),null);
  }
  assert.equal(policy.offer({...rows[5],component:'sm86'}),null);
  assert.equal(policy.offer({...rows[6],sha256:'b'.repeat(64)}),null);
  assert.equal(policy.offer(candidate('universal','v1.8.0','MFGUnlocker-v1.8.0.zip',sha)),null);
  assert.equal(policy.offer(candidate('universal','v1.8.1','MFGUnlocker-v1.8.1.zip',sha)),null);
  assert.equal(policy.offer(candidate('universal','v1.7.3','MFGUnlocker-v1.7.3.zip',sha)),null);
  assert.equal(policy.offer(candidate('universal','v1.9.0','MFGUnlocker-v1.9.0.zip',sha)),null);
  assert.equal(policy.offer(candidate('universal','v2.0.0','MFGUnlocker-v2.0.0.zip',sha)),null);
});
function updatedBinary(component,patchNumber) {
  const engine=engines.recommended(component), pack=require('../src/core/runtime-catalog.json').packs.find(p=>p.id===component);
  const file=pack.files.find(f=>f.sha256===engine.sha256);
  const bytes=fs.readFileSync(path.join(payload.root,file.path));
  const signature=Buffer.from([0xbd,4,0xef,0xfe]), [major,minor,oldPatch]=engine.version.split('.').map(Number);
  let at=-1;
  while ((at=bytes.indexOf(signature,at+1))!==-1) {
    if (bytes.readUInt32LE(at+8)!==major*65536+minor || bytes.readUInt32LE(at+12)>>>16!==oldPatch) continue;
    bytes.writeUInt16LE(patchNumber,at+14);
    return bytes;
  }
  throw Error('Fixture is missing its reference version resource');
}
function fetchArchives(archives) {
  return async (url,{headers})=>{
    const bytes=archives.get(url);
    assert.ok(bytes,'unexpected network request: '+url);
    const range=/^bytes=(\d+)-(\d+)$/.exec(headers?.Range || '');
    if (!range) return new Response(bytes,{headers:{'content-length':String(bytes.length)}});
    const start=Number(range[1]),end=Number(range[2]);
    return new Response(bytes.subarray(start,end+1),{status:206,headers:{'content-length':String(end-start+1),'content-range':`bytes ${start}-${end}/${bytes.length}`}});
  };
}
test('temporarily unreadable compatibility records leave the catalog usable and are retried',async t=>{
  const root=temp(t),library=new ComponentLibrary(root);
  const row=candidate('universal','v1.7.4','MFGUnlocker-v1.7.4.zip','c'.repeat(64));
  await patches.save(root,row,{issue:'layout'});
  const directory=path.join(library.root,'patch-contracts-v1');
  let blocked;
  for (const method of ['lstatSync','readdirSync']) {
    const original=fs[method];
    t.mock.method(fs,method,function(file,...args){
      if (file===directory && blocked===method) throw Object.assign(Error('unavailable'),{code:'EACCES'});
      return original.call(this,file,...args);
    });
  }
  for (blocked of ['lstatSync','readdirSync']) {
    assert.equal(componentCompatibility(row,root).assessment,'verify');
    assert.ok((await library.list()).ok);
  }
  blocked=null;
  assert.equal(componentCompatibility(row,root).assessment,'unsupported');
});
test('an unlisted engine is verified, survives restart and is only installed by a confirmed preview',async t=>{
  const dir=temp(t),profile=path.join(dir,'profile'),gameDir=path.join(dir,'game');
  const exePath=writePe(path.join(gameDir,'game.exe'),{text:'D3D12CreateDevice'});
  const archives=new Map(), rows=[];
  const dll=updatedBinary('mfg-universal',4);
  const add=(provider,tag,name,entries)=>{
    const bytes=zip(entries),row=candidate(provider,tag,name,hash(bytes),bytes.length);
    rows.push(row); archives.set(row.url,bytes); return row;
  };
  const newEngine=add('universal','v1.7.4','MFGUnlocker-v1.7.4.zip',[['MFGUnlocker.dll',dll]]);
  const bad=add('universal','v1.7.5','MFGUnlocker-v1.7.5.zip',[['MFGUnlocker.dll',dll],['new-runtime.dll',dll.subarray(0,5)]]);
  const wrongVersion=add('universal','v1.7.6','MFGUnlocker-v1.7.6.zip',[['MFGUnlocker.dll',dll],['README.md','version mismatch']]);
  const encore=updatedBinary('encore',3);
  const notice=fs.readFileSync(path.join(payload.root,'enhanced/encore/THIRD-PARTY-NOTICES.md'));
  const encoreFiles=[['rtx-encore.dll',encore],['THIRD-PARTY-NOTICES.md',notice],
    ...['dinput8.dll','dxgi.dll','rtx-encore.asi','version.dll','winmm.dll'].map(p=>['alternative-proxies/'+p,'unused fixture'])];
  const newEncore=add('encore','v2.5.3','RTX-Encore-v2.5.3.zip',encoreFiles);
  const library=new ComponentLibrary(profile), updates=new ComponentUpdates(library,{fetcher:fetchArchives(archives)});
  await require('../src/core/file-journal').atomicJson(updates.cache,{sourcesVersion:7,candidates:rows,errors:[]});
  const manual=path.join(dir,'manual.dll');
  fs.writeFileSync(manual,dll);
  const imported=await library.importPackage({component:'mfg-universal',version:'1.7.4',files:{'MFGUnlocker.dll':manual}});
  assert.ok(!library.compatibility(imported).gameSelectable,'a version string and a manual DLL do not grant a route');
  const drift=path.join(dir,'drift'); fs.mkdirSync(drift);
  const changed=Buffer.from(dll), symbol=Buffer.from('GetModuleHandleW\0');
  let start=0, at;
  while ((at=changed.indexOf(symbol,start))!==-1) { changed[at]=0x58; start=at+symbol.length; }
  assert.ok(start);
  fs.writeFileSync(path.join(drift,'MFGUnlocker.dll'),changed);
  assert.equal((await policy.assess(newEngine,drift)).issue,'binary','changed imported interface with the same DLL names');
  const verified=await updates.download(newEngine.id,{priority:'github'});
  assert.equal(verified.package.id,imported.id);
  assert.equal(verified.compatibility.gameSelectable,true);
  const stale={...candidate('universal','v1.7.8','MFGUnlocker-v1.7.8.zip',newEngine.sha256,newEngine.size),id:'stale-copy',stale:true};
  archives.set(stale.url,archives.get(newEngine.url));
  await require('../src/core/file-journal').atomicJson(updates.cache,{sourcesVersion:8,candidates:[...rows,stale],errors:[]});
  assert.equal(updates.status().candidates.at(-1).compatibility.assessment,'unsupported');
  const staleCopy=await updates.download(stale.id,{priority:'github'});
  assert.equal(staleCopy.package.files[0].rel,stale.name);
  assert.ok(!staleCopy.compatibility.gameSelectable);
  assert.ok(!engines.describe('encore',{sha256:newEngine.sha256},profile).compatible);
  assert.ok((await updates.download(newEncore.id,{priority:'github'})).compatibility.gameSelectable);
  assert.equal(engines.recommended('encore').version,'2.5.1');
  for (const [row,issue] of [[bad,'layout'],[wrongVersion,'binary']]) {
    const blocked=await updates.download(row.id,{priority:'github'});
    assert.equal(blocked.compatibility.assessment,'unsupported');
    assert.ok(!blocked.compatibility.gameSelectable); assert.equal(blocked.compatibility.reason,policy.reasons[issue]);
    assert.equal(blocked.package.files[0].rel,row.name);
    assert.ok(!(await updates.download(row.id,{priority:'github'})).compatibility.gameSelectable);
  }
  assert.equal(engines.identify('mfg-universal',hash(dll),path.join(dir,'different-profile')).compatible,false);
  patches.useProfile(profile); t.after(()=>patches.useProfile(undefined));
  const restarted=new ComponentLibrary(profile);
  const entry=(await restarted.list()).packages.find(p=>p.id===imported.id);
  assert.ok(entry.present && entry.engine.autoVerified);
  assert.equal(entry.engine.version,'1.7.4');
  assert.deepEqual(fs.readdirSync(gameDir),['game.exe']);
  const backends=require('../src/core/backend-manager'), graphics={mfgPackageId:imported.id};
  const options={gameDir,exePath,userDataDir:profile,route:'xemfg',api:'dxgi',apiLabel:'DirectX 12',bitness:64,
    gpuName:'NVIDIA GeForce RTX 4070',payloadDir:payload.root,antiCheatAcknowledged:true,target:{hasNativeDlssFg:true,hasXeMfgDx12Upscaler:true},graphics};
  const reviews=new ComponentReview(profile), request={kind:'enhanced',config:{route:'xemfg',exePath,graphics}};
  const work=async()=>({ok:true,manifest:await backends.install(options)});
  const {preview}=await reviews.run(gameDir,request,work);
  assert.deepEqual(preview.conflicts,[]); assert.deepEqual(fs.readdirSync(gameDir),['game.exe']);
  assert.ok((await reviews.run(gameDir,request,work,preview.token)).ok);
  patches.useProfile(path.join(dir,'other-profile'));
  assert.equal(require('../src/core/optional-graphics').inspect(gameDir,backends.readManifest(gameDir),profile).providerVersion,'1.7.4');
  patches.useProfile(profile);
  await backends.restore(gameDir);
  assert.ok(!fs.existsSync(path.join(gameDir,'version.dll')));
  const external=path.join(gameDir,'version.dll');
  fs.writeFileSync(external,dll);
  const reused=(await reviews.run(gameDir,request,work)).preview;
  assert.deepEqual(reused.conflicts,[]);
  assert.ok((await reviews.run(gameDir,request,work,reused.token)).ok);
  const receipt=backends.readManifest(gameDir);
  assert.equal(receipt.graphicsRoute.files['version.dll'],undefined);
  assert.equal(require('../src/core/optional-graphics').inspect(gameDir,receipt).providerVersion,'1.7.4');
  const runtime=new (require('../src/core/runtime-payload').RuntimePayload)(profile);
  const remove=()=>require('../src/core/component-version-removal').manageVersions(restarted,runtime,{gameDirs:[gameDir]},[entry.id]);
  await assert.rejects(remove(),/引用/);
  await backends.restore(gameDir);
  assert.equal(hash(fs.readFileSync(external)),hash(dll));
  assert.equal((await remove()).removedVersions,1);
  assert.ok(!(await restarted.list()).packages.some(p=>p.id===entry.id));
  assert.ok(updates.status().candidates.some(c=>c.id===newEngine.id));
  const again=await updates.download(newEngine.id,{priority:'github'});
  assert.equal(again.package.id,entry.id);
  assert.ok(again.compatibility.gameSelectable);
  assert.equal(hash(fs.readFileSync(external)),hash(dll));
  fs.appendFileSync(path.join(restarted.directory(entry),'MFGUnlocker.dll'),'changed');
  await assert.rejects(engines.resolve({component:'mfg-universal',packageId:entry.id,userDataDir:profile}),/变化|缺失/);
});

test('MFG-Unlocker 1.8.x auto-verification isolates branch layout/ABI/markers/companions and preserves 1.8.1 capabilities',async t=>{
  const root=temp(t), profile=path.join(root,'profile');
  const pe=require('../src/core/pe');
  const v181=engines.byVersion('mfg-universal','1.8.1');
  const plan182=policy.offer(candidate('universal','v1.8.2','MFGUnlocker-v1.8.2.zip','a'.repeat(64)));
  const expected=policy.expectedFiles(plan182.rule);
  assert.equal(expected.length,4);

  const markersText=plan182.rule.markers.join('\0');
  const dll182=fs.readFileSync(writePe(path.join(root,'v182.dll'),{bitness:64,dll:true,version:[1,8,2,1],text:markersText}));
  const dll181=fs.readFileSync(writePe(path.join(root,'v181.dll'),{bitness:64,dll:true,version:[1,8,1,72],text:markersText}));
  const dllNoMarker=fs.readFileSync(writePe(path.join(root,'nomarker.dll'),{bitness:64,dll:true,version:[1,8,2,1],
    text:plan182.rule.markers.filter(m=>m!=='SceneFeed').join('\0')}));
  const slStub=fs.readFileSync(writePe(path.join(root,'sl.dll'),{bitness:64,dll:true,text:'slInit'}));
  const baseEntries=(dll,overrides={})=>[
    ['MFGUnlocker.dll',dll],
    ['Only for games without DLSS/RTXMFG-Streamline/sl.interposer.dll',overrides.sl ?? slStub],
    ['Only for games without DLSS/RTXMFG-Streamline/LICENSE-Streamline.txt',overrides.lic ?? 'license'],
    ['Only for games without DLSS/RTXMFG-Streamline/Streamline-3rd-party-licenses.md',overrides.third ?? 'third-party'],
  ];
  const stage=(name,entries)=>{
    const dir=path.join(root,name);
    for (const [rel,data] of entries) {
      const full=path.join(dir,rel);
      fs.mkdirSync(path.dirname(full),{recursive:true});
      fs.writeFileSync(full,data);
    }
    return dir;
  };
  const row182=candidate('universal','v1.8.2','MFGUnlocker-v1.8.2.zip','b'.repeat(64),1024);

  // 1. Cross-layout interception (1.7 layout as v1.8.2, 1.8 layout as v1.7.4, extra/missing/license files)
  assert.equal((await policy.assess(row182,stage('s-17-as-18',[['MFGUnlocker.dll',dll182]]))).issue,'layout');
  assert.equal((await policy.assess(candidate('universal','v1.7.4','MFGUnlocker-v1.7.4.zip','c'.repeat(64),1024),
    stage('s-18-as-17',baseEntries(dll182)))).issue,'layout');
  assert.equal((await policy.assess(row182,stage('s-extra',[...baseEntries(dll182),['extra.dll','bad']]))).issue,'layout');
  assert.equal((await policy.assess(row182,stage('s-notice',[...baseEntries(dll182),['NOTICE.md','changed']]))).issue,'layout');
  assert.equal((await policy.assess(row182,stage('s-missing',baseEntries(dll182).slice(0,3)))).issue,'layout');

  // 2. Unmocked real PE ABI check rejects mismatched binary (synthetic DLL without 1.8.1 ABI, and 1.7.2 if payload present)
  assert.equal((await policy.assess(row182,stage('s-bad-abi',baseEntries(dll182)))).issue,'binary');
  if (fs.existsSync(path.join(payload.root,'enhanced/mfg/MFGUnlocker.dll'))) {
    assert.equal((await policy.assess(row182,stage('s-172-abi',baseEntries(updatedBinary('mfg-universal',2))))).issue,'binary');
  }

  // 3. Even when ABI matches, wrong PE FileVersion, missing 1.8.x marker, or tampered Streamline companion is rejected
  const realAbi=pe.interfaceDigest;
  t.mock.method(pe,'interfaceDigest',file=>path.basename(file)==='MFGUnlocker.dll' ? plan182.rule.abi : realAbi(file));
  assert.equal((await policy.assess(row182,stage('s-wrong-ver',baseEntries(dll181)))).issue,'binary');
  assert.equal((await policy.assess(row182,stage('s-no-marker',baseEntries(dllNoMarker)))).issue,'binary');
  assert.equal((await policy.assess(row182,stage('s-bad-companion',baseEntries(dll182)))).issue,'files');
  assert.equal((await policy.assess(row182,stage('s-readme',[...baseEntries(dll182),['README.md','ok']]))).issue,'files',
    'README.md is allowed by layout filter, then tampered companion is still rejected');

  // 3b. ComponentUpdates.download() fails closed for tampered 1.8.x releases and never auto-verifies cross-branch 1.9.0
  const lib=new ComponentLibrary(profile);
  const archives=new Map(), rows=[];
  const addZip=(tag,name,entries)=>{
    const bytes=zip(entries), row=candidate('universal',tag,name,hash(bytes),bytes.length);
    archives.set(row.url,bytes); rows.push(row); return row;
  };
  const dll184=fs.readFileSync(writePe(path.join(root,'v184.dll'),{bitness:64,dll:true,version:[1,8,4,1],text:markersText}));
  const dlBadLayout=addZip('v1.8.3','MFGUnlocker-v1.8.3.zip',[['MFGUnlocker.dll',dll182]]);
  const dlBadFiles=addZip('v1.8.4','MFGUnlocker-v1.8.4.zip',baseEntries(dll184));
  const dlBadVer=addZip('v1.8.5','MFGUnlocker-v1.8.5.zip',baseEntries(dll181));
  const row181Online=candidate('universal','v1.8.1','MFGUnlocker-v1.8.1.zip',v181.archiveSha256,6731253);
  const row190Online=candidate('universal','v1.9.0','MFGUnlocker-v1.9.0.zip','e'.repeat(64),6800000);
  const updates=new ComponentUpdates(lib,{fetcher:fetchArchives(archives)});
  await require('../src/core/file-journal').atomicJson(updates.cache,{sourcesVersion:8,candidates:[row190Online,dlBadVer,dlBadFiles,dlBadLayout,row181Online],errors:[]});
  const statusRows=updates.status().candidates;
  assert.equal(statusRows.find(c=>c.tag==='v1.8.1').compatibility.gameSelectable,true);
  assert.equal(statusRows.find(c=>c.tag==='v1.8.1').engine.version,'1.8.1');
  assert.equal(statusRows.find(c=>c.tag==='v1.8.3').compatibility.patchCheck,true);
  assert.equal(statusRows.find(c=>c.tag==='v1.8.3').compatibility.assessment,'verify');
  assert.equal(statusRows.find(c=>c.tag==='v1.9.0').compatibility.gameSelectable,false);
  assert.equal(statusRows.find(c=>c.tag==='v1.9.0').compatibility.patchCheck,undefined);
  for (const [row,issue] of [[dlBadLayout,'layout'],[dlBadFiles,'files'],[dlBadVer,'binary']]) {
    const blocked=await updates.download(row.id,{priority:'github'});
    assert.ok(!blocked.compatibility.gameSelectable,row.name);
    assert.equal(blocked.compatibility.assessment,'unsupported',row.name);
    assert.equal(blocked.compatibility.reason,policy.reasons[issue],row.name);
    assert.equal(blocked.package.files[0].rel,row.name,row.name);
  }

  // 4. Persisted 1.8.2 verification record inherits 1.8.1 capabilities + Streamline contract and rejects tampered records
  const goodMembers=[
    {rel:'MFGUnlocker.dll',sha256:hash(dll182),size:dll182.length},
    ...expected.slice(1).map(f=>({rel:f.key,sha256:f.sha256,size:f.size})),
  ];
  const described=patches.describe(row182,{members:goodMembers});
  assert.ok(described?.engine);
  assert.equal(described.engine.version,'1.8.2');
  assert.equal(described.engine.autoVerified,true);
  assert.equal(described.engine.capabilities.modFolder,true);
  assert.equal(described.engine.capabilities.sceneFeed,true);
  assert.equal(described.engine.capabilities.xemfgOffFrame,true);
  assert.deepEqual(described.engine.streamlineFiles,v181.streamlineFiles);

  // Forged companion digest or size or truncated member list is rejected by describe()
  assert.equal(patches.describe(row182,{members:[goodMembers[0]]}),null);
  assert.equal(patches.describe(row182,{members:goodMembers.map((m,i)=>i===1?{...m,sha256:'0'.repeat(64)}:m)}),null);
  assert.equal(patches.describe(row182,{members:goodMembers.map((m,i)=>i===2?{...m,size:m.size+1}:m)}),null);

  await patches.save(profile,row182,{members:goodMembers});
  assert.equal(componentCompatibility(row182,profile).gameSelectable,true);
  const fullDesc=engines.describe('mfg-universal',{files:[
    {rel:'MFGUnlocker.dll',sha256:hash(dll182),size:dll182.length},
    ...v181.streamlineFiles.map(s=>({rel:s.name,sha256:s.sha256,size:s.size})),
  ]},profile);
  assert.equal(fullDesc.compatible,true);
  assert.equal(fullDesc.autoVerified,true);
  assert.equal(fullDesc.version,'1.8.2');
  assert.equal(fullDesc.capabilities.sceneFeedStreamline,true);

  const dllOnlyDesc=engines.describe('mfg-universal',{files:[
    {rel:'MFGUnlocker.dll',sha256:hash(dll182),size:dll182.length},
  ]},profile);
  assert.equal(dllOnlyDesc.compatible,true);
  assert.equal(dllOnlyDesc.capabilities.sceneFeed,true);
  assert.equal(dllOnlyDesc.capabilities.sceneFeedStreamline,false);

  const badCompDesc=engines.describe('mfg-universal',{files:[
    {rel:'MFGUnlocker.dll',sha256:hash(dll182),size:dll182.length},
    {rel:v181.streamlineFiles[0].name,sha256:'0'.repeat(64),size:v181.streamlineFiles[0].size},
  ]},profile);
  assert.equal(badCompDesc.compatible,false);
  assert.equal(badCompDesc.streamlineMismatch,true);

  // Turing/Ampere standalone support honors profile-scoped auto-verified 1.8.2 and blocks other profiles
  const mfg=require('../src/core/mfg-manager');
  assert.equal(mfg.evaluateMfgGpuSupport('NVIDIA GeForce RTX 3080','',null,fullDesc,true,profile).modeBadges.x3.status,'experimental');
  assert.equal(mfg.evaluateMfgGpuSupport('NVIDIA GeForce RTX 3080','',null,fullDesc,true,path.join(root,'other')).modeBadges.x3.status,'incompatible');
});

const fixtures=process.env.NEURALFRAME_COMPONENT_UPDATE_FIXTURES;
test('all three sm86 channels preserve their own archive mapping, dependencies and settings',{skip:!fixtures || process.platform!=='win32'},async t=>{
  const root=temp(t), userDataDir=path.join(root,'profile'), {unpack}=require('../src/core/component-archive');
  const {RuntimePayload,requiredPacks}=require('../src/core/runtime-payload');
  const {sm86Pack}=require('../src/core/sm86-builds');
  const runtime=new RuntimePayload(userDataDir);
  patches.useProfile(userDataDir); t.after(()=>patches.useProfile(undefined));
  for (const [provider,id] of [['sm86','sm86-043-stock'],['sm86-complete','sm86-043'],['sm86-delta','sm86-delta-043']]) {
    const route=provider==='sm86-delta'?provider:'sm86', baseline=sm86Pack(route,id);
    const folder=path.join(root,provider), archive=path.basename(baseline.url), tag=provider==='sm86'?'0.4.3':'payloads';
    fs.mkdirSync(folder);
    await unpack(path.join(fixtures,archive),folder);
    const reviewed=candidate(provider,tag,archive,baseline.sha256,baseline.size);
    assert.ok((await policy.assess(reviewed,folder)).members,archive);
    const newTag=provider==='sm86'?'0.4.4':tag;
    const newName=archive.replace('0.4.3','0.4.4').replace(/-[a-f0-9]{12}\.zip$/,'-dddddddddddd.zip');
    if (provider==='sm86') {
      const file=path.join(folder,'manifest.json'), manifest=JSON.parse(fs.readFileSync(file,'utf8'));
      manifest.bundle.version='0.4.4'; fs.writeFileSync(file,JSON.stringify(manifest));
      const previous=manifest.files.find(f=>f.path==='version.dll');
      previous.size++; fs.writeFileSync(file,JSON.stringify(manifest));
      assert.equal((await policy.assess(candidate(provider,newTag,newName,'d'.repeat(64)),folder)).issue,'files');
      previous.size--; fs.writeFileSync(file,JSON.stringify(manifest));
    } else {
      for (const name of fs.readdirSync(folder)) fs.renameSync(path.join(folder,name),path.join(folder,name.replace('0.4.3','0.4.4')));
    }
    let row=candidate(provider,newTag,newName,'d'.repeat(63)+(provider==='sm86'?'1':provider==='sm86-complete'?'2':'3'),baseline.size);
    const evidence=await policy.assess(row,folder);
    assert.ok(evidence.members,newName+': '+evidence.issue);
    if (provider==='sm86') {
      const archivePath=path.join(root,newName);
      require('node:child_process').execFileSync('tar.exe',['-cf',archivePath,'--format','zip','--options','zip:compression=store',...fs.readdirSync(folder)],{cwd:folder,windowsHide:true});
      const bytes=fs.readFileSync(archivePath);
      row=candidate(provider,newTag,newName,hash(bytes),bytes.length);
      const lib=new ComponentLibrary(userDataDir), updates=new ComponentUpdates(lib,{fetcher:fetchArchives(new Map([[row.url,bytes]]))});
      await require('../src/core/file-journal').atomicJson(updates.cache,{sourcesVersion:7,candidates:[row],errors:[]});
      const result=await updates.download(row.id,{priority:'github'});
      assert.ok(result.compatibility.gameSelectable,result.compatibility.reason);
      const id=updates.status().candidates[0].pairedPackId;
      assert.ok(runtime.list([result.package]).find(p=>p.id===id)?.packageIds.includes(result.package.id));
      assert.ok((await runtime.prepare([id])).ok);
      const gameDir=path.join(root,'game'),exePath=writePe(path.join(gameDir,'game.exe'),{text:'D3D12CreateDevice'});
      const graphics={buildId:id,srMode:'Auto-PERF',rrMode:'Mixed'};
      const backends=require('../src/core/backend-manager'), request={kind:'enhanced',config:{route,exePath,graphics}};
      const work=async()=>({ok:true,manifest:await backends.install({gameDir,exePath,userDataDir,route,graphics,payloadDir:runtime.payloadDir,
        api:'dxgi',apiLabel:'DirectX 12',bitness:64,gpuName:'NVIDIA GeForce RTX 4070',antiCheatAcknowledged:true,target:{hasNativeDlssFg:true}})});
      const reviews=new ComponentReview(userDataDir),{preview}=await reviews.run(gameDir,request,work);
      assert.deepEqual(preview.conflicts,[]); assert.deepEqual(fs.readdirSync(gameDir),['game.exe']);
      assert.ok((await reviews.run(gameDir,request,work,preview.token)).ok);
      patches.useProfile(path.join(root,'other-profile'));
      assert.equal(require('../src/core/optional-graphics').inspect(gameDir,backends.readManifest(gameDir),userDataDir).providerVersion,'0.4.4');
      patches.useProfile(userDataDir);
      await backends.restore(gameDir);
    } else await patches.save(userDataDir,row,evidence);
    const pack=patches.index(userDataDir).archive.get(route+'/'+row.sha256).pack;
    assert.equal(pack.version,provider==='sm86-delta'?'0.4.4+rtxfg.1':'0.4.4');
    assert.equal(runtime.pack(pack.id).component,route);
    assert.deepEqual(requiredPacks({route,config:{userDataDir,graphics:{buildId:pack.id}}}),[pack.id]);
    for (const f of pack.files) assert.ok(fs.existsSync(path.join(folder,f.archivePath)));
    assert.throws(()=>sm86Pack(route==='sm86'?'sm86-delta':'sm86',pack.id),/路线/);
    assert.ok(!componentCompatibility({component:route,archiveSha256:row.sha256,files:[{rel:row.name,sha256:'0'.repeat(64),size:row.size}]},userDataDir).gameSelectable);
    if (provider==='sm86-delta') {
      const entry=evidence.members.find(m=>m.rel.endsWith('/version.dll'));
      fs.appendFileSync(path.join(folder,entry.rel),'tamper');
      assert.equal((await policy.assess(row,folder)).issue,'signer');
    }
  }
});
test('OptiScaler keeps an unresolved base offline and exposes its exact build after a successful retry',{skip:!fixtures || process.platform!=='win32'},async t=>{
  const root=temp(t),profile=path.join(root,'profile');
  const opti=require('../src/core/optiscaler'), original=opti.releaseFor('0.10.0');
  const archive=fs.readFileSync(path.join(fixtures,path.basename(original.url)));
  // Change only the ZIP comment. The signed host and private runtime remain
  // real. Model the file version of the future signed host at the PE reader.
  const note=Buffer.from('fixture for the next patch');
  assert.equal(archive.readUInt32LE(archive.length-22),0x06054b50);
  archive.writeUInt16LE(note.length,archive.length-2);
  const bytes=Buffer.concat([archive,note]), sha=hash(bytes);
  const row=candidate('optiscaler-presr','payloads','optiscaler-nr-0.10.1-base-'+sha.slice(0,12)+'.zip',sha,bytes.length);
  let baseDownloads=0;
  const lib=new ComponentLibrary(profile);
  const fetcher=async (url,options)=>{
    assert.equal(url,row.url,'no distributor source or private runtime request');
    baseDownloads++;
    return fetchArchives(new Map([[url,bytes]]))(url,options);
  };
  const assembly=require('../src/core/optiscaler-streamline');
  const resolve=assembly.resolveFiles;
  let companionKnown=false;
  t.mock.method(assembly,'resolveFiles',companion=>companionKnown ? resolve(companion) : null);
  const updates=new ComponentUpdates(lib,{fetcher});
  await require('../src/core/file-journal').atomicJson(updates.cache,{sourcesVersion:7,candidates:[row],errors:[]});
  const pe=require('../src/core/pe'), actualVersion=pe.getFileVersion;
  t.mock.method(pe,'getFileVersion',file=>path.basename(file)==='dxgi.dll'?'0.10.1.0':actualVersion(file));
  assert.ok(!opti.availableBuilds(profile).some(b=>b.version==='0.10.1+nf.'+sha));
  const retained=await updates.download(row.id,{priority:'github'});
  assert.ok(!retained.compatibility.gameSelectable); assert.equal(retained.compatibility.reason,policy.reasons.companion);
  assert.ok(!opti.availableBuilds(profile).some(b=>b.version==='0.10.1+nf.'+sha));
  const calls=baseDownloads; companionKnown=true;
  const {RuntimePayload}=require('../src/core/runtime-payload');
  await new RuntimePayload(profile,{legacyRoots:[payload.root],fetcher}).prepare(['sm86-native-fg','sm86-native-streamline']);
  const verified=await updates.download(row.id,{priority:'github'});
  assert.equal(verified.package.id,retained.package.id);
  assert.equal(baseDownloads,calls,'retry reused the verified local ZIP');
  assert.equal(verified.compatibility.gameSelectable,true);
  const build=opti.availableBuilds(profile).find(b=>b.version==='0.10.1+nf.'+sha);
  assert.equal(opti.releaseFor(build.version,profile).sha256,sha);
  assert.equal(updates.status().candidates[0].compatibility.gameSelectable,true);
  assert.throws(()=>opti.releaseFor(build.version,path.join(root,'other')),/核验记录/);
  const base=await opti.ensureOptiScaler(profile,build.version,undefined,{fetcher:()=>assert.fail('verified offline build')});
  assert.ok(fs.existsSync(path.join(base,'OptiScaler/streamline/sl.interposer.dll')));
  patches.useProfile(profile); t.after(()=>patches.useProfile(undefined));
  const gameDir=path.join(root,'game'),exePath=writePe(path.join(gameDir,'game.exe'),{text:'D3D12CreateDevice'});
  const backends=require('../src/core/backend-manager'), requests=new ComponentReview(profile);
  const request={kind:'enhanced',config:{route:'optiscaler',optiVersion:build.version,exePath}};
  const work=async()=>({ok:true,manifest:await backends.install({route:'optiscaler',gameDir,exePath,userDataDir:profile,
    api:'dxgi',apiLabel:'DirectX 12',bitness:64,gpuName:'NVIDIA GeForce RTX 4070',payloadDir:payload.root,
    source:{payload:[]},optiVersion:build.version,optiRoot:base,target:{hasNativeDlssFg:true},antiCheatAcknowledged:true})});
  const {preview}=await requests.run(gameDir,request,work);
  assert.deepEqual(preview.conflicts,[]); assert.deepEqual(fs.readdirSync(gameDir),['game.exe']);
  assert.ok((await requests.run(gameDir,request,work,preview.token)).ok);
  assert.equal(backends.readManifest(gameDir).optiscaler.version,build.version);
  await backends.restore(gameDir);
});
