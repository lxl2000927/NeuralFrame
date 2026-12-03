'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {writePe} = require('./fixtures/pe');
const {root:payloadDir} = require('./fixtures/payload');
const {ComponentReview} = require('../src/core/component-review');
const mfg = require('../src/core/mfg-manager');
const apply = require('../src/core/apply');
const pe = require('../src/core/pe');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'nf-mfg-files-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const dir = path.join(root,'game'), userDataDir = path.join(root,'profile');
  const file = rel => path.join(dir,rel);
  const exePath = writePe(file('Game.exe'),{text:'D3D12CreateDevice'});
  fs.copyFileSync(path.join(payloadDir,'streamline','sl.dlss_g.dll'),file('sl.dlss_g.dll'));
  const review = new ComponentReview(userDataDir);
  const configure = (mode,runtimeStack) => mfg.applyMfgConfiguration(dir,{mode,runtimeStack,exePath,payloadDir,userDataDir,gpuName:'NVIDIA GeForce RTX 5090'});
  const run = (mode, token, runtimeStack) => review.run(dir,{kind:'enhanced',config:{mfgMode:mode,runtimeStack}},
    () => configure(mode,runtimeStack),token);
  const commit = async (mode,stack) => run(mode,(await run(mode,undefined,stack)).preview.token,stack);
  return {dir,exePath,file,run,commit,configure,review,userDataDir};
}

test('MFG Off preserves both unowned plugins and their host settings in preview and on disk', async t => {
  const {file,run} = fixture(t);
  const names = ['renodx-mfgunlock.addon64',path.join('OptiScaler','plugins','MFGUnlocker.asi')];
  for (const name of names) writePe(file(name),{text:'external installation'});
  // Some external tools ship exactly the same plugin as NeuralFrame.
  fs.copyFileSync(path.join(payloadDir,mfg.MFG_UNLOCKERS.renodxAddon.relPath),file(names[0]));
  const ini = '[ADDON]\nLoadFromDllMain=renodx-mfgunlock.addon64\n';
  fs.writeFileSync(file('ReShade.ini'),ini);
  const plan = (await run('off')).preview;
  assert.ok(plan.rows.every(row => !names.includes(row.rel) || row.action === 'keep'));
  const before = names.map(name => fs.readFileSync(file(name)));
  await run('off',plan.token);
  assert.deepEqual(names.map(name => fs.readFileSync(file(name))),before);
  assert.equal(fs.readFileSync(file('ReShade.ini'),'utf8'),ini);
});

test('MFG keeps a newer native DLSS-G in both stacks and rechecks an update after preview', async t => {
  const {file,run,commit} = fixture(t);
  const rel = path.join('Engine','Plugins','DLSS','nvngx_dlssg.dll'), dll = file(rel);
  writePe(dll,{version:[300,1,0,0]});
  const stale = (await run('x3')).preview;
  writePe(dll,{version:[310,9,99,0]});
  const newer = fs.readFileSync(dll);
  await assert.rejects(run('x3',stale.token),{code:'errPreviewChanged'});
  for (const stack of ['baseline-310.9.1','oct2026-310.9.16']) {
    const plan = (await run('x3',undefined,stack)).preview;
    assert.equal(plan.rows.find(row => row.rel === rel)?.action,'keep');
    await run('x3',plan.token,stack);
    await commit('off');
    assert.deepEqual(fs.readFileSync(dll),newer);
  }
});

for (const initial of ['native','absent','previous deployment']) {
  test('MFG restores DLSS-G after switching stacks, initial state: ' + initial, async t => {
    const {dir,exePath,file,run,commit} = fixture(t);
    const rel = initial === 'absent' ? 'nvngx_dlssg.dll' : path.join('Engine','Plugins','nvngx_dlssg.dll');
    const dll = file(rel);
    if (initial !== 'absent') writePe(dll,{version:[300,1,0,0]});
    const original = fs.existsSync(dll) && fs.readFileSync(dll);
    if (initial === 'previous deployment') {
      const manifest = apply.beginManifest(dir,exePath,'dxgi');
      const src = writePe(path.join(path.dirname(dir),'provider.dll'),{version:[301,2,0,0]});
      await require('../src/core/file-journal').transaction(dir,async () => {
        await apply.copyTracked(manifest,dir,src,dll,{kind:'runtime'});
        await apply.saveActiveManifest(dir,manifest);
      });
    }
    const beforeMfg = fs.existsSync(dll) && fs.readFileSync(dll);
    await commit('x3','baseline-310.9.1');
    assert.equal(pe.getFileVersion(dll),'310.9.1.0');
    await commit('x4','oct2026-310.9.16');
    assert.equal(pe.getFileVersion(dll),'310.9.16.0');
    const revert = (await run('x4',undefined,'baseline-310.9.1')).preview;
    assert.equal(revert.rows.find(row => row.rel === rel)?.action,'replace');
    await run('x4',revert.token,'baseline-310.9.1');
    assert.equal(pe.getFileVersion(dll),'310.9.1.0');
    const plan = (await run('off')).preview;
    assert.equal(plan.rows.find(row => row.rel === rel)?.action,beforeMfg ? 'replace' : 'remove');
    await run('off',plan.token);
    assert.deepEqual(fs.existsSync(dll) && fs.readFileSync(dll),beforeMfg);
    await apply.restore(dir);
    assert.deepEqual(fs.existsSync(dll) && fs.readFileSync(dll),original);
  });
}

test('returning to the baseline stack preserves a newer pre-MFG original after a managed upgrade', async t => {
  const {file,commit} = fixture(t);
  const dll = writePe(file('nvngx_dlssg.dll'),{version:[310,9,10,0]});
  const original = fs.readFileSync(dll);
  await commit('x3','oct2026-310.9.16');
  await commit('x3','baseline-310.9.1');
  assert.equal(pe.getFileVersion(dll),'310.9.16.0');
  await commit('off');
  assert.deepEqual(fs.readFileSync(dll),original);
});

test('a saved FG package cannot downgrade a newer native provider or reapply over a restored original', async t => {
  const {dir,file,configure,review,userDataDir} = fixture(t);
  const library = new (require('../src/core/component-library').ComponentLibrary)(userDataDir);
  const deploy = require('../src/core/component-deploy');
  const dll = file('nvngx_dlssg.dll');
  const pkg = await library.importPackage({component:'dlss-fg',files:{'nvngx_dlssg.dll':path.join(payloadDir,'streamline','nvngx_dlssg.dll')}});
  const selected = {'dlss-fg':pkg.id};
  const run = (mode,token) => review.run(dir,{kind:'enhanced',config:{mfgMode:mode},componentSelection:selected},
    () => deploy.managed(library,dir,selected,() => configure(mode,'oct2026-310.9.16')),token);
  const commit = async mode => run(mode,(await run(mode)).preview.token);
  for (const version of ['310.9.99.0','300.1.0.0']) {
    writePe(dll,{version});
    const before = fs.readFileSync(dll);
    await commit('x3');
    assert.equal(pe.getFileVersion(dll),version === '310.9.99.0' ? version : '310.9.1.0');
    await commit('off');
    assert.deepEqual(fs.readFileSync(dll),before);
  }
});

test('verified component updates and rollbacks preserve the original DLSS-G for MFG Off', async t => {
  const {dir,file,userDataDir,commit} = fixture(t);
  const library = new (require('../src/core/component-library').ComponentLibrary)(userDataDir);
  const deploy = require('../src/core/component-deploy');
  const pkg = await library.importPackage({component:'dlss-fg',files:{'nvngx_dlssg.dll':path.join(payloadDir,'enhanced','streamline-2.14.16','nvngx_dlssg.dll')}});
  const dll = writePe(file('nvngx_dlssg.dll'),{version:[300,1,0,0]});
  const original = fs.readFileSync(dll);
  for (const rollback of [false,true]) {
    await commit('x3','baseline-310.9.1');
    await deploy.applySelection(library,dir,{'dlss-fg':pkg.id},{strict:true});
    assert.equal(pe.getFileVersion(dll),'310.9.16.0');
    if (rollback) {
      const manifest = require('../src/core/backend-manager').readManifest(dir);
      await deploy.rollback(library,dir,manifest.componentHistory.at(-1).id);
      assert.equal(pe.getFileVersion(dll),'310.9.1.0');
    }
    await commit('off');
    assert.deepEqual(fs.readFileSync(dll),original);
  }
});

test('MFG Off restores a replaced plugin, and a third-party edit invalidates a pending removal', async t => {
  const {file,run,commit} = fixture(t);
  const addon = file('renodx-mfgunlock.addon64');
  writePe(addon,{text:'original plugin'});
  const original = fs.readFileSync(addon);
  await commit('x3');
  await commit('off');
  assert.deepEqual(fs.readFileSync(addon),original);
  fs.unlinkSync(addon);
  await commit('x3');
  const plan = (await run('off')).preview;
  assert.ok(plan.rows.some(row => row.rel === path.basename(addon) && row.action === 'remove'));
  fs.writeFileSync(addon,'external update');
  await assert.rejects(run('off',plan.token),/其他工具更改/);
  assert.equal(fs.readFileSync(addon,'utf8'),'external update');
});

test('full restore rechecks added and replaced MFG files and protects their originals', async t => {
  for (const replaced of [false,true]) {
    const {dir,file,commit,review} = fixture(t);
    const addon = file('renodx-mfgunlock.addon64');
    if (replaced) fs.writeFileSync(addon,'original plugin');
    await commit('x3');
    const installed = fs.readFileSync(addon);
    const restore = token => review.run(dir,{kind:'restore'},async () => {
      await apply.restore(dir);
      return {ok:true};
    },token);
    const plan = await restore();
    fs.writeFileSync(addon,'external plugin');
    await assert.rejects(restore(plan.preview.token),/其他工具更改/);
    await assert.rejects(restore(),/其他工具更改/);
    assert.equal(fs.readFileSync(addon,'utf8'),'external plugin');
    fs.writeFileSync(addon,installed);
    await restore((await restore()).preview.token);
    if (replaced) assert.equal(fs.readFileSync(addon,'utf8'),'original plugin');
    else assert.equal(fs.existsSync(addon),false);
  }
});

test('old MFG-only receipts restore a known provider while ambiguous legacy route receipts preserve it', async t => {
  for (const ambiguous of [false,true]) {
    const {dir,file,commit} = fixture(t);
    const dll = writePe(file('nvngx_dlssg.dll'),{version:[300,1,0,0]});
    const original = fs.readFileSync(dll);
    await commit('x3');
    const manifest = require('../src/core/backend-manager').readManifest(dir);
    delete manifest.mfg.files;
    if (ambiguous) manifest.route = 'native';
    await apply.saveActiveManifest(dir,manifest);
    await commit('off');
    if (ambiguous) assert.equal(pe.getFileVersion(dll),'310.9.1.0');
    else assert.deepEqual(fs.readFileSync(dll),original);
  }
});

test('full restore accepts a layered MFG replacement already returned to its original bytes', async t => {
  const {dir,exePath,file,commit} = fixture(t);
  const addon = file('renodx-mfgunlock.addon64');
  fs.writeFileSync(addon,'original plugin');
  const routed = file('other.plugin');
  fs.writeFileSync(routed,'renderer plugin');
  const manifest = apply.beginManifest(dir,exePath,'dxgi');
  await apply.copyTracked(manifest,dir,routed,addon,{kind:'addon'});
  await commit('x3');
  fs.writeFileSync(addon,'original plugin');
  assert.equal(await apply.restore(dir),true);
  assert.equal(fs.readFileSync(addon,'utf8'),'original plugin');
});

test('a full legacy MFG restore refuses foreign plugin or provider bytes and accepts its original backup', async t => {
  const {dir,file,commit,review} = fixture(t);
  const dll = writePe(file('nvngx_dlssg.dll'),{version:[300,1,0,0]});
  const original = fs.readFileSync(dll), addon = file('renodx-mfgunlock.addon64');
  await commit('x3');
  const manifest = require('../src/core/backend-manager').readManifest(dir);
  delete manifest.mfg.files;
  await apply.saveActiveManifest(dir,manifest);
  const restore = token => review.run(dir,{kind:'restore'},async () => ({ok:await apply.restore(dir)}),token);
  for (const target of [addon,dll]) {
    const plan = await restore();
    const managed = fs.readFileSync(target);
    fs.writeFileSync(target,'third-party replacement');
    await assert.rejects(restore(plan.preview.token),/其他工具更改/);
    await assert.rejects(restore(),/其他工具更改/);
    assert.equal(fs.readFileSync(target,'utf8'),'third-party replacement');
    fs.writeFileSync(target,managed);
  }
  fs.writeFileSync(dll,original);
  await restore((await restore()).preview.token);
  assert.deepEqual(fs.readFileSync(dll),original);
  assert.equal(fs.existsSync(addon),false);
});

test('full legacy ASI restore validates the plugin only under the recorded executable', async t => {
  const {dir,file,exePath} = fixture(t);
  const rel = path.join('OptiScaler','plugins','MFGUnlocker.asi');
  const manifest = apply.beginManifest(dir,exePath,'dxgi');
  manifest.mfg = {backend:'mfg-unlocker-asi',mode:'x3'};
  manifest.added = [rel];
  fs.mkdirSync(path.dirname(file(rel)),{recursive:true});
  fs.writeFileSync(file(rel),'changed plugin');
  await apply.saveActiveManifest(dir,manifest);
  await assert.rejects(apply.restore(dir),/其他工具更改/);
  assert.equal(fs.readFileSync(file(rel),'utf8'),'changed plugin');
  fs.copyFileSync(path.join(payloadDir,mfg.MFG_UNLOCKERS.asiPlugin.relPath),file(rel));
  await apply.restore(dir);
  assert.equal(fs.existsSync(file(rel)),false);
});

test('legacy MFG restore follows a component upgrade and its rollback without accepting an earlier binary', async t => {
  const {dir,file,userDataDir,commit} = fixture(t);
  const library = new (require('../src/core/component-library').ComponentLibrary)(userDataDir);
  const deploy = require('../src/core/component-deploy'), backends = require('../src/core/backend-manager');
  const pkg = await library.importPackage({component:'dlss-fg',files:{'nvngx_dlssg.dll':path.join(payloadDir,'enhanced','streamline-2.14.16','nvngx_dlssg.dll')}});
  const dll = writePe(file('nvngx_dlssg.dll'),{version:[300,1,0,0]}), original = fs.readFileSync(dll);
  await commit('x3','baseline-310.9.1');
  const manifest = backends.readManifest(dir);
  delete manifest.mfg.files;
  await apply.saveActiveManifest(dir,manifest);
  const lower = fs.readFileSync(dll);
  await deploy.applySelection(library,dir,{'dlss-fg':pkg.id},{strict:true});
  const updated = fs.readFileSync(dll);
  assert.doesNotThrow(() => require('../src/core/mfg-files').assertOwnedFiles(dir,backends.readManifest(dir)));
  fs.writeFileSync(dll,lower);
  await assert.rejects(apply.restore(dir),/其他工具更改/);
  fs.writeFileSync(dll,updated);
  await deploy.rollback(library,dir,backends.readManifest(dir).componentHistory.at(-1).id);
  fs.writeFileSync(dll,updated);
  await assert.rejects(apply.restore(dir),/其他工具更改/);
  fs.writeFileSync(dll,lower);
  await apply.restore(dir);
  assert.deepEqual(fs.readFileSync(dll),original);
});
