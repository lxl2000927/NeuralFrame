import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {PROVIDERS} from '../src/core/component-definitions.js';
import {ComponentUpdates, candidates} from '../src/core/component-updates.js';
import {
  repositories,
  endpoint,
  indexUrl,
  optionalRepository,
  modelProvider,
  MAX_AGE,
} from '../src/core/component-index.js';
import {
  SCHEMA_VERSION,
  INDEX_BRANCH,
  INDEX_FILE,
  activeRepositories,
  endpointV3,
  validateIndexV3,
  parseIndexV3,
  indexV3Url,
} from '../src/core/component-index-v3.js';
import {buildIndex} from '../scripts/build-component-index.cjs';
import {buildIndexV3} from '../scripts/build-component-index-v3.cjs';

const publicRepository = 'example/NeuralFrame';
const v3Feed = indexV3Url(publicRepository);
const v2Feed = indexUrl(publicRepository);
const api = 'https://api.github.com';
const token = 'github_pat_' + 'b'.repeat(40);
const digestA = 'a'.repeat(64);
const digestB = 'b'.repeat(64);
const mfg = PROVIDERS.mfg.repo;
const mfgUrl = endpointV3(mfg);
const swapperRepo = PROVIDERS[modelProvider].repo;
const payloadsUrl = endpointV3(optionalRepository);

function makeMfgRelease(tag, id = 43, sha = digestA, at = new Date().toISOString()) {
  const name = 'renodx-mfgunlock.addon64';
  return {
    id,
    tag_name: tag,
    prerelease: false,
    published_at: at,
    assets: [
      {
        id: id + 100,
        name,
        size: 1234,
        digest: 'sha256:' + sha,
        created_at: at,
        browser_download_url: `https://github.com/${mfg}/releases/download/${tag}/${name}`,
      },
    ],
  };
}

function makePayloadRelease(at = new Date().toISOString(), {includeComplete = false} = {}) {
  const assets = [
    {
      id: 201,
      name: 'optiscaler-nr-0.10.16-base-123456abcdef.zip',
      size: 2048,
      digest: 'sha256:' + digestA,
      created_at: at,
      browser_download_url: `https://github.com/${optionalRepository}/releases/download/payloads/optiscaler-nr-0.10.16-base-123456abcdef.zip`,
    },
    {
      id: 202,
      name: 'rtxfg-0.4.3-dx12-vulkan-r1-complete-abcdef123456.zip',
      size: 4096,
      digest: 'sha256:' + digestB,
      created_at: at,
      browser_download_url: `https://github.com/${optionalRepository}/releases/download/payloads/rtxfg-0.4.3-dx12-vulkan-r1-complete-abcdef123456.zip`,
    },
  ];
  if (includeComplete) {
    assets.push({
      id: 203,
      name: 'dlssg-0.4.3-bugfix2-complete-55151c3745e3.zip',
      size: 8192,
      digest: 'sha256:' + digestA,
      created_at: at,
      browser_download_url: `https://github.com/${optionalRepository}/releases/download/payloads/dlssg-0.4.3-bugfix2-complete-55151c3745e3.zip`,
    });
  }
  return {id: 90, tag_name: 'payloads', prerelease: true, published_at: at, assets};
}

function makeUpstream(at, {includeComplete = true, overrides = new Map()} = {}) {
  const data = new Map();
  for (const [repo, keys] of repositories) {
    const def = PROVIDERS[keys[0]];
    if (repo === mfg) data.set(endpoint(repo), [makeMfgRelease('v1.0', 43, digestA, at)]);
    else if (repo === optionalRepository) data.set(endpoint(repo), makePayloadRelease(at, {includeComplete}));
    else if (def.versionTag) data.set(endpoint(repo), [{name: 'v6.8.0'}]);
    else data.set(endpoint(repo), [{id: 45, tag_name: 'v1.0', published_at: at, prerelease: false, assets: []}]);
  }
  const requested = [];
  const read = async url => {
    requested.push(url);
    if (overrides.has(url)) {
      const handler = overrides.get(url);
      return typeof handler === 'function' ? handler(url) : handler;
    }
    if (data.has(url)) return Response.json(data.get(url));
    if (url.startsWith(`https://raw.githubusercontent.com/${swapperRepo}/`)) {
      return new Response(`version https://git-lfs.github.com/spec/v1\noid sha256:${digestA}\nsize 800`);
    }
    return new Response(null, {status: 404});
  };
  return {read, requested, data};
}

function tempRoot(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'neuralframe-index-v3-'));
  t.after(() => fs.rmSync(folder, {recursive: true, force: true}));
  return folder;
}

function createClient(t, fetcher, access, packages = []) {
  return new ComponentUpdates(
    {root: tempRoot(t), catalog: () => ({packages})},
    {publicRepository, fetcher, access}
  );
}

function seed(c, patch) {
  fs.writeFileSync(c.cache, JSON.stringify({...c.readIndex(), ...patch}));
}

const credential = {status: () => ({configured: true, available: true}), read: () => ({token, revision: 'rev-1'})};
const quotaHeaders = {
  'x-ratelimit-limit': '5000',
  'x-ratelimit-remaining': '4900',
  'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600),
};

test('index, direct and offline metadata cannot promote malformed digests or break release ordering', async t => {
  const at = new Date().toISOString();
  const index = await buildIndexV3(makeUpstream(at).read);
  const asset = index.repos[mfg].rows[0].assets[0];
  asset.digest = ['sha256:' + digestA];
  assert.throws(() => validateIndexV3(index));
  const parsed = parseIndexV3(index);
  assert.equal(parsed.repoStates.get(mfg).status, 'invalid');
  assert.equal(parsed.repoStates.get(optionalRepository).status, 'ok');

  const direct = makeMfgRelease('v1.2.3');
  direct.assets[0].digest = asset.digest;
  direct.published_at = { unexpected: true };
  const [row] = candidates([direct], 'mfg');
  assert.equal(row.downloadable, false);
  assert.equal(row.sha256, null);
  assert.equal(row.publishedAt, undefined);
  const client = createClient(t);
  seed(client, { candidates: [{ ...row, publishedAt: 42 }] });
  assert.deepEqual(client.readIndex().candidates, []);
  assert.equal(client.readIndex().errors[0].provider, 'cache');
});

test('v3 generator decouples Swapper, LFS pointers, and sm86-complete while retaining Chinese OptiScaler and sm86-delta', async () => {
  const t0 = Date.now() - 60_000;
  const iso = new Date(t0).toISOString();
  const up = makeUpstream(iso, {includeComplete: true});
  const index = await buildIndexV3(up.read, {now: () => t0});

  assert.equal(index.schema, SCHEMA_VERSION);
  assert.equal(index.pointers, undefined);
  assert.equal(Object.hasOwn(index.repos, swapperRepo), false);
  assert.ok(!up.requested.some(u => u.includes(swapperRepo)));
  assert.ok(!up.requested.some(u => u.startsWith('https://raw.githubusercontent.com/')));

  const payloadAssets = index.repos[optionalRepository].rows[0].assets.map(a => a.name);
  assert.ok(payloadAssets.some(name => name.startsWith('optiscaler-nr-0.10.16-base-')));
  assert.ok(payloadAssets.some(name => name.startsWith('rtxfg-0.4.3-dx12-vulkan-r1-complete-')));
  assert.ok(!payloadAssets.some(name => name.startsWith('dlssg-')));

  const strict = validateIndexV3(index, t0);
  assert.equal(strict.schema, 3);
  assert.equal(strict.repos.size, activeRepositories.size);

  // Strict validator rejects Swapper repo, pointers, and sm86-complete leaks
  assert.throws(() => validateIndexV3({...index, pointers: {}}, t0));
  assert.throws(() => validateIndexV3({...index, repos: {...index.repos, [swapperRepo]: {status: 'missing', rows: []}}}, t0));
  const leaked = structuredClone(index);
  leaked.repos[optionalRepository].rows[0].assets.push({
    id: 203,
    name: 'dlssg-0.4.3-bugfix2-complete-55151c3745e3.zip',
    size: 8192,
    digest: 'sha256:' + digestA,
    created_at: iso,
  });
  assert.throws(() => validateIndexV3(leaked, t0));
});

test('v3 generator isolates single-source 503/invalid/duplicate/empty failures, retains original success time, and recovers cleanly', async () => {
  const t1 = Date.now() - 4 * 3600_000;
  const t2 = Date.now() - 2 * 3600_000;
  const t3 = Date.now() - 60_000;
  const iso1 = new Date(t1).toISOString();
  const iso2 = new Date(t2).toISOString();
  const iso3 = new Date(t3).toISOString();

  // Cold build: single repo 503 -> missing, all others ok
  const cold = await buildIndexV3(
    makeUpstream(iso1, {overrides: new Map([[payloadsUrl, () => new Response(null, {status: 503})]])}).read,
    {now: () => t1}
  );
  assert.equal(cold.repos[optionalRepository].status, 'missing');
  assert.equal(cold.repos[optionalRepository].checkedAt, undefined);
  assert.equal(cold.repos[optionalRepository].error, 'http_503');
  assert.deepEqual(cold.repos[optionalRepository].rows, []);
  assert.equal(cold.repos[mfg].status, 'ok');
  assert.equal(cold.repos[mfg].checkedAt, iso1);

  // Full healthy build at T1
  const healthy = await buildIndexV3(makeUpstream(iso1).read, {now: () => t1});
  assert.equal(healthy.repos[optionalRepository].status, 'ok');
  assert.equal(healthy.repos[optionalRepository].checkedAt, iso1);

  // A matching upload can briefly be a zero-byte placeholder. It must not
  // replace the previous release list or imply that old assets were withdrawn.
  const uploading = makeMfgRelease('v2.0', 2, digestA, iso2);
  uploading.assets[0].size = 0;
  const duringUpload = await buildIndexV3(
    makeUpstream(iso2, {overrides: new Map([[mfgUrl, () => Response.json([uploading])]])}).read,
    {previous: healthy, now: () => t2}
  );
  assert.equal(duringUpload.repos[mfg].status, 'stale');
  assert.equal(duringUpload.repos[mfg].checkedAt, iso1);
  assert.deepEqual(duringUpload.repos[mfg].rows, healthy.repos[mfg].rows);
  assert.equal(duringUpload.repos[optionalRepository].status, 'ok');
  const malformed = structuredClone(healthy);
  malformed.repos[mfg].rows[0].assets[0].size = 0;
  assert.throws(() => validateIndexV3(malformed));
  assert.equal(parseIndexV3(malformed).repoStates.get(mfg).status, 'invalid');

  // T2: RTX-FG-Manager returns 503, mfg returns invalid JSON -> both become stale preserving T1 checkedAt
  const degraded = await buildIndexV3(
    makeUpstream(iso2, {
      overrides: new Map([
        [payloadsUrl, () => new Response(null, {status: 503})],
        [mfgUrl, () => new Response('{not-json')],
      ]),
    }).read,
    {previous: healthy, now: () => t2}
  );
  assert.equal(degraded.generatedAt, iso2);
  assert.equal(degraded.repos[optionalRepository].status, 'stale');
  assert.equal(degraded.repos[optionalRepository].checkedAt, iso1);
  assert.equal(degraded.repos[optionalRepository].lastAttemptAt, iso2);
  assert.equal(degraded.repos[optionalRepository].error, 'http_503');
  assert.deepEqual(degraded.repos[optionalRepository].rows, healthy.repos[optionalRepository].rows);
  assert.equal(degraded.repos[mfg].status, 'stale');
  assert.equal(degraded.repos[mfg].checkedAt, iso1);
  assert.equal(degraded.repos[mfg].error, 'invalid');
  const reshadeRepo = PROVIDERS.reshade.repo;
  assert.equal(degraded.repos[reshadeRepo].status, 'ok');
  assert.equal(degraded.repos[reshadeRepo].checkedAt, iso2);

  // Duplicate tag pagination or empty response isolates only that repo
  const dup = await buildIndexV3(
    makeUpstream(iso2, {
      overrides: new Map([
        [mfgUrl, () => Response.json([makeMfgRelease('v1.0', 1, digestA, iso2)], {headers: {link: `<${mfgUrl}&page=2>; rel="next"`}})],
        [mfgUrl + '&page=2', () => Response.json([makeMfgRelease('v1.0', 2, digestA, iso2)])],
        [payloadsUrl, () => Response.json({id: 90, tag_name: 'payloads', draft: true, assets: []})],
      ]),
    }).read,
    {previous: healthy, now: () => t2}
  );
  assert.equal(dup.repos[mfg].status, 'stale');
  assert.equal(dup.repos[mfg].checkedAt, iso1);
  assert.equal(dup.repos[mfg].error, 'invalid');
  assert.equal(dup.repos[optionalRepository].status, 'stale');
  assert.equal(dup.repos[optionalRepository].checkedAt, iso1);
  assert.equal(dup.repos[optionalRepository].error, 'empty');

  // Corrupt previous entry is safely dropped rather than propagated
  const corruptPrev = structuredClone(healthy);
  corruptPrev.repos[mfg].rows[0].assets[0].digest = 'md5:BAD';
  const dropCorrupt = await buildIndexV3(
    makeUpstream(iso2, {overrides: new Map([[mfgUrl, () => new Response(null, {status: 503})]])}).read,
    {previous: corruptPrev, now: () => t2}
  );
  assert.equal(dropCorrupt.repos[mfg].status, 'missing');
  assert.deepEqual(dropCorrupt.repos[mfg].rows, []);

  // T3: recovery clears stale and updates checkedAt
  const recovered = await buildIndexV3(makeUpstream(iso3).read, {previous: degraded, now: () => t3});
  assert.equal(recovered.repos[optionalRepository].status, 'ok');
  assert.equal(recovered.repos[optionalRepository].checkedAt, iso3);
  assert.equal(recovered.repos[optionalRepository].error, undefined);
  assert.equal(recovered.repos[mfg].status, 'ok');
  assert.equal(recovered.repos[mfg].checkedAt, iso3);

  // All repos failing with no previous data throws instead of publishing empty catalog
  await assert.rejects(
    buildIndexV3(async () => new Response(null, {status: 503}), {now: () => t3}),
    /No valid active repositories/
  );
});

test('default client uses v3 directly in one request and is isolated from v2 failures', async t => {
  const iso = new Date().toISOString();
  const v3 = await buildIndexV3(makeUpstream(iso).read, {now: () => Date.parse(iso)});
  const calls = [];
  const c = createClient(t, async (url, options) => {
    calls.push({url, headers: options.headers});
    if (url === v3Feed) return Response.json(v3, {headers: {etag: '"v3-etag-1"'}});
    return new Response(null, {status: 503});
  });
  const result = await c.check();
  assert.equal(result.versionSource, 'public');
  assert.equal(result.indexSchema, 3);
  assert.equal(result.indexProblem, undefined);
  assert.equal(result.indexFallbackFrom, undefined);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(calls, [{url: v3Feed, headers: {Accept: 'application/json'}}]);
  assert.equal(c.readIndex().indexEtag, '"v3-etag-1"');
  assert.equal(c.readIndex().indexEtagUrl, v3Feed);
  assert.ok(result.candidates.some(r => r.provider === 'optiscaler-presr'));
  assert.ok(result.candidates.some(r => r.provider === 'sm86-delta'));
  assert.ok(!result.candidates.some(r => r.provider === 'sm86-complete' || r.provider === modelProvider));

  // Revalidation sends v3 ETag only to v3
  seed(c, {nextCheckAt: 0, indexCheckedAt: 0});
  c.fetcher = async (url, options) => {
    calls.push({url, headers: options.headers});
    assert.equal(url, v3Feed);
    assert.equal(options.headers['If-None-Match'], '"v3-etag-1"');
    return new Response(null, {status: 304});
  };
  const revalidated = await c.check();
  assert.equal(revalidated.indexSchema, 3);
  assert.equal(revalidated.indexProblem, undefined);
  assert.equal(revalidated.candidates.length, result.candidates.length);
});

test('client isolates stale, missing, and corrupt repositories inside v3 and recovers without false withdrawals or additions', async t => {
  const t1 = Date.now() - 3 * 3600_000;
  const t2 = Date.now() - 2 * 3600_000;
  const t3 = Date.now() - 60_000;
  const iso1 = new Date(t1).toISOString();
  const iso2 = new Date(t2).toISOString();
  const iso3 = new Date(t3).toISOString();
  const localPkg = {id: 'local-opti', component: 'optiscaler', files: [{rel: 'optiscaler-nr-0.10.16-base-123456abcdef.zip', sha256: digestA}]};

  const v3T1 = await buildIndexV3(makeUpstream(iso1).read, {now: () => t1});
  const v3T2Stale = await buildIndexV3(
    makeUpstream(iso2, {overrides: new Map([[payloadsUrl, () => new Response(null, {status: 503})]])}).read,
    {previous: v3T1, now: () => t2}
  );
  const v3T3Recovered = await buildIndexV3(makeUpstream(iso3).read, {previous: v3T2Stale, now: () => t3});

  let payload = v3T1;
  const c = createClient(t, async url => {
    assert.equal(url, v3Feed);
    return Response.json(payload, {headers: {etag: '"snapshot"'}});
  }, undefined, [localPkg]);

  const first = await c.check();
  assert.equal(first.lastCompleteAt, iso1);
  assert.equal(c.readIndex().indexEtag, '"snapshot"');

  // Degraded v3: RTX-FG-Manager stale from T1 while others ok at T2
  seed(c, {nextCheckAt: 0, indexCheckedAt: 0});
  payload = v3T2Stale;
  const degraded = await c.check();
  assert.equal(degraded.indexSchema, 3);
  assert.equal(degraded.indexProblem, undefined);
  assert.equal(degraded.lastCompleteAt, iso1);
  assert.equal(degraded.repositoryChecks[optionalRepository].completeAt, iso1);
  assert.equal(degraded.repositoryChecks[mfg].completeAt, iso2);
  assert.equal(degraded.optionalSourceStaleCount, 2);
  assert.deepEqual(degraded.unavailableRepos, [optionalRepository]);
  assert.ok(degraded.candidates.filter(r => r.repo === optionalRepository).every(r => r.stale));
  assert.ok(degraded.candidates.filter(r => r.repo === mfg).every(r => !r.stale));
  assert.deepEqual(degraded.withdrawn, []);
  assert.deepEqual(degraded.freshAdditions, []);
  assert.equal(c.readIndex().indexEtag, undefined);
  assert.equal(c.readIndex().indexEtagUrl, undefined);

  // Corrupt single repo inside v3 wire payload (sm86-complete leak) & missing repo key
  const wireCorrupt = structuredClone(v3T3Recovered);
  wireCorrupt.repos[optionalRepository].rows[0].assets.push({
    id: 203,
    name: 'dlssg-0.4.3-bugfix2-complete-55151c3745e3.zip',
    size: 8192,
    digest: 'sha256:' + digestA,
    created_at: iso3,
  });
  delete wireCorrupt.repos[mfg];
  const parsed = parseIndexV3(wireCorrupt, Date.now());
  assert.equal(parsed.repoStates.get(optionalRepository).status, 'invalid');
  assert.equal(parsed.repoStates.get(mfg).status, 'missing');

  seed(c, {nextCheckAt: 0, indexCheckedAt: 0});
  payload = wireCorrupt;
  const isolated = await c.check();
  assert.equal(isolated.repositoryChecks[optionalRepository].completeAt, iso1);
  assert.equal(isolated.repositoryChecks[mfg].completeAt, iso2);
  assert.ok(isolated.candidates.filter(r => r.repo === optionalRepository).every(r => r.stale));
  assert.ok(isolated.candidates.filter(r => r.repo === mfg).every(r => r.stale));
  assert.ok(isolated.unavailableRepos.includes(optionalRepository));
  assert.ok(isolated.unavailableRepos.includes(mfg));
  assert.deepEqual(isolated.withdrawn, []);
  assert.deepEqual(isolated.freshAdditions, []);

  // Recovery clears stale and errors, advances completeAt, saves ETag again
  seed(c, {nextCheckAt: 0, indexCheckedAt: 0});
  payload = v3T3Recovered;
  const recovered = await c.check();
  assert.deepEqual(recovered.errors, []);
  assert.equal(recovered.unavailableRepos, undefined);
  assert.equal(recovered.optionalSourceStaleCount, undefined);
  assert.equal(recovered.lastCompleteAt, iso3);
  assert.equal(recovered.repositoryChecks[optionalRepository].completeAt, iso3);
  assert.ok(recovered.candidates.every(r => !r.stale));
  assert.deepEqual(recovered.withdrawn, []);
  assert.deepEqual(recovered.freshAdditions, []);
  assert.equal(c.readIndex().indexEtag, '"snapshot"');
  assert.equal(c.readIndex().indexEtagUrl, v3Feed);
});

test('cold cache with v3 missing or stale repo exposes gaps without fabricating lastCompleteAt or additions', async t => {
  const t1 = Date.now() - 3 * 3600_000;
  const t2 = Date.now() - 60_000;
  const iso1 = new Date(t1).toISOString();
  const iso2 = new Date(t2).toISOString();
  const missingV3 = await buildIndexV3(
    makeUpstream(iso2, {overrides: new Map([[payloadsUrl, () => new Response(null, {status: 404})]])}).read,
    {now: () => t2}
  );
  const coldMissing = createClient(t, async () => Response.json(missingV3));
  const resMissing = await coldMissing.check();
  assert.equal(resMissing.lastCompleteAt, undefined);
  assert.equal(resMissing.repositoryChecks[optionalRepository], undefined);
  assert.equal(resMissing.optionalSourceStaleCount, 0);
  assert.deepEqual(resMissing.unavailableRepos, [optionalRepository]);
  assert.ok(resMissing.candidates.some(r => r.repo === mfg && !r.stale));

  const healthy = await buildIndexV3(makeUpstream(iso1).read, {now: () => t1});
  const staleV3 = await buildIndexV3(
    makeUpstream(iso2, {overrides: new Map([[payloadsUrl, () => new Response(null, {status: 503})]])}).read,
    {previous: healthy, now: () => t2}
  );
  const coldStale = createClient(t, async () => Response.json(staleV3));
  const resStale = await coldStale.check();
  assert.equal(resStale.lastCompleteAt, iso1);
  assert.equal(resStale.repositoryChecks[optionalRepository].completeAt, iso1);
  assert.equal(resStale.optionalSourceStaleCount, 2);
  assert.ok(resStale.candidates.filter(r => r.repo === optionalRepository).every(r => r.stale));
  assert.deepEqual(resStale.freshAdditions, []);
});

test('fresher local direct observations are never overwritten by older per-repo timestamps inside a newer v3 publication', async t => {
  const t1 = Date.now() - 3 * 3600_000;
  const t2 = Date.now() - 1 * 3600_000;
  const t3 = Date.now() - 60_000;
  const iso1 = new Date(t1).toISOString();
  const iso3 = new Date(t3).toISOString();

  // Direct live check gets mfg v2.0 at T2
  const up = makeUpstream(new Date(t2).toISOString(), {
    overrides: new Map([[endpoint(mfg), () => Response.json([makeMfgRelease('v2.0', 99, digestB, new Date(t2).toISOString())])]]),
  });
  const c = createClient(t, up.read, credential);
  const live = await c.check();
  assert.equal(live.candidates.find(r => r.repo === mfg).tag, 'v2.0');
  const liveCompleteAt = live.repositoryChecks[mfg].completeAt;

  // v3 generated at T3, but mfg entry inside v3 is only from T1 (< T2)
  const v3 = await buildIndexV3(makeUpstream(iso1).read, {now: () => t1});
  v3.generatedAt = iso3;
  v3.repos[optionalRepository].status = 'stale';
  v3.repos[optionalRepository].checkedAt = iso1;
  v3.repos[optionalRepository].lastAttemptAt = iso3;
  v3.repos[optionalRepository].error = 'http_503';

  c.access = undefined;
  seed(c, {nextCheckAt: 0, apiNextCheckAt: 0, indexCheckedAt: 0});
  c.fetcher = async url => {
    assert.equal(url, v3Feed);
    return Response.json(v3, {headers: {etag: '"older-per-repo"'}});
  };
  const merged = await c.check();
  assert.equal(merged.candidates.find(r => r.repo === mfg).tag, 'v2.0');
  assert.equal(merged.repositoryChecks[mfg].completeAt, liveCompleteAt);
  assert.equal(merged.repositoryChecks[optionalRepository].completeAt, liveCompleteAt);
  assert.deepEqual(merged.freshAdditions, []);
  assert.equal(c.readIndex().indexEtag, undefined);
});

test('cold start falls back from unpublished, corrupt, or expired v3 to v2, then direct REST, and scopes ETags per URL', async t => {
  const iso = new Date().toISOString();
  const v2 = await buildIndex(makeUpstream(iso).read);
  const expiredV3 = await buildIndexV3(makeUpstream(new Date(Date.now() - MAX_AGE - 10_000).toISOString()).read, {
    now: () => Date.now() - MAX_AGE - 10_000,
  });

  const staleV3 = await buildIndexV3(async () => new Response(null, {status: 503}), {previous: expiredV3});
  assert.ok(Object.values(staleV3.repos).every(row => row.status === 'stale'));
  for (const [label, v3Response, expectedReason] of [
    ['unpublished 404', () => new Response(null, {status: 404}), 'unavailable'],
    ['corrupt json', () => new Response('not-json'), 'invalid'],
    ['expired v3', () => Response.json(expiredV3), 'expired'],
    ['all sources expired in a fresh v3 envelope', () => Response.json(staleV3), 'expired'],
    ['all old sources incorrectly marked ok', () => Response.json({...expiredV3, generatedAt: iso}), 'expired'],
    ['all repos invalid', () => Response.json({schema: 3, generatedAt: iso, repos: {}}), 'invalid'],
  ]) {
    const calls = [];
    const c = createClient(t, async (url, options) => {
      calls.push({url, headers: options.headers});
      if (url === v3Feed) return v3Response();
      if (url === v2Feed) return Response.json(v2, {headers: {etag: '"v2-etag"'}});
      assert.fail(`unexpected request in ${label}: ${url}`);
    });
    const res = await c.check();
    assert.equal(res.versionSource, 'public', label);
    assert.equal(res.indexSchema, 2, label);
    assert.equal(res.indexProblem, undefined, label);
    assert.equal(res.indexFallbackFrom, 3, label);
    assert.equal(res.indexFallbackReason, expectedReason, label);
    assert.equal(c.readIndex().indexEtag, '"v2-etag"', label);
    assert.equal(c.readIndex().indexEtagUrl, v2Feed, label);
    assert.deepEqual(calls.map(x => x.url), [v3Feed, v2Feed], label);
    assert.ok(!res.candidates.some(r => r.provider === 'sm86-complete' || r.provider === modelProvider), label);

    // Next check tries v3 WITHOUT v2's ETag, and sends v2's ETag ONLY to v2
    seed(c, {nextCheckAt: 0, indexCheckedAt: 0});
    calls.length = 0;
    c.fetcher = async (url, options) => {
      calls.push({url, headers: options.headers});
      if (url === v3Feed) return new Response(null, {status: 404});
      if (url === v2Feed) return new Response(null, {status: 304});
      assert.fail('unexpected request');
    };
    const revalidated = await c.check();
    assert.equal(calls[0].url, v3Feed);
    assert.equal(calls[0].headers['If-None-Match'], undefined);
    assert.equal(calls[1].url, v2Feed);
    assert.equal(calls[1].headers['If-None-Match'], '"v2-etag"');
    assert.equal(revalidated.indexSchema, 2);
  }

  // Both v3 and v2 unavailable -> falls back to direct anonymous REST
  const up = makeUpstream(iso);
  const directClient = createClient(t, async url => {
    if (url === v3Feed) return new Response(null, {status: 404});
    if (url === v2Feed) return new Response(null, {status: 503});
    return up.read(url);
  });
  const directRes = await directClient.check();
  assert.equal(directRes.versionSource, 'anonymous');
  assert.equal(directRes.indexProblem, 'unavailable');
  assert.ok(directRes.lastCompleteAt);
  assert.ok(!directRes.candidates.some(r => r.provider === 'sm86-complete' || r.provider === modelProvider));
});

test('legacy v2 cache migration ignores old unscoped ETag, prunes retired sources, and preserves history', async t => {
  const iso = new Date().toISOString();
  const v3 = await buildIndexV3(makeUpstream(iso).read, {now: () => Date.parse(iso)});
  const seen = [];
  const c = createClient(t, async (url, options) => {
    seen.push({url, headers: options.headers});
    assert.equal(url, v3Feed);
    assert.equal(options.headers['If-None-Match'], undefined);
    return Response.json(v3, {headers: {etag: '"fresh-v3"'}});
  });
  seed(c, {
    sourcesVersion: 8,
    checkedAt: new Date(Date.now() - 3600_000).toISOString(),
    versionSource: 'public',
    indexGeneratedAt: new Date(Date.now() - 3600_000).toISOString(),
    indexEtag: '"old-unscoped-v2-etag"',
    candidates: [
      {id: 'old-sg', component: 'dlss-nr', provider: modelProvider, repo: swapperRepo, tag: 'v2.4.4', name: 'nvngx_dlssnr.dll', downloadable: true},
      {id: 'old-c', component: 'sm86', provider: 'sm86-complete', repo: optionalRepository, tag: 'payloads', name: 'dlssg-0.4.3-complete-1234.zip', downloadable: true},
    ],
    trackedReleases: [
      {provider: modelProvider, component: 'dlss-nr', tag: 'v2.4.4', packageId: 'p1', withdrawn: true},
    ],
    errors: [{provider: 'sm86-complete', message: 'offline'}],
  });
  const migrated = await c.check();
  assert.equal(seen.length, 1);
  assert.equal(migrated.indexSchema, 3);
  assert.equal(c.readIndex().indexEtag, '"fresh-v3"');
  assert.equal(c.readIndex().indexEtagUrl, v3Feed);
  assert.deepEqual(migrated.errors, []);
  assert.deepEqual(migrated.withdrawn, []);
  assert.ok(!migrated.candidates.some(r => r.provider === modelProvider || r.provider === 'sm86-complete'));
});

test('credential isolation, rate limit handling, and cancellation remain intact across v3 fallback', async t => {
  const iso = new Date().toISOString();
  const v3 = await buildIndexV3(makeUpstream(iso).read, {now: () => Date.parse(iso)});

  // Token exhausted -> falls back to v3 WITHOUT forwarding Authorization header
  const calls = [];
  const tokenClient = createClient(t, async (url, options) => {
    calls.push({url, auth: options.headers?.Authorization});
    if (url === v3Feed) return Response.json(v3);
    if (url.startsWith(api)) return new Response(null, {status: 403, headers: {...quotaHeaders, 'x-ratelimit-remaining': '0'}});
    assert.fail('unexpected request: ' + url);
  }, credential);
  const res = await tokenClient.check();
  assert.equal(res.versionSource, 'public');
  assert.equal(res.indexSchema, 3);
  assert.equal(res.quota.remaining, 0);
  assert.equal(calls.find(x => x.url === v3Feed).auth, undefined);
  assert.ok(!JSON.stringify([res, tokenClient.readIndex()]).includes(token));

  // Cancel during v3 fetch must not touch v2 or overwrite cache
  const cancelling = createClient(t, async (url, {signal}) => {
    assert.equal(url, v3Feed);
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
  });
  seed(cancelling, {checkedAt: iso, nextCheckAt: 0});
  const before = cancelling.readIndex();
  const pending = cancelling.check();
  cancelling.cancel();
  assert.equal((await pending).cancelled, true);
  assert.deepEqual(cancelling.readIndex(), before);
});

test('v3 workflow publishes only versions-v3.json to a separate branch without depending on v2', () => {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const legacy = fs.readFileSync(path.join(rootDir, '.github/workflows/component-index.yml'), 'utf8');
  const v3 = fs.readFileSync(path.join(rootDir, '.github/workflows/component-index-v3.yml'), 'utf8');

  assert.match(legacy, /branch=refs\/heads\/component-index\b/);
  assert.match(legacy, /\^versions-v\[12\]\\\.json\$/);

  assert.match(v3, /schedule:/);
  assert.match(v3, /workflow_dispatch:/);
  assert.match(v3, new RegExp(`group:\\s*publish-${INDEX_BRANCH}\\b`));
  assert.match(v3, new RegExp(`branch=refs/heads/${INDEX_BRANCH}\\b`));
  assert.match(v3, new RegExp(`\\^${INDEX_FILE.replace('.', '\\\\.')}\\$`));
  assert.ok(v3.includes('if [[ "$remote_head" != "$previous" ]]'), 'a newer publication must not be overwritten');
  assert.ok(v3.includes(`git update-index --add --cacheinfo "100644,$blob,${INDEX_FILE}"`));
  assert.match(v3, /scripts\/build-component-index-v3\.cjs/);
  assert.doesNotMatch(v3, /versions-v[12]\.json|build-component-index\.cjs|needs:/);
});

test('per-repo 24h TTL rejects ok-expired in strict validation, downgrades in client without losing history, and generator retains >24h history as stale', async t => {
  const now = Date.now();
  const isoNow = new Date(now).toISOString();
  const expiredMs = now - 1630 * 60_000;
  const isoExpired = new Date(expiredMs).toISOString();
  const olderStaleMs = now - 72 * 3600_000;
  const isoOlderStale = new Date(olderStaleMs).toISOString();
  const localPkg = {id: 'local-mfg', component: 'mfg-renodx', files: [{rel: 'renodx-mfgunlock.addon64', sha256: digestA}]};

  // Build fresh envelope, then forge mfg as status: 'ok' with checkedAt = now - 1630m
  const index = await buildIndexV3(makeUpstream(isoNow).read, {now: () => now});
  index.repos[mfg].checkedAt = isoExpired;

  assert.throws(() => validateIndexV3(index, now), error => error.code === 'REPO_EXPIRED');
  const parsed = parseIndexV3(index, now);
  assert.equal(parsed.repoStates.get(mfg).status, 'stale');
  assert.equal(parsed.repoStates.get(mfg).error, 'expired');
  assert.equal(parsed.repoStates.get(mfg).checkedAt, isoExpired);
  assert.equal(parsed.repos.get(mfg).length, 1);

  const c = createClient(t, async url => {
    assert.equal(url, v3Feed);
    return Response.json(index, {headers: {etag: '"mixed-ttl"'}});
  }, undefined, [localPkg]);
  const res = await c.check();
  assert.equal(res.indexSchema, 3);
  assert.equal(res.indexProblem, undefined);
  assert.equal(res.lastCompleteAt, isoExpired);
  assert.equal(res.repositoryChecks[mfg].completeAt, isoExpired);
  assert.equal(res.repositoryChecks[mfg].at, isoExpired);
  assert.equal(res.repositoryChecks[mfg].coverage, 'partial');
  assert.ok(res.candidates.filter(r => r.repo === mfg).every(r => r.stale));
  assert.ok(res.candidates.filter(r => r.repo !== mfg).every(r => !r.stale));
  assert.deepEqual(res.unavailableRepos, [mfg]);
  assert.ok(res.errors.some(e => e.provider === 'mfg' && /24/.test(e.message)));
  assert.deepEqual(res.withdrawn, []);
  assert.deepEqual(res.freshAdditions, []);
  assert.equal(c.readIndex().indexEtag, undefined);

  // Generator retains >24h valid history from both ok and stale previous entries as stale
  const prev = await buildIndexV3(makeUpstream(isoNow).read, {now: () => now});
  prev.repos[mfg].status = 'ok';
  prev.repos[mfg].checkedAt = isoExpired;
  prev.repos[optionalRepository].status = 'stale';
  prev.repos[optionalRepository].checkedAt = isoOlderStale;
  prev.repos[optionalRepository].error = 'http_503';

  const rebuilt = await buildIndexV3(
    makeUpstream(isoNow, {
      overrides: new Map([
        [mfgUrl, () => new Response(null, {status: 503})],
        [payloadsUrl, () => new Response(null, {status: 503})],
      ]),
    }).read,
    {previous: prev, now: () => now}
  );
  assert.equal(rebuilt.repos[mfg].status, 'stale');
  assert.equal(rebuilt.repos[mfg].checkedAt, isoExpired);
  assert.equal(rebuilt.repos[mfg].error, 'http_503');
  assert.equal(rebuilt.repos[mfg].rows.length, 1);
  assert.equal(rebuilt.repos[optionalRepository].status, 'stale');
  assert.equal(rebuilt.repos[optionalRepository].checkedAt, isoOlderStale);
  assert.equal(rebuilt.repos[optionalRepository].error, 'http_503');
  assert.equal(rebuilt.repos[optionalRepository].rows.length, 1);
  assert.doesNotThrow(() => validateIndexV3(rebuilt, now));
});

test('advancing clock past a single repo TTL while the v3 envelope stays fresh blocks 304/offline reuse without altering recorded times', async t => {
  const base = Date.parse('2026-12-23T00:00:00.000Z');
  let clock = base;
  t.mock.method(Date, 'now', () => clock);

  const isoBase = new Date(base).toISOString();
  const isoNearExpiry = new Date(base - 23 * 3600_000).toISOString();
  const localPkg = {id: 'local-opti', component: 'optiscaler', files: [{rel: 'optiscaler-nr-0.10.16-base-123456abcdef.zip', sha256: digestA}]};

  const snapshot = await buildIndexV3(makeUpstream(isoBase).read, {now: () => base});
  snapshot.repos[optionalRepository].checkedAt = isoNearExpiry;
  assert.doesNotThrow(() => validateIndexV3(snapshot, base));

  let mode = 'fresh';
  const calls = [];
  const c = createClient(t, async (url, options) => {
    calls.push({url, ifNoneMatch: options.headers['If-None-Match']});
    if (url !== v3Feed) return new Response(null, {status: 503});
    if (mode === 'fresh') return Response.json(snapshot, {headers: {etag: '"v3-fresh"'}});
    if (mode === 'force-304') return new Response(null, {status: 304});
    if (mode === 'race-304') {
      clock = base + 2 * 3600_000;
      return new Response(null, {status: 304});
    }
    if (mode === 'same-200') return Response.json(snapshot, {headers: {etag: '"v3-fresh"'}});
    throw Error('offline');
  }, undefined, [localPkg]);

  // At T = 0: both envelope and repo are fresh
  const initial = await c.check();
  assert.equal(initial.errors.length, 0);
  assert.equal(initial.unavailableRepos, undefined);
  assert.equal(initial.repositoryChecks[optionalRepository].completeAt, isoNearExpiry);
  assert.equal(c.readIndex().indexEtag, '"v3-fresh"');

  // Race: request starts while still fresh (23h old), server replies 304 after clock crosses 24h (25h old)
  seed(c, {nextCheckAt: 0, indexCheckedAt: 0, apiNextCheckAt: base + 12 * 3600_000});
  mode = 'race-304';
  const raced = await c.check();
  assert.equal(raced.indexProblem, undefined);
  assert.equal(raced.indexUnavailable, undefined);
  assert.equal(raced.repositoryChecks[optionalRepository].completeAt, isoNearExpiry);
  assert.equal(raced.repositoryChecks[mfg].completeAt, isoBase);
  assert.equal(raced.checkedAt, initial.checkedAt);
  assert.ok(raced.candidates.filter(r => r.repo === optionalRepository).every(r => r.stale));
  assert.ok(raced.candidates.filter(r => r.repo === mfg).every(r => !r.stale));
  assert.deepEqual(raced.unavailableRepos, [optionalRepository]);
  assert.ok(raced.errors.some(e => e.provider === 'optiscaler-presr' && /24/.test(e.message)));
  assert.deepEqual(raced.withdrawn, []);

  // Offline status() at T + 2h (envelope only 2h old, repo 25h old)
  const offlineStatus = c.status();
  assert.equal(offlineStatus.indexProblem, undefined);
  assert.equal(offlineStatus.repositoryChecks[optionalRepository].completeAt, isoNearExpiry);
  assert.equal(offlineStatus.repositoryChecks[mfg].completeAt, isoBase);
  assert.ok(offlineStatus.candidates.filter(r => r.repo === optionalRepository).every(r => r.stale));
  assert.ok(offlineStatus.candidates.filter(r => r.repo === mfg).every(r => !r.stale));
  assert.deepEqual(offlineStatus.unavailableRepos, [optionalRepository]);
  assert.equal(offlineStatus.optionalSourceStaleCount, 2);
  assert.deepEqual(offlineStatus.withdrawn, []);

  // Subsequent forced 304 must NOT send If-None-Match or restore freshness
  calls.length = 0;
  seed(c, {nextCheckAt: 0, indexCheckedAt: 0, apiNextCheckAt: base + 12 * 3600_000});
  mode = 'force-304';
  const afterForce304 = await c.check();
  assert.equal(calls[0].url, v3Feed);
  assert.equal(calls[0].ifNoneMatch, undefined);
  assert.equal(afterForce304.repositoryChecks[optionalRepository].completeAt, isoNearExpiry);
  assert.ok(afterForce304.candidates.filter(r => r.repo === optionalRepository).every(r => r.stale));

  // Subsequent 200 with unchanged JSON downgrades only the expired repo and clears ETag
  seed(c, {nextCheckAt: 0, indexCheckedAt: 0, apiNextCheckAt: base + 12 * 3600_000});
  mode = 'same-200';
  const after200 = await c.check();
  assert.equal(after200.indexProblem, undefined);
  assert.equal(after200.repositoryChecks[optionalRepository].completeAt, isoNearExpiry);
  assert.equal(after200.repositoryChecks[optionalRepository].at, isoNearExpiry);
  assert.equal(after200.repositoryChecks[mfg].completeAt, isoBase);
  assert.ok(after200.candidates.filter(r => r.repo === optionalRepository).every(r => r.stale));
  assert.ok(after200.candidates.filter(r => r.repo === mfg).every(r => !r.stale));
  assert.equal(after200.optionalSourceStaleCount, 2);
  assert.deepEqual(after200.unavailableRepos, [optionalRepository]);
  assert.deepEqual(after200.withdrawn, []);
  assert.deepEqual(after200.freshAdditions, []);
  assert.equal(c.readIndex().indexEtag, undefined);
});

test('partial direct check merged with v3 uses the repo checkedAt as completeAt, never the envelope or current time', async t => {
  const now = Date.parse('2026-12-23T12:00:00.000Z');
  t.mock.method(Date, 'now', () => now);
  const envelopeAt = new Date(now - 5 * 60_000).toISOString();
  const repoRealAt = new Date(now - 10 * 3600_000).toISOString();

  const snapshot = await buildIndexV3(makeUpstream(repoRealAt).read, {now: () => Date.parse(repoRealAt)});
  snapshot.generatedAt = envelopeAt;
  assert.doesNotThrow(() => validateIndexV3(snapshot, now));

  const fresh = makeMfgRelease('v2.0', 77, digestB, new Date(now).toISOString());
  const c = createClient(t, async url => {
    if (url === endpoint(mfg)) return Response.json([fresh], {headers: {link: `<${endpoint(mfg)}&page=2>; rel="next"`}});
    if (url === v3Feed) return Response.json(snapshot);
    return new Response(null, {status: 503});
  }, credential);

  const res = await c.check();
  assert.equal(res.versionSource, 'mixed');
  assert.equal(res.repositoryChecks[mfg].coverage, 'partial');
  assert.equal(res.repositoryChecks[mfg].completeAt, repoRealAt);
  assert.notEqual(res.repositoryChecks[mfg].completeAt, envelopeAt);
  assert.notEqual(res.repositoryChecks[mfg].completeAt, res.checkedAt);
  assert.deepEqual(res.candidates.filter(r => r.provider === 'mfg').map(r => r.tag), ['v2.0', 'v1.0']);
  assert.equal(c.readIndex().indexEtag, undefined);

  // If the repo inside v3 is expired (>24h), partial direct check must NOT merge it or borrow its timestamp
  const expiredSnapshot = structuredClone(snapshot);
  const expiredRepoAt = new Date(now - 1630 * 60_000).toISOString();
  expiredSnapshot.repos[mfg].checkedAt = expiredRepoAt;
  const expiredClient = createClient(t, async url => {
    if (url === endpoint(mfg)) return Response.json([fresh], {headers: {link: `<${endpoint(mfg)}&page=2>; rel="next"`}});
    if (url === v3Feed) return Response.json(expiredSnapshot);
    return new Response(null, {status: 503});
  }, credential);
  const expiredRes = await expiredClient.check();
  assert.equal(expiredRes.repositoryChecks[mfg].coverage, 'partial');
  assert.equal(expiredRes.repositoryChecks[mfg].completeAt, undefined);
  assert.deepEqual(expiredRes.candidates.filter(r => r.provider === 'mfg').map(r => r.tag), ['v2.0']);
});
