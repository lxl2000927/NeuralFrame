import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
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
