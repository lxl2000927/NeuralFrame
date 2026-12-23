'use strict';

// Verified upstream binaries in synthetic directories only. No DLL, GPU
// payload, game, batch setup or uninstaller is executed by this test.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const opti = require('../src/core/optiscaler');
const manager = require('../src/core/backend-manager');
const { scanSource, scanGame } = require('../src/core/scan');
const { digest } = require('../src/core/runtime-components');
const ini = require('../src/core/feeder-config');
const pe = require('../src/core/pe');
const journal = require('../src/core/file-journal');

function fakeExe(file) {
  const bytes = Buffer.alloc(300 * 1024);
  bytes.writeUInt16LE(0x5a4d, 0); bytes.writeUInt32LE(0x80, 0x3c);
  bytes.writeUInt32LE(0x00004550, 0x80); bytes.writeUInt16LE(0x8664, 0x84);
  bytes.writeUInt16LE(240, 0x94); bytes.writeUInt16LE(0x20b, 0x98);
  bytes.write('D3D12CreateDevice', 0x1000, 'ascii');
  fs.writeFileSync(file, bytes);
}

async function prepareBuild(root, release) {
  // ensureOptiScaler extracts in place. Other test processes may be reading
  // the common fixture at the same time, so only share its input archive.
  const cache = path.join(root,'cache'), name = 'OptiScaler-' + release.version;
  const fixture = path.join(__dirname,'../vendor/runtime-tests/components',name);
  const local = path.join(cache,'components',name);
  fs.mkdirSync(local,{recursive:true});
  if (fs.existsSync(fixture+'.zip')) fs.copyFileSync(fixture+'.zip',local+'.zip');
  const companion=path.join(fixture,'private-streamline.zip');
  if (release.layout.streamline && fs.existsSync(companion)) fs.copyFileSync(companion,path.join(local,'private-streamline.zip'));
  const license = 'OptiScaler-GPL-3.0.txt';
  if (release.licenseHash && fs.existsSync(path.join(fixture,license)))
    fs.copyFileSync(path.join(fixture,license),path.join(local,license));
  return opti.ensureOptiScaler(cache,release.version);
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opti-payload-test-'));
  try {
    const source = scanSource(require('../test/fixtures/payload').root);
    {
      const release = opti.releaseFor('0.9.97'), bundle = await prepareBuild(root,release);
      const {simulate}=require('../src/core/preview-fs');
      const verify=()=>simulate(()=>opti.ensureOptiScaler(path.join(root,'cache'),release.version));
      let heartbeats=0;
      const tick=setInterval(()=>heartbeats++,5);
      const read=fs.readFileSync;
      fs.readFileSync=function(file,...args) {
        if (file===bundle+'.zip') throw Error('full archive read on the main thread');
        return read.call(this,file,...args);
      };
      try { await verify(); } finally { clearInterval(tick); fs.readFileSync=read; }
      assert.ok(heartbeats>0,'the event loop must advance during archive verification');
      const cacheIni=path.join(bundle,'OptiScaler.ini'), cachedIni=fs.readFileSync(cacheIni);
      fs.appendFileSync(cacheIni,'; modified after preview');
      await assert.rejects(verify(),error=>error.dependencies?.includes('optiscaler:'+release.version));
      fs.writeFileSync(cacheIni,cachedIni);
      const dir=path.join(root,'chinese-menu'), exePath=path.join(dir,'Game.exe');
      fs.mkdirSync(dir);fakeExe(exePath);
      const options={gameDir:dir,exePath,api:'dxgi',apiLabel:'DirectX 12',bitness:64,route:'optiscaler',
        source:{payload:[]},optiVersion:release.version,optiRoot:bundle};
      const privateRel='OptiScaler/streamline/sl.interposer.dll', original=path.join(dir,privateRel);
      const foreign = path.join(dir,'nvngx.dll_dlssnr.dll');
      fs.writeFileSync(foreign,'another tool');
      await assert.rejects(manager.install(options), {code:'errOptiConflict'});
      assert.equal(fs.readFileSync(foreign,'utf8'),'another tool');
      assert.equal(manager.readManifest(dir),null);
      fs.unlinkSync(foreign);
      fs.mkdirSync(path.dirname(original),{recursive:true});
      fs.writeFileSync(original,'foreign');
      await assert.rejects(manager.install(options),/配套文件与所选构建不符/);
      assert.equal(fs.readFileSync(original,'utf8'),'foreign');
      assert.equal(fs.existsSync(path.join(dir,'dxgi.dll')),false);
      fs.copyFileSync(path.join(bundle,privateRel),original);
      const reviews=new (require('../src/core/component-review').ComponentReview)(path.join(root,'review'));
      const request={kind:'install',route:'optiscaler'},work=async()=>({ok:true,manifest:await manager.install(options)});
      const {preview}=await reviews.run(dir,request,work);
      assert.equal(preview.rows.find(row=>row.rel===path.normalize(privateRel)).purpose,'reuse');
      await reviews.run(dir,request,work,preview.token);
      assert.equal(ini.getIni(ini.readText(path.join(dir,'OptiScaler.ini')),'DlssNr','Enabled'),'false');
      assert.equal(fs.existsSync(path.join(dir,'nvngx_dlssnr.dll')),false);
      assert.equal(fs.existsSync(path.join(dir,'sl.interposer.dll')),false);
      assert.ok(opti.installed(exePath,'dxgi',manager.readManifest(dir).optiscaler));
      const sr=source.payload.find(file=>file.name==='nvngx_dlss.dll');
      const nr=source.payload.find(file=>file.name==='nvngx_dlssnr.dll');
      fs.copyFileSync(sr.path,path.join(dir,sr.name));
      const gameModel=path.join(dir,nr.name);
      fs.copyFileSync(nr.path,gameModel);
      const neural=require('../src/core/neural-models');
      const activate=mode=>neural.applyNeuralModelSelection(dir,{exePath,mode,payloadDir:require('../test/fixtures/payload').root,
        userDataDir:root,gpuName:'NVIDIA GeForce RTX 4070 Laptop GPU'});
      const modelRequest={kind:'enhanced',neuralMode:'latest_compatible'};
      const modelPreview=(await reviews.run(dir,modelRequest,()=>activate('latest_compatible'))).preview;
      assert.equal(modelPreview.rows.find(row=>row.rel===nr.name)?.purpose,'reuse');
      await reviews.run(dir,modelRequest,()=>activate('latest_compatible'),modelPreview.token);
      const receipt=manager.readManifest(dir);
      assert.ok(!receipt.added.includes(nr.name) && !receipt.replaced.some(file=>file.rel===nr.name));
      await activate('off');
      assert.equal(digest(gameModel),digest(nr.path));
      const tuned = path.join(dir,'OptiScaler/dlssg_sm86/dlssg_sm86.ini');
      fs.appendFileSync(tuned,'\n; custom settings\n');
      const tunedBytes = fs.readFileSync(tuned);
      await manager.install(options);
      assert.deepEqual(fs.readFileSync(tuned),tunedBytes);
      const owned=path.join(dir,'OptiScaler/streamline/sl.common.dll');
      fs.writeFileSync(owned,'external replacement');
      await assert.rejects(manager.restore(dir),/已被修改/);
      assert.equal(fs.readFileSync(owned,'utf8'),'external replacement');
      fs.copyFileSync(path.join(bundle,'OptiScaler/streamline/sl.common.dll'),owned);
      await manager.restore(dir);
      assert.deepEqual(fs.readFileSync(tuned),tunedBytes);
      const menu = require('../src/core/game-menu');
      assert.equal(menu.hasBackup(dir),false);
      const backupRoot = require('../src/core/apply').backupRoot(dir);
      const archive = path.join(backupRoot, fs.readdirSync(backupRoot).find(name => name.startsWith('manifest.json.done')));
      const archived = JSON.parse(fs.readFileSync(archive,'utf8'));
      assert.ok(!archived.added.includes(path.relative(dir,tuned)));
      archived.added.push(path.relative(dir,tuned));
      fs.writeFileSync(archive,JSON.stringify(archived));
      assert.equal(menu.hasBackup(dir),false,'older archives must ignore a retained custom INI too');
      assert.equal(await manager.restore(dir),false);
      fs.copyFileSync(path.join(bundle,path.relative(dir,tuned)),tuned);
      assert.equal(menu.hasBackup(dir),false,'resetting the INI alone cannot resurrect a retired installation');
      assert.equal(digest(original),digest(path.join(bundle,privateRel)));
      assert.equal(fs.existsSync(owned),false);
      // Also cover switching away with a receipt from before INIs were editable.
      fs.unlinkSync(tuned);
      await manager.install(options);
      const legacy=manager.readManifest(dir), rel=path.relative(dir,tuned);
      legacy.optiscaler.fixedFiles[rel]=digest(tuned);
      await require('../src/core/apply').saveActiveManifest(dir,legacy);
      fs.writeFileSync(tuned,tunedBytes);
      const fork=opti.releaseFor('0.8.92-presr');
      await manager.install({...options,source,optiVersion:fork.version,optiRoot:await prepareBuild(root,fork)});
      assert.deepEqual(fs.readFileSync(tuned),tunedBytes);
      await manager.restore(dir);
      assert.deepEqual(fs.readFileSync(tuned),tunedBytes);
      console.log('PASS: Chinese 0.9.97 private Streamline bundle, optional NR, reviewed reuse, conflict and restore');
    }
    const optiRoot = await prepareBuild(root,opti.RELEASE);
    // Neither legacy dependency is allowed to acquire a new owner after planning.
    for (const rel of ['OptiScaler/libxess.dll', opti.RELEASE.layout.forwarder]) {
      const dir = path.join(root, 'late-' + path.basename(rel));
      fs.mkdirSync(dir);
      const exePath = path.join(dir, 'Game.exe'), target = path.join(dir, rel);
      fakeExe(exePath);
      let injected = false;
      const config = {gameDir: dir, exePath, api: 'dxgi', apiLabel: 'DirectX 12', bitness: 64, source, route: 'optiscaler', optiRoot};
      await assert.rejects(manager.install(config, ({code, params}) => {
        if (code !== 'added' || params.rel !== 'dxgi.dll') return;
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.writeFileSync(target, 'external file', {flag: 'wx'});
        injected = true;
      }), {code: 'errPreviewChanged'});
      assert.ok(injected);
      assert.equal(fs.readFileSync(target, 'utf8'), 'external file');
      assert.equal(fs.existsSync(path.join(dir, 'dxgi.dll')), false);
      assert.equal(manager.readManifest(dir), null);
      assert.equal(journal.hasPendingRecovery(dir), false);
    }
    console.log('PASS: late legacy DLL and forwarder creation cancel deployment without losing either external file');
    for (const route of ['native', 'feeder']) {
      const dir = path.join(root, route);
      fs.mkdirSync(dir);
      const exePath = path.join(dir, 'RealTarget.exe');
      fakeExe(exePath);
      fs.copyFileSync(source.payload.find(f => f.name === 'nvngx_dlss.dll').path, path.join(dir, 'nvngx_dlss.dll'));
      fs.copyFileSync(path.join(source.feeder.vulkanLayerDir, 'ReShade64.dll'), path.join(dir, 'dxgi.dll'));
      fs.writeFileSync(path.join(dir, 'ReShade.ini'), '[GENERAL]\nPresetPath=.\\UserPreset.ini\n[STYLE]\nAlpha=0.77\n');
      fs.writeFileSync(path.join(dir, 'UserPreset.ini'), 'Techniques=UserEffect@User.fx\n[User.fx]\nStrength=0.5\n');
      fs.writeFileSync(path.join(dir, 'unrelated.txt'), 'keep');
      const originals = Object.fromEntries(fs.readdirSync(dir).map(name => [name, digest(path.join(dir, name))]));
      const config = { gameDir: dir, exePath, api: 'dxgi', apiLabel: 'DirectX 12', bitness: 64, source, optiRoot,
        route, installReShade: true, addMissingDlss: true, addStreamline: false, upgradeReShade: false };
      await manager.install(config);
      const newline = fs.readFileSync(path.join(dir, 'UserPreset.ini'), 'utf8').includes('\r\n') ? '\r\n' : '\n';
      fs.appendFileSync(path.join(dir, 'UserPreset.ini'), `${newline}UserTune=0.8${newline}`);
      const preset = fs.readFileSync(path.join(dir, 'UserPreset.ini'), 'utf8');
      opti.checkConflicts(dir, exePath, manager.readManifest(dir), 'dxgi');
      await manager.install({ ...config, route: 'optiscaler' });
      assert.equal(pe.versionMentions(path.join(dir, 'dxgi.dll'), 'OptiScaler'), true);
      assert.equal((await scanGame(dir)).install.optiscaler.installed, true);
      assert.equal(fs.existsSync(path.join(dir, 'renodx-dlss5.addon64')), false);
      assert.equal(fs.existsSync(path.join(dir, 'dlss5-feed.addon64')), false);
      assert.equal(digest(path.join(dir, 'nvngx_dlss.dll')), originals['nvngx_dlss.dll']);
      const configFile = path.join(dir, 'OptiScaler.ini');
      fs.writeFileSync(configFile, ini.setIni(ini.readText(configFile), 'DlssNr', 'Intensity', '0.42'));
      fs.writeFileSync(path.join(dir, 'OptiScaler', 'user-notes.txt'), 'keep this too');
      await manager.install({ ...config, route: 'optiscaler' });
      assert.equal(ini.getIni(ini.readText(configFile), 'DlssNr', 'Intensity'), '0.42');
      await manager.install(config);
      assert.equal(pe.versionMentions(path.join(dir, 'dxgi.dll'), 'ReShade'), true);
      assert.equal(fs.existsSync(path.join(dir, 'nvngx.dll_dlssnr.dll')), false);
      assert.equal(fs.readFileSync(path.join(dir, 'UserPreset.ini'), 'utf8').trim(), preset.trim());
      assert.equal(fs.readFileSync(path.join(dir, 'OptiScaler', 'user-notes.txt'), 'utf8'), 'keep this too');
      const before = JSON.stringify(manager.readManifest(dir));
      const beforeHook = digest(path.join(dir, 'dxgi.dll'));
      const copyFile = fs.promises.copyFile;
      let failOnce = true;
      fs.promises.copyFile = async (from, to, ...rest) => {
        if (failOnce && to === path.join(dir, 'nvngx.dll_dlssnr.dll')) { failOnce = false; throw new Error('injected copy failure'); }
        return copyFile(from, to, ...rest);
      };
      try { await assert.rejects(manager.install({ ...config, route: 'optiscaler' }), /injected copy failure/); }
      finally { fs.promises.copyFile = copyFile; }
      assert.equal(JSON.stringify(manager.readManifest(dir)), before);
      assert.equal(digest(path.join(dir, 'dxgi.dll')), beforeHook);
      assert.equal(fs.existsSync(journal.pendingPath(dir)), false);
      assert.equal(fs.existsSync(path.join(dir, 'nvngx.dll_dlssnr.dll')), false);
      await manager.install({ ...config, route: 'optiscaler' });
      assert.equal(ini.getIni(ini.readText(configFile), 'DlssNr', 'Intensity'), '0.42');
      await manager.restore(dir);
      for (const [name, hash] of Object.entries(originals)) assert.equal(digest(path.join(dir, name)), hash, name);
      assert.equal(fs.existsSync(configFile), false);
      assert.equal(fs.readFileSync(path.join(dir, 'OptiScaler', 'user-notes.txt'), 'utf8'), 'keep this too');
      console.log(`PASS: real ${route} ↔ OptiScaler round trip, settings, repeat install, failed switch rollback and original restore`);
    }
    const dir = path.join(root, 'vulkan');
    fs.mkdirSync(dir);
    const exePath = path.join(dir, 'Game.exe'); fakeExe(exePath);
    const config = { gameDir: dir, exePath, api: 'vulkan', apiLabel: 'Vulkan', bitness: 64, source, optiRoot, route: 'optiscaler' };
    await manager.install(config);
    assert.equal(pe.getBitness(path.join(dir, 'winmm.dll')), 64);
    assert.equal(fs.existsSync(path.join(dir, 'dxgi.dll')), false);
    assert.equal(ini.getIni(ini.readText(path.join(dir, 'OptiScaler.ini')), 'Upscalers', 'VulkanUpscaler'), 'ffx_12');
    await assert.rejects(manager.install({ ...config, route: 'feeder' }), { code: 'errBackendVulkanSwitch' });
    await manager.restore(dir);
    assert.equal(fs.existsSync(path.join(dir, 'winmm.dll')), false);
    console.log('PASS: Vulkan proxy/bridge configuration and explicit restore-first guard (no registry modified)');
    // The pre-SR fork is a different package of the same project: no forwarder
    // DLL, its licence inside the archive, its own notes file. Switching a game
    // from the forwarded build to it has to take the forwarder away, or the
    // neural pass silently does nothing.
    {
      const presr = opti.releaseFor('0.8.92-presr');
      const forkRoot = await prepareBuild(root,presr);
      const dir = path.join(root, 'presr');
      fs.mkdirSync(dir);
      const exePath = path.join(dir, 'Game.exe'); fakeExe(exePath);
      fs.copyFileSync(source.payload.find(f => f.name === 'nvngx_dlss.dll').path, path.join(dir, 'nvngx_dlss.dll'));
      fs.writeFileSync(path.join(dir, 'unrelated.txt'), 'keep');
      const originals = Object.fromEntries(fs.readdirSync(dir).map(name => [name, digest(path.join(dir, name))]));
      const base = { gameDir: dir, exePath, api: 'dxgi', apiLabel: 'DirectX 12', bitness: 64, source, route: 'optiscaler' };
      // The forwarded build first, so there is a forwarder to leave behind.
      await manager.install({ ...base, optiRoot });
      assert.equal(fs.existsSync(path.join(dir, 'nvngx.dll_dlssnr.dll')), true);
      assert.equal(manager.readManifest(dir).optiscaler.version, opti.RELEASE.version);
      const ownedForwarder=path.join(dir,'nvngx.dll_dlssnr.dll');
      const forwarderBytes=fs.readFileSync(ownedForwarder);
      fs.writeFileSync(ownedForwarder,'replaced by another tool');
      await assert.rejects(manager.install({...base,optiRoot:forkRoot,optiVersion:presr.version}), {code:'errOptiConflict'});
      assert.equal(fs.readFileSync(ownedForwarder,'utf8'),'replaced by another tool');
      fs.writeFileSync(ownedForwarder,forwarderBytes);
      // The initial conflict check passed. Replace the file during the later rollback snapshot.
      const capture = journal.capture;
      let injected = false;
      journal.capture = async (...args) => {
        await capture(...args);
        if (args[1] === ownedForwarder && !injected) {
          injected = true;
          fs.writeFileSync(ownedForwarder, 'changed while retiring');
        }
      };
      try {
        await assert.rejects(manager.install({...base, optiRoot: forkRoot, optiVersion: presr.version}), {code: 'errPreviewChanged'});
      } finally { journal.capture = capture; }
      assert.ok(injected);
      assert.equal(fs.readFileSync(ownedForwarder, 'utf8'), 'changed while retiring');
      assert.equal(manager.readManifest(dir).optiscaler.version, opti.RELEASE.version);
      assert.equal(journal.hasPendingRecovery(dir), false);
      fs.writeFileSync(ownedForwarder,forwarderBytes);
      // Then the fork over it.
      await manager.install({ ...base, optiRoot: forkRoot, optiVersion: presr.version });
      const manifest = manager.readManifest(dir);
      assert.equal(manifest.optiscaler.version, presr.version, 'the manifest names the build that was installed');
      assert.equal(fs.existsSync(path.join(dir, 'nvngx.dll_dlssnr.dll')), false, 'the other build\'s forwarder is gone');
      assert.equal(pe.versionMentions(path.join(dir, 'dxgi.dll'), 'OptiScaler'), true);
      for (const rel of ['OptiScaler.ini', 'nvngx_dlssnr.dll', 'OptiScaler/licenses/LICENSE.GPL-3.0.txt',
        'OptiScaler/licenses/PeripheralWarp_LICENSE.txt', 'OptiScaler/README-DLSSNR.txt',
        'OptiScaler/D3D12_OptiScaler/D3D12Core.dll']) {
        assert.equal(fs.existsSync(path.join(dir, rel)), true, rel);
      }
      // Its own config keys are the ones the app writes, under the same names.
      const config = ini.readText(path.join(dir, 'OptiScaler.ini'));
      assert.equal(ini.getIni(config, 'DlssNr', 'Enabled'), 'true');
      assert.equal(ini.getIni(config, 'ProcessFilter', 'TargetProcessName'), 'Game.exe');
      assert.equal(ini.getIni(config, 'Upscalers', 'Dx12Upscaler'), 'dlss');
      // And the app reports it as installed, which it did not while every build
      // was required to have a forwarder.
      assert.equal((await scanGame(dir)).install.optiscaler.installed, true);
      await require('../src/core/neural-models').applyNeuralModelSelection(dir,{exePath,mode:'off',payloadDir:require('../test/fixtures/payload').root});
      assert.equal((await scanGame(dir)).install.optiscaler.installed,true,'the installed host survives NR being switched off');
      const model = path.join(dir,'nvngx_dlssnr.dll');
      assert.equal(fs.existsSync(model),false);
      await manager.install({...base,optiRoot:forkRoot,optiVersion:presr.version});
      assert.equal(ini.getIni(ini.readText(path.join(dir,'OptiScaler.ini')),'DlssNr','Enabled'),'false');
      assert.equal(fs.existsSync(model),false,'reinstall preserves an explicitly disabled model');
      // A retired path can subsequently be reused by a different tool.
      fs.writeFileSync(ownedForwarder,'new owner after migration');
      await assert.rejects(manager.restore(dir),{code:'errOptiConflict'});
      assert.equal(fs.readFileSync(ownedForwarder,'utf8'),'new owner after migration');
      fs.unlinkSync(ownedForwarder);
      await manager.restore(dir);
      for (const [name, hash] of Object.entries(originals)) assert.equal(digest(path.join(dir, name)), hash, name);
      assert.equal(fs.existsSync(path.join(dir, 'OptiScaler')), false);
      assert.equal(fs.existsSync(path.join(dir, 'OptiScaler.ini')), false);
      assert.equal(fs.existsSync(path.join(dir, 'dxgi.dll')), false);
      console.log('PASS: real pre-SR fork install over the forwarded build, forwarder retired, reported installed, full restore');
    }
    for (const route of ['native', 'feeder', 'optiscaler']) {
      const protectedDir = path.join(root, `consent-${route}`);
      fs.mkdirSync(protectedDir);
      const exe = path.join(protectedDir, 'Game.exe'); fakeExe(exe);
      const antiCheatDir = path.join(protectedDir, 'EasyAntiCheat');
      fs.mkdirSync(antiCheatDir);
      const sentinel = path.join(antiCheatDir, 'test-marker.txt');
      fs.writeFileSync(sentinel, 'Unmodified anti-cheat fixture. Never executed.');
      fs.copyFileSync(source.payload.find(file => file.name === 'nvngx_dlss.dll').path, path.join(protectedDir, 'nvngx_dlss.dll'));
      const nativeHash = digest(path.join(protectedDir, 'nvngx_dlss.dll'));
      const config = { gameDir: protectedDir, exePath: exe, api: 'dxgi', apiLabel: 'DirectX 12', bitness: 64,
        source, optiRoot, route, installReShade: true, addMissingDlss: true, upgradeReShade: false };
      await assert.rejects(manager.install(config), { code: 'errAntiCheatConsent' });
      assert.equal(fs.existsSync(path.join(protectedDir, '_DLSS5_Backup')), false);
      await manager.install({ ...config, antiCheatAcknowledged: true });
      assert.equal(manager.readManifest(protectedDir).route, route);
      assert.equal(Object.hasOwn(manager.readManifest(protectedDir), 'antiCheatAcknowledged'), false);
      await assert.rejects(manager.install(config), { code: 'errAntiCheatConsent' });
      await manager.restore(protectedDir);
      assert.equal(fs.readFileSync(sentinel, 'utf8'), 'Unmodified anti-cheat fixture. Never executed.');
      assert.equal(digest(path.join(protectedDir, 'nvngx_dlss.dll')), nativeHash);
      assert.equal(fs.existsSync(path.join(protectedDir, 'dxgi.dll')), false);
      console.log(`PASS: real ${route} install after explicit consent; no consent persistence or anti-cheat file changes; restore works without consent`);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
