'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const components = require('../src/core/runtime-components');

const bytes = Buffer.from('official component payload');
const sha = crypto.createHash('sha256').update(bytes).digest('hex');

function tempFile(t, name = 'component.zip') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'component-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, name);
}

test('a paused bridge archive resumes missing mirror ranges and only publishes the verified file', async t => {
  const root = path.dirname(tempFile(t)), file = path.join(root, 'components', 'fixture.zip');
  const mib = 1024 * 1024, data = Buffer.alloc(9 * mib, 17);
  const asset = {url:components.DGVOODOO.url, size:data.length, sha256:crypto.createHash('sha256').update(data).digest('hex')};
  const mirror = 'https://mirror.example/', progress = [], offsets = [];
  const pause = new AbortController();
  const fetcher = async (url, {headers}) => {
    assert.equal(url, mirror + asset.url);
    const [,start,end] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range).map(Number);
    offsets.push(start);
    if (start > 0 && !pause.signal.aborted) pause.abort();
    return new Response(data.subarray(start, end + 1), {status:206, headers:{'Content-Range':`bytes ${start}-${end}/${data.length}`}});
  };
  const options = {mirror, fetcher, purgeOnAbort:() => false, onProgress:p => progress.push(p)};
  await assert.rejects(components.downloadRuntimeFile(asset, file, root, pause.signal, options), {name:'AbortError'});
  assert.equal(fs.existsSync(file), false);
  const partial = path.join(root, 'component-library-v1', 'partial-downloads', asset.sha256);
  assert.equal(fs.statSync(path.join(partial, `0-${mib-1}.part`)).size, mib);
  offsets.length = 0;
  progress.length = 0;
  await components.downloadRuntimeFile(asset, file, root, new AbortController().signal, options);
  assert.ok(offsets.length > 1 && offsets.every(start => start >= mib));
  assert.ok(progress.some(p => p.loaded >= mib && p.loaded < data.length && p.source === 'mirror.example'));
  assert.ok(progress.some(p => p.connections > 0 && p.total === data.length));
  assert.equal(progress.at(-1).stage, 'verify');
  assert.equal(components.cached(file, asset.sha256), true);
  assert.equal(fs.existsSync(partial), false);
});

test('a verified component is written and reported as cached afterwards', async (t) => {
  const file = tempFile(t);
  await components.fetchVerified('https://example.invalid/x.zip', sha, file,
    { fetchBytes: async () => bytes });
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal(components.cached(file, sha), true);
  // The .part file must not be left behind.
  assert.equal(fs.existsSync(file + '.part'), false);
});

test('a failed transfer is reported as a network problem, not a bad file', async (t) => {
  const file = tempFile(t);
  await assert.rejects(
    components.fetchVerified('https://example.invalid/x.zip', sha, file,
      { fetchBytes: async () => { throw new Error('Download failed (503)'); } }),
    (error) => error.code === 'componentNetwork' && /503/.test(error.message));
  assert.equal(fs.existsSync(file), false, 'nothing may be written when the download fails');
});

test('cancelling a dependency transfer stops the fetch without retrying or publishing a cache file', async t => {
  const file = tempFile(t), controller = new AbortController();
  let attempts = 0;
  const pending = components.fetchVerified('https://example.invalid/runtime.zip', sha, file, {
    signal: controller.signal,
    fetchBytes: async (_url, signal) => {
      attempts++;
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once:true}));
    }
  });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(attempts, 1);
  assert.equal(fs.existsSync(file), false);
});

test('bytes that do not match the pinned checksum never reach the disk', async (t) => {
  const file = tempFile(t);
  await assert.rejects(
    components.fetchVerified('https://example.invalid/x.zip', sha, file,
      { fetchBytes: async () => Buffer.from('something else entirely') }),
    (error) => error.code === 'componentChecksum' && error.message.includes(sha));
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(file + '.part'), false);
});

// What antivirus quarantine looks like from here: the download is fine and
// matches, and then the file is not there any more.
test('a component removed right after it verified is reported as quarantine', async (t) => {
  const file = tempFile(t);
  await assert.rejects(
    components.fetchVerified('https://example.invalid/x.zip', sha, file, {
      fetchBytes: async () => bytes,
      digest: () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }
    }),
    (error) => error.code === 'componentRemoved' && error.message === path.dirname(file));
});

test('cached() treats a missing or altered component as not cached', (t) => {
  const file = tempFile(t);
  assert.equal(components.cached(file, sha), false, 'missing file');
  fs.writeFileSync(file, 'tampered');
  assert.equal(components.cached(file, sha), false, 'wrong bytes');
  fs.writeFileSync(file, bytes);
  assert.equal(components.cached(file, sha), true);
});
