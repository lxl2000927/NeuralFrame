'use strict';

const path = require('node:path');

// The legacy filter suite always captures its layouts. Other captures are opt-in.
// Keep diagnostics separate from the files used to build the desktop installer.
function qaOutput(env = process.env) {
  const root = env.NEURALFRAME_QA_OUT || undefined;
  return {
    filters: path.join(root || path.resolve(__dirname, '../../qa-output'), 'ui-tests'),
    glass: env.NEURALFRAME_GLASS_QA_OUT ?? (root && path.join(root, 'glass')),
    motion: env.NEURALFRAME_MOTION_SHOTS ?? (root && path.join(root, 'motion')),
  };
}

module.exports = { qaOutput };
