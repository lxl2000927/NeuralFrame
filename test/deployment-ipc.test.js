'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const {ComponentReview} = require('../src/core/component-review');
const {ComponentLibrary} = require('../src/core/component-library');
const {writePe} = require('./fixtures/pe');
const journal = require('../src/core/file-journal');

async function fixture(t, inspection, versions) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'nf-ipc-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const game=path.join(base,'Game A'),other=path.join(base,'Game B'),user=path.join(base,'profile');
  for(const dir of [game,other]) writePe(path.join(dir,'Game.exe'),{text:'D3D12CreateDevice'});
  const rel='nvngx_dlss.dll';
  const target=writePe(path.join(game,rel),{version:'2.0.0.0',text:'nvngx_dlss.pdb'});
  const library=new ComponentLibrary(user);
  const pkg=await library.importPackage({component:'dlss-sr',files:{[rel]:writePe(path.join(base,'sources',rel),
    {version:'3.0.0.0',text:'nvngx_dlss.pdb'})}});
  const info={accepted:false,calls:0,exports:0,opened:[],damage:false,report:path.join(base,'report.txt')};
  const review=new ComponentReview(user,undefined,undefined,{waitForFiles:async ms=>{
    assert.equal(ms,500);
    if(info.damage) fs.unlinkSync(target);
  }});
  const handlers=new Map(),main=path.resolve(__dirname,'../main.js'),realRequire=createRequire(main);
  const electron={
    app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>user},
    ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},
    BrowserWindow:{fromWebContents:()=>null},
    shell:{openExternal:async uri=>{info.opened.push(uri);if(info.failOpen) throw Error('unsupported');}},
    dialog:{
      showMessageBox:async(_,options)=>{
        info.preview=options.detail;
        if(info.onConsent) info.onConsent();
        return {response:info.accepted?1:0};
      },
      showSaveDialog:async()=>{info.exports++;return info.cancelSave ? {canceled:true} : {filePath:info.report};}
    }
  };
  const environment={probeEnvironment:async()=>{
    info.calls++;
    return {build:22631,ubr:44,adapters:[{name:'RTX 4070',kind:'discrete',pnpDeviceId:'internal-device-id'}],
      hags:{preference:'enabled',effective:'unknown',source:'registry:HwSchMode'}};
  }};
  // Bind fixtures as CommonJS module arguments. Keep main and its imports in
  // the same realm so that the diagnostics plain-object check stays intact.
  const loadMain=vm.compileFunction(fs.readFileSync(main,'utf8')+
    '\nunifiedComponents=library; componentReview=review; gameInspection=inspection;'+
    '\nif (versions) { componentUpdates=versions; runtimeCache={list:()=>[]}; createComponentUpdates=()=>versions; }',
    ['library','review','inspection','versions','process','__dirname','require'],{filename:main});
  const appProcess=require('./fixtures/offline-process')();
  // Each isolated main gets its own crash listeners, independent of node:test.
  require('node:events').EventEmitter.call(appProcess);
  loadMain(library,review,inspection,versions,appProcess,path.dirname(main),
    name=>name==='electron'?electron:name==='./src/core/environment-preflight'?environment:realRequire(name));
  const sender={send(){}};
  const call=(name,...args)=>handlers.get(name)({sender},...args);
  return {game,other,user,target,library,review,pkg,info,call,handlers,apply:token=>call('library-apply',game,token,{'dlss-sr':pkg.id},'patch')};
}

async function versionFixture(t) {
  let rows;
  const catalog = { candidates:[], calls:0, optiscalerStatus(){return {candidates:this.candidates};}, status(){return {candidates:this.candidates,withdrawn:[]};} };
  const f = await fixture(t,{invalidate(){},run:async(kind,dir)=>{
    assert.equal(kind,'inventory');
    return rows || f.review.inventory(dir);
  }},catalog);
  const sr = 'dlss-sr';
  const save = policy=>f.call('library-save-policies',f.game,{[sr]:policy});
  const apply = (token,patch={},preset)=>f.call('library-apply',f.game,token,patch,'patch',preset);
  const newVersion = () => f.library.importPackage({component:sr,files:{'nvngx_dlss.dll':writePe(path.join(f.user,'new','nvngx_dlss.dll'),
    {version:'4.0.0.0',text:'nvngx_dlss.pdb'})}});
  const original=fs.readFileSync(f.target);
  const unchanged=()=>{assert.deepEqual(fs.readFileSync(f.target),original);assert.deepEqual(f.library.profile(f.game).selected,{});};
  return {...f,apply,save,sr,newVersion,unchanged,catalog,inventory:value=>{rows=value;}};
}

test('saving a fixed package changes no game files, binds the preview to policy and disk identity, and can explicitly clear the pin',async t=>{
  const {library,call,game,other,pkg,sr,apply,save,unchanged,target,newVersion}=await versionFixture(t);
  const chosen = {mode:'pinned',packageId:pkg.id};
  const saved=await save(chosen);
  assert.ok(saved.ok,saved.message);
  unchanged();
  assert.equal(library.profile(other).policies[sr],undefined);
  assert.equal((await call('library-save-policies',game,{'unknown-component':{mode:'latest'}})).ok,false);
  assert.equal((await save({...chosen,packageId:'0'.repeat(64)})).ok,false);
  const first = await apply();
  assert.ok(first.preview?.token,first.message);
  unchanged();
  assert.ok((await save({mode:'latest'})).ok);
  const stale = await apply(first.preview.token);
  assert.equal(stale.ok,false,'identical bytes with a different policy require another preview');
  unchanged();
  const old = await apply();
  const newer = await newVersion();
  assert.equal((await apply(old.preview.token)).ok,false,'a newer target cannot replace the reviewed file');
  unchanged();
  const next = await apply();
  const committed = await apply(next.preview.token);
  assert.ok(committed.ok,committed.message);
  assert.equal(library.profile(game).selected[sr],newer.id);
  assert.deepEqual(library.profile(game).policies[sr],{mode:'latest'});
  // An explicit choice must take precedence even if the bytes have not changed.
  const manual = {[sr]:newer.id};
  const manualPlan = await apply(undefined,manual);
  assert.ok(manualPlan.preview?.token,manualPlan.message);
  assert.equal((await apply(manualPlan.preview.token,manual)).ok,true);
  assert.equal(library.profile(game).policies[sr].mode,'pinned');
  await save({mode:'recommended'});
  assert.equal(library.profile(game).policies[sr].mode,'recommended');
  assert.equal(library.profile(game).selected[sr],newer.id);
  const disk = fs.readFileSync(target);
  const clear = await apply();
  assert.equal((await apply(clear.preview.token)).ok,true);
  assert.equal(library.profile(game).selected[sr],undefined);
  assert.deepEqual(fs.readFileSync(target),disk,'clearing an override is separate from file rollback');
});

test('rollback preserves a later saved preference and rejects a token issued before that change',async t=>{
  const {game,library,apply,save,call,newVersion,pkg,sr,target}=await versionFixture(t);
  const initial=fs.readFileSync(target);
  const pin={[sr]:pkg.id};
  const preview=await apply(undefined,pin);
  assert.equal((await apply(preview.preview.token,pin)).ok,true);
  const id=require('../src/core/backend-manager').readManifest(game).componentHistory.at(-1).id;
  const rollback=token=>call('library-rollback',game,id,token);
  const rollbackPreview=await rollback();
  assert.ok(rollbackPreview.preview,rollbackPreview.message);
  const pref={mode:'pinned',packageId:(await newVersion()).id};
  const saved=await save(pref);
  assert.equal(saved.ok,true);
  assert.equal(saved.policies[sr].packageId,pref.packageId);
  assert.equal((await rollback(rollbackPreview.preview.token)).code,'errPreviewExpired');
  assert.notDeepEqual(fs.readFileSync(target),initial);
  const done=await rollback((await rollback()).preview.token);
  assert.equal(done.ok,true,done.message);
  assert.deepEqual(fs.readFileSync(target),initial);
  assert.equal(library.profile(game).selected[sr],undefined);
  assert.deepEqual(library.profile(game).policies[sr],saved.policies[sr]);
});

test('an online selection requests verification without touching the game, handles cancellation and refusal, then only applies the prepared package',async t=>{
  const {game,library,save,apply,unchanged,call,catalog,newVersion,inventory,sr}=await versionFixture(t);
  const id='9'.repeat(64), candidate={id,component:sr,name:'nvngx_dlss.dll',version:'4.0.0.0',downloadable:true,
    sha256:'a'.repeat(64),size:4096,compatibility:{ready:true,gameSelectable:true,assessment:'supported'}};
  catalog.candidates=[candidate];
  const choice={mode:'pinned',candidateId:id};
  const saved=await save(choice);
  assert.ok(saved.ok,saved.message);
  const before=await apply();
  assert.deepEqual(before.dependencies,['library:'+id]);
  assert.equal(before.downloads[0].size,4096);
  assert.equal(before.preview,undefined);
  unchanged();
  inventory({ok:true,rows:[],lock:{at:'fixed'}});
  assert.match((await apply()).message,/锁定/);
  inventory(null);
  const prepare=()=>call('component-prepare',before.dependencies);
  for(const invalid of [{stale:true},{prerelease:true},{withdrawn:true},{compatibility:{ready:false,assessment:'verify'}}]){
    catalog.candidates=[{...candidate,...invalid}];
    assert.equal((await prepare()).ok,false);
    assert.equal((await apply()).dependencies,undefined);
    unchanged();
  }
  catalog.candidates=[candidate];
  let start, cancel;
  const started=new Promise(resolve=>{start=resolve;});
  catalog.download=()=>new Promise(resolve=>{cancel=resolve;start();});
  catalog.cancel=()=>cancel({ok:false,cancelled:true});
  const paused=prepare();
  await started;
  assert.ok((await call('component-cancel-prepare')).ok);
  assert.equal((await paused).cancelled,true);
  unchanged();
  let newer;
  catalog.download=async key=>{
    assert.equal(key,id);
    newer=await newVersion();
    catalog.candidates=[{...candidate,cachedPackageId:newer.id}];
    return {ok:true};
  };
  assert.ok((await prepare()).ok);
  unchanged();
  const plan=await apply();
  assert.ok(plan.preview?.token,plan.message);
  unchanged();
  const result=await apply(plan.preview.token);
  assert.ok(result.ok,result.message);
  const profile=library.profile(game);
  assert.equal(profile.selected[sr],newer.id);
  assert.equal(profile.policies[sr].packageId,newer.id);
});

test('engine swaps require the installed route and executable, a fresh policy review, and a successful profile transaction',async t=>{
  const f=await versionFixture(t);
  const {game,library,call,catalog}=f;
  const core=require('../src/core/apply');
  const exePath=path.join(game,'Game.exe'), component='mfg-universal', route='xemfg';
  const manifest={...core.beginManifest(game,exePath,'dxgi'),route};
  const file=path.join(core.backupRoot(game),'manifest.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify(manifest));
  const before=fs.readFileSync(file);
  const pkgId='a'.repeat(64), candidateId='d'.repeat(64);
  const engine={version:'1.8.1',verified:true,compatible:true,capabilities:{xeMfgStreamline:true}};
  const packages=[];
  t.mock.method(library,'list',async ()=>({packages}));
  const applied=[];
  t.mock.method(require('../src/core/combined-manager'),'applyCombinedConfiguration',async (dir,config)=>{
    assert.equal(dir,game);
    assert.equal(config.graphics.mfgPackageId,pkgId);
    assert.equal(config.applyEnginePolicy,undefined);
    if (!require('../src/core/preview-fs').active()) applied.push(config.exePath);
    await journal.transaction(dir,()=>core.saveActiveManifest(dir,{...manifest,graphicsRoute:{mfgPackageId:pkgId}}));
    return {ok:true};
  });
  const latest={exePath,route,applyEnginePolicy:true,graphics:{mfgPackageId:'__latest__'}};
  const swap=(token,opts={})=>call('enhanced-apply',game,{...latest,...opts},token);
  for (const invalid of [{exePath:path.join(game,'Other.exe')},{exePath:undefined},{route:'encore'}])
    assert.equal((await swap(undefined,invalid)).code,'errPreviewExpired');
  catalog.candidates=[{id:candidateId,component,version:engine.version,downloadable:true,engine,
    sha256:'b'.repeat(64),compatibility:{gameSelectable:true}}];
  const missing=await swap();
  assert.equal(missing.code,'errRuntimeComponents',missing.message);
  assert.deepEqual(missing.dependencies,['library:'+candidateId]);
  catalog.candidates[0].stale=true;
  assert.equal((await swap()).ok,false);
  catalog.candidates=[];
  packages.push({id:pkgId,component,present:true,version:engine.version,engine});
  const preview=async ()=>{
    const r=await swap();
    assert.ok(r.preview?.token,r.message);
    assert.deepEqual(fs.readFileSync(file),before);
    return r.preview.token;
  };
  const pin={mode:'pinned',packageId:pkgId};
  const initial=await preview();
  assert.equal(library.profile(game).policies[component],undefined);
  library.savePolicies(game,{[component]:pin});
  assert.equal((await swap(initial)).code,'errPreviewExpired','same file, saved policy changed');
  const fixed=await preview();
  assert.equal((await swap(fixed,{graphics:{mfgPackageId:pkgId}})).code,'errPreviewExpired','same file, requested policy changed');
  assert.deepEqual(applied,[]);
  const failing=await preview();
  const write=t.mock.method(library,'savePresetChoices',async ()=>{throw Error('profile write failed');});
  assert.match((await swap(failing)).message,/profile write failed/);
  write.mock.restore();
  assert.deepEqual(fs.readFileSync(file),before,'a failed preference write rolls back the deployment');
  assert.deepEqual(library.profile(game).policies[component],pin);
  const result=await swap(await preview());
  assert.equal(result.ok,true,result.message);
  assert.deepEqual(applied,[exePath,exePath]);
  assert.equal(JSON.parse(fs.readFileSync(file)).graphicsRoute.mfgPackageId,pkgId);
  assert.deepEqual(library.profile(game).policies[component],{mode:'latest'});
});

test('game setup and policy picker share a single OptiScaler preference, a missing build cannot silently fall back',async t=>{
  const {call,game,library,catalog}=await versionFixture(t);
  const builds=()=>call('optiscaler-builds',game);
  const write=optiscaler=>call('library-save-policies',game,{optiscaler});
  assert.equal((await write({mode:'latest'})).ok,true);
  assert.equal(builds().current,'0.10.17');
  const opti=require('../src/core/optiscaler');
  const {sha256,size}=opti.releaseFor('0.10.17');
  catalog.candidates=[{sha256,stale:true}];
  assert.equal(builds().current,'0.10.16','stale releases cannot lead latest-compatible selection');
  catalog.candidates=[{sha256,prerelease:true}];
  assert.equal(builds().current,'0.10.16','preview builds cannot win by version number');
  catalog.candidates=[];
  const lookup=t.mock.method(ComponentLibrary.prototype,'catalog',()=>({packages:[
    {id:'a'.repeat(64),component:'optiscaler',files:[{rel:'original.zip',sha256,size}]},
  ]}));
  catalog.optiscalerStatus=()=>({candidates:[],withdrawn:new Set(['a'.repeat(64)])});
  const withdrawn=builds();
  assert.equal(lookup.mock.calls.length,1,'one catalog read for all builds and the current preference');
  assert.equal(withdrawn.current,'0.10.16');
  assert.ok(!withdrawn.builds.some(row=>row.version==='0.10.17'));
  assert.throws(()=>call('set-optiscaler-build',game,'0.10.17'),/不可选|unavailable/);
  assert.equal((await write({mode:'pinned',buildVersion:'0.10.17'})).ok,false);
  lookup.mock.restore();
  assert.equal(call('set-optiscaler-build',game,'0.10.16'),'0.10.16');
  assert.equal(builds().current,'0.10.16');
  assert.equal(library.profile(game).policies.optiscaler.mode,'pinned');
  assert.equal((await write({mode:'recommended'})).ok,true);
  assert.equal(builds().current,'0.2.0-patch1');
  assert.equal((await write({mode:'pinned',buildVersion:'missing'})).ok,false);
  library.savePolicies(game,{optiscaler:{mode:'pinned',buildVersion:'previous-build'}});
  const blocked=await call('install',game,path.join(game,'Game.exe'),'optiscaler','auto');
  assert.equal(blocked.ok,false);
  assert.match(blocked.message,/不可用|unavailable/);
});

test('full preview requires native consent, freezes the reviewed text and cannot become a share export',async t=>{
  const {game,other,info,call}=await fixture(t);
  const log=path.join(game,'ReShade.log');
  fs.writeFileSync(log,'approved original');
  const preview=()=>call('preview-diagnostics',game,'full','session event');
  assert.equal((await preview()).cancelled,true);
  assert.equal(info.calls,0);
  assert.equal(info.exports,0);
  info.accepted=true;
  const {previewText,shareToken}=await preview();
  assert.match(previewText,/approved original/);
  assert.match(previewText,/session event/);
  assert.equal((await call('save-diagnostics',game,'','share',shareToken)).ok,false);
  assert.equal((await call('save-diagnostics',other,'','full',shareToken)).ok,false);
  assert.equal((await call('save-diagnostics',game,'','full')).ok,false);
  assert.equal(info.exports,0);
  fs.writeFileSync(log,'unreviewed late edit');
  const save=()=>call('save-diagnostics',game,'different event','full',shareToken);
  assert.equal((await save()).count,1);
  assert.equal(fs.readFileSync(info.report,'utf8'),previewText);
  assert.equal((await save()).ok,false);
});

test('closing or replacing a preview revokes its token even with a save dialog in flight',async t=>{
  const {game,info,call,handlers}=await fixture(t);
  info.accepted=true;
  const preview=()=>call('preview-diagnostics',game,'full','private activity');
  const discard=token=>call('discard-diagnostics-preview',token);
  const save=token=>call('save-diagnostics',game,'','full',token);
  const first=await preview(), second=await preview();
  assert.equal(handlers.get('discard-diagnostics-preview')({sender:{}},first.shareToken),false);
  assert.equal(discard(first.shareToken),true);
  assert.equal(discard(first.shareToken),false);
  assert.equal((await save(first.shareToken)).ok,false);
  assert.equal(info.exports,0);
  const inFlight=save(second.shareToken);
  assert.equal(info.exports,1);
  assert.equal(discard(second.shareToken),true);
  assert.equal((await inFlight).ok,false);
  assert.equal(fs.existsSync(info.report),false);
  const sender=new (require('node:events').EventEmitter)();
  const last=await handlers.get('preview-diagnostics')({sender},game,'full');
  assert.ok(last.shareToken);
  sender.emit('destroyed');
  assert.equal((await handlers.get('save-diagnostics')({sender},game,'','full',last.shareToken)).ok,false);
  assert.equal(info.exports,1);
});

test('summary exports the exact reviewed text only, scoped to the renderer and game',async t=>{
  const {game,other,info,call,handlers,apply}=await fixture(t);
  const first=await apply();
  info.damage=true;
  assert.equal((await apply(first.preview.token)).outcome,'rolledBack');
  fs.writeFileSync(path.join(game,'ReShade.log'),'should-not-read');
  const {previewText,shareToken}=await call('preview-diagnostics',game);
  assert.match(previewText,/errDeploymentVerification/);
  assert.match(previewText,/beforeCommit \/ missing: 1/);
  assert.match(previewText,/rolledBack/);
  assert.match(previewText,/RTX 4070/);
  assert.doesNotMatch(previewText,/Game A|internal-device-id|should-not-read|nvngx_dlss|undefined/);
  const save=(dir,token)=>call('save-diagnostics',dir,'user-private-token','share',token);
  assert.equal((await save(other,shareToken)).ok,false);
  assert.equal((await save(game,'invalid')).ok,false);
  assert.equal((await handlers.get('save-diagnostics')({sender:{}},game,'','share',shareToken)).ok,false);
  assert.equal(info.exports,0);
  info.cancelSave=true;
  assert.equal((await save(game,shareToken)).cancelled,true);
  assert.equal(fs.existsSync(info.report),false);
  info.cancelSave=false;
  assert.equal((await save(game,shareToken)).count,0);
  assert.equal(fs.readFileSync(info.report,'utf8'),previewText);
  assert.equal((await save(game,shareToken)).ok,false);
  assert.equal(info.calls,1);
  assert.equal(info.preview,undefined);
});

test('real library IPC forwards rollback evidence, keeps the previous choice, exports only on consent for the affected game and clears on success',async t=>{
  const {game,other,target,library,review,pkg,info,call,apply}=await fixture(t);
  const original=fs.readFileSync(target);
  const first=await apply();
  assert.ok(first.preview?.token,first.message);
  info.damage=true;
  const result=await apply(first.preview.token);
  assert.equal(result.ok,false);
  assert.equal(result.outcome,'rolledBack');
  assert.equal(result.issues[0].kind,'missing');
  assert.equal(result.issues[0].rel,path.basename(target));
  assert.deepEqual(fs.readFileSync(target),original);
  assert.equal(fs.existsSync(journal.pendingPath(game)),false);
  assert.deepEqual(library.profile(game).selected,{});
  assert.equal(library.package(pkg.id).lastUsedAt,undefined);
  assert.equal(review.lastApplication(game),null);
  assert.equal(review.lastFailure(other),undefined);
  assert.equal((await call('history')).rows.length,0);

  fs.writeFileSync(path.join(game,'ReShade.log'),'approved log');
  const save=dir=>call('save-diagnostics',dir,'first line\n'+'a'.repeat(660)+'\nlast line');
  const declined=await save(game);
  assert.equal(declined.cancelled,true);
  assert.equal(info.exports,0);
  assert.equal(info.calls,0);
  assert.equal(fs.existsSync(info.report),false);
  assert.match(info.preview,/ReShade\.log/);
  info.accepted=true;
  info.onConsent=()=>fs.writeFileSync(path.join(game,'dlss5-feed.log'),'unapproved late log');
  const saved=await save(game);
  assert.ok(saved.ok,saved.message);
  const text=()=>fs.readFileSync(info.report,'utf8');
  assert.match(text(),/deploymentOutcome: rolledBack/);
  assert.match(text(),/nvngx_dlss\.dll \(missing, beforeCommit\)/);
  assert.match(text(),/approved log/);
  assert.match(text(),/last line/);
  assert.doesNotMatch(text(),/internal-device-id|unapproved late log|object Object/);
  assert.ok((await save(other)).ok);
  assert.doesNotMatch(text(),/deploymentIssues|deploymentOutcome|approved log/);

  info.damage=false;
  const approved=await apply((await apply()).preview.token);
  assert.ok(approved.ok,approved.message);
  assert.equal(review.lastFailure(game),undefined);
  assert.ok(library.package(pkg.id).lastUsedAt);
  assert.equal(library.profile(game).selected['dlss-sr'],pkg.id);
  assert.equal((await call('history')).rows.length,1);
});

test('graphics settings IPC only accepts fixed targets and returns manual guidance on failure',async t=>{
  const {info,call}=await fixture(t);
  for(const target of ['file:///untrusted','__proto__','ms-settings:untrusted',{},'constructor'])
    assert.equal((await call('open-graphics-settings',target)).ok,false);
  assert.deepEqual(info.opened,[]);
  if (process.platform==='win32'){
    assert.ok((await call('open-graphics-settings','scheduling')).ok);
    assert.ok((await call('open-graphics-settings','perApp')).ok);
    assert.deepEqual(info.opened,['ms-settings:display-advancedgraphics-default','ms-settings:display-advancedgraphics']);
  }
  info.failOpen=true;
  const fallback=await call('open-graphics-settings','vcRuntime');
  assert.equal(fallback.ok,false);
  assert.match(fallback.message,/Visual C\+\+/);
  assert.match(info.opened.at(-1),/^https:\/\/learn\.microsoft\.com\//);
  assert.equal((await call('game-preflight','..\\untrusted')).length,0);
});

test('details binds read-only draft preflight to the scanned executable, independent of paths in the renderer', {skip:process.platform!=='win32'}, async t=>{
  // Use the real scanner without the worker's hardware and remote library jobs.
  const {scanGame}=require('../src/core/scan');
  const {game,other,call,info}=await fixture(t,{
    run:async(kind,dir)=>{
      assert.equal(kind,'inspect');
      return {scan:await scanGame(dir)};
    }
  });
  for(const dir of [game,other]){
    for(const name of ['msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll']){
      writePe(path.join(dir,name),{bitness:dir===game && name==='msvcp140.dll' ? 32 : 64});
    }
  }
  const a=await call('details',game),b=await call('details',other);
  assert.ok(a.targetPreflightId && b.targetPreflightId && a.targetPreflightId!==b.targetPreflightId);
  const selection={index:0,route:'feeder',mfgMode:'off',exePath:path.join(other,'Game.exe')};
  assert.ok(a.exes[0].routes.includes(selection.route));
  const blocks=await call('game-preflight',a.targetPreflightId,selection);
  assert.deepEqual(blocks.map(check=>check.id),['vc-feeder-x64-wrong-bitness']);
  assert.deepEqual(blocks[0].files,['msvcp140.dll']);
  assert.deepEqual(await call('game-preflight',b.targetPreflightId,selection),[]);
  assert.deepEqual(await call('game-preflight',game,selection),[]);
  assert.equal(info.calls,0);
  assert.deepEqual(info.opened,[]);
});

test('install IPC preserves structured rollback diagnostics across Feeder+F8 config writes, base/F8 controls, preflight and rollback failure', async t => {
  const previewFs = require('../src/core/preview-fs');
  const replaceFile = require('../src/core/replace-file');
  const apply = require('../src/core/apply');
  const realOverlays = require('../src/overlays');
  const realScan = require('../src/core/scan.js');
  const realBackends = require('../src/core/backend-manager');

  async function runInstallScenario({ route, withSelection = false, inject }) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-install-diag-'));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const game = path.join(base, 'Game');
    const user = path.join(base, 'profile');
    fs.mkdirSync(game, { recursive: true });
    fs.mkdirSync(user, { recursive: true });
    const exe = writePe(path.join(game, 'Game.exe'), { text: 'D3D12CreateDevice' });
    const dlss = writePe(path.join(game, 'nvngx_dlss.dll'), { version: '2.0.0.0', text: 'nvngx_dlss.pdb' });
    const origDlss = fs.readFileSync(dlss);
    const srcDlss = writePe(path.join(base, 'src', 'nvngx_dlss.dll'), { version: '3.0.0.0', text: 'nvngx_dlss.pdb' });
    const srcNr = writePe(path.join(base, 'src', 'nvngx_dlssnr.dll'), { version: '310.8.0.0', text: 'nvngx_dlssnr.pdb' });
    const builtinAddon = writePe(path.join(base, 'overlay', 'dlss5-lab-overlay.addon64'), { dll: true, text: 'overlay' });

    const library = new ComponentLibrary(user);
    if (withSelection) {
      const pkg = await library.importPackage({
        component: 'dlss-sr',
        files: { 'nvngx_dlss.dll': writePe(path.join(base, 'pkg', 'nvngx_dlss.dll'), { version: '3.1.0.0', text: 'nvngx_dlss.pdb' }) },
      });
      await library.select(game, { 'dlss-sr': pkg.id });
    }
    const review = new ComponentReview(user, undefined, undefined, { waitForFiles: async () => {} });
    const handlers = new Map();
    const main = path.resolve(__dirname, '../main.js');
    const realRequire = createRequire(main);
    const electron = {
      app: { setAppUserModelId() {}, whenReady: () => ({ then() {} }), on() {}, getPath: () => user },
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    };
    const stubs = {
      electron,
      './src/core/payload-root': { resolvePayloadDir: () => path.join(base, 'src') },
      './src/core/install-guards': { assertGameClosed: async () => {} },
      './src/overlays': {
        ...realOverlays,
        createOverlayLibrary: (root, _builtin, forbidden) => realOverlays.createOverlayLibrary(root, builtinAddon, forbidden),
      },
      './src/core/scan.js': {
        ...realScan,
        scanSource: () => ({
          ok: true,
          hasNeuralRendering: true,
          payload: [
            { name: 'nvngx_dlss.dll', path: srcDlss, version: '3.0.0.0' },
            { name: 'nvngx_dlssnr.dll', path: srcNr, version: '310.8.0.0' },
          ],
          addon: null,
          feeder: { ok64: true },
        }),
      },
      './src/core/runtime-components.js': {
        ...require('../src/core/runtime-components.js'),
        ensureLumenite: async () => null,
        ensureDgVoodoo: async () => null,
      },
      './src/core/backend-manager': {
        ...realBackends,
        install: async config => journal.transaction(config.gameDir, async () => {
          const m = apply.beginManifest(config.gameDir, config.exePath, config.api);
          m.route = config.route;
          await apply.copyTracked(m, config.gameDir, srcDlss, path.join(config.gameDir, 'nvngx_dlss.dll'), { kind: 'dlss' });
          await apply.copyTracked(m, config.gameDir, srcNr, path.join(config.gameDir, 'nvngx_dlssnr.dll'), { kind: 'dlss-nr' });
          if (config.route === 'feeder') {
            await apply.writeTracked(m, config.gameDir, path.join(config.gameDir, 'dlss5-feed.cfg'), 'enabled=1\n', { kind: 'config' });
          }
          await apply.saveActiveManifest(config.gameDir, m);
          return m;
        }),
      },
    };
    const vmProcess = Object.assign(require('./fixtures/offline-process')(), { on() {}, once() {} });
    const loadMain = vm.compileFunction(
      fs.readFileSync(main, 'utf8') + '\nunifiedComponents=library; componentReview=review;',
      ['library', 'review', 'process', '__dirname', 'require'],
      { filename: main }
    );
    loadMain(library, review, vmProcess, path.dirname(main), name => stubs[name] || realRequire(name));
    const sender = { send() {} };
    const install = token => handlers.get('install')({ sender }, game, exe, route, 'dxgi', token);

    const preview = await install();
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.ok(preview.preview?.token);

    const restoreMocks = inject({ game, dlss, replaceFile });
    let result;
    try {
      result = await install(preview.preview.token);
    } finally {
      restoreMocks();
    }
    return {
      game,
      dlss,
      origDlss,
      result,
      failure: review.lastFailure(game) || null,
      pending: fs.existsSync(journal.pendingPath(game)),
      restored: Buffer.compare(fs.readFileSync(dlss), origDlss) === 0,
      nrPresent: fs.existsSync(path.join(game, 'nvngx_dlssnr.dll')),
      cfgPresent: fs.existsSync(path.join(game, 'dlss5-feed.cfg')),
    };
  }

  // 1) Feeder + F8: 1st and 2nd dlss5-feed.cfg write EACCES must both roll back and keep structured diagnostics without leaking absolute paths
  for (const targetWrite of [1, 2]) {
    let writes = 0;
    const run = await runInstallScenario({
      route: 'feeder',
      inject({ replaceFile: rf }) {
        const orig = rf.writeText;
        const mock = t.mock.method(rf, 'writeText', async (file, text) => {
          if (!previewFs.active() && path.basename(file).toLowerCase() === 'dlss5-feed.cfg' && ++writes === targetWrite) {
            throw Object.assign(new Error(`EACCES: simulated write failure ${file}`), {
              code: 'EACCES', syscall: 'open', path: file,
            });
          }
          return orig(file, text);
        });
        return () => mock.mock.restore();
      },
    });
    assert.equal(writes, targetWrite);
    assert.equal(run.result.ok, false);
    assert.equal(run.result.outcome, 'rolledBack', `Feeder write #${targetWrite} must report outcome rolledBack`);
    assert.deepEqual(run.result.issues, [{ rel: 'dlss5-feed.cfg', phase: 'beforeCommit', kind: 'notWritable' }]);
    assert.equal(run.result.message.includes(run.game), false, 'absolute game path must never leak to UI');
    assert.deepEqual(run.failure?.issues, [{ rel: 'dlss5-feed.cfg', phase: 'beforeCommit', kind: 'notWritable' }]);
    assert.equal(run.failure?.outcome, 'rolledBack');
    assert.equal(run.restored, true);
    assert.equal(run.nrPresent, false);
    assert.equal(run.cfgPresent, false);
    assert.equal(run.pending, false);
  }

  // 2) Normal native install + F8 controls (base write vs F8 overlay write x selection off/on)
  for (const stage of ['base', 'overlay']) {
    for (const withSelection of [false, true]) {
      const run = await runInstallScenario({
        route: 'native',
        withSelection,
        inject({ replaceFile: rf }) {
          if (stage === 'base') {
            const orig = rf.copyFile;
            const mock = t.mock.method(rf, 'copyFile', async (src, dst, opts) => {
              if (!previewFs.active() && path.basename(dst).toLowerCase() === 'nvngx_dlssnr.dll') {
                throw Object.assign(new Error(`EACCES: copy failed ${dst}`), {
                  code: 'EACCES', syscall: 'copyfile', dest: dst,
                });
              }
              return orig(src, dst, opts);
            });
            return () => mock.mock.restore();
          }
          const orig = fs.writeFileSync;
          const mock = t.mock.method(fs, 'writeFileSync', (file, data, opts) => {
            if (!previewFs.active() && /dlss5-lab-overlay-.*\.addon64$/i.test(String(file))) {
              throw Object.assign(new Error(`EACCES: overlay write failed ${file}`), {
                code: 'EACCES', syscall: 'open', path: String(file),
              });
            }
            return orig.call(fs, file, data, opts);
          });
          return () => mock.mock.restore();
        },
      });
      assert.equal(run.result.ok, false);
      assert.equal(run.result.outcome, 'rolledBack', `${stage} (selection=${withSelection}) must report rolledBack`);
      assert.equal(run.result.issues?.length, 1);
      assert.equal(run.result.issues[0].kind, 'notWritable');
      assert.equal(run.result.issues[0].phase, 'beforeCommit');
      assert.equal(run.result.message.includes(run.game), false);
      assert.equal(run.failure?.outcome, 'rolledBack');
      assert.equal(run.restored, true);
      assert.equal(run.nrPresent, false);
      assert.equal(run.pending, false);
    }
  }

  // 3) Preflight write failure must report notStarted (never rolledBack)
  const preflightRun = await runInstallScenario({
    route: 'native',
    inject() {
      const origOpenSync = fs.openSync;
      const mock = t.mock.method(fs, 'openSync', (file, flags, ...rest) => {
        if (!previewFs.active() && path.basename(String(file)).startsWith('.dlss5_write_test_')) {
          throw Object.assign(new Error(`EACCES: probe denied ${file}`), {
            code: 'EACCES', syscall: 'open', path: String(file),
          });
        }
        return origOpenSync.call(fs, file, flags, ...rest);
      });
      return () => mock.mock.restore();
    },
  });
  assert.equal(preflightRun.result.ok, false);
  assert.equal(preflightRun.result.outcome, 'notStarted');
  assert.notEqual(preflightRun.result.outcome, 'rolledBack');
  assert.equal(preflightRun.restored, true);
  assert.equal(preflightRun.pending, false);

  // 4) Rollback failure after Feeder 2nd write failure must report recoveryPending (never rolledBack)
  let cfgWrites = 0;
  const rollbackFailRun = await runInstallScenario({
    route: 'feeder',
    inject({ replaceFile: rf }) {
      const origWrite = rf.writeText;
      const origCopy = rf.copyFile;
      const m1 = t.mock.method(rf, 'writeText', async (file, text) => {
        if (!previewFs.active() && path.basename(file).toLowerCase() === 'dlss5-feed.cfg' && ++cfgWrites === 2) {
          throw Object.assign(new Error(`EACCES: simulated write failure ${file}`), {
            code: 'EACCES', syscall: 'open', path: file,
          });
        }
        return origWrite(file, text);
      });
      const m2 = t.mock.method(rf, 'copyFile', async (src, dst, opts) => {
        if (!previewFs.active() && opts?.clearReadOnly && path.basename(dst).toLowerCase() === 'nvngx_dlss.dll') {
          throw Object.assign(new Error(`EBUSY: rollback locked ${dst}`), {
            code: 'EBUSY', syscall: 'copyfile', dest: dst,
          });
        }
        return origCopy(src, dst, opts);
      });
      return () => { m1.mock.restore(); m2.mock.restore(); };
    },
  });
  assert.equal(rollbackFailRun.result.ok, false);
  assert.equal(rollbackFailRun.result.code, 'errBackendRecovery');
  assert.equal(rollbackFailRun.result.outcome, 'recoveryPending');
  assert.notEqual(rollbackFailRun.result.outcome, 'rolledBack');
  assert.equal(rollbackFailRun.pending, true, 'failed rollback must preserve pending journal');
});
