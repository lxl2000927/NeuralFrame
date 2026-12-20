import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { qaOutput } from './fixtures/qa-output.cjs';

test('optional captures stay off by default', () => {
  assert.deepEqual(qaOutput({}), {
    glass: undefined,
    motion: undefined,
  });
});

test('one QA output root groups screenshots, with per-suite overrides taking precedence', () => {
  const root = path.join('local runs', '中文样本');
  const env = { NEURALFRAME_QA_OUT: root };
  assert.deepEqual(qaOutput(env), {
    glass: path.join(root, 'glass'),
    motion: path.join(root, 'motion'),
  });
  const overrides = { ...env, NEURALFRAME_GLASS_QA_OUT: 'other', NEURALFRAME_MOTION_SHOTS: '' };
  assert.equal(qaOutput(overrides).glass, 'other');
  assert.equal(qaOutput(overrides).motion, '');
  assert.equal(qaOutput({ NEURALFRAME_MOTION_SHOTS: 'frames' }).motion, 'frames');
});
