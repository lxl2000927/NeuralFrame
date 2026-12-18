'use strict';
// Browsing-only PE symbol results. Directory discovery still runs on every
// scan; install/preview processes never enable this cache.
const fs = require('node:fs'), path = require('node:path');
const { atomicJson } = require('./file-journal');
let current = null;
let writing = Promise.resolve();
const limit = 512;

function configure(file) {
  if (!file) { current = null; return; }
  if (current?.file === file) return;
  current = {file, entries:new Map(), dirty:false, pending:null};
  try {
    if (fs.statSync(file).size > 4 * 1024 * 1024) return;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.schema === 1 && Array.isArray(data.entries)) {
      current.entries = new Map(data.entries.filter(row => Array.isArray(row) && row.length === 2 &&
        typeof row[0] === 'string' && typeof row[1]?.stamp === 'string' &&
        Array.isArray(row[1]?.found) && row[1].found.every(value => typeof value === 'string')).slice(-limit));
    }
  } catch { /* A missing or invalid browsing cache simply triggers a fresh read. */ }
}
function stamp(file) {
  const s = fs.statSync(file);
  if (!s.isFile()) return null;
  return [s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');
}
function probe(file, markers) {
  if (!current) return null;
  try {
    const key = JSON.stringify([path.resolve(file), markers]), version = stamp(file);
    if (!version) return null;
    const cached = current.entries.get(key);
    return {key, stamp:version, cache:current, found:cached?.stamp === version ? new Set(cached.found.filter(m => markers.includes(m))) : null};
  } catch { return null; }
}
function remember(file, record, found) {
  if (!current || record?.cache !== current) return;
  try {
    if (stamp(file) !== record.stamp) return;
    const {entries} = current;
    entries.delete(record.key);
    entries.set(record.key,{stamp:record.stamp,found:[...found]});
    if (entries.size > limit) entries.delete(entries.keys().next().value);
    current.dirty = true;
  } catch { /* File was replaced during the read. */ }
}
async function flush() {
  const cache = current;
  if (!cache || cache.pending || !cache.dirty) return cache?.pending;
  // The worker can finish several scans during one disk write. Keep only one
  // writer per profile and snapshot the latest results when it is ready.
  cache.pending = writing = writing.then(async () => {
    try {
      while (cache.dirty) {
        cache.dirty = false;
        await atomicJson(cache.file, {schema:1, entries:[...cache.entries]});
      }
    } catch {
      cache.dirty = true; // Retry on a later flush without blocking browsing.
    } finally { cache.pending = null; }
  });
  return cache.pending;
}
module.exports = {configure,probe,remember,flush};
