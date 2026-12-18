'use strict';
const {workerData, parentPort} = require('node:worker_threads');
const {validatePayload} = require('./optiscaler');
const {cached} = require('./runtime-components');
const proof = require('./cache-proof');
const {base,release,mode} = workerData;
function verify() {
  if (mode === 'archive') return cached(base+'.zip',release.sha256);
  const expected = release.layout.files;
  if (mode === 'cache' && (!cached(base+'.zip',release.sha256) || !proof.valid(base,release.sha256,expected))) return false;
  if (!expected) validatePayload(base,release);
  if (mode === 'prepare') proof.save(base,release.sha256,expected);
  return true;
}
try { parentPort.postMessage({valid:verify()}); }
catch (error) { parentPort.postMessage(mode==='cache' ? {valid:false} : {error:error.message}); }
