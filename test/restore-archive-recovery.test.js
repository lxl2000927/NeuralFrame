'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { writePe } = require('./fixtures/pe');
const offlineProcess = require('./fixtures/offline-process');
const apply = require('../src/core/apply');
const journal = require('../src/core/file-journal');
const { ComponentLibrary } = require('../src/core/component-library');

const REPO = path.resolve(__dirname, '..');
const MAIN = path.join(REPO, 'main.js');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

function createHarness(profile, { onJob = () => {}, assertGameClosed = async () => {} } = {}) {
  const realRequire = createRequire(MAIN);
  const handlers = new Map();
  const jobs = [];
  const stubs = {
    electron: {
      app: {
        setAppUserModelId() {},
        whenReady: () => ({ then() {} }),
        on() {},
        getPath: () => profile,
      },
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    },
    './src/core/install-guards': { assertGameClosed },
  };
  const vmProcess = Object.assign(offlineProcess(), { on() {}, once() {} });
  vm.runInNewContext(fs.readFileSync(MAIN, 'utf8'), {
    require: name => stubs[name] || realRequire(name),
    __dirname: REPO,
    process: vmProcess,
    Buffer,
    console,
  }, { filename: MAIN });
  const event = {
    sender: {
      send(_channel, job) {
        jobs.push(job);
        onJob(job);
      },
    },
  };
  return {
    jobs,
    restore: (dir, token) => handlers.get('restore')(event, dir, token),
    select: (dir, selection) => handlers.get('library-select')(event, dir, selection),
    restoreStatus: dir => handlers.get('restore-status')(event, dir),
    history: () => handlers.get('history')(),
  };
}

function setupGame(t, { live = false, archiveName = 'manifest.json.done-1788000000000', withSelection = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-archive-restore-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'game');
  const profile = path.join(root, 'profile');
  const backup = path.join(dir, '_DLSS5_Backup');
  const prefix = 'originals/11111111-2222-3333-4444-555555555555';
  fs.mkdirSync(path.join(backup, prefix), { recursive: true });
  fs.mkdirSync(profile, { recursive: true });

  const exe = path.join(dir, 'Game.exe');
  const dll = path.join(dir, 'dxgi.dll');
  const addon = path.join(dir, 'renodx-dlss5.addon64');
  const untouched = path.join(dir, 'untouched.txt');
  writePe(exe, { text: 'D3D12CreateDevice' });
  fs.writeFileSync(untouched, 'player-file');

  const originalBytes = Buffer.from('ORIGINAL_GAME_DXGI_BYTES');
  const deployedBytes = Buffer.from('DEPLOYED_RESHADE_DXGI_BYTES');
  const addonBytes = Buffer.from('DEPLOYED_RENODX_ADDON_BYTES');
  fs.writeFileSync(path.join(backup, prefix, 'dxgi.dll'), originalBytes);
  fs.writeFileSync(dll, deployedBytes);
  fs.writeFileSync(addon, addonBytes);

  const manifest = {
    version: 1,
    backupPrefix: prefix,
    date: '2026-05-03T01:00:00.000Z',
    route: 'native',
    game: { dir, exe: 'Game.exe', api: 'dxgi' },
    replaced: [{ rel: 'dxgi.dll', oldVersion: null, newVersion: '6.8.0' }],
    added: ['renodx-dlss5.addon64'],
    installedFileHashes: {
      'dxgi.dll': sha256(deployedBytes),
      'renodx-dlss5.addon64': sha256(addonBytes),
    },
    addedDirs: [],
    reshade: { installedByUs: true, file: 'dxgi.dll', filesAdded: [] },
  };
  const manifestFile = path.join(backup, live ? 'manifest.json' : archiveName);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));

  const lib = new ComponentLibrary(profile);
  const selectedId = 'a'.repeat(64);
  if (withSelection) {
    const file = lib.profileFile(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      schema: 1,
      dir: path.resolve(dir),
      selected: { 'dlss-sr': selectedId },
      history: [],
    }));
  }

  const readSelection = () => new ComponentLibrary(profile).profile(dir).selected;
  const recoveryCopies = () => {
    const folder = path.join(backup, 'recovery-copies');
    if (!fs.existsSync(folder)) return [];
    return fs.readdirSync(folder, { recursive: true })
      .map(rel => path.join(folder, rel))
      .filter(file => fs.statSync(file).isFile());
  };

  return {
    root, dir, profile, backup, exe, dll, addon, untouched,
    manifest, manifestFile, originalBytes, deployedBytes, addonBytes,
    selectedId, readSelection, recoveryCopies,
  };
}

function crashRestoreInChild(dir, profile, stopOn = 'restored') {
  const script = `
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const { createRequire } = require('node:module');
    const [repo, dir, profile] = process.argv.slice(1);
    const main = path.join(repo, 'main.js');
    const realRequire = createRequire(main);
    const handlers = new Map();
    const stubs = {
      electron: {
        app: { setAppUserModelId(){}, whenReady: () => ({ then(){} }), on(){}, getPath: () => profile },
        ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      },
      './src/core/install-guards': { assertGameClosed: async () => {} },
    };
    const event = {
      sender: {
        send(_ch, job) {
          if (job.code === ${JSON.stringify(stopOn)}) process.exit(42);
        },
      },
    };
    vm.runInNewContext(fs.readFileSync(main, 'utf8'), {
      require: name => stubs[name] || realRequire(name),
      __dirname: repo,
      process: require(path.join(repo, 'test/fixtures/offline-process'))(),
      Buffer,
      console,
    }, { filename: main });
    (async () => {
      const plan = await handlers.get('restore')(event, dir);
      if (!plan?.preview?.token) {
        console.error('Expected preview token, got:', JSON.stringify(plan));
        process.exit(3);
      }
      await handlers.get('restore')(event, dir, plan.preview.token);
      process.exit(2);
    })().catch(err => { console.error(err); process.exit(4); });
  `;
  const res = spawnSync(process.execPath, ['-e', script, REPO, dir, profile], {
    cwd: REPO,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(res.status, 42, `expected child exit 42 on ${stopOn} event, got ${res.status}: ${res.stderr}`);
}

test('normal archived restore via real restore IPC restores original hash, removes plugin and clears selection', async t => {
  const f = setupGame(t);
  const host = createHarness(f.profile);

  const preview = await host.restore(f.dir);
  assert.equal(preview.ok, true);
  assert.ok(preview.preview?.token);
  assert.equal(sha256(fs.readFileSync(f.dll)), sha256(f.deployedBytes), 'preview must stay read-only');
  assert.equal(fs.existsSync(f.addon), true);
  assert.deepEqual(f.readSelection(), { 'dlss-sr': f.selectedId });

  const res = await host.restore(f.dir, preview.preview.token);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(sha256(fs.readFileSync(f.dll)), sha256(f.originalBytes));
  assert.equal(fs.existsSync(f.addon), false);
  assert.equal(fs.existsSync(journal.pendingPath(f.dir)), false);
  assert.equal((await host.restoreStatus(f.dir)).canRestore, false);
  assert.equal(apply.recoverableManifest(f.dir), null);
  assert.deepEqual(f.readSelection(), {});
  const codes = host.jobs.map(j => j.code);
  assert.ok(codes.includes('restoreRecovered'));
  assert.ok(codes.includes('restoreDone'));
  assert.equal(fs.readFileSync(f.untouched, 'utf8'), 'player-file');
});

test('interrupted archived restore completes cleanly on restart via real restore IPC without reverting to deployed bytes', async t => {
  const f = setupGame(t);
  crashRestoreInChild(f.dir, f.profile);

  assert.equal(sha256(fs.readFileSync(f.dll)), sha256(f.originalBytes), 'child exited right after restoring dxgi.dll');
  assert.equal(fs.existsSync(f.addon), true, 'plugin still present at interruption');
  assert.equal(fs.existsSync(journal.pendingPath(f.dir)), true, 'pending journal left on disk');
  assert.equal(fs.existsSync(path.join(f.backup, 'manifest.json')), false, 'no live manifest');
  assert.deepEqual(f.readSelection(), { 'dlss-sr': f.selectedId }, 'selection not cleared before completion');

  const pendingState = JSON.parse(fs.readFileSync(journal.pendingPath(f.dir), 'utf8'));
  assert.equal(pendingState.archiveRestore?.name, 'manifest.json.done-1788000000000');
  assert.equal(pendingState.archiveRestore?.sha256, sha256(fs.readFileSync(f.manifestFile)));

  const host = createHarness(f.profile);
  const preview = await host.restore(f.dir);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.ok(preview.preview?.token);
  assert.equal(fs.existsSync(journal.pendingPath(f.dir)), true, 'preview must not mutate pending journal');
  const previewActions = Object.fromEntries(preview.preview.rows.map(r => [r.rel, r.action]));
  assert.equal(previewActions['renodx-dlss5.addon64'], 'remove');
  assert.equal(previewActions['dxgi.dll'], 'keep', 'dxgi.dll already holds target original bytes');

  const res = await host.restore(f.dir, preview.preview.token);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(sha256(fs.readFileSync(f.dll)), sha256(f.originalBytes), 'dxgi.dll must remain original, not revert to deployed');
  assert.equal(fs.existsSync(f.addon), false, 'deployed plugin must be removed');
  assert.equal(fs.existsSync(journal.pendingPath(f.dir)), false, 'pending journal must be cleaned');
  assert.equal((await host.restoreStatus(f.dir)).canRestore, false);
  assert.equal(apply.recoverableManifest(f.dir), null);
  assert.deepEqual(f.readSelection(), {}, 'selection cleared on completed restore');
  const codes = host.jobs.map(j => j.code);
  assert.ok(codes.includes('backendRecovered'));
  assert.ok(codes.includes('restoreRecovered'));
  assert.ok(codes.includes('restoreDone'));
  assert.deepEqual(f.recoveryCopies(), [], 'untouched original written by interrupted restore must not create spurious recovery copies');
});

test('repeated interruption of archived restore still completes cleanly on the third attempt', async t => {
  const f = setupGame(t);
  crashRestoreInChild(f.dir, f.profile);
  crashRestoreInChild(f.dir, f.profile);

  assert.equal(fs.existsSync(journal.pendingPath(f.dir)), true);
  assert.equal(fs.existsSync(f.addon), true);

  const host = createHarness(f.profile);
  const preview = await host.restore(f.dir);
  assert.equal(preview.ok, true);
  const res = await host.restore(f.dir, preview.preview.token);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(sha256(fs.readFileSync(f.dll)), sha256(f.originalBytes));
  assert.equal(fs.existsSync(f.addon), false);
  assert.equal(fs.existsSync(journal.pendingPath(f.dir)), false);
  assert.equal((await host.restoreStatus(f.dir)).canRestore, false);
  assert.deepEqual(f.readSelection(), {});
});

test('live-manifest restore interruption avoids spurious recovery-copies for untouched original while preserving external edits', async t => {
  // Clean live-restore crash (no external edit)
  const clean = setupGame(t, { live: true });
  crashRestoreInChild(clean.dir, clean.profile);
  const cleanHost = createHarness(clean.profile);
  const p1 = await cleanHost.restore(clean.dir);
  assert.equal(p1.ok, true);
  const r1 = await cleanHost.restore(clean.dir, p1.preview.token);
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(sha256(fs.readFileSync(clean.dll)), sha256(clean.originalBytes));
  assert.equal(fs.existsSync(clean.addon), false);
  assert.equal(fs.existsSync(journal.pendingPath(clean.dir)), false);
  assert.equal((await cleanHost.restoreStatus(clean.dir)).canRestore, false);
  assert.deepEqual(clean.recoveryCopies(), [], 'untouched original from interrupted live restore should not trigger recovery-copies');

  // Live-restore crash followed by an external player edit -> MUST preserve the external edit in recovery-copies
  const edited = setupGame(t, { live: true });
  crashRestoreInChild(edited.dir, edited.profile);
  const customBytes = Buffer.from('PLAYER_EXTERNAL_EDIT_AFTER_CRASH');
  fs.writeFileSync(edited.dll, customBytes);
  const editedHost = createHarness(edited.profile);
  const p2 = await editedHost.restore(edited.dir);
  assert.equal(p2.ok, true);
  assert.ok(p2.preview.notices?.some(n => n.includes('recovery-copies')), 'preview should warn about preserving external edit');
  assert.deepEqual(edited.recoveryCopies(), [], 'preview must not write recovery-copies');
  const r2 = await editedHost.restore(edited.dir, p2.preview.token);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(sha256(fs.readFileSync(edited.dll)), sha256(edited.originalBytes));
  assert.equal(fs.existsSync(edited.addon), false);
  const copies = edited.recoveryCopies().map(file => fs.readFileSync(file));
  assert.equal(copies.length, 1);
  assert.deepEqual(copies[0], customBytes, 'external edit must be preserved verbatim in recovery-copies');
});

test('genuine first-install interruption never touches an unrelated completed archive', async t => {
  const f = setupGame(t);
  // Make the existing archive already restored (no residual deployed files on disk)
  fs.writeFileSync(f.dll, f.originalBytes);
  fs.unlinkSync(f.addon);
  assert.equal(apply.recoverableManifest(f.dir), null);

  // Simulate an interrupted first install in a child process
  const child = spawnSync(process.execPath, ['-e', `
    const path = require('node:path');
    const apply = require('./src/core/apply');
    const journal = require('./src/core/file-journal');
    const dir = process.argv[1];
    journal.transaction(dir, async () => {
      const m = apply.beginManifest(dir, path.join(dir, 'Game.exe'), 'dxgi');
      await apply.writeTracked(m, dir, path.join(dir, 'first-install-extra.ini'), 'temp');
      process.exit(43);
    }).then(() => process.exit(2), err => { console.error(err); process.exit(3); });
  `, f.dir], { cwd: REPO, encoding: 'utf8', windowsHide: true });
  assert.equal(child.status, 43, child.stderr);
  assert.equal(fs.existsSync(path.join(f.dir, 'first-install-extra.ini')), true);

  const host = createHarness(f.profile);
  const preview = await host.restore(f.dir);
  assert.equal(preview.ok, true);
  const res = await host.restore(f.dir, preview.preview.token);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(fs.existsSync(path.join(f.dir, 'first-install-extra.ini')), false);
  assert.equal(sha256(fs.readFileSync(f.dll)), sha256(f.originalBytes));
  assert.equal(fs.existsSync(journal.pendingPath(f.dir)), false);
  assert.equal((await host.restoreStatus(f.dir)).canRestore, false);
  assert.ok(!host.jobs.some(j => j.code === 'restoreRecovered'), 'must not touch unrelated archive');
});

test('legacy journal without archive identity stops after rollback and requires explicit confirmation before touching residual archive', async t => {
  const f = setupGame(t);
  crashRestoreInChild(f.dir, f.profile);

  // Strip archiveRestore to simulate an older journal format (or first install interrupted beside an existing residual archive)
  const pendingPath = journal.pendingPath(f.dir);
  const legacyState = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));
  delete legacyState.archiveRestore;
  fs.writeFileSync(pendingPath, JSON.stringify(legacyState, null, 2));

  const host = createHarness(f.profile);
  const preview1 = await host.restore(f.dir);
  assert.equal(preview1.ok, true, JSON.stringify(preview1));
  assert.ok(preview1.preview.notices?.some(n => n.includes('归档')), 'preview must warn that archive identity is missing');
  assert.equal(fs.existsSync(pendingPath), true);

  const res1 = await host.restore(f.dir, preview1.preview.token);
  assert.equal(res1.ok, false, 'must NOT falsely claim restore succeeded while residual archived files remain');
  assert.equal(res1.code, 'errArchiveConfirmRequired');
  assert.equal(fs.existsSync(pendingPath), false, 'interrupted transaction rollback completed so user is unstuck');
  assert.equal(sha256(fs.readFileSync(f.dll)), sha256(f.deployedBytes), 'unproven archive was not auto-restored');
  assert.equal(fs.existsSync(f.addon), true, 'unproven archive plugin was not auto-removed');
  assert.deepEqual(f.readSelection(), { 'dlss-sr': f.selectedId }, 'must not prematurely clear selection');
  assert.ok(!host.jobs.some(j => j.code === 'restoreDone'), 'must not emit restoreDone');
  assert.equal((await host.restoreStatus(f.dir)).canRestore, true, 'must remain restorable for explicit confirmation');

  // Now user explicitly previews and confirms the archived restore
  const host2 = createHarness(f.profile);
  const preview2 = await host2.restore(f.dir);
  assert.equal(preview2.ok, true);
  const res2 = await host2.restore(f.dir, preview2.preview.token);
  assert.equal(res2.ok, true, JSON.stringify(res2));
  assert.equal(sha256(fs.readFileSync(f.dll)), sha256(f.originalBytes));
  assert.equal(fs.existsSync(f.addon), false);
  assert.equal((await host2.restoreStatus(f.dir)).canRestore, false);
  assert.deepEqual(f.readSelection(), {});

  // v1 legacy journal beside a residual archive also stops for confirmation without touching the archive
  const v1 = setupGame(t);
  crashRestoreInChild(v1.dir, v1.profile);
  const v1Pending = journal.pendingPath(v1.dir);
  const v1Raw = JSON.parse(fs.readFileSync(v1Pending, 'utf8'));
  const v1State = {
    version: 1,
    folder: v1Raw.folder,
    dirs: v1Raw.dirs,
    files: v1Raw.files.map(({ rel, existed, snapshot }) => ({ rel, existed, snapshot })),
  };
  fs.writeFileSync(v1Pending, JSON.stringify(v1State, null, 2));
  const v1Host = createHarness(v1.profile);
  const v1Prev = await v1Host.restore(v1.dir);
  assert.equal(v1Prev.ok, true);
  assert.ok(v1Prev.preview.notices?.some(n => n.includes('归档')));
  const v1Res = await v1Host.restore(v1.dir, v1Prev.preview.token);
  assert.equal(v1Res.ok, false);
  assert.equal(v1Res.code, 'errArchiveConfirmRequired');
  assert.equal(fs.existsSync(v1Pending), false);
  assert.equal(sha256(fs.readFileSync(v1.dll)), sha256(v1.deployedBytes));
  assert.equal(fs.existsSync(v1.addon), true);
  assert.deepEqual(v1.readSelection(), { 'dlss-sr': v1.selectedId });
});

test('tampered archive fails closed, post-preview edit rejects with errPreviewChanged, and offline process check resolves bound archive exe', async t => {
  // 1) Post-preview modification rejects with errPreviewChanged
  const f1 = setupGame(t);
  crashRestoreInChild(f1.dir, f1.profile);
  const host1 = createHarness(f1.profile);
  const preview1 = await host1.restore(f1.dir);
  assert.equal(preview1.ok, true);
  const postPreviewEdit = Buffer.from('CHANGED_AFTER_PREVIEW');
  fs.writeFileSync(f1.dll, postPreviewEdit);
  const confirm1 = await host1.restore(f1.dir, preview1.preview.token);
  assert.equal(confirm1.ok, false);
  assert.equal(confirm1.code, 'errPreviewChanged');
  assert.deepEqual(fs.readFileSync(f1.dll), postPreviewEdit, 'post-preview edit must not be overwritten');
  assert.equal(fs.existsSync(journal.pendingPath(f1.dir)), true);

  // 2) Tampered bound archive fails closed before modifying any game files or consuming pending-switch.json
  const f2 = setupGame(t);
  crashRestoreInChild(f2.dir, f2.profile);
  const origArchiveText = fs.readFileSync(f2.manifestFile, 'utf8');
  fs.writeFileSync(f2.manifestFile, JSON.stringify({ ...f2.manifest, added: [] }));
  const host2 = createHarness(f2.profile);
  const tamperedPreview = await host2.restore(f2.dir);
  assert.equal(tamperedPreview.ok, false);
  assert.equal(tamperedPreview.code, 'errBackendRecovery');
  // Direct (non-preview) recovery must also fail closed BEFORE rolling back dxgi.dll or unlinking pending-switch.json
  const backends = require('../src/core/backend-manager');
  await assert.rejects(backends.restore(f2.dir), { code: 'errBackendRecovery' });
  assert.equal(fs.existsSync(journal.pendingPath(f2.dir)), true, 'pending journal must stay intact on archive mismatch');
  assert.equal(sha256(fs.readFileSync(f2.dll)), sha256(f2.originalBytes));
  // Restoring the exact archive bytes lets retry succeed
  fs.writeFileSync(f2.manifestFile, origArchiveText);
  const validPreview = await host2.restore(f2.dir);
  assert.equal(validPreview.ok, true, JSON.stringify(validPreview));
  const validConfirm = await host2.restore(f2.dir, validPreview.preview.token);
  assert.equal(validConfirm.ok, true, JSON.stringify(validConfirm));
  assert.equal(sha256(fs.readFileSync(f2.dll)), sha256(f2.originalBytes));
  assert.equal(fs.existsSync(f2.addon), false);

  // 3) Offline process query resolves executable from verified archiveRestore receipt
  const f3 = setupGame(t);
  crashRestoreInChild(f3.dir, f3.profile);
  const guards = require('../src/core/install-guards');
  const offline = async () => { throw Error('offline'); };
  await assert.rejects(
    guards.assertGameClosed(f3.dir, null, offline, image => image === f3.exe),
    { code: 'errGameRunning' }
  );
  await guards.assertGameClosed(f3.dir, null, offline, () => false);
});

/* Append to test/restore-archive-recovery.test.js. All data is generated by setupGame. */
for (const [live, damage, when] of [
  [false, 'absent', 'before-preview'],
  [false, 'same-size', 'before-preview'],
  [false, 'deployed', 'before-preview'],
  [true,  'same-size', 'before-preview'],
  [true,  'absent', 'before-preview'],
  [false, 'same-size', 'after-preview'],
  [true,  'same-size', 'after-preview'],
  [false, 'absent', 'direct'],
  [true,  'same-size', 'direct'],
]) {
  test('original backup drift after interrupted restore / ' + [live ? 'live' : 'archive', damage, when].join(' / '), async t => {
    const f = setupGame(t, { live });
    crashRestoreInChild(f.dir, f.profile);
    const pending = journal.pendingPath(f.dir);
    const saved = apply.originalPath(f.dir, f.manifest, 'dxgi.dll');
    const pendingBefore = fs.readFileSync(pending);
    const receiptBefore = fs.readFileSync(f.manifestFile);
    const selection = f.readSelection();
    const journalEntry = JSON.parse(pendingBefore).files.find(row => row.rel === 'dxgi.dll');
    assert.equal(journalEntry.expected, sha256(f.originalBytes));
    assert.deepEqual(fs.readFileSync(f.dll), f.originalBytes);
    assert.deepEqual(fs.readFileSync(saved), f.originalBytes);
    const damageBackup = () => {
      if (damage === 'absent') fs.renameSync(saved, saved + '.test-held');
      else fs.writeFileSync(saved, damage === 'deployed' ? f.deployedBytes : Buffer.alloc(f.originalBytes.length, 0x41));
    };
    const host = createHarness(f.profile);
    if (when !== 'after-preview') damageBackup();
    let outcome;
    if (when === 'direct') {
      try { outcome = { ok: await require('../src/core/backend-manager').restore(f.dir) }; }
      catch (e) { outcome = { ok: false, code: e.code }; }
    } else {
      const plan = await host.restore(f.dir);
      if (when === 'after-preview') {
        assert.ok(plan.preview?.token, 'healthy inputs must produce an actionable preview');
        damageBackup();
      }
      outcome = plan.preview?.token ? await host.restore(f.dir, plan.preview.token) : plan;
    }
    const evidence = {
      ok:outcome.ok, code:outcome.code, pending:fs.existsSync(pending),
      originalPreserved:fs.existsSync(f.dll) && fs.readFileSync(f.dll).equals(f.originalBytes),
      addon:fs.existsSync(f.addon), selectionUnchanged:!!f.readSelection()['dlss-sr'],
      recoveryCopies:f.recoveryCopies().length, jobs:host.jobs.map(j => j.code),
    };
    assert.equal(outcome.ok, false, 'block before rollback: ' + JSON.stringify(evidence));
    assert.ok(['errBackendRecovery','errBackupInvalid','errPreviewChanged'].includes(outcome.code), JSON.stringify(evidence));
    assert.deepEqual(fs.readFileSync(pending), pendingBefore);
    assert.deepEqual(fs.readFileSync(f.manifestFile), receiptBefore);
    assert.deepEqual(fs.readFileSync(f.dll), f.originalBytes);
    assert.deepEqual(fs.readFileSync(f.addon), f.addonBytes);
    assert.deepEqual(f.readSelection(), selection);
    assert.ok(!host.jobs.some(j => j.code === 'restoreDone'));
    fs.writeFileSync(saved, f.originalBytes);
    const retry = createHarness(f.profile);
    const next = await retry.restore(f.dir);
    assert.ok(next.preview?.token, JSON.stringify(next));
    assert.equal((await retry.restore(f.dir, next.preview.token)).ok, true);
    assert.deepEqual(fs.readFileSync(f.dll), f.originalBytes);
    assert.equal(fs.existsSync(f.addon), false);
    assert.equal(fs.existsSync(pending), false);
    assert.deepEqual(f.readSelection(), {});
    assert.equal((await retry.restoreStatus(f.dir)).canRestore, false);
  });
}

for (const [live, damage] of [
  [false, 'same-size'],
  [false, 'absent'],
  [true, 'same-size'],
  [true, 'absent'],
]) {
  test('multi-file restore keeps first restored original untouched when second backup drifts / ' + [live ? 'live' : 'archive', damage].join(' / '), async t => {
    const f = setupGame(t, { live });
    const secondRel = path.join('Binaries', 'Win64', 'nvngx_dlss.dll');
    const secondTarget = path.join(f.dir, secondRel);
    const secondOriginal = Buffer.from('ORIGINAL_NESTED_DLSS_BYTES_123456');
    const secondDeployed = Buffer.from('DEPLOYED_NESTED_DLSS_BYTES_987654');
    const secondBackup = apply.originalPath(f.dir, f.manifest, secondRel);
    fs.mkdirSync(path.dirname(secondTarget), { recursive: true });
    fs.mkdirSync(path.dirname(secondBackup), { recursive: true });
    fs.writeFileSync(secondTarget, secondDeployed);
    fs.writeFileSync(secondBackup, secondOriginal);

    const updatedManifest = {
      ...f.manifest,
      replaced: [
        ...f.manifest.replaced,
        { rel: secondRel, oldVersion: '3.7.0', newVersion: '3.8.0' },
      ],
      installedFileHashes: {
        ...f.manifest.installedFileHashes,
        [secondRel.toLowerCase()]: sha256(secondDeployed),
      },
    };
    fs.writeFileSync(f.manifestFile, JSON.stringify(updatedManifest));

    // Child exits on the VERY FIRST `restored` event (after dxgi.dll is restored, before secondTarget is touched).
    crashRestoreInChild(f.dir, f.profile);
    const pending = journal.pendingPath(f.dir);
    const pendingBefore = fs.readFileSync(pending);
    const receiptBefore = fs.readFileSync(f.manifestFile);
    const selection = f.readSelection();
    const state = JSON.parse(pendingBefore);
    assert.ok(state.files.some(row => row.rel === 'dxgi.dll'), 'first file captured in journal');
    assert.ok(!state.files.some(row => row.rel.toLowerCase() === secondRel.toLowerCase()), 'second file not yet written before crash');
    assert.deepEqual(fs.readFileSync(f.dll), f.originalBytes);
    assert.deepEqual(fs.readFileSync(secondTarget), secondDeployed);
    assert.deepEqual(fs.readFileSync(apply.originalPath(f.dir, updatedManifest, 'dxgi.dll')), f.originalBytes);

    // Damage ONLY the second file's original backup; keep the first file's backup completely intact.
    if (damage === 'absent') fs.renameSync(secondBackup, secondBackup + '.held');
    else fs.writeFileSync(secondBackup, Buffer.alloc(secondOriginal.length, 0x42));

    // Both IPC preview and direct backend call must block BEFORE rolling back the first file.
    const host = createHarness(f.profile);
    const plan = await host.restore(f.dir);
    assert.equal(plan.ok, false, JSON.stringify(plan));
    assert.equal(plan.code, 'errBackendRecovery');
    await assert.rejects(require('../src/core/backend-manager').restore(f.dir), { code: 'errBackendRecovery' });

    assert.deepEqual(fs.readFileSync(f.dll), f.originalBytes, 'first restored file MUST remain untouched');
    assert.deepEqual(fs.readFileSync(secondTarget), secondDeployed, 'second file MUST remain untouched');
    assert.deepEqual(fs.readFileSync(pending), pendingBefore);
    assert.deepEqual(fs.readFileSync(f.manifestFile), receiptBefore);
    assert.deepEqual(fs.readFileSync(f.addon), f.addonBytes);
    assert.deepEqual(f.readSelection(), selection);
    assert.deepEqual(f.recoveryCopies(), []);
    assert.ok(!host.jobs.some(j => j.code === 'restoreDone'));

    // Restoring the second backup lets retry complete cleanly for both files.
    fs.writeFileSync(secondBackup, secondOriginal);
    const retry = createHarness(f.profile);
    const next = await retry.restore(f.dir);
    assert.ok(next.preview?.token, JSON.stringify(next));
    const done = await retry.restore(f.dir, next.preview.token);
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.deepEqual(fs.readFileSync(f.dll), f.originalBytes);
    assert.deepEqual(fs.readFileSync(secondTarget), secondOriginal);
    assert.equal(fs.existsSync(f.addon), false);
    assert.equal(fs.existsSync(pending), false);
    assert.deepEqual(f.readSelection(), {});
    assert.deepEqual(f.recoveryCopies(), []);
    assert.equal((await retry.restoreStatus(f.dir)).canRestore, false);
  });
}

test('interrupted normal reinstall and backend switch are not falsely blocked by original-backup verification', async t => {
  // 1) Normal reinstall / upgrade writes new deployed bytes with expected !== original backup hash
  const f1 = setupGame(t, { live: true });
  const newDeployed = Buffer.from('UPGRADED_RESHADE_DXGI_BYTES_V2');
  const installCrash = spawnSync(process.execPath, ['-e', `
    const path = require('node:path');
    const apply = require('./src/core/apply');
    const journal = require('./src/core/file-journal');
    const [dir, payload] = process.argv.slice(1);
    journal.transaction(dir, async () => {
      const m = apply.beginManifest(dir, path.join(dir, 'Game.exe'), 'dxgi');
      await apply.writeTracked(m, dir, path.join(dir, 'dxgi.dll'), Buffer.from(payload));
      process.exit(44);
    }).then(() => process.exit(2), err => { console.error(err); process.exit(3); });
  `, f1.dir, newDeployed.toString('utf8')], { cwd: REPO, encoding: 'utf8', windowsHide: true });
  assert.equal(installCrash.status, 44, installCrash.stderr);

  const pending1 = JSON.parse(fs.readFileSync(journal.pendingPath(f1.dir), 'utf8'));
  const entry1 = pending1.files.find(row => row.rel === 'dxgi.dll');
  assert.equal(entry1.expected, sha256(newDeployed));
  assert.notEqual(entry1.expected, sha256(f1.originalBytes));
  assert.equal(pending1.restoreOriginals, undefined);

  const host1 = createHarness(f1.profile);
  const p1 = await host1.restore(f1.dir);
  assert.equal(p1.ok, true, JSON.stringify(p1));
  assert.ok(p1.preview?.token);
  const r1 = await host1.restore(f1.dir, p1.preview.token);
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.deepEqual(fs.readFileSync(f1.dll), f1.originalBytes);
  assert.equal(fs.existsSync(f1.addon), false);
  assert.equal(fs.existsSync(journal.pendingPath(f1.dir)), false);
  assert.deepEqual(f1.recoveryCopies(), []);

  // 2) Interrupted backend switch: restores old files then writes new backend bytes (expected !== original)
  const f2 = setupGame(t, { live: true });
  const switchedBytes = Buffer.from('SWITCHED_OPTISCALER_DXGI_BYTES');
  const switchCrash = spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    const path = require('node:path');
    const apply = require('./src/core/apply');
    const journal = require('./src/core/file-journal');
    const [dir, payload] = process.argv.slice(1);
    journal.transaction(dir, async () => {
      const manifestPath = path.join(dir, '_DLSS5_Backup', 'manifest.json');
      const old = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      await apply.restoreFiles(dir, old);
      await journal.capture(dir, manifestPath);
      await fs.promises.unlink(manifestPath);
      const next = apply.beginManifest(dir, path.join(dir, 'Game.exe'), 'dxgi');
      next.route = 'optiscaler';
      await apply.writeTracked(next, dir, path.join(dir, 'dxgi.dll'), Buffer.from(payload));
      process.exit(45);
    }).then(() => process.exit(2), err => { console.error(err); process.exit(3); });
  `, f2.dir, switchedBytes.toString('utf8')], { cwd: REPO, encoding: 'utf8', windowsHide: true });
  assert.equal(switchCrash.status, 45, switchCrash.stderr);

  const pending2 = JSON.parse(fs.readFileSync(journal.pendingPath(f2.dir), 'utf8'));
  const entry2 = pending2.files.find(row => row.rel === 'dxgi.dll');
  assert.equal(entry2.expected, sha256(switchedBytes));
  assert.notEqual(entry2.expected, sha256(f2.originalBytes));
  assert.equal(pending2.restoreOriginals, undefined);

  // Direct journal recovery rolls back cleanly to previous backend without false block.
  assert.equal(await journal.recover(f2.dir), true);
  assert.deepEqual(fs.readFileSync(f2.dll), f2.deployedBytes);
  assert.equal(fs.existsSync(f2.manifestFile), true);
  assert.deepEqual(f2.recoveryCopies(), []);

  // Subsequent restore still works end-to-end.
  const host2 = createHarness(f2.profile);
  const p2 = await host2.restore(f2.dir);
  assert.equal(p2.ok, true, JSON.stringify(p2));
  const r2 = await host2.restore(f2.dir, p2.preview.token);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.deepEqual(fs.readFileSync(f2.dll), f2.originalBytes);
  assert.equal(fs.existsSync(f2.addon), false);
});

test('pre-binding archived journal compatibility, backup path tamper rejection, and mid-restore backup drift guard', async t => {
  // 1) Pre-binding archived restore journal (`archiveRestore: { name, sha256 }` without `.originals`)
  const f1 = setupGame(t, { live: false });
  crashRestoreInChild(f1.dir, f1.profile);
  const pending1 = journal.pendingPath(f1.dir);
  const raw1 = JSON.parse(fs.readFileSync(pending1, 'utf8'));
  assert.ok(Array.isArray(raw1.archiveRestore?.originals) && raw1.archiveRestore.originals.length === 1);
  delete raw1.archiveRestore.originals;
  fs.writeFileSync(pending1, JSON.stringify(raw1, null, 2));
  const pending1Before = fs.readFileSync(pending1);
  const saved1 = apply.originalPath(f1.dir, f1.manifest, 'dxgi.dll');
  fs.writeFileSync(saved1, Buffer.alloc(f1.originalBytes.length, 0x43));

  const host1 = createHarness(f1.profile);
  const blocked1 = await host1.restore(f1.dir);
  assert.equal(blocked1.ok, false);
  assert.equal(blocked1.code, 'errBackendRecovery');
  await assert.rejects(require('../src/core/backend-manager').restore(f1.dir), { code: 'errBackendRecovery' });
  assert.deepEqual(fs.readFileSync(f1.dll), f1.originalBytes);
  assert.deepEqual(fs.readFileSync(pending1), pending1Before);
  fs.writeFileSync(saved1, f1.originalBytes);
  const okPlan1 = await host1.restore(f1.dir);
  assert.ok(okPlan1.preview?.token);
  assert.equal((await host1.restore(f1.dir, okPlan1.preview.token)).ok, true);
  assert.deepEqual(fs.readFileSync(f1.dll), f1.originalBytes);

  // 2) Tampered backup path in restoreOriginals pointing to a decoy file with identical original bytes is rejected
  const f2 = setupGame(t, { live: true });
  crashRestoreInChild(f2.dir, f2.profile);
  const decoy = path.join(f2.dir, 'decoy-original.bin');
  fs.writeFileSync(decoy, f2.originalBytes);
  const pending2 = journal.pendingPath(f2.dir);
  const raw2 = JSON.parse(fs.readFileSync(pending2, 'utf8'));
  raw2.restoreOriginals[0].backup = 'decoy-original.bin';
  fs.writeFileSync(pending2, JSON.stringify(raw2, null, 2));
  await assert.rejects(require('../src/core/backend-manager').restore(f2.dir), { code: 'errBackupInvalid' });
  assert.deepEqual(fs.readFileSync(f2.dll), f2.originalBytes);
  assert.equal(fs.existsSync(pending2), true);

  // 3) Directory or symlink/junction replacing original backup fails closed before rollback
  const f3 = setupGame(t, { live: true });
  crashRestoreInChild(f3.dir, f3.profile);
  const saved3 = apply.originalPath(f3.dir, f3.manifest, 'dxgi.dll');
  fs.unlinkSync(saved3);
  fs.mkdirSync(saved3);
  await assert.rejects(require('../src/core/backend-manager').restore(f3.dir), { code: 'errBackendRecovery' });
  assert.deepEqual(fs.readFileSync(f3.dll), f3.originalBytes);
  assert.equal(fs.existsSync(journal.pendingPath(f3.dir)), true);
  fs.rmdirSync(saved3);
  const origFolder = path.dirname(saved3);
  const linkTarget = path.join(f3.root, 'outside-originals');
  fs.mkdirSync(linkTarget);
  fs.writeFileSync(path.join(linkTarget, 'dxgi.dll'), f3.originalBytes);
  fs.rmdirSync(origFolder);
  fs.symlinkSync(linkTarget, origFolder, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(require('../src/core/backend-manager').restore(f3.dir), { code: 'errUnsafeTarget' });
  assert.deepEqual(fs.readFileSync(f3.dll), f3.originalBytes);
  assert.equal(fs.existsSync(journal.pendingPath(f3.dir)), true);

  // 4) TOCTOU: backup mutates during restore right before copyOver -> blocks before writing corrupt bytes
  const f4 = setupGame(t, { live: true });
  const saved4 = apply.originalPath(f4.dir, f4.manifest, 'dxgi.dll');
  await assert.rejects(
    apply.restore(f4.dir, undefined, undefined, {
      beforeFiles: async () => {
        fs.writeFileSync(saved4, Buffer.alloc(f4.originalBytes.length, 0x44));
      },
      expectedOriginals: [{
        rel: 'dxgi.dll',
        backup: path.relative(f4.dir, saved4),
        sha256: sha256(f4.originalBytes),
      }],
    }),
    { code: 'errBackendRecovery' }
  );
  assert.deepEqual(fs.readFileSync(f4.dll), f4.deployedBytes, 'must never write corrupt backup bytes');
  assert.equal(fs.existsSync(f4.addon), true);
  assert.equal(fs.existsSync(f4.manifestFile), true);
});

test('interrupted restore mixing direct-copy original and shared-config merge recovers cleanly and still protects backups', async t => {
  const f = setupGame(t, { live: true });
  const iniPath = path.join(f.dir, 'OptiScaler.ini');
  const iniOriginal = Buffer.from('[Plugins]\r\nLoadAsiPlugins=false\r\n[User]\r\nKeep=1\r\n');
  const iniEdited = Buffer.from('[Plugins]\r\nLoadAsiPlugins=true\r\n[User]\r\nKeep=2\r\n');
  const iniBackup = apply.originalPath(f.dir, f.manifest, 'OptiScaler.ini');
  fs.writeFileSync(iniBackup, iniOriginal);
  fs.writeFileSync(iniPath, iniEdited);

  const manifest = {
    ...f.manifest,
    route: undefined,
    mfg: { backend: 'mfg-unlocker-asi', multiplier: 3 },
    mfgOptiConfigs: {
      'OptiScaler.ini': {
        fields: [{ section: 'Plugins', key: 'LoadAsiPlugins', before: 'false', value: 'true' }],
        created: [],
      },
    },
    replaced: [
      { rel: 'OptiScaler.ini', kind: 'optiscaler-shared-config', oldVersion: null, newVersion: null },
      ...f.manifest.replaced,
    ],
  };
  fs.writeFileSync(f.manifestFile, JSON.stringify(manifest));

  // Child exits on the FIRST restored event (OptiScaler.ini merged, dxgi.dll not yet restored)
  crashRestoreInChild(f.dir, f.profile);
  const pending = journal.pendingPath(f.dir);
  const state = JSON.parse(fs.readFileSync(pending, 'utf8'));
  const iniEntry = state.files.find(row => row.rel === 'OptiScaler.ini');
  assert.ok(iniEntry, 'shared config entry should be captured');
  assert.equal(iniEntry.expected, undefined, 'shared config merge must not set direct-copy expected hash');
  assert.equal(state.restoreOriginals.length, 2);

  // Corrupting dxgi.dll backup still blocks before rolling back OptiScaler.ini
  const dllBackup = apply.originalPath(f.dir, manifest, 'dxgi.dll');
  fs.writeFileSync(dllBackup, Buffer.alloc(f.originalBytes.length, 0x45));
  await assert.rejects(require('../src/core/backend-manager').restore(f.dir), { code: 'errBackendRecovery' });
  assert.equal(fs.existsSync(pending), true);

  // Restoring dxgi.dll backup lets preview + confirm complete cleanly while preserving user's [User] Keep=2
  fs.writeFileSync(dllBackup, f.originalBytes);
  const host = createHarness(f.profile);
  const plan = await host.restore(f.dir);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const done = await host.restore(f.dir, plan.preview.token);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(fs.readFileSync(f.dll), f.originalBytes);
  const finalIni = fs.readFileSync(iniPath, 'utf8');
  assert.match(finalIni, /LoadAsiPlugins=false/);
  assert.match(finalIni, /Keep=2/, 'shared-config merge must preserve user edits outside owned fields');
  assert.equal(fs.existsSync(f.addon), false);
  assert.equal(fs.existsSync(pending), false);
});

// Append to test/restore-archive-recovery.test.js. Uses only its synthetic game fixture.
async function previewAndApplyAgain(f, host = createHarness(f.profile)) {
  const plan = await host.restore(f.dir);
  if (!plan.ok) return plan;
  assert.ok(plan.preview?.token, JSON.stringify(plan));
  return host.restore(f.dir, plan.preview.token);
}

function exitAtBackendRecovery(f) {
  const child = [
    "const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');",
    "const {createRequire}=require('node:module');",
    "const [repo,dir,profile]=process.argv.slice(1);",
    "const REPO=repo,MAIN=path.join(repo,'main.js');",
    "const offlineProcess=require(path.join(repo,'test/fixtures/offline-process'));",
    createHarness.toString(),
    "(async()=>{const host=createHarness(profile,{onJob:j=>{if(j.code==='backendRecovered') process.exit(43)}});",
    "const plan=await host.restore(dir);if(!plan.preview?.token)throw Error(JSON.stringify(plan));",
    "const result=await host.restore(dir,plan.preview.token);console.error(JSON.stringify(result));process.exit(2)})().catch(e=>{console.error(e);process.exit(4)});",
  ].join('\n');
  const r = spawnSync(process.execPath, ['-e',child,REPO,f.dir,f.profile],{cwd:REPO,encoding:'utf8',windowsHide:true,timeout:25000});
  assert.equal(r.status,43,'did not reach rollback/restore handoff: '+r.stderr);
}

for (const [live,step,damage] of [
  [true,'legacy','none'], [true,'legacy','same-size'], [true,'legacy','missing'],
  [false,'legacy','same-size'],
  [true,'second-stop','none'], [false,'second-stop','none'],
  [true,'second-stop','same-size'], [false,'second-stop','same-size'],
  [false,'second-stop','missing'],
  [true,'handoff','same-size'], [false,'handoff','same-size'],
]) {
  test('restart boundary / '+[live?'live':'archive',step,damage].join(' / '), async t => {
    const f=setupGame(t,{live});
    const pending=journal.pendingPath(f.dir);
    const saved=apply.originalPath(f.dir,f.manifest,'dxgi.dll');
    crashRestoreInChild(f.dir,f.profile);
    assert.deepEqual(fs.readFileSync(f.dll),f.originalBytes);
    const damageBackup=()=>{
      if(damage==='same-size')fs.writeFileSync(saved,Buffer.alloc(f.originalBytes.length,0x43));
      if(damage==='missing')fs.renameSync(saved,saved+'.held');
    };
    if(step==='legacy'){
      // Project the journal onto the actual v2 schema used immediately before originals were bound.
      const j=JSON.parse(fs.readFileSync(pending,'utf8'));
      assert.equal(j.version,2);
      assert.equal(j.files.find(x=>x.rel==='dxgi.dll').expected,sha256(f.originalBytes));
      delete j.restoreOriginals;
      if(j.archiveRestore)delete j.archiveRestore.originals;
      fs.writeFileSync(pending,JSON.stringify(j));
    }else if(step==='second-stop'){
      exitAtBackendRecovery(f);
    }
    if(step==='handoff'){
      let observed=0;
      const host=createHarness(f.profile,{onJob:job=>{
        if(job.code==='backendRecovered'&&++observed===1)damageBackup();
      }});
      const first=await previewAndApplyAgain(f,host);
      assert.equal(observed,1,'timing hook must run on committed rollback');
      assert.ok(!first.ok || fs.readFileSync(f.dll).equals(f.originalBytes),'wrong bytes must never count as success');
      if(first.ok)return;
    }else damageBackup();
    const result=await previewAndApplyAgain(f);
    const content=fs.existsSync(f.dll)?fs.readFileSync(f.dll):null;
    const evidence=JSON.stringify({outcome:result.ok,code:result.code,
      file:content?.equals(f.originalBytes)?'original':content?.equals(f.deployedBytes)?'deployed':'other',
      pending:fs.existsSync(pending),addon:fs.existsSync(f.addon),copies:f.recoveryCopies().length,selected:f.readSelection()});
    if(result.ok){
      assert.ok(content?.equals(f.originalBytes),'reported success with wrong bytes: '+evidence);
    }else{
      assert.notEqual(damage,'none',evidence);
      assert.ok(content?.equals(f.originalBytes)||f.recoveryCopies().some(p=>fs.readFileSync(p).equals(f.originalBytes)),
        'last good original is gone: '+evidence);
      assert.ok(fs.existsSync(f.addon),evidence);
      assert.deepEqual(f.readSelection(),{'dlss-sr':f.selectedId},evidence);
      assert.ok((await createHarness(f.profile).restoreStatus(f.dir)).canRestore,evidence);
      fs.writeFileSync(saved,f.originalBytes);
      const afterRepair=await previewAndApplyAgain(f);
      assert.equal(afterRepair.ok,true,JSON.stringify(afterRepair));
    }
    assert.deepEqual(fs.readFileSync(f.dll),f.originalBytes);
    assert.equal(fs.existsSync(f.addon),false);
    assert.deepEqual(f.readSelection(),{});
    assert.equal(fs.existsSync(pending),false);
  });
}

for (const [live, damage] of [
  [true, 'same-size'],
  [false, 'same-size'],
  [false, 'missing'],
]) {
  test('multi-file second-stop at backendRecovered preserves both originals across IPC and direct retry / ' + [live ? 'live' : 'archive', damage].join(' / '), async t => {
    const f = setupGame(t, { live });
    const secondRel = path.join('Binaries', 'Win64', 'nvngx_dlss.dll');
    const secondTarget = path.join(f.dir, secondRel);
    const secondOriginal = Buffer.from('ORIGINAL_SECOND_STOP_DLSS_123456');
    const secondDeployed = Buffer.from('DEPLOYED_SECOND_STOP_DLSS_987654');
    const secondBackup = apply.originalPath(f.dir, f.manifest, secondRel);
    fs.mkdirSync(path.dirname(secondTarget), { recursive: true });
    fs.mkdirSync(path.dirname(secondBackup), { recursive: true });
    fs.writeFileSync(secondTarget, secondDeployed);
    fs.writeFileSync(secondBackup, secondOriginal);

    const updatedManifest = {
      ...f.manifest,
      replaced: [
        ...f.manifest.replaced,
        { rel: secondRel, oldVersion: '3.7.0', newVersion: '3.8.0' },
      ],
      installedFileHashes: {
        ...f.manifest.installedFileHashes,
        [secondRel.toLowerCase()]: sha256(secondDeployed),
      },
    };
    fs.writeFileSync(f.manifestFile, JSON.stringify(updatedManifest));

    // Crash #1 on restored (dxgi.dll restored, secondTarget not yet written), then crash #2 at backendRecovered.
    crashRestoreInChild(f.dir, f.profile);
    exitAtBackendRecovery(f);

    const pending = journal.pendingPath(f.dir);
    const checkpointFile = require('../src/core/journal-recovery').checkpointPath(f.dir);
    assert.equal(fs.existsSync(pending), false);
    assert.equal(fs.existsSync(checkpointFile), true, 'durable restore checkpoint must survive exit at backendRecovered');
    const checkpointBefore = fs.readFileSync(checkpointFile);

    // Damage ONLY the second file's original backup during downtime.
    if (damage === 'missing') fs.renameSync(secondBackup, secondBackup + '.held');
    else fs.writeFileSync(secondBackup, Buffer.alloc(secondOriginal.length, 0x47));

    // Non-restore transaction must refuse to run while checkpoint is unresolved.
    await assert.rejects(journal.transaction(f.dir, async () => {}), { code: 'errBackendRecovery' });

    // Both IPC and direct backend restore must fail closed without clearing checkpoint, addon, or selection.
    const ipcRes = await previewAndApplyAgain(f);
    assert.equal(ipcRes.ok, false, JSON.stringify(ipcRes));
    assert.equal(ipcRes.code, 'errBackendRecovery');
    await assert.rejects(require('../src/core/backend-manager').restore(f.dir), { code: 'errBackendRecovery' });

    assert.deepEqual(fs.readFileSync(checkpointFile), checkpointBefore);
    assert.ok(f.recoveryCopies().some(p => fs.readFileSync(p).equals(f.originalBytes)), 'first original must survive in verified safe copies');
    assert.ok(f.recoveryCopies().some(p => fs.readFileSync(p).equals(secondOriginal)), 'second original must survive in verified safe copies');
    assert.equal(fs.existsSync(f.addon), true);
    assert.deepEqual(f.readSelection(), { 'dlss-sr': f.selectedId });
    assert.equal((await createHarness(f.profile).restoreStatus(f.dir)).canRestore, true);

    // Repair second backup -> preview must stay strictly read-only on real disk!
    fs.writeFileSync(secondBackup, secondOriginal);
    const host = createHarness(f.profile);
    const plan = await host.restore(f.dir);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    assert.ok(plan.preview?.token);
    assert.deepEqual(fs.readFileSync(checkpointFile), checkpointBefore, 'preview must not mutate or remove restore-checkpoint.json');
    assert.ok(f.recoveryCopies().length >= 2, 'preview must not remove staged safe copies on real disk');

    // Confirm completes cleanly and cleans up checkpoint + staged safe copies.
    const done = await host.restore(f.dir, plan.preview.token);
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.deepEqual(fs.readFileSync(f.dll), f.originalBytes);
    assert.deepEqual(fs.readFileSync(secondTarget), secondOriginal);
    assert.equal(fs.existsSync(f.addon), false);
    assert.equal(fs.existsSync(pending), false);
    assert.equal(fs.existsSync(checkpointFile), false, 'completed restore must clean restore-checkpoint.json');
    assert.deepEqual(f.recoveryCopies(), [], 'completed restore must clean staged checkpoint copies');
    assert.deepEqual(f.readSelection(), {});
    assert.equal((await host.restoreStatus(f.dir)).canRestore, false);
  });
}

test('direct backend restore, preview read-only isolation, offline checkpoint process guard, tamper rejection, and third-crash reentrancy', async t => {
  const journalRecovery = require('../src/core/journal-recovery');
  const backends = require('../src/core/backend-manager');
  const guards = require('../src/core/install-guards');

  // 1) Preview on an interrupted restore never writes restore-checkpoint.json or recovery-copies to real disk
  const f0 = setupGame(t, { live: true });
  crashRestoreInChild(f0.dir, f0.profile);
  const previewOnly = await createHarness(f0.profile).restore(f0.dir);
  assert.equal(previewOnly.ok, true);
  assert.ok(previewOnly.preview?.token);
  assert.equal(fs.existsSync(journalRecovery.checkpointPath(f0.dir)), false, 'preview must never persist checkpoint');
  assert.deepEqual(f0.recoveryCopies(), [], 'preview must never write staged safe copies to disk');

  // 2) Direct backend-manager.restore after second-stop blocks on damaged backup and succeeds after repair
  const f1 = setupGame(t, { live: false });
  const saved1 = apply.originalPath(f1.dir, f1.manifest, 'dxgi.dll');
  crashRestoreInChild(f1.dir, f1.profile);
  exitAtBackendRecovery(f1);
  const cp1 = journalRecovery.checkpointPath(f1.dir);
  assert.equal(fs.existsSync(cp1), true);

  // Offline process check resolves executable from verified restore-checkpoint.json when pending-switch.json is absent
  const offline = async () => { throw Error('offline'); };
  await assert.rejects(guards.assertGameClosed(f1.dir, null, offline, image => image === f1.exe), { code: 'errGameRunning' });
  await guards.assertGameClosed(f1.dir, null, offline, () => false);

  fs.writeFileSync(saved1, Buffer.alloc(f1.originalBytes.length, 0x48));
  await assert.rejects(backends.restore(f1.dir), { code: 'errBackendRecovery' });
  assert.equal(fs.existsSync(cp1), true);
  assert.equal(fs.existsSync(f1.addon), true);
  assert.ok(f1.recoveryCopies().some(p => fs.readFileSync(p).equals(f1.originalBytes)));

  // Tampering checkpoint `preserved` path outside recovery-copies/<id>/ is rejected
  const cp1Raw = fs.readFileSync(cp1, 'utf8');
  const tampered = JSON.parse(cp1Raw);
  tampered.originals[0].preserved = 'untouched.txt';
  fs.writeFileSync(cp1, JSON.stringify(tampered));
  await assert.rejects(backends.restore(f1.dir), { code: 'errBackupInvalid' });
  assert.equal(fs.readFileSync(f1.untouched, 'utf8'), 'player-file');
  fs.writeFileSync(cp1, cp1Raw);

  // Repair backup -> direct backend restore completes cleanly and cleans up checkpoint + staged copy
  fs.writeFileSync(saved1, f1.originalBytes);
  assert.equal(await backends.restore(f1.dir), true);
  assert.deepEqual(fs.readFileSync(f1.dll), f1.originalBytes);
  assert.equal(fs.existsSync(f1.addon), false);
  assert.equal(fs.existsSync(cp1), false);
  assert.deepEqual(f1.recoveryCopies(), []);

  // 3) Third-crash reentrancy: crash at restored -> crash at backendRecovered -> crash at restored again -> recover cleanly
  const f2 = setupGame(t, { live: true });
  const saved2 = apply.originalPath(f2.dir, f2.manifest, 'dxgi.dll');
  crashRestoreInChild(f2.dir, f2.profile);
  exitAtBackendRecovery(f2);
  crashRestoreInChild(f2.dir, f2.profile);
  const cp2 = journalRecovery.checkpointPath(f2.dir);
  assert.equal(fs.existsSync(journal.pendingPath(f2.dir)), true);
  assert.equal(fs.existsSync(cp2), true);
  fs.writeFileSync(saved2, Buffer.alloc(f2.originalBytes.length, 0x49));
  const blocked2 = await previewAndApplyAgain(f2);
  assert.equal(blocked2.ok, false);
  assert.equal(blocked2.code, 'errBackendRecovery');
  assert.deepEqual(fs.readFileSync(f2.dll), f2.originalBytes);
  fs.writeFileSync(saved2, f2.originalBytes);
  const ok2 = await previewAndApplyAgain(f2);
  assert.equal(ok2.ok, true, JSON.stringify(ok2));
  assert.deepEqual(fs.readFileSync(f2.dll), f2.originalBytes);
  assert.equal(fs.existsSync(f2.addon), false);
  assert.equal(fs.existsSync(journal.pendingPath(f2.dir)), false);
  assert.equal(fs.existsSync(cp2), false);
  assert.deepEqual(f2.recoveryCopies(), []);

  // 4) Legacy live manifest WITHOUT installedFileHashes still blocks same-size backup corruption
  const f3 = setupGame(t, { live: true });
  const oldManifest = { ...f3.manifest };
  delete oldManifest.installedFileHashes;
  fs.writeFileSync(f3.manifestFile, JSON.stringify(oldManifest));
  crashRestoreInChild(f3.dir, f3.profile);
  const pending3 = journal.pendingPath(f3.dir);
  const j3 = JSON.parse(fs.readFileSync(pending3, 'utf8'));
  delete j3.restoreOriginals;
  fs.writeFileSync(pending3, JSON.stringify(j3));
  const saved3 = apply.originalPath(f3.dir, oldManifest, 'dxgi.dll');
  fs.writeFileSync(saved3, Buffer.alloc(f3.originalBytes.length, 0x4a));
  const blocked3 = await previewAndApplyAgain(f3);
  assert.equal(blocked3.ok, false);
  assert.equal(blocked3.code, 'errBackendRecovery');
  assert.deepEqual(fs.readFileSync(f3.dll), f3.originalBytes);
  assert.equal(fs.existsSync(f3.addon), true);
  assert.deepEqual(f3.readSelection(), { 'dlss-sr': f3.selectedId });
  fs.writeFileSync(saved3, f3.originalBytes);
  const ok3 = await previewAndApplyAgain(f3);
  assert.equal(ok3.ok, true, JSON.stringify(ok3));
  assert.deepEqual(fs.readFileSync(f3.dll), f3.originalBytes);
  assert.equal(fs.existsSync(f3.addon), false);
  assert.deepEqual(f3.recoveryCopies(), []);
});

// Append below the existing tests in test/restore-archive-recovery.test.js.
// Run with --test-name-pattern="restore continuity". All files are synthetic.
const retryJournal = require('../src/core/journal-recovery');
const continuityFile = f => retryJournal.checkpointPath(f.dir);
const correctOriginal = f => fs.existsSync(f.dll) && fs.readFileSync(f.dll).equals(f.originalBytes);
const retryState = f => JSON.stringify({
  file: !fs.existsSync(f.dll) ? 'missing' : correctOriginal(f) ? 'original' : 'other',
  addon: fs.existsSync(f.addon), selected: Object.keys(f.readSelection()),
  pending: fs.existsSync(journal.pendingPath(f.dir)), checkpoint: fs.existsSync(continuityFile(f)),
  copies: f.recoveryCopies().length,
});
async function assertFinishedRetry(f) {
  assert.ok(correctOriginal(f), 'success without correct original: ' + retryState(f));
  assert.equal(fs.existsSync(f.addon), false);
  assert.deepEqual(f.readSelection(), {});
  assert.equal(fs.existsSync(journal.pendingPath(f.dir)), false);
  assert.equal(fs.existsSync(continuityFile(f)), false);
  assert.equal((await createHarness(f.profile).restoreStatus(f.dir)).canRestore, false);
}
async function assertBlockedRetry(f) {
  assert.ok(fs.existsSync(f.addon),retryState(f));
  assert.deepEqual(f.readSelection(),{'dlss-sr':f.selectedId});
  assert.ok(fs.existsSync(journal.pendingPath(f.dir)) || fs.existsSync(continuityFile(f)),retryState(f));
  assert.ok((await createHarness(f.profile).restoreStatus(f.dir)).canRestore, retryState(f));
}
for(const [start,damage] of [['absent',true],['absent',false],['equal',true],['existing',true]]) {
  test('restore continuity / legacy live / '+start+' / '+(damage?'changed':'clean'), async t=>{
    const f=setupGame(t,{live:true});
    if(start==='absent') fs.unlinkSync(f.dll);
    if(start==='equal'){
      fs.writeFileSync(f.dll,f.originalBytes);
      f.manifest.installedFileHashes['dxgi.dll']=sha256(f.originalBytes);
      fs.writeFileSync(f.manifestFile,JSON.stringify(f.manifest));
    }
    crashRestoreInChild(f.dir,f.profile);
    assert.ok(correctOriginal(f));
    const file=journal.pendingPath(f.dir), record=JSON.parse(fs.readFileSync(file,'utf8'));
    const item=record.files.find(x=>x.rel==='dxgi.dll');
    assert.equal(item.existed,start!=='absent');
    assert.equal(item.expected,sha256(f.originalBytes));
    delete record.restoreOriginals;
    fs.writeFileSync(file,JSON.stringify(record));
    const saved=apply.originalPath(f.dir,f.manifest,'dxgi.dll');
    if(damage)fs.writeFileSync(saved,Buffer.alloc(f.originalBytes.length,0x43));
    const r=await previewAndApplyAgain(f);
    if(!r.ok){
      assert.ok(damage,JSON.stringify(r));
      assert.ok(correctOriginal(f)||f.recoveryCopies().some(x=>fs.readFileSync(x).equals(f.originalBytes)),retryState(f));
      await assertBlockedRetry(f);
      fs.writeFileSync(saved,f.originalBytes);
      const repaired=await previewAndApplyAgain(f);
      assert.ok(repaired.ok,JSON.stringify(repaired));
    }
    await assertFinishedRetry(f);
  });
}

// Interrupt the physical unlink after local commit. Preview must not touch this file.
function stopDuringCheckpointUnlink(f){
  const child=[
    "const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');",
    "const {createRequire}=require('node:module');const [REPO,dir,profile]=process.argv.slice(1);",
    "const MAIN=path.join(REPO,'main.js'),offlineProcess=require(path.join(REPO,'test/fixtures/offline-process'));",
    createHarness.toString(),
    "(async()=>{const h=createHarness(profile);const plan=await h.restore(dir);if(!plan.preview?.token)throw Error(JSON.stringify(plan));",
    "const orig=fs.promises.unlink;fs.promises.unlink=async function(p,...rest){",
    "if(path.resolve(p).toLowerCase()===path.join(dir,'_DLSS5_Backup','restore-checkpoint.json').toLowerCase()){",
    "if(fs.existsSync(path.join(dir,'_DLSS5_Backup','pending-switch.json')))process.exit(8);process.exit(44)}",
    "return orig.call(this,p,...rest)};",
    "const r=await h.restore(dir,plan.preview.token);console.error(JSON.stringify(r));process.exit(2)})().catch(e=>{console.error(e);process.exit(4)});",
  ].join('\n');
  const r=spawnSync(process.execPath,['-e',child,REPO,f.dir,f.profile],{cwd:REPO,encoding:'utf8',windowsHide:true,timeout:25000});
  assert.equal(r.status,44,'did not reach post-commit checkpoint cleanup: '+r.stderr);
}
for(const live of [true,false]){
  const scope=live?'live':'archive';
  for(const fault of ['exit','busy']){
    test('restore continuity / '+scope+' / committed cleanup '+fault,async t=>{
      const f=setupGame(t,{live}); crashRestoreInChild(f.dir,f.profile);
      if(fault==='exit')stopDuringCheckpointUnlink(f);
      else {
        const unlink=fs.promises.unlink;
        let hits=0;
        try{
          fs.promises.unlink=async function(file,...rest){
            if(path.resolve(file).toLowerCase()===continuityFile(f).toLowerCase()&&hits===0){
              hits++;assert.ok(!fs.existsSync(journal.pendingPath(f.dir)));
              throw Object.assign(Error('one-shot busy checkpoint'),{code:'EBUSY'});
            }
            return unlink.call(this,file,...rest);
          };
          await previewAndApplyAgain(f);
        }finally{fs.promises.unlink=unlink}
        assert.equal(hits,1);
      }
      assert.ok(correctOriginal(f));
      assert.ok(!fs.existsSync(journal.pendingPath(f.dir)));
      if(fs.existsSync(continuityFile(f))){
        const retry=await previewAndApplyAgain(f);
        assert.ok(!fs.existsSync(continuityFile(f)), 'committed restore cannot finish cleanup: '+JSON.stringify(retry)+' '+retryState(f));
      }
      await assertFinishedRetry(f);
      await journal.transaction(f.dir,async()=>{});
    });
  }
  for(const mode of ['clean','missing','removed-at-end','changed-at-end']){
    test('restore continuity / '+scope+' / target '+mode,async t=>{
      const f=setupGame(t,{live});crashRestoreInChild(f.dir,f.profile);exitAtBackendRecovery(f);
      assert.ok(fs.existsSync(continuityFile(f)));
      if(mode==='missing')fs.unlinkSync(f.dll);
      let hits=0;
      const host=createHarness(f.profile,{onJob:j=>{
        if(j.code!=='deleted'||j.params.rel!==path.basename(f.addon)||!mode.endsWith('-at-end'))return;
        hits++;
        if(mode==='removed-at-end')fs.unlinkSync(f.dll);
        else fs.writeFileSync(f.dll,Buffer.alloc(f.originalBytes.length,0x45));
      }});
      const result=await previewAndApplyAgain(f,host);
      if(mode.endsWith('-at-end'))assert.equal(hits,1);
      if(!result.ok){
        assert.notEqual(mode,'clean',JSON.stringify(result));
        await assertBlockedRetry(f);
        if(mode==='missing')fs.writeFileSync(f.dll,f.deployedBytes);
        const ok=await previewAndApplyAgain(f);assert.ok(ok.ok,JSON.stringify(ok));
      }
      await assertFinishedRetry(f);
    });
  }
}
test('restore continuity / archive / conflicting live receipt',async t=>{
  const f=setupGame(t);crashRestoreInChild(f.dir,f.profile);exitAtBackendRecovery(f);
  const other=path.join(f.backup,'manifest.json');
  const bytes=JSON.stringify({...f.manifest,replaced:[],added:[],reshade:{},installedFileHashes:{}});
  fs.writeFileSync(other,bytes);
  const result=await previewAndApplyAgain(f);
  assert.ok(!result.ok,'unexpected live receipt consumed archive checkpoint: '+retryState(f));
  assert.equal(fs.readFileSync(other,'utf8'),bytes);
  await assertBlockedRetry(f);
  fs.unlinkSync(other);
  assert.ok((await previewAndApplyAgain(f)).ok);
  await assertFinishedRetry(f);
});

test('committed checkpoint cleanup enforces preview read-only, target verification, direct backend retry, unrelated archive isolation, and offline exe guard', async t => {
  const backends = require('../src/core/backend-manager');
  const guards = require('../src/core/install-guards');
  const f = setupGame(t, { live: true });

  // Place an unrelated older retired archive that should NEVER be touched after live restore commits.
  const unrelatedArchive = path.join(f.backup, 'manifest.json.done-1700000000000');
  const unrelatedFile = path.join(f.dir, 'unrelated-old-mod.dll');
  const unrelatedBytes = Buffer.from('UNRELATED_OLDER_ARCHIVE_MOD');
  fs.writeFileSync(unrelatedFile, unrelatedBytes);
  fs.writeFileSync(unrelatedArchive, JSON.stringify({
    ...f.manifest,
    replaced: [],
    added: ['unrelated-old-mod.dll'],
    installedFileHashes: { 'unrelated-old-mod.dll': sha256(unrelatedBytes) },
    reshade: { installedByUs: false, file: null, filesAdded: [] },
  }));

  crashRestoreInChild(f.dir, f.profile);
  stopDuringCheckpointUnlink(f);
  const cp = continuityFile(f);
  assert.equal(fs.existsSync(cp), true);
  const cpBefore = fs.readFileSync(cp);
  assert.equal(JSON.parse(cpBefore).phase, 'committed');

  // Offline process check resolves Game.exe from committed checkpoint's verified retiredArchive.
  const offline = async () => { throw Error('offline'); };
  await assert.rejects(guards.assertGameClosed(f.dir, null, offline, image => image === f.exe), { code: 'errGameRunning' });
  await guards.assertGameClosed(f.dir, null, offline, () => false);

  // Preview on committed checkpoint must NOT delete checkpoint or staged safe copy on real disk.
  const plan = await createHarness(f.profile).restore(f.dir);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.ok(plan.preview?.token);
  assert.deepEqual(fs.readFileSync(cp), cpBefore, 'preview must not remove committed checkpoint');
  assert.ok(f.recoveryCopies().some(p => fs.readFileSync(p).equals(f.originalBytes)), 'preview must not remove safe copy');

  // If the restored target is tampered before cleanup completes, retry MUST fail closed and keep checkpoint + safe copy.
  fs.writeFileSync(f.dll, Buffer.alloc(f.originalBytes.length, 0x4b));
  const blocked = await previewAndApplyAgain(f);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'errBackendRecovery');
  await assert.rejects(backends.restore(f.dir), { code: 'errBackendRecovery' });
  assert.deepEqual(fs.readFileSync(cp), cpBefore);
  assert.ok(f.recoveryCopies().some(p => fs.readFileSync(p).equals(f.originalBytes)));

  // Restore target to genuine original -> direct backend restore completes cleanup without touching unrelated archive!
  fs.writeFileSync(f.dll, f.originalBytes);
  assert.equal(await backends.restore(f.dir), true);
  assert.equal(fs.existsSync(cp), false);
  assert.deepEqual(f.recoveryCopies(), []);
  assert.deepEqual(fs.readFileSync(unrelatedFile), unrelatedBytes, 'completed cleanup must never replay an unrelated older archive');
  await journal.transaction(f.dir, async () => {});
});

test('external-detach committed checkpoint busy retry finishes Vulkan detach cleanly and unblocks transactions', async t => {
  const f = setupGame(t, { live: true });
  const sharedVulkan = path.join(f.profile, 'reshade-vulkan');
  fs.mkdirSync(sharedVulkan, { recursive: true });
  const manifest = {
    ...f.manifest,
    game: { ...f.manifest.game, api: 'vulkan' },
    vulkanLayer: { owned: true, dir: sharedVulkan },
  };
  fs.writeFileSync(f.manifestFile, JSON.stringify(manifest));

  crashRestoreInChild(f.dir, f.profile);
  const owners = path.join(sharedVulkan, 'installs.json');
  fs.writeFileSync(owners, JSON.stringify({ version: 1, games: [f.dir] }));
  const layer = require('../src/core/vulkan-layer');
  const realDetach = layer.detach;
  const preview = require('../src/core/preview-fs');
  let detachCalls = 0;
  t.mock.method(layer, 'detach', async (info, dir) => realDetach(info, dir, async () => {
    if (!preview.active() && ++detachCalls === 1) {
      throw Object.assign(Error('one-shot busy vulkan detach'), { code: 'EBUSY' });
    }
    return { code: 0, stdout: '', stderr: '' };
  }));

  // 1) Real Vulkan detach failure leaves committed detachPending checkpoint + live manifest intact.
  const first = await previewAndApplyAgain(f);
  assert.equal(first.ok, false);
  assert.equal(first.code, 'EBUSY');
  assert.equal(detachCalls, 1);
  assert.ok(fs.existsSync(owners));
  const cpData = JSON.parse(fs.readFileSync(continuityFile(f), 'utf8'));
  assert.equal(cpData.phase, 'committed');
  assert.equal(cpData.detachPending, true);
  assert.equal(fs.existsSync(f.manifestFile), true, 'live manifest should remain in detach phase');
  assert.deepEqual(f.readSelection(), { 'dlss-sr': f.selectedId });

  // 2) Retry finishes Vulkan detach + final commit, then hits one-shot EBUSY removing checkpoint.
  const unlink = fs.promises.unlink;
  let unlinkHits = 0;
  try {
    fs.promises.unlink = async function(file, ...rest) {
      if (path.resolve(file).toLowerCase() === continuityFile(f).toLowerCase() && unlinkHits === 0) {
        unlinkHits++;
        assert.ok(!fs.existsSync(journal.pendingPath(f.dir)));
        throw Object.assign(Error('one-shot busy final checkpoint cleanup'), { code: 'EBUSY' });
      }
      return unlink.call(this, file, ...rest);
    };
    const second = await previewAndApplyAgain(f);
    assert.equal(second.ok, false);
    assert.equal(second.code, 'EBUSY');
  } finally {
    fs.promises.unlink = unlink;
  }
  assert.equal(unlinkHits, 1);
  assert.equal(fs.existsSync(owners), false);
  assert.equal(fs.existsSync(f.manifestFile), false, 'manifest should be retired after detach completes');
  const cpFinal = JSON.parse(fs.readFileSync(continuityFile(f), 'utf8'));
  assert.equal(cpFinal.phase, 'committed');
  assert.equal(cpFinal.detachPending, undefined);
  assert.ok(cpFinal.retiredArchive?.name);

  // 3) Final cleanup retry removes leftover checkpoint and unblocks new transactions.
  const retry = await previewAndApplyAgain(f);
  assert.equal(retry.ok, true, JSON.stringify(retry));
  await assertFinishedRetry(f);
  assert.equal(fs.existsSync(f.manifestFile), false, 'manifest should stay retired after cleanup');
  await journal.transaction(f.dir, async () => {});
});

test('archive checkpoint refuses to overwrite external edit, multi-file final check rolls back all files, and shared-config committed cleanup preserves user INI edits', async t => {
  // 1) Archive checkpoint + EXTERNAL EDIT on target -> fail closed without overwriting external edit
  const f1 = setupGame(t, { live: false });
  crashRestoreInChild(f1.dir, f1.profile);
  exitAtBackendRecovery(f1);
  const externalEdit = Buffer.from('EXTERNAL_USER_MOD_DXGI');
  fs.writeFileSync(f1.dll, externalEdit);
  const res1 = await previewAndApplyAgain(f1);
  assert.equal(res1.ok, false, JSON.stringify(res1));
  assert.equal(res1.code, 'errBackendRecovery');
  assert.deepEqual(fs.readFileSync(f1.dll), externalEdit, 'external edit must never be overwritten to force a digest match');
  await assertBlockedRetry(f1);

  // 2) Multi-file restore where first restored file changes at addon deletion -> rolls back both files and retries cleanly
  const f2 = setupGame(t, { live: true });
  const secondRel = path.join('Binaries', 'Win64', 'nvngx_dlss.dll');
  const secondTarget = path.join(f2.dir, secondRel);
  const secondOriginal = Buffer.from('ORIGINAL_FINAL_CHECK_DLSS_123456');
  const secondDeployed = Buffer.from('DEPLOYED_FINAL_CHECK_DLSS_987654');
  const secondBackup = apply.originalPath(f2.dir, f2.manifest, secondRel);
  fs.mkdirSync(path.dirname(secondTarget), { recursive: true });
  fs.mkdirSync(path.dirname(secondBackup), { recursive: true });
  fs.writeFileSync(secondTarget, secondDeployed);
  fs.writeFileSync(secondBackup, secondOriginal);
  fs.writeFileSync(f2.manifestFile, JSON.stringify({
    ...f2.manifest,
    replaced: [...f2.manifest.replaced, { rel: secondRel, oldVersion: '3.7.0', newVersion: '3.8.0' }],
    installedFileHashes: { ...f2.manifest.installedFileHashes, [secondRel.toLowerCase()]: sha256(secondDeployed) },
  }));
  crashRestoreInChild(f2.dir, f2.profile);
  exitAtBackendRecovery(f2);
  let multiHits = 0;
  const host2 = createHarness(f2.profile, {
    onJob: j => {
      if (j.code === 'deleted' && j.params.rel === path.basename(f2.addon)) {
        multiHits++;
        fs.writeFileSync(f2.dll, Buffer.alloc(f2.originalBytes.length, 0x4c));
      }
    },
  });
  const fail2 = await previewAndApplyAgain(f2, host2);
  assert.equal(multiHits, 1);
  assert.equal(fail2.ok, false);
  assert.equal(fail2.code, 'errBackendRecovery');
  assert.deepEqual(fs.readFileSync(secondTarget), secondDeployed, 'second file must roll back cleanly on final verification failure');
  assert.ok(f2.recoveryCopies().some(file => fs.readFileSync(file).equals(Buffer.alloc(f2.originalBytes.length, 0x4c))),
    '最终校验失败后的自动回滚也必须保留外部写入的内容');
  await assertBlockedRetry(f2);
  const ok2 = await previewAndApplyAgain(f2);
  assert.equal(ok2.ok, true, JSON.stringify(ok2));
  assert.deepEqual(fs.readFileSync(secondTarget), secondOriginal);
  await assertFinishedRetry(f2);

  // 3) Shared-config merge + direct-copy DLL survives post-commit checkpoint exit while preserving user INI edits
  const f3 = setupGame(t, { live: true });
  const iniPath = path.join(f3.dir, 'OptiScaler.ini');
  const iniOriginal = Buffer.from('[Plugins]\r\nLoadAsiPlugins=false\r\n[User]\r\nKeep=1\r\n');
  const iniEdited = Buffer.from('[Plugins]\r\nLoadAsiPlugins=true\r\n[User]\r\nKeep=2\r\n');
  fs.writeFileSync(apply.originalPath(f3.dir, f3.manifest, 'OptiScaler.ini'), iniOriginal);
  fs.writeFileSync(iniPath, iniEdited);
  fs.writeFileSync(f3.manifestFile, JSON.stringify({
    ...f3.manifest,
    route: undefined,
    mfg: { backend: 'mfg-unlocker-asi', multiplier: 3 },
    mfgOptiConfigs: {
      'OptiScaler.ini': {
        fields: [{ section: 'Plugins', key: 'LoadAsiPlugins', before: 'false', value: 'true' }],
        created: [],
      },
    },
    replaced: [
      { rel: 'OptiScaler.ini', kind: 'optiscaler-shared-config', oldVersion: null, newVersion: null },
      ...f3.manifest.replaced,
    ],
  }));
  crashRestoreInChild(f3.dir, f3.profile);
  stopDuringCheckpointUnlink(f3);
  const cp3 = JSON.parse(fs.readFileSync(continuityFile(f3), 'utf8'));
  assert.equal(cp3.phase, 'committed');
  assert.deepEqual(cp3.shared, ['OptiScaler.ini']);
  const ok3 = await previewAndApplyAgain(f3);
  assert.equal(ok3.ok, true, JSON.stringify(ok3));
  assert.match(fs.readFileSync(iniPath, 'utf8'), /LoadAsiPlugins=false/);
  assert.match(fs.readFileSync(iniPath, 'utf8'), /Keep=2/);
  await assertFinishedRetry(f3);
  await journal.transaction(f3.dir, async () => {});
});


// Append after restore-archive-recovery.test.js. Only temporary files and a fake layer runner.
const edgeLabel = 'restore follow-up / ';
function edgeSummary(f) {
  const cp=continuityFile(f);
  return {target:!fs.existsSync(f.dll)?'missing':correctOriginal(f)?'original':
     fs.readFileSync(f.dll).equals(f.deployedBytes)?'deployed':'other',
    addon:fs.existsSync(f.addon),selected:f.readSelection(),pending:fs.existsSync(journal.pendingPath(f.dir)),
    checkpoint:fs.existsSync(cp)?JSON.parse(fs.readFileSync(cp,'utf8')).phase||'staged':null,
    copies:f.recoveryCopies().length,manifest:fs.existsSync(f.manifestFile)};
}
for (const live of [true,false]) for (const state of ['unchanged','already-original','external-edit']) {
  test(edgeLabel+(live?'live':'archive')+' / '+state,async t=>{
    const f=setupGame(t,{live});
    crashRestoreInChild(f.dir,f.profile);
    exitAtBackendRecovery(f);
    const edit=Buffer.from('USER-EDIT-BETWEEN-RETRIES');
    assert.equal(edgeSummary(f).checkpoint,'staged');
    if(state==='already-original')fs.writeFileSync(f.dll,f.originalBytes);
    if(state==='external-edit')fs.writeFileSync(f.dll,edit);
    const before=edgeSummary(f);
    const result=await previewAndApplyAgain(f);
    const detail=JSON.stringify({before,result,after:edgeSummary(f)});
    t.diagnostic(detail);
    if(state==='external-edit'){
      const retained=[f.dll,...f.recoveryCopies()].some(p=>fs.existsSync(p)&&fs.readFileSync(p).equals(edit));
      assert.ok(retained,'external edit lost: '+detail);
      if(!result.ok){
        await assertBlockedRetry(f);
        fs.writeFileSync(f.dll,f.deployedBytes);
        const repaired=await previewAndApplyAgain(f);
        assert.ok(repaired.ok,JSON.stringify(repaired));
      }
    }else assert.ok(result.ok,'valid target blocked: '+detail);
    await assertFinishedRetry(f);
  });
}

for (const live of [true,false]) for (const changed of [false,true]) {
  test(edgeLabel+(live?'live':'archive')+' / cleanup selection '+(changed?'new':'empty'),async t=>{
    const f=setupGame(t,{live});
    crashRestoreInChild(f.dir,f.profile);
    stopDuringCheckpointUnlink(f);
    assert.equal(edgeSummary(f).checkpoint,'committed');
    assert.deepEqual(f.readSelection(),{});
    const next={};
    if(changed){
      const lib=new ComponentLibrary(f.profile);
      const file=path.join(f.root,'choice.dll');
      writePe(file,{bitness:64,version:[3,0,0,0],text:'nvngx_dlss.pdb'});
      const pkg=await lib.importPackage({component:'dlss-sr',files:{'nvngx_dlss.dll':file}});
      next['dlss-sr']=pkg.id;
      assert.equal((await lib.select(f.dir,next)).ok,true);
    }
    const before=edgeSummary(f);
    assert.deepEqual(f.readSelection(),next);
    const host=createHarness(f.profile);
    const preview=await host.restore(f.dir);
    assert.ok(preview.preview?.token,JSON.stringify(preview));
    assert.deepEqual(f.readSelection(),next);
    const result=await host.restore(f.dir,preview.preview.token);
    const detail=JSON.stringify({before,notices:preview.preview.notices,result,after:edgeSummary(f)});
    t.diagnostic(detail);
    assert.deepEqual(f.readSelection(),next,'cleanup lost newer selection: '+detail);
    assert.equal(result.ok,true,detail);
    assert.ok(correctOriginal(f));
    assert.equal(fs.existsSync(continuityFile(f)),false);
    assert.equal(fs.existsSync(f.addon),false);
  });
}

for(const drift of ['none','missing','changed','addon-returned']){
  test(edgeLabel+'Vulkan detach retry / '+drift, async t=>{
    const f=setupGame(t,{live:true});
    const shared=path.join(f.profile,'reshade-vulkan');
    fs.mkdirSync(shared,{recursive:true});
    fs.writeFileSync(f.manifestFile,JSON.stringify({...f.manifest,game:{...f.manifest.game,api:'vulkan'},
      vulkanLayer:{owned:true,dir:shared}}));
    // The child exits on the first restored file. Only then create the synthetic ownership list.
    crashRestoreInChild(f.dir,f.profile);
    const owners=path.join(shared,'installs.json');
    fs.writeFileSync(owners,JSON.stringify({version:1,games:[f.dir]}));
    const backend=require('../src/core/backend-manager');
    const lib=new ComponentLibrary(f.profile);
    let calls=0;
    const options={userDataDir:f.profile,vulkanLayerTarget:shared,
      registryRunner:async()=>{calls++;if(calls===1)throw Object.assign(Error('simulated layer busy'),{code:'EBUSY'});
        return {code:0,stdout:'',stderr:''};},
      finishRestore:()=>lib.clearSelection(f.dir)};
    const run=()=>backend.restore(f.dir,()=>{},undefined,options);
    await assert.rejects(run(),{code:'EBUSY'});
    assert.equal(calls,1);
    assert.ok(correctOriginal(f));
    assert.ok(fs.existsSync(owners));
    assert.deepEqual(f.readSelection(),{'dlss-sr':f.selectedId});
    const atError=edgeSummary(f);
    const phase=JSON.parse(fs.readFileSync(f.manifestFile,'utf8')).restorePhase;
    assert.equal(phase,'detach-vulkan');
    if(drift==='missing')fs.unlinkSync(f.dll);
    if(drift==='changed')fs.writeFileSync(f.dll,Buffer.alloc(f.originalBytes.length,0x48));
    if(drift==='addon-returned')fs.writeFileSync(f.addon,f.addonBytes);
    const beforeRetry=edgeSummary(f);
    let ok,code;
    try{ok=await run()}catch(e){code=e.code;ok=false}
    const detail=JSON.stringify({phase,atError,beforeRetry,ok,code,calls,after:edgeSummary(f)});
    t.diagnostic(detail);
    if(!ok){
      assert.notEqual(drift,'none',detail);
      assert.equal(code,'errBackendRecovery',detail);
      assert.ok((await createHarness(f.profile).restoreStatus(f.dir)).canRestore,detail);
      assert.deepEqual(f.readSelection(),{'dlss-sr':f.selectedId});
      fs.writeFileSync(f.dll,f.originalBytes);
      if(fs.existsSync(f.addon))fs.unlinkSync(f.addon);
      assert.equal(await run(),true);
    }
    assert.ok(correctOriginal(f)&&!fs.existsSync(f.addon),'invalid state on detach success: '+detail);
    assert.equal(fs.existsSync(owners),false);
    await assertFinishedRetry(f);
    await journal.transaction(f.dir,async()=>{});
  });
}

test('restore follow-up controls / library-select IPC and direct finishRestore preserve newer selections on cleanup', async t => {
  const backends = require('../src/core/backend-manager');
  for (const live of [true, false]) {
    const f = setupGame(t, { live });
    crashRestoreInChild(f.dir, f.profile);
    stopDuringCheckpointUnlink(f);
    assert.equal(edgeSummary(f).checkpoint, 'committed');
    assert.deepEqual(f.readSelection(), {});

    const lib = new ComponentLibrary(f.profile);
    const file = path.join(f.root, 'ipc-choice.dll');
    writePe(file, { bitness: 64, version: [3, 1, 0, 0], text: 'nvngx_dlss.pdb' });
    const pkg = await lib.importPackage({ component: 'dlss-sr', files: { 'nvngx_dlss.dll': file } });
    const next = { 'dlss-sr': pkg.id };
    const selectRes = await createHarness(f.profile).select(f.dir, next);
    assert.equal(selectRes.ok, true, JSON.stringify(selectRes));
    assert.deepEqual(f.readSelection(), next);

    const host = createHarness(f.profile);
    const preview = await host.restore(f.dir);
    assert.ok(preview.preview?.token, JSON.stringify(preview));
    assert.equal(preview.preview.clearedSelections, undefined);
    const done = await host.restore(f.dir, preview.preview.token);
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.deepEqual(f.readSelection(), next, 'IPC restore cleanup must keep newer library-select choice');
    assert.equal(fs.existsSync(continuityFile(f)), false);
    assert.ok(correctOriginal(f));
  }

  // Direct backend-manager.restore and apply.restore cleanup-only must never re-invoke finishRestore.
  for (const entry of ['backend', 'apply']) {
    const f = setupGame(t, { live: true });
    crashRestoreInChild(f.dir, f.profile);
    stopDuringCheckpointUnlink(f);
    let calls = 0;
    const finishRestore = () => { calls++; };
    if (entry === 'backend') {
      assert.equal(await backends.restore(f.dir, () => {}, undefined, { finishRestore }), true);
    } else {
      assert.equal(await apply.restore(f.dir, () => {}, undefined, { finishRestore }), true);
    }
    assert.equal(calls, 0, `${entry}.restore committed cleanup must not call finishRestore again`);
    assert.equal(fs.existsSync(continuityFile(f)), false);
  }

  // Control: normal initial restore still invokes finishRestore once and clears old selection.
  const normal = setupGame(t, { live: true });
  let normalCalls = 0;
  assert.equal(await backends.restore(normal.dir, () => {}, undefined, {
    finishRestore: () => { normalCalls++; return new ComponentLibrary(normal.profile).clearSelection(normal.dir); },
  }), true);
  assert.equal(normalCalls, 1);
  assert.deepEqual(normal.readSelection(), {});
});

test('restore follow-up controls / IPC Vulkan detach retry guards drift, mid-detach tamper, repeated EBUSY, and shared INI', async t => {
  const layer = require('../src/core/vulkan-layer');
  const realDetach = layer.detach;
  const preview = require('../src/core/preview-fs');

  // 1) IPC preview+confirm path: repeated EBUSY retains detachPending checkpoint, drift blocks without overwriting external edit, mid-detach drift blocks before final commit.
  const f = setupGame(t, { live: true });
  const shared = path.join(f.profile, 'reshade-vulkan');
  fs.mkdirSync(shared, { recursive: true });
  fs.writeFileSync(f.manifestFile, JSON.stringify({
    ...f.manifest,
    game: { ...f.manifest.game, api: 'vulkan' },
    vulkanLayer: { owned: true, dir: shared },
  }));
  crashRestoreInChild(f.dir, f.profile);
  const owners = path.join(shared, 'installs.json');
  fs.writeFileSync(owners, JSON.stringify({ version: 1, games: [f.dir] }));

  let mode = 'busy';
  let runnerCalls = 0;
  const mockDetach1 = t.mock.method(layer, 'detach', async (info, dir) => realDetach(info, dir, async () => {
    if (!preview.active()) {
      runnerCalls++;
      if (mode === 'busy') throw Object.assign(Error('simulated layer busy'), { code: 'EBUSY' });
      if (mode === 'tamper-during-detach') {
        mode = 'ok';
        fs.writeFileSync(f.addon, f.addonBytes);
      }
    }
    return { code: 0, stdout: '', stderr: '' };
  }));

  // First two attempts both hit EBUSY -> checkpoint & safe copy remain intact across re-entry.
  const first = await previewAndApplyAgain(f);
  assert.equal(first.ok, false);
  assert.equal(first.code, 'EBUSY');
  assert.equal(runnerCalls, 1);
  assert.equal(edgeSummary(f).checkpoint, 'committed');
  assert.equal(f.recoveryCopies().length, 1);

  const second = await previewAndApplyAgain(f);
  assert.equal(second.ok, false);
  assert.equal(second.code, 'EBUSY');
  assert.equal(runnerCalls, 2);
  assert.equal(edgeSummary(f).checkpoint, 'committed');
  assert.equal(f.recoveryCopies().length, 1);
  assert.equal(fs.existsSync(owners), true);

  // External edit during detachPending -> IPC blocks before calling detach and keeps edit untouched.
  const edit = Buffer.alloc(f.originalBytes.length, 0x49);
  fs.writeFileSync(f.dll, edit);
  const blockedEdit = await previewAndApplyAgain(f);
  assert.equal(blockedEdit.ok, false);
  assert.equal(blockedEdit.code, 'errBackendRecovery');
  assert.equal(runnerCalls, 2);
  assert.deepEqual(fs.readFileSync(f.dll), edit);
  assert.deepEqual(f.readSelection(), { 'dlss-sr': f.selectedId });
  assert.equal((await createHarness(f.profile).restoreStatus(f.dir)).canRestore, true);

  // Missing target and returned addon also block before calling detach.
  fs.unlinkSync(f.dll);
  assert.equal((await previewAndApplyAgain(f)).code, 'errBackendRecovery');
  assert.equal(runnerCalls, 2);
  fs.writeFileSync(f.dll, f.originalBytes);
  fs.writeFileSync(f.addon, f.addonBytes);
  assert.equal((await previewAndApplyAgain(f)).code, 'errBackendRecovery');
  assert.equal(runnerCalls, 2);
  fs.unlinkSync(f.addon);

  // Drift occurring DURING vulkanLayer.detach is caught before retiring manifest or clearing selection.
  mode = 'tamper-during-detach';
  const midTamper = await previewAndApplyAgain(f);
  assert.equal(midTamper.ok, false);
  assert.equal(midTamper.code, 'errBackendRecovery');
  assert.equal(fs.existsSync(f.manifestFile), true);
  assert.equal(edgeSummary(f).checkpoint, 'committed');
  assert.deepEqual(f.readSelection(), { 'dlss-sr': f.selectedId });

  // Clean up returned addon -> final retry finishes cleanly.
  fs.unlinkSync(f.addon);
  const ok = await previewAndApplyAgain(f);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(fs.existsSync(owners), false);
  await assertFinishedRetry(f);
  await journal.transaction(f.dir, async () => {});
  mockDetach1.mock.restore();

  // 2) Shared-config INI user edit survives Vulkan detachPending retry without false rejection.
  const fShared = setupGame(t, { live: true });
  const sharedDir2 = path.join(fShared.profile, 'reshade-vulkan');
  fs.mkdirSync(sharedDir2, { recursive: true });
  const iniPath = path.join(fShared.dir, 'OptiScaler.ini');
  const iniOriginal = Buffer.from('[Plugins]\r\nLoadAsiPlugins=false\r\n[User]\r\nKeep=1\r\n');
  const iniEdited = Buffer.from('[Plugins]\r\nLoadAsiPlugins=true\r\n[User]\r\nKeep=2\r\n');
  fs.writeFileSync(apply.originalPath(fShared.dir, fShared.manifest, 'OptiScaler.ini'), iniOriginal);
  fs.writeFileSync(iniPath, iniEdited);
  fs.writeFileSync(fShared.manifestFile, JSON.stringify({
    ...fShared.manifest,
    route: undefined,
    game: { ...fShared.manifest.game, api: 'vulkan' },
    vulkanLayer: { owned: true, dir: sharedDir2 },
    mfg: { backend: 'mfg-unlocker-asi', multiplier: 3 },
    mfgOptiConfigs: {
      'OptiScaler.ini': {
        fields: [{ section: 'Plugins', key: 'LoadAsiPlugins', before: 'false', value: 'true' }],
        created: [],
      },
    },
    replaced: [
      { rel: 'OptiScaler.ini', kind: 'optiscaler-shared-config', oldVersion: null, newVersion: null },
      ...fShared.manifest.replaced,
    ],
  }));
  crashRestoreInChild(fShared.dir, fShared.profile);
  const owners2 = path.join(sharedDir2, 'installs.json');
  fs.writeFileSync(owners2, JSON.stringify({ version: 1, games: [fShared.dir] }));
  let sharedCalls = 0;
  t.mock.method(layer, 'detach', async (info, dir) => realDetach(info, dir, async () => {
    if (!preview.active() && ++sharedCalls === 1) throw Object.assign(Error('busy once'), { code: 'EBUSY' });
    return { code: 0, stdout: '', stderr: '' };
  }));
  assert.equal((await previewAndApplyAgain(fShared)).code, 'EBUSY');
  assert.equal(edgeSummary(fShared).checkpoint, 'committed');
  const doneShared = await previewAndApplyAgain(fShared);
  assert.equal(doneShared.ok, true, JSON.stringify(doneShared));
  assert.match(fs.readFileSync(iniPath, 'utf8'), /LoadAsiPlugins=false/);
  assert.match(fs.readFileSync(iniPath, 'utf8'), /Keep=2/);
  assert.equal(fs.existsSync(owners2), false);
  await assertFinishedRetry(fShared);
});

test('restore follow-up controls / fresh Vulkan detach and detach-external (legacyRegistry) verify local state before finishing', async t => {
  const backends = require('../src/core/backend-manager');
  const legacyRegistry = require('../src/core/legacy-installscript');

  // 1) Fresh Vulkan restore (no prior crash) fails in detach -> missing, deployed-revert, and addon-returned are blocked; repair succeeds.
  const f1 = setupGame(t, { live: true });
  const shared = path.join(f1.profile, 'reshade-vulkan');
  fs.mkdirSync(shared, { recursive: true });
  const owners = path.join(shared, 'installs.json');
  fs.writeFileSync(owners, JSON.stringify({ version: 1, games: [f1.dir] }));
  fs.writeFileSync(f1.manifestFile, JSON.stringify({
    ...f1.manifest,
    game: { ...f1.manifest.game, api: 'vulkan' },
    vulkanLayer: { owned: true, dir: shared },
  }));
  const lib1 = new ComponentLibrary(f1.profile);
  let calls1 = 0;
  const run1 = () => backends.restore(f1.dir, () => {}, undefined, {
    userDataDir: f1.profile,
    vulkanLayerTarget: shared,
    registryRunner: async () => {
      calls1++;
      if (calls1 === 1) throw Object.assign(Error('fresh detach busy'), { code: 'EBUSY' });
      return { code: 0, stdout: '', stderr: '' };
    },
    finishRestore: () => lib1.clearSelection(f1.dir),
  });
  await assert.rejects(run1(), { code: 'EBUSY' });
  assert.equal(calls1, 1);
  assert.equal(JSON.parse(fs.readFileSync(f1.manifestFile, 'utf8')).restorePhase, 'detach-vulkan');
  assert.deepEqual(f1.readSelection(), { 'dlss-sr': f1.selectedId });

  fs.unlinkSync(f1.dll);
  await assert.rejects(run1(), { code: 'errBackendRecovery' });
  assert.equal(calls1, 1);

  fs.writeFileSync(f1.dll, f1.deployedBytes);
  await assert.rejects(run1(), { code: 'errBackendRecovery' });
  assert.equal(calls1, 1);

  fs.writeFileSync(f1.dll, f1.originalBytes);
  fs.writeFileSync(f1.addon, f1.addonBytes);
  await assert.rejects(run1(), { code: 'errBackendRecovery' });
  assert.equal(calls1, 1);

  fs.unlinkSync(f1.addon);
  assert.equal(await run1(), true);
  assert.equal(fs.existsSync(owners), false);
  await assertFinishedRetry(f1);

  // 2) detach-external (legacyRegistry) after interrupted restore keeps detachPending checkpoint across EBUSY and blocks drift.
  const f2 = setupGame(t, { live: true });
  fs.writeFileSync(f2.manifestFile, JSON.stringify({
    ...f2.manifest,
    legacyRegistry: { version: 1, owned: true, key: legacyRegistry.namespace(f2.dir) },
  }));
  crashRestoreInChild(f2.dir, f2.profile);
  const lib2 = new ComponentLibrary(f2.profile);
  let calls2 = 0;
  const run2 = () => backends.restore(f2.dir, () => {}, undefined, {
    userDataDir: f2.profile,
    registryRunner: async () => {
      calls2++;
      if (calls2 === 1) throw Object.assign(Error('legacy reg busy'), { code: 'EBUSY' });
      return { code: 0, stdout: '', stderr: '' };
    },
    finishRestore: () => lib2.clearSelection(f2.dir),
  });
  await assert.rejects(run2(), { code: 'EBUSY' });
  assert.equal(calls2, 1);
  assert.equal(JSON.parse(fs.readFileSync(f2.manifestFile, 'utf8')).restorePhase, 'detach-external');
  assert.equal(edgeSummary(f2).checkpoint, 'committed');
  assert.deepEqual(f2.readSelection(), { 'dlss-sr': f2.selectedId });

  fs.writeFileSync(f2.dll, Buffer.alloc(f2.originalBytes.length, 0x4a));
  await assert.rejects(run2(), { code: 'errBackendRecovery' });
  assert.equal(calls2, 1);
  assert.deepEqual(f2.readSelection(), { 'dlss-sr': f2.selectedId });

  fs.writeFileSync(f2.dll, f2.originalBytes);
  assert.equal(await run2(), true);
  await assertFinishedRetry(f2);
});

test('restore follow-up controls / live checkpoint handles missing target, shared-config merge, multi-file external edit, and legacy manifest deployedSha256', async t => {
  // 1) Missing target on live checkpoint restores original cleanly.
  const fMissing = setupGame(t, { live: true });
  crashRestoreInChild(fMissing.dir, fMissing.profile);
  exitAtBackendRecovery(fMissing);
  fs.unlinkSync(fMissing.dll);
  const resMissing = await previewAndApplyAgain(fMissing);
  assert.equal(resMissing.ok, true, JSON.stringify(resMissing));
  await assertFinishedRetry(fMissing);

  // 2) Shared-config INI user edit + deployed DLL on live checkpoint merges cleanly without false external-edit block.
  const fShared = setupGame(t, { live: true });
  const iniPath = path.join(fShared.dir, 'OptiScaler.ini');
  const iniOriginal = Buffer.from('[Plugins]\r\nLoadAsiPlugins=false\r\n[User]\r\nKeep=1\r\n');
  const iniEdited = Buffer.from('[Plugins]\r\nLoadAsiPlugins=true\r\n[User]\r\nKeep=2\r\n');
  fs.writeFileSync(apply.originalPath(fShared.dir, fShared.manifest, 'OptiScaler.ini'), iniOriginal);
  fs.writeFileSync(iniPath, iniEdited);
  fs.writeFileSync(fShared.manifestFile, JSON.stringify({
    ...fShared.manifest,
    route: undefined,
    mfg: { backend: 'mfg-unlocker-asi', multiplier: 3 },
    mfgOptiConfigs: {
      'OptiScaler.ini': {
        fields: [{ section: 'Plugins', key: 'LoadAsiPlugins', before: 'false', value: 'true' }],
        created: [],
      },
    },
    replaced: [
      { rel: 'OptiScaler.ini', kind: 'optiscaler-shared-config', oldVersion: null, newVersion: null },
      ...fShared.manifest.replaced,
    ],
  }));
  crashRestoreInChild(fShared.dir, fShared.profile);
  exitAtBackendRecovery(fShared);
  const resShared = await previewAndApplyAgain(fShared);
  assert.equal(resShared.ok, true, JSON.stringify(resShared));
  assert.match(fs.readFileSync(iniPath, 'utf8'), /LoadAsiPlugins=false/);
  assert.match(fs.readFileSync(iniPath, 'utf8'), /Keep=2/);
  await assertFinishedRetry(fShared);

  // 3) Multi-file live checkpoint where second file is externally edited blocks BEFORE touching first file.
  const fMulti = setupGame(t, { live: true });
  const secondRel = path.join('Binaries', 'Win64', 'nvngx_dlss.dll');
  const secondTarget = path.join(fMulti.dir, secondRel);
  const secondOriginal = Buffer.from('ORIGINAL_MULTI_LIVE_EXT_123456');
  const secondDeployed = Buffer.from('DEPLOYED_MULTI_LIVE_EXT_987654');
  const secondBackup = apply.originalPath(fMulti.dir, fMulti.manifest, secondRel);
  fs.mkdirSync(path.dirname(secondTarget), { recursive: true });
  fs.mkdirSync(path.dirname(secondBackup), { recursive: true });
  fs.writeFileSync(secondTarget, secondDeployed);
  fs.writeFileSync(secondBackup, secondOriginal);
  fs.writeFileSync(fMulti.manifestFile, JSON.stringify({
    ...fMulti.manifest,
    replaced: [...fMulti.manifest.replaced, { rel: secondRel, oldVersion: '3.7.0', newVersion: '3.8.0' }],
    installedFileHashes: { ...fMulti.manifest.installedFileHashes, [secondRel.toLowerCase()]: sha256(secondDeployed) },
  }));
  crashRestoreInChild(fMulti.dir, fMulti.profile);
  exitAtBackendRecovery(fMulti);
  const secondEdit = Buffer.from('USER_MODIFIED_SECOND_DLL');
  fs.writeFileSync(secondTarget, secondEdit);
  const blockedMulti = await previewAndApplyAgain(fMulti);
  assert.equal(blockedMulti.ok, false);
  assert.equal(blockedMulti.code, 'errBackendRecovery');
  assert.deepEqual(fs.readFileSync(fMulti.dll), fMulti.deployedBytes, 'first file must remain untouched');
  assert.deepEqual(fs.readFileSync(secondTarget), secondEdit, 'external edit on second file must be preserved');
  await assertBlockedRetry(fMulti);
  fs.writeFileSync(secondTarget, secondDeployed);
  const okMulti = await previewAndApplyAgain(fMulti);
  assert.equal(okMulti.ok, true, JSON.stringify(okMulti));
  assert.deepEqual(fs.readFileSync(secondTarget), secondOriginal);
  await assertFinishedRetry(fMulti);

  // 4) Legacy live manifest without installedFileHashes still recognizes deployedSha256 and blocks unknown edit.
  const fLegacy = setupGame(t, { live: true });
  const noHashesManifest = { ...fLegacy.manifest };
  delete noHashesManifest.installedFileHashes;
  fs.writeFileSync(fLegacy.manifestFile, JSON.stringify(noHashesManifest));
  crashRestoreInChild(fLegacy.dir, fLegacy.profile);
  exitAtBackendRecovery(fLegacy);
  const cpLegacy = JSON.parse(fs.readFileSync(continuityFile(fLegacy), 'utf8'));
  assert.equal(cpLegacy.originals[0].deployedSha256, sha256(fLegacy.deployedBytes));
  const legacyEdit = Buffer.from('LEGACY_USER_EDIT_BETWEEN_RETRIES');
  fs.writeFileSync(fLegacy.dll, legacyEdit);
  const blockedLegacy = await previewAndApplyAgain(fLegacy);
  assert.equal(blockedLegacy.ok, false);
  assert.equal(blockedLegacy.code, 'errBackendRecovery');
  assert.deepEqual(fs.readFileSync(fLegacy.dll), legacyEdit);
  fs.writeFileSync(fLegacy.dll, fLegacy.deployedBytes);
  const okLegacy = await previewAndApplyAgain(fLegacy);
  assert.equal(okLegacy.ok, true, JSON.stringify(okLegacy));
  await assertFinishedRetry(fLegacy);
});

test('restore follow-up controls / archive checkpoint with already-original target skips rewrite and handles zero-residual completion', async t => {
  const f = setupGame(t, { live: false });
  crashRestoreInChild(f.dir, f.profile);
  exitAtBackendRecovery(f);
  fs.writeFileSync(f.dll, f.originalBytes);
  fs.unlinkSync(f.addon);
  const past = new Date(Date.now() - 60000);
  fs.utimesSync(f.dll, past, past);
  const mtimeBefore = fs.statSync(f.dll).mtimeMs;

  const result = await previewAndApplyAgain(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(fs.statSync(f.dll).mtimeMs, mtimeBefore, 'already-original target should not be rewritten');
  await assertFinishedRetry(f);
});

test('归档还原中断，预览后出现的新部署清单不能被回滚删除', async t => {
  const f = setupGame(t);
  crashRestoreInChild(f.dir, f.profile);
  const host = createHarness(f.profile);
  const plan = await host.restore(f.dir);
  assert.ok(plan.preview?.token);
  const live = path.join(f.backup, 'manifest.json');
  const other = JSON.stringify({...f.manifest, route:'feeder', added:[], replaced:[], installedFileHashes:{}});
  const pending = fs.readFileSync(journal.pendingPath(f.dir));
  fs.writeFileSync(live, other);
  const result = await host.restore(f.dir, plan.preview.token);
  assert.equal(result.ok, false);
  assert.ok(['errBackendRecovery','errPreviewChanged'].includes(result.code));
  await assert.rejects(require('../src/core/backend-manager').restore(f.dir), {code:'errBackendRecovery'});
  assert.equal(fs.readFileSync(live, 'utf8'), other);
  assert.deepEqual(fs.readFileSync(journal.pendingPath(f.dir)), pending);
  assert.deepEqual(fs.readFileSync(f.dll), f.originalBytes);
  await assertBlockedRetry(f);
  fs.unlinkSync(live);
  assert.equal((await previewAndApplyAgain(f)).ok, true);
  await assertFinishedRetry(f);
});

for (const archived of [false,true]) test('首次备份的指纹阻止预览前损坏及重装重置：' + (archived?'归档':'活动'), async t => {
  const f = setupGame(t,{live:true});
  const target = path.join(f.dir, 'settings.ini');
  fs.writeFileSync(target,'ORIGINAL');
  await apply.writeTracked(f.manifest,f.dir,target,'DEPLOYED');
  await apply.writeTracked(f.manifest,f.dir,target,'REVISION');
  const record = JSON.parse(fs.readFileSync(f.manifestFile,'utf8'));
  assert.equal(record.replaced.find(r=>r.rel==='settings.ini').originalSha256, sha256('ORIGINAL'));
  const saved = apply.originalPath(f.dir,record,'settings.ini');
  fs.writeFileSync(saved,'CORRUPT!');
  await assert.rejects(apply.writeTracked(record,f.dir,target,'NEW'),{code:'errBackupInvalid'});
  if (archived) fs.renameSync(f.manifestFile,f.manifestFile+'.done');
  const plan = await createHarness(f.profile).restore(f.dir);
  assert.equal(plan.ok,false);
  assert.equal(plan.code,'errBackupInvalid');
  assert.equal(fs.readFileSync(target,'utf8'),'REVISION');
  assert.deepEqual(fs.readFileSync(f.dll),f.deployedBytes);
  fs.writeFileSync(saved,'ORIGINAL');
  assert.equal((await previewAndApplyAgain(f)).ok,true);
  assert.equal(fs.readFileSync(target,'utf8'),'ORIGINAL');
  await assertFinishedRetry(f);
});

for (const kind of ['替换','新增']) test('逐文件还原前阻止中途外部修改：'+kind, async t=>{
  const f=setupGame(t,{live:true});
  const rel='second.dll';
  const target=path.join(f.dir,rel);
  if (kind==='替换') fs.writeFileSync(target,'original');
  await apply.writeTracked(f.manifest,f.dir,target,'deployed');
  crashRestoreInChild(f.dir,f.profile);
  exitAtBackendRecovery(f);
  const host=createHarness(f.profile,{onJob:job=>{
    if (job.code==='restored' && job.params.rel==='dxgi.dll') fs.writeFileSync(target,'external');
  }});
  const failure=await previewAndApplyAgain(f,host);
  assert.equal(failure.code,'errBackendRecovery');
  assert.equal(fs.readFileSync(target,'utf8'),'external');
  assert.deepEqual(fs.readFileSync(f.dll),f.deployedBytes);
  await assertBlockedRetry(f);
  fs.writeFileSync(target,'deployed');
  assert.equal((await previewAndApplyAgain(f)).ok,true);
  await assertFinishedRetry(f);
});

test('活动清单重试不删除被替换的同名插件，诊断与写入守卫一致',async t=>{
  const f=setupGame(t,{live:true});
  const scan=await require('../src/core/scan').scanGame(f.dir,f.exe);
  const diagnose=()=>require('../src/core/combined-manager').evaluateCoExecutionChecks(f.dir,scan,
    {mode:'off'},{currentConfig:{mode:'off'},gpuSupport:{},dlssg:{}},{gpu:{}}).backupCheck;
  assert.equal(diagnose().badge,'已记录部署');
  crashRestoreInChild(f.dir,f.profile);
  exitAtBackendRecovery(f);
  assert.ok(journal.hasPendingRecovery(f.dir));
  const backupCheck=diagnose();
  assert.equal(backupCheck.pendingJournal,true);
  assert.equal(backupCheck.ok,false);
  fs.writeFileSync(f.addon,'USER_PLUGIN');
  const result=await previewAndApplyAgain(f);
  assert.equal(result.code,'errBackendRecovery');
  assert.equal(fs.readFileSync(f.addon,'utf8'),'USER_PLUGIN');
  await assertBlockedRetry(f);
  fs.writeFileSync(f.addon,f.addonBytes);
  assert.equal((await previewAndApplyAgain(f)).ok,true);
  assert.equal(journal.hasPendingRecovery(f.dir),false);
  await assertFinishedRetry(f);
});

test('无安装指纹的旧清单在首个文件还原后中断，后续文件可核实且能继续',async t=>{
  const f=setupGame(t,{live:true});
  const second='second.dll', target=path.join(f.dir,second);
  fs.writeFileSync(target,'second-deployed');
  fs.writeFileSync(apply.originalPath(f.dir,f.manifest,second),'second-original');
  delete f.manifest.installedFileHashes;
  f.manifest.replaced.push({rel:second});
  fs.writeFileSync(f.manifestFile,JSON.stringify(f.manifest));
  crashRestoreInChild(f.dir,f.profile);
  const state = JSON.parse(fs.readFileSync(journal.pendingPath(f.dir),'utf8'));
  assert.equal(state.restoreOriginals.find(x=>x.rel===second).deployedSha256,sha256('second-deployed'));
  assert.ok(!state.files.some(x=>x.rel===second));
  exitAtBackendRecovery(f);
  fs.writeFileSync(f.addon,'external addon');
  assert.equal((await previewAndApplyAgain(f)).code,'errBackendRecovery');
  assert.equal(fs.readFileSync(f.addon,'utf8'),'external addon');
  await assertBlockedRetry(f);
  fs.writeFileSync(f.addon,f.addonBytes);
  fs.writeFileSync(target,'external');
  assert.equal((await previewAndApplyAgain(f)).code,'errBackendRecovery');
  assert.equal(fs.readFileSync(target,'utf8'),'external');
  fs.writeFileSync(target,'second-deployed');
  assert.equal((await previewAndApplyAgain(f)).ok,true);
  assert.equal(fs.readFileSync(target,'utf8'),'second-original');
  await assertFinishedRetry(f);
});

test('只有新增文件的旧清单也能在崩溃重试时保护同名插件',async t=>{
  const f=setupGame(t,{live:true});
  fs.writeFileSync(f.dll,f.originalBytes);
  const extra=path.join(f.dir,'second.asi');
  fs.writeFileSync(f.manifestFile,JSON.stringify({...f.manifest,replaced:[],reshade:{},
    added:[...f.manifest.added,'second.asi'],installedFileHashes:{}}));
  crashRestoreInChild(f.dir,f.profile,'deleted');
  exitAtBackendRecovery(f);
  const file=continuityFile(f), checkpoint=JSON.parse(fs.readFileSync(file));
  fs.writeFileSync(file,JSON.stringify({...checkpoint,restoreAdded:[{rel:'untouched.txt',sha256:null}]}));
  assert.equal((await previewAndApplyAgain(f)).code,'errBackendRecovery');
  assert.equal(fs.readFileSync(f.untouched,'utf8'),'player-file');
  fs.writeFileSync(file,JSON.stringify(checkpoint));
  fs.writeFileSync(extra,'external plugin');
  assert.equal((await previewAndApplyAgain(f)).code,'errBackendRecovery');
  assert.equal(fs.readFileSync(extra,'utf8'),'external plugin');
  await assertBlockedRetry(f);
  fs.unlinkSync(extra);
  assert.equal((await previewAndApplyAgain(f)).ok,true);
  await assertFinishedRetry(f);
});

test('Vulkan 原件与部署内容相同时，外部清理可以完成并重试',async t=>{
  const f=setupGame(t,{live:true});
  const layer=path.join(f.profile,'reshade-vulkan');
  fs.mkdirSync(layer);
  fs.writeFileSync(path.join(layer,'installs.json'),JSON.stringify({version:1,games:[f.dir]}));
  f.manifest.game.api='vulkan';
  f.manifest.vulkanLayer={owned:true,dir:layer};
  const same=path.join(f.dir,'settings.ini');
  fs.writeFileSync(same,'same');
  await apply.writeTracked(f.manifest,f.dir,same,'same',{kind:'config'});
  let busy=true;
  const run=()=>require('../src/core/backend-manager').restore(f.dir,undefined,undefined,{
    vulkanLayerTarget:layer, userDataDir:f.profile,
    registryRunner:async()=>{if(busy)throw Object.assign(Error('busy'),{code:'EBUSY'});return {code:0,stdout:'',stderr:''};},
    finishRestore:()=>new ComponentLibrary(f.profile).clearSelection(f.dir),
  });
  await assert.rejects(run(),{code:'EBUSY'});
  assert.equal(JSON.parse(fs.readFileSync(f.manifestFile)).restorePhase,'detach-vulkan');
  busy=false;
  assert.equal(await run(),true);
  assert.equal(fs.readFileSync(same,'utf8'),'same');
  await assertFinishedRetry(f);
});

// A fresh restore can reach the external phase without a previous crash or checkpoint.
for (const drift of ['target', 'target-and-backup', 'during-detach', 'patch-during-detach', 'config']) {
  test('fresh detach verifies the restored original / ' + drift, async t => {
    const f = setupGame(t, { live: true });
    const layer = path.join(f.profile, 'reshade-vulkan');
    fs.mkdirSync(layer);
    fs.writeFileSync(path.join(layer, 'installs.json'), JSON.stringify({version:1, games:[f.dir]}));
    f.manifest.game.api = 'vulkan';
    f.manifest.vulkanLayer = {owned:true, dir:layer};
    const settings = path.join(f.dir, 'settings.ini');
    if (drift === 'config') {
      fs.writeFileSync(settings, 'before');
      await apply.writeTracked(f.manifest, f.dir, settings, 'deployed', {kind:'config'});
    }
    if (drift === 'target-and-backup') delete f.manifest.installedFileHashes;
    if (drift === 'patch-during-detach') f.manifest.replaced[0].originalSha256 = sha256(f.originalBytes);
    fs.writeFileSync(f.manifestFile, JSON.stringify(f.manifest));
    const saved = apply.originalPath(f.dir, f.manifest, 'dxgi.dll');
    const changed = Buffer.alloc(f.originalBytes.length, 0x4c);
    const during = drift.endsWith('during-detach');
    let calls = 0;
    const run = () => require('../src/core/backend-manager').restore(f.dir, undefined, undefined, {
      vulkanLayerTarget:layer, userDataDir:f.profile,
      registryRunner:async () => {
        if (++calls === 1) throw Object.assign(Error('busy'), {code:'EBUSY'});
        if (during && calls === 2) fs.writeFileSync(f.dll, changed);
        return {code:0, stdout:'', stderr:''};
      },
      finishRestore:() => new ComponentLibrary(f.profile).clearSelection(f.dir),
    });
    await assert.rejects(run(), {code:'EBUSY'});
    assert.ok(correctOriginal(f));
    if (drift === 'config') fs.writeFileSync(settings, 'deployed');
    else if (drift === 'patch-during-detach') fs.writeFileSync(f.dll, 'new game patch');
    else if (!during) fs.writeFileSync(f.dll, changed);
    if (drift === 'target-and-backup') fs.writeFileSync(saved, changed);
    await assert.rejects(run(), {code:'errBackendRecovery'});
    assert.equal(calls, during ? 3 : 1);
    assert.deepEqual(fs.readFileSync(f.dll), drift === 'config' ? f.originalBytes : changed);
    assert.equal(JSON.parse(fs.readFileSync(f.manifestFile)).restorePhase, 'detach-vulkan');
    assert.deepEqual(f.readSelection(), {'dlss-sr':f.selectedId});
    fs.writeFileSync(saved, f.originalBytes);
    fs.writeFileSync(f.dll, f.originalBytes);
    if (drift === 'config') fs.writeFileSync(settings, 'player edit');
    assert.equal(await run(), true);
    if (drift === 'config') assert.equal(fs.readFileSync(settings, 'utf8'), 'player edit');
    await assertFinishedRetry(f);
  });
}

test('legacy retry without an added-file digest preserves an unverified replacement', async t => {
  const f = setupGame(t, {live:true});
  delete f.manifest.installedFileHashes;
  fs.writeFileSync(f.manifestFile, JSON.stringify(f.manifest));
  crashRestoreInChild(f.dir, f.profile);
  // Project onto a v2 journal written before restoreAdded existed.
  const pending = journal.pendingPath(f.dir);
  const state = JSON.parse(fs.readFileSync(pending));
  assert.ok(state.restoreAdded?.length);
  delete state.restoreAdded;
  for (const item of state.restoreOriginals) delete item.deployedSha256;
  fs.writeFileSync(pending, JSON.stringify(state));
  const replacement = Buffer.alloc(f.addonBytes.length, 0x55);
  fs.writeFileSync(f.addon, replacement);
  const result = await previewAndApplyAgain(f);
  assert.equal(result.ok, false, 'must not delete a plugin with no evidence of ownership');
  assert.equal(result.code, 'errBackendRecovery');
  assert.deepEqual(fs.readFileSync(f.addon), replacement);
  await assertBlockedRetry(f);
  fs.renameSync(f.addon, f.addon + '.held');
  assert.ok((await previewAndApplyAgain(f)).ok);
  assert.deepEqual(fs.readFileSync(f.addon + '.held'), replacement);
  await assertFinishedRetry(f);
});

test('legacy retry uses an existing verified plugin snapshot when restoreAdded is absent', async t => {
  const f = setupGame(t, {live:true});
  delete f.manifest.installedFileHashes;
  fs.writeFileSync(f.manifestFile, JSON.stringify(f.manifest));
  crashRestoreInChild(f.dir, f.profile, 'deleted');
  const pending = journal.pendingPath(f.dir);
  const state = JSON.parse(fs.readFileSync(pending));
  assert.equal(state.files.find(file => file.rel === path.basename(f.addon)).sha256, sha256(f.addonBytes));
  delete state.restoreAdded;
  for (const item of state.restoreOriginals) delete item.deployedSha256;
  fs.writeFileSync(pending, JSON.stringify(state));
  const result = await previewAndApplyAgain(f);
  assert.ok(result.ok, JSON.stringify(result));
  await assertFinishedRetry(f);
});
