'use strict';
const fs = require('node:fs');
const {
  SCHEMA_VERSION,
  activeRepositories,
  endpointV3,
  compactReleaseV3,
  validateRepoRowsV3,
  validateRepoEntryV3,
  validateIndexV3,
  MAX_BYTES,
} = require('../src/core/component-index-v3');
const {PROVIDERS} = require('../src/core/component-definitions');
const {githubReader} = require('./build-component-index.cjs');

function classifyError(error) {
  const message = String(error?.message || '');
  const http = /\bHTTP\s+(\d{3})\b/i.exec(message);
  if (http) return 'http_' + http[1];
  if (error?.name === 'TimeoutError' || /timeout|ETIMEDOUT/i.test(message)) return 'timeout';
  if (/budget/i.test(message)) return 'budget';
  if (error instanceof SyntaxError || /invalid|unexpected|duplicate/i.test(message)) return 'invalid';
  if (/incomplete|page/i.test(message)) return 'incomplete';
  if (/empty/i.test(message)) return 'empty';
  if (/unavailable/i.test(message)) return 'unavailable';
  if (error instanceof TypeError || /ECONNRESET|EAI_AGAIN/i.test(error?.code || '')) return 'network';
  return 'error';
}

async function releaseRowsV3(repo, keys, read) {
  const single = !!PROVIDERS[keys[0]].releaseTag;
  const rows = [];
  const seenTags = new Set();
  for (let page = 1; ; page++) {
    if (page > 100) throw Error('Unexpected page count for ' + repo);
    const response = await read(endpointV3(repo) + (page === 1 ? '' : '&page=' + page));
    if (!response.ok) {
      await response.body?.cancel?.();
      throw Error(Number.isInteger(response.status)
        ? 'Component metadata HTTP ' + response.status
        : 'Release metadata unavailable for ' + repo);
    }
    const data = await response.json();
    const list = single ? [data] : data;
    if (!Array.isArray(list)) throw Error('Invalid releases for ' + repo);
    for (const row of list) {
      if (row?.draft) continue;
      const compact = compactReleaseV3(repo, row);
      const tag = PROVIDERS[keys[0]].versionTag ? compact.name : compact.tag_name;
      if (seenTags.has(tag)) throw Error('Incomplete duplicate tag for ' + repo);
      seenTags.add(tag);
      rows.push(compact);
    }
    const next = /<([^>]+)>;\s*rel="next"/i.exec(response.headers.get('link') || '');
    if (!next) break;
    if (single || Number(new URL(next[1]).searchParams.get('page')) !== page + 1) {
      throw Error('Incomplete releases for ' + repo);
    }
  }
  if (!rows.length) throw Error('Empty releases for ' + repo);
  return rows;
}

function loadPreviousRepo(repo, previous, now) {
  const entry = previous?.repos?.[repo];
  if (!entry || entry.status === 'missing') return null;
  try {
    const validated = validateRepoEntryV3(repo, entry, {
      now,
      generatedAtMs: now + 300000,
      reconstructUrls: false,
      enforceOkMaxAge: false,
    });
    return validated.rows.length > 0 ? validated : null;
  } catch {
    return null;
  }
}

async function buildIndexV3(read = githubReader(), {previous = null, now = Date.now} = {}) {
  const repos = {};
  let usable = 0;
  for (const [repo, keys] of activeRepositories) {
    const attemptAt = new Date(now()).toISOString();
    try {
      const rawRows = await releaseRowsV3(repo, keys, read);
      const rows = validateRepoRowsV3(repo, rawRows, {reconstructUrls: false});
      repos[repo] = {
        status: 'ok',
        checkedAt: attemptAt,
        rows,
      };
      usable++;
      console.log(repo, rows.length);
    } catch (error) {
      const code = classifyError(error);
      const prior = loadPreviousRepo(repo, previous, now());
      if (prior) {
        repos[repo] = {
          status: 'stale',
          checkedAt: prior.checkedAt,
          lastAttemptAt: attemptAt,
          error: code,
          rows: prior.rows,
        };
        usable++;
        console.warn('Retained stale repository:', repo, code, prior.checkedAt);
      } else {
        repos[repo] = {
          status: 'missing',
          lastAttemptAt: attemptAt,
          error: code,
          rows: [],
        };
        console.warn('Missing repository:', repo, code);
      }
    }
  }
  if (!usable) throw Error('No valid active repositories in v3 component index');
  const generatedAtMs = now();
  const index = {
    schema: SCHEMA_VERSION,
    generatedAt: new Date(generatedAtMs).toISOString(),
    repos,
  };
  validateIndexV3(index, generatedAtMs);
  if (Buffer.byteLength(JSON.stringify(index)) > MAX_BYTES) {
    throw Error('Public component index v3 is too large');
  }
  return index;
}

function readPreviousFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    console.warn('Ignoring unreadable previous v3 index:', filePath);
    return null;
  }
}

module.exports = {buildIndexV3, releaseRowsV3, classifyError};

if (require.main === module) {
  const outputPath = process.argv[2] || 'versions-v3.json';
  const previous = readPreviousFile(process.argv[3]);
  buildIndexV3(githubReader(), {previous})
    .then(index => {
      fs.writeFileSync(outputPath, JSON.stringify(index));
    })
    .catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
