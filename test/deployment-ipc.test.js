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

async function fixture(t, inspection) {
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
    '\nunifiedComponents=library; componentReview=review; gameInspection=inspection;',
    ['library','review','inspection','process','__dirname','require'],{filename:main});
  loadMain(library,review,inspection,require('./fixtures/offline-process')(),path.dirname(main),
    name=>name==='electron'?electron:name==='./src/core/environment-preflight'?environment:realRequire(name));
  const sender={send(){}};
  const call=(name,...args)=>handlers.get(name)({sender},...args);
  return {game,other,user,target,library,review,pkg,info,call,handlers,apply:token=>call('library-apply',game,token,{'dlss-sr':pkg.id},'patch')};
}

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
