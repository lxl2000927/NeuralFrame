'use strict';
const {workerData, parentPort} = require('node:worker_threads');
const {releaseFor,validatePayload} = require('./optiscaler');
const {cached} = require('./runtime-components');
const proof = require('./cache-proof');
const {base,version,mode} = workerData;
const release = releaseFor(version);
function verify() {
  if (mode === 'archive') return cached(base+'.zip',release.sha256);
  if (mode === 'cache' && (!cached(base+'.zip',release.sha256) || !proof.valid(base,release.sha256))) return false;
  validatePayload(base,release);
  if (mode === 'prepare') proof.save(base,release.sha256);
  return true;
}
try { parentPort.postMessage({valid:verify()}); }
catch (error) { parentPort.postMessage(mode==='cache' ? {valid:false} : {error:error.message}); }
