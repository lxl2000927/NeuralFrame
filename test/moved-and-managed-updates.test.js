'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const { followMovedGames } = require('../src/core/moved-games');
const { writeGamePreference, readGamePreference } = require('../src/core/game-api');
const { componentRecordPath } = require('../src/core/component-record-path');
const { inspectForeignInstalls, inspectReShadeEarlyLoad, applyReShadeEarlyLoad } = require('../src/core/foreign-installs');
const { ManagedGameUpdates } = require('../src/core/managed-updates');
const gameFilters = require('../src/renderer/game-filters');

const keyFor = dir => crypto.createHash('sha1').update(path.resolve(dir).toLowerCase()).digest('hex').slice(0, 16);

function movedDeployment(t, description, beforeMove) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-move-deployment-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const from = path.join(root,'old'), to = path.join(root,'new'), userData = path.join(root,'profile');
  const folder = path.join(from,'_DLSS5_Backup');
  const state = {};
  const scan = dir => followMovedGames({state, games:[{dir,launcher:'Steam',id:'42',name:'Test'}],keyFor,userData});
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(from,'Game.exe'),'game');
  fs.writeFileSync(path.join(from,'winmm.dll'),'managed');
  const manifest = {version:1, date:new Date().toISOString(),route:'feeder',
    game:{dir:from,exe:'Game.exe',api:'d3d9'},added:['winmm.dll'],replaced:[],...description(from,userData)};
  fs.writeFileSync(path.join(folder,'manifest.json'),JSON.stringify(manifest));
  scan(from);
  beforeMove?.(from, manifest);
  fs.renameSync(from,to);
  assert.equal(scan(to).moves.length,1);
  return {from,to,userData,scan,manifest};
}

test('a moved legacy Feeder detaches its original private key after a failed restore and another move', async t => {
  const registry = require('../src/core/legacy-installscript');
  const backend = require('../src/core/backend-manager');
  const {from,to,userData,scan,manifest} = movedDeployment(t, dir =>
    ({legacyRegistry:{version:1,owned:true,key:registry.namespace(dir)}}));
  const finalDir = path.join(path.dirname(to),'third');
  fs.renameSync(to,finalDir);
  assert.equal(scan(finalDir).moves.length,1);
  assert.throws(() => registry.checkOwned({...manifest.legacyRegistry,key:registry.namespace(to)},finalDir,userData,manifest),
    {code:'errUnsafeTarget'});
  assert.throws(() => registry.checkOwned(manifest.legacyRegistry,finalDir,userData,{...manifest,backupPrefix:'originals/different'}),
    {code:'errUnsafeTarget'});
  const refused = async () => ({code:1,stdout:'',stderr:'access denied'});
  await assert.rejects(backend.restore(finalDir,undefined,undefined,{userDataDir:userData,registryRunner:refused}),{code:'errLegacyRegistry'});
  assert.equal(backend.readManifest(finalDir).restorePhase,'detach-external');
  assert.equal(fs.existsSync(path.join(finalDir,'winmm.dll')), false);
  const deleted = [];
  const runner = async (_program,args) => { deleted.push(args); return {code:0,stdout:''}; };
  await backend.restore(finalDir,undefined,undefined,{userDataDir:userData,registryRunner:runner});
  assert.deepEqual(deleted,[['delete',registry.namespace(from),'/f','/reg:32']]);
  assert.equal(backend.readManifest(finalDir),null);
});

for (const shared of [true,false]) {
  test('Vulkan move retains the correct shared-layer users on restore, shared=' + shared, async t => {
    const backend = require('../src/core/backend-manager');
    const {from,to,userData} = movedDeployment(t,(dir,profile) => {
      const layer = path.join(profile,'reshade-vulkan');
      fs.mkdirSync(layer,{recursive:true});
      const other = path.join(profile,'other-game');
      fs.writeFileSync(path.join(layer,'installs.json'),JSON.stringify({version:1,games:shared ? [dir,other] : [dir]}));
      fs.writeFileSync(path.join(layer,'ReShade64.dll'),'layer');
      return {vulkanLayer:{dir:layer,owned:true}};
    });
    const layer = path.join(userData,'reshade-vulkan'), receipt = path.join(layer,'installs.json');
    const users = JSON.parse(fs.readFileSync(receipt)).games;
    assert.ok(users.includes(to));
    assert.ok(!users.includes(from));
    const deleted = [];
    const runner = async (_program,args) => { deleted.push(args); return {code:0,stdout:''}; };
    await backend.restore(to,undefined,undefined,{vulkanLayerTarget:layer, registryRunner:runner});
    assert.equal(backend.readManifest(to),null);
    if (shared) {
      assert.deepEqual(JSON.parse(fs.readFileSync(receipt)).games,[path.join(userData,'other-game')]);
      assert.equal(deleted.length,0);
    } else {
      assert.equal(fs.existsSync(receipt),false);
      assert.equal(fs.existsSync(path.join(layer,'ReShade64.dll')),false);
      assert.equal(deleted.length,2);
    }
  });
}

test('global reset follows install history only for deployments predating the verified move', async t => {
  const {deploymentLocations,deploymentCandidates,DeploymentReset} = require('../src/core/reset-deployments');
  const {from,to,userData,manifest} = movedDeployment(t, () => ({}));
  const rows = [{name:'Test',dir:from,date:manifest.date,action:'install'}];
  const discover = () => deploymentCandidates(deploymentLocations(userData, [], rows),[]);
  const reset = new DeploymentReset(discover, async () => ({conflicts:[], rows:[], signature:'verified'}), async target => {
    await require('../src/core/backend-manager').restore(target.dir);
    rows.push({name:'Test',dir:target.dir,date:new Date().toISOString(),action:'restore'});
    return {ok:true};
  });
  const preview = await reset.preview();
  assert.deepEqual(preview.games.map(game => [game.dir,game.error]),[[to,undefined]]);
  assert.equal((await reset.apply(preview.token,()=>{})).ok,true);
  rows.push({name:'Reinstalled',dir:from,date:new Date(Date.now()+1000).toISOString(),action:'install'});
  assert.deepEqual(discover().map(row => row.dir),[from]);
});

test('an earlier verified preset move recovers external ownership without trusting the moved manifest alone', async t => {
  const registry = require('../src/core/legacy-installscript');
  const {from,to,userData,manifest} = movedDeployment(t, dir =>
    ({legacyRegistry:{version:1,owned:true,key:registry.namespace(dir)}}));
  // Simulate the previous release after it moved the component records but
  // before its renderer acknowledged the pending preset migration.
  fs.unlinkSync(path.join(userData,'deployment-moves-v1.json'));
  const game = {dir:to,launcher:'Steam',storeId:'42'};
  const state = {knownGames:{[keyFor(to)]:game}};
  const scan = () => followMovedGames({state,games:[game],keyFor,userData});
  scan();
  assert.throws(() => registry.checkOwned(manifest.legacyRegistry,to,userData,manifest), {code:'errUnsafeTarget'});
  state.presetMoves = [{from,to}];
  scan();
  assert.equal(registry.checkOwned(manifest.legacyRegistry,to,userData,manifest),manifest.legacyRegistry);
  assert.deepEqual(scan().moves,[]);
  assert.equal(require('../src/core/deployment-moves').readMoves(userData).length,1);
  fs.mkdirSync(from);
  assert.throws(() => registry.checkOwned(manifest.legacyRegistry,to,userData,manifest),{code:'errUnsafeTarget'});
});

test('moving during an interrupted Feeder update preserves ownership from the journal snapshot', async t => {
  const backend = require('../src/core/backend-manager'), registry = require('../src/core/legacy-installscript');
  const {from,to,userData} = movedDeployment(t, dir => ({legacyRegistry:{version:1,owned:true,key:registry.namespace(dir)}}),
    (dir, manifest) => {
      const folder = '_DLSS5_Backup/.transactions/1234-abcd', rel = '_DLSS5_Backup/manifest.json';
      fs.mkdirSync(path.join(dir,folder),{recursive:true});
      fs.writeFileSync(path.join(dir,folder,'0.bin'),JSON.stringify(manifest));
      fs.writeFileSync(path.join(dir,rel),'{');
      fs.writeFileSync(require('../src/core/file-journal').pendingPath(dir),JSON.stringify({
        version:1, folder, files:[{rel,existed:true,snapshot:folder+'/0.bin'}], dirs:[]
      }));
    });
  const deleted = [];
  await backend.restore(to,undefined,undefined,{userDataDir:userData,registryRunner:async (_program,args) => {
    deleted.push(args); return {code:0,stdout:''};
  }});
  assert.deepEqual(deleted,[['delete',registry.namespace(from),'/f','/reg:32']]);
  assert.equal(fs.existsSync(path.join(to,'winmm.dll')),false);
});

test('a failed move preserves the version lock and resumes a partial record copy after restart', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nf-move-retry-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const from = path.join(root,'old'), to = path.join(root,'new'), userData = path.join(root,'profile');
  const game = {launcher:'GOG', id:'42', name:'Example'};
  const {ComponentReview} = require('../src/core/component-review');
  const {assertMoveComplete} = require('../src/core/moved-games');
  let state = {}, saved;
  const reviews = new ComponentReview(userData, dir => assertMoveComplete(state,dir));
  const scan = dir => followMovedGames({state, games:[{...game,dir}], userData, keyFor,
    persist:() => { saved = JSON.stringify(state); return true; }});
  fs.mkdirSync(from);
  scan(from);
  const lock = {at:'now',files:{}};
  await reviews.save(from,{...reviews.read(from),lock});
  const profileRoot = path.join(userData,'component-library-v1','games');
  fs.mkdirSync(profileRoot,{recursive:true});
  const oldProfile = componentRecordPath(profileRoot,from);
  fs.writeFileSync(oldProfile,'{');
  fs.renameSync(from,to);
  assert.deepEqual(scan(to).moves,[]);
  assert.throws(() => reviews.read(to),/迁移/);
  assert.deepEqual(reviews.read(from).lock,lock);
  state = JSON.parse(saved);
  assert.throws(() => reviews.read(to),/迁移/);
  fs.writeFileSync(oldProfile,JSON.stringify({dir:from,schema:1,selected:{},history:[]}));
  assert.equal(scan(to).moves.length,1);
  assert.deepEqual(reviews.read(to).lock,lock);
  assert.equal(fs.existsSync(reviews.file(from)),false);
  assert.ok(fs.existsSync(componentRecordPath(profileRoot,to)));
});

test('moved-games migrates Steam/Epic/GOG preferences, SHA-256 EXE overrides, and component records when folder moves', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-moved-games-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const userData = path.join(root, 'userData');
  const oldDir = path.join(root, 'LibA', 'CyberGame');
  const newDir = path.join(root, 'LibB', 'CyberGame');
  fs.mkdirSync(path.join(oldDir, 'bin', 'x64'), { recursive: true });
  const oldExe = path.join(oldDir, 'bin', 'x64', 'CyberGame.exe');
  fs.writeFileSync(oldExe, 'exe');

  const state = {
    posters: { [keyFor(oldDir)]: path.join(userData, 'posters', 'custom.jpg') },
    scans: { [keyFor(oldDir)]: { dir: oldDir, ok: true, dlss: '3.7.0' } },
    favorites: [oldDir],
    recents: [{ dir: oldDir, at: 123456 }],
    apiOverrides: {},
    reshadeProxy: {},
    optiscalerVersion: {}
  };
  writeGamePreference(state.apiOverrides, oldDir, oldExe, 'd3d12', 'auto');
  writeGamePreference(state.reshadeProxy, oldDir, oldExe, 'd3d11', 'dxgi');
  writeGamePreference(state.optiscalerVersion, oldDir, null, '0.1.1.5', '');

  const mgmtRoot = path.join(userData, 'component-management-v1');
  fs.mkdirSync(mgmtRoot, { recursive: true });
  fs.writeFileSync(
    componentRecordPath(mgmtRoot, oldDir),
    JSON.stringify({ version: 1, dir: path.resolve(oldDir), lock: { at: '2026-01-01', files: {} }, receipts: {} })
  );

  // Initial scan stamps knownGames.
  const firstRun = await followMovedGames({
    state,
    games: [{ launcher: 'GOG', storeId: '1207664643', name: 'CyberGame', dir: oldDir }],
    keyFor,
    userData
  });
  assert.equal(firstRun.moves.length, 0);
  assert.equal(firstRun.shouldSave, true);

  // Simulate moving game folder from LibA to LibB.
  fs.mkdirSync(path.dirname(newDir), { recursive: true });
  fs.renameSync(oldDir, newDir);
  const newExe = path.join(newDir, 'bin', 'x64', 'CyberGame.exe');

  const secondRun = await followMovedGames({
    state,
    games: [{ launcher: 'GOG', storeId: '1207664643', name: 'CyberGame', dir: newDir }],
    keyFor,
    userData
  });
  assert.equal(secondRun.moves.length, 1);
  assert.equal(secondRun.moves[0].from, oldDir);
  assert.equal(secondRun.moves[0].to, newDir);
  assert.equal(state.posters[keyFor(newDir)], path.join(userData, 'posters', 'custom.jpg'));
  assert.equal(state.scans[keyFor(newDir)].dir, newDir);
  assert.deepEqual(state.favorites, [newDir]);
  assert.equal(state.recents[0].dir, newDir);
  assert.equal(readGamePreference(state.apiOverrides, newDir, newExe), 'd3d12');
  assert.equal(readGamePreference(state.reshadeProxy, newDir, newExe), 'd3d11');
  assert.equal(readGamePreference(state.optiscalerVersion, newDir, null), '0.1.1.5');
  assert.equal(fs.existsSync(componentRecordPath(mgmtRoot, oldDir)), false);
  const migratedRecord = JSON.parse(fs.readFileSync(componentRecordPath(mgmtRoot, newDir), 'utf8'));
  assert.equal(migratedRecord.dir, path.resolve(newDir));
  assert.equal(state.presetMoves.length, 1);
});

test('Xbox move detection uses store identity even when titles match or change', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nf-xbox-move-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const old = path.join(root,'old'), other = path.join(root,'other'), moved = path.join(root,'moved');
  const state = {favorites:[old]};
  const game = (dir,storeId,name) => ({dir,storeId,name,launcher:'Xbox'});
  const scan = games => followMovedGames({state,keyFor,games});
  fs.mkdirSync(old);
  scan([game(old,'package-a','Same title')]);
  fs.renameSync(old,moved);
  fs.mkdirSync(other);
  assert.deepEqual(scan([game(other,'package-b','Same title')]).moves,[]);
  assert.deepEqual(state.favorites,[old]);
  assert.equal(scan([game(other,'package-b','Same title'), game(moved,'package-a','Localized title')]).moves.length,1);
  assert.deepEqual(state.favorites,[moved]);
});

test('an unmounted Linux Steam volume is not mistaken for a move to another live copy', t => {
  const {linuxVolumes} = require('../src/core/moved-games');
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nf-volume-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const old = path.join(root,'old'), dest = path.join(root,'live');
  fs.mkdirSync(old);
  const base = '1 0 8:1 / / rw - ext4 /dev/root rw';
  let mounts = linuxVolumes(base + '\n2 1 8:17 / /media/Steam\\040Disk rw - ext4 /dev/usb rw');
  const state = {favorites:[old]};
  const scan = dir => followMovedGames({state,keyFor,games:[{dir,launcher:'Steam',id:123,name:'Game'}],
    volumeFor:location => mounts(location === old ? '/media/Steam Disk/library/Game' : '/games/Game')});
  scan(old);
  fs.renameSync(old,dest);
  mounts = linuxVolumes(base);
  assert.deepEqual(scan(dest).moves,[]);
  assert.deepEqual(state.favorites,[old]);
});

test('foreign-installs detects DLSS 5 Master, DLSS5Manager, RHI, and fixes ReShade error 1114 via LoadFromDllMain', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-foreign-1114-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const gameDir = path.join(root, 'SomeGame');
  const localAppData = path.join(root, 'LocalAppData');
  fs.mkdirSync(path.join(gameDir, '_DLSS5Master_Backup'), { recursive: true });
  fs.writeFileSync(
    path.join(gameDir, '_DLSS5Master_Backup', 'manifest.json'),
    JSON.stringify({ Route: 'uplift', Exe: 'Game.exe', Replaced: [{ Rel: 'nvngx_dlss.dll' }], Added: ['dxgi.dll'] })
  );

  fs.mkdirSync(path.join(localAppData, 'DLSS5Manager', 'Installs'), { recursive: true });
  const targetDll = path.join(gameDir, 'nvngx_dlss.dll');
  fs.writeFileSync(targetDll, 'dll');
  fs.writeFileSync(
    path.join(localAppData, 'DLSS5Manager', 'Installs', 'rec1.json'),
    JSON.stringify({
      ExecutablePath: path.join('E:\\OldSteam\\steamapps\\common\\SomeGame', 'Game.exe'),
      Files: [{ TargetPath: 'E:\\OldSteam\\steamapps\\common\\SomeGame\\nvngx_dlss.dll', WasExisting: true }]
    })
  );
  fs.writeFileSync(path.join(gameDir, 'Game.exe'), 'exe');

  fs.mkdirSync(path.join(localAppData, 'RHI'), { recursive: true });
  fs.writeFileSync(path.join(gameDir, 'renodx-game.addon64'), 'addon');
  fs.writeFileSync(
    path.join(localAppData, 'RHI', 'installed.json'),
    JSON.stringify([{ InstallPath: gameDir, InstalledFileName: 'renodx-game.addon64', ModName: 'RenoDX HDR' }])
  );

  const foreign = inspectForeignInstalls(gameDir, { hasOwnManifest: false, localAppData });
  assert.deepEqual(foreign.map(item => item.id), ['dlss5-master', 'dlss5-manager', 'rhi']);

  // ReShade error 1114 detection & fix
  const addonFile = path.join(gameDir, 'renodx-dlss5.addon64');
  fs.writeFileSync(addonFile, 'addon');
  fs.writeFileSync(
    path.join(gameDir, 'ReShade.log'),
    '12:00:01 | ERROR | Failed to load "D:\\SomeGame\\renodx-dlss5.addon64" with error code 1114!\r\n'
  );
  fs.writeFileSync(path.join(gameDir, 'ReShade.ini'), '[ADDON]\r\nDisabledAddons=\r\n');

  const scan = { chosen: { path: path.join(gameDir, 'Game.exe'), rel: 'Game.exe', api: 'dxgi' } };
  const before = inspectReShadeEarlyLoad(gameDir, scan, null);
  assert.equal(before.needed, true);
  assert.deepEqual(before.addons, ['renodx-dlss5.addon64']);

  const applied = await applyReShadeEarlyLoad(gameDir);
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.addons, ['renodx-dlss5.addon64']);
  const iniAfter = fs.readFileSync(path.join(gameDir, 'ReShade.ini'), 'utf8');
  assert.match(iniAfter, /LoadFromDllMain=renodx-dlss5\.addon64/);
  assert.equal(inspectReShadeEarlyLoad(gameDir, scan, null).needed, false);
});

test('ReShade 1114 repair filters unrelated plugins and other failures in the same log', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'nf-reshade-filter-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const names = ['ShaderToggler.addon64','renodx-mfgunlock.addon64','renodx-dlss5.addon64'];
  for (const name of names) fs.writeFileSync(path.join(dir,name),'fixture');
  const lines = names.map((name,i) => "ERROR | Failed to load add-on from '" + path.join(dir,name) + "' with error code " + (i === 2 ? 126 : 1114) + "!");
  fs.writeFileSync(path.join(dir,'ReShade.log'),lines.join('\n'));
  assert.deepEqual(inspectReShadeEarlyLoad(dir,null,null).addons,[names[1]]);
  await applyReShadeEarlyLoad(dir);
  const text = fs.readFileSync(path.join(dir,'ReShade.ini'),'utf8');
  assert.match(text,/LoadFromDllMain=renodx-mfgunlock\.addon64/);
  assert.doesNotMatch(text,/ShaderToggler|renodx-dlss5/);
});

test('launch-game honors requestedExe for non-Steam multi-EXE games and game-filters detects upgradable DLSS', async t => {
  assert.equal(
    gameFilters.hasDlssUpdate({ cached: { managed: true, dlss: '310.9.1.0' } }, '310.9.16.0'),
    true
  );
  assert.equal(
    gameFilters.hasDlssUpdate({ cached: { managed: false, dlss: '3.7.0.0' } }, '310.9.16.0'),
    false,
    'unmanaged games should not show deployed component update indicator'
  );
  assert.equal(
    gameFilters.matches({ name: 'Starred', favorite: false, cached: { ok: true } }, { favorite: 'only' }),
    false
  );
  assert.equal(
    gameFilters.matches({ name: 'Starred', favorite: true, cached: { ok: true } }, { favorite: 'only' }),
    true
  );

  // Verify launch-game in main.js launches the second selected EXE on non-Steam games
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-launch-exe-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const gameDir = path.join(root, 'MultiExeGame');
  fs.mkdirSync(path.join(gameDir, 'Binaries'), { recursive: true });
  const exe1 = path.join(gameDir, 'LauncherGame.exe');
  const exe2 = path.join(gameDir, 'Binaries', 'RealShipping.exe');
  fs.writeFileSync(exe1, '1');
  fs.writeFileSync(exe2, '2');

  const mainFile = path.resolve(__dirname, '../main.js');
  const realRequire = createRequire(mainFile);
  const handlers = new Map();
  let openedExe = null;
  const electron = {
    app: { setAppUserModelId() {}, whenReady: () => ({ then() {} }), on() {}, getPath: () => root, getVersion: () => '0.1.4' },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    dialog: {},
    shell: { openPath: async p => { openedExe = p; return ''; }, openExternal: async () => {} },
    BrowserWindow: { fromWebContents: () => ({}) }
  };
  const host = Object.create(process);
  host.on = () => host;
  const context = vm.createContext({
    require: name => name === 'electron' ? electron
      : name === './src/core/scan.js' ? {
          scanGame: async () => ({
            chosen: { path: exe1, rel: 'LauncherGame.exe' },
            exeCandidates: [{ path: exe1, rel: 'LauncherGame.exe' }, { path: exe2, rel: 'Binaries\\RealShipping.exe' }]
          }),
          scanSource: () => ({ ok: false })
        }
      : realRequire(name),
    __dirname: path.dirname(mainFile),
    process: host,
    Buffer,
    console,
    setTimeout,
    clearTimeout
  });
  vm.runInContext(fs.readFileSync(mainFile, 'utf8'), context, { filename: mainFile });

  const res = await handlers.get('launch-game')({}, gameDir, exe2);
  assert.equal(res.ok, true);
  assert.equal(openedExe, exe2);
  fs.unlinkSync(exe2);
  openedExe = null;
  assert.equal((await handlers.get('launch-game')({}, gameDir, exe2)).ok,false);
  assert.equal((await handlers.get('launch-game')({}, gameDir, path.join(gameDir,'NotScanned.exe'))).ok,false);
  assert.equal(openedExe,null);
  assert.equal((await handlers.get('launch-game')({}, gameDir)).ok,true);
  assert.equal(openedExe,exe1);
});

test('ManagedGameUpdates skips locked/anti-cheat games and upgrades ready deployed games safely', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-managed-updates-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const readyDir = path.join(root, 'ReadyGame');
  const lockedDir = path.join(root, 'LockedGame');
  for (const dir of [readyDir, lockedDir]) {
    fs.mkdirSync(path.join(dir, '_DLSS5_Backup'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Game.exe'), 'exe');
    fs.writeFileSync(
      path.join(dir, '_DLSS5_Backup', 'manifest.json'),
      JSON.stringify({ version: 1, route: 'native', game: { dir, exe: 'Game.exe', api: 'dxgi' }, replaced: [], added: [] })
    );
  }

  let appliedDirs = [];
  const fakeLibrary = {
    async list() {
      return {
        packages: [{
          id: 'pkg-sr-new',
          component: 'dlss-sr',
          version: '310.9.16',
          present: true,
          compatibility: { ready: true },
          files: [{ rel: 'nvngx_dlss.dll', version: '310.9.16.0', bitness: 64, size: 1024 }]
        }]
      };
    },
    profile: () => ({ selected: {} }),
    apply: async (dir) => {
      appliedDirs.push(dir);
      return { ok: true, changed: 1 };
    }
  };
  const fakeReviews = {
    inventory: async () => ({rows:[{name:'nvngx_dlss.dll',bitness:64,present:true,selectionTarget:true}]}),
    read: (dir) => ({ lock: dir === lockedDir ? { at: 'now', files: {} } : null }),
    plan: async (dir) => ({
      conflicts: [],
      signature: 'sig-' + path.basename(dir),
      rows: [{
        rel: 'nvngx_dlss.dll',
        scope: 'game',
        action: 'replace',
        before: { version: '310.9.1', size: 1000 },
        after: { version: '310.9.16', size: 1024 }
      }]
    }),
    confirmReviewed: async (_dir, _req, work, sig) => {
      assert.equal(sig, 'sig-ReadyGame');
      return work();
    }
  };

  const updater = new ManagedGameUpdates({
    discoverGames: () => [{ dir: readyDir, name: 'ReadyGame' }, { dir: lockedDir, name: 'LockedGame' }],
    getLibrary: () => fakeLibrary,
    getReviews: () => fakeReviews
  });

  const preview = await updater.preview();
  assert.equal(preview.ok, true);
  assert.equal(preview.games.length, 2);
  assert.equal(preview.games.find(g => g.name === 'ReadyGame').status, 'ready');
  assert.equal(preview.games.find(g => g.name === 'LockedGame').status, 'skipped');

  const progress = [];
  const applied = await updater.apply(preview.token, [readyDir], event => progress.push(event));
  assert.deepEqual(progress, [{dir:readyDir, name:'ReadyGame', index:1, total:1}]);
  assert.equal(applied.ok, true);
  assert.equal(applied.updatedCount, 1);
  assert.deepEqual(appliedDirs, [readyDir]);
});
