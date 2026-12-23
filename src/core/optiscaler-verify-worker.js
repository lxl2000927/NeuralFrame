'use strict';
const fs = require('node:fs');
const {workerData, parentPort} = require('node:worker_threads');
const {validatePayload} = require('./optiscaler');
const {cached} = require('./runtime-components');
const {safePath} = require('./file-journal');
const proof = require('./cache-proof');
const {base,release,mode} = workerData;
function assertIndependentPrivateFiles(root, rel) {
  const companion = rel.layout?.streamline;
  if (!companion || companion.embedded) return;
  if (!Array.isArray(companion.files) || !companion.files.length)
    throw Error('私有运行库清单无效');
  for (const file of companion.files) {
    const stat = fs.lstatSync(safePath(root, file.path));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1)
      throw Error('私有运行库或许可文件不能为共享链接：' + file.path);
  }
}
function verify() {
  if (mode === 'archive') return cached(base+'.zip',release.sha256);
  const expected = release.layout.files;
  if (mode === 'cache' && (!cached(base+'.zip',release.sha256) || !proof.valid(base,release.sha256,expected))) return false;
  if (!expected) validatePayload(base,release);
  assertIndependentPrivateFiles(base,release);
  if (mode === 'prepare') proof.save(base,release.sha256,expected);
  return true;
}
try { parentPort.postMessage({valid:verify()}); }
catch (error) { parentPort.postMessage(mode==='cache' ? {valid:false} : {error:error.message}); }
