'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const {isPreview,previewVersion,previewName,previewProfile,applicationId} = require('../src/core/distribution');
const {releaseNames} = require('../src/core/windows-update');

const sha = bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const json = file=>JSON.parse(fs.readFileSync(file,'utf8'));
const regular = file=>{
  assert.ok(fs.lstatSync(file).isFile(),'Not a regular input: '+file);
  return fs.readFileSync(file);
};
function files(root,dir='') {
  return fs.readdirSync(path.join(root,dir),{withFileTypes:true}).flatMap(entry=>{
    const name=dir ? dir+'/'+entry.name : entry.name;
    if (entry.isDirectory()) return files(root,name);
    assert.ok(entry.isFile(),'Unexpected link or special file: '+name);
    return name;
  });
}
function verifyConfig(pkg,lock) {
  const manifest=lock.packages?.[''];
  assert.ok(manifest && lock.lockfileVersion>=3,'A locked dependency tree is required');
  for (const key of ['name','version','dependencies','devDependencies']) {
    assert.deepEqual(pkg[key],manifest[key],'Package lock mismatch: '+key);
  }
  assert.equal(lock.version,pkg.version);
  assert.equal(lock.name,pkg.name);
  const preview=isPreview(pkg.version,pkg.distribution);
  const {build,distribution}=pkg;
  assert.equal(build.appId,applicationId(pkg.version,distribution));
  assert.equal(distribution.userDataDirectory,preview ? previewProfile : 'NeuralFrame');
  assert.equal(build.productName,preview ? previewName : 'NeuralFrame');
  assert.equal(build.nsis.shortcutName,build.productName);
  if (preview) {
    assert.match(pkg.version,previewVersion);
    assert.equal(pkg.name,'neuralframe-preview');
    assert.equal(distribution.channel,'preview');
    assert.equal(build.publish,null,'Manual previews cannot use the release publisher');
  } else {
    assert.match(pkg.version,/^\d+\.\d+\.\d+$/);
    assert.equal(pkg.name,'neuralframe');
    assert.equal(distribution.channel,'independent');
    assert.equal(build.publish.provider,'github');
    assert.equal(build.publish.owner+'/'+build.publish.repo,distribution.releaseRepository);
    assert.equal(build.publish.releaseType,'draft');
  }
  for (const kind of ['nsis','portable']) {
    const platform=kind==='nsis' ? 'windows-installer' : 'windows-portable';
    const name=build[kind].artifactName.replace('$'+'{version}',pkg.version);
    assert.equal(name,releaseNames(pkg.version,{platform})[0]);
  }
  assert.equal(build.portable.unpackDirName,true);
  assert.deepEqual(build.win.target,['nsis','portable']);
  assert.equal(build.nsis.include,'build/installer.nsh');
  assert.equal(build.nsis.deleteAppDataOnUninstall,false);
  assert.equal(pkg.main,'main.js');
  // A later exclusion can silently undo a required include. Review changes
  // to the complete ordered rules together with the runtime walk below.
  assert.deepEqual(build.files,[
    pkg.main,'preload.js','overlay-preload.js','THIRD_PARTY_NOTICES.md',
    'src/*.js','src/core/**/*','src/shared/**/*','src/ui-dist/**/*',
    '!src/{core,shared}/**/*.d.ts','assets/**/*','!assets/neuralframe/{app.ico,mark.png}','package.json',
  ],'Review changes to packaged files');
  assert.deepEqual(build.extraResources,[
    {from:'dist/runtime-bootstrap',to:'payload',filter:['**/*']},
    {from:'dist/overlay',to:'overlay',filter:['*.addon64','*.txt','*.md','LICENSE']},
  ]);
  return preview;
}

function fingerprint(root,record) {
  const content=regular(path.join(root,record.path));
  assert.equal(content.length,record.size,'Unexpected size: '+record.path);
  assert.equal(sha(content),record.sha256,'SHA-256 mismatch: '+record.path);
}
function verifyNative(root,pkg,{rebuild=false}={}) {
  const {overlay,bootstrap}=json(path.join(root,'build/native-inputs.json'));
  const catalog=json(path.join(root,'src/core/runtime-catalog.json'));
  assert.equal(bootstrap.release,catalog.release);
  assert.equal(catalog.repository,pkg.distribution.releaseRepository);
  const payload=path.join(root,'dist/runtime-bootstrap');
  const entries=catalog.packs.flatMap(p=>p.files.filter(f=>p.bundled || f.path.startsWith('licenses/')));
  assert.deepEqual(files(payload).sort(),entries.map(f=>f.path).sort(),'Unexpected or missing bootstrap content');
  for (const entry of entries) fingerprint(payload,entry);
  const source=overlay.sources.map(f=>[f,sha(regular(path.join(root,f)).toString('utf8').replace(/\r\n/g,'\n'))]);
  assert.equal(sha(JSON.stringify(source)),overlay.sourceSha256,'Rebuild and review native overlay inputs');
  const dir=path.join(root,'dist/overlay');
  const included=files(dir).filter(f=>!f.includes('/') && (/\.(?:addon64|txt|md)$/i.test(f) || f==='LICENSE'));
  assert.deepEqual(included.sort(),[overlay.binary,...Object.keys(overlay.notices)].sort(),'Unexpected or missing F8 resources');
  for (const [name,value] of Object.entries(overlay.notices)) fingerprint(dir,{path:name,...value});
  const profile=pkg.distribution.userDataDirectory;
  const binary=regular(path.join(dir,overlay.binary));
  const hash=sha(binary);
  const current=overlay.profiles[profile];
  const previous=overlay.prebuilt?.[profile];
  const matches=record=>record && binary.length===record.size && hash===record.sha256;
  assert.ok(matches(current) || (!rebuild && matches(previous)),'F8 binary does not match the reviewed profile. Rebuild with scripts/build-overlay.ps1');
  const version=require(path.join(root,'src/core/component-definitions.js')).builtins(payload,dir).find(p=>p.component==='overlay')?.version;
  assert.equal(version,overlay.version);
  return {bootstrap:catalog.release,bootstrapFiles:entries.length,overlayVersion:version,profile,
    overlaySha256:hash,overlayBuild:matches(current)?'reproducible':'verified-prebuilt'};
}
function verifyEntries(root) {
  const sourceFile=path.join(root,'candidate-sources.json');
  let recorded;
  if (fs.existsSync(sourceFile)) {
    const source=json(sourceFile);
    assert.equal(source.sourceCount,source.sources.length);
    recorded=new Set();
    for (const entry of source.sources) {
      assert.ok(require('./candidate-source.cjs').candidateFile(entry.file),'Invalid source entry');
      assert.ok(!recorded.has(entry.file),'Duplicate source entry: '+entry.file);
      fingerprint(root,{path:entry.file,size:entry.size,sha256:entry.sha256});
      recorded.add(entry.file);
    }
  }
  const src=path.join(root,'src');
  const runtime=['package.json','main.js','preload.js','overlay-preload.js','THIRD_PARTY_NOTICES.md',
    ...files(path.join(root,'assets')).map(f=>'assets/'+f),
    ...files(src).filter(f=>/^(?:[^/]+\.js|(?:core|shared)\/.+)$/.test(f)).map(f=>'src/'+f)];
  const allowed=new Set(runtime);
  for (const file of runtime) {
    if (recorded) assert.ok(recorded.has(file),'Unrecorded packaged source: '+file);
    const content=regular(path.join(root,file));
    if (!file.endsWith('.js')) continue;
    for (const [,relative] of content.toString('utf8').matchAll(/\brequire(?:\.resolve)?\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
      const target=require.resolve(path.resolve(root,path.dirname(file),relative));
      assert.ok(allowed.has(path.relative(root,target).split(path.sep).join('/')),file+' references an unpackaged file: '+relative);
    }
  }
  const out=path.join(src,'ui-dist');
  const built=new Set(files(out));
  for (const page of ['index.html','overlay-panel.html','overlay-preview.html']) {
    const html=regular(path.join(out,page)).toString('utf8');
    const links=[...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)].map(m=>m[1]);
    assert.ok(links.some(f=>f.endsWith('.js')) && links.every(f=>built.has(f)),'Missing UI entry assets: '+page);
  }
  return {sourceFiles:recorded?.size,runtimeInputs:runtime.length,uiFiles:built.size};
}

module.exports={verifyConfig,verifyNative,verifyEntries};
if (require.main===module) {
  const root=path.resolve(__dirname,'..');
  const pkg=json(path.join(root,'package.json'));
  const preview=verifyConfig(pkg,json(path.join(root,'package-lock.json')));
  const native=verifyNative(root,pkg,{rebuild:process.argv.includes('--rebuilt')});
  console.log(JSON.stringify({version:pkg.version,preview,...native,...verifyEntries(root)}));
}
