import test from 'node:test';
import { isVerificationFailed, libraryDownloadNotice } from '../ui/src/features/componentVerification.ts';
import assert from 'node:assert/strict';
import {
  versionHistory,
  releaseBadge,
  versionLabel,
  newerUnverifiedVersions,
  versionDistinguisherParts,
  isStaleRow,
  isWithdrawnRow,
  isPreviewRow,
} from '../ui/src/features/libraryCatalog.ts';
import { catalogAdditionResolver, catalogSearchIndex, groupLibrary, latestSourceAdditions, updateReadiness, modelEligibility, filterLibrary, emptyFilters, applicationState, applicationVerdict, localState, versionSourceDetails, sourceRoles, buildLabel, versionProjectEvidence, versionSources, versionAcquisition } from '../ui/src/features/libraryCatalog.ts';

const ready = {kind:'selectable',ready:true,label:'',reason:''};
const library = (runtimePacks, packages) => ({definitions:{},runtimePacks,packages});
const local = (id, component='dlss-nr', present=true) => ({id,component,version:'SF-v2',present,source:id,compatibility:ready});

test('legacy standard sm86 is visible only for cache maintenance and never offered as a new download',()=>{
  const legacy={id:'sm86',component:'sm86',downloaded:false,version:'0.4.2',compatibility:{kind:'route',legacyOnly:true,gameSelectable:false,reason:'maintenance'}};
  const stock={id:'sm86-042-stock',component:'sm86',version:'0.4.2',compatibility:ready};
  const rows=()=>groupLibrary(library([legacy,stock],[]),[])[0].versions;
  assert.deepEqual(rows().map(r=>r.pack.id),[stock.id]);
  legacy.stored=true;
  const cached=rows().find(r=>r.pack===legacy);
  assert.equal(versionAcquisition(cached).disabled,true);
  assert.equal(versionAcquisition(cached).cached,true);
  assert.equal(updateReadiness(cached,null),'仅供维护旧安装');
  assert.equal(applicationVerdict(cached,null).label,'仅供维护旧安装');
  assert.equal(versionAcquisition(rows().find(r=>r.pack===stock)).disabled,false);
});

test('the pinned SF-v2 keeps its recognizable model name without a release feed',()=>{
  const pack={id:'nr-3108',component:'dlss-nr',version:'310.8.0.0',compatibility:ready};
  const row=groupLibrary(library([pack],[]),[])[0].versions[0];
  assert.equal(versionLabel(row),'310.8.SF-v2');
  assert.equal(versionAcquisition(row).disabled,false);
});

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
  const denied={kind:'pending',assessment:'unsupported',patchCheck:true,verificationIssue:'failed',reason:'配套运行库有变化'};
  const verdict=applicationVerdict(state([imported],{...cached,compatibility:denied}),null);
  assert.equal(verdict.state,'check-failed');
  assert.equal(verdict.label,'验证未通过'); assert.equal(verdict.reason,denied.reason);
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
  assert.deepEqual(items.map(x=>updateReadiness(resolve(x).row,null)),['下载后可在游戏页选择','不可单独替换']);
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

test('collapsed and expanded lists pin the verified upstream release without hiding other builds',()=>{
  const old={component:'sm86',id:'sm86'}, upstream={...old,id:'sm86-043-bugfix2-stock'};
  const host={component:'optiscaler',id:'xemfg-opti-host'};
  const next={component:'optiscaler',provider:'shyvortex-presr',id:'future',downloadable:true};
  const supported={...next,id:'known',compatibility:{gameSelectable:true}};
  const groups=groupLibrary(library([old,host,upstream],[]),[next,supported]);
  assert.deepEqual(groups[0].versions.map(v=>v.pack.id),[upstream.id,old.id]);
  assert.deepEqual(groups[1].versions.map(v=>v.id),['release:known','release:future','runtime:xemfg-opti-host']);
  assert.equal(groupLibrary(library([host],[]),[{...supported,stale:true}])[0].versions[0].pack,host);
});

test('OptiScaler history keeps the latest verified stable release pinned first across collapsed and expanded views',()=>{
  const host={component:'optiscaler',id:'xemfg-opti-host',repository:'dashdogy/OptiScaler',version:'MFG 1.7.2'};
  const original=(version,adapted=false)=>({component:'optiscaler',provider:'shyvortex-presr',id:version,
    repo:'ShyVortex/OptiScaler-NR-PreSR-MFG',tag:'v'+version,version,downloadable:true,compatibility:{gameSelectable:adapted}});
  const custom={...original('0.10.11',true),repo:'pandaligx/RTX-FG-Manager',provider:'optiscaler-presr',
    id:'cn',tag:'payloads',prerelease:true};
  const legacy={component:'optiscaler',id:'legacy',tag:'v0.2.0-dlssnr',publishedAt:'2026-09-03'};
  const patch={...legacy,id:'patch',tag:'v0.2.0-patch1',prerelease:true,publishedAt:'2026-09-04'};
  const data=library([host],[]);
  const releases=[legacy,patch,custom,original('0.9.98'),original('0.10.6'),original('0.10.11',true),
    original('0.10.16'),original('0.10.15'),{...legacy,id:'older',tag:'v0.1.1.5-dlssnr'}];
  const [group]=groupLibrary(data,releases);
  const sorted=versionHistory(group);
  assert.deepEqual(sorted.versions.map(versionLabel),['0.10.11','0.10.16','0.10.15','0.10.11','0.10.6','0.9.98',
    'v0.2.0-patch1','v0.2.0-dlssnr','v0.1.1.5-dlssnr','MFG 1.7.2']);
  assert.equal(group.versions[0].id,'release:0.10.11');
  assert.equal(sorted.versions[0],group.versions[0]);
  assert.equal(sorted.versions[3].releases[0],custom);
  assert.deepEqual(newerUnverifiedVersions(sorted).map(versionLabel),['0.10.16','0.10.15']);
  assert.equal(buildLabel(sorted.versions.at(-1)),'XeMFG 配套宿主');
  assert.equal(versionProjectEvidence(sorted.versions.at(-1)).checkedAt!=null,true);
  assert.equal(releaseBadge(sorted.versions[3]),'共享资源页');
  assert.equal(releaseBadge(sorted.versions[6]),'预发布');
  assert.equal(releaseBadge(sorted.versions[1]),'');
  const [filtered]=filterLibrary([group],data,{...emptyFilters,query:'0.10.'},null);
  assert.deepEqual(versionHistory(filtered).versions.map(r=>r.id),sorted.versions.slice(0,5).map(r=>r.id));
});

// The catalog mixes runtime packs, repository tags, model IDs and local imports.
// Use the labels from each feed, including prefixes with digits of their own.
const histories = {
  'dlss-nr': ['dlssnr-310.9.16-nvidia','310.8.SF-v2','dlssnr-310.7.0-RTX40'],
  'dlss-sr': ['dlss-310.9.16','310.9.1','dlss-310.7.129','dlss-3.8.10'],
  'dlss-fg': ['dlssg-310.10.0','310.9.16','dlssg-310.9.1'],
  'dlss-rr': ['310.9.16','dlssd-310.9.1','310.2'],
  streamline: ['2.14.16.0','2.13','2.12.129.0','2.12.0.0','2.9.0.0'],
  'renodx-nr': ['renodx-dlss5-10.8.0','8.5.0','8.5.0-rc10','8.5.0-rc2','renodx-dlss5-6.5.3'],
  'renodx-multipass': ['renodx-dlss-SF-26.1025.0009','SF 26.1003.2350','renodx-dlss-SF-26.0928.0205','SF 0.55'],
  feeder: ['v2.0.0','v1.19.0','v1.17.0','v0.15.1','1.17 + 1.19'],
  reshade: ['6.10.0','v6.9.1','6.8.0','v6.7.3'],
  'mfg-renodx': ['1.13.0','1.10.1','1.9.0','1.5.5'],
  'mfg-universal': ['v1.7.3','1.7.2','v1.5.0-hotfix.10','v1.5.0-hotfix.2','v1.5.0'],
  encore: ['v2.7.0','v2.6.0','2.5.1','v2.5.0'],
  anr: ['B100','B20','B9','B01'],
  'anr-addon': ['FG-V.B21','B20','B09'],
  sm86: ['0.4.3-bugfix10','0.4.3-bugfix2','0.4.3-bugfix','0.4.3','0.4.2'],
  'sm86-delta': ['0.4.3+rtxfg.1','0.4.2+rtxfg.10','0.4.2+rtxfg.2.hf2','0.4.2+rtxfg.2.hf1','0.4.2+rtxfg.2','0.4.2+rtxfg.1'],
  'xemfg-intel': ['v3.10.0','3.0.2','v2.1.1'],
  optiscaler: ['0.10.16','0.10.11','0.9.98','v0.2.0-patch1','v0.1.1.5-dlssnr'],
  preloader: ['2.10.0-nf.1','2.3.1-nf.1'],
  localization: ['zh1.12','zh1.9'],
  overlay: ['zh 1.10','zh 1.9'],
};
for (const [component,expected] of Object.entries(histories)) {
  test(`version history: ${component} pins verified primary row and orders other versions newest-first`,()=>{
    const versions=expected.slice().reverse();
    const data=library([{id:'paired',component,version:versions[0]}],[]);
    const releases=versions.slice(1).map(tag=>({component,id:tag,tag,repo:'qa/source',downloadable:true}));
    const [group]=groupLibrary(data,releases);
    const ordered=versionHistory(group);
    const normalize = v => component==='overlay' ? v.replace(/^zh /,'') : v;
    const labels=expected.map(normalize);
    const pinnedLabel=normalize(versions[0]);
    const expectedPinned=[pinnedLabel, ...labels.filter(label=>label!==pinnedLabel)];
    assert.deepEqual(ordered.versions.map(versionLabel),expectedPinned);
    assert.equal(group.versions[0].pack.id,'paired');
    assert.equal(ordered.versions[0].pack.id,'paired');
    assert.deepEqual(versionHistory(ordered).versions,ordered.versions);
    const [filtered]=filterLibrary([group],data,{...emptyFilters,source:'qa/source'},null);
    assert.deepEqual(versionHistory(filtered).versions,ordered.versions.filter(v=>!v.pack));
  });
}

test('same base version orders fixes, stable, rc, beta and alpha without letting preview steal row 0 or classifying PreSR as preview',()=>{
  const expected=['2.0-patch10','v2.1-beta.1','2.0-patch2','2.0-presr','v2.0-rc.2','2.0-beta10','2.0-beta.2','2.0-alpha','v1.9'];
  const [group]=groupLibrary(library([],[]),expected.slice().reverse().map(tag=>({component:'optiscaler',id:tag,tag,downloadable:true})));
  assert.deepEqual(versionHistory(group).versions.map(versionLabel),expected);
  assert.equal(isPreviewRow(group.versions.find(row=>versionLabel(row)==='2.0-presr')),false);
  assert.equal(isPreviewRow(group.versions.find(row=>versionLabel(row)==='v2.1-beta.1')),true);
});

test('catalog uses the same release channels as the latest-compatible game policy', () => {
  const preview = ['8.6.0rc10','v8.6.0_rc10','8.6.0 Beta 10','DLSS 5 v8.6.0-preview.4',
    '8.6.0-alpha','8.6.0.dev9','8.6.0-nightly','8.6.0-snapshot','8.6.0-b.2'];
  const releases = [...preview,'8.5.0-PreSR','8.5.0-bugfix2','8.5.0-bugfix10']
    .map(tag => ({component:'renodx-nr',id:tag,tag,downloadable:true}));
  const [group] = groupLibrary(library([],[]), releases);
  const sorted = versionHistory(group).versions;
  assert.equal(versionLabel(sorted[0]),'8.5.0-bugfix10');
  assert.deepEqual(sorted.filter(isPreviewRow).map(versionLabel).sort(),preview.sort());
});

test('history preserves the source, evidence and download target of same-number builds and puts unversioned imports last',()=>{
  const component='dlss-nr';
  const data=library([{id:'baseline',component,version:'310.8.0.0'}],
    [{...local('manual'),version:'local'}, {...local('newest'),version:'310.10.1'}]);
  const make=(id,repo,tag)=>({component,id,repo,tag,downloadable:true});
  const original=make('original','author/project','dlssnr-310.9.16');
  const custom={...make('custom','pandaligx/RTX-FG-Manager','payloads'),version:'310.9.16',prerelease:true};
  const model={...make('model','other/model','unrelated-1.0'),catalogModelId:'310.9.17'};
  const [group]=groupLibrary(data,[custom,model,original]);
  const resolve=catalogAdditionResolver([group]);
  const sorted=versionHistory(group).versions;
  assert.deepEqual(sorted.map(v=>v.id),['local:newest','release:model','release:original','release:custom','runtime:baseline','local:manual']);
  for (const row of sorted.slice(1,4)) {
    const release=row.releases[0];
    assert.equal(resolve(release).row,row);
    assert.equal(versionAcquisition(row).candidate,release);
  }
  const [matches]=filterLibrary([group],data,{...emptyFilters,query:'310.9.'},null);
  assert.deepEqual(versionHistory(matches).versions,sorted.slice(1,4));
});

test('a later mirror timestamp cannot outrank a paired file of the same version or turn an RC into a stable build',()=>{
  const component='dlss-sr';
  const data=library([{id:'paired',component,version:'310.9.16',compatibility:ready}],[]);
  const releases=[
    {id:'mirror',component,tag:'dlss-310.9.16.0',publishedAt:'2026-12-15',downloadable:true,compatibility:{kind:'pending'}},
    {id:'rc',component,tag:'v310.9.16-rc2',publishedAt:'2026-12-16',downloadable:true},
    {id:'shared',component,repo:'pandaligx/RTX-FG-Manager',tag:'payloads',version:'310.9.16',prerelease:true,downloadable:true},
    {id:'newer',component,tag:'dlss-310.10.1',publishedAt:'2026-12-13',downloadable:true},
  ];
  const [group]=groupLibrary(data,releases);
  const sorted=versionHistory(group);
  assert.deepEqual(sorted.versions.map(v=>v.id),['runtime:paired','release:newer','release:mirror','release:shared','release:rc']);
  assert.equal(applicationState(sorted.versions[0],null),'selectable');
  assert.equal(applicationState(sorted.versions[2],null),'verify');
  assert.deepEqual(newerUnverifiedVersions(sorted).map(v=>v.id),['release:newer']);
});

test('a shared resource page badge is limited to the actual distribution channel',()=>{
  const release={repo:'pandaligx/RTX-FG-Manager',tag:'payloads',prerelease:true};
  assert.equal(releaseBadge({releases:[release]}),'共享资源页');
  assert.equal(releaseBadge({releases:[{...release,repo:'other/project'}]}),'预发布');
  assert.equal(releaseBadge({releases:[{...release,tag:'v1-rc'}]}),'预发布');
  assert.equal(releaseBadge({releases:[release,{...release,prerelease:false}]}),'');
  assert.equal(releaseBadge({releases:[]}), '');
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
  assert.match(applicationVerdict(unsupported,'89').reason,/文件、依赖和参数格式/);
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

test('stale, withdrawn, prerelease and legacy-only releases never steal the pinned primary row or masquerade as newer unverified', () => {
  const verified = { kind: 'route', assessment: 'route', ready: false, gameSelectable: true };
  const unverified = { kind: 'pending', assessment: 'verify', ready: false, patchCheck: true };
  const failed = { kind: 'pending', assessment: 'unsupported', ready: false, patchCheck: true,verificationIssue:'failed', reason: '配套运行库有变化' };
  const routeOnly = { kind: 'route', assessment: 'route-version', ready: false };
  const releases = [
    { id: 'shy-16', component: 'optiscaler', provider: 'shyvortex-presr', repo: 'ShyVortex/OptiScaler-NR-PreSR-MFG', tag: 'v0.10.16', version: '0.10.16', downloadable: true, sha256: '1'.repeat(64), compatibility: verified },
    { id: 'rtx-16', component: 'optiscaler', provider: 'optiscaler-presr', repo: 'pandaligx/RTX-FG-Manager', tag: 'payloads', version: '0.10.16', prerelease: true, downloadable: true, sha256: '2'.repeat(64), compatibility: verified },
    { id: 'unverified-17', component: 'optiscaler', provider: 'shyvortex-presr', repo: 'ShyVortex/OptiScaler-NR-PreSR-MFG', tag: 'v0.10.17', version: '0.10.17', downloadable: true, sha256: '3'.repeat(64), compatibility: unverified },
    { id: 'failed-18', component: 'optiscaler', provider: 'shyvortex-presr', repo: 'ShyVortex/OptiScaler-NR-PreSR-MFG', tag: 'v0.10.18', version: '0.10.18', downloadable: true, sha256: '4'.repeat(64), compatibility: failed },
    { id: 'preview-19', component: 'optiscaler', provider: 'shyvortex-presr', repo: 'ShyVortex/OptiScaler-NR-PreSR-MFG', tag: 'v0.10.19-rc1', version: '0.10.19-rc1', prerelease: true, downloadable: true, sha256: '5'.repeat(64), compatibility: verified },
    { id: 'stale-20', component: 'optiscaler', provider: 'shyvortex-presr', repo: 'ShyVortex/OptiScaler-NR-PreSR-MFG', tag: 'v0.10.20', version: '0.10.20', stale: true, downloadable: true, sha256: '6'.repeat(64), compatibility: verified },
    { id: 'withdrawn-21', component: 'optiscaler', provider: 'shyvortex-presr', repo: 'ShyVortex/OptiScaler-NR-PreSR-MFG', tag: 'v0.10.21', version: '0.10.21', downloadable: true, sha256: '7'.repeat(64), compatibility: verified },
    { id: 'stale-unverified-22', component: 'optiscaler', provider: 'shyvortex-presr', repo: 'ShyVortex/OptiScaler-NR-PreSR-MFG', tag: 'v0.10.22', version: '0.10.22', stale: true, downloadable: true, sha256: '8'.repeat(64), compatibility: unverified },
    { id: 'route-23', component: 'optiscaler', provider: 'shyvortex-presr', repo: 'ShyVortex/OptiScaler-NR-PreSR-MFG', tag: 'v0.10.23', version: '0.10.23', downloadable: true, sha256: '9'.repeat(64), compatibility: routeOnly },
    { id: 'xemfg-host-181', component: 'optiscaler', provider: 'xemfg-host', repo: 'dashdogy/OptiScaler', tag: 'mfgunlocker-v1.8.1', version: 'MFG 1.8.1', downloadable: true, sha256: 'a'.repeat(64), compatibility: unverified },
  ];
  const withdrawn = [{ provider: 'shyvortex-presr', component: 'optiscaler', tag: 'v0.10.21', packageId: '' }];
  const [group] = groupLibrary(library([], []), releases, false, withdrawn);
  const expanded = versionHistory(group, { withdrawn });
  assert.equal(group.versions[0].id, 'release:shy-16');
  assert.equal(expanded.versions[0].id, 'release:shy-16');
  assert.equal(isStaleRow(expanded.versions.find(r => r.id === 'release:stale-20')), true);
  assert.equal(isWithdrawnRow(expanded.versions.find(r => r.id === 'release:withdrawn-21'), withdrawn), true);
  assert.equal(buildLabel(expanded.versions.find(r => r.id === 'release:xemfg-host-181')), 'XeMFG 配套宿主');
  // Only fresh, non-withdrawn unverified main-series version (0.10.17) shows beside row 0;
  // failed (0.10.18), verified preview (0.10.19-rc1), stale, withdrawn, route-only, and XeMFG host are excluded.
  assert.deepEqual(newerUnverifiedVersions(expanded, { withdrawn }).map(r => r.id), ['release:unverified-17']);
  // A withdrawn local package with a higher version number never steals row 0 from an active verified package.
  const srData = library([], [
    { ...local('sr-old', 'dlss-sr'), version: '310.9.1' },
    { ...local('sr-withdrawn', 'dlss-sr'), version: '310.10.0' },
  ]);
  const srWithdrawn = [{ provider: 'rhi-sr', component: 'dlss-sr', tag: 'v310.10.0', packageId: 'sr-withdrawn' }];
  const [srGroup] = groupLibrary(srData, [], false, srWithdrawn);
  assert.equal(srGroup.versions[0].id, 'local:sr-old');
  assert.equal(versionHistory(srGroup, { withdrawn: srWithdrawn }).versions[0].id, 'local:sr-old');
});

test('same-number builds keep distinct source/purpose badges, filter matches, locator targets and downloads', () => {
  const verified = { kind: 'route', assessment: 'route', ready: false, gameSelectable: true };
  const shy = { id: 'shy-16', component: 'optiscaler', provider: 'shyvortex-presr', repo: 'ShyVortex/OptiScaler-NR-PreSR-MFG', tag: 'v0.10.16', version: '0.10.16', name: 'OptiScaler-0.10.16.zip', downloadable: true, sha256: '1'.repeat(64), compatibility: verified };
  const rtx = { id: 'rtx-16', component: 'optiscaler', provider: 'optiscaler-presr', repo: 'pandaligx/RTX-FG-Manager', tag: 'payloads', version: '0.10.16', name: 'optiscaler-nr-0.10.16-base-222222222222.zip', prerelease: true, downloadable: true, sha256: '2'.repeat(64), compatibility: verified };
  const other = { id: 'other-16', component: 'optiscaler', provider: 'third-party', repo: 'someone/other', tag: 'v0.10.16', version: '0.10.16', name: 'other.zip', downloadable: true, sha256: '3'.repeat(64), compatibility: { kind: 'pending', assessment: 'unsupported', ready: false } };
  const data = library([], []);
  const [group] = groupLibrary(data, [rtx, other, shy]);
  assert.equal(group.versions[0].id, 'release:shy-16');
  assert.deepEqual(versionDistinguisherParts(group.versions[0], group.versions), ['作者发布']);
  assert.deepEqual(versionDistinguisherParts(group.versions.find(r => r.id === 'release:rtx-16'), group.versions), ['中文构建']);
  assert.deepEqual(versionDistinguisherParts(group.versions.find(r => r.id === 'release:other-16'), group.versions), ['someone/other']);
  const resolve = catalogAdditionResolver([group]);
  assert.equal(resolve({ component: 'optiscaler', repo: shy.repo, tag: shy.tag, version: shy.version, assetName: shy.name })?.row.id, 'release:shy-16');
  assert.equal(resolve({ component: 'optiscaler', repo: rtx.repo, tag: rtx.tag, version: rtx.version, assetName: rtx.name })?.row.id, 'release:rtx-16');
  assert.equal(versionAcquisition(group.versions[0]).candidate?.id, 'shy-16');
  assert.equal(versionAcquisition(group.versions.find(r => r.id === 'release:rtx-16')).candidate?.id, 'rtx-16');
  const [cnOnly] = filterLibrary([group], data, { ...emptyFilters, query: '中文构建' }, null);
  assert.deepEqual(cnOnly.versions.map(r => r.id), ['release:rtx-16']);
});

test('verdicts, readiness, and operation notices replace 待适配 with 未验证 and separate verification failures from non-standalone routes', () => {
  const unverifiedGate = { kind: 'pending', ready: false, assessment: 'unsupported', patchCheck: true, reason: '此发布记录尚未核验，请检查更新后选择当前的正式版本。' };
  const checkFailed = { kind: 'pending', ready: false, assessment: 'unsupported', patchCheck: true,verificationIssue:'failed', reason: '发布包的文件布局或依赖有变化，需要核对部署方式。' };
  const plainUnverified = { kind: 'pending', ready: false, assessment: 'unsupported', reason: '' };
  const routeVersion = { kind: 'route', ready: false, assessment: 'route-version', reason: '' };
  const verifyEngine = { kind: 'pending', ready: false, assessment: 'verify', reason: '' };

  assert.equal(isVerificationFailed(unverifiedGate), false);
  assert.equal(isVerificationFailed(checkFailed), true);
  assert.equal(isVerificationFailed(plainUnverified), false);

  const row = (component, compatibility) => ({ id: component, packages: [], releases: [{ component, downloadable: true }], compatibility });
  const vUnverified = applicationVerdict(row('mfg-renodx', plainUnverified), '89');
  assert.equal(vUnverified.state, 'unsupported');
  assert.equal(vUnverified.label, '未验证');
  assert.match(vUnverified.availability, /NeuralFrame 尚未验证/);
  assert.match(vUnverified.reason, /文件、依赖和参数格式/);
  assert.match(vUnverified.evidence, /仅指 NeuralFrame/);
  assert.doesNotMatch(JSON.stringify(vUnverified), /待适配/);

  const vFailed = applicationVerdict(row('renodx-nr', checkFailed), '89');
  assert.equal(vFailed.state, 'check-failed');
  const noEvidence = { ...checkFailed, verificationIssue: undefined };
  assert.equal(applicationVerdict(row('renodx-nr', noEvidence), '89').state, 'unsupported');
  const known = { ...plainUnverified, verificationIssue: 'known-issue', reason: '作者确认存在加载问题' };
  assert.equal(applicationVerdict(row('sm86', known), '89').label, '已知加载问题');
  assert.equal(updateReadiness(row('sm86', known), '89'), '已知加载问题');
  assert.match(libraryDownloadNotice('sm86', known).template, /已知加载问题/);
  assert.equal(vFailed.label, '验证未通过');
  assert.match(vFailed.availability, /自动核验未通过/);
  assert.equal(vFailed.reason, checkFailed.reason);
  assert.equal(updateReadiness(row('renodx-nr', checkFailed), '89'), '验证未通过');
  assert.doesNotMatch(JSON.stringify(vFailed), /待适配/);

  const vRoute = applicationVerdict(row('feeder', routeVersion), '89');
  assert.equal(vRoute.state, 'route-version');
  assert.equal(vRoute.label, '不可单独替换');
  assert.equal(updateReadiness(row('feeder', routeVersion), '89'), '不可单独替换');
  assert.doesNotMatch(JSON.stringify(vRoute), /待适配/);

  assert.equal(updateReadiness(row('encore', verifyEngine), '89'), '未验证 · 下载后核验');
  assert.equal(updateReadiness(row('optiscaler', unverifiedGate), '89'), '未验证');

  assert.match(libraryDownloadNotice('mfg-renodx', plainUnverified).template, /NeuralFrame 尚未验证此版本的部署条件/);
  assert.match(libraryDownloadNotice('renodx-nr', checkFailed).template, /NeuralFrame 验证未通过/);
  assert.match(libraryDownloadNotice('feeder', routeVersion).template, /不可单独替换/);
  assert.doesNotMatch(libraryDownloadNotice('mfg-renodx', plainUnverified).template, /待适配/);
  assert.doesNotMatch(libraryDownloadNotice('renodx-nr', checkFailed).template, /待适配/);
  assert.doesNotMatch(libraryDownloadNotice('feeder', routeVersion).template, /待适配/);
});
