import { TriangleAlert } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { navigateRadioGroup, Select } from "../components";
import { SlidingPill } from "../SlidingPill";
import { defaultStack, formatRuntimeStack, mfgGpuReason, modelArchitectureLimit, neuralChoice, neuralGpuReason, neuralModeForModel, recommendedNeuralModelId, resolveDraftResourceTier, sameExecutable } from "../domain";
import { dateTime, t } from "../i18n";
import { sampleTime } from "./RuntimeComparison";
import { ComponentLink } from "./ComponentLink";
import { componentForFile, deployedProvider } from "./componentReferences";
import type { Details, Draft, MfgAdvanced, Model, ResourcePreset, Status } from "../types";
import { StandaloneNeuralDiff } from "./StandaloneStatus";
import { computeStandaloneNeuralProfile, describeStandaloneMfgLimit, type StandaloneNeuralProfile } from "./standaloneProfile";
import { frameModeLabel } from "./PendingSetting";
import { PendingFieldFeedback } from "./PendingFieldFeedback";
import {
  buildClassicFieldResetPatch,
  describeHdrPolicyChange,
  describeNeuralModeChange,
  describeResourcePresetChange,
  describeRuntimeStackChange,
  shouldShowMfgTargetProgram,
  shouldShowNeuralInstallStatus,
  shouldShowNeuralTargetArchitecture,
} from "./graphicsPanelHelpers";
import { describeRouteSharedRuntimes } from "./setupSummary";
import { useVerificationClock } from "./useVerificationClock";
import { runtimeReadings } from "./runtimeReadings";
import { useRuntimeProbe, type ReadingProps } from "./useRuntimeProbe";
import { Facts, targetArchitecture, workingResolution, type Fact } from "./TechnicalFacts";
import "./GraphicsPanels.css";

const originalInputs: string[][] = [
  ["false", "原生输入模式 · QualityGuardMode 0（推荐默认）"],
  ["true", "HDR UI 保护模式 · QualityGuardMode 2（特定 HDR 游戏）"],
];

function isLegacyModel(role?: string) {
  return role === "legacy" || role === "legacy_blackwell" || role === "stock_blackwell";
}

function nativeFileVersion(file?: { rel: string; version: string | null }) {
  return file ? <span title={file.rel} data-copyable={!!file.version}>{file.version || t("版本未知")}</span> : t("未检测到");
}

function targetProgram(exePath?: string, pid?: number): Fact {
  const file = exePath?.split(/[\\/]/).pop();
  return ["目标程序", file ? <span title={exePath}>{file}{pid ? " · PID " + pid : ""}</span> : t("未识别"), !!file];
}

function MultiplierReading({ dir, exePath, active, onRuntime, showMeasurements, runtime:reading, runtimeContext, returnRevision, protectedGame = false, status, draftMode = "off", mfgSupported = true, mfgIssue, noNvidia = false }: ReadingProps & {
  dir: string;
  exePath?: string;
  active: boolean;
  showMeasurements: boolean;
  protectedGame?: boolean;
  status?: Status;
  draftMode?: string;
  mfgSupported?: boolean;
  mfgIssue?: string | null;
  noNvidia?: boolean;
}) {
  const now = useVerificationClock(active, [reading?.checkedAt, reading?.mfg.at, reading?.mfg.fpsAt]);
  const { error, busy, refresh } = useRuntimeProbe({ dir, active, target:exePath,
    revision:returnRevision, afterApply:runtimeContext.appliedAt, onRuntime });
  const { matched, other, fresh, running, mfg, fps, fpsPending, fpsExpired, applied } = runtimeReadings(reading, exePath, now, runtimeContext);
  const stale = !!reading && (!fresh || mfg.expired);
  const liveValid = !error && matched && !stale && mfg.timed;
  const liveApplied = !error ? applied : undefined;
  const liveFps = !error ? fps : null;
  const presentations = liveValid && reading?.mfg.providerPresentations != null ? reading.mfg.providerPresentations : null;
  const dynamicSupport = liveValid && reading?.mfg.requestedMode === "dynamic"
    ? (reading.mfg.dynamicSupported == null ? "等待运行库确认" : reading.mfg.dynamicSupported ? "运行库支持" : "当前运行库不支持，未作为动态生效")
    : null;
  const limit = protectedGame && status
    ? describeStandaloneMfgLimit({
        status,
        draftMode,
        mfgSupported,
        mfgIssue,
        noNvidia,
        liveMfg: reading?.mfg,
        liveTimed: liveValid,
      })
    : null;
  // Keep the controls stationary as a sample arrives or expires. Empty values
  // are distinct from a reported 0 FPS or a confirmed 1× reading.
  const waiting = showMeasurements ? "—" : undefined;
  const label = error || (stale ? t("运行记录已过期") : other ? t("正在运行的是其他程序：{0}",[other])
    : running && !matched ? t("目标进程未匹配")
    : mfg.pending ? t(mfg.pending)
    : fpsPending ? t(fpsPending)
    : reading?.mfg.state === "active" && !mfg.output ? t("采样时间未确认")
    : t(reading?.mfg.label || "等待本次运行采样"));
  const sampleTone = error || (matched && !stale && reading?.mfg.state === "error")
    ? "danger"
    : liveValid && reading?.mfg.state === "limited"
      ? "warn"
      : !error && mfg.output
        ? "ok"
        : "muted";
  const rows: Fact[] = [
    targetProgram(exePath, !error && matched ? reading?.process?.pid : undefined),
    ["补帧采样", <span className="sample-actions">
      <span aria-live="polite" data-copyable={!!error || !!other}>{label}</span>
      {reading && !error && <small title={dateTime(reading.checkedAt)}>{sampleTime(reading.checkedAt)}</small>}
      <button type="button" disabled={busy} onClick={refresh}>{t("刷新检测")}</button>
    </span>,
      false, sampleTone],
    ["插件接受", liveApplied ? frameModeLabel(liveApplied) : waiting, false, liveApplied ? undefined : "muted"],
    ...(protectedGame ? [
      ["实际呈现", presentations != null ? t("{0} 帧", [presentations]) : waiting, false, presentations != null ? "ok" : "muted"] as Fact,
      ["动态补帧支持", dynamicSupport ? t(dynamicSupport) : waiting, false,
        dynamicSupport === "运行库支持" ? "ok" : dynamicSupport?.includes("不支持") ? "warn" : "muted"] as Fact,
    ] : []),
    ["基础 / 插件输出 FPS", liveFps ? liveFps.source.toFixed(1) + " → " + liveFps.output.toFixed(1) : !error && fpsExpired ? t("帧率采样已过期") : waiting, !!liveFps, liveFps ? undefined : "muted"],
    ["采样输出比", liveFps?.ratio ? "≈ " + liveFps.ratio.toFixed(2) + "×" : waiting, !!liveFps?.ratio, liveFps?.ratio ? "ok" : "muted"],
    ...(limit ? [["倍率限制", t(limit.text, limit.params), false, limit.tone] as Fact] : []),
  ];
  return (
    <div className="multiplier-reading">
      <Facts rows={rows}/>
    </div>
  );
}

type ModeOption = [string, string, string];

export function Modes({ label, value, options, onChange, disabledValues = [] }: {
  label: string; value: string; options: ModeOption[];
  disabledValues?: string[];
  onChange: (value: string) => void;
}) {
  const focusId = options.some(([id]) => id === value && !disabledValues.includes(id)) ? value : options.find(([id]) => !disabledValues.includes(id))?.[0];
  return <div className="module-modes" role="radiogroup" aria-label={t(label)} onKeyDown={navigateRadioGroup}>
      <SlidingPill activeSelector='[role="radio"][aria-checked="true"]' activeKey={`${value}:${options.length}`} dragAxis="grid" />
      {options.map(([id, title, hint]) => <button key={id} type="button" role="radio" disabled={disabledValues.includes(id)}
        aria-checked={id === value} tabIndex={id === focusId ? 0 : -1} onClick={() => onChange(id)}>
        <strong>{title}</strong><small>{t(hint)}</small>
      </button>)}
  </div>;
}

export function GraphicsPanels({ status, details, exePath, base, draft, onChange, onApply, gameDir, active = true, onRuntime, runtime, runtimeContext, returnRevision, neuralAdvanced, advancedDraft, standaloneNeural: providedStandaloneNeural, engineControl, selectedEngineName, alternative, onResetTuning, resetPending, mfgSupported = true, mfgIssue, neuralApplyIssue, mfgApplyIssue, nativeDlss, nrRoute, hostStack = false, modelOverrideNote }: ReadingProps & {
  status: Status; details?: Details; exePath?: string; base?: Draft | null; draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  onApply: (scope: "neural" | "mfg") => void;
  neuralApplyIssue?: string | null;
  mfgApplyIssue?: string | null;
  gameDir: string;
  active?: boolean;
  neuralAdvanced?:ReactNode; engineControl?:ReactNode; onResetTuning?:()=>void; resetPending?:boolean;
  advancedDraft?: MfgAdvanced;
  standaloneNeural?: StandaloneNeuralProfile | null;
  selectedEngineName?:string; mfgSupported?:boolean; mfgIssue?:string|null; nativeDlss?:boolean; nrRoute?:string; hostStack?:boolean;
  alternative?:{ controls:ReactNode; details:ReactNode; neuralControl?:ReactNode; supportedModes:string; blocked:boolean; blockedReason?:string };
  modelOverrideNote?: { current: string; pinned: boolean; pending?: string; willReplace?: boolean; onOpenComponents: () => void; onClearPending: () => void };
}) {
  const nr = status.neural, mfg = status.mfg;
  const targetInspected = !exePath || !status.exePath || sameExecutable(status.exePath,exePath);
  const protectedGame = status.launcherProtected;
  const noNativeDlss = nativeDlss === false && !protectedGame;
  const nativeStack = status.nativeRuntimeStack;
  const nativeStackHint = t(nativeStack?.indexMissing
    ? "该渠道无官服资源清单，保留原文件；实际加载版本见运行诊断"
    : "无法读取启动器资源清单");
  const blackwell = mfg?.gpuSupport?.nativeX3X4 === true;
  const autoTier = resolveDraftResourceTier(status, "auto");
  const effectiveTier = resolveDraftResourceTier(status, draft.resourcePreset);
  const standaloneNeural = providedStandaloneNeural !== undefined
    ? providedStandaloneNeural
    : (protectedGame && status.standaloneProfile
      ? computeStandaloneNeuralProfile({ status, base, draft, advancedDraft, resetPending, targetInspected })
      : null);
  const singlePassResource = Boolean(protectedGame || onResetTuning);
  const resourceTierSummary = workingResolution(effectiveTier, !protectedGame);
  const resourceModePrefix = draft.resourcePreset === "auto"
    ? t("自动（按本机显存）")
    : draft.resourcePreset === "full" ? t("原生满血") : t("省显存模式");
  const resourceSummary = `${resourceModePrefix} · ${resourceTierSummary}`;
  const model = nr?.currentModel;
  const recommended = nr?.latestCompatibleModel;
  const gpu = status.hardware?.gpu;
  const noNvidia = gpu?.nvidiaPresent === false;
  const neuralUnavailable = noNvidia || (protectedGame && !mfgSupported);
  const models = [...(nr?.availableModels || [])];
  if (!models.some(item => item.id === "310.8.SF-v2")) {
    models.push({id:"310.8.SF-v2",name:"310.8.SF-v2 · NeuralFrame",role:"latest_compatible",downloadable:true,architectures:["75","86","89","120"]});
  }
  if (targetInspected && model?.id && !models.some(item => item.id === model.id)) models.push(model);
  const recommendedId = recommendedNeuralModelId(nr,gpu?.architecture?.sm);
  const modelsById = new Map(models.map(m => [m.id, m]));
  const modelRank = (m: Model) => {
    const unsupported = modelArchitectureLimit(m, gpu?.architecture?.sm) === "本机显卡不支持";
    if (unsupported) return 4;
    if (m.id === recommendedId) return 0;
    if (!isLegacyModel(m.role)) return 1;
    return 2;
  };
  const sortedModels = [...models].sort((a, b) => modelRank(a) - modelRank(b));
  const disabledModels: string[] = [];
  const labeledModels = sortedModels.map(entry => {
    const limit = modelArchitectureLimit(entry, gpu?.architecture?.sm);
    if (limit === "本机显卡不支持") disabledModels.push(entry.id);
    const installedHere = targetInspected && model?.id === entry.id && (!entry.sha256 || !model.sha256 || entry.sha256 === model.sha256);
    return [entry.id, [limit && t(limit), !limit && entry.id === recommendedId && t("推荐"),
      isLegacyModel(entry.role) && t("旧版"), entry.name || entry.id, entry.architectures?.map(sm => "sm_" + sm).join("/"),
      installedHere && t("游戏目录已有此模型"),
      entry.availableOnDisk ? t("已入库") : !installedHere && t(entry.downloadable ? "按需下载" : entry.sha256 ? "未导入" : "仅目录记录")].filter(Boolean).join(" · ")];
  });
  const stacks = nr?.runtimeStacks || [];
  const selectedStack = stacks.find(stack => stack.id === draft.runtimeStack);
  const enabledModules = draft.neuralMode === "off" && draft.mfgMode === "off" ? undefined : draft;
  const defaultStackId = status.defaultRuntimeStack || defaultStack(gpu?.architecture?.sm || status.hardwareProfile);
  const stackOptions = stacks.length ? stacks.map(stack => [
    stack.id, [t(stack.id === "baseline-310.9.1" ? "基准组合" : "更新组合"), formatRuntimeStack(stack, nrRoute, enabledModules), stack.id === defaultStackId ? t("默认推荐") : ""].filter(Boolean).join(" · "),
  ]) : [["baseline-310.9.1", t("基准组合 · DLSS SR 310.9.1 / FG 310.9.1")], ["oct2026-310.9.16", t("更新组合 · DLSS SR 310.9.16 / FG 310.9.16")]];
  const savedStack = stacks.find(stack => stack.id === (status.configuredRuntimeStack || nr?.configuredRuntimeStack));
  const savedNrStack = stacks.find(stack => stack.id === status.configuredRuntimeStacks?.neural);
  const savedFgStack = stacks.find(stack => stack.id === status.configuredRuntimeStacks?.mfg);
  const mixedStacks = savedNrStack && savedFgStack && savedNrStack.id !== savedFgStack.id;
  const gpuCheck = model && nr?.dependencies?.hasNeuralDll !== false ? nr.gpuCompatibility : undefined;
  const support = mfg?.gpuSupport;
  const communityModes = !support?.nativeX2 && support?.modeBadges?.x2?.status === "experimental";
  const supportedModes = communityModes ? "2× / 3× / 4× 社区支持，需游戏验证" : support?.nativeX3X4 ? "2× / 3× / 4× 原生" : support?.unlockRequiredForX3X4 ? "2× 原生 · 3× / 4× 实验性解锁"
    : support?.nativeX2 ? "2× 原生" : support?.modeBadges?.x2?.status === "incompatible" ? "不兼容" : "尚未确认";
  const detectedModes = support?.nativeX3X4 ? "2× / 3× / 4× 原生能力 · 需游戏与运行库支持"
    : communityModes ? supportedModes : support?.unlockRequiredForX3X4 ? "2× 原生 · 3× / 4× 社区支持，需游戏验证" : supportedModes;
  const installed = mfg?.currentConfig;
  const savedMode = installed?.mode;
  const savedModelId = targetInspected ? (nr?.mode === "off" && nr.rememberedModelId) || model?.id : undefined;
  const savedModeLabel = savedMode === "dynamic" ? t("动态 · 由运行库调节倍率") : savedMode === "follow" ? t("跟随游戏") : savedMode === "off" ? t("关闭") : savedMode?.startsWith("x") ? savedMode.slice(1) + "×" : t("未记录");
  const hostControlsFrames = status.graphicsRoute?.route === "optifg" || status.graphicsRoute?.route === "xemfg-optiscaler";
  const savedModeFact: [string, string] = hostControlsFrames ? ["补帧设置", t("OptiScaler 游戏内菜单")] : status.graphicsRoute
    ? ["已保存倍率上限", status.graphicsRoute.driverDefault ? t("跟随驱动默认") : status.graphicsRoute.multiplier ? status.graphicsRoute.multiplier + "×" : t("未记录")]
    : ["已保存倍率", savedModeLabel];
  const dlssg = mfg?.dlssg;
  const targetVersion = protectedGame || alternative || hostStack || !mfgSupported || noNvidia ? undefined : selectedStack?.dlssgVersion;
  const knownGame = mfg?.knownGame;
  const gameCompatibility = [knownGame?.title,
    t(knownGame?.notes || "未收录游戏专用兼容说明，请以运行检测和实际画面为准。")].filter(Boolean).join(" · ");
  const latest = nr?.availableModels?.find(m => m.role === "latest_compatible");
  const sm = gpu?.architecture?.sm;
  const comparedModel = model || modelsById.get(draft.neuralModelId);
  const kernels = sm && comparedModel?.smCounts?.[sm];
  const octoberModel = modelsById.get("310.9.16");
  const dependencies = nr?.dependencies;
  const inspectedDetails = !details?.exePath || !exePath || sameExecutable(details.exePath, exePath) ? details : undefined;
  // Do not borrow a publisher from a different build with the same file version.
  const modelRecord = model ? model.sha256 && nr?.availableModels?.find(item =>
    item.sha256?.toLowerCase() === model.sha256?.toLowerCase()) : comparedModel;
  const modelSource = modelRecord && (modelRecord.upstreamRepo || t(modelRecord.sourceType));
  const renderInputs = nrRoute === "feeder" ? "Feeder" : hostStack ? "OptiScaler"
    : nrRoute === "renodx" ? "RenoDX" : nativeDlss ? t("原生 DLSS SR")
    : nativeDlss === false ? t("未检测到原生超分") : t("尚未确认");
  const srVersion = dependencies?.hasDlssSrDll && dependencies.dlssSrVersion;
  const plugins = dependencies?.consumerAddons?.map((name, index) => {
    const file = inspectedDetails?.files?.find(item => item.name.toLowerCase() === name.toLowerCase() && !item.featureMismatch);
    const component = componentForFile({name});
    const version = file?.version || (component === "feeder" && dependencies.feederFileVersion) || undefined;
    const text = [name, version].filter(Boolean).join(" · ");
    return <Fragment key={name}>{index > 0 && " / "}{component
      ? <ComponentLink component={component} name={name} version={version}>{text}</ComponentLink> : text}</Fragment>;
  });
  const hosts = [
    (dependencies?.optiInstalled || inspectedDetails?.optiscaler?.installed) &&
      ["OptiScaler", inspectedDetails?.optiscaler?.version].filter(Boolean).join(" "),
    (dependencies?.reshadeInstalled || inspectedDetails?.reshade?.installed) &&
      ["ReShade", inspectedDetails?.reshade?.version].filter(Boolean).join(" "),
  ].filter(Boolean).join(" / ");
  const showNeuralTargetArch = shouldShowNeuralTargetArchitecture({ exePath, status, details });
  const showNeuralInstallStatus = shouldShowNeuralInstallStatus({ nrInstalled: nr?.installed, overallBadge: nr?.overallBadge });
  const neuralFacts: Fact[] = [
    ["图像输入", srVersion && nativeDlss && nrRoute !== "feeder" && !hostStack
      ? <ComponentLink component="dlss-sr" name="nvngx_dlss.dll" version={srVersion}>{t("原生 DLSS SR")} · {srVersion}</ComponentLink>
      : renderInputs],
    ...(showNeuralTargetArch ? [["目标架构", targetArchitecture(status, details)] as Fact] : []),
    ["渲染插件", plugins?.length ? plugins : t(dependencies?.hasConsumer == null ? "尚未确认" : dependencies.hasConsumer ? "已安装" : "未检测到"), !!plugins?.length],
    ["插件宿主", hosts || (!protectedGame && dependencies?.reshadeInstalled != null && dependencies?.optiInstalled != null ? t("未检测到") : t("尚未确认")), !!hosts],
    ["渲染资源开销", singlePassResource ? resourceSummary : undefined, false, base && base.resourcePreset !== draft.resourcePreset ? "warn" : undefined],
    ["当前模型", model
      ? <ComponentLink component="dlss-nr" name="nvngx_dlssnr.dll" version={model.version} sha256={model.sha256} source={modelSource || undefined}>
        {(model.name || model.id) + (model.version ? " (" + model.version + ")" : "")}
      </ComponentLink> : t(nr?.installed == null ? "尚未检测" : nr.installed ? "未识别" : "未安装"), !!model, model ? "accent" : undefined],
    [model ? "模型指纹匹配来源" : "所选模型来源", modelSource || (model ? t("来源未记录") : undefined), !!modelSource],
    ["目录推荐模型", latest ? [latest.name || latest.id, latest.version].filter(Boolean).join(" · ") : t("无目录记录"), !!latest],
    ["2026-10 模型追踪", octoberModel
      ? [octoberModel.name, t(octoberModel.availableOnDisk ? "已入库" : "按需下载")].join(" · ") : t("无目录记录"), !!octoberModel],
    ["本地推荐模型", recommended ? [recommended.name || recommended.id, recommended.availableOnDisk && t("已入库")].filter(Boolean).join(" · ") : t("未找到本地兼容模型"), !!recommended],
    ["GPU 兼容性", [gpu?.name || t("未识别"), sm && (gpu?.architecture?.family ? `${gpu.architecture.family} · sm_${sm}` : `sm_${sm}`), t(gpuCheck?.reason || gpuCheck?.badge || recommended?.compatBadge || "尚未检测")].filter(Boolean).join(" · ")],
    ...(showNeuralInstallStatus ? [["安装状态", t(nr?.installed == null ? "尚未检测" : nr.installed ? "已安装" : "未安装"), false, nr?.installed ? "ok" : undefined] as Fact] : []),
  ];
  if (sm && kernels) neuralFacts.push([model ? "当前模型 CUDA 模块" : "所选模型 CUDA 模块",
    t("sm_{0} · {1} 个模块",[sm,kernels])]);
  const routeSharedInfo = describeRouteSharedRuntimes(nrRoute, protectedGame, t, draft);
  const sharedStackFacts: Fact[] = [
    ["作用范围", routeSharedInfo?.scope || t("本游戏内共享（仅影响当前游戏）")],
    ["本路线涉及运行库", routeSharedInfo?.runtimes.length ? routeSharedInfo.runtimes.join(" / ") : undefined, true],
    ...(!protectedGame && !hostStack ? [[
      "已保存运行库组合",
      savedNrStack || savedFgStack ? [
        savedNrStack && "DLSS SR " + savedNrStack.dlssVersion,
        savedFgStack && "DLSS FG " + savedFgStack.dlssgVersion,
        savedNrStack && nrRoute === "feeder" && savedNrStack.feederVersion && "Feeder " + savedNrStack.feederVersion,
      ].filter(Boolean).join(" / ") : savedStack ? formatRuntimeStack(savedStack, nrRoute) : t("未记录"),
      !!(savedNrStack || savedFgStack || savedStack),
    ] as Fact] : []),
  ];
  const diskVersion = (version?: string | null, present?: boolean) => {
    if (!targetInspected) return t("尚未检测");
    return version ? <span data-copyable>{version}</span> : t(present === false ? "未部署" : "版本未知");
  };
  const stackFiles: [string, ReactNode, string][] = [];
  if (!hostStack && selectedStack && draft.neuralMode !== "off") {
    stackFiles.push(["nvngx_dlss.dll", diskVersion(nr?.runtimeVersion, nr?.dependencies?.hasDlssSrDll), selectedStack.dlssVersion]);
    if (nrRoute === "feeder" && selectedStack.feederVersion) {
      stackFiles.push(["Feeder", diskVersion(nr?.dependencies?.feederFileVersion, nr?.dependencies?.hasFeeder), selectedStack.feederVersion]);
    }
  }
  const frameStack = hostStack ? stacks.find(stack => stack.id === defaultStackId) : selectedStack;
  if (frameStack?.dlssgVersion && draft.mfgMode !== "off")
    stackFiles.push(["nvngx_dlssg.dll", diskVersion(dlssg?.version, dlssg?.exists), frameStack.dlssgVersion]);
  const provider = deployedProvider(status);
  const interposer = mfg?.streamline?.interposerVersion;
  const dlssgVersion = dlssg?.exists ? dlssg.version : dlssg?.exists === false ? targetVersion : undefined;
  const fgLabel = (dlssg?.version || "—") + " (" + t(dlssg?.valid == null ? "尚未确认" : dlssg.valid ? "原生 NVIDIA NGX DLSS-G" : "非原生 DLL") + ")";
  const mfgFacts: Fact[] = [
    ["当前所选引擎", selectedEngineName || (protectedGame ? t("鸣潮独立加载器") : t("NVIDIA DLSS 帧生成"))],
    [status.graphicsRoute?.route === "optifg" ? "已识别宿主" : "已部署的补帧插件", provider
      ? <ComponentLink {...provider}>{provider.name} · {provider.version || t("版本未知")}</ComponentLink>
      : t(status.graphicsRoute?.filesPresent === false ? "部署文件不完整" : "未检测到"), !!provider?.version,
      status.graphicsRoute?.filesPresent === false ? "warn" : undefined],
    ["当前显卡", gpu?.name || t("未识别")],
    ["Streamline", protectedGame ? (nativeStack?.indexAvailable ? nativeFileVersion(nativeStack.streamline) : undefined)
      : interposer ? <ComponentLink component="streamline" name="sl.interposer.dll" version={interposer}>{interposer}</ComponentLink> : t("未检测到"), true],
    ["DLSS-G 版本", protectedGame ? (nativeStack?.indexAvailable ? nativeFileVersion(nativeStack.fg) : nativeStackHint)
      : dlssg?.exists ? dlssg.valid ? <ComponentLink component="dlss-fg" name="nvngx_dlssg.dll" version={dlssg.version}>{fgLabel}</ComponentLink> : fgLabel :
      dlssgVersion ? t("未部署 · 所选组合 {0}", [dlssgVersion]) : t(dlssg?.exists === false ? "未部署" : "未检测到"), !protectedGame && !!dlssgVersion],
    ["支持模式", alternative?.supportedModes || t(noNvidia || !mfgSupported ? "暂无可用倍率" : detectedModes)],
    savedModeFact,
  ];
  if ((!targetInspected || !gameDir) && shouldShowMfgTargetProgram({ protectedGame, gameDir, exePath, status, details })) {
    mfgFacts.push(targetProgram(exePath));
  }
  const compatibility = targetInspected && (
    <section className="module-compat">
      <h3>{t("当前游戏兼容说明")}</h3>
      <Facts rows={[
        ["当前游戏兼容性", protectedGame ? t("鸣潮启动器兼容路线 · version.dll") : gameCompatibility],
        ["日志记录的生效倍率", mfg?.runtimeVerification?.effectiveMultiplier ? mfg.runtimeVerification.effectiveMultiplier + "×" : t("未记录")],
        ["目标路径", exePath, true],
      ]} />
      {!alternative && <p>{t("RTX 50 使用原生多帧生成控制，无需解锁；RTX 20 / 30 / 40 使用对应社区方案，支持范围以组件、游戏与运行库要求为准。")}</p>}
    </section>
  );
  const nrModes: ModeOption[] = [
    ["off", t("关闭"), "关闭神经渲染"],
    ["on", t("启用"), "使用下方所选模型"],
  ];
  const multiplierHint = (count: number) => t(support?.nativeX3X4 ? "{0} 帧输出 · 原生" : support?.unlockRequiredForX3X4 ? "{0} 帧输出 · 实验性" :
      support?.modeBadges?.["x" + count]?.status === "incompatible" ? "{0} 帧输出 · 不兼容" : "{0} 帧输出 · 待确认", [count]);
  const mfgModes: ModeOption[] = [
    ["off", t("关闭"), "关闭补帧"],
    ...(protectedGame ? [["dynamic", t("动态"), "档位推荐 · 按显示器刷新率调节"] as ModeOption] : []),
    ["x2", "2×", support?.nativeX2 ? "标准补帧 · 原生" : communityModes ? "标准补帧 · 社区支持，需游戏验证" : support?.modeBadges?.x2?.status === "incompatible" ? "标准补帧 · 不兼容" : "标准补帧 · 待确认"],
    ["x3", "3×", multiplierHint(3)], ["x4", "4×", multiplierHint(4)],
  ];
  if (protectedGame) mfgModes.push(
    ["x5", "5×", "实际支持以运行库为准"], ["x6", "6×", "实际支持以运行库为准"],
    ["follow", t("跟随游戏"), "使用游戏内的帧生成设置"],
  );
  const modelLabel = "神经渲染模型";
  const stackLabel = "底层 DLSS 运行库";
  const inputLabel = "帧生成输入源策略";
  const showMfgControls = !noNativeDlss || (mfgSupported && !noNvidia) || (targetInspected && (installed?.installed || (installed?.mode && installed.mode !== "off") || draft.mfgMode !== "off"));
  const showNrControls = !noNativeDlss || !noNvidia || (targetInspected && (nr?.installed || (nr?.mode && nr.mode !== "off") || draft.neuralMode !== "off"));
  const showSharedStack = !alternative && (showNrControls || showMfgControls);
  const resetOpts = {
    neuralModeForModel,
    disabledModels,
    neuralUnavailable,
    mfgAvailable: mfgSupported && !noNvidia,
  };
  const resetPatchFor = (field: Parameters<typeof buildClassicFieldResetPatch>[0]) =>
    base ? buildClassicFieldResetPatch(field, base, draft, resetOpts) : null;
  const resetField = (field: Parameters<typeof buildClassicFieldResetPatch>[0]) => {
    const patch = resetPatchFor(field);
    if (patch) onChange(patch);
  };
  const neuralModeDiff = describeNeuralModeChange({
    base,
    draft,
    targetInspected,
    savedRawMode: nr?.mode,
  });
  const modelChanged = Boolean(base && draft.neuralModelId !== base.neuralModelId);
  const resourcePresetDiff = describeResourcePresetChange({
    base,
    draft,
    targetInspected,
    savedResourcePreset: status.resourcePreset,
  });
  const mfgModeChanged = Boolean(base && draft.mfgMode !== base.mfgMode);
  const hdrPolicyDiff = !protectedGame && !hostStack ? describeHdrPolicyChange({
    base,
    draft,
    targetInspected,
    mfgInstalled: installed?.installed,
  }) : null;
  const runtimeStackDiff = !protectedGame && !hostStack ? describeRuntimeStackChange({
    base,
    draft,
    targetInspected,
    configuredStackId: status.configuredRuntimeStack || nr?.configuredRuntimeStack,
  }) : null;
  return <div className="graphics-modules">
    <section className="graphics-module" data-module="neural" aria-label={t("神经渲染配置")}>
      <div className="module-parameters">
      <header className="module-heading">
        <h2><span className="module-eyebrow" aria-hidden="true">A · DLSS 5</span>{t("神经渲染")}</h2>
        <span className={`module-badge ${nr?.overallStatus === "verified" ? "ok" : nr?.overallStatus === "incompatible" ? "warn" : ""}`}>{nr?.overallStatus === "incompatible" && <TriangleAlert size={13} aria-hidden="true"/>}{t(nr?.overallBadge || "尚未测试")}</span>
      </header>
      {noNativeDlss && !alternative
        ? <p className="manager-description">{t(noNvidia ? neuralGpuReason : nrRoute === "feeder" ? "此游戏没有原生 DLSS 超分，神经渲染通过 Feeder 获取画面输入。" : nrRoute === "optiscaler" ? "此游戏通过 OptiScaler 提供超分输入。" : "此游戏未检测到原生 DLSS 超分。")}</p>
        : null}
      {targetInspected ? <Facts rows={neuralFacts}/> : <p className="module-note">{t("安装到所选程序后可读取其组件与运行状态。")}</p>}
      </div>
      <div className="module-options">
      {alternative ? (
        <div className="module-fields">{alternative.neuralControl || <p className="module-note">{t("此安装方式仅管理帧生成。")}</p>}</div>
      ) : showNrControls && <>
      <div className="module-fields">
        <div className="module-field" data-changed={neuralModeDiff ? "true" : undefined}><span className="mode-caption">{t("启用神经渲染")}<small>{t("选中项仅代表待应用配置")}</small></span>
          <Modes label="神经渲染" value={draft.neuralMode === "off" ? "off" : "on"} onChange={v => onChange(neuralChoice(draft, v))} options={noNvidia && !protectedGame ? nrModes.slice(0,1) : nrModes}
            disabledValues={neuralUnavailable ? ["on"] : []} />
          {neuralModeDiff && (
            <PendingFieldFeedback
              before={neuralModeDiff.before ? t(neuralModeDiff.before) : undefined}
              after={t(neuralModeDiff.after)}
              fieldLabel={t("启用神经渲染")}
              onReset={resetPatchFor("neuralMode") ? () => resetField("neuralMode") : undefined}
            />
          )}
        </div>
        <div className="module-field" data-model-picker data-changed={modelChanged ? "true" : undefined} tabIndex={-1}><span>{t(modelLabel)}</span>
          <Select label={modelLabel} value={draft.neuralModelId} disabled={!!neuralUnavailable} disabledValues={disabledModels} onChange={v => onChange({ neuralModelId: v, ...(draft.neuralMode !== "off" && {neuralMode:neuralModeForModel(v)}) })} options={labeledModels} />
          {modelChanged && (
            <PendingFieldFeedback
              before={modelOverrideNote?.pinned ? modelOverrideNote.current : savedModelId}
              after={draft.neuralModelId}
              fieldLabel={t(modelLabel)}
              onReset={resetPatchFor("neuralModelId") ? () => resetField("neuralModelId") : undefined}
            />
          )}
          {modelOverrideNote && (
            <div className="component-sync-note" role="status">
              <span>{t("当前指定的组件模型 · {0}", [modelOverrideNote.current])}</span>
              {modelOverrideNote.pending && <span>{t("待应用的组件模型 · {0}。在「组件与版本」中确认后生效。", [modelOverrideNote.pending])}</span>}
              {modelOverrideNote.willReplace && <span>{t("确认后将清除旧组件指定。神经渲染关闭时，所选模型留待下次启用。")}</span>}
              <div className="inline-actions">
                {modelOverrideNote.pending && (
                  <button type="button" onClick={modelOverrideNote.onClearPending}>{t("撤销待应用的模型变更")}</button>
                )}
                <button type="button" onClick={modelOverrideNote.onOpenComponents}>{t(modelOverrideNote.pinned ? "查看固定版本" : "前往组件与版本")}</button>
              </div>
            </div>
          )}
        </div>
        {noNvidia ? <p className="module-note">{t(neuralGpuReason)}</p> : protectedGame ? <p className="module-note">{t("鸣潮保留启动器校验的 DLSS 文件。神经渲染与补帧使用主程序旁的 version.dll。")}</p> : singlePassResource ? <p className="module-note">{t("当前按 {0} 配置推理开销，可在下方直接切换自动、省显存或原生满血。神经渲染模型与下方共享底层运行库独立选择。", [resourceTierSummary])}</p>
          : <p className="module-note">{t("神经渲染模型与下方共享底层运行库独立选择。选项是待应用配置，进入游戏后才能验证加载与效果。")}</p>}
        {protectedGame && !mfgSupported && mfgIssue && <p className="module-note">{t(mfgIssue)}</p>}
        {neuralAdvanced && <fieldset disabled={!!neuralUnavailable}>{neuralAdvanced}</fieldset>}
        {protectedGame && standaloneNeural && <StandaloneNeuralDiff profile={standaloneNeural} />}
        {!protectedGame && onResetTuning && <section className="module-compat module-advanced" aria-label={t("神经渲染高级微调")}>
          <h3>{t("神经渲染高级微调")}</h3>
          <div className="module-fields">
            <div className="module-field" data-changed={resourcePresetDiff ? "true" : undefined}><span>{t("渲染资源开销")}</span>
              <Select label={t("渲染资源开销")} value={draft.resourcePreset} disabled={!!neuralUnavailable}
                onChange={v => onChange({ resourcePreset: v as ResourcePreset })}
                options={[
                  ["auto", t("自动（按本机显存 · 当前 {0}）", [workingResolution(autoTier)])],
                  ["saving", t("省显存模式（75% 工作分辨率 · 4 工作集）")],
                  ["full", t("原生满血（100% 工作分辨率 · 8 工作集）")],
                ]} />
              {resourcePresetDiff && (
                <PendingFieldFeedback
                  before={resourcePresetDiff.before ? t(resourcePresetDiff.before) : undefined}
                  after={t(resourcePresetDiff.after)}
                  fieldLabel={t("渲染资源开销")}
                  onReset={resetPatchFor("resourcePreset") ? () => resetField("resourcePreset") : undefined}
                />
              )}
            </div>
            <p className="footnote">{t("自动模式按显存容量设定工作分辨率，10 GiB 及以下为 75%，更高为 100%。重新应用模型保留外观参数，重置恢复默认调校。")}</p>
            <button type="button" disabled={noNvidia || draft.neuralMode === 'off' || resetPending} onClick={onResetTuning}>{t(resetPending ? "重置待应用" : "重置神经渲染调校")}</button>
          </div>
        </section>}
      </div>
      <div className="module-actions">
        <button className="module-command"
          title={neuralApplyIssue ? t(neuralApplyIssue) : undefined}
          disabled={!!neuralApplyIssue || (!!neuralUnavailable && draft.neuralMode !== "off")}
          onClick={() => onApply("neural")}>{t("仅应用神经渲染设置")}</button>
      </div>
      </>}
      </div>
    </section>
    <section className="graphics-module" data-module="mfg" aria-label={t("多帧生成配置")}>
      <div className="module-parameters">
      <header className="module-heading">
        <h2><span className="module-eyebrow" aria-hidden="true">B · MFG</span>{t("多帧生成")}</h2>
        <span className={`module-badge ${mfg?.status === "verified" ? "ok" : mfg?.status === "incompatible" ? "warn" : ""}`}>{mfg?.status === "incompatible" && <TriangleAlert size={13} aria-hidden="true"/>}{t(noNativeDlss && !alternative && !showMfgControls ? "当前引擎不可用" : mfg?.statusBadge || "尚未测试")}</span>
      </header>
      {targetInspected && <Facts rows={mfgFacts}/>}
      {targetInspected && gameDir && (
        <MultiplierReading key={gameDir} dir={gameDir} exePath={exePath} active={active} onRuntime={onRuntime}
          runtime={runtime} runtimeContext={runtimeContext} returnRevision={returnRevision}
          protectedGame={Boolean(protectedGame)} status={status} draftMode={draft.mfgMode}
          mfgSupported={mfgSupported} mfgIssue={mfgIssue} noNvidia={noNvidia}
          showMeasurements={!!alternative || showMfgControls} />
      )}
      </div>
      <div className="module-options">
      {alternative ? <><div className="module-fields">{alternative.controls}{alternative.details}{compatibility}</div>
        <div className="module-actions"><button disabled={alternative.blocked} title={alternative.blockedReason} className="module-command" onClick={()=>onApply("mfg")}>{t("预览帧生成设置")}</button></div></> : !showMfgControls ? <p className="module-note">{t(noNvidia ? mfgGpuReason : mfgIssue || "多帧生成需要 64 位 DirectX 12 或 Vulkan 游戏。")}</p> : <>
      <div className="module-fields">
        <div className="module-field" data-changed={mfgModeChanged ? "true" : undefined}><span className="mode-caption">{t("补帧倍率")}
          {mfgSupported && !noNvidia && <small>{t(protectedGame ? "动态或固定倍率" : blackwell ? "RTX 50 原生多帧生成" : "按显卡架构匹配补丁")}</small>}</span>
          <Modes label="补帧倍率" value={draft.mfgMode} onChange={v => onChange({ mfgMode: v })} options={protectedGame || (mfgSupported && !noNvidia) ? mfgModes : mfgModes.slice(0,1)}
            disabledValues={protectedGame && (!mfgSupported || noNvidia) ? mfgModes.slice(1).map(([id]) => id) : []} />
          {mfgModeChanged && (
            <PendingFieldFeedback
              before={targetInspected && savedMode ? frameModeLabel(savedMode) : undefined}
              after={frameModeLabel(draft.mfgMode)}
              fieldLabel={t("补帧倍率")}
              onReset={resetPatchFor("mfgMode") ? () => resetField("mfgMode") : undefined}
            />
          )}
        </div>
        {engineControl}
        {!mfgSupported && <p className="module-note">{t(mfgIssue || "多帧生成需要 64 位 DirectX 12 或 Vulkan 游戏。")}</p>}
        {mfgSupported && !noNvidia && !hostStack && <div className="module-field" data-changed={hdrPolicyDiff ? "true" : undefined}><span>{t(inputLabel)}</span>
          <Select label={inputLabel} value={String(draft.hdrCompatibility)} onChange={v => onChange({ hdrCompatibility: v === "true" })}
            disabled={protectedGame} options={protectedGame ? [[String(draft.hdrCompatibility), t("使用游戏原生输入")]] : originalInputs} />
          {hdrPolicyDiff && (
            <PendingFieldFeedback
              before={hdrPolicyDiff.before ? t(hdrPolicyDiff.before) : undefined}
              after={t(hdrPolicyDiff.after)}
              fieldLabel={t(inputLabel)}
              onReset={resetPatchFor("hdrCompatibility") ? () => resetField("hdrCompatibility") : undefined}
            />
          )}
        </div>}
        {noNvidia ? <p className="module-note">{t(mfgGpuReason)}</p> : !mfgSupported || hostStack ? null : protectedGame ? <p className="module-note">{t("应用后在游戏中开启 DLSS 帧生成。实际倍率可在运行诊断中查看。")}</p> : <>
          <p className="module-note">{t("默认使用原生输入。仅在开启 HDR 后出现 UI 闪烁等问题时尝试 HDR UI 保护。实际倍率请查看运行诊断。")}</p>
        </>}
        {compatibility}
      </div>
      <div className="module-actions">
        <button className="module-command"
          title={mfgApplyIssue ? t(mfgApplyIssue) : undefined}
          disabled={!!mfgApplyIssue || ((!mfgSupported || noNvidia) && draft.mfgMode !== "off")}
          onClick={() => onApply("mfg")}>{t("仅应用补帧设置")}</button>
      </div>
      </>}
      {!alternative && !showMfgControls && compatibility}
      </div>
    </section>
    {showSharedStack && <section className="graphics-module graphics-shared-stack" data-module="runtime-stack" aria-label={t("共享底层运行库")}>
      <header className="module-heading"><div><span className="module-eyebrow">{t("本游戏内共享 · 模块 A & B 底座")}</span>
        <h2>{t("共享底层运行库")}</h2></div>
      </header>
      <p className="manager-description">{t(protectedGame
        ? "仅本游戏内共享：鸣潮保留启动器校验的原版 DLSS 运行库，此处只读展示磁盘版本；与上方神经渲染模型独立管理。"
        : hostStack
          ? "仅本游戏内共享：OptiScaler 管理超分与 Streamline。启用补帧时会准备 DLSS-G，并保留游戏已有的较新版本。"
          : "仅本游戏内共享，同时作用于神经渲染与多帧生成；只控制本游戏底层 DLSS 运行库版本，不影响其他游戏及上方神经渲染模型。")}</p>
      {targetInspected && sharedStackFacts.length > 0 && <Facts rows={sharedStackFacts} />}
      {!protectedGame && (stackFiles.length ? <>
        <table className="runtime-file-versions" aria-label={t("共享底层运行库")}>
          <thead><tr><th scope="col">{t("组件 / 文件")}</th><th scope="col">{t("磁盘版本")}</th><th scope="col">{t("所选组合版本")}</th></tr></thead>
          <tbody>{stackFiles.map(([file, current, planned]) => <tr key={file}>
            <th scope="row" data-copyable>{file}</th><td>{current}</td><td data-copyable>{planned}</td>
          </tr>)}</tbody>
        </table>
        <p className="footnote">{t("应用预览会列出最终写入或保留的文件，包括组件页指定的版本。")}</p>
      </> : !hostStack && draft.neuralMode === "off" && draft.mfgMode === "off" && <p className="footnote">{t("启用神经渲染或补帧后生效")}</p>)}
      {targetInspected && sharedStackFacts.length > 0 && mixedStacks && <p className="module-note">{t("两个模块保存了不同的运行库版本。可从页面底部的更多操作重新应用当前配置，将两项同步为所选组合。")}</p>}
      {!protectedGame && !hostStack && nrRoute === "renodx" && <p className="module-note">{t("RenoDX 沿用游戏现有的 Streamline。缺少匹配的 interposer 时会补装基准组件。")}</p>}
      {(neuralApplyIssue === "共享运行库已更改，请在页面底部一起预览并应用。" || mfgApplyIssue === "共享运行库已更改，请在页面底部一起预览并应用。") &&
        <p className="module-note">{t("共享运行库已更改，请在页面底部一起预览并应用。")}</p>}
      <div className="module-fields">
        {protectedGame ? <div className="module-field native-stack">
          <h3 className="mode-caption">{t(stackLabel)}<small>{t("磁盘原版 · 只读，实际加载版本见运行状态")}</small></h3>
          <Select label={stackLabel} value="game-native" disabled onChange={() => {}}
            options={[["game-native", t("游戏原生运行库 · 随游戏更新")]]} />
          <div className="native-stack-files">
            <h4>{t("原版文件版本")}</h4>
            <Facts rows={nativeStack?.indexAvailable ? [
              ["Streamline", nativeFileVersion(nativeStack.streamline)],
              ["DLSS SR", nativeFileVersion(nativeStack.sr)],
              ["DLSS FG", nativeFileVersion(nativeStack.fg)],
            ] : [["使用游戏原版运行库", nativeStackHint]]} />
          </div>
        </div> : hostStack ? <div className="module-field"><span>{t(stackLabel)}</span>
          <Select label={stackLabel} value="optiscaler" disabled onChange={() => {}}
            options={[["optiscaler", t("使用 OptiScaler 的底层运行库")]]} />
        </div> : <div className="module-field" data-changed={runtimeStackDiff ? "true" : undefined}><span>{t(stackLabel)}</span>
          <Select label={stackLabel} value={draft.runtimeStack} onChange={v => onChange({ runtimeStack: v })} options={stackOptions} />
          {runtimeStackDiff && (
            <PendingFieldFeedback
              before={runtimeStackDiff.before ? t(runtimeStackDiff.before) : undefined}
              after={t(runtimeStackDiff.after)}
              fieldLabel={t(stackLabel)}
              onReset={resetPatchFor("runtimeStack") ? () => resetField("runtimeStack") : undefined}
            />
          )}
        </div>}
      </div>
    </section>}
  </div>;
}
