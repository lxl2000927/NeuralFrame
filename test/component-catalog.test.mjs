import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogAdditionResolver, catalogSearchIndex, groupLibrary, latestSourceAdditions, updateReadiness, modelEligibility, filterLibrary, emptyFilters, applicationState, applicationVerdict, localState, versionSourceDetails, sourceRoles, buildLabel, versionProjectEvidence, versionSources, versionAcquisition } from '../ui/src/features/libraryCatalog.ts';

const ready = {kind:'selectable',ready:true,label:'',reason:''};
const library = (runtimePacks, packages) => ({definitions:{},runtimePacks,packages});
const local = (id, component='dlss-nr', present=true) => ({id,component,version:'SF-v2',present,source:id,compatibility:ready});

test('an intact pack retained across a catalog update is offered as cached before the new view is prepared',()=>{
  const row={pack:{component:'sm86',id:'sm86-042-stock',downloaded:false,stored:true},packages:[],releases:[]};
  assert.equal(localState(row),'cached');
  assert.equal(versionAcquisition(row).cached,true);
  row.pack.stored=false;
  assert.notEqual(localState(row),'cached');
  assert.equal(versionAcquisition(row).cached,false);
});

test('a release awaiting full bundle verification keeps its own status beside a matching cached DLL set',()=>{
  const pkg={...local('stored','feeder'),compatibility:{kind:'route',assessment:'route',gameSelectable:true}};
  const pack={component:'feeder',id:'paired',version:'1.19.0',packageIds:[pkg.id],compatibility:pkg.compatibility};
  const release={component:'feeder',id:'repacked',name:'future.zip',sha256:'a',downloadable:true,cachedPackageId:pkg.id,
    compatibility:{kind:'pending',assessment:'verify',patchCheck:true}};
  const rows=groupLibrary(library([pack],[pkg]),[release])[0].versions;
  assert.equal(rows.length,2);
  assert.equal(updateReadiness(rows.find(row=>row.pack),null),'游戏页可选');
  assert.equal(updateReadiness(rows.find(row=>row.releases.length),null),'待核验兼容性');
});

test('a patch moves from automatic verification to selectable or a specific pending reason',()=>{
  const release={id:'patch',component:'optiscaler',tag:'payloads',name:'opti.zip',sha256:'a',downloadable:true,
    compatibility:{kind:'pending',assessment:'verify',patchCheck:true,reason:'检查文件与依赖'}};
  const state=(packages,row)=>groupLibrary(library([],packages),[row])[0].versions[0];
  assert.equal(updateReadiness(state([],release),null),'下载后自动核验');
  const imported={...local('cached','optiscaler'),compatibility:{kind:'route',assessment:'route-version'}};
  const cached={...release,cachedPackageId:imported.id};
  assert.equal(updateReadiness(state([imported],cached),null),'待核验兼容性');
  const denied={kind:'pending',assessment:'unsupported',patchCheck:true,reason:'配套运行库有变化'};
  const verdict=applicationVerdict(state([imported],{...cached,compatibility:denied}),null);
  assert.equal(verdict.label,'待适配'); assert.equal(verdict.reason,denied.reason);
  const approved={kind:'route',assessment:'route',gameSelectable:true};
  assert.equal(updateReadiness(state([{...imported,compatibility:approved}],{...cached,compatibility:approved}),null),'游戏页可选');
});
test('a cached file shared by an unchecked and an approved release keeps both verdicts in either discovery order',()=>{
  const pkg={...local('cached','renodx-nr'),compatibility:{...ready,gameSelectable:true}};
  const release={component:pkg.component,cachedPackageId:pkg.id,provider:'renodx',repo:'rhi/repo',downloadable:true};
  const ok={...release,id:'verified',tag:'v1',sha256:'a',compatibility:{...pkg.compatibility,patchCheck:true}};
  const pending={...release,id:'new',tag:'v2',sha256:'b',requiresArchiveDownload:true,compatibility:{kind:'pending',assessment:'verify',patchCheck:true}};
  const sameArchive={...pending,sha256:ok.sha256};
  for (const releases of [[pending,ok],[ok,pending],[sameArchive,ok],[ok,sameArchive]]) {
    const groups=groupLibrary(library([],[pkg]),releases);
    assert.equal(groups[0].versions.length,2);
    const valid=groups[0].versions.find(row=>row.releases.includes(ok));
    const unverified=groups[0].versions.find(row=>row.releases.some(r=>r.id===pending.id));
    assert.equal(applicationState(valid,null),'selectable');assert.equal(applicationState(unverified,null),'verify');
    assert.equal(versionAcquisition(unverified).cached,false);assert.equal(versionAcquisition(valid).cached,true);
    assert.equal(localState(unverified),'missing');assert.equal(updateReadiness(unverified,null),'下载后自动核验');
  }
  const pendingOnly=groupLibrary(library([],[pkg]),[pending])[0].versions;
  assert.ok(pendingOnly.some(row=>row.packages.includes(pkg) && applicationState(row,null)==='selectable'));
});

test('release notifications and repeated checks resolve the correct build and actual local availability',()=>{
  const build={id:'new',component:'sm86',name:'new.zip',repo:'upstream/host',provider:'sm86',tag:'0.4.3',sha256:'abc',
    compatibility:{kind:'route',assessment:'route',gameSelectable:true},downloadable:true,publishedAt:'2026-12-01'};
  const unknown={...build,id:'unknown',sha256:'def',provider:'sm86-complete',repo:'vendor/host',compatibility:{kind:'route',assessment:'route-version'}};
  const rows=[{...build,id:'old',tag:'0.4.2',publishedAt:'2026-11-01'},build,unknown,{...build,stale:true,id:'stale',tag:'99',publishedAt:'2027-01-01'}];
  const items=latestSourceAdditions(rows);
  assert.deepEqual(items.map(x=>[x.repo,x.tag]),[['upstream/host','0.4.3'],['vendor/host','0.4.3']]);
  const resolve=catalogAdditionResolver(groupLibrary(library([],[]),rows));
  assert.deepEqual(items.map(x=>updateReadiness(resolve(x).row,null)),['下载后可在游戏页选择','待适配']);
  const cached={...resolve(items[0]).row,pack:{id:'pack',sha256:'abc',downloaded:false},packages:[{id:'zip',present:true}],releases:[{...build,cachedPackageId:'zip'}]};
  assert.equal(updateReadiness(cached,null),'游戏页可选');
  assert.equal(versionAcquisition(cached).cached,true);
  assert.equal(updateReadiness({...cached,packages:[{id:'zip',present:false}]},null),'文件异常 · 需修复');
});

test('recent discoveries locate their own release inside bundled and merged rows', () => {
  const pack={id:'paired',component:'dlss-nr',version:'SF-v2'};
  const model={component:'dlss-nr',repo:'Owner/Models',tag:'v4',version:'4',provider:'smartergamers-nr',sha256:'a',pairedPackId:'paired'};
  const releases=[
    {...model,id:'first',name:'nvngx_dlssnr_aa.zip'},
    {...model,id:'second',name:'nvngx_dlssnr_bb.zip'},
    {...model,id:'other',repo:'Owner/Other',sha256:'b',name:'nvngx_dlssnr_aa.zip',pairedPackId:undefined},
  ];
  const data=library([pack],[]);
  const groups=groupLibrary(data,releases);
  const resolve=catalogAdditionResolver(groups);
  const snapshot={component:'dlss-nr',repo:'owner/models',tag:'v4',version:'4',assetName:'nvngx_dlssnr_bb.zip'};
  const target=resolve(snapshot);
  assert.equal(target.row.pack,pack);
  assert.deepEqual(target.releases.map(row=>row.id),['second']);
  assert.equal(resolve({...snapshot,assetName:'missing.zip'}),null);
  assert.equal(resolve({...snapshot,tag:'v3'}),null);
  assert.equal(filterLibrary(groups,data,{...emptyFilters,query:'4'},'89')[0].versions[0],target.row);
});

test('discovery lookup survives a repack of a fixed-tag build but never jumps to a different build or ambiguous files', () => {
  const first={component:'sm86-delta',repo:'pandaligx/RTX-FG-Manager',tag:'payloads',version:'0.4.2+rtxfg.3',
    provider:'sm86-delta',name:'rtxfg-0.4.2-dx12-vulkan-r3-complete-aaa.zip',id:'a',sha256:'a'};
  const next={...first,id:'b',sha256:'b',name:'rtxfg-0.4.2-dx12-vulkan-r3-complete-bbb.zip'};
  const newer={...next,id:'c',sha256:'c',version:'0.4.2+rtxfg.4'};
  const tag={id:'tag',component:'reshade',repo:'crosire/reshade',tag:'v6',version:'6',name:'',releaseOnly:true,provider:'reshade'};
  const data=library([],[]);
  const item={component:first.component,repo:first.repo,tag:first.tag,version:first.version,assetName:first.name};
  const resolve=catalogAdditionResolver(groupLibrary(data,[next,newer,tag]));
  assert.equal(resolve(item).releases[0],next);
  assert.equal(resolve({...item,version:'0.4.1'}),null);
  assert.equal(resolve({...tag}).releases[0],tag);
  assert.equal(catalogAdditionResolver(groupLibrary(data,[next,newer,tag],true))(item),null);
  const ambiguous=catalogAdditionResolver(groupLibrary(data,[first,next]));
  assert.equal(ambiguous(item).releases[0],first);
  assert.equal(ambiguous({...item,assetName:'rtxfg-old.zip'}),null);
});

test('the three bundled components never prompt for a separate download or a manual import',()=>{
  for (const component of ['preloader','localization','overlay']) {
    const pkg=local(component,component);
    const row={id:component,packages:[pkg],releases:[],compatibility:{kind:'internal',ready:false}};
    assert.deepEqual(versionAcquisition(row),{cached:true,candidate:undefined,disabled:true,notice:'随软件维护，无需单独下载。'});
    assert.equal(applicationVerdict(row,null).state,'internal');
    row.releases.push({component,id:'unexpected',downloadable:true});
    pkg.present=false;
    const action=versionAcquisition(row),info=applicationVerdict(row,null);
    assert.ok(action.disabled && !action.cached && !action.candidate);
    assert.equal(info.next,action.notice);
    assert.match(info.next,/修复.*NeuralFrame/);
    assert.doesNotMatch(info.next,/下载|导入/);
  }
});
test('an intact local-only record shows its file evidence and requests reimport only when damaged',()=>{
  const pkg=local('imported','dlss-sr');
  const row={id:pkg.id,packages:[pkg],releases:[],compatibility:ready};
  assert.match(versionAcquisition(row).notice,/指纹/);
  assert.doesNotMatch(versionAcquisition(row).notice,/重新导入/);
  pkg.present=false;
  assert.match(versionAcquisition(row).notice,/重新导入/);
});
test('acquisition can verify an offline cached release even when another same-file release is not downloadable',()=>{
  const cached=local('cached');
  const row={id:'same-file',packages:[cached],releases:[
    {id:'invalid',downloadable:false,sha256:'a'.repeat(64),size:0},
    {id:'offline',downloadable:true,stale:true,cachedPackageId:cached.id},
  ]};
  const result=versionAcquisition(row);
  assert.equal(result.candidate.id,'offline');assert.equal(result.cached,true);assert.equal(result.disabled,false);
  assert.match(result.notice,/校验/);
  cached.present=false;
  assert.equal(versionAcquisition(row).disabled,false);assert.match(versionAcquisition(row).notice,/SHA-256/);
  row.releases=[{id:'unverified',downloadable:false}];
  assert.match(versionAcquisition(row).notice,/SHA-256/);
  row.compatibility={kind:'pending',ready:false,assessment:'verify'};
  assert.match(applicationVerdict(row,'89').next,/SHA-256/,'the next step must not tell the user to click a blocked download');
  row.pack={downloaded:false};
  assert.equal(versionAcquisition(row).disabled,false,'a pinned route pack is independent of a failed optional update source');
});

test('collapsed lists feature the adapted upstream release without hiding any old builds',()=>{
  const old={component:'sm86',id:'sm86'}, upstream={...old,id:'sm86-043-bugfix2-stock'};
  const host={component:'optiscaler',id:'xemfg-opti-host'};
  const next={component:'optiscaler',provider:'shyvortex-presr',id:'future',downloadable:true};
  const supported={...next,id:'known',compatibility:{gameSelectable:true}};
  const groups=groupLibrary(library([old,host,upstream],[]),[next,supported]);
  assert.deepEqual(groups[0].versions.map(v=>v.pack.id),[upstream.id,old.id]);
  assert.deepEqual(groups[1].versions.map(v=>v.id),['release:known','runtime:xemfg-opti-host','release:future']);
  assert.equal(groupLibrary(library([host],[]),[{...supported,stale:true}])[0].versions[0].pack,host);
});

test('same version number keeps the original project, custom publisher and source evidence distinct',()=>{
  const upstream='ShyVortex/OptiScaler-NR-PreSR-MFG',custom='pandaligx/RTX-FG-Manager';
  const make=repo=>({id:repo,packages:[],releases:[{repo,component:'optiscaler',version:'0.10.10',downloadable:true,
    releaseUrl:'https://github.com/'+repo+'/releases/tag/'+(repo===custom?'payloads':'v0.10.10')}]});
  const stock=make(upstream), translated=make(custom);
  assert.equal(buildLabel(stock),'作者发布');
  assert.equal(buildLabel(translated),'中文构建');
  assert.deepEqual(versionSources(stock),[upstream]);
  assert.deepEqual(sourceRoles(translated).map(d=>d.role),['上游项目','定制与分发']);
  assert.equal(sourceRoles(translated)[1].source.url,translated.releases[0].releaseUrl);
  assert(!versionProjectEvidence(stock).sources.some(s=>s.url.includes(custom)));
  assert(versionProjectEvidence(translated).sources.some(s=>s.url.includes(custom)));
  assert.equal(versionProjectEvidence(make('someone/other')).checkedAt,null);
  for (const version of ['0.10.0','0.9.97']) {
    const legacy=make(upstream);
    legacy.releases[0].version=version;
    assert.deepEqual(versionProjectEvidence(legacy).sources.map(s=>s.url),['https://github.com/'+upstream+'/releases/tag/v'+version]);
  }
  const group={component:'optiscaler',versions:[stock,translated]};
  assert.deepEqual(filterLibrary([group],library([],[]),{...emptyFilters,query:'中文构建'},'89')[0].versions,[translated]);
  assert.deepEqual(filterLibrary([group],library([],[]),{...emptyFilters,source:custom},'89')[0].versions,[translated]);
});

test('component provenance uses recorded upstreams, never the manager archive host or ingestion label',()=>{
  const upstream={name:'SmarterGamers/SmarterGamers-DLSS5-Swapper',url:'https://github.com/SmarterGamers/SmarterGamers-DLSS5-Swapper',kind:'release'};
  const pack={id:'nr',component:'dlss-nr',repository:'lxl2000927/NeuralFrame',packageIds:['cached'],upstreams:[upstream]};
  const data=library([pack],[{...local('cached'),source:'已适配组件缓存'}]);
  const groups=groupLibrary(data,[]),row=groups[0].versions[0];
  assert.deepEqual(versionSourceDetails(row),[upstream]);
  row.packages[0].source='lxl2000927/NeuralFrame';
  row.releases.push({repo:'LXL2000927/NeuralFrame'});
  assert.deepEqual(versionSources(row),[upstream.name]);
  assert.equal(filterLibrary(groups,data,{...emptyFilters,source:'lxl2000927/NeuralFrame'},'89').length,0);
  assert.equal(filterLibrary(groups,data,{...emptyFilters,source:upstream.name},'89')[0].versions[0],row);
  delete pack.upstreams;
  assert.deepEqual(versionSources(row),['组件来源未记录'],'missing provenance is not guessed from a download host');
  row.compatibility={kind:'internal',ready:false};
  assert.deepEqual(versionSources(row),['软件内置']);
});

test('RenoDX retains project and community release provenance and same-name NR sources remain distinct',()=>{
  const upstreams=[{name:'clshortfuse/renodx',kind:'project'},{name:'RankFTW/rhi-repo',kind:'release'}];
  const row={id:'plugin',pack:{upstreams},packages:[],releases:[{repo:'RankFTW/rhi-repo',releaseUrl:'https://github.com/RankFTW/rhi-repo/releases'}]};
  assert.deepEqual(versionSources(row),['clshortfuse/renodx','RankFTW/rhi-repo']);
  const rank={id:'rank',packages:[],releases:[{repo:'RankFTW/rhi-repo',tag:'SF-v2'}]};
  assert.deepEqual(versionSources(rank),['RankFTW/rhi-repo']);
});

test('groups paired, upstream and local copies only through verified fingerprint links', () => {
  const data=library([{id:'nr',component:'dlss-nr',packageIds:['smarter'],compatibility:ready}], [local('smarter'),local('rank')]);
  const releases=[{id:'a',component:'dlss-nr',tag:'SF-v2',cachedPackageId:'smarter'},
    {id:'b',component:'dlss-nr',tag:'SF-v2',cachedPackageId:'rank'}];
  const [{versions}]=groupLibrary(data,releases);
  assert.equal(versions.length,2,'equal version names from different sources must remain separate');
  assert.equal(versions[0].pack.id,'nr');
  assert.deepEqual(versions[0].releases.map(r=>r.id),['a']);
  assert.deepEqual(versions[1].packages.map(p=>p.id),['rank']);
});

test('same asset bytes across releases are one version; unknown hashes are not merged', () => {
  const candidates=['a','a',undefined,undefined].map((sha256,i)=>({id:String(i),component:'dlss-nr',sha256,tag:'same'}));
  const [{versions}]=groupLibrary(library([],[]),candidates);
  assert.equal(versions.length,3);
  assert.equal(versions[0].releases.length,2);
});

test('ReShade tags annotate the matching paired pack and keep older source-only versions distinct', () => {
  const pack={id:'reshade',component:'reshade',version:'6.8.0',downloaded:false};
  const tags=['6.8.0','5.9.2'].map(version=>({id:version,component:'reshade',provider:'reshade',
    tag:'v'+version,version,releaseOnly:true,downloadable:false}));
  const [{versions}]=groupLibrary(library([pack],[]),tags);
  assert.equal(versions.length,2);
  assert.equal(versions[0].pack,pack);
  assert.deepEqual(versions[0].releases,[tags[0]]);
  assert.equal(versionAcquisition(versions[0]).disabled,false);
  assert.equal(versionAcquisition(versions[1]).disabled,true);
  assert.match(versionAcquisition(versions[1]).notice,/源码标签/);
});

test('known upstream bytes share the paired download before anything has been downloaded', () => {
  const data=library([{id:'nr',component:'dlss-nr',packageIds:[],downloaded:false,compatibility:ready}],[]);
  const [{versions}]=groupLibrary(data,[{id:'upstream',component:'dlss-nr',pairedPackId:'nr'}]);
  assert.equal(versions.length,1);
  assert.equal(versions[0].pack.downloaded,false);
  assert.equal(versions[0].releases[0].id,'upstream');
});

test('missing cached files do not become present through a release link; models view excludes other kinds', () => {
  const data=library([], [local('missing','dlss-nr',false),local('fg','dlss-fg')]);
  const result=groupLibrary(data,[{id:'download',component:'dlss-nr',cachedPackageId:'missing'}],true);
  assert.equal(result.length,1);
  assert.equal(result[0].versions[0].packages[0].present,false);
  assert.equal(result[0].versions[0].releases[0].id,'download');
});

test('model view skips unrelated package links and release metadata before grouping', () => {
  const unrelated = {component:'dlss-fg',get id(){throw Error('unrelated component was indexed')}};
  const data=library([{id:'nr',component:'dlss-nr',packageIds:['cached']},unrelated],[unrelated,local('cached')]);
  const release={id:'update',component:'dlss-nr',cachedPackageId:'cached'};
  const [group]=groupLibrary(data,[unrelated,release],true);
  assert.equal(group.versions.length,1);
  assert.equal(group.versions[0].pack.id,'nr');
  assert.deepEqual(group.versions[0].releases,[release]);
});

test('multi-version route pack retains every linked local variant without duplicate cards', () => {
  const data=library([{id:'feeder',component:'feeder',packageIds:['117','119']}], [local('117','feeder'),local('119','feeder')]);
  const [{versions}]=groupLibrary(data,[{id:'v119',component:'feeder',cachedPackageId:'119'}]);
  assert.equal(versions.length,1);
  assert.equal(versions[0].packages.length,2);
});

test('model application hints distinguish the physical GPU, unverified catalog hints and unknown architectures', () => {
  const row={id:'nr',packages:[],releases:[{component:'dlss-nr'}],modelRequirements:{architectures:['120'],source:'catalog'}};
  assert.equal(modelEligibility(row,'89'),'catalog-incompatible');
  assert.equal(modelEligibility(row,'120'),'catalog-match');
  assert.equal(modelEligibility(row,null),'unknown');
  row.modelRequirements.source='fingerprint';
  assert.equal(modelEligibility(row,'89'),'incompatible');
  assert.equal(modelEligibility(row,'120'),'match');
  delete row.modelRequirements;
  assert.equal(modelEligibility(row,'89'),'unknown');
});

test('filters search historical versions and combine source, local state and hardware eligibility', () => {
  const data=library([], [local('smarter'),local('rank')]);
  data.definitions={'dlss-nr':{name:'NR',files:['nvngx_dlssnr.dll']}};
  const groups=groupLibrary(data,[{id:'old',component:'dlss-nr',tag:'old-310.8',name:'archive.zip',repo:'RankFTW/rhi-repo',compatibility:ready,
    modelRequirements:{architectures:['120'],source:'catalog'}}]);
  const filters={...emptyFilters,query:'NVNGX_DLSSNR.DLL 310.8',source:'RankFTW/rhi-repo',local:'missing',application:'incompatible'};
  assert.equal(filterLibrary(groups,data,filters,'89')[0].versions[0].releases[0].id,'old');
  assert.equal(filterLibrary(groups,data,filters,'120').length,0);
  assert.equal(filterLibrary(groups,data,{...filters,local:'cached'},'89').length,0);
  assert.equal(filterLibrary(groups,data,emptyFilters,'89')[0].versions.length,3);
});

test('cached is distinct from applicability; a matching GPU never overrides pending adaptation', () => {
  const row={id:'pending',packages:[{...local('p'),compatibility:{kind:'pending',ready:false}}],releases:[],
    compatibility:{kind:'pending',ready:false},modelRequirements:{architectures:['89'],source:'fingerprint'}};
  assert.equal(localState(row),'cached');
  assert.equal(applicationState(row,'89'),'unsupported');
  row.packages[0].present=false;
  assert.equal(localState(row),'damaged');
  assert.equal(applicationState(row,'89'),'repair');
  row.packages=[];
  assert.equal(localState(row),'missing');
});

test('component verdict separates acquisition, unsupported files, route versions, hardware and repair without granting readiness',()=>{
  const make=(component,compatibility,packages=[],pack)=>({id:component,packages,releases:[{component,downloadable:true}],compatibility,pack});
  const unknown=make('encore',{kind:'pending',ready:false,assessment:'verify'});
  assert.equal(applicationVerdict(unknown,'89').state,'verify');
  assert.equal(applicationVerdict(unknown,'89').downloadLabel,'下载并校验');
  const unsupported=make('encore',{kind:'pending',ready:false,assessment:'unsupported'},[local('engine','encore')]);
  assert.equal(applicationVerdict(unsupported,'89').state,'unsupported');
  assert.match(applicationVerdict(unsupported,'89').availability,/不能通过 NeuralFrame 应用/);
  assert.match(applicationVerdict(unsupported,'89').reason,/不代表原项目未验证或组件不兼容/);
  const route=make('feeder',{kind:'route',ready:false,assessment:'route-version'});
  assert.equal(applicationVerdict(route,'89').state,'route-version');
  assert.match(applicationVerdict(route,'89').next,/不会更新路线/);
  route.compatibility.assessment='route';route.pack={component:'feeder',downloaded:true};
  assert.equal(applicationVerdict(route,'89').state,'route');
  assert.equal(route.compatibility.ready,false,'presentation must not bypass managed-route installation');
  const model=make('dlss-nr',ready);
  assert.equal(applicationVerdict(model,null).state,'hardware');
  assert.equal(applicationVerdict(model,'89').state,'model-check');
  model.modelRequirements={architectures:['89'],source:'catalog'};
  assert.equal(applicationVerdict(model,'89').state,'verify');
  assert.equal(applicationVerdict(model,'120').state,'incompatible');
  model.modelRequirements.source='fingerprint';
  assert.equal(applicationVerdict(model,'89').state,'selectable');
  assert.match(applicationVerdict(model,'89').availability,/尚未下载/);
  model.packages=[local('model')];
  assert.match(applicationVerdict(model,'89').availability,/可进入游戏页预览/);
  model.packages[0].present=false;
  assert.equal(applicationVerdict(model,'89').state,'repair');
  assert.match(applicationVerdict(model,'89').next,/修复后重新核对/);
});

test('each detailed application filter uses the same assessment shown by its verdict',()=>{
  const rows=['verify','unsupported','route-version','route','internal'].map((assessment,i)=>({id:String(i),packages:[],
    releases:[{component:'feeder'}],compatibility:{assessment,kind:assessment==='internal'?'internal':assessment.startsWith('route')?'route':'pending',ready:false}}));
  const groups=[{component:'feeder',versions:rows}],data=library([],[]);
  for(const row of rows){
    const state=applicationVerdict(row,'89').state;
    assert.deepEqual(filterLibrary(groups,data,{...emptyFilters,application:state},'89')[0].versions,[row]);
  }
});

test('an intact route cache does not hide damaged library variants or exclude them from repair filters', () => {
  const data=library([{id:'feeder',component:'feeder',packageIds:['117','119'],downloaded:true}],
    [local('117','feeder'),local('119','feeder',false)]);
  const groups=groupLibrary(data,[]);
  assert.equal(localState(groups[0].versions[0]),'damaged');
  assert.equal(filterLibrary(groups,data,{...emptyFilters,local:'cached'},null).length,0);
  assert.equal(filterLibrary(groups,data,{...emptyFilters,local:'damaged'},null)[0].versions[0].pack.id,'feeder');
  data.packages[1].present=true;
  assert.equal(localState(groupLibrary(data,[])[0].versions[0]),'cached','repair restores the normal state');
});

test('release row identity survives acquisition so an open detail drawer can update in place', () => {
  const release={id:'stable',component:'dlss-nr',tag:'SF-v2'};
  const before=groupLibrary(library([],[]),[release])[0].versions[0];
  const after=groupLibrary(library([],[local('downloaded')]),[{...release,cachedPackageId:'downloaded'}])[0].versions[0];
  assert.equal(before.id,after.id);
});

test('catalog search includes localized roles and only the matching build highlights',()=>{
  const data=library(['B18','B20','B99'].map(version=>({component:'anr-addon',id:'test-'+version,version,compatibility:ready})),[]);
  data.definitions['anr-addon']={name:'ANR FG 附加包',files:[]};
  const groups=groupLibrary(data,[]);
  const index=catalogSearchIndex(groups,data.definitions,text=>text==='附加包'?'Add-on':'');
  const matches=query=>filterLibrary(groups,data,{...emptyFilters,query},null,null,index).flatMap(g=>g.versions.map(v=>v.pack.version)).sort();
  assert.deepEqual(matches('复用已有 OptiScaler'),['B18','B20','B99']);
  assert.deepEqual(matches('add-on scRGB HDR'),['B20']);
  assert.deepEqual(matches('FP16 B18'),[]);
  assert.deepEqual(matches('深度缓冲'),['B18']);
  assert.deepEqual(matches('4'),[]);
});
