import assert from 'node:assert/strict';
import test from 'node:test';
import definitions from '../src/core/component-definitions.js';
import { componentSpec } from '../ui/src/features/componentSpecs.ts';
import { componentForFile, deployedProvider, matchingBuilds, relatedComponent } from '../ui/src/features/componentReferences.ts';
import { diskFileStatus, fileDrift, fileTargets, sameDigest, versionShortcuts } from '../ui/src/features/fileTargets.ts';
import { buildPipelineGroups, groupDiskFiles } from '../ui/src/features/pipelineFiles.ts';

test('every published and internal component has a distinct technical description', () => {
  const summaries = new Set();
  for (const [id, {name}] of Object.entries(definitions.DEFINITIONS)) {
    const spec = componentSpec(id);
    assert.ok(spec, id);
    for (const field of ['role','summary','purpose','input','dependencies','scope','relatedLabel']) {
      assert.ok(spec[field]?.trim(), id + '.' + field);
    }
    assert.ok(componentSpec(relatedComponent(id)), 'unknown related component for '+id);
    assert.notEqual(relatedComponent(id),id);
    assert.notEqual(spec.summary, name);
    assert.notEqual(spec.purpose, name);
    assert.ok(!summaries.has(spec.summary), id);
    summaries.add(spec.summary);
  }
  assert.match(componentSpec('anr').summary,/自带 OptiScaler/);
  assert.match(componentSpec('anr-addon').summary,/复用已有 OptiScaler/);
  assert.match(componentSpec('anr-addon').dependencies,/OptiScaler\.ini/);
  assert.match(componentSpec('anr-addon').relatedLabel,/完整包/);
  assert.match(componentSpec('anr').relatedLabel,/附加包/);
  assert.doesNotMatch(JSON.stringify(componentSpec('xemfg-intel')), /\d+\.\d+\.\d+/);
  assert.notEqual(componentSpec('sm86').role,componentSpec('sm86-delta').role);
  assert.match(componentSpec('localization').summary,/F7/);
  assert.match(componentSpec('localization').dependencies,/dlss5-zh-cn\.addon32/);
  assert.match(componentSpec('overlay').dependencies,/保持 NeuralFrame 在后台运行/);
  assert.match(componentSpec('overlay').scope,/F8/);
  assert.doesNotMatch(componentSpec('overlay').scope,/F7/);
  assert.equal(componentSpec('new-unreviewed-component'),undefined);
});

const name = 'nvngx_dlss.dll';
const disk = {name, rel:'Plugins\\'+name, present:true, bitness:64, selectionTarget:true, version:'3.1', sha256:'ab'.repeat(32)};
function pkg(id, extras={}) {
  return {id, component:'dlss-sr', version:'3.1', source:id, present:true, compatibility:{ready:true},
    files:[{rel:name.toUpperCase(),version:'3.1',bitness:64,sha256:'cd'.repeat(32)}], ...extras};
}
test('every distinctive catalog file has a component reference, including the legacy universal plug-in', () => {
  for (const [id, component] of Object.entries(definitions.DEFINITIONS)) {
    for (const name of component.files) {
      if (name === 'winmm.dll' || name.endsWith('.txt')) continue;
      assert.equal(componentForFile({name}),id,name);
    }
  }
  assert.equal(componentForFile({name:'RTXMFG.dll'}),'mfg-universal');
  assert.equal(componentForFile({name:'winmm.dll',proxyRoute:'feeder'}),'preloader');
});

test('game links require distinctive files and never use a version string as a fingerprint', () => {
  assert.equal(componentForFile(disk),'dlss-sr');
  assert.equal(componentForFile({...disk,featureMismatch:true}),undefined);
  for (const name of ['dxgi.dll','winmm.dll','version.dll','constructor']) assert.equal(componentForFile({name}),undefined);
  assert.equal(componentForFile({name:'version.dll',proxyRoute:'sm86-delta'}),'sm86-delta');
  assert.equal(componentForFile({name:'nvngx_dlssg.dll',routeSha256:disk.sha256}),undefined);
  const rows=[
    {packages:[pkg('first')],releases:[]},
    {packages:[],pack:{files:[{sha256:disk.sha256}]},releases:[]},
    {packages:[],releases:[{sha256:disk.sha256}]},
  ];
  assert.deepEqual(matchingBuilds(rows,disk.sha256.toUpperCase()),rows.slice(1));
  assert.deepEqual(matchingBuilds(rows,disk.version),[]);
  assert.deepEqual(matchingBuilds(rows,disk.sha256.slice(0,12)),[]);
});

test('provider links follow the installed host, distinguish add-ons, and reject unknown routes', () => {
  const mfg = {currentConfig:{installed:true, backend:'renodx-mfgunlock', version:'1.0.8'}};
  assert.equal(deployedProvider({mfg}).component,'mfg-renodx');
  for (const [route,id] of [['xemfg-optiscaler','mfg-universal'],['optifg','optiscaler'],['anr-addon','anr-addon'],['sm86-delta','sm86-delta']]) {
    const graphicsRoute={route,filesPresent:true,providerVersion:'1.2'};
    assert.equal(deployedProvider({graphicsRoute,mfg}).component,id);
    assert.equal(deployedProvider({graphicsRoute,mfg}).version,'1.2');
    assert.equal(deployedProvider({graphicsRoute:{...graphicsRoute,filesPresent:false},mfg}),undefined);
  }
  assert.equal(deployedProvider({graphicsRoute:{route:'unknown'},mfg}),undefined);
  const disabled={...mfg.currentConfig,installed:false,mode:'off'};
  assert.equal(deployedProvider({mfg:{currentConfig:disabled}}).component,'mfg-renodx');
  assert.equal(deployedProvider({mfg:{currentConfig:{...disabled,backend:'mfg-unlocker-asi'}}}).component,'mfg-universal');
  assert.equal(deployedProvider({mfg:{currentConfig:{...disabled,backend:null}}}),undefined);
});

test('package selection resolves by architecture and deployment scope, independent of source lookup', () => {
  const native = pkg('native',{compatibility:{ready:true,nativeOnly:true}});
  const original = pkg('original',{files:[{...native.files[0],sha256:disk.sha256.toUpperCase()}]});
  const duplicate = {...original,id:'second',source:'second'};
  const selected = {'dlss-sr':'native'};
  const {target,matchingSources} = fileTargets([original,native,duplicate,{...duplicate,source:'missing',present:false}],selected,selected,{});
  assert.equal(target(disk).choice,undefined);
  const eligible={...disk,nativeRuntimeTarget:true};
  assert.equal(target(eligible).selected.sha256,native.files[0].sha256);
  assert.equal(target(eligible).choice.pending,true);
  assert.equal(target({...eligible,bitness:32}).mismatch,true);
  for(const flags of [{featureMismatch:true},{externalOwner:'Other'},{selectionTarget:false},{present:false}]) {
    assert.deepEqual(target({...eligible,...flags}),{});
  }
  assert.deepEqual([...matchingSources(disk)],['original','second']);
  assert.equal(matchingSources({...disk,present:false}),undefined);
  assert.equal(matchingSources({...disk,sha256:undefined}),undefined);
  assert.equal(matchingSources({...disk,name:'renamed.dll'}),undefined);
  assert.equal(matchingSources({...disk,bitness:32}),undefined);
  assert.equal(matchingSources({...disk,featureMismatch:true}),undefined);
});

test('pending version choices do not change disk evidence, and lock or hash drift wins over a source match', () => {
  const existing = {...disk,source:'现有文件，来源未记录',recordedVersion:disk.version};
  const pending = {'dlss-sr':'next'};
  const target = pkg('next');
  for (const choice of [{}, pending]) {
    const {matchingSources} = fileTargets([target],choice,choice,{});
    assert.equal(diskFileStatus(existing, matchingSources(existing)).tone, 'unconfirmed');
  }
  const matched = new Set(['original']);
  assert.equal(diskFileStatus(existing, matched).tone, 'ok');
  assert.equal(diskFileStatus({...existing,lockState:'drift'}, matched).label, '偏离锁定');
  assert.equal(diskFileStatus({...existing,routeSha256:target.files[0].sha256},matched).label, '指纹已变化');
  assert.equal(diskFileStatus({...existing,featureMismatch:true},matched).tone, 'danger');
  assert.equal(diskFileStatus({...existing,present:false},matched).label, '文件缺失');
});

test('clearing a saved override has no replacement binary and does not imply a mismatched file', () => {
  const original = pkg('original'), saved = {'dlss-sr':'original'};
  const {target} = fileTargets([original],{}, {'dlss-sr':''},saved);
  assert.equal(target(disk).choice.clearing,true);
  assert.equal(target(disk).selected,undefined);
  assert.equal(target({...disk,bitness:32}).choice,undefined);
  assert.equal(fileTargets([original],saved,{},saved).target(disk).choice.pending,false);
  assert.equal(fileTargets([{...original,present:false}],saved,{},saved).target(disk).selected,undefined);
});

test('version shortcuts are scoped to a known eligible file and never infer ownership from a proxy', () => {
  const choose = versionShortcuts([pkg('original')]);
  assert.equal(choose(disk), 'dlss-sr');
  for (const patch of [{present:false}, {selectionTarget:false}, {featureMismatch:true}, {externalOwner:'external'}, {bitness:32}, {bitness:null}])
    assert.equal(choose({...disk,...patch}), undefined);
  const native = versionShortcuts([pkg('native',{compatibility:{ready:true,nativeOnly:true}})]);
  assert.equal(native(disk), undefined);
  assert.equal(native({...disk,nativeRuntimeTarget:true}), 'dlss-sr');
  for (const name of ['dxgi.dll', 'version.dll', 'nvngx_dlssg.dll']) {
    const file = {...disk, name, routeSha256:disk.sha256};
    const only = versionShortcuts([pkg('proxy',{component:'dlss-fg',files:[{rel:name,bitness:64}]})]);
    assert.equal(only(file), undefined, name);
  }
});

test('file drift compares only existing digests, independent of hex casing', () => {
  assert.equal(sameDigest(disk.sha256,disk.sha256.toUpperCase()),true);
  assert.equal(sameDigest(disk.sha256,'ff'.repeat(32)),false);
  assert.equal(sameDigest(undefined,undefined),undefined);
  assert.equal(sameDigest('',disk.sha256),undefined);
  assert.equal(fileDrift(disk),false);
  assert.equal(fileDrift({...disk,receiptSha256:disk.sha256.toUpperCase()}),false);
  assert.equal(fileDrift({...disk,receiptSha256:disk.sha256,routeSha256:'ef'.repeat(32)}),true);
  assert.equal(fileDrift({...disk,receiptSha256:'ef'.repeat(32),routeSha256:disk.sha256}),true);
  assert.equal(fileDrift({...disk,receiptSha256:disk.sha256,routeSha256:disk.sha256.toUpperCase()}),false);
  assert.equal(fileDrift({...disk,routeSha256:'ef'.repeat(32)}),true);
  assert.equal(fileDrift({...disk,receiptSha256:'ef'.repeat(32),present:false}),false);
  assert.equal(fileDrift({...disk,receiptSha256:'ef'.repeat(32),sha256:undefined}),false);
});

test('disk groups retain missing files and all copies while the runtime pipeline uses present files', () => {
  const host={name:'ReShade64.dll',rel:'ReShade64.dll',present:true};
  const shared={...host,rel:'C:\\shared\\ReShade64.dll',scope:'shared'};
  const missing={name:'example.ini',rel:'example.ini',present:false,category:'配置'};
  const anonymous={name:'dxgi.dll',rel:'dxgi.dll',present:true,proxyRoute:'optiscaler'};
  const rows=[disk,host,shared,missing,anonymous];
  const groups=groupDiskFiles(rows);
  assert.deepEqual(groups.find(item=>item.label==='多处同名文件').files[0][1],[host,shared]);
  assert.equal(groups.flatMap(g=>g.files.flatMap(([,files])=>files)).length,rows.length);
  const pipeline=buildPipelineGroups(rows,{installedRoute:'native'});
  assert.equal(pipeline[0].label,'叠加层与宿主');
  assert.equal(pipeline.at(-1).label,'跨游戏共享组件');
  assert.deepEqual(pipeline.find(g=>g.label==='XeMFG / OptiScaler').present,[anonymous]);
  assert.equal(pipeline.flatMap(g=>g.present).length,4);
});
