'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createPreset,parsePreset,encodePreset,MAX_PRESET_BYTES} = require('../src/core/preset-contract');
const {comparePreset,describeBuilds} = require('../src/core/preset-builds');

const sha = 'a'.repeat(64), other = 'b'.repeat(64);
const model = {id:'model-v1',component:'dlss-nr',version:'310.8.0',present:true,
  source:'D:/user/private',releaseUrl:'https://example.invalid/?token=private',
  files:[{rel:'nvngx_dlssnr.dll',sha256:sha},{rel:'local-settings.ini',sha256:other}]};
const library = {ok:true,packages:[model],runtimePacks:[]};
const preset = createPreset({name:'Game preset',gameName:'Test',route:'native',
  settings:{components:{'dlss-nr':model.id},componentsComplete:true}});
const build = describeBuilds(preset,library);
const compare = (entry,source=build)=>comparePreset(source,{...library,packages:[entry]})[0].state;

test('presets store only portable build evidence and retain the old v1 format',()=>{
  assert.equal(build.version,1);
  assert.deepEqual(build.settings,preset.settings);
  assert.deepEqual(build.builds,[{kind:'package',component:'dlss-nr',packageId:model.id,version:model.version,
    files:[{name:'nvngx_dlssnr.dll',sha256:sha}]}]);
  const encoded=JSON.stringify(build);
  assert.doesNotMatch(encoded,/private|settings\.ini|source|token|checkedAt|D:\//);
  assert.deepEqual(parsePreset(encoded),build);
  assert.equal(compare(model),'match');
  assert.equal(compare(model,preset),'unknown');
  assert.equal(comparePreset(preset,undefined)[0].state,'unknown');
  assert.equal(compare({...model,present:false}),'missing');
});

test('a version number, different package, unmatched file or unverified digest cannot establish equality',()=>{
  assert.equal(compare({...model,id:'another-package'}),'different-package');
  assert.equal(compare({...model,files:[{rel:'nvngx_dlssnr.dll',sha256:other}]}),'different-files');
  assert.equal(compare({...model,files:[{rel:'model.zip',sha256:sha}]}),'unknown');
  assert.equal(compare({...model,files:[{rel:'nvngx_dlss.dll',sha256:sha}]}),'unknown');
  assert.equal(compare({...model,files:[{rel:'nvngx_dlssnr.dll',sha256:'unknown'}]}),'unknown');
  assert.equal(compare({...model,files:[{rel:'NVNGX_DLSSNR.DLL',sha256:sha.toUpperCase()}]}),'match');
  const variants={...library,packages:[{...model,id:'translation'},model]};
  const old=JSON.stringify(build);
  const [exact,reset]=comparePreset(build,variants,{'dlss-sr':'locally-pinned','dlss-nr':'translation'});
  assert.equal(exact.state,'match');
  assert.equal(exact.local.packageId,model.id);
  assert.equal(reset.state,'default');
  assert.equal(JSON.stringify(build),old);
});

test('build metadata cannot inject new selections, private paths, repeated files or invalid digests',()=>{
  const item=build.builds[0], read=builds=>parsePreset(JSON.stringify({...preset,builds}));
  for(const invalid of [[item,item],[{...item,kind:'runtime'}],[{...item,component:'dlss-sr'}],
    [{...item,packageId:'other'}],[{...item,version:'C:\\Downloads\\12'}],
    [{...item,files:[...item.files,...item.files]}],[{...item,files:[{name:'dir/test.dll',sha256:sha}]}],
    [{...item,files:[{name:'test.dll',sha256:'a'}]}],null,{}]) assert.throws(()=>read(invalid),/预设组件信息无效/);
  assert.deepEqual(read([{...item,token:'private',localDir:'D:/secret',checkedAt:150,files:[{...item.files[0],log:'secret'}]}]),build);
});

test('runtime build identifiers, recommended engines and archive fingerprints stay separate from DLLs',()=>{
  const input=createPreset({name:'SM',gameName:'Test',route:'sm86',settings:{graphics:{buildId:'sm86'}}});
  const pack={component:'sm86',id:'sm86',version:'0.4.3',stored:true,sha256:sha,
    files:[{path:'win64/runtime.dll',sha256:other},{path:'win32/runtime.dll',sha256:sha}]};
  const catalog={...library,runtimePacks:[pack]};
  const exported=describeBuilds(input,catalog);
  assert.equal(exported.builds[0].files,undefined);
  assert.equal(exported.builds[0].archiveSha256,sha);
  assert.equal(comparePreset(exported,catalog)[0].state,'match');
  assert.equal(comparePreset(exported,{...library,runtimePacks:[{...pack,sha256:other}]})[0].state,'different-files');
  const engines=createPreset({name:'Xe',gameName:'Test',route:'xemfg',settings:{graphics:{mfgPackageId:'',intelPackageId:'intel'}}});
  assert.deepEqual(comparePreset(engines,library).map(r=>[r.wanted.component,r.state]),
    [['mfg-universal','default'],['xemfg-intel','missing']]);
});

test('large portable presets round-trip within the byte cap, even when formatted JSON would not',()=>{
  const components={}, builds=[];
  for(let i=0;i<32;i++){
    const component='component'+i, packageId='chosen'+i;
    components[component]=packageId;
    builds.push({component,packageId,kind:'package',files:Array.from({length:24},(_,n)=>({
      name:'plugin'+n+'x'.repeat(72)+'.dll',sha256:sha
    }))});
  }
  const many=createPreset({name:'多组件',gameName:'测试',route:'native',settings:{components},builds});
  assert.ok(Buffer.byteLength(JSON.stringify(many,null,2))>MAX_PRESET_BYTES);
  const encoded=encodePreset(many);
  assert.ok(Buffer.byteLength(encoded)<=MAX_PRESET_BYTES);
  assert.deepEqual(parsePreset(encoded),many);
  const oversized=JSON.stringify({...preset,ignored:'测'.repeat(60000)});
  assert.throws(()=>parsePreset(oversized),/大小限制/);
  assert.throws(()=>encodePreset(JSON.parse(oversized)),/大小限制/);
  assert.throws(()=>createPreset({...preset,settings:{components:{'dlss-nr':'github_pat_'+'a'.repeat(32)}}}),/参数无效/);
});
