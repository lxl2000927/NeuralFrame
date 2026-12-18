import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {zip} from './fixtures/component-zip.js';
import {unpack} from '../src/core/component-archive.js';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-archive-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return {dir, archive: path.join(dir, 'source.zip'), output: path.join(dir, 'out')};
}

test('a rejected ZIP member prevents earlier entries from reaching disk', async t => {
  const {archive, output} = fixture(t);
  for (const item of [
    ['some/link', 'target', 0xa000], ['file.', 'data'], ['folder/aux.bin', 'data'],
    ['valid.bin', 'duplicate'], ['folder/data:stream', 'data'], ['dir/', 'data', 0x4000],
    ['../escape', 'data'], ['device', '', 0x2000], ['COM1 .txt', 'data'], ['conout$.bin', 'data']
  ]) {
    fs.writeFileSync(archive, zip([['Valid.bin', 'first'], item]));
    await assert.rejects(unpack(archive, output));
    assert.equal(fs.existsSync(output), false);
  }
});

test('a ZIP file cannot also be a parent directory in either entry order', async t => {
  const {archive, output} = fixture(t);
  const entries = [['folder/Name', 'file'], ['folder/name/sub/item.dll', 'payload']];
  for (const items of [entries, entries.toReversed()]) {
    fs.writeFileSync(archive, zip([['first.dll', 'valid'], ...items]));
    await assert.rejects(unpack(archive, output), /文件与目录冲突/);
    assert.equal(fs.existsSync(output), false);
  }
});

test('archive CRC and cancellation protect existing files and leave no partial output', async t => {
  const {archive, output} = fixture(t);
  const file = path.join(output, 'test.dll');
  fs.mkdirSync(output);
  fs.writeFileSync(file, 'original');
  const bytes = zip([['test.dll', 'payload']]);
  bytes[bytes.indexOf('payload')] ^= 1;
  fs.writeFileSync(archive, bytes);
  await assert.rejects(unpack(archive, output), /CRC/);
  fs.writeFileSync(archive, zip([['test.dll', 'updated']]));
  await assert.rejects(unpack(archive, output, AbortSignal.abort()), {name: 'AbortError'});
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');
  assert.deepEqual(fs.readdirSync(output), ['test.dll']);
});

test('a valid archive replaces cached files without following their previous hard links', async t => {
  const {dir, archive, output} = fixture(t);
  fs.mkdirSync(output);
  const old = path.join(dir, 'original.dll');
  fs.writeFileSync(old, 'keep');
  const file = path.join(output, 'test.dll');
  fs.linkSync(old, file);
  fs.writeFileSync(archive, zip([['test.dll', 'update'], ['sub/', '', 0x4000], ['sub/NOTICE.txt', 'notice']]));
  await unpack(archive, output);
  assert.equal(fs.readFileSync(old, 'utf8'), 'keep');
  assert.equal(fs.readFileSync(file, 'utf8'), 'update');
  assert.equal(fs.readFileSync(path.join(output, 'sub', 'NOTICE.txt'), 'utf8'), 'notice');
});
