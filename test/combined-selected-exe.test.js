'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {writePe} = require('./fixtures/pe');
const {scanGame} = require('../src/core/scan');
const combined = require('../src/core/combined-manager');
const backend = require('../src/core/backend-manager');
const apply = require('../src/core/apply');

test('changing NR on a different executable cannot redirect the installed renderer receipt', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nf-route-owner-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const installed = writePe(path.join(root,'Game.exe'),{text:'D3D12CreateDevice'});
  const other = writePe(path.join(root,'Other','Other.exe'),{text:'D3D12CreateDevice'});
  const manifest = apply.beginManifest(root,installed,'dxgi');
  manifest.route = 'renodx';
  await apply.saveActiveManifest(root,manifest);
  t.mock.method(require('../src/core/install-guards'),'assertGameClosed',async()=>{});
  await assert.rejects(combined.applyCombinedConfiguration(root,{exePath:other,neuralMode:'off'}),/所选游戏程序/);
  assert.deepEqual(backend.readManifest(root),manifest);
});

for (const [feature, options, addon] of [
  ['MFG', {mfgMode:'off'}, 'renodx-mfgunlock.addon64'],
  ['NR', {neuralMode:'off'}, 'renodx-dlss5.addon64'],
]) test(`combined ${feature} configuration applies to the explicitly selected executable`, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-selected-graphics-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const game = path.join(root,'Game'), alternate = path.join(game,'Alternate');
  const primary = writePe(path.join(game,'Game.exe'), {bitness:64,text:'D3D12CreateDevice',size:1024*1024});
  const selected = writePe(path.join(alternate,'Alternate.exe'), {bitness:64,text:'D3D12CreateDevice',size:131072});
  const unselectedAddon = path.join(game,addon), selectedAddon = path.join(alternate,addon);
  for (const file of [unselectedAddon,selectedAddon]) writePe(file,{bitness:64,text:'addon'});
  const untouched = fs.readFileSync(unselectedAddon);
  assert.equal((await scanGame(game)).chosen.path, primary);
  if (feature === 'MFG') {
    // An older MFG-only installation, before per-file digests were recorded.
    const engine = require('../src/core/mfg-manager').MFG_UNLOCKERS.renodxAddon;
    fs.copyFileSync(path.join(require('./fixtures/payload').root,engine.relPath),selectedAddon);
    const installed = apply.beginManifest(game,selected,'dxgi');
    installed.added.push(path.relative(game,selectedAddon));
    installed.mfg = {mode:'x3',backend:'renodx-mfgunlock'};
    await apply.saveActiveManifest(game,installed);
  } else {
    fs.unlinkSync(selectedAddon);
    const installed = apply.beginManifest(game,selected,'dxgi');
    await apply.copyTracked(installed,game,unselectedAddon,selectedAddon,{kind:'addon'});
  }
  t.mock.method(require('../src/core/install-guards'),'assertGameClosed',async()=>{});
  const result = await combined.applyCombinedConfiguration(game, {...options,exePath:selected,apiOverride:'d3d12',hardwareProfile:'rtx40_laptop',userDataDir:path.join(root,'profile')});
  assert.equal(result.ok,true);
  assert.equal(fs.existsSync(selectedAddon),false,'the selected executable loses its disabled plugin');
  assert.deepEqual(fs.readFileSync(unselectedAddon),untouched,'the other executable keeps its own plugin');
  assert.equal(backend.readManifest(game).game.exe,path.relative(game,selected));
  assert.equal(result.status.exePath,selected,'the returned state describes the same executable');
});

for (const feature of ['NR','MFG']) test(`a missing selected executable cannot redirect ${feature} configuration to another game binary`, async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nf-missing-graphics-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const primary=writePe(path.join(root,'Game.exe'),{bitness:64,text:'D3D12CreateDevice',size:1024*1024});
  const selected=writePe(path.join(root,'Alternate/Alternate.exe'),{bitness:64,text:'D3D12CreateDevice',size:131072});
  const addon=path.join(root,feature==='NR'?'renodx-dlss5.addon64':'renodx-mfgunlock.addon64');
  fs.writeFileSync(addon,'unselected plugin');
  t.mock.method(require('../src/core/install-guards'),'assertGameClosed',async()=>fs.unlinkSync(selected));
  const options=feature==='NR'?{neuralMode:'off'}:{mfgMode:'off'};
  await assert.rejects(combined.applyCombinedConfiguration(root,{...options,exePath:selected,apiOverride:'d3d12',userDataDir:path.join(root,'profile')}),{code:'errSelectedExeMissing'});
  assert.equal(fs.readFileSync(addon,'utf8'),'unselected plugin');
  assert.equal(fs.existsSync(primary),true);
  assert.equal(backend.readManifest(root),null);
});
