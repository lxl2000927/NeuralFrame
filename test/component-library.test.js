'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),os=require('os');
const {writePe,writeNr}=require('./fixtures/pe');
const {ComponentLibrary,digest,hash,safe}=require('../src/core/component-library');
const {ComponentUpdates,candidates,allowedAsset,unpack,mapFiles}=require('../src/core/component-updates');
const {ComponentReview}=require('../src/core/component-review');
const journal=require('../src/core/file-journal'),apply=require('../src/core/apply'),backends=require('../src/core/backend-manager');
const deploy=require('../src/core/component-deploy');
const pairedRenoDxMfg=path.join(require('./fixtures/payload').root,'enhanced/mfg/renodx-mfgunlock.addon64');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'unified-library-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const game=path.join(root,'game'),source=path.join(root,'source'),userData=path.join(root,'profile');fs.mkdirSync(game);fs.mkdirSync(source);
  const exe=path.join(game,'Game.exe');writePe(exe,{bitness:64,text:'D3D12CreateDevice'});
  const dll=(name,v)=>{const f=path.join(source,name);writePe(f,{bitness:64,version:[v,0,0,0],text:'nvngx_dlss.pdb'});return f;};
  const a=dll('a.dll',2),b=dll('b.dll',3);fs.copyFileSync(a,path.join(game,'nvngx_dlss.dll'));
  const library=new ComponentLibrary(userData),review=new ComponentReview(userData);
  const add=file=>library.importPackage({component:'dlss-sr',files:{'nvngx_dlss.dll':file}});
  return{root,game,exe,source,userData,library,review,a,b,add};
}
async function deployedBatch(f, packageFile) {
  const manifest = apply.beginManifest(f.game, f.exe, 'dxgi');
  manifest.route = 'native';
  await apply.saveActiveManifest(f.game, manifest);
  await f.add(packageFile);
  const {ManagedGameUpdates} = require('../src/core/managed-updates');
  return new ManagedGameUpdates({discoverGames:() => [{dir:f.game, name:'Fixture'}],
    getLibrary:() => f.library, getReviews:() => f.review});
}
test('only a complete official release list marks local stable packages withdrawn and republication clears the notice', async t => {
  const {library,b} = fixture(t);
  const sha = 'e'.repeat(64), tag = 'dlss-3.0', repo = 'RankFTW/rhi-repo', name = 'nvngx_dlss_3.0.zip';
  const pkg = await library.importPackage({component:'dlss-sr',files:{'nvngx_dlss.dll':b}, archiveSha256:sha});
  let phase = 'available';
  const release = {tag_name:tag,id:1,assets:[{id:1,name,size:300,digest:'sha256:'+sha,
    browser_download_url:`https://github.com/${repo}/releases/download/${tag}/${name}`}]};
  const updater = new ComponentUpdates(library,{fetcher:async url => {
    if (!url.includes('/'+repo+'/releases?')) return Response.json([]);
    if (phase === 'partial') return url.includes('&page=2') ? new Response(null,{status:503}) :
      Response.json([], {headers:{link:`<${url}&page=2>; rel="next"`}});
    if (phase === 'offline') throw Error('offline');
    const assets = phase === 'removed asset' ? [] : release.assets.map(asset => ({...asset,
      digest:phase === 'unknown digest' ? null : phase === 'replaced asset' ? 'sha256:'+'a'.repeat(64) : asset.digest}));
    return Response.json(phase === 'deleted' ? [] : [{...release,assets,prerelease:phase === 'beta'}]);
  }});
  const check=()=>updater.refreshReleases(updater.readIndex());
  assert.deepEqual((await check()).withdrawn, []);
  for (phase of ['partial','offline','unknown digest']) assert.deepEqual((await check()).withdrawn, []);
  for (phase of ['removed asset','replaced asset','unknown digest','beta','offline','deleted']) {
    assert.equal((await check()).withdrawn[0].packageId,pkg.id);
    assert.ok(updater.withdrawnPackageIds().has(pkg.id));
  }
  phase='available';
  assert.deepEqual((await check()).withdrawn, []);
  assert.equal(updater.withdrawnPackageIds().size,0);
});
test('withdrawal reconciles each local package and all its archive names within a tag', async t => {
  const {library,a,b} = fixture(t), repo = 'RankFTW/rhi-repo', tag = 'dlss-3';
  const archive = (suffix, sha) => {
    const name = 'nvngx_dlss_' + suffix + '.zip';
    return {id:suffix,name,size:300,digest:'sha256:' + sha.repeat(64),
      browser_download_url:`https://github.com/${repo}/releases/download/${tag}/${name}`};
  };
  const first = archive('a','a'), alternate = archive('alt','b'), other = archive('c','c');
  const add = (file, asset) => library.importPackage({component:'dlss-sr',files:{'nvngx_dlss.dll':file},
    archiveSha256:asset.digest.slice(7)});
  let assets = [first,alternate,other], unchanged = false, duplicate = false, mirrored = false;
  const updates = new ComponentUpdates(library,{fetcher:async (url,{headers}) => {
    if (!url.includes('/'+repo+'/releases?')) return Response.json([]);
    if (unchanged && headers['If-None-Match']) return new Response(null,{status:304});
    const release = {tag_name:tag,id:1,assets};
    if (duplicate && url.includes('&page=2')) return Response.json([{...release,assets:[]}]);
    const releases = [release];
    if (mirrored) releases.push({...release,id:2,tag_name:'older',assets:[{...first,
      browser_download_url:first.browser_download_url.replace('/' + tag + '/', '/older/')}]});
    return Response.json(releases,{headers:duplicate ? {link:`<${url}&page=2>; rel="next"`} : {etag:'"initial"'}});
  }});
  const check = async () => (await updates.refreshReleases(updates.readIndex())).withdrawn.map(row => row.packageId);
  await check();
  const one = await add(a,first), two = await add(b,other);
  assert.equal((await add(a,alternate)).id,one.id);
  unchanged = true;
  assert.deepEqual(await check(),[]);
  assert.equal(updates.readIndex().trackedReleases.length,2);
  unchanged = false;
  assets = [{...first,digest:null},alternate,other];
  assert.deepEqual(await check(),[]);
  for (const partialAsset of [{...first,digest:null},{...first,browser_download_url:undefined}]) {
    assets = [partialAsset];
    assert.deepEqual(await check(),[two.id]);
  }
  assets = [first,other];
  assert.deepEqual(await check(),[]);
  duplicate = true;
  assert.deepEqual(await check(),[]);
  duplicate = false;
  assets = [other];
  assert.deepEqual(await check(),[one.id]);
  unchanged = true;
  assert.deepEqual(await check(),[one.id]);
  unchanged = false;
  mirrored = true;
  assert.deepEqual(await check(),[]);
});
test('an unrelated package in the library cannot block a deployed game from upgrading its own files', async t => {
  const f = fixture(t);
  const updater = await deployedBatch(f, f.b);
  const other = path.join(f.source,'rr.dll');
  writePe(other,{bitness:64,version:[9,0,0,0],text:'nvngx_dlssd.pdb'});
  const rr = await f.library.importPackage({component:'dlss-rr',files:{'nvngx_dlssd.dll':other}});
  const verify = f.library.verify.bind(f.library);
  t.mock.method(f.library,'verify',pkg => {
    if (pkg.id === rr.id) throw Error('Unrelated cache entry could not be verified');
    return verify(pkg);
  });
  const preview = await updater.preview();
  assert.equal(preview.games[0].status,'ready');
  assert.equal(preview.games[0].changes[0].afterVersion,'3.0.0.0');
  assert.equal((await updater.apply(preview.token,[f.game])).updatedCount,1);
  assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')),fs.readFileSync(f.b));
});
test('batch upgrades recheck upstream withdrawal at confirmation and keep the installed file', async t => {
  const f = fixture(t), batch = await deployedBatch(f, f.b), withdrawn = new Set();
  batch.withdrawnPackages = () => withdrawn;
  const initial = await batch.preview();
  assert.equal(initial.games[0].status,'ready');
  withdrawn.add((await f.add(f.b)).id);
  const result = await batch.apply(initial.token,[f.game]);
  assert.equal(result.updatedCount,0);
  assert.match(result.games[0].error,/上游撤回/);
  assert.equal((await batch.preview()).games[0].status,'up-to-date');
  assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')),fs.readFileSync(f.a));
});
test('library and route listings read the compatibility record directory once per snapshot',async t=>{
  const f=fixture(t);
  await f.add(f.a);await f.add(f.b);
  const runtime=new (require('../src/core/runtime-payload').RuntimePayload)(f.userData);
  const dir=path.join(f.library.root,'patch-contracts-v1'),lstat=fs.lstatSync;
  let reads=0;
  t.mock.method(fs,'lstatSync',function(file,...args){
    if (file===dir) reads++;
    return lstat.call(this,file,...args);
  });
  const {packages}=await f.library.list(f.game);
  assert.ok(packages.length>=2);assert.equal(reads,1);
  reads=0;assert.ok(runtime.list(packages).length>2);assert.equal(reads,1);
});
test('batch preview ranks the deployable DLL version above a misleading package label and respects a saved choice', async t => {
  const f=fixture(t), batch=await deployedBatch(f,f.b);
  const older=await f.library.importPackage({component:'dlss-sr',version:'99.0',files:{'nvngx_dlss.dll':f.a}});
  const target=path.join(f.game,'nvngx_dlss.dll');
  const preview=await batch.preview();
  assert.equal(preview.games[0].status,'ready');
  assert.equal(preview.games[0].changes[0].afterVersion,'3.0.0.0');
  assert.deepEqual(fs.readFileSync(target),fs.readFileSync(f.a));
  await f.library.select(f.game,{'dlss-sr':older.id});
  assert.equal((await batch.preview()).games[0].status,'up-to-date');
});
test('batch upgrade leaves a newer installed DLL intact when the only cached candidate is older', async t => {
  const f = fixture(t), target = path.join(f.game,'nvngx_dlss.dll');
  fs.copyFileSync(f.b,target);
  const batch = await deployedBatch(f, f.a);
  const preview = await batch.preview();
  assert.equal(preview.games[0].status,'up-to-date');
  assert.equal((await batch.apply(preview.token,[f.game])).updatedCount,0);
  assert.deepEqual(fs.readFileSync(target),fs.readFileSync(f.b));
  assert.equal(backends.readManifest(f.game).componentHistory,undefined);
});
test('batch confirmation respects a version choice saved since the preview', async t => {
  const f = fixture(t), batch = await deployedBatch(f, f.b);
  const installed = await f.add(f.a);
  const {token} = await batch.preview();
  const selection = {'dlss-sr':installed.id};
  await f.library.select(f.game, selection);
  const result = await batch.apply(token, [f.game]);
  assert.equal(result.updatedCount, 0);
  assert.match(result.games[0].error, /版本选择/);
  assert.deepEqual(f.library.profile(f.game).selected, selection);
  assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')), fs.readFileSync(f.a));
});

test('rolling back a second batch upgrade keeps the default version choice', async t => {
  const f = fixture(t), batch = await deployedBatch(f, f.b);
  assert.equal((await batch.apply((await batch.preview()).token,[f.game])).updatedCount, 1);
  const installedSelection = backends.readManifest(f.game).componentSelection;
  const next = writePe(path.join(f.source,'next.dll'),{bitness:64,version:[4,0,0,0],text:'nvngx_dlss.pdb'});
  await f.add(next);
  assert.equal((await batch.apply((await batch.preview()).token,[f.game])).updatedCount, 1);
  const revision = backends.readManifest(f.game).componentHistory.at(-1);
  const result = await f.library.rollback(f.game, revision.id);
  assert.deepEqual(result.selection, {});
  assert.deepEqual(backends.readManifest(f.game).componentSelection, installedSelection);
  assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')), fs.readFileSync(f.b));
});

test('malformed batch targets cannot widen a selection or consume the preview', async t => {
  const f = fixture(t), batch = await deployedBatch(f, f.b);
  const {token} = await batch.preview();
  for (const targets of [undefined, f.game, null, [f.game, false], [f.game, path.join(f.root,'other')]]) {
    assert.equal((await batch.apply(token, targets)).ok, false);
    assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')), fs.readFileSync(f.a));
  }
  assert.equal((await batch.apply(token, [])).updatedCount, 0);
  assert.equal(backends.readManifest(f.game).componentHistory, undefined);
});

test('starting the game after a batch preview prevents the reviewed replacement', async t => {
  const f = fixture(t), updater = await deployedBatch(f, f.b);
  const preview = await updater.preview();
  assert.equal(preview.games[0].status,'ready');
  t.mock.method(require('../src/core/install-guards'),'gameImagesInUse',async (_dir,file) => file === f.exe);
  const result = await updater.apply(preview.token,[f.game]);
  assert.equal(result.updatedCount,0);
  assert.match(result.games[0].error,/游戏正在运行/);
  assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')),fs.readFileSync(f.a));
});
test('a closed read-only game can preview and apply a managed upgrade', async t => {
  const f = fixture(t), updater = await deployedBatch(f, f.b);
  fs.chmodSync(f.exe, 0o444);
  try {
    const plan = await updater.preview();
    assert.equal(plan.games[0].status, 'ready');
    assert.equal((await updater.apply(plan.token, [f.game])).updatedCount, 1);
    assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')), fs.readFileSync(f.b));
  } finally { fs.chmodSync(f.exe, 0o666); }
});
test('batch confirmation checks for newly installed anti-cheat before writing any game files', async t => {
  const f = fixture(t), target = path.join(f.game,'nvngx_dlss.dll');
  const batch = await deployedBatch(f, f.b);
  const preview = await batch.preview();
  assert.equal(preview.games[0].status,'ready');
  fs.mkdirSync(path.join(f.game,'EasyAntiCheat'));
  const result = await batch.apply(preview.token,[f.game]);
  assert.equal(result.updatedCount,0);
  assert.equal(result.games[0].status,'skipped');
  assert.match(result.games[0].reason,/反作弊/);
  assert.deepEqual(fs.readFileSync(target),fs.readFileSync(f.a));
  assert.equal(backends.readManifest(f.game).componentHistory,undefined);
});
test('preview counts both the original and the revision, then only the new rollback snapshot', async t => {
  const f = fixture(t), originalSize = fs.statSync(path.join(f.game,'nvngx_dlss.dll')).size;
  for (const [source, copies] of [[f.b,2], [f.a,1]]) {
    const pack = await f.add(source), selection = {'dlss-sr':pack.id};
    const work = () => f.library.apply(f.game,selection,{strict:true});
    const request = {kind:'component-update',selection};
    const {preview} = await f.review.run(f.game,request,work);
    assert.equal(preview.backupBytes,copies * originalSize);
    assert.ok((await f.review.run(f.game,request,work,preview.token)).ok);
    const manifest = backends.readManifest(f.game);
    const snapshot = manifest.componentHistory.at(-1).files[0];
    assert.equal(fs.statSync(path.join(f.game,snapshot.snapshot)).size,originalSize);
  }
});
test('cache cleanup follows active Encore and MFG receipts and recognizes their historical loader fingerprints',async t=>{
  const f=fixture(t),lib=new ComponentLibrary(f.library.userData,{gameDirectories:()=>[f.game]});
  const add=(component,rel,file)=>lib.importPackage({component,files:{[rel]:file},archiveSha256:'b'.repeat(64)});
  const old=await add('encore','rtx-encore.dll',f.a),other=await add('encore','rtx-encore.dll',f.b);
  const mfg=await add('mfg-universal','MFGUnlocker.dll',f.b);
  const manifest=path.join(apply.backupRoot(f.game),'manifest.json');
  const write=fields=>journal.atomicJson(manifest,{version:1,...fields});
  const current=id=>lib.cacheInfo().packages.find(row=>row.id===id);
  await write({route:'encore',game:{exe:'Bin/Game.exe'},encore:{packageId:old.id}});
  assert.equal(current(old.id).selected,true);assert.equal(current(old.id).removable,false);
  assert.equal(current(other.id).removable,true);
  await write({route:'encore',game:{exe:'Bin/Game.exe'},encore:{proxy:'version.dll',files:{'bin\\VERSION.dll':old.files[0].sha256}}});
  assert.equal(current(old.id).selected,true);
  await write({route:'wuwa-proxy',mfgLoader:{packageId:mfg.id},encore:{packageId:old.id}});
  assert.equal(current(old.id).removable,true);assert.equal(current(mfg.id).selected,true);
  await write({mfg:{backend:'wuwa-proxy',sha256:mfg.files[0].sha256}});
  assert.equal(current(mfg.id).selected,true);
  await write({route:'native',componentSelection:{encore:other.id},componentHistory:[{previousSelection:{encore:old.id}}]});
  assert.equal(current(old.id).selected,true);assert.equal(current(other.id).selected,true);
  assert.equal(current(mfg.id).removable,true);
  await write({route:'native',componentSelection:{encore:other.id},
    componentHistory:[{previousSelection:{},previousInstalledSelection:{encore:old.id}}]});
  assert.equal(current(old.id).removable,false);
  fs.writeFileSync(manifest,'{damaged');
  assert.equal(current(mfg.id).selected,false);assert.equal(current(mfg.id).removable,false);
  assert.equal((await lib.cleanCache()).removedPackages,0);
  await write({route:'encore',encorePackageId:old.id});
  assert.equal((await lib.cleanCache()).removedPackages,2);assert.ok(fs.existsSync(lib.directory(old)));
  fs.unlinkSync(manifest);
  assert.equal(current(old.id).removable,true);assert.equal((await lib.cleanCache()).removedPackages,1);
});

test('overlapping imports retain both package records and recover after a failed import', async t => {
  const f = fixture(t);
  const [first, second] = await Promise.all([f.add(f.a), f.add(f.b)]);
  assert.deepEqual(new Set(f.library.catalog().packages.map(p => p.id)), new Set([first.id, second.id]));
  await assert.rejects(f.add(path.join(f.source, 'missing.dll')));
  assert.equal((await f.add(f.a)).id, first.id);
  assert.equal(f.library.catalog().packages.length, 2);
});

test('per-game component reads skip the global cache receipt scan', async t => {
  const f = fixture(t), dirs = t.mock.fn(() => [f.game]);
  await f.add(f.a);
  const lib = new ComponentLibrary(f.userData, {gameDirectories:dirs});
  const game = await lib.list(f.game);
  assert.equal(game.packages.length, 1);
  assert.equal(game.profile.dir, f.game);
  assert.equal(game.cache, undefined);
  assert.equal(dirs.mock.callCount(), 0);
  assert.equal((await lib.list()).cache.packages.length, 1);
  assert.equal(dirs.mock.callCount(), 1);
});

test('ray reconstruction rejects a renamed SR DLL and admits a matching RR package', async t => {
  const f = fixture(t), add = file => f.library.importPackage({component:'dlss-rr', files:{'nvngx_dlssd.dll':file}});
  await assert.rejects(add(f.a), /光线重建/);
  const rr = path.join(f.source, 'rr.dll');
  writePe(rr, {bitness:64, text:'nvngx_dlssd.pdb'});
  const p = await add(rr);
  assert.equal((await f.library.verify(p)).files[0].sha256, await digest(rr));
  assert.equal(f.library.compatibility(p).ready, false);
});

test('legacy model migration skips unchanged files across restarts and repairs a changed snapshot', async t => {
  const f = fixture(t);
  const file = writeNr(path.join(f.source, 'legacy.dll'));
  await journal.atomicJson(path.join(f.userData,'neural-models','index.json'), [{filePath:file}]);
  const load = async () => {
    const lib = new ComponentLibrary(f.userData);
    const imports = t.mock.method(lib, 'importPackage');
    await lib.init();
    return {lib, count:imports.mock.callCount()};
  };
  const first = await load(), pkg = first.lib.catalog().packages[0];
  assert.equal(first.count, 1);
  const writes = t.mock.method(journal, 'atomicJson');
  assert.equal((await load()).count, 0);
  assert.equal(writes.mock.callCount(), 0);
  writes.mock.restore();
  const cached = path.join(first.lib.directory(pkg), 'nvngx_dlssnr.dll');
  fs.writeFileSync(cached, 'bad snapshot');
  const repaired = await load();
  assert.equal(repaired.count, 1);
  assert.equal(await digest(cached), pkg.files[0].sha256);
  writeNr(file, '310.9.30.0', 120);
  const changed = await load();
  assert.equal(changed.count, 1);
  assert.equal(changed.lib.catalog().packages.length, 2);
  fs.writeFileSync(path.join(first.lib.root, 'seed.json'), '{');
  const rebuilt = await load();
  assert.equal(rebuilt.count, 1);
  assert.equal(rebuilt.lib.catalog().packages.length, 2);
});
test('a known game on an offline volume protects cached packages on first startup', async t=>{
  const f=fixture(t),lib=new ComponentLibrary(f.userData,{gameDirectories:()=>[f.game]});
  const pkg=await lib.importPackage({component:'encore',files:{'rtx-encore.dll':f.a},archiveSha256:'b'.repeat(64)});
  const volume=path.parse(f.game).root,realStat=fs.statSync;
  const offline=t.mock.method(fs,'statSync',(target,options)=>target===volume ? undefined : realStat(target,options));
  const row=lib.cacheInfo().packages.find(p=>p.id===pkg.id);
  assert.equal(row.selected,false);
  assert.equal(row.removable,false);
  assert.equal((await lib.cleanCache()).removedPackages,0);
  offline.mock.restore();
  assert.equal((await lib.cleanCache()).removedPackages,1);
});
test('damaged 2.3.0 model index does not hide existing components or modify the source index', async t => {
  const f = fixture(t);
  const pack = await f.add(f.a);
  const dir = path.join(f.library.userData, 'neural-models');
  fs.mkdirSync(dir, {recursive:true});
  const index = path.join(dir, 'index.json');
  for (const data of ['{', JSON.stringify([null, {filePath:path.join(dir, 'missing.dll')}])]) {
    fs.writeFileSync(index, data);
    const library = new ComponentLibrary(f.library.userData);
    const view = await library.list();
    assert.equal(view.packages[0].id, pack.id);
    assert.ok(view.warnings.length);
    assert.equal(fs.readFileSync(index, 'utf8'), data);
  }
});

test('damaged release cache preserves installed packages and can be rebuilt by checking updates', async t => {
  const f = fixture(t), pack = await f.add(f.a);
  await f.library.select(f.game, {'dlss-sr':pack.id});
  const catalog = f.library.catalog(), profile = f.library.profile(f.game);
  let requests = 0;
  const updater = new ComponentUpdates(f.library, {fetcher:async () => {
    requests++;
    return Response.json([]);
  }});
  for (const damaged of ['{', 'null', '{"sourcesVersion":2}',
    '{"sourcesVersion":2,"candidates":[null],"errors":[]}',
    '{"candidates":[],"errors":[null]}',
    '{"candidates":[],"errors":[],"etags":[]}']) {
    fs.writeFileSync(updater.cache, damaged);
    const before = requests, status = updater.status();
    assert.deepEqual(status.candidates, []);
    assert.ok(status.errors.some(error => /缓存损坏/.test(error.message)));
    assert.equal(requests, before, 'viewing the library does not trigger network recovery');
    assert.equal(fs.readFileSync(updater.cache, 'utf8'), damaged, 'viewing does not overwrite the damaged evidence');
    const recovered = await updater.check();
    assert.equal(recovered.ok, true);
    assert.deepEqual(recovered.errors, []);
    assert.ok(requests > before, 'damaged metadata never keeps a stale check throttle');
    assert.equal(JSON.parse(fs.readFileSync(updater.cache, 'utf8')).sourcesVersion, recovered.sourcesVersion);
    assert.deepEqual(f.library.catalog(), catalog);
    assert.deepEqual(f.library.profile(f.game), profile);
    assert.deepEqual(fs.readFileSync(path.join(f.game, 'nvngx_dlss.dll')), fs.readFileSync(f.a));
  }
});

test('an unreadable release cache is not silently treated as recoverable content damage', async t => {
  const f = fixture(t);
  fs.mkdirSync(f.library.root, {recursive:true});
  const updater = new ComponentUpdates(f.library, {fetcher:() => assert.fail('unexpected network request')});
  assert.deepEqual(updater.status().errors, [], 'a missing cache is a normal initial state');
  fs.mkdirSync(updater.cache);
  assert.throws(() => updater.status(), /组件.*缓存|组件记录损坏/);
  await assert.rejects(updater.check(), /组件.*缓存|组件记录损坏/);
  assert.equal(fs.statSync(updater.cache).isDirectory(), true);
});
test('rollback retains a default version choice made after the preceding file update', async t => {
  const f = fixture(t);
  const first = await f.add(f.a), second = await f.add(f.b);
  await f.library.apply(f.game, {'dlss-sr': second.id}, {strict:true});
  await f.library.select(f.game, {});
  await f.library.apply(f.game, {'dlss-sr': first.id}, {
    strict:true, previousSelection:f.library.profile(f.game).selected,
  });
  const revision = backends.readManifest(f.game).componentHistory.at(-1);
  const result = await f.library.rollback(f.game, revision.id);
  assert.deepEqual(result.selection, {});
  assert.deepEqual(fs.readFileSync(path.join(f.game, 'nvngx_dlss.dll')), fs.readFileSync(f.b));
});

test('legacy SR-only snapshots leave a subsequently cleared NR package selection alone', async t => {
  const f=fixture(t), sr=await f.add(f.b);
  await f.library.apply(f.game,{'dlss-sr':sr.id},{strict:true});
  await f.library.select(f.game,{'dlss-sr':sr.id});
  const manifest=backends.readManifest(f.game), revision=manifest.componentHistory.at(-1);
  delete revision.profileChoices;
  for (const file of revision.files) delete file.component;
  revision.previousSelection={'dlss-nr':'earlier-pin'};
  revision.previousInstalledSelection={'dlss-nr':'earlier-pin'};
  await apply.saveActiveManifest(f.game,manifest);
  const result=await f.library.rollback(f.game,revision.id);
  assert.deepEqual(result.selection,{});
  assert.deepEqual(f.library.profile(f.game).selected,{});
  assert.deepEqual(backends.readManifest(f.game).componentSelection,{});
  assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')),fs.readFileSync(f.a));
});

test('component updates cannot move to another executable after a managed game update removes its target', async t => {
  const f = fixture(t), next = await f.add(f.b), original = await f.add(f.a);
  await f.library.apply(f.game, {'dlss-sr':next.id}, {strict:true});
  const manifestPath = path.join(f.game, '_DLSS5_Backup', 'manifest.json');
  const receipt = fs.readFileSync(manifestPath);
  fs.unlinkSync(f.exe);
  const other = writePe(path.join(f.game, 'Other', 'Other.exe'), {text:'D3D12CreateDevice'});
  const otherDlss = path.join(path.dirname(other), 'nvngx_dlss.dll');
  fs.copyFileSync(f.b, otherDlss);
  const update = () => f.library.apply(f.game, {'dlss-sr':original.id}, {strict:true});
  await assert.rejects(() => f.review.run(f.game, {kind:'component-apply'}, update), /主程序/);
  await assert.rejects(update, /主程序/);
  assert.deepEqual(fs.readFileSync(manifestPath), receipt);
  for (const file of [otherDlss, path.join(f.game, 'nvngx_dlss.dll')])
    assert.deepEqual(fs.readFileSync(file), fs.readFileSync(f.b));
});

test('rollback releases only consumed snapshots, preserving older revisions and unrelated files', async t => {
  const f = fixture(t);
  const original = await f.add(f.a), next = await f.add(f.b);
  await f.library.apply(f.game, {'dlss-sr':next.id});
  await f.library.apply(f.game, {'dlss-sr':original.id});
  const [older,latest] = backends.readManifest(f.game).componentHistory;
  const snapshot = path.join(f.game, latest.files[0].snapshot);
  const keep = path.join(path.dirname(snapshot), 'notes.txt');
  fs.writeFileSync(keep, 'user note');
  const rollback = () => f.library.rollback(f.game,latest.id);
  const manifestFile = path.join(f.game, '_DLSS5_Backup', 'manifest.json');
  const intactManifest = fs.readFileSync(manifestFile);
  const damaged = JSON.parse(intactManifest);
  damaged.componentHistory.at(-1).files[0].snapshot = latest.files[0].snapshot.replace('/0.bin', '/../' + latest.id + '/0.bin');
  fs.writeFileSync(manifestFile, JSON.stringify(damaged));
  await assert.rejects(rollback(), /上一版组件快照损坏或缺失/);
  assert.ok(fs.existsSync(snapshot));
  fs.writeFileSync(manifestFile, intactManifest);
  const request = {kind:'component-rollback',id:latest.id};
  const {preview} = await f.review.run(f.game,request,rollback);
  assert.equal(fs.existsSync(snapshot), true);
  const save = t.mock.method(apply, 'saveActiveManifest', async () => { throw Error('interrupted manifest write'); });
  await assert.rejects(rollback(), /interrupted manifest write/);
  save.mock.restore();
  assert.ok(fs.existsSync(snapshot));
  assert.equal(backends.readManifest(f.game).componentHistory.at(-1).id, latest.id);
  assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')), fs.readFileSync(f.a));
  await f.review.run(f.game,request,rollback,preview.token);
  assert.equal(fs.existsSync(snapshot), false);
  assert.equal(fs.readFileSync(keep, 'utf8'), 'user note');
  assert.ok(fs.existsSync(path.join(f.game,older.files[0].snapshot)));
  await f.library.rollback(f.game, older.id);
  assert.equal(fs.existsSync(path.dirname(path.join(f.game,older.files[0].snapshot))), false);
  assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')), fs.readFileSync(f.a));
});
test('content-addressed versions persist, deduplicate, isolate per-game selection and reject wrong roles',async t=>{const f=fixture(t),p=await f.add(f.a),q=await f.add(f.b);assert.notEqual(p.id,q.id);assert.equal((await f.add(f.a)).id,p.id);assert.equal(f.library.catalog().packages.length,2);
  await f.library.select(f.game,{'dlss-sr':q.id});const reload=new ComponentLibrary(f.userData);assert.equal(reload.profile(f.game).selected['dlss-sr'],q.id);
  const another=path.join(f.root,'game2');fs.mkdirSync(another);assert.deepEqual(reload.profile(another).selected,{});
  await assert.rejects(f.library.select(f.game,{'mfg-universal':q.id}));
  await assert.rejects(f.library.importPackage({component:'dlss-nr',files:{'nvngx_dlssnr.dll':f.a}}),/神经/);
  assert.throws(()=>safe(f.root,'../escape'),/路径/);
});
test('future plugin can enter library but cannot displace Chinese adapter',async t=>{const f=fixture(t),p=await f.library.importPackage({component:'mfg-renodx',version:'1.8.2',files:{'renodx-mfgunlock.addon64':f.b}});assert.equal(f.library.compatibility(p).ready,false);await assert.rejects(f.library.select(f.game,{'mfg-renodx':p.id}),/尚未适配/);});

test('a fresh lightweight library lists all three bundled components before any runtime download', async t => {
  const f = fixture(t);
  const bundledRoot = path.join(f.root, 'bootstrap');
  const localized = path.join(bundledRoot, 'enhanced/zh-cn');
  fs.mkdirSync(localized, {recursive:true});
  writePe(path.join(localized, 'winmm.dll'), {bitness:32});
  for (const bits of [32, 64]) {
    writePe(path.join(localized, 'dlss5-zh-cn.addon' + bits), {bitness:bits});
  }
  writePe(path.join(f.source, 'dlss5-lab-overlay.addon64'), {bitness:64});
  const library = new ComponentLibrary(f.userData, {
    payloadDir:path.join(f.root, 'empty-runtime'), bundledRoot, overlayDir:f.source,
  });
  const {packages} = await library.list();
  assert.deepEqual(packages.map(p => p.component).sort(), ['localization', 'overlay', 'preloader']);
  assert.ok(packages.every(p => p.present && p.compatibility.kind === 'internal'));
});

test('putting an unrelated DLL at a paired adapter path cannot grant deployment support',async t=>{
  const f=fixture(t),name='renodx-mfgunlock.addon64',payloadDir=path.join(f.root,'payload');
  const file=path.join(payloadDir,'enhanced/mfg',name);
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.copyFileSync(f.b,file);
  const library=new ComponentLibrary(f.userData,{payloadDir});
  const {packages}=await library.list();
  assert.equal(packages.length,1);assert.equal(packages[0].compatibility.ready,false);
  await assert.rejects(library.select(f.game,{'mfg-renodx':packages[0].id}),/尚未适配/);
  assert.deepEqual(library.profile(f.game).selected,{});
});

test('seeding reconciles a previously imported MFG package by content and preserves that trust across restarts', async t => {
  const f = fixture(t);
  const component = 'mfg-renodx', name = 'renodx-mfgunlock.addon64';
  const manual = { component, version: 'manual', files: { [name]: pairedRenoDxMfg } };
  const imported = await f.library.importPackage(manual);
  const other = await f.library.importPackage({ ...manual, files: { [name]: f.a } });
  assert.equal(f.library.compatibility(imported).ready, true);
  const payloadDir = path.join(f.root, 'payload');
  const addon = path.join(payloadDir, 'enhanced', 'mfg', name);
  fs.mkdirSync(path.dirname(addon), { recursive: true });
  fs.copyFileSync(pairedRenoDxMfg, addon);
  const stat = fs.statSync(addon);
  await journal.atomicJson(path.join(f.library.root, 'seed.json'), {
    [component + '1.5.5']: hash(JSON.stringify([[name, addon, stat.size, stat.mtimeMs]]))
  });
  const seeded = new ComponentLibrary(f.userData, { payloadDir });
  await seeded.init();
  const record = seeded.package(imported.id);
  assert.equal(record.version, '1.5.5');
  assert.equal(seeded.compatibility(record).ready, true);
  assert.equal(seeded.compatibility(seeded.package(other.id)).ready, false);
  const disk = JSON.parse(fs.readFileSync(path.join(seeded.directory(record), 'package.json'), 'utf8'));
  assert.deepEqual(disk, record);
  const fresh = new ComponentLibrary(f.userData, { payloadDir });
  assert.deepEqual(await fresh.importPackage(manual), record);
  assert.equal((await fresh.list()).packages.length, 2);
  await fresh.select(f.game, { [component]: record.id });
});

test('preparing a paired cache again repairs missing, truncated and same-size damaged library files', async t => {
  const f = fixture(t), component = 'mfg-renodx', name = 'renodx-mfgunlock.addon64';
  const payloadDir = path.join(f.root, 'payload');
  const source = path.join(payloadDir, 'enhanced', 'mfg', name);
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.copyFileSync(pairedRenoDxMfg, source);
  const library = new ComponentLibrary(f.userData, { payloadDir });
  await library.init();
  const record = library.catalog().packages[0];
  const target = path.join(library.directory(record), name);
  await library.select(f.game, { [component]: record.id });
  const profile = fs.readFileSync(library.profileFile(f.game));
  for (const damage of [
    () => fs.unlinkSync(target),
    () => fs.writeFileSync(target, 'truncated'),
    () => { const bytes = fs.readFileSync(target); bytes[bytes.length - 1] ^= 1; fs.writeFileSync(target, bytes); },
  ]) {
    damage();
    await assert.rejects(library.verify(record), /组件文件已变化或缺失/);
    // component-prepare resets this flag after verifying the intact runtime payload.
    library.initialized = false;
    const listed = await library.list();
    assert.equal(listed.packages.length, 1);
    assert.equal(listed.packages[0].present, true);
    await library.verify(record);
    assert.deepEqual(fs.readFileSync(library.profileFile(f.game)), profile);
  }
  const reopened = new ComponentLibrary(f.userData, { payloadDir });
  t.mock.method(reopened, 'importPackage', () => { throw Error('unchanged cache must not be rehashed'); });
  await reopened.init();
});
test('preview is read-only, confirmed updates can roll back exactly and original restore survives',async t=>{const f=fixture(t),p=await f.add(f.b),selection={'dlss-sr':p.id},work=()=>f.library.apply(f.game,selection,{strict:true}),request={kind:'component-update',selection};
  const before=fs.readFileSync(path.join(f.game,'nvngx_dlss.dll'));const plan=(await f.review.run(f.game,request,work)).preview;
  assert.equal(plan.rows.find(r=>r.rel==='nvngx_dlss.dll').action,'replace');assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')),before);assert.equal(fs.existsSync(path.join(f.game,'_DLSS5_Backup')),false);
  await f.review.run(f.game,request,work,plan.token);assert.equal(await digest(path.join(f.game,'nvngx_dlss.dll')),p.files[0].sha256);
  const revision=backends.readManifest(f.game).componentHistory.at(-1),undo=()=>f.library.rollback(f.game,revision.id),req={kind:'component-rollback',id:revision.id};
  const preview=(await f.review.run(f.game,req,undo)).preview;await f.review.run(f.game,req,undo,preview.token);assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')),before);
  const next=(await f.review.run(f.game,request,work)).preview;await f.review.run(f.game,request,work,next.token);await backends.restore(f.game);assert.deepEqual(fs.readFileSync(path.join(f.game,'nvngx_dlss.dll')),before);
});
test('locks and library corruption block writes; preview detects game drift',async t=>{const f=fixture(t),p=await f.add(f.b),selection={'dlss-sr':p.id},work=()=>f.library.apply(f.game,selection,{strict:true}),req={kind:'component-update',selection};
  await f.review.setLock(f.game,true);const plan=(await f.review.run(f.game,req,work)).preview;assert.ok(plan.conflicts.length);await assert.rejects(f.review.run(f.game,req,work,plan.token),{code:'errVersionLocked'});
  await f.review.setLock(f.game,false);const next=(await f.review.run(f.game,req,work)).preview;fs.appendFileSync(path.join(f.game,'nvngx_dlss.dll'),'changed');await assert.rejects(f.review.run(f.game,req,work,next.token),{code:'errPreviewChanged'});
  fs.appendFileSync(path.join(f.library.directory(p),'nvngx_dlss.dll'),'tampered');await assert.rejects(work(),/文件已变化/);
  let busy = process.platform === 'win32';
  const target = path.join(f.library.directory(p), 'nvngx_dlss.dll');
  const rename = fs.promises.rename.bind(fs.promises);
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    if (busy && to === target) {
      busy = false;
      throw Object.assign(new Error('Temporary sharing violation'), {code:'EPERM'});
    }
    return rename(from, to);
  });
  assert.equal((await f.add(f.b)).id,p.id);await f.library.verify(p);assert.equal(f.library.catalog().packages.length,1,'redownload repairs without duplicating the version');
  assert.equal(busy, false);
});
test('normal installer tracked writes retain selected version and leave unrelated files alone',async t=>{const f=fixture(t),p=await f.add(f.b),selection={'dlss-sr':p.id};
  await deploy.managed(f.library,f.game,selection,()=>journal.transaction(f.game,async()=>{const m=apply.beginManifest(f.game,f.exe,'dxgi');await apply.copyTracked(m,f.game,f.a,path.join(f.game,'nvngx_dlss.dll'));await apply.copyTracked(m,f.game,f.a,path.join(f.game,'other.dll'));}));
  assert.equal(await digest(path.join(f.game,'nvngx_dlss.dll')),p.files[0].sha256);assert.equal(await digest(path.join(f.game,'other.dll')),await digest(f.a));assert.equal(deploy.resolveSource(f.game,f.a,path.join(f.game,'nvngx_dlss.dll')),f.a);
});
test('missing feature does not silently install a disabled plugin',async t=>{const f=fixture(t),p=await f.library.importPackage({component:'mfg-renodx',files:{'renodx-mfgunlock.addon64':pairedRenoDxMfg},trustedAdapter:true});await assert.rejects(f.library.apply(f.game,{'mfg-renodx':p.id},{strict:true}),/先通过安装路线/);});
test('saved selection is applied even when normal installer skips an equal or newer runtime',async t=>{const f=fixture(t),p=await f.add(f.a);fs.copyFileSync(f.b,path.join(f.game,'nvngx_dlss.dll'));const result=await deploy.managed(f.library,f.game,{'dlss-sr':p.id},async()=>({ok:true,skipped:true}));assert.equal(result.componentUpdate.changed,1);assert.equal(await digest(path.join(f.game,'nvngx_dlss.dll')),p.files[0].sha256);});
test('release parsing requires fixed upstream HTTPS URL, stable version and SHA-256',()=>{const release={id:1,tag_name:'1.8.2',assets:[{id:2,name:'renodx-mfgunlock.addon64',digest:'sha256:'+'a'.repeat(64),size:100,url:'x',browser_download_url:'https://github.com/mavismmg/MFGAdaUnlock-RenoDx/releases/download/1.8.2/renodx-mfgunlock.addon64'}]};
  assert.equal(candidates([release],'mfg')[0].downloadable,true);assert.equal(candidates([{...release,tag_name:'1.9.0-beta.1'}],'mfg').length,0);assert.equal(candidates([{...release,assets:[{...release.assets[0],digest:null}]}],'mfg')[0].downloadable,false);assert.equal(allowedAsset('https://evil.test/a','a/b'),false);
});
test('online download verifies bytes, stays separate from game, and cleans failed downloads',async t=>{const f=fixture(t),bytes=fs.readFileSync(f.b),url='https://github.com/mavismmg/MFGAdaUnlock-RenoDx/releases/download/1.8.2/renodx-mfgunlock.addon64',item={id:'one',provider:'mfg',component:'mfg-renodx',name:'renodx-mfgunlock.addon64',tag:'1.8.2',url,size:bytes.length,sha256:hash(bytes),downloadable:true};
  item.stale = true;
  const updater=new ComponentUpdates(f.library,{fetcher:async()=>new Response(bytes)});await journal.atomicJson(updater.cache,{candidates:[item],errors:[]});const result=await updater.download('one');assert.equal(result.compatibility.ready,false);assert.equal(fs.existsSync(path.join(f.game,'renodx-mfgunlock.addon64')),false);
  let requests = 0;
  updater.fetcher = async () => { requests++; return new Response(bytes); };
  assert.equal(updater.status().candidates[0].cachedPackageId, result.package.id);
  assert.equal((await updater.download('one')).package.id, result.package.id);
  assert.equal(requests, 0);
  fs.writeFileSync(path.join(f.library.directory(result.package), item.name), Buffer.alloc(bytes.length));
  await updater.download('one');
  assert.equal(requests, 1);
  await f.library.verify(result.package);
  await journal.atomicJson(updater.cache,{candidates:[{...item,sha256:'0'.repeat(64)}],errors:[]});await assert.rejects(updater.download('one'),/SHA-256/);assert.deepEqual(fs.readdirSync(path.join(f.library.root,'downloads')),[]);
});
test('route history separates upstream variants and parses component revisions from the payload tag',()=>{
  const {PROVIDERS}=require('../src/core/component-definitions');
  const release=(provider,tag,names,prerelease=false)=>({id:tag,tag_name:tag,prerelease,assets:names.map((name,id)=>({
    id,name,size:123,digest:'sha256:'+'a'.repeat(64),browser_download_url:`https://github.com/${PROVIDERS[provider].repo}/releases/download/${tag}/${name}`
  }))});
  const anr=Array.from({length:20},(_,i)=>{const version='B'+(20-i);return release('anr','FG-V.'+version,
    ['full','addon','full-optiscaler-source'].map(kind=>`anr-fg-V.${version}-${kind}.zip`));});
  assert.equal(candidates(anr,'anr').length,20);
  assert.ok(candidates(anr,'anr-addon').every(c=>c.name.endsWith('-addon.zip')));
  const delta=release('sm86-delta','payloads',['rtxfg-0.4.2-dx12-vulkan-r2-hf1-complete-abcdef.zip','RTXManager.exe'],true);
  assert.deepEqual(candidates([delta],'sm86-delta').map(c=>c.version),['0.4.2+rtxfg.2.hf1']);
  assert.deepEqual(candidates([{...delta,tag_name:'v4.3.40'}],'sm86-delta'),[]);
  const intel=release('intel-xefg','v2.1.1',['XeSS_SDK_2.1.1.zip','XeSS_SDK_1.3.0.zip']);
  assert.deepEqual(candidates([intel],'intel-xefg').map(c=>c.name),['XeSS_SDK_2.1.1.zip']);
  const tagOnly=candidates([release('sm86','0.3.5',[])],'sm86')[0];
  assert.equal(tagOnly.releaseOnly,true);assert.equal(tagOnly.downloadable,false);
  assert.equal(candidates([{...delta,draft:true}],'sm86-delta').length,0);
});
test('offline check preserves old candidate with stale indicator, never claims success per source',async t=>{const f=fixture(t),updater=new ComponentUpdates(f.library,{fetcher:async()=>{throw Error('offline');}});await journal.atomicJson(updater.cache,{candidates:[{id:'old',provider:'mfg'}],errors:[]});const result=await updater.check();assert.ok(result.errors.length);assert.equal(result.candidates[0].stale,true);});

test('update checks coalesce, survive restart and revalidate each repository independently', async t => {
  const {library} = fixture(t);
  let now = Date.UTC(2026, 1, 1), phase = 'first';
  t.mock.method(Date, 'now', () => now);
  const calls = [];
  const mirror = 'RankFTW/rhi-repo';
  const repoCount = new Set(Object.values(require('../src/core/component-definitions').PROVIDERS).map(p => p.repo)).size;
  const fetcher = async (url, {headers}) => {
    const repo = new URL(url).pathname.split('/').slice(2,4).join('/');
    calls.push(repo);
    if (phase !== 'first') assert.equal(headers['If-None-Match'], '"' + repo + '"');
    if (phase === 'offline' && repo === mirror) throw Error('offline');
    if (phase !== 'first' && phase !== 'changed') return new Response(null, {status:304});
    const names = repo === mirror && phase !== 'changed' ? ['nvngx_dlssnr_1.zip', 'nvngx_dlss_1.zip'] : [];
    const assets = names.map((name, id) => ({id, name, size:1, digest:'sha256:' + 'a'.repeat(64),
      browser_download_url:`https://github.com/${repo}/releases/download/v1/${name}`}));
    return Response.json(repo === modelRepo || repo === 'crosire/reshade' ? [] : [{id:1, tag_name:'v1', assets}], {headers:{etag:'"' + repo + '"'}});
  };
  const updater = new ComponentUpdates(library, {fetcher});
  const [first, parallel] = await Promise.all([updater.check(), updater.check()]);
  assert.deepEqual(first, parallel);
  assert.deepEqual(first.candidates.map(c => c.provider).sort(), ['rhi-nr','rhi-sr']);
  assert.equal(calls.length, repoCount);
  const reopened = new ComponentUpdates(library, {fetcher});
  now += 299999;
  assert.equal((await reopened.check()).cached, true);
  assert.equal(calls.length, repoCount);
  now++;
  phase = 'offline';
  const offline = await reopened.check();
  assert.ok(offline.errors.some(e => e.provider === 'rhi-sr'));
  assert.ok(offline.candidates.every(c => c.stale));
  now += 300000;
  phase = 'recovered';
  const recovered = await reopened.check();
  assert.equal(recovered.errors.length, 0);
  assert.deepEqual(recovered.candidates.map(c => c.id), first.candidates.map(c => c.id));
  assert.ok(recovered.candidates.every(c => !c.stale));
  now += 300000;
  phase = 'changed';
  assert.deepEqual((await reopened.check()).candidates, []);
  assert.equal(calls.length, 4 * repoCount);
});

test('RR archives and official ReShade tags include older pages and survive a partial refresh', async t => {
  const {library} = fixture(t);
  const repo = 'RankFTW/rhi-repo', seen = [];
  let failOlderPage = false;
  function release(version) {
    const tag = 'dlssd-' + version;
    const names = ['nvngx_dlssd_' + version + '.zip','nvngx_dlss_1.zip','nvngx_dlssd_999.0.zip'];
    return {id:tag,tag_name:tag,assets:names.map((name,id)=>({
      id,name,size:100,digest:'sha256:' + 'b'.repeat(64),
      browser_download_url:`https://github.com/${repo}/releases/download/${tag}/${name}`
    }))};
  }
  const updater = new ComponentUpdates(library,{fetcher:async (url,{headers}) => {
    const tags = url.includes('/crosire/reshade/tags?');
    if (!tags && !url.includes('/' + repo + '/releases?')) return Response.json([]);
    seen.push({url,etag:headers['If-None-Match']});
    const nextPage = url.includes('&page=2');
    if (nextPage && failOlderPage) return new Response(null,{status:503});
    const rows = tags ? (nextPage ? [{name:'v0.10.0'},{name:'nightly'}] : [{name:'v6.8.0'}])
      : [release(nextPage ? '310.0' : '310.9.16')];
    return Response.json(rows,{headers:nextPage ? {} : {etag:'"first"',link:`<${url}&page=2>; rel="next"`}});
  }});
  await journal.atomicJson(updater.cache,{sourcesVersion:4,nextCheckAt:Date.now()+86400000,candidates:[],errors:[],etags:{[repo]:'"old"'}});
  const first = await updater.check();
  const history = (index,provider) => index.candidates.filter(c => c.provider === provider);
  const rr = history(first,'rhi-rr'), tags = history(first,'reshade');
  assert.deepEqual(rr.map(c => c.version),['310.9.16','310.0']);
  assert.ok(rr.every(c => c.downloadable && c.component === 'dlss-rr' && !c.compatibility.ready));
  assert.deepEqual(tags.map(c => c.version),['6.8.0','0.10.0']);
  assert.ok(tags.every(c => c.releaseOnly && !c.downloadable && !c.sha256));
  assert.equal(require('../src/core/project-links').projectUrl({componentSource:tags[1].releaseUrl}),tags[1].releaseUrl);
  await assert.rejects(updater.download(tags[1].id),/下载记录无效/);
  failOlderPage = true;
  const partial = await updater.refreshReleases(updater.readIndex());
  assert.ok(partial.errors.some(e => e.provider === 'rhi-rr'));
  for (const provider of ['rhi-rr','reshade']) {
    assert.deepEqual(history(partial,provider).map(c=>!!c.stale),[false,true]);
  }
  assert.equal(seen.length,8);
  assert.ok(seen.every(call=>!call.etag),'an old first-page ETag cannot skip the second page');
});

test('during API cooldown ReShade reads public tags without admitting source archives', async t => {
  const {library} = fixture(t);
  const updater = new ComponentUpdates(library,{fetcher:async url => {
    assert.equal(url,'https://github.com/crosire/reshade.git/info/refs?service=git-upload-pack');
    const refs=['v6.7.1','v6.10.0','v6.7.1^{}','nightly'];
    return new Response(refs.map(tag => '003e' + 'a'.repeat(40) + ' refs/tags/' + tag + '\n').join(''));
  }});
  await journal.atomicJson(updater.cache,{sourcesVersion:5,nextCheckAt:Date.now()+600000,candidates:[],errors:[{provider:'reshade',message:'GitHub 请求已限流'}]});
  const result = await updater.check({published:true});
  assert.deepEqual(result.candidates.map(c=>c.version),['6.10.0','6.7.1']);
  assert.ok(result.candidates.every(c=>c.releaseOnly && !c.downloadable));
});

test('a manual check during an API cooldown reads the public stable release and retains verified history', async t => {
  const {library} = fixture(t);
  const site = 'https://github.com/mavismmg/MFGAdaUnlock-RenoDx';
  const name = 'renodx-mfgunlock.addon64', sha = 'a'.repeat(64);
  const file = site + '/releases/download/2.1/' + name;
  const history = {id:'previous',provider:'mfg',component:'mfg-renodx',tag:'1.8.0',stale:true};
  const attempted = [];
  const updater = new ComponentUpdates(library,{fetcher:async (url, options)=>{
    attempted.push(url);
    if (url === site + '/releases/latest') {
      return new Response('<head><meta property="og:url" content="/mavismmg/MFGAdaUnlock-RenoDx/releases/tag/2.1" /></head>');
    }
    if (url === file) return new Response(null,{headers:{'content-length':'4123'}});
    assert.equal(url,site + '/releases/expanded_assets/2.1');
    return new Response(`<ul><li><a href="/mavismmg/MFGAdaUnlock-RenoDx/releases/download/2.1/${name}"></a><clipboard-copy value="sha256:${sha}"></clipboard-copy></li></ul>`);
  }});
  const deadline = Date.now() + 600000;
  await journal.atomicJson(updater.cache,{sourcesVersion:3,nextCheckAt:deadline,candidates:[history],errors:[{provider:'mfg',message:'GitHub 请求已限流'}]});
  const result = await updater.check({published:true});
  assert.equal(result.nextCheckAt,deadline);
  assert.equal(result.publishedCheck.checked,1);
  assert.equal(result.candidates.length,2);
  assert.equal(result.candidates[0].url,file);
  assert.equal(result.candidates[0].sha256,sha);
  assert.equal(result.candidates[0].downloadable,true);
  assert.equal(result.candidates[1].id,history.id);
  assert.equal((await updater.check({published:true})).cached,true);
  assert.equal(attempted.length,3);
});
test('release checks use bounded concurrency and cancellation preserves the previous index', async t => {
  const {library} = fixture(t);
  let active = 0, maximum = 0;
  const updater = new ComponentUpdates(library, {fetcher:async() => {
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, 15));
    active--;
    return Response.json([]);
  }});
  await updater.check();
  assert.ok(maximum > 1 && maximum <= 3, `observed concurrency ${maximum}`);

  const other = fixture(t);
  const cancelling = new ComponentUpdates(other.library, {fetcher:async(_url,{signal}) => new Promise((_resolve,reject) => {
    signal.addEventListener('abort', () => reject(Error('aborted')), {once:true});
  })});
  const pending = cancelling.check();
  setTimeout(() => cancelling.cancel(), 10);
  const result = await pending;
  assert.equal(result.cancelled, true);
  assert.equal(cancelling.busy, false);
  assert.equal(Array.isArray(result.candidates), true);
});

test('mixed in-flight release responses preserve the longest rate limit across restart', async t => {
  const now = Date.UTC(2026, 1, 1);
  t.mock.method(Date, 'now', () => now);
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'release-limit-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const library = new ComponentLibrary(root);
  let calls = 0;
  const fetcher = async () => {
    if (++calls === 1) return new Response(null,{status:429,headers:{'retry-after':'1800'}});
    if (calls === 2) return new Response(null,{status:502});
    return Response.json([]);
  };
  const result = await new ComponentUpdates(library,{fetcher}).check();
  assert.equal(result.nextCheckAt,now + 1800000);
  assert.equal(calls,3);
  assert.match(result.errors.find(e=>e.provider==='smartergamers-nr').message,/502/);
  t.mock.method(Date, 'now', () => now + 600000);
  assert.equal((await new ComponentUpdates(library,{fetcher}).check()).cached,true);
  assert.equal(calls,3);
});

test('GitHub quota or secondary limits pause remaining repositories and persist the retry time', async t => {
  let now = Date.UTC(2026, 1, 1);
  t.mock.method(Date, 'now', () => now);
  for (const [status, headers, message, delay] of [
    [429, {'retry-after':'900'}, '', 900000],
    [403, {'x-ratelimit-remaining':'0', 'x-ratelimit-reset':String(now / 1000 + 1200)}, '', 1200000],
    [403, {}, 'You have exceeded a secondary rate limit', 300000],
    [200, {'x-ratelimit-remaining':'0', 'x-ratelimit-reset':String(now / 1000 + 900)}, '[]', 900000]
  ]) {
    const {library} = fixture(t);
    let calls = 0;
    const fetcher = async () => { calls++; return new Response(message, {status, headers}); };
    const updater = new ComponentUpdates(library, {fetcher});
    const result = await updater.check();
    assert.ok(calls <= 3, 'at most one in-flight batch continues after a limit');
    const initialCalls = calls;
    assert.equal(result.nextCheckAt, now + delay);
    assert.ok(result.errors.some(e => e.message === 'GitHub 请求已限流'));
    assert.equal(result.errors.some(e => e.provider === 'mfg'), status !== 200);
    const restarted = new ComponentUpdates(library, {fetcher});
    assert.equal((await restarted.check()).cached, true);
    assert.equal(calls, initialCalls);
  }
});
const {zip} = require('./fixtures/component-zip');
const modelRepo = 'SmarterGamers/SmarterGamers-DLSS5-Swapper';
const modelFile = 'nvngx_dlssnr.dll';
function modelRelease(tag, names = []) {
  return {id:1, tag_name:tag, assets:names.map(([name,bytes],id) => ({
    id,name,size:bytes.length,digest:'sha256:' + hash(bytes),
    browser_download_url:`https://github.com/${modelRepo}/releases/download/${tag}/${name}`
  }))};
}
function lfsPointer(bytes) {
  return `version https://git-lfs.github.com/spec/v1\noid sha256:${hash(bytes)}\nsize ${bytes.length}\n`;
}
const lfsPath = tag => `${modelRepo}/refs/tags/${tag}/resources/payload/streamline/${modelFile}`;

test('a tracked tagged model remains published alongside standalone assets and follows its own pointer', async t => {
  const f = fixture(t), tag = 'v3';
  const file = writeNr(path.join(f.source,'nr.dll')), original = fs.readFileSync(file);
  const replacement = fs.readFileSync(writeNr(path.join(f.source,'next.dll'),'320.1.0.0'));
  const cached = await f.library.importPackage({component:'dlss-nr',files:{[modelFile]:file}});
  let releases = [modelRelease(tag)], pointer = null, sameList = false;
  const updates = new ComponentUpdates(f.library,{fetcher:async (url,{headers}) => {
    if (url === 'https://raw.githubusercontent.com/' + lfsPath(tag)) return pointer === null ?
      new Response(null,{status:404}) : new Response(lfsPointer(pointer));
    if (url.includes('/contents/')) return new Response(null,{status:404});
    if (url.includes('raw.githubusercontent.com')) return new Response('invalid');
    if (!url.includes(modelRepo)) return Response.json([]);
    if (sameList && headers['If-None-Match']) return new Response(null,{status:304});
    return Response.json(releases,{headers:{etag:'"stable-release-list"'}});
  }});
  const check = async () => (await updates.refreshReleases(updates.readIndex())).withdrawn.map(row => row.packageId);
  assert.deepEqual(await check(),[]);
  sameList = true;
  pointer = original;
  assert.deepEqual(await check(),[]);
  assert.equal(updates.readIndex().trackedReleases[0].packageId,cached.id);
  sameList = false;
  releases = [modelRelease(tag,[[modelFile,replacement]])];
  assert.deepEqual(await check(),[]);
  sameList = true;
  pointer = replacement;
  assert.deepEqual(await check(),[cached.id]);
  pointer = original;
  assert.deepEqual(await check(),[]);
  pointer = null;
  assert.deepEqual(await check(),[cached.id]);
  pointer = original;
  assert.deepEqual(await check(),[]);
  sameList = false;
  releases = [modelRelease('unreadable')];
  assert.deepEqual(await check(),[cached.id]);
});

test('SmarterGamers checks tagged LFS pointers, migrates the old update source and verifies the model on download', async t => {
  const f = fixture(t), tag = 'v2.3.0';
  const bytes = fs.readFileSync(writeNr(path.join(f.source,'nr.dll')));
  const release = modelRelease(tag,[['SmarterGamers.DLSS.5.Swapper.2.3.0.exe','exe'],['SmarterGamers.DLSS.5.Swapper.Setup.2.3.0.exe','setup']]);
  const pointer = 'https://raw.githubusercontent.com/' + lfsPath(tag);
  const media = 'https://media.githubusercontent.com/media/' + lfsPath(tag);
  let requests = 0, fetched = bytes;
  const updater = new ComponentUpdates(f.library,{fetcher:async url => {
    if (url === pointer) return new Response(lfsPointer(bytes));
    if (url === media) { requests++; return new Response(fetched); }
    assert.ok(url.startsWith('https://api.github.com/repos/'));
    return Response.json(url.includes(modelRepo) ? [release,{...release,tag_name:'v4-beta',prerelease:true}] : []);
  }});
  await journal.atomicJson(updater.cache,{nextCheckAt:Date.now()+60000,candidates:[{provider:'enhanced-nr',id:'old'}],errors:[]});
  assert.deepEqual(updater.status().candidates,[]);
  await assert.rejects(updater.download('old'),/下载记录无效/);
  const result = await updater.check();
  assert.deepEqual(result.errors,[]);
  assert.equal(requests,0);
  assert.equal(result.candidates.length,1);
  const [candidate] = result.candidates;
  assert.equal(candidate.url,media);
  assert.equal(candidate.sha256,hash(bytes));
  assert.equal(candidate.size,bytes.length);
  fetched = Buffer.alloc(bytes.length);
  await assert.rejects(updater.download(candidate.id),/SHA-256/);
  assert.equal(f.library.catalog().packages.length,0);
  fetched = bytes;
  const {package:imported} = await updater.download(candidate.id);
  assert.equal(imported.version,'310.9.16.0');
  assert.equal(imported.source,modelRepo);
  assert.equal(imported.releaseUrl,candidate.releaseUrl);
  await updater.download(candidate.id);
  assert.equal(requests,2);
  for (const url of [media.replace('refs/tags/'+tag,'main'),media.replace(modelRepo,'other/repo'),media+'?file=other']) {
    await journal.atomicJson(updater.cache,{...result,candidates:[{...candidate,url}]});
    await assert.rejects(updater.download(candidate.id),/下载记录无效/);
  }
  assert.equal(requests,2);
});

test('a raw-host outage can resolve the same tagged model from GitHub Contents', async t => {
  const f = fixture(t), tag = 'v2.3.0', bytes = fs.readFileSync(writeNr(path.join(f.source,'nr.dll')));
  const api = `https://api.github.com/repos/${modelRepo}`;
  const updater = new ComponentUpdates(f.library,{fetcher:async url => {
    if (url === 'https://raw.githubusercontent.com/' + lfsPath(tag)) throw Error('DNS unavailable');
    if (url === api + '/contents/resources/payload/streamline/nvngx_dlssnr.dll?ref=' + tag) {
      return Response.json({type:'file',encoding:'base64',content:Buffer.from(lfsPointer(bytes)).toString('base64')});
    }
    return Response.json(url === api + '/releases?per_page=100' ? [modelRelease(tag)] : []);
  }});
  const result = await updater.check();
  assert.deepEqual(result.errors,[]);
  assert.equal(result.candidates.length,1);
  assert.equal(result.candidates[0].sha256,hash(bytes));
  assert.equal(result.candidates[0].url,'https://media.githubusercontent.com/media/'+lfsPath(tag));
});

test('SF-v2 downloads from the two sources resolve to separate catalog entries and cached DLLs', () => {
  const {RANKFTW_NR_SFV2:rank} = require('../src/core/component-definitions');
  const {MODEL_DATABASE} = require('../src/core/neural-models');
  const smarter = MODEL_DATABASE.find(m => m.id === '310.8.SF-v2');
  const rankModel = MODEL_DATABASE.find(m => m.downloadId === rank.id);
  assert.equal(rankModel.version, '310.8.2.0');
  assert.notEqual(smarter.sha256, rankModel.sha256);
  const candidates = [
    {component:'dlss-nr',provider:'smartergamers-nr',name:modelFile,sha256:smarter.sha256},
    {...rank,id:'upstream-asset'}
  ];
  const packages = [];
  const updates = new ComponentUpdates({root:os.tmpdir(),catalog:()=>({packages})});
  const status = () => updates.withLocalModels({candidates}).candidates.map(c => [c.catalogModelId,c.cachedPackageId]);
  packages.push({id:'smarter',component:'dlss-nr',files:[{rel:modelFile,sha256:smarter.sha256}]});
  assert.deepEqual(status(), [[smarter.id,'smarter'],[rankModel.id,undefined]]);
  packages.push({id:'rank',component:'dlss-nr',files:[{rel:modelFile,sha256:rank.modelSha256}]});
  assert.deepEqual(status(), [[smarter.id,'smarter'],[rankModel.id,'rank']]);
});

test('SmarterGamers uses standalone release assets and deduplicates them against existing models', async t => {
  const f=fixture(t), bytes=fs.readFileSync(writeNr(path.join(f.source,'nr.dll')));
  const archive=zip([['model/nvngx_dlssnr.dll',bytes]]);
  const current=modelRelease('v3.0.0',[[modelFile,bytes]]);
  const next=modelRelease('v4.0.0',[['nvngx_dlssnr_new.zip',archive]]);
  let downloads=0;
  const updater=new ComponentUpdates(f.library,{fetcher:async url => {
    if (url === next.assets[0].browser_download_url) { downloads++; return new Response(archive); }
    assert.ok(url.startsWith('https://api.github.com/'));
    return Response.json(url.includes(modelRepo) ? [current,next] : []);
  }});
  const seeded=await f.library.importPackage({component:'dlss-nr',source:'existing',files:{[modelFile]:path.join(f.source,'nr.dll')}});
  const r=await updater.check();
  assert.deepEqual(r.errors,[]);
  assert.equal(r.candidates[0].cachedPackageId,seeded.id);
  for(const c of r.candidates) assert.equal((await updater.download(c.id)).package.id,seeded.id);
  const reopened=new ComponentUpdates(f.library,{fetcher:()=>assert.fail('unexpected download')});
  assert.ok(reopened.status().candidates.every(c=>c.cachedPackageId===seeded.id));
  assert.equal((await reopened.download(r.candidates[1].id)).package.id,seeded.id);
  assert.equal(downloads,1);
});

test('all stable model releases survive migration from the truncated index and pointer requests are bounded', async t => {
  const f = fixture(t), bytes = Buffer.from('historical-model');
  const releases = Array.from({length:17}, (_, i) => modelRelease('v' + (30 - i),
    i === 16 ? [[modelFile, bytes]] : []));
  let active = 0, peak = 0;
  const updater = new ComponentUpdates(f.library, {fetcher:async (url, {headers}) => {
    if (url.startsWith('https://raw.githubusercontent.com/')) {
      peak = Math.max(peak, ++active);
      try { await new Promise(resolve => setImmediate(resolve)); return new Response(lfsPointer(bytes)); }
      finally { active--; }
    }
    if (!url.includes(modelRepo)) return Response.json([]);
    assert.equal(headers['If-None-Match'], undefined);
    return Response.json(releases);
  }});
  await journal.atomicJson(updater.cache, {sourcesVersion:5, candidates:[], errors:[], etags:{[modelRepo]:'"old"'}, nextCheckAt:Date.now()+600000});
  const result = await updater.check();
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.candidates.map(c=>c.tag), releases.map(r=>r.tag_name));
  assert.ok(peak >= 1 && peak <= 3);
});

test('invalid tagged metadata leaves only that tag stale and retries even when the release list is unchanged', async t => {
  const f=fixture(t), bytes=Buffer.from('model');
  const releases=[modelRelease('v4'),modelRelease('v3')];
  let damaged=false, etag;
  const updater=new ComponentUpdates(f.library,{fetcher:async (url,{headers}) => {
    if (url.startsWith('https://raw.githubusercontent.com/')) return new Response(damaged && url.includes('/v3/') ? 'not a pointer' : lfsPointer(bytes));
    if (!url.includes(modelRepo)) return Response.json([]);
    etag=headers['If-None-Match'];
    return Response.json(releases,{headers:{etag:'"stable"'}});
  }});
  const first=await updater.check();
  assert.deepEqual(first.errors,[]);
  const expire=()=>journal.atomicJson(updater.cache,{...updater.readIndex(),nextCheckAt:0});
  damaged=true;await expire();
  const partial=await updater.check();
  assert.equal(partial.errors.length,1);
  assert.match(partial.errors[0].message,/v3/);
  assert.ok(!partial.candidates[0].stale && partial.candidates[1].stale);
  assert.ok(!updater.readIndex().etags[modelRepo]);
  damaged=false;await expire();
  const recovered=await updater.check();
  assert.equal(etag,undefined);
  assert.deepEqual(recovered.errors,[]);
  assert.ok(recovered.candidates.every(c=>!c.stale));
});
test('historical Universal ZIPs cache the original RTXMFG binary without granting a deployment adapter', async t => {
  const f = fixture(t);
  const bytes = zip([['RTXMFG.dll',fs.readFileSync(f.a)]]);
  const name = 'RTXMFG-v1.4.2.zip', repo = 'dashdogy/MFG-Unlocker';
  const release = {id:1,tag_name:'v1.4.2',assets:[{id:2,name,size:bytes.length,digest:'sha256:'+hash(bytes),
    browser_download_url:`https://github.com/${repo}/releases/download/v1.4.2/${name}`}]};
  const [candidate] = candidates([release],'universal');
  const updater = new ComponentUpdates(f.library,{fetcher:async()=>new Response(bytes)});
  await journal.atomicJson(updater.cache,{candidates:[candidate],errors:[]});
  const result = await updater.download(candidate.id);
  assert.deepEqual(result.package.files.map(file=>file.rel),['RTXMFG.dll']);
  assert.equal(result.package.files[0].sha256,await digest(f.a));
  assert.equal(result.compatibility.assessment,'unsupported');
  assert.equal(updater.status().candidates[0].cachedPackageId,result.package.id);
  await assert.rejects(f.library.select(f.game,{'mfg-universal':result.package.id}));
});
test('upstream and previously cached copies of a paired FG binary have the same support before runtime seeding', t => {
  const {library} = fixture(t);
  const pack = require('../src/core/runtime-catalog.json').packs.find(p=>p.id==='fg-modern');
  const sha256 = pack.files.find(f=>f.path.endsWith('/nvngx_dlssg.dll')).sha256;
  const previous = {component:'dlss-fg',trustedAdapter:false,files:[{rel:'nvngx_dlssg.dll',sha256}]};
  assert.equal(library.compatibility(previous).ready,true);
  assert.equal(library.compatibility({component:'dlss-fg',name:'nvngx_dlssg.dll',sha256}).ready,true);
  assert.equal(library.compatibility({component:'dlss-fg',name:'archive.zip',sha256}).ready,false);
  assert.equal(library.compatibility({...previous,files:[{rel:'nvngx_dlssg.dll',sha256:'a'.repeat(64)}]}).ready,false);
});
test('a renamed executable is neither an importable runtime nor a component-update target', async t => {
  const f = fixture(t), target = path.join(f.game,'nvngx_dlss.dll');
  const impostor = writePe(path.join(f.source,'placeholder.exe'),{text:'nvngx_dlss.pdb'});
  await assert.rejects(f.add(impostor),/不是有效的 Windows 二进制/);
  const pkg = await f.add(f.b);
  fs.copyFileSync(impostor,target);
  await assert.rejects(f.library.apply(f.game,{'dlss-sr':pkg.id},{strict:true}),/先通过安装路线/);
  assert.equal(await digest(target),await digest(impostor));
  assert.equal(backends.readManifest(f.game),null);
});
test('archives reject traversal, symlinks, case collisions and conflicting component binaries',async t=>{const f=fixture(t);for(const [i,entries]of [[[['../escape.dll','x']]],[[['link.dll','x',0xa000]]],[[['A.dll','x'],['a.dll','x']]]].map((x,i)=>[i,x[0]])){
 const file=path.join(f.root,`bad${i}.zip`),dest=path.join(f.root,`out${i}`);fs.writeFileSync(file,zip(entries));fs.mkdirSync(dest);await assert.rejects(unpack(file,dest));}
 const file=path.join(f.root,'versions.zip'),dest=path.join(f.root,'unpack');fs.writeFileSync(file,zip([['one/MFGUnlocker.dll',fs.readFileSync(f.a)],['two/MFGUnlocker.dll',fs.readFileSync(f.b)]]));fs.mkdirSync(dest);await unpack(file,dest);await assert.rejects(mapFiles(dest,'mfg-universal'),/多个不同版本/);assert.equal(fs.existsSync(path.join(f.root,'escape.dll')),false);
});
test('archive mapping checks duplicate notices and keeps archive-only components on their own route', async t => {
  const f = fixture(t);
  const root = fs.mkdtempSync(path.join(f.root, 'archive-'));
  const nested = path.join(root, 'notices');
  fs.mkdirSync(nested);
  fs.copyFileSync(f.a, path.join(root, 'RTX-Encore.dll'));
  const notice = 'THIRD-PARTY-NOTICES.md';
  fs.writeFileSync(path.join(root, notice), 'same notice');
  fs.writeFileSync(path.join(nested, notice), 'same notice');
  const mapped = await mapFiles(root, 'encore');
  assert.deepEqual(Object.keys(mapped).sort(), [notice, 'rtx-encore.dll'].sort());
  fs.writeFileSync(path.join(nested, notice), 'different notice');
  await assert.rejects(mapFiles(root, 'encore'), /多个不同版本/);
  await assert.rejects(mapFiles(root, 'sm86'), /配套包或组件发布记录/);
});

test('cancel aborts a transfer without publishing a package or leaving partial files',async t=>{const f=fixture(t),updater=new ComponentUpdates(f.library,{fetcher:async(_url,{signal})=>new Promise((_resolve,reject)=>{signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});setTimeout(()=>updater.cancel(),10);})});
 await journal.atomicJson(updater.cache,{candidates:[{id:'x',provider:'mfg',component:'mfg-renodx',name:'renodx-mfgunlock.addon64',tag:'1',url:'https://github.com/mavismmg/MFGAdaUnlock-RenoDx/releases/download/1/renodx-mfgunlock.addon64',size:100,sha256:'a'.repeat(64),downloadable:true}],errors:[]});
 // A cancellation is reported back as an outcome, so the window can close
 // quietly instead of surfacing an error the person did not cause.
 const cancelled=await updater.download('x');assert.equal(cancelled.cancelled,true);
 assert.equal(updater.busy,false);assert.equal(f.library.catalog().packages.length,0);assert.deepEqual(fs.readdirSync(path.join(f.library.root,'downloads')),[]);
});

for (const discard of [false, true]) {
  test(discard ? 'discard cancellation removes retained ranges instead of pausing' :
    'pausing a large transfer preserves completed ranges for the next attempt', async t => {
    const f = fixture(t), size = 8 * 1024 * 1024, sha256 = 'a'.repeat(64), starts = [];
    const updater = new ComponentUpdates(f.library, {fetcher:async (_url,{headers}) => {
      const [,from,to] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range);
      const start = Number(from), end = Number(to);
      starts.push(start);
      // The downloader requests the remaining ranges only after closing the
      // first range file. Trigger cancellation at that observable boundary.
      if (start > 0) {
        updater.cancel({discard});
        throw Error('cancelled by test');
      }
      return new Response(new Uint8Array(end - start + 1), {status:206,
        headers:{'Content-Range':`bytes ${start}-${end}/${size}`}});
    }});
    await journal.atomicJson(updater.cache,{candidates:[{id:'pause',provider:'mfg',component:'mfg-renodx',
      name:'renodx-mfgunlock.addon64',tag:'1',url:'https://github.com/mavismmg/MFGAdaUnlock-RenoDx/releases/download/1/renodx-mfgunlock.addon64',
      size,sha256,downloadable:true}],errors:[]});
    const cancelled = await updater.download('pause');
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.discarded, discard);
    const parts = path.join(f.library.root,'partial-downloads',sha256);
    if (discard) {
      assert.equal(fs.existsSync(parts), false);
    } else {
      assert.match(cancelled.message, /保留进度/);
      assert.equal(fs.statSync(path.join(parts,'0-1048575.part')).size, 1024 * 1024);
      starts.length = 0;
      assert.equal((await updater.download('pause')).cancelled, true);
      assert.ok(starts.length > 0 && starts.every(start => start >= 1024 * 1024));
    }
  });
}

test('selective idle cleanup preserves other components, recent versions and paused transfers', async t => {
  const f=fixture(t);
  const oldSr=await f.library.importPackage({component:'dlss-sr',files:{'nvngx_dlss.dll':f.a},archiveSha256:'c'.repeat(64),source:'test/download'});
  const recentSr=await f.library.importPackage({component:'dlss-sr',files:{'nvngx_dlss.dll':f.b},archiveSha256:'d'.repeat(64),source:'test/download'});
  const oldMfg=await f.library.importPackage({component:'mfg-renodx',files:{'renodx-mfgunlock.addon64':f.a},archiveSha256:'e'.repeat(64),source:'test/download'});
  const catalogPath=path.join(f.library.root,'catalog.json'),catalog=JSON.parse(fs.readFileSync(catalogPath,'utf8'));
  for(const id of [oldSr.id,oldMfg.id])catalog.packages.find(row=>row.id===id).at=new Date(Date.now()-91*86400000).toISOString();
  await journal.atomicJson(catalogPath,catalog);
  const partial=path.join(f.library.root,'partial-downloads','paused');fs.mkdirSync(partial,{recursive:true});fs.writeFileSync(path.join(partial,'range'),'keep');
  const result=await f.library.cleanCache({component:'dlss-sr',olderThanDays:90});
  assert.equal(result.removedPackages,1);assert.equal(fs.existsSync(f.library.directory(oldSr)),false);
  assert.equal(fs.existsSync(f.library.directory(recentSr)),true);assert.equal(fs.existsSync(f.library.directory(oldMfg)),true);
  assert.equal(fs.existsSync(partial),true);assert.ok(f.library.cacheInfo().partialBytes>0);
});

test('cache cleanup fails closed when any game selection record is damaged', async t => {
  const f = fixture(t);
  const orphan = await f.library.importPackage({component:'dlss-sr', files:{'nvngx_dlss.dll':f.a}, archiveSha256:'a'.repeat(64)});
  const games = path.join(f.library.root, 'games');
  fs.mkdirSync(games, {recursive:true});
  fs.writeFileSync(path.join(games, 'a'.repeat(64) + '.json'), '{');
  assert.equal(f.library.cacheInfo().packages.find(row => row.id === orphan.id).removable, false);
  const result = await f.library.cleanCache();
  assert.equal(result.removedPackages, 0);
  assert.equal(fs.existsSync(f.library.directory(f.library.package(orphan.id))), true);
});

test('runtime cache counts archives and extracted trees once per version and honours cleanup filters', async t => {
  const f = fixture(t), root = path.join(f.userData, 'components');
  const opti = 'OptiScaler-0.2.0-patch1', dg = 'dgVoodoo2-2.87.5', lumenite = 'LumeniteFX-f8cbbb4e';
  const put = (rel, bytes) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, Buffer.alloc(bytes));
    return file;
  };
  const archive = put(opti + '.zip', 7), extracted = put(opti + '/bin/host.dll', 11);
  put(dg + '.zip', 13);
  put(lumenite + '/Shaders/main.fx', 17);
  const unknown = put('other-tool/data', 19);
  const old = new Date(Date.now() - 100 * 86400000);
  fs.utimesSync(archive,old,old);
  const info = f.library.cacheInfo();
  assert.equal(info.totalBytes, 48);
  assert.equal(info.removableBytes, 48);
  assert.equal(info.packages.filter(p => p.component === 'optiscaler').length, 1);
  assert.equal(info.packages.find(p => p.component === 'optiscaler').size, 18);
  assert.equal((await f.library.cleanCache({olderThanDays:90})).removedPackages, 0);
  fs.utimesSync(path.join(root,opti),old,old);
  const filtered = await f.library.cleanCache({component:'optiscaler',olderThanDays:90});
  assert.equal(filtered.removedPackages, 1);
  assert.equal(filtered.removedBytes, 18);
  assert.equal(fs.existsSync(archive) || fs.existsSync(extracted), false);
  const all = await f.library.cleanCache();
  assert.equal(all.removedPackages, 2);
  assert.equal(all.removedBytes, 30);
  assert.equal(all.cache.totalBytes, 0);
  assert.equal(fs.statSync(unknown).size, 19);
  assert.ok(fs.existsSync(f.exe));
});

test('runtime cache cleanup rolls back staged files on error and leaves external directory links alone', async t => {
  const f = fixture(t), root = path.join(f.userData, 'components');
  fs.mkdirSync(root,{recursive:true});
  const archive = path.join(root,'dgVoodoo2-2.87.5.zip');
  fs.writeFileSync(archive,'zip');
  fs.symlinkSync(f.game,path.join(root,'dgVoodoo2-2.87.5'),process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(f.library.cacheInfo().removableBytes,3);
  const fail = t.mock.method(journal,'atomicJson',async()=>{throw Error('catalog write failed');});
  await assert.rejects(f.library.cleanCache(),/catalog write failed/);
  fail.mock.restore();
  assert.equal(fs.readFileSync(archive,'utf8'),'zip');
  assert.equal((await f.library.cleanCache()).removedBytes,3);
  assert.ok(fs.existsSync(f.exe));
  assert.ok(fs.lstatSync(path.join(root,'dgVoodoo2-2.87.5')).isSymbolicLink());
});

test('age-filtered cache cleanup preserves legacy packages with no recorded date', async t => {
  const f = fixture(t);
  const pkg = await f.library.importPackage({component:'dlss-sr', files:{'nvngx_dlss.dll':f.a}, archiveSha256:'a'.repeat(64)});
  const catalogPath = path.join(f.library.root, 'catalog.json');
  const catalog = f.library.catalog();
  const entry = catalog.packages.find(row => row.id === pkg.id);
  delete entry.at;
  delete entry.lastUsedAt;
  await journal.atomicJson(catalogPath, catalog);

  assert.equal((await f.library.cleanCache({component:'dlss-sr', olderThanDays:90})).removedPackages, 0);
  assert.ok(fs.existsSync(f.library.directory(pkg)));
  assert.equal((await f.library.cleanCache({component:'dlss-sr'})).removedPackages, 1);
});

test('cancel during verification leaves the optional download out of the catalogue', async t => {
  const f = fixture(t);
  const bytes = fs.readFileSync(f.b);
  const updater = new ComponentUpdates(f.library, {
    fetcher: async () => new Response(bytes),
    onProgress: event => { if (event.stage === 'verify') updater.cancel(); }
  });
  const candidate = { id: 'one', provider: 'mfg', component: 'mfg-renodx',
    name: 'renodx-mfgunlock.addon64', tag:'1',url:'https://github.com/mavismmg/MFGAdaUnlock-RenoDx/releases/download/1/renodx-mfgunlock.addon64',
    size: bytes.length, sha256: hash(bytes), downloadable: true };
  await journal.atomicJson(updater.cache, {candidates:[candidate], errors:[]});
  const cancelled = await updater.download(candidate.id);
  assert.equal(cancelled.cancelled, true);
  assert.equal(f.library.catalog().packages.length, 0);
  assert.deepEqual(fs.readdirSync(path.join(f.library.root, 'downloads')), []);
});

test('explicit multi-version removal rechecks selections and legacy deployments and preserves other downloads', async t => {
  const f = fixture(t);
  const runtime = new (require('../src/core/runtime-payload').RuntimePayload)(f.userData);
  const manage = ids => require('../src/core/component-version-removal').manageVersions(f.library,runtime,{gameDirs:[f.game]},ids);
  const first = await f.add(f.a), second = await f.add(f.b);
  const extra = await f.library.importPackage({component:'mfg-renodx',files:{'renodx-mfgunlock.addon64':f.b}});
  const partial = path.join(f.library.root,'partial-downloads','keep');
  fs.mkdirSync(partial,{recursive:true});
  assert.ok((await manage()).versions.every(v => !v.reason));
  await f.library.select(f.game,{'dlss-sr':second.id});
  await assert.rejects(manage([first.id,second.id]), /引用/);
  assert.ok(fs.existsSync(f.library.directory(first)));
  await f.library.select(f.game,{});
  const receipt = apply.beginManifest(f.game, f.exe, 'dxgi');
  receipt.added.push('nvngx_dlss.dll');
  await apply.saveActiveManifest(f.game, receipt);
  assert.ok((await manage()).versions.find(v=>v.id===first.id).reason);
  await assert.rejects(manage([extra.id,first.id]), /引用/);
  await assert.rejects(manage([]), /选择/);
  await assert.rejects(manage([extra.id,'stale']), /变化/);
  const result = await manage([second.id,extra.id]);
  assert.equal(result.removedVersions,2);
  assert.deepEqual(f.library.catalog().packages.map(p=>p.id),[first.id]);
  assert.ok(fs.existsSync(partial));
  assert.ok(fs.existsSync(path.join(f.game,'nvngx_dlss.dll')));
});

test('batch cleanup protects legacy deployments by file contents and OptiScaler by saved game version', async t => {
  const f = fixture(t);
  const runtime = new (require('../src/core/runtime-payload').RuntimePayload)(f.userData);
  const {cacheProtections} = require('../src/core/component-version-removal');
  const downloaded = (file,hashChar) => f.library.importPackage({component:'dlss-sr',files:{'nvngx_dlss.dll':file},archiveSha256:hashChar.repeat(64)});
  const used = await downloaded(f.a,'a'), unused = await downloaded(f.b,'b');
  const receipt = apply.beginManifest(f.game, f.exe, 'dxgi');
  receipt.added.push('nvngx_dlss.dll');
  await apply.saveActiveManifest(f.game,receipt);
  const archive = path.join(f.userData,'components','OptiScaler-0.10.0.zip');
  fs.mkdirSync(path.dirname(archive),{recursive:true});
  fs.writeFileSync(archive,'legacy');
  const context = {gameDirs:[f.game],optiVersions:['0.10.0']};
  const protectedReasons = await cacheProtections(f.library,runtime,context);
  const cache = f.library.cacheInfo(context.gameDirs,undefined,protectedReasons);
  for (const row of cache.packages.filter(row=>row.id===used.id || row.component==='optiscaler')) {
    assert.equal(row.removable,false);
    assert.match(row.protectedReason,/引用/);
  }
  assert.equal(cache.removableBytes,fs.statSync(f.b).size);
  const cleaned = await f.library.cleanCache({extraGameDirectories:context.gameDirs,protectedReasons});
  assert.equal(cleaned.removedPackages,1);
  assert.throws(()=>f.library.package(unused.id),/不存在/);
  assert.ok(f.library.package(used.id) && fs.existsSync(archive));
  const released = await cacheProtections(f.library,runtime,{gameDirs:context.gameDirs});
  assert.equal((await f.library.cleanCache({component:'optiscaler',extraGameDirectories:context.gameDirs,protectedReasons:released})).removedPackages,1);
  assert.ok(!fs.existsSync(archive));
});

test('cache cleanup removes only unreferenced redownloadable packages and temporary transfers', async t => {
  const f = fixture(t);
  const selected = await f.library.importPackage({component:'dlss-sr', files:{'nvngx_dlss.dll':f.a}, archiveSha256:'a'.repeat(64), source:'test/download'});
  const orphan = await f.library.importPackage({component:'dlss-sr', files:{'nvngx_dlss.dll':f.b}, archiveSha256:'b'.repeat(64), source:'test/download'});
  const manual = await f.library.importPackage({component:'mfg-renodx', files:{'renodx-mfgunlock.addon64':f.a}, source:'手动导入'});
  const bundled = await f.library.importPackage({component:'mfg-renodx', files:{'renodx-mfgunlock.addon64':f.b}, source:'内置', trustedAdapter:true});
  await f.library.select(f.game, {'dlss-sr':selected.id});
  const partial = path.join(f.library.root, 'partial-downloads', 'partial');
  fs.mkdirSync(partial, {recursive:true});
  fs.writeFileSync(path.join(partial, '0000'), Buffer.alloc(32));
  const runtimePartial = path.join(f.library.root, 'runtime', 'partial-downloads', 'pending');
  fs.mkdirSync(runtimePartial, {recursive:true});
  fs.writeFileSync(path.join(runtimePartial, '0000'), Buffer.alloc(48));
  const filtered = await f.library.cleanCache({component:'mfg-renodx'});
  assert.equal(filtered.removedBytes, 0);
  assert.equal(fs.existsSync(runtimePartial), true);
  const info = f.library.cacheInfo();
  assert.equal(info.packages.find(row => row.id === orphan.id).removable, true);
  for (const id of [selected.id, manual.id, bundled.id])
    assert.equal(info.packages.find(row => row.id === id).removable, false);
  assert.equal(info.partialBytes, 80);
  assert.equal(info.totalBytes, info.packages.reduce((sum, row) => sum + row.size, 0) + 80);
  const result = await f.library.cleanCache();
  assert.equal(result.removedPackages, 1);
  assert.equal(fs.existsSync(f.library.directory(orphan)), false);
  assert.equal(fs.existsSync(partial), false);
  assert.equal(fs.existsSync(runtimePartial), false);
  for (const id of [selected.id, manual.id, bundled.id])
    assert.equal(fs.existsSync(f.library.directory(f.library.package(id))), true);
  assert.deepEqual(f.library.profile(f.game).selected, {'dlss-sr':selected.id});
  assert.equal(f.library.cacheInfo().partialBytes, 0);
});
