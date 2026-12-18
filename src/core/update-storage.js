'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const MiB=1024*1024;
const reserve=256*MiB;
const week=7*24*60*60*1000;

async function directory(dir) {
  await fs.mkdir(dir,{recursive:true});
  const info=await fs.lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('更新目录不可用，请检查文件夹路径和权限。');
  return info;
}

// Range downloads and the final image may live on the same volume. Count
// both at their peak, leaving space for the user's applications.
async function checkSpace(targets) {
  const volumes=new Map();
  for (const [dir,bytes] of targets) {
    if (!bytes) continue;
    if (!Number.isSafeInteger(bytes) || bytes<0) throw Error('更新文件大小无效');
    const {dev}=await directory(dir);
    const volume=volumes.get(dev) || {dir,required:reserve};
    volume.required+=bytes;
    volumes.set(dev,volume);
  }
  for (const {dir,required} of volumes.values()) {
    const {bavail,bsize}=await fs.statfs(dir);
    const free=bavail*bsize;
    if (!Number.isFinite(free) || free<required)
      throw Error('更新空间不足，请释放磁盘空间后重试。');
  }
}

// These are private staging folders only. Never sweep Downloads, a directory
// supplied by the renderer, the running image or its rollback backups.
async function sweep(directoryPath,{keep,linux=false,now=Date.now()}={}) {
  const pattern=linux ? /^NeuralFrame-\d+\.\d+\.\d+(?:-(?:x64|x86_64|amd64|arm64|aarch64|armv7l|ia32))?\.AppImage\.verified(?:\.part)?$/i :
    /^(?:prefetch-[a-f0-9]{64}\.verified|\.neuralframe-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.part)$/;
  try {
    if (!(await fs.lstat(directoryPath)).isDirectory()) return;
    if (!linux) await require('./asset-download').sweepPartials(directoryPath,{keep:keep ? [keep] : []});
    const entries=await fs.readdir(directoryPath,{withFileTypes:true});
    for (const item of entries) {
      if (!item.isFile() || !pattern.test(item.name) || (keep && item.name===(linux ? keep+'.verified' : 'prefetch-'+keep+'.verified'))) continue;
      const file=path.join(directoryPath,item.name);
      try {
        const info=await fs.lstat(file);
        if (info.isFile() && info.nlink===1 && info.mtimeMs<now-week) await fs.unlink(file);
      } catch { /* A busy file can be retried at the next check. */ }
    }
  } catch { /* A missing or unreadable cache must not prevent an update check. */ }
}
module.exports={checkSpace,directory,sweep};
