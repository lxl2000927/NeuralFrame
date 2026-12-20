'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {legacyName, migrateProfile, claimApplicationProfile, existingUserDataPath, migratedLegacyDir, vulkanDirectory, migrationWarnings} = require('../src/core/user-profile');
const {ComponentLibrary} = require('../src/core/component-library');
const {writeNr} = require('./fixtures/pe');
const {importNeuralModel} = require('../src/core/neural-models');

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neuralframe-profile-'));
  const old = path.join(base, legacyName), target = path.join(base, 'NeuralFrame');
  const override = process.env.NEURALFRAME_USER_DATA;
  delete process.env.NEURALFRAME_USER_DATA;
  t.after(() => {
    if (override === undefined) delete process.env.NEURALFRAME_USER_DATA;
    else process.env.NEURALFRAME_USER_DATA = override;
    fs.rmSync(base, {recursive:true, force:true});
  });
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, value);
  };
  const read = file => fs.readFileSync(file, 'utf8');
  return {base, old, target, write, read};
}

test('upgrade publishes settings, models and components together and relocates only paths inside the old profile', t => {
  const {base, old, target, write, read} = fixture(t);
  const outside = old + '-elsewhere', image = path.join(old, 'art', 'my cover.jpg');
  const model = path.join(old, 'neural-models', 'abc', 'nr.dll');
  const library = {theme:'dark', art:{game:{hero:image, tile:pathToFileURL(image).href + '?v=17#cover'}}, posters:{manual:outside}, notes:'dlss5-swapper-enhanced'};
  const pack = path.join('component-library-v1', 'packages', 'id', 'component.dll');
  write(path.join(old, 'library.json'), JSON.stringify(library)); write(image, 'image');
  write(model, 'model'); write(path.join(old, 'neural-models', 'index.json'), JSON.stringify([{filePath:model}]));
  write(path.join(old, pack), 'component bytes'); write(path.join(old, 'history.jsonl'), 'history');
  write(path.join(old, 'Local Storage', 'leveldb', 'CURRENT'), 'user UI preferences');
  write(path.join(old, 'Cache', 'discardable'), 'cache'); write(path.join(old, 'overlay-bridge.endpoint'), 'expired token');
  write(path.join(target, 'Crashpad', 'existing'), 'existing chromium data');
  assert.equal(existingUserDataPath(base), old);
  migrateProfile(base);
  const state = JSON.parse(read(path.join(target, 'library.json')));
  const relocatedImage = path.join(target, 'art', 'my cover.jpg');
  assert.deepEqual(state.art.game, {hero:relocatedImage, tile:pathToFileURL(relocatedImage).href + '?v=17#cover'});
  assert.equal(state.posters.manual, outside); assert.equal(state.notes, library.notes);
  assert.equal(read(JSON.parse(read(path.join(target,'neural-models','index.json')))[0].filePath), 'model');
  assert.equal(read(path.join(target, pack)), 'component bytes'); assert.equal(read(path.join(target,'history.jsonl')), 'history');
  assert.equal(read(path.join(target, 'Local Storage', 'leveldb', 'CURRENT')), 'user UI preferences');
  assert.equal(fs.existsSync(path.join(target,'Cache')), false); assert.equal(fs.existsSync(path.join(target,'overlay-bridge.endpoint')), false);
  assert.equal(read(path.join(old, 'library.json')), JSON.stringify(library));
  assert.equal(existingUserDataPath(base), target); assert.equal(migratedLegacyDir(target), old);
  write(path.join(target, pack), 'new version'); migrateProfile(base);
  assert.equal(read(path.join(target, pack)), 'new version'); assert.equal(read(path.join(old, pack)), 'component bytes');
});

test('migration removes BOM even without profile paths to relocate', t => {
  const {base, old, target, write, read} = fixture(t);
  const files = [['library.json', {theme:'dark'}], ['neural-models/index.json', [{notes:'备注'}]]];
  for (const [rel,value] of files) write(path.join(old,rel), '\uFEFF'+JSON.stringify(value));
  migrateProfile(base);
  for (const [rel,value] of files) {
    assert.deepEqual(JSON.parse(read(path.join(target,rel))),value);
    assert.equal(read(path.join(old,rel)), '\uFEFF'+JSON.stringify(value));
  }
  assert.deepEqual(migrationWarnings(target),[]);
});

test('a failed core migration leaves the source and destination intact and a new launch retries the snapshot', t => {
  const {base, old, target, write, read} = fixture(t);
  const core = path.join(old, 'library.json');
  write(core, 'truncated'); write(path.join(old, 'neural-models', 'index.json'), '[]');
  assert.throws(() => migrateProfile(base), err => err.code === 'errProfileCorrupt' && err.message.includes('library.json'));
  assert.equal(fs.existsSync(target), false); assert.equal(read(core),'truncated');
  const stage = path.join(base,'.NeuralFrame-profile-staging');
  assert.equal(fs.existsSync(stage),false);
  write(path.join(stage,'.neuralframe-profile-migration-v1'),JSON.stringify({from:legacyName,pinnedVulkan:false}));
  write(path.join(stage,'incomplete'), 'partial copy from an interrupted process');
  write(core, '{"theme":"green"}');
  migrateProfile(base);
  assert.equal(JSON.parse(read(path.join(target,'library.json'))).theme,'green');
  assert.equal(fs.existsSync(stage),false); assert.equal(fs.existsSync(path.join(target,'incomplete')),false);
});

for (const [label, broken] of [['empty', ''], ['truncated', '{"bad":'], ['non-array', '{"not":"array"}']]) {
  test(`optional ${label} neural-models/index.json does not block upgrade, creates lossless backup, warns and succeeds across two launches`, async t => {
    const {base, old, target, write, read} = fixture(t);
    const image = path.join(old, 'art', 'cover.jpg');
    const index = path.join(old, 'neural-models', 'index.json');
    write(path.join(old, 'library.json'), JSON.stringify({theme:'dark', art:{g:{cover:image}}}));
    write(image, 'img-bytes');
    write(index, broken);
    const paths = {};
    const app = {
      getPath: () => base,
      setPath: (name, value) => { paths[name] = value; },
      requestSingleInstanceLock: () => true,
      releaseSingleInstanceLock() {},
    };
    assert.equal(claimApplicationProfile(app, {}), true);
    assert.equal(claimApplicationProfile(app, {}), true, 'second launch must also succeed');
    assert.equal(paths.userData, target);
    assert.equal(read(index), broken, 'legacy source index must remain untouched');
    const migratedState = JSON.parse(read(path.join(target, 'library.json')));
    assert.equal(migratedState.art.g.cover, path.join(target, 'art', 'cover.jpg'));
    const backup = path.join(target, 'neural-models', 'index.json.corrupt-backup');
    assert.equal(fs.existsSync(backup), true, 'lossless backup of damaged optional index must exist');
    assert.equal(read(backup), broken, 'lossless backup bytes must match source exactly');
    const warnings = migrationWarnings(target);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes('neural-models/index.json.corrupt-backup'));
    const active = path.join(target, 'neural-models', 'index.json');
    assert.deepEqual(JSON.parse(read(active)), []);
    const file = writeNr(path.join(base,'source.dll'));
    const record = importNeuralModel(file,target);
    assert.deepEqual(JSON.parse(read(active)), [record]);
    assert.equal(read(backup), broken);
    assert.equal(read(index), broken);
    const lib = new ComponentLibrary(target);
    for (let pass = 0; pass < 2; pass++) {
      const result = await lib.list(null,{includeCache:false});
      assert.deepEqual(result.warnings, warnings);
      assert.equal(result.packages[0].files[0].sha256, record.sha256);
    }
    write(active, 'new damage');
    assert.throws(() => importNeuralModel(file,target), {code:'errProfileCorrupt'});
    assert.equal(read(active), 'new damage');
  });
}

test('permission error reading optional index is never swallowed and leaves source and target intact', t => {
  const {base, old, target, write} = fixture(t);
  write(path.join(old, 'library.json'), '{"theme":"dark"}');
  write(path.join(old, 'neural-models', 'index.json'), '[]');
  const origRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (String(file).endsWith(path.join('neural-models', 'index.json'))) {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    }
    return origRead.call(fs, file, ...rest);
  });
  assert.throws(() => migrateProfile(base), { code: 'EACCES' });
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.existsSync(path.join(base, '.NeuralFrame-profile-staging')), false);
});

test('chromium-only legacy folder is not migrated or marked as a migrated profile, and pre-migration target backup is preserved', t => {
  const {base, old, target, write, read} = fixture(t);
  write(path.join(old, 'Local State'), '{"os_crypt":{}}');
  write(path.join(old, 'Preferences'), '{}');
  assert.equal(existingUserDataPath(base), target);
  migrateProfile(base);
  assert.equal(fs.existsSync(target), false, 'chromium-only legacy directory must not trigger migration');
  assert.equal(migratedLegacyDir(target), null);

  // Adding real app data alongside pre-existing Chromium Crashpad in target migrates and keeps pre-migration backup intact
  write(path.join(old, 'library.json'), '{"theme":"dark"}');
  write(path.join(target, 'Crashpad', 'meta'), 'existing-chromium');
  migrateProfile(base);
  assert.equal(JSON.parse(read(path.join(target, 'library.json'))).theme, 'dark');
  const backups = fs.readdirSync(base).filter(name => name.startsWith('.NeuralFrame-pre-migration-'));
  assert.equal(backups.length, 1, 'pre-migration backup directory must be retained, not blindly deleted');
  assert.equal(read(path.join(base, backups[0], 'profile', 'Crashpad', 'meta')), 'existing-chromium');
});

test('symlinks inside legacy profile remain refused during migration', t => {
  const {base, old, target, write} = fixture(t);
  write(path.join(old, 'library.json'), '{"theme":"dark"}');
  const outside = path.join(base, 'outside.txt');
  write(outside, 'external');
  let linked = false;
  try {
    fs.symlinkSync(outside, path.join(old, 'link.txt'));
    linked = true;
  } catch {
    try { fs.symlinkSync(path.join(base), path.join(old, 'link-dir'), 'junction'); linked = true; } catch {}
  }
  if (!linked) return;
  assert.throws(() => migrateProfile(base), /Linked entry in profile/);
  assert.equal(fs.existsSync(target), false);
});

test('existing independent profiles and registered Vulkan layers retain their owners', t => {
  const {base, old, target, write, read} = fixture(t);
  write(path.join(old,'library.json'),'{}'); write(path.join(target,'library.json'),'{"theme":"blue"}');
  const receipt = path.join(old, 'reshade-vulkan', 'installs.json');
  write(receipt, '{"games":[]}'); migrateProfile(base);
  assert.equal(JSON.parse(read(path.join(target,'library.json'))).theme,'blue');
  assert.equal(migratedLegacyDir(target),null); assert.equal(vulkanDirectory(target),path.join(target,'reshade-vulkan'));
  fs.unlinkSync(path.join(target, 'library.json')); migrateProfile(base);
  assert.equal(vulkanDirectory(target),path.dirname(receipt));
  fs.unlinkSync(receipt); assert.equal(vulkanDirectory(target),path.join(target,'reshade-vulkan'));
});

test('fresh, busy legacy, handoff and explicitly isolated starts choose the correct singleton and data paths', t => {
  const {base, old, target, write} = fixture(t);
  const paths = {}, locks = []; let busy = false;
  const app = {getPath:() => base, setPath:(name,value) => { paths[name] = value; },
    requestSingleInstanceLock:data => {locks.push([paths.userData,data]); return !busy;}, releaseSingleInstanceLock() {}};
  assert.equal(claimApplicationProfile(app, {}), true); assert.equal(paths.sessionData,target);
  assert.equal(fs.existsSync(old),false);
  write(path.join(old,'library.json'),'{}'); busy = true;
  const data = {devHandoff:true};
  assert.equal(claimApplicationProfile(app, data, true),false); assert.deepEqual(locks.at(-1),[old,data]);
  assert.equal(fs.existsSync(target),false); busy = false;
  assert.equal(claimApplicationProfile(app, data, true),true);assert.equal(fs.existsSync(target),false);
  const isolated = path.join(base,'test-profile');
  process.env.NEURALFRAME_USER_DATA = isolated;
  assert.equal(claimApplicationProfile(app, {}),true); assert.equal(paths.sessionData,isolated);
  assert.equal(fs.existsSync(target),false); assert.equal(existingUserDataPath(base),isolated);
  delete process.env.NEURALFRAME_USER_DATA;
  assert.equal(claimApplicationProfile(app,{}),true); assert.equal(paths.sessionData,target);
  assert.deepEqual(locks.slice(-2).map(([profile])=>profile),[old,target]);
});
