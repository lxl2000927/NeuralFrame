'use strict';
// Offline only. Inspect a directory containing a reviewed release, never launch it.
const fs = require('node:fs/promises');
const path = require('node:path');
const {digest} = require('../src/core/component-library');
const {previewVersion} = require('../src/core/distribution');
const windows = require('../src/core/windows-update');
const {publishedAssets} = require('../src/core/update-release');

async function checkWindowsAssets(directory, version, repository) {
  const preview = previewVersion.test(version);
  if (!preview && !/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid release version');
  const size = async (name, limit) => {
    const stat = await fs.lstat(path.join(directory, name));
    if (!stat.isFile() || !stat.size || stat.size > limit) throw Error('Invalid release file: ' + name);
    return stat.size;
  };
  const tag = 'v' + version;
  const platforms = ['windows-installer','windows-portable'];
  const names = platforms.map(platform => windows.releaseNames(version,{platform})[0]);
  const sums = 'SHA256SUMS.txt';
  const length = await size(sums,65536);
  const bytes = await fs.readFile(path.join(directory,sums));
  if (bytes.length !== length) throw Error('Checksum list changed during verification');
  const lines = bytes.toString('utf8').split(/\r?\n/).filter(line=>line.trim());
  const records = [];
  for (const [index,name] of names.entries()) {
    const fileSize = await size(name,512*1024**2);
    const entries = lines.filter(line=>line.trim().split(/\s+/).at(-1).replace(/^\*/,'')===name);
    const sha = entries.length === 1 && /^([0-9a-f]{64})\s+\*?\S+$/i.exec(entries[0].trim())?.[1];
    if (!sha || await digest(path.join(directory,name)) !== sha.toLowerCase()) {
      throw Error('Missing, duplicate or mismatched SHA-256: ' + name);
    }
    if (!preview) {
      // Exercise the exact no-API fallback with local lengths and the reviewed
      // checksum bytes. Production tag validation continues to reject previews.
      const base = 'https://github.com/'+repository+'/releases/download/'+tag+'/';
      const fetchImpl = async (url,options) => {
        if (options.method === 'HEAD' && [base+name,base+sums].includes(url)) {
          return new Response(null,{headers:{'content-length':String(url===base+name ? fileSize : length)}});
        }
        if (url === base+sums && !options.method) return new Response(bytes);
        throw Error('Unexpected release URL');
      };
      const assets = await publishedAssets(tag,[name,sums],{repository,fetchImpl});
      const asset = await windows.resolve({tag_name:tag,assets},{platform:platforms[index],repository,fetchImpl});
      if (!await windows.isStaged(asset,directory)) throw Error('Installer fallback rejected ' + name);
    }
    records.push({name,size:fileSize,sha256:sha.toLowerCase()});
  }
  return {version,manualOnly:preview,records};
}

module.exports = {checkWindowsAssets};
if (require.main===module) {
  const pkg = require('../package.json');
  if (!process.argv[2]) throw Error('Pass a directory containing Setup, Portable and SHA256SUMS.txt');
  checkWindowsAssets(path.resolve(process.argv[2]),pkg.version,pkg.distribution.releaseRepository)
    .then(result=>console.log(JSON.stringify(result,null,2)))
    .catch(error=>{console.error(error.message);process.exitCode=1;});
}
