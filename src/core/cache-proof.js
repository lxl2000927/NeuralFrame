'use strict';
// Tie previewed loose dependency files to the last verified extraction. If
// anything changes, prepare the verified archive again before showing a plan.
const fs = require('fs'), path = require('path');
const {digest} = require('./runtime-components');
const {safePath} = require('./file-journal');
const marker = '.preview-proof.json';
function files(root, expected = []) {
  root = path.resolve(root);
  // Never take hashes from the marker as evidence of a trusted build.
  // Compare both the pinned manifest and the extraction record to one disk read.
  const required = new Map(expected.map(f => [safePath(root,f.path),f]));
  if (required.size !== expected.length || !fs.lstatSync(root).isDirectory()) throw Error('Invalid dependency cache');
  const result = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
      if (entry.isSymbolicLink()) throw Error('Linked dependency cache');
      if (dir === root && entry.name === marker && entry.isFile()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const expectedFile = required.get(full);
        const hash = digest(full);
        if (expectedFile && (hash !== expectedFile.sha256 || fs.statSync(full).size !== expectedFile.size))
          throw Error('Dependency does not match the pinned manifest');
        required.delete(full);
        result.push([path.relative(root,full),hash]);
      } else throw Error('Invalid dependency file');
    }
  }
  walk(root);
  if (required.size) throw Error('Dependency does not match the pinned manifest');
  return result.sort((a,b)=>a[0].localeCompare(b[0]));
}
function valid(root, archiveHash, expected) {
  try {
    const file = safePath(root,marker);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 8*1024*1024) return false;
    const record = JSON.parse(fs.readFileSync(file,'utf8'));
    return record.version===1 && record.archiveHash===archiveHash &&
      JSON.stringify(record.files)===JSON.stringify(files(root,expected));
  } catch {return false;}
}
function save(root, archiveHash, expected) {
  const record = {version:1,archiveHash,files:files(root,expected)};
  const file = safePath(root,marker);
  if (fs.lstatSync(file,{throwIfNoEntry:false})?.nlink > 1) throw Error('Linked dependency cache');
  fs.writeFileSync(file,JSON.stringify(record),'utf8');
}
module.exports={valid,save};
