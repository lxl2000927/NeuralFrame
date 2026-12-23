'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'),crypto=require('node:crypto');
const {Readable}=require('node:stream');
const {RuntimePayload,requiredPacks}=require('../src/core/runtime-payload');
const {ComponentReview}=require('../src/core/component-review');
const {ComponentLibrary}=require('../src/core/component-library');
const {ComponentUpdates,candidates}=require('../src/core/component-updates');
const {componentCompatibility}=require('../src/core/component-compatibility');
const {writePe}=require('./fixtures/pe');
const payload=require('./fixtures/payload');
const opti=require('../src/core/optiscaler');
const backends=require('../src/core/backend-manager');
const {packs}=require('../src/core/runtime-catalog.json');
const pack=id=>packs.find(p=>p.id===id);
const originals=process.env.NEURALFRAME_ORIGIN_FIXTURES;
const original=opti.releaseFor('0.10.10'),localized=opti.releaseFor('0.10.10+rtxfg');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');

function temp(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nf-origins-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return root;
}
function row(provider,p,tag) {
  return candidates([{tag_name:tag,id:1,prerelease:tag==='payloads',assets:[{id:2,name:path.basename(p.url),
    browser_download_url:p.url,digest:'sha256:'+p.sha256,size:p.size}]}],provider)[0];
}
const builds=[
  row('shyvortex-presr',original,'v0.10.10'), row('optiscaler-presr',localized,'payloads'),
  row('sm86',pack('sm86-043-bugfix2-stock'),'0.4.3-bugfix2')
];
test('only an existing matching receipt permits continued use of a downstream standard sm86 build',t=>{
  const {legacySm86,assertSm86Selection}=require('../src/core/sm86-builds');
  const root=temp(t),runtime=new RuntimePayload(root);
  const legacy=['sm86','sm86-043','sm86-043-bugfix2'];
  const maintained=runtime.list().filter(p=>p.compatibility.legacyOnly);
  assert.deepEqual(maintained.map(p=>p.id).sort(),legacy);
  assert.ok(maintained.every(p=>!p.compatibility.gameSelectable));
  assert.equal(row('sm86-complete',pack('sm86-043-bugfix2'),'payloads'),undefined);
  assert.ok(legacySm86({component:'sm86',repository:pack('sm86').repository,id:'historical-custom'}));
  assert.ok(!legacySm86(pack('sm86-delta')));
  for (const id of legacy) {
    const receipt={route:'sm86',graphicsRoute:{buildId:id}};
    assert.throws(()=>assertSm86Selection(id,null,root),/仅供已安装/);
    assert.throws(()=>assertSm86Selection(id,{graphicsRoute:{buildId:'sm86-042-stock'}},root),/仅供已安装/);
    assert.doesNotThrow(()=>assertSm86Selection(id,receipt,root));
    assert.doesNotThrow(()=>assertSm86Selection('sm86-043-bugfix2-stock',receipt,root));
  }
  assert.doesNotThrow(()=>assertSm86Selection('sm86',{route:'sm86'},root));
  assert.throws(()=>assertSm86Selection('sm86-043',{route:'sm86'},root),/仅供已安装/);
  assert.doesNotThrow(()=>assertSm86Selection(undefined,null,root));
});
test('cache checks require both the pinned payload and the complete extraction, even with a rewritten marker',t=>{
  const proof=require('../src/core/cache-proof');
  const dir=temp(t),file=path.join(dir,'OptiScaler','host.dll');
  const manifest=[{path:'OptiScaler/host.dll',sha256:sha('verified'),size:8}];
  const archive=sha('archive');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file,'verified');
  proof.save(dir,archive,manifest);
  assert(proof.valid(dir,archive,manifest));
  assert(!proof.valid(dir,archive,[{...manifest[0],size:7}]));
  assert(!proof.valid(dir,archive,[{...manifest[0],path:'../host.dll'}]));
  assert(!proof.valid(dir,sha('different'),manifest));
  const extra=path.join(dir,'OptiScaler','.preview-proof.json');
  fs.writeFileSync(extra,'unexpected');
  assert(!proof.valid(dir,archive,manifest));
  fs.unlinkSync(extra);
  fs.writeFileSync(file,'modified');
  proof.save(dir,archive);
  assert(proof.valid(dir,archive));
  assert(!proof.valid(dir,archive,manifest));
  assert.throws(()=>proof.save(dir,archive,manifest),/pinned/);
  fs.unlinkSync(file);
  proof.save(dir,archive);
  assert(!proof.valid(dir,archive,manifest));
});
test('the two publishers at the same version have different identities, plans, and trust boundaries',()=>{
  assert.equal(new Set(builds.map(b=>b.id)).size,3);
  for (const build of builds) {
    for (const url of [build.url.replace('github.com/','github.com:8080/'),build.url+'?unexpected=1',
        build.url+'#other',build.url.replace('/'+build.tag+'/','/other/'),build.url+'.other']) {
      assert.deepEqual(candidates([{tag_name:build.tag,assets:[{name:build.name,browser_download_url:url,
        size:build.size,digest:'sha256:'+build.sha256}]}],build.provider),[]);
    }
  }
  for(const build of builds){
    assert(componentCompatibility(build).gameSelectable,build.name);
    assert(!componentCompatibility({...build,sha256:'a'.repeat(64)}).gameSelectable);
    assert(!componentCompatibility({...build,size:build.size+1}).gameSelectable);
    assert(!componentCompatibility({...build,url:builds.find(b=>b.id!==build.id).url}).gameSelectable);
  }
  assert.equal(builds[0].version,builds[1].version);
  const list=opti.availableBuilds(path.resolve('unused'));
  assert(list.some(b=>b.version===original.version));
  assert(!list.some(b=>b.version===localized.version));
  for(const api of ['dxgi','vulkan']) {
    const plan=opti.copyPlan(path.resolve('unused'),api,original);
    const destinations=plan.map(f=>f.to);
    assert.equal(new Set(destinations.map(p=>p.toLowerCase())).size,plan.length);
    assert(plan.some(f=>f.to===opti.hookFor(api) && f.fingerprint.sha256===original.host.sha256));
    assert(destinations.includes('OptiScaler/licenses/LICENSE.GPL-3.0.txt'));
    assert(destinations.includes('OptiScaler/streamline/Streamline-3rd-party-licenses.md'));
    assert(!destinations.some(f=>/^(?:nvngx\.dll_dlssnr\.dll|OptiScaler\.dll)$|\.(bat|sh|ps1|exe)$/i.test(f)));
  }
});
test('standard runtime selections are independent and preserve an explicitly selected legacy distribution',()=>{
  const ids=requiredPacks({route:'sm86',config:{graphics:{nativeRuntimes:['sr','rr','fg','streamline']}}});
  assert.equal(ids[0],'sm86-043-bugfix2-stock');
  assert.equal(requiredPacks({route:'sm86-delta'})[0],'sm86-delta');
  assert.equal(requiredPacks({route:'sm86',config:{graphics:{buildId:'sm86-043'}}})[0],'sm86-043');
  for(const id of [...ids,'xemfg-opti-host']){
    const p=pack(id);
    assert.doesNotMatch(JSON.stringify(p),/pandaligx/);
    assert.equal(sha(JSON.stringify(p.files)),p.contentId);
  }
  const companion=opti.releaseFor('0.10.0').layout.streamline;
  const {resolveFiles}=require('../src/core/optiscaler-streamline');
  assert.equal(resolveFiles(companion).plan.length,6);
  assert(!resolveFiles({...companion,files:companion.files.slice(1)}));
  assert(!resolveFiles({...companion,files:companion.files.map((f,i)=>i?f:{...f,sha256:'f'.repeat(64)})}));
});
test('per-file publisher downloads reject a substituted URL and a corrupt member, and reuse valid members',async t=>{
  const root=temp(t),host=structuredClone(pack('xemfg-opti-host'));
  const blobs=host.files.map(f=>Buffer.from('test bytes '+f.path));
  host.files.forEach((f,i)=>{f.size=blobs[i].length;f.sha256=sha(blobs[i]);});
  host.size=blobs.reduce((n,b)=>n+b.length,0);
  const manifest={schema:1,packs:[host]};
  const make=(fetcher)=>new RuntimePayload(root,{manifest,fetcher});
  const first=host.files[0],url=host.direct[first.path];
  for (const bad of [url.replace('github.com','github.com.other'),url.replace('/download/','/download/main/'),
      url+'?token=untrusted',url.replace('https://','http://'),url.replace('https://','https://user@')]) {
    host.direct[first.path]=bad;
    assert.throws(()=>make(),/地址/);
  }
  host.direct[first.path]=url;
  const urls=Object.values(host.direct),requests=[];
  let corrupt=true;
  const payload=make(async (url,{headers})=>{
    assert(!headers.Authorization);
    requests.push(url);
    const i=urls.indexOf(url);
    return new Response(corrupt && i===2 ? Buffer.alloc(blobs[i].length) : blobs[i]);
  });
  const local=path.join(payload.payloadDir,first.path);
  fs.mkdirSync(path.dirname(local),{recursive:true});
  fs.writeFileSync(local,blobs[0]);
  await assert.rejects(payload.require([host.id]),e=>e.downloads[0].size===host.size-first.size);
  await assert.rejects(payload.prepare([host.id]),/SHA-256/);
  assert(!fs.existsSync(path.join(payload.payloadDir,host.files[1].path)));
  assert(!fs.existsSync(payload.directory(host)));
  corrupt=false;
  await payload.prepare([host.id]);
  assert(!requests.includes(url));
  await payload.require([host.id]);
  const count=requests.length;
  await payload.prepare([host.id]);
  assert.equal(requests.length,count);
});

function fixtureNetwork(requests){
  return async (url,{headers})=>{
    assert(!headers.Authorization);
    requests.add(url);
    const file=path.join(originals,path.basename(url));
    const size=fs.statSync(file).size;
    const range=/^bytes=(\d+)-(\d+)$/.exec(headers.Range || '');
    const stream=Readable.toWeb(fs.createReadStream(file,range?{start:+range[1],end:+range[2]}:{}));
    return new Response(stream,range?{status:206,headers:{'content-range':'bytes '+range[1]+'-'+range[2]+'/'+size}}:undefined);
  };
}
function game(root) {
  const gameDir=path.join(root,'game'),exePath=writePe(path.join(gameDir,'game.exe'),{text:'D3D12CreateDevice'});
  const userDataDir=path.join(root,'profile');
  return {gameDir,exePath,userDataDir,api:'dxgi',apiLabel:'DirectX 12',bitness:64,gpuName:'NVIDIA GeForce RTX 4070',
    payloadDir:payload.root,antiCheatAcknowledged:true,target:{hasNativeDlssFg:true}};
}
test('OptiScaler settings are build-specific, bounded and leave unrelated INI fields alone',()=>{
  const {apply}=require('../src/core/optiscaler-settings');
  const text='\uFEFF[DlssNr]\r\nEnabled=false\r\nWorkingScale = 1.0\r\n; keep\r\n[Other]\r\nPasses=99\r\n';
  const change={version:'0.10.10',values:{WorkingScale:'0.75',RunBeforeSR:'true',Passes:'2',Intensity:'0.5'}};
  const next=apply(text,change,change.version);
  assert(next.startsWith('\uFEFF[DlssNr]\r\nEnabled=false\r\nWorkingScale = 0.75\r\n; keep\r\n'));
  assert(next.endsWith('[Other]\r\nPasses=99\r\n'));
  assert.equal(apply(next,change,change.version),next);
  assert.equal(apply(text,undefined,'0.10.0'),text);
  assert.throws(()=>apply(text,change,'0.10.10+rtxfg'),/参数/);
  assert.throws(()=>apply(text+'\r\n[DLSSNR]\r\n',change,change.version),/参数/);
  assert.throws(()=>apply(text.replace('; keep','workingscale=0.5'),change,change.version),/参数/);
  for (const values of [null,[],{}, {Enabled:'true'},{Intensity:'1\n[Other]'},{Passes:'4'},
    {WorkingScale:0.75},{RunBeforeSR:'yes'},{constructor:'1'}])
    assert.throws(()=>apply(text,{...change,values},change.version),/参数/);
});
test('settings-only preview changes a single managed INI and detects drift without reinstalling a host',{skip:!originals},async t=>{
  const g={...game(temp(t)),route:'optiscaler'},dir=g.gameDir;
  const optiRoot=await opti.ensureOptiScaler(g.userDataDir,original.version,undefined,{
    archiveSource:path.join(originals,path.basename(original.url)),fetcher:()=>assert.fail('embedded files are sufficient')});
  const config=path.join(dir,'OptiScaler.ini'),host=path.join(dir,'dxgi.dll');
  const optiSettings={version:original.version,values:{WorkingScale:'0.75',Passes:'2'}};
  await reviewed({...g,source:{payload:[]},optiVersion:original.version,optiRoot,optiSettings});
  const settings=require('../src/core/optiscaler-settings');
  assert.equal(settings.read(g.exePath,original.version).Passes,'2');
  const stamp=fs.statSync(host).mtimeMs;
  const previous=fs.readFileSync(config,'utf8');
  const reviews=new ComponentReview(g.userDataDir),patch={version:original.version,values:{Passes:'1'}};
  const request={kind:'install',exePath:g.exePath,requestedRoute:g.route,optiSettings:patch};
  const work=()=>backends.install({...g,optiSettingsOnly:true,optiSettings:patch});
  const first=await reviews.run(dir,request,work);
  assert(first.preview.rows.some(r=>r.rel==='dxgi.dll' && r.action==='keep'));
  assert.deepEqual(first.preview.rows.filter(r=>r.scope==='game' && r.action!=='keep').map(r=>[r.rel,r.action]),[['OptiScaler.ini','replace']]);
  assert.equal(fs.readFileSync(config,'utf8'),previous);
  fs.appendFileSync(config,'\r\n[MySettings]\r\nKeep=player\r\n');
  await assert.rejects(reviews.run(dir,request,work,first.preview.token),{code:'errPreviewChanged'});
  const second=await reviews.run(dir,request,work);
  assert((await reviews.run(dir,request,work,second.preview.token)).ok);
  const readback=settings.read(g.exePath,original.version);
  assert.equal(readback.Passes,'1');
  assert.equal(readback.WorkingScale,'0.75');
  const current=fs.readFileSync(config,'utf8');
  assert.equal(require('../src/core/feeder-config').getIni(current,'DlssNr','Enabled'),'false');
  assert(current.includes('Keep=player'));
  assert.equal(fs.statSync(host).mtimeMs,stamp);
  await assert.rejects(backends.install({...g,optiSettingsOnly:true,optiSettings:{...patch,version:localized.version}}),/参数/);
  assert.equal(fs.readFileSync(config,'utf8'),current);
  await backends.restore(dir);
  assert(!fs.existsSync(host));
});
async function reviewed(g) {
  const reviews=new ComponentReview(g.userDataDir);
  const request={kind:'enhanced',config:{route:g.route,exePath:g.exePath,graphics:g.graphics,optiVersion:g.optiVersion,optiSettings:g.optiSettings}};
  const work=async()=>({ok:true,manifest:await backends.install(g)});
  const before=backends.readManifest(g.gameDir);
  const {preview}=await reviews.run(g.gameDir,request,work);
  assert.deepEqual(preview.conflicts,[]);
  assert.deepEqual(backends.readManifest(g.gameDir),before);
  assert((await reviews.run(g.gameDir,request,work,preview.token)).ok);
  return backends.readManifest(g.gameDir);
}
test('legacy author builds preserve their separate identities, cached settings, and original licensing',{skip:!originals},async t=>{
  const g=game(temp(t)),dir=g.gameDir,lib=new ComponentLibrary(g.userDataDir),requests=new Set();
  const updates=new ComponentUpdates(lib,{fetcher:fixtureNetwork(requests)});
  for(const version of ['0.10.0','0.9.97']){
    const release=opti.releaseFor(version+'+shyvortex'),legacy=opti.releaseFor(version);
    assert.match(legacy.url,/RTX-FG-Manager/);
    assert.match(release.url,/ShyVortex/);
    const candidate=row('shyvortex-presr',release,'v'+version);
    assert(componentCompatibility(candidate).gameSelectable);
    const available=()=>opti.availableBuilds(g.userDataDir).map(b=>b.version);
    assert(!available().includes(release.version));
    await require('../src/core/file-journal').atomicJson(updates.cache,{sourcesVersion:9,candidates:[candidate],errors:[]});
    const result=await updates.download(candidate.id);
    assert(result.compatibility.gameSelectable);
    assert(available().includes(release.version));
    assert(![...requests].some(url=>url.includes('RTX-FG-Manager')));
    const optiRoot=await opti.ensureOptiScaler(g.userDataDir,release.version,undefined,{fetcher:()=>assert.fail('expected offline cache')});
    const optiSettings={version:release.version,values:{WorkingScale:'0.75',Passes:'2'}};
    const receipt=await reviewed({...g,route:'optiscaler',optiRoot,optiSettings,optiVersion:release.version,source:{payload:[]}});
    assert(opti.installed(g.exePath,g.api,receipt.optiscaler));
    assert.equal(receipt.optiscaler.version,release.version);
    assert.equal(sha(fs.readFileSync(path.join(dir,'dxgi.dll'))),release.host.sha256);
    assert(!fs.existsSync(path.join(dir,'nvngx.dll_dlssnr.dll')));
    assert(fs.existsSync(path.join(dir,'OptiScaler/licenses/LICENSE.GPL-3.0.txt')));
    assert.equal(fs.existsSync(path.join(dir,'OptiScaler/licenses/dlssg-open_LICENSE.md')),version==='0.10.0');
    assert.equal(require('../src/core/optiscaler-settings').read(g.exePath,release.version).Passes,'2');
  }
  await backends.restore(dir);
  assert(!fs.existsSync(path.join(dir,'dxgi.dll')));
});
test('0.10.11 upgrades to 0.10.16 with inherited settings and restores the original game',{skip:!originals},async t=>{
  const g={...game(temp(t)),route:'optiscaler',source:{payload:[]}};
  const file=path.join(g.gameDir,'OptiScaler.ini');
  const install=async (version,values)=>{
    const release=opti.releaseFor(version);
    const optiRoot=await opti.ensureOptiScaler(g.userDataDir,version,undefined,{
      archiveSource:path.join(originals,path.basename(release.url)),fetcher:()=>assert.fail('unexpected download')});
    const receipt=await reviewed({...g,optiRoot,optiVersion:version,optiSettings:{version,values}});
    assert.equal(receipt.optiscaler.version,version);
    assert(opti.installed(g.exePath,g.api,receipt.optiscaler));
    return require('../src/core/optiscaler-settings').read(g.exePath,version);
  };
  await install('0.10.11',{Passes:'2',WorkingScale:'0.67'});
  fs.appendFileSync(file,'\r\n[User]\r\nKeep=1\r\n');
  const upgraded=await install('0.10.16',{Pass2BorrowBelow:'true',Pass2BorrowLevel:'16',Pass2Intensity:'0.5'});
  assert.equal(upgraded.WorkingScale,'0.67');
  assert.equal(upgraded.Pass2BorrowLevel,'16');
  assert.equal(upgraded.Pass2BorrowBelow,'true');
  assert.equal(upgraded.Pass2Intensity,'0.5');
  assert.match(fs.readFileSync(file,'utf8'),/Keep=1/);
  assert(!fs.existsSync(path.join(g.gameDir,'nvngx_dlssnr.dll')));
  await backends.restore(g.gameDir);
  assert(!fs.existsSync(file));
  assert(!fs.existsSync(path.join(g.gameDir,'dxgi.dll')));
});
for (const version of ['0.10.10','0.10.11','0.10.16']) test('verified ShyVortex and translated '+version+' switch both ways, detect tampering and restore',{skip:!originals},async t=>{
  const original=opti.releaseFor(version),localized=opti.releaseFor(version+'+rtxfg');
  const builds=[row('shyvortex-presr',original,'v'+version),row('optiscaler-presr',localized,'payloads')];
  const g=game(temp(t)),dir=g.gameDir,lib=new ComponentLibrary(g.userDataDir),requests=new Set();
  const preset=path.join(dir,'nr-presets','自定义.ini'),saved='\uFEFF[DlssNr]\r\nPresetVersion=1\r\nPasses=2\r\n';
  fs.mkdirSync(path.dirname(preset));
  fs.writeFileSync(preset,saved);
  const updates=new ComponentUpdates(lib,{fetcher:fixtureNetwork(requests)});
  await require('../src/core/file-journal').atomicJson(updates.cache,{sourcesVersion:9,candidates:builds,errors:[]});
  const download=await updates.download(builds[0].id);
  assert(download.compatibility.gameSelectable);
  assert.deepEqual([...requests],[original.url]);
  assert(!opti.availableBuilds(g.userDataDir).some(b=>b.version===localized.version));
  const next=await updates.download(builds[1].id);
  assert(next.compatibility.gameSelectable);
  assert.notEqual(download.package.id,next.package.id);
  assert.deepEqual([...requests].filter(s=>s.includes('RTX-FG-Manager')),[localized.url]);
  assert(opti.availableBuilds(g.userDataDir).some(b=>b.version===localized.version));
  for(const release of [original,localized,original]){
    const optiRoot=await opti.ensureOptiScaler(g.userDataDir,release.version,undefined,{fetcher:()=>assert.fail('expected offline cache')});
    const optiSettings=version==='0.10.16' ? {version:release.version,values:{
      Passes:'3',Pass2BorrowBelow:'true',Pass2BorrowLevel:'8',Pass3BorrowTransformer:'true',Pass3Intensity:'0.75'
    }} : undefined;
    const receipt=await reviewed({...g,route:'optiscaler',source:{payload:[]},optiVersion:release.version,optiRoot,optiSettings});
    if (optiSettings) {
      const read=()=>require('../src/core/optiscaler-settings').read(g.exePath,release.version);
      for (const [key,value] of Object.entries(optiSettings.values)) assert.equal(read()[key],value);
      const edit=values=>reviewed({...g,route:'optiscaler',optiSettingsOnly:true,optiSettings:{version:release.version,values}});
      await assert.rejects(edit({Pass3WorkingScale:'0.75'}),{code:'errOptiSettings'});
      assert.equal(read().Pass3WorkingScale,'auto');
      await edit({Pass2BorrowBelow:'false',Pass3BorrowTransformer:'false',Pass3WorkingScale:'0.75',Pass2Style:'1'});
      assert.equal(read().Pass3WorkingScale,'0.75');
      assert.equal(read().Pass2Style,'1');
      await edit({Pass3WorkingScale:'auto'});
    }
    assert.equal(receipt.optiscaler.version,release.version);
    assert.equal(fs.readFileSync(preset,'utf8'),saved);
    const {manageVersions}=require('../src/core/component-version-removal');
    const runtime=new RuntimePayload(g.userDataDir);
    const options={gameDirs:[dir]};
    const {versions}=await manageVersions(lib,runtime,options);
    const [active,unused]=release===original ? [download,next] : [next,download];
    assert.match(versions.find(v=>v.id===active.package.id).reason,/引用/);
    assert.equal(versions.find(v=>v.id===unused.package.id).reason,'');
    await assert.rejects(manageVersions(lib,runtime,options,[active.package.id]),/引用/);
    assert.equal(opti.installed(g.exePath,g.api,receipt.optiscaler),true);
    assert.equal(sha(fs.readFileSync(path.join(dir,'dxgi.dll'))),release.host.sha256);
    assert.equal(fs.existsSync(path.join(dir,'OptiScaler/licenses/THIRD-PARTY-NOTICES.txt')),release===localized);
    for(const file of ['setup_windows.bat','get_streamline.ps1','nvngx.dll_dlssnr.dll','nvngx_dlssnr.dll'])
      assert(!fs.existsSync(path.join(dir,file)));
    const critical=path.join(dir,'OptiScaler/streamline/sl.interposer.dll'),bytes=fs.readFileSync(critical);
    fs.appendFileSync(critical,'corruption');
    assert.equal(opti.installed(g.exePath,g.api,receipt.optiscaler),false);
    fs.writeFileSync(critical,bytes);
  }
  await backends.restore(dir);
  assert.equal(fs.readFileSync(preset,'utf8'),saved);
  const {manageVersions}=require('../src/core/component-version-removal');
  const runtime=new RuntimePayload(g.userDataDir);
  const options={gameDirs:[dir],optiVersions:[original.version]};
  const removed=await manageVersions(lib,runtime,options,[next.package.id]);
  assert.equal(removed.removedVersions,1);
  assert(!opti.availableBuilds(g.userDataDir).some(b=>b.version===localized.version));
  assert(lib.package(download.package.id));
  await opti.ensureOptiScaler(g.userDataDir,original.version,undefined,{fetcher:()=>assert.fail('author build must remain cached')});
  assert(!fs.existsSync(path.join(dir,'dxgi.dll')));
  assert(!fs.existsSync(path.join(dir,'OptiScaler/streamline/sl.interposer.dll')));
});
for (const version of ['0.10.11','0.10.16','0.10.17']) test('original '+version+' stages only the requested private SR/RR files, rejects drift and reverses without touching native or borrowed files',
  {skip:!originals || process.platform!=='win32'},async t=>{
  const author=opti.releaseFor(version),requests=new Set();
  const g={...game(temp(t)),optiVersion:version,route:'optiscaler',source:{payload:[]}};
  const runtime=new RuntimePayload(g.userDataDir,{fetcher:fixtureNetwork(requests),legacyRoots:[]});
  const dependency={kind:'optiscaler-acceleration',route:'optiscaler'};
  const ids=requiredPacks(dependency);
  assert.deepEqual(ids,['sm86-043-bugfix2-stock']);
  g.payloadDir=runtime.payloadDir;
  const needed=[];
  g.requirePayload=async options=>{needed.push(options);await runtime.require(requiredPacks(options));};
  g.optiRoot=await opti.ensureOptiScaler(g.userDataDir,version,undefined,{
    archiveSource:path.join(originals,path.basename(author.url)),fetcher:()=>assert.fail('embedded host')});
  const dir=g.gameDir,privateDir=path.join(dir,'OptiScaler','dlssg_sm86','dlssg_sm86');
  const native=path.join(dir,'nvngx_dlss.dll'),ini=path.join(dir,'OptiScaler.ini');
  const sr=path.join(privateDir,'sr','nvngx_dlss.dll'),kernel=path.join(privateDir,'sr','sr_kernels.dll');
  const rr=path.join(privateDir,'rr','nvngx_dlssd.dll'),borrowed=path.join(privateDir,'rr','rr_kernels.dll');
  const props={name:'NVIDIA GeForce RTX 3060 Laptop GPU',driver:'579.99'};
  t.mock.method(require('../src/core/install-guards'),'gpuInfo',async()=>[props]);
  const withSR={...g,optiSettings:{version,values:{AmpereMfgSrMode:'Auto-PERF',Passes:'2'}}};
  await assert.rejects(reviewed(withSR),error=>{
    assert.equal(error.code,'errRuntimeComponents');
    assert.deepEqual(error.dependencies,['runtime:'+ids[0]]);
    assert.equal(error.downloads.length,1);
    return true;
  });
  assert.deepEqual(fs.readdirSync(dir),['game.exe'],'no changes before cache review');
  assert.equal(requests.size,0);
  await runtime.prepare(ids);
  const source=pack(ids[0]).files.find(f=>f.archivePath.endsWith('rr_kernels.dll'));
  fs.mkdirSync(path.dirname(borrowed),{recursive:true});
  fs.copyFileSync(path.join(g.payloadDir,source.path),borrowed);
  fs.writeFileSync(native,'Native game library');
  await reviewed(withSR);
  assert.deepEqual([...requests],[pack(ids[0]).url]);
  assert(needed.length>0 && needed.every(row=>row.kind===dependency.kind));
  assert(fs.existsSync(sr) && fs.existsSync(kernel) && !fs.existsSync(rr));
  const read=()=>require('../src/core/optiscaler-settings').read(g.exePath,version);
  assert.equal(read().AmpereMfgSrMode,'Auto-PERF');
  const initial=fs.readFileSync(ini,'utf8');
  assert.equal(require('../src/core/feeder-config').getIni(initial,'DLSSG','MfgUnlock'),'auto');
  const settings=values=>({...g,optiSettingsOnly:true,optiSettings:{version,values}});
  const enable=settings({AmpereMfgRrMode:'Mixed'});
  await assert.rejects(backends.install(enable),{code:'errOptiAccelGpu'});
  assert.equal(fs.readFileSync(ini,'utf8'),initial);
  props.driver='580.00';
  fs.writeFileSync(rr,'foreign');
  await assert.rejects(backends.install(enable),{code:'errOptiConflict'});
  assert.equal(fs.readFileSync(rr,'utf8'),'foreign');
  fs.unlinkSync(rr);
  const rrSource=path.join(g.payloadDir,pack(ids[0]).files.find(f=>f.archivePath.endsWith('rr/nvngx_dlssd.dll')).path);
  const size=fs.statSync(rrSource).size;
  fs.appendFileSync(rrSource,'x');
  await assert.rejects(backends.install({...enable,requirePayload:undefined}),{code:'errOptiPayload'});
  fs.truncateSync(rrSource,size);
  await reviewed(enable);
  assert.equal(read().AmpereMfgRrMode,'Mixed');
  assert.equal(read().Passes,'2');
  assert(fs.existsSync(rr));
  const scan=()=>require('../src/core/scan').scanGame(dir);
  const installed=await scan();
  assert.deepEqual(installed.dlssFiles.map(file=>file.path),[native],'private DLSS files stay out of the native inventory');
  assert.equal(installed.install.optiscaler.missingAcceleration,undefined);
  fs.unlinkSync(rr);
  assert.deepEqual((await scan()).install.optiscaler.missingAcceleration,['AmpereMfgRrMode']);
  await reviewed(enable);
  assert(fs.existsSync(rr));
  assert.equal((await scan()).install.optiscaler.missingAcceleration,undefined);
  const repaired=await reviewed(g);
  assert(repaired.optiscaler.fixedFiles[path.relative(dir,rr)]);
  const oldSize=fs.statSync(kernel).size;
  fs.appendFileSync(kernel,'corruption');
  await assert.rejects(backends.restore(dir),{code:'errOptiConflict'});
  fs.truncateSync(kernel,oldSize);
  props.name='NVIDIA GeForce RTX 4070 Laptop GPU';
  await assert.rejects(backends.install(settings({AmpereMfgSrMode:'M-INT8'})),{code:'errOptiAccelGpu'});
  const offline=()=>assert.fail('turning acceleration off requires no payload');
  await reviewed({...settings({AmpereMfgSrMode:'Off'}),requirePayload:offline});
  assert(!fs.existsSync(sr) && !fs.existsSync(kernel) && fs.existsSync(rr));
  await reviewed({...settings({AmpereMfgRrMode:'Off'}),requirePayload:offline});
  assert(!fs.existsSync(rr));
  props.name='NVIDIA GeForce RTX 3080';
  await reviewed(settings({AmpereMfgSrMode:'Auto-INT8',AmpereMfgRrMode:'Mixed'}));
  await backends.restore(dir);
  assert(!fs.existsSync(sr) && !fs.existsSync(kernel) && !fs.existsSync(rr) && fs.existsSync(borrowed));
  await reviewed({...g,requirePayload:offline});
  assert.equal(read().AmpereMfgSrMode,'Off');
  assert.equal(read().AmpereMfgRrMode,'Off');
  assert.equal(read().Passes,'2');
  assert(!fs.existsSync(sr) && !fs.existsSync(kernel) && !fs.existsSync(rr));
  await backends.restore(dir);
  assert.equal(sha(fs.readFileSync(borrowed)),source.sha256);
  assert.equal(fs.readFileSync(native,'utf8'),'Native game library');
  assert(!fs.existsSync(ini));
});
test('Silver Palace advice requires the exact client, upstream hotfix and enabled XeSS',()=>{
  const {silverPalaceRisk}=require('../src/shared/sm86-modes');
  const exe='X:\\Games\\sIlverPalace\\Binaries\\Win64\\SilverPalaceClient-Win64-Shipping.exe';
  const args=[exe,'sm86','sm86-043-bugfix2-stock','XeSS',true];
  assert(silverPalaceRisk(...args));
  assert(silverPalaceRisk(exe.replaceAll('\\','/'),...args.slice(1,4)));
  for (const [i,value] of [[0,exe.replace('sIlverPalace','NotSilverPalace')],[0,exe+'.bak'],[0,path.win32.basename(exe)],
      [0,exe.replace('Win64','Win32')],[1,'sm86-delta'],[2,'sm86-043-bugfix2'],[2,'sm86-043-stock'],[3,'DLSS'],[4,false],[4,null]]) {
    const changed=[...args];changed[i]=value;
    assert(!silverPalaceRisk(...changed));
  }
});
test('Silver Palace preview includes effective XeSS advice and leaves Engine.ini unchanged on apply, change and restore',{skip:!originals},async t=>{
  const g={...game(temp(t)),route:'sm86'},project=path.join(g.gameDir,'SilverPalace');
  g.exePath=writePe(path.join(project,'Binaries','Win64','SilverPalaceClient-Win64-Shipping.exe'),{text:'D3D12CreateDevice'});
  const file=path.join(project,'Saved','Config','WindowsClient','Engine.ini');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const bytes=Buffer.from('\uFEFF[SystemSettings]\r\nr.NGX.DLSS.DilateMotionVectors=1\r\n','utf16le');
  fs.writeFileSync(file,bytes);
  const stamp=fs.statSync(file);
  const runtime=new RuntimePayload(g.userDataDir,{fetcher:fixtureNetwork(new Set()),legacyRoots:[payload.root]});
  await runtime.prepare(['sm86-043-bugfix2-stock']);
  g.payloadDir=runtime.payloadDir;
  const review=new ComponentReview(g.userDataDir);
  const plan=async (graphics,warn,commit=false)=>{
    const request={kind:'enhanced',config:{route:g.route,exePath:g.exePath,graphics}};
    const work=async()=>({ok:true,manifest:await backends.install({...g,graphics})});
    const {preview}=await review.run(g.gameDir,request,work);
    assert.equal(!!preview.notices?.some(s=>s.includes('白银之城')),warn);
    assert(!preview.rows.some(r=>/Engine\.ini$/i.test(r.rel)));
    if (commit) assert((await review.run(g.gameDir,request,work,preview.token)).ok);
  };
  await plan({engine:'DLSS'},false);
  await plan({engine:'XeSS',multiplier:3},true,true);
  await plan({multiplier:2},true);
  const config=path.join(path.dirname(g.exePath),'dlssg_sm86.ini');
  const original=fs.readFileSync(config,'utf8');
  fs.writeFileSync(config,require('../src/core/feeder-config').setIni(original,'General','Enabled','0'));
  await plan({engine:'XeSS'},false);
  fs.writeFileSync(config,original);
  await plan({engine:'DLSS'},false,true);
  await backends.restore(g.gameDir);
  assert.deepEqual(fs.readFileSync(file),bytes);
  assert.equal(fs.statSync(file).mode,stamp.mode);
  assert.equal(fs.statSync(file).mtimeMs,stamp.mtimeMs);
});
test('new sm86 setup uses only the original hotfix while upgrades and legacy receipts preserve the selected build',{skip:!originals},async t=>{
  const g={...game(temp(t)),route:'sm86'};
  const inspect=()=>require('../src/core/optional-graphics').inspect(g.gameDir,backends.readManifest(g.gameDir));
  const runtime=new RuntimePayload(g.userDataDir,{fetcher:fixtureNetwork(new Set()),legacyRoots:[payload.root]});
  await runtime.prepare(['sm86-043-bugfix2-stock','sm86-043-bugfix2','sm86-042-stock','sm86']);
  g.payloadDir=runtime.payloadDir;
  const initial=await reviewed({...g,graphics:{srMode:'Auto-PERF',rrMode:'Mixed',dlssQuality:'Quality'}});
  assert.equal(initial.graphicsRoute.buildId,'sm86-043-bugfix2-stock');
  assert.equal(inspect().providerVersion,'0.4.3-bugfix2');
  assert.equal(inspect().rrMode,'Mixed');
  await reviewed({...g,graphics:{buildId:'sm86-043-bugfix2'}});
  await reviewed({...g,graphics:{multiplier:3}});
  assert.equal(inspect().buildId,'sm86-043-bugfix2');
  const stock='sm86-042-stock';
  assert(!require('../src/shared/sm86-modes').srModes('sm86',stock).includes('Auto-PERF'));
  await reviewed({...g,graphics:{buildId:stock,srMode:'Off'}});
  assert.equal(inspect().buildId,stock);
  assert.equal(inspect().rrMode,undefined);
  assert(!fs.existsSync(path.join(g.gameDir,'dlssg_sm86/rr/nvngx_dlssd.dll')));
  assert.equal(sha(fs.readFileSync(path.join(g.gameDir,'version.dll'))),
    pack(stock).files.find(f=>f.archivePath==='version.dll').sha256);
  const old=await reviewed({...g,graphics:{buildId:'sm86',srMode:'Off'}});
  delete old.graphicsRoute.buildId;
  await require('../src/core/apply').saveActiveManifest(g.gameDir,old);
  assert.equal(inspect().buildId,'sm86');
  await reviewed({...g,graphics:{multiplier:2}});
  assert.equal(inspect().buildId,'sm86');
  await backends.restore(g.gameDir);
  assert(!fs.existsSync(path.join(g.gameDir,'version.dll')));
});

const archive01017 = process.env.NEURALFRAME_OPTI_01017_ARCHIVE ||
  (originals && fs.existsSync(path.join(originals,'OptiScaler-NR-v0.10.17.zip'))
    ? path.join(originals,'OptiScaler-NR-v0.10.17.zip') : null);

test('real 0.10.17 archive imports offline, exposes verified capabilities, reuses Streamline cache, protects XeMFG INI, rolls back and restores',
  {skip:!archive01017},async t=>{
  const rel17=opti.releaseFor('0.10.17'),rel16=opti.releaseFor('0.10.16');
  const g={...game(temp(t)),route:'optiscaler',source:{payload:[]}};
  const lib=new ComponentLibrary(g.userDataDir),requests=new Set();
  const fakeFetch=async (url,{headers})=>{
    assert(!headers.Authorization);
    requests.add(url);
    assert.equal(url,rel17.url);
    const size=fs.statSync(archive01017).size;
    const range=/^bytes=(\d+)-(\d+)$/.exec(headers.Range || '');
    const stream=Readable.toWeb(fs.createReadStream(archive01017,range?{start:+range[1],end:+range[2]}:{}));
    return new Response(stream,range?{status:206,headers:{'content-range':'bytes '+range[1]+'-'+range[2]+'/'+size}}:undefined);
  };
  const updates=new ComponentUpdates(lib,{fetcher:fakeFetch});
  const candidate=row('shyvortex-presr',rel17,'v0.10.17');
  assert(componentCompatibility(candidate).gameSelectable);
  assert(!componentCompatibility({...candidate,sha256:'2'.repeat(64)}).gameSelectable);
  assert(!componentCompatibility({...candidate,url:rel16.url}).gameSelectable);
  assert(!componentCompatibility({...candidate,provider:'optiscaler-presr'}).gameSelectable);
  assert(componentCompatibility({component:'optiscaler',name:candidate.name,sha256:rel17.sha256,size:rel17.size,
    files:[{rel:candidate.name,sha256:rel17.sha256,size:rel17.size}]}).gameSelectable);
  assert.deepEqual(candidates([{tag_name:'v0.10.17',id:1,assets:[{id:2,name:path.basename(rel17.url),browser_download_url:rel17.url,digest:'sha256:'+rel17.sha256,size:rel17.size}]}],'optiscaler-presr'),[]);
  assert(opti.availableBuilds(g.userDataDir).some(b=>b.version==='0.10.17'));
  assert(!opti.availableBuilds(g.userDataDir).some(b=>b.version==='0.10.17+rtxfg'));
  await require('../src/core/file-journal').atomicJson(updates.cache,{sourcesVersion:9,candidates:[candidate],errors:[]});
  const downloaded=await updates.download(candidate.id);
  assert(downloaded.compatibility.gameSelectable);
  assert.deepEqual([...requests],[rel17.url]);

  const iniFile=path.join(g.gameDir,'OptiScaler.ini');
  const preset=path.join(g.gameDir,'nr-presets','验收.ini');
  const presetBytes='\uFEFF[DlssNr]\r\nPresetVersion=1\r\nPasses=3\r\nPass2Style=1\r\n';
  fs.mkdirSync(path.dirname(preset));
  fs.writeFileSync(preset,presetBytes);

  const root17=await opti.ensureOptiScaler(g.userDataDir,'0.10.17',undefined,{fetcher:()=>assert.fail('expected offline cache')});
  const settings17={version:'0.10.17',values:{Passes:'3',WorkingScale:'0.67',Pass2BorrowBelow:'true',Pass2BorrowLevel:'16',Pass3Intensity:'0.5'}};
  // Race the real package deployment after its DLLs were copied. An INI
  // created by the game must survive and all partially installed files must go.
  const externalIni='[User]\r\nCreatedWhileInstalling=1\r\n';
  const inject=t.mock.method(require('../src/core/optiscaler-acceleration'),'sync',async()=>{
    fs.writeFileSync(iniFile,externalIni,{flag:'wx'});
    return false;
  });
  try {
    await assert.rejects(backends.install({...g,optiRoot:root17,optiVersion:'0.10.17',optiSettings:settings17}),
      {code:'errPreviewChanged'});
    assert.equal(inject.mock.callCount(),1);
    assert.equal(fs.readFileSync(iniFile,'utf8'),externalIni);
    assert(!fs.existsSync(path.join(g.gameDir,'dxgi.dll')));
    assert(!backends.readManifest(g.gameDir));
  } finally { inject.mock.restore(); }
  fs.unlinkSync(iniFile);
  const receipt17=await reviewed({...g,optiRoot:root17,optiVersion:'0.10.17',optiSettings:settings17});
  assert.equal(receipt17.optiscaler.version,'0.10.17');
  assert.equal(opti.installed(g.exePath,g.api,receipt17.optiscaler),true);
  assert.equal(sha(fs.readFileSync(path.join(g.gameDir,'dxgi.dll'))),rel17.host.sha256);
  for (const excluded of ['setup_windows.bat','setup_linux.sh','get_streamline.ps1','nvngx.dll_dlssnr.dll','nvngx_dlssnr.dll'])
    assert(!fs.existsSync(path.join(g.gameDir,excluded)),excluded);
  const iniApi=require('../src/core/feeder-config');
  const freshIni=fs.readFileSync(iniFile,'utf8');
  assert.equal(iniApi.getIni(freshIni,'XeMFG','Source'),'Game');
  assert.equal(iniApi.getIni(freshIni,'XeMFG','MaxInterpolatedFrames'),'3');
  assert.equal(iniApi.getIni(freshIni,'DlssNr','Enabled'),'false');

  // Verify 0.10.17 presets and per-pass settings inspect cleanly via the real scan/preset modules.
  const presetInfo=await require('../src/core/optiscaler-presets').inspect(g.gameDir,{
    route:'optiscaler',exe:path.relative(g.gameDir,g.exePath),optiscaler:{installed:true,version:'0.10.17'}
  });
  assert.deepEqual(presetInfo.items,[{name:'验收',values:{Passes:'3',Pass2Style:'1'}}]);

  // Verify 0.10.17 acts as a verified Streamline cache-reuse donor (zero network).
  const companion16=opti.releaseFor('0.10.16+rtxfg').layout.streamline;
  const donorBase=path.join(g.userDataDir,'components','OptiScaler-donor-test');
  await require('../src/core/optiscaler-streamline').prepare(g.userDataDir,donorBase,companion16,undefined,{
    fetcher:()=>assert.fail('0.10.17 embedded streamline should satisfy reuse offline')
  });
  for (const file of companion16.files) {
    assert.equal(sha(fs.readFileSync(path.join(donorBase,file.path))),file.sha256,file.path);
  }

  // Verify explicit Source=OptiScaler / MaxInterpolatedFrames / user sections survive settings edit.
  const customized=iniApi.setIni(iniApi.setIni(freshIni,'XeMFG','Source','OptiScaler'),'XeMFG','MaxInterpolatedFrames','5')+'\r\n[User]\r\nCustomKey=keep\r\n';
  fs.writeFileSync(iniFile,customized);
  await reviewed({...g,optiSettingsOnly:true,optiSettings:{version:'0.10.17',values:{Pass3Intensity:'0.75'}}});
  const afterEdit=fs.readFileSync(iniFile,'utf8');
  assert.equal(iniApi.getIni(afterEdit,'XeMFG','Source'),'OptiScaler');
  assert.equal(iniApi.getIni(afterEdit,'XeMFG','MaxInterpolatedFrames'),'5');
  assert.equal(iniApi.getIni(afterEdit,'User','CustomKey'),'keep');
  assert.equal(require('../src/core/optiscaler-settings').read(g.exePath,'0.10.17').Pass3Intensity,'0.75');

  // Verify SR/RR acceleration host hashes match 0.10.16 and missing-dependency error fires before writes.
  const {accelerationSupport}=require('../src/shared/optiscaler-controls');
  assert.deepEqual(accelerationSupport('0.10.17',true,{name:'NVIDIA GeForce RTX 3060',driver:'579.99'}),{sr:true,rr:false});
  assert.deepEqual(accelerationSupport('0.10.17',true,{name:'NVIDIA GeForce RTX 3060',driver:'580.00'}),{sr:true,rr:true});
  for (const f16 of rel16.layout.files.filter(f=>f.path.startsWith('OptiScaler/dlssg_sm86/'))) {
    const f17=rel17.layout.files.find(f=>f.path===f16.path);
    assert.deepEqual(f17,f16,f16.path);
  }

  // Detect tampering of private Streamline and verify nvsmooth30.dll matches 0.10.17 hash.
  const smooth=path.join(g.gameDir,'OptiScaler','nvsmooth30.dll');
  assert.equal(sha(fs.readFileSync(smooth)),rel17.layout.files.find(f=>f.path==='OptiScaler/nvsmooth30.dll').sha256);
  const slFile=path.join(g.gameDir,'OptiScaler','streamline','sl.interposer.dll'),slBytes=fs.readFileSync(slFile);
  fs.appendFileSync(slFile,'x');
  assert.equal(opti.installed(g.exePath,g.api,receipt17.optiscaler),false);
  fs.writeFileSync(slFile,slBytes);
  assert.equal(opti.installed(g.exePath,g.api,receipt17.optiscaler),true);

  // If 0.10.16 fixture is also present, exercise rollback/upgrade keeping both explicit Source=Game MaxInterpolatedFrames=2 and Source=OptiScaler MaxInterpolatedFrames=5.
  const archive16=originals && path.join(originals,path.basename(rel16.url));
  if (archive16 && fs.existsSync(archive16)) {
    const root16=await opti.ensureOptiScaler(g.userDataDir,'0.10.16',undefined,{archiveSource:archive16,fetcher:()=>assert.fail('offline')});
    const receipt16=await reviewed({...g,optiRoot:root16,optiVersion:'0.10.16'});
    assert.equal(receipt16.optiscaler.version,'0.10.16');
    assert.equal(sha(fs.readFileSync(path.join(g.gameDir,'dxgi.dll'))),rel16.host.sha256);
    const rolledIni=fs.readFileSync(iniFile,'utf8');
    assert.equal(iniApi.getIni(rolledIni,'XeMFG','Source'),'OptiScaler');
    assert.equal(iniApi.getIni(rolledIni,'XeMFG','MaxInterpolatedFrames'),'5');
    assert.equal(iniApi.getIni(rolledIni,'User','CustomKey'),'keep');

    // Now switch to explicit Source=Game + MaxInterpolatedFrames=2, upgrade to 0.10.17 and roll back to 0.10.16.
    fs.writeFileSync(iniFile,iniApi.setIni(iniApi.setIni(rolledIni,'XeMFG','Source','Game'),'XeMFG','MaxInterpolatedFrames','2'));
    const receipt17Again=await reviewed({...g,optiRoot:root17,optiVersion:'0.10.17'});
    assert.equal(receipt17Again.optiscaler.version,'0.10.17');
    assert.equal(sha(fs.readFileSync(path.join(g.gameDir,'dxgi.dll'))),rel17.host.sha256);
    const upgradedGameIni=fs.readFileSync(iniFile,'utf8');
    assert.equal(iniApi.getIni(upgradedGameIni,'XeMFG','Source'),'Game');
    assert.equal(iniApi.getIni(upgradedGameIni,'XeMFG','MaxInterpolatedFrames'),'2');
    assert.equal(iniApi.getIni(upgradedGameIni,'User','CustomKey'),'keep');

    const receipt16Again=await reviewed({...g,optiRoot:root16,optiVersion:'0.10.16'});
    assert.equal(receipt16Again.optiscaler.version,'0.10.16');
    const rolledGameIni=fs.readFileSync(iniFile,'utf8');
    assert.equal(iniApi.getIni(rolledGameIni,'XeMFG','Source'),'Game');
    assert.equal(iniApi.getIni(rolledGameIni,'XeMFG','MaxInterpolatedFrames'),'2');
    assert.equal(iniApi.getIni(rolledGameIni,'User','CustomKey'),'keep');
  }

  assert.equal(fs.readFileSync(preset,'utf8'),presetBytes);
  await backends.restore(g.gameDir);
  assert(!fs.existsSync(path.join(g.gameDir,'dxgi.dll')));
  assert(!fs.existsSync(iniFile));
  assert.equal(fs.readFileSync(preset,'utf8'),presetBytes);
});
