'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {ComponentReview} = require('../src/core/component-review');
const {createGamePreflight} = require('../src/core/game-preflight');
const runtime = require('../src/core/runtime-components');
const {applyCombinedConfiguration} = require('../src/core/combined-manager');
const {readManifest} = require('../src/core/backend-manager');
const {root:payloadDir, seedRuntimeComponents} = require('./fixtures/payload');
const {writePe} = require('./fixtures/pe');

function fixture(t, options) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-feeder-review-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const dir = path.join(root,'game'), userDataDir = path.join(root,'profile');
  const exePath = writePe(path.join(dir,'Game.exe'),{text:'D3D10CreateDevice'});
  const config = {exePath,hardwareProfile:'rtx40_desktop',neuralMode:'latest_compatible',userDataDir,payloadDir};
  const review = new ComponentReview(userDataDir, undefined, undefined, options);
  const run = token => review.run(dir,{kind:'enhanced',config},() => applyCombinedConfiguration(dir,config),token);
  return {dir,userDataDir,run};
}

test('automatic Feeder route rechecks the local VC++ DLL at confirmation before creating any game files', async t => {
  const checks = createGamePreflight({platform:'win32', cached:()=>null}).review;
  const {dir,run} = fixture(t,{checks});
  for (const name of ['msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll'])
    writePe(path.join(dir, name), {bitness:64});
  const names = fs.readdirSync(dir);
  const {preview} = await run();
  assert.ok(!preview.checks?.some(c=>c.level==='block'));
  writePe(path.join(dir,'msvcp140.dll'),{bitness:32});
  const denied = await run(preview.token);
  assert.equal(denied.ok,false);
  assert.equal(denied.outcome,'notStarted');
  const check = denied.checks.find(c=>c.id==='vc-feeder-x64-wrong-bitness');
  assert.equal(check?.level,'block');
  assert.deepEqual(check.files,['msvcp140.dll']);
  assert.deepEqual(fs.readdirSync(dir),names);
  assert.ok(!readManifest(dir));
});

test('Feeder checks its destination before creating shaders or a manifest', async t => {
  const {dir,run} = fixture(t);
  await require('./fixtures/denied-target').assertDeniedTarget(t,dir,dir,run);
});

test('cold Feeder preview and confirmation both install the bundled optical flow without preparing or downloading Lumenite', async t => {
  const {dir,userDataDir,run} = fixture(t);
  const network = t.mock.method(globalThis,'fetch',async () => { throw Error('offline fixture'); });
  const cache = path.join(userDataDir,'components');
  const plan = (await run()).preview;
  assert.deepEqual(plan.optionalDependencies,['lumenite']);
  assert.ok(plan.rows.some(row => row.action === 'add' && path.basename(row.rel) === 'vort_Motion.fx'));
  assert.ok(!plan.rows.some(row => path.basename(row.rel) === 'lumenite_Kernel.fx'));
  assert.deepEqual(fs.readdirSync(dir),['Game.exe']);
  assert.equal(fs.existsSync(cache),false);
  assert.equal((await run(plan.token)).ok,true);
  assert.equal(readManifest(dir).feeder.provider,2);
  assert.ok(fs.existsSync(path.join(dir,'reshade-shaders','Shaders','vort_Motion.fx')));
  assert.equal(fs.existsSync(cache),false);
  assert.equal(network.mock.callCount(),0);
});

test('preparing Lumenite invalidates a cold Feeder preview and a new confirmation installs the verified kernel', async t => {
  const {dir,userDataDir,run} = fixture(t);
  const cold = (await run()).preview;
  seedRuntimeComponents(userDataDir);
  assert.ok(fs.existsSync(path.join(userDataDir,'components',`LumeniteFX-${runtime.LUMENITE.commit.slice(0,8)}.zip`)));
  await runtime.ensureLumenite(userDataDir);
  await assert.rejects(run(cold.token),{code:'errPreviewChanged'});
  assert.deepEqual(fs.readdirSync(dir),['Game.exe']);
  const ready = (await run()).preview;
  assert.deepEqual(ready.optionalDependencies,[]);
  assert.ok(ready.rows.some(row => path.basename(row.rel) === 'lumenite_Kernel.fx' && row.action === 'add'));
  assert.equal((await run(ready.token)).ok,true);
  assert.equal(readManifest(dir).feeder.provider,3);
  assert.ok(fs.existsSync(path.join(dir,'reshade-shaders','Shaders','lumenite_Kernel.fx')));
});
