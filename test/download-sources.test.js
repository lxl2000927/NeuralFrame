'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {mirrorUrl, sourceUrls, downloadWithSources} = require('../src/core/download-sources');

test('custom mirrors are HTTPS-only prefixes and retain the official fallback', () => {
  const original = 'https://github.com/owner/repo/releases/download/v1/a.dll';
  assert.equal(mirrorUrl(original, 'https://mirror.example/gh'), 'https://mirror.example/gh/https://github.com/owner/repo/releases/download/v1/a.dll');
  assert.deepEqual(sourceUrls(original, ''), [original]);
  assert.deepEqual(sourceUrls(original, 'https://mirror.example/')[1], original);
  assert.deepEqual(sourceUrls(original, 'https://mirror.example/', 'official'), [original, 'https://mirror.example/https://github.com/owner/repo/releases/download/v1/a.dll']);
  assert.throws(() => mirrorUrl(original, 'http://mirror.example/'), /HTTPS/);
  assert.throws(() => mirrorUrl(original, 'https://user:pass@mirror.example/'), /HTTPS/);
});

test('a failed mirror falls back to the official bytes and reports the active source', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-sources-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const bytes = Buffer.from('verified'), sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const original = 'https://github.com/owner/repo/releases/download/v1/a.dll';
  const urls = [], sources = [];
  await downloadWithSources({url:original, size:bytes.length, sha256}, {
    cacheRoot:root, destination:path.join(root, 'a.dll'), mirror:'https://mirror.example/',
    sleep: async () => {},
    fetcher:async url => {
      urls.push(url);
      if (url.includes('mirror.example')) throw new TypeError('fetch failed');
      return new Response(bytes);
    },
    onProgress:(_loaded, source) => sources.push(source),
  });
  assert.equal(urls.length, 4);
  assert.ok(urls.slice(0, 3).every(u => u.includes('mirror.example')));
  assert.equal(urls[3], original);
  assert.deepEqual([...new Set(sources)], ['mirror.example', 'github.com']);
  assert.deepEqual(fs.readFileSync(path.join(root, 'a.dll')), bytes);
});

test('model media and source archives honour both priorities and exclude unrelated origins', () => {
  const mirror = 'https://mirror.example/';
  for (const url of ['https://media.githubusercontent.com/media/SmarterGamers/DLSS-NR/v2/model.dll',
    'https://codeload.github.com/umar-afzaal/LumeniteFX/zip/commit', 'https://raw.githubusercontent.com/owner/repo/rev/LICENSE']) {
    assert.deepEqual(sourceUrls(url, mirror), [mirror + url, url]);
    assert.deepEqual(sourceUrls(url, mirror, 'official'), [url, mirror + url]);
  }
  for (const url of ['https://example.org/repo.zip','https://media.githubusercontent.com.example.org/a',
    'https://user@github.com/repo/file','http://codeload.github.com/repo']) assert.deepEqual(sourceUrls(url, mirror), [url]);
});

test('invalid mirror content is removed before the official fallback', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-sources-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const bytes = Buffer.from('verified'), sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const original = 'https://github.com/owner/repo/releases/download/v1/a.dll';
  await downloadWithSources({url:original, size:bytes.length, sha256}, {
    cacheRoot:root, destination:path.join(root, 'a.dll'), mirror:'https://mirror.example/',
    fetcher:async url => new Response(url.includes('mirror.example') ? Buffer.alloc(bytes.length) : bytes),
  });
  assert.deepEqual(fs.readFileSync(path.join(root, 'a.dll')), bytes);
});

test('a truncated mirror response leaves the official source a fresh staging file', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-short-mirror-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const bytes = Buffer.from('verified'), destination = path.join(root, 'asset.dll');
  const url = 'https://github.com/owner/repo/releases/download/v1/asset.dll';
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const hosts = [];
  await downloadWithSources({url, size:bytes.length, sha256}, {
    cacheRoot:root, destination, mirror:'https://mirror.example/',
    sleep: async () => {},
    fetcher:async address => {
      hosts.push(new URL(address).hostname);
      assert.equal(fs.existsSync(destination), false);
      return new Response(address === url ? bytes : bytes.subarray(0, 4));
    },
  });
  assert.deepEqual(hosts, ['mirror.example', 'mirror.example', 'mirror.example', 'github.com']);
  assert.deepEqual(fs.readFileSync(destination), bytes);
});

test('Retry-After > 10s immediately hands off to the existing fallback without waiting', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-retry-after-fb-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const bytes = Buffer.from('fallback-after-429'), destination = path.join(root, 'a.dll');
  const original = 'https://github.com/owner/repo/releases/download/v1/a.dll';
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const hosts = [];
  await downloadWithSources({url:original, size:bytes.length, sha256}, {
    cacheRoot:root, destination, mirror:'https://mirror.example/',
    sleep: async () => { assert.fail('must not wait when Retry-After > 10s'); },
    fetcher:async address => {
      hosts.push(new URL(address).hostname);
      if (address.includes('mirror.example')) {
        return new Response(null, {status:429, headers:{'Retry-After':'15'}});
      }
      return new Response(bytes);
    },
  });
  assert.deepEqual(hosts, ['mirror.example', 'github.com']);
  assert.deepEqual(fs.readFileSync(destination), bytes);
});

test('successive short cooldowns share one budget per source, including the fallback', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-retry-budget-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const bytes = Buffer.from('same-asset'), destination = path.join(root, 'a.dll');
  const spec = {url:'https://github.com/owner/repo/releases/download/v1/a.dll', size:bytes.length,
    sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
  let clock = Date.now();
  const hosts = [], sleeps = [];
  const options = {
    cacheRoot:root, destination, now:() => clock,
    sleep:async ms => { sleeps.push(ms); clock += ms; },
    fetcher:async address => {
      hosts.push(new URL(address).hostname);
      if (hosts.length === 4) return new Response(bytes);
      return new Response(null, {status:429, headers:{'Retry-After':'6'}});
    },
  };
  await assert.rejects(downloadWithSources(spec, options), err =>
    err.code === 'retryAfterExceeded' && err.retryAfterMs === 6000 &&
    err.message.includes('6 秒') && !err.message.includes('备用来源'));
  assert.deepEqual(sleeps, [6000]);
  assert.equal(hosts.length, 2);
  hosts.length = sleeps.length = 0;
  await downloadWithSources(spec, {...options,mirror:'https://mirror.example/'});
  assert.deepEqual(hosts, ['mirror.example','mirror.example','github.com','github.com']);
  assert.deepEqual(sleeps, [6000,6000]);
  assert.deepEqual(fs.readFileSync(destination), bytes);
});

test('only the same asset original URL or configured mirror can be used as fallback', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-allowed-fb-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const bytes = Buffer.from('strict-source'), original = 'https://github.com/owner/repo/releases/download/v1/a.dll';
  const otherAsset = 'https://github.com/owner/repo/releases/download/v1/b.dll';
  const mirror = 'https://mirror.example/';
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');

  // Without a configured mirror, Retry-After > 10s must fail with no fallback invented
  const attempted = [];
  await assert.rejects(downloadWithSources({url:original, size:bytes.length, sha256}, {
    cacheRoot:root, destination:path.join(root, 'no-mirror.dll'), mirror:'',
    sleep: async () => { assert.fail('must not sleep on Retry-After > 10s'); },
    fetcher:async address => {
      attempted.push(address);
      return new Response(null, {status:503, headers:{'Retry-After':'30', Location:'https://evil.example/' + original}});
    },
  }), err => err.code === 'retryAfterExceeded');
  assert.deepEqual(attempted, [original]);

  // Official priority falls back only to the configured mirror for the same asset
  const officialHosts = [];
  const clock = Date.UTC(2026, 11, 16, 12, 0, 0);
  await downloadWithSources({url:original, size:bytes.length, sha256}, {
    cacheRoot:root, destination:path.join(root, 'official-fb.dll'), mirror, priority:'official',
    now: () => clock,
    sleep: async () => { assert.fail('must not sleep on Retry-After > 10s'); },
    fetcher:async address => {
      officialHosts.push(address);
      if (address === original) {
        return new Response(null, {status:503, headers:{
          'Retry-After':new Date(clock + 20_000).toUTCString(), Location:mirrorUrl(otherAsset, mirror),
        }});
      }
      return new Response(bytes);
    },
  });
  assert.deepEqual(officialHosts, [original, mirrorUrl(original, mirror)]);
});

test('segmented download hands off on Retry-After > 10s and resumes saved ranges on fallback', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-seg-fb-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const MiB = 1024 * 1024;
  const payload = crypto.randomBytes(9 * MiB + 123);
  const original = 'https://github.com/owner/repo/releases/download/v1/large.zip';
  const sha256 = crypto.createHash('sha256').update(payload).digest('hex');
  const destination = path.join(root, 'large.zip');
  const officialStarts = [];
  await downloadWithSources({url:original, size:payload.length, sha256}, {
    cacheRoot:root, destination, mirror:'https://mirror.example/',
    sleep: async () => { assert.fail('must not wait on Retry-After > 10s'); },
    fetcher:async (address, {headers}) => {
      const [start, end] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range).slice(1).map(Number);
      if (address.includes('mirror.example')) {
        if (start === 0) {
          return new Response(payload.subarray(start, end + 1), {
            status:206, headers:{'Content-Range':`bytes ${start}-${end}/${payload.length}`},
          });
        }
        return new Response(null, {status:429, headers:{'Retry-After':'20'}});
      }
      officialStarts.push(start);
      return new Response(payload.subarray(start, end + 1), {
        status:206, headers:{'Content-Range':`bytes ${start}-${end}/${payload.length}`},
      });
    },
  });
  assert.ok(!officialStarts.includes(0), 'fallback must resume from already-saved ranges');
  assert.ok(officialStarts.includes(MiB));
  assert.deepEqual(fs.readFileSync(destination), payload);
});

test('local disk errors do not fall back to another download source', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-disk-no-fb-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const bytes = Buffer.from('local-disk-fail'), destination = path.join(root, 'occupied.dll');
  fs.writeFileSync(destination, 'existing');
  const original = 'https://github.com/owner/repo/releases/download/v1/a.dll';
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const calls = [];
  await assert.rejects(downloadWithSources({url:original, size:bytes.length, sha256}, {
    cacheRoot:root, destination, mirror:'https://mirror.example/',
    sleep: async () => { assert.fail('must not retry on disk error'); },
    fetcher:async address => {
      calls.push(address);
      return new Response(bytes);
    },
  }), {code:'EEXIST'});
  assert.equal(calls.length, 1);
  assert.equal(fs.readFileSync(destination, 'utf8'), 'existing');
});
