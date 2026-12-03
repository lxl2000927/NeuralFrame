'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {safePath} = require('./file-journal');
const {pathKey} = require('./path-key');

const names = ['dxgi.dll', 'nvngx_dlssnr.dll', 'OptiScaler.ini'];
const isKitFile = file => names.some(name => name.toLowerCase() === path.basename(file).toLowerCase());
const owner = 'RTXManager 燕云套件';
const unverified = 'RTXManager 燕云套件归属记录待核对';
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const inDirectory = (value, dir) => typeof value === 'string' && path.isAbsolute(value) &&
  pathKey(path.dirname(value)) === pathKey(dir);

// The receipt is independent of the main patch manifest. An interrupted install
// still owns its recorded entries, even if the user has since edited the INI.
function readOwners(root, directories) {
  const owners = new Map();
  for (const dir of new Set(directories)) {
    const record = path.join(dir, '.rtx-fg-runtimes', 'yanyun-nr', 'ownership.json');
    try {
      safePath(root, path.relative(root, record));
      const stat = fs.lstatSync(record, {throwIfNoEntry:false});
      if (!stat) continue;
      if (!stat.isFile() || stat.size > 128 * 1024) throw Error();
      const data = JSON.parse(fs.readFileSync(record, 'utf8'));
      if (data.schema !== 1 || data.kind !== 'yanyun-nr' ||
          (data.complete !== undefined && typeof data.complete !== 'boolean') ||
          typeof data.directory !== 'string' || !path.isAbsolute(data.directory) || pathKey(data.directory) !== pathKey(dir) ||
          !inDirectory(data.game, dir) || !/^(wwm|yysls)\.exe$/i.test(path.basename(data.game)) ||
          !Array.isArray(data.entries) || !data.entries.length || data.entries.length > names.length) throw Error();
      const paths = new Set();
      for (const entry of data.entries) {
        if (!inDirectory(entry.path, dir) || !isKitFile(entry.path) || !isDigest(entry.installed) ||
            [entry.previous, entry.original].some(value => value != null && !isDigest(value))) throw Error();
        const file = pathKey(entry.path);
        if (paths.has(file)) throw Error();
        paths.add(file);
      }
      for (const file of paths) owners.set(file, owner);
    } catch {
      // Never follow a stale or malformed receipt to another installation.
      for (const name of names) owners.set(pathKey(path.join(dir, name)), unverified);
    }
  }
  return owners;
}

module.exports = {isKitFile, readOwners};
