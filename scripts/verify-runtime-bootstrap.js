'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),catalog=require('../src/core/runtime-catalog.json');
const expected=catalog.packs.flatMap(p=>p.files.filter(f=>p.bundled||f.path.startsWith('licenses/')));
for(const f of expected){const file=path.join(root,'dist/runtime-bootstrap',f.path);if(!fs.existsSync(file)||crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==f.sha256)throw Error('Missing or modified bootstrap: '+f.path+'. Run scripts/build-runtime-packs.py with the verified native payload, or use the complete source archive.');}
// An old binary and its old manifest can agree even after a dictionary edit.
// Check the single-literal lookup keys that the native table stores verbatim.
const dictionary = fs.readFileSync(path.join(root, 'overlay/zh-cn-dict.hpp'), 'utf8');
const table = dictionary.match(/\bkExactEntries\[\]\s*=\s*\{([\s\S]*?)^\s*\};/m);
const keys = Array.from((table?.[1] || '').matchAll(/^\s*\{\s*"([^"\\]+)"\s*,/gm), match => Buffer.from(match[1]));
if (!keys.length) throw Error('Cannot read the native localization dictionary.');
const localization = catalog.packs.find(pack => pack.id === 'localization');
for (const bits of [32, 64]) {
  const name = `dlss5-zh-cn.addon${bits}`;
  const file = localization?.files.find(entry => path.posix.basename(entry.path) === name);
  if (!file) throw Error(`Missing native localization entry: ${name}`);
  const binary = fs.readFileSync(path.join(root, 'dist/runtime-bootstrap', file.path));
  const missing = keys.find(key => !binary.includes(key));
  if (missing) throw Error(`Stale localization in ${file.path}: "${missing.toString()}". Rebuild with scripts/build-zh-cn-addon.ps1 -Stage.`);
}
const pkg=require('../package.json');
if(pkg.build.extraResources.some(r=>r.from==='payload'||r.from==='addons'))throw Error('Full offline payload must not be bundled');
console.log(JSON.stringify({bootstrapFiles:expected.length,bootstrapBytes:expected.reduce((s,f)=>s+f.size,0),runtimePacks:catalog.packs.filter(p=>!p.bundled).length}));
