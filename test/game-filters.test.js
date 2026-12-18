'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matches, versions, hasDlss, canInstall, isInstalled, apiKey } = require('../src/renderer/game-filters');

const game = (name, scan = {}) => ({ name, cached: { ok: true, api: 'DirectX 12', dlss: null, addon: false, ...scan } });

test('offline store identifiers are reproducible, unique and independent of a manager catalog',()=>{
  const {build,verify,format}=require('../scripts/refresh-game-names.cjs');
  const snapshot=require('../src/core/game-search-names.json');
  const {searchAliases,verifiedTitle}=require('../src/core/game-search-aliases');
  verify(snapshot);
  assert.deepEqual(JSON.parse(format(snapshot)),snapshot);
  assert.equal(snapshot.source,'Wikidata (CC0)');
  assert.equal(searchAliases({launcher:'GOG',id:1259935712})[0],'地铁2033');
  assert.equal(searchAliases({launcher:'Steam',id:'2586520'})[0].startsWith('蕾斯莱莉娅娜'),true);
  assert.equal(searchAliases({launcher:'Xbox',productId:'BPPTRQZRJ341'})[0],'地铁2033');
  assert.equal(verifiedTitle('Pulp Fiction').length,0,'store-only items cannot supply PE names');
  const row=(id,key,name,lang='en')=>({game:{value:'http://www.wikidata.org/entity/Q'+id},key:{value:key},
    en:{value:name,'xml:lang':lang},label:{value:'名字'+id,'xml:lang':'zh-hans'}});
  const rows=[row(10,'shared-id','First'),row(11,'shared-id','Second'),row(10,'unique-id','Intl','mul'),
    row(11,'bad/id','Invalid'),row(12,'valid','\u202eInvalid'),row(20,'hello','Common name','mul')];
  const first=build({epic:rows});
  assert.deepEqual(build({epic:[...rows].reverse()}),first);
  assert.deepEqual(first.entries.map(e=>[e.keys,e.names[1]]),[[['epic:unique-id'],'First'],[[],'Second'],[['epic:hello'],'Common name']]);
  assert.throws(()=>verify(first),/Incomplete/);
});

test('bilingual search resolves exact store IDs without renaming games or confusing other stores', () => {
  const {searchAliases} = require('../src/core/game-search-aliases');
  const {matchesQuery} = require('../src/renderer/game-filters');
  const factory = {...game('Satisfactory'), launcher:'Steam', id:'526870'};
  factory.searchAliases = searchAliases(factory);
  assert.ok(matches(factory, {query:'幸福工厂'}));
  assert.ok(matchesQuery(factory, 'Satisfactory Steam', 'Steam'));
  assert.equal(factory.name,'Satisfactory');
  assert.deepEqual(searchAliases({...factory, searchAliases:undefined, launcher:'Epic Games'}),[]);
  const ring = {...game('艾尔登法环'), launcher:'Steam', id:'1245620'};
  assert.ok(matches({...ring, searchAliases:searchAliases(ring)}, {query:'ELDEN RING'}));
});

test('confirmed titles and Epic IDs resolve locally and skip homonyms, partial names and conflicting evidence',()=>{
  const {searchAliases,executableTitle,verifiedTitle}=require('../src/core/game-search-aliases');
  const epic={launcher:'Epic Games',name:'Silver Palace',id:'internal',manifestTitle:true};
  assert.deepEqual(searchAliases(epic),['白银之城','Silver Palace']);
  assert.deepEqual(searchAliases({...epic,manifestTitle:false,epicSlug:'SILVER-PALACE-9C18FB'}),['白银之城','Silver Palace']);
  assert.deepEqual(searchAliases({...epic,epicSlug:'darkest-dungeon-2'}),[]);
  for(const name of ['Prey','Doom','Silver Palace DLC','Winds Meet','Azur Promilia Launcher'])
    assert.deepEqual(searchAliases({...epic,name}),[]);
  assert.deepEqual(searchAliases({launcher:'NetEase Games',name:'Once Human Global'}),['七日世界','Once Human']);
  const manual={name:'My own title',launcher:'Added by hand'};
  assert.deepEqual(searchAliases({...manual,name:'Azur Promilia'}),[]);
  assert.equal(executableTitle(manual,'Azur Promilia','other.exe'),null);
  const aliases=verifiedTitle(executableTitle(manual,'Azur Promilia','game/AzurPromilia.exe'));
  assert.deepEqual(aliases,['蓝色星原：旅谣','Azur Promilia']);
  assert(matches({...manual,cached:{searchAliases:aliases}},{query:'蓝色星原'}));
  assert.equal(executableTitle({...manual,launcher:'Steam'},'Azur Promilia','AzurPromilia.exe'),null);
  assert.equal(executableTitle({...manual,searchAliases:['手动名称']},'Azur Promilia','AzurPromilia.exe'),null);
  assert.equal(executableTitle(manual,'Unlisted Game','UnlistedGame.exe'),'unlisted game');
});

test('localized names keep English, explicit labels and original titles available',async()=>{
  const {displayGameName}=await import('../ui/src/domain.ts');
  const row={name:'Silver Palace',launcher:'Standalone',searchAliases:['白银之城','Silver Palace']};
  assert.equal(displayGameName(row,'zh-CN'),'白银之城');
  assert.equal(displayGameName(row,'en-US'),'Silver Palace');
  assert.equal(displayGameName({...row,name:'My test build',launcher:'Added by hand'},'zh-CN'),'My test build');
  assert.equal(displayGameName({...row,name:'SilverPalace',launcher:'Added by hand'},'zh-CN'),'白银之城');
  const moved={name:'Another title',launcher:'Steam',cached:{searchAliases:row.searchAliases}};
  assert.equal(displayGameName(moved,'zh-CN'),'Another title');
  assert.equal(matches(moved,{query:'白银'}),false);
  assert.equal(displayGameName({...row,name:'私人测试服'},'zh-CN'),'私人测试服');
  assert.equal(row.name,'Silver Palace');
});

test('title search is immediate, case-insensitive and Unicode-normalized', () => {
  assert.equal(matches(game('Euro Truck Simulator'), { query: '  TRUCK  ' }), true);
  assert.equal(matches(game('Euro Truck Simulator'), { query: 'car' }), false);
  assert.equal(matches(game('ＦＯＲＺＡ'), { query: 'forza' }), true);
  assert.equal(matches(game('محاكي السيارات'), { query: 'السيارات' }), true);
  assert.equal(matches(game('Pokémon'), { query: 'Poke\u0301mon' }), true);
  assert.equal(matches(game('Any game'), { query: '   ' }), true);
});

test('text, API, DLSS and add-on filters combine with AND semantics', () => {
  const base = game('Truck DX12', { dlss: '2.2.16', addon: true });
  const filters = { query: 'Truck', api: 'DirectX 12', dlss: 'present', addon: 'present' };
  assert.equal(matches(base, filters), true);
  for (const mismatch of [
    { ...base, name: 'Race DX12' },
    game('Truck DX11', { ...base.cached, api: 'DirectX 11' }),
    game('Truck without DLSS', { addon: true }),
    game('Truck without add-on', { dlss: '2.2.16' })
  ]) assert.equal(matches(mismatch, filters), false);
});

test('API filters distinguish every supported API and unknown/failed scans', () => {
  for (const api of ['DirectX 12', 'DirectX 11', 'DirectX 10', 'DirectX 9', 'Vulkan', 'OpenGL', 'DXGI']) {
    assert.equal(matches(game('Game', { api }), { api }), true);
    assert.equal(matches(game('Game', { api }), { api: 'dx11-dx12' }), ['DirectX 11', 'DirectX 12'].includes(api));
  }
  assert.equal(apiKey(game('DX12', { api: null, dx12: true })), 'DirectX 12');
  assert.equal(matches(game('No 3D', { ok: false, api: null, reason: 'no-graphics-exe' }), { api: 'no-graphics-exe' }), true);
  assert.equal(matches(game('No exe', { ok: false, api: null, reason: 'no-exe' }), { api: 'no-graphics-exe' }), false);
  assert.equal(apiKey(game('Unknown', { api: null })), 'unknown');
  assert.equal(matches({ name: 'Pending' }, { api: 'pending' }), true);
});

test('DLSS presence includes unreadable versions and supports legacy cache entries', () => {
  assert.equal(hasDlss(game('Unknown version', { hasDlss: true, dlss: null })), true);
  assert.equal(matches(game('Unknown version', { hasDlss: true }), { dlss: 'present' }), true);
  assert.equal(matches(game('Unknown version', { hasDlss: true }), { dlss: 'absent' }), false);
  assert.equal(hasDlss(game('Old cache', { dlss: '2.2.16' })), true);
  assert.equal(hasDlss(game('No DLL', { hasDlss: false })), false);
  assert.equal(matches(game('No DLL'), { dlss: 'absent' }), true);
});

test('pending or failed scans are not classified as no DLSS or no add-on', () => {
  for (const entry of [{ name: 'Pending', cached: null }, game('Failed', { ok: false, reason: 'error' })]) {
    assert.equal(matches(entry, { dlss: 'absent' }), false);
    assert.equal(matches(entry, { addon: 'absent' }), false);
    assert.equal(matches(entry, { dlss: 'ready' }), false);
    assert.equal(matches(entry), true);
  }
});

test('DLSS version filters match exact versions and options are unique and numeric-sorted', () => {
  const games = ['2.2.16', '12.2.16', '2.2.16', '2.10.0', '310.8.0.0', null].map(dlss => game('Game', { dlss }));
  games.push({ name: 'Pending' });
  assert.deepEqual(versions(games), ['310.8.0.0', '12.2.16', '2.10.0', '2.2.16']);
  assert.equal(games.filter(g => matches(g, { dlss: 'version:2.2.16' })).length, 2);
  assert.equal(matches(games[0], { dlss: 'version:2.2' }), false);
});

test('ready-to-install and installed/up-to-date are separate states', () => {
  const fresh = game('DX11 emulator', { api: 'DirectX 11' });
  const installed = game('Installed', { addon: true, dlss: '310.8.0.0', bitness: 64 });
  assert.equal(canInstall(fresh), true);
  assert.equal(matches(fresh, { dlss: 'ready' }), true);
  assert.equal(isInstalled(fresh, '310.8.0.0'), false);
  assert.equal(matches(installed, { dlss: 'installed' }, '310.8.0.0'), true);
  assert.equal(matches(installed, { dlss: 'installed' }, '310.9.0.0'), false);
  assert.equal(matches(installed, { dlss: 'installed' }), false);
  assert.equal(isInstalled(game('32-bit', { bitness: 32, addon: true }), '310.8.0.0'), true);
});

test('add-on present/absent filters are independent of native DLSS', () => {
  assert.equal(matches(game('Feeder', { addon: true }), { addon: 'present', dlss: 'absent' }), true);
  assert.equal(matches(game('Native DLSS', { dlss: '2.2.16' }), { addon: 'absent', dlss: 'present' }), true);
});

test('filtering never mutates the library, cache or active filters', () => {
  const games = Object.freeze([
    Object.freeze({ name: 'Truck', cached: Object.freeze({ ok: true, api: 'DirectX 12', dlss: '2.2.16' }) }),
    Object.freeze({ name: 'Other', cached: null })
  ]);
  const filters = Object.freeze({ query: 'truck', api: 'DirectX 12', dlss: 'present' });
  assert.equal(games.filter(g => matches(g, filters)).length, 1);
  assert.deepEqual(versions(games), ['2.2.16']);
  assert.equal(games.length, 2);
});

test('EXE filename search matches cached exe and candidate exes without matching parent directories or breaking Steam alias guards', () => {
  const { matchesQuery, exeNamesFor } = require('../src/renderer/game-filters');
  const ueGame = {
    name: 'Satisfactory',
    launcher: 'Steam',
    dir: 'D:\\Games\\Satisfactory',
    searchAliases: ['幸福工厂', 'Satisfactory'],
    cached: {
      dir: 'D:/Games/Satisfactory/',
      ok: true,
      api: 'DirectX 12',
      exe: 'Engine/Binaries/Win64/FactoryGameSteam-Win64-Shipping.exe',
      exes: ['FactoryGameSteam-Win64-Shipping.exe', 'FactoryGameDX11.exe'],
    },
  };
  assert.deepEqual(exeNamesFor(ueGame), ['FactoryGameSteam-Win64-Shipping.exe', 'FactoryGameDX11.exe']);
  assert.equal(matches(ueGame, { query: 'FactoryGameSteam-Win64-Shipping.exe' }), true);
  assert.equal(matchesQuery(ueGame, 'factorygamedx11', 'Steam'), true);
  assert.equal(matches(ueGame, { query: '幸福工厂' }), true);
  // Directory segments must not cause false matches.
  assert.equal(matches(ueGame, { query: 'Binaries' }), false);
  assert.equal(matches(ueGame, { query: 'Engine' }), false);
  // Game ownership and display name are never altered.
  assert.equal(ueGame.name, 'Satisfactory');
  assert.equal(ueGame.launcher, 'Steam');

  // Steam games still ignore stale cached.searchAliases while allowing their own verified dir EXE.
  const steamMoved = {
    name: 'Another title',
    launcher: 'Steam',
    dir: 'D:\\Steam\\steamapps\\common\\Another',
    cached: {
      dir: 'D:\\Steam\\steamapps\\common\\OldGame',
      searchAliases: ['白银之城'],
      exe: 'OldGame.exe',
    },
  };
  assert.equal(matches(steamMoved, { query: '白银' }), false);
  assert.equal(matches(steamMoved, { query: 'OldGame.exe' }), false);
  assert.deepEqual(exeNamesFor(steamMoved), []);

  // Non-exe strings in cached.exe / exes are ignored.
  const nonExe = game('Script Only', { exe: 'bin/readme.txt', exes: ['helper.dll', 'ValidGame.exe'] });
  assert.deepEqual(exeNamesFor(nonExe), ['ValidGame.exe']);
  assert.equal(matches(nonExe, { query: 'readme.txt' }), false);
  assert.equal(matches(nonExe, { query: 'validgame' }), true);
  const {matchedExecutable} = require('../src/renderer/game-filters');
  assert.equal(matchedExecutable(ueGame,'ＦａｃｔｏｒｙＧａｍｅＤＸ'), 'FactoryGameDX11.exe');
  assert.equal(matchedExecutable(ueGame,'幸福工厂'), undefined);
  assert.equal(matchedExecutable({dir:'/games/A',cached:{dir:'/games/a',exe:'other.exe'}},'other'),undefined);
  assert.equal(matchedExecutable({dir:'D:\\Games\\Ａ',cached:{dir:'D:\\Games\\A',exe:'other.exe'}},'other'),undefined);
});
