'use strict';
const path = require('node:path');
const fs = require('node:fs');

function pathKey(file) {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

// Older Linux records folded path case. Reuse one only if its original key
// identifies exactly one spelling on the mounted filesystem.
function hasUniquePathSpelling(file) {
  if (process.platform === 'win32') return true;
  const target = path.resolve(file);
  let parent = path.parse(target).root;
  try {
    for (const name of target.slice(parent.length).split(path.sep).filter(Boolean)) {
      const matches = fs.readdirSync(parent).filter(entry => entry.toLowerCase() === name.toLowerCase());
      if (matches.length !== 1 || matches[0] !== name) return false;
      parent = path.join(parent, name);
    }
    return true;
  } catch { return false; }
}

module.exports = { pathKey, hasUniquePathSpelling };
