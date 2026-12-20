'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createOverlayLibrary } = require('../src/overlays');
const { writePe } = require('./fixtures/pe');
const gameOverlay = require('../src/game-overlay');

test('developer files open the source tree in development and the shipped resources in a package', async () => {
  const source = require.resolve('../src/overlay-ipc');
  const resourcesPath = path.resolve('fixture-resources');
  for (const isPackaged of [false, true]) {
    const appRoot = isPackaged ? path.join(resourcesPath, 'app.asar') : path.dirname(path.dirname(source));
    const context = { module: {}, require: require('node:module').createRequire(source),
      __dirname: path.join(appRoot, 'src'), process: { resourcesPath } };
    require('node:vm').runInNewContext(fs.readFileSync(source, 'utf8'), context);
    const handlers = new Map();
    let opened;
    context.module.exports({
      app: { isPackaged }, ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
      shell: { openPath: async directory => { opened = directory; return ''; } }
    });
    assert.ok((await handlers.get('overlay-source')()).ok);
    assert.equal(opened, path.join(isPackaged ? resourcesPath : appRoot, 'overlay'));
  }
});

// The add-on the game loads is a file inside this app, and antivirus takes it:
// reported as Trojan:Win32/Kepavll!rfn, a machine-learning verdict on an
// unsigned native DLL. With the file gone the bridge still listened, so the
// Overlay page said "ready, waiting for a game" for as long as anyone cared to
// look, and no game could ever attach. Say what is actually wrong.
function library(t, present) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-addon-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const builtin = path.join(root, 'dlss5-lab-overlay.addon64');
  // A real add-on is a DLL: readNative checks the COFF characteristics bit,
  // so the fixture has to carry it or the library refuses its own file.
  if (present) {
    writePe(builtin, { text: 'overlay' });
    const bytes = fs.readFileSync(builtin);
    bytes.writeUInt16LE(bytes.readUInt16LE(0x96) | 0x2000, 0x96);
    fs.writeFileSync(builtin, bytes);
  }
  return { root, builtin, lib: createOverlayLibrary(path.join(root, 'library'), builtin, []) };
}

// What the Overlay page asks for, built the way src/overlay-ipc.js builds it.
function bridgeState(lib, live) {
  const entry = lib.resolve('builtin');
  return { ...live, addon: Boolean(entry.ready), addonFile: entry.file };
}

test('a removed add-on is reported, not hidden behind a listening service', (t) => {
  const { lib, builtin } = library(t, false);
  const state = bridgeState(lib, { listening: true, connected: false, game: false });

  assert.equal(state.listening, true, 'the service really is up - that was never the fault');
  assert.equal(state.addon, false);
  assert.equal(state.addonFile, builtin, 'the page can name the file to restore');
});

test('with the add-on in place nothing is claimed to be wrong', (t) => {
  const { lib } = library(t, true);
  const state = bridgeState(lib, { listening: true, connected: true, game: true });
  assert.equal(state.addon, true);
});

test('an add-on left corrupt counts as missing, not as a dead service', (t) => {
  const { lib, root } = library(t, true);
  fs.writeFileSync(path.join(root, 'dlss5-lab-overlay.addon64'), 'not a PE any more');
  const entry = lib.builtinStatus();
  assert.equal(entry.ready, false);
  assert.equal(entry.file, path.join(root, 'dlss5-lab-overlay.addon64'));
  const libraryState = lib.list();
  assert.equal(libraryState.overlays[0].ready, false);
  assert.ok(libraryState.errors.length);
});

test('a damaged custom entry stays removable even with an unavailable built-in plugin', t => {
  const {lib,builtin,root} = library(t,true);
  const original = path.join(root,'custom.addon64');
  fs.copyFileSync(builtin,original);
  const entry = lib.add(original);
  fs.appendFileSync(lib.resolve(entry.id).file, 'damaged');
  fs.writeFileSync(builtin, 'damaged');
  assert.equal(lib.list().overlays.find(x=>x.id===entry.id).ready,false);
  assert.equal(lib.add(original).id, entry.id);
  assert.equal(lib.list().overlays.find(x=>x.id===entry.id).ready,true);
  fs.unlinkSync(lib.resolve(entry.id).file);
  lib.remove(entry.id);
  assert.ok(fs.existsSync(original));
  assert.deepEqual(lib.list().overlays.map(x=>x.id), ['builtin']);
});

test('reimport repairs damaged custom metadata without changing installed overlays', t => {
  const {lib,builtin,root} = library(t,true);
  const source = path.join(root,'custom.addon64');
  fs.copyFileSync(builtin,source);
  const entry = lib.add(source), metadata = path.join(root,'library','entries',entry.id+'.json');
  const exe = path.join(root,'game','Game.exe');
  writePe(exe,{text:'game'});
  const installed = lib.install(entry.id,exe), installedBytes = fs.readFileSync(installed.file);
  for (const damaged of ['{"id":', JSON.stringify({...entry,architecture:32})]) {
    fs.writeFileSync(metadata,damaged);
    assert.equal(lib.add(source).id,entry.id);
    assert.equal(lib.resolve(entry.id).ready,true);
    assert.equal(lib.list().overlays.find(x=>x.id===entry.id).architecture,64);
    assert.deepEqual(lib.list().installations.map(x=>x.id),[installed.id]);
    assert.deepEqual(fs.readFileSync(installed.file),installedBytes);
  }
});

test('a failed custom metadata repair is reported and leaves no temporary record', t => {
  const {lib,builtin,root} = library(t,true);
  const source = path.join(root,'custom.addon64');
  fs.copyFileSync(builtin,source);
  const entry = lib.add(source), entries = path.join(root,'library','entries');
  const metadata = path.join(entries,entry.id+'.json');
  fs.writeFileSync(metadata,'{"id":');
  const original = fs.readFileSync(metadata), rename = fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to) => {
    if (to === metadata) throw Object.assign(Error('metadata is locked'),{code:'EACCES'});
    return rename(from,to);
  });
  assert.throws(()=>lib.add(source),{code:'EACCES'});
  assert.deepEqual(fs.readFileSync(metadata),original);
  assert.equal(fs.readdirSync(entries).filter(name=>name.endsWith('.tmp')).length,0);
});

test('reimport repairs parseable custom metadata before exposing invalid presentation or readiness fields', t => {
  const {lib,builtin,root} = library(t,true);
  const source = path.join(root,'custom.addon64');
  fs.copyFileSync(builtin,source);
  const entry = lib.add(source), metadata = path.join(root,'library','entries',entry.id+'.json');
  for (const damaged of [
    {...entry,ready:false}, {...entry,ready:undefined}, {...entry,name:{unexpected:true}},
    {...entry,description:[]}, {...entry,sha256:undefined}, {...entry,builtin:true}
  ]) {
    fs.writeFileSync(metadata,JSON.stringify(damaged));
    const listed = lib.list();
    assert.ok(listed.errors.length,'Malformed records should be reported instead of passed to the UI');
    assert.equal(listed.overlays.some(value=>value.id===entry.id),false);
    assert.equal(lib.add(source).id,entry.id);
    assert.equal(lib.resolve(entry.id).ready,true);
    assert.deepEqual(JSON.parse(fs.readFileSync(metadata,'utf8')),entry);
  }
});

test('installing without the add-on says where the file went' , (t) => {
  const { lib, root, builtin } = library(t, false);
  const exe = path.join(root, 'Game.exe');
  fs.writeFileSync(exe, 'exe');

  assert.throws(() => gameOverlay.prepare({
    library: lib,
    target: { bitness: 64, api: 'dxgi', apiLabel: 'DirectX 12', path: exe },
    route: 'native'
  }), (error) => {
    assert.match(error.message, /missing from this app/);
    assert.match(error.message, /[Aa]ntivirus/, 'names the cause people actually hit');
    assert.ok(error.message.includes(builtin), 'names the file itself');
    return true;
  });
});

// The install does not stop when the overlay cannot be installed - DLSS is the
// job and the overlay rides along - so the reason lives in one line of the
// install log. That line was printed as a raw code, and its translation took a
// params object the spoken path never passes, so it read "undefined" if it had
// ever been reached at all.
test('the reason an overlay was skipped is said in words, not as a code', async () => {
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(main, /send\(\{\s*code:\s*'overlaySkipped',\s*params:\s*\{\s*error:\s*error\.message\s*\}\s*\}\)/);

  const { appendJobEvent, presentJobLog } = await import('../ui/src/useJobLog.ts');
  const { gamePathKey } = await import('../ui/src/domain.ts');
  const { setLanguage, locale } = await import('../ui/src/i18n.ts');

  const dir = 'D:\\Games\\OverlayMissing';
  const reason = 'The overlay add-on is missing from this app: dlss5-lab-overlay.addon64.';
  const byGame = appendJobEvent(new Map(), { dir, code: 'overlaySkipped', params: { error: reason } }, 1, Date.UTC(2026, 11, 18, 12, 0, 0));
  const entries = byGame.get(gamePathKey(dir)) || [];
  assert.equal(entries.length, 1);

  try {
    for (const [lang, expectedTitle] of [
      ['zh', '本次已跳过游戏内面板'],
      ['en', 'Skipped the in-game overlay for this operation'],
    ]) {
      setLanguage(lang, false);
      const { rows, lines } = presentJobLog(entries, locale());
      assert.equal(rows.length, 1);
      assert.equal(rows[0].title, expectedTitle, `${lang}: spoken title`);
      assert.notEqual(rows[0].title, 'overlaySkipped', `${lang}: not the bare code`);
      assert.deepEqual(rows[0].value, { error: reason }, `${lang}: preserves full error details`);
      assert.ok(lines[0].includes(expectedTitle), `${lang}: line includes spoken title`);
      assert.ok(lines[0].includes(reason), `${lang}: line preserves the missing-addon reason`);
      assert.ok(!lines[0].includes('overlaySkipped'), `${lang}: no bare code in formatted line`);
      assert.ok(!lines[0].includes('undefined'), `${lang}: no placeholder left unfilled`);
      assert.doesNotMatch(lines[0], /DLSS was installed normally|安装成功|已正常安装/i, `${lang}: never claims install succeeded`);
    }
  } finally {
    setLanguage('zh', false);
  }
});

test('job log captures event receipt time and sequence before deferred React state updates', async () => {
  const { createJobEventHandler } = await import('../ui/src/useJobLog.ts');
  const { gamePathKey } = await import('../ui/src/domain.ts');

  const dir = 'D:\\Games\\TimingCheck';
  const queued = [];
  let seq = 0;
  const receiptTime = Date.UTC(2026, 11, 19, 9, 47, 56, 0);
  let clock = receiptTime;

  const handle = createJobEventHandler(
    updater => queued.push(updater),
    () => ++seq,
    () => clock,
  );

  // Events without dir must be ignored without advancing sequence or queuing updates.
  handle({ code: 'overlaySkipped', params: { error: 'ignored' } });
  assert.equal(seq, 0);
  assert.equal(queued.length, 0);

  // Receive three events within 1 ms before React flushes any state updater.
  handle({ dir, code: 'overlayNotForRoute', params: { why: 'multipass', api: 'DirectX 12' } });
  handle({ dir, code: 'mfgConfigured', params: { mode: 'x3', multiplier: 3 } });
  handle({ dir, code: 'overlaySkipped', params: { error: 'timing-3' } });
  assert.equal(seq, 3);
  assert.equal(queued.length, 3);

  // Advance clock by 1.4 s before draining queued React updaters (simulating busy render thread).
  clock += 1400;
  let state = new Map();
  for (const updater of queued) {
    // Re-invoking the same updater twice must remain pure (no extra id bump or later timestamp).
    const first = updater(state);
    const second = updater(state);
    assert.deepEqual(second, first);
    state = first;
  }
  assert.equal(seq, 3, 'pure state updaters must not mutate sequence');

  const entries = state.get(gamePathKey(dir)) || [];
  assert.equal(entries.length, 3);
  assert.deepEqual(entries.map(e => e.id), [1, 2, 3]);
  assert.deepEqual(entries.map(e => e.time), [receiptTime, receiptTime, receiptTime]);
});
