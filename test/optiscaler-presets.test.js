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

test('settings-only apply refuses a late OptiScaler.ini edit during acceleration preparation',async t=>{
  const dir=temp(t),exe=path.join(dir,'game.exe'),file=path.join(dir,'OptiScaler.ini');
  const core=require('../src/core/apply'),settings=require('../src/core/optiscaler-settings');
  const manifest=core.beginManifest(dir,exe,'dxgi');
  manifest.route='optiscaler';
  manifest.optiscaler={version:'0.10.17'};
  manifest.added.push('OptiScaler.ini');
  await core.saveActiveManifest(dir,manifest);
  t.mock.method(require('../src/core/optiscaler'),'installed',()=>true);
  const edit='[DlssNr]\r\nEnabled=true\r\nPasses=2\r\n[User]\r\nNewValue=875\r\n';
  const prepare=t.mock.method(require('../src/core/optiscaler-acceleration'),'sync',async()=>{
    fs.writeFileSync(file,edit);
    return false;
  });
  const update=()=>settings.update(dir,exe,'dxgi',{version:'0.10.17',values:{Passes:'3'}});
  await assert.rejects(update(),{code:'errPreviewChanged'});
  assert.equal(prepare.mock.callCount(),1);
  assert.equal(fs.readFileSync(file,'utf8'),edit);
  prepare.mock.restore();
  assert.equal((await update()).ok,true);
  assert.equal(fs.readFileSync(file,'utf8'),edit.replace('Passes=2','Passes=3'));
});

test('only a verified, installed preset-capable host exposes named NR presets, without creating a directory',async t=>{
  const dir=temp(t);
  for(const host of [{version:'0.10.10',installed:true},{version,installed:false}])
    assert.equal(await inspect(dir,{...signed,optiscaler:host}),undefined);
  assert.equal(await inspect(dir,{...signed,route:'encore'}),undefined);
  assert.deepEqual(await inspect(dir,signed),{enabled:true,items:[]});
  assert.deepEqual(fs.readdirSync(dir),['OptiScaler.ini']);
  assert((await inspect(dir,{...signed,exe:'../elsewhere/game.exe'})).unavailable);
});

test('both 0.10.16 packages are independently pinned and selectable without changing the default build',()=>{
  const opti=require('../src/core/optiscaler');
  const {componentCompatibility}=require('../src/core/component-compatibility');
  const original=opti.releaseFor('0.10.16'),localized=opti.releaseFor('0.10.16+rtxfg');
  assert.equal(opti.RELEASE.version,'0.2.0-patch1');
  assert.equal(original.layout.streamline.embedded,true);
  assert(require('../src/core/optiscaler-streamline').resolveFiles(localized.layout.streamline));
  assert.notEqual(original.host.sha256,localized.host.sha256);
  const template=release=>release.layout.files.find(f=>f.path==='OptiScaler.ini').sha256;
  assert.equal(template(original),template(localized));
  for (const release of [original,localized]) {
    const {url,sha256,size}=release;
    const pkg={component:'optiscaler',version:'0.10.16',url,sha256,size,name:path.basename(url),
      provider:release===original?'shyvortex-presr':'optiscaler-presr'};
    assert(componentCompatibility(pkg).gameSelectable);
    assert(!componentCompatibility({...pkg,sha256:'1'.repeat(64)}).gameSelectable);
    assert(!componentCompatibility({...pkg,url:release===original?localized.url:original.url}).gameSelectable);
    const plan=opti.copyPlan(path.resolve('unused'),'dxgi',release);
    assert.equal(plan.find(row=>row.to==='dxgi.dll').fingerprint.sha256,release.host.sha256);
    assert(!plan.some(row=>/\.(?:bat|ps1|sh|exe)$|nvngx\.dll_dlssnr\.dll/i.test(row.to)));
  }
});

test('0.10.17 original is independently pinned with verified host/nvsmooth30 updates and no fabricated localized build',()=>{
  const opti=require('../src/core/optiscaler');
  const {componentCompatibility}=require('../src/core/component-compatibility');
  const {getOptiBuild,optiPairFor}=require('../src/shared/optiscaler-builds');
  const prev=opti.releaseFor('0.10.16'),curr=opti.releaseFor('0.10.17');
  assert.equal(opti.RELEASE.version,'0.2.0-patch1');
  assert.equal(curr.version,'0.10.17');
  assert.equal(curr.layout.streamline.embedded,true);
  assert.deepEqual(optiPairFor('0.10.17'),{original:'0.10.17',localized:null});
  assert.equal(getOptiBuild('0.10.17').evidenceId,'0.10.17');
  assert.notEqual(curr.host.sha256,prev.host.sha256);
  const byPath=release=>new Map(release.layout.files.map(f=>[f.path,f]));
  const a=byPath(prev),b=byPath(curr);
  const diffs=[...b.keys()].filter(p=>a.get(p)?.sha256!==b.get(p)?.sha256 || a.get(p)?.size!==b.get(p)?.size);
  assert.deepEqual(diffs.sort(),['OptiScaler.dll','OptiScaler/nvsmooth30.dll']);
  assert.equal(b.get('OptiScaler.ini').sha256,a.get('OptiScaler.ini').sha256);
  const {url,sha256,size}=curr;
  const pkg={component:'optiscaler',version:'0.10.17',url,sha256,size,name:path.basename(url),provider:'shyvortex-presr'};
  assert(componentCompatibility(pkg).gameSelectable);
  // Spoofed provider must be rejected even with the genuine URL, size and digest.
  assert(!componentCompatibility({...pkg,provider:'optiscaler-presr'}).gameSelectable);
  assert.equal(componentCompatibility({...pkg,provider:'optiscaler-presr'}).assessment,'unsupported');
  // Spoofed provider on a localized package must also be rejected.
  const localized16=opti.releaseFor('0.10.16+rtxfg');
  assert(!componentCompatibility({
    component:'optiscaler',version:'0.10.16',url:localized16.url,sha256:localized16.sha256,size:localized16.size,
    name:path.basename(localized16.url),provider:'shyvortex-presr'
  }).gameSelectable);
  // Legitimate local import (no provider) remains accepted by archive digest or host+archive digest.
  assert(componentCompatibility({component:'optiscaler',name:pkg.name,sha256,size,files:[{rel:pkg.name,sha256,size}]}).gameSelectable);
  assert(componentCompatibility({component:'optiscaler',archiveSha256:sha256,files:[{rel:'OptiScaler.dll',sha256:curr.host.sha256,size:curr.host.size}]}).gameSelectable);
  const {candidates}=require('../src/core/component-updates');
  assert.deepEqual(candidates([{tag_name:'v0.10.17',assets:[{name:pkg.name,browser_download_url:url,size,digest:'sha256:'+sha256}]}],'optiscaler-presr'),[]);
  assert(!componentCompatibility({...pkg,sha256:'1'.repeat(64)}).gameSelectable);
  assert(!componentCompatibility({...pkg,url:prev.url}).gameSelectable);
  assert(!componentCompatibility({...pkg,size:size+1}).gameSelectable);
  const plan=opti.copyPlan(path.resolve('unused'),'dxgi',curr);
  assert.equal(plan.find(row=>row.to==='dxgi.dll').fingerprint.sha256,curr.host.sha256);
  assert(!plan.some(row=>/\.(?:bat|ps1|sh|exe)$|nvngx\.dll_dlssnr\.dll/i.test(row.to)));
});

for (const build of ['0.10.16','0.10.16+rtxfg','0.10.17']) {
  test(build+' accepts only its own reviewed pass fields and preserves custom settings on disk',t=>{
    const dir=temp(t),exe=path.join(dir,'game.exe'),file=path.join(dir,'OptiScaler.ini');
    const ini='\uFEFF[DlssNr]\r\nEnabled=false\r\nPasses=3\r\nPass2Intensity = 0.618\r\nPass3WorkingScale=auto\r\n[Other]\r\nPass3BorrowBelow=false\r\n';
    const values={Pass2BorrowTransformer:'true',Pass3BorrowBelow:'true',Pass3BorrowLevel:'8',Pass3Style:'2',Pass3LocalTone:'0'};
    const change={version:build,values};
    const next=apply(ini,change,build);
    assert.equal(apply(next,change,build),next);
    assert(next.startsWith(ini.split('[Other]')[0]));
    assert(next.endsWith('[Other]\r\nPass3BorrowBelow=false\r\n'));
    assert.doesNotMatch(next,/(?<!\r)\n/);
    fs.writeFileSync(file,next);
    const {read}=require('../src/core/optiscaler-settings');
    const settings=read(exe,build);
    for (const [key,value] of Object.entries(values)) assert.equal(settings[key],value);
    assert.equal(settings.Pass2Intensity,'custom');
    for (const version of ['0.10.11','0.10.11+rtxfg','0.10.15','0.10.18']) {
      assert(!valid({version,values},version));
      assert(!valid(change,version));
    }
    for (const bad of [{Pass2BorrowLevel:'3'},{Pass4BorrowBelow:'true'},{Pass2BorrowBelow:true},{Pass2WorkingScale:'0.01'},
      {Pass2Transfer:'6'},{Pass3Preset:'3'},{Pass2Intensity:'2\nEnabled=true'},{Pass2Enabled:'true'},{Pass3SpatialWorkX:'101'}])
      assert(!valid({version:build,values:bad},build));
    assert.throws(()=>apply(next.replace('[Other]','pass3borrowlevel=16\r\n[Other]'),change,build),{code:'errOptiSettings'});
    assert.equal(valid({version:build,values:{AmpereMfgSrMode:'M-PERF'}},build),!build.endsWith('+rtxfg'));
  });
  test(build+' checks the effective INI across active passes, reapply and Vulkan bridges',()=>{
    const edit=(text,values,api)=>apply(text,{version:build,values},build,api);
    const base='[DlssNr]\nPasses=3\n';
    const reuse={Pass2BorrowBelow:'true',Pass2BorrowLevel:'32'};
    for (const override of ['WorkingScale=1.0','SpatialShiftY=-1.5','SpatialCompression=false','Transfer=1','ScalingDownscaler=0','PrivateUpscaler=3']) {
      const existing=base+'Pass3'+override+'\n';
      assert.throws(()=>edit(existing,reuse),/分辨率/);
      assert.doesNotThrow(()=>edit(existing,{...reuse,Passes:'2'}));
      assert.doesNotThrow(()=>edit(existing+'Pass3Reapply=true\n',reuse));
    }
    const full=edit(base,reuse);
    assert.throws(()=>edit(full,{Pass3WorkingScale:'0.5'}),/分辨率/);
    const changed=edit(full,{Pass2BorrowBelow:'false',Pass3WorkingScale:'0.5',Pass3Transfer:'2',Pass3PrivateUpscaler:'3'});
    assert.match(changed,/Pass3WorkingScale=0.5/);
    assert.throws(()=>edit(base,{Passes:'2',Pass3BorrowBelow:'true'}),/次数/);
    assert.throws(()=>edit(base+'Pass2Reapply=true\n',reuse),/重复/);
    assert.throws(()=>edit(base,reuse,'vulkan'),/Vulkan/);
    assert.doesNotThrow(()=>edit(base+'[Upscalers]\nVulkanUpscaler=ffx_12\n',reuse,'vulkan'));
    assert.throws(()=>edit(base,{Pass3Transfer:'4'},'vulkan'),/DX12/);
    assert.throws(()=>edit(base+'Pass2WorkingScale=0.250000\n',{Pass2SpatialCompression:'true'}),/25%/);
    assert.doesNotThrow(()=>edit(base,{Pass2WorkingScale:'0.5',Pass2SpatialCompression:'true',Pass2SpatialCenterX:'80',Pass2SpatialWorkX:'90'}));
    assert.equal(edit(full,{Pass3WorkingScale:'auto'}).includes('Pass2BorrowBelow=true'),true);
  });
}

test('native 0.10.16 presets expose recognized per-pass fields without importing model switches or custom overrides',async t=>{
  const dir=temp(t),folder=path.join(dir,'nr-presets');
  fs.mkdirSync(folder);
  const ini='[DlssNr]\nPresetVersion=1\nEnabled=true\nPasses=3\nPass2BorrowBelow=1\nPass2BorrowLevel=16\nPass3Style=1\nPass3Intensity=0.750000\nPass2WorkingScale=0.619\nPass4Intensity=1\n';
  fs.writeFileSync(path.join(folder,'valid.ini'),ini);
  fs.writeFileSync(path.join(folder,'dupe.ini'),ini+'PASS3style=2\n');
  for (const version of ['0.10.16','0.10.16+rtxfg','0.10.17']) {
    const list=await inspect(dir,{...signed,optiscaler:{installed:true,version}});
    assert.deepEqual(list.items,[{name:'valid',values:{Passes:'3',Pass2BorrowBelow:'true',Pass2BorrowLevel:'16',Pass3Style:'1',Pass3Intensity:'0.75'}}]);
  }
});

test('0.10.17 configuration preserves XeMFG Source=Game, Source=OptiScaler, MaxInterpolatedFrames and user sections',()=>{
  const opti=require('../src/core/optiscaler');
  const ini=require('../src/core/feeder-config');
  const template='\uFEFF[XeMFG]\r\nUnlockMFG=auto\r\nSource=Game\r\nMaxInterpolatedFrames=3\r\n[DlssNr]\r\nEnabled=auto\r\n[User]\r\nKeep=custom\r\n';
  const configured=opti.configure(template,{exePath:'C:\\Games\\Game.exe',api:'dxgi',apiLabel:'DirectX 12',optiVersion:'0.10.17',neuralOff:true});
  assert.equal(ini.getIni(configured,'XeMFG','Source'),'Game');
  assert.equal(ini.getIni(configured,'XeMFG','MaxInterpolatedFrames'),'3');
  assert.equal(ini.getIni(configured,'User','Keep'),'custom');

  const explicitGame=template.replace('MaxInterpolatedFrames=3','MaxInterpolatedFrames=2');
  const nextGame=apply(explicitGame,{version:'0.10.17',values:{Passes:'2',Pass2BorrowBelow:'true',Pass2BorrowLevel:'16'}},'0.10.17','dxgi');
  assert.equal(ini.getIni(nextGame,'XeMFG','Source'),'Game');
  assert.equal(ini.getIni(nextGame,'XeMFG','MaxInterpolatedFrames'),'2');
  assert.equal(ini.getIni(nextGame,'User','Keep'),'custom');

  const explicitOpti=template.replace('Source=Game','Source=OptiScaler').replace('MaxInterpolatedFrames=3','MaxInterpolatedFrames=5');
  const configuredOpti=opti.configure(explicitOpti,{exePath:'C:\\Games\\Game.exe',api:'dxgi',apiLabel:'DirectX 12',optiVersion:'0.10.17',neuralOff:true});
  const nextOpti=apply(configuredOpti,{version:'0.10.17',values:{WorkingScale:'0.75'}},'0.10.17','dxgi');
  assert.equal(ini.getIni(nextOpti,'XeMFG','Source'),'OptiScaler');
  assert.equal(ini.getIni(nextOpti,'XeMFG','MaxInterpolatedFrames'),'5');
  assert.equal(ini.getIni(nextOpti,'User','Keep'),'custom');

  assert(!valid({version:'0.10.17',values:{MaxInterpolatedFrames:'4'}},'0.10.17'));
  assert(!valid({version:'0.10.17',values:{Source:'OptiScaler'}},'0.10.17'));
  const {xemfgGameMaxFramesSupported}=require('../src/shared/optiscaler-controls');
  assert.equal(xemfgGameMaxFramesSupported('0.10.17'),true);
  for (const other of ['0.10.16','0.10.16+rtxfg','0.10.11','0.10.11+rtxfg','0.10.18','0.2.0-patch1']) {
    assert.equal(xemfgGameMaxFramesSupported(other),false,other);
  }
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
