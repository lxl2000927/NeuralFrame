'use strict';
// Make a new source-only tree. No Git writes, dependency installation, builds
// or releases. The caller must provide the two verified native inputs later.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const {applicationId,previewProfile,previewName,previewVersion} = require('../src/core/distribution');

function candidateFile(file) {
  if (file.split('/').some(p=>!p || p==='.' || p==='..' || p==='node_modules')) return false;
  if (/^(?:package(?:-lock)?\.json|tsconfig\.json|vite\.config\.mjs|main\.js|(?:overlay-)?preload\.js|LICENSE|(?:README|THIRD_PARTY_NOTICES)\.md|\.gitattributes|\.gitignore)$/.test(file)) return true;
  if (file==='overlay/LICENSE' || /^\.github\/workflows\/[\w.-]+\.yml$/.test(file)) return true;
  if (/(?:^|\/)\.|^src\/ui-dist\/|^docs\/nexus\/|[\\:]/.test(file)) return false;
  return /^(?:src|test|ui|scripts|overlay|build|assets|docs)\/.*(?:\.(?:[mc]?js|tsx?|json|css|html|ico|png|md|cpp|hpp|c|cs|def|py|ps1|nsh)|\/LICENSE)$/.test(file) ||
    /^assets\/licenses\/[^/]+\.txt$/.test(file);
}

function previewConfig(pkg,lock,version) {
  if (!previewVersion.test(version)) throw Error('Use a preview version such as X.Y.Z-preview.1');
  const identity={name:'neuralframe-preview',version};
  Object.assign(pkg,identity);
  Object.assign(lock,identity);
  Object.assign(lock.packages[''],identity);
  Object.assign(pkg.distribution,{channel:'preview',userDataDirectory:previewProfile});
  Object.assign(pkg.build,{appId:applicationId(version,pkg.distribution),productName:previewName,publish:null});
  pkg.build.nsis.shortcutName=previewName;
}

function copyCandidate(root, destination, {workingTree=false,preview}={}) {
  const git=(...args)=>cp.execFileSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8'});
  const tracked=new Set(git('ls-files','-cz').split('\0').filter(candidateFile));
  const added=git('ls-files','-oz','--exclude-standard').split('\0').filter(candidateFile);
  const changed=git('diff','--name-only','-z','HEAD','--').split('\0').filter(candidateFile);
  if (!workingTree && (added.length || changed.length)) {
    throw Error('Source is not clean ('+added.length+' new, '+changed.length+' changed). Use --working-tree for local rehearsals only.');
  }
  const files=[...tracked,...added].sort();
  if (path.relative(root,destination).split(path.sep)[0]!=='..' && !path.isAbsolute(path.relative(root,destination))) {
    throw Error('Use a new directory outside the project');
  }
  if (preview!==undefined && !previewVersion.test(preview)) throw Error('Invalid preview version');
  fs.mkdirSync(destination);
  const entries=[];
  for (const file of files) {
    const source=path.join(root,file), target=path.join(destination,file);
    if (!fs.existsSync(source) && workingTree && tracked.has(file)) continue;
    if (!fs.lstatSync(source).isFile() || fs.realpathSync(source)!==path.join(fs.realpathSync(root),file)) {
      throw Error('Not a regular source file: '+file);
    }
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);
    entries.push(file);
  }
  if (preview!==undefined) {
    const configs=['package.json','package-lock.json'].map(name=>path.join(destination,name));
    const data=configs.map(file=>JSON.parse(fs.readFileSync(file,'utf8')));
    previewConfig(...data,preview);
    configs.forEach((file,i)=>fs.writeFileSync(file,JSON.stringify(data[i],null,2)+'\n'));
  }
  const sources=entries.map(file=>{
    const bytes=fs.readFileSync(path.join(destination,file));
    return {file,size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
  });
  const summary={base:git('rev-parse','HEAD').trim(),workingTree,newFiles:added.length,changedFiles:changed.length,
    preview,sourceCount:sources.length};
  fs.writeFileSync(path.join(destination,'candidate-sources.json'),JSON.stringify({...summary,sources},null,2)+'\n',{flag:'wx'});
  return summary;
}
module.exports={candidateFile,copyCandidate,previewConfig};
if (require.main===module) {
  const [out,...flags]=process.argv.slice(2);
  if (!out || out.startsWith('-') || flags.some(f=>f!=='--working-tree' && !f.startsWith('--preview='))) {
    throw Error('Usage: node scripts/candidate-source.cjs NEW_FOLDER [--working-tree] [--preview=X.Y.Z-preview.1]');
  }
  console.log(copyCandidate(path.resolve(__dirname,'..'),path.resolve(out),{
    workingTree:flags.includes('--working-tree'),preview:flags.find(f=>f.startsWith('--preview='))?.slice(10)
  }));
}
