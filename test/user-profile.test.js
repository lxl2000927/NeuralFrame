'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {legacyName, migrateProfile, claimApplicationProfile, existingUserDataPath, migratedLegacyDir, vulkanDirectory} = require('../src/core/user-profile');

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

test('a failed migration leaves the source and destination intact and a new launch retries the snapshot', t => {
  const {base, old, target, write, read} = fixture(t);
  const index = path.join(old, 'neural-models', 'index.json');
  write(path.join(old, 'library.json'), '{"theme":"blue"}'); write(index, 'truncated');
  assert.throws(() => migrateProfile(base), SyntaxError);
  assert.equal(fs.existsSync(target), false); assert.equal(read(index),'truncated');
  const stage = path.join(base,'.NeuralFrame-profile-staging');
  assert.equal(fs.existsSync(stage),false);
  write(path.join(stage,'.neuralframe-profile-migration-v1'),JSON.stringify({from:legacyName,pinnedVulkan:false}));
  write(path.join(stage,'incomplete'), 'partial copy from an interrupted process');
  write(index, '[]'); write(path.join(old, 'library.json'), '{"theme":"green"}');
  migrateProfile(base);
  assert.equal(JSON.parse(read(path.join(target,'library.json'))).theme,'green');
  assert.equal(fs.existsSync(stage),false); assert.equal(fs.existsSync(path.join(target,'incomplete')),false);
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
