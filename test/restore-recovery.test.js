'use strict';
// #325: "no error, just treats the game like it doesn't have anything
// installed". A restore renames the manifest aside when it finishes, and
// everything that decides whether there is anything to restore reads the live
// one - so a game folder that still carries our files without a live manifest
// offered a dead button and no way back from inside the app.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const apply = require('../src/core/apply');
const { scanGame } = require('../src/core/scan');
const { writePe } = require('./fixtures/pe');

// A game with one file of ours replacing an original, one file of ours added,
// and one file that was never touched - with the manifest already retired, as
// a finished restore leaves it.
function retiredInstall(t, { retire = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const backup = path.join(dir, '_DLSS5_Backup');
  const prefix = 'originals/0f31ab45-9e69-45a5-9c56-85029d47715f';
  fs.mkdirSync(path.join(backup, prefix), { recursive: true });

  writePe(path.join(dir, 'Game.exe'), { text: 'D3D12CreateDevice' });
  fs.writeFileSync(path.join(dir, 'untouched.txt'), 'the player put this here');
  // The original, kept in the backup; the game currently holds ours.
  fs.writeFileSync(path.join(backup, prefix, 'dxgi.dll'), 'the original dxgi');
  fs.writeFileSync(path.join(dir, 'dxgi.dll'), 'ReShade, much larger than the original');
  fs.writeFileSync(path.join(dir, 'renodx-dlss5.addon64'), 'the consumer we added');

  const manifest = {
    version: 1,
    backupPrefix: prefix,
    date: '2026-09-20T10:00:00.000Z',
    route: 'native',
    game: { dir, exe: 'Game.exe', api: 'dxgi' },
    replaced: [{ rel: 'dxgi.dll', oldVersion: null, newVersion: '6.8.0' }],
    added: ['renodx-dlss5.addon64'],
    installedFileHashes: Object.fromEntries(['dxgi.dll','renodx-dlss5.addon64'].map(rel =>
      [rel, crypto.createHash('sha256').update(fs.readFileSync(path.join(dir,rel))).digest('hex')])),
    addedDirs: [],
    reshade: { installedByUs: true, file: 'dxgi.dll', filesAdded: [] }
  };
  const name = retire ? 'manifest.json.done-1788000000000' : 'manifest.json';
  fs.writeFileSync(path.join(backup, name), JSON.stringify(manifest));
  return { dir, backup, manifest };
}

test('a game whose manifest was already retired can still be restored', async (t) => {
  const { dir, backup } = retiredInstall(t);
  assert.equal(fs.existsSync(path.join(backup, 'manifest.json')), false, 'no live record, as after a restore');

  // The app used to say there was nothing to restore here.
  const scan = await scanGame(dir);
  assert.equal(scan.hasBackup, true, 'the button is offered');

  const lines = [];
  await apply.restore(dir, (event) => lines.push(event.code));
  assert.ok(lines.includes('restoreRecovered'), 'and it says where the record came from');
  assert.ok(lines.includes('restoreDone'));

  assert.equal(fs.readFileSync(path.join(dir, 'dxgi.dll'), 'utf8'), 'the original dxgi');
  assert.equal(fs.existsSync(path.join(dir, 'renodx-dlss5.addon64')), false);
  assert.equal(fs.readFileSync(path.join(dir, 'untouched.txt'), 'utf8'), 'the player put this here');

  // Once the files are gone the offer goes with them, rather than restoring
  // the same folder for ever.
  const after = await scanGame(dir);
  assert.equal(after.hasBackup, false);
  await assert.rejects(apply.restore(dir), (error) => error.code === 'errNoBackup');
});

test('a folder the restore already emptied is not offered again', async (t) => {
  const { dir } = retiredInstall(t);
  fs.unlinkSync(path.join(dir, 'renodx-dlss5.addon64'));
  fs.writeFileSync(path.join(dir, 'dxgi.dll'), 'the original dxgi');   // same bytes, same size
  assert.equal(apply.recoverableManifest(dir), null);
  const scan = await scanGame(dir);
  assert.equal(scan.hasBackup, false);
});

test('a live manifest is still the one that is used', async (t) => {
  const { dir, backup } = retiredInstall(t, { retire: false });
  const lines = [];
  await apply.restore(dir, (event) => lines.push(event.code));
  assert.ok(!lines.includes('restoreRecovered'), 'nothing to recover from while the record is live');
  assert.equal(fs.readFileSync(path.join(dir, 'dxgi.dll'), 'utf8'), 'the original dxgi');
  // And it is retired under the one name the recovery looks for.
  assert.ok(fs.readdirSync(backup).some((name) => /^manifest\.json\.done-\d+$/.test(name)));
});

test('archived recovery preserves a newer game DLL and unlisted user settings', async t => {
  const { dir } = retiredInstall(t);
  const dll = path.join(dir, 'dxgi.dll');
  const ini = path.join(dir, 'ReShade.ini');
  writePe(dll, { version: [7, 0, 0, 0] });
  const gameUpdate = fs.readFileSync(dll);
  fs.writeFileSync(ini, 'new user preset');
  await apply.restore(dir);
  assert.deepEqual(fs.readFileSync(dll), gameUpdate);
  assert.equal(fs.readFileSync(ini, 'utf8'), 'new user preset');
  assert.equal(apply.recoverableManifest(dir), null, 'a size change alone must not re-enable restore');

  writePe(dll, { version: [6, 8, 0, 0] });
  assert.equal(apply.recoverableManifest(dir), null, 'the same version cannot identify different bytes');
  fs.writeFileSync(dll, 'ReShade, much larger than the original');
  assert.ok(apply.recoverableManifest(dir), 'matching installed bytes identify the remaining replacement');
  await apply.restore(dir);
  assert.equal(fs.readFileSync(dll, 'utf8'), 'the original dxgi');
});

test('completed restores preserve later same-name configs and unrelated files even beside a verified residual', async t => {
  const { dir } = retiredInstall(t, { retire:false });
  const original = fs.readFileSync(path.join(dir,'renodx-dlss5.addon64'));
  const manifest = apply.beginManifest(dir,path.join(dir,'Game.exe'),'dxgi');
  const ini = path.join(dir,'ReShade.ini');
  await apply.writeTracked(manifest, dir, ini, 'installed preset');
  const settings = path.join(dir,'settings.ini');
  fs.writeFileSync(settings,'original settings');
  await apply.writeTracked(manifest, dir, settings, 'managed settings');
  manifest.reshade.filesAdded = ['ReShade.log'];
  await apply.saveActiveManifest(dir, manifest);
  await apply.restore(dir);
  fs.writeFileSync(ini,'new independent preset');
  fs.writeFileSync(settings,'new independent settings');
  fs.writeFileSync(path.join(dir,'ReShade.log'),'another installation');
  assert.equal(apply.recoverableManifest(dir),null);
  fs.writeFileSync(path.join(dir,'renodx-dlss5.addon64'), original);
  await apply.restore(dir);
  assert.equal(fs.readFileSync(ini,'utf8'),'new independent preset');
  assert.equal(fs.readFileSync(settings,'utf8'),'new independent settings');
  assert.equal(fs.readFileSync(path.join(dir,'ReShade.log'),'utf8'),'another installation');
  assert.equal(apply.recoverableManifest(dir),null);
});

test('legacy archives recover only individual files with an existing ownership digest', async t => {
  const { dir, backup, manifest } = retiredInstall(t);
  const plugin = 'renodx-dlss5.addon64';
  const hash = manifest.installedFileHashes[plugin];
  delete manifest.installedFileHashes;
  const file = path.join(backup,'manifest.json.done-1788000000000');
  fs.writeFileSync(file,JSON.stringify(manifest));
  assert.equal(apply.recoverableManifest(dir),null);
  manifest.componentHistory = [{files:[{rel:plugin,after:hash}]}];
  fs.writeFileSync(file,JSON.stringify(manifest));
  await apply.restore(dir);
  assert.equal(fs.existsSync(path.join(dir,plugin)),false);
  assert.equal(fs.readFileSync(path.join(dir,'dxgi.dll'),'utf8'),'ReShade, much larger than the original');
});

test('archive recovery rechecks changed files before writing and ignores retired external ownership', async t => {
  const { dir, backup, manifest } = retiredInstall(t);
  manifest.vulkanLayer = {owned:true, dir:path.join(dir,'unrelated shared layer')};
  fs.writeFileSync(path.join(backup,'manifest.json.done-1788000000000'),JSON.stringify(manifest));
  const dll = path.join(dir,'dxgi.dll');
  await apply.restore(dir, undefined, undefined, {beforeFiles: () => fs.writeFileSync(dll,'update after preview')});
  assert.equal(fs.readFileSync(dll,'utf8'),'update after preview');
  assert.equal(fs.existsSync(path.join(dir,'renodx-dlss5.addon64')),false);
});

test('restore IPC previews and confirms retired records after an executable disappears', async t => {
  const { createRequire } = require('node:module');
  const vm = require('node:vm');
  const { hasBackup } = require('../src/core/game-menu');
  const { dir } = retiredInstall(t);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-ipc-profile-'));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const exe = path.join(dir, 'Game.exe');
  fs.unlinkSync(exe);
  const main = path.resolve(__dirname, '../main.js');
  const realRequire = createRequire(main);
  const handlers = new Map(), guards = [], jobs = [];
  const stubs = {
    electron: {
      app: { setAppUserModelId() {}, whenReady: () => ({then() {}}), on() {}, getPath: () => profile },
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) }
    },
    './src/core/install-guards': { assertGameClosed: async (dir, exe) => guards.push({dir, exe}) }
  };
  vm.runInNewContext(fs.readFileSync(main, 'utf8'), {
    require: name => stubs[name] || realRequire(name), __dirname: path.dirname(main), process, Buffer, console
  }, { filename: main });
  const event = { sender: {send: (_channel, job) => jobs.push(job)} };
  const restore = token => handlers.get('restore')(event, dir, token);
  const status = () => handlers.get('restore-status')(event, dir);
  const diagnostics = async () => (await require('../src/core/combined-manager').inspectCombinedStatus(dir, {
    detectedHardware: {gpu: {name: 'NVIDIA GeForce RTX 4070 Laptop GPU', driver: '617.42'}},
    payloadDir: path.join(profile, 'payload'), userDataDir: profile
  })).diagnostics.coExecution.backupCheck;
  assert.equal((await diagnostics()).badge, '可从历史备份恢复');
  const plan = await restore();
  assert.ok(plan.preview, JSON.stringify(plan));
  assert.equal(hasBackup(dir), true);
  assert.equal((await status()).canRestore, true);
  const relevant = plan.preview.rows.filter(row => row.action !== 'keep').map(row => [row.rel, row.action]);
  assert.deepEqual(relevant, [['dxgi.dll', 'replace'], ['renodx-dlss5.addon64', 'remove']]);
  assert.ok(fs.existsSync(path.join(dir, 'renodx-dlss5.addon64')));
  assert.equal(jobs.length, 0);

  const result = await restore(plan.preview.token);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(guards.length >= 2 && guards.every(call => call.dir === dir && call.exe === exe));
  assert.ok(jobs.some(job => job.code === 'restoreRecovered'));
  assert.equal(fs.readFileSync(path.join(dir, 'dxgi.dll'), 'utf8'), 'the original dxgi');
  assert.equal(fs.readFileSync(path.join(dir, 'untouched.txt'), 'utf8'), 'the player put this here');
  assert.equal(fs.existsSync(path.join(dir, 'renodx-dlss5.addon64')), false);
  const row = handlers.get('history')().rows.find(row => row.action === 'restore' && !row.imported);
  assert.deepEqual(row.files.map(f => [f.rel, f.action]), [['dxgi.dll', 'restore'], ['renodx-dlss5.addon64', 'remove']]);
  assert.equal(hasBackup(dir), false);
  assert.equal((await status()).canRestore, false);
  assert.equal((await restore()).code, 'errNoBackup');
  assert.equal((await diagnostics()).badge, '无 NeuralFrame 部署记录');

  const owned = apply.beginManifest(dir, exe, 'vulkan');
  const shared = path.join(profile, 'reshade-vulkan');
  const neighbor = shared + '-unrelated';
  fs.mkdirSync(neighbor);
  fs.writeFileSync(path.join(neighbor, 'ReShade64.dll'), 'foreign');
  owned.vulkanLayer = { owned: true, dir: neighbor };
  await apply.saveActiveManifest(dir, owned);
  assert.equal((await restore()).code, 'errUnsafeTarget');
  assert.equal(fs.readFileSync(path.join(neighbor, 'ReShade64.dll'), 'utf8'), 'foreign');
  owned.vulkanLayer.dir = shared;
  await apply.saveActiveManifest(dir, owned);
  const safe = await restore();
  assert.ok(safe.preview, JSON.stringify(safe));
  assert.equal((await restore(safe.preview.token)).ok, true);
});
