'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const {writePe} = require('./fixtures/pe');
const payload = require('./fixtures/payload');
const backends = require('../src/core/backend-manager'), encore = require('../src/core/encore');
const config = require('../src/core/encore-config');
const {ComponentReview} = require('../src/core/component-review');
const {scanGame} = require('../src/core/scan');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function fixture(t, renderer='D3D12CreateDevice') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nf-encore-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const gameDir=path.join(root,'Game'),exePath=path.join(gameDir,'Game-Win64-Shipping.exe');
  writePe(exePath,{bitness:64,text:renderer,size:131072});
  const options={gameDir,exePath,route:'encore',api:'dxgi',apiLabel:'DirectX 12',bitness:64,
    payloadDir:payload.root,gpuName:'NVIDIA GeForce RTX 4070 Laptop GPU',encoreSettings:{...config.DEFAULTS,mfgMode:'x3'}};
  return {root,gameDir,exePath,options,reviews:new ComponentReview(path.join(root,'profile'))};
}
test('Encore revalidates resolved DLSS-G prerequisites and refuses a denied directory before installation',async t=>{
  const f=fixture(t);
  let build=19041;
  const checks=require('../src/core/game-preflight').createGamePreflight({platform:'win32',
    probe:async()=>({build,hags:{preference:'disabled',effective:'unknown'}})}).review;
  const review=new ComponentReview(path.join(f.root,'profile'),undefined,undefined,{checks});
  const work=async()=>({ok:true,manifest:await backends.install(f.options)});
  const request={kind:'enhanced',config:{route:'encore',encore:f.options.encoreSettings}};
  const run=token=>review.run(f.gameDir,request,work,token);
  const {preview}=await run();
  assert.ok(preview.checks.some(c=>c.id==='dlssg-hags-preference-disabled' && c.level==='warn'));
  assert.ok(!preview.checks.some(c=>c.level==='block'));
  build=19040;
  const result=await run(preview.token);
  assert.equal(result.outcome,'notStarted');
  assert.ok(result.checks.some(c=>c.id==='dlssg-windows-build' && c.level==='block'));
  assert.deepEqual(fs.readdirSync(f.gameDir),[path.basename(f.exePath)]);
  build=19041;
  await require('./fixtures/denied-target').assertDeniedTarget(t,f.gameDir,f.gameDir,run);
});

test('Cyberpunk reserves virtual mod proxy names before Encore previews or writes them',async t=>{
  const f=fixture(t);
  const exe=path.join(f.gameDir,'Cyberpunk2077.exe');
  fs.renameSync(f.exePath, exe);
  const options={...f.options,exePath:exe};
  const work=async()=>({ok:true,manifest:await backends.install(options)});
  const request={kind:'enhanced'};
  const {preview}=await f.reviews.run(f.gameDir,request,work);
  assert.ok(preview.notices.some(note=>note.includes('Cyber Engine Tweaks')));
  assert.ok(preview.rows.some(row=>row.rel==='dinput8.dll' && row.action==='add'));
  assert.ok((await f.reviews.run(f.gameDir,request,work,preview.token)).ok);
  assert.ok(!fs.existsSync(path.join(f.gameDir,'version.dll')));
  assert.equal(backends.readManifest(f.gameDir).encore.proxy,'dinput8.dll');
  const fixed=async()=>{await require('../src/core/preview-fs').fs.promises.writeFile(path.join(f.gameDir,'winmm.dll'),'test');return {ok:true};};
  const blocked=await f.reviews.run(f.gameDir,request,fixed);
  assert.ok(blocked.preview.conflicts.some(note=>note.includes('RED4ext')));
  await assert.rejects(f.reviews.run(f.gameDir,request,fixed,blocked.preview.token),/RED4ext/);
});
test('Encore presets deploy only their selected runtimes, retain identical originals and remove only owned files',async t=>{
  const f=fixture(t), settings={...config.DEFAULTS,runtimeFiles:['sr']};
  const source=encore.sourceFile(payload.root,'sr-modern','nvngx_dlss.dll');
  const sr=path.join(f.gameDir,'nvngx_dlss.dll'),fg=path.join(f.gameDir,'nvngx_dlssg.dll');
  fs.copyFileSync(source.source,sr);
  async function applySelection(runtimeFiles) {
    const encoreSettings={...settings,runtimeFiles}, request={kind:'enhanced',config:{route:'encore',encore:encoreSettings}};
    const work=async()=>({ok:true,manifest:await backends.install({...f.options,encoreSettings})});
    const {preview}=await f.reviews.run(f.gameDir,request,work);
    await f.reviews.run(f.gameDir,request,work,preview.token);
    return preview.rows;
  }
  const first=await applySelection(['sr']);
  assert.equal(first.find(row=>row.rel==='nvngx_dlss.dll').purpose,'reuse');
  assert.equal(first.find(row=>row.rel==='version.dll').purpose,'required');
  assert.equal(backends.readManifest(f.gameDir).added.includes('nvngx_dlss.dll'),false);
  assert.equal(fs.existsSync(fg),false);
  const second=await applySelection(['fg','sr']);
  assert.equal(second.find(row=>row.rel==='nvngx_dlssg.dll').purpose,'optional');
  const patchOnly=await applySelection([]);
  assert.equal(patchOnly.find(row=>row.rel==='nvngx_dlssg.dll').action,'remove');
  assert.equal(fs.existsSync(fg),false);
  assert.deepEqual(encore.inspect(f.gameDir,await scanGame(f.gameDir),backends.readManifest(f.gameDir)).settings.runtimeFiles,[]);
  await backends.restore(f.gameDir);
  assert.equal(hash(fs.readFileSync(sr)),source.sha256);
});

test('Encore preinstalls the pinned NR model with rendering off and clears only a reviewed replacement', async t=>{
  const f=fixture(t), user=path.join(f.root,'profile');
  const {ComponentLibrary}=require('../src/core/component-library');
  const lib=new ComponentLibrary(user), models=require('../src/core/neural-models');
  const guards=require('../src/core/install-guards');
  t.mock.method(guards,'queryNvidiaSmi',async()=> 'NVIDIA GeForce RTX 4070, 600.10, 8192, 0, 8192, 100, 120');
  await require('../src/core/combined-manager').detectHardwareEnvironment(true);
  const model=async version=>{
    const file=require('./fixtures/pe').writeNr(path.join(f.root,version,'nvngx_dlssnr.dll'),version);
    const pkg=await lib.importPackage({component:'dlss-nr',files:{'nvngx_dlssnr.dll':file}});
    return {pkg,info:models.inspectNeuralModelBinary(file)};
  };
  const first=await model('310.8.0.0'), second=await model('310.9.16.0');
  await lib.select(f.gameDir,{'dlss-nr':first.pkg.id});
  const main=path.resolve(__dirname,'../main.js'), realRequire=require('node:module').createRequire(main);
  const handlers=new Map(), vm=require('node:vm');
  const electron={app:{setAppUserModelId(){},whenReady:()=>({then(){}}),on(){},getPath:()=>user},
    ipcMain:{handle:(name,handler)=>handlers.set(name,handler)}};
  const ctx=vm.createContext({require:name=>name==='electron'?electron:realRequire(name),__dirname:path.dirname(main),
    process,Buffer,console,lib,review:f.reviews,fixturePayload:payload.root});
  vm.runInContext(fs.readFileSync(main,'utf8'),ctx,{filename:main});
  vm.runInContext('unifiedComponents=lib;componentReview=review;resolvePayloadRoot=()=>fixturePayload;requireRuntime=async()=>{}',ctx);
  const apply=(config,token)=>handlers.get('enhanced-apply')({sender:{send(){}}},f.gameDir,config,token);
  const preinstall={route:'encore',exePath:f.exePath,neuralMode:'off',mfgMode:'off',encore:{runtimeFiles:['nr']}};
  async function confirmed(config,hash) {
    const plan=await apply(config);
    assert.ok(plan.preview,plan.message);
    assert.equal(plan.preview.rows.find(row=>row.rel==='nvngx_dlssnr.dll').after.sha256,hash);
    assert.equal((await apply(config,plan.preview.token)).ok,true);
    assert.equal(models.inspectNeuralModelBinary(path.join(f.gameDir,'nvngx_dlssnr.dll')).sha256,hash);
  }
  await confirmed(preinstall,first.info.sha256);
  assert.equal(lib.profile(f.gameDir).selected['dlss-nr'],first.pkg.id);
  // A partial reapply inherits the runtime selection of the installed route.
  const replace={neuralModelId:second.info.modelId,replaceComponentModel:true,expectedComponentModel:first.pkg.id};
  await confirmed(replace,second.info.sha256);
  assert.deepEqual(lib.profile(f.gameDir).selected,{});
  assert.equal(backends.readManifest(f.gameDir).neuralRendering.mode,'off');
  fs.renameSync(lib.directory(second.pkg),path.join(f.root,'detached-model-cache'));
  await confirmed({...preinstall,neuralModelId:second.info.modelId},second.info.sha256);
  assert.equal(backends.readManifest(f.gameDir).encore.files['nvngx_dlssnr.dll'],second.info.sha256);
});

test('offline Encore reuses the verified game SR and checks it again at confirmation',async t=>{
  const f=fixture(t), payloadDir=path.join(f.root,'engine-only');
  fs.cpSync(path.join(payload.root,'enhanced/encore'),path.join(payloadDir,'enhanced/encore'),{recursive:true});
  const sr=path.join(f.gameDir,'nvngx_dlss.dll');
  fs.copyFileSync(encore.sourceFile(payload.root,'sr-modern','nvngx_dlss.dll').source,sr);
  const encoreSettings={...config.DEFAULTS,runtimeFiles:['sr']};
  const req={kind:'install',route:'encore',config:{encore:encoreSettings}};
  const work=async()=>({ok:true,manifest:await backends.install({...f.options,payloadDir,encoreSettings})});
  const packs=()=>require('../src/core/runtime-payload').requiredPacks({...req,reuseSr:!!encore.existingSr(f.gameDir,f.exePath)});
  assert.deepEqual(packs(),['encore']);
  const {preview}=await f.reviews.run(f.gameDir,req,work);
  assert.equal(preview.rows.find(row=>row.rel==='nvngx_dlss.dll').purpose,'reuse');
  fs.writeFileSync(sr,'changed after preview');
  assert.ok(packs().includes('sr-modern'));
  await assert.rejects(f.reviews.run(f.gameDir,req,work,preview.token));
  assert.equal(fs.readFileSync(sr,'utf8'),'changed after preview');
  assert.equal(fs.existsSync(path.join(f.gameDir,'version.dll')),false);
  fs.copyFileSync(encore.sourceFile(payload.root,'sr-modern','nvngx_dlss.dll').source,sr);
  const retry=await f.reviews.run(f.gameDir,req,work);
  await f.reviews.run(f.gameDir,req,work,retry.preview.token);
  await backends.restore(f.gameDir);
  assert.ok(encore.existingSr(f.gameDir,f.exePath));
});

test('the verified 2.5 spatial-only installation works without DLSS, NR or FG runtime files',async t=>{
  const f=fixture(t),payloadDir=path.join(f.root,'spatial-only-payload');
  fs.cpSync(path.join(payload.root,'enhanced/encore'),path.join(payloadDir,'enhanced/encore'),{recursive:true});
  const settings={...config.DEFAULTS,upscaling:'mwsr',spatialSharpness:48,spatialAa:'fxaa'};
  const work=async()=>({ok:true,manifest:await backends.install({...f.options,payloadDir,encoreSettings:settings})});
  const request={kind:'install',route:'encore'};
  const preview=await f.reviews.run(f.gameDir,request,work);
  assert.equal(fs.existsSync(path.join(f.gameDir,'version.dll')),false);
  assert.equal((await f.reviews.run(f.gameDir,request,work,preview.preview.token)).ok,true);
  const scan=await scanGame(f.gameDir),actual=encore.inspect(f.gameDir,scan,backends.readManifest(f.gameDir));
  assert.equal(actual.engine.version,'2.5.1');assert.equal(actual.engine.verified,true);
  assert.equal(actual.settings.upscaling,'mwsr');assert.equal(actual.settings.spatialSharpness,48);assert.equal(actual.settings.spatialAa,'fxaa');
  assert.equal(hash(fs.readFileSync(path.join(f.gameDir,'RTX-Encore-NOTICES.md'))),'57ce4dda7399aa824025afa6eee08a13dd77151ef11680728764a38a207758c1');
  for(const unwanted of ['nvngx_dlssg.dll','sl.interposer.dll','nvngx_dlssnr.dll','nvngx_dlss.dll'])
    assert.equal(fs.existsSync(path.join(f.gameDir,unwanted)),false);
  await backends.restore(f.gameDir);
  for(const name of ['version.dll','RTX-Encore-NOTICES.md',encore.CONFIG]) assert.equal(fs.existsSync(path.join(f.gameDir,name)),false);
  assert.ok(fs.existsSync(f.exePath));
});

test('Encore refuses detected anti-cheat before preparing any component even after general risk consent',async t=>{
  const f=fixture(t);
  fs.mkdirSync(path.join(f.gameDir,'EasyAntiCheat'));
  const scan=await scanGame(f.gameDir,f.exePath);
  assert.match(encore.inspect(f.gameDir,scan).reason,/反作弊/);
  await assert.rejects(backends.install({...f.options,payloadDir:path.join(f.root,'no-components'),antiCheatAcknowledged:true}),/Encore 不支持带反作弊/);
  assert.equal(fs.existsSync(path.join(f.gameDir,'version.dll')),false);
});

test('real pinned Encore preview is read-only; install, menu tuning, model update and restore stay transactional', async t => {
  const f=fixture(t), bytes=fs.readFileSync(f.exePath);
  const original=path.join(f.gameDir,'Engine','nvngx_dlss.dll');writePe(original,{version:[3,7,0,0]});const originalBytes=fs.readFileSync(original);
  const work=async()=>({ok:true,manifest:await backends.install(f.options)}),request={kind:'install',route:'encore'};
  const preview=await f.reviews.run(f.gameDir,request,work);
  assert.ok(preview.preview.rows.some(r=>r.rel==='version.dll'&&r.action==='add'));
  assert.ok(preview.preview.rows.some(r=>r.rel===encore.CONFIG&&r.category==='配置'));
  assert.equal(fs.existsSync(path.join(f.gameDir,'version.dll')),false);assert.equal(fs.existsSync(path.join(f.gameDir,'_DLSS5_Backup')),false);
  assert.equal((await f.reviews.run(f.gameDir,request,work,preview.preview.token)).ok,true);
  const scan=await scanGame(f.gameDir);assert.equal(scan.chosen.hasNativeFg,false,'own added DLL is not native FG');
  assert.equal(scan.chosen.hasNativeDlss,true);assert.equal(encore.inspect(f.gameDir,scan,backends.readManifest(f.gameDir)).installed,true);
  assert.deepEqual(fs.readFileSync(original),originalBytes);assert.deepEqual(fs.readFileSync(f.exePath),bytes);
  const json=path.join(f.gameDir,encore.CONFIG),tuned=fs.readFileSync(json,'utf8').replace('"configVersion": 4','"menu": {"language":"en"}, "configVersion": 4');
  fs.writeFileSync(json,tuned);
  await backends.install({...f.options,encoreSettings:{...f.options.encoreSettings,mfgMode:'x4'}});
  assert.equal(config.document(fs.readFileSync(json,'utf8')).menu.language,'en');
  const modelFile=encore.sourceFile(payload.root,'nr-3108','nvngx_dlssnr.dll');
  await backends.install({...f.options,encoreSettings:{...f.options.encoreSettings,neuralMode:'latest_compatible'},
    model:{filePath:modelFile.source,sha256:modelFile.sha256,version:'310.8.0.0',id:'310.8.SF-v2'}});
  assert.equal(hash(fs.readFileSync(path.join(f.gameDir,'nvngx_dlssnr.dll'))),modelFile.sha256);
  const manifest=backends.readManifest(f.gameDir);assert.equal(manifest.neuralRendering.modelId,'310.8.SF-v2');
  assert.throws(()=>encore.checkPreview(f.gameDir,[{scope:'game',rel:'sl.common.dll',action:'replace',after:{sha256:'bad'}}],'component-update'),/统一管理/);
  const restore=()=>backends.restore(f.gameDir).then(ok=>({ok}));
  const plan=await f.reviews.run(f.gameDir,{kind:'restore'},restore);
  assert.equal((await f.reviews.run(f.gameDir,{kind:'restore'},restore,plan.preview.token)).ok,true);
  for(const rel of Object.keys(manifest.encore.files))assert.equal(fs.existsSync(path.join(f.gameDir,rel)),false,rel);
  assert.deepEqual(fs.readFileSync(original),originalBytes);assert.deepEqual(fs.readFileSync(f.exePath),bytes);
  // Restore preserves the backend's private menu settings for a later install.
  await backends.install(f.options);
  assert.equal(config.document(fs.readFileSync(json,'utf8')).menu.language,'en');
});
test('Encore refuses foreign FG, modified owned files, unknown configs and source hash drift',async t=>{
  const f=fixture(t),dll=path.join(f.gameDir,'nvngx_dlssg.dll');writePe(dll,{version:[310,9,16,0]});const bytes=fs.readFileSync(dll);
  await assert.rejects(backends.install(f.options),/原生帧生成/);assert.deepEqual(fs.readFileSync(dll),bytes);fs.unlinkSync(dll);
  const json=path.join(f.gameDir,encore.CONFIG);fs.writeFileSync(json,'{}');
  await assert.rejects(backends.install(f.options),/来源未知/);assert.equal(fs.readFileSync(json,'utf8'),'{}');fs.unlinkSync(json);
  await backends.install(f.options);const proxy=path.join(f.gameDir,'version.dll');fs.appendFileSync(proxy,'edited');
  await assert.rejects(backends.install(f.options),/已被.*修改/);assert.ok(fs.readFileSync(proxy).includes(Buffer.from('edited')));
  const broken=path.join(f.root,'broken');fs.mkdirSync(path.join(broken,'enhanced','encore'),{recursive:true});
  fs.writeFileSync(path.join(broken,'enhanced','encore','rtx-encore.dll'),'wrong');
  assert.throws(()=>encore.sourceFile(broken,'encore','rtx-encore.dll'),/指纹不匹配/);
});
test('Encore chooses a free loader and rolls back all writes on a deployment failure',async t=>{
  const f=fixture(t),foreign=path.join(f.gameDir,'version.dll');writePe(foreign,{text:'Some other tool'});const bytes=fs.readFileSync(foreign);
  const apply=require('../src/core/apply'),copy=apply.copyTracked;let copied=0;
  const mock=t.mock.method(apply,'copyTracked',async(...args)=>{if(++copied===4)throw Error('injected disk failure');return copy(...args);});
  await assert.rejects(backends.install(f.options),/injected disk failure/);mock.mock.restore();
  assert.deepEqual(fs.readFileSync(foreign),bytes);assert.equal(fs.existsSync(path.join(f.gameDir,'dinput8.dll')),false);
  assert.equal(backends.readManifest(f.gameDir),null);
  await backends.install(f.options);assert.equal(backends.readManifest(f.gameDir).encore.proxy,'dinput8.dll');
  await backends.restore(f.gameDir);assert.deepEqual(fs.readFileSync(foreign),bytes);
});
test('Encore route rejects Wuthering Waves and unsupported GPUs before writing',async t=>{
  const f=fixture(t),dir=path.join(f.root,'Wuthering Waves Game');
  const exe=writePe(path.join(dir,'Client','Binaries','Win64','Client-Win64-Shipping.exe'),{bitness:64,text:'D3D12CreateDevice',size:131072});
  fs.writeFileSync(path.join(dir,'Wuthering Waves.exe'),'launcher');
  const scan=await scanGame(dir);assert.throws(()=>encore.assertTarget(dir,scan,scan.chosen,'RTX 4070'),/鸣潮/);
  for (const gpuName of ['AMD Radeon RX 7800 XT','Unknown',undefined])
    await assert.rejects(backends.install({...f.options,gpuName}),/NVIDIA RTX/);
  assert.equal(backends.readManifest(f.gameDir),null);
  assert.equal(fs.existsSync(path.join(dir,'_DLSS5_Backup')),false);assert.ok(fs.existsSync(exe));
});
test('DX11 and Vulkan added FG use the adjacent proxy without a ReShade global layer',async t=>{
  for (const [api,apiLabel,renderer] of [['dxgi','DirectX 11','D3D11CreateDevice'],['vulkan','Vulkan','vkCreateInstance']]) {
    const f=fixture(t,renderer);await backends.install({...f.options,api,apiLabel});
    const m=backends.readManifest(f.gameDir);assert.equal(m.route,'encore');assert.equal(m.vulkanLayer,undefined);
    assert.equal(fs.existsSync(path.join(f.gameDir,'ReShade.ini')),false);await backends.restore(f.gameDir);
  }
});
test('switching to and from Encore preserves the original route profile and independent JSONC settings',async t=>{
  const f=fixture(t),apply=require('../src/core/apply');
  // Exercise the real backend/profile transaction; the other rendering engine
  // is represented by tracked settings rather than running an installer.
  const ini=path.join(f.gameDir,'ReShade.ini'),original='[CUSTOM]\nIntensity=0.25\n';fs.writeFileSync(ini,original);
  t.mock.method(apply,'applySwap',async options=>{
    const manifest=apply.beginManifest(options.gameDir,options.exePath,options.api);manifest.route=options.route;
    await apply.writeTracked(manifest,options.gameDir,ini,fs.readFileSync(ini,'utf8'),{kind:'config'});
    await apply.saveActiveManifest(options.gameDir,manifest);return manifest;
  });
  const native={...f.options,route:'native'};
  await backends.install(native);const tuned='[CUSTOM]\nIntensity=0.73\n';fs.writeFileSync(ini,tuned);
  await backends.install(f.options);assert.equal(fs.readFileSync(ini,'utf8'),original);
  assert.equal(backends.loadProfile(native)['ReShade.ini'],tuned);
  const json=path.join(f.gameDir,encore.CONFIG);
  fs.writeFileSync(json,fs.readFileSync(json,'utf8').replace('"configVersion": 4','"menu": {"language":"fr"}, "configVersion": 4'));
  await backends.install(native);assert.equal(fs.readFileSync(ini,'utf8'),tuned);assert.equal(fs.existsSync(json),false);
  await backends.install(f.options);assert.equal(config.document(fs.readFileSync(json,'utf8')).menu.language,'fr');
  await backends.restore(f.gameDir);assert.equal(fs.readFileSync(ini,'utf8'),original);
});
test('Encore inspection belongs to its deployed executable rather than another candidate in the same game',async t=>{
  const f=fixture(t);await backends.install(f.options);
  const other=writePe(path.join(f.gameDir,'Other','OtherGame.exe'),{bitness:64,text:'D3D11CreateDevice',size:131072});
  const manifest=backends.readManifest(f.gameDir),scan=await scanGame(f.gameDir,other);
  const status=encore.inspect(f.gameDir,scan,manifest);
  assert.equal(status.exePath,other);assert.equal(status.installed,false);assert.equal(status.error,undefined);
  assert.equal(status.settings.mfgMode,'off');
  const own=encore.inspect(f.gameDir,await scanGame(f.gameDir,f.exePath),manifest);
  assert.equal(own.exePath,f.exePath);assert.equal(own.installed,true);assert.equal(own.settings.mfgMode,'x3');
});
test('restore and backend switching preserve externally changed Encore files, including archived deployments',async t=>{
  const f=fixture(t);await backends.install(f.options);
  const proxy=path.join(f.gameDir,'version.dll'),original=fs.readFileSync(proxy),changed=Buffer.concat([original,Buffer.from('external update')]);
  fs.writeFileSync(proxy,changed);
  const manifestPath=path.join(f.gameDir,'_DLSS5_Backup','manifest.json'),manifestBytes=fs.readFileSync(manifestPath);
  const json=fs.readFileSync(path.join(f.gameDir,encore.CONFIG));
  await assert.rejects(backends.restore(f.gameDir),/停止还原.*version.dll/);
  await assert.rejects(backends.install({...f.options,route:'native'}),/停止还原.*version.dll/);
  assert.deepEqual(fs.readFileSync(proxy),changed);assert.deepEqual(fs.readFileSync(manifestPath),manifestBytes);
  assert.deepEqual(fs.readFileSync(path.join(f.gameDir,encore.CONFIG)),json);
  fs.renameSync(manifestPath,manifestPath+'.done-123');
  await assert.rejects(backends.restore(f.gameDir),/停止还原.*version.dll/);
  assert.deepEqual(fs.readFileSync(proxy),changed);
  // Missing files are already absent and must not block recovery of the rest.
  fs.unlinkSync(proxy);await backends.restore(f.gameDir);
  assert.equal(fs.existsSync(path.join(f.gameDir,encore.CONFIG)),false);
  assert.equal(fs.existsSync(path.join(f.gameDir,'sl.common.dll')),false);
});
test('Encore refuses a second copy under another proxy name or an ASI loader directory',async t=>{
  for(const rel of ['dsound.dll',path.join('plugins','renderer.asi'),path.join('scripts','renderer.asi')]) {
    const f=fixture(t),foreign=path.join(f.gameDir,rel),source=encore.sourceFile(payload.root,'encore','rtx-encore.dll');
    fs.mkdirSync(path.dirname(foreign),{recursive:true});fs.copyFileSync(source.source,foreign);
    await assert.rejects(backends.install(f.options),/其他工具的渲染或补帧加载器/);
    assert.equal(hash(fs.readFileSync(foreign)),source.sha256);
    assert.equal(fs.existsSync(path.join(f.gameDir,'version.dll')),false);
    assert.equal(backends.readManifest(f.gameDir),null);
  }
});
test('Encore preserves the installed version until explicitly selected, previews upgrades, and keeps menu JSONC',async t=>{
  const f=fixture(t),engines=require('../src/core/engine-packages'),identify=engines.identify;
  const native=path.join(f.gameDir,'Engine','nvngx_dlss.dll');writePe(native,{version:[3,7,0,0]});
  // Registry verification has separate tests with original release bytes. These
  // two tiny engines isolate selection, ownership and transaction semantics.
  const entries=['2.3.0','2.4.1'].map((version,index)=>{
    const filePath=writePe(path.join(f.root,`engine-${version}.dll`),{text:`RTX Encore ${version}`,size:131072});
    return {filePath,sha256:hash(fs.readFileSync(filePath)),size:fs.statSync(filePath).size,version,
      packageId:hash(version),verified:true,compatible:true,recommended:index===1,capabilities:config.capabilities(version)};
  });
  let resolutions=0;
  t.mock.method(engines,'identify',(component,sha)=>component==='encore' && entries.find(e=>e.sha256===sha) || identify(component,sha));
  t.mock.method(engines,'resolve',async({packageId})=>{resolutions++;const selected=packageId?entries.find(e=>e.packageId===packageId):entries[1];assert.ok(selected);return {...selected};});
  await backends.install({...f.options,encorePackageId:entries[0].packageId});
  const proxy=path.join(f.gameDir,'version.dll'),json=path.join(f.gameDir,encore.CONFIG);
  // Make identical filesystem metadata across the two equal-size engines deterministic.
  const statFile = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (file,...args) => {
    const stat = statFile(file,...args);
    if (file === proxy) Object.assign(stat,{mtimeMs:1,ctimeMs:1,ino:1});
    return stat;
  });
  fs.writeFileSync(json,fs.readFileSync(json,'utf8').replace('"configVersion": 4','// keep original menu\n  "configVersion": 4, "menu":{"language":"ja"}, "custom":{"private":9}'));
  await backends.install({...f.options,encoreSettings:{...config.read(fs.readFileSync(json,'utf8')),mfgMode:'x4'}});
  assert.equal(resolutions,1,'an ordinary configuration edit does not resolve a newer engine');
  assert.equal(hash(fs.readFileSync(proxy)),entries[0].sha256);
  let status=encore.inspect(f.gameDir,await scanGame(f.gameDir),backends.readManifest(f.gameDir));
  assert.equal(status.version,'2.3.0');assert.equal(status.engine.verified,true);assert.equal(status.engine.recommended,false);
  assert.equal(status.capabilities.nrPassPlacement,false);assert.equal(status.capabilities.dlssCustomScaleMin,50);
  const oldJson=fs.readFileSync(json,'utf8');
  await assert.rejects(backends.install({...f.options,encoreSettings:{...config.read(oldJson),nrPass1Placement:'present'}}),/2.4.0/);
  assert.equal(fs.readFileSync(json,'utf8'),oldJson);assert.equal(hash(fs.readFileSync(proxy)),entries[0].sha256);
  const upgrade={...f.options,encorePackageId:'',encoreSettings:{...config.read(oldJson),nrPass1Placement:'present',dlssRenderScale:'custom',dlssCustomScale:33}};
  const work=async()=>({ok:true,manifest:await backends.install(upgrade)}),request={kind:'install',route:'encore',encorePackageId:''};
  const preview=await f.reviews.run(f.gameDir,request,work);
  assert.ok(preview.preview.rows.some(row=>row.rel==='version.dll'&&row.action==='replace'));
  assert.equal(hash(fs.readFileSync(proxy)),entries[0].sha256);assert.equal(fs.readFileSync(json,'utf8'),oldJson);
  assert.equal((await f.reviews.run(f.gameDir,request,work,preview.preview.token)).ok,true);
  status=encore.inspect(f.gameDir,await scanGame(f.gameDir),backends.readManifest(f.gameDir));
  assert.equal(status.version,'2.4.1');assert.equal(status.engine.recommended,true);assert.equal(status.capabilities.nrPassPlacement,true);
  assert.equal(status.settings.nrPass1Placement,'present');assert.equal(status.settings.dlssCustomScale,33);
  const updated=fs.readFileSync(json,'utf8');assert.ok(updated.includes('// keep original menu'));
  assert.equal(config.document(updated).menu.language,'ja');assert.equal(config.document(updated).custom.private,9);
  await assert.rejects(backends.install({...f.options,encorePackageId:entries[0].packageId,encoreSettings:config.read(updated)}),/最低为 50/);
  assert.equal(hash(fs.readFileSync(proxy)),entries[1].sha256);assert.equal(fs.readFileSync(json,'utf8'),updated);
  await backends.restore(f.gameDir);assert.equal(fs.existsSync(proxy),false);assert.equal(fs.existsSync(json),false);assert.ok(fs.existsSync(native));
});
test('Encore notices edits and repairs inside one timestamp tick and reuses only stable verified hashes', async t=>{
  const f=fixture(t);
  await backends.install(f.options);
  const scan=await scanGame(f.gameDir),receipt=backends.readManifest(f.gameDir);
  const file=path.join(f.gameDir,'sl.common.dll'), original=fs.readFileSync(file);
  const altered=Buffer.from(original);
  altered[0]^=1;
  const stat=fs.lstatSync, read=fs.readFileSync;
  const tick=Date.now();
  let stamp=tick, reads=0;
  t.mock.method(Date,'now',()=>tick);
  t.mock.method(fs,'lstatSync',(name,...args)=>{
    const s=stat(name,...args);
    if(name===file) Object.assign(s,{mtimeMs:stamp,ctimeMs:stamp});
    return s;
  });
  t.mock.method(fs,'readFileSync',(name,...args)=>{
    if(name===file) reads++;
    return read(name,...args);
  });
  const check=()=>encore.inspect(f.gameDir,scan,receipt).filesPresent;
  assert.equal(check(),true);
  fs.writeFileSync(file,altered);
  assert.equal(check(),false,'same-tick modification');
  fs.writeFileSync(file,original);
  assert.equal(check(),true,'same-tick repair');
  fs.writeFileSync(file,altered);
  stamp=tick-10000;
  assert.equal(check(),false);
  fs.writeFileSync(file,original);
  assert.equal(check(),true,'a prior mismatch must not hide a repair');
  const verifiedReads=reads;
  assert.equal(check(),true);
  assert.equal(reads,verifiedReads,'unchanged settled files share the verified status');
});

test('Encore does not silently replace a missing or unrecognized installed engine and reports drift',async t=>{
  const f=fixture(t);await backends.install(f.options);
  const scan=await scanGame(f.gameDir),receipt=backends.readManifest(f.gameDir);
  const companion=path.join(f.gameDir,'sl.common.dll'),bytes=fs.readFileSync(companion);
  assert.equal(encore.inspect(f.gameDir,scan,receipt).filesPresent,true);
  const fd=fs.openSync(companion,'r+');
  try { fs.writeSync(fd,Buffer.from([bytes[0]^1]),0,1,0); } finally { fs.closeSync(fd); }
  const companionDrift=encore.inspect(f.gameDir,scan,receipt);
  assert.equal(companionDrift.engine.verified,true);assert.equal(companionDrift.filesPresent,false);
  fs.writeFileSync(companion,bytes);
  assert.equal(encore.inspect(f.gameDir,scan,receipt).filesPresent,true);
  const proxy=path.join(f.gameDir,'version.dll');fs.unlinkSync(proxy);
  const status=encore.inspect(f.gameDir,scan,receipt);
  assert.equal(status.engine.verified,false);assert.equal(status.engine.compatible,false);
  assert.equal(status.engine.label,'配套文件缺失或已变化');
  assert.equal(status.filesPresent,false);assert.deepEqual(status.capabilities,{});assert.deepEqual(status.engine.capabilities,{});
  await assert.rejects(backends.install(f.options),/明确选择推荐版本/);
  await backends.install({...f.options,encorePackageId:''});
  assert.equal(encore.inspect(f.gameDir,await scanGame(f.gameDir),backends.readManifest(f.gameDir)).engine.verified,true);
  fs.writeFileSync(proxy,'unrecognized replacement with a misleading release label');
  const manifest=backends.readManifest(f.gameDir);manifest.encore.version='2.4.1';
  manifest.encore.files['version.dll']=hash(fs.readFileSync(proxy));
  fs.writeFileSync(path.join(f.gameDir,'_DLSS5_Backup','manifest.json'),JSON.stringify(manifest));
  const unknown=encore.inspect(f.gameDir,await scanGame(f.gameDir),manifest);
  assert.equal(unknown.engine.verified,false);assert.equal(unknown.engine.compatible,false);assert.deepEqual(unknown.capabilities,{});
  await assert.rejects(backends.install(f.options),/明确选择推荐版本/);
});
