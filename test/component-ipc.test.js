'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),os=require('os'),vm=require('vm');
const {createRequire}=require('module');
const {writePe,writeNr}=require('./fixtures/pe');

test('preset component undo previews only its files, rechecks edits and preserves independent choices', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-preset-undo-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const game = path.join(root, 'game'), user = path.join(root, 'profile');
  writePe(path.join(game,'Game.exe'), {bitness:64,text:'D3D12CreateDevice'});
  const sr = writePe(path.join(game,'nvngx_dlss.dll'), {bitness:64,version:[2,0,0,0],text:'nvngx_dlss.pdb'});
  const nr = writeNr(path.join(game,'nvngx_dlssnr.dll'),'310.8.0.0');
  const originals = [sr,nr].map(file => fs.readFileSync(file));
  const {ComponentLibrary} = require('../src/core/component-library');
  const {ComponentReview} = require('../src/core/component-review');
  const library = new ComponentLibrary(user), review = new ComponentReview(user);
  const pack = (component, filename, n) => library.importPackage({component,files:{
    [filename]:writePe(path.join(root,String(n),filename), {bitness:64,version:[n,0,0,0],text:filename.replace('.dll','.pdb')})
  }});
  const sr2 = await pack('dlss-sr','nvngx_dlss.dll',2), sr3 = await pack('dlss-sr','nvngx_dlss.dll',3);
  const model = version => library.importPackage({component:'dlss-nr',files:{
    'nvngx_dlssnr.dll':writeNr(path.join(root,version,'nvngx_dlssnr.dll'),version)
  }});
  const nr1 = await model('310.9.1.0'), nr2 = await model('310.9.16.0');
  await library.select(game,{'dlss-nr':nr1.id});
  const main = path.resolve(__dirname,'../main.js'), realRequire = createRequire(main), handlers = new Map();
  const electron = {app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>user},
    ipcMain:{handle:(name, fn)=>handlers.set(name,fn)}};
  const context = vm.createContext({library,review,require:name=>name==='electron' ? electron : realRequire(name),
    __dirname:path.dirname(main),process:require('./fixtures/offline-process')(),Buffer,console});
  vm.runInContext(fs.readFileSync(main,'utf8'),context,{filename:main});
  vm.runInContext('unifiedComponents=library; componentReview=review;',context);
  const event = {sender:{send(){}}};
  const apply = token => handlers.get('library-apply')(event,game,token,{'dlss-sr':sr3.id},'patch','画质');
  const latest = async () => (await handlers.get('library-selection')(event,game,true)).presetRollback;
  const normal = token => handlers.get('library-apply')(event,game,token,{'dlss-sr':sr3.id},'patch');
  const normalPreview = await normal();
  assert.equal(normalPreview.ok,true,normalPreview.message);
  const rename = fs.promises.rename;
  const fault = t.mock.method(fs.promises,'rename',async (from,to) => {
    if (to === library.profileFile(game)) throw Object.assign(Error('profile disk full'),{code:'ENOSPC'});
    return rename(from,to);
  });
  let failed;
  try { failed = await normal(normalPreview.preview.token); }
  finally { fault.mock.restore(); }
  assert.equal(failed.ok,false);
  assert.match(failed.message,/profile disk full/);
  assert.deepEqual(fs.readFileSync(sr),originals[0]);
  assert.deepEqual(library.profile(game).selected,{'dlss-nr':nr1.id});
  assert.equal(require('../src/core/backend-manager').readManifest(game),null);
  const before = await apply();
  assert.equal(before.ok,true,before.message);
  assert.deepEqual(Array.from(before.preview.rows.filter(row=>row.action!=='keep'),row=>row.rel), ['nvngx_dlss.dll']);
  assert.equal(await latest(),undefined);
  const failProfileWrite = () => t.mock.method(library,'savePresetChoices',async()=>{throw Error('preset profile write failed');});
  const failCommit = () => {
    const pending = require('../src/core/file-journal').pendingPath(game), unlink = fs.promises.unlink;
    let failed = false;
    return t.mock.method(fs.promises,'unlink',async file => {
      if (!failed && file === pending) { failed = true; throw Error('preset commit failed'); }
      return unlink(file);
    });
  };
  const applyFault = failProfileWrite();
  try { assert.match((await apply(before.preview.token)).message,/profile write failed/); }
  finally { applyFault.mock.restore(); }
  assert.deepEqual(fs.readFileSync(sr),originals[0]);
  assert.equal(await latest(),undefined);
  const applyPlan = await apply(), applyCommit = failCommit();
  try { assert.match((await apply(applyPlan.preview.token)).message,/preset commit failed/); }
  finally { applyCommit.mock.restore(); }
  assert.deepEqual(fs.readFileSync(sr),originals[0]);
  assert.deepEqual(library.profile(game).selected,{'dlss-nr':nr1.id});
  assert.equal((await apply((await apply()).preview.token)).ok,true);
  const receipt = await latest();
  assert.equal(receipt.name,'画质');
  assert.equal(receipt.files,1);
  assert.deepEqual(fs.readFileSync(nr),originals[1]);
  const undo = token => handlers.get('library-rollback')(event,game,receipt.id,token);
  const stale = await undo();
  assert.equal(stale.ok,true,stale.message);
  await library.select(game,{'dlss-nr':nr2.id,'dlss-sr':sr2.id});
  const expired = await undo(stale.preview.token);
  assert.equal(expired.ok,false);
  assert.equal(expired.code,'errPreviewExpired','a changed profile invalidates the old approval');
  const conflicting = await undo();
  assert.equal(conflicting.ok,false);
  assert.match(conflicting.message,/预设应用后/,'a new preview still catches the conflicting choice');
  await library.select(game,{'dlss-nr':nr2.id,'dlss-sr':sr3.id});
  const diskPlan = await undo(), current = fs.readFileSync(sr);
  fs.writeFileSync(sr,'manual edit');
  assert.equal((await undo(diskPlan.preview.token)).ok,false);
  assert.equal(fs.readFileSync(sr,'utf8'),'manual edit');
  fs.writeFileSync(sr,current);
  const undoPlan = await undo(), undoFault = failProfileWrite();
  try { assert.match((await undo(undoPlan.preview.token)).message,/profile write failed/); }
  finally { undoFault.mock.restore(); }
  assert.deepEqual(fs.readFileSync(sr),current);
  assert.equal((await latest()).id,receipt.id);
  const retryPlan = await undo(), undoCommit = failCommit();
  try { assert.match((await undo(retryPlan.preview.token)).message,/preset commit failed/); }
  finally { undoCommit.mock.restore(); }
  assert.deepEqual(fs.readFileSync(sr),current);
  assert.deepEqual(library.profile(game).selected,{'dlss-nr':nr2.id,'dlss-sr':sr3.id});
  const fresh = await undo();
  assert.equal((await undo(fresh.preview.token)).ok,true);
  assert.equal(await latest(),undefined);
  assert.deepEqual(library.profile(game).selected,{'dlss-nr':nr2.id});
  assert.deepEqual([sr,nr].map(file=>fs.readFileSync(file)), originals);
});

test('changed and cleared component choices survive a restart on either side of a game commit', async t => {
  const {ComponentLibrary} = require('../src/core/component-library');
  const journal = require('../src/core/file-journal');
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nf-preset-restart-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const script = `
    const [game,user,phase] = process.argv.slice(1);
    const fs = require('node:fs'), path = require('node:path');
    const journal = require('./src/core/file-journal');
    const lib = new (require('./src/core/component-library').ComponentLibrary)(user);
    const unlink = fs.promises.unlink;
    fs.promises.unlink = async file => {
      await unlink(file);
      if (phase === 'after' && file === journal.pendingPath(game)) process.exit(0);
    };
    journal.transaction(game,async () => {
      const file = path.join(game,'component.dll');
      await journal.capture(game,file);
      fs.writeFileSync(file,'new');
      await lib.savePresetChoices(game,{component:'new','dlss-nr':''},{component:'old','dlss-nr':'original-model'});
      if (phase === 'before') process.exit(0);
    }).then(() => process.exit(1), err => { console.error(err); process.exit(2); });
  `;
  for (const phase of ['before','after']) {
    const game = path.join(root,phase), user = path.join(root,'profile'), file = path.join(game,'component.dll');
    fs.mkdirSync(game);
    fs.writeFileSync(file,'old');
    await new ComponentLibrary(user).savePresetChoices(game,{component:'old','dlss-nr':'original-model'},{});
    require('node:child_process').execFileSync(process.execPath,['-e',script,game,user,phase],{cwd:path.resolve(__dirname,'..')});
    const lib = new ComponentLibrary(user), expected = phase === 'before' ? 'old' : 'new';
    const selection = phase === 'before' ? {component:'old','dlss-nr':'original-model'} : {component:'new'};
    assert.deepEqual(lib.profile(game).selected,selection);
    assert.equal(await journal.recover(game),phase === 'before');
    assert.equal(fs.readFileSync(file,'utf8'),expected);
    assert.deepEqual(lib.profile(game).selected,selection);
  }
});

test('component location opens the containing plugin folder, and rejects missing or outside files', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nf-open-component-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const game = path.join(root,'Game'), plugin = path.join(game,'Engine','Plugins','Streamline');
  fs.mkdirSync(plugin,{recursive:true});
  fs.writeFileSync(path.join(plugin,'sl.interposer.dll'),'fixture');
  const main = path.resolve(__dirname,'../main.js'), realRequire = createRequire(main), handlers = new Map(), opened = [];
  const electron = {app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>root},
    ipcMain:{handle:(id,fn)=>handlers.set(id,fn)}, shell:{openPath:async dir=>{opened.push(dir);return '';}}};
  const host = Object.create(process); host.on = () => host;
  const context = vm.createContext({game, require:id=>id==='electron'?electron:realRequire(id), __dirname:path.dirname(main), process:host, Buffer, console});
  vm.runInContext(fs.readFileSync(main,'utf8'),context,{filename:main});
  vm.runInContext('lastGames = [{dir:game}]',context);
  const open = handlers.get('open-component-folder'), rel = path.relative(game,path.join(plugin,'sl.interposer.dll'));
  assert.equal((await open(null,game,rel,'game')).ok,true);
  for (const [dir,file,scope] of [[game,'missing.dll','game'],[game,'../outside.dll','game'],[root,rel,'game'],[game,rel,'shared']]) {
    assert.equal((await open(null,dir,file,scope)).ok,false);
  }
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    Object.defineProperty(process, 'platform', {...original, value:'linux'});
    const other = path.join(root,'game');
    fs.mkdirSync(path.dirname(path.join(other,rel)), {recursive:true});
    fs.writeFileSync(path.join(other,rel),'fixture');
    assert.equal((await open(null,other,rel,'game')).ok,false, 'a different Linux directory is outside the library');
    assert.equal(handlers.get('games-batch-scan')({sender:{}},[other]).ok,false);
  } finally { Object.defineProperty(process, 'platform', original); }
  assert.deepEqual(opened,[plugin]);
});

for (const phase of ['initialization','catalog read']) {
test(`cancelling a component download during library ${phase} prevents the transfer and permits retry`, async () => {
  const main = path.resolve(__dirname, '../main.js'), realRequire = createRequire(main), handlers = new Map();
  const electron = {app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>os.tmpdir()},
    ipcMain:{handle:(name,handler)=>handlers.set(name,handler)}};
  const host = Object.create(process); host.on = () => host;
  const context = vm.createContext({require:name=>name === 'electron' ? electron : realRequire(name),
    __dirname:path.dirname(main),process:host,Buffer,console});
  vm.runInContext(fs.readFileSync(main,'utf8'),context,{filename:main});
  let finishWait, initializations = 0, downloads = 0, cancellations = 0;
  context.library = {initialized:true, init:async()=>{
    if (++initializations === 1 && phase === 'initialization') await new Promise(resolve=>{ finishWait = resolve; });
  }, list:async()=>{ await new Promise(resolve=>{ finishWait = resolve; }); return {ok:true}; }};
  context.updater = {status:()=>({}), download:async()=>{ downloads++; return {ok:true}; },cancel:()=>{ cancellations++; return {ok:true}; }};
  context.runtime = {list:()=>[]};
  vm.runInContext('unifiedComponents=library; componentUpdates=updater; runtimeCache=runtime',context);
  const event = {sender:{send(){},isDestroyed:()=>false}};
  const download = () => handlers.get('library-download')(event,'fixture');
  const read = phase === 'catalog read' ? handlers.get('library-components')() : null;
  const pending = download();
  const competing = await handlers.get('library-download')({sender:{}},'other');
  assert.equal(competing.code,'errJobBusy','a rejected competing request must preserve the first cancellation owner');
  handlers.get('library-cancel')({sender:{}});
  assert.equal(cancellations,0,'another window cannot cancel this request');
  assert.equal(handlers.get('library-cancel')(event,{discard:true}).code,'transferChanged');
  handlers.get('library-cancel')(event,{discard:false});
  assert.equal(cancellations,0,'a queued cancellation cannot discard a later transfer or abort an unrelated version check');
  finishWait();
  if (read) await read;
  assert.equal((await pending).cancelled,true,'cancellation must survive the pre-download wait');
  assert.equal(downloads,0,'a cancelled request must not start downloading later');
  if (read) assert.equal(initializations,0,'a cancelled queued request need not start initialization');
  assert.equal((await download()).ok,true);
  assert.equal(downloads,1,'the next explicit request can start normally');
});
}

for (const kind of ['prepare', 'library']) {
  test(`only the confirmed file and download phase can discard ${kind} segments`, async () => {
    const main = path.resolve(__dirname, '../main.js'), realRequire = createRequire(main), handlers = new Map();
    const electron = {app:{setAppUserModelId(){}, whenReady:()=>({then(){}}), on(){}, getPath:()=>os.tmpdir()},
      ipcMain:{handle:(name,fn)=>handlers.set(name,fn)}};
    const host = Object.create(process); host.on = () => host;
    const context = vm.createContext({require:id=>id === 'electron' ? electron : realRequire(id),
      __dirname:path.dirname(main), process:host, AbortController, Buffer, console});
    vm.runInContext(fs.readFileSync(main,'utf8'),context,{filename:main});

    let started, finish;
    const startDownload = () => new Promise(resolve => { finish = resolve; started(); });
    const cancellations = [];
    const service = {pack:id=>({name:id}), prepare:startDownload, download:startDownload,
      cancel:options=>{ cancellations.push(options); finish({ok:false,cancelled:true}); return {ok:true}; }};
    context.service = service;
    vm.runInContext('runtimeCache=service; componentUpdates=service; unifiedComponents={init:async()=>{}}',context);
    let sent;
    const event = {sender:{isDestroyed:()=>false, send:(_channel,p)=>{sent=p;}}};
    const begin = async () => {
      const ready = new Promise(resolve=>{started=resolve;});
      const pending = kind === 'prepare' ? handlers.get('component-prepare')(event,['runtime:first','runtime:second'])
        : handlers.get('library-download')(event,'same-release');
      await ready;
      return {pending};
    };
    const cancel = handlers.get(kind === 'prepare' ? 'component-cancel-prepare' : 'library-cancel');
    const discard = token => cancel(event,{discard:true,discardToken:token});
    const progress = (id,stage,loaded = 1) => {
      service.onProgress({id,stage,name:'same-name.zip',loaded,total:2});
      return sent.discardToken;
    };
    const first = await begin();
    const opened = progress('first','download');
    assert.ok(opened);
    assert.equal(progress('first','download'), opened, 'byte updates retain the confirmation');
    assert.equal(cancel({sender:{}},{discard:true,discardToken:opened}).code,'transferChanged');
    if (kind === 'prepare') {
      assert.notEqual(progress('second','download'), opened);
      assert.equal(discard(opened).code,'transferChanged','the renderer still shows the first file');
    }
    const current = sent.discardToken;
    assert.equal(progress('second','download',2),undefined);
    assert.equal(discard(current).code,'transferChanged','all bytes are on disk and the archive may already be hashing');
    const restarted = progress('second','download',0);
    assert.ok(restarted && restarted !== current,'a fresh download phase after a hash retry needs a new confirmation');
    assert.equal(progress('second','verify'),undefined);
    assert.equal(discard(restarted).code,'transferChanged');
    finish({ok:true}); await first.pending;
    assert.equal(discard(opened).code,'transferChanged','a finished download must not cancel a version check');
    const retry = await begin();
    const fresh = progress('first','download');
    assert.notEqual(fresh,opened);
    assert.equal(discard(opened).code,'transferChanged','a retry of the same asset owns fresh segments');
    assert.equal(cancellations.length,0);
    assert.equal(discard(fresh).ok,true);
    assert.equal(cancellations.length,1);
    assert.equal(cancellations[0].discard,true);
    assert.equal(discard(fresh).code,'transferChanged','a confirmation is consumed once');
    assert.equal((await retry.pending).cancelled,true);
  });
}

test('queued runtime preparation honours owner cancellation before touching the cache', async t => {
  const main = path.resolve(__dirname,'../main.js'), realRequire = createRequire(main), handlers = new Map();
  const electron = {app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>os.tmpdir()},
    ipcMain:{handle:(id,fn)=>handlers.set(id,fn)}};
  const host = Object.create(process); host.on = () => host;
  const context = vm.createContext({require:id=>id==='electron'?electron:realRequire(id),__dirname:path.dirname(main),process:host,AbortController,Buffer,console});
  vm.runInContext(fs.readFileSync(main,'utf8'),context,{filename:main});
  let finishRead, starts = 0;
  context.library = {initialized:true,list:()=>new Promise(resolve=>{finishRead=()=>resolve({ok:true});})};
  context.runtime = {list:()=>[],pack:()=>({name:'fixture'}),prepare:async()=>{starts++;return {ok:true};}};
  vm.runInContext('unifiedComponents=library; runtimeCache=runtime; componentUpdates={status:()=>({})}',context);
  const event = {sender:{send(){},isDestroyed:()=>false}}, other = {sender:{}};
  const prepare = sender=>handlers.get('component-prepare')(sender,['runtime:fixture']);
  const read = handlers.get('library-components')();
  const pending = prepare(event);
  assert.equal((await prepare(other)).code,'errJobBusy');
  handlers.get('component-cancel-prepare')(other);
  handlers.get('component-cancel-prepare')(event);
  finishRead();
  await read;
  assert.equal((await pending).cancelled,true);
  assert.equal(starts,0);
  assert.equal((await prepare(event)).ok,true);
  assert.equal(starts,1);

  for (const outcome of ['cancelled', 'failed']) {
    context.library.initialized = true;
    context.runtime.prepare = async () => {
      // The first pack is already published and reusable when the next pack stops.
      if (outcome === 'failed') throw Error('second pack unavailable');
      return {ok:false,cancelled:true};
    };
    const stopped = await handlers.get('component-prepare')(event,['runtime:first','runtime:second']);
    assert.equal(stopped.ok,false);
    assert.equal(context.library.initialized,false,'the next catalog read must index packs completed before ' + outcome);
  }
  context.runtime.prepare = async () => ({ok:true});
  const {RANKFTW_NR_310916:model} = require('../src/core/component-definitions');
  const {ComponentUpdates} = require('../src/core/component-updates');
  const transfers = [];
  t.mock.method(ComponentUpdates.prototype,'download',async function(id, source) {
    transfers.push([id,source.priority]);
    this.onProgress({stage:'verify'});
    return {ok:true};
  });
  context.library.root = os.tmpdir();
  const progress = [];
  event.sender.send = (channel,detail)=>progress.push([channel,detail.stage]);
  const prepareModel = deps => handlers.get('component-prepare')(event,deps,{priority:'official'});
  assert.equal((await prepareModel(['runtime:fixture','model:' + model.id,'model:' + model.id])).ok,true);
  assert.deepEqual(transfers,[[model.id,'official']]);
  assert.ok(progress.some(([channel,stage])=>channel === 'component-progress' && stage === 'verify'));
  assert.equal((await prepareModel(['model:unknown'])).ok,false);
  assert.equal(transfers.length,1);
});

test('component preparation passes source priority, range requests and progress through all bridge download paths', async t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(),'nf-bridge-sources-'));
  t.after(() => fs.rmSync(profile,{recursive:true,force:true}));
  const {DGVOODOO,LUMENITE} = require('../src/core/runtime-components');
  const opti = require('../src/core/optiscaler').RELEASES[1];
  // Exercise a cold installation even when the developer checkout has offline payloads.
  const exists = fs.existsSync;
  t.mock.method(fs, 'existsSync', file => /(?:dgVoodoo2-2\.87\.5|LumeniteFX-f8cbbb4e)\.zip$/i.test(file) ? false : exists(file));
  const main = path.resolve(__dirname,'../main.js'), realRequire = createRequire(main), handlers = new Map();
  const requests = [], events = [];
  const electron = {app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>profile},
    ipcMain:{handle:(id,fn)=>handlers.set(id,fn)}, net:{fetch:async (url, {headers}) => {
      requests.push({url,range:headers.Range}); return new Response(null,{status:404});
    }}};
  const host = Object.create(process); host.on = () => host;
  const context = vm.createContext({require:id=>id==='electron'?electron:realRequire(id),__dirname:path.dirname(main),process:host,AbortController,Buffer,console});
  vm.runInContext(fs.readFileSync(main,'utf8'),context);
  vm.runInContext('runtimeCache={}',context);
  const mirror = 'https://mirror.example/';
  const event = {sender:{isDestroyed:()=>false,send:(_channel,p)=>events.push(p)}};
  for (const [id,asset,priority] of [['dgvoodoo',DGVOODOO,'mirror'],['lumenite',LUMENITE,'official'],['optiscaler:'+opti.version,opti,'mirror']]) {
    requests.length = events.length = 0;
    const result = await handlers.get('component-prepare')(event,[id],{mirror,priority});
    assert.equal(result.ok,false);
    assert.match(result.message,/404/);
    const expected = [mirror + asset.url, asset.url];
    assert.deepEqual(requests.map(r=>r.url),priority==='mirror'?expected:expected.reverse());
    assert.ok(requests.every(r=>r.range === (asset.size >= 8*1024*1024 ? 'bytes=0-1048575' : undefined)));
    assert.ok(events.some(p=>p.stage==='download' && p.discardToken && p.total===asset.size && p.source==='mirror.example'));
  }
});

test('component browsers share reads during update checks and wait for committed game writes', async () => {
  const main = path.resolve(__dirname, '../main.js');
  const realRequire = createRequire(main);
  const handlers = new Map();
  const electron = {app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>os.tmpdir()},
    ipcMain:{handle:(name, handler)=>handlers.set(name, handler)}};
  const context = vm.createContext({require: name=>name === 'electron' ? electron : realRequire(name), __dirname:path.dirname(main), process, Buffer, console});
  vm.runInContext(fs.readFileSync(main, 'utf8'), context, {filename:main});
  let finishCheck, finishRead, finishWrite, reads = 0, invalidations = 0;
  context.library = { list: async () => {
    reads++;
    if (reads === 1) await new Promise(resolve => { finishRead = resolve; });
    return {ok:true};
  }};
  context.updater = { status: () => ({}), check: () => new Promise(resolve => { finishCheck = resolve; }) };
  context.runtime = { list: () => [] };
  context.inspector = { invalidate() { invalidations++; } };
  vm.runInContext('unifiedComponents=library; componentUpdates=updater; runtimeCache=runtime; gameInspection=inspector', context);
  const list = () => handlers.get('library-components')();
  const checked = handlers.get('library-check')();
  const first = list(), same = list();
  assert.equal(reads, 1);
  finishRead();
  assert.ok((await first).ok && (await same).ok);
  assert.equal(invalidations, 0);
  finishCheck({ok:true});
  await checked;
  const write = vm.runInContext('exclusiveMutation', context)(() => new Promise(resolve => { finishWrite = resolve; }));
  const waiting = list();
  assert.equal(reads, 1);
  context.library.initialized = true;
  assert.equal((await list()).ok, true, 'a seeded global list stays readable during the write');
  finishWrite({ok:true});
  assert.equal((await waiting).ok, true);
  await write;
  assert.equal(reads, 3);
  assert.equal(invalidations, 1);

  const game = path.join(os.tmpdir(), 'preset-game');
  let saved = { example:'old' }, finishSelection;
  context.library.profile = () => ({selected:saved});
  context.library.profileForView = async () => context.library.profile();
  context.library.select = async (_dir, selection) => {
    await new Promise(resolve => { finishSelection = resolve; });
    saved = selection;
    return {ok:true};
  };
  const applySelection = handlers.get('library-select')({},game,{example:'new'});
  const current = handlers.get('library-selection')({},game);
  assert.equal((await handlers.get('library-selection')({},game + '-other')).selected.example,'old');
  finishSelection();
  await applySelection;
  assert.equal((await current).selected.example,'new');
  assert.equal(reads,3,'reading preset selections must never list the catalog or inventory');
});
test('game OptiScaler preference accepts only versions still in the picker when saving',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'opti-preference-')), game=path.join(root,'Game');
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const main=path.resolve(__dirname,'../main.js'),realRequire=createRequire(main),handlers=new Map();
 const electron={app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>root},ipcMain:{handle:(n,f)=>handlers.set(n,f)}};
 const context=vm.createContext({require:id=>id==='electron'?electron:realRequire(id),__dirname:path.dirname(main),process,Buffer,console});
 vm.runInContext(fs.readFileSync(main,'utf8'),context,{filename:main});
 const list=()=>handlers.get('optiscaler-builds')(null,game);
 fs.mkdirSync(game);
 const save=version=>handlers.get('set-optiscaler-build')(null,game,version);
 const optional=require('../src/core/optiscaler').RELEASES.find(r=>r.optionalUpdate);
 const base=path.join(root,'components','OptiScaler-'+optional.version);
 fs.mkdirSync(base,{recursive:true});
 fs.writeFileSync(path.join(base,'.preview-proof.json'),'{}');
 fs.closeSync(fs.openSync(base+'.zip','w'));
 fs.truncateSync(base+'.zip',optional.size);
 assert.ok(list().builds.some(row=>row.version===optional.version));
 fs.unlinkSync(base+'.zip');
 assert.equal(list().builds.find(row=>row.version===optional.version).cached,false);
 assert.equal(save(optional.version),optional.version,'a reviewed build can be pinned before download');
 assert.equal(list().current,optional.version);
 assert.ok(!fs.existsSync(base+'.zip'),'saving never downloads an archive');
 assert.throws(()=>save('unrecognised'),/不可选|unavailable/);
 const chosen=list().builds.find(row=>row.version!==list().current).version;
 vm.runInContext('mutationBusy=true',context);
 assert.throws(()=>save(chosen),/操作正在进行|in progress/);
 vm.runInContext('mutationBusy=false',context);
 assert.equal(save(chosen),chosen);
 assert.equal(list().current,chosen);
});

test('the F7 file picker exports the selected bundled architecture only after checksum verification',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'export-f7-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const main=path.resolve(__dirname,'../main.js'),realRequire=createRequire(main),handlers=new Map();
 let choice;
 const electron={app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>root},
   BrowserWindow:{fromWebContents:()=>null},ipcMain:{handle:(n,f)=>handlers.set(n,f)},
   dialog:{showSaveDialog:async()=>choice}};
 const context=vm.createContext({require:name=>name==='electron'?electron:realRequire(name),__dirname:path.dirname(main),process,Buffer,console});
 vm.runInContext(fs.readFileSync(main,'utf8'),context,{filename:main});
 const save=bits=>handlers.get('save-monitor-addon')({sender:{}},bits);
 const files=[32,64].map(bits=>{
   const name='dlss5-zh-cn.addon'+bits, bytes=Buffer.from('fixture '+bits);
   fs.writeFileSync(path.join(root,name),bytes);
   return {path:name,size:bytes.length,sha256:require('crypto').createHash('sha256').update(bytes).digest('hex')};
 });
 context.runtime={bundledRoot:root,pack:()=>({files})};
 vm.runInContext('runtimeCache=runtime',context);
 choice={canceled:true};assert.equal((await save(64)).cancelled,true);
 choice={filePath:path.join(root,'export')};
 for(const bits of [32,64]){
   assert.equal((await save(bits)).ok,true);
   assert.equal(fs.readFileSync(choice.filePath,'utf8'),'fixture '+bits);
 }
 fs.writeFileSync(path.join(root,files[0].path),'tampered');
 assert.equal((await save(32)).ok,false);
 assert.equal(fs.readFileSync(choice.filePath,'utf8'),'fixture 64');
});
test('real main IPC previews before install, records only committed work, enforces tokens and persisted lock',async t=>{
 require('./fixtures/payload').use(t);
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'component-ipc-')),game=path.join(root,'Game');fs.mkdirSync(game);
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const exe=path.join(game,'Game.exe');writePe(exe,{bitness:64,text:'D3D12CreateDevice',size:131072});
 writePe(path.join(game,'nvngx_dlss.dll'),{bitness:64,version:[2,3,0,0]});
 const main=path.resolve(__dirname,'../main.js'),realRequire=createRequire(main),handlers=new Map(),jobs=[];
 const stubs={electron:{app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>path.join(root,'Profile')},ipcMain:{handle:(n,f)=>handlers.set(n,f)},dialog:{showMessageBox:async()=>({response:0})}},
 './src/core/install-guards':{assertGameClosed:async()=>{},gpuInfo:async()=>[],driverNeuralFault:()=>false}};
 const context=vm.createContext({require:name=>stubs[name]||realRequire(name),__dirname:path.dirname(main),process:require('./fixtures/offline-process')(),Buffer,console});
 vm.runInContext(fs.readFileSync(main,'utf8'),context,{filename:main});
 const event={sender:{send:(_n,e)=>jobs.push(e)}};
 const operation=token=>handlers.get('install')(event,game,exe,'native','d3d12',token);
 const before=fs.readFileSync(path.join(game,'nvngx_dlss.dll'));
 const first=await operation();assert.equal(first.ok,true,JSON.stringify(first));assert.ok(first.preview);
 assert.equal(fs.existsSync(path.join(game,'_DLSS5_Backup')),false);
 assert.deepEqual(fs.readFileSync(path.join(game,'nvngx_dlss.dll')),before);
 assert.equal(jobs.length,0,'preview emits no installed events');
 assert.equal(handlers.get('history')().rows.length,0);
 const done=await operation(first.preview.token);assert.equal(done.ok,true,JSON.stringify(done));
 assert.equal(handlers.get('history')().rows.length,1);
 assert.equal((await operation(first.preview.token)).code,'errPreviewExpired');
 const inventory=await handlers.get('component-inventory')(event,game);assert.equal(inventory.ok,true);assert.ok(inventory.rows.length);
 assert.equal((await handlers.get('component-lock')(event,game,true)).ok,true);
 assert.ok((await handlers.get('component-inventory')(event,game)).lock);
 await t.test('restoring original files clears only reviewed version choices for this game at commit',async t=>{
   const {ComponentLibrary}=require('../src/core/component-library');
   const library=new ComponentLibrary(path.join(root,'Profile'));
   const journal=require('../src/core/file-journal');
   const sibling=path.join(root,'Another game');
   fs.mkdirSync(sibling);
   const saved=dir=>({...library.profile(dir),selected:{'dlss-sr':'previous-package'},history:[{id:'kept'}]});
   const other=saved(sibling), profile=saved(game);
   await journal.atomicJson(library.profileFile(sibling),other);
   await journal.atomicJson(library.profileFile(game),profile);
   const restore=token=>handlers.get('restore')(event,game,token);
   const stale=(await restore()).preview;
   assert.ok(stale.lock);
   await handlers.get('component-lock')(event,game,false);
   const unlocked=(await restore()).preview;
   assert.equal(unlocked.lock,null);
   // An independent writer cannot invalidate the main process's in-memory tickets.
   const otherWriter=new (require('../src/core/component-review').ComponentReview)(path.join(root,'Profile'));
   await otherWriter.setLock(game,true);
   assert.equal((await restore(unlocked.token)).code,'errPreviewChanged');
   assert.ok((await handlers.get('component-inventory')(event,game)).lock);
   const beforeSelectionChange=(await restore()).preview;
   assert.equal(stale.clearedSelections,1);
   assert.deepEqual(library.profile(game),profile);
   profile.selected['dlss-fg']='another-package';
   await journal.atomicJson(library.profileFile(game),profile);
   assert.equal((await restore(beforeSelectionChange.token)).code,'errPreviewChanged');
   const installed=fs.readFileSync(path.join(game,'nvngx_dlss.dll'));
   const retry=(await restore()).preview;
   const write=journal.atomicJson;
   const fault=t.mock.method(journal,'atomicJson',async (file,data)=>{
     if(file===library.profileFile(game) && !require('../src/core/preview-fs').active()) throw Error('profile write failed');
     return write(file,data);
   });
   try { assert.equal((await restore(retry.token)).ok,false); } finally { fault.mock.restore(); }
   assert.deepEqual(library.profile(game),profile);
   assert.deepEqual(fs.readFileSync(path.join(game,'nvngx_dlss.dll')),installed);
   assert.ok((await handlers.get('component-inventory')(event,game)).lock);
   const plan=(await restore()).preview;
   assert.equal(plan.clearedSelections,2);
   assert.equal((await restore(plan.token)).ok,true);
   assert.deepEqual(library.profile(game),{...profile,selected:{}});
   assert.deepEqual(library.profile(sibling),other);
   assert.deepEqual(fs.readFileSync(path.join(game,'nvngx_dlss.dll')),before);
   assert.equal((await handlers.get('component-inventory')(event,game)).lock,null);
 });
 await t.test('classic Feeder install IPC previews and commits bundled motion on a cold cache',async()=>{
   const legacy=path.join(root,'Legacy'),target=writePe(path.join(legacy,'Game.exe'),{text:'D3D11CreateDevice'});
   const install=token=>handlers.get('install')(event,legacy,target,'feeder','d3d11',token);
   const first=await install();
   assert.equal(first.ok,true,JSON.stringify(first));
   assert.ok(first.preview.optionalDependencies.includes('lumenite'));
   assert.deepEqual(fs.readdirSync(legacy),['Game.exe']);
   const done=await install(first.preview.token);
   assert.equal(done.ok,true,JSON.stringify(done));
   assert.equal(require('../src/core/backend-manager').readManifest(legacy).feeder.provider,2);
   assert.ok(fs.existsSync(path.join(legacy,'reshade-shaders','Shaders','vort_Motion.fx')));
 });
});
