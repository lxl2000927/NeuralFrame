'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const installGuards = require('../src/core/install-guards');
const runtimeComponents = require('../src/core/runtime-components');
const envPreflight = require('../src/core/environment-preflight');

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

test('classifyDisplayAdapter and displayAdapters distinguish discrete, integrated, virtual, basic, and unknown', async () => {
  assert.equal(
    installGuards.classifyDisplayAdapter({ name: 'NVIDIA GeForce RTX 4070', pnpDeviceId: 'PCI\\VEN_10DE&DEV_2786' }),
    'discrete',
  );
  assert.equal(
    installGuards.classifyDisplayAdapter({ name: 'Intel(R) UHD Graphics', pnpDeviceId: 'PCI\\VEN_8086&DEV_A780' }),
    'integrated',
  );
  assert.equal(
    installGuards.classifyDisplayAdapter({ name: 'Intel(R) Arc(TM) A770 Graphics', pnpDeviceId: 'PCI\\VEN_8086&DEV_56A0' }),
    'discrete',
  );
  assert.equal(
    installGuards.classifyDisplayAdapter({ name: 'AMD Radeon RX 7900 XTX', pnpDeviceId: 'PCI\\VEN_1002&DEV_744C' }),
    'discrete',
  );
  assert.equal(
    installGuards.classifyDisplayAdapter({ name: 'AMD Radeon(TM) Graphics', pnpDeviceId: 'PCI\\VEN_1002&DEV_15BF' }),
    'integrated',
  );
  assert.equal(
    installGuards.classifyDisplayAdapter({ name: 'Parsec Virtual Display Adapter', pnpDeviceId: 'ROOT\\DISPLAY\\0001' }),
    'virtual',
  );
  assert.equal(
    installGuards.classifyDisplayAdapter({ name: 'OrayIddDriver Device', pnpDeviceId: 'SWD\\DRIVERENUM\\ORAY' }),
    'virtual',
  );
  assert.equal(
    installGuards.classifyDisplayAdapter({ name: 'Microsoft Basic Display Adapter', pnpDeviceId: 'ROOT\\BASICDISPLAY\\0000' }),
    'basic',
  );
  assert.equal(
    installGuards.classifyDisplayAdapter({ name: 'Custom Non-PCI Display', pnpDeviceId: 'ACPI\\XYZ0001\\0' }),
    'unknown',
  );

  // Virtual display must never win primary GPU selection over real hardware GPU.
  const runner = async () => JSON.stringify([
    { Name: 'Parsec Virtual Display Adapter', PNPDeviceID: 'ROOT\\DISPLAY\\0001', AdapterCompatibility: 'Parsec' },
    { Name: 'Intel(R) UHD Graphics', PNPDeviceID: 'PCI\\VEN_8086&DEV_A780', AdapterCompatibility: 'Intel Corporation' },
    { Name: 'AMD Radeon RX 7800 XT', PNPDeviceID: 'PCI\\VEN_1002&DEV_747E', AdapterCompatibility: 'Advanced Micro Devices, Inc.' },
  ]);
  const summary = await installGuards.displayAdapters(runner, 'win32');
  assert.equal(summary.name, 'AMD Radeon RX 7800 XT');
  assert.equal(summary.nvidiaPresent, false);
});

test('same-model devices stay separate and a generic USB driver is not a virtual display', async () => {
  const gpu = {Name:'NVIDIA GeForce RTX 4070', PNPDeviceID:'PCI\\VEN_10DE&DEV_2786\\PRIVATE-A'};
  const other = {...gpu, PNPDeviceID:'PCI\\VEN_10DE&DEV_2786\\PRIVATE-B'};
  const usb = {Name:'USB Display Driver', PNPDeviceID:'USB\\VID_1234\\PRIVATE-C'};
  const basic = {Name:'Microsoft 基本显示适配器', PNPDeviceID:'PCI\\VEN_8086\\PRIVATE-D'};
  const data = envPreflight.buildEnvironmentSnapshot({
    adapters:[gpu, other, {...gpu, DriverVersion:'32.0.15.7220'}, usb, basic],
    vcRuntime:{x86:'available', x64:'available'}
  });
  assert.deepEqual(data.adapters.map(({kind}) => kind), ['discrete','discrete','unknown','basic']);
  assert.equal(data.adapters[0].driver,'32.0.15.7220');
  assert.equal(data.adapters[1].driver,undefined);
  assert.equal(data.hybridGraphics,null);
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE-|PNPDeviceID|pnpDeviceId/);
  const parsed = await envPreflight.probeEnvironment({
    platform:'win32', runner:async()=>JSON.stringify({adapters:[usb]}),
    nvidiaQuery:async()=>'No devices were found'
  });
  assert.deepEqual(parsed.adapters,[{name:usb.Name,kind:'unknown'}]);
});

test('buildEnvironmentSnapshot handles hybrid NVIDIA+iGPU, AMD-only, iGPU-only, virtual, basic, and non-PCI', () => {
  const hybrid = envPreflight.buildEnvironmentSnapshot({
    build: 22631,
    ubr: 4169,
    desktopWddm: 3200,
    hwSchMode: 2,
    adapters: [
      { Name: 'Intel(R) UHD Graphics', PNPDeviceID: 'PCI\\VEN_8086&DEV_A780', DriverVersion: '31.0.101.5333' },
      { Name: 'NVIDIA GeForce RTX 4070 Laptop GPU', PNPDeviceID: 'PCI\\VEN_10DE&DEV_2820', DriverVersion: '32.0.15.7216' },
      { Name: 'Parsec Virtual Display Adapter', PNPDeviceID: 'ROOT\\DISPLAY\\0001', DriverVersion: '1.0.0.0' },
    ],
    vcRuntime: { x64: 'available', x86: 'available' },
  }, { now: () => 1700000000000 });
  assert.equal(hybrid.build, 22631);
  assert.equal(hybrid.ubr, 4169);
  assert.equal(hybrid.wddm, '3.2');
  assert.equal(hybrid.hags.preference, 'enabled');
  assert.equal(hybrid.hags.effective, 'unknown'); // Registry alone never proves effective state.
  assert.equal(hybrid.hags.source, 'registry:HwSchMode');
  assert.equal(hybrid.hybridGraphics, true);
  assert.deepEqual(hybrid.adapters.map((a) => a.kind), ['integrated', 'discrete', 'virtual']);

  const amdOnly = envPreflight.buildEnvironmentSnapshot({
    build: 19045,
    ubr: 5000,
    hwSchMode: 1,
    adapters: [
      { Name: 'AMD Radeon RX 7900 XT', PNPDeviceID: 'PCI\\VEN_1002&DEV_744C', DriverVersion: '31.0.24033.1003' },
    ],
    vcRuntime: { x64: 'available', x86: 'missing' },
  }, { now: () => 1700000000000 });
  assert.equal(amdOnly.hybridGraphics, false);
  assert.equal(amdOnly.wddm, null, 'a driver file version cannot establish the desktop model');
  assert.equal(envPreflight.deriveWddmVersion(2700), '2.7');
  assert.equal(envPreflight.deriveWddmVersion(0), null);
  assert.equal(envPreflight.deriveWddmVersion(32001), null);
  assert.equal(amdOnly.hags.preference, 'disabled');
  assert.equal(amdOnly.hags.effective, 'unknown');

  const igpuOnly = envPreflight.buildEnvironmentSnapshot({
    build: 26100,
    adapters: [
      { Name: 'AMD Radeon(TM) Graphics', PNPDeviceID: 'PCI\\VEN_1002&DEV_15BF', DriverVersion: '31.0.22023.1014' },
    ],
    vcRuntime: { x64: 'available', x86: 'available' },
  }, { now: () => 1700000000000 });
  assert.equal(igpuOnly.hybridGraphics, false);
  assert.equal(igpuOnly.adapters[0].kind, 'integrated');

  const basicAndNonPci = envPreflight.buildEnvironmentSnapshot({
    build: 19041,
    adapters: [
      { Name: 'Microsoft Basic Display Adapter', PNPDeviceID: 'ROOT\\BASICDISPLAY\\0000', DriverVersion: '10.0.19041.1' },
      { Name: 'Custom Non-PCI Display', PNPDeviceID: 'ACPI\\XYZ0001\\0', DriverVersion: '25.0.1.0' },
    ],
    vcRuntime: { x64: 'unknown', x86: 'unknown' },
  }, { now: () => 1700000000000 });
  assert.equal(basicAndNonPci.hybridGraphics, null);
  assert.equal(basicAndNonPci.wddm, null); // WDDM must not come from basic or unknown adapters.
  assert.deepEqual(basicAndNonPci.adapters.map((a) => a.kind), ['basic', 'unknown']);
});

test('probeEnvironment coalesces concurrent calls, caches within TTL, supports forceRefresh, and survives timeout/permission errors', async () => {
  let spawns = 0;
  let clock = 10000;
  let failProbe = false;
  const probe = envPreflight.createEnvironmentProber({
    platform: 'win32',
    now: () => clock,
    cacheTtlMs: 30_000,
    vcInspector: () => ({ x64: 'available', x86: 'available' }),
    runner: async () => {
      spawns++;
      await new Promise((r) => setTimeout(r, 15));
      if (failProbe) {
        const err = new Error('Access denied / timed out');
        err.code = 'ETIMEDOUT';
        throw err;
      }
      return JSON.stringify({
        build: 22631,
        ubr: 4169,
        hwSchMode: 2,
        adapters: [
          { Name: 'NVIDIA GeForce RTX 4080', PNPDeviceID: 'PCI\\VEN_10DE&DEV_2704', DriverVersion: '32.0.15.7216' },
        ],
      });
    },
    nvidiaQuery: async () => { throw new Error('smi unavailable'); },
  });

  // Concurrent calls coalesce into 1 probe.
  const [a, b, c] = await Promise.all([
    probe(),
    probe(),
    probe(),
  ]);
  assert.equal(spawns, 1);
  assert.deepEqual(a, b);
  assert.deepEqual(b, c);
  assert.equal(a.build, 22631);

  // Subsequent calls within TTL reuse cache (0 new spawns).
  clock += 5000;
  const cached = await probe();
  assert.equal(spawns, 1);
  assert.equal(cached.checkedAt, a.checkedAt);

  // forceRefresh triggers a fresh probe.
  clock += 1000;
  const refreshed = await probe({ forceRefresh: true });
  assert.equal(spawns, 2);
  assert.equal(refreshed.checkedAt, clock);

  // Timeout / permission failure degrades cleanly without throwing.
  failProbe = true;
  clock += 40_000;
  const degraded = await probe();
  assert.equal(spawns, 3);
  assert.equal(degraded.hags.preference, 'unknown');
  assert.equal(degraded.hags.effective, 'unknown');
  assert.equal(degraded.vcRuntime.x64, 'available');
  assert.deepEqual(degraded.adapters, []);
  assert.equal(degraded.adapterStatus, 'unknown');
  assert.equal(degraded.hybridGraphics, null);
});

test('inspectVCRuntime enforces local-first, detects wrong bitness, and separates unreadable/missing SystemRoot from missing', (t) => {
  const root = makeTempDir(t, 'vc-runtime-');
  const sysRoot = path.join(root, 'Windows');
  const sys32 = path.join(sysRoot, 'System32');
  const syswow = path.join(sysRoot, 'SysWOW64');
  const gameDir = path.join(root, 'Game');
  fs.mkdirSync(sys32, { recursive: true });
  fs.mkdirSync(syswow, { recursive: true });
  fs.mkdirSync(gameDir, { recursive: true });

  // Populate only vcruntime140.dll in System32; supply others locally in gameDir.
  writePeStub(path.join(sys32, 'vcruntime140.dll'), 0x8664);
  writePeStub(path.join(gameDir, 'vcruntime140_1.dll'), 0x8664);
  writePeStub(path.join(gameDir, 'msvcp140.dll'), 0x8664);
  writePeStub(path.join(gameDir, 'msvcp140_atomic_wait.dll'), 0x8664);

  const localOk = runtimeComponents.inspectVCRuntime(64, gameDir, sysRoot, ['msvcp140_atomic_wait.dll']);
  assert.equal(localOk.status, 'available');
  assert.deepEqual(localOk.missing, []);
  assert.deepEqual(localOk.wrongBitness, []);
  assert.deepEqual(localOk.unreadable, []);

  // Place a 32-bit DLL in gameDir for a 64-bit target -> wrongBitness even if System32 has x64.
  writePeStub(path.join(gameDir, 'vcruntime140.dll'), 0x014c);
  const wrongBits = runtimeComponents.inspectVCRuntime(64, gameDir, sysRoot);
  assert.equal(wrongBits.status, 'missing');
  assert.deepEqual(wrongBits.wrongBitness, ['vcruntime140.dll']);

  // Missing SystemRoot with missing local files -> unreadable/unknown, NOT confirmed missing.
  const emptyDir = path.join(root, 'EmptyGame');
  fs.mkdirSync(emptyDir, { recursive: true });
  const noSysRoot = runtimeComponents.inspectVCRuntime(64, emptyDir, '');
  assert.equal(noSysRoot.status, 'unknown');
  assert.deepEqual(noSysRoot.missing, []);
  assert.equal(noSysRoot.unreadable.length, 3);

  // Unreadable DLL (EACCES) -> unreadable, NOT missing.
  const fakeFs = {
    existsSync: () => true,
    openSync: () => { const e = new Error('denied'); e.code = 'EACCES'; throw e; },
  };
  const denied = runtimeComponents.inspectVCRuntime(64, emptyDir, sysRoot, [], { fs: fakeFs });
  assert.equal(denied.status, 'unknown');
  assert.deepEqual(denied.missing, []);
  assert.equal(denied.unreadable.length, 3);

  // System overview check with missing x86 and present x64.
  writePeStub(path.join(sys32, 'vcruntime140_1.dll'), 0x8664);
  writePeStub(path.join(sys32, 'msvcp140.dll'), 0x8664);
  const overview = runtimeComponents.inspectSystemVCRuntime(sysRoot);
  assert.equal(overview.x64, 'available');
  assert.equal(overview.x86, 'missing');
});
