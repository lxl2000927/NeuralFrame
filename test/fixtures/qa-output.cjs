'use strict';

const path = require('node:path');

// Optional screenshot captures stay opt-in and separate from installer inputs.
function qaOutput(env = process.env) {
  const root = env.NEURALFRAME_QA_OUT || undefined;
  return {
    glass: env.NEURALFRAME_GLASS_QA_OUT ?? (root && path.join(root, 'glass')),
    motion: env.NEURALFRAME_MOTION_SHOTS ?? (root && path.join(root, 'motion')),
  };
}

module.exports = { qaOutput };
