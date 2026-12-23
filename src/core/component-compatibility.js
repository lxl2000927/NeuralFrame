'use strict';
const { DEFINITIONS, PROVIDERS } = require('./component-definitions');
const runtimePacks = require('./runtime-catalog.json').packs;
const path = require('node:path');
const runtimePolicy = require('./runtime-release-policy');
const {legacySm86}=require('./sm86-builds');
const legacyStandard={kind:'route',ready:false,assessment:'route',gameSelectable:false,legacyOnly:true,
  label:'仅供维护旧安装',reason:'此 sm86 版本仅供已安装它的游戏继续使用。新安装请选择原版。'};
const pluginMatch={kind:'selectable',ready:true,assessment:'supported',gameSelectable:true,patchCheck:true,label:'可选择',
  reason:'此发布包与已适配的插件指纹一致，可在已启用该插件的游戏中选择。'};
// A pending, expired or withdrawn release may never have been checked. Keep
// failure evidence separate from patchCheck (which also marks eligible builds).
const unverified={kind:'pending',ready:false,assessment:'unsupported',label:'未验证'};
const failedCheck={...unverified,patchCheck:true,verificationIssue:'failed',label:'验证未通过'};
const groupedReasons = {
  anr:'ANR 完整包需要匹配宿主、模型数据、内核和配置格式，新组合需要一起适配。',
  'anr-addon':'ANR 附加包依赖现有 OptiScaler 宿主的提供程序接口和配套模型数据。',
  'xemfg-intel':'XeSS 帧生成与 XeLL 需要同一 SDK 的接口、签名和许可核验；插件路线使用宿主自带的运行库。',
  feeder:'Feeder 的客户端、宿主、着色器和叠加层控制协议需要成组匹配。',
  reshade:'该来源提供 ReShade 版本记录，游戏路线需要配套的插件加载器和 Vulkan 注册文件。',
  streamline:'Streamline 插件、加载器和 NGX 运行库按安装路线成组匹配。',
  'renodx-nr':'神经渲染插件还需要核对叠加层控制接口和已知驱动兼容问题。',
  'renodx-multipass':'多通道插件还需要核对神经渲染通道及参数与当前宿主的兼容性。',
  'mfg-renodx':'该插件只支持已核验的 DLSS-G 版本组合和对应的控制接口。'
};
function runtimeCompatibility(component,files) {
  if (component==='xemfg-intel') return {kind:'route',ready:false,assessment:'route',gameSelectable:true,patchCheck:true,label:'游戏页可选',
    reason:'已核验 XeSS 帧生成与 XeLL 组合，可在独立 XeMFG 路线选择。'};
  // A vendor can reissue the same version with different internal code. Public
  // interfaces establish native compatibility, while paired routes pin bytes.
  const nativeOnly=component==='dlss-rr' || !matchesPairedBinary({component,files},DEFINITIONS[component]);
  return {kind:'selectable',ready:true,assessment:'supported',gameSelectable:true,patchCheck:true,nativeOnly,label:'可选择',
    reason:nativeOnly ? '可替换游戏原生的同功能 DLL；使用固定运行库的路线需要单独适配。' : '已核验运行库的功能、版本和加载接口，可在有匹配文件的游戏中选择。'};
}

function matchesPairedBinary(p, def) {
  if (def?.files.length !== 1) return false;
  const packs = runtimePacks.filter(pack=>pack.component === p.component);
  // Runtime groups include their licenses and may contain two copies of the
  // same binary. Local packages carry only the component's declared files.
  if (p.contentId && Array.isArray(p.files) && packs.some(pack=>pack.id===p.id && pack.contentId===p.contentId &&
      pack.files.length===p.files.length && pack.files.every((f,i)=>p.files[i]?.path===f.path && p.files[i].sha256===f.sha256))) return true;
  const binary = Array.isArray(p.files)
    ? p.files.length === 1 && p.files[0]
    : {rel:p.name,sha256:p.sha256};
  if (!binary?.rel || binary.rel.toLowerCase() !== def.files[0].toLowerCase()) return false;
  return packs.some(pack => pack.files.some(file =>
    path.basename(file.path).toLowerCase() === binary.rel.toLowerCase() && file.sha256 === binary.sha256));
}

// Acquisition and game application share this policy. A release label alone
// must never confer the trust of a bundled, fingerprint-pinned adapter.
function componentCompatibility(p,root,snapshot) {
  const def = DEFINITIONS[p.component];
  // These files are consumed from the sm86 payload itself. They have no
  // standalone library package after runtime preparation.
  if (p.trustedAdapter && ['sm86-native-sr','sm86-native-fg'].includes(p.id))
    return {kind:'route',ready:false,assessment:'route-version',label:'不可单独替换',
      reason:'此运行库是 sm86 原生模式的配套文件，请在游戏页选择相应路线。'};
  const plugin=['renodx-nr','renodx-multipass'].includes(p.component);
  if (plugin || ['dlss-sr','dlss-fg','dlss-rr','xemfg-intel','feeder'].includes(p.component)) {
    const checks=require('./component-patches');
    const index=snapshot || checks.index(root);
    const archives=[p.sha256,p.archiveSha256,...(p.releaseArchives || []).map(a=>a.sha256)].filter(Boolean);
    const records=p.provider ? [checks.releaseRecord(index,p)].filter(Boolean) :
      archives.flatMap(sha=>index.byArchive.get(p.component+'/'+sha) || []);
    const verified=records.filter(r=>r.runtime && (!p.files || runtimePolicy.matches(r.runtime,p)));
    const checked=verified[0];
    const feeder=p.component==='feeder' && (checked?.runtime.stackVersion || runtimePolicy.feederVersion(p));
    if (feeder) return {kind:'route',ready:false,assessment:'route',gameSelectable:true,patchCheck:true,label:'游戏页可选',
      reason:`此包匹配 Feeder ${feeder}，可在游戏页的底层运行库设置中选择对应组合。`};
    if (checked) {
      const state=plugin ? pluginMatch : runtimeCompatibility(p.component,checked.runtime.files);
      // The catalogue deduplicates identical file sets. Preserve the version
      // names of checked releases without changing any saved game package ID.
      const aliases=[...new Set(verified.map(r=>r.runtime.version))].filter(version=>version!==p.version);
      return p.files && aliases.length ? {...state,releaseVersions:aliases} : state;
    }
    const issue=records.find(r=>r.issue && (!p.files || p.files.some(f=>/\.zip$/i.test(f.rel))));
    if (issue) return {...failedCheck,reason:require('./component-patch-policy').reasons[issue.issue]};
    if (p.files?.some(f=>/\.zip$/i.test(f.rel)) || p.component==='dlss-sr' && p.source==='RankFTW/rhi-repo' && archives.length && !matchesPairedBinary(p,def))
      return {...unverified,reason:groupedReasons[p.component] || '尚未核验此发布包与当前运行库系列的兼容性。'};
    const exact=runtimePacks.find(pack=>pack.component===p.component && pack.id==='xemfg-intel' &&
      (runtimePolicy.matches({component:p.component,files:pack.files.map(f=>({...f,rel:path.basename(f.path)}))},p) ||
      (!p.files && p.sha256===pack.sha256 && (!p.provider || p.url===pack.url)) || (p.trustedAdapter && p.contentId===pack.contentId && p.id===pack.id)));
    if (exact) return runtimeCompatibility(p.component);
    if (p.component==='dlss-rr' && matchesPairedBinary(p,def)) return runtimeCompatibility(p.component);
    if (plugin && !p.files) {
      const releases=require('./renodx-release'),pin=p.component==='renodx-nr' ? releases.CONSUMER : releases.MULTIPASS;
      if (p.url===pin.archive[1] && p.sha256===pin.archive[2]) return pluginMatch;
    }
    if (plugin && runtimePolicy.offer(p)) return {kind:'pending',ready:false,assessment:'verify',patchCheck:true,label:'下载后自动核验',
      reason:'下载后核对插件指纹与包内文件。与已适配插件相同的重打包版本可在游戏页选择。'};
    if (runtimePolicy.offer(p)) return {kind:'pending',ready:false,assessment:'verify',patchCheck:true,label:'下载后自动核验',
      reason:p.component==='feeder' ? '下载后逐项比对 Feeder 客户端、宿主、着色器和 Vulkan 层；与已有组合完全匹配才可选择。' : '下载后核对发布包、签名、实际接口和配套文件，通过后可在对应游戏路线选择。'};
    if (p.provider && ['rhi-sr','rhi-fg','rhi-rr'].includes(p.provider)) return {...unverified,
      reason:'该发布包不在已核验的运行库系列内，需要确认接口和游戏路线。'};
  }
  const patchType=['encore','mfg-universal','sm86','sm86-delta','optiscaler'].includes(p.component);
  let pendingPatch;
  if (patchType) {
    const policy=require('./component-patch-policy');
    const archive=p.archiveSha256 || p.sha256 || p.files?.find(f=>/\.zip$/i.test(f.rel))?.sha256;
    const checks=require('./component-patches'), index=snapshot || checks.index(root);
    const record=p.provider ? checks.releaseRecord(index,p) : archive && index.archive.get(p.component+'/'+archive);
    if (record?.issue && (!p.files || p.files.some(f=>/\.zip$/i.test(f.rel)))) {
      const file=p.files?.length===1 && p.files[0];
      const knownArchives=p.component==='optiscaler' ? require('./optiscaler').RELEASES : runtimePacks.filter(pack=>pack.component===p.component);
      if (!file || !knownArchives.some(a=>a.sha256===file.sha256 && a.url && path.basename(a.url)===file.rel))
        return {...failedCheck,reason:policy.reasons[record.issue]};
    }
    const managed=record?.pack || record?.release;
    if (managed && (record.pack?.component || 'optiscaler')===p.component && (!p.files ||
        (p.files.length===1 && p.files[0].sha256===archive && p.files[0].size===managed.size && /\.zip$/i.test(p.files[0].rel)) ||
        (record.pack && p.trustedAdapter && p.id===record.pack.id && p.contentId===record.pack.contentId))) {
      if (legacySm86(managed)) return {...legacyStandard,patchCheck:true};
      return {kind:'route',ready:false,assessment:'route',gameSelectable:true,patchCheck:true,label:'游戏页可选',reason:'已核验此补丁的文件、配置和配套依赖，可在对应游戏路线中选择。'};
    }
    if (!record && policy.offer(p)) pendingPatch={kind:'pending',ready:false,assessment:'verify',patchCheck:true,label:'下载后自动核验',
      reason:'下载后会核对发行渠道、加载接口、文件布局和配套依赖。通过后可在游戏页选择。'};
    else if (!record && (p.stale || p.prerelease || p.withdrawn) && policy.offer({...p,stale:false,prerelease:false,withdrawn:false}))
      pendingPatch={...unverified,patchCheck:true,
        reason:PROVIDERS[p.provider]?.releaseTag && p.prerelease
          ? '此渠道共用预发布标签。只有已核验的具体构建可用，刷新列表不会解除限制。'
          : '此发布记录尚未核验，请检查更新后选择当前的正式版本。'};
  }
  if (['encore','mfg-universal'].includes(p.component)) {
    const engine = require('./engine-packages').describe(p.component,p,root,snapshot);
    if (!engine.compatible && pendingPatch) return pendingPatch;
    if (engine.releaseMismatch) return {...failedCheck,
      reason:'发布版本与已知原包的版本不同，需要重新核对。'};
    const hasDllIdentity = Array.isArray(p.files) && p.files.length > 0;
    // A ZIP checksum identifies a release asset, not the DLL inside it. An
    // unknown archive may still contain an already adapted DLL after import.
    const assessment = engine.compatible ? 'route' : hasDllIdentity ? 'unsupported' : 'verify';
    const mismatch = engine.noticeMismatch || engine.streamlineMismatch;
    return {kind:engine.compatible ? 'route' : 'pending', ready:false, label:engine.label,
      assessment, gameSelectable:engine.compatible, ...(engine.autoVerified && {patchCheck:true}),
      ...(mismatch && {verificationIssue:'failed'}), reason:engine.compatible || mismatch ? engine.reason : hasDllIdentity
        ? '此 DLL 尚未进入 NeuralFrame 的引擎支持目录，当前未提供对应部署与参数支持。'
        : '尚未取得可识别的 DLL 指纹；发布名称或压缩包版本不能确认应用支持。', engine};
  }
  if (def?.pinned || def?.internal) return {kind:'internal', ready:false, assessment:'internal', label:'随软件提供',
    reason:'此组件由 NeuralFrame 随软件维护，不能在组件库单独替换版本。'};
  if (['sm86','sm86-delta','optiscaler'].includes(p.component)) {
    const archive = p.files ? (p.files.length===1 && /\.zip$/i.test(p.files[0].rel || '') ? p.files[0].sha256 : null) : p.sha256;
    const supported = p.component==='optiscaler'
      ? require('./optiscaler').RELEASES.find(r=>r.sha256===archive ||
          (r.sha256===p.archiveSha256 && p.files?.some(f=>f.sha256===r.host.sha256)))
      : runtimePacks.find(pack=>pack.component===p.component && (pack.sha256===archive ||
          (p.trustedAdapter && p.id===pack.id && p.contentId===pack.contentId)));
    const expectedProvider = p.component==='optiscaler' && supported
      ? require('../shared/optiscaler-builds').getOptiBuild(supported.version)?.provider
      : null;
    if (supported && p.provider && (p.url!==supported.url || p.size!==supported.size ||
        (expectedProvider && p.provider!==expectedProvider))) return pendingPatch || {...failedCheck,
      reason:'此来源或发布版本与已核验的原包不同，需要重新核对。'};
    if (supported && legacySm86(supported)) return {...legacyStandard};
    if (supported) return {kind:'route',ready:false,assessment:'route',gameSelectable:true,label:'游戏页可选',
      reason:'该版本的文件和配置已适配，可在对应游戏路线中选择并预览。'};
    if (p.component==='sm86' && p.version==='0.4.3-bugfix')
      return {...unverified,verificationIssue:'known-issue',label:'已知加载问题',reason:'作者已确认此版存在加载问题，建议改用 0.4.3-bugfix2。'};
    if (pendingPatch) return pendingPatch;
  }
  if (['anr','anr-addon'].includes(p.component)) {
    const pack=runtimePacks.find(row=>row.id===p.component);
    if (p.provider && p.sha256===pack.sha256 && p.url!==pack.url) return {...failedCheck,
      reason:'此来源或发布版本与已核验的原包不同，需要重新核对。'};
    if (p.sha256===pack.sha256 || p.files?.length===1 && p.files[0].sha256===pack.sha256 && p.files[0].size===pack.size ||
        p.trustedAdapter && p.id===pack.id && p.contentId===pack.contentId) return {kind:'route',ready:false,assessment:'route',gameSelectable:true,label:'游戏页可选',
      reason:'此完整组合的指纹已适配，可在游戏页选择对应的 ANR 安装路线。'};
  }
  if (def?.managedRoute || ['feeder','reshade','preloader','optiscaler'].includes(p.component)) return {
    kind:'route', ready:false, assessment:p.trustedAdapter ? 'route' : 'route-version', label:'由安装路线成组管理',
    reason:p.trustedAdapter ? '这是安装路线使用的配套组合，由游戏页统一部署所需宿主、运行库或加载器。'
      : groupedReasons[p.component] || '该组件需要成组安装；当前安装路线没有开放这个单独版本的替换入口。'
  };
  if (['dlss-sr','dlss-nr'].includes(p.component) || matchesPairedBinary(p,def)) return {
    kind:'selectable', ready:true, assessment:'supported', label:'可选择',
    reason:p.component === 'dlss-nr' ? '允许选择模型；应用前还会核对文件身份、实际 GPU 架构和游戏路线。'
      : '允许选择此组件；应用前仍需校验文件并检查游戏的功能支持。'
  };
  const directFile = /\.(?:dll|asi|addon32|addon64)$/i.test(p.name || '') && /^[a-f0-9]{64}$/i.test(p.sha256 || '');
  const identified = (Array.isArray(p.files) && p.files.length > 0) || directFile;
  if (groupedReasons[p.component] && (p.provider || identified)) return {...unverified,reason:groupedReasons[p.component]};
  return {kind:'pending', ready:false, assessment:identified ? 'unsupported' : 'verify', label:identified ? '未验证' : '文件身份待确认',
    reason:identified ? '文件已有身份记录，但 NeuralFrame 尚未提供此版本的部署与参数支持。'
      : '目前只有发布包信息，需要取得文件指纹后再核对程序部署支持。'};
}

function modelRequirements(p) {
  if (p.component !== 'dlss-nr') return undefined;
  const {MODEL_DATABASE}=require('./neural-models');
  const sha=p.dllSha256 || p.files?.find(f=>/(?:^|[\\/])nvngx_dlssnr\.dll$/i.test(f.rel || f.path))?.sha256;
  let model=sha && MODEL_DATABASE.find(m=>m.sha256===sha);
  if (model) return {architectures:model.architectures, source:'fingerprint'};
  const dll=p.files?.find(f=>f.rel==='nvngx_dlssnr.dll' && f.sha256===sha);
  if (dll?.architectures?.length) return {architectures:dll.architectures,source:'binary'};
  // Historical archive labels are hints only, not identity or trust evidence.
  // Do not use them to merge records or override a known-but-unrecognized DLL.
  if (!sha && p.provider === 'rhi-nr') {
    const id=p.tag === 'dlssnr-310.8.0' ? '310.8.0-stock' : p.tag?.replace(/^dlssnr-/, '');
    model=MODEL_DATABASE.find(m=>m.id===id);
    if(model) return {architectures:model.architectures, source:'catalog'};
  }
  return undefined;
}

// Presets and direct selections must explain the same block as the catalog.
function selectionBlockReason(component, pkg, compatibility) {
  if (pkg.component !== component) return '所选包与目标组件不匹配，请重新选择。';
  if (compatibility.ready) return null;
  const name = DEFINITIONS[component]?.name || component;
  if (compatibility.kind === 'route' && compatibility.gameSelectable)
    return `请在游戏页通过对应安装路线应用「${name}」。`;
  if (compatibility.assessment === 'route-version')
    return `「${name}」由安装路线成组管理，不能单独替换。`;
  const label = compatibility.label || '未验证';
  return `「${name}」无法单独替换（${label}）。`;
}

module.exports = { componentCompatibility, modelRequirements, selectionBlockReason };
