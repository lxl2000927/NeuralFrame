'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {ComponentReview} = require('../src/core/component-review');
const journal = require('../src/core/file-journal');
const preview = require('../src/core/preview-fs');
const {canWrite} = require('../src/core/target-preflight');
const {writePe} = require('./fixtures/pe');

function setup(t, checks) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nf-target-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const game = path.join(root,'Program Files','WindowsApps','游戏');
  const bin = path.join(game,'Bin'), backup = path.join(game,'_DLSS5_Backup');
  for (const dir of [bin,backup]) fs.mkdirSync(dir,{recursive:true});
  const target = path.join(bin,'feature.asi'), exe = path.join(bin,'Game.exe');
  writePe(exe,{text:'D3D12CreateDevice'});
  writePe(target,{text:'before'});
  const review = new ComponentReview(path.join(root,'profile'),undefined,undefined,{checks,waitForFiles:async()=>{}});
  const request={kind:'enhanced', config:{exePath:exe}};
  let writes=0;
  const work = async()=>{
    assert.ok(canWrite(game));
    return journal.transaction(game,async()=>{
      if(!preview.active()) writes++;
      await journal.capture(game,target);
      await preview.fs.promises.writeFile(target,'changed');
      return {ok:true};
    });
  };
  return {game,bin,backup,target,review,work,request,get writes(){return writes;}};
}
const isProbe = p => path.basename(p).startsWith('.dlss5_write_test_');
const denied = () => Object.assign(Error('permission denied'),{code:'EACCES'});

for (const deniedTarget of ['game','bin','backup','target']) {
  test('real access failure in '+deniedTarget+' leaves the preview and original files untouched',async t=>{
    const f=setup(t), bytes=fs.readFileSync(f.target), events=[];
    const open=fs.openSync;
    t.mock.method(fs,'openSync',(file,flags,...args)=>{
      if (isProbe(file) || flags==='r+') {
        events.push(file);
        if ((isProbe(file) && path.dirname(file)===f[deniedTarget]) ||
            (flags==='r+' && file===f[deniedTarget])) throw denied();
      }
      return open(file,flags,...args);
    });
    const {preview:plan} = await f.review.run(f.game,f.request,f.work);
    assert.deepEqual(events,[]);
    assert.equal(f.writes,0);
    await assert.rejects(f.review.run(f.game,f.request,f.work,plan.token),e=>{
      assert.equal(e.code,'errNoWriteAccess');
      assert.equal(e.outcome,'notStarted');
      assert.equal(e.issues[0].kind,'notWritable');
      assert.equal(e.issues[0].rel,path.relative(f.game,f[deniedTarget]) || '.');
      return true;
    });
    assert.equal(f.writes,0);
    assert.deepEqual(fs.readFileSync(f.target),bytes);
    assert.deepEqual(fs.readdirSync(f.backup),[]);
    assert.equal(fs.readdirSync(f.game,{recursive:true}).some(isProbe),false);
  });
}

test('names alone never deny access and shared directories are probed at most once',async t=>{
  const f=setup(t), seen=[];
  const open=fs.openSync;
  t.mock.method(fs,'openSync',(file,flags,...args)=>{
    if (isProbe(file)) seen.push(path.dirname(file));
    return open(file,flags,...args);
  });
  const {preview:plan} = await f.review.run(f.game,f.request,f.work);
  const result=await f.review.run(f.game,f.request,f.work,plan.token);
  assert.ok(result.ok);
  assert.equal(f.writes,1);
  assert.deepEqual(seen.sort(),[f.game,f.bin,f.backup].sort());
  assert.equal(fs.readdirSync(f.game,{recursive:true}).some(isProbe),false);
});

test('the app checks again when confirming; volatile advice is outside the plan signature',async t=>{
  const f=setup(t,async({confirming})=>[{id:'guard',feature:'DLSS-G',level:confirming?'block':'info',reason:confirming?'blocked':'advice'}]);
  const {preview:plan} = await f.review.run(f.game,f.request,f.work);
  const result = await f.review.run(f.game,f.request,f.work,plan.token);
  assert.equal(result.code,'errPrerequisite');
  assert.equal(result.checks[0].level,'block');
  assert.equal(result.outcome,'notStarted');
  const failure=f.review.lastFailure(f.game);
  assert.equal(failure.code,'errPrerequisite');
  assert.equal(failure.phase,'preflight');
  assert.ok(!('checks' in failure), 'Do not retain detection text or file lists in diagnostic checks');
  const report=require('../src/core/diagnostics').shareReport({failure});
  assert.match(report,/error: errPrerequisite\nphase: preflight\ndeploymentOutcome: notStarted/);
  assert.ok(!report.includes('blocked'));
  assert.equal(f.writes,0);
  assert.deepEqual(fs.readdirSync(f.backup),[]);
});

test('a previously blocked review cannot authorize an install after the prerequisite is fixed',async t=>{
  let blocked=true;
  const f=setup(t,async()=>blocked ? [{id:'guard',feature:'DLSS-G',level:'block',reason:'blocked'}] : []);
  const {preview:old}=await f.review.run(f.game,f.request,f.work);
  blocked=false;
  await assert.rejects(f.review.run(f.game,f.request,f.work,old.token),{code:'errPreviewChanged'});
  assert.equal(f.writes,0);
  const {preview:fresh}=await f.review.run(f.game,f.request,f.work);
  assert.ok((await f.review.run(f.game,f.request,f.work,fresh.token)).ok);
  assert.equal(f.writes,1);
});

test('failed probe writes are cleaned',t=>{
  const f=setup(t);
  const write=fs.writeSync;
  t.mock.method(fs,'writeSync',(fd,text,...rest)=>{
    if(text==='x') throw denied();
    return write(fd,text,...rest);
  });
  assert.equal(canWrite(f.game),false);
  assert.equal(fs.readdirSync(f.game).some(isProbe),false);
});

test('a name collision cannot remove another file and cleanup tolerates one transient lock',t=>{
  const f=setup(t);
  const id='76ded818-630c-4c27-b468-66901f7d524c';
  const occupied=path.join(f.game,'.dlss5_write_test_'+id);
  fs.writeFileSync(occupied,'not ours');
  const uuid=t.mock.method(require('node:crypto'),'randomUUID',()=>id);
  assert.equal(canWrite(f.game),false);
  assert.equal(fs.readFileSync(occupied,'utf8'),'not ours');
  uuid.mock.restore();
  const remove=fs.unlinkSync;
  let attempts=0;
  t.mock.method(fs,'unlinkSync',file=>{
    if(isProbe(file)&&!attempts++) throw denied();
    return remove(file);
  });
  assert.ok(canWrite(f.game));
  assert.equal(attempts,2);
  assert.equal(fs.readdirSync(f.game).filter(isProbe).length,1);
});

test('persistent cleanup failure prevents the first business write',async t=>{
  const f=setup(t);
  const {preview:plan}=await f.review.run(f.game,f.request,f.work);
  const remove=fs.unlinkSync;
  const mock=t.mock.method(fs,'unlinkSync',file=>{
    if(isProbe(file)) throw denied();
    return remove(file);
  });
  await assert.rejects(f.review.run(f.game,f.request,f.work,plan.token),error=>{
    assert.equal(error.code,'errNoWriteAccess');
    assert.equal(error.outcome,'notStarted');
    assert.match(error.message,/清理/);
    const [{rel}]=error.issues;
    assert.ok(isProbe(rel) && !path.isAbsolute(rel));
    assert.equal(fs.readFileSync(path.join(f.game,rel),'utf8'),'x');
    return true;
  });
  assert.equal(f.writes,0);
  assert.equal(fs.existsSync(journal.pendingPath(f.game)),false);
  mock.mock.restore();
});

test('a real replacement can still be refused after an otherwise successful probe',async t=>{
  const f=setup(t);
  const initial=fs.readFileSync(f.target);
  const {preview:plan}=await f.review.run(f.game,f.request,f.work);
  const write=fs.promises.writeFile;
  t.mock.method(fs.promises,'writeFile',async(file,...args)=>{
    if(file===f.target) throw Object.assign(denied(),{path:file,syscall:'open'});
    return write(file,...args);
  });
  await assert.rejects(f.review.run(f.game,f.request,f.work,plan.token),error=>{
    assert.equal(error.code,'EACCES');
    assert.equal(error.outcome,'rolledBack');
    assert.deepEqual(error.issues,[{rel:path.relative(f.game,f.target),phase:'beforeCommit',kind:'notWritable'}]);
    return true;
  });
  assert.equal(f.writes,1);
  assert.deepEqual(fs.readFileSync(f.target),initial);
  assert.equal(fs.existsSync(journal.pendingPath(f.game)),false);
});
