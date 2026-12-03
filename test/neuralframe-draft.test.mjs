import test from 'node:test';
import assert from 'node:assert/strict';
import {readPresets,savePresets,movePresets} from '../ui/src/presetStorage.ts';
test('a Windows move merges legacy and canonical presets and retains the source on storage failure', () => {
  const prefix='neuralframe.gamePresets.v1:', data=new Map();
  const store={get length(){return data.size;},key:i=>[...data.keys()][i],getItem:k=>data.get(k)??null,
    setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  const from='D:\\Games\\Title',to='E:\\New\\Title';
  data.set(prefix+from,JSON.stringify([{id:'old'}]));
  data.set(prefix+'d:/games/title',JSON.stringify([{id:'earlier'}]));
  savePresets(store,to,[{id:'new'}]);
  assert.throws(()=>movePresets({...store,setItem(){throw Error('quota');}},from,to),/quota/);
  assert.equal(readPresets(store,from).length,2);
  movePresets(store,from,to);
  movePresets(store,from,to);
  assert.deepEqual(readPresets(store,to).map(p=>p.id),['new','earlier','old']);
  assert.deepEqual([...data.keys()],[prefix+'e:/new/title']);
});
import {readDraft,applyPatch,changedFields,defaultStack,formatRuntimeStack,getRouteCardMeta,isNvidiaOnlyRoute,neuralChoice,neuralModeForModel,normalizePresetDraft,resolveDraftResourceTier,modelArchitectureLimit,libraryUpgrade,gamePathKey,gameContainingDirectory,sameExecutable} from '../ui/src/domain.ts';
test('game navigation preserves Linux path case and resolves Windows drive and network paths', () => {
  assert.notEqual(gamePathKey('/games/Title'),gamePathKey('/games/title'));
  assert.equal(gamePathKey('D:\\Games\\Title\\'),gamePathKey('d:/games/title'));
  assert.equal(gamePathKey('\\\\Server\\Share\\Title'),gamePathKey('//server/share/title/'));
  const games = [{dir:'/games/Title'}, {dir:'/games/title'}, {dir:'/games/title/bin'}];
  assert.equal(gameContainingDirectory(games, '/games/title/bin/x64'),games[2]);
  assert.equal(gameContainingDirectory(games, '/games/Title/bin'),games[0]);
  assert.equal(gameContainingDirectory(games, '/games/titles'),undefined);
});
test('absolute and manifest-relative executable names follow the game filesystem', () => {
  assert.equal(sameExecutable('/games/Title/Game.exe','/games/Title/game.exe'),false);
  assert.equal(sameExecutable('Bin/Game.exe','bin/game.exe','/games/Title/Game.exe'),false);
  assert.equal(sameExecutable('Bin\\Game.exe','bin/game.exe','D:\\Games\\Title\\Game.exe'),true);
});
test('update actions compare numeric releases within one available component and source', () => {
  const target = {component:'dlss-sr', repo:'RankFTW/rhi-repo', tag:'dlss-v3.7.20'};
  const pack = {component:target.component, source:target.repo, version:'dlss-3.7.10', present:true};
  assert.deepEqual(libraryUpgrade(target, [pack, {...pack, version:'dlss-3.7.2'}]), ['3.7.10','3.7.20']);
  for (const patch of [{source:'other'}, {present:false}, {component:'dlss-fg'}, {version:'other-3.7.10'}, {version:'dlss-3.7.9-beta'}])
    assert.equal(libraryUpgrade(target, [{...pack, ...patch}]), undefined);
  assert.equal(libraryUpgrade(target, [pack, {...pack, version:'dlss-3.8.0'}]), undefined);
  assert.equal(libraryUpgrade({...target, component:'dlss-nr'}, [{...pack, component:'dlss-nr'}]), undefined);
});
test('model availability distinguishes the detected GPU from a previewed profile', () => {
  const blackwell = {architectures:['120']};
  assert.equal(modelArchitectureLimit(blackwell, '89', '120'), '本机显卡不支持');
  assert.equal(modelArchitectureLimit(blackwell, '120', '89'), '');
  assert.equal(modelArchitectureLimit(blackwell, null, '89'), '当前档位不支持');
  assert.equal(modelArchitectureLimit(blackwell), '');
  assert.equal(modelArchitectureLimit({}, '89'), '');
});
test('reselecting compatible rendering preserves the chosen model file', () => {
  const custom = { ...readDraft({ok:true}), neuralModelId:'custom-test' };
  assert.equal(neuralChoice(custom, 'on').neuralMode, 'latest_compatible');
  assert.equal(neuralChoice(custom, 'on').neuralModelId, 'custom-test');
  assert.equal(neuralChoice(custom, 'off').neuralMode, 'off');
  assert.equal(neuralChoice({ ...custom, neuralModelId:'310.8.0-RTX40' }, 'on').neuralMode, 'legacy');
  assert.equal(neuralChoice({ ...custom, neuralModelId:'310.8.0-RTX40' }, 'on').neuralModelId, '310.8.0-RTX40');
  assert.equal(neuralModeForModel('310.8.0-RTX40'), 'legacy');
  assert.equal(neuralModeForModel('310.8.SF-v2'), 'latest_compatible');
  assert.equal(neuralModeForModel('310.8.SF'), 'legacy');
  assert.equal(neuralModeForModel('310.8.Lecram'), 'legacy');
  assert.equal(normalizePresetDraft({neuralMode:'legacy'}).neuralModelId,'310.8.0-RTX40');
  assert.deepEqual(normalizePresetDraft({neuralMode:'oct2026_faster',neuralModelId:'310.9.16-oct2026'}),
    {neuralMode:'latest_compatible',neuralModelId:'310.8.SF-v2'});
  const stack = { id:'baseline-310.9.1', name:'base', dlssVersion:'310.9.1.0', dlssgVersion:'310.9.1.0', streamlineVersion:'2.13.0.0', feederVersion:'1.17.0' };
  assert.equal(formatRuntimeStack(stack, 'native'), 'DLSS SR 310.9.1.0 / FG 310.9.1.0');
  assert.equal(formatRuntimeStack(stack, 'feeder'), 'DLSS SR 310.9.1.0 / FG 310.9.1.0 / Feeder 1.17.0');
  assert.equal(formatRuntimeStack(stack, 'feeder', {neuralMode:'off',mfgMode:'x2'}), 'FG 310.9.1.0');
  assert.equal(formatRuntimeStack(stack, 'feeder', {neuralMode:'latest_compatible',mfgMode:'off'}), 'DLSS SR 310.9.1.0 / Feeder 1.17.0');
  assert.equal(formatRuntimeStack(stack, 'renodx'), 'DLSS SR 310.9.1.0 / FG 310.9.1.0');
  assert.equal(neuralChoice(custom, 'latest_compatible').neuralModelId, 'custom-test');
  const legacy = { ...custom, ...neuralChoice(custom, 'legacy') };
  assert.equal(legacy.neuralModelId, '310.8.0-RTX40');
  assert.equal(neuralChoice(legacy, 'latest_compatible').neuralModelId, '310.8.SF-v2');
});
test('a local recommendation is the unconfigured default and switching models can leave NR off', () => {
  const local = {id:'310.9.16',availableOnDisk:true,architectures:['89']};
  const data = {ok:true,hardware:{gpu:{architecture:{sm:'89'}}},neural:{
    mode:'off',availableModels:[{id:'310.8.SF-v2',downloadable:true,role:'latest_compatible'},local],
    latestCompatibleModel:local}};
  const off = readDraft(data);
  assert.equal(off.neuralModelId,local.id);
  const next = {...off,neuralModelId:'310.8.SF'};
  assert.deepEqual(applyPatch(off,next),{neuralMode:'off',neuralModelId:'310.8.SF',resourcePreset:off.resourcePreset,runtimeStack:off.runtimeStack,rememberNeuralModelOnly:true});
  for (const scope of ['changed','neural','both']) {
    assert.equal(applyPatch(off,next,scope).rememberNeuralModelOnly,true);
    assert.equal(applyPatch({...off,neuralMode:'latest_compatible'},next,scope).rememberNeuralModelOnly,undefined);
  }
  assert.equal(applyPatch(off,next,'mfg').rememberNeuralModelOnly,undefined);
  assert.equal(applyPatch(off,next,'enableBoth',true).rememberNeuralModelOnly,undefined);
  assert.equal(applyPatch(off,next,'enableBoth',true).neuralMode,'legacy');
});
test('an empty runtime scan does not override the RTX 50 profile default', () => {
  assert.equal(readDraft({ok:true, hardwareProfile:'rtx50_desktop', neural:{
    runtimeStack:'baseline-310.9.1', runtimeVersion:null,
  }}).runtimeStack, 'oct2026-310.9.16');
});
test('stock DLSS files do not act as a saved shared-stack choice on first setup', () => {
  const baseline='baseline-310.9.1',modern='oct2026-310.9.16';
  for (const [sm,recommended,diskStack,version] of [
    ['120',modern,baseline,'3.8.0.0'], ['120',modern,baseline,'310.9.1.0'], ['89',baseline,modern,'310.9.16.0'],
  ]) {
    const status={ok:true,hardware:{gpu:{architecture:{sm}}},defaultRuntimeStack:recommended,
      neural:{mode:'off',runtimeVersion:version,runtimeStack:diskStack}};
    assert.equal(readDraft(status).runtimeStack,recommended);
    assert.equal(readDraft({...status,configuredRuntimeStack:diskStack}).runtimeStack,diskStack);
  }
});
test('a saved Off preference survives an original DLL being restored beside the game', () => {
  const neural = {mode:'off', rememberedModelId:'custom-saved', currentModel:{id:'original-game-model'}};
  const draft = readDraft({ok:true, neural});
  assert.equal(draft.neuralMode, 'off');
  assert.equal(draft.neuralModelId, 'custom-saved');
  assert.equal(neuralChoice(draft, 'on').neuralModelId, 'custom-saved');
  assert.equal(readDraft({ok:true, neural:{mode:'legacy'}}).neuralModelId,'310.8.0-RTX40');
  assert.equal(readDraft({ok:true, neural:{mode:'off',latestCompatibleModel:{id:'recommended-local'}}}).neuralModelId,'recommended-local');
});
test('changing the shared stack applies both active modules in a single preview', () => {
  const base = {...readDraft({ok:true}), neuralMode:'latest_compatible', mfgMode:'x3'};
  const draft = {...base,runtimeStack:'oct2026-310.9.16'};
  for (const scope of ['neural','mfg']) assert.throws(() => applyPatch(base,draft,scope), /一起预览并应用/);
  for (const scope of ['both','changed']) {
    const patch = applyPatch(base,draft,scope);
    assert.equal(patch.neuralMode,base.neuralMode);
    assert.equal(patch.mfgMode,'x3');
    assert.equal(patch.runtimeStack,draft.runtimeStack);
  }
  assert.throws(() => applyPatch(base,{...draft,mfgMode:'off'},'neural'), /一起预览并应用/);
  assert.equal(applyPatch({...base,mfgMode:'off'},{...draft,mfgMode:'off'},'neural').mfgMode,undefined);
});
test('reading an uninstalled game keeps both rendering features off',()=>{const d=readDraft({ok:true});assert.equal(d.neuralMode,'off');assert.equal(d.mfgMode,'off');assert.equal(changedFields(d,d).length,0)});

test('standalone recommends dynamic control without relabeling explicit fixed or external selections', () => {
  const base = readDraft({ ok:true, launcherProtected:true });
  assert.equal(applyPatch(base, base, 'enableBoth', true).mfgMode, 'dynamic');
  assert.equal(applyPatch(base, {...base,mfgMode:'x4'}, 'enableBoth', true).mfgMode, 'x4');
  for (const mode of ['dynamic','follow','x5','x6']) {
    const draft = readDraft({ok:true,launcherProtected:true,mfg:{currentConfig:{mode}}});
    assert.equal(draft.mfgMode,mode);
    assert.equal(applyPatch(base,draft,'mfg',true).mfgMode,mode);
    assert.throws(()=>applyPatch(base,draft,'mfg'), /不支持/);
  }
});
test('standalone apply scopes omit preset HDR settings and ignore an HDR-only edit', () => {
  const base = readDraft({ok:true,launcherProtected:true,mfg:{currentConfig:{mode:'x3',settings:{qualityGuardMode:2}}}});
  assert.equal(base.hdrCompatibility,false);
  const draft = {...base,mfgMode:'x6',hdrCompatibility:true};
  for (const scope of ['changed','mfg','neural','both','enableBoth']) {
    assert.equal(Object.hasOwn(applyPatch(base,draft,scope,true),'hdrCompatibility'),false);
  }
  assert.throws(()=>applyPatch(base,{...base,hdrCompatibility:true},'changed',true),/没有待应用/);
  assert.equal(applyPatch(base,{...base,hdrCompatibility:true},'changed').hdrCompatibility,true);
});
test('MFG applies the shared stack without submitting any neural rendering changes', () => {
  const base = readDraft({ok:true, hardwareProfile:'rtx50_desktop',
    configuredRuntimeStack:'baseline-310.9.1', neural:{configuredRuntimeStack:'oct2026-310.9.16'}});
  assert.equal(base.runtimeStack, 'baseline-310.9.1');
  const draft = {...base, mfgMode:'x3'};
  for (const scope of ['changed', 'mfg']) {
    const patch = applyPatch(base, draft, scope);
    assert.equal(patch.runtimeStack, 'baseline-310.9.1');
    assert.equal(patch.mfgMode, 'x3');
    assert.equal(patch.neuralMode, undefined);
    assert.equal(patch.neuralModelId, undefined);
  }
  const stackOnly = applyPatch(draft, {...draft, runtimeStack:'oct2026-310.9.16'});
  assert.equal(stackOnly.mfgMode, 'x3');
  assert.equal(stackOnly.neuralMode, undefined);
});
test('editing neural rendering does not replace the frame generation choice',()=>{const base=readDraft({ok:true,mfg:{currentConfig:{mode:'x4'}}});const patch=applyPatch(base,{...base,neuralMode:'latest_compatible'});assert.equal(patch.neuralMode,'latest_compatible');assert.equal(patch.mfgMode,undefined)});
test('unsupported plugin values are not silently written',()=>{const base=readDraft({ok:true});assert.throws(()=>applyPatch(base,{...base,mfgMode:'auto'}),/尚不支持/)});
test('changing resource preset reapplies only enabled features and legacy presets migrate cleanly',()=>{
  const base=readDraft({ok:true,mfg:{currentConfig:{mode:'x3'}}});
  const patch=applyPatch(base,{...base,resourcePreset:'full'});
  assert.equal(patch.mfgMode,'x3');
  assert.equal(patch.resourcePreset,'full');
  assert.equal(patch.neuralMode,undefined);
  assert.equal(resolveDraftResourceTier({ok:true,hardware:{gpu:{vramTotalMB:8192}}},'auto'),'saving');
  assert.equal(resolveDraftResourceTier({ok:true,hardware:{gpu:{vramTotalMB:16384}}},'auto'),'full');
  assert.equal(normalizePresetDraft({hardwareProfile:'rtx40_laptop',mfgMode:'x3'}).resourcePreset,'saving');
  assert.equal(normalizePresetDraft({hardwareProfile:'rtx50_desktop',mfgMode:'x4'}).resourcePreset,'full');
});
test('explicitly disabling a feature is represented in the patch',()=>{const base=readDraft({ok:true,neural:{mode:'latest_compatible'},mfg:{currentConfig:{mode:'x3'}}});const patch=applyPatch(base,{...base,neuralMode:'off'});assert.equal(patch.neuralMode,'off');assert.equal(patch.mfgMode,undefined)});
test('unchanged state cannot submit a file operation',()=>{const base=readDraft({ok:true});assert.throws(()=>applyPatch(base,base),/没有待应用/)});
test('explicit reapply preserves disabled features and their model preference',()=>{
  const base=readDraft({ok:true});
  assert.deepEqual(applyPatch(base,base,'both'),{...base,rememberNeuralModelOnly:true});
});
test('one-click uses the compatible model for the detected GPU and keeps existing 4×', () => {
  const status = { ok: true, launcherProtected: true, neural: { mode: 'off', currentModel: {id: 'sm120-only'},
    gpuCompatibility: {status: 'incompatible', compatible: false}, latestCompatibleModel: {id: 'cached-sm89'} },
    mfg: {currentConfig: {mode: 'x4'}} };
  const base = readDraft(status);
  const patch = applyPatch(base, base, 'enableBoth');
  assert.equal(patch.neuralMode, 'latest_compatible');
  assert.equal(patch.neuralModelId, 'cached-sm89');
  assert.equal(patch.mfgMode, 'x4');
  assert.equal(applyPatch(base, {...base, neuralModelId:'user-model', mfgMode:'off'}, 'enableBoth').neuralModelId, 'user-model');
  const off = readDraft({ok:true, launcherProtected:true});
  assert.equal(applyPatch(off, off, 'enableBoth').mfgMode, 'x2');
  assert.equal(applyPatch(off, off, 'neural').neuralMode, 'off');
});
test('independent apply excludes pending changes to the other module',()=>{const base=readDraft({ok:true});const draft={...base,mfgMode:'x4',neuralMode:'latest_compatible'};const nr=applyPatch(base,draft,'neural'),mfg=applyPatch(base,draft,'mfg');assert.equal(nr.mfgMode,undefined);assert.equal(nr.neuralMode,draft.neuralMode);assert.equal(mfg.neuralMode,undefined);assert.equal(mfg.neuralModelId,undefined);assert.equal(mfg.mfgMode,'x4')});
test('route capability metadata covers all installation schemes and GPU hints', () => {
  for (const id of ['native', 'feeder', 'renodx', 'optiscaler', 'encore', 'anr', 'anr-addon', 'sm86', 'sm86-delta', 'xemfg', 'xemfg-optiscaler', 'optifg', 'wuwa-proxy']) {
    const meta = getRouteCardMeta(id);
    assert.ok(meta.title.length > 0 && meta.tags.length > 0 && meta.summary.length > 0, id);
  }
  assert.match(getRouteCardMeta('sm86-delta', { steamMiles: false }).title, /三角洲/);
  assert.match(getRouteCardMeta('sm86-delta', { steamMiles: true }).title, /迈尔斯/);
  assert.equal(isNvidiaOnlyRoute('native'), true);
  assert.equal(isNvidiaOnlyRoute('feeder'), true);
  assert.equal(isNvidiaOnlyRoute('anr'), false);
  assert.equal(isNvidiaOnlyRoute('xemfg'), false);
  assert.equal(isNvidiaOnlyRoute('optifg'), false);
  assert.equal(isNvidiaOnlyRoute('wuwa-proxy'), false);
});
test('RTX 50 uses the upstream runtime default while retaining an explicit configured stack',()=>{assert.equal(defaultStack('rtx50_desktop'),'oct2026-310.9.16');assert.equal(readDraft({ok:true,hardwareProfile:'rtx50_desktop'}).runtimeStack,'oct2026-310.9.16');assert.equal(readDraft({ok:true,hardwareProfile:'rtx50_desktop',neural:{configuredRuntimeStack:'baseline-310.9.1'}}).runtimeStack,'baseline-310.9.1')});
