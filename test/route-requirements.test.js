'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { evaluateRequirements } = require('../src/core/route-requirements');

function makeTempDir(t, prefix) {
  const base = process.env.NEURALFRAME_TEST_ROOT || os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writePeStub(filePath, machine) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const is64 = machine === 0x8664;
  const optSize = is64 ? 240 : 224;
  const buf = Buffer.alloc(0x40 + 24 + optSize, 0);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(0x40, 0x3c);
  buf.write('PE\0\0', 0x40, 'ascii');
  buf.writeUInt16LE(machine, 0x40 + 4);
  buf.writeUInt16LE(optSize, 0x40 + 20);
  buf.writeUInt16LE(0x2000, 0x40 + 22); // IMAGE_FILE_DLL
  buf.writeUInt16LE(is64 ? 0x20b : 0x10b, 0x40 + 24);
  fs.writeFileSync(filePath, buf);
}

test('DLSS-G Windows build boundary: 19040 blocks, 19041 passes, null never blocks', () => {
  const baseEnv = {
    hags: { preference: 'enabled', effective: 'enabled', source: 'dxgi' },
    adapters: [],
    hybridGraphics: false,
    vcRuntime: { x64: 'available', x86: 'available' },
  };
  const blocked = evaluateRequirements({ kind: 'apply', route: 'native', requiresDlssG: true }, { ...baseEnv, build: 19040 });
  assert.ok(blocked.some((c) => c.id === 'dlssg-windows-build' && c.level === 'block'));

  const ok19041 = evaluateRequirements({ kind: 'apply', route: 'native', requiresDlssG: true }, { ...baseEnv, build: 19041 });
  assert.ok(!ok19041.some((c) => c.id === 'dlssg-windows-build'));

  const unknownBuild = evaluateRequirements({ kind: 'apply', route: 'native', requiresDlssG: true }, { ...baseEnv, build: null });
  assert.ok(!unknownBuild.some((c) => c.level === 'block'));
});

test('DLSS-G HAGS matrix separates confirmed disabled, mismatch, preference-only, and unknown', () => {
  const mk = (preference, effective) => evaluateRequirements(
    { kind: 'apply', route: 'native', requiresDlssG: true },
    { build: 22631, hags: { preference, effective, source: 'registry' }, adapters: [], hybridGraphics: false },
  );

  // Confirmed effective disabled + preference not enabled -> block with scheduling action
  const disabled = mk('disabled', 'disabled');
  assert.ok(disabled.some((c) => c.id === 'dlssg-hags-disabled' && c.level === 'block' && c.action === 'scheduling'));

  // Contradictory preference vs effective -> warn (never silently ignore or hard-block)
  const mismatch1 = mk('enabled', 'disabled');
  assert.ok(mismatch1.some((c) => c.id === 'dlssg-hags-mismatch' && c.level === 'warn'));
  assert.ok(!mismatch1.some((c) => c.level === 'block'));

  const mismatch2 = mk('disabled', 'enabled');
  assert.ok(mismatch2.some((c) => c.id === 'dlssg-hags-mismatch' && c.level === 'warn'));

  // Preference disabled only (effective unknown) -> warn (not hard block!)
  const prefOff = mk('disabled', 'unknown');
  assert.ok(prefOff.some((c) => c.id === 'dlssg-hags-preference-disabled' && c.level === 'warn'));
  assert.ok(!prefOff.some((c) => c.level === 'block'));

  // Preference enabled only (effective unknown) -> info
  const prefOn = mk('enabled', 'unknown');
  assert.ok(prefOn.some((c) => c.id === 'dlssg-hags-preference-only' && c.level === 'info'));
  assert.ok(!prefOn.some((c) => c.level === 'block'));

  // Both unknown -> info, never block
  const bothUnknown = mk('unknown', 'unknown');
  assert.ok(bothUnknown.some((c) => c.id === 'dlssg-hags-unknown' && c.level === 'info'));
  assert.ok(!bothUnknown.some((c) => c.level === 'block'));
});

test('restore, component-rollback, HUD, XeMFG, and pure SR never inherit DLSS-G blocks', () => {
  const hostileEnv = {
    build: 18363,
    hags: { preference: 'disabled', effective: 'disabled', source: 'dxgi' },
    adapters: [],
    hybridGraphics: true,
  };
  assert.deepEqual(evaluateRequirements({ kind: 'restore', requiresDlssG: true }, hostileEnv), []);
  assert.deepEqual(evaluateRequirements({ kind: 'component-rollback', requiresDlssG: true }, hostileEnv), []);
  assert.deepEqual(evaluateRequirements({ kind: 'apply', route: 'hud', requiresDlssG: true }, hostileEnv), []);

  const xemfg = evaluateRequirements({ kind: 'apply', route: 'xemfg-optiscaler', requiresDlssG: false }, hostileEnv);
  assert.ok(!xemfg.some((c) => c.level === 'block'));
  assert.ok(xemfg.some((c) => c.id === 'hybrid-graphics' && c.level === 'warn' && c.action === 'perApp'));
});

test('OptiScaler and Feeder VC++ checks cover local-first, atomic_wait, x86+host64, wrong bitness, and missing SystemRoot', (t) => {
  const root = makeTempDir(t, 'req-vc-');
  const sysRoot = path.join(root, 'Windows');
  const sys32 = path.join(sysRoot, 'System32');
  const syswow = path.join(sysRoot, 'SysWOW64');
  const exeDir = path.join(root, 'Game');
  const helperDir = path.join(exeDir, 'host64');
  fs.mkdirSync(sys32, { recursive: true });
  fs.mkdirSync(syswow, { recursive: true });
  fs.mkdirSync(helperDir, { recursive: true });

  // Provide standard x64 VC++ in System32, missing msvcp140_atomic_wait.dll -> OptiScaler blocks.
  for (const name of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
    writePeStub(path.join(sys32, name), 0x8664);
  }
  const optiMissing = evaluateRequirements(
    { kind: 'apply', route: 'optiscaler', exeDir, bitness: 64, requiresOptiScaler: true },
    null,
    { systemRoot: sysRoot },
  );
  const missingCheck = optiMissing.find((c) => c.id === 'vc-optiscaler-x64-missing');
  assert.ok(missingCheck);
  assert.equal(missingCheck.level, 'block');
  assert.equal(missingCheck.action, 'vcRuntime');
  assert.deepEqual(missingCheck.files, ['msvcp140_atomic_wait.dll']);

  // Supply msvcp140_atomic_wait.dll locally in exeDir -> OptiScaler passes!
  writePeStub(path.join(exeDir, 'msvcp140_atomic_wait.dll'), 0x8664);
  const optiLocalOk = evaluateRequirements(
    { kind: 'apply', route: 'optiscaler', exeDir, bitness: 64, requiresOptiScaler: true },
    null,
    { systemRoot: sysRoot },
  );
  assert.deepEqual(optiLocalOk, []);

  // 32-bit Feeder checks x86 in exeDir AND x64 in helperDir (host64).
  // Put wrong-bitness (64-bit) vcruntime140.dll in exeDir and remove x64 from System32 to test host64 local-first.
  writePeStub(path.join(exeDir, 'vcruntime140.dll'), 0x8664);
  writePeStub(path.join(syswow, 'msvcp140.dll'), 0x014c);
  const feeder32 = evaluateRequirements(
    { kind: 'apply', route: 'feeder', exeDir, helperDir, bitness: 32, requiresFeeder: true },
    null,
    { systemRoot: sysRoot },
  );
  assert.ok(feeder32.some((c) => c.id === 'vc-feeder-x86-wrong-bitness' && c.level === 'block'));
  assert.ok(!feeder32.some((c) => c.id.startsWith('vc-feeder-host64')));

  // Missing SystemRoot degrades to warn (never hard-blocks).
  const emptyDir = path.join(root, 'NoSysRootGame');
  fs.mkdirSync(emptyDir, { recursive: true });
  const unknownVc = evaluateRequirements(
    { kind: 'apply', route: 'optiscaler', exeDir: emptyDir, bitness: 64, requiresOptiScaler: true },
    null,
    { systemRoot: '' },
  );
  assert.ok(unknownVc.some((c) => c.id === 'vc-optiscaler-x64-unreadable' && c.level === 'warn'));
  assert.ok(!unknownVc.some((c) => c.level === 'block'));
});

test('G6 driver baseline applies only to grounded RTX 50 OptiScaler 616.56 rule and high-res + <=8 GiB VRAM stays advisory', () => {
  const rtx50Env = {
    build: 26100,
    hags: { preference: 'enabled', effective: 'enabled', source: 'dxgi' },
    adapters: [{ name: 'NVIDIA GeForce RTX 5080', kind: 'discrete', driver: '32.0.16.1650' }],
    hybridGraphics: false,
  };
  const oldDriver = evaluateRequirements(
    { kind: 'apply', route: 'optiscaler', requiresOptiScaler: true, driverVersion: '616.50' },
    rtx50Env,
    { inspectVCRuntime: () => ({ status: 'available', missing: [], wrongBitness: [], unreadable: [] }) },
  );
  assert.ok(oldDriver.some((c) => c.id === 'driver-optiscaler-blackwell' && c.level === 'warn'));

  const okDriver = evaluateRequirements(
    { kind: 'apply', route: 'optiscaler', requiresOptiScaler: true, driverVersion: '616.56' },
    rtx50Env,
    { inspectVCRuntime: () => ({ status: 'available', missing: [], wrongBitness: [], unreadable: [] }) },
  );
  assert.ok(!okDriver.some((c) => c.id === 'driver-optiscaler-blackwell'));

  // 4-part WDDM driver string must not falsely trigger the NVIDIA driver baseline.
  const wddmDriver = evaluateRequirements(
    { kind: 'apply', route: 'optiscaler', requiresOptiScaler: true, driverVersion: '32.0.16.1656' },
    rtx50Env,
    { inspectVCRuntime: () => ({ status: 'available', missing: [], wrongBitness: [], unreadable: [] }) },
  );
  assert.ok(!wddmDriver.some((c) => c.id === 'driver-optiscaler-blackwell'));

  // RTX 40 with older driver must NOT get an invented baseline warning.
  const rtx40Env = {
    adapters: [{ name: 'NVIDIA GeForce RTX 4070', kind: 'discrete' }],
    hybridGraphics: false,
  };
  const rtx40 = evaluateRequirements(
    { kind: 'apply', route: 'optiscaler', requiresOptiScaler: true, driverVersion: '572.16' },
    rtx40Env,
    { inspectVCRuntime: () => ({ status: 'available', missing: [], wrongBitness: [], unreadable: [] }) },
  );
  assert.ok(!rtx40.some((c) => c.id === 'driver-optiscaler-blackwell'));

  // High-resolution display + <= 8 GiB VRAM -> candidate warn advisory noting display != render resolution.
  const lowVram1440p = evaluateRequirements({ kind: 'apply', resolution: '2560x1440', vramTotalMB: 8192 }, null);
  const vramWarn = lowVram1440p.find((c) => c.id === 'vram-high-res-low-vram');
  assert.ok(vramWarn);
  assert.equal(vramWarn.level, 'warn');
  assert.match(vramWarn.reason, /显示器分辨率不代表游戏实际渲染分辨率/);

  // 4K + 6 GiB -> warn; 1080p + 8 GiB -> no warn; 4K + 12 GiB -> no warn; unknown -> no warn.
  assert.ok(evaluateRequirements({ kind: 'apply', resolution: '3840x2160', vramTotalMB: 6144 }, null).some((c) => c.id === 'vram-high-res-low-vram'));
  assert.ok(!evaluateRequirements({ kind: 'apply', resolution: '1920x1080', vramTotalMB: 8192 }, null).some((c) => c.id === 'vram-high-res-low-vram'));
  assert.ok(!evaluateRequirements({ kind: 'apply', resolution: '3840x2160', vramTotalMB: 12288 }, null).some((c) => c.id === 'vram-high-res-low-vram'));
  assert.ok(!evaluateRequirements({ kind: 'apply', resolution: null, vramTotalMB: 8192 }, null).some((c) => c.id === 'vram-high-res-low-vram'));
});
