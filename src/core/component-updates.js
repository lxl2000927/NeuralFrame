'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {DEFINITIONS,PROVIDERS,RANKFTW_NR_SFV2,RANKFTW_NR_310916}=require('./component-definitions');
const {safe,hash,fail}=require('./component-library');
const {componentCompatibility,modelRequirements}=require('./component-compatibility');
const patchRecords=require('./component-patches');
const runtimePolicy=require('./runtime-release-policy');
const {allowedAsset,downloadWithSources,bounded}=require('./download-sources');
const {unpack,mapFiles}=require('./component-archive');
const {sweepPartials}=require('./asset-download');
const {additionVariant}=require('../shared/component-addition');
const journal=require('./file-journal');
const MB=1024*1024;
const SOURCES_VERSION = 8;
const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const MODEL_PROVIDER = 'smartergamers-nr';
const MODEL_NAME = 'nvngx_dlssnr.dll';
const pinnedModels = [RANKFTW_NR_SFV2, RANKFTW_NR_310916];
const MODEL_REPO = PROVIDERS[MODEL_PROVIDER].repo;
const providersByRepo = new Map();
for (const [provider, {repo}] of Object.entries(PROVIDERS)) {
  if (!providersByRepo.has(repo)) providersByRepo.set(repo, []);
  providersByRepo.get(repo).push(provider);
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function validBatch(batch) {
  return record(batch) && typeof batch.checkedAt === 'string' && Array.isArray(batch.items) && batch.items.every(item =>
    record(item) && ['component','repo','tag','version'].every(key=>typeof item[key] === 'string') &&
    ['assetName','assetUrl'].every(key=>item[key] === undefined || typeof item[key] === 'string'));
}
function validIndex(index) {
  return record(index) && Array.isArray(index.candidates) && index.candidates.every(candidate =>
    record(candidate) && typeof candidate.id === 'string' && typeof candidate.provider === 'string' &&
    ['component', 'name', 'tag', 'version', 'url', 'sha256'].every(key => candidate[key] == null || typeof candidate[key] === 'string')) &&
    Array.isArray(index.errors) && index.errors.every(error =>
      record(error) && typeof error.provider === 'string' && typeof error.message === 'string') &&
    (index.etags === undefined || record(index.etags) && Object.values(index.etags).every(value => typeof value === 'string')) &&
    [index.recentAdditions,index.recentModelAdditions].every(batch=>batch === undefined || validBatch(batch)) &&
    (index.additionHistory === undefined || record(index.additionHistory) && Object.values(index.additionHistory).every(row =>
      record(row) && typeof row.full === 'boolean' && typeof row.latest === 'boolean' &&
      [row.latestTag,row.latestAt].every(value=>value === undefined || typeof value === 'string') &&
      Array.isArray(row.seen) && row.seen.every(key=>typeof key === 'string'))) &&
    (index.trackedReleases === undefined || Array.isArray(index.trackedReleases) && index.trackedReleases.every(row =>
      record(row) && ['provider','component','tag','packageId'].every(key => typeof row[key] === 'string') && typeof row.withdrawn === 'boolean' &&
      (row.assetNames === undefined || Array.isArray(row.assetNames) && row.assetNames.every(name => typeof name === 'string'))));
}
function emptyIndex(damaged = false) {
  return {sourcesVersion:SOURCES_VERSION, checkedAt:null, nextCheckAt:0, candidates:[], etags:{},
    errors:damaged ? [{provider:'cache', message:'组件更新缓存损坏，请检查更新重建版本列表。'}] : []};
}

function rateLimitDeadline(response, now) {
  const exhausted = response.headers.get('x-ratelimit-remaining') === '0';
  const retry = response.headers.get('retry-after');
  if (!exhausted && response.status !== 429 && !(response.status === 403 && retry)) return 0;
  const reset = exhausted ? Number(response.headers.get('x-ratelimit-reset')) * 1000 : 0;
  const retryAt = retry && /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
  return Math.max(now + CHECK_INTERVAL_MS, Number.isFinite(reset) ? reset : 0, Number.isFinite(retryAt) ? retryAt : 0);
}
function requestSignal(parent, timeout) {
  const limited = AbortSignal.timeout(timeout);
  return parent ? AbortSignal.any([parent, limited]) : limited;
}
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({length:Math.min(limit, items.length)}, run));
  return results;
}
function stable(release){return !release.draft&&!release.prerelease&&!/(?:^|[-_.])(alpha|beta|rc|pre)(?:[-_.\d]|$)/i.test(release.tag_name);}
function componentFor(provider) {
  return Object.keys(DEFINITIONS).find(id => DEFINITIONS[id].online === provider || DEFINITIONS[id].additionalOnline?.includes(provider));
}
function validReleaseTag(tag) {
  return typeof tag === 'string' && /^[\w.-]+(?:\/[\w.-]+)*$/.test(tag) &&
    tag.split('/').every(part => part !== '.' && part !== '..');
}
function taggedModelPath(tag) {
  return validReleaseTag(tag) ? `${MODEL_REPO}/refs/tags/${tag}/resources/payload/streamline/${MODEL_NAME}` : null;
}
function validDownloadUrl(candidate, provider) {
  if (allowedAsset(candidate.url,provider.repo)) return true;
  const tagged = candidate.provider === MODEL_PROVIDER && candidate.name === MODEL_NAME && taggedModelPath(candidate.tag);
  return !!tagged && candidate.url === 'https://media.githubusercontent.com/media/' + tagged;
}
function candidates(releases,provider) {
  const def = PROVIDERS[provider], component = componentFor(provider), out = [];
  for (const release of releases) {
    if (def.versionTag) {
      const version = def.versionTag.exec(release.name)?.[1];
      if (version) {
        const tag = release.name, url = `https://github.com/${def.repo}/releases/tag/${tag}`;
        out.push({id:hash(JSON.stringify([provider,tag])),component,provider,repo:def.repo,tag,version,
          name:'',url,releaseUrl:url,releaseOnly:true,size:0,sha256:null,downloadable:false});
      }
      continue;
    }
    if (release.draft || typeof release.tag_name !== 'string' || !release.tag_name) continue;
    if (def.releaseTag ? release.tag_name !== def.releaseTag : !def.includePrerelease && !stable(release)) continue;
    const releaseUrl = `https://github.com/${def.repo}/releases/tag/${encodeURIComponent(release.tag_name)}`;
    if (def.recordTag?.test(release.tag_name) && Array.isArray(release.assets) && !release.assets.length) {
      out.push({id:hash(JSON.stringify([provider,release.tag_name])), component,provider,repo:def.repo,
        tag:release.tag_name,name:'',url:releaseUrl,releaseUrl,releaseOnly:true,prerelease:!!release.prerelease,size:0,sha256:null,downloadable:false,publishedAt:release.published_at});
    }
    for (const asset of release.assets || []) {
      const match = def.asset.exec(asset.name);
      if (!match || !allowedAsset(asset.browser_download_url,def.repo)) continue;
      let version;
      if (def.releaseTag) {
        version = match[1];
        if (match[2]) version += '+rtxfg.' + match[2];
        if (match[3]) version += '.hf' + match[3];
      } else if (provider === 'rhi-rr' || provider === 'rhi-streamline') {
        version = match[1];
        if (release.tag_name !== (provider==='rhi-rr' ? 'dlssd-' : 'streamline-') + version) continue;
      } else if (component === 'anr' || component === 'anr-addon') {
        version = release.tag_name.replace(/^FG-V\./i,'');
      }
      const sha = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest || '')?.[1].toLowerCase();
      out.push({
        id:hash(JSON.stringify([provider,release.id,asset.id,asset.digest])),
        component,provider,repo:def.repo,tag:release.tag_name,name:asset.name,url:asset.browser_download_url,
        releaseUrl,version,prerelease:!!release.prerelease,
        size:asset.size,sha256:sha || null,publishedAt:def.releaseTag ? asset.created_at : release.published_at,
        downloadable:!!sha && Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= 512 * MB
      });
    }
  }
  return def.releaseTag ? out.sort((a,b)=>(b.publishedAt || '').localeCompare(a.publishedAt || '')) : out;
}
async function taggedModel(release, fetcher, allowContentsFallback = true, parentSignal) {
  const tagged = taggedModelPath(release.tag_name);
  if (!tagged) throw fail('不支持的版本标签');
  // Some networks can reach GitHub's API and LFS downloads but cannot resolve
  // the raw-content host. The Contents endpoint returns the same tagged pointer.
  let response;
  try {
    response = await fetcher('https://raw.githubusercontent.com/' + tagged, {signal:requestSignal(parentSignal, 15000)});
  } catch (error) {
    if (!allowContentsFallback) throw error;
  }
  let pointer;
  if (!response || (allowContentsFallback && response.status === 404)) {
    await response?.body?.cancel();
    const url = `https://api.github.com/repos/${MODEL_REPO}/contents/resources/payload/streamline/${MODEL_NAME}?ref=${encodeURIComponent(release.tag_name)}`;
    response = await fetcher(url,{signal:requestSignal(parentSignal, 15000),headers:{Accept:'application/vnd.github+json'}});
    if (response.status === 404) {
      await response.body?.cancel();
      throw Object.assign(fail('模型指针返回 HTTP 404'), {missingModel:true});
    }
    if (response.ok) {
      const file = JSON.parse((await bounded(response,16 * 1024)).toString());
      if (file.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string') throw fail('无效的 Git LFS 模型指针');
      pointer = Buffer.from(file.content,'base64').toString().trimEnd();
    }
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw fail('模型指针返回 HTTP ' + response.status);
  }
  if (pointer === undefined) pointer = (await bounded(response, 1024)).toString().trimEnd();
  const match = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\r?\noid sha256:([a-f0-9]{64})\r?\nsize (\d+)$/.exec(pointer);
  if (!match) throw fail('无效的 Git LFS 模型指针');
  const [,sha256,length] = match, size = Number(length);
  if (!Number.isSafeInteger(size) || size < 1 || size > 512*MB) throw fail('模型文件大小超出范围');
  return {
    id:hash(JSON.stringify([MODEL_PROVIDER,release.id,MODEL_NAME,sha256])),component:'dlss-nr',provider:MODEL_PROVIDER,
    repo:MODEL_REPO,tag:release.tag_name,name:MODEL_NAME,url:'https://media.githubusercontent.com/media/' + tagged,
    releaseUrl:`https://github.com/${MODEL_REPO}/releases/tag/${encodeURIComponent(release.tag_name)}`,
    publishedAt:release.published_at,sha256,size,downloadable:true
  };
}

// The public latest-release page and its asset list are available independently
// of the REST history index. Only GitHub's published digest can admit a file.
async function publishedRelease(repo, providers, previous, fetcher, parentSignal) {
  const read = (url, options) => fetcher(url, {signal:requestSignal(parentSignal, 12000), ...options});
  const site = 'https://github.com/' + repo;
  const tagProvider = providers.find(key => PROVIDERS[key].versionTag);
  if (tagProvider) {
    // Git's public ref advertisement includes all tags even during a REST API cooldown.
    const refs = await read(site + '.git/info/refs?service=git-upload-pack');
    if (!refs.ok) { await refs.body?.cancel(); throw fail('无法读取上游版本标签'); }
    const body = (await bounded(refs, 2 * MB)).toString();
    const tags = Array.from(body.matchAll(/ refs\/tags\/([^\s^]+)\n/g), match => ({name:match[1]}));
    const history = candidates(tags, tagProvider);
    if (!history.length) throw fail('无法识别上游版本标签');
    return {coverage:'full',items:history.sort((a,b) => b.version.localeCompare(a.version,'en',{numeric:true}))};
  }
  const tagPrefix = site + '/releases/tag/';
  const fixedTag = PROVIDERS[providers[0]].releaseTag;
  const page = await read(fixedTag ? tagPrefix + fixedTag : site + '/releases/latest');
  if (!page.ok) { await page.body?.cancel(); throw fail('无法读取最新正式版'); }
  // Electron net.fetch follows the redirect but leaves Response.url empty.
  const head = (await bounded(page, 5 * MB)).toString().split('</head>',1)[0];
  const canonical = /<meta\b[^>]*\bproperty="og:url"[^>]*\bcontent="([^"]+)"/i.exec(head)?.[1];
  const pageUrl = canonical ? new URL(canonical, site).href : page.url;
  if (!pageUrl?.startsWith(tagPrefix)) throw fail('无法识别正式版标签');
  const tag = decodeURIComponent(pageUrl.slice(tagPrefix.length));
  if (!validReleaseTag(tag) || (fixedTag ? tag !== fixedTag : !stable({tag_name:tag}))) throw fail('无效的正式版标签');
  const response = await read(site + '/releases/expanded_assets/' + encodeURIComponent(tag));
  if (!response.ok) { await response.body?.cancel(); throw fail('无法读取发布文件'); }
  const html = (await bounded(response, 2 * MB)).toString();
  let hasReleaseLink = false;
  const assets = [];
  for (const [entry] of html.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/gi)) {
    const href = /<a\b[^>]*\bhref="([^"]+)"/i.exec(entry)?.[1];
    if (!href) continue;
    const prefix = '/' + repo + '/archive/refs/tags/' + encodeURIComponent(tag);
    if (href === prefix + '.zip' || href === prefix + '.tar.gz') hasReleaseLink = true;
    if (!href.startsWith('/' + repo + '/releases/download/' + encodeURIComponent(tag) + '/')) continue;
    hasReleaseLink = true;
    const name = decodeURIComponent(href.slice(href.lastIndexOf('/') + 1));
    if (!providers.some(key=>PROVIDERS[key].asset.test(name))) continue;
    const sha = /\bvalue="sha256:([a-f\d]{64})"/i.exec(entry)?.[1].toLowerCase();
    const url = 'https://github.com' + href;
    let size = previous.find(c=>c.url === url && sha && c.sha256 === sha)?.size;
    if (sha && !size) {
      const file = await read(url, {method:'HEAD', headers:{'Accept-Encoding':'identity'}});
      if (file.ok) size = Number(file.headers.get('content-length'));
    }
    assets.push({id:name, name, browser_download_url:url, size:size || 0, digest:sha && 'sha256:' + sha});
  }
  if (!hasReleaseLink) throw fail('无法识别发布文件列表');
  const release = {id:tag, tag_name:tag, assets};
  let found = providers.flatMap(key=>candidates([release],key));
  if (repo === MODEL_REPO && !found.some(c=>c.downloadable)) found = [await taggedModel(release,fetcher,false,parentSignal)];
  const items = found.map(c => {
    const existing = previous.find(p => p.provider === c.provider && p.url === c.url && p.sha256 === c.sha256);
    return existing ? {...c,id:existing.id,publishedAt:existing.publishedAt} : c;
  });
  return {coverage:fixedTag ? 'full' : 'latest',tag,items};
}
function isTaggedModel(candidate) {
  return candidate.provider === MODEL_PROVIDER && candidate.url === 'https://media.githubusercontent.com/media/' + taggedModelPath(candidate.tag);
}
async function smarterGamersModels(releases, fetcher, previous, trackedModelTags, errors, parentSignal) {
  const results = await mapLimit(releases.filter(stable), 3, async release => {
    parentSignal?.throwIfAborted();
    const assets = candidates([release], MODEL_PROVIDER);
    const standalone = assets.some(c => c.downloadable);
    const tag = release.tag_name;
    if (standalone && !trackedModelTags.has(tag)) return {items:assets};
    try {
      const pointer = await taggedModel(release,fetcher,true,parentSignal);
      // Standalone assets remain the download choices; a previously tracked pointer
      // is independent evidence that a cached model is still published.
      return standalone ? {items:assets,pointer} : {items:[pointer]};
    } catch (error) {
      parentSignal?.throwIfAborted();
      if (error.missingModel) return {items:assets};
      return {items:standalone ? assets : previous.filter(c => c.tag === tag).map(c => ({...c, stale:true})),
        failedTag:tag,error:tag + ' · ' + error.message};
    }
  });
  parentSignal?.throwIfAborted();
  const failed = results.flatMap(result => result.error ? [result.error] : []);
  if (failed.length) errors.push({provider:MODEL_PROVIDER, message:failed.join(' / ')});
  return {items:results.flatMap(result => result.items), pointers:results.flatMap(result => result.pointer ? [result.pointer] : []),
    failedTags:new Set(results.filter(result => result.error).map(result => result.failedTag)),
    standaloneOnly:results.every(result => result.items.some(item => item.downloadable && !isTaggedModel(item)))};
}
function pinnedModelFor(candidate) {
  return pinnedModels.find(p => candidate.provider === p.provider && candidate.url === p.url && candidate.sha256 === p.sha256);
}
function findCachedPackage(packages, candidate, pinned, failedCheck=false) {
  if (!candidate.sha256) return null;
  if (failedCheck) {
    const archive=packages.find(p=>p.component===candidate.component && p.files.length===1 &&
      /\.zip$/i.test(p.files[0].rel) && p.files[0].sha256===candidate.sha256 && p.files[0].size===candidate.size);
    if (archive) return archive;
  }
  if (pinned) return packages.find(p => p.component === 'dlss-nr' &&
    p.files.some(f => f.rel === MODEL_NAME && f.sha256 === pinned.modelSha256));
  const directFile = /\.(dll|addon64|addon32)$/i.test(candidate.name);
  const matches=p => p.component === candidate.component && (p.archiveSha256 === candidate.sha256 ||
    p.releaseArchives?.some(a => a.sha256 === candidate.sha256) ||
    (directFile && p.files.length === 1 && p.files.some(f => f.rel.toLowerCase() === candidate.name.toLowerCase() && f.sha256 === candidate.sha256)));
  const first=packages.find(matches);
  // A retained ZIP may later pass a new compatibility check. Prefer the
  // game-selectable engine package produced by that check.
  if (first && first.files.every(f=>/\.zip$/i.test(f.rel)))
    return packages.find(p=>matches(p) && p.files.some(f=>!/\.zip$/i.test(f.rel))) || first;
  return first;
}
function retainUnadaptedArchive(c,state) {
  return (state.patchCheck || ['rhi-sr','rhi-rr','rhi-fg','intel-xefg','feeder','renodx','multipass'].includes(c.provider)) &&
    ['unsupported','route-version'].includes(state.assessment);
}
function archiveMember(pkg,c) {
  return pkg?.files.find(f=>/\.zip$/i.test(f.rel) && f.sha256===c.sha256 && f.size===c.size);
}
function withdrawnIds(tracked) {
  const ids = new Set(tracked.filter(row => row.withdrawn).map(row => row.packageId));
  for (const row of tracked) if (!row.withdrawn) ids.delete(row.packageId);
  return ids;
}
function releaseAssetNames(row) {
  return row?.assetNames || (row?.assetName ? [row.assetName] : []);
}

function additionFor(candidate) {
  const provider = PROVIDERS[candidate.provider];
  const component = candidate.component || componentFor(candidate.provider);
  const repo = candidate.repo || provider?.repo;
  if (!provider || !component || !repo || !candidate.tag) return null;
  const version = candidate.version || candidate.tag;
  const item = {component,repo,tag:candidate.tag,version};
  if (candidate.name) {
    item.assetName = candidate.name;
    if (candidate.url) item.assetUrl = candidate.url;
  }
  // The public and REST endpoints use different numeric IDs. Content hashes
  // also change on re-upload. Keep actual variants, including parallel model
  // archives under one release, while fixed payload tags encode r/hf in version.
  const variant = additionVariant(candidate.provider,candidate.name);
  return {key:JSON.stringify([component,repo,item.tag,version,variant]),item};
}
function previousAdditionHistory(index) {
  if (index.additionHistory) return index.additionHistory;
  const history = {};
  for (const provider of Object.keys(PROVIDERS)) {
    const rows = index.candidates.filter(item=>item.provider === provider);
    const previouslyChecked = index.sourcesVersion === SOURCES_VERSION ||
      (provider!=='rhi-streamline' && (index.sourcesVersion===7 || index.sourcesVersion===6 && provider!=='optiscaler-presr'));
    const full = !!index.checkedAt && !index.errors.some(error=>error.provider === provider) && (previouslyChecked || rows.length > 0);
    if (full || rows.length) history[provider] = {full,latest:false,seen:rows.map(additionFor).filter(Boolean).map(entry=>entry.key)};
  }
  return history;
}
function newerThanLatest(candidate, lastTag, observed, beforeKnownTag) {
  const published = Date.parse(candidate.publishedAt);
  if (Number.isFinite(published) && Number.isFinite(observed)) return published > observed;
  if (beforeKnownTag !== undefined) return beforeKnownTag;
  // The last observed tag may have been withdrawn. Only compare unambiguous numeric tags.
  const numberedTag = /^v?\d+(?:\.\d+){0,3}$/i;
  return numberedTag.test(lastTag) && numberedTag.test(candidate.tag) &&
    candidate.tag.replace(/^v/i,'').localeCompare(lastTag.replace(/^v/i,''),'en',{numeric:true}) > 0;
}
function recordAdditions(old, index, observations, checkedAt) {
  const history = {...previousAdditionHistory(old)};
  const hadBaseline = Object.keys(history).length > 0;
  const freshAdditions = [];
  for (const {providers,items,coverage,tag} of observations) {
    for (const provider of providers) {
      const prior = history[provider];
      const seen = new Set(prior?.seen);
      const candidates = items.filter(item=>item.provider === provider && !item.stale);
      // An incomplete first page cannot establish that absent historical
      // releases are new. The first complete traversal fills those gaps.
      if (coverage === 'partial' && !candidates.length) continue;
      const lastTag = prior?.latestTag || (prior?.latest && old.candidates.find(c => c.provider === provider)?.tag);
      const lastIndex = lastTag ? candidates.findIndex(c => c.tag === lastTag) : -1;
      const observed = Date.parse(prior?.latestAt || old.publishedCheck?.at || old.checkedAt);
      for (const [i,candidate] of candidates.entries()) {
        const entry = additionFor(candidate);
        if (!entry || seen.has(entry.key)) continue;
        seen.add(entry.key);
        if (prior?.full || prior?.latest && (coverage === 'latest' || candidate.tag === lastTag ||
            newerThanLatest(candidate,lastTag,observed,lastIndex >= 0 ? i < lastIndex : undefined)))
          freshAdditions.push(entry.item);
      }
      history[provider] = {...prior,seen:[...seen],full:!!prior?.full || coverage === 'full',latest:!!prior?.latest || coverage === 'latest',
        ...(coverage === 'latest' && {latestTag:tag,latestAt:checkedAt})};
    }
  }
  const modelItems = freshAdditions.filter(item=>item.component === 'dlss-nr');
  index.additionHistory = history;
  if (freshAdditions.length) index.recentAdditions = {checkedAt,items:freshAdditions};
  else if (old.recentAdditions) index.recentAdditions = old.recentAdditions;
  if (modelItems.length) index.recentModelAdditions = {checkedAt,items:modelItems};
  else if (old.recentModelAdditions) index.recentModelAdditions = old.recentModelAdditions;
  return {freshAdditions,initialCheck:!hadBaseline && Object.keys(history).length > 0};
}
function trackLocalReleases(tracked, candidates, packages) {
  for (const item of candidates) {
    const def = PROVIDERS[item.provider];
    // A tag-only source or a permanent multi-asset tag has no stable release history.
    if (!def || def.versionTag || def.releaseTag || !item.tag || !stable({tag_name:item.tag, prerelease:item.prerelease})) continue;
    const pkg = findCachedPackage(packages, item, pinnedModelFor(item));
    if (!pkg) continue;
    const key = JSON.stringify([item.provider, item.tag, pkg.id]);
    const row = tracked.get(key);
    const assetNames = new Set(releaseAssetNames(row));
    const tagged = isTaggedModel(item);
    if (!tagged) assetNames.add(item.name);
    tracked.set(key, {provider:item.provider, component:item.component, tag:item.tag, packageId:pkg.id,
      assetNames:[...assetNames], taggedModel:tagged || !!row?.taggedModel, withdrawn:row?.withdrawn || false});
  }
}
class ComponentUpdates{
  constructor(library,{fetcher=globalThis.fetch,onProgress=()=>{}}={}){this.lib=library;this.fetcher=fetcher;this.onProgress=onProgress;this.cache=path.join(library.root,'updates.json');this.busy=false;this.controller=null;this.checkController=null;this.discardOnAbort=false;}
  cancel({discard=false}={}){if(discard)this.discardOnAbort=true;this.controller?.abort();this.checkController?.abort();return{ok:true};}
  readIndex(){
    let text;
    try { text = fs.readFileSync(this.cache, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return emptyIndex();
      throw fail('无法读取组件更新缓存：' + path.basename(this.cache));
    }
    let index;
    try { index = JSON.parse(text); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return emptyIndex(true);
    }
    // This is replaceable release metadata, not the installed package catalog.
    // Keep viewing read-only; the next explicit check rebuilds the damaged cache.
    if (!validIndex(index)) return emptyIndex(true);
    if (index.sourcesVersion === SOURCES_VERSION) return index;
    // Reparse the releases when provider rules change, even for unchanged GitHub ETags.
    return {...index, nextCheckAt:index.errors.some(e => e.message === 'GitHub 请求已限流') ? index.nextCheckAt : 0,
      candidates:index.candidates.filter(c => Object.hasOwn(PROVIDERS,c.provider)),
      errors:index.errors.filter(e => Object.hasOwn(PROVIDERS,e.provider)),
      etags:{}};
  }
  withLocalModels(index) {
    const packages = this.lib.catalog().packages;
    const {MODEL_DATABASE} = require('./neural-models');
    const patches = patchRecords.index(this.lib.userData);
    const runtimePacks = [...require('./runtime-catalog.json').packs,...patches.packs.values()];
    const {trackedReleases = [], additionHistory, ...publicIndex} = index;
    const localIds = new Set(packages.map(pkg => pkg.id));
    const withdrawn = withdrawnIds(trackedReleases);
    return {...publicIndex, withdrawn:trackedReleases.filter(row => withdrawn.has(row.packageId) && localIds.has(row.packageId)), candidates:index.candidates.map(c => {
      const pinned = pinnedModelFor(c);
      const proof=patchRecords.releaseRecord(patches,c);
      const releaseState=componentCompatibility(c,this.lib.userData,patches);
      const archiveOnly=retainUnadaptedArchive(c,releaseState);
      const cached=findCachedPackage(packages,c,pinned,!!proof?.issue || archiveOnly);
      const zip=archiveMember(cached,c);
      const needsExtraction=zip && !PROVIDERS[c.provider]?.keepArchive && (releaseState.gameSelectable || releaseState.ready);
      const checkRelease=releaseState.patchCheck || archiveOnly || needsExtraction;
      const compatibility=needsExtraction ? {kind:'pending',ready:false,assessment:'verify',patchCheck:true,label:'待核验兼容性',
        reason:'原包已缓存，校验并提取文件后即可在游戏页选择。'} :
        archiveOnly && !releaseState.patchCheck ? {...releaseState,patchCheck:true} :
        cached && !checkRelease ? componentCompatibility(cached,this.lib.userData,patches) : releaseState;
      const requiresArchiveDownload=!!cached && !zip &&
        (compatibility.assessment==='verify' && compatibility.patchCheck || archiveOnly);
      const engine = ['encore','mfg-universal'].includes(c.component) ? require('./engine-packages').describe(c.component,checkRelease ? c : cached || c,this.lib.userData,patches) : undefined;
      const dllHash = c.name?.toLowerCase() === MODEL_NAME ? c.sha256 :
        pinned?.modelSha256 || cached?.files.find(file => file.rel === MODEL_NAME)?.sha256;
      const direct = DEFINITIONS[c.component]?.files;
      const fingerprints = cached?.files || (dllHash ? [{rel:MODEL_NAME,sha256:dllHash}] :
        direct?.length === 1 && direct[0].toLowerCase() === c.name?.toLowerCase() && c.sha256 ? [{rel:direct[0],sha256:c.sha256}] : []);
      const paired = runtimePacks.find(pack => pack.component === c.component && (
        (c.sha256 && pack.sha256 === c.sha256) ||
        (fingerprints.length && fingerprints.every(f => pack.files.some(file =>
          path.basename(file.path).toLowerCase() === f.rel.toLowerCase() && file.sha256 === f.sha256)))
      ));
      const checking=archiveOnly || compatibility.patchCheck && ['verify','unsupported'].includes(compatibility.assessment);
      const metadata = {cachedPackageId:cached?.id, ...(requiresArchiveDownload && {requiresArchiveDownload:true}),
        compatibility, engine, pairedPackId:checking ? undefined : paired?.id};
      if (c.component !== 'dlss-nr') return {...c, ...metadata};
      const catalogModelId = dllHash ? MODEL_DATABASE.find(model => model.sha256 === dllHash)?.id : undefined;
      return {...c, ...metadata, downloadId:pinned?.id, catalogModelId,
        modelRequirements:modelRequirements({...c,files:cached?.files,dllSha256:dllHash})};
    })};
  }
  status(){return this.withLocalModels(this.readIndex());}
  withdrawnPackageIds() {
    return withdrawnIds(this.readIndex().trackedReleases || []);
  }
  downloaded(pkg,release) {
    const checks=patchRecords.index(this.lib.userData);
    const componentVersion=patchRecords.releaseRecord(checks,release)?.runtime?.version || runtimePolicy.offer(release)?.version || release.version || pkg.version;
    const archiveState=archiveMember(pkg,release) && componentCompatibility(release,this.lib.userData,checks);
    const compatibility=archiveState?.assessment==='unsupported' ? archiveState : componentCompatibility(pkg,this.lib.userData,checks);
    return {ok:true,package:pkg,componentVersion,componentName:DEFINITIONS[pkg.component].name,compatibility};
  }
  async check({published = false} = {}) {
    if (this.pendingCheck) return this.pendingCheck;
    if (this.busy) throw fail('组件更新正在进行');
    const old = this.readIndex();
    const nextCheckAt = old.nextCheckAt ?? (Date.parse(old.checkedAt) + CHECK_INTERVAL_MS);
    const throttled = Date.now() < nextCheckAt;
    const needsPublished = index => published && index.errors.some(e=>e.message === 'GitHub 请求已限流') &&
      !(Date.now() - Date.parse(index.publishedCheck?.at) < (index.publishedCheck?.checked ? CHECK_INTERVAL_MS : 60000));
    if (throttled && !needsPublished(old)) return {ok:true, ...this.withLocalModels(old), nextCheckAt, cached:true,freshAdditions:[]};
    this.busy = true;
    this.checkController = new AbortController();
    const signal = this.checkController.signal;
    this.pendingCheck = (async () => {
      let index = old;
      let observations = [];
      if (!throttled) {
        ({index,observations} = await this.collectReleases(old,signal));
        if (!needsPublished(index)) return this.saveCheck(old,index,observations,signal);
      }
      const limited = new Set(index.errors.filter(e=>e.message === 'GitHub 请求已限流').map(e=>e.provider));
      const repos = [...providersByRepo].filter(([,keys])=>keys.some(key=>limited.has(key)));
      const pages = await Promise.allSettled(repos.map(([repo,keys])=>publishedRelease(repo,keys,index.candidates,this.fetcher,signal)));
      signal.throwIfAborted();
      let retained = index.candidates;
      const fresh = [], etags = {...index.etags};
      const tracked = new Map((index.trackedReleases || []).map(row => [JSON.stringify([row.provider,row.tag,row.packageId]),row]));
      const packages = this.lib.catalog().packages;
      trackLocalReleases(tracked,index.candidates,packages);
      for (const [i,page] of pages.entries()) {
        if (page.status !== 'fulfilled') continue;
        const [repo,providers] = repos[i];
        const {coverage,tag,items} = page.value;
        const covered = row => providers.includes(row.provider) && (coverage === 'full' || row.tag === tag);
        retained = retained.filter(row => !covered(row));
        fresh.push(...items);
        observations.push({providers,items,coverage,tag});
        delete etags[repo];
        const confirmed = new Map();
        trackLocalReleases(confirmed,items,packages);
        for (const [key,row] of tracked) {
          if (!covered(row) || confirmed.has(key)) continue;
          // An asset without a digest cannot establish which cached build it contains.
          // A standalone model release does not enumerate independent Git LFS pointers.
          if (row.taggedModel || items.some(item => item.provider === row.provider && item.tag === row.tag &&
              !item.sha256 && releaseAssetNames(row).includes(item.name))) continue;
          tracked.set(key,{...row,withdrawn:true});
        }
        for (const [key,row] of confirmed) tracked.set(key,row);
      }
      const checkedAt = new Date().toISOString();
      const snapshot = {...index,checkedAt,candidates:[...fresh,...retained],etags,trackedReleases:[...tracked.values()],
        publishedCheck:{at:checkedAt,checked:pages.filter(p=>p.status === 'fulfilled').length,total:pages.length}};
      return this.saveCheck(old,snapshot,observations,signal);
    })().catch(error => {
      if (signal.aborted) return {ok:true,cancelled:true,cached:true,...this.withLocalModels(this.readIndex()),freshAdditions:[],message:'已取消检查，保留上次结果。'};
      throw error;
    }).finally(() => {
      this.pendingCheck = null;
      this.checkController = null;
      this.busy = false;
    });
    return this.pendingCheck;
  }

  async refreshReleases(old, parentSignal) {
    const {index,observations} = await this.collectReleases(old,parentSignal);
    return this.saveCheck(old,index,observations,parentSignal);
  }
  async saveCheck(old,index,observations,signal) {
    const outcome = recordAdditions(old,index,observations,index.checkedAt);
    signal?.throwIfAborted();
    await journal.atomicJson(this.cache,index);
    return {ok:true,...this.withLocalModels(index),...outcome};
  }
  async collectReleases(old, parentSignal) {
    const etags = {...old.etags};
    let limitedUntil = 0;
    let budgetCheckAt = 0;
    const readPage = async (url, etag) => {
      parentSignal?.throwIfAborted();
      if (limitedUntil) throw fail('GitHub 请求已限流');
      const headers = {Accept:'application/vnd.github+json', 'User-Agent':'NeuralFrame-Component-Library'};
      if (etag) headers['If-None-Match'] = etag;
      const response = await this.fetcher(url, {headers, signal:requestSignal(parentSignal, 30000)});
      let responseLimit = rateLimitDeadline(response, Date.now());
      limitedUntil = Math.max(limitedUntil, responseLimit);
      if (response.ok || response.status === 304) {
        const remaining = response.headers.get('x-ratelimit-remaining');
        const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
        if (remaining !== null && /^\d+$/.test(remaining) && reset > Date.now()) {
          const rounds = Math.max(1, Math.floor(Number(remaining) / providersByRepo.size));
          budgetCheckAt = Math.max(budgetCheckAt, Date.now() + Math.ceil((reset - Date.now()) / rounds));
        }
      }
      if (response.status === 304 && etag) return response;
      if (!response.ok) {
        if (!responseLimit && response.status === 403 && response.body) {
          const detail = await bounded(response, 64 * 1024);
          if (/rate limit/i.test(detail.toString())) {
            responseLimit = Date.now() + CHECK_INTERVAL_MS;
            limitedUntil = Math.max(limitedUntil, responseLimit);
          }
        } else await response.body?.cancel();
        if (responseLimit) throw fail('GitHub 请求已限流');
        throw fail('下载服务返回 HTTP ' + response.status);
      }
      return response;
    };
    const packages = this.lib.catalog().packages;
    const localIds = new Set(packages.map(pkg => pkg.id));
    const results = await mapLimit([...providersByRepo], 3, async ([repo, providers]) => {
      const previous = old.candidates.filter(item => providers.includes(item.provider));
      const tracked = new Map((old.trackedReleases || []).filter(row => providers.includes(row.provider) && localIds.has(row.packageId))
        .map(row => [JSON.stringify([row.provider, row.tag, row.packageId]), row]));
      trackLocalReleases(tracked, previous, packages);
      const trackedModelTags = new Set([...tracked.values()].filter(row => row.taggedModel ||
        (row.provider === MODEL_PROVIDER && row.taggedModel === undefined && row.assetName === MODEL_NAME)).map(row => row.tag));
      // A release-list ETag cannot validate the independently served Git LFS pointers.
      const useEtag = !trackedModelTags.size && !previous.some(isTaggedModel);
      const repoErrors = [];
      const def = PROVIDERS[providers[0]];
      const endpoint = def.releaseTag ? '/releases/tags/' + encodeURIComponent(def.releaseTag)
        : (def.versionTag ? '/tags' : '/releases') + '?per_page=100';
      const base = 'https://api.github.com/repos/' + repo + endpoint;
      const entries = new Map();
      let singlePageTag, incomplete = false;
      try {
        for (let page = 1; ; page++) {
          const response = await readPage(page === 1 ? base : base + '&page=' + page, page === 1 && useEtag && etags[repo]);
          if (response.status === 304) return {providers,coverage:'full',items:previous.map(item => ({...item, stale:false})), tracked:[...tracked.values()], errors:repoErrors};
          const data = JSON.parse((await bounded(response, 12 * MB)).toString());
          const rows = def.releaseTag && data?.tag_name === def.releaseTag ? [data] : data;
          if (!Array.isArray(rows)) throw fail('版本列表格式错误');
          for (const item of rows) {
            const tag = def.versionTag ? item?.name : item?.tag_name;
            if (typeof tag !== 'string' || !tag.trim() || (!def.versionTag && item.assets != null &&
                !(Array.isArray(item.assets) && item.assets.every(asset => typeof asset?.name === 'string' && asset.name.trim())))) throw fail('版本列表格式错误');
            // Offset pagination can shift while a new release is published. A
            // duplicate means the traversal cannot prove another tag disappeared.
            if (entries.has(tag)) incomplete = true;
            else entries.set(tag, item);
          }
          const next = !def.releaseTag && /<([^>]+)>;\s*rel="next"/i.exec(response.headers.get('link') || '');
          if (!next) {
            // A first-page ETag cannot validate changes to an older page.
            if (page === 1 && rows.length < 100) singlePageTag = response.headers.get('etag');
            break;
          }
          if (Number(new URL(next[1]).searchParams.get('page')) !== page + 1) throw fail('版本列表分页错误');
        }
      } catch (error) {
        parentSignal?.throwIfAborted();
        for (const provider of providers) repoErrors.push({provider, message:error.message});
        if (!entries.size) return {items:previous.map(item => ({...item, stale:true})), tracked:[...tracked.values()], errors:repoErrors};
        incomplete = true;
      }
      if (incomplete && !repoErrors.length) for (const provider of providers) repoErrors.push({provider,message:'版本列表分页错误'});
      const releases = [...entries.values()];
      const models = repo === MODEL_REPO && await smarterGamersModels(releases, this.fetcher, previous, trackedModelTags, repoErrors, parentSignal);
      const items = models ? models.items : providers.flatMap(key => candidates(releases, key));
      if (singlePageTag && !repoErrors.length && !trackedModelTags.size && (!models || models.standaloneOnly)) etags[repo] = singlePageTag;
      else delete etags[repo];
      if (incomplete) items.push(...previous.filter(item => !entries.has(item.tag)).map(item => ({...item, stale:true})));
      const published = new Map();
      trackLocalReleases(published, [...items.filter(item => !item.stale), ...(models ? models.pointers : [])], packages);
      for (const [key,row] of published) if (!tracked.has(key)) tracked.set(key,row);
      const records = [...tracked].map(([key,row]) => {
        if (incomplete) return row;
        const release = entries.get(row.tag);
        if (!release || !stable(release)) return {...row,withdrawn:true};
        const names = releaseAssetNames(row);
        const current = published.get(key);
        if (current) return {...current,assetNames:[...new Set([...names,...current.assetNames])],taggedModel:current.taggedModel || !!row.taggedModel};
        if (models && models.failedTags.has(row.tag)) return row;
        const def = PROVIDERS[row.provider];
        if (!Array.isArray(release.assets) || release.assets.some(asset =>
          (names.length ? names.includes(asset.name) : def.asset.test(asset.name)) &&
          (!/^sha256:[a-f0-9]{64}$/i.test(asset.digest) || !allowedAsset(asset.browser_download_url,def.repo)))) return row;
        return {...row,withdrawn:true};
      });
      return {providers,coverage:incomplete || repoErrors.length ? 'partial' : 'full',items, tracked:records, errors:repoErrors};
    });
    parentSignal?.throwIfAborted();
    const items = results.flatMap(result => result.items);
    const errors = results.flatMap(result => result.errors);
    const now = Date.now();
    const result = {sourcesVersion:SOURCES_VERSION, checkedAt:new Date(now).toISOString(), nextCheckAt:Math.max(now + CHECK_INTERVAL_MS, limitedUntil, budgetCheckAt), candidates:items, trackedReleases:results.flatMap(result=>result.tracked), errors};
    return {index:{...result,etags},observations:results.filter(result=>result.coverage)};
  }
  async download(id,{mirror='',priority='mirror'}={}){if(this.busy)throw fail('组件更新正在进行');this.busy=true;this.controller=new AbortController();let temp;
    await sweepPartials(this.lib.root).catch(()=>{});
    try{const c=pinnedModels.find(p=>p.id===id) || this.readIndex().candidates.find(c=>c.id===id),provider=c&&PROVIDERS[c.provider];
      if(!c||!provider||componentFor(c.provider)!==c.component||!c.downloadable||!provider.asset?.test(c.name)||!validDownloadUrl(c,provider)||!/^([a-f0-9]{64})$/.test(c.sha256))throw fail('下载记录无效或缺少 SHA-256，请重新检查更新');
      this.onProgress({stage:'prepare',name:c.name,loaded:0,total:c.size});
      const pinned = pinnedModelFor(c);
      const patches=require('./component-patches'), policy=require('./component-patch-policy');
      const snapshot=patches.index(this.lib.userData), knownPatch=patches.releaseRecord(snapshot,c);
      const releaseState=componentCompatibility(c,this.lib.userData,snapshot);
      const checkPatch=policy.offer(c) && (!knownPatch || knownPatch.issue) && !releaseState.gameSelectable;
      const retainArchive=!checkPatch && retainUnadaptedArchive(c,releaseState);
      let opti = c.component === 'optiscaler' && (knownPatch?.release || require('./optiscaler').RELEASES.find(r=>r.sha256===c.sha256 && r.url===c.url));
      const prepareOpti = archiveSource => require('./optiscaler').ensureOptiScaler(this.lib.userData,opti.version,this.controller.signal,{
        archiveSource,checkedRelease:opti,mirror,priority,fetcher:this.fetcher,onProgress:this.onProgress,purgeOnAbort:()=>this.discardOnAbort
      });
      const cached = findCachedPackage(this.lib.catalog().packages, c, pinned,!!knownPatch?.issue || retainArchive);
      let cachedArchive;
      if (cached) {
        this.onProgress({stage:'verify',name:c.name,loaded:0,total:c.size});
        const verified = await this.lib.verify(cached).catch(() => null);
        this.controller.signal.throwIfAborted();
        const zip=archiveMember(verified,c);
        if (verified && !checkPatch && (retainArchive ? zip : !zip || provider.keepArchive) &&
            (!knownPatch?.runtime || runtimePolicy.matches(knownPatch.runtime,verified))) {
          if (c.component==='dlss-nr' && !modelRequirements(verified)) {
            const model=await this.lib.importPackage({...verified,files:{[MODEL_NAME]:safe(this.lib.directory(verified),MODEL_NAME)}},this.controller.signal);
            return this.downloaded(model,c);
          }
          if (opti) {
            const zip = verified.files.find(f=>f.sha256===opti.sha256);
            await prepareOpti(zip && safe(this.lib.directory(verified),zip.rel));
            this.controller.signal.throwIfAborted();
          }
          return this.downloaded(verified,c);
        }
        if (zip) cachedArchive=safe(this.lib.directory(verified),zip.rel);
      }
      if (!Number.isSafeInteger(c.size) || c.size <= 0 || c.size > 512 * MB) throw fail('组件文件大小超出范围');
      temp=safe(this.lib.root,'downloads/'+crypto.randomUUID());await fs.promises.mkdir(temp,{recursive:true});
      const archive=cachedArchive || safe(temp,c.name);
      try {
        if (!cachedArchive) await downloadWithSources(c, {
          cacheRoot:this.lib.root, destination:archive, fetcher:this.fetcher, signal:this.controller.signal, mirror, priority,
          purgeOnAbort:()=>this.discardOnAbort,
          onProgress:(loaded,source,sourceReason,connections)=>this.onProgress({stage:'download',name:c.name,loaded,total:c.size,source,sourceReason,connections})
        });
      } catch (cause) { throw fail(cause.message); }
      this.onProgress({stage:'verify',name:c.name,loaded:c.size,total:c.size});
      const signal = this.controller.signal;
      signal.throwIfAborted();
      const modelRelease = c.provider === MODEL_PROVIDER;
      let files,assessment,record=knownPatch;
      if (/\.zip$/i.test(c.name) && !retainArchive && (!provider.keepArchive || checkPatch)) {
        const dest=safe(temp,'unpacked');
        await fs.promises.mkdir(dest);
        await unpack(archive,dest,signal);
        if (checkPatch) {
          assessment=await policy.assess(c,dest,{signal,fetcher:this.fetcher});
          record=patches.describe(c,assessment);
          opti=record?.release || opti;
        }
        if (!provider.keepArchive && !assessment?.issue) {
          files=record?.runtime ? Object.fromEntries(record.runtime.files.map(f=>[f.rel,safe(dest,f.archivePath)])) : await mapFiles(dest,c.component);
        }
      }
      if (opti) {
        try { await prepareOpti(archive); }
        catch (error) {
          signal.throwIfAborted();
          if (!assessment?.members || !['componentNetwork','errOptiPayload','componentIntegrity'].includes(error.code)) throw error;
          assessment={issue:'preparation'};
        }
      }
      if (!files) files = {[modelRelease ? MODEL_NAME : c.name]:archive};
      if (pinned && require('./neural-models').inspectNeuralModelBinary(files[MODEL_NAME]).sha256 !== pinned.modelSha256) {
        throw fail('RankFTW 发布包内的模型 DLL 指纹不匹配');
      }
      const runtimeVersion=record?.runtime?.version;
      const p=await this.lib.importPackage({component:c.component,version:modelRelease || pinned ? undefined : runtimeVersion || c.version || c.tag,files,source:provider.repo,releaseUrl:c.releaseUrl,archiveSha256:c.sha256,patchArchive:!!assessment?.issue || retainArchive,trustedAdapter:false},signal);
      if (assessment) await patches.save(this.lib.userData,c,assessment);
      return this.downloaded(p,c);
    }catch(e){
      if(this.controller.signal.aborted)return{ok:false,cancelled:true,discarded:this.discardOnAbort,message:this.discardOnAbort?'下载已取消，临时分段已清理，未修改游戏文件':'下载已暂停，已保留进度；再次下载将继续，未修改游戏文件'};
      throw e;
    }
    finally{this.controller=null;try{if(temp)await fs.promises.rm(safe(this.lib.root,path.relative(this.lib.root,temp)),{recursive:true,force:true});}finally{this.busy=false;this.discardOnAbort=false;}}
  }
}
module.exports={ComponentUpdates,candidates,stable,allowedAsset,unpack,mapFiles};
