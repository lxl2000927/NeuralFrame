'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const waitForSetup = require('../src/core/setup-process');

function installer(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  return Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: new EventEmitter(), kill: t.mock.fn()
  });
}

test('completed setup releases the deadline and keeps a bounded diagnostic tail', async t => {
  const child = installer(t);
  const result = waitForSetup(child);
  child.stdout.emit('data', Buffer.alloc(80000, 65));
  child.stderr.emit('data', 'final detail');
  child.emit('close', 1);
  const {code, output} = await result;
  assert.equal(code, 1);
  assert.equal(output.length, 65536);
  assert.ok(output.endsWith('final detail'));
  t.mock.timers.tick(120000);
  assert.equal(child.kill.mock.callCount(), 0);
});

test('a failed launch keeps the original error even if close follows it', async t => {
  const child = installer(t);
  const result = waitForSetup(child);
  child.emit('error', Error('launch failed'));
  child.emit('close', null);
  assert.deepEqual(await result, {code:-1, output:'launch failed'});
  t.mock.timers.tick(120000);
  assert.equal(child.kill.mock.callCount(), 0);
});

test('the timeout stops a stalled installer once', async t => {
  const child = installer(t);
  const result = waitForSetup(child);
  t.mock.timers.tick(120000);
  assert.equal(child.kill.mock.callCount(), 1);
  child.emit('close', null);
  await result;
});
