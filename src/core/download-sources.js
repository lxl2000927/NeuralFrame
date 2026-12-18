'use strict';
const { downloadAsset, isDiskError } = require('./asset-download');

async function bounded(response,max) {
  let size=0;
  const parts=[];
  for await (const chunk of response.body) {
    size+=chunk.length;
    if (size>max) throw Object.assign(Error('响应超过大小限制'),{code:'errComponentLibrary'});
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

function allowedAsset(address, repository, tag, name) {
  try {
    const url = new URL(address);
    const prefix = '/' + repository + '/releases/download/';
    if (url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash ||
        !url.pathname.startsWith(prefix)) return false;
    const asset = decodeURIComponent(url.pathname.slice(prefix.length));
    if (/[\\\x00-\x1f\x7f]/.test(asset) || asset.split('/').some(part => !part || part==='.' || part==='..')) return false;
    if (tag===undefined && name===undefined) return asset.includes('/');
    return typeof tag==='string' && typeof name==='string' && !name.includes('/') && asset===tag+'/'+name;
  } catch {
    return false;
  }
}

function mirrorUrl(original, prefix) {
  if (!prefix) return null;
  let base, url;
  try { base = new URL(prefix); url = new URL(original); } catch { throw Error('无效的下载镜像地址'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash)
    throw Error('镜像必须使用不含账号信息的 HTTPS 前缀');
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['github.com','codeload.github.com','media.githubusercontent.com','raw.githubusercontent.com'].includes(url.hostname)) return null;
  const root = base.href.endsWith('/') ? base.href : base.href + '/';
  return new URL(root + url.href).href;
}
function sourceUrls(original, prefix, priority = 'mirror') {
  const mirror = mirrorUrl(original, prefix);
  if (!mirror || mirror === original) return [original];
  return priority === 'official' ? [original, mirror] : [mirror, original];
}
async function downloadWithSources(asset, options) {
  // Derive the entire fallback list from the selected asset before any requests.
  const urls = sourceUrls(asset.url, options.mirror, options.priority);
  const signal = options.signal || new AbortController().signal;
  let last;
  for (const [index, url] of urls.entries()) {
    const source = new URL(url).hostname;
    const reason = index === 0 ? (urls.length > 1 ? (options.priority === 'official' ? 'GitHub 优先' : '镜像优先') : 'GitHub 直连')
      : `上一个来源失败：${last?.message || '未知错误'}，已回退`;
    options.onSource?.(source, reason);
    try {
      return await downloadAsset({...asset, url}, {
        ...options,
        signal,
        onProgress:(loaded, info) => options.onProgress?.(loaded, source, reason, info?.connections || 0),
      });
    } catch (error) {
      if (signal.aborted || isDiskError(error)) throw error;
      last = error;
    }
  }
  throw last || Error('下载失败');
}
module.exports = {allowedAsset, mirrorUrl, sourceUrls, downloadWithSources, bounded};
