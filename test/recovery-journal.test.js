'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {tmpdir} = require('node:os');
const {writePe} = require('./fixtures/pe');
const journal = require('../src/core/file-journal');
const manager = require('../src/core/backend-manager');
const preview = require('../src/core/preview-fs');
const {ComponentReview} = require('../src/core/component-review');
const core = require('../src/core/apply');

// Exit the writing process, including all of its in-memory rollback callbacks.
function interrupted(t, phase = 'files') {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'nf-recovery-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const game = path.join(root, 'game'), file = name => path.join(game, name);
  fs.mkdirSync(game);
  writePe(file('game.exe'), {bitness:64, text:'D3D12CreateDevice'});
  fs.writeFileSync(file('prefs.ini'), 'original');
  execFileSync(process.execPath, ['-e', [
    "const [game,phase]=process.argv.slice(1),path=require('node:path');",
    "const core=require('./src/core/apply'), journal=require('./src/core/file-journal');",
    "journal.transaction(game, async()=>{",
    " const m=core.beginManifest(game,path.join(game,'game.exe'),'dxgi');",
    " await core.writeTracked(m,game,path.join(game,'prefs.ini'),'deployed');",
    " await core.writeTracked(m,game,path.join(game,'extra.ini'),'added');",
    " if(phase==='files') process.exit(0);",
    " journal.deferExternal(game,'fixture',async()=>process.exit(0));",
    "}).then(()=>process.exit(1), e=>{console.error(e);process.exit(2)});"
  ].join('\n'), game, phase], {cwd:path.join(__dirname,'..'), windowsHide:true});
  const pending = journal.pendingPath(game), manifest = file('_DLSS5_Backup/manifest.json');
  const state = JSON.parse(fs.readFileSync(pending));
  const snap = file(state.files.find(item => item.rel === 'prefs.ini').snapshot);
  const review = new ComponentReview(path.join(root, 'profile'));
  const restore = async () => ({ok:await manager.restore(game)});
  const run = token => review.run(game, {kind:'restore'}, restore, token);
  return {game,file,pending,manifest,state,snap,restore,run};
}

for (const phase of ['files','external']) {
  test('a reviewed recovery completes an intact ' + phase + ' phase and leaves preview read-only', async t => {
    const f = interrupted(t, phase);
    const {preview:plan} = await f.run();
    assert.ok(fs.existsSync(f.pending));
    assert.equal(fs.readFileSync(f.file('prefs.ini'),'utf8'),'deployed');
    assert.equal((await f.run(plan.token)).ok,true);
    assert.equal(fs.readFileSync(f.file('prefs.ini'),'utf8'),'original');
    assert.equal(fs.existsSync(f.file('extra.ini')),false);
    assert.equal(fs.existsSync(f.pending),false);
    assert.equal(fs.existsSync(f.manifest),false);
  });
}

test('missing or substituted external manifest cannot consume the only recovery record', async t => {
  const f = interrupted(t, 'external');
  const original = fs.readFileSync(f.manifest);
  fs.unlinkSync(f.manifest);
  await assert.rejects(f.run(), {code:'errBackendRecovery'});
  await assert.rejects(f.restore(), {code:'errBackendRecovery'});
  fs.writeFileSync(f.manifest, JSON.stringify({...JSON.parse(original),added:[]}));
  await assert.rejects(f.restore(), {code:'errBackendRecovery'});
  assert.ok(fs.existsSync(f.pending) && fs.existsSync(f.snap));
  assert.equal(fs.readFileSync(f.file('extra.ini'),'utf8'),'added');
  fs.writeFileSync(f.manifest, original);
  assert.equal((await f.restore()).ok,true);
  assert.equal(fs.existsSync(f.pending),false);
});

test('external recovery checks original bytes even when the rollback snapshot is intact', async t => {
  const f = interrupted(t, 'external');
  const saved = core.originalPath(f.game, JSON.parse(fs.readFileSync(f.manifest)), 'prefs.ini');
  assert.equal(fs.readFileSync(saved,'utf8'), 'original');
  const {preview:plan} = await f.run();
  fs.writeFileSync(saved, 'bad-data');
  await assert.rejects(f.run(plan.token), {code:'errBackendRecovery'});
  await assert.rejects(f.restore(), {code:'errBackendRecovery'});
  assert.ok(fs.existsSync(f.pending) && fs.existsSync(f.snap));
  assert.equal(fs.readFileSync(f.file('prefs.ini'),'utf8'),'deployed');
  assert.equal(fs.readFileSync(f.file('extra.ini'),'utf8'),'added');
  fs.writeFileSync(saved, 'original');
  const {preview:retry} = await f.run();
  assert.ok((await f.run(retry.token)).ok);
  assert.equal(fs.readFileSync(f.file('prefs.ini'),'utf8'),'original');
});

test('a torn handoff or incomplete v2 rollback entry is not treated as a first install', async t => {
  const f = interrupted(t,'external');
  for (const state of [
    {...f.state,phase:undefined},
    {...f.state,originalSha256:undefined},
    {...f.state,files:f.state.files.map((item,i)=>i ? item : {...item,rel:'other.json'})},
    {...f.state,files:f.state.files.map((item,i)=>i ? {...item,expected:'invalid'} : item)}
  ]) {
    fs.writeFileSync(f.pending,JSON.stringify(state));
    await assert.rejects(f.restore(), error=>['errBackendRecovery','errBackupInvalid'].includes(error.code));
    assert.ok(fs.existsSync(f.pending) && fs.existsSync(f.snap));
    assert.equal(fs.readFileSync(f.file('prefs.ini'),'utf8'),'deployed');
    assert.equal(fs.readFileSync(f.file('extra.ini'),'utf8'),'added');
  }
});

test('retry after a second interruption reuses preserved files and completes the same rollback', async t => {
  const f = interrupted(t);
  const replace = require('../src/core/replace-file');
  const copyFile = replace.copyFile;
  fs.writeFileSync(f.file('prefs.ini'),'edited');
  const fault = t.mock.method(replace,'copyFile',async (source,target,...rest) => {
    if (target === f.file('prefs.ini')) throw Error('interruption');
    return copyFile(source,target,...rest);
  });
  await assert.rejects(f.restore(), /interruption/);
  assert.equal(fs.existsSync(f.file('extra.ini')),false);
  assert.ok(fs.existsSync(f.pending) && fs.existsSync(f.snap));
  fault.mock.restore();
  const {preview:retry} = await f.run();
  assert.ok((await f.run(retry.token)).ok);
  const copies = f.file('_DLSS5_Backup/recovery-copies');
  const saved = fs.readdirSync(copies,{recursive:true}).filter(name=>name.endsWith('prefs.ini'));
  assert.equal(saved.length,1);
  assert.equal(fs.readFileSync(path.join(copies,saved[0]),'utf8'),'edited');
  assert.equal(fs.readFileSync(f.file('prefs.ini'),'utf8'),'original');
  assert.equal(fs.existsSync(f.pending),false);
});

test('damaged or missing snapshot digests fail before any file is changed', async t => {
  const f = interrupted(t);
  for (const corruption of ['bad-data','']) {
    fs.writeFileSync(f.snap,corruption);
    await assert.rejects(f.run(), {code:'errBackendRecovery'});
    await assert.rejects(f.restore(), {code:'errBackendRecovery'});
    assert.equal(fs.readFileSync(f.file('prefs.ini'),'utf8'),'deployed');
    assert.equal(fs.readFileSync(f.file('extra.ini'),'utf8'),'added');
    assert.ok(fs.existsSync(f.pending));
  }
  fs.writeFileSync(f.snap,'original');
  const saved = JSON.parse(fs.readFileSync(f.pending));
  delete saved.files.find(item => item.rel === 'prefs.ini').sha256;
  fs.writeFileSync(f.pending,JSON.stringify(saved));
  await assert.rejects(f.restore(), {code:'errBackendRecovery'});
  assert.ok(fs.existsSync(f.pending));
});

test('edits before recovery are preserved, later edits invalidate the reviewed plan', async t => {
  const f = interrupted(t);
  const copies = f.file('_DLSS5_Backup/recovery-copies');
  fs.writeFileSync(f.file('prefs.ini'),'user settings');
  fs.writeFileSync(f.file('extra.ini'),'other settings');
  const {preview:plan} = await f.run();
  assert.ok(plan.notices?.some(note=>note.includes('recovery-copies')));
  assert.ok(!fs.existsSync(copies));
  fs.writeFileSync(f.file('extra.ini'),'late change');
  await assert.rejects(f.run(plan.token), {code:'errPreviewChanged'});
  assert.ok(!fs.existsSync(copies));
  const {preview:retry} = await f.run();
  assert.ok((await f.run(retry.token)).ok);
  const saved = fs.readdirSync(copies,{recursive:true}).map(name=>path.join(copies,name))
    .filter(name=>fs.statSync(name).isFile()).map(name=>fs.readFileSync(name,'utf8'));
  assert.ok(saved.includes('user settings') && saved.includes('late change'));
  assert.equal(fs.readFileSync(f.file('prefs.ini'),'utf8'),'original');
  assert.ok(!fs.existsSync(f.file('extra.ini')));
});

test('failure preserving an unknown file leaves the interrupted installation retryable', async t => {
  const f = interrupted(t);
  fs.writeFileSync(f.file('prefs.ini'),'cannot discard');
  const block = f.file('_DLSS5_Backup/recovery-copies');
  fs.writeFileSync(block,'unrelated');
  await assert.rejects(f.restore());
  assert.equal(fs.readFileSync(f.file('prefs.ini'),'utf8'),'cannot discard');
  assert.ok(fs.existsSync(f.pending) && fs.existsSync(f.file('extra.ini')));
  fs.unlinkSync(block);
  await preview.simulate(f.restore);
  assert.ok(!fs.existsSync(block));
  await f.restore();
  assert.ok(fs.existsSync(block));
});

test('a v1 journal preserves unverified live bytes before restoring its snapshot', async t => {
  const f = interrupted(t);
  const legacy = {...f.state,version:1,files:f.state.files.map(({rel,existed,snapshot})=>({rel,existed,snapshot}))};
  fs.writeFileSync(f.pending,JSON.stringify(legacy));
  await f.restore();
  assert.equal(fs.readFileSync(f.file('prefs.ini'),'utf8'),'original');
  const dir = f.file('_DLSS5_Backup/recovery-copies');
  const saved = fs.readdirSync(dir,{recursive:true}).filter(name => name.endsWith('prefs.ini'));
  assert.equal(saved.length,1);
  assert.equal(fs.readFileSync(path.join(dir,saved[0]),'utf8'),'deployed');
});

test('an interrupted switch detaches only the previous owned Delta cache and rejects foreign tasks', async t => {
  const root = fs.mkdtempSync(path.join(tmpdir(),'nf-delta-recovery-'));
  const {LOCALAPPDATA} = process.env;
  t.after(()=>{if (LOCALAPPDATA===undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA=LOCALAPPDATA;
    fs.rmSync(root,{recursive:true,force:true});});
  process.env.LOCALAPPDATA = root;
  const game = path.join(root,'game'), exe = path.join(game,'old.exe');
  fs.mkdirSync(game);
  const delta = require('../src/core/delta-cache');
  const cache = await delta.register(game,exe);
  const owner = path.join(root,'RTXFG-Delta4X','games',cache.id,'owner.json');
  const other = await delta.register(game,path.join(game,'other.exe'));
  const prior = {...core.beginManifest(game,exe,'dxgi'),route:'sm86-delta',graphicsRoute:{deltaCache:cache}};
  await core.saveActiveManifest(game,prior);
  await assert.rejects(journal.transaction(game,async()=>{
    const next = {...prior,route:'anr',graphicsRoute:{files:{}}};
    await core.saveActiveManifest(game,next);
    journal.deferExternal(game,'detach-delta',()=>{throw Error('interrupted');},'delta-cache');
  }),{code:'errBackendRecovery'});
  const pending = journal.pendingPath(game), state = JSON.parse(fs.readFileSync(pending));
  assert.deepEqual(state.cleanup,['delta-cache']);
  fs.writeFileSync(pending,JSON.stringify({...state,cleanup:['unrecognized']}));
  await assert.rejects(manager.restore(game),{code:'errBackendRecovery'});
  assert.ok(fs.existsSync(owner));
  fs.writeFileSync(pending,JSON.stringify(state));
  const registered = fs.readFileSync(owner);
  fs.writeFileSync(owner,JSON.stringify({...JSON.parse(registered),manager:'someone else'}));
  await assert.rejects(manager.restore(game), {code:'errBackendRecovery'});
  assert.ok(fs.existsSync(owner) && fs.existsSync(pending));
  fs.writeFileSync(owner,registered);
  await preview.simulate(()=>manager.restore(game));
  assert.ok(fs.existsSync(owner));
  await manager.restore(game);
  assert.ok(!fs.existsSync(owner));
  assert.ok(fs.existsSync(path.join(root,'RTXFG-Delta4X','games',other.id,'owner.json')));
});

test('an unavailable process query cannot silently approve an unidentified interrupted game', async t => {
  const f = interrupted(t);
  const guards = require('../src/core/install-guards');
  const offline = async () => { throw Error('offline'); };
  await assert.rejects(guards.assertGameClosed(f.game,null,offline,()=>false),{code:'errRecoveryProcess'});
  const first = f.state.files[0], file = f.file(first.snapshot);
  fs.copyFileSync(f.manifest,file);
  first.existed=true;
  first.sha256=await require('../src/core/component-deploy').digest(file);
  fs.writeFileSync(f.pending,JSON.stringify(f.state));
  await assert.rejects(guards.assertGameClosed(f.game,null,offline,image=>image===f.file('game.exe')),{code:'errGameRunning'});
  await guards.assertGameClosed(f.game,null,offline,()=>false);
  fs.writeFileSync(file,'changed');
  await assert.rejects(guards.assertGameClosed(f.game,null,offline,()=>false),{code:'errRecoveryProcess'});
});
