'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const opti = require('../src/core/optiscaler');
const routes = require('../src/shared/install-routes');
const guards = require('../src/core/install-guards');
const renodx = require('../src/core/renodx-release');
const ini = require('../src/core/feeder-config');

test('a matching forwarder fingerprint alone does not authorize taking another installer’s file', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'nf-forwarder-owner-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const name = 'nvngx.dll_dlssnr.dll';
  const source = path.join(__dirname,'../vendor/runtime-tests/components/OptiScaler-0.2.0-patch1',name);
  const dest = path.join(dir,name);
  fs.copyFileSync(source,dest);
  assert.throws(()=>opti.checkConflicts(dir,path.join(dir,'Game.exe'),null,'dxgi',opti.releaseFor('0.9.97')),
    {code:'errOptiConflict'});
  assert.deepEqual(fs.readFileSync(dest),fs.readFileSync(source));
});

test('legacy OptiScaler receipts release edited SM86 settings while keeping the other private files protected', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'nf-sm86-config-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const rel = path.join('bin','OptiScaler','dlssg_sm86','dlssg_sm86.ini');
  const dll = path.join(path.dirname(rel),'plugin.dll');
  const manifest = {game:{exe:path.join('bin','Game.exe')},added:[rel,dll],replaced:[],
    optiscaler:{version:'0.9.97',fixedFiles:{[rel]:'0'.repeat(64),[dll]:'1'.repeat(64)}}};
  fs.mkdirSync(path.dirname(path.join(dir,rel)),{recursive:true});
  fs.writeFileSync(path.join(dir,rel),'[Settings]\nMultiplier=3\n');
  opti.assertOwnedFiles(dir,manifest);
  assert.deepEqual(opti.preserveTunedConfig(dir,manifest).added,[dll]);
  fs.writeFileSync(path.join(dir,dll),'foreign replacement');
  assert.throws(()=>opti.assertOwnedFiles(dir,manifest),{code:'errOptiConflict'});
});

test('OptiScaler is optional, gated by real DLSS, architecture and API', () => {
  const target = { bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12', hasNativeDlss: true };
  assert.deepEqual(routes.routesFor(target), ['native', 'feeder', 'optiscaler', 'renodx']);
  assert.equal(routes.recommendedRoute({ chosen: target, primaryDlss: { rel: 'nvngx_dlss.dll' } }), 'native');
  for (const delta of [{ bitness: 32 }, { hasNativeDlss: false }, { emulator: { key: 'xenia' } }, { api: 'd3d9' }, { api: 'd3d8' }, { api: 'opengl' }, { apiLabel: 'DirectX 10' }]) {
    assert.equal(routes.routesFor({ ...target, ...delta }).includes('optiscaler'), false);
  }
  assert.equal(routes.routesFor({ ...target, apiLabel: 'DirectX 11' }).includes('optiscaler'), true);
  assert.equal(routes.routesFor({ ...target, api: 'vulkan' }).includes('optiscaler'), true);
  assert.equal(routes.nativeDlssPresent({ primaryDlss: { rel: 'nvngx_dlss.dll' }, install: { added: ['NVNGX_DLSS.DLL'] } }), false);
});

test('OptiScaler configuration arms NR but preserves unrelated preferences', () => {
  const text = '[DlssNr]\nEnabled=false\nIntensity=0.65\n[FrameGen]\nEnabled=false\n[Upscalers]\nDx11Upscaler=dlss\n[Other]\nSetting=keep\n';
  const target = { exePath: 'C:\\Games\\Actual Game.exe', api: 'dxgi', apiLabel: 'DirectX 11' };
  const configured = opti.configure(text, target);
  assert.equal(ini.getIni(configured, 'DlssNr', 'Enabled'), 'true');
  assert.equal(ini.getIni(configured, 'DlssNr', 'Intensity'), '0.65');
  assert.equal(ini.getIni(configured, 'Upscalers', 'Dx11Upscaler'), 'ffx_12');
  assert.equal(ini.getIni(configured, 'FrameGen', 'Enabled'), 'false');
  assert.equal(ini.getIni(configured, 'Other', 'Setting'), 'keep');
  assert.equal(ini.getIni(configured, 'Plugins', 'LoadAsiPlugins'), 'false');
  assert.equal(opti.configure(configured, target), configured);
  assert.equal(ini.getIni(opti.configure('', { ...target, api: 'vulkan' }), 'Upscalers', 'VulkanUpscaler'), 'ffx_12');
  assert.equal(ini.getIni(opti.configure('', { ...target, apiLabel: 'DirectX 12' }), 'Upscalers', 'Dx12Upscaler'), 'dlss');
});

test('GPU requirements and process guards reject known unsupported/running targets', async () => {
  assert.equal(guards.gpuSupported([{ name: 'NVIDIA GeForce RTX 5090', driver: '616.56' }]), true);
  assert.equal(guards.gpuSupported([{ name: 'NVIDIA GeForce RTX 5090 Laptop GPU', driver: '617.00' }]), true);
  assert.equal(guards.gpuSupported([{ name: 'NVIDIA GeForce RTX 4090', driver: '617.00' }]), false);
  assert.equal(guards.gpuSupported([{ name: 'NVIDIA GeForce RTX 5090', driver: '616.55' }]), false);
  // The card is refused; an older driver is only a warning, so the install path
  // asks these two separately.
  assert.equal(guards.gpuModelSupported([{ name: 'NVIDIA GeForce RTX 5090', driver: '610.00' }]), true);
  assert.equal(guards.driverSupported([{ name: 'NVIDIA GeForce RTX 5090', driver: '610.00' }]), false);
  assert.equal(guards.gpuModelSupported([{ name: 'NVIDIA GeForce RTX 4090', driver: '617.00' }]), false);
  assert.equal(guards.driverSupported([{ name: 'NVIDIA GeForce RTX 5080', driver: '617.00' }]), true);
  // The driver range upstream measured faulting inside NVIDIA's neural runtime
  // is a warning of its own, independent of the OptiScaler requirements - and it
  // belongs to the consumer that faults, not to the driver. A 4.x build:
  const four = 'd5adf82eb44b065f4c590ac91fe824bab07afea0eb9f994bde936710c8593952';
  assert.equal(guards.driverNeuralFault([{ name: 'NVIDIA GeForce RTX 5090', driver: '616.56' }], four), false);
  assert.equal(guards.driverNeuralFault([{ name: 'NVIDIA GeForce RTX 5090', driver: '616.64' }], four), true);
  assert.equal(guards.driverNeuralFault([{ name: 'NVIDIA GeForce RTX 4070', driver: '616.86' }], four), true);
  assert.equal(guards.driverNeuralFault([{ name: 'NVIDIA GeForce RTX 5090', driver: '610.00' }], four), false);
  assert.equal(guards.driverNeuralFault(null, four), false);
  // ...and the consumer this app ships, which upstream measured passing the same
  // self-test on a later driver than the one this warning was written for. Every
  // install used to open with this question; none does now.
  assert.equal(guards.driverNeuralFault([{ name: 'NVIDIA GeForce RTX 5090', driver: '617.14' }]), false);
  assert.equal(renodx.faults(renodx.CONSUMER.sha256), false);
  assert.equal(renodx.faults(four), true);
  assert.equal(guards.driverNames([{ name: 'RTX 5090', driver: '616.64' }]), 'RTX 5090 - 616.64');
  // Blackwell is the requirement, not the name: the professional boards report
  // themselves as "RTX PRO 6000 Blackwell" and were refused for not being 50xx.
  assert.equal(guards.gpuModelSupported([{ name: 'NVIDIA RTX PRO 6000 Blackwell Workstation Edition', driver: '616.56' }]), true);
  assert.equal(guards.gpuModelSupported([{ name: 'NVIDIA RTX PRO 5000 Blackwell', driver: '616.56' }]), true);
  assert.equal(guards.driverSupported([{ name: 'NVIDIA RTX PRO 6000 Blackwell', driver: '616.56' }]), true);
  // An older professional card of the same family name is still refused.
  assert.equal(guards.gpuModelSupported([{ name: 'NVIDIA RTX PRO 6000 Ada Generation', driver: '617.00' }]), false);
  assert.equal(guards.gpuModelSupported([{ name: 'NVIDIA RTX A6000', driver: '617.00' }]), false);
  const root = path.resolve('test-fixture-game');
  const game = path.join(root, 'Game.exe');
  const rows = [{ Name: 'Game.exe', ExecutablePath: game, ProcessId: -1 }, { Name: 'Game.exe', ExecutablePath: null, ProcessId: -2 }, { Name: 'Other.exe', ExecutablePath: path.resolve('elsewhere', 'Other.exe'), ProcessId: -3 }];
  assert.equal(guards.matchingProcesses(rows, root, game).length, 2);
  await assert.rejects(guards.assertGameClosed(root, game, async () => JSON.stringify(rows)), { code: 'errGameRunning' });
  const helper = path.join(root,'host64','dlss5-feed-host64.exe');
  const unnamed = async () => JSON.stringify([{Name:path.basename(helper),ExecutablePath:null,ProcessId:-4}]);
  await guards.assertGameClosed(root,game,unnamed,() => false);
  await assert.rejects(guards.assertGameClosed(root,game,unnamed,file => file === helper),{code:'errGameRunning'});
  await assert.rejects(guards.assertGameClosed(root,game,async () => { throw Error('unavailable'); },file => file === helper),{code:'errGameRunning'});
  // When the process list cannot be read - PowerShell restricted, a cold WMI
  // call past its timeout - the executable itself is asked instead. A file
  // that opens for writing is not a running game, and the install proceeds;
  // refusing there is what stopped people with a closed game from installing.
  const unavailable = async () => { throw new Error('Access denied'); };
  await guards.assertGameClosed(root, game, unavailable, () => false);
  await assert.rejects(guards.assertGameClosed(root, game, unavailable, () => true), { code: 'errGameRunning' });
  await guards.assertGameClosed(root, game, async () => '[]');
});

test('Windows checks the process behind a read-only game image when WMI is unavailable', {skip:process.platform !== 'win32'}, async t => {
  const {execFile, spawn} = require('node:child_process');
  const exec = require('node:util').promisify(execFile);
  const {once} = require('node:events');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opti-readonly-'));
  const game = path.join(dir, '只读游戏-' + path.basename(dir) + '.exe');
  fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'), game);
  fs.chmodSync(game, 0o444);
  let child;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    fs.chmodSync(game, 0o666);
    fs.rmSync(dir, {recursive:true, force:true});
  });
  const unavailableWmi = (file, args) => args.at(-1).includes('Get-CimInstance')
    ? Promise.reject(Error('WMI unavailable'))
    : exec(file, args, {windowsHide:true}).then(result => result.stdout);
  const unavailableShell = (file, args) => path.basename(file) === 'tasklist.exe'
    ? exec(file, args, {windowsHide:true}).then(result => result.stdout)
    : Promise.reject(Error('PowerShell unavailable'));
  assert.equal(guards.executableLocked(game), false);
  await guards.assertGameClosed(dir, game, unavailableWmi);
  await guards.assertGameClosed(dir, game, unavailableShell);
  child = spawn(game, ['/D', '/Q'], {windowsHide:true, stdio:'pipe'});
  await once(child, 'spawn');
  assert.equal(await guards.gameImagesInUse(dir, game), true);
  await assert.rejects(guards.assertGameClosed(dir, game, unavailableWmi), {code:'errGameRunning'});
  await assert.rejects(guards.assertGameClosed(dir, game, unavailableShell), {code:'errGameRunning'});
  fs.chmodSync(game, 0o666);
  assert.equal(guards.executableLocked(game), true);
});

test('unmanaged proxies and ASI loaders are refused; anti-cheat detection remains available for warnings', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opti-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'dxgi.dll'), 'another mod');
  assert.throws(() => opti.checkConflicts(dir, path.join(dir, 'Game.exe'), null, 'dxgi'), { code: 'errOptiConflict' });
  assert.equal(fs.readFileSync(path.join(dir, 'dxgi.dll'), 'utf8'), 'another mod');
  fs.unlinkSync(path.join(dir, 'dxgi.dll'));
  fs.writeFileSync(path.join(dir, 'OtherMod.asi'), 'user loader');
  assert.throws(() => opti.checkConflicts(dir, path.join(dir, 'Game.exe'), null, 'dxgi'), { code: 'errOptiConflict' });
  fs.mkdirSync(path.join(dir, 'EasyAntiCheat'));
  assert.equal(guards.antiCheatPresent(dir), true);
});
