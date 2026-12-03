'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function componentRecordPath(root, dir) {
  const resolved = path.resolve(dir);
  const filename = key => path.join(root, crypto.createHash('sha256').update(key).digest('hex') + '.json');
  const legacy = filename(resolved.toLowerCase());
  if (process.platform === 'win32') return legacy;
  // A prefix keeps even an all-lowercase directory out of the legacy namespace.
  const current = filename('posix\0' + resolved);
  if (fs.existsSync(current)) return current;
  try {
    const owner = JSON.parse(fs.readFileSync(legacy, 'utf8'))?.dir;
    // Only bypass a legacy record if it can be attributed to a case-distinct sibling.
    // Otherwise its normal reader must still report corruption or enforce its lock.
    if (typeof owner !== 'string' || !path.isAbsolute(owner)) return legacy;
    const previous = path.resolve(owner);
    if (previous === resolved || previous.toLowerCase() !== resolved.toLowerCase()) return legacy;
  } catch (error) { if (error.code !== 'ENOENT') return legacy; }
  return current;
}

module.exports = { componentRecordPath };
