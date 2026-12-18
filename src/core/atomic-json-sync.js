'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const preview = require('./preview-fs');

// Use the caller's filesystem so that previews stay in memory. An exclusive
// open establishes ownership before we write to or remove a temporary file.
module.exports = function atomicJsonSync(fs, file, value, {mode, space, flush = false} = {}) {
  const json = JSON.stringify(value, null, space);
  fs.mkdirSync(path.dirname(file), {recursive:true});
  if (fs === preview.fs && preview.active()) return fs.writeFileSync(file, json, 'utf8');
  const temp = file + '.' + randomUUID() + '.tmp';
  const fd = fs.openSync(temp, 'wx', mode);
  try {
    try {
      fs.writeFileSync(fd, json, 'utf8');
      if (flush) fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    throw error;
  }
};
