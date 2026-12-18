import type { ComponentAddition, ComponentCompatibility, ComponentSource, Library, Updates, ModelRequirements } from "../types";
import { projectEvidence } from "../../../src/shared/component-evidence.js";
import { additionVariant } from "../../../src/shared/component-addition.js";
import { componentSpec } from "./componentSpecs.ts";
import { defaultBuild } from "../../../src/shared/sm86-modes.js";

export type LibraryVersion = {
  id: string;
  pack?: Library["runtimePacks"][number];
  packages: Library["packages"];
  releases: Updates["candidates"];
  compatibility?: ComponentCompatibility;
  modelRequirements?: ModelRequirements;
};
export type ComponentGroup = { component: string; versions: LibraryVersion[] };

type Release = Updates["candidates"][number];

function releaseVersionKey(item: ComponentAddition | Release) {
  return JSON.stringify([item.component, item.repo?.toLowerCase(), item.tag, item.version || item.tag]);
}

export function catalogAdditionResolver(groups: ComponentGroup[]) {
  const byVersion = new Map<string, {row: LibraryVersion; release: Release}[]>();
  for (const group of groups) {
    for (const row of group.versions) {
      for (const release of row.releases) {
        const key = releaseVersionKey(release);
        const bucket = byVersion.get(key);
        if (bucket) bucket.push({row,release});
        else byVersion.set(key, [{row,release}]);
      }
    }
  }
  return (item: ComponentAddition) => {
    const bucket = byVersion.get(releaseVersionKey(item)) || [];
    const name = item.assetName || '';
    const exact = bucket.filter(({release}) => (release.name || '').toLowerCase() === name.toLowerCase());
    const matches = exact.length ? exact : bucket.filter(({release}) => release.provider &&
      additionVariant(release.provider, release.name) === additionVariant(release.provider, name));
    const row = matches[0]?.row;
    if (!row || !matches.every(match => match.row === row)) return null;
    return {row, releases:matches.map(match => match.release)};
  };
}

// The main process supplies fingerprint-backed package links. Never merge on
// version labels: SmarterGamers and RankFTW both publish different SF-v2 bytes.
export function groupLibrary(data: Pick<Library,'packages'|'runtimePacks'>, candidates: Updates["candidates"], modelsOnly = false): ComponentGroup[] {
  const groups = new Map<string, ComponentGroup>();
  const group = (component: string) => {
    if (!groups.has(component)) groups.set(component, { component, versions: [] });
    return groups.get(component)!;
  };
  const byPackage = new Map<string, LibraryVersion>();
  const pendingPackages = new Set<string>();
  const byRuntime = new Map<string, LibraryVersion>();
  const reshadePacks = new Map<string, LibraryVersion>();
  const visiblePackages = modelsOnly ? data.packages.filter(p => p.component === "dlss-nr") : data.packages;
  const packages = new Map(visiblePackages.map(p => [p.id, p]));
  for (const pack of data.runtimePacks) {
    if (modelsOnly && pack.component !== "dlss-nr") continue;
    const locals = (pack.packageIds || []).flatMap(id => {
      const local = packages.get(id);
      return local?.component === pack.component ? [local] : [];
    });
    const row = { id: "runtime:" + pack.id, pack, packages: locals, releases: [], compatibility: pack.compatibility, modelRequirements: pack.modelRequirements };
    group(pack.component).versions.push(row);
    byRuntime.set(pack.id, row);
    if (pack.component === "reshade") reshadePacks.set(pack.version, row);
    for (const local of locals) byPackage.set(local.id, row);
  }
  const byAsset = new Map<string, LibraryVersion>();
  for (const release of candidates) {
    if (modelsOnly && release.component !== "dlss-nr") continue;
    const local = release.cachedPackageId ? packages.get(release.cachedPackageId) : undefined;
    const matchingLocal = local?.component === release.component ? local : undefined;
    const assetKey = release.sha256 ? release.component + ":" + release.sha256 : release.id;
    const paired = release.pairedPackId ? byRuntime.get(release.pairedPackId) : undefined;
    // An official ReShade tag documents the pack's upstream version. It carries no binary identity.
    const documentedPack = release.component === "reshade" && release.provider === "reshade" && release.releaseOnly && release.version
      ? reshadePacks.get(release.version)
      : undefined;
    // An older cache may contain only the DLLs extracted from this release.
    // A verified bundled copy cannot establish the layout of the release ZIP.
    const pendingCheck=(release.compatibility?.patchCheck || release.requiresArchiveDownload) &&
      ["verify","unsupported","route-version"].includes(release.compatibility?.assessment || "");
    let row = pendingCheck ? undefined : (matchingLocal && byPackage.get(matchingLocal.id)) ||
      (paired?.pack?.component === release.component ? paired : undefined) || byAsset.get(assetKey) || documentedPack;
    if (!row) {
      row = { id: "release:" + release.id,
        packages: matchingLocal ? [matchingLocal] : [], releases: [],
        compatibility: pendingCheck || release.compatibility?.patchCheck ? release.compatibility : matchingLocal?.compatibility || release.compatibility,
        modelRequirements: matchingLocal?.modelRequirements || release.modelRequirements };
      group(release.component).versions.push(row);
    }
    row.releases.push(release);
    if (matchingLocal && !row.packages.some(p => p.id === matchingLocal.id)) row.packages.push(matchingLocal);
    if (!pendingCheck) byAsset.set(assetKey, row);
    if (matchingLocal) {
      if (pendingCheck) pendingPackages.add(matchingLocal.id);
      else byPackage.set(matchingLocal.id,row);
    }
  }
  for (const local of visiblePackages) {
    if (!byPackage.has(local.id) && (!pendingPackages.has(local.id) || local.compatibility?.ready || local.compatibility?.gameSelectable)) group(local.component).versions.push({
      id: "local:" + local.id, packages: [local], releases: [], compatibility: local.compatibility, modelRequirements: local.modelRequirements,
    });
  }
  // The first version is the only one shown with history collapsed. Feature
  // a verified upstream option without changing installed choices or counts.
  for (const component of ["sm86","optiscaler"]) {
    const versions=groups.get(component)?.versions;
    if (!versions) continue;
    const i=versions.findIndex(row=>component==="sm86" ? row.pack?.id===defaultBuild(component) :
      row.compatibility?.gameSelectable && row.releases.some(r=>r.provider==="shyvortex-presr" && r.downloadable && !r.stale));
    if (i>0) versions.unshift(...versions.splice(i,1));
  }
  return [...groups.values()];
}

function versionComponent(row: LibraryVersion): string {
  return row.pack?.component || row.packages[0]?.component || row.releases[0]?.component || "";
}

export function modelEligibility(row: LibraryVersion, gpuSm: string | null, nvidiaPresent?: boolean | null) {
  if (versionComponent(row) !== "dlss-nr") return "not-model";
  if (nvidiaPresent === false) return "no-nvidia";
  if (!gpuSm || !row.modelRequirements?.architectures.length) return "unknown";
  const matches = row.modelRequirements.architectures.includes(gpuSm);
  if (row.modelRequirements.source === "catalog") return matches ? "catalog-match" : "catalog-incompatible";
  return matches ? "match" : "incompatible";
}

export function localState(row: LibraryVersion): "cached" | "missing" | "damaged" {
  if (!row.pack && row.releases.length && row.releases.every(r=>r.requiresArchiveDownload)) return "missing";
  // Runtime payloads and imported library files are separate copies. A healthy
  // payload must not hide a missing library file or another broken variant.
  if (row.packages.some(p => !p.present)) return "damaged";
  if (row.pack?.downloaded || row.pack?.stored || row.packages.some(p => p.present)) return "cached";
  return "missing";
}

export function applicationState(row: LibraryVersion, gpuSm: string | null, nvidiaPresent?: boolean | null) {
  const kind = row.compatibility?.kind || (row.compatibility?.ready ? "selectable" : "pending");
  if (kind === "internal") return "internal";
  if (localState(row) === "damaged") return "repair";
  const assessment = row.compatibility?.assessment;
  if (kind === "pending") return assessment === "unsupported" || (!assessment && row.packages.length > 0) ? "unsupported" : "verify";
  if (kind === "route") return assessment === "route-version" || (!assessment && !row.pack && !engineInfo(row)?.compatible) ? "route-version" : "route";
  // A matching GPU never grants support to an unadapted plugin or engine.
  const model = modelEligibility(row, gpuSm, nvidiaPresent);
  if (model === "no-nvidia" || model === "incompatible" || model === "catalog-incompatible") return "incompatible";
  if (model === "unknown") return gpuSm ? "model-check" : "hardware";
  if (model === "catalog-match") return "verify";
  return "selectable";
}

export const applicationLabels: Record<string,string> = {
  selectable:"程序已支持 · 游戏页预览", route:"组合按需下载",
  verify:"文件身份待确认", unsupported:"NeuralFrame 尚未接入",
  "route-version":"未提供单独替换", incompatible:"显卡架构不匹配",
  hardware:"未识别显卡架构", "model-check":"模型架构待确认",
  repair:"文件异常 · 需修复", internal:"软件内置 · 无需单独安装",
};

function engineInfo(row:LibraryVersion) {
  return row.pack?.engine || row.packages.find(p=>p.engine)?.engine || row.releases.find(r=>r.engine)?.engine;
}

export function updateReadiness(row:LibraryVersion, gpuSm:string|null, nvidiaPresent?:boolean|null) {
  const state = applicationState(row,gpuSm,nvidiaPresent);
  if (localState(row)==='missing' && !row.pack && row.releases.length && row.releases.every(r=>!r.downloadable))
    return row.releases.every(r=>r.releaseOnly) ? "仅发布记录" : "下载信息待补全";
  if (state==='selectable' || state==='route' && (row.compatibility?.gameSelectable || engineInfo(row)?.compatible))
    return localState(row)==='cached' ? "游戏页可选" : "下载后可在游戏页选择";
  if (state==='unsupported' || state==='route-version') return "待适配";
  if (state==='verify' && row.compatibility?.patchCheck) return localState(row)==='cached' ? "待核验兼容性" : "下载后自动核验";
  if (state==='verify' && ['encore','mfg-universal'].includes(versionComponent(row))) return "待适配 · 下载后核验";
  return applicationLabels[state];
}

export function latestSourceAdditions(candidates:Updates["candidates"]):ComponentAddition[] {
  const latest=new Map<string,Release>();
  for (const row of candidates) {
    if (row.stale) continue;
    const key=JSON.stringify([row.component,row.provider || row.repo]);
    const old=latest.get(key);
    if (!old || (row.publishedAt || '')>(old.publishedAt || '') ||
        (row.tag===old.tag && !old.downloadable && row.downloadable)) latest.set(key,row);
  }
  return [...latest.values()].map(row=>({component:row.component,repo:row.repo,tag:row.tag,version:row.version || row.tag,assetName:row.name}));
}

export function pairedXeMfgEngine(row: LibraryVersion) {
  if (row.pack) return row.pack.id === "mfg-universal";
  const engine = engineInfo(row);
  return versionComponent(row) === "mfg-universal" && engine?.verified && engine.compatible && (engine.recommended || !!engine.capabilities?.xeMfgStreamline);
}

// Presentation policy only: ready/kind remain the main process's installation
// gates. Never turn a download, matching label, or matching GPU into permission.
export function applicationVerdict(row:LibraryVersion,gpuSm:string|null,nvidiaPresent?:boolean|null) {
  const state = applicationState(row,gpuSm,nvidiaPresent), local = localState(row), model = modelEligibility(row,gpuSm,nvidiaPresent);
  const engine = engineInfo(row);
  const acquisition = versionAcquisition(row);
  let label = applicationLabels[state], availability = local === 'cached' ? "可进入游戏页预览；仍需检查游戏支持。" : "尚未下载；下载校验后可进入游戏页预览。";
  let reason = row.compatibility?.reason || "此组件允许选择，应用前还会校验文件与游戏支持。";
  let next = local === 'cached' ? "在游戏页选择此版本，检查预览后再应用。" : "下载入库，再到游戏页选择并预览。";
  let shortReason = "需核对具体游戏支持", nextShort = local === 'cached' ? "下一步：游戏页预览" : "下一步：下载入库 → 游戏页";
  let downloadLabel = "下载入库";
  if (state === 'route') {
    label = engine?.compatible ? engine.recommended ? "推荐版本 · 游戏页可选" : "程序已支持 · 游戏页可选" : label;
    availability = local === 'cached' ? "已入库，使用此组件的组合会校验并复用缓存。" : "在游戏页选择需要的功能，预览组合时会提示下载缺少的组件。";
    if (engine?.compatible && !engine.recommended && local !== 'cached') availability = "尚未下载；下载校验后可进入游戏页预览。";
    reason = engine?.compatible ? "程序已登记此引擎的部署方式与参数能力；具体游戏、文件和依赖仍需在应用前检查。" : "这是路线配套组件，需要连同宿主、运行库或加载器一起部署。";
    next = engine?.compatible ? "下载或校验后，到游戏页的引擎版本中选择并预览。" : "在游戏的「画质与补帧」中配置组合并预览。";
    shortReason = engine?.compatible ? "通过引擎版本选项应用" : "宿主与依赖需成组部署";
    if (pairedXeMfgEngine(row)) {
      next = "在游戏页预览适用的 XeMFG 路线。鸣潮可在独立加载器的版本列表中选择此引擎。";
      shortReason = "由游戏路线选择加载方式";
    } else if (row.pack?.id === "xemfg-intel") {
      next = "在游戏页查看可用的 XeMFG 路线并预览。管理器会检查目标程序、图形 API 和游戏输入。";
    }
    nextShort = engine?.compatible && !engine.recommended && local !== 'cached' ? "下一步：下载入库 → 游戏页" : "下一步：游戏页预览";
  } else if (state === 'verify') {
    availability = "尚不能确认这个文件是否可用，需要先校验身份。";
    reason = model === 'catalog-match' ? "目录标注的架构匹配本机，但尚未由实际文件指纹确认模型身份。" : row.compatibility?.reason || "目前只有发布包信息，不能只凭版本名称确认文件身份与适配情况。";
    next = "下载并校验文件身份，再核对程序是否支持部署此版本。";
    shortReason = model === 'catalog-match' ? "目录架构匹配，文件待确认" : "发布包尚未确认 DLL 身份";
    nextShort = "下一步：下载并校验身份"; downloadLabel = "下载并校验";
  } else if (state === 'unsupported') {
    availability = "当前不能通过 NeuralFrame 应用此版本，可下载入库。";
    reason = row.compatibility?.reason || "程序尚未登记此文件的部署与参数支持；这不代表原项目未验证或组件不兼容。";
    next = "需要现在应用时，选择程序已支持的版本；下载入库不会自动增加部署支持。";
    shortReason = "尚未提供此版本的部署支持"; nextShort = "下一步：选择程序已支持的版本";
  } else if (state === 'route-version') {
    availability = "当前未提供此版本的单独替换入口；可以使用该路线的配套组合。";
    reason = row.compatibility?.reason || "该组件需要成组部署，程序尚未开放这个版本的单独替换入口。";
    next = "查看配套版本，或到游戏页选择安装路线；下载此版本只会入库，不会更新路线。";
    shortReason = "当前路线未开放单独选版"; nextShort = "下一步：查看配套版本";
  } else if (state === 'incompatible' && model === 'no-nvidia') {
    label = shortReason = "需要 NVIDIA 显卡";
    availability = "不能在本机应用这个模型。";
    reason = "此安装方式需要 NVIDIA 显卡运行 DLSS 神经渲染。已检测到的显示适配器均非 NVIDIA。";
    next = nextShort = "可到游戏页查看当前游戏支持的图形功能。";
    downloadLabel = "下载留存";
  } else if (state === 'incompatible') {
    label = model === 'catalog-incompatible' ? "目录标注：显卡架构不匹配" : label;
    availability = model === 'catalog-incompatible' ? "按目录记录不适合本机；下载不会改变显卡架构。" : "不能在本机应用这个模型。";
    reason = "该模型记录的 CUDA 架构不包含当前显卡，属于硬件条件限制。";
    next = "选择包含本机 CUDA 架构的模型；无需反复下载这个版本。";
    shortReason = "所需 CUDA 与本机不匹配"; nextShort = "下一步：选择匹配架构的模型"; downloadLabel = "下载留存";
  } else if (state === 'hardware') {
    availability = "尚不能判断本机是否支持此模型。";
    reason = "没有识别到本机显卡的 CUDA 架构，缺少模型兼容性判断依据。";
    next = "到设置查看硬件识别结果，确认显卡和驱动后重新打开组件页。";
    shortReason = "缺少本机 CUDA 架构信息"; nextShort = "下一步：设置中核对硬件";
  } else if (state === 'model-check') {
    availability = "模型架构尚未确认，需通过游戏页检查后才能应用。";
    reason = "目录没有记录此模型的 CUDA 架构，不能据此判定兼容或不兼容。";
    next = local === 'cached' ? "到游戏页选择模型并预览，由实际 DLL 检查显卡架构；检查失败时保留原配置。" : "下载或导入模型，再到游戏页预览实际文件的架构检查结果。";
    shortReason = "缺少模型 CUDA 架构记录"; nextShort = "下一步：游戏页核验模型";
  } else if (state === 'repair') {
    availability = "当前缓存不能直接应用，需要先修复文件。";
    reason = "本地组件文件缺失或大小异常；缓存异常与版本是否适配是两项不同条件。";
    next = row.pack || row.releases.length ? "校验或重新下载缓存；修复后重新核对版本与硬件条件。" : "重新导入同一版本的原始文件，再核对版本与硬件条件。";
    shortReason = "本地文件缺失或大小异常"; nextShort = row.pack || row.releases.length ? "下一步：校验或重新下载" : "下一步：重新导入原文件";
  } else if (state === 'internal') {
    availability = "无需在组件页单独安装或替换。";
    reason = row.compatibility?.reason || "此组件随 NeuralFrame 维护，由对应功能按需使用。";
    next = "通过对应功能使用；需要新版本时更新 NeuralFrame。";
    shortReason = "随软件维护，由功能按需使用"; nextShort = "下一步：使用对应功能";
    if (local === "damaged") {
      label = "内置文件异常";
      availability = "内置组件缺少可用文件。";
      next = acquisition.notice;
      shortReason = "本地文件缺失或大小异常"; nextShort = "下一步：修复软件";
    }
  }
  const evidence = model === 'not-model' ? "软件支持状态来自 NeuralFrame 的部署规则；游戏内是否生效需查看运行诊断。"
    : row.modelRequirements?.source === 'binary' ? "模型架构已从下载的 DLL 中读取。"
      : row.modelRequirements?.source === 'fingerprint' ? "模型架构依据文件指纹对应记录。"
      : row.modelRequirements?.source === 'catalog' ? "模型架构依据发布目录，实际文件仍需校验。" : "目录暂无模型架构记录。";
  if (state === 'selectable') {
    label = updateReadiness(row,gpuSm,nvidiaPresent);
    if (row.compatibility?.patchCheck) reason = shortReason = row.compatibility.reason;
  } else if (row.compatibility?.gameSelectable && state === 'route') {
    label = updateReadiness(row,gpuSm,nvidiaPresent);
    availability = local==='cached' ? "可在对应游戏路线中选择，确认预览后应用。" : "下载并校验后，可在对应游戏路线中选择此版本。";
    if (row.compatibility.patchCheck) reason = row.compatibility.reason;
    const component=versionComponent(row);
    if ((component === "anr" || component === "anr-addon") && !row.compatibility.patchCheck) {
      reason = component === "anr-addon"
        ? "附加包沿用现有宿主，需核对插件接口、DLSS-G 输入和显卡支持。"
        : "完整包自带宿主，需核对加载入口、DLSS-G 输入和显卡支持。";
      next = component === "anr-addon"
        ? "在「画质与补帧」中选择 ANR 附加包，预览文件和配置变化。"
        : "在「画质与补帧」中选择 ANR 完整包，预览宿主和配套文件。";
    } else if (component==='optiscaler' || component==='sm86' || component==='sm86-delta') {
      reason = row.compatibility.reason || reason;
      next = component==='optiscaler'
        ? "在游戏的「安装与运行环境」中选择 OptiScaler 构建版本，再预览。"
        : "在游戏的「画质与补帧」中选择 sm86 组件版本，再预览。";
      if (local!=='cached') nextShort = "下一步：下载入库 → 游戏页";
    }
  } else if (state==='route-version' || state==='unsupported' || state==='verify' && (row.compatibility?.patchCheck || ['encore','mfg-universal'].includes(versionComponent(row)))) {
    label = updateReadiness(row,gpuSm,nvidiaPresent);
    if (row.compatibility?.reason) shortReason = row.compatibility.reason;
  }
  if (acquisition.candidate && acquisition.disabled && ['verify','selectable','model-check','repair','route-version'].includes(state)) {
    next = acquisition.notice;
    nextShort = "下一步：检查更新或使用配套版本";
  }
  return {state,label,availability,reason,next,shortReason,nextShort,downloadLabel,evidence};
}

const managerRepo = "pandaligx/RTX-FG-Manager";
const rhiRepo = "RankFTW/rhi-repo";
const shyRepo = "ShyVortex/OptiScaler-NR-PreSR-MFG";
const sm86Repo = "sdli1995/dlssg_for_sm86";
const ownRepo = "lxl2000927/NeuralFrame";

function publisher(row: LibraryVersion) {
  return row.pack?.repository || row.releases.find(r=>r.downloadable && !r.stale)?.repo ||
    row.releases[0]?.repo || row.packages.find(p=>/^[\w.-]+\/[\w.-]+$/.test(p.source))?.source;
}

// A project's upstream, a custom build and the selected download can be
// different. A repository is only attributed when its role is known.
const pairedOptiVersions = new Set(["0.10.11","0.10.10","0.10.0","0.9.97"]);
function knownProject(row: LibraryVersion) {
  const repo=publisher(row), component=versionComponent(row);
  if (repo===managerRepo && component==="sm86") return sm86Repo;
  if (repo===managerRepo && component==="optiscaler" && pairedOptiVersions.has(catalogVersion(row))) return shyRepo;
  if (repo===rhiRepo) {
    if (component==="streamline") return "NVIDIA-RTX/Streamline";
    if (["dlss-sr","dlss-fg","dlss-rr"].includes(component)) return "NVIDIA/DLSS";
    if (["renodx-nr","renodx-multipass"].includes(component)) return "clshortfuse/renodx";
  }
  return undefined;
}

export function buildLabel(row: LibraryVersion) {
  const repo=publisher(row), component=versionComponent(row);
  if (repo===managerRepo) {
    if (component==="sm86-delta") return "游戏专用构建";
    if (component==="optiscaler" && knownProject(row)) return "中文构建";
    return "定制构建";
  }
  if (repo===rhiRepo) return "社区分发";
  if (["NVIDIA/DLSS","NVIDIA-RTX/Streamline","intel/xess"].includes(repo || "")) return "厂商发布";
  if (repo && [shyRepo,sm86Repo,"jlrouzies-fr/OptiScaler-DLSSNR-PreSR-Multipass","Dagherbou/OptiScaler_DLSSNR",
    "dashdogy/OptiScaler","dashdogy/MFG-Unlocker","SilyNoMeta/rtx-encore","apex-compute/ANR"].includes(repo)) return "作者发布";
  return "";
}

export function sourceRoles(row: LibraryVersion) {
  const repo=publisher(row);
  const sources=versionSourceDetails(row);
  const release=versionAcquisition(row).candidate;
  const download=row.pack?.url?.replace(/\/download\/([^/]+)\/[^/]+$/, "/tag/$1") || release?.releaseUrl;
  const details=sources.map(source=>{
    const same=source.name===repo || !!repo && source.url?.toLowerCase().startsWith("https://github.com/"+repo.toLowerCase()+"/");
    const role=source.name===managerRepo ? "定制与分发" : source.name===rhiRepo ? "社区分发" :
      same && (row.pack || release?.downloadable) ? "项目与下载" : source.url ? "上游项目" : "";
    return {role,source:same && download && !row.pack?.upstreams?.some(s=>s.kind==="release" && s.name===source.name)
      ? {...source,url:download} : source};
  });
  if (repo===ownRepo && row.pack?.url)
    details.push({role:"下载来源",source:{name:"NeuralFrame 配套包",url:download}});
  return details;
}

export function versionSourceDetails(row: LibraryVersion): ComponentSource[] {
  const sources: ComponentSource[] = [];
  const add = (source: ComponentSource) => {
    // Transport and ingestion metadata are not component provenance. Old
    // library records can still carry the manager's distribution repository.
    if (!source.name || /^lxl2000927\/NeuralFrame$/i.test(source.name)) return;
    if (!sources.some(s => s.name.toLowerCase() === source.name.toLowerCase())) sources.push(source);
  };
  const project=knownProject(row);
  if (project) add({name:project,url:'https://github.com/'+project,kind:'project'});
  for (const source of row.pack?.upstreams || []) add(source);
  const repo=row.pack?.repository;
  if (repo===managerRepo || repo===rhiRepo) add({name:repo,url:'https://github.com/'+repo,kind:'release'});
  for (const release of row.releases) if (release.repo) add({name:release.repo,
    url:release.releaseUrl || 'https://github.com/'+release.repo,kind:'release'});
  for (const pkg of row.packages) if (/^[\w.-]+\/[\w.-]+$/.test(pkg.source))
    add({name:pkg.source,url:pkg.releaseUrl || 'https://github.com/'+pkg.source,kind:'release'});
  if (!sources.length) sources.push({name:row.compatibility?.kind === 'internal' ? "软件内置" : "组件来源未记录"});
  return sources;
}

export function versionSources(row: LibraryVersion): string[] {
  return versionSourceDetails(row).map(source => source.name);
}

export function versionAcquisition(row: LibraryVersion) {
  if (row.compatibility?.kind === "internal") {
    const local = localState(row);
    return {candidate:undefined, cached:local === "cached", disabled:true,
      notice:local === "damaged" ? "内置文件缺失或大小异常，请修复或重新安装 NeuralFrame。" : "随软件维护，无需单独下载。"};
  }
  const cachedRelease = (release:Updates['candidates'][number]) => !release.requiresArchiveDownload &&
    row.packages.some(p=>p.present && p.id===release.cachedPackageId);
  const candidate = row.releases.find(c=>c.downloadable && !c.stale)
    || row.releases.find(c=>c.downloadable && cachedRelease(c))
    || row.releases.find(c=>c.downloadable) || row.releases[0];
  const cached = row.pack ? row.pack.downloaded || row.pack.stored || row.packages.some(p=>p.present && p.files?.length===1 && /\.zip$/i.test(p.files[0].rel) &&
    p.files[0].sha256===row.pack?.sha256 && p.files[0].size===row.pack?.size) || row.releases.some(r=>!!r.sha256 && r.sha256===row.pack?.sha256 && cachedRelease(r))
    : row.releases.some(cachedRelease);
  if (row.pack) return {candidate,cached,disabled:false,notice:""};
  if (!candidate) return {candidate,cached,disabled:true,notice:localState(row) === "cached"
    ? "此版本只保留了本地记录，可在「文件、缓存与指纹」中核对文件。"
    : "没有在线下载记录；需要文件时请重新导入。"};
  if (candidate.releaseOnly) return {candidate,cached,disabled:true,notice:candidate.provider === 'reshade'
    ? "此版本来自 ReShade 官方源码标签。需要安装加载器时，请使用配套版本。"
    : "上游发布页记录了此版本，但没有附带组件包。"};
  if (!candidate.downloadable) return {candidate,cached,disabled:true,notice:!candidate.sha256
    ? "发布源未提供 SHA-256 校验值，暂不能下载；请等待发布信息补全后检查更新。"
    : "发布源的下载信息不完整，暂不能下载；请重新检查更新。"};
  if (candidate.stale) return {candidate,cached,disabled:false,notice:cached
    ? "版本列表尚未刷新，仍可校验本地缓存。"
    : "使用上次记录的发布地址下载，并按该版本的 SHA-256 校验。"};
  return {candidate,cached,disabled:false,notice:""};
}

function catalogVersion(row: LibraryVersion): string {
  if (row.pack?.component === "dlss-nr") {
    const modelId = row.releases.find(release => release.catalogModelId)?.catalogModelId;
    if (modelId) return modelId;
  }
  const release = row.releases[0];
  return row.pack?.version || release?.catalogModelId || release?.version || release?.tag || row.packages[0]?.version || "—";
}

export function versionLabel(row: LibraryVersion): string {
  const version = catalogVersion(row);
  return versionComponent(row) === "overlay" ? version.replace(/^zh\s+(?=\d)/i, "") : version;
}

// Project documentation describes a version's stated capabilities, never the
// installation gate or the state of a user's game. Unknown releases retain
// their own unknown evidence instead of borrowing the latest version's tests.
export function versionProjectEvidence(row: LibraryVersion) {
  const version = engineInfo(row)?.version || catalogVersion(row);
  const component=versionComponent(row);
  if (component==='optiscaler' && pairedOptiVersions.has(version)) {
    const legacy=version==='0.10.0' || version==='0.9.97';
    if (publisher(row)===managerRepo) return projectEvidence(component,legacy ? version : version+'+rtxfg');
    if (publisher(row)===shyRepo) return projectEvidence(component,legacy ? version+'+shyvortex' : version);
    return projectEvidence(component,'');
  }
  return projectEvidence(component, version);
}

export const componentCategories: Record<string, string> = {
  encore: "fg",
  "dlss-nr": "nr", "renodx-nr": "nr", "renodx-multipass": "nr", feeder: "nr",
  "mfg-renodx": "fg", "mfg-universal": "fg", "dlss-fg": "fg", "xemfg-intel": "fg",
  anr: "fg", "anr-addon": "fg", sm86: "fg", "sm86-delta": "fg",
};
export type CatalogFilters = { query: string; category: string; local: string; application: string; source: string };
export const emptyFilters: CatalogFilters = {query: "", category: "all", local: "all", application: "all", source: "all"};
export function libraryCategory(component: string, data: Library) {
  return data.definitions[component]?.internal ? "internal" : componentCategories[component] || "runtime";
}
type SearchRecord = {identity:string; description:string};

// Only index the component's own role and interface. Dependency prose mentions
// other products, and a release note must never match a different build.
export function catalogSearchIndex(groups: ComponentGroup[], definitions: Library["definitions"], translate?: (value: string) => string) {
  const result = new Map<LibraryVersion, SearchRecord>();
  const localized = (value?: string) => value && translate ? value + " " + translate(value) : value;
  for (const {component,versions} of groups) {
    const def = definitions[component];
    const spec = componentSpec(component);
    const name = localized(def?.name);
    const general = [spec?.role, spec?.summary, spec?.input].map(localized).filter(Boolean).join(" ");
    for (const row of versions) {
      const xeMfgTerms = component === "xemfg-intel" || pairedXeMfgEngine(row) ? "XeMFG XeFG XeSS FG XeSS-FG AMD Radeon Intel" : "";
      const identity = [component, name, name?.replace(/\s+/g,''), xeMfgTerms, ...(def?.files || []), row.id, row.pack?.name, versionLabel(row), buildLabel(row), ...versionSources(row),
        ...row.releases.flatMap(r => [r.name, r.tag, r.version, r.catalogModelId]),
        ...row.packages.flatMap(p => [p.version, ...(p.files || []).map(f => f.rel)]),
        ...(row.pack?.files || []).map(f => f.path)].filter(Boolean).join(" ").toLocaleLowerCase();
      const evidence = versionProjectEvidence(row);
      const description = [general, evidence.checkedAt && localized(evidence.summary)].filter(Boolean).join(" ").toLocaleLowerCase();
      result.set(row, {identity, description});
    }
  }
  return result;
}

export function filterLibrary(groups: ComponentGroup[], data: Library, filters: CatalogFilters, gpuSm: string | null, nvidiaPresent?: boolean | null,
  searchIndex?: ReadonlyMap<LibraryVersion, SearchRecord>): ComponentGroup[] {
  const terms = filters.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const index = terms.length ? searchIndex ?? catalogSearchIndex(groups, data.definitions) : undefined;
  return groups.flatMap(group => {
    if (filters.category !== "all" && filters.category !== libraryCategory(group.component, data)) return [];
    const versions = group.versions.filter(row => {
      if (filters.local !== "all" && filters.local !== localState(row)) return false;
      if (filters.application !== "all" && filters.application !== applicationState(row, gpuSm, nvidiaPresent)) return false;
      if (filters.source !== "all" && !versionSources(row).includes(filters.source)) return false;
      if (!index) return true;
      const text = index.get(row);
      // Keep short version searches such as "4" from matching every x64 entry.
      return !!text && terms.every(term => text.identity.includes(term) ||
        (!/^\d+(?:\.\d+)*$/.test(term) && text.description.includes(term)));
    });
    if (!versions.length) return [];
    return [versions.length === group.versions.length ? group : {...group, versions}];
  });
}
