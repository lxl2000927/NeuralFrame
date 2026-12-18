'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

// Exercise each real route with a failing scratch file in the intended folder.
// Do not change Windows ACLs or lock a user's executable.
async function assertDeniedTarget(t, dir, target, run) {
  const names = () => fs.readdirSync(dir, {recursive:true}).sort();
  const before = names(), open = fs.openSync;
  let attempts = 0;
  const mock = t.mock.method(fs,'openSync',(file, flags, ...args) => {
    if (flags === 'wx' && path.dirname(file) === target && path.basename(file).startsWith('.dlss5_write_test_')) {
      attempts++;
      throw Object.assign(Error('fixture: directory not writable'), {code:'EACCES'});
    }
    return open(file,flags,...args);
  });
  try {
    const {preview} = await run();
    assert.equal(attempts,0);
    assert.deepEqual(names(),before);
    assert.ok(preview?.token);
    const failure = await run(preview.token).catch(error => error);
    assert.equal(attempts,1);
    assert.equal(failure.code,'errNoWriteAccess');
    assert.equal(failure.outcome,'notStarted');
    assert.equal(failure.issues[0].rel,path.relative(dir,target) || '.');
    assert.deepEqual(names(),before);
  } finally { mock.mock.restore(); }
}

module.exports = {assertDeniedTarget};
