'use strict';
// A release label never grants installation support. These fingerprints refer
// to upstream originals whose configuration contracts have been reviewed.
const fs = require('node:fs');
const path = require('node:path');
const pe = require('./pe');
const NOTICE = Object.freeze({name:'THIRD-PARTY-NOTICES.md', size:27855,
  sha256:'6263f24f369203089e617aad6be05f0c1103891e4f928d0da66da51ba1dc3939'});
const MFG_LICENSE = Object.freeze({name:'MFG-Unlocker-LICENSE.txt',size:1071,
  sha256:'433da96087fd9b91afd44c6350ca92da53167c9636a0a71e428f71036d8c372f'});
const MFG_180_STREAMLINE = Object.freeze([
  Object.freeze({name:'RTXMFG-Streamline/sl.interposer.dll', size:652928,
    sha256:'8c87c9499461da561edd529aa9bf7831d67d7b94ebb1c1a5ed54ef4934e1ea4c'}),
  Object.freeze({name:'RTXMFG-Streamline/LICENSE-Streamline.txt', size:1591,
    sha256:'7b6f23e7d6f3ad6292f9308d2b42cdc3d82ae4e9b2abb55f230279d83bedd43d'}),
  Object.freeze({name:'RTXMFG-Streamline/Streamline-3rd-party-licenses.md', size:14682,
    sha256:'cb251639994465f31d2178c16acedf1ff4f9cef1c370a09782ed36d4c86c1dca'})
]);
const ENGINES = Object.freeze({
  'mfg-universal':Object.freeze({name:'MFGUnlocker.dll', marker:'MFGUnlocker', notice:MFG_LICENSE, noticePack:'mfg-license', versions:Object.freeze([
    {version:'1.8.1',size:18609664,sha256:'9e2173a119684b0352f3390cd762905239ffcc23ad52b1011949700c5d1e8fa7',
      archiveSha256:'76c935760981f9870f63d5d0295ae75d4eeb69c97ccc6bdfc32fcdfab414fd1a',recommended:false,optionalUpdate:true,
      streamlineFiles:MFG_180_STREAMLINE,
      capabilities:{neuralStrengths:true,neuralPresets:true,dx11NeuralRendering:true,diagnosticLogging:true,
        xeMfgStreamline:true,modFolder:true,sceneFeed:true,sceneFeedStreamline:true,xemfgOffFrame:true,blockHudless:true,optiScalerPluginApi:true}},
    {version:'1.8.0',size:18035712,sha256:'a47812c928da82cb759a4bb1da013d8a6cb3ccbbe75115b362f7b681f072f795',
      archiveSha256:'c8a63cc6a20f42398d264d2af706adb47127389059e6ff4f0d64b71511e4189f',recommended:false,optionalUpdate:true,
      streamlineFiles:MFG_180_STREAMLINE,
      capabilities:{neuralStrengths:true,neuralPresets:true,dx11NeuralRendering:true,diagnosticLogging:true,
        xeMfgStreamline:true,modFolder:true,sceneFeed:true,sceneFeedStreamline:true,xemfgOffFrame:true,blockHudless:true,optiScalerPluginApi:true}},
    {version:'1.7.3',size:15880704,sha256:'ae31d1d40ad47c017e7a61c94b40ee828475ebc544bf4a84711c70b7fa46db7c',
      archiveSha256:'004a22747fd00aa0ea906b5d9a6f2f7ef35578631b7f3849da73cba811cd1222',optionalUpdate:true,
      capabilities:{neuralStrengths:true,neuralPresets:true,dx11NeuralRendering:true,diagnosticLogging:true,xeMfgStreamline:true}},
    {version:'1.7.2', size:15782400, sha256:'a9b1c01727fa72763bef8f604e44ec165ce1c98272de00719572b766a11cf28f',
      archiveSha256:'e002d624e3e7ba5cedab7211043c096fe8f555c30ff43500235a0686c7893f22', recommended:true,
      capabilities:{neuralStrengths:true, neuralPresets:true, dx11NeuralRendering:true, diagnosticLogging:true, xeMfgStreamline:true}},
    {version:'1.7.1', size:7389696, sha256:'5a389e6cad23b2b607e1dc224e9e86ee32d6ef46f0557b6c6f8137feadf0aa74',
      archiveSha256:'c85cb2a9e74f39be744fada4a1a75d72c606f73315114f334ad7755a3a13005d', recommended:false,
      capabilities:{neuralStrengths:true, neuralPresets:true, dx11NeuralRendering:true, diagnosticLogging:true}},
    {version:'1.7.0', size:14445568, sha256:'e6b6e6b70a6ed3af839c9647a32fc22660ae6b2d655062c5c072246c91fc10c7',
      archiveSha256:'5bd19d03288e1ece1d0bb2030ac072b36758045028da192044dcaad73fd901dd', recommended:false,
      capabilities:{neuralStrengths:true, neuralPresets:false, dx11NeuralRendering:false, diagnosticLogging:false}}
  ])}),
  encore:Object.freeze({name:'rtx-encore.dll', marker:'RTX Encore', notice:NOTICE, versions:Object.freeze([
    {version:'2.5.2',size:47324160,sha256:'6c0dc8c78f54c737e09ba06cbf1eea287e11833aa51dad4753cc74c07f94036c',
      archiveSha256:'28f7e1c261e607c56fc847f9f176f685e018c3f711248bb264822b379eb4edd4',optionalUpdate:true,
      notice:Object.freeze({name:NOTICE.name,size:29109,sha256:'57ce4dda7399aa824025afa6eee08a13dd77151ef11680728764a38a207758c1'}),
      capabilities:{nrPassPlacement:true,dlssCustomScale:true,dlssCustomScaleMin:33,spatialUpscaling:true}},
    {version:'2.5.1', size:47321600, sha256:'7701f6aec1561efada29e64aaedc9a7bf01721d481f29d333df0b682922b9758',
      archiveSha256:'89bd4fa597276bb9c36a89f8bfad704d581cb8aa577ad1e6b47777933f151552', recommended:true,
      notice:Object.freeze({name:NOTICE.name,size:29109,sha256:'57ce4dda7399aa824025afa6eee08a13dd77151ef11680728764a38a207758c1'}),
      capabilities:{nrPassPlacement:true, dlssCustomScale:true, dlssCustomScaleMin:33, spatialUpscaling:true}},
    {version:'2.5.0', size:47319040, sha256:'58fff4489e2222cb263e17142613693869acec458e0fa0b7ab260482fbf8c762',
      archiveSha256:'249a22ff63bbbeedc29d1509c1f7bb21570e18cf09a1ae3eeba775855beacbda', recommended:false,
      notice:Object.freeze({name:NOTICE.name,size:29109,sha256:'57ce4dda7399aa824025afa6eee08a13dd77151ef11680728764a38a207758c1'}),
      capabilities:{nrPassPlacement:true, dlssCustomScale:true, dlssCustomScaleMin:33, spatialUpscaling:true}},
    {version:'2.4.2', size:46874112, sha256:'13ab03f79d56743c5c2f4481c91adde549ddb57e2e8b1003ca864d6b5be83c82',
      archiveSha256:'faea3e52dd2dbf2f1ea181a18bb4c7f604a12313292581014e9c6b525e0aa70d', recommended:false,
      capabilities:{nrPassPlacement:true, dlssCustomScale:true, dlssCustomScaleMin:33}},
    {version:'2.4.1', size:46694400, sha256:'9a6dcc15058919618959edfa4510f5ffb913f4facf265c99ca3c49bc49c170c2',
      archiveSha256:'e5383604a9289c70c8a47e73e4c22503c9e5834d9ed0058dc4754b3d79409202', recommended:false,
      capabilities:{nrPassPlacement:true, dlssCustomScale:true, dlssCustomScaleMin:33}},
    {version:'2.3.0', size:46168064, sha256:'b668a747e5eba576b544e4c6a790ce9c2d52b80389fe4f6ec999b6020f612471',
      archiveSha256:'6891cd827ec9dbadf2c4b2d14ab883e6e3e5b0c6a7914ea22cc9d55be79d64c6', recommended:false,
      capabilities:{nrPassPlacement:false, dlssCustomScale:true, dlssCustomScaleMin:50}}
  ])})
});
for (const engine of Object.values(ENGINES)) for (const version of engine.versions) {
  Object.freeze(version.capabilities); Object.freeze(version);
}
const fail = message => Object.assign(new Error(message), {code:'errComponentLibrary'});
function info(component, version) {
  return version ? {...version, component, verified:true, compatible:true,
    label:version.recommended ? '推荐版本 · 游戏页可选' : '已验证 · 游戏页可选',
    reason:version.autoVerified ? '已核验此补丁的文件、配置和配套依赖，可在对应游戏路线中选择。' : '文件指纹与已适配原版一致；由游戏安装路线应用。', capabilities:{...version.capabilities}}
    : {component, verified:false, compatible:false, recommended:false, capabilities:{},
      label:'未验证', reason:'此文件指纹尚未验证配置协议和加载链；可下载保留，暂不能应用。'};
}
function identify(component, sha256, root, snapshot) {
  return info(component, ENGINES[component]?.versions.find(v=>v.sha256===sha256) ||
    (sha256 && (snapshot || require('./component-patches').index(root)).engines.get(component+'/'+sha256)));
}
function recommended(component) {
  return info(component, ENGINES[component]?.versions.find(v=>v.recommended));
}
// The offline reviewer must compare against the same exact builds as the app.
// Local auto-verification records do not change the shipped baseline.
function reviewedVersions(component) {
  return ENGINES[component]?.versions.slice() || [];
}
function byVersion(component, version, sha256, root) {
  if (sha256) {
    const exact=identify(component,sha256,root);
    return exact.version===version ? exact : undefined;
  }
  return ENGINES[component]?.versions.find(v=>v.version===version);
}
function describe(component, pkg = {}, root,snapshot) {
  const engine = ENGINES[component];
  if (!engine || pkg.component && pkg.component !== component) return info(component);
  // Once actual file fingerprints exist, an archive association cannot hide a
  // different or damaged DLL. Archive identity is only a pre-download hint.
  if (Array.isArray(pkg.files)) {
    const files = pkg.files.filter(f=>path.basename(f.rel || f.path || '').toLowerCase()===engine.name.toLowerCase());
    if (files.length !== 1 || files[0].bitness && files[0].bitness !== 64) return info(component);
    const known = identify(component,files[0].sha256,root,snapshot);
    const version = known.compatible && (files[0].size == null || known.size===files[0].size) ? known : null;
    const notice = version?.notice || engine.notice;
    if (version && notice && pkg.files.some(f=>path.basename(f.rel || f.path || '').toLowerCase()===notice.name.toLowerCase() &&
        (f.sha256 !== notice.sha256 || (f.size != null && f.size !== notice.size)))) {
      return {...info(component),version:version.version,noticeMismatch:true,label:'配套声明与引擎版本不符',
        reason:'请重新导入与引擎版本匹配的原版第三方声明。'};
    }
    if (component === 'mfg-universal' && version) {
      const companions = pkg.files.filter(f => /^RTXMFG-Streamline\//i.test(String(f.rel || f.path || '').replace(/\\/g, '/')));
      const expected = version.streamlineFiles || [];
      if (companions.length) {
        const mismatched = companions.some(f => {
          const norm = String(f.rel || f.path || '').replace(/\\/g, '/').toLowerCase();
          const match = expected.find(item => item.name.toLowerCase() === norm);
          return !match || f.sha256 !== match.sha256 || (f.size != null && f.size !== match.size);
        });
        if (mismatched) {
          return {...info(component),version:version.version,streamlineMismatch:true,label:'配套 Streamline 文件与引擎版本不符',
            reason:'请重新导入原版 MFGUnlocker 发布包中的 RTXMFG-Streamline 文件；旧版引擎不支持携带该目录。'};
        }
      }
      // Only mark RTX Streamline scene feed ready when every verified companion file
      // is actually stored in this local package. DLL-only packages remain valid for
      // WuWa, XeMFG, OptiScaler, and AMD/Intel scene feed.
      version.capabilities.sceneFeedStreamline = expected.length > 0 && expected.every(spec => {
        const found = pkg.files.find(f => String(f.rel || f.path || '').replace(/\\/g, '/').toLowerCase() === spec.name.toLowerCase());
        return Boolean(found && found.sha256 === spec.sha256 && (found.size == null || found.size === spec.size));
      });
    }
    return version || info(component);
  }
  const hash = pkg.archiveSha256 || pkg.sha256;
  const checks=require('./component-patches');
  const checked=hash && (snapshot || checks.index(root));
  const record=checked && (pkg.provider ? checks.releaseRecord(checked,pkg) : checked.archive.get(component+'/'+hash));
  const pinned=hash && engine.versions.find(v=>v.sha256===pkg.sha256 || v.archiveSha256===hash);
  if (pinned && pkg.provider && (pkg.tag?.replace(/^v/i,'')!==pinned.version ||
      (pkg.name?.match(/\d+\.\d+\.\d+/)?.[0] || pinned.version)!==pinned.version)) {
    return {...info(component,record?.engine),releaseMismatch:!record?.engine};
  }
  return info(component,pinned || record?.engine);
}
async function checkedFile(file, expected) {
  const {digest} = require('./component-library');
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== expected.size || await digest(file) !== expected.sha256)
    throw fail('引擎组件文件已变化，请重新下载：' + path.basename(file));
  return file;
}
function legacyEncoreNotice() {
  return checkedFile(path.resolve(__dirname,'../../assets/licenses/RTX-Encore-2.3-2.4-NOTICES.md'),NOTICE);
}
async function resolve({component, packageId, userDataDir, payloadDir} = {}) {
  const engine = ENGINES[component];
  if (!engine) throw fail('未知的引擎组件');
  const {ComponentLibrary, safe} = require('./component-library');
  let filePath, metadata, noticePath;
  if (packageId) {
    if (!userDataDir) throw fail('无法读取引擎组件库');
    const library = new ComponentLibrary(userDataDir), pkg = library.package(packageId);
    metadata = describe(component, pkg,userDataDir);
    if (pkg.component !== component) throw fail('所选包与目标组件不匹配，请重新选择。');
    if (!metadata.compatible) {
      if (metadata.noticeMismatch || metadata.streamlineMismatch) throw fail(metadata.reason);
      throw fail('所选引擎版本未验证，请选择推荐版本或其他已验证版本。');
    }
    await library.verify(pkg);
    const entry = pkg.files.find(f=>f.rel.toLowerCase()===engine.name.toLowerCase());
    if (!entry) throw fail('引擎组件路径不正确');
    filePath = safe(library.directory(pkg), entry.rel);
    const expected = metadata.notice || engine.notice;
    const notice = expected && pkg.files.find(f=>f.rel===expected.name);
    if (notice) noticePath = await checkedFile(safe(library.directory(pkg),notice.rel),expected);
  } else {
    metadata = recommended(component);
    const pack = require('./runtime-catalog.json').packs.find(p=>p.id===component);
    const file = pack?.files.find(f=>path.basename(f.path)===engine.name);
    if (!file || file.sha256 !== metadata.sha256) throw fail('推荐引擎组件清单不一致');
    if (!payloadDir) throw fail('缺少配套组件缓存目录');
    filePath = safe(payloadDir, file.path);
  }
  try {
    await checkedFile(filePath, metadata);
  } catch (error) {
    if (packageId) throw error;
    throw Object.assign(fail('请先准备推荐引擎组件。'), {code:'errRuntimeComponents', dependencies:['runtime:'+component]});
  }
  if (pe.getBitness(filePath) !== 64 || !pe.findMarkers(filePath,[engine.marker]).has(engine.marker))
    throw fail('引擎组件角色或架构不匹配：' + engine.name);
  const expectedNotice = metadata.notice || engine.notice;
  if (!noticePath && component === 'encore' && expectedNotice === NOTICE)
    noticePath = await legacyEncoreNotice();
  if (!noticePath && expectedNotice && payloadDir) {
    const pack = require('./runtime-catalog.json').packs.find(p=>p.id===(engine.noticePack || component));
    const file = pack?.files.find(f=>path.basename(f.path)===expectedNotice.name && f.sha256===expectedNotice.sha256);
    if (file) try { noticePath = await checkedFile(safe(payloadDir,file.path),expectedNotice); } catch { /* Caller prepares notices if needed. */ }
  }
  return {...metadata, filePath, packageId:packageId || null, noticePath};
}
async function xeMfgSelection(packageId,options) {
  if (!packageId) return null;
  const selected = await resolve({component:'mfg-universal',packageId,userDataDir:options.userDataDir,payloadDir:options.payloadDir});
  if (!selected.capabilities.xeMfgStreamline) throw fail('所选引擎版本不支持当前 XeMFG 路线。');
  return selected;
}
module.exports = {describe, identify, recommended, reviewedVersions, byVersion, resolve, legacyEncoreNotice, xeMfgSelection};
