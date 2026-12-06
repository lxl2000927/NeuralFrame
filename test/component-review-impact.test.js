'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), os = require('os');
const { writePe } = require('./fixtures/pe');
const { ComponentReview } = require('../src/core/component-review');
const preview = require('../src/core/preview-fs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'component-review-impact-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const game = path.join(root, 'game'), payload = path.join(root, 'payload');
  fs.mkdirSync(game); fs.mkdirSync(payload);
  writePe(path.join(game, 'Game.exe'), { bitness: 64, text: 'D3D12CreateDevice' });
  writePe(path.join(game, 'nvngx_dlss.dll'), { bitness: 64, version: [2, 0, 0, 0] });
  writePe(path.join(game, 'nvngx_dlssg.dll'), { bitness: 64, version: [310, 1, 0, 0] });
  writePe(path.join(payload, 'nvngx_dlss.dll'), { bitness: 64, version: [3, 0, 0, 0] });
  writePe(path.join(payload, 'nvngx_dlssnr.dll'), { bitness: 64, version: [310, 8, 0, 0] });
  const review = new ComponentReview(path.join(root, 'profile'));
  return { root, game, payload, review };
}

test('impact names the written model and runtime but keeps a reused frame generation provider separate', async t => {
  const f = fixture(t);
  const work = async () => {
    await preview.fs.promises.copyFile(path.join(f.payload, 'nvngx_dlssnr.dll'), path.join(f.game, 'nvngx_dlssnr.dll'));
    await preview.fs.promises.copyFile(path.join(f.payload, 'nvngx_dlss.dll'), path.join(f.game, 'nvngx_dlss.dll'));
    preview.filePurpose(path.join(f.game, 'nvngx_dlssg.dll'), 'reuse');
    return { ok: true };
  };
  const plan = (await f.review.run(f.game, { kind: 'install' }, work)).preview;
  assert.equal(plan.impact.schema, 'neuralframe-preview-impact');
  assert.equal(plan.impact.version, 1);
  assert.equal(plan.impact.kind, 'install');
  assert.deepEqual(plan.impact.entries.find(entry => entry.role === 'model'),
    { role: 'model', scope: 'game', action: 'write', file: 'nvngx_dlssnr.dll', path: 'nvngx_dlssnr.dll', provider: 'DLSS', version: '310.8.0.0' });
  const runtime = plan.impact.entries.find(entry => entry.role === 'runtime' && entry.file === 'nvngx_dlss.dll');
  assert.equal(runtime.action, 'write');
  assert.equal(runtime.version, '3.0.0.0');
  // The game's own DLSS-G provider is reused, not written, and it is the only
  // entry for that file: the summary must not claim a provider replacement.
  const provider = plan.impact.entries.filter(entry => entry.file === 'nvngx_dlssg.dll');
  assert.equal(provider.length, 1);
  assert.deepEqual(provider[0],
    { role: 'frame-generation', scope: 'game', action: 'reuse', file: 'nvngx_dlssg.dll', path: 'nvngx_dlssg.dll', provider: 'DLSS-G', version: '310.1.0.0' });
  assert.equal(plan.impact.counts.game.write, 2);
  assert.equal(plan.impact.counts.game.reuse, 1);
  assert.equal(plan.impact.counts.shared.write, 0);
  assert.equal(plan.impact.sharedChanges, 0);
  assert.equal(plan.impact.unclassified, 0);
});

test('restore impact reports the restored and removed components instead of new writes', async t => {
  const f = fixture(t);
  const work = async () => {
    await preview.fs.promises.copyFile(path.join(f.payload, 'nvngx_dlss.dll'), path.join(f.game, 'nvngx_dlss.dll'));
    await preview.fs.promises.unlink(path.join(f.game, 'nvngx_dlssg.dll'));
    return { ok: true };
  };
  const plan = (await f.review.run(f.game, { kind: 'restore' }, work)).preview;
  assert.equal(plan.impact.kind, 'restore');
  const restored = plan.impact.entries.find(entry => entry.file === 'nvngx_dlss.dll');
  assert.equal(restored.action, 'restore');
  assert.equal(restored.role, 'runtime');
  assert.ok(!plan.impact.entries.some(entry => entry.action === 'write'));
  const removed = plan.impact.entries.find(entry => entry.file === 'nvngx_dlssg.dll');
  assert.equal(removed.action, 'remove');
  assert.equal(removed.role, 'frame-generation');
  assert.equal(removed.version, '310.1.0.0');
  assert.equal(plan.impact.counts.game.restore, 1);
  assert.equal(plan.impact.counts.game.remove, 1);
});

test('shared Vulkan resources are reported as cross-game rather than game-local', async t => {
  const f = fixture(t);
  const sharedRoot = path.join(path.dirname(f.review.root), 'reshade-vulkan');
  const shared = path.join(sharedRoot, 'ReShade64.dll');
  const work = async () => {
    await preview.fs.promises.mkdir(sharedRoot, { recursive: true });
    await preview.fs.promises.copyFile(path.join(f.payload, 'nvngx_dlss.dll'), shared);
    return { ok: true };
  };
  const plan = (await f.review.run(f.game, { kind: 'enhanced' }, work)).preview;
  assert.deepEqual(plan.impact.entries,
    [{ role: 'runtime', scope: 'shared', action: 'write', file: 'ReShade64.dll', path: shared, provider: 'ReShade', version: '3.0.0.0' }]);
  assert.equal(plan.impact.counts.shared.write, 1);
  assert.equal(plan.impact.counts.game.write, 0);
  assert.equal(plan.impact.sharedChanges, 1);
});

test('a path outside the game that is not the shared layer is not claimed as cross-game', async t => {
  const f = fixture(t);
  const cached = path.join(path.dirname(f.review.root), 'cache', 'nvngx_dlss.dll');
  const work = async () => {
    await preview.fs.promises.mkdir(path.dirname(cached), { recursive: true });
    await preview.fs.promises.copyFile(path.join(f.payload, 'nvngx_dlss.dll'), cached);
    return { ok: true };
  };
  const plan = (await f.review.run(f.game, { kind: 'install' }, work)).preview;
  assert.deepEqual(plan.impact.entries, []);
  assert.equal(plan.impact.sharedChanges, 0);
  assert.equal(plan.impact.counts.shared.write, 0);
  assert.equal(plan.impact.unclassified, 1);
});

test('unclassified writes stay unclaimed while loaders and optical flow are named', async t => {
  const f = fixture(t);
  const work = async () => {
    await preview.fs.promises.copyFile(path.join(f.payload, 'nvngx_dlss.dll'), path.join(f.game, 'dxgi.dll'));
    await preview.fs.promises.writeFile(path.join(f.game, 'mystery.bin'), 'not a component');
    await preview.fs.promises.writeFile(path.join(f.game, 'vort_Motion.fx'), 'shader');
    return { ok: true };
  };
  const plan = (await f.review.run(f.game, { kind: 'install' }, work)).preview;
  const loader = plan.impact.entries.find(entry => entry.role === 'loader');
  assert.equal(loader.file, 'dxgi.dll');
  assert.equal(loader.action, 'write');
  const motion = plan.impact.entries.find(entry => entry.role === 'motion');
  assert.equal(motion.file, 'vort_Motion.fx');
  assert.equal(motion.provider, 'vort_Motion');
  assert.equal(motion.version, undefined);
  assert.equal(plan.impact.unclassified, 1, 'only the unrecognized file is unclassified');
  assert.ok(!plan.impact.entries.some(entry => entry.file === 'mystery.bin'));
});

test('the reviewed impact is stable and confirmation rejects a preview whose impact inputs changed', async t => {
  const f = fixture(t);
  const work = async () => {
    await preview.fs.promises.copyFile(path.join(f.payload, 'nvngx_dlssnr.dll'), path.join(f.game, 'nvngx_dlssnr.dll'));
    return { ok: true };
  };
  const first = (await f.review.run(f.game, { kind: 'install' }, work)).preview;
  const second = (await f.review.run(f.game, { kind: 'install' }, work)).preview;
  assert.deepEqual(second.impact, first.impact);
  writePe(path.join(f.payload, 'nvngx_dlssnr.dll'), { bitness: 64, version: [310, 9, 0, 0] });
  await assert.rejects(f.review.run(f.game, { kind: 'install' }, work, first.token), { code: 'errPreviewChanged' });
  const renewed = (await f.review.run(f.game, { kind: 'install' }, work)).preview;
  assert.equal(renewed.impact.entries.find(entry => entry.role === 'model').version, '310.9.0.0');
  assert.equal((await f.review.run(f.game, { kind: 'install' }, work, renewed.token)).ok, true);
});

test('Feeder files from component-definitions keep their real impact instead of being unclassified', async t => {
  const f = fixture(t);
  const { DEFINITIONS } = require('../src/core/component-definitions');
  const work = async () => {
    for (const file of DEFINITIONS.feeder.files)
      await preview.fs.promises.writeFile(path.join(f.game, file), file);
    await preview.fs.promises.writeFile(path.join(f.game, 'dlss5-feed.cfg'), '[Feeder]\n');
    return { ok: true };
  };
  const plan = (await f.review.run(f.game, { kind: 'install' }, work)).preview;
  const feeder = plan.impact.entries.filter(entry => entry.provider === 'Feeder');
  assert.deepEqual(feeder.map(entry => entry.file).sort(), [...DEFINITIONS.feeder.files].sort());
  assert.ok(feeder.every(entry => entry.role === 'input' && entry.scope === 'game' && entry.action === 'write'));
  // The Feeder configuration is a known config file, not another unknown.
  assert.equal(plan.impact.entries.find(entry => entry.file === 'dlss5-feed.cfg').role, 'config');
  assert.equal(plan.impact.unclassified, 0);
});

test('a shared-layer JSON update still reports a cross-game change without a classified DLL', async t => {
  const f = fixture(t);
  const sharedRoot = path.join(path.dirname(f.review.root), 'reshade-vulkan');
  const manifest = path.join(sharedRoot, 'ReShade64.json');
  const work = async () => {
    await preview.fs.promises.mkdir(sharedRoot, { recursive: true });
    await preview.fs.promises.writeFile(manifest, JSON.stringify({ layer: { name: 'VK_LAYER_reshade' } }));
    return { ok: true };
  };
  const plan = (await f.review.run(f.game, { kind: 'enhanced' }, work)).preview;
  // The manifest is a configuration file, not a DLL: the summary names it as
  // config, and the cross-game gate still comes from the shared write itself.
  assert.deepEqual(plan.impact.entries,
    [{ role: 'config', scope: 'shared', action: 'write', file: 'ReShade64.json', path: manifest }]);
  assert.equal(plan.impact.counts.shared.write, 1);
  assert.equal(plan.impact.unclassified, 0);
  assert.equal(plan.impact.sharedChanges, 1);
});

test('unchanged shared-layer files do not claim a cross-game change', async t => {
  const f = fixture(t);
  const sharedRoot = path.join(path.dirname(f.review.root), 'reshade-vulkan');
  const manifest = path.join(sharedRoot, 'ReShade64.json'), text = JSON.stringify({ layer: { name: 'VK_LAYER_reshade' } });
  fs.mkdirSync(sharedRoot, { recursive: true });
  fs.writeFileSync(manifest, text);
  const work = async () => {
    await preview.fs.promises.writeFile(manifest, text);
    return { ok: true };
  };
  const plan = (await f.review.run(f.game, { kind: 'enhanced' }, work)).preview;
  assert.deepEqual(plan.impact.entries, []);
  assert.equal(plan.impact.counts.shared.keep, 1);
  assert.equal(plan.impact.counts.shared.write, 0);
  assert.equal(plan.impact.sharedChanges, 0);
  assert.equal(plan.impact.unclassified, 0);
});

test('mixed preview content is grouped by plan metadata while unknown and shared files stay honest', async t => {
  const f = fixture(t);
  const sharedRoot = path.join(path.dirname(f.review.root), 'reshade-vulkan');
  const installer = path.join(sharedRoot, 'installs.json');
  const files = ['custom.fxh', 'settings.ini', 'dlss5-zh-cn.addon64', 'renodx-dlss5.addon64',
    'Verify-DLSS5Feeder.ps1', 'mystery.bin', 'utility.exe', 'unknown.dll', 'manifest.json', 'NeuralFrame-Legacy.ini'];
  const work = async () => {
    for (const file of files) await preview.fs.promises.writeFile(path.join(f.game, file), file);
    await preview.fs.promises.mkdir(sharedRoot, { recursive: true });
    await preview.fs.promises.writeFile(installer, '{"games":[]}');
    return { ok: true };
  };
  const plan = (await f.review.run(f.game, { kind: 'enhanced' }, work)).preview;
  const byFile = new Map(plan.impact.entries.map(entry => [entry.file, entry]));
  assert.equal(byFile.get('custom.fxh').role, 'shader');
  assert.equal(byFile.get('settings.ini').role, 'config');
  assert.equal(byFile.get('manifest.json').role, 'config');
  assert.equal(byFile.get('NeuralFrame-Legacy.ini').role, 'config');
  assert.equal(byFile.get('dlss5-zh-cn.addon64').role, 'plugin');
  assert.equal(byFile.get('dlss5-zh-cn.addon64').provider, 'NeuralFrame');
  assert.equal(byFile.get('renodx-dlss5.addon64').role, 'plugin');
  assert.equal(byFile.get('renodx-dlss5.addon64').provider, 'RenoDX');
  assert.deepEqual(byFile.get('installs.json'),
    { role: 'record', scope: 'shared', action: 'write', file: 'installs.json', path: installer });
  assert.equal(plan.impact.counts.shared.write, 1);
  assert.equal(plan.impact.sharedChanges, 1);
  // The verification script and the unknown binary stay unclaimed.
  assert.equal(plan.impact.unclassified, 4);
  for (const name of ['Verify-DLSS5Feeder.ps1', 'mystery.bin', 'utility.exe', 'unknown.dll']) assert.ok(!byFile.has(name));
  // Every entry carries the plan row key the dialog uses to locate its file.
  const rowKeys = new Set(plan.rows.map(row => row.rel));
  for (const entry of plan.impact.entries) assert.ok(rowKeys.has(entry.path), entry.file);
});

test('an external unclassified write keeps the summary from claiming reuse-only', async t => {
  const f = fixture(t);
  const log = path.join(path.dirname(f.review.root), 'logs', 'install.log');
  const work = async () => {
    await preview.fs.promises.mkdir(path.dirname(log), { recursive: true });
    await preview.fs.promises.writeFile(log, 'install log line');
    preview.filePurpose(path.join(f.game, 'nvngx_dlssg.dll'), 'reuse');
    return { ok: true };
  };
  const plan = (await f.review.run(f.game, { kind: 'install' }, work)).preview;
  assert.deepEqual(plan.impact.entries.map(entry => [entry.file, entry.action]), [['nvngx_dlssg.dll', 'reuse']]);
  assert.equal(plan.impact.counts.game.write + plan.impact.counts.game.restore + plan.impact.counts.game.remove, 0);
  assert.equal(plan.impact.sharedChanges, 0);
  // The unclassified external write is data the UI needs to suppress "reuse only".
  assert.equal(plan.impact.unclassified, 1);
});

test('reusing an unclassified game file does not count as an unknown modification', async t => {
  const f = fixture(t);
  const existing = path.join(f.game, 'existing.dll');
  fs.copyFileSync(path.join(f.game, 'nvngx_dlss.dll'), existing);
  const result = await f.review.run(f.game, { kind: 'install' }, async () => {
    preview.filePurpose(existing, 'reuse');
    return { ok: true };
  });
  assert.equal(result.preview.impact.unclassified, 0);
  assert.equal(result.preview.impact.counts.game.reuse, 1);
  assert.equal(result.preview.impact.entries.length, 0);
});
