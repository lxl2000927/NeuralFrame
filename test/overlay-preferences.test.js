'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const preferences = require('../src/overlay-preferences');

test('saving overlay preferences leaves unrelated temp files intact even on a failed rename', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-publish-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const neighbor = path.join(dir, 'other.json');
  fs.writeFileSync(neighbor, 'unrelated');
  fs.linkSync(neighbor, path.join(dir, 'overlay-preferences.json.tmp'));
  const saved = preferences.save(dir, {enabled:false});
  assert.equal(fs.readFileSync(neighbor, 'utf8'), 'unrelated');
  const before = fs.readdirSync(dir);
  t.mock.method(fs, 'renameSync', () => { throw Error('busy'); });
  assert.throws(() => preferences.save(dir, {enabled:true}), /busy/);
  assert.deepEqual(preferences.read(dir), saved);
  assert.deepEqual(fs.readdirSync(dir), before);
});

test('legacy F7 migrates to F8 and retains the rest of the overlay preferences', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-f7-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const file = path.join(dir,'overlay-preferences.json');
  const saved = {enabled:false,theme:'custom',custom:{name:'Test',accent:'#ccddff'},hotkey:{key:118,mods:5}};
  fs.writeFileSync(file,JSON.stringify(saved));
  const migrated = preferences.read(dir, {migrateHotkey:true});
  assert.deepEqual(migrated,{...saved,hotkey:{key:119,mods:0}});
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),migrated);
});

test('recovery preserves a preference file when reading it temporarily fails', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-io-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const saved = preferences.save(dir, {enabled:false,theme:'teal'});
  const read = t.mock.method(fs,'readFileSync',() => { throw Object.assign(Error('busy'),{code:'EBUSY'}); });
  assert.throws(() => preferences.save(dir,{}),{code:'EBUSY'});
  read.mock.restore();
  assert.deepEqual(preferences.save(dir,{}),saved);
});

test('reads Windows UTF-8 BOM preferences and preserves the saved hotkey on a theme change', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-prefs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'overlay-preferences.json');
  const prefs = { enabled: false, theme: 'blue', hotkey: { key: 79, mods: 5 }, custom: null };
  const original = '\uFEFF' + JSON.stringify(prefs, null, 2);
  fs.writeFileSync(file, original);
  assert.deepEqual(preferences.read(dir), prefs);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  preferences.save(dir, { theme: 'purple' });
  assert.deepEqual(preferences.read(dir), { ...prefs, theme: 'purple' });
  fs.writeFileSync(file, JSON.stringify({ ...prefs, theme: 'green' }));
  assert.deepEqual(preferences.read(dir), { ...prefs, theme: 'blue' });
  fs.writeFileSync(file, '{corrupt json');
  assert.throws(() => preferences.read(dir));
  assert.throws(() => preferences.save(dir, []));
  assert.throws(() => preferences.save(dir, 123));
  assert.deepEqual(preferences.save(dir, { theme: 'teal' }), { ...preferences.defaults(), theme: 'teal' });
});
