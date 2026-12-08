'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { steam } = require('../src/library');
const { protonCandidates } = require('../src/core/proton');

test('Linux per-executable and OptiScaler choices preserve unique legacy settings and isolate colliding paths', () => {
  const tree = {'/':['games'], '/games':['Title'], '/games/Title':['Game.exe']};
  function load(name, overrides) {
    const file = require.resolve('../src/core/' + name), original = createRequire(file);
    const module = {exports:{}};
    vm.runInNewContext(fs.readFileSync(file,'utf8'), {module,process:{platform:'linux'},
      require:id=>id === 'node:path' ? path.posix : overrides[id] || original(id)}, {filename:file});
    return module.exports;
  }
  const paths = load('path-key', {'node:fs':{readdirSync:dir=>tree[dir] || []}});
  const {readGamePreference,writeGamePreference} = load('game-api', {'./path-key':paths});
  const dir = '/games/Title', exe = dir + '/Game.exe';
  const legacyApi = require('node:crypto').createHash('sha256').update('/games/title\0game.exe').digest('hex');
  const overrides = {[legacyApi]:'d3d11'}, builds = {'/games/title':'custom'};
  assert.equal(readGamePreference(overrides,dir,exe),'d3d11');
  assert.equal(readGamePreference(builds,dir),'custom');
  tree[dir].push('game.exe');
  assert.equal(readGamePreference(overrides,dir,exe),undefined);
  tree['/games'].push('title');
  assert.equal(readGamePreference(builds,dir),undefined);
  writeGamePreference(overrides,dir,exe,'d3d12','auto');
  writeGamePreference(builds,dir,null,'release-a','default');
  assert.equal(readGamePreference(overrides,dir,exe),'d3d12');
  assert.equal(readGamePreference(overrides,dir,dir+'/game.exe'),undefined);
  assert.equal(readGamePreference(builds,'/games/title'),undefined);
  writeGamePreference(builds,dir,null,'default','default');
  tree['/games'].pop();
  assert.equal(readGamePreference(builds,dir),'default');
  assert.equal(builds['/games/title'],'custom');
});

test('Linux Steam discovery keeps a secondary-library prefix separate from the Steam client root', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dlss5-linux-steam-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, '.local', 'share', 'Steam');
  const library = path.join(home, 'Games');
  const apps = path.join(library, 'steamapps');
  fs.mkdirSync(path.join(apps, 'common', 'Example Game'), { recursive: true });
  const prefix = path.join(apps, 'compatdata', '123', 'pfx');
  fs.mkdirSync(prefix, { recursive: true });
  fs.mkdirSync(path.join(root, 'appcache', 'librarycache'), { recursive: true });
  fs.mkdirSync(path.join(root, 'steamapps'), { recursive: true });
  fs.writeFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders"\n{\n"0"\n{\n"path" "${library.replace(/\\/g, '\\\\')}"\n}\n}`);
  fs.writeFileSync(path.join(apps, 'appmanifest_123.acf'), '"AppState" { "appid" "123" "name" "Example Game" "installdir" "Example Game" }');

  const games = steam({ platform: 'linux', home });
  assert.equal(games.length, 1);
  assert.equal(games[0].id, '123');
  assert.equal(games[0].protonPrefix, prefix);
  assert.equal(games[0].steamRoot, root, 'the client location is independent of the game compatibility prefix');
  assert.ok(fs.existsSync(games[0].protonPrefix));
  for (const name of ['Proton 8.0', 'Proton 9.0']) {
    const executable = path.join(root, 'steamapps', 'common', name, 'proton');
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.writeFileSync(executable, 'fixture');
  }
  fs.writeFileSync(path.join(path.dirname(prefix), 'config_info'), 'Proton 9.0');
  // Exercise the real prefix consumer without running Wine or changing the
  // test host's platform. The configured tool is read from the second library.
  const file = path.resolve(__dirname, '../src/core/proton.js'), module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, require: createRequire(file), process: { platform: 'linux' } }, { filename: file });
  const context = module.exports.contextForSteamGame(games[0]);
  assert.equal(context.prefix, prefix);
  assert.equal(context.steamRoot, root);
  assert.equal(context.proton, path.join(root, 'steamapps', 'common', 'Proton 9.0', 'proton'));
  const toolsLibrary = path.join(home, 'Compatibility Tools');
  fs.appendFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), '\n"1" { "path" "' + toolsLibrary.replace(/\\/g, '\\\\') + '" }');
  const secondaryTool = path.join(toolsLibrary, 'steamapps', 'common', 'Proton 9.0');
  fs.mkdirSync(secondaryTool, {recursive: true});
  fs.writeFileSync(path.join(secondaryTool, 'proton'), 'fixture');
  fs.writeFileSync(path.join(path.dirname(prefix), 'config_info'), [
    '9.0-204', path.join(secondaryTool, 'files', 'share', 'fonts'), path.join(secondaryTool, 'files', 'lib'), '1'
  ].join('\n'));
  assert.equal(module.exports.contextForSteamGame(games[0]).proton, path.join(secondaryTool, 'proton'));
  for (const owner of [root, toolsLibrary]) {
    const ge = path.join(owner, 'compatibilitytools.d', 'GE-Proton10-3');
    fs.mkdirSync(ge, {recursive:true});
    fs.writeFileSync(path.join(ge, 'proton'), 'fixture');
    fs.writeFileSync(path.join(path.dirname(prefix), 'config_info'), path.join(ge, 'files', 'lib'));
    assert.equal(module.exports.contextForSteamGame(games[0]).proton, path.join(ge, 'proton'));
  }
  const outside = path.join(home, 'GE-Proton99-1');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'proton'), 'fixture');
  fs.writeFileSync(path.join(path.dirname(prefix), 'config_info'), path.join(outside, 'proton'));
  assert.ok(!protonCandidates(root, prefix).includes(path.join(outside, 'proton')));
});

test('Linux game setup and hardware profiles both read the native NVIDIA driver utility', async () => {
  const calls = [];
  const execFile = (file,args,_options,done) => {
    calls.push(file);
    if (file !== 'nvidia-smi') return done(Error('Command not found'));
    const gpu = 'NVIDIA GeForce RTX 5080, 620.10';
    done(null,args[0].includes('memory.total') ? gpu+', 16384, 2048, 14336, 360, 400' : gpu);
  };
  function load(name, overrides = {}) {
    const file = path.resolve(__dirname,'../src/core',name), actual = createRequire(file);
    const module = {exports:{}};
    vm.runInNewContext(fs.readFileSync(file,'utf8'), {module,process:{platform:'linux'},
      require:id=>overrides[id] || (id === 'child_process' ? {execFile} : actual(id))}, {filename:file});
    return module.exports;
  }
  const guards = load('install-guards.js');
  const manager = load('combined-manager.js',{'./install-guards':guards});
  const rows = await guards.gpuInfo();
  const hardware = await manager.detectHardwareEnvironment(true);
  assert.equal(rows?.[0]?.name,'NVIDIA GeForce RTX 5080');
  assert.equal(hardware.gpu.detected,true);
  assert.equal(hardware.gpu.vramTotalMB,16384);
  assert.deepEqual(calls,['nvidia-smi','nvidia-smi']);
});

test('configured Proton tool is preferred for a Steam prefix', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dlss5-proton-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const prefix = path.join(root, 'steamapps', 'compatdata', '123', 'pfx');
  for (const version of ['Proton 8.0', 'Proton 9.0']) {
    const file = path.join(root, 'steamapps', 'common', version, 'proton');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  }
  fs.mkdirSync(prefix, { recursive: true });
  fs.writeFileSync(path.join(path.dirname(prefix), 'config_info'), 'Proton 9.0');
  assert.equal(protonCandidates(root, prefix)[0], path.join(root, 'steamapps', 'common', 'Proton 9.0', 'proton'));
});

test('GE-Proton-only setup uses the discovered command and the selected game prefix', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ge-proton-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const tool = path.join(root, 'compatibilitytools.d', 'GE-Proton9-27', 'proton');
  const prefix = path.join(root, 'steamapps', 'compatdata', '123', 'pfx');
  fs.mkdirSync(path.dirname(tool), {recursive:true});
  fs.mkdirSync(prefix, {recursive:true});
  fs.writeFileSync(tool, 'fixture');
  const file = require.resolve('../src/core/proton'), original = createRequire(file);
  const module = {exports:{}}, calls = [];
  const spawn = (...args) => {
    calls.push(args);
    const {EventEmitter} = require('node:events');
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    process.nextTick(() => child.emit('close', 0));
    return child;
  };
  vm.runInNewContext(fs.readFileSync(file,'utf8'), {module, setTimeout, clearTimeout,
    require:id => id === 'child_process' ? {spawn} : original(id), process:{platform:'linux',env:{}}}, {filename:file});
  const ctx = module.exports.contextForSteamGame({steamRoot:root,protonPrefix:prefix,id:'123'});
  const command = module.exports.createSetupRunner(ctx);
  const game = path.join(root,'Game.exe'), setup = path.join(root,'ReShade Setup.exe');
  assert.equal((await command(setup, [game, '--api', 'dxgi'], () => {})).code, 0);
  assert.equal(calls.length, 1);
  const [executable,args,options] = calls[0];
  assert.equal(executable, tool);
  assert.deepEqual(Array.from(args), ['run',setup,game,'--api','dxgi']);
  assert.equal(options.env.WINEPREFIX, prefix);
  assert.equal(options.env.STEAM_COMPAT_DATA_PATH, path.dirname(prefix));
  assert.equal(options.env.STEAM_COMPAT_CLIENT_INSTALL_PATH, root);
  assert.equal(options.env.STEAM_COMPAT_APP_ID, '123');
});
