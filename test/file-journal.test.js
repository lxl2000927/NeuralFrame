'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const journal = require('../src/core/file-journal');

function gameFolder(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-journal-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  return root;
}

test('a later restore failure only rolls back shared configuration that we actually changed', async t => {
  const apply = require('../src/core/apply');
  for (const opti of [true, false]) for (const mode of ['missing', 'unchanged', 'merged']) {
    if (!opti && mode === 'missing') continue; // Only external OptiScaler owns a missing shared INI.
    const dir = gameFolder(t), rel = opti ? 'OptiScaler.ini' : 'ReShade.ini', target = path.join(dir, rel);
    const record = { fields: [{ section: 'Plugins', key: 'LoadAsiPlugins', before: 'false', value: 'true' }], created: [], edited: true };
    const manifest = {
      version: 1, game: { dir, exe: 'Game.exe', api: 'dxgi' }, added: [], addedDirs: [],
      replaced: [{ rel, kind: opti ? 'optiscaler-shared-config' : 'config' }],
      ...(opti ? { mfgOptiConfigs: { [rel]: record } } : { performanceMonitor: { shared: { [rel]: record } } }),
    };
    const original = apply.originalPath(dir, manifest, rel);
    fs.mkdirSync(path.dirname(original), { recursive: true });
    fs.writeFileSync(original, '[Plugins]\nLoadAsiPlugins=false\n');
    const existing = '[Plugins]\nLoadAsiPlugins=' + (mode === 'merged' ? 'true' : 'off') + '\n[User]\nValue=87\n';
    if (mode !== 'missing') fs.writeFileSync(target, existing);
    const playerEdit = '[User]\nValue=92\n';
    await assert.rejects(journal.transaction(dir, () => apply.restoreFiles(dir, manifest, ({code}) => {
      if (code !== 'restored') return;
      if (mode === 'merged') assert.match(fs.readFileSync(target, 'utf8'), /LoadAsiPlugins=false/);
      else fs.writeFileSync(target, playerEdit);
      throw Error('failure after shared config');
    }), { beforeCommit() {} }), /failure after shared config/);
    assert.equal(fs.readFileSync(target, 'utf8'), mode === 'merged' ? existing : playerEdit, rel + ' ' + mode);
    assert.equal(journal.hasPendingRecovery(dir), false);
  }
});

test('a shared setting changed during restore cannot fall through to deletion or whole-file replacement', async t => {
  const apply = require('../src/core/apply');
  for (const added of [true, false]) {
    const dir = gameFolder(t), rel = 'ReShade.ini', target = path.join(dir, rel);
    const installed = '[User]\nValue=1\n';
    const record = { fields: [], installed: require('node:crypto').createHash('sha256').update(installed).digest('hex') };
    const manifest = {
      version: 1, game: { dir, exe: 'Game.exe', api: 'dxgi' }, added: added ? [rel] : [],
      replaced: [{ rel: 'first.ini' }, ...(added ? [] : [{ rel }])],
      performanceMonitor: { shared: { [rel]: record } },
    };
    for (const item of manifest.replaced) {
      const original = apply.originalPath(dir, manifest, item.rel);
      fs.mkdirSync(path.dirname(original), { recursive: true });
      fs.writeFileSync(original, 'original');
    }
    fs.writeFileSync(path.join(dir, 'first.ini'), 'deployed');
    fs.writeFileSync(target, '[User]\nValue=2\n');
    await assert.rejects(journal.transaction(dir, () => apply.restoreFiles(dir, manifest, ({code, params}) => {
      // A player saves settings identical to the deployed bytes after the initial ownership check.
      if (code === 'restored' && params.rel === 'first.ini') fs.writeFileSync(target, installed);
    })), { code: 'errBackendRecovery' });
    assert.equal(fs.readFileSync(target, 'utf8'), installed);
    assert.equal(fs.readFileSync(path.join(dir, 'first.ini'), 'utf8'), 'deployed');
    assert.equal(journal.hasPendingRecovery(dir), false);
  }
});

test('shared OptiScaler updates refuse a player edit made during snapshot capture', async t => {
  const shared = require('../src/core/optiscaler-shared-config');
  const capture = journal.capture;
  for (const configure of [shared.configureNeural, shared.configureAsi]) {
    const dir = gameFolder(t), target = path.join(dir, 'OptiScaler.ini');
    const manifest = { version: 1, game: { dir, exe: 'Game.exe' }, added: [], addedDirs: [], replaced: [] };
    const playerEdit = '[User]\nLatest=1\n';
    fs.writeFileSync(target, '[User]\nLatest=0\n');
    journal.capture = async (...args) => {
      await capture(...args);
      if (args[1] === target) fs.writeFileSync(target, playerEdit);
    };
    try {
      await assert.rejects(journal.transaction(dir, () => configure(dir, manifest, target,
        configure === shared.configureNeural ? true : 3)), { code: 'errPreviewChanged' });
    } finally { journal.capture = capture; }
    assert.equal(fs.readFileSync(target, 'utf8'), playerEdit);
    assert.equal(journal.hasPendingRecovery(dir), false);
  }
});

test('rollback distinguishes a vacant target claimed externally from our own partial write', async t => {
  for (const reason of ['EEXIST', 'ENOSPC', 'later']) {
    const root = gameFolder(t), target = path.join(root, 'settings.ini');
    await assert.rejects(journal.transaction(root, async () => {
      await journal.capture(root, target, undefined, { deferWrite: true });
      const pending = JSON.parse(fs.readFileSync(journal.pendingPath(root)));
      assert.equal(Object.hasOwn(pending.files[1], 'deferWrite'), false);
      if (reason === 'EEXIST') fs.writeFileSync(target, 'player');
      await journal.guardedWrite(root, target, async () => {
        await fs.promises.writeFile(target, 'partial', { flag: 'wx' });
        if (reason === 'ENOSPC') throw Object.assign(Error('disk full'), { code: 'ENOSPC' });
      }, true);
      // A later failed precondition cannot erase the first rollback point.
      await journal.capture(root, target, undefined, { deferWrite: true });
      throw Object.assign(Error('second stage'), { code: 'later' });
    }, { beforeCommit() {} }), { code: reason });
    if (reason === 'EEXIST') assert.equal(fs.readFileSync(target, 'utf8'), 'player');
    else assert.equal(fs.existsSync(target), false);
    assert.equal(journal.hasPendingRecovery(root), false);
  }
});

test('rollback waits for a concurrent snapshot before reading and retiring the journal', async t => {
  const root = gameFolder(t), target = path.join(root, 'settings.ini');
  fs.writeFileSync(target, 'original');
  const copy = fs.promises.copyFile;
  const started = Promise.withResolvers();
  let capture;
  t.mock.method(fs.promises, 'copyFile', async (source, ...args) => {
    if (source === target) {
      started.resolve();
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return copy(source, ...args);
  });
  await assert.rejects(journal.transaction(root, async () => {
    capture = journal.capture(root, target);
    await Promise.all([capture, started.promise.then(() => { throw Error('another stage failed'); })]);
  }), /another stage failed/);
  await capture;
  assert.equal(fs.existsSync(journal.pendingPath(root)), false);
  assert.equal(fs.readFileSync(target, 'utf8'), 'original');
});

test('recovery checks all file destinations before removing any added file', async t => {
  const root = gameFolder(t), folder = '_DLSS5_Backup/.transactions/abc-123';
  fs.mkdirSync(path.join(root, folder), {recursive:true});
  fs.mkdirSync(path.join(root, 'settings.ini'));
  const plugin = path.join(root, 'plugin.dll');
  fs.writeFileSync(plugin, 'still installed');
  const files = ['settings.ini', 'plugin.dll'].map((rel, i) => ({rel, existed:false, snapshot:folder + '/' + i + '.bin'}));
  fs.writeFileSync(journal.pendingPath(root), JSON.stringify({version:1, folder, dirs:[], files}));
  await assert.rejects(journal.recover(root), {code:'errBackendRecovery'});
  assert.equal(fs.readFileSync(plugin, 'utf8'), 'still installed');
  assert.ok(fs.existsSync(journal.pendingPath(root)));
});

test('a damaged journal cannot consume a snapshot as a rollback target', async t => {
  const root = gameFolder(t), folder = '_DLSS5_Backup/.transactions/abc-123';
  fs.mkdirSync(path.join(root, folder), {recursive:true});
  const snapshot = folder + '/0.bin';
  fs.writeFileSync(path.join(root, snapshot), 'backup');
  const files = [
    {rel:'config.ini', existed:true, snapshot},
    {rel:snapshot, existed:false, snapshot:folder + '/1.bin'}
  ];
  fs.writeFileSync(journal.pendingPath(root), JSON.stringify({version:1, folder, dirs:[], files}));
  await assert.rejects(journal.recover(root), {code:'errBackupInvalid'});
  assert.equal(fs.readFileSync(path.join(root, snapshot), 'utf8'), 'backup');
});

test('only the first snapshot of each distinct file is restored', async t => {
  const root = gameFolder(t), files = ['Settings.ini', 'settings.ini'].map(name => path.join(root, name));
  fs.writeFileSync(files[0], 'first');
  const distinct = !fs.existsSync(files[1]);
  if (distinct) fs.writeFileSync(files[1], 'second');
  await journal.transaction(root, async () => {
    for (const file of [...files, files[0]]) {
      await journal.capture(root, file);
      fs.writeFileSync(file, 'changed');
    }
    const pending = JSON.parse(fs.readFileSync(journal.pendingPath(root), 'utf8'));
    assert.equal(pending.files.length, distinct ? 3 : 2); // Includes the manifest.
    return {ok:false};
  });
  assert.equal(fs.readFileSync(files[0], 'utf8'), 'first');
  assert.equal(fs.readFileSync(files[1], 'utf8'), distinct ? 'second' : 'first');
});
