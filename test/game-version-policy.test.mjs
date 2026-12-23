import test from 'node:test';
import assert from 'node:assert/strict';
import policy from '../src/shared/game-version-policy.js';
import { versionShortcuts } from '../ui/src/features/fileTargets.ts';
import { recommendedSelectionForGame } from '../src/core/managed-updates.js';

const id = c=>c.repeat(64);
const component = 'dlss-sr';
const name = 'nvngx_dlss.dll';
const row = {name,rel:name,present:true,selectionTarget:true,bitness:64,version:'3.9.0',sha256:id('1')};
const supported = {kind:'selectable',ready:true,gameSelectable:true,assessment:'supported'};
const latest = {mode:'latest'};
const recommended = {mode:'recommended'};
const pin = packageId=>({mode:'pinned',packageId});
const pkg = (letter,version,extra={})=>({
  id:id(letter),version,component,present:true,compatibility:supported,files:[{rel:name,bitness:64,sha256:id(letter)}],...extra
});
const candidate = (letter,version,extra={})=>({
  id:id(letter),version,component,name,sha256:id(letter),size:5000,downloadable:true,compatibility:supported,...extra
});
const view=(packages=[],candidates=[],withdrawn=[],runtimePacks=[])=>({
  definitions:{[component]:{files:[name],name:'DLSS SR'}},packages,runtimePacks,updates:{candidates,withdrawn}
});
const resolve=(library,choice=latest,rows=[row])=>policy.resolveReplaceableVersion({component,library,policy:choice,rows});

test('explicit defaults mask legacy choices, invalid fields are rejected, and stale display IDs stay clearable',()=>{
  const selected = {[component]:id('1')};
  assert.deepEqual(policy.normalizePolicies({},selected,'0.10.16'),{
    [component]:pin(id('1')),optiscaler:{mode:'pinned',buildVersion:'0.10.16'}
  });
  assert.deepEqual(policy.normalizePolicies({[component]:recommended,optiscaler:recommended},selected,'0.10.16'),
    {[component]:recommended,optiscaler:recommended});
  for (const value of ['', '__latest__',id('1'),'candidate:'+id('5'),'pack:dlss-sr']) {
    const parsed=policy.optionValueToPolicy(component,value);
    assert.equal(policy.policyToOptionValue(component,policy.validatePolicyEntry(component,parsed)),value);
  }
  const obsolete=policy.optionValueToPolicy(component,'removed-id');
  assert.equal(resolve(view(),obsolete).unavailable,true);
  for (const invalid of [obsolete,{...pin(id('a')),candidateId:id('b')},{mode:'pinned',candidateId:'bad'},
    {mode:'pinned',packId:'../bad'},{mode:'auto'}]) {
    assert.throws(()=>policy.validatePolicyEntry(component,invalid),/策略/);
  }
});

test('latest compatible excludes expired, failed, withdrawn, preview and incompatible files even when no stable alternative remains',()=>{
  const invalid = [
    candidate('a','5.0',{stale:true}),candidate('b','5.1',{prerelease:true}),
    candidate('c','5.2',{withdrawn:true}),candidate('d','5.3',{releaseOnly:true}),
    candidate('e','5.4',{compatibility:{...supported,verificationIssue:'failed'}}),
    candidate('f','5.5',{compatibility:{...supported,assessment:'verify'}}),
    candidate('2','5.6',{compatibility:{...supported,nativeOnly:true}}),
    candidate('3','5.7',{compatibility:{...supported,legacyOnly:true}})
  ];
  const local=[pkg('4','4.8'),pkg('5','4.7-rc2'),pkg('6','4.6')];
  const withdrawn=[{component,packageId:id('4')}];
  const records=[...invalid,candidate('9','4.6',{cachedPackageId:id('6'),stale:true})];
  assert.equal(resolve(view(local,records,withdrawn)).unavailable,true);
  const lib=view([...local,pkg('7','3.10.0')],[...records,candidate('8','3.11.0')],withdrawn);
  assert.equal(resolve(lib).planned.version,'3.11.0');
  assert.equal(resolve(lib,pin(id('7'))).planned.version,'3.10.0');
  assert.equal(resolve(lib,pin(id('4'))).unavailable,true);
  assert.equal(resolve(lib,recommended).needsDownload,null);
  for(const change of [{selectionTarget:false},{bitness:32},{externalOwner:true},{present:false},{featureMismatch:true}]) {
    assert.equal(resolve(lib,latest,[{...row,...change}]).unavailable,true);
  }
  assert.equal(resolve(lib,latest,[{...row,nativeRuntimeTarget:true}]).planned.version,'5.6');
});

test('latest rejects preview suffixes without relying on upstream release flags and orders numeric fixes', () => {
  const base = pkg('1','8.5.0');
  for (const label of ['8.6.0rc10','v8.6.0_rc10','8.6.0 Beta 10','DLSS 5 v8.6.0-preview.4',
    '8.6.0-alpha','8.6.0.dev9','8.6.0-nightly','8.6.0-snapshot','8.6.0-b.2']) {
    assert.equal(resolve(view([base,pkg('2',label)])).planned.packageId,base.id,label);
    assert.equal(resolve(view([pkg('2',label)])).unavailable,true,label);
    const builds = [{version:base.version},{version:label}];
    assert.equal(policy.resolveOptiScalerVersion({policy:latest,builds}).planned.version,base.version,label);
  }
  const prerelease = pkg('2','8.6.0-patch1',{prerelease:true});
  assert.equal(resolve(view([base,prerelease])).planned.packageId,base.id);
  assert.equal(resolve(view([base,pkg('3','8.6.0-PreSR')])).planned.packageId,id('3'));
  assert.ok(policy.compareVersionStrings('DLSS 5 v0.10.17','v0.10.18') < 0);
  assert.ok(policy.compareVersionStrings('0.4.3-bugfix10','0.4.3-bugfix2') > 0);
  assert.ok(policy.compareVersionStrings('0.4.3+rtxfg.1.hf4','0.4.3+rtxfg.1.hf2') > 0);
  assert.ok(policy.compareVersionStrings('B20','FG-V.B9') > 0);
  assert.equal(policy.compareVersionStrings('310.8.0.0','310.8'),0);
});

test('a candidate follows its digest-bound identity across preparation and does not silently bind another archive of the same version',()=>{
  const original=candidate('a','3.9.0');
  const choice={mode:'pinned',candidateId:original.id};
  const first=resolve(view([], [original]),choice);
  assert.equal(first.needsDownload.dependency,'library:'+original.id);
  assert.equal(first.alreadyInstalled,false,'matching display version with a different digest');
  const wrong=candidate('b','3.9.0');
  assert.equal(resolve(view([],[wrong]),choice).unavailable,true);
  const ready=view([pkg('a','3.9.0')],[{...original,cachedPackageId:id('a')}]);
  assert.equal(resolve(ready,choice).planned.packageId,id('a'));
  const match={...row,sha256:id('a')};
  assert.equal(resolve(ready,choice,[match]).alreadyInstalled,true);
  assert.equal(resolve(ready,choice,[match,row]).alreadyInstalled,false);
  assert.equal(resolve(ready,choice,[match]).needsDownload,null);
  const pack={id:'sr',component,files:[{path:'bin/'+name,sha256:id('a')}],version:'3.10.0',compatibility:supported};
  const byPack={mode:'pinned',packId:pack.id};
  assert.equal(resolve(view([],[],[],[pack]),byPack).needsDownload.dependency,'runtime:sr');
  assert.equal(resolve(view(ready.packages,[],[],[{...pack,downloaded:true,packageIds:[id('a')]}]),byPack).planned.packageId,id('a'));
});

test('version links and installed readings distinguish x86, x64, native and externally owned copies by file',()=>{
  const x86={...row,rel:'Win32/'+name,bitness:32,version:'99.0',sha256:id('f')};
  const x64={...row,rel:'Win64/'+name};
  const foreign={...row,rel:'External/'+name,externalOwner:'Other tool'};
  const rows=[x86,x64,foreign];
  for (const lib of [
    view([pkg('1','3.9.0')]),
    view([],[candidate('1','3.9.0')]),
    view([],[],[],[{id:'sr64',component,name:'SR',version:'3.9.0',compatibility:supported,
      files:[{path:'plugin/'+name,sha256:row.sha256,bitness:64}]}]),
  ]) {
    const resolved=resolve(lib,latest,rows);
    assert.equal(resolved.installed.version,'3.9.0');
    assert.deepEqual(resolved.installed.rows,[x64]);
    assert.equal(resolved.alreadyInstalled,true);
    const link=versionShortcuts(resolved.options);
    assert.equal(link(x64),component);
    for (const other of [x86,foreign,{...x64,featureMismatch:true},{...x64,selectionTarget:false}]) {
      assert.equal(link(other),undefined);
      assert.equal(policy.optionTargetsRow(resolved.planned,other),false);
    }
  }
  const native={...x64,rel:'Native/'+name,nativeRuntimeTarget:true};
  const onlyNative=resolve(view([],[candidate('3','3.10',{compatibility:{...supported,nativeOnly:true}})]),latest,[...rows,native]);
  const shortcut=versionShortcuts(onlyNative.options);
  assert.equal(shortcut(native),component);
  assert.equal(shortcut(x64),undefined);
  assert.deepEqual(onlyNative.installed.rows,[native]);
});

test('latest model requires the actual GPU architecture and skips an incompatible higher version',()=>{
  const component='dlss-nr', rows=[row];
  const library=view([pkg('1','3',{component,modelRequirements:{architectures:['86']}}),
    pkg('2','10',{component,modelRequirements:{architectures:['89']}}),pkg('3','21',{component})]);
  const pick=gpu=>policy.resolveReplaceableVersion({component,library,rows,policy:latest,...gpu});
  assert.equal(pick({}).unavailable,true);
  assert.equal(pick({gpuSm:'86'}).planned.packageId,id('1'));
  assert.equal(pick({gpuSm:'89',nvidiaPresent:false}).unavailable,true);
});

test('engine picker requires the selected route capabilities and a verified complete scene input package on RTX',()=>{
  const component='mfg-universal';
  const engine=(version,capabilities,extra={})=>({compatible:true,verified:true,version,capabilities,...extra});
  const library=view([pkg('1','1.7.2',{component,engine:engine('1.7.2',{xeMfgStreamline:true},{recommended:true})}),
    pkg('2','1.8.1',{component,engine:engine('1.8.1',{sceneFeed:true})})],[
    candidate('3','1.8.0',{component,engine:engine('1.8.0',{sceneFeed:true,sceneFeedStreamline:true})}),
    candidate('4','1.9.0',{component,engine:engine('1.9.0',{sceneFeed:true,sceneFeedStreamline:true},{verified:false})})
  ]);
  const pick=(options={})=>policy.resolveEngineVersion({component,library,policy:latest,...options});
  assert.equal(pick({xeMfg:true}).planned.version,'1.7.2');
  assert.equal(pick({sceneFeed:true}).planned.version,'1.8.1');
  const rtx=pick({sceneFeed:true,requireStreamline:true});
  assert.equal(rtx.planned.version,'1.8.0');
  assert.equal(rtx.needsDownload.dependency,'library:'+id('3'));
  assert.equal(pick({policy:recommended,sceneFeed:true}).unavailable,true);
  assert.equal(pick({policy:recommended}).planned.version,'1.7.2');
  assert.equal(pick().hasChange,false);
  assert.equal(pick({current:{version:'1.7.2'}}).hasUpdate,true);
});

test('OptiScaler keeps the recommended build, distinct localized pins and the original channel for equal upstream versions',()=>{
  const builds=[{version:'0.2.0-patch1',cached:true},
    {version:'0.10.17+rtxfg',upstreamVersion:'0.10.17',cached:true,channel:'localized'},
    {version:'0.10.17',upstreamVersion:'0.10.17',cached:false,channel:'original'}];
  const pick=(choice,installedVersion)=>policy.resolveOptiScalerVersion({policy:choice,builds,installedVersion});
  assert.equal(pick(recommended).planned.buildVersion,'0.2.0-patch1');
  assert.equal(pick(latest).needsDownload.dependency,'optiscaler:0.10.17');
  assert.equal(pick(latest).availableUpdate,null);
  assert.equal(pick(latest,'0.10.16').hasUpdate,true);
  assert.equal(pick({mode:'pinned',buildVersion:'0.10.17+rtxfg'}).needsDownload,null);
  assert.equal(pick({mode:'pinned',buildVersion:'gone'}).unavailable,true);
});

test('batch updates respect pending game pins and never substitute a different package for an uncached choice',()=>{
  const packages=[pkg('1','3.9'),pkg('2','3.10')];
  const list=choice=>recommendedSelectionForGame({profile:()=>({selected:{},policies:{[component]:choice}})},'unused',packages,[row]);
  assert.equal(list(pin(id('1')))[component],id('1'));
  assert.equal(list(pin(id('3')))[component],undefined);
  assert.equal(list({mode:'pinned',candidateId:id('a')})[component],undefined);
  assert.equal(list(latest)[component],undefined);
});
