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
