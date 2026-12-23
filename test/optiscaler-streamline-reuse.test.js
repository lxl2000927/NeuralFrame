'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { execFileSync } = require('node:child_process');

const TIMEOUT = { timeout: 10000 };
const realCatalogPath = require.resolve('../src/core/runtime-catalog.json');
const realShyVortexPath = require.resolve('../src/core/optiscaler-shyvortex.json');
const streamlineModulePath = require.resolve('../src/core/optiscaler-streamline');
const runtimePayloadPath = require.resolve('../src/core/runtime-payload');
const verifyWorkerPath = require.resolve('../src/core/optiscaler-verify-worker');
const realNoticePath = path.resolve(__dirname, '../assets/licenses/Streamline-FG-NOTICES.txt');
const realCatalog = require(realCatalogPath);
const realShyVortex = require(realShyVortexPath);
const realNoticeBytes = fs.readFileSync(realNoticePath);

const DLL_NAMES = [
  'nvngx_dlssg.dll',
  'sl.interposer.dll',
  'sl.common.dll',
  'sl.dlss_g.dll',
  'sl.reflex.dll',
  'sl.pcl.dll',
];

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeTemp(t, prefix = 'nf-sl-reuse-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

function makeDirLink(target, linkPath) {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

function isSandboxLinkDenial(error) {
  return process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error?.code);
}

function runVerifyWorker(base, release, mode) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(verifyWorkerPath, { workerData: { base, release, mode } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => {
      if (code !== 0) reject(new Error('worker exited with code ' + code));
    });
  });
}

function buildFixtureData({ largeDll = null, largeSize = 384 * 1024 } = {}) {
  const blobs = new Map();
  for (const name of DLL_NAMES) {
    const size = name === largeDll ? largeSize : 1024 + DLL_NAMES.indexOf(name) * 137;
    const buf = Buffer.alloc(size);
    const seed = Buffer.from(`fixture:${name}:`);
    for (let i = 0; i < size; i++) buf[i] = (seed[i % seed.length] + i) & 0xff;
    blobs.set(name, buf);
  }

  const catalog = structuredClone(realCatalog);
  const fg = catalog.packs.find(p => p.id === 'sm86-native-fg');
  const sl = catalog.packs.find(p => p.id === 'sm86-native-streamline');

  for (const f of fg.files) {
    const name = path.basename(f.path);
    if (blobs.has(name)) {
      const b = blobs.get(name);
      f.size = b.length;
      f.sha256 = sha256(b);
    }
  }
  fg.size = fg.files.reduce((sum, f) => sum + f.size, 0);
  fg.contentId = sha256(JSON.stringify(fg.files));

  for (const f of sl.files) {
    const name = path.basename(f.path);
    if (blobs.has(name)) {
      const b = blobs.get(name);
      f.size = b.length;
      f.sha256 = sha256(b);
    }
  }
  sl.contentId = sha256(JSON.stringify(sl.files));

  const shyvortex = structuredClone(realShyVortex);
  for (const entry of shyvortex.common) {
    if (!entry.path.startsWith('OptiScaler/streamline/')) continue;
    const name = path.posix.basename(entry.path);
    if (blobs.has(name)) {
      const b = blobs.get(name);
      entry.size = b.length;
      entry.sha256 = sha256(b);
    }
  }

  const companion = {
    size: 123456,
    sha256: 'a'.repeat(64),
    files: [
      ...DLL_NAMES.map(name => ({
        path: 'OptiScaler/streamline/' + name,
        size: blobs.get(name).length,
        sha256: sha256(blobs.get(name)),
      })),
      {
        path: 'OptiScaler/streamline/RTXFG-Streamline-LICENSE.txt',
        size: realNoticeBytes.length,
        sha256: sha256(realNoticeBytes),
      },
    ],
  };

  return { blobs, catalog, fg, sl, shyvortex, companion };
}

function loadIsolated(t, { catalog, shyvortex }) {
  const saved = new Map([
    [realCatalogPath, require.cache[realCatalogPath]],
    [realShyVortexPath, require.cache[realShyVortexPath]],
    [streamlineModulePath, require.cache[streamlineModulePath]],
    [runtimePayloadPath, require.cache[runtimePayloadPath]],
  ]);
  const restore = () => {
    for (const [id, entry] of saved) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  };
  t.after(restore);

  require.cache[realCatalogPath] = { id: realCatalogPath, filename: realCatalogPath, loaded: true, exports: catalog };
  require.cache[realShyVortexPath] = { id: realShyVortexPath, filename: realShyVortexPath, loaded: true, exports: shyvortex };
  delete require.cache[runtimePayloadPath];
  delete require.cache[streamlineModulePath];

  return {
    streamline: require(streamlineModulePath),
    RuntimePayload: require(runtimePayloadPath).RuntimePayload,
  };
}

function populateShyVortex(cacheRoot, dirName, blobs, subset = DLL_NAMES) {
  const dir = path.join(cacheRoot, 'components', dirName);
  for (const name of subset) {
    writeFile(path.join(dir, 'OptiScaler', 'streamline', name), blobs.get(name));
  }
  return dir;
}

function listTempFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => name.endsWith('.tmp') || name.endsWith('.part'));
}

function assertAllFilesMatch(base, blobs) {
  for (const name of DLL_NAMES) {
    const file = path.join(base, 'OptiScaler', 'streamline', name);
    assert.deepEqual(fs.readFileSync(file), blobs.get(name), name + ' bytes mismatch');
  }
  const licenseFile = path.join(base, 'OptiScaler', 'streamline', 'RTXFG-Streamline-LICENSE.txt');
  assert.deepEqual(fs.readFileSync(licenseFile), realNoticeBytes, 'license must match independent RTXFG notice');
  assert.deepEqual(listTempFiles(path.join(base, 'OptiScaler', 'streamline')), []);
}

function createStoredZip(entries) {
  const { crc32 } = require('node:zlib');
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

test('module exports remain minimal and avoid circular optiscaler require', () => {
  const out = execFileSync(
    process.execPath,
    [
      '-e',
      `const m = require(${JSON.stringify(streamlineModulePath)});
       const optiPath = require.resolve(${JSON.stringify(path.resolve(__dirname, '../src/core/optiscaler.js'))});
       console.log(JSON.stringify({ keys: Object.keys(m).sort(), loadedOpti: !!require.cache[optiPath] }));`,
    ],
    { encoding: 'utf8' }
  );
  const result = JSON.parse(out.trim());
  assert.deepEqual(result, { keys: ['prepare', 'resolveFiles'], loadedOpti: false });
});

test('real resolveFiles checks license size as well as digest', () => {
  const realStreamline = require(streamlineModulePath);
  const opti = require('../src/core/optiscaler');
  const companion = opti.releaseFor('0.10.16+rtxfg').layout.streamline;
  assert.ok(realStreamline.resolveFiles(companion));
  const badSize = {
    ...companion,
    files: companion.files.map(f =>
      f.path.endsWith('RTXFG-Streamline-LICENSE.txt') ? { ...f, size: f.size + 1 } : f
    ),
  };
  assert.equal(realStreamline.resolveFiles(badSize), null);
});

test('full hit from built-in ShyVortex cache (without preview proof) uses zero network and passes cache-proof confirmation', TIMEOUT, async t => {
  for (const dirName of ['OptiScaler-0.10.16', 'OptiScaler-0.10.0+shyvortex', 'OptiScaler-0.9.97+shyvortex']) {
    const cacheRoot = makeTemp(t);
    const fixture = buildFixtureData();
    const { streamline } = loadIsolated(t, fixture);
    populateShyVortex(cacheRoot, dirName, fixture.blobs);
    const base = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16+rtxfg');
    fs.mkdirSync(base, { recursive: true });

    await streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
      fetcher: () => { throw new Error('network must not be called'); },
    });
    assertAllFilesMatch(base, fixture.blobs);

    const proof = require('../src/core/cache-proof');
    const archiveHash = 'b'.repeat(64);
    proof.save(base, archiveHash, fixture.companion.files);
    assert.equal(proof.valid(base, archiveHash, fixture.companion.files), true);
    fs.writeFileSync(path.join(base, 'OptiScaler', 'streamline', 'sl.pcl.dll'), Buffer.alloc(10, 1));
    assert.equal(proof.valid(base, archiveHash, fixture.companion.files), false);
  }
});

test('partial hit reuses ShyVortex sl.* DLLs and downloads only missing nvngx_dlssg.dll', TIMEOUT, async t => {
  const cacheRoot = makeTemp(t);
  const fixture = buildFixtureData();
  const { streamline } = loadIsolated(t, fixture);
  const slNames = DLL_NAMES.filter(n => n.startsWith('sl.'));
  populateShyVortex(cacheRoot, 'OptiScaler-0.10.16', fixture.blobs, slNames);
  const base = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16+rtxfg');
  const requested = [];
  const fgEntry = fixture.fg.files.find(f => f.path.endsWith('/nvngx_dlssg.dll'));
  const fgUrl = fixture.fg.direct[fgEntry.path];

  await streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
    priority: 'github',
    fetcher: async (url) => {
      requested.push(url);
      assert.equal(url, fgUrl, 'must only download missing nvngx_dlssg.dll, never streamline archive');
      return new Response(fixture.blobs.get('nvngx_dlssg.dll'));
    },
  });
  assert.deepEqual(requested, [fgUrl]);
  assertAllFilesMatch(base, fixture.blobs);
});

test('partial hit combines corrupt/partial ShyVortex builds and runtime cache with zero network', TIMEOUT, async t => {
  const cacheRoot = makeTemp(t);
  const fixture = buildFixtureData();
  const { streamline, RuntimePayload } = loadIsolated(t, fixture);

  // 0.10.16 has 2 valid DLLs + 2 corrupt DLLs
  populateShyVortex(cacheRoot, 'OptiScaler-0.10.16', fixture.blobs, ['sl.interposer.dll', 'sl.common.dll']);
  const corrupt = Buffer.from(fixture.blobs.get('sl.dlss_g.dll'));
  corrupt[0] ^= 0xff;
  writeFile(path.join(cacheRoot, 'components', 'OptiScaler-0.10.16', 'OptiScaler', 'streamline', 'sl.dlss_g.dll'), corrupt);
  writeFile(path.join(cacheRoot, 'components', 'OptiScaler-0.10.16', 'OptiScaler', 'streamline', 'sl.reflex.dll'), Buffer.from('short'));

  // 0.10.11 has 2 more valid DLLs
  populateShyVortex(cacheRoot, 'OptiScaler-0.10.11', fixture.blobs, ['sl.dlss_g.dll', 'sl.reflex.dll']);

  // Runtime cache has the remaining 2 DLLs
  const runtime = new RuntimePayload(cacheRoot, { manifest: fixture.catalog });
  const fgFile = fixture.fg.files.find(f => f.path.endsWith('/nvngx_dlssg.dll'));
  const pclFile = fixture.sl.files.find(f => f.path.endsWith('/sl.pcl.dll'));
  writeFile(path.join(runtime.payloadDir, fgFile.path), fixture.blobs.get('nvngx_dlssg.dll'));
  writeFile(path.join(runtime.payloadDir, pclFile.path), fixture.blobs.get('sl.pcl.dll'));

  const base = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16+rtxfg');
  await streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
    fetcher: () => { throw new Error('network must not be called'); },
  });
  assertAllFilesMatch(base, fixture.blobs);
});

test('ignores forged preview proof and corrupted ShyVortex files', TIMEOUT, async t => {
  const cacheRoot = makeTemp(t);
  const fixture = buildFixtureData();
  const { streamline } = loadIsolated(t, fixture);
  const srcDir = populateShyVortex(cacheRoot, 'OptiScaler-0.10.16', fixture.blobs);
  const bad = Buffer.from(fixture.blobs.get('sl.common.dll'));
  bad[42] ^= 0x55;
  writeFile(path.join(srcDir, 'OptiScaler', 'streamline', 'sl.common.dll'), bad);
  // Forged proof claiming all files match the manifest
  writeFile(
    path.join(srcDir, '.preview-proof.json'),
    JSON.stringify({
      version: 1,
      archiveHash: 'f'.repeat(64),
      files: fixture.companion.files.map(f => [f.path, f.sha256]),
    })
  );

  const base = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16+rtxfg');
  const existing = Buffer.from('previous usable sl.common.dll');
  const targetFile = writeFile(path.join(base, 'OptiScaler', 'streamline', 'sl.common.dll'), existing);
  const requested = [];

  await assert.rejects(
    streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
      fetcher: async (url) => {
        requested.push(url);
        throw new Error('offline');
      },
    })
  );
  assert.ok(requested.length > 0, 'corrupt cached file must not be accepted as a hit');
  assert.deepEqual(fs.readFileSync(targetFile), existing, 'existing target must remain intact');
  assert.deepEqual(listTempFiles(path.join(base, 'OptiScaler', 'streamline')), []);
});

test('rejects unknown version dirs, user-imported dirs, localized dir names, wrong paths, remapped paths, and other cacheRoots', TIMEOUT, async t => {
  const cacheRoot = makeTemp(t);
  const otherCacheRoot = makeTemp(t);
  const fixture = buildFixtureData();
  fixture.shyvortex.common.push({
    path: 'OptiScaler/streamline/nvngx_dlssg.dll',
    to: 'OptiScaler/other/nvngx_dlssg.dll',
    size: fixture.blobs.get('nvngx_dlssg.dll').length,
    sha256: sha256(fixture.blobs.get('nvngx_dlssg.dll')),
  });
  // Keep only the remapped nvngx_dlssg.dll entry for this assertion (duplicate check also rejects it)
  fixture.shyvortex.common = fixture.shyvortex.common.filter(
    e => !(e.path === 'OptiScaler/streamline/nvngx_dlssg.dll' && e.to === undefined)
  );
  const { streamline } = loadIsolated(t, fixture);

  // Unknown version, user-imported directory, and non-+shyvortex 0.9.97 directory
  populateShyVortex(cacheRoot, 'OptiScaler-99.9.9', fixture.blobs);
  populateShyVortex(cacheRoot, 'user-import', fixture.blobs);
  populateShyVortex(cacheRoot, 'OptiScaler-0.9.97', fixture.blobs);
  // Different cacheRoot
  populateShyVortex(otherCacheRoot, 'OptiScaler-0.10.16', fixture.blobs);
  // Wrong paths inside a built-in ShyVortex dir
  writeFile(path.join(cacheRoot, 'components', 'OptiScaler-0.10.16', 'sl.interposer.dll'), fixture.blobs.get('sl.interposer.dll'));
  writeFile(
    path.join(cacheRoot, 'components', 'OptiScaler-0.10.16', 'OptiScaler', 'dlssg_sm86', 'dlssg_sm86', 'runtime', 'nvngx_dlssg.dll'),
    fixture.blobs.get('nvngx_dlssg.dll')
  );
  // Remapped entry in built-in ShyVortex dir
  writeFile(
    path.join(cacheRoot, 'components', 'OptiScaler-0.10.16', 'OptiScaler', 'streamline', 'nvngx_dlssg.dll'),
    fixture.blobs.get('nvngx_dlssg.dll')
  );

  const base = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16+rtxfg');
  const requested = [];
  await assert.rejects(
    streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
      fetcher: async (url) => {
        requested.push(url);
        throw new Error('offline');
      },
    })
  );
  assert.ok(requested.length > 0, 'none of the untrusted sources may be reused');
  for (const name of DLL_NAMES) {
    assert.equal(fs.existsSync(path.join(base, 'OptiScaler', 'streamline', name)), false, name + ' must not be created');
  }
});

test('rejects symlink/junction source directories and symlinked destination base', TIMEOUT, async t => {
  const cacheRoot = makeTemp(t);
  const externalRoot = makeTemp(t);
  const fixture = buildFixtureData();
  const { streamline } = loadIsolated(t, fixture);
  const realExternal = populateShyVortex(externalRoot, 'OptiScaler-0.10.16', fixture.blobs);

  // 1) Whole ShyVortex build directory is a junction/symlink
  const linkedBuild = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16');
  try {
    makeDirLink(realExternal, linkedBuild);
  } catch (error) {
    if (isSandboxLinkDenial(error)) {
      t.skip('Windows directory junction/symlink denied in this environment');
      return;
    }
    throw error;
  }

  // 2) Nested streamline directory is a junction/symlink
  const nestedTarget = path.join(externalRoot, 'nested-streamline');
  for (const name of DLL_NAMES) writeFile(path.join(nestedTarget, name), fixture.blobs.get(name));
  const linkedNested = path.join(cacheRoot, 'components', 'OptiScaler-0.10.11', 'OptiScaler', 'streamline');
  makeDirLink(nestedTarget, linkedNested);

  const base = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16+rtxfg');
  const requested = [];
  await assert.rejects(
    streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
      fetcher: async (url) => {
        requested.push(url);
        throw new Error('offline');
      },
    })
  );
  assert.ok(requested.length > 0, 'junction/symlink sources must be skipped');

  // 3) Destination base itself is a junction/symlink pointing to an original ShyVortex build
  const realOrig = populateShyVortex(cacheRoot, 'OptiScaler-0.10.10', fixture.blobs);
  const linkedBase = path.join(cacheRoot, 'components', 'OptiScaler-0.10.10+rtxfg');
  makeDirLink(realOrig, linkedBase);
  await assert.rejects(
    streamline.prepare(cacheRoot, linkedBase, fixture.companion, undefined, {
      fetcher: () => { throw new Error('network must not be called'); },
    }),
    { code: 'errUnsafeTarget' }
  );
  assert.equal(
    fs.existsSync(path.join(realOrig, 'OptiScaler', 'streamline', 'RTXFG-Streamline-LICENSE.txt')),
    false,
    'original build must not be written through a symlinked target base'
  );
});

test('rejects file symlink inside built-in ShyVortex cache when supported', TIMEOUT, async t => {
  const cacheRoot = makeTemp(t);
  const externalRoot = makeTemp(t);
  const fixture = buildFixtureData();
  const { streamline } = loadIsolated(t, fixture);
  populateShyVortex(cacheRoot, 'OptiScaler-0.10.16', fixture.blobs, DLL_NAMES.filter(n => n !== 'sl.pcl.dll'));
  const extPcl = writeFile(path.join(externalRoot, 'sl.pcl.dll'), fixture.blobs.get('sl.pcl.dll'));
  const linkedPcl = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16', 'OptiScaler', 'streamline', 'sl.pcl.dll');
  try {
    fs.symlinkSync(extPcl, linkedPcl, 'file');
  } catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) {
      t.skip('Windows file symlinks require Developer Mode or elevated privileges');
      return;
    }
    throw error;
  }

  const base = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16+rtxfg');
  const requested = [];
  await assert.rejects(
    streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
      fetcher: async (url) => {
        requested.push(url);
        throw new Error('offline');
      },
    })
  );
  assert.ok(requested.length > 0, 'symlinked DLL must not be reused');
  assert.equal(fs.existsSync(path.join(base, 'OptiScaler', 'streamline', 'sl.pcl.dll')), false);
});

test('rejects source modified, truncated, or deleted during copy without leaving partial writes', TIMEOUT, async t => {
  for (const mode of ['modify', 'truncate', 'delete']) {
    const cacheRoot = makeTemp(t);
    const fixture = buildFixtureData({ largeDll: 'sl.common.dll', largeSize: 512 * 1024 });
    const { streamline } = loadIsolated(t, fixture);
    const srcDir = populateShyVortex(cacheRoot, 'OptiScaler-0.10.16', fixture.blobs);
    const srcCommon = path.join(srcDir, 'OptiScaler', 'streamline', 'sl.common.dll');
    const base = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16+rtxfg');
    const existing = Buffer.from('existing usable target bytes');
    const destCommon = writeFile(path.join(base, 'OptiScaler', 'streamline', 'sl.common.dll'), existing);

    const origOpen = fs.promises.open;
    let mutated = false;
    t.mock.method(fs.promises, 'open', async (filePath, ...rest) => {
      const handle = await origOpen.call(fs.promises, filePath, ...rest);
      if (path.resolve(String(filePath)) === path.resolve(srcCommon)) {
        const origRead = handle.read.bind(handle);
        handle.read = async (...args) => {
          const res = await origRead(...args);
          if (!mutated && res.bytesRead > 0) {
            mutated = true;
            if (mode === 'modify') {
              const altered = Buffer.from(fixture.blobs.get('sl.common.dll'));
              altered[0] ^= 0xff;
              fs.writeFileSync(srcCommon, altered);
            } else if (mode === 'truncate') {
              fs.truncateSync(srcCommon, 64);
            } else {
              fs.unlinkSync(srcCommon);
            }
          }
          return res;
        };
      }
      return handle;
    });

    await assert.rejects(
      streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
        fetcher: () => { throw new Error('network must not be called on mid-copy tamper'); },
      }),
      { code: 'errOptiPayload' },
      mode
    );
    assert.equal(mutated, true, mode + ' hook must have fired');
    assert.deepEqual(fs.readFileSync(destCommon), existing, mode + ': existing target must remain intact');
    assert.deepEqual(listTempFiles(path.join(base, 'OptiScaler', 'streamline')), [], mode + ': no temp files left');
  }
});

test('cancellation before and during copy preserves existing target and leaves no temp files', TIMEOUT, async t => {
  const cacheRoot = makeTemp(t);
  const fixture = buildFixtureData({ largeDll: 'sl.common.dll', largeSize: 512 * 1024 });
  const { streamline } = loadIsolated(t, fixture);
  const srcDir = populateShyVortex(cacheRoot, 'OptiScaler-0.10.16', fixture.blobs);
  const srcCommon = path.join(srcDir, 'OptiScaler', 'streamline', 'sl.common.dll');
  const base = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16+rtxfg');

  // Pre-aborted signal must not create directory
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    streamline.prepare(cacheRoot, base, fixture.companion, preAborted.signal, {
      fetcher: () => { throw new Error('network must not be called'); },
    }),
    { name: 'AbortError' }
  );
  assert.equal(fs.existsSync(path.join(base, 'OptiScaler', 'streamline')), false);

  // Mid-copy abort must preserve existing target and clean up temp files
  const existing = Buffer.from('existing target preserved on cancel');
  const destCommon = writeFile(path.join(base, 'OptiScaler', 'streamline', 'sl.common.dll'), existing);
  const controller = new AbortController();
  const origOpen = fs.promises.open;
  let aborted = false;
  t.mock.method(fs.promises, 'open', async (filePath, ...rest) => {
    const handle = await origOpen.call(fs.promises, filePath, ...rest);
    if (path.resolve(String(filePath)) === path.resolve(srcCommon)) {
      const origRead = handle.read.bind(handle);
      handle.read = async (...args) => {
        const res = await origRead(...args);
        if (!aborted && res.bytesRead > 0) {
          aborted = true;
          controller.abort();
        }
        return res;
      };
    }
    return handle;
  });

  await assert.rejects(
    streamline.prepare(cacheRoot, base, fixture.companion, controller.signal, {
      fetcher: () => { throw new Error('network must not be called'); },
    }),
    { name: 'AbortError' }
  );
  assert.equal(aborted, true);
  assert.deepEqual(fs.readFileSync(destCommon), existing);
  assert.deepEqual(listTempFiles(path.join(base, 'OptiScaler', 'streamline')), []);
});

test('preserves independent license and ensures copied files do not share writable inodes with source or other versions', TIMEOUT, async t => {
  const cacheRoot = makeTemp(t);
  const fixture = buildFixtureData();
  const { streamline } = loadIsolated(t, fixture);
  const srcDir = populateShyVortex(cacheRoot, 'OptiScaler-0.10.16', fixture.blobs);
  // Put ShyVortex license files that must NOT be copied to the localized build
  writeFile(path.join(srcDir, 'OptiScaler', 'streamline', 'Streamline-LICENSE.txt'), 'shyvortex-license');
  writeFile(path.join(srcDir, 'OptiScaler', 'streamline', 'Streamline-3rd-party-licenses.md'), 'shyvortex-3rd-party');
  writeFile(path.join(srcDir, 'OptiScaler', 'streamline', 'RTXFG-Streamline-LICENSE.txt'), 'wrong-license');

  const base = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16+rtxfg');
  const otherVersionFile = writeFile(
    path.join(cacheRoot, 'components', 'other-version', 'sl.pcl.dll'),
    fixture.blobs.get('sl.pcl.dll')
  );
  const destPcl = path.join(base, 'OptiScaler', 'streamline', 'sl.pcl.dll');
  fs.mkdirSync(path.dirname(destPcl), { recursive: true });
  let linkedCreated = false;
  try {
    fs.linkSync(otherVersionFile, destPcl);
    linkedCreated = true;
    assert.equal(fs.lstatSync(destPcl).nlink, 2);
  } catch (error) {
    if (!isSandboxLinkDenial(error)) throw error;
  }

  await streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
    fetcher: () => { throw new Error('network must not be called'); },
  });
  assertAllFilesMatch(base, fixture.blobs);
  assert.equal(fs.existsSync(path.join(base, 'OptiScaler', 'streamline', 'Streamline-LICENSE.txt')), false);
  assert.equal(fs.existsSync(path.join(base, 'OptiScaler', 'streamline', 'Streamline-3rd-party-licenses.md')), false);

  for (const name of DLL_NAMES) {
    const srcStat = fs.lstatSync(path.join(srcDir, 'OptiScaler', 'streamline', name), { bigint: true });
    const destStat = fs.lstatSync(path.join(base, 'OptiScaler', 'streamline', name), { bigint: true });
    assert.equal(destStat.nlink, 1n, name + ' must not be hard-linked');
    assert.ok(srcStat.ino !== destStat.ino || srcStat.dev !== destStat.dev, name + ' must have independent inode');
  }

  // Modifying destination copy must affect neither ShyVortex source nor other version
  const mutated = Buffer.from('mutated copy');
  fs.writeFileSync(destPcl, mutated);
  if (linkedCreated) assert.deepEqual(fs.readFileSync(otherVersionFile), fixture.blobs.get('sl.pcl.dll'));
  assert.deepEqual(
    fs.readFileSync(path.join(srcDir, 'OptiScaler', 'streamline', 'sl.pcl.dll')),
    fixture.blobs.get('sl.pcl.dll')
  );

  // Modifying ShyVortex source must not affect localized build's copy
  const srcReflex = path.join(srcDir, 'OptiScaler', 'streamline', 'sl.reflex.dll');
  fs.writeFileSync(srcReflex, Buffer.from('mutated source'));
  assert.deepEqual(
    fs.readFileSync(path.join(base, 'OptiScaler', 'streamline', 'sl.reflex.dll')),
    fixture.blobs.get('sl.reflex.dll')
  );
});

test('aborts cleanly when write returns 0 bytes instead of looping forever', TIMEOUT, async t => {
  const cacheRoot = makeTemp(t);
  const fixture = buildFixtureData();
  const { streamline } = loadIsolated(t, fixture);
  populateShyVortex(cacheRoot, 'OptiScaler-0.10.16', fixture.blobs);
  const base = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16+rtxfg');
  const existing = Buffer.from('existing file kept on zero write');
  const destDll = writeFile(path.join(base, 'OptiScaler', 'streamline', 'nvngx_dlssg.dll'), existing);

  const origOpen = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (filePath, flags, ...rest) => {
    const handle = await origOpen.call(fs.promises, filePath, flags, ...rest);
    if (flags === 'wx') {
      handle.write = async () => ({ bytesWritten: 0, buffer: Buffer.alloc(0) });
    }
    return handle;
  });

  await assert.rejects(
    streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
      fetcher: () => { throw new Error('network must not be called'); },
    }),
    { code: 'errOptiPayload' }
  );
  assert.deepEqual(fs.readFileSync(destDll), existing);
  assert.deepEqual(listTempFiles(path.join(base, 'OptiScaler', 'streamline')), []);
});

test('real verify worker and preview ensureOptiScaler reject hard-linked localized private DLL and license, and prepare restores independent copies', TIMEOUT, async t => {
  const cacheRoot = makeTemp(t);
  const fixture = buildFixtureData();
  const { streamline } = loadIsolated(t, fixture);
  const srcDir = populateShyVortex(cacheRoot, 'OptiScaler-0.10.16', fixture.blobs);
  const extLicense = writeFile(path.join(cacheRoot, 'components', 'ext-license', 'RTXFG-Streamline-LICENSE.txt'), realNoticeBytes);

  const version = '0.10.16+rtxfg';
  const base = path.join(cacheRoot, 'components', 'OptiScaler-' + version);
  const archiveBytes = createStoredZip([
    { name: 'OptiScaler.ini', data: Buffer.from('[DlssNr]\nEnabled=false\n') },
  ]);
  writeFile(base + '.zip', archiveBytes);

  await streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
    fetcher: () => { throw new Error('network must not be called'); },
  });

  const release = {
    version,
    sha256: sha256(archiveBytes),
    size: archiveBytes.length,
    layout: {
      files: fixture.companion.files,
      streamline: { embedded: false, files: fixture.companion.files },
    },
  };
  const embeddedRelease = {
    version: '0.10.16',
    sha256: release.sha256,
    size: release.size,
    layout: {
      files: fixture.companion.files,
      streamline: { embedded: true, files: fixture.companion.files },
    },
  };

  assert.deepEqual(await runVerifyWorker(base, release, 'prepare'), { valid: true });
  assert.deepEqual(await runVerifyWorker(base, release, 'cache'), { valid: true });
  assert.deepEqual(await runVerifyWorker(base, release, 'payload'), { valid: true });

  // Probe hard-link capability inside this environment
  const testLinkProbe = path.join(cacheRoot, '.link-probe');
  try {
    fs.linkSync(extLicense, testLinkProbe);
    fs.unlinkSync(testLinkProbe);
  } catch (error) {
    if (isSandboxLinkDenial(error)) {
      t.skip('Windows hard links denied in this environment');
      return;
    }
    throw error;
  }

  const opti = require('../src/core/optiscaler');
  const previewFs = require('../src/core/preview-fs');

  for (const [label, targetRel, linkSource] of [
    ['private DLL', 'OptiScaler/streamline/sl.pcl.dll', path.join(srcDir, 'OptiScaler', 'streamline', 'sl.pcl.dll')],
    ['license', 'OptiScaler/streamline/RTXFG-Streamline-LICENSE.txt', extLicense],
  ]) {
    const destFile = path.join(base, ...targetRel.split('/'));
    const origBytes = fs.readFileSync(linkSource);
    fs.unlinkSync(destFile);
    fs.linkSync(linkSource, destFile);
    assert.equal(fs.lstatSync(destFile).nlink, 2, label + ' must be hard-linked before check');

    // Real worker rejects cache/prepare/payload for localized build
    assert.deepEqual(await runVerifyWorker(base, release, 'cache'), { valid: false }, label + ': cache mode must reject hard link');
    const prepErr = await runVerifyWorker(base, release, 'prepare');
    assert.ok(prepErr.error, label + ': prepare mode must reject hard link');
    const payloadErr = await runVerifyWorker(base, release, 'payload');
    assert.ok(payloadErr.error, label + ': payload mode must reject hard link');

    // Real preview ensureOptiScaler must refuse to directly reuse shared cache
    await assert.rejects(
      previewFs.simulate(() => opti.ensureOptiScaler(cacheRoot, version, undefined, { checkedRelease: release })),
      error => error.code === 'errPreviewUnsupported' && error.dependencies?.includes('optiscaler:' + version),
      label + ': preview must refuse hard-linked cache'
    );

    // Embedded build behavior stays untouched
    assert.deepEqual(await runVerifyWorker(base, embeddedRelease, 'cache'), { valid: true });

    // Normal prepare restores independent copy without touching source copy
    await streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
      fetcher: () => { throw new Error('network must not be called'); },
    });
    assert.equal(fs.lstatSync(destFile).nlink, 1, label + ' must be independent after prepare');
    assert.deepEqual(await runVerifyWorker(base, release, 'prepare'), { valid: true });
    assert.deepEqual(await runVerifyWorker(base, release, 'cache'), { valid: true });
    assert.deepEqual(await runVerifyWorker(base, release, 'payload'), { valid: true });

    fs.writeFileSync(destFile, Buffer.from('post-repair mutation'));
    assert.deepEqual(fs.readFileSync(linkSource), origBytes, label + ': source copy must remain unaffected');

    // Restore valid copy for next iteration
    await streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
      fetcher: () => { throw new Error('network must not be called'); },
    });
  }
});

test('keeps existing valid legacy private-streamline.zip path working offline', TIMEOUT, async t => {
  const cacheRoot = makeTemp(t);
  const fixture = buildFixtureData();
  const zipBytes = createStoredZip([
    ...DLL_NAMES.map(name => ({ name, data: fixture.blobs.get(name) })),
    { name: 'RTXFG-Streamline-LICENSE.txt', data: realNoticeBytes },
  ]);
  fixture.companion.size = zipBytes.length;
  fixture.companion.sha256 = sha256(zipBytes);
  const { streamline } = loadIsolated(t, fixture);
  const base = path.join(cacheRoot, 'components', 'OptiScaler-0.10.16+rtxfg');
  writeFile(path.join(base, 'private-streamline.zip'), zipBytes);

  await streamline.prepare(cacheRoot, base, fixture.companion, undefined, {
    fetcher: () => { throw new Error('network must not be called'); },
  });
  assertAllFilesMatch(base, fixture.blobs);
});
