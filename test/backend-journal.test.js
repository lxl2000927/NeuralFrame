'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const journal = require('../src/core/file-journal');
const core = require('../src/core/apply');

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dlss5-journal-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
test('failed install restores exact pre-switch files, settings, absent files and manifest', async t => {
  const root = temp(t);
  const exe = path.join(root, 'game.exe');
  const ini = path.join(root, 'ReShade.ini');
  fs.writeFileSync(exe, 'game');
  fs.writeFileSync(ini, 'user tuning');
  await assert.rejects(journal.transaction(root, async () => {
    const manifest = core.beginManifest(root, exe, 'dxgi');
    await core.writeTracked(manifest, root, ini, 'changed', { kind: 'config' });
    await core.writeTracked(manifest, root, path.join(root, 'new', 'a.dll'), 'new bytes');
    throw new Error('simulated failure');
  }), /simulated failure/);
  assert.equal(fs.readFileSync(ini, 'utf8'), 'user tuning');
  assert.equal(fs.existsSync(path.join(root, 'new')), false);
  assert.equal(fs.existsSync(path.join(core.backupRoot(root), 'manifest.json')), false);
  assert.equal(fs.existsSync(journal.pendingPath(root)), false);
});

test('a swallowed nested failure cannot commit partial writes or external steps', async t => {
  const game = temp(t), target = path.join(game, 'settings.ini');
  fs.writeFileSync(target, 'original');
  let external = 0;
  const nested = async fail => journal.transaction(game, async () => {
    await journal.capture(game, target);
    fs.writeFileSync(target, 'changed');
    assert.equal(journal.deferExternal(game, 'test', () => { external++; }), true);
    return fail();
  });
  await assert.rejects(journal.group(game, async () => {
    await nested(() => { throw Error('failed nested install'); }).catch(() => {});
    return { ok: true };
  }), /failed nested install/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'original');
  const returned = await journal.group(game, async () => {
    await nested(() => ({ ok: false, code: 'cancelled' }));
    return { ok: true };
  });
  assert.deepEqual(returned, { ok: false, code: 'cancelled' });
  assert.equal(fs.readFileSync(target, 'utf8'), 'original');
  assert.equal(fs.existsSync(journal.pendingPath(game)), false);
  assert.equal(external, 0);
});

test('interrupted journal is recovered from disk without executing any payload', async t => {
  const root = temp(t);
  const folder = '_DLSS5_Backup/.transactions/abc-123';
  fs.mkdirSync(path.join(root, folder), { recursive: true });
  fs.writeFileSync(path.join(root, folder, '0.bin'), 'old settings');
  fs.writeFileSync(path.join(root, 'ReShade.ini'), 'half applied');
  fs.writeFileSync(journal.pendingPath(root), JSON.stringify({ version: 1, folder, dirs: [], files: [
    { rel: 'ReShade.ini', existed: true, snapshot: folder + '/0.bin' }
  ] }));
  assert.equal(await journal.recover(root), true);
  assert.equal(fs.readFileSync(path.join(root, 'ReShade.ini'), 'utf8'), 'old settings');
  assert.equal(await journal.recover(root), false);
});

test('a missing original backup is reported before changing game files', async t => {
  const root = temp(t);
  fs.writeFileSync(path.join(root, 'dxgi.dll'), 'working backend');
  const manifest = { version: 1, replaced: [{ rel: 'dxgi.dll' }], added: [], game: { exe: 'game.exe' } };
  await assert.rejects(core.restoreFiles(root, manifest), { code: 'errBackupInvalid' });
  assert.equal(fs.readFileSync(path.join(root, 'dxgi.dll'), 'utf8'), 'working backend');
});

test('a malformed interrupted journal cannot restore or delete a file outside its snapshot folder', async t => {
  const root = temp(t);
  const folder = '_DLSS5_Backup/.transactions/abc-123';
  fs.mkdirSync(path.join(root, folder), {recursive: true});
  fs.writeFileSync(path.join(root, '0.bin'), 'game asset');
  fs.writeFileSync(path.join(root, 'settings.ini'), 'game settings');
  const invalid = {rel:'settings.ini', existed:true, snapshot:folder + '/../../../0.bin'};
  fs.writeFileSync(journal.pendingPath(root), JSON.stringify({version:1, folder, dirs:[], files:[invalid]}));
  await assert.rejects(journal.recover(root), {code:'errBackupInvalid'});
  assert.equal(fs.readFileSync(path.join(root, '0.bin'), 'utf8'), 'game asset');
  assert.equal(fs.readFileSync(path.join(root, 'settings.ini'), 'utf8'), 'game settings');
  assert.ok(fs.existsSync(journal.pendingPath(root)));
});

test('new install sessions do not reuse stale original backups after a game update', async t => {
  const root = temp(t);
  const exe = path.join(root, 'game.exe');
  const dll = path.join(root, 'original.dll');
  fs.writeFileSync(exe, 'game');
  fs.writeFileSync(dll, 'v1');
  let manifest = core.beginManifest(root, exe, 'dxgi');
  await core.writeTracked(manifest, root, dll, 'mod');
  await core.restore(root);
  fs.writeFileSync(dll, 'game update v2');
  const previous = manifest.backupPrefix;
  manifest = core.beginManifest(root, exe, 'dxgi');
  assert.notEqual(manifest.backupPrefix, previous);
  await core.writeTracked(manifest, root, dll, 'mod2');
  await core.restore(root);
  assert.equal(fs.readFileSync(dll, 'utf8'), 'game update v2');
});

test('unsafe paths cannot escape the selected game during backup or recovery', async t => {
  const root = temp(t);
  for (const rel of ['../outside.dll', '/absolute.dll', 'C:\\outside.dll', 'file:stream']) assert.throws(() => journal.safePath(root, rel));
  const manifest = core.beginManifest(root, path.join(root, 'game.exe'), 'dxgi');
  await assert.rejects(core.writeTracked(manifest, root, path.join(root, '_DLSS5_Backup', 'owned.json'), 'bad'), { code: 'errUnsafeTarget' });
});

test('payload: switching native MFG to ANR releases the managed MFG add-on and preserves the original settings', async t => {
  const {writePe} = require('./fixtures/pe');
  const backends = require('../src/core/backend-manager');
  const root = temp(t), gameDir = path.join(root,'game');
  const exePath = writePe(path.join(gameDir,'Game.exe'), {text:'D3D12CreateDevice'});
  const payloadDir=require('./fixtures/payload').root;
  fs.copyFileSync(path.join(payloadDir,'enhanced/streamline-2.14.16/nvngx_dlssg.dll'),path.join(gameDir,'nvngx_dlssg.dll'));
  const ini = path.join(gameDir,'ReShade.ini'), original = '[OtherPlugin]\r\nMySetting=7\r\n';
  fs.writeFileSync(ini,original);
  const native = core.beginManifest(gameDir,exePath,'dxgi');
  native.route = 'native';
  await core.saveActiveManifest(gameDir,native);
  const options = {gameDir,exePath,api:'dxgi',apiLabel:'DirectX 12',bitness:64,
    gpuName:'NVIDIA GeForce RTX 4070',userDataDir:path.join(root,'profile'),payloadDir};
  await require('../src/core/mfg-manager').applyMfgConfiguration(gameDir, {...options,mode:'x3',upgradeDlssg:false});
  const mfg = path.join(gameDir,'renodx-mfgunlock.addon64');
  assert.equal(backends.readManifest(gameDir).mfg.mode,'x3');
  assert.ok(fs.existsSync(mfg));
  const {chosen:target} = await require('../src/core/scan').scanGame(gameDir,exePath);
  assert.equal(target.hasNativeDlssFg,true);
  const installed = await backends.install({...options,target,route:'anr'});
  assert.equal(installed.route,'anr');
  assert.equal(fs.existsSync(mfg),false);
  assert.ok(await backends.restore(gameDir));
  assert.equal(fs.readFileSync(ini,'utf8'),original);
});

for (const drift of ['damaged backup', 'same-version replacement']) {
  test('disabling legacy SR rejects a ' + drift + ' and allows retry after repair', async t => {
    const dir = temp(t);
    const exe = path.join(dir, 'Game.exe');
    fs.writeFileSync(exe, 'test');
    const rel = 'nvngx_dlss.dll';
    const target = path.join(dir, rel);
    fs.writeFileSync(target, 'original');
    const manifest = core.beginManifest(dir, exe, 'dxgi');
    const {writePe} = require('./fixtures/pe');
    const src = writePe(path.join(dir, 'source', rel), {bitness:64, version:[3,0,0,0],text:'nvngx_dlss.pdb'});
    await core.copyTracked(manifest, dir, src, target, {kind:'runtime', newVersion:'3.0.0.0'});
    manifest.neuralRendering = {mode:'latest_compatible'};
    const saved = core.originalPath(dir, manifest, rel);
    const installed = fs.readFileSync(target);
    const before = JSON.stringify(manifest);
    const replacement = Buffer.from(installed);
    replacement[replacement.length - 1] ^= 1;
    if (drift === 'damaged backup') fs.writeFileSync(saved, 'damaged!');
    else fs.writeFileSync(target, replacement);
    const ownership = require('../src/core/neural-file-ownership');
    const files = ownership.srFiles(dir, manifest);
    assert.ok(files[rel]);
    await assert.rejects(ownership.sr.release(dir, manifest, files, rel), /备份|更改/);
    assert.deepEqual(fs.readFileSync(target), drift === 'damaged backup' ? installed : replacement);
    assert.equal(fs.readFileSync(saved,'utf8'), drift === 'damaged backup' ? 'damaged!' : 'original');
    assert.equal(manifest.replaced.length, 1);
    fs.writeFileSync(saved, 'original');
    fs.writeFileSync(target, installed);
    const retry = JSON.parse(before);
    await ownership.sr.release(dir, retry, ownership.srFiles(dir, retry), rel);
    assert.equal(fs.readFileSync(target, 'utf8'), 'original');
    assert.equal(retry.replaced.length, 0);
    assert.equal(retry.installedFileHashes[rel], undefined);
  });
}

for (const previous of ['added','replaced']) test('disabling a component returns the installed hash to the previous layer / '+previous, async t=>{
  const dir = temp(t);
  const exe = path.join(dir,'Game.exe');
  fs.writeFileSync(exe,'synthetic');
  const rel = 'layer.asi', target = path.join(dir,rel);
  if (previous === 'replaced') fs.writeFileSync(target,'first original');
  const manifest = core.beginManifest(dir,exe,'dxgi');
  await core.writeTracked(manifest,dir,target,'lower layer');
  const digest = require('../src/core/runtime-components').digest;
  const lower = digest(target);
  const src = path.join(dir,'source.asi');
  fs.writeFileSync(src,'upper layer');
  const layer = require('../src/core/runtime-file-layer').fileLayer('component','.prior');
  const files = {};
  await layer.install(dir,manifest,files,src,target,{kind:'addon'});
  assert.equal(manifest.installedFileHashes[rel],digest(src));
  await layer.release(dir,manifest,files,rel);
  assert.equal(digest(target),lower);
  assert.equal(manifest.installedFileHashes[rel],lower);
  await core.saveActiveManifest(dir,manifest);
  await core.restore(dir);
  if(previous==='added') assert.ok(!fs.existsSync(target));
  else assert.equal(fs.readFileSync(target,'utf8'),'first original');
});
