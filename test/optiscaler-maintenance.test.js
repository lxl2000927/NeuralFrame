'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { crc32 } = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { inspectRelease, formatTextReport } = require('../scripts/check-optiscaler-release.cjs');

const CLI = path.resolve(__dirname, '../scripts/check-optiscaler-release.cjs');
const sha = data => crypto.createHash('sha256').update(data).digest('hex');

function createStoredZip(entries, comment = '') {
  const commentBuf = Buffer.from(comment, 'utf8');
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const { name, data = Buffer.alloc(0), isDir = false } of entries) {
    const buf = isDir ? Buffer.alloc(0) : (Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'));
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(buf) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(buf.length, 18);
    local.writeUInt32LE(buf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, buf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(buf.length, 20);
    central.writeUInt32LE(buf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    if (isDir) central.writeUInt32LE(0x10, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + buf.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22 + commentBuf.length);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(commentBuf.length, 20);
  if (commentBuf.length) commentBuf.copy(eocd, 22);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function makeTemp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-opti-maint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withSums(entries) {
  const sums = entries
    .filter(e => !e.isDir && !e.name.endsWith('/'))
    .map(e => `${sha(e.data)}  ${e.name}`)
    .join('\n') + '\n';
  return [...entries, { name: 'SHA256SUMS.txt', data: sums }];
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
}

function makeSyntheticManifest(dir) {
  const files = {
    'OptiScaler/streamline/sl.common.dll': Buffer.from('common-sl'),
    'OptiScaler.dll': Buffer.from('host-v1'),
    'OptiScaler.ini': Buffer.from('[XeMFG]\nUnlockMFG=auto\nSource=Game\nMaxInterpolatedFrames=3\n[DlssNr]\nEnabled=auto\n'),
    'OptiScaler/nvsmooth30.dll': Buffer.from('smooth-v1'),
    'OptiScaler/dlssg_sm86/dlssg_sm86.dll': Buffer.from('sm86-v1')
  };
  const v17Host = Buffer.from('host-v17');
  const entry = (p, buf = files[p]) => ({ path: p, size: buf.length, sha256: sha(buf) });
  const v17Entries = withSums([
    { name: 'OptiScaler/', isDir: true },
    { name: 'OptiScaler/streamline/sl.common.dll', data: files['OptiScaler/streamline/sl.common.dll'] },
    { name: 'OptiScaler.dll', data: v17Host },
    { name: 'OptiScaler.ini', data: files['OptiScaler.ini'] },
    { name: 'OptiScaler/nvsmooth30.dll', data: files['OptiScaler/nvsmooth30.dll'] },
    { name: 'OptiScaler/dlssg_sm86/dlssg_sm86.dll', data: files['OptiScaler/dlssg_sm86/dlssg_sm86.dll'] }
  ]);
  const v17ZipBytes = createStoredZip(v17Entries);

  // Historical archive without SHA256SUMS.txt and without one newer file (like 0.9.97).
  const v0997Host = Buffer.from('host-v0997');
  const v0997Entries = [
    { name: 'OptiScaler/streamline/sl.common.dll', data: files['OptiScaler/streamline/sl.common.dll'] },
    { name: 'OptiScaler.dll', data: v0997Host },
    { name: 'OptiScaler.ini', data: files['OptiScaler.ini'] },
    { name: 'OptiScaler/dlssg_sm86/dlssg_sm86.dll', data: files['OptiScaler/dlssg_sm86/dlssg_sm86.dll'] }
  ];
  const v0997ZipBytes = createStoredZip(v0997Entries);

  const manifest = {
    common: [entry('OptiScaler/streamline/sl.common.dll')],
    releases: [
      {
        version: '0.10.17',
        url: 'https://example.invalid/OptiScaler-NR-v0.10.17.zip',
        sha256: sha(v17ZipBytes),
        size: v17ZipBytes.length,
        files: [entry('OptiScaler.dll', v17Host), entry('OptiScaler.ini'), entry('OptiScaler/nvsmooth30.dll'), entry('OptiScaler/dlssg_sm86/dlssg_sm86.dll')]
      },
      {
        version: '0.10.16',
        url: 'https://example.invalid/OptiScaler-NR-v0.10.16.zip',
        sha256: '0'.repeat(64),
        size: 1,
        files: [entry('OptiScaler.dll'), entry('OptiScaler.ini'), entry('OptiScaler/nvsmooth30.dll'), entry('OptiScaler/dlssg_sm86/dlssg_sm86.dll')]
      },
      {
        version: '0.9.97',
        url: 'https://example.invalid/OptiScaler-NR-v0.9.97.zip',
        sha256: sha(v0997ZipBytes),
        size: v0997ZipBytes.length,
        files: [entry('OptiScaler.dll', v0997Host), entry('OptiScaler.ini'), entry('OptiScaler/dlssg_sm86/dlssg_sm86.dll')]
      }
    ]
  };
  const manifestPath = path.join(dir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { files, v17Entries, v17ZipBytes, v0997Entries, v0997ZipBytes, manifestPath };
}

test('offline checker reports diffs, missing files, blocked scripts, INI summary and draft output without mutating manifest', async t => {
  const dir = makeTemp(t);
  const { files, manifestPath } = makeSyntheticManifest(dir);
  const beforeManifest = fs.readFileSync(manifestPath, 'utf8');
  const baselineIni = path.join(dir, 'baseline.ini');
  fs.writeFileSync(baselineIni, files['OptiScaler.ini']);

  const nextIni = '[XeMFG]\nUnlockMFG=auto\nSource=Game\nMaxInterpolatedFrames=3\nNewXeFlag=false\n[DlssNr]\nEnabled=auto\n';
  const nextHost = Buffer.from('host-v2-longer');
  const entries = withSums([
    { name: 'OptiScaler/streamline/sl.common.dll', data: Buffer.from('common-sl-mutated') },
    { name: 'OptiScaler.dll', data: nextHost },
    { name: 'OptiScaler.ini', data: nextIni },
    // nvsmooth30.dll intentionally omitted to test missing report
    { name: 'OptiScaler/dlssg_sm86/dlssg_sm86.dll', data: files['OptiScaler/dlssg_sm86/dlssg_sm86.dll'] },
    { name: 'setup_windows.bat', data: 'echo nope' },
    { name: 'nvngx.dll_dlssnr.dll', data: 'forwarder' },
    { name: 'OptiScaler/new_helper.dll', data: 'new-bin' },
    { name: 'docs/notes.md', data: 'doc' }
  ]);

  const zipPath = path.join(dir, 'OptiScaler-NR-v0.10.99.zip');
  fs.writeFileSync(zipPath, createStoredZip(entries));

  const report = await inspectRelease({ archivePath: zipPath, manifestPath, baselineVersion: '0.10.16', baselineIniPath: baselineIni });
  assert.equal(report.draftOnly, true);
  assert.equal(report.activated, false);
  assert.equal(report.knownReleaseCheck, null);
  assert.equal(report.versionConflict, null);
  assert.equal(report.version, '0.10.99');
  assert.equal(report.baselineVersion, '0.10.16');
  assert.equal(report.ok, false, 'missing whitelisted file must mark report not ok');
  assert.equal(report.sha256sums.present, true);
  assert.equal(report.sha256sums.ok, true);
  assert.equal(report.sha256sums.mismatches.length, 0);
  assert.deepEqual(report.common.changed.map(c => c.path), ['OptiScaler/streamline/sl.common.dll']);
  assert.deepEqual(report.release.changed.map(c => c.path).sort(), ['OptiScaler.dll', 'OptiScaler.ini']);
  assert.deepEqual(report.release.missing.map(m => m.path), ['OptiScaler/nvsmooth30.dll']);
  assert.deepEqual(report.blockedFiles.map(f => f.path).sort(), ['nvngx.dll_dlssnr.dll', 'setup_windows.bat']);
  assert.deepEqual(report.untrackedCandidates.map(f => f.path).sort(), ['OptiScaler/new_helper.dll', 'SHA256SUMS.txt']);
  assert.equal(report.iniSummary.xemfg.Source, 'Game');
  assert.equal(report.iniSummary.xemfg.MaxInterpolatedFrames, '3');
  assert.deepEqual(report.iniDiff.addedKeys, [{ section: 'XeMFG', key: 'NewXeFlag', value: 'false' }]);
  assert.ok(report.reviewItems.some(line => line.includes('Common files changed')));
  assert.ok(report.reviewItems.some(line => line.includes('OptiScaler.dll changed')));
  assert.ok(report.reviewItems.some(line => line.includes('OptiScaler.ini changed')));
  assert.ok(report.reviewItems.some(line => line.includes('Before activating 0.10.99')));
  assert.equal(report.draftRelease.files.find(f => f.path === 'OptiScaler/nvsmooth30.dll').missing, true);
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), beforeManifest, 'must never modify manifest');
  assert.match(formatTextReport(report), /draftOnly=true, activated=false/);
});

test('real CLI SHA256SUMS validation rejects uncovered, duplicate, damaged, empty, oversized and mismatched tables while allowing normalized valid future archives and checksum-less historical archives', t => {
  const dir = makeTemp(t);
  const { files, v0997ZipBytes, manifestPath } = makeSyntheticManifest(dir);
  const baseEntries = [
    { name: 'OptiScaler/', isDir: true },
    { name: 'docs/', isDir: true },
    ...Object.entries(files).map(([name, data]) => ({ name, data })),
    { name: 'docs/notes.md', data: Buffer.from('release note') }
  ];
  const fileEntries = baseEntries.filter(e => !e.isDir);
  const validRows = fileEntries.map(e => `${sha(e.data)}  ${e.name}\n`);

  const runCase = (label, zipName, entries, extraArgs = []) => {
    const sub = path.join(dir, label);
    fs.mkdirSync(sub, { recursive: true });
    const zipPath = path.join(sub, zipName);
    fs.writeFileSync(zipPath, createStoredZip(entries));
    const res = runCli(['--zip', zipPath, '--baseline', '0.10.16', '--manifest', manifestPath, '--json', ...extraArgs]);
    const report = res.stdout ? JSON.parse(res.stdout) : null;
    return { res, report, zipPath };
  };

  // 1) Valid future archive covering all non-dir files (with ./, backslash and * binary prefixes) passes and outputs read-only draft.
  const normalizedRows = fileEntries.map((e, i) => {
    if (i === 0) return `${sha(e.data)} *./${e.name}\n`;
    if (i === 1) return `${sha(e.data)}  .\\${e.name.replace(/\//g, '\\')}\n`;
    return `${sha(e.data)} *${e.name}\n`;
  });
  const validRun = runCase('valid-normalized', 'OptiScaler-NR-v0.10.99.zip', [
    ...baseEntries,
    { name: 'SHA256SUMS.txt', data: normalizedRows.join('') }
  ]);
  assert.equal(validRun.res.status, 0, validRun.res.stderr);
  assert.equal(validRun.report.ok, true);
  assert.equal(validRun.report.draftOnly, true);
  assert.equal(validRun.report.activated, false);
  assert.equal(validRun.report.sha256sums.present, true);
  assert.equal(validRun.report.sha256sums.ok, true);
  assert.equal(validRun.report.sha256sums.checked, fileEntries.length);
  assert.equal(validRun.report.sha256sums.expectedCount, fileEntries.length);
  assert.deepEqual(validRun.report.sha256sums.uncovered, []);
  assert.deepEqual(validRun.report.sha256sums.duplicates, []);
  assert.deepEqual(validRun.report.sha256sums.unparsed, []);

  // 2) Missing one archive member in SHA256SUMS.txt -> non-zero exit & uncovered reported.
  const missingOne = runCase('missing-one', 'OptiScaler-NR-v0.10.99.zip', [
    ...baseEntries,
    { name: 'SHA256SUMS.txt', data: validRows.slice(0, -1).join('') }
  ]);
  assert.notEqual(missingOne.res.status, 0);
  assert.equal(missingOne.report.ok, false);
  assert.equal(missingOne.report.sha256sums.present, true);
  assert.equal(missingOne.report.sha256sums.ok, false);
  assert.deepEqual(missingOne.report.sha256sums.uncovered, ['docs/notes.md']);

  // 3) Duplicate line (both exact and normalized ./ / backslash duplicate) -> non-zero exit & duplicates reported.
  const dupExact = runCase('duplicate-exact', 'OptiScaler-NR-v0.10.99.zip', [
    ...baseEntries,
    { name: 'SHA256SUMS.txt', data: [...validRows, validRows[0]].join('') }
  ]);
  assert.notEqual(dupExact.res.status, 0);
  assert.equal(dupExact.report.ok, false);
  assert.equal(dupExact.report.sha256sums.duplicates.length, 1);

  const dupNorm = runCase('duplicate-norm', 'OptiScaler-NR-v0.10.99.zip', [
    ...baseEntries,
    { name: 'SHA256SUMS.txt', data: [...validRows, `${sha(fileEntries[0].data)} *./${fileEntries[0].name.replace(/\//g, '\\')}\n`].join('') }
  ]);
  assert.notEqual(dupNorm.res.status, 0);
  assert.equal(dupNorm.report.ok, false);
  assert.deepEqual(dupNorm.report.sha256sums.duplicates, [fileEntries[0].name]);

  // 4) Damaged / unparseable line -> non-zero exit & unparsed reported.
  const invalidLine = runCase('invalid-line', 'OptiScaler-NR-v0.10.99.zip', [
    ...baseEntries,
    { name: 'SHA256SUMS.txt', data: [...validRows, 'damaged\n'].join('') }
  ]);
  assert.notEqual(invalidLine.res.status, 0);
  assert.equal(invalidLine.report.ok, false);
  assert.deepEqual(invalidLine.report.sha256sums.unparsed, ['damaged']);

  // 5) Empty SHA256SUMS.txt (and whitespace-only) MUST report present:true, empty:true, ok:false, non-zero exit.
  for (const [label, content] of [['empty-zero', ''], ['empty-ws', '\uFEFF  \r\n\n']]) {
    const emptyRun = runCase(label, 'OptiScaler-NR-v0.10.99.zip', [
      ...baseEntries,
      { name: 'SHA256SUMS.txt', data: content }
    ]);
    assert.notEqual(emptyRun.res.status, 0, label);
    assert.equal(emptyRun.report.ok, false, label);
    assert.equal(emptyRun.report.sha256sums.present, true, label);
    assert.equal(emptyRun.report.sha256sums.empty, true, label);
    assert.equal(emptyRun.report.sha256sums.ok, false, label);
    assert.equal(emptyRun.report.sha256sums.uncovered.length, fileEntries.length, label);
  }

  // 6) Oversized SHA256SUMS.txt (> 4 MiB) MUST report present:true, oversized:true, ok:false, non-zero exit.
  const oversizedBuf = Buffer.alloc(4 * 1024 * 1024 + 64, 'a');
  const oversizedRun = runCase('oversized-sums', 'OptiScaler-NR-v0.10.99.zip', [
    ...baseEntries,
    { name: 'SHA256SUMS.txt', data: oversizedBuf }
  ]);
  assert.notEqual(oversizedRun.res.status, 0);
  assert.equal(oversizedRun.report.ok, false);
  assert.equal(oversizedRun.report.sha256sums.present, true);
  assert.equal(oversizedRun.report.sha256sums.oversized, true);
  assert.equal(oversizedRun.report.sha256sums.ok, false);

  // 7) Digest mismatch, self-entry, and invalid UTF-8 SHA256SUMS -> all non-zero exit.
  const mismatchRun = runCase('mismatch', 'OptiScaler-NR-v0.10.99.zip', [
    ...baseEntries,
    { name: 'SHA256SUMS.txt', data: ['0'.repeat(64) + validRows[0].slice(64), ...validRows.slice(1)].join('') }
  ]);
  assert.notEqual(mismatchRun.res.status, 0);
  assert.equal(mismatchRun.report.ok, false);
  assert.equal(mismatchRun.report.sha256sums.mismatches.length, 1);

  const selfEntryRun = runCase('self-entry', 'OptiScaler-NR-v0.10.99.zip', [
    ...baseEntries,
    { name: 'SHA256SUMS.txt', data: [...validRows, `${'a'.repeat(64)}  SHA256SUMS.txt\n`].join('') }
  ]);
  assert.notEqual(selfEntryRun.res.status, 0);
  assert.equal(selfEntryRun.report.ok, false);
  assert.equal(selfEntryRun.report.sha256sums.unparsed.length, 1);

  const invalidUtf8Run = runCase('invalid-utf8', 'OptiScaler-NR-v0.10.99.zip', [
    ...baseEntries,
    { name: 'SHA256SUMS.txt', data: Buffer.from([0xff, 0xfe, 0x80, 0x81]) }
  ]);
  assert.notEqual(invalidUtf8Run.res.status, 0);
  assert.equal(invalidUtf8Run.report.ok, false);
  assert.equal(invalidUtf8Run.report.sha256sums.present, true);
  assert.equal(invalidUtf8Run.report.sha256sums.invalidUtf8, true);
  assert.equal(invalidUtf8Run.report.sha256sums.ok, false);

  // 8) Historical known archive genuinely lacking SHA256SUMS.txt passes whole-archive check and clearly warns about absent table.
  const histZip = path.join(dir, 'OptiScaler-NR-v0.9.97.zip');
  fs.writeFileSync(histZip, v0997ZipBytes);
  const histRun = runCli(['--zip', histZip, '--manifest', manifestPath, '--json']);
  assert.equal(histRun.status, 0, histRun.stderr);
  const histReport = JSON.parse(histRun.stdout);
  assert.equal(histReport.ok, true);
  assert.equal(histReport.knownReleaseCheck.version, '0.9.97');
  assert.equal(histReport.knownReleaseCheck.ok, true);
  assert.equal(histReport.sha256sums.present, false);
  assert.equal(histReport.sha256sums.ok, true);
  assert.ok(histReport.reviewItems.some(line => /SHA256SUMS\.txt is absent/i.test(line)));
  assert.ok(!histReport.reviewItems.some(line => line.includes('Before activating')));
  assert.match(formatTextReport(histReport), /SHA256SUMS\.txt: not present/);
});

test('real CLI enforces known-version archive digest, avoids duplicate registration prompt, detects filename vs --version conflict, and supports renamed archives', t => {
  const dir = makeTemp(t);
  const { files, v17Entries, v17ZipBytes, manifestPath } = makeSyntheticManifest(dir);

  // 1) Exact known 0.10.17 archive passes even against --baseline 0.10.16, keeps baseline diffs, and omits duplicate activation prompt.
  const exactZip = path.join(dir, 'OptiScaler-NR-v0.10.17.zip');
  fs.writeFileSync(exactZip, v17ZipBytes);
  const exactRun = runCli(['--zip', exactZip, '--baseline', '0.10.16', '--manifest', manifestPath, '--json']);
  assert.equal(exactRun.status, 0, exactRun.stderr);
  const exactReport = JSON.parse(exactRun.stdout);
  assert.equal(exactReport.ok, true);
  assert.equal(exactReport.versionConflict, null);
  assert.equal(exactReport.knownReleaseCheck.ok, true);
  assert.deepEqual(exactReport.release.changed.map(c => c.path), ['OptiScaler.dll']);
  assert.deepEqual(exactReport.reviewItems, [], 'verified known release with valid SHA256SUMS should not prompt to re-register');
  const exactText = formatTextReport(exactReport);
  assert.doesNotMatch(exactText, /Before activating/);
  assert.match(exactText, /CHANGED \[release\/host\] OptiScaler\.dll/);

  // 2) Renamed archive with explicit --version 0.10.17 is supported (valid passes, repacked fails).
  const renamedValid = path.join(dir, 'renamed-official.zip');
  fs.writeFileSync(renamedValid, v17ZipBytes);
  const renamedOk = runCli(['--zip', renamedValid, '--version', '0.10.17', '--baseline', '0.10.16', '--manifest', manifestPath, '--json']);
  assert.equal(renamedOk.status, 0, renamedOk.stderr);
  const renamedOkReport = JSON.parse(renamedOk.stdout);
  assert.equal(renamedOkReport.ok, true);
  assert.equal(renamedOkReport.versionConflict, null);
  assert.equal(renamedOkReport.knownReleaseCheck.version, '0.10.17');
  assert.equal(renamedOkReport.knownReleaseCheck.ok, true);
  assert.deepEqual(renamedOkReport.reviewItems, []);

  // Renamed archive with an unknown future --version keeps read-only draft support.
  const renamedFuture = runCli(['--zip', renamedValid, '--version', '0.10.99', '--baseline', '0.10.16', '--manifest', manifestPath, '--json']);
  assert.equal(renamedFuture.status, 0, renamedFuture.stderr);
  const renamedFutureReport = JSON.parse(renamedFuture.stdout);
  assert.equal(renamedFutureReport.ok, true);
  assert.equal(renamedFutureReport.version, '0.10.99');
  assert.equal(renamedFutureReport.versionConflict, null);
  assert.equal(renamedFutureReport.knownReleaseCheck, null);
  assert.equal(renamedFutureReport.draftOnly, true);
  assert.equal(renamedFutureReport.activated, false);
  assert.ok(renamedFutureReport.reviewItems.some(line => line.includes('Before activating 0.10.99')));

  const renamedRepack = path.join(dir, 'renamed-repack.zip');
  fs.writeFileSync(renamedRepack, createStoredZip(v17Entries, 'repacked comment'));
  const renamedBad = runCli(['--zip', renamedRepack, '--version', '0.10.17', '--baseline', '0.10.16', '--manifest', manifestPath, '--json']);
  assert.notEqual(renamedBad.status, 0);
  const renamedBadReport = JSON.parse(renamedBad.stdout);
  assert.equal(renamedBadReport.ok, false);
  assert.equal(renamedBadReport.knownReleaseCheck.sizeMatch, false);
  assert.equal(renamedBadReport.knownReleaseCheck.sha256Match, false);

  // 3) Filename names known 0.10.17 while --version specifies a different version -> MUST report conflict, enforce 0.10.17 check, and exit non-zero.
  for (const requested of ['0.10.99', '0.10.16']) {
    const conflictExact = runCli(['--zip', exactZip, '--version', requested, '--baseline', '0.10.16', '--manifest', manifestPath, '--json']);
    assert.notEqual(conflictExact.status, 0, `filename vs --version ${requested} conflict must exit non-zero`);
    const conflictExactReport = JSON.parse(conflictExact.stdout);
    assert.equal(conflictExactReport.ok, false);
    assert.equal(conflictExactReport.versionConflict.filenameVersion, '0.10.17');
    assert.equal(conflictExactReport.versionConflict.requestedVersion, requested);
    assert.equal(conflictExactReport.knownReleaseCheck.version, '0.10.17');
    assert.equal(conflictExactReport.knownReleaseCheck.ok, true);
    assert.ok(conflictExactReport.reviewItems.some(line => /Version conflict/i.test(line)));
  }

  const repackDir = path.join(dir, 'repack');
  fs.mkdirSync(repackDir);
  const repackZip = path.join(repackDir, 'OptiScaler-NR-v0.10.17.zip');
  fs.writeFileSync(repackZip, createStoredZip(v17Entries, 'repacked comment'));
  const conflictRepack = runCli(['--zip', repackZip, '--version', '0.10.99', '--baseline', '0.10.16', '--manifest', manifestPath, '--json']);
  assert.notEqual(conflictRepack.status, 0, 'repacked known zip cannot bypass whole-archive check via --version');
  const conflictRepackReport = JSON.parse(conflictRepack.stdout);
  assert.equal(conflictRepackReport.ok, false);
  assert.equal(conflictRepackReport.versionConflict.filenameVersion, '0.10.17');
  assert.equal(conflictRepackReport.knownReleaseCheck.version, '0.10.17');
  assert.equal(conflictRepackReport.knownReleaseCheck.ok, false);
  assert.equal(conflictRepackReport.knownReleaseCheck.sizeMatch, false);
  assert.equal(conflictRepackReport.knownReleaseCheck.sha256Match, false);

  // 4) Repacked known 0.10.17 archive without --version override MUST exit non-zero.
  const repackRun = runCli(['--zip', repackZip, '--baseline', '0.10.16', '--manifest', manifestPath, '--json']);
  assert.notEqual(repackRun.status, 0, 'repacked known version must exit non-zero');
  const repackReport = JSON.parse(repackRun.stdout);
  assert.equal(repackReport.ok, false);
  assert.equal(repackReport.sha256sums.mismatches.length, 0);
  assert.equal(repackReport.knownReleaseCheck.sizeMatch, false);
  assert.equal(repackReport.knownReleaseCheck.sha256Match, false);
  assert.equal(repackReport.knownReleaseCheck.ok, false);
  assert.ok(repackReport.reviewItems.some(line => line.includes('archive mismatch')));
  assert.ok(!repackReport.reviewItems.some(line => line.includes('Before activating')));

  // 5) Missing whitelisted file exits non-zero.
  const missingZip = path.join(dir, 'OptiScaler-NR-v0.10.98.zip');
  fs.writeFileSync(missingZip, createStoredZip(withSums(
    Object.entries(files).filter(([name]) => name !== 'OptiScaler/nvsmooth30.dll').map(([name, data]) => ({ name, data }))
  )));
  const missingRun = runCli(['--zip', missingZip, '--baseline', '0.10.16', '--manifest', manifestPath]);
  assert.notEqual(missingRun.status, 0, 'missing whitelisted file must exit non-zero');

  // 6) Duplicate paths in ZIP exit non-zero.
  const dupeZip = path.join(dir, 'dupe.zip');
  fs.writeFileSync(dupeZip, createStoredZip([
    { name: 'OptiScaler.dll', data: 'a' },
    { name: 'optiscaler.dll', data: 'b' }
  ]));
  const dupeRun = runCli(['--zip', dupeZip, '--manifest', manifestPath]);
  assert.notEqual(dupeRun.status, 0, 'duplicate archive path must exit non-zero');

  // 7) Invalid --version values exit non-zero.
  for (const args of [
    ['--zip', exactZip, '--version'],
    ['--zip', exactZip, '--version', ''],
    ['--zip', exactZip, '--version', 'v0.10.17'],
    ['--zip', exactZip, '--version', '0.10'],
    ['--zip', exactZip, '--version', '../0.10.17'],
    ['--zip', exactZip, '--version', '--json']
  ]) {
    const invalidRun = runCli([...args, '--manifest', manifestPath]);
    assert.notEqual(invalidRun.status, 0, `expected non-zero for ${JSON.stringify(args)}`);
  }
});

test('offline checker rejects unsafe zip traversal entries', async t => {
  const dir = makeTemp(t);
  const { manifestPath } = makeSyntheticManifest(dir);
  const traversalZip = path.join(dir, 'traversal.zip');
  fs.writeFileSync(traversalZip, createStoredZip([{ name: '../evil.dll', data: 'x' }]));
  await assert.rejects(inspectRelease({ archivePath: traversalZip, manifestPath }), /(?:Unsafe archive path|invalid relative path)/);
});

const realArchive = process.env.NEURALFRAME_OPTI_01017_ARCHIVE;
test('offline checker validates the real 0.10.17 archive against 0.10.16 baseline and 0.10.17 entry', { skip: !realArchive }, async () => {
  const against16 = await inspectRelease({ archivePath: realArchive, baselineVersion: '0.10.16' });
  assert.equal(against16.ok, true);
  assert.equal(against16.knownReleaseCheck.ok, true);
  assert.equal(against16.sha256sums.ok, true);
  assert.equal(against16.sha256sums.mismatches.length, 0);
  assert.equal(against16.sha256sums.uncovered.length, 0);
  assert.equal(against16.common.changed.length, 0);
  assert.equal(against16.common.missing.length, 0);
  assert.equal(against16.release.missing.length, 0);
  assert.deepEqual(against16.release.changed.map(c => c.path).sort(), ['OptiScaler.dll', 'OptiScaler/nvsmooth30.dll']);
  assert.deepEqual(against16.reviewItems, []);
  assert.equal(against16.iniSummary.xemfg.Source, 'Game');
  assert.equal(against16.iniSummary.xemfg.MaxInterpolatedFrames, '3');

  const against17 = await inspectRelease({ archivePath: realArchive, baselineVersion: '0.10.17' });
  assert.equal(against17.ok, true);
  assert.equal(against17.knownReleaseCheck.ok, true);
  assert.equal(against17.sha256sums.ok, true);
  assert.equal(against17.common.changed.length, 0);
  assert.equal(against17.release.changed.length, 0);
  assert.equal(against17.release.missing.length, 0);
  assert.deepEqual(against17.reviewItems, []);
});
