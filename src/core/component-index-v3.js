'use strict';
// Independent v3 public component index schema, compaction, and validation.
// Only active client channels are included; legacy v1/v2 remain separate in component-index.js.
const {DEFINITIONS, PROVIDERS} = require('./component-definitions');
const {endpoint, MAX_BYTES, MAX_AGE} = require('./component-index');

const SCHEMA_VERSION = 3;
const INDEX_BRANCH = 'component-index-v3';
const INDEX_FILE = 'versions-v3.json';
const REPO_STATUSES = new Set(['ok', 'stale', 'missing']);
const ERROR_CODE_PATTERN = /^[a-z0-9_.:-]{1,64}$/i;

const activeProviders = new Set(
  Object.values(DEFINITIONS)
    .flatMap(def => [def.online, ...(def.additionalOnline || [])])
    .filter(Boolean)
);

const activeRepositories = new Map();
for (const [key, def] of Object.entries(PROVIDERS)) {
  if (!activeProviders.has(key)) continue;
  if (!activeRepositories.has(def.repo)) activeRepositories.set(def.repo, []);
  activeRepositories.get(def.repo).push(key);
}

function check(ok, message = 'Invalid public component index v3') {
  if (!ok) throw Error(message);
}

function validTag(tag) {
  return typeof tag === 'string' && tag.length > 0 && tag.length <= 256 &&
    !/[\x00-\x1f\x7f\\]/.test(tag) && tag.split('/').every(p => p && p !== '.' && p !== '..');
}

function timestamp(value) {
  check(typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)));
  return value;
}

const validId = n => Number.isSafeInteger(n) && n > 0;
const validFileName = name => typeof name === 'string' && name.length > 0 && name.length <= 255 && !/[\x00-\x1f\x7f\\/]/.test(name);
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function matchesV3(repo, name) {
  const keys = activeRepositories.get(repo);
  return !!keys && keys.some(key => PROVIDERS[key].asset?.test(name));
}

function assetUrl(repo, tag, name) {
  return 'https://github.com/' + repo + '/releases/download/' + encodeURIComponent(tag) + '/' + encodeURIComponent(name);
}

function endpointV3(repo) {
  check(activeRepositories.has(repo), 'Unknown active repository: ' + repo);
  return endpoint(repo);
}

function compactReleaseV3(repo, row) {
  const keys = activeRepositories.get(repo);
  check(keys, 'Unknown active repository: ' + repo);
  const def = PROVIDERS[keys[0]];
  if (def.versionTag) return {name: row.name};
  check(!row.draft && Array.isArray(row.assets));
  const assets = [];
  for (const a of row.assets) {
    check(validFileName(a.name));
    if (!matchesV3(repo, a.name)) continue;
    const url = new URL(a.browser_download_url);
    check(url.origin === 'https://github.com' && !url.username && !url.password && !url.search && !url.hash &&
      decodeURIComponent(url.pathname) === '/' + repo + '/releases/download/' + row.tag_name + '/' + a.name);
    assets.push({id: a.id, name: a.name, size: a.size, digest: a.digest ?? null, created_at: a.created_at});
  }
  return {
    id: row.id,
    tag_name: row.tag_name,
    prerelease: row.prerelease,
    published_at: row.published_at,
    hasAssets: row.assets.length > 0,
    assets,
  };
}

function validateRepoRowsV3(repo, rows, {reconstructUrls = true} = {}) {
  const keys = activeRepositories.get(repo);
  check(keys, 'Unknown active repository: ' + repo);
  const def = PROVIDERS[keys[0]];
  check(Array.isArray(rows) && rows.length > 0 && rows.length <= 10000);
  if (def.releaseTag) check(rows.length === 1 && rows[0]?.tag_name === def.releaseTag);
  const seen = new Set();
  return rows.map(row => {
    check(isPlainObject(row));
    const tag = def.versionTag ? row.name : row.tag_name;
    check(validTag(tag) && !seen.has(tag));
    seen.add(tag);
    if (def.versionTag) return {name: tag};
    check(validId(row.id) && typeof row.prerelease === 'boolean' && typeof row.hasAssets === 'boolean' &&
      Array.isArray(row.assets) && (row.hasAssets || !row.assets.length));
    const names = new Set();
    const assets = row.assets.map(a => {
      check(isPlainObject(a));
      check(validId(a.id) && validFileName(a.name) && matchesV3(repo, a.name) && !names.has(a.name) &&
        Number.isSafeInteger(a.size) && a.size > 0 &&
        (a.digest === null || typeof a.digest === 'string' && /^sha256:[a-f0-9]{64}$/i.test(a.digest)));
      names.add(a.name);
      const compact = {id: a.id, name: a.name, size: a.size, digest: a.digest, created_at: timestamp(a.created_at)};
      return reconstructUrls ? {...compact, browser_download_url: assetUrl(repo, tag, a.name)} : compact;
    });
    return {
      id: row.id,
      tag_name: tag,
      prerelease: row.prerelease,
      published_at: timestamp(row.published_at),
      hasAssets: row.hasAssets,
      assets,
    };
  });
}

function validateRepoEntryV3(repo, entry, {now = Date.now(), generatedAtMs = now + 300000, reconstructUrls = true, enforceOkMaxAge = false} = {}) {
  check(isPlainObject(entry) && REPO_STATUSES.has(entry.status));
  const status = entry.status;
  const maxAllowed = Math.min(now + 300000, generatedAtMs + 300000);
  const error = entry.error;
  if (error !== undefined) {
    check(typeof error === 'string' && ERROR_CODE_PATTERN.test(error));
  }
  const lastAttemptAt = entry.lastAttemptAt;
  if (lastAttemptAt !== undefined) {
    const attemptMs = Date.parse(timestamp(lastAttemptAt));
    check(attemptMs <= maxAllowed);
  }
  if (status === 'missing') {
    check(entry.checkedAt === undefined);
    check(Array.isArray(entry.rows) && entry.rows.length === 0);
    return {
      status,
      ...(lastAttemptAt !== undefined && {lastAttemptAt}),
      ...(error !== undefined && {error}),
      rows: [],
    };
  }
  const checkedAt = timestamp(entry.checkedAt);
  const checkedAtMs = Date.parse(checkedAt);
  check(checkedAtMs <= maxAllowed);
  if (status === 'ok' && enforceOkMaxAge && checkedAtMs < now - MAX_AGE) {
    throw Object.assign(Error('Expired repository in v3 index: ' + repo), {code: 'REPO_EXPIRED'});
  }
  const rows = validateRepoRowsV3(repo, entry.rows, {reconstructUrls});
  return {
    status,
    checkedAt,
    ...(lastAttemptAt !== undefined && {lastAttemptAt}),
    ...(error !== undefined && {error}),
    rows,
  };
}

function validateEnvelopeV3(data, now = Date.now()) {
  check(isPlainObject(data) && data.schema === SCHEMA_VERSION && isPlainObject(data.repos));
  check(data.pointers === undefined);
  const generatedAt = timestamp(data.generatedAt);
  const generatedAtMs = Date.parse(generatedAt);
  check(generatedAtMs <= now + 300000);
  if (generatedAtMs < now - MAX_AGE) {
    throw Object.assign(Error('Invalid public component index v3'), {code: 'INDEX_EXPIRED'});
  }
  return {generatedAt, generatedAtMs};
}

// Strict validator used before publishing v3. Rejects unexpected repos, retired assets,
// invalid entries, expired timestamps, or a completely empty snapshot.
function validateIndexV3(data, now = Date.now()) {
  const {generatedAt, generatedAtMs} = validateEnvelopeV3(data, now);
  for (const key of Object.keys(data.repos)) {
    check(activeRepositories.has(key), 'Unexpected repository in v3 index: ' + key);
  }
  const repos = new Map();
  const repoStates = new Map();
  let usable = 0;
  for (const repo of activeRepositories.keys()) {
    check(Object.hasOwn(data.repos, repo), 'Missing repository in v3 index: ' + repo);
    const entry = validateRepoEntryV3(repo, data.repos[repo], {now, generatedAtMs, reconstructUrls: true, enforceOkMaxAge: true});
    repoStates.set(repo, {
      status: entry.status,
      checkedAt: entry.checkedAt,
      lastAttemptAt: entry.lastAttemptAt,
      error: entry.error,
    });
    if (entry.rows.length > 0) {
      repos.set(repo, entry.rows);
      usable++;
    }
  }
  check(usable > 0, 'No usable repositories in v3 index');
  return {schema: SCHEMA_VERSION, repos, repoStates, generatedAt};
}

// Per-repository isolated parser used by the desktop client. A corrupted, retired, or
// missing repository entry is isolated without discarding healthy independent repositories.
function parseIndexV3(data, now = Date.now()) {
  const {generatedAt, generatedAtMs} = validateEnvelopeV3(data, now);
  const repos = new Map();
  const repoStates = new Map();
  let usable = 0;
  for (const repo of activeRepositories.keys()) {
    if (!Object.hasOwn(data.repos, repo)) {
      repoStates.set(repo, {status: 'missing', error: 'missing'});
      continue;
    }
    try {
      const entry = validateRepoEntryV3(repo, data.repos[repo], {now, generatedAtMs, reconstructUrls: true, enforceOkMaxAge: false});
      const expiredOk = entry.status === 'ok' && Date.parse(entry.checkedAt) < now - MAX_AGE;
      repoStates.set(repo, {
        status: expiredOk ? 'stale' : entry.status,
        checkedAt: entry.checkedAt,
        lastAttemptAt: entry.lastAttemptAt,
        error: expiredOk ? 'expired' : entry.error,
      });
      if (entry.rows.length > 0) {
        repos.set(repo, entry.rows);
        usable++;
      }
    } catch {
      repoStates.set(repo, {status: 'invalid', error: 'invalid'});
    }
  }
  check(usable > 0, 'No usable repositories in v3 index');
  // Re-publishing a stale snapshot must not reset the 24-hour limit. Keep
  // individual stale rows as history only while another source is current.
  if (![...repos.keys()].some(repo => Date.parse(repoStates.get(repo).checkedAt) >= now - MAX_AGE)) {
    throw Object.assign(Error('All repositories in the v3 index have expired'), {code: 'INDEX_EXPIRED'});
  }
  return {schema: SCHEMA_VERSION, repos, repoStates, generatedAt};
}

function indexV3Url(repository) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repository) || repository.endsWith('/..') || repository.endsWith('/.')) return null;
  return 'https://raw.githubusercontent.com/' + repository + '/' + INDEX_BRANCH + '/' + INDEX_FILE;
}

module.exports = {
  SCHEMA_VERSION,
  INDEX_BRANCH,
  INDEX_FILE,
  activeProviders,
  activeRepositories,
  endpointV3,
  matchesV3,
  compactReleaseV3,
  validateRepoRowsV3,
  validateRepoEntryV3,
  validateIndexV3,
  parseIndexV3,
  indexV3Url,
  MAX_BYTES,
  MAX_AGE,
};
