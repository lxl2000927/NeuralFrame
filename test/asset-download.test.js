'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { downloadAsset, sweepPartials, parseRetryAfter, MAX_RETRY_AFTER_MS } = require('../src/core/asset-download');

const MiB = 1024 * 1024;
const payload = crypto.randomBytes(12 * MiB + 377);
const asset = { url: 'https://example.invalid/model.zip', size: payload.length,
  sha256: crypto.createHash('sha256').update(payload).digest('hex') };

async function fixture(t) {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-download-'));
  t.after(() => fs.rm(cacheRoot, { recursive: true, force: true }));
  let attempt = 0;
  return async (fetcher, options = {}) => {
    const destination = path.join(cacheRoot, 'stage-' + ++attempt);
    await downloadAsset(asset, { cacheRoot, destination, fetcher,
      signal: new AbortController().signal, onProgress: () => {}, ...options });
    assert.deepEqual(await fs.readFile(destination), payload);
  };
}

function rangeResponse(start, end, bytes = payload.subarray(start, end + 1)) {
  return new Response(bytes, { status: 206, headers: { 'Content-Range': `bytes ${start}-${end}/${payload.length}` } });
}

function offsets(headers) {
  return /^bytes=(\d+)-(\d+)$/.exec(headers.Range).slice(1).map(Number);
}

test('a large download reuses the original 200 response when the server ignores Range', async t => {
  const download = await fixture(t);
  let calls = 0;
  await download(async () => { calls++; return new Response(payload); });
  assert.equal(calls, 1);
});

test('a truncated full response to a range request can retry with a fresh staging file', async t => {
  const download = await fixture(t);
  let calls = 0;
  await download(async () => new Response(++calls === 1 ? payload.subarray(0, 123) : payload));
  assert.equal(calls, 2);
});

test('parallel ranges resume at saved byte offsets after an interrupted transfer', async t => {
  const download = await fixture(t);
  let active = 0, peak = 0;
  await assert.rejects(download(async (_url, { headers }) => {
    const [start, end] = offsets(headers);
    active++;
    peak = Math.max(peak, active);
    await new Promise(r => setTimeout(r, 10));
    active--;
    if (start === MiB + 127) return new Response(null, { status: 503 });
    return start === MiB ? rangeResponse(start, end, payload.subarray(start, start + 127)) : rangeResponse(start, end);
  }), /HTTP 503/);
  assert.equal(peak, 4);
  const starts = [];
  await download(async (_url, { headers }) => {
    const [start, end] = offsets(headers);
    starts.push(start);
    return rangeResponse(start, end);
  });
  assert.ok(starts.includes(MiB + 127));
  assert.ok(!starts.includes(0));
});

test('a transient connection failure retries only the affected range', async t => {
  const download = await fixture(t);
  const starts = [];
  await download(async (_url, { headers }) => {
    const [start, end] = offsets(headers);
    starts.push(start);
    return start === MiB ? rangeResponse(start, end, payload.subarray(start, start + 127)) : rangeResponse(start, end);
  });
  assert.deepEqual(starts.filter(n => n === 0 || n === MiB || n === MiB + 127), [0, MiB, MiB + 127]);
});

test('cancelling removes the staged archive and every partial range', async t => {
  const controller = new AbortController();
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-cancel-'));
  t.after(() => fs.rm(cacheRoot, { recursive: true, force: true }));
  const destination = path.join(cacheRoot, 'stage');
  await assert.rejects(downloadAsset(asset, {
    cacheRoot, destination,
    fetcher: async (_url, { headers }) => {
      const [start, end] = offsets(headers);
      return rangeResponse(start, end);
    },
    signal: controller.signal,
    onProgress: bytes => { if (bytes >= MiB) controller.abort(); },
  }), { name: 'AbortError' });
  await assert.rejects(fs.stat(destination), 'the staging archive must not survive a cancel');
  await assert.rejects(fs.stat(path.join(cacheRoot, 'partial-downloads', asset.sha256)),
    'completed ranges must not survive a cancel');
});

test('abort interrupts a stalled response even if the transport ignores the signal after headers', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-stalled-'));
  t.after(() => fs.rm(cacheRoot, {recursive:true, force:true}));
  const controller = new AbortController();
  let stream, cancelled = false;
  const body = new ReadableStream({
    start(c) { stream = c; },
    pull() { setImmediate(() => controller.abort(Error('stopped'))); },
    cancel() { cancelled = true; clearTimeout(timeout); },
  }, {highWaterMark:0});
  // Let a broken reader finish too, without waiting for the production idle timer.
  const timeout = setTimeout(() => stream.close(), 500);
  t.after(() => clearTimeout(timeout));
  await assert.rejects(downloadAsset({...asset, size:4}, {
    cacheRoot, destination:path.join(cacheRoot, 'stage'), signal:controller.signal,
    fetcher:async () => new Response(body), onProgress:() => {},
  }), /stopped/);
  assert.equal(cancelled, true);
  assert.deepEqual(await fs.readdir(cacheRoot), []);
});

test('a cancelled request cannot delete a staging path it never opened', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-existing-'));
  t.after(() => fs.rm(cacheRoot, {recursive:true, force:true}));
  const destination = path.join(cacheRoot, 'other');
  await fs.writeFile(destination, 'another transfer');
  await assert.rejects(downloadAsset(asset, {
    cacheRoot, destination, signal:AbortSignal.abort(), fetcher:assert.fail, onProgress:assert.fail,
  }), {name:'AbortError'});
  assert.equal(await fs.readFile(destination,'utf8'), 'another transfer');
});

test('resuming a hard-linked partial cannot append to the other file', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-linked-'));
  t.after(() => fs.rm(cacheRoot, {recursive:true, force:true}));
  const parts = path.join(cacheRoot, 'partial-downloads', asset.sha256);
  await fs.mkdir(parts, {recursive:true});
  const original = path.join(cacheRoot, 'original');
  await fs.writeFile(original, payload.subarray(0, 32));
  await fs.link(original, path.join(parts, '0-' + (MiB - 1) + '.part'));
  await downloadAsset(asset, {
    cacheRoot, destination:path.join(cacheRoot, 'stage'), signal:new AbortController().signal,
    fetcher:async (_url, {headers}) => rangeResponse(...offsets(headers)), onProgress:() => {},
  });
  assert.equal((await fs.stat(original)).size, 32);
});

test('a partial left by a killed process still resumes at the saved offset', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-resume-'));
  t.after(() => fs.rm(cacheRoot, { recursive: true, force: true }));
  const parts = path.join(cacheRoot, 'partial-downloads', asset.sha256);
  await fs.mkdir(parts, { recursive: true });
  await fs.writeFile(path.join(parts, `0-${MiB - 1}.part`), payload.subarray(0, MiB));
  const starts = [];
  const destination = path.join(cacheRoot, 'stage');
  await downloadAsset(asset, {
    cacheRoot, destination,
    fetcher: async (_url, { headers }) => {
      const [start, end] = offsets(headers);
      starts.push(start);
      return rangeResponse(start, end);
    },
    signal: new AbortController().signal,
    onProgress: () => {},
  });
  assert.ok(!starts.includes(0), 'a complete range is never requested again');
  assert.ok(starts.includes(MiB), 'the next range continues where the file stopped');
  assert.deepEqual(await fs.readFile(destination), payload);
  await assert.rejects(fs.stat(parts), 'a finished download leaves no partial ranges');
});

test('a healthy source can recover a resumed download containing corrupt ranges', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-range-repair-'));
  t.after(() => fs.rm(cacheRoot, {recursive:true, force:true}));
  const parts = path.join(cacheRoot, 'partial-downloads', asset.sha256);
  await fs.mkdir(parts, {recursive:true});
  await fs.writeFile(path.join(parts, `0-${MiB - 1}.part`), Buffer.alloc(MiB));
  const destination = path.join(cacheRoot, 'stage'), starts = [];
  await downloadAsset(asset, {
    cacheRoot, destination, signal:new AbortController().signal, onProgress:() => {},
    fetcher:async (_url, {headers}) => {
      const [start, end] = offsets(headers);
      starts.push(start);
      return rangeResponse(start, end);
    },
  });
  assert.equal(starts[0], MiB);
  assert.ok(starts.includes(0));
  assert.deepEqual(await fs.readFile(destination), payload);
});

test('sweeping drops abandoned partials and keeps the fresh ones', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-sweep-'));
  t.after(() => fs.rm(cacheRoot, { recursive: true, force: true }));
  const stale = 'a'.repeat(64), fresh = 'b'.repeat(64);
  const root = path.join(cacheRoot, 'partial-downloads');
  await fs.mkdir(path.join(root, stale), { recursive: true });
  await fs.mkdir(path.join(root, fresh), { recursive: true });
  const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const stalePart = path.join(root, stale, '0-31.part');
  await fs.writeFile(stalePart, 'abandoned');
  await fs.utimes(stalePart, old, old);
  await fs.utimes(path.join(root, stale), old, old);
  const removed = await sweepPartials(cacheRoot, { olderThanMs: 24 * 60 * 60 * 1000 });
  assert.deepEqual(removed, [stale]);
  await assert.rejects(fs.stat(path.join(root, stale)));
  assert.ok((await fs.stat(path.join(root, fresh))).isDirectory());
});

test('sweeping preserves recently resumed segments inside an old transfer directory', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-sweep-resumed-'));
  t.after(() => fs.rm(cacheRoot, { recursive: true, force: true }));
  const dir = path.join(cacheRoot, 'partial-downloads', asset.sha256);
  const segment = path.join(dir, '0-31.part');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(segment, 'before');
  const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
  await fs.utimes(segment, old, old);
  await fs.utimes(dir, old, old);
  await fs.appendFile(segment, '-resumed');
  assert.deepEqual(await sweepPartials(cacheRoot), []);
  assert.equal(await fs.readFile(segment, 'utf8'), 'before-resumed');
});

test('unrecognised entries are never removed by a sweep', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-sweep-keep-'));
  t.after(() => fs.rm(cacheRoot, { recursive: true, force: true }));
  const root = path.join(cacheRoot, 'partial-downloads');
  await fs.mkdir(path.join(root, 'notes'), { recursive: true });
  const mixed = path.join(root, asset.sha256);
  await fs.mkdir(mixed);
  await fs.writeFile(path.join(mixed, 'notes.txt'), 'keep');
  const old = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  await fs.utimes(path.join(root, 'notes'), old, old);
  await fs.utimes(path.join(mixed, 'notes.txt'), old, old);
  await fs.utimes(mixed, old, old);
  assert.deepEqual(await sweepPartials(cacheRoot), []);
  assert.ok((await fs.stat(path.join(root, 'notes'))).isDirectory());
  assert.equal(await fs.readFile(path.join(mixed, 'notes.txt'), 'utf8'), 'keep');
});

test('invalid server offsets are rejected and corrupt cached bytes are discarded after checksum failure', async t => {
  const download = await fixture(t);
  await assert.rejects(download(async () => rangeResponse(1, MiB)), /分段/);
  await assert.rejects(download(async (_url, { headers }) => {
    const [start, end] = offsets(headers);
    return rangeResponse(start, end, Buffer.alloc(end - start + 1));
  }), /SHA-256/);
  const starts = [];
  await download(async (_url, { headers }) => {
    const [start, end] = offsets(headers);
    starts.push(start);
    return rangeResponse(start, end);
  });
  assert.equal(starts.length, 7);
  assert.equal(starts[0], 0);
});

test('small (< 8 MiB) downloads retry bounded network failures and clean up the exclusive staging file', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-small-retry-'));
  t.after(() => fs.rm(cacheRoot, { recursive: true, force: true }));
  const smallPayload = crypto.randomBytes(64 * 1024 + 19);
  const smallAsset = {
    url: 'https://example.invalid/small.dll',
    size: smallPayload.length,
    sha256: crypto.createHash('sha256').update(smallPayload).digest('hex'),
  };
  const destination = path.join(cacheRoot, 'stage-small');
  let calls = 0;
  const sleeps = [];
  await downloadAsset(smallAsset, {
    cacheRoot,
    destination,
    signal: new AbortController().signal,
    onProgress: () => {},
    sleep: async ms => { sleeps.push(ms); },
    fetcher: async () => {
      calls++;
      assert.equal(await fs.stat(destination).then(() => true, () => false), false,
        'exclusive staging file must be discarded before each retry');
      if (calls === 1) return new Response(smallPayload.subarray(0, 1024));
      if (calls === 2) throw new TypeError('fetch failed');
      return new Response(smallPayload);
    },
  });
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [500, 1000]);
  assert.deepEqual(await fs.readFile(destination), smallPayload);
});

test('small (< 8 MiB) retries are bounded and leave no staging file when exhausted', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-small-bound-'));
  t.after(() => fs.rm(cacheRoot, { recursive: true, force: true }));
  const smallPayload = Buffer.from('bounded-retry-payload');
  const smallAsset = {
    url: 'https://example.invalid/small.bin',
    size: smallPayload.length,
    sha256: crypto.createHash('sha256').update(smallPayload).digest('hex'),
  };
  const destination = path.join(cacheRoot, 'stage-small');
  let calls = 0;
  await assert.rejects(downloadAsset(smallAsset, {
    cacheRoot,
    destination,
    signal: new AbortController().signal,
    onProgress: () => {},
    sleep: async () => {},
    fetcher: async () => {
      calls++;
      return new Response(smallPayload.subarray(0, 5));
    },
  }), /不完整/);
  assert.equal(calls, 3);
  await assert.rejects(fs.stat(destination));
});

test('small (< 8 MiB) retry wait is cancellable via AbortSignal', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-small-cancel-'));
  t.after(() => fs.rm(cacheRoot, { recursive: true, force: true }));
  const smallPayload = Buffer.from('cancel-during-retry');
  const smallAsset = {
    url: 'https://example.invalid/small.bin',
    size: smallPayload.length,
    sha256: crypto.createHash('sha256').update(smallPayload).digest('hex'),
  };
  const controller = new AbortController();
  const destination = path.join(cacheRoot, 'stage-cancel');
  let calls = 0;
  const started = Date.now();
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(downloadAsset(smallAsset, {
    cacheRoot,
    destination,
    signal: controller.signal,
    onProgress: () => {},
    fetcher: async () => {
      calls++;
      return new Response(null, { status: 429, headers: { 'Retry-After': '9' } });
    },
  }), { name: 'AbortError' });
  assert.equal(calls, 1);
  assert.ok(Date.now() - started < 2000, 'cancellation must interrupt Retry-After wait promptly');
  await assert.rejects(fs.stat(destination));
});

test('parseRetryAfter supports delay-seconds and HTTP-date and rejects invalid values', () => {
  const base = Date.UTC(2026, 11, 16, 12, 0, 0);
  assert.equal(parseRetryAfter('0', base), 0);
  assert.equal(parseRetryAfter('7', base), 7000);
  assert.equal(parseRetryAfter('10', base), MAX_RETRY_AFTER_MS);
  assert.equal(parseRetryAfter('Wed, 16 Dec 2026 12:00:05 GMT', base), 5000);
  assert.equal(parseRetryAfter('Wed, 16 Dec 2026 11:59:50 GMT', base), 0);
  assert.equal(parseRetryAfter('-3', base), null);
  assert.equal(parseRetryAfter('not-a-date', base), null);
  assert.equal(parseRetryAfter(null, base), null);
});

test('whole-package and segmented downloads honour 429/503 Retry-After <= 10s and fail over immediately when > 10s', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-retry-after-'));
  t.after(() => fs.rm(cacheRoot, { recursive: true, force: true }));
  const smallPayload = Buffer.from('retry-after-ok');
  const smallAsset = {
    url: 'https://example.invalid/small.bin',
    size: smallPayload.length,
    sha256: crypto.createHash('sha256').update(smallPayload).digest('hex'),
  };

  let clock = Date.UTC(2026, 11, 16, 12, 0, 0);
  const sleeps = [];
  const sleep = async ms => { sleeps.push(ms); clock += ms; };
  let calls = 0;
  const destOk = path.join(cacheRoot, 'ok');
  await downloadAsset(smallAsset, {
    cacheRoot,
    destination: destOk,
    signal: new AbortController().signal,
    onProgress: () => {},
    now: () => clock,
    sleep,
    fetcher: async () => {
      calls++;
      if (calls === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '3' } });
      if (calls === 2) return new Response(null, { status: 503, headers: { 'Retry-After': new Date(clock + 4000).toUTCString() } });
      return new Response(smallPayload);
    },
  });
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [3000, 4000]);
  assert.deepEqual(await fs.readFile(destOk), smallPayload);

  // > 10s seconds header must fail immediately without sleeping or retrying
  const overSleeps = [];
  let overCalls = 0;
  await assert.rejects(downloadAsset(smallAsset, {
    cacheRoot,
    destination: path.join(cacheRoot, 'over-sec'),
    signal: new AbortController().signal,
    onProgress: () => {},
    now: () => clock,
    sleep: async ms => { overSleeps.push(ms); clock += ms; },
    fetcher: async () => {
      overCalls++;
      return new Response(null, { status: 429, headers: { 'Retry-After': '11' } });
    },
  }), err => err.code === 'retryAfterExceeded' && err.retryAfterMs === 11000);
  assert.equal(overCalls, 1);
  assert.deepEqual(overSleeps, []);

  // > 10s HTTP-date on segmented download must also fail immediately without sleeping
  const segSleeps = [];
  let segCalls = 0;
  await assert.rejects(downloadAsset(asset, {
    cacheRoot,
    destination: path.join(cacheRoot, 'over-date'),
    signal: new AbortController().signal,
    onProgress: () => {},
    now: () => clock,
    sleep: async ms => { segSleeps.push(ms); clock += ms; },
    fetcher: async () => {
      segCalls++;
      return new Response(null, { status: 503, headers: { 'Retry-After': new Date(clock + 30_000).toUTCString() } });
    },
  }), err => err.code === 'retryAfterExceeded' && err.retryAfterMs === 30_000);
  assert.equal(segCalls, 1);
  assert.deepEqual(segSleeps, []);
});

test('concurrent segmented workers share 429/503 Retry-After cooldown', async t => {
  const download = await fixture(t);
  let throttledAt = 0;
  let throttledOnce = false;
  const requestsDuringCooldown = [];
  const cooldownMs = 1000;
  await download(async (_url, { headers }) => {
    const [start, end] = offsets(headers);
    const now = Date.now();
    if (throttledAt && now - throttledAt < cooldownMs - 50) {
      requestsDuringCooldown.push({ start, delta: now - throttledAt });
    }
    if (start === MiB && !throttledOnce) {
      throttledOnce = true;
      throttledAt = Date.now();
      return new Response(null, { status: 429, headers: { 'Retry-After': '1' } });
    }
    // Give the first wave of 4 workers time so subsequent parts observe the shared cooldown
    await new Promise(r => setTimeout(r, 30));
    return rangeResponse(start, end);
  });
  // Only workers already launched before the 429 could be in flight; later parts (e.g. 9 MiB, 11 MiB) must wait
  assert.ok(!requestsDuringCooldown.some(r => r.start >= 9 * MiB),
    `later parts must honour shared cooldown: ${JSON.stringify(requestsDuringCooldown)}`);
});

test('local disk errors are never retried and never delete pre-existing files', async t => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-disk-err-'));
  t.after(() => fs.rm(cacheRoot, { recursive: true, force: true }));
  const smallPayload = Buffer.from('disk-error-test');
  const smallAsset = {
    url: 'https://example.invalid/small.bin',
    size: smallPayload.length,
    sha256: crypto.createHash('sha256').update(smallPayload).digest('hex'),
  };
  const destination = path.join(cacheRoot, 'already-exists');
  await fs.writeFile(destination, 'keep-me');
  let calls = 0;
  await assert.rejects(downloadAsset(smallAsset, {
    cacheRoot,
    destination,
    signal: new AbortController().signal,
    onProgress: () => {},
    sleep: async () => { assert.fail('must not sleep/retry on local disk error'); },
    fetcher: async () => {
      calls++;
      return new Response(smallPayload);
    },
  }), { code: 'EEXIST' });
  assert.equal(calls, 1);
  assert.equal(await fs.readFile(destination, 'utf8'), 'keep-me');
});
