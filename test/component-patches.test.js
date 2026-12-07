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
  assert.equal(policy.offer({...rows[4],component:'sm86'}),null);
  assert.equal(policy.offer({...rows[5],sha256:'b'.repeat(64)}),null);
  assert.equal(policy.offer(candidate('universal','v1.8.0','MFGUnlocker-v1.8.0.zip',sha)),null);
  assert.equal(policy.offer(candidate('universal','v1.7.3','MFGUnlocker-v1.7.3.zip',sha)),null);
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

const fixtures=process.env.NEURALFRAME_COMPONENT_UPDATE_FIXTURES;
const manager=process.env.NEURALFRAME_RTX_MANAGER_FIXTURES;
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
test('OptiScaler keeps an unresolved base offline and exposes its exact build after a successful retry',{skip:!fixtures || !manager || process.platform!=='win32'},async t=>{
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
  let companionKnown=false,baseDownloads=0;
  const dependency=original.layout.streamline, lib=new ComponentLibrary(profile);
  const source='https://raw.githubusercontent.com/pandaligx/RTX-FG-Manager/main/rust/';
  const fetcher=async (url,options)=>{
    if (url.startsWith(source)) {
      const rel=url.slice(source.length), file=path.join(manager,'rust',rel);
      if (rel==='cloud-catalog.json') {
        const catalog=JSON.parse(fs.readFileSync(file));
        const base=catalog.packages.find(p=>p.sha256===original.sha256);
        catalog.packages.push({...base,version:'0.10.1',archive:row.name,sha256:row.sha256,bytes:row.size});
        return Response.json(catalog);
      }
      if (rel==='assets/runtime-files.json' && !companionKnown) return Response.json([]);
      return new Response(fs.readFileSync(file));
    }
    if (url===row.url) { baseDownloads++; return fetchArchives(new Map([[url,bytes]]))(url,options); }
    assert.equal(url,dependency.url);
    return fetchArchives(new Map([[url,fs.readFileSync(path.join(fixtures,'private-streamline.zip'))]]))(url,options);
  };
  const updates=new ComponentUpdates(lib,{fetcher});
  await require('../src/core/file-journal').atomicJson(updates.cache,{sourcesVersion:7,candidates:[row],errors:[]});
  const pe=require('../src/core/pe'), actualVersion=pe.getFileVersion;
  t.mock.method(pe,'getFileVersion',file=>path.basename(file)==='dxgi.dll'?'0.10.1.0':actualVersion(file));
  assert.ok(!opti.availableBuilds(profile).some(b=>b.label.startsWith('0.10.1')));
  const retained=await updates.download(row.id,{priority:'github'});
  assert.ok(!retained.compatibility.gameSelectable); assert.equal(retained.compatibility.reason,policy.reasons.companion);
  assert.ok(!opti.availableBuilds(profile).some(b=>b.label.startsWith('0.10.1')));
  const calls=baseDownloads; companionKnown=true;
  const verified=await updates.download(row.id,{priority:'github'});
  assert.equal(verified.package.id,retained.package.id);
  assert.equal(baseDownloads,calls,'retry reused the verified local ZIP');
  assert.equal(verified.compatibility.gameSelectable,true);
  const build=opti.availableBuilds(profile).find(b=>b.label.startsWith('0.10.1'));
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
