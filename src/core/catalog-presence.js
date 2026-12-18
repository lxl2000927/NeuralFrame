'use strict';
const fs = require('node:fs');
const path = require('node:path');

function validMember(rel) {
  return typeof rel === 'string' && !!rel && !path.isAbsolute(rel) &&
    !rel.split(/[\\/]/).some(part => !part || part === '..' || part === '.' || /[:<>"|?*]/.test(part));
}

// Only for one read-only listing. Never authorizes a write, reuse or install.
// Do not follow reparse points. Check each directory once and each file once.
function catalogPresence(directory) {
  const root = path.resolve(directory);
  const parents = new Map();
  function isDirectory(dir) {
    if (parents.has(dir)) return parents.get(dir);
    const parent = path.dirname(dir);
    const inside = dir === root || (parent !== dir && isDirectory(parent));
    let available = false;
    if (inside) {
      try { available = !!fs.lstatSync(dir, {throwIfNoEntry:false})?.isDirectory(); }
      catch { /* An unavailable volume is not usable for this listing. */ }
    }
    parents.set(dir, available);
    return available;
  }
  return (base, rel, size) => {
    if (!validMember(rel)) return false;
    const target = path.resolve(base, rel);
    if (!isDirectory(path.dirname(target))) return false;
    try {
      const stat = fs.lstatSync(target, {throwIfNoEntry:false});
      return !!stat?.isFile() && (size == null || stat.size === size);
    } catch { return false; }
  };
}

module.exports = {catalogPresence, validMember};
