'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {writePe} = require('./fixtures/pe');
const {ComponentReview} = require('../src/core/component-review');
const preview = require('../src/core/preview-fs');
const journal = require('../src/core/file-journal');
const backends = require('../src/core/backend-manager');
const {buildVerificationTargets, verifyDeployment} = require('../src/core/deployment-verification');
const {deploymentDetails} = require('../src/core/deployment-result');

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-verify-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const dir = path.join(root,'游戏'), profile = path.join(root,'profile');
  const exePath = path.join(dir,'Game.exe'), rel = 'nvngx_dlss.dll';
  const target = path.join(dir,rel), extra = path.join(dir,'nvngx_dlssnr.dll');
  fs.mkdirSync(dir);
  writePe(exePath,{text:'D3D12CreateDevice'});
  writePe(target,{version:[2,0,0,0]});
  const original = fs.readFileSync(target);
  const payload = [rel,path.basename(extra)].map((name,i) => {
    const file = path.join(root,name), v = i ? 310 : 3;
    writePe(file,{version:[v,0,0,0]});
    return {name, path:file, version:v+'.0.0.0'};
  });
  const opts = {gameDir:dir, exePath, api:'dxgi', apiLabel:'DirectX 12', bitness:64, route:'native',
    addMissingDlss:true, installReShade:false, source:{hasNeuralRendering:true,payload}};
  const review = new ComponentReview(profile,undefined,undefined,{waitForFiles:async()=>{}, ...options});
  const work = () => journal.group(dir,async()=>{
    await backends.install(opts);
    return {ok:true};
  });
  const request = {kind:'install', exePath};
  const run = async (action=work, req=request) => {
    const {preview:plan} = await review.run(dir,req,action);
    assert.ok(plan.token);
    return review.run(dir,req,action,plan.token);
  };
  const assertRestored = () => {
    assert.deepEqual(fs.readFileSync(target),original);
    assert.equal(fs.existsSync(extra),false);
    assert.equal(fs.existsSync(journal.pendingPath(dir)),false);
    assert.equal(backends.readManifest(dir),null);
    assert.equal(review.lastApplication(dir),null);
  };
  return {dir,profile,target,extra,original,run,work,request,review,rel,assertRestored};
}
function changedBytes(file) {
  const bytes = fs.readFileSync(file);
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(file,bytes);
  return bytes;
}

test('one grace period for nested game stages, none for preview, keep rows or configuration only', async t => {
  const waits = [];
  const f = fixture(t, {waitForFiles:async ms=>waits.push(ms)});
  const plan = await f.review.run(f.dir,f.request,f.work);
  assert.equal(waits.length,0);
  assert.equal(fs.existsSync(journal.pendingPath(f.dir)),false);
  assert.equal((await f.review.run(f.dir,f.request,f.work,plan.preview.token)).ok,true);
  assert.deepEqual(waits,[500]);
  assert.ok(f.review.read(f.dir).receipts[f.rel]?.sha256);
  await f.run(async()=>{preview.filePurpose(f.target,'reuse');return {ok:true};});
  await f.run(()=>journal.transaction(f.dir,async()=>{
    const file = path.join(f.dir,'Game.ini');
    await journal.capture(f.dir,file);
    await preview.fs.promises.writeFile(file,'configuration');
    return {ok:true};
  }));
  assert.deepEqual(waits,[500]);
});

for (const kind of ['missing','changed']) {
  test('critical file '+kind+' before commit prevents external handoff, preserves unknown bytes and rolls back',async t=>{
    const f = fixture(t);
    let saved, external = 0;
    const work = async()=>{
      const result = await f.work();
      if (!preview.active()) {
        assert.equal(journal.deferExternal(f.dir,'example',async()=>{external++;}),true);
        if (kind === 'missing') fs.unlinkSync(f.target);
        else saved = changedBytes(f.target);
      }
      return result;
    };
    await assert.rejects(f.run(work), e=>{
      assert.equal(e.code,'errDeploymentVerification');
      assert.equal(e.outcome,'rolledBack');
      assert.deepEqual(e.issues,[{rel:f.rel,kind,phase:'beforeCommit'}]);
      return true;
    });
    assert.equal(external,0);
    f.assertRestored();
    assert.equal(f.review.lastFailure(f.dir).issues[0].kind,kind);
    assert.equal(f.review.lastFailure(f.profile),undefined);
    if (saved) {
      const folder = path.join(f.dir,'_DLSS5_Backup','recovery-copies');
      const copies = fs.readdirSync(folder,{recursive:true}).filter(file=>path.basename(file)===f.rel);
      assert.equal(copies.length,1);
      assert.deepEqual(fs.readFileSync(path.join(folder,copies[0])),saved);
    }
    assert.equal((await f.run()).ok,true);
    assert.equal(f.review.lastFailure(f.dir),undefined);
  });
}

test('real 150 ms disappearance is caught before the outer journal is cleared',async t=>{
  const f = fixture(t,{waitForFiles:undefined});
  let timer;
  t.after(()=>clearTimeout(timer));
  await assert.rejects(f.run(async()=>{
    const result = await f.work();
    if (!preview.active()) timer=setTimeout(()=>fs.renameSync(f.extra,path.join(f.dir,'moved.tmp')),150);
    return result;
  }),e=>e.outcome==='rolledBack' && e.issues[0].kind==='missing');
  f.assertRestored();
});

test('cannot preserve concurrent change: retain journal and do not overwrite it, then recover on retry',async t=>{
  const f = fixture(t);
  const copies = path.join(f.dir,'_DLSS5_Backup','recovery-copies');
  let saved;
  await assert.rejects(f.run(async()=>{
    const result=await f.work();
    if (!preview.active()) {
      saved=changedBytes(f.target);
      fs.writeFileSync(copies,'occupied');
    }
    return result;
  }),e=>e.code==='errBackendRecovery' && e.outcome==='recoveryPending' && e.issues[0].kind==='changed');
  assert.deepEqual(fs.readFileSync(f.target),saved);
  assert.ok(journal.hasPendingRecovery(f.dir));
  fs.unlinkSync(copies);
  await journal.recover(f.dir);
  f.assertRestored();
});

test('a change after external handoff invalidates evidence without falsely claiming rollback',async t=>{
  const f=fixture(t);
  const result=await f.run(async()=>{
    const value=await f.work();
    if (!preview.active()) journal.deferExternal(f.dir,'example',async()=>fs.unlinkSync(f.extra));
    return value;
  });
  assert.equal(result.ok,false);
  assert.equal(result.outcome,'changedAfterCommit');
  assert.deepEqual(result.issues,[{rel:path.basename(f.extra),kind:'missing',phase:'afterCommit'}]);
  assert.equal(f.review.lastApplication(f.dir),null);
  assert.equal(f.review.read(f.dir).receipts[path.basename(f.extra)],undefined);
  assert.ok(backends.readManifest(f.dir));
  assert.ok(!journal.hasPendingRecovery(f.dir));
});

test('receipt-only write failure remains a warning on a verified success',async t=>{
  const f=fixture(t);
  t.mock.method(f.review,'save',async()=>{throw Error('record busy');});
  const result=await f.run();
  assert.ok(result.ok);
  assert.match(result.recordWarning,/record busy/);
  assert.ok(backends.readManifest(f.dir));
});

test('scope, file types, conflicting intent, unreadable file and bounded retry',async t=>{
  const f=fixture(t);
  const hash='a'.repeat(64);
  const item={scope:'game', action:'add',after:{sha256:hash}};
  const names=['a.dll','b.asi','c.addon','d.addon32','e.addon64','f.exe'];
  const targets=buildVerificationTargets(f.dir,[
    ...names.map(rel=>({...item,rel})),{...item,rel:'a.dll'},{...item,rel:'not.ini'},
    {...item,rel:'shared.dll',scope:'shared'},{...item,rel:'_DLSS5_Backup/old.dll'},
    {...item,rel:'removed.dll',action:'remove'},{...item,rel:'z.dll',purpose:'reuse'}
  ]);
  assert.equal(targets.size,names.length);
  let attempts=0;
  const read=async file=>{
    if (file.endsWith('a.dll') && !attempts++) throw Object.assign(Error('lock'),{code:'EBUSY'});
    if (file.endsWith('b.asi')) throw Object.assign(Error('denied'),{code:'EACCES'});
    return {sha256:hash};
  };
  const captured=new Map([[Array.from(targets.keys())[2],{expected:'f'.repeat(64)}]]);
  await assert.rejects(verifyDeployment(f.dir,targets,captured,read,async()=>{}),error=>{
    assert.deepEqual(error.issues.map(i=>[i.rel,i.kind]),[['b.asi','unreadable'],['c.addon','changed']]);
    return true;
  });
  assert.equal(attempts,2);
  assert.throws(()=>buildVerificationTargets(f.dir,[{...item,rel:'../outside.dll'}]),{code:'errUnsafeTarget'});
});

test('public IPC evidence excludes unknown fields, absolute paths and traversal',()=>{
  const issue={kind:'changed',rel:'Bin/plugin.dll',phase:'beforeCommit'};
  assert.deepEqual(deploymentDetails({outcome:'rolledBack',cause:{secret:'private'},
    issues:[{...issue,buffer:'internal'}, {...issue,rel:'../bad'}, {...issue,rel:'D:\\bad'}, {...issue,kind:'bogus'}]}),
    {outcome:'rolledBack',issues:[issue]});
});
