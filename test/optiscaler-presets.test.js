'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {inspect}=require('../src/core/optiscaler-presets');
const {apply}=require('../src/core/optiscaler-settings');
const {valid,accelerationSupport}=require('../src/shared/optiscaler-controls');
const version='0.10.11',translated=version+'+rtxfg';
const signed={route:'optiscaler',exe:'game.exe',optiscaler:{version,installed:true}};
function temp(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nf-preset-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'OptiScaler.ini'),'[DlssNr]\nEnabled=true\n');
  return dir;
}

test('only a verified, installed 0.10.11 host exposes named NR presets, without creating a directory',async t=>{
  const dir=temp(t);
  for(const host of [{version:'0.10.10',installed:true},{version,installed:false}])
    assert.equal(await inspect(dir,{...signed,optiscaler:host}),undefined);
  assert.equal(await inspect(dir,{...signed,route:'encore'}),undefined);
  assert.deepEqual(await inspect(dir,signed),{enabled:true,items:[]});
  assert.deepEqual(fs.readdirSync(dir),['OptiScaler.ini']);
  assert((await inspect(dir,{...signed,exe:'../elsewhere/game.exe'})).unavailable);
});

test('native preset preview reads only unambiguous, bounded v1 fields and cannot toggle NR, unlock MFG or follow links',async t=>{
  const dir=temp(t),folder=path.join(dir,'nr-presets');
  fs.mkdirSync(folder);
  const write=(name,text)=>fs.writeFileSync(path.join(folder,name),text);
  const first='\uFEFF[DlssNr]\r\nPresetVersion=1\r\nEnabled=true\r\nPasses=3\r\nRunBeforeSR=0\r\nIntensity=0.50000\r\nWorkingScale=0.25\r\nPass2Style=2\r\n[DLSSG]\r\nMfgUnlock=true\r\nAmpereMfgRrMode=Mixed\r\n';
  write('第一组.ini',first);
  write('empty.INI','[DlssNr]\nPresetVersion=1');
  write('duplicate.ini',first.replace('Passes=3','Passes=3\r\npasses=2'));
  write('wrong.ini',first.replace('PresetVersion=1','PresetVersion=2'));
  write('huge.ini',first+' '.repeat(65537));
  write('not-a-preset.ini','[DlssNr]\nEnabled=true');
  write('binary.ini',Buffer.from([255,255,0]));
  fs.mkdirSync(path.join(folder,'a.ini'));
  const linked=path.join(dir,'external.ini');
  fs.writeFileSync(linked,first);
  fs.linkSync(linked,path.join(folder,'link.ini'));
  for (const build of [version,translated]) {
    const list=await inspect(dir,{...signed,optiscaler:{...signed.optiscaler,version:build}});
    assert.equal(list.folder,folder);
    assert.equal(list.items.length,2);
    const values=list.items.find(row=>row.name==='第一组').values;
    assert.deepEqual(values,{Passes:'3',RunBeforeSR:'false',Intensity:'0.5'});
    const target='\uFEFF[DlssNr]\r\nEnabled=false\r\nIntensity=1\r\n[Custom]\r\nKeep=me\r\n';
    const next=apply(target,{version:build,values},build);
    assert.equal(next,'\uFEFF[DlssNr]\r\nEnabled=false\r\nIntensity=0.5\r\nRunBeforeSR=false\r\nPasses=3\r\n[Custom]\r\nKeep=me\r\n');
  }
  assert.equal(fs.readFileSync(path.join(folder,'第一组.ini'),'utf8'),first);
  for(let i=0;i<80;i++) write(i+'.ini',first);
  const bounded=await inspect(dir,signed);
  assert(bounded.truncated && bounded.items.length<=64);
});

test('preset directory junction is refused even when the destination is readable',async t=>{
  const dir=temp(t),other=temp(t);
  fs.symlinkSync(other,path.join(dir,'nr-presets'),process.platform==='win32'?'junction':'dir');
  const result=await inspect(dir,signed);
  assert(result.unavailable);
  assert(!result.folder);
});

test('SR/RR is restricted to the reviewed upstream build, Windows, compatible GPUs and driver',()=>{
  const gpu={name:'NVIDIA GeForce RTX 2080 Ti',driver:'580.01'};
  assert.deepEqual(accelerationSupport(version,true,gpu),{sr:true,rr:true});
  assert.equal(accelerationSupport(version,true,{name:'RTX 3060 Laptop GPU',driver:'579.99'}).rr,false);
  assert.equal(accelerationSupport(version,true,{name:'RTX 3060 Laptop GPU',driver:'31.0.15.8000'}).rr,false);
  assert.equal(accelerationSupport(version,true,{name:'RTX 3060 Laptop GPU'}).sr,true);
  for (const card of ['GeForce RTX 4070 Laptop GPU','RTX 30500','RTX 2000 Ada','GTX 1660 Ti','RTX A3000','Unknown'])
    assert.deepEqual(accelerationSupport(version,true,{...gpu,name:card}),{sr:false,rr:false});
  assert(!accelerationSupport(version,false,gpu).sr);
  const values={AmpereMfgSrMode:'L-PERF',AmpereMfgRrMode:'Mixed'};
  for(const build of [translated,'0.10.10','0.10.0+shyvortex']){
    assert(!accelerationSupport(build,true,gpu).sr);
    assert(!valid({version:build,values},build));
  }
  for(const extra of [{MfgUnlock:'true'},{AmpereMfgSrMode:'Mixed'},{AmpereMfgRrMode:'Mixed\nEnabled=true'},{AmpereMfgSrMode:'auto'}])
    assert(!valid({version,values:{...values,...extra}},version));
  const ini='[DlssNr]\nPasses=2\n[DLSSG]\nMfgUnlock=auto\nAmpereMfgRrMode=auto\n';
  const change={version,values};
  assert.equal(apply(ini,change,version),ini.replace('RrMode=auto','RrMode=Mixed')+'AmpereMfgSrMode=L-PERF\n');
  assert.throws(()=>apply(ini+'amperemfgrrmode=auto\n',change,version),{code:'errOptiSettings'});
});
