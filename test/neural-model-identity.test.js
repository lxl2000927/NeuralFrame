'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { writePe, writeNr } = require('./fixtures/pe');
const models = require('../src/core/neural-models');
const { estimateVramBudget } = require('../src/core/combined-manager');
const payloadDir = process.env.NEURALFRAME_TEST_PAYLOAD_DIR || path.resolve(__dirname, '../payload');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-identity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('model inspection rejects ARM64 and renamed executables even with valid NR symbols and CUDA descriptors', t => {
  const root = scratch(t);
  for (const type of ['arm64','exe']) {
    const file = writeNr(path.join(root,type,'nvngx_dlssnr.dll'));
    const bytes = fs.readFileSync(file), pe = bytes.readUInt32LE(0x3c);
    if (type === 'arm64') bytes.writeUInt16LE(0xaa64, pe + 4);
    else bytes.writeUInt16LE(bytes.readUInt16LE(pe + 22) & ~0x2000, pe + 22);
    fs.writeFileSync(file, bytes);
    assert.equal(models.inspectNeuralModelBinary(file).valid, false, type);
    assert.throws(() => models.importNeuralModel(file, path.join(root,'profile')), {code:'errInvalidNeuralModel'});
  }
});

test('game diagnostics survive a directory at the model path and exclude wrong-bitness runtime dependencies', async t => {
  const root = scratch(t), game = path.join(root,'game');
  writePe(path.join(game,'Game.exe'), {text:'D3D12CreateDevice'});
  fs.mkdirSync(path.join(game,'nvngx_dlssnr.dll'));
  writePe(path.join(game,'nvngx_dlss.dll'), {bitness:32});
  writePe(path.join(game,'sl.common.dll'), {bitness:32});
  writePe(path.join(game,'sl.interposer.dll'), {bitness:32});
  fs.mkdirSync(path.join(game,'renodx-dlss.addon64'));
  writePe(path.join(game,'renodx-dlss5.addon64'),{bitness:32});
  const status = await models.inspectGameNeuralStatus(game, {payloadDir:path.join(root,'empty')});
  assert.equal(status.currentModel, null);
  assert.equal(status.dependencies.hasNeuralDll, false);
  assert.equal(status.dependencies.hasDlssSrDll, false);
  assert.equal(status.dependencies.hasConsumer,false);
  const mfg = await require('../src/core/mfg-manager').inspectGameMfgStatus(game);
  assert.equal(mfg.streamline.present, false);
  assert.equal(mfg.streamline.filesCount, 0);
});

test('disabling NR restores a core replaced by an earlier release and preserves an unrelated NGX core', async t => {
  const root = scratch(t), game = path.join(root,'game');
  const exePath = writePe(path.join(game,'Game.exe'),{text:'D3D12CreateDevice'});
  const tracked = writePe(path.join(game,'Engine/NGX/_nvngx.dll'),{version:[4,3,0,0]});
  const unrelated = writePe(path.join(game,'Engine/NGX/nvngx.dll'),{version:[4,4,0,0]});
  const oldCore = fs.readFileSync(tracked), otherCore = fs.readFileSync(unrelated);
  const oldSr = writePe(path.join(root,'old-runtime/nvngx_dlss.dll'),{version:[3,8,0,0]});
  const apply = require('../src/core/apply');
  const manifest = apply.beginManifest(game,exePath,'dxgi');
  await apply.copyTracked(manifest,game,oldSr,tracked,{kind:'runtime'});
  assert.notDeepEqual(fs.readFileSync(tracked),oldCore);
  await models.applyNeuralModelSelection(game,{mode:'off',exePath,payloadDir:path.join(root,'empty')});
  assert.deepEqual(fs.readFileSync(tracked),oldCore);
  assert.deepEqual(fs.readFileSync(unrelated),otherCore);
});

test('an Off model preference keeps later game updates but cannot bypass a first disable', async t => {
  const root=scratch(t), game=path.join(root,'Game'), exePath=writePe(path.join(game,'Game.exe'),{text:'D3D12CreateDevice'});
  const sr=writePe(path.join(game,'nvngx_dlss.dll'),{version:'3.0.0.0',text:'nvngx_dlss.pdb'}), original=fs.readFileSync(sr);
  const newer=writePe(path.join(root,'managed','nvngx_dlss.dll'),{version:'310.9.1.0',text:'nvngx_dlss.pdb'});
  const apply=require('../src/core/apply'), backends=require('../src/core/backend-manager');
  const manifest=apply.beginManifest(game,exePath,'dxgi');
  manifest.neuralRendering={mode:'latest_compatible',modelId:'310.8.SF-v2'};
  await apply.copyTracked(manifest,game,newer,sr,{kind:'runtime'});
  await apply.saveActiveManifest(game,manifest);
  const configure=patch=>require('../src/core/combined-manager').applyCombinedConfiguration(game,{
    exePath,apiOverride:'d3d12',neuralMode:'off',rememberNeuralModelOnly:true,
    payloadDir:path.join(root,'empty'),userDataDir:path.join(root,'profile'),...patch
  });
  await configure({neuralModelId:'310.8.SF-v2'});
  assert.deepEqual(fs.readFileSync(sr),original);
  writePe(sr,{version:'310.10.0.0',text:'nvngx_dlss.pdb game update'});
  const updated=fs.readFileSync(sr);
  for (const patch of [{neuralModelId:'310.8.SF'},{neuralModelId:'310.8.0-RTX40',mfgMode:'off'},
    {neuralModelId:'310.8.SF-v2',rememberNeuralModelOnly:undefined}]) {
    const result=await configure(patch);
    assert.equal(result.neuralResult.preferenceOnly,true);
    assert.equal(backends.readManifest(game).neuralRendering.rememberedModelId,patch.neuralModelId);
    assert.deepEqual(fs.readFileSync(sr),updated);
  }
});

test('saving an initial Off preference preserves an independently installed SR component', async t => {
  const root=scratch(t), game=path.join(root,'Game'), exePath=writePe(path.join(game,'Game.exe'),{text:'D3D12CreateDevice'});
  const sr=writePe(path.join(game,'nvngx_dlss.dll'),{version:'3.0.0.0',text:'nvngx_dlss.pdb'});
  const source=writePe(path.join(root,'catalog','nvngx_dlss.dll'),{version:'3.8.0.0',text:'nvngx_dlss.pdb'});
  const userDataDir=path.join(root,'profile');
  const lib=new (require('../src/core/component-library').ComponentLibrary)(userDataDir);
  const pkg=await lib.importPackage({component:'dlss-sr',files:{'nvngx_dlss.dll':source}});
  await lib.apply(game,{'dlss-sr':pkg.id},{strict:true});
  await lib.select(game,{'dlss-sr':pkg.id});
  const manifest=()=>require('../src/core/backend-manager').readManifest(game);
  assert.equal(manifest().neuralRendering,undefined);
  assert.ok(manifest().replaced.some(row=>row.rel==='nvngx_dlss.dll'));
  writePe(sr,{version:'3.9.0.0',text:'nvngx_dlss.pdb updated by the game'});
  const before=fs.readFileSync(sr);
  const config={exePath,apiOverride:'d3d12',neuralMode:'off',neuralModelId:'310.8.SF',rememberNeuralModelOnly:true};
  const deploy=require('../src/core/component-deploy');
  const resolved=deploy.resolveManagedSelection(lib,lib.profile(game).selected,{kind:'enhanced',config},game);
  const result=await deploy.managed(lib,game,resolved.selection,()=>require('../src/core/combined-manager').applyCombinedConfiguration(game,{
    ...resolved.request.config,payloadDir:path.join(root,'empty'),userDataDir
  }));
  assert.equal(result.neuralResult.preferenceOnly,true);
  assert.equal(manifest().neuralRendering.rememberedModelId,'310.8.SF');
  assert.deepEqual(fs.readFileSync(sr),before);
  assert.equal(lib.profile(game).selected['dlss-sr'],pkg.id);
});

test('NR only releases SR bytes it installed and keeps component rollback and full restore usable', async t => {
  for (const [stackVersion, fullRestore] of [['3.0.0.0',false],['5.0.0.0',false],['5.0.0.0',true]]) {
    const root=scratch(t), game=path.join(root,'game'), userDataDir=path.join(root,'profile');
    const exePath=writePe(path.join(game,'game.exe'),{text:'D3D12CreateDevice'});
    const makeSr=(dir,version)=>writePe(path.join(dir,'nvngx_dlss.dll'),{version,text:'nvngx_dlss.pdb'});
    const target=makeSr(game,'2.0.0.0'), original=fs.readFileSync(target);
    const component=makeSr(path.join(root,'component'),'4.0.0.0');
    const payloadDir=path.join(root,'payload');
    makeSr(path.join(payloadDir,'streamline'),stackVersion);
    const lib=new (require('../src/core/component-library').ComponentLibrary)(userDataDir);
    const pkg=await lib.importPackage({component:'dlss-sr',files:{'nvngx_dlss.dll':component}});
    await lib.apply(game,{'dlss-sr':pkg.id},{strict:true});
    const model=models.importNeuralModel(writeNr(path.join(root,'model','nvngx_dlssnr.dll')),userDataDir);
    const select=mode=>models.applyNeuralModelSelection(game,{mode,modelId:model.id,exePath,payloadDir,userDataDir,gpuName:'RTX 4070'});
    await select('latest_compatible');
    assert.equal(require('../src/core/pe').getFileVersion(target),stackVersion==='3.0.0.0'?'4.0.0.0':stackVersion);
    await select('off');
    assert.deepEqual(fs.readFileSync(target),fs.readFileSync(component));
    if (fullRestore) await require('../src/core/apply').restore(game);
    else await lib.rollback(game,require('../src/core/backend-manager').readManifest(game).componentHistory.at(-1).id);
    assert.deepEqual(fs.readFileSync(target),original);
  }
});

test('NR Off releases missing and present model additions before a game update and full restore', async t => {
  const root=scratch(t), game=path.join(root,'game'), userDataDir=path.join(root,'profile'), payloadDir=path.join(root,'payload');
  const exePath=writePe(path.join(game,'game.exe'),{text:'D3D12CreateDevice'});
  const nested=path.join(game,'Engine','Plugins');
  for(const where of [nested,path.join(payloadDir,'streamline')])
    writePe(path.join(where,'nvngx_dlss.dll'),{version:'3.0.0.0',text:'nvngx_dlss.pdb'});
  const model=models.importNeuralModel(writeNr(path.join(root,'model','nvngx_dlssnr.dll')),userDataDir);
  const select=mode=>models.applyNeuralModelSelection(game,{mode,modelId:model.id,exePath,payloadDir,userDataDir,gpuName:'RTX 4070'});
  await select('latest_compatible');
  const rels=['nvngx_dlssnr.dll',path.join('Engine','Plugins','nvngx_dlssnr.dll')];
  fs.unlinkSync(path.join(game,rels[1]));
  await select('off');
  const manifest=require('../src/core/backend-manager').readManifest(game);
  for(const rel of rels) {
    assert.ok(!manifest.added.includes(rel),rel);
    fs.writeFileSync(path.join(game,rel),'game update');
  }
  await select('off');
  await require('../src/core/apply').restore(game);
  for(const rel of rels) assert.equal(fs.readFileSync(path.join(game,rel),'utf8'),'game update');
});

test('a later component write takes over an active NR runtime, while an unknown model edit stops restore', async t=>{
  const root=scratch(t), game=path.join(root,'game'), userDataDir=path.join(root,'profile'), payloadDir=path.join(root,'payload');
  const exePath=writePe(path.join(game,'game.exe'),{text:'D3D12CreateDevice'});
  const makeSr=(dir,version)=>writePe(path.join(dir,'nvngx_dlss.dll'),{version,text:'nvngx_dlss.pdb'});
  const target=makeSr(game,'2.0.0.0'), original=fs.readFileSync(target);
  makeSr(path.join(payloadDir,'streamline'),'3.0.0.0');
  const model=models.importNeuralModel(writeNr(path.join(root,'model','nvngx_dlssnr.dll')),userDataDir);
  const select=mode=>models.applyNeuralModelSelection(game,{mode,modelId:model.id,exePath,payloadDir,userDataDir,gpuName:'RTX 4070'});
  await select('latest_compatible');
  const nr=path.join(game,'nvngx_dlssnr.dll'), managed=fs.readFileSync(nr);
  const lib=new (require('../src/core/component-library').ComponentLibrary)(userDataDir);
  const component=makeSr(path.join(root,'component'),'4.0.0.0');
  const pkg=await lib.importPackage({component:'dlss-sr',files:{'nvngx_dlss.dll':component}});
  await lib.apply(game,{'dlss-sr':pkg.id},{strict:true});
  fs.writeFileSync(nr,'external edit');
  const apply=require('../src/core/apply');
  await assert.rejects(select('off'),/模型已被其他工具更改/);
  await assert.rejects(apply.restore(game),/模型已被其他工具更改/);
  assert.equal(fs.readFileSync(nr,'utf8'),'external edit');
  fs.writeFileSync(nr,managed);
  await select('off');
  assert.deepEqual(fs.readFileSync(target),fs.readFileSync(component));
  await apply.restore(game);
  assert.deepEqual(fs.readFileSync(target),original);
});

test('a legacy Off receipt preserves a replacement game model even on immediate uninstall',async t=>{
  const root=scratch(t), game=path.join(root,'game'), exe=writePe(path.join(game,'game.exe'));
  const apply=require('../src/core/apply'), manifest=apply.beginManifest(game,exe,'dxgi');
  manifest.added.push('nvngx_dlssnr.dll');
  manifest.neuralRendering={mode:'off',updatedAt:'2026-11-01T00:00:00Z'};
  await apply.saveActiveManifest(game,manifest);
  const supplied=path.join(game,'nvngx_dlssnr.dll');
  fs.writeFileSync(supplied,'installed by game patch');
  await apply.restore(game);
  assert.equal(fs.readFileSync(supplied,'utf8'),'installed by game patch');
});

test('a previously replaced legacy model takes its new game original through re-enable and full restore',async t=>{
  const root=scratch(t),game=path.join(root,'game'),userDataDir=path.join(root,'profile');
  const exePath=writePe(path.join(game,'game.exe'),{text:'D3D12CreateDevice'});
  const apply=require('../src/core/apply'),manifest=apply.beginManifest(game,exePath,'dxgi');
  const target=writeNr(path.join(game,'nvngx_dlssnr.dll'),'310.8.0.0'), rel=path.basename(target);
  const oldBackup=apply.originalPath(game,manifest,rel);
  fs.mkdirSync(path.dirname(oldBackup),{recursive:true});fs.copyFileSync(target,oldBackup);
  manifest.replaced.push({rel,kind:'runtime',oldVersion:'310.8.0.0'});
  manifest.neuralRendering={mode:'off',updatedAt:'2026-11-01T00:00:00Z'};
  await apply.saveActiveManifest(game,manifest);
  writeNr(target,'310.9.1.0');
  const original=fs.readFileSync(target);
  const model=models.importNeuralModel(writeNr(path.join(root,'model',rel),'310.9.16.0'),userDataDir);
  await models.applyNeuralModelSelection(game,{exePath,userDataDir,payloadDir:path.join(root,'empty'),modelId:model.id,gpuName:'RTX 4070'});
  assert.notDeepEqual(fs.readFileSync(target),original);
  await apply.restore(game);
  assert.deepEqual(fs.readFileSync(target),original);
});

test('payload: RenoDX fills baseline Streamline independently of the DLSS stack and retains the model after Off', async t => {
  const root = scratch(t), game = path.join(root,'Game'), userDataDir = path.join(root,'profile');
  const exePath = writePe(path.join(game,'Game.exe'),{text:'D3D12CreateDevice'});
  const model = models.importNeuralModel(writeNr(path.join(root,'import/nvngx_dlssnr.dll')),userDataDir);
  const options = {exePath,payloadDir,userDataDir,gpuName:'NVIDIA GeForce RTX 4070'};
  const apply = require('../src/core/apply'), pe = require('../src/core/pe');
  const manifest = apply.beginManifest(game,exePath,'dxgi');
  manifest.route = 'renodx';
  await apply.saveActiveManifest(game,manifest);
  const select = patch => models.applyNeuralModelSelection(game,{...options,...patch});
  await select({mode:'latest_compatible',modelId:model.id,runtimeStack:'oct2026-310.9.16'});
  assert.equal(pe.getFileVersion(path.join(game,'nvngx_dlss.dll')),'310.9.16.0');
  assert.equal(pe.getFileVersion(path.join(game,'sl.interposer.dll')),'2.13.0.0');
  await select({mode:'off'});
  await select({mode:'off'});
  const status = await models.inspectGameNeuralStatus(game,options);
  assert.equal(status.currentModel,null);
  assert.equal(status.mode,'off');
  assert.equal(status.rememberedModelId,model.id);
  await select({mode:'latest_compatible',modelId:status.rememberedModelId});
  assert.equal((await models.inspectGameNeuralStatus(game,options)).currentModel.sha256,model.sha256);
});

test('NR Off preserves external consumers, restores replacements and rechecks managed plugin bytes', async t => {
  const root = scratch(t), game = path.join(root,'game');
  const exePath = writePe(path.join(game,'Game.exe'),{text:'D3D12CreateDevice'});
  const apply = require('../src/core/apply');
  const manifest = apply.beginManifest(game,exePath,'dxgi');
  const added = path.join(game,'dlss5-feed.addon64'), replaced = path.join(game,'renodx-dlss5.addon64');
  const external = path.join(game,'renodx-dlss.addon64');
  const source = writePe(path.join(root,'bundle','plugin.addon64'));
  fs.writeFileSync(replaced,'original plugin');
  fs.copyFileSync(source,external);
  for (const target of [added,replaced]) await apply.copyTracked(manifest,game,source,target,{kind:'addon'});
  const off = () => models.applyNeuralModelSelection(game,{mode:'off',exePath,payloadDir:path.join(root,'empty')});
  fs.writeFileSync(added,'external edit');
  await assert.rejects(off(),/其他工具更改/);
  assert.equal(fs.readFileSync(added,'utf8'),'external edit');
  fs.copyFileSync(source,added);
  await off();
  assert.equal(fs.existsSync(added),false);
  assert.equal(fs.readFileSync(replaced,'utf8'),'original plugin');
  assert.deepEqual(fs.readFileSync(external),fs.readFileSync(source));
  fs.writeFileSync(added,'new owner after Off');
  await apply.restore(game);
  assert.equal(fs.readFileSync(added,'utf8'),'new owner after Off');
});

test('payload: NR Off rechecks legacy consumers against the released plugin before deleting them', async t => {
  const root = scratch(t), game = path.join(root,'game');
  const exePath = writePe(path.join(game,'Game.exe'),{text:'D3D12CreateDevice'});
  const apply = require('../src/core/apply');
  const manifest = apply.beginManifest(game,exePath,'dxgi'), name = 'renodx-dlss5.addon64';
  const target = path.join(game,name);
  manifest.added.push(name);
  await apply.saveActiveManifest(game,manifest);
  const off = () => models.applyNeuralModelSelection(game,{mode:'off',exePath,payloadDir:path.join(root,'empty')});
  fs.writeFileSync(target,'third-party update');
  await assert.rejects(off(),/其他工具更改/);
  assert.equal(fs.readFileSync(target,'utf8'),'third-party update');
  fs.copyFileSync(path.join(payloadDir,name),target);
  await off();
  assert.equal(fs.existsSync(target),false);
});

test('model index read failures allow browsing but stop imports before copying', t => {
  const root = scratch(t), dir = path.join(root,'neural-models'), index = path.join(dir,'index.json');
  const file = writeNr(path.join(root,'source.dll'));
  fs.mkdirSync(dir);
  const read = fs.readFileSync;
  let failure;
  t.mock.method(fs,'readFileSync',(name,...args) => {
    if (name === index && failure) throw Object.assign(Error(failure), {code:failure});
    return read(name,...args);
  });
  for (const [code,data] of [['EIO','[{"notes":"keep"}]'],['EACCES','[]'],[null,'['],[null,'{}'],[null,'null']]) {
    fs.writeFileSync(index,data);
    failure = code;
    assert.equal(models.listNeuralModels({userDataDir:root,payloadDir:root}).some(m => m.availableOnDisk),false);
    assert.throws(() => models.importNeuralModel(file,root), {code:code || 'errProfileCorrupt'});
    assert.equal(read(index,'utf8'),data);
    assert.deepEqual(fs.readdirSync(dir),['index.json']);
  }
});

test('model index with BOM retains offline history and notes across imports and atomic write failure', async t => {
  const root = scratch(t), dir = path.join(root,'neural-models'), index = path.join(dir,'index.json');
  const file = writeNr(path.join(root,'source.dll'));
  const model = models.importNeuralModel(file,root,{name:'test',notes:'备注'});
  const offline = {filePath:path.join(root,'offline.dll'),notes:'offline',extra:42};
  fs.writeFileSync(index,'\uFEFF'+JSON.stringify([offline,model]));
  const list = models.listNeuralModels({userDataDir:root,payloadDir:root}).filter(m => m.availableOnDisk);
  assert.deepEqual(list.map(m => m.description),['备注']);
  const {RuntimePayload} = require('../src/core/runtime-payload');
  assert.ok((await new RuntimePayload(root).localCandidates()).get(model.sha256).has(model.filePath));
  const lib = new (require('../src/core/component-library').ComponentLibrary)(root);
  await lib.init();
  assert.equal(lib.catalog().packages[0].files[0].sha256,model.sha256);
  const again = models.importNeuralModel(file,root);
  assert.equal(again.notes,'备注');
  assert.equal(again.name,'test');
  const before = fs.readFileSync(index,'utf8');
  assert.deepEqual(JSON.parse(before),[offline,again]);
  const rename = fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to) => {
    if (to === index) throw Object.assign(Error('EIO'),{code:'EIO'});
    return rename(from,to);
  });
  assert.throws(() => models.importNeuralModel(file,root,{notes:'changed'}),{code:'EIO'});
  assert.equal(fs.readFileSync(index,'utf8'),before);
  assert.ok(!fs.readdirSync(dir).some(name => name.endsWith('.tmp')));
});

test('a version-specific import rejects a different NR fingerprint before publishing any files', t => {
  const dir = scratch(t), user = path.join(dir, 'profile');
  const file = writeNr(path.join(dir, 'extracted', 'nvngx_dlssnr.dll'), '310.8.0.0');
  for (const expectedModelId of ['310.8.SF', '310.9.16-oct2026']) {
    assert.throws(() => models.importNeuralModel(file, user, {expectedModelId}), {code: 'errModelFingerprintMismatch'});
  }
  assert.equal(fs.existsSync(user), false);
  const imported = models.importNeuralModel(file, user);
  assert.equal(imported.id, models.inspectNeuralModelBinary(file).modelId);
});

test('an explicit game-only model can be reapplied offline and its original copy remains unowned', async t => {
  const root=scratch(t), game=path.join(root,'Game'), deep=path.join(game,'Engine','Plugins');
  const exePath=writePe(path.join(game,'Game.exe'),{text:'D3D12CreateDevice'});
  const source=writeNr(path.join(deep,'nvngx_dlssnr.dll'));
  const info=models.inspectNeuralModelBinary(source), bytes=fs.readFileSync(source);
  const payload=path.join(root,'payload'), userDataDir=path.join(root,'profile');
  for (const folder of [game,deep,path.join(payload,'streamline')])
    writePe(path.join(folder,'nvngx_dlss.dll'),{version:'3.8.0.0',text:'nvngx_dlss.pdb'});
  const options={mode:'latest_compatible',modelId:'custom-'+info.sha256.slice(0,8),exePath,
    gpuName:'NVIDIA RTX 4070',payloadDir:payload,userDataDir};
  const installed=path.join(game,'nvngx_dlssnr.dll');
  assert.equal(models.listNeuralModels(options).some(model=>model.sha256===info.sha256),false);
  await assert.rejects(models.applyNeuralModelSelection(game,{...options,expectedSha256:'0'.repeat(64)}),{code:'errModelNotOnDisk'});
  assert.equal(fs.existsSync(installed),false);
  for (let pass=0;pass<2;pass++) {
    await models.applyNeuralModelSelection(game,options);
    assert.deepEqual(fs.readFileSync(installed),bytes);
    const manifest=require('../src/core/backend-manager').readManifest(game);
    assert.equal(manifest.neuralRendering.sha256,info.sha256);
    assert.ok(!manifest.replaced.some(row=>path.resolve(game,row.rel)===source));
  }
  await require('../src/core/apply').restore(game);
  assert.equal(fs.existsSync(installed),false);
  assert.deepEqual(fs.readFileSync(source),bytes);
  await models.applyNeuralModelSelection(game,{...options,mode:'off',rememberNeuralModelOnly:true});
  assert.equal((await models.inspectGameNeuralStatus(game,options)).rememberedModelId,info.modelId);

  const apply=require('../src/core/apply'), copy=apply.copyTracked;
  t.mock.method(apply,'copyTracked',async (manifest,dir,src,dest,meta)=>{
    if (src===source && dest===installed) fs.appendFileSync(source,'game updated the model during this copy');
    return copy(manifest,dir,src,dest,meta);
  });
  await assert.rejects(models.applyNeuralModelSelection(game,options),{code:'errInvalidNeuralModel'});
  assert.equal(fs.existsSync(installed),false);
  assert.deepEqual(fs.readFileSync(source),Buffer.concat([bytes,Buffer.from('game updated the model during this copy')]));
});

test('payload: the component selection resolves catalog aliases by identity and leaves other components in the plan', () => {
  const deploy = require('../src/core/component-deploy');
  const file = {rel:'nvngx_dlssnr.dll',sha256:models.MODEL_DATABASE[0].sha256};
  const library = {package:()=>({component:'dlss-nr',files:[file]}),directory:()=>path.join(payloadDir,'streamline')};
  const selected = {'dlss-nr':'saved-model','dlss-sr':'saved-sr'};
  for (const id of [undefined,'310.9.16-oct2026','310.8.SF-v2']) {
    const {selection,request} = deploy.resolveManagedSelection(library,selected,{kind:'enhanced',config:{
      neuralMode:'latest_compatible', neuralModelId:id}});
    assert.deepEqual(selection,{'dlss-sr':'saved-sr'});
    assert.equal(request.config.neuralModelId,'310.8.SF-v2');
    assert.equal(request.config.neuralModelSha256,file.sha256);
  }
  assert.throws(()=>deploy.resolveManagedSelection(library,selected,{kind:'enhanced',config:{neuralMode:'legacy'}}),/不同/);
  const replaced = deploy.resolveManagedSelection(library,selected,{kind:'enhanced',config:{
    neuralMode:'latest_compatible', neuralModelId:'310.9.16', replaceComponentModel:true}});
  assert.deepEqual(replaced.selection,{'dlss-sr':'saved-sr'});
  assert.equal(replaced.clearComponentModel,'saved-model');
  assert.equal(replaced.request.config.neuralModelId,'310.9.16');
  assert.equal(Object.hasOwn(replaced.request.config,'replaceComponentModel'),false);
  const pin = {'dlss-nr':'saved-model'};
  const resolve = config => deploy.resolveManagedSelection(library,pin,{kind:'enhanced',config});
  const replace = {replaceComponentModel:true,expectedComponentModel:'saved-model',neuralModelId:'310.9.16'};
  const preinstall = {route:'encore',neuralMode:'off',encore:{runtimeFiles:['nr']}};
  assert.equal(resolve(preinstall).request.config.neuralModelSha256,file.sha256);
  assert.equal(resolve({...preinstall,...replace}).clearComponentModel,'saved-model');
  assert.equal(resolve({...preinstall,...replace,encore:{runtimeFiles:[]}}).clearComponentModel,undefined);
  assert.equal(resolve({...replace,neuralMode:'off'}).clearComponentModel,'saved-model');
  assert.equal(resolve({...replace,route:'anr',graphics:{neural:true}}).clearComponentModel,'saved-model');
  assert.equal(resolve({...replace,route:'anr',graphics:{neural:false}}).clearComponentModel,undefined);
  assert.equal(resolve({...replace,route:'hud'}).clearComponentModel,undefined);
  assert.deepEqual(deploy.resolveManagedSelection(library,selected,{kind:'enhanced',config:{
    ...replace,neuralMode:'off',rememberNeuralModelOnly:true}}).selection,{});
  assert.equal(resolve({...preinstall,...replace,neuralModelId:'310.9.16-oct2026'}).clearComponentModel,undefined);
  assert.throws(()=>resolve({...preinstall,...replace,expectedComponentModel:'another'}),/已改变/);
});

test('a mode-only legacy request accepts the pinned Blackwell legacy model', t => {
  const entry=models.MODEL_DATABASE.find(item=>item.id==='310.8.Lecram');
  const file={rel:'nvngx_dlssnr.dll',sha256:entry.sha256};
  const library={package:()=>({component:'dlss-nr',files:[file]}),directory:()=>scratch(t)};
  t.mock.method(models,'inspectNeuralModelBinary',()=>({valid:true,sha256:entry.sha256,modelId:entry.id,knownModel:entry}));
  const result=require('../src/core/component-deploy').resolveManagedSelection(library,{'dlss-nr':'legacy-model'},
    {kind:'enhanced',config:{neuralMode:'legacy'}});
  assert.equal(result.request.config.neuralModelId,entry.id);
  assert.equal(result.request.config.neuralModelSha256,entry.sha256);
  assert.equal(result.clearComponentModel,undefined);
});

test('payload: graphics preview resolves one model for the executable, nested plugins and manifest', async t => {
  const {ComponentLibrary} = require('../src/core/component-library');
  const {createRequire} = require('node:module');
  const vm = require('node:vm'), backends = require('../src/core/backend-manager');
  const dir = scratch(t), game = path.join(dir, 'Game'), user = path.join(dir, 'Profile');
  const payload = path.join(dir, 'payload'), source = path.join(dir, 'import/nvngx_dlssnr.dll');
  const nested = path.join(game, 'Engine/Plugins');
  const ngxCore = writePe(path.join(game,'Engine/NGX/_nvngx.dll'),{version:[4,3,0,0]});
  const coreBytes = fs.readFileSync(ngxCore);
  writePe(path.join(game, 'Game.exe'), {text:'D3D12CreateDevice'});
  for (const base of [game,nested,path.join(payload,'streamline')]) writePe(path.join(base,'nvngx_dlss.dll'),{version:'3.8.0.0'});
  fs.copyFileSync(path.join(payloadDir,'renodx-dlss5.addon64'), path.join(payload,'renodx-dlss5.addon64'));
  fs.copyFileSync(path.join(payloadDir,'reshade-vulkan','ReShade64.dll'), path.join(game,'dxgi.dll'));
  writeNr(source);
  const lib = new ComponentLibrary(user, {payloadDir:payload});
  const saved = await lib.importPackage({component:'dlss-nr', files:{'nvngx_dlssnr.dll': source}});
  await lib.select(game, {'dlss-nr':saved.id});
  const info = models.inspectNeuralModelBinary(source);
  const previous = models.applyNeuralModelSelection;
  t.mock.method(models, 'applyNeuralModelSelection', (g,options,log) => previous(g,{...options,gpuName:'RTX 4070 Laptop GPU'},log));
  t.mock.method(require('../src/core/install-guards'),'gpuInfo',async()=>[{name:'RTX 4070 Laptop GPU'}]);
  const deploy = require('../src/core/component-deploy');
  const direct = modelId => deploy.managed(lib,game,lib.profile(game).selected,()=>
    models.applyNeuralModelSelection(game,{mode:'latest_compatible',modelId,payloadDir:payload,userDataDir:user}));
  await assert.rejects(direct('310.9.16-oct2026'), /310\.8\.SF-v2.*custom-/);
  assert.equal(fs.existsSync(path.join(game,'_DLSS5_Backup')),false);

  const main = path.resolve(__dirname,'../main.js'), realRequire = createRequire(main), handlers = new Map();
  const electron = {app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>user},
    ipcMain:{handle:(name,handler)=>handlers.set(name,handler)}};
  const ctx=vm.createContext({require:name=>name==='electron'?electron:realRequire(name),__dirname:path.dirname(main),
    process,Buffer,console,lib,fixturePayload:payload,requireFixture:async()=>{}});
  vm.runInContext(fs.readFileSync(main,'utf8'),ctx,{filename:main});
  vm.runInContext('unifiedComponents=lib;resolvePayloadRoot=()=>fixturePayload;requireRuntime=requireFixture',ctx);
  const run = (config,token) => handlers.get('enhanced-apply')({sender:{send(){}}},game,config,token);
  const conflict = await run({neuralMode:'latest_compatible',neuralModelId:'310.9.16-oct2026'});
  assert.match(conflict.message,/310\.8\.SF-v2.*custom-/);
  assert.equal(fs.existsSync(path.join(game,'_DLSS5_Backup')),false);

  const cfg = {neuralMode:'latest_compatible',neuralModelId:'custom-'+info.sha256.slice(0,8)};
  const plan = await run(cfg);
  assert.ok(plan.preview, JSON.stringify(plan));
  const {preview} = plan;
  const hashes = preview.rows.filter(row=>path.basename(row.rel)==='nvngx_dlssnr.dll');
  assert.equal(hashes.length,2);
  assert.ok(hashes.every(row=>row.after.sha256===info.sha256 && row.after.version===info.version));
  assert.equal(fs.existsSync(path.join(game,'nvngx_dlssnr.dll')),false);
  const installed = await run(cfg,preview.token);
  assert.equal(installed.ok,true,JSON.stringify(installed));
  assert.deepEqual(fs.readFileSync(ngxCore),coreBytes);
  assert.equal(fs.existsSync(path.join(path.dirname(ngxCore),'nvngx_dlssnr.dll')),false);
  for (const base of [game,nested]) assert.equal(models.inspectNeuralModelBinary(path.join(base,'nvngx_dlssnr.dll')).sha256,info.sha256);
  const stored=backends.readManifest(game).neuralRendering;
  assert.deepEqual([stored.modelId,stored.modelVersion,stored.sha256],[info.modelId,info.version,info.sha256]);

  writeNr(source,'310.8.0.0');
  const replacement=await lib.importPackage({component:'dlss-nr',files:{'nvngx_dlssnr.dll':source}});
  const alt=models.inspectNeuralModelBinary(source);
  const srFile=writePe(path.join(dir,'sr','nvngx_dlss.dll'),{version:[3,9,0,0],text:'nvngx_dlss.pdb'});
  const sr=await lib.importPackage({component:'dlss-sr',files:{'nvngx_dlss.dll':srFile}});
  const event={sender:{send(){}}};
  const updateSr=token=>handlers.get('library-apply')(event,game,token,{'dlss-sr':sr.id},'patch');
  const srPlan=await updateSr();
  assert.ok(srPlan.preview,srPlan.message);
  assert.equal((await updateSr(srPlan.preview.token)).ok,true);
  const srRevision=backends.readManifest(game).componentHistory.at(-1);
  assert.ok(srRevision.files.every(row=>path.basename(row.rel)==='nvngx_dlss.dll'));
  const change={neuralMode:'latest_compatible',neuralModelId:alt.modelId,replaceComponentModel:true,expectedComponentModel:saved.id};
  const changePlan=async()=>{const result=await run(change); assert.ok(result.preview,result.message); return result.preview;};
  const first=await changePlan();
  assert.ok(first.notices.some(notice=>notice.includes('神经渲染组件版本')));
  assert.equal(lib.profile(game).selected['dlss-nr'],saved.id);
  await lib.select(game,{'dlss-sr':sr.id,'dlss-nr':replacement.id});
  assert.equal((await run(change,first.token)).ok,false);
  assert.equal(lib.profile(game).selected['dlss-nr'],replacement.id);
  await lib.select(game,{'dlss-sr':sr.id,'dlss-nr':saved.id});
  const third=await lib.importPackage({component:'dlss-nr',files:{
    'nvngx_dlssnr.dll':writeNr(path.join(dir,'third','nvngx_dlssnr.dll'),'310.8.0.0',86)
  }});
  const legacyClient={...change};
  delete legacyClient.expectedComponentModel;
  const legacyPreview=await run(legacyClient);
  await lib.select(game,{'dlss-sr':sr.id,'dlss-nr':third.id});
  assert.equal((await run(legacyClient,legacyPreview.preview.token)).code,'errPreviewExpired');
  assert.equal(lib.profile(game).selected['dlss-nr'],third.id);
  await lib.select(game,{'dlss-sr':sr.id,'dlss-nr':saved.id});
  const lock=enabled=>handlers.get('component-lock')(event,game,enabled);
  assert.equal((await lock(true)).ok,true);
  const locked=await changePlan();
  assert.equal((await run(change,locked.token)).code,'errVersionLocked');
  assert.equal(lib.profile(game).selected['dlss-nr'],saved.id);
  assert.equal((await lock(false)).ok,true);
  const failed=await changePlan(), originalSave=lib.savePresetChoices;
  const fault=t.mock.method(lib,'savePresetChoices',async function(...args) {
    await originalSave.apply(this,args);
    throw Error('cannot commit the model choice');
  });
  try { assert.match((await run(change,failed.token)).message,/cannot commit/); }
  finally { fault.mock.restore(); }
  assert.equal(new ComponentLibrary(user).profile(game).selected['dlss-nr'],saved.id);
  for (const base of [game,nested]) assert.equal(models.inspectNeuralModelBinary(path.join(base,'nvngx_dlssnr.dll')).sha256,info.sha256);
  const retry=await changePlan();
  assert.equal((await run(change,retry.token)).ok,true);
  assert.deepEqual(new ComponentLibrary(user).profile(game).selected,{'dlss-sr':sr.id});
  for (const base of [game,nested]) assert.equal(models.inspectNeuralModelBinary(path.join(base,'nvngx_dlssnr.dll')).sha256,alt.sha256);
  const undoSr=token=>handlers.get('library-rollback')(event,game,srRevision.id,token);
  const undoPlan=await undoSr();
  assert.ok(undoPlan.preview,undoPlan.message);
  assert.equal((await undoSr(undoPlan.preview.token)).ok,true);
  assert.deepEqual(lib.profile(game).selected,{});
  assert.equal(backends.readManifest(game).neuralRendering.sha256,alt.sha256);
  await lib.select(game,{'dlss-nr':saved.id});
  const reset=await run(cfg);
  assert.equal((await run(cfg,reset.preview.token)).ok,true);
  await lib.apply(game,{'dlss-nr':replacement.id});
  const manifest=backends.readManifest(game);
  assert.equal(manifest.neuralRendering.sha256,alt.sha256);
  assert.equal(manifest.neuralRendering.modelId,alt.modelId);
  await lib.rollback(game,manifest.componentHistory.at(-1).id);
  assert.equal(backends.readManifest(game).neuralRendering.sha256,info.sha256);

  // Reapplying also repairs metadata from releases that recorded one model
  // while the component pass installed another, even if the DLL is already correct.
  const manifestFile = path.join(game, '_DLSS5_Backup/manifest.json');
  const stale = backends.readManifest(game);
  Object.assign(stale.neuralRendering, {modelId:alt.modelId,modelVersion:alt.version,sha256:alt.sha256});
  fs.writeFileSync(manifestFile,JSON.stringify(stale));
  const repair = await run(cfg);
  assert.equal((await run(cfg,repair.preview.token)).ok,true);
  assert.equal(backends.readManifest(game).neuralRendering.sha256,info.sha256);
  fs.writeFileSync(manifestFile,JSON.stringify(stale));
  assert.equal((await lib.apply(game,{'dlss-nr':saved.id})).changed,0);
  assert.equal(backends.readManifest(game).neuralRendering.sha256,info.sha256);

  // An NR choice saved in the library must not resurrect the DLL on disable.
  const off={neuralMode:'off',neuralModelId:alt.modelId};
  const disable=await run(off);
  assert.ok(disable.preview.rows.some(row=>path.basename(row.rel)==='nvngx_dlssnr.dll' && row.action==='remove'));
  assert.equal((await run(off,disable.preview.token)).ok,true);
  assert.equal(backends.readManifest(game).neuralRendering.mode,'off');
  assert.equal(fs.existsSync(path.join(game,'nvngx_dlssnr.dll')),false);
  assert.equal(lib.profile(game).selected['dlss-nr'],saved.id);
  const remember={...off,replaceComponentModel:true,expectedComponentModel:saved.id,rememberNeuralModelOnly:true};
  const rememberPlan=await run(remember);
  assert.ok(rememberPlan.preview,rememberPlan.message);
  assert.equal((await run(remember,rememberPlan.preview.token)).ok,true);
  assert.equal(backends.readManifest(game).neuralRendering.rememberedModelId,alt.modelId);
  assert.equal(fs.existsSync(path.join(game,'nvngx_dlssnr.dll')),false);
  assert.deepEqual(lib.profile(game).selected,{});
  await lib.select(game,{'dlss-nr':saved.id});

  // A leftover consumer does not authorize reinstalling or replacing its NR model.
  const modelPath = path.join(game,'nvngx_dlssnr.dll');
  writePe(path.join(game,'renodx-dlss5.addon64'),{});
  writePe(path.join(game,'nvngx_dlssg.dll'),{version:[310,9,16,0]});
  t.mock.method(require('../src/core/mfg-manager'),'applyMfgConfiguration',async()=>({ok:true}));
  for (const modelExists of [false,true]) {
    if (modelExists) fs.copyFileSync(source, modelPath);
    const mfg = {mfgMode:'x3'};
    const mfgPlan = await run(mfg);
    assert.ok(mfgPlan.preview,JSON.stringify(mfgPlan));
    assert.ok(mfgPlan.preview.rows.filter(row => path.basename(row.rel)==='nvngx_dlssnr.dll').every(row => row.action==='keep'));
    assert.equal((await run(mfg,mfgPlan.preview.token)).ok,true);
    assert.equal(fs.existsSync(modelPath),modelExists);
    if(modelExists) assert.equal(models.inspectNeuralModelBinary(modelPath).sha256,alt.sha256);
    assert.equal(backends.readManifest(game).neuralRendering.mode,'off');
  }
  const directResult = await direct(cfg.neuralModelId);
  assert.equal(directResult.sha256,info.sha256);
  assert.equal(models.inspectNeuralModelBinary(modelPath).sha256,info.sha256);
  assert.equal(backends.readManifest(game).neuralRendering.sha256,info.sha256);
});

test('actual 310.9.16 NR files have a distinct hash identity and no invented performance metadata', async t => {
  const dir = scratch(t), file = path.join(dir, 'payload/streamline/nvngx_dlssnr.dll');
  writeNr(file);
  const info = models.inspectNeuralModelBinary(file);
  assert.equal(info.valid, true);
  assert.equal(info.version, '310.9.16.0');
  assert.match(info.modelId, /^custom-[0-9a-f]{12}$/);
  const { GameInspection } = require('../src/core/game-inspection');
  const service = new GameInspection();
  t.after(() => service.close());
  const options = { payloadDir: path.join(dir, 'payload') };
  const first = service.run('models', null, options);
  assert.equal(first, service.run('models', null, options));
  const list = await first;
  assert.deepEqual(list, models.listNeuralModels(options));
  assert.equal(list.find(m => m.id === '310.8.SF-v2').availableOnDisk, false);
  const rank = list.find(m => m.id === '310.9.16');
  assert.equal(rank.downloadId, 'rankftw-nr-310.9.16');
  assert.equal(rank.availableOnDisk, false, 'a different DLL with the same PE version must not satisfy the pinned model');
  assert.notEqual(rank.sha256, list.find(m => m.id === '310.8.SF-v2').sha256);
  const local = list.filter(m => m.availableOnDisk);
  assert.equal(local.length, 1);
  assert.equal(local[0].id, info.modelId);
  assert.equal(local[0].version, info.version);
  assert.equal(local[0].role, 'custom');
  assert.equal(local[0].parameters, undefined);
  assert.equal(local[0].compatStatus, 'untested');
  assert.equal(models.listNeuralModels({ payloadDir: path.join(dir, 'payload'), gpuName: 'RTX 4070 Laptop GPU' })
    .find(m => m.id === info.modelId).compatStatus, 'experimental');
});

test('payload: loose portable DLLs and spoofed bundled cache files require an explicit model import', t => {
  const dir = scratch(t), portable = path.join(dir,'portable'), user = path.join(dir,'user');
  const file = path.join(portable, 'nvngx_dlssnr.dll'), missing = path.join(dir, 'missing');
  writeNr(file);
  const cache = path.join(user,'neural-models','bundled-310.8.SF-v2.dll');
  fs.mkdirSync(path.dirname(cache), {recursive:true});
  fs.copyFileSync(file,cache);
  const previous = process.env.PORTABLE_EXECUTABLE_DIR;
  process.env.PORTABLE_EXECUTABLE_DIR = portable;
  t.after(() => { if (previous === undefined) delete process.env.PORTABLE_EXECUTABLE_DIR; else process.env.PORTABLE_EXECUTABLE_DIR = previous; });
  const list = () => models.listNeuralModels({payloadDir:missing,userDataDir:user});
  assert.equal(list().some(m => m.availableOnDisk), false);
  const imported = models.importNeuralModel(file,user);
  assert.ok(list().some(m => m.availableOnDisk && m.sha256 === imported.sha256));
  fs.copyFileSync(path.join(payloadDir, 'streamline/nvngx_dlssnr.dll'), cache);
  assert.equal(list().find(m => m.id === '310.8.SF-v2').filePath, cache);
  const bundleDir = path.join(dir,'standalone-payload'), standalone = path.join(bundleDir,'streamline/nvngx_dlssnr.dll');
  fs.mkdirSync(path.dirname(standalone),{recursive:true});
  fs.renameSync(cache,standalone);
  const freshProfile = path.join(dir,'fresh-profile');
  const available = models.listNeuralModels({payloadDir:bundleDir,userDataDir:freshProfile});
  assert.equal(available.find(m => m.id === '310.8.SF-v2').filePath,standalone);
  assert.equal(fs.existsSync(freshProfile),false,'reading status must not copy the bundled model to the profile');
});

test('payload: import index cannot override actual version/hash, duplicate files are merged and missing entries are not ready', t => {
  const dir = scratch(t), file = path.join(dir, 'external.dll'), indexDir = path.join(dir, 'neural-models');
  writeNr(file);
  fs.mkdirSync(indexDir);
  fs.writeFileSync(path.join(indexDir, 'index.json'), JSON.stringify([
    { id:'310.9.16-oct2026', modelId:'310.9.16-oct2026', version:'999.0.0.0', sha256:'stale', filePath:file },
    { id:'duplicate', modelId:'duplicate', filePath:file },
    { id:'missing', filePath:path.join(dir, 'missing.dll') },
    { id:'bundled-copy', filePath:path.join(payloadDir, 'streamline/nvngx_dlssnr.dll') }
  ]));
  const list = models.listNeuralModels({ payloadDir, userDataDir:dir });
  const ready = list.filter(m => m.availableOnDisk);
  assert.equal(ready.length, 2);
  assert.equal(new Set(ready.map(m => m.sha256)).size, 2);
  const custom = ready.find(m => m.role === 'custom');
  assert.equal(custom.version, '310.9.16.0');
  assert.match(custom.id, /^custom-/);
  assert.notEqual(custom.sha256, 'stale');
  assert.ok(!list.some(m => ['missing','310.9.16-oct2026','duplicate'].includes(m.id)));
});

test('game manifest cannot relabel a model file or fabricate an installed SR runtime', async t => {
  const dir = scratch(t);
  writePe(path.join(dir, 'Game.exe'), { text:'D3D12CreateDevice' });
  writeNr(path.join(dir, 'nvngx_dlssnr.dll'), '310.8.0.0');
  fs.mkdirSync(path.join(dir, '_DLSS5_Backup'));
  const manifest = path.join(dir, '_DLSS5_Backup/manifest.json');
  fs.writeFileSync(manifest, JSON.stringify({ neuralRendering: {mode:'oct2026_faster', modelId:'310.9.16-oct2026', modelVersion:'310.9.16.0', runtimeStack:'oct2026-310.9.16'} }));
  const before = fs.readFileSync(manifest);
  const status = await models.inspectGameNeuralStatus(dir, { payloadDir });
  assert.match(status.currentModel.id, /^custom-/);
  assert.equal(status.currentModel.version, '310.8.0.0');
  assert.equal(status.runtimeVersion, null);
  assert.equal(status.configuredRuntimeStack, 'oct2026-310.9.16');
  assert.equal(status.mode, 'off');
  assert.equal(status.dependencies.hasConsumer,false);
  assert.deepEqual(fs.readFileSync(manifest), before, 'inspection must not migrate files in the game');
});

test('an unrelated native SR version does not select the baseline runtime stack', async t => {
  const dir = scratch(t);
  writePe(path.join(dir, 'Game.exe'), {text:'D3D12CreateDevice'});
  const sr = path.join(dir,'nvngx_dlss.dll');
  for (const [version,stack] of [['3.8.0.0',null],['310.9.169.0',null],['310.9.1.0','baseline-310.9.1'],['310.9.16.0','oct2026-310.9.16']]) {
    writePe(sr,{version,text:'nvngx_dlss.pdb'});
    const status = await models.inspectGameNeuralStatus(dir,{payloadDir:path.join(dir,'empty')});
    assert.equal(status.runtimeVersion,version);
    assert.equal(status.runtimeStack,stack);
  }
});

test('payload: 32-bit NR diagnostics require both sides of the Feeder bridge and respect each ReShade disable list', async t => {
  const game = scratch(t), host = path.join(game,'host64'), name = 'renodx-dlss5.addon64';
  const feeder = 'dlss5-feed.addon32', bridge = 'dlss5-feed-host64.exe';
  writePe(path.join(game,'Game.exe'),{bitness:32,text:'Direct3DCreate9'});
  writeNr(path.join(host,'nvngx_dlssnr.dll'));
  fs.copyFileSync(path.join(payloadDir,name),path.join(host,name));
  const inspect = () => models.inspectGameNeuralStatus(game,{payloadDir:path.join(game,'empty')});
  assert.equal((await inspect()).dependencies.hasConsumer,false);
  fs.copyFileSync(path.join(payloadDir,'feeder',feeder),path.join(game,feeder));
  assert.equal((await inspect()).mode,'off');
  writePe(path.join(host,bridge),{bitness:64});
  assert.equal((await inspect()).dependencies.hasConsumer,false);
  fs.copyFileSync(path.join(payloadDir,'feeder',bridge),path.join(host,bridge));
  assert.notEqual((await inspect()).mode,'off');
  for (const [dir,addon] of [[game,feeder],[host,name]]) {
    const ini = path.join(dir,'ReShade.ini');
    fs.writeFileSync(ini,'[ADDON]\nDisabledAddons='+addon+'\n');
    const status = await inspect();
    assert.equal(status.dependencies.hasConsumer,true);
    assert.equal(status.mode,'off');
    fs.unlinkSync(ini);
  }
});

test('explicit unavailable model fails without silently installing another model', async t => {
  const dir = scratch(t);
  writePe(path.join(dir, 'Game.exe'), { text:'D3D12CreateDevice' });
  await assert.rejects(models.applyNeuralModelSelection(dir, { modelId:'310.8.0-RTX40', payloadDir }), { code:'errModelNotOnDisk' });
  assert.equal(fs.existsSync(path.join(dir, 'nvngx_dlssnr.dll')), false);
});

test('Blackwell-only models can be stored on Ada but applying fails before and after import', async t => {
  const dir = scratch(t), game = path.join(dir, 'game'), user = path.join(dir, 'user');
  writePe(path.join(game, 'Game.exe'), {text:'D3D12CreateDevice'});
  const applyModel = modelId => models.applyNeuralModelSelection(game, {
    modelId, gpuName:'RTX 4070 Laptop GPU', hardwareProfile:'rtx50_desktop', payloadDir:dir, userDataDir:user
  });
  for (const id of ['310.8.Lecram', '310.8.0-stock']) {
    await assert.rejects(applyModel(id), {code:'errModelGpuIncompatible'});
  }
  const file = writeNr(path.join(dir, 'input/nvngx_dlssnr.dll'), '310.8.0.0', 120);
  const imported = models.importNeuralModel(file, user);
  assert.ok(fs.existsSync(imported.filePath));
  await assert.rejects(applyModel(imported.id), {code:'errModelGpuIncompatible'});
  assert.equal(fs.existsSync(path.join(game, 'nvngx_dlssnr.dll')), false);
});

test('legacy alias does not receive a fictional VRAM discount and GPU labels cannot fake validation', () => {
  for (const hardwareProfile of ['rtx40_laptop','rtx40_desktop','rtx50_desktop']) {
    const opts = { hardwareProfile, neuralMode:'latest_compatible', mfgMode:'x3' };
    assert.deepEqual(estimateVramBudget({...opts, neuralModelId:'310.8.SF-v2'}), estimateVramBudget({...opts, neuralModelId:'310.9.16-oct2026'}));
  }
  const spoof = models.evaluateModelGpuCompatibility({ id:'310.8.SF-v2', architectures:['89'] }, 'RTX 4070 Laptop GPU');
  assert.equal(spoof.status, 'experimental');
  const unknown = models.evaluateModelGpuCompatibility({ architectures:['89','120'] }, 'Unknown GPU');
  assert.equal(unknown.status, 'untested');
  assert.equal(unknown.gpu.sm, null);
  const blackwellOnly = { architectures:['120'] };
  const ada = models.evaluateModelGpuCompatibility(blackwellOnly, 'RTX 4070 Laptop GPU', 'rtx50_desktop');
  assert.equal(ada.gpu.sm, '89');
  assert.equal(ada.compatible, false);
  const mfg = require('../src/core/mfg-manager').evaluateMfgGpuSupport('RTX 4070 Laptop GPU', '', 'rtx50_desktop');
  assert.equal(mfg.nativeX3X4, false);
  assert.equal(mfg.modeBadges.x3.status, 'experimental');
  const missing = require('../src/core/mfg-manager').evaluateMfgGpuSupport();
  assert.equal(missing.gpuName, '');
  assert.equal(missing.driverVersion, '');
  assert.equal(missing.modeBadges.x3.status, 'untested');
  assert.equal(models.evaluateModelGpuCompatibility(blackwellOnly, '', 'rtx50_desktop').status, 'untested');
});

test('the selected rendering profile changes the estimate, never physical memory capacity', () => {
  for (const hardwareProfile of ['rtx40_laptop','rtx40_desktop','rtx50_desktop']) {
    const config = {hardwareProfile, neuralMode:'latest_compatible', mfgMode:'x4'};
    const budget = estimateVramBudget({...config, vramTotalMB:8192});
    assert.equal(budget.vramTotalMB, 8192);
    assert.equal(budget.headroomMB, 8192 - budget.estimatedTotalMB);
    assert.equal(estimateVramBudget(config).usagePercent, null);
    assert.equal(estimateVramBudget(config).level, 'unknown');
  }
});

test('automatic presets distinguish detected hardware, borrowed parameters and saved choices', () => {
  const { selectHardwareProfile } = require('../src/core/hardware-profile');
  const gpu = {name:'NVIDIA GeForce RTX 4060', vramTotalMB:8188};
  assert.deepEqual(selectHardwareProfile({gpu}), {id:'rtx40_laptop',source:'low-vram'});
  assert.deepEqual(selectHardwareProfile({gpu:{...gpu, vramTotalMB:12288}}), {id:'rtx40_desktop',source:'detected'});
  assert.equal(selectHardwareProfile({gpu:{name:'RTX 5070 Laptop GPU'}}).source, 'blackwell-mobile');
  assert.equal(selectHardwareProfile({gpu:{...gpu, detected:false}}).source, 'fallback');
  assert.equal(selectHardwareProfile({gpu:{name:'Unknown'}}).source, 'fallback');
  assert.equal(selectHardwareProfile({gpu:null, defaultProfile:['rtx50_desktop']}).source, 'fallback');
  const saved = {gpu, manifestProfile:'rtx40_desktop', defaultProfile:'rtx50_desktop'};
  assert.deepEqual(selectHardwareProfile(saved), {id:'rtx40_desktop',source:'manifest'});
  assert.deepEqual(selectHardwareProfile({...saved, requestedProfile:'rtx40_laptop'}), {id:'rtx40_laptop',source:'selected'});
  assert.deepEqual(selectHardwareProfile({gpu, defaultProfile:'rtx40_desktop'}), {id:'rtx40_desktop',source:'default'});
  assert.equal(estimateVramBudget({hardwareProfile:'rtx50_desktop', resolution:'3840x2160'}).resolution, '1920x1080');
});

test('resource presets decouple VRAM working-resolution budget from physical GPU architecture', () => {
  const { resolveResourcePreset, defaultRuntimeStackForGpu } = require('../src/core/hardware-profile');
  const rtx5060Laptop = { name: 'NVIDIA GeForce RTX 5060 Laptop GPU', vramTotalMB: 8188 };
  const rtx4080Laptop = { name: 'NVIDIA GeForce RTX 4080 Laptop GPU', vramTotalMB: 12288 };
  const rtx4060Desktop = { name: 'NVIDIA GeForce RTX 4060', vramTotalMB: 8188 };
  const rtx3080Ti = { name: 'NVIDIA GeForce RTX 3080 Ti', vramTotalMB: 12288 };

  assert.equal(defaultRuntimeStackForGpu(rtx5060Laptop), 'oct2026-310.9.16');
  assert.equal(defaultRuntimeStackForGpu(rtx4080Laptop), 'baseline-310.9.1');
  assert.equal(defaultRuntimeStackForGpu(rtx3080Ti), 'baseline-310.9.1');

  const auto50Laptop = resolveResourcePreset({ gpu: rtx5060Laptop });
  assert.equal(auto50Laptop.preset, 'auto');
  assert.equal(auto50Laptop.tier, 'saving');
  assert.equal(auto50Laptop.scale, 0.75);
  assert.equal(auto50Laptop.maxWorksets, 4);

  const auto4080Laptop = resolveResourcePreset({ gpu: rtx4080Laptop });
  assert.equal(auto4080Laptop.preset, 'auto');
  assert.equal(auto4080Laptop.tier, 'full');
  assert.equal(auto4080Laptop.scale, 1);
  assert.equal(auto4080Laptop.maxWorksets, 8);

  const auto4060Desktop = resolveResourcePreset({ gpu: rtx4060Desktop });
  assert.equal(auto4060Desktop.tier, 'saving');

  const auto3080Ti = resolveResourcePreset({ gpu: rtx3080Ti });
  assert.equal(auto3080Ti.tier, 'full');

  const forcedFull = resolveResourcePreset({ requestedPreset: 'full', gpu: rtx4060Desktop });
  assert.equal(forcedFull.preset, 'full');
  assert.equal(forcedFull.tier, 'full');
  assert.equal(forcedFull.scale, 1);

  const legacyOverride = resolveResourcePreset({ manifestProfile: 'rtx40_desktop', gpu: rtx4060Desktop });
  assert.equal(legacyOverride.preset, 'full');
  assert.equal(legacyOverride.tier, 'full');
});
