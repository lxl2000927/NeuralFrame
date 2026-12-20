import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {candidateFile,previewConfig} from '../scripts/candidate-source.cjs';
import {verifyConfig,verifyEntries} from '../scripts/verify-release-inputs.cjs';
import {checkWindowsAssets} from '../scripts/verify-windows-assets.cjs';
import windows from '../src/core/windows-update.js';

const require = createRequire(import.meta.url);
const preview = '0.1.8-preview.1';
function temp(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'candidate-check-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function configs() {
  const pkg=structuredClone(require('../package.json'));
  const lock=structuredClone(require('../package-lock.json'));
  return {pkg,lock};
}

test('a candidate includes source, native notices and tests, excludes personal data and previous outputs',()=>{
  for (const file of ['main.js','src/core/render.js','overlay/LICENSE','test/local.test.mjs','ui/src/features/Library.tsx','build/native-inputs.json']) {
    assert.ok(candidateFile(file),file);
  }
  for (const file of ['../main.js','dist/package.exe','src/ui-dist/index.html','test-results/real-game/info.json',
    'tools/zig.exe','src/.env','vendor/test.js','backups/state.json','node_modules/react/index.js','ui/node_modules/local/index.js']) {
    assert.ok(!candidateFile(file),file);
  }
});

test('version, locked dependencies, native profiles and Windows identities stay aligned',()=>{
  const {pkg,lock}=configs();
  verifyConfig(pkg,lock);
  assert.throws(()=>previewConfig(pkg,lock,'0.1.8'));
  previewConfig(pkg,lock,preview);
  assert.equal(verifyConfig(pkg,lock),true);
  for(const change of [
    (p,l)=>l.version='0.0.1',
    (p,l)=>l.packages[''].dependencies['yauzl']='*',
    p=>p.distribution.userDataDirectory='NeuralFrame',
    p=>p.distribution.channel='independent',
    p=>p.build.publish={provider:'github'},
    p=>p.build.appId='io.github.lxl2000927.neuralframe',
    p=>p.build.portable.unpackDirName=false,
    p=>p.build.win.target=['portable'],
    p=>p.build.nsis.include='build/other.nsh',
    p=>p.build.nsis.deleteAppDataOnUninstall=true,
    p=>p.build.files=p.build.files.filter(f=>f!=='src/*.js'),
    p=>p.build.files.push('!src/core/**/*'),
    p=>p.build.files.push('test-results/**/*'),
    p=>p.build.extraResources.push({from:'payload'})
  ]) {
    const [p,l]=structuredClone([pkg,lock]);
    change(p,l);
    assert.throws(()=>verifyConfig(p,l));
  }
});

test('preview first launch, restart and rollback leave stable preferences and legacy recovery paths isolated',t=>{
  const root=temp(t), {pkg,lock}=configs();
  previewConfig(pkg,lock,preview);
  const file=require.resolve('../src/core/user-profile.js');
  const load=createRequire(file);
  const api={exports:{}}, env={};
  vm.compileFunction(fs.readFileSync(file,'utf8'),['require','module','process'],{filename:file})(
    id=>id==='../../package.json'?pkg:load(id),api,{platform:'win32',env});
  const profile=api.exports, target=path.join(root,'NeuralFrame-Preview');
  const originals=['NeuralFrame',profile.legacyName].map(name=>{
    const dir=path.join(root,name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir,'library.json'),'prior settings');
    return dir;
  });
  const paths=[];
  const app={getPath:()=>root,setPath:(key,value)=>paths.push([key,value]),requestSingleInstanceLock:()=>true};
  assert.equal(profile.existingUserDataPath(root),target);
  for (const dir of originals) {
    env.NEURALFRAME_USER_DATA=dir;
    assert.equal(profile.userDataPath(root),target);
  }
  env.NEURALFRAME_USER_DATA=path.join(root,'sandbox');
  assert.equal(profile.userDataPath(root),path.join(root,'sandbox','NeuralFrame-Preview'));
  delete env.NEURALFRAME_USER_DATA;
  for(let i=0;i<2;i++) {
    profile.migrateProfile(root);
    assert.ok(profile.claimApplicationProfile(app,{}));
    if (!i) {
      assert.ok(!fs.existsSync(target));
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target,'library.json'),'preview settings');
      fs.writeFileSync(path.join(target,'.neuralframe-profile-migration-v1'),JSON.stringify({from:profile.legacyName,pinnedVulkan:true}));
    }
    assert.equal(profile.migratedLegacyDir(target),null);
    assert.equal(profile.vulkanDirectory(target),path.join(target,'reshade-vulkan'));
  }
  assert.deepEqual(paths,[['userData',target],['sessionData',target],['userData',target],['sessionData',target]]);
  assert.equal(fs.readFileSync(path.join(target,'library.json'),'utf8'),'preview settings');
  for (const dir of originals) assert.equal(fs.readFileSync(path.join(dir,'library.json'),'utf8'),'prior settings');
});

test('candidate source records reject duplicates, tampering and traversal before loading the app',t=>{
  const root=temp(t);
  const write=sources=>fs.writeFileSync(path.join(root,'candidate-sources.json'),JSON.stringify({sourceCount:sources.length,sources}));
  const entry={file:'main.js',size:3,sha256:crypto.createHash('sha256').update('abc').digest('hex')};
  fs.writeFileSync(path.join(root,entry.file),'abc');
  write([entry,entry]);
  assert.throws(()=>verifyEntries(root),/Duplicate source entry/);
  write([{...entry,file:'src/../main.js'}]);
  assert.throws(()=>verifyEntries(root),/Invalid source entry/);
  write([entry]);
  fs.writeFileSync(path.join(root,entry.file),'xyz');
  assert.throws(()=>verifyEntries(root),/SHA-256 mismatch/);
  fs.writeFileSync(path.join(root,entry.file),'');
  assert.throws(()=>verifyEntries(root),/Unexpected size/);
});

// 将脚本根目录和清单限定在临时夹具，禁止访问真正的开发载荷和网络。
function scriptFixture(root,name,api,stubs,env={}) {
  const file=require.resolve('../scripts/'+name), load=createRequire(file);
  const code=fs.readFileSync(file,'utf8')+'\nreturn {'+api+'};';
  return vm.compileFunction(code,['require','module','__dirname','process','fetch','console'],{filename:file})(
    id=>stubs[id] ?? load(id),{},path.join(root,'scripts'),{env,argv:[]},()=>assert.fail('unexpected download'),{log(){},warn(){}});
}
function fixtureFile(root,rel,bytes) {
  const file=path.join(root,rel);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,bytes);
  return {path:rel,size:Buffer.byteLength(bytes),sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
}

test('载荷收集隔离两种 MFG DLL，拒绝同名错版并在失败时保留原载荷',async t=>{
  const root=temp(t), stage=path.join(root,'stage'), source=path.join(root,'vendor/payload-source');
  const catalog=structuredClone(require('../src/core/runtime-catalog.json'));
  const packs=Object.fromEntries(catalog.packs.map(p=>[p.id,p]));
  const {collectEnhanced,findReShadeSetup,main}=scriptFixture(root,'collect-payload.js','collectEnhanced,findReShadeSetup,main',{
    '../src/core/runtime-catalog.json':catalog
  });
  fixtureFile(root,'payload/keep','original');
  fixtureFile(source,'streamline/nvngx_dlssnr.dll','fixture');
  const cache=path.join(root,'vendor/enhanced-cache');
  for (const [id,rel] of [['mfg-renodx','renodx-mfgunlock-1.5.5.addon64'],['mfg-universal','MFGUnlocker-v1.7.2/MFGUnlocker.dll'],
    ['mfg-optiscaler-170','MFGUnlocker-v1.7.0/MFGUnlocker.dll']]) {
    const item=packs[id].files.find(f=>/\.(dll|addon64)$/.test(f.path));
    packs[id].files=[{...item,...fixtureFile(cache,rel,id),path:item.path}];
  }
  for (const id of ['mfg-license','sr-modern','fg-modern','sl-modern','feeder']) packs[id].files=[];
  await collectEnhanced(source,stage,root);
  for (const id of ['mfg-renodx','mfg-universal','mfg-optiscaler-170']) {
    assert.equal(fs.readFileSync(path.join(stage,packs[id].files[0].path),'utf8'),id);
  }
  fixtureFile(cache,'MFGUnlocker-v1.7.2/MFGUnlocker.dll','mfg-universaX');
  await assert.rejects(main(),/MFGUnlocker-v1\.7\.2/);
  assert.equal(fs.readFileSync(path.join(root,'payload/keep'),'utf8'),'original');
  fixtureFile(source,'ReShade_Setup_9.0.0_Addon.exe','new');
  const setup='ReShade_Setup_6.8.0_Addon.exe';
  packs.reshade.files=[fixtureFile(cache,setup,'pin')];
  fixtureFile(source,setup,'bad');
  assert.equal(findReShadeSetup([source,cache]),path.join(cache,setup));
  assert.throws(()=>findReShadeSetup([source]),/SHA-256/);
});

test('运行包重建拒绝旧版二进制、缺失 Feeder 及错版 ReShade，不修改清单',t=>{
  const root=temp(t), file='scripts/build-runtime-packs.py';
  const python=process.platform==='win32'?'python':'python3';
  fixtureFile(root,file,fs.readFileSync(require.resolve('../'+file)));
  fixtureFile(root,'package.json',JSON.stringify({distribution:{releaseRepository:'test/example'}}));
  const catalog=structuredClone(require('../src/core/runtime-catalog.json'));
  for (const p of catalog.packs.filter(p=>!p.repository || ['mfg-universal','mfg-optiscaler-170'].includes(p.id))) {
    for (const entry of p.files.filter(f=>!f.path.startsWith('licenses/'))) {
      const dir=p.id==='mfg-license'?'assets':'payload';
      const rel=p.id==='mfg-license'?'licenses/MFG-Unlocker-LICENSE.txt':entry.path;
      const bytes=p.id==='mfg-license'?fs.readFileSync(require.resolve('../assets/'+rel)):'new';
      const {size,sha256}=fixtureFile(path.join(root,dir),rel,bytes);
      Object.assign(entry,{size,sha256});
    }
  }
  const raw=JSON.stringify(catalog);
  fixtureFile(root,'src/core/runtime-catalog.json',raw);
  for (const rel of ['enhanced/mfg/renodx-mfgunlock.addon64','enhanced/mfg/MFGUnlocker.dll','enhanced/mfg-optiscaler-170/MFGUnlocker.dll',
    'feeder/dlss5-feed.addon64','ReShade_Setup_6.8.0_Addon.exe','enhanced/feeder-1.19.0/dlss5-feed.addon32']) {
    const target=path.join(root,'payload',rel);
    if (rel.includes('1.19.0')) fs.unlinkSync(target);
    else fs.writeFileSync(target,'old');
    const result=spawnSync(python,['-B',file],{cwd:root,encoding:'utf8'});
    if (result.error?.code==='ENOENT') return t.skip('未安装 Python');
    assert.notEqual(result.status,0);
    assert.ok(result.stderr.includes(rel),result.stderr);
    assert.equal(fs.readFileSync(path.join(root,'src/core/runtime-catalog.json'),'utf8'),raw);
    assert.ok(!fs.existsSync(path.join(root,'dist')));
    fs.writeFileSync(target,'new');
  }
  fixtureFile(root,'LICENSE','fixture');
  fixtureFile(root,'THIRD_PARTY_NOTICES.md','fixture');
  const result=spawnSync(python,['-B',file],{cwd:root,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const rebuilt=JSON.parse(fs.readFileSync(path.join(root,'build-output/runtime-packs/runtime-catalog.json'),'utf8'));
  for (const p of catalog.packs.filter(p=>p.repository)) assert.deepEqual(rebuilt.packs.find(item=>item.id===p.id),p);
});

test('模式验证允许未启用或不适用项，但拒绝配置错误、还原失败和嵌套残留',async t=>{
  const root=temp(t), payload=path.join(root,'external');
  fixtureFile(payload,'streamline/nvngx_dlss.dll','sr');
  const fg=fixtureFile(payload,'streamline/nvngx_dlssg.dll','fg');
  const nr=fixtureFile(payload,'streamline/nvngx_dlssnr.dll','nr');
  let failure;
  const {runVerification}=scriptFixture(root,'verify-modes-a-to-f.js','runVerification',{
    child_process:{execFileSync(){throw Error('no GPU');}},
    '../src/core/runtime-catalog.json':{packs:[{id:'nr-3108',files:[nr]},{id:'fg-modern',files:[fg]}]},
    '../src/core/neural-models':{inspectNeuralModelBinary:()=>({valid:true})},
    '../src/core/mfg-manager':{inspectDlssgBinary:()=>({valid:true})},
    '../src/core/file-journal':{hasPendingRecovery:()=>false},
    '../src/core/combined-manager':{detectHardwareEnvironment:()=>({}),applyCombinedConfiguration(dir,config){
      assert.equal(config.payloadDir,payload);
      const enabled=config.mfgMode!=='off', neural=config.neuralMode!=='off';
      if (enabled) {
        fixtureFile(dir,'renodx-mfgunlock.addon64','mfg');
        fixtureFile(dir,'ReShade.ini',`[RenoDX.MFGUnlock]\nForceMultiplier=${config.mfgMode.slice(1)}\nRuntimeSelectionMode=1\n`);
      }
      if (neural) {
        fixtureFile(dir,'nvngx_dlssnr.dll','nr');
        fixtureFile(dir,'renodx-dlss5.addon64','addon');
      }
      return {ok:true,status:{neural:{mode:config.neuralMode,installed:neural,currentModel:neural?{id:'310.8.SF-v2'}:null},
        mfg:{currentConfig:{mode:config.mfgMode,installed:enabled,recognizedBuild:enabled}},
        diagnostics:{dllConflicts:[],coExecution:{bothActive:neural,backupCheck:{ok:true,hasManifest:enabled},
          slChainCheck:{ok:enabled && failure!=='chain'},reflexCheck:{ok:false}}}}};
    }},
    '../src/core/backend-manager':{readManifest:()=>null,restore(dir){
      for (const name of ['renodx-mfgunlock.addon64','ReShade.ini','renodx-dlss5.addon64','nvngx_dlssnr.dll']) fs.unlinkSync(path.join(dir,name));
      fixtureFile(dir,'_DLSS5_Backup/history','allowed');
      if (failure==='extra') fixtureFile(dir,'sub/leftover.dll','extra');
      if (failure==='bytes') fixtureFile(dir,'RenderTestDX12.exe','different');
      return failure!=='restore';
    }}
  },{NEURALFRAME_TEST_PAYLOAD_DIR:payload});
  await runVerification();
  for (failure of ['extra','bytes','restore','chain']) await assert.rejects(runVerification(),failure==='chain'?/补帧/:/回滚/);
});

for (const version of ['0.1.8',preview]) {
  test('offline Windows assets require both unique checksum entries and exact bytes for '+version,async t=>{
    const root=temp(t),repo='example/NeuralFrame';
    const files=['Setup','Portable'].map(kind=>'NeuralFrame-'+version+'-'+kind+'-x64.exe');
    // Deliberately non-executable, synthetic fixture data.
    const lines=files.map(name=>{
      const bytes=Buffer.from('fixture '+name);
      fs.writeFileSync(path.join(root,name),bytes);
      return crypto.createHash('sha256').update(bytes).digest('hex')+'  '+name;
    });
    const sums=path.join(root,'SHA256SUMS.txt');
    const check=()=>checkWindowsAssets(root,version,repo);
    await assert.rejects(check(),/ENOENT/);
    for (const invalid of [[lines[0]],[...lines,lines[0]],[lines[0].replace(/^./,'!'),lines[1]]]) {
      fs.writeFileSync(sums,invalid.join('\n'));
      await assert.rejects(check(),/SHA-256/);
    }
    fs.writeFileSync(sums,lines.join('\r\n')+'\r\n');
    const result=await check();
    assert.equal(result.manualOnly,version===preview);
    assert.deepEqual(result.records.map(f=>f.name),files);
    if (result.manualOnly) await assert.rejects(windows.resolve({tag_name:'v'+version},{repository:repo}),/版本/);
    const first=path.join(root,files[0]);
    fs.writeFileSync(first,Buffer.alloc(fs.statSync(first).size));
    await assert.rejects(check(),/SHA-256/);
    fs.unlinkSync(first);
    await assert.rejects(check(),/ENOENT/);
  });
}
