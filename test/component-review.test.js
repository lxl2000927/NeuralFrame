'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), os = require('os');
const { writePe } = require('./fixtures/pe');
const { ComponentReview } = require('../src/core/component-review');
const preview = require('../src/core/preview-fs');
const core = require('../src/core/apply');
const backends = require('../src/core/backend-manager');
const journal = require('../src/core/file-journal');
const { ComponentLibrary } = require('../src/core/component-library');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'component-review-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const game = path.join(root, 'game'), payload = path.join(root, 'payload');
  fs.mkdirSync(game); fs.mkdirSync(payload);
  writePe(path.join(game, 'Game.exe'), { bitness: 64, text: 'D3D12CreateDevice' });
  writePe(path.join(game, 'nvngx_dlss.dll'), { bitness: 64, version: [2, 0, 0, 0] });
  writePe(path.join(payload, 'nvngx_dlss.dll'), { bitness: 64, version: [3, 0, 0, 0] });
  writePe(path.join(payload, 'nvngx_dlssnr.dll'), { bitness: 64, version: [310, 8, 0, 0] });
  const review = new ComponentReview(path.join(root, 'profile'));
  const config = { gameDir: game, exePath: path.join(game, 'Game.exe'), api: 'dxgi', apiLabel: 'DirectX 12', bitness: 64, route: 'native', addMissingDlss: true, installReShade: false,
    source: { hasNeuralRendering: true, payload: ['nvngx_dlss.dll','nvngx_dlssnr.dll'].map(name => ({ name, path: path.join(payload, name), version: name.includes('nr') ? '310.8.0.0' : '3.0.0.0' })) } };
  const install = async () => { await backends.install(config); return { ok: true }; };
  return { root, game, payload, review, config, install, request: { kind: 'install' } };
}

test('a version lock requires a present component binary and can be released after it disappears', async t => {
  const {game, review} = fixture(t);
  const dll = 'nvngx_dlss.dll', ini = 'OptiScaler.ini';
  const record = review.read(game);
  fs.writeFileSync(path.join(game, ini), '[General]\n');
  record.receipts = { [ini]: { source: 'fixture' }, [dll]: { source: 'fixture' } };
  await review.save(game, record);
  const locked = await review.setLock(game, true);
  assert.deepEqual(Object.keys(locked.lock.files), [dll]);
  fs.unlinkSync(path.join(game, dll));
  const { rows } = await review.inventory(game);
  assert.ok(rows.some(row => row.rel === ini && row.present));
  assert.ok(rows.some(row => row.rel === dll && !row.present));
  assert.equal((await review.setLock(game, false)).lock, null);
  await assert.rejects(review.setLock(game, true), { code: 'errNoComponents' });
  assert.equal(review.read(game).lock, null);
});

test('both inventory and lightweight runtime evidence identify the same executable without disclosing the request', async t => {
  const {game,review,config} = fixture(t);
  const at = new Date().toISOString();
  assert.equal(review.lastApplication(game),null);
  for (const request of [{kind:'enhanced',config},{kind:'install',exePath:config.exePath}]) {
    await review.save(game,{...review.read(game),lastApplied:{at,request,restartRequired:true}});
    const expected={at,exePath:config.exePath,restartRequired:true};
    assert.deepEqual(review.lastApplication(game),expected);
    assert.deepEqual((await review.inventory(game)).lastApplied,expected);
    assert.deepEqual(review.read(game).lastApplied.request,request);
  }
});

test('a reuse-only confirmation preserves the receipt that identifies the running deployment', async t => {
  const {game, review} = fixture(t);
  const confirm = async (request, work) => {
    const {preview: plan} = await review.run(game, request, work);
    assert.equal((await review.run(game, request, work, plan.token)).ok, true);
    return plan;
  };
  const reuse = async () => {
    preview.filePurpose(path.join(game, 'nvngx_dlss.dll'), 'reuse');
    return {ok:true};
  };
  const plan = await confirm({kind:'enhanced'}, reuse);
  assert.ok(plan.rows.length && plan.rows.every(row => row.action === 'keep'));
  assert.equal(review.read(game).lastApplied, undefined);

  const change = {kind:'install', exePath:path.join(game, 'Game.exe')};
  await confirm(change, async () => {
    await preview.fs.promises.writeFile(path.join(game, 'ReShade.ini'), '[GENERAL]');
    return {ok:true};
  });
  const receipt = review.read(game).lastApplied;
  assert.deepEqual(receipt.request, change);
  assert.equal(receipt.restartRequired, true);
  await confirm({kind:'enhanced'}, reuse);
  assert.deepEqual(review.read(game).lastApplied, receipt);

  const external = {kind:'enhanced', exePath:change.exePath};
  const stepOnly = await confirm(external, async () => {
    preview.active()?.externalSteps.push({file:'QA driver profile', args:[]});
    return {ok:true};
  });
  assert.ok(stepOnly.rows.every(row => row.action === 'keep'));
  assert.equal(stepOnly.externalSteps.length, 1);
  assert.deepEqual(review.read(game).lastApplied.request, external);

  await confirm({kind:'restore'}, reuse);
  assert.equal(review.read(game).lastApplied.restartRequired, false);
});

test('RHI custom DLL receipts protect the installed name and are rechecked at confirmation', async t => {
  const {root, game, review} = fixture(t);
  const foreign = require('../src/core/foreign-installs');
  const bin = path.join(game, 'Bin'), other = path.join(game, 'Other');
  fs.mkdirSync(bin); fs.mkdirSync(other);
  const target = path.join(bin, 'dxgi.dll'), sibling = path.join(other, 'dxgi.dll');
  fs.writeFileSync(target, 'original'); fs.writeFileSync(sibling, 'unrelated');
  const request = {kind:'restore'};
  const remove = async () => { await preview.fs.promises.unlink(target); return {ok:true}; };
  const first = await review.run(game, request, remove);
  const marker = path.join(bin, 'rhi_install.txt');
  fs.writeFileSync(marker, JSON.stringify({components:{'CustomDll:SpecialK64.dll':{files:['dxgi.dll', '../Other/dxgi.dll']}}}));
  await assert.rejects(review.run(game, request, remove, first.preview.token), /SpecialK64\.dll/);
  assert.equal(fs.readFileSync(target,'utf8'), 'original');
  assert.deepEqual((await review.plan(game, request, async () => { await preview.fs.promises.unlink(sibling); return {ok:true}; })).conflicts, []);
  const appData = path.join(root, 'local');
  fs.mkdirSync(path.join(appData,'RHI'), {recursive:true});
  const sha256 = require('node:crypto').createHash('sha256').update('original').digest('hex');
  fs.writeFileSync(path.join(appData,'RHI','custom_dll_installs.json'), JSON.stringify({'Game|Steam':[
    {InstallPath:bin, InstalledAs:'dxgi.dll', Source:'SpecialK64.dll', Sha256:sha256},
    {InstallPath:root, InstalledAs:'dxgi.dll', Source:'Other.dll', Sha256:sha256}
  ]}));
  const records = foreign.rhiCustomDlls(game, [bin], appData);
  assert.equal(records.size, 1); assert.equal([...records.values()][0].sha256, sha256);
  assert.match(foreign.inspectForeignInstalls(game,{localAppData:appData})[0].summary, /SpecialK64\.dll/);
  if (process.platform === 'win32') {
    const prior = process.env.LOCALAPPDATA;
    t.after(() => { if (prior === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = prior; });
    process.env.LOCALAPPDATA = appData;
    fs.writeFileSync(target, 'hand edited');
    const row = (await review.inventory(game)).rows.find(row => row.rel === path.relative(game,target));
    assert.match(row.externalOwner,/文件指纹已变化/); assert.equal(row.selectionTarget,false);
  }
});

test('case-sensitive installations keep legacy selections, shared locks and preview confirmations with their original game', async t => {
  const {root, game, review} = fixture(t);
  const sibling = path.join(root, 'Game');
  fs.mkdirSync(sibling, {recursive:true});
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', {...original, value:'linux'});
  t.after(() => Object.defineProperty(process, 'platform', original));

  const userData = path.dirname(review.root), library = new ComponentLibrary(userData);
  const name = require('node:crypto').createHash('sha256').update(game.toLowerCase()).digest('hex') + '.json';
  const legacyProfile = path.join(library.root, 'games', name), legacyReview = path.join(review.root, name);
  const shared = path.join(userData, 'reshade-vulkan', 'ReShade64.dll');
  const selected = {'dlss-sr':'legacy-package'};
  const lock = {files:{}, sharedFiles:{[shared]:{sha256:'old'}}};
  await journal.atomicJson(legacyProfile, {schema:1,dir:game,selected,history:[]});
  await journal.atomicJson(legacyReview, {version:1,dir:game,lock,receipts:{}});
  assert.equal(library.profileFile(game), legacyProfile);
  assert.equal(review.file(game), legacyReview);
  assert.deepEqual(library.profile(game).selected, selected);
  assert.deepEqual(review.read(game).lock, lock);
  assert.deepEqual(library.profile(sibling).selected, {});
  assert.equal(review.read(sibling).lock, null);
  await library.select(sibling, {});
  await review.setLock(sibling, false);
  assert.notEqual(library.profileFile(sibling), legacyProfile);
  assert.notEqual(review.file(sibling), legacyReview);
  assert.deepEqual(library.profile(game).selected, selected);
  assert.deepEqual(review.read(game).lock, lock);
  const tracked = require('../src/core/reset-deployments').deploymentLocations(userData, [], []);
  assert.deepEqual([...tracked.values()].map(row => row.dir).sort(), [game, sibling].sort());
  const conflicts = await review.lockConflicts(sibling, [{scope:'shared',action:'replace',rel:shared,after:{sha256:'new'}}], {kind:'restore'});
  assert.equal(conflicts.length, 1);

  // Equal file contents and request signatures must still bind confirmations to one directory.
  t.mock.method(review, 'plan', async () => ({signature:'identical',rows:[],conflicts:[]}));
  let applied = 0;
  const request = {kind:'install'}, work = async () => { applied++; return {ok:true}; };
  const {preview:plan} = await review.run(game, request, work);
  await assert.rejects(review.run(sibling, request, work, plan.token), {code:'errPreviewExpired'});
  assert.equal(applied, 0);
  await review.setLock(sibling, false);
  assert.equal((await review.run(game, request, work, plan.token)).ok, true);
  assert.equal(applied, 1);
  assert.equal(review.read(sibling).lastApplied, undefined);
});

test('nested component backups and version locks recognize slash-separated manifest paths', async t => {
  const {game,review,config} = fixture(t);
  const rel = 'OptiScaler/plugins/nvngx_dlss.dll';
  const dll = path.join(game,rel);
  writePe(dll,{bitness:64,version:[3,0,0,0]});
  const manifest = core.beginManifest(game,config.exePath,'dxgi');
  manifest.replaced.push({rel,oldVersion:'2.0.0.0',newVersion:'3.0.0.0'});
  writePe(core.originalPath(game,manifest,rel),{bitness:64,version:[2,0,0,0]});
  await core.saveActiveManifest(game,manifest);
  const pinned = await review.setLock(game,true);
  const record = review.read(game);
  record.lock.files = Object.fromEntries(Object.entries(pinned.lock.files).map(([file,info]) => [file.split(path.sep).join('/'),info]));
  await review.save(game,record);
  const row = (await review.inventory(game)).rows.find(row => row.rel === path.relative(game,dll));
  assert.equal(row.backup?.version,'2.0.0.0');
  assert.equal(row.lockState,'match');
  const {preview:plan} = await review.run(game,{kind:'enhanced'},async () => ({ok:true}));
  assert.deepEqual(plan.conflicts,[]);
});
test('reviewing a large model yields the main thread and confirms the actual installed bytes', async t => {
  const {game,payload,review} = fixture(t);
  const name = 'nvngx_dlssnr.dll', source = path.join(payload,name), dest = path.join(game,name);
  fs.appendFileSync(source, Buffer.alloc(4 * 1024 * 1024));
  const expected = require('node:crypto').createHash('sha256').update(fs.readFileSync(source)).digest('hex');
  const read = fs.readSync;
  t.mock.method(fs, 'readSync', function(fd, buffer, offset, length, position) {
    assert.ok(length <= 65536, 'large file reads must not block the review thread');
    return read.call(this, fd, buffer, offset, length, position);
  });
  const copy = async () => { await preview.fs.promises.copyFile(source,dest); return {ok:true}; };
  const request = {kind:'install'};
  const {preview:plan} = await review.run(game,request,copy);
  assert.equal(plan.rows.find(row => row.rel === name).after.sha256,expected);
  assert.equal(fs.existsSync(dest),false);
  await review.run(game,request,copy,plan.token);
  assert.equal(review.read(game).receipts[name].sha256,expected);
});
test('a source changed during its streamed fingerprint requires a fresh review', async t => {
  const {game,payload,review} = fixture(t);
  const source = path.join(payload,'nvngx_dlssnr.dll'), dest = path.join(game,'nvngx_dlssnr.dll');
  const open = fs.createReadStream;
  let changed = false;
  t.mock.method(fs,'createReadStream',function(file,options) {
    if (!changed && file === source) {
      changed = true;
      fs.appendFileSync(source,'external change');
    }
    return open.call(this,file,options);
  });
  const copy = async () => { await preview.fs.promises.copyFile(source,dest); return {ok:true}; };
  await assert.rejects(review.run(game,{kind:'install'},copy),{code:'errPreviewChanged'});
  assert.equal(fs.existsSync(dest),false);
  assert.ok((await review.run(game,{kind:'install'},copy)).preview);
});
test('inventory exposes architecture and deployment eligibility for individual runtime copies', async t => {
  const {game,review} = fixture(t);
  const nested=path.join('OptiScaler','plugins','nvngx_dlss.dll');
  writePe(path.join(game,nested),{bitness:32,version:[2,5,0,0]});
  writePe(path.join(game,'sl.interposer.dll'),{bitness:64,version:[2,14,0,0]});
  const rows=(await review.inventory(game)).rows;
  for (const [rel,bits] of [['nvngx_dlss.dll',64],[nested,32]]) {
    const row=rows.find(item=>item.rel===rel);
    assert.equal(row?.bitness,bits);assert.equal(row.selectionTarget,true);
  }
  assert.equal(rows.find(row=>row.name==='sl.interposer.dll').version,'2.14.0.0');
});
test('classic risk consent is native, combined, single-use and invalidated by driver, target or file changes',async t=>{
  const {game,root,config,request}=fixture(t);
  const consent=require('../src/core/install-consent');
  const target={path:config.exePath,bitness:64,api:'dxgi'};
  const settings=path.join(game,'ReShade.ini');
  const prompts=[];
  let driver='580.1',accept=false,onPrompt=()=>{},writes=0;
  const confirmInstall=(dir,facts)=>consent.confirm(dir,facts,{language:'en',text:key=>key,show:async options=>{
    prompts.push(options);
    onPrompt();
    return {response:accept ? 1 : 0};
  }});
  const review=new ComponentReview(path.join(root,'profile'),undefined,undefined,{confirmInstall});
  const work=async()=>{
    const actual=await consent.review({dir:game,route:'optiscaler',target,optiVersion:'fixture'},
      {text:key=>key,compatibility:require('../src/core/compatibility'),guards:{
        gpuInfo:async()=>[{name:'NVIDIA GeForce RTX 4070',driver}],
        gpuModelSupported:()=>false,driverSupported:()=>false}});
    if(!preview.active()) {
      assert.equal(actual.antiCheatAcknowledged,true);
      writes++;
    }
    await preview.fs.promises.writeFile(settings,'[guarded]');
    return {ok:true};
  };
  fs.mkdirSync(path.join(game,'EasyAntiCheat'));
  const plan=async()=> (await review.run(game,request,work)).preview;
  const apply=p=>review.run(game,request,work,p.token);
  const first=await plan();
  assert.equal(prompts.length,0);
  assert.deepEqual(first.antiCheat.components,['Easy Anti-Cheat']);
  assert.deepEqual(first.installRisk.opti.warnings,['optiCardOld','optiDriverOld']);
  first.installRisk.opti.version='renderer change';
  assert.equal((await apply(first)).cancelled,true);
  assert.equal(prompts.length,1);
  assert.match(prompts[0].detail,/OptiScaler fixture/);
  assert.equal(prompts[0].cancelId,0);
  await assert.rejects(apply(first),{code:'errPreviewExpired'});
  accept=true;
  for(const change of [()=>{driver='600.0';},()=>{target.api='d3d11';},()=>fs.writeFileSync(settings,'external edit')]) {
    const before=await plan();
    onPrompt=change;
    await assert.rejects(apply(before),{code:'errPreviewChanged'});
    assert.equal(writes,0);
  }
  assert.equal(fs.readFileSync(settings,'utf8'),'external edit');
  onPrompt=()=>{};
  assert.equal((await apply(await plan())).ok,true);
  assert.equal(writes,1);
  assert.equal(prompts.length,5);
  assert.equal(fs.readFileSync(settings,'utf8'),'[guarded]');
});

test('enhanced deployment preview includes detected anti-cheat and rechecks it on confirmation', async t => {
  const { game, review } = fixture(t);
  const target = path.join(game, 'ReShade.ini');
  const work = async () => {
    await preview.fs.promises.writeFile(target, '[OVERLAY]\n');
    return {ok:true};
  };
  const request = {kind:'enhanced'};
  const first = (await review.run(game, request, work)).preview;
  assert.equal(first.antiCheat, undefined);
  fs.mkdirSync(path.join(game, 'EasyAntiCheat'));
  await assert.rejects(review.run(game, request, work, first.token), {code:'errPreviewChanged'});
  assert.equal(fs.existsSync(target), false);
  const next = (await review.run(game, request, work)).preview;
  assert.deepEqual(next.antiCheat.components, ['Easy Anti-Cheat']);
  assert.equal((await review.run(game, request, work, next.token)).ok, true);
  assert.equal((await review.run(game, request, work)).preview.antiCheat, undefined);
});
test('enhanced preview follows the explicitly selected executable rather than the old inventory target', async t => {
  const {game,review}=fixture(t),selected=path.join(game,'Other','OtherGame.exe');
  writePe(selected,{bitness:64,text:'D3D12CreateDevice'});
  const work=async()=>{await preview.fs.promises.writeFile(path.join(game,'Other','settings.ini'),'selected');return{ok:true};};
  const request={kind:'enhanced',config:{exePath:selected,route:'encore'}};
  assert.notEqual((await review.inventory(game)).exePath,selected,'the old scan still selects a different executable');
  const before=(await review.run(game,request,work)).preview;assert.equal(before.antiCheat,undefined);
  fs.mkdirSync(path.join(game,'Other','EasyAntiCheat'));
  await assert.rejects(review.run(game,request,work,before.token),{code:'errPreviewChanged'});
  assert.equal(fs.existsSync(path.join(game,'Other','settings.ini')),false);
  const after=(await review.run(game,request,work)).preview;
  assert.deepEqual(after.antiCheat.components,['Easy Anti-Cheat']);
  assert.equal((await review.run(game,request,work,after.token)).ok,true);
  const outsideWork=async()=>{await preview.fs.promises.writeFile(path.join(game,'Other','another.ini'),'changed');return{ok:true};};
  await assert.rejects(review.run(game,{kind:'enhanced',config:{exePath:path.join(game,'..','outside.exe')}},outsideWork),{code:'errUnsafeTarget'});
});

test('preview uses real installer, never writes game/profile; confirm matches, inventory and original restore', async t => {
  const f = fixture(t), old = fs.readFileSync(path.join(f.game, 'nvngx_dlss.dll'));
  writePe(path.join(f.game,'sl.interposer.dll'),{bitness:64,version:[2,14,0,0]});
  const plan = (await f.review.run(f.game, f.request, f.install)).preview;
  assert.equal(plan.rows.find(r => r.rel === 'nvngx_dlss.dll').action, 'replace');
  assert.equal(plan.rows.find(r => r.rel === 'nvngx_dlssnr.dll').action, 'add');
  assert.deepEqual(fs.readFileSync(path.join(f.game, 'nvngx_dlss.dll')), old);
  assert.equal(fs.existsSync(path.join(f.game, '_DLSS5_Backup')), false);
  assert.equal(fs.existsSync(path.join(f.root, 'profile')), false);
  assert.equal((await f.review.run(f.game, f.request, f.install, plan.token)).ok, true);
  assert.deepEqual(fs.readFileSync(path.join(f.game, 'nvngx_dlss.dll')), fs.readFileSync(path.join(f.payload, 'nvngx_dlss.dll')));
  const rows = (await f.review.inventory(f.game)).rows;
  assert.equal(rows.find(r => r.rel === 'nvngx_dlss.dll').version, '3.0.0.0');
  assert.equal(rows.find(r => r.rel === 'nvngx_dlss.dll').backup.version, '2.0.0.0');
  assert.ok(rows.every(r => r.loaded === 'unknown'));
  assert.equal(rows.find(r=>r.rel==='sl.interposer.dll').writtenAt,null,'preserved files are not newly written');
  const restore = async () => ({ ok: await backends.restore(f.game) });
  const undo = (await f.review.run(f.game, {kind:'restore'}, restore)).preview;
  assert.equal(undo.rows.find(r => r.rel === 'nvngx_dlssnr.dll').action, 'remove');
  await f.review.run(f.game, {kind:'restore'}, restore, undo.token);
  assert.deepEqual(fs.readFileSync(path.join(f.game, 'nvngx_dlss.dll')), old);
  assert.equal(fs.existsSync(path.join(f.game, 'nvngx_dlssnr.dll')), false);
});
test('changed source or destination invalidates preview; tokens cannot be replayed or reused for another game', async t => {
  const f = fixture(t);
  let plan = (await f.review.run(f.game, f.request, f.install)).preview;
  fs.appendFileSync(path.join(f.payload, 'nvngx_dlssnr.dll'), 'new bytes');
  await assert.rejects(f.review.run(f.game, f.request, f.install, plan.token), {code:'errPreviewChanged'});
  assert.equal(fs.existsSync(path.join(f.game, '_DLSS5_Backup')), false);
  plan = (await f.review.run(f.game, f.request, f.install)).preview;
  fs.appendFileSync(path.join(f.game, 'nvngx_dlss.dll'), 'game update');
  await assert.rejects(f.review.run(f.game, f.request, f.install, plan.token), {code:'errPreviewChanged'});
  await assert.rejects(f.review.run(f.game, f.request, f.install, plan.token), {code:'errPreviewExpired'});
  plan = (await f.review.run(f.game, f.request, f.install)).preview;
  await assert.rejects(f.review.run(f.game, {kind:'restore'}, f.install, plan.token), {code:'errPreviewExpired'});
});

test('a selected alternate executable survives rescans, scopes changes, and can be explicitly switched back', async t => {
  const f = fixture(t), {scanGame} = require('../src/core/scan');
  const first = f.config.exePath, altDir = path.join(f.game, 'Alternate');
  fs.mkdirSync(altDir);
  const alternate = path.join(altDir, 'AlternateGame.exe');
  writePe(alternate, {text:'D3D12CreateDevice'});
  const name = 'nvngx_dlss.dll', nativeA = path.join(f.game, name), nativeB = path.join(altDir, name);
  writePe(nativeB, {version:[2,5,0,0]});
  const oldA = fs.readFileSync(nativeA), oldB = fs.readFileSync(nativeB);
  const applyTo = async (exePath) => {
    const request = {kind:'install', exePath};
    const operation = async () => { await backends.install({...f.config,exePath}); return {ok:true}; };
    const plan = (await f.review.run(f.game, request, operation)).preview;
    assert.equal((await f.review.run(f.game, request, operation, plan.token)).ok, true);
    return plan;
  };
  assert.equal((await scanGame(f.game)).chosen.path, first);
  const previewB = await applyTo(alternate);
  assert.ok(previewB.rows.some(row => row.rel === path.relative(f.game,nativeB) && row.action === 'replace'));
  assert.deepEqual(fs.readFileSync(nativeA), oldA);
  assert.notDeepEqual(fs.readFileSync(nativeB), oldB);
  const fromDisk = await scanGame(f.game);
  assert.equal(fromDisk.chosen.path, alternate);
  assert.equal(fromDisk.primaryDlss.path, nativeB);
  assert.ok(!fromDisk.dlssFiles.some(file => file.path === nativeA));
  const switched = await scanGame(f.game, first);
  assert.equal(switched.chosen.path, first);
  assert.equal(switched.primaryDlss.path, nativeA);
  await applyTo(first);
  assert.deepEqual(fs.readFileSync(nativeB), oldB, 'switch restores the previous installation');
  assert.notDeepEqual(fs.readFileSync(nativeA), oldA);
  assert.equal((await scanGame(f.game)).chosen.path, first);
  assert.equal(await backends.restore(f.game), true);
  assert.deepEqual(fs.readFileSync(nativeA), oldA);
  fs.unlinkSync(nativeA);
  const targets = (await scanGame(f.game)).exeCandidates;
  assert.equal(targets.find(exe => exe.path === first).hasNativeDlss, false);
  assert.equal(targets.find(exe => exe.path === alternate).hasNativeDlss, true);
  const backup = path.join(f.game, '_DLSS5_Backup');
  fs.mkdirSync(backup, {recursive:true});
  for (const gameExe of ['missing.exe', '..' + path.sep + 'outside.exe']) {
    fs.writeFileSync(path.join(backup,'manifest.json'), JSON.stringify({version:1,game:{exe:gameExe},replaced:[],added:[]}));
    assert.equal((await scanGame(f.game)).chosen.path, first);
  }
});
test('per-game persisted version lock blocks changes/additions/drift, allows tuning and explicit restore', async t => {
  const f = fixture(t);
  let p = (await f.review.run(f.game, f.request, f.install)).preview;
  await f.review.run(f.game, f.request, f.install, p.token);
  const addon = path.join(f.game, 'custom.addon');
  const addPlugin = async () => {
    await preview.fs.promises.copyFile(path.join(f.payload,'nvngx_dlssnr.dll'), addon);
    return {ok:true};
  };
  const pluginRequest = {kind:'enhanced'};
  p = (await f.review.run(f.game,pluginRequest,addPlugin)).preview;
  assert.equal(p.impact.entries.find(entry => entry.file === 'custom.addon').role, 'plugin');
  await f.review.run(f.game,pluginRequest,addPlugin,p.token);
  await f.review.setLock(f.game, true);
  const reloaded = new ComponentReview(path.join(f.root, 'profile'));
  const locked = await reloaded.inventory(f.game);
  assert.ok(locked.lock.files['custom.addon'].sha256);
  const tune = async () => {
    await journal.transaction(f.game, async () => { const m = core.beginManifest(f.game, f.config.exePath, 'dxgi'); await core.writeTracked(m, f.game, path.join(f.game,'ReShade.ini'), '[RenoDX.MFGUnlock]\nMultiplier=3\n'); });
    return {ok:true};
  };
  p = (await reloaded.run(f.game, {kind:'enhanced'}, tune)).preview;
  assert.deepEqual(p.conflicts, []);
  assert.equal((await reloaded.run(f.game, {kind:'enhanced'}, tune, p.token)).ok, true);
  for (const name of ['extra.addon', 'extra.addon32', 'extra.addon64']) {
    const target = path.join(f.game, name);
    const change = async () => { await preview.fs.promises.copyFile(path.join(f.payload,'nvngx_dlssnr.dll'), target); return {ok:true}; };
    p = (await reloaded.run(f.game, {kind:'enhanced'}, change)).preview;
    assert.ok(p.conflicts.length, name);
    await assert.rejects(reloaded.run(f.game, {kind:'enhanced'}, change, p.token), {code:'errVersionLocked'});
    assert.equal(fs.existsSync(target), false);
  }
  fs.appendFileSync(path.join(f.game,'nvngx_dlss.dll'), 'external change');
  fs.appendFileSync(addon, 'changed plugin');
  const drift = await reloaded.inventory(f.game);
  for (const rel of ['custom.addon','nvngx_dlss.dll'])
    assert.equal(drift.rows.find(r => r.rel === rel).lockState, 'drift');
  p = (await reloaded.run(f.game, {kind:'enhanced'}, tune)).preview;
  assert.ok(p.conflicts.some(x => x.includes('偏离')));
  await reloaded.setLock(f.game, false);
  assert.equal((await reloaded.inventory(f.game)).lock, null);
});
test('failed preview and unsupported external work never leave real backup/files', async t => {
  const f = fixture(t);
  const fail = async () => { await core.writeTracked(core.beginManifest(f.game,f.config.exePath,'dxgi'),f.game,path.join(f.game,'new.ini'),'x'); throw Error('fixture error'); };
  await assert.rejects(f.review.run(f.game, f.request, fail), /fixture error/);
  assert.equal(fs.existsSync(path.join(f.game,'new.ini')), false);
  assert.equal(fs.existsSync(path.join(f.game,'_DLSS5_Backup')), false);
  const swallowed = async () => { try { preview.external('dependency', 'lumenite'); } catch {} return {ok:true}; };
  await assert.rejects(f.review.run(f.game, f.request, swallowed), error => error.dependencies[0] === 'lumenite');
});
test('another game cannot replace a shared Vulkan component pinned by this game',async t=>{
  const f=fixture(t),shared=path.join(f.root,'profile','reshade-vulkan');fs.mkdirSync(shared,{recursive:true});
  const dll=path.join(shared,'ReShade64.dll');writePe(dll,{bitness:64,version:[6,7,0,0]});
  const manifest=core.beginManifest(f.game,f.config.exePath,'vulkan');manifest.vulkanLayer={owned:true,dir:shared};await core.saveActiveManifest(f.game,manifest);
  await f.review.setLock(f.game,true);
  assert.equal((await f.review.inventory(f.game)).rows.find(r=>r.scope==='shared').lockState,'match');
  const other=path.join(f.root,'OtherGame');fs.mkdirSync(other);writePe(path.join(other,'Other.exe'),{bitness:64,text:'D3D12CreateDevice'});
  const work=async()=>{await preview.fs.promises.copyFile(path.join(f.payload,'nvngx_dlss.dll'),dll);return {ok:true};};
  const plan=(await f.review.run(other,{kind:'enhanced'},work)).preview;
  assert.ok(plan.conflicts.some(c=>c.includes('共享组件锁')));
  await assert.rejects(f.review.run(other,{kind:'enhanced'},work,plan.token),{code:'errVersionLocked'});
});

test('unrelated game records and lock changes leave a game-local preview usable', async t => {
  const f = fixture(t);
  const other = path.join(f.root, 'other');
  fs.mkdirSync(other);
  writePe(path.join(other, 'Game.exe'), {text:'D3D12CreateDevice'});
  writePe(path.join(other, 'nvngx_dlss.dll'), {bitness:64, version:[2,0,0,0]});
  const plan = (await f.review.run(f.game, f.request, f.install)).preview;
  await f.review.setLock(other, true);
  // An unreadable record cannot answer questions about shared pins, but it has
  // no authority over a purely local change to another game's files.
  fs.writeFileSync(f.review.file(other), '{');
  assert.equal((await f.review.run(f.game, f.request, f.install, plan.token)).ok, true);
  assert.equal(fs.readFileSync(f.review.file(other), 'utf8'), '{');
  const shared = path.join(f.root, 'profile', 'reshade-vulkan', 'ReShade64.dll');
  const updateShared = async () => {
    await preview.fs.promises.mkdir(path.dirname(shared), {recursive:true});
    await preview.fs.promises.copyFile(path.join(f.payload, 'nvngx_dlss.dll'), shared);
    return {ok:true};
  };
  await assert.rejects(f.review.run(f.game, f.request, updateShared), {code:'errComponentRecord'});
  assert.equal(fs.existsSync(shared), false);
});
test('prepared dependency proof detects edited files and additional loose files',t=>{
  const f=fixture(t),proof=require('../src/core/cache-proof');
  proof.save(f.payload,'verified-archive');assert.equal(proof.valid(f.payload,'verified-archive'),true);
  fs.appendFileSync(path.join(f.payload,'nvngx_dlss.dll'),'tamper');assert.equal(proof.valid(f.payload,'verified-archive'),false);
  proof.save(f.payload,'verified-archive');fs.writeFileSync(path.join(f.payload,'new.dll'),'unplanned');assert.equal(proof.valid(f.payload,'verified-archive'),false);
});
