'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { digest } = require('./component-library');
const { downloadAsset } = require('./asset-download');
const storage=require('./update-storage');

function releaseAsset(release, name, repository) {
  const url = `https://github.com/${repository}/releases/download/${release.tag_name}/${name}`;
  const matches = release.assets?.filter(asset => asset.name === name && asset.browser_download_url === url);
  if (matches?.length !== 1) throw Error('发布中缺少匹配的文件：' + name);
  return matches[0];
}

function releaseNames(version,{platform}) {
  const kind = platform === 'windows-portable' ? 'Portable' : 'Setup';
  return [`NeuralFrame-${version}-${kind}-x64.exe`,'SHA256SUMS.txt'];
}

async function resolve(release, {repository, platform, fetchImpl}) {
  const version = /^v?(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
  if (!version || !/^[\w.-]+\/[\w.-]+$/.test(repository)) throw Error('软件发布版本或仓库无效');
  const [name,checksumName]=releaseNames(version,{platform});
  const asset = releaseAsset(release, name, repository);
  if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 512 * 1024 ** 2)
    throw Error('更新文件大小无效');
  let checksum = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest)?.[1];
  if (!checksum && !asset.digest) {
    const sums = releaseAsset(release, checksumName, repository);
    if (!Number.isSafeInteger(sums.size) || sums.size <= 0 || sums.size > 65536) throw Error('发布校验清单大小无效');
    const response = await fetchImpl(sums.browser_download_url, {signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw Error('无法读取发布校验清单');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > sums.size) throw Error('发布校验清单大小无效');
      chunks.push(chunk);
    }
    const lines = Buffer.concat(chunks).toString('utf8').split(/\r?\n/)
      .map(line => /^([a-f0-9]{64})\s+\*?(\S+)$/i.exec(line.trim())).filter(match => match?.[2] === name);
    if (size === sums.size && lines.length === 1) checksum = lines[0][1];
  }
  if (!checksum) throw Error('更新文件缺少有效的 SHA-256 校验值');
  return {name, size:asset.size, url:asset.browser_download_url, sha256:checksum.toLowerCase()};
}

function stagedFile(asset,directory,privateCache=false) {
  if (!/^[a-f0-9]{64}$/.test(asset.sha256) || !/^NeuralFrame-\d+\.\d+\.\d+-(?:Setup|Portable)-x64\.exe$/.test(asset.name))
    throw Error('更新文件名或校验值无效');
  return path.join(directory,privateCache ? 'prefetch-'+asset.sha256+'.verified' : asset.name);
}
async function isStaged(asset, directory, privateCache=false) {
  const file = stagedFile(asset,directory,privateCache);
  try {
    if (!(await fs.lstat(directory)).isDirectory()) return false;
    const stat = await fs.lstat(file);
    return stat.isFile() && stat.size === asset.size && await digest(file) === asset.sha256;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function download(asset, directory, {fetchImpl, onProgress=()=>{}, cacheRoot = directory, signal, background=false}) {
  const timeout = AbortSignal.timeout(30 * 60 * 1000);
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
  active.throwIfAborted();
  const target=background ? cacheRoot : directory;
  const staged = await isStaged(asset,target,background);
  active.throwIfAborted();
  if (staged) return;
  await storage.checkSpace([[target,asset.size],[cacheRoot,asset.size>=8*1024*1024 ? asset.size : 0]]);
  active.throwIfAborted();
  const partial = path.join(target, '.neuralframe-' + randomUUID() + '.part');
  await downloadAsset(asset, {
    cacheRoot, destination:partial, fetcher:fetchImpl, signal:active,
    onProgress:received => onProgress({phase:'download', received, total:asset.size}),
  });
  try {
    active.throwIfAborted();
    await fs.rename(partial,stagedFile(asset,target,background));
  } catch (error) {
    await fs.rm(partial, {force:true}).catch(() => {});
    throw error;
  }
  onProgress({phase:'verified', received:asset.size, total:asset.size});
}

// A background transfer never creates an executable in Downloads. Only an
// explicit apply exports the checked bytes. Keep an unrelated file intact.
async function publish(asset,cacheRoot,directory) {
  const source=stagedFile(asset,cacheRoot,true),target=stagedFile(asset,directory);
  if (!await isStaged(asset,cacheRoot,true)) throw Error('更新文件缺失或校验失败，请重新下载');
  if (!await isStaged(asset,directory)) {
    await storage.checkSpace([[directory,asset.size]]);
    try { await fs.copyFile(source,target,fs.constants.COPYFILE_EXCL); }
    catch (error) {
      if (error.code==='EEXIST') throw Error('下载目录已有同名文件，请移走后重试。');
      throw error;
    }
    if (!await isStaged(asset,directory)) throw Error('更新文件缺失或校验失败，请重新下载');
  }
  await fs.unlink(source).catch(()=>{});
  return target;
}

module.exports = { releaseNames, resolve, isStaged, download, publish };
