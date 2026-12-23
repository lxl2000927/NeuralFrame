import installRoutes from "../../../src/shared/install-routes.js";
import encoreRuntimes from "../../../src/shared/encore-runtimes.js";
import { sameExecutable } from "../domain.ts";
import type {
  Details,
  Draft,
  EncoreSettings,
  GameExecutable,
  GraphicsRouteSettings,
  GraphicsRouteStatus,
  Status,
} from "../types.ts";

export type TranslateFn = (source: string, values?: unknown[]) => string;

export type ExecutableWithEvidence = GameExecutable & {
  via?: string | null;
  apiChoices?: { api?: string | null; label?: string | null }[];
};

export type SetupSummaryContext = {
  /** Classic / standalone (native, feeder, renodx, optiscaler, wuwa-proxy) current draft */
  draft?: Pick<Draft, "neuralMode" | "neuralModelId" | "mfgMode" | "runtimeStack"> | null;
  /** Encore current draft */
  encore?: Pick<EncoreSettings, "neuralMode" | "neuralModelId" | "mfgMode" | "upscaling" | "runtimeFiles"> | null;
  /** Component graphics route (anr, anr-addon, sm86, sm86-delta, xemfg, xemfg-optiscaler, optifg) unsaved patch */
  graphics?: GraphicsRouteSettings | null;
  /** Whether the selected route / EXE / API / proxy / OptiScaler build differs from the deployed setup */
  setupPending?: boolean;
  /** Whether additional settings outside the three summary cells (e.g. resourcePreset, HDR, advanced tuning, Encore spatial/NR params) have unsaved edits */
  hasOtherDrafts?: boolean;
};

export type SummaryItemState = "deployed" | "draft" | "uninstalled" | "na" | "unknown";

export type SummaryItemDiff = {
  before: string;
  after: string;
};

export type SummaryItem = {
  label: string;
  value: string;
  state: SummaryItemState;
  stateLabel: string;
  diff?: SummaryItemDiff;
};

export type ApiEvidence = {
  label: string;
  evidence: string | null;
};

export type SharedRuntimeInfo = {
  usesSharedStack: boolean;
  scope: string;
  runtimes: string[];
  summary: string;
};

export type SetupSummaryResult = {
  overallState: "deployed" | "draft" | "uninstalled" | "unknown";
  overallLabel: string;
  items: [SummaryItem, SummaryItem, SummaryItem];
  sharedRuntime: SharedRuntimeInfo | null;
  apiEvidence: ApiEvidence;
};

const identityTranslate: TranslateFn = (source, values = []) =>
  source.replace(/\{(\d+)\}/g, (token, index) =>
    Number(index) in values ? String(values[Number(index)] ?? "") : token,
  );

const optiFgInputLabels: Record<string, string> = {
  dlss: "DLSS",
  xess: "XeSS",
  ffx: "FidelityFX",
  fsr2: "FSR 2",
  fsr3: "FSR 3",
};

const encoreSpatialLabels: Record<string, string> = {
  mwsr: "MWSR",
  nis: "NIS",
  fsr1: "FSR 1",
};

function stateText(state: SummaryItemState, tr: TranslateFn): string {
  if (state === "deployed") return tr("已部署");
  if (state === "draft") return tr("草稿");
  if (state === "uninstalled") return tr("未部署");
  return "";
}

function formatMfgMode(mode: string | null | undefined, tr: TranslateFn): string {
  if (!mode) return tr("未记录");
  if (mode === "off") return tr("关闭");
  if (mode === "dynamic") return tr("动态倍率");
  if (mode === "follow") return tr("跟随游戏");
  if (/^x\d+$/i.test(mode)) return `${mode.slice(1)}×`;
  return mode;
}

export function buildApiEvidence(
  exe: ExecutableWithEvidence | null | undefined,
  target: { api?: string | null; apiLabel?: string | null } | null | undefined,
  tr: TranslateFn = identityTranslate,
): ApiEvidence {
  const label = target?.apiLabel || tr("未知");
  if (!exe) return { label, evidence: null };
  const parts: string[] = [];
  if (exe.apiOverride && exe.apiOverride !== "auto") {
    parts.push(
      exe.apiLabel
        ? tr("手动指定（原检测：{0}）", [exe.apiLabel])
        : tr("手动指定"),
    );
  } else if (exe.via) {
    const via = exe.via;
    if (via === "imports") parts.push(tr("检测来源：PE 导入表"));
    else if (via === "strings") parts.push(tr("检测来源：程序字符串"));
    else if (via === "filename") parts.push(tr("检测来源：文件名"));
    else if (via === "vulkan-wrapper") parts.push(tr("检测来源：Vulkan 转换层"));
    else if (via === "game-profile") parts.push(tr("识别依据：游戏适配规则"));
    else if (via === "emulator-profile") parts.push(tr("识别依据：模拟器适配规则"));
    else if (via === "MicrosoftGame.config") parts.push(tr("检测来源：{0}", ["MicrosoftGame.config"]));
    else if (via === "pbz-layout") parts.push(tr("仅识别到目录结构，未检出固定 API"));
    else if (via === "undetected") parts.push(tr("未从文件自动检出"));
    else if (via.startsWith("module:")) parts.push(tr("检测来源：依赖模块 {0}", [via.slice(7)]));
    else if (via.startsWith("engine-module:")) parts.push(tr("检测来源：引擎模块 {0}", [via.slice(14)]));
    else if (via.startsWith("renderer-module:")) parts.push(tr("检测来源：渲染模块 {0}", [via.slice(16)]));
  }
  if (exe.apiChoices?.length) {
    const extras = [...new Set(
      exe.apiChoices
        .map(choice => choice?.label)
        .filter((choiceLabel): choiceLabel is string => Boolean(choiceLabel && choiceLabel !== target?.apiLabel)),
    )];
    if (extras.length) parts.push(tr("其他可选 API：{0}", [extras.join(" / ")]));
  }
  if (exe.emulator?.name) {
    parts.push(tr("模拟器：{0}", [exe.emulator.name]));
  }
  return { label, evidence: parts.length ? parts.join(" · ") : null };
}

export function describeRouteSharedRuntimes(
  route?: string | null,
  protectedGame?: boolean,
  tr: TranslateFn = identityTranslate,
  modes?: Pick<Draft, "neuralMode" | "mfgMode">,
): SharedRuntimeInfo | null {
  const effectiveRoute = protectedGame ? "wuwa-proxy" : route;
  if (!effectiveRoute) return null;
  if (effectiveRoute === "wuwa-proxy") {
    return {
      usesSharedStack: true,
      scope: tr("本游戏内共享（原版只读）"),
      runtimes: ["Streamline", "nvngx_dlss.dll", "nvngx_dlssg.dll"],
      summary: tr("本游戏内共享 · 保留原版 Streamline / DLSS SR / DLSS FG"),
    };
  }
  if (modes && ["native", "feeder", "renodx", "optiscaler"].includes(effectiveRoute)) {
    const runtimes = [];
    if (modes.neuralMode !== "off" && effectiveRoute !== "optiscaler") {
      runtimes.push("nvngx_dlss.dll");
      if (effectiveRoute === "feeder") runtimes.push("Feeder");
    }
    if (modes.mfgMode !== "off") runtimes.push("nvngx_dlssg.dll");
    return {
      usesSharedStack:true, scope:tr("本游戏内共享（仅影响当前游戏）"), runtimes,
      summary:runtimes.length ? tr("本游戏内共享 · {0}", [runtimes.join(" / ")]) :
        effectiveRoute === "optiscaler" && modes.neuralMode !== "off" ? tr("由 OptiScaler 宿主管理") : tr("当前设置未启用共享运行库"),
    };
  }
  if (effectiveRoute === "native") {
    return {
      usesSharedStack: true,
      scope: tr("本游戏内共享（仅影响当前游戏）"),
      runtimes: ["nvngx_dlss.dll", "nvngx_dlssg.dll"],
      summary: tr("本游戏内共享 · nvngx_dlss.dll（神经渲染）/ nvngx_dlssg.dll（补帧）"),
    };
  }
  if (effectiveRoute === "feeder") {
    return {
      usesSharedStack: true,
      scope: tr("本游戏内共享（仅影响当前游戏）"),
      runtimes: ["nvngx_dlss.dll", "Feeder", "nvngx_dlssg.dll"],
      summary: tr("本游戏内共享 · nvngx_dlss.dll 与 Feeder（神经渲染）/ nvngx_dlssg.dll（补帧）"),
    };
  }
  if (effectiveRoute === "renodx") {
    return {
      usesSharedStack: true,
      scope: tr("本游戏内共享（仅影响当前游戏）"),
      runtimes: ["nvngx_dlss.dll", "nvngx_dlssg.dll"],
      summary: tr("本游戏内共享 · nvngx_dlss.dll（神经渲染）/ nvngx_dlssg.dll（补帧），沿用游戏 Streamline"),
    };
  }
  if (effectiveRoute === "optiscaler") {
    return {
      usesSharedStack: true,
      scope: tr("本游戏内共享（仅影响当前游戏）"),
      runtimes: ["nvngx_dlssg.dll"],
      summary: tr("本游戏内共享 · 超分与 Streamline 由 OptiScaler 管理；补帧按需准备 nvngx_dlssg.dll"),
    };
  }
  if (effectiveRoute === "encore") {
    return {
      usesSharedStack: false,
      scope: tr("本游戏内独立配套"),
      runtimes: ["Streamline", "DLSS-G", "DLSS SR", "DLSS NR"],
      summary: tr("本游戏内独立配套 · 按 Encore 勾选部署 Streamline / DLSS-G / SR / NR"),
    };
  }
  if (effectiveRoute === "sm86" || effectiveRoute === "sm86-delta") {
    return {
      usesSharedStack: false,
      scope: tr("本游戏内按需更新"),
      runtimes: ["DLSS SR", "DLSS RR", "DLSS FG", "Streamline"],
      summary: tr("本游戏内按需更新 · 仅更新勾选且已识别的游戏原版运行库"),
    };
  }
  if (effectiveRoute === "anr") {
    return {
      usesSharedStack: false,
      scope: tr("本游戏内独立配套"),
      runtimes: ["ANR FG"],
      summary: tr("本游戏内使用 ANR FG 配套文件（联用神经渲染时共用本游戏 DLSS 运行库）"),
    };
  }
  return {
    usesSharedStack: false,
    scope: tr("本游戏内独立配套"),
    runtimes: [],
    summary: tr("本游戏内使用该路线配套文件，不共用经典底层运行库"),
  };
}

function resolveXeMfgInput(
  target: ExecutableWithEvidence | null | undefined,
  xeMode: "auto" | "compatibility" | undefined,
  tr: TranslateFn,
): string {
  if (xeMode === "compatibility") return tr("交换链兼容输入");
  if (!target) return tr("尚未确认超分或 DLSS-G 输入");
  const detected: string[] = [];
  if (target.api !== "vulkan" && target.hasXeMfgDlssFgDx12) detected.push("DLSS-G");
  if (target.api === "vulkan" ? target.hasXeMfgDlssSrVk : target.hasXeMfgDlssSrDx12) detected.push(tr("DLSS 超分"));
  if (target.api === "vulkan" ? target.hasXeMfgDlssRrVk : target.hasXeMfgDlssRrDx12) detected.push(tr("DLSS 光线重建"));
  if (target.api === "vulkan" ? target.hasXeMfgVkUpscaler : target.hasXeMfgDx12Upscaler) detected.push("XeSS / FSR");
  return detected.length
    ? tr("已检出：{0}", [detected.join(" / ")])
    : tr("待游戏内确认超分或 DLSS-G 输入");
}

function buildInputItem(params: {
  activeRoute: string;
  exe?: ExecutableWithEvidence | null;
  target?: ExecutableWithEvidence | null;
  details: Details;
  status?: Status;
  inspectedTarget: boolean;
  statusInspected: boolean;
  routeDeployed: boolean;
  isSetupDraft: boolean;
  currentGraphics?: GraphicsRouteStatus;
  summaryContext?: SetupSummaryContext;
  tr: TranslateFn;
}): SummaryItem {
  const {
    activeRoute,
    exe,
    target,
    details,
    status,
    inspectedTarget,
    statusInspected,
    routeDeployed,
    isSetupDraft,
    currentGraphics,
    summaryContext,
    tr,
  } = params;
  const label = tr("画面输入");
  if (!exe || !activeRoute) {
    return { label, value: tr("未识别"), state: "unknown", stateLabel: "" };
  }
  const baseState: SummaryItemState = isSetupDraft ? "draft" : routeDeployed ? "deployed" : "uninstalled";

  if (activeRoute === "wuwa-proxy") {
    return {
      label,
      value: tr("游戏原版 DLSS 管线（version.dll）"),
      state: baseState,
      stateLabel: stateText(baseState, tr),
    };
  }
  if (activeRoute === "native") {
    if (target?.hasNativeDlss === false) {
      return { label, value: tr("未检测到原生 DLSS 超分"), state: "na", stateLabel: "" };
    }
    if (target?.hasNativeDlss === true) {
      const ver = inspectedTarget && details.currentDlss?.version ? ` · ${details.currentDlss.version}` : "";
      return {
        label,
        value: `${tr("原生 DLSS 超分")}${ver}`,
        state: baseState,
        stateLabel: stateText(baseState, tr),
      };
    }
    return { label, value: tr("尚未确认原生 DLSS 输入"), state: "unknown", stateLabel: "" };
  }
  if (activeRoute === "feeder") {
    const wrapped = target && ["d3d8", "ddraw"].includes(target.api);
    return {
      label,
      value: tr(wrapped ? "Feeder 采集（dgVoodoo + ReShade）" : "Feeder 采集（ReShade）"),
      state: baseState,
      stateLabel: stateText(baseState, tr),
    };
  }
  if (activeRoute === "renodx") {
    return {
      label,
      value: tr("ReShade 多遍渲染（Present）"),
      state: baseState,
      stateLabel: stateText(baseState, tr),
    };
  }
  if (activeRoute === "optiscaler") {
    const value =
      target?.hasNativeDlss && target?.hasNativeUpscaler
        ? tr("OptiScaler 转换（原生 DLSS / 超分）")
        : target?.hasNativeDlss
          ? tr("OptiScaler 转换（原生 DLSS）")
          : target?.hasNativeUpscaler
            ? tr("OptiScaler 转换（原生 FSR / XeSS）")
            : tr("OptiScaler 超分输入转换");
    return { label, value, state: baseState, stateLabel: stateText(baseState, tr) };
  }
  if (activeRoute === "encore") {
    const deployedSettings = statusInspected && status?.encore?.installed && !status.encore.error
      ? status.encore.settings : undefined;
    const effective = summaryContext?.encore ?? deployedSettings;
    if (target?.hasNativeDlss === true) {
      return {
        label,
        value: tr("原生 DLSS 超分"),
        state: baseState,
        stateLabel: stateText(baseState, tr),
      };
    }
    if (!effective) {
      return { label, value: tr("尚未读取 Encore 配置"), state: "unknown", stateLabel: "" };
    }
    const upscalingChanged = Boolean(
      summaryContext?.encore &&
      ((deployedSettings && summaryContext.encore.upscaling !== deployedSettings.upscaling) ||
        (!deployedSettings && summaryContext.encore.upscaling !== "off")),
    );
    const state: SummaryItemState = isSetupDraft || upscalingChanged ? "draft" : deployedSettings ? "deployed" : "uninstalled";
    const value =
      effective.upscaling === "dlss"
        ? tr("Encore 附加 DLSS 超分")
        : effective.upscaling && encoreSpatialLabels[effective.upscaling]
          ? tr("Encore 空间超分（{0}）", [encoreSpatialLabels[effective.upscaling]])
          : tr("游戏原生画面（不附加超分）");
    return { label, value, state, stateLabel: stateText(state, tr) };
  }
  if (activeRoute === "anr" || activeRoute === "sm86" || activeRoute === "sm86-delta") {
    if (target?.hasNativeDlssFg === true) {
      return {
        label,
        value: tr("原生 DLSS 帧生成输入"),
        state: baseState,
        stateLabel: stateText(baseState, tr),
      };
    }
    if (target?.hasNativeDlssFg === false) {
      return { label, value: tr("未检测到原生 DLSS-G 输入"), state: "na", stateLabel: "" };
    }
    return { label, value: tr("尚未确认 DLSS-G 输入"), state: "unknown", stateLabel: "" };
  }
  if (activeRoute === "anr-addon") {
    return {
      label,
      value: tr("复用 OptiScaler 宿主输入"),
      state: baseState,
      stateLabel: stateText(baseState, tr),
    };
  }
  if (activeRoute === "xemfg") {
    const deployedXeMode = currentGraphics?.filesPresent && !currentGraphics.error ? currentGraphics.xeMode : undefined;
    const draftXeMode = summaryContext?.graphics?.xeMode;
    const effectiveXeMode = draftXeMode ?? deployedXeMode;
    const changed = Boolean(draftXeMode && draftXeMode !== (deployedXeMode ?? "auto"));
    const state: SummaryItemState = isSetupDraft || changed ? "draft" : currentGraphics?.filesPresent ? "deployed" : "uninstalled";
    return {
      label,
      value: resolveXeMfgInput(target, effectiveXeMode, tr),
      state,
      stateLabel: stateText(state, tr),
    };
  }
  if (activeRoute === "xemfg-optiscaler") {
    const state: SummaryItemState = isSetupDraft || summaryContext?.graphics?.upgradeHost
      ? "draft" : currentGraphics?.filesPresent ? "deployed" : "uninstalled";
    return {
      label,
      value: tr("OptiScaler 10 宿主（Upscaler）"),
      state,
      stateLabel: stateText(state, tr),
    };
  }
  if (activeRoute === "mfg-scene-feed") {
    const state: SummaryItemState = isSetupDraft || summaryContext?.graphics?.mfgPackageId !== undefined || summaryContext?.graphics?.intelPackageId !== undefined
      ? "draft" : currentGraphics?.filesPresent ? "deployed" : "uninstalled";
    return {
      label,
      value: tr("无 DLSS 场景输入（实验性）"),
      state,
      stateLabel: stateText(state, tr),
    };
  }
  if (activeRoute === "optifg") {
    const names = (target?.optiFgInputs || []).map(id => optiFgInputLabels[id]).filter(Boolean);
    const state: SummaryItemState = isSetupDraft ? "draft" : currentGraphics?.filesPresent ? "deployed" : "uninstalled";
    return {
      label,
      value: names.length
        ? tr("OptiScaler 宿主（{0}）", [names.join(" / ")])
        : tr("OptiScaler 宿主（超分输入待确认）"),
      state,
      stateLabel: stateText(state, tr),
    };
  }
  return { label, value: tr("未知"), state: "unknown", stateLabel: "" };
}

function buildNeuralItem(params: {
  activeRoute: string;
  exe?: ExecutableWithEvidence | null;
  target?: ExecutableWithEvidence | null;
  status?: Status;
  protectedGame?: boolean;
  statusInspected: boolean;
  routeDeployed: boolean;
  canShowClassicDiff: boolean;
  isSetupDraft: boolean;
  currentGraphics?: GraphicsRouteStatus;
  summaryContext?: SetupSummaryContext;
  tr: TranslateFn;
}): SummaryItem {
  const {
    activeRoute,
    exe,
    target,
    status,
    protectedGame,
    statusInspected,
    routeDeployed,
    canShowClassicDiff,
    isSetupDraft,
    currentGraphics,
    summaryContext,
    tr,
  } = params;
  const label = tr("神经渲染");
  if (!exe || !activeRoute) {
    return { label, value: tr("未识别"), state: "unknown", stateLabel: "" };
  }
  const noNvidia = status?.hardware?.gpu?.nvidiaPresent === false;

  if (["anr-addon", "sm86", "sm86-delta", "xemfg", "xemfg-optiscaler", "optifg", "mfg-scene-feed"].includes(activeRoute)) {
    return { label, value: tr("此路线不管理"), state: "na", stateLabel: "" };
  }

  if (activeRoute === "anr") {
    const deployedNeural = currentGraphics?.filesPresent && !currentGraphics.error ? currentGraphics.neural : undefined;
    const draftNeural = summaryContext?.graphics?.neural;
    const effectiveNeural = draftNeural ?? deployedNeural;
    const changed = draftNeural !== undefined && draftNeural !== deployedNeural;
    if (changed) {
      return {
        label,
        value: effectiveNeural ? tr("开启（联用 DLSS 神经渲染）") : tr("关闭"),
        state: "draft",
        stateLabel: stateText("draft", tr),
      };
    }
    if (deployedNeural !== undefined) {
      const state: SummaryItemState = isSetupDraft ? "draft" : "deployed";
      return {
        label,
        value: deployedNeural ? tr("开启（联用 DLSS 神经渲染）") : tr("关闭"),
        state,
        stateLabel: stateText(state, tr),
      };
    }
    if (target?.hasNativeDlss === false || noNvidia) {
      return { label, value: tr("关闭（当前条件不支持联用）"), state: "na", stateLabel: "" };
    }
    const state: SummaryItemState = isSetupDraft ? "draft" : routeDeployed ? "deployed" : "uninstalled";
    return { label, value: tr("默认关闭（可选联用）"), state, stateLabel: stateText(state, tr) };
  }

  if (activeRoute === "encore") {
    if (noNvidia) {
      return { label, value: tr("不可用（需 NVIDIA RTX 显卡）"), state: "na", stateLabel: "" };
    }
    const deployedSettings = statusInspected && status?.encore?.installed && !status.encore.error
      ? status.encore.settings : undefined;
    const effective = summaryContext?.encore ?? deployedSettings;
    if (!effective) {
      return { label, value: tr("尚未读取该程序配置"), state: "unknown", stateLabel: "" };
    }
    const deployedRuntimes = deployedSettings ? encoreRuntimes.selected(deployedSettings) : [];
    const effectiveRuntimes = encoreRuntimes.selected(effective);
    const changed = Boolean(
      summaryContext?.encore &&
      ((deployedSettings && (
        summaryContext.encore.neuralMode !== deployedSettings.neuralMode ||
        (effective.neuralMode !== "off" && summaryContext.encore.neuralModelId !== deployedSettings.neuralModelId) ||
        deployedRuntimes.includes("nr") !== effectiveRuntimes.includes("nr")
      )) || (!deployedSettings && summaryContext.encore.neuralMode !== "off")),
    );
    const state: SummaryItemState = isSetupDraft || changed ? "draft" : deployedSettings ? "deployed" : "uninstalled";
    const value = effective.neuralMode === "off"
      ? tr("关闭")
      : effective.neuralModelId
        ? `${tr("启用")} · ${effective.neuralModelId}`
        : tr("启用");
    return { label, value, state, stateLabel: stateText(state, tr) };
  }

  // Classic & standalone (native, feeder, renodx, optiscaler, wuwa-proxy)
  if (noNvidia) {
    return { label, value: tr("不可用（需 NVIDIA RTX 显卡）"), state: "na", stateLabel: "" };
  }
  if (protectedGame && installRoutes.standaloneTargetIssue(target)) {
    return { label, value: tr("当前程序不支持"), state: "na", stateLabel: "" };
  }
  if (!statusInspected || !status?.ok) {
    return { label, value: tr("尚未检测该程序"), state: "unknown", stateLabel: "" };
  }
  const rawDeployedMode = status.neural?.mode;
  const deployedMode = rawDeployedMode || "off";
  const deployedModel =
    (deployedMode === "off" && status.neural?.rememberedModelId) ||
    status.neural?.currentModel?.id ||
    "";
  const draft = summaryContext?.draft;
  const effMode = draft?.neuralMode ?? deployedMode;
  const effModel = draft?.neuralModelId ?? deployedModel;
  const modeChanged = Boolean(draft && draft.neuralMode !== deployedMode);
  const modelChanged = Boolean(
    draft && effMode !== "off" && Boolean(deployedModel) && draft.neuralModelId !== deployedModel,
  );
  const changed = modeChanged || modelChanged;
  const state: SummaryItemState = isSetupDraft || changed
    ? "draft"
    : routeDeployed || status.neural?.installed
      ? "deployed"
      : "uninstalled";
  const value = effMode === "off"
    ? tr("关闭")
    : effModel
      ? `${tr("启用")} · ${effModel}`
      : tr("启用");
  let diff: SummaryItemDiff | undefined;
  if (canShowClassicDiff && changed && rawDeployedMode) {
    const before = deployedMode === "off" ? tr("关闭") : deployedModel || tr("启用");
    const after = effMode === "off" ? tr("关闭") : effModel || tr("启用");
    if (before !== after) diff = { before, after };
  }
  return { label, value, state, stateLabel: stateText(state, tr), ...(diff && { diff }) };
}

function buildMfgItem(params: {
  activeRoute: string;
  exe?: ExecutableWithEvidence | null;
  target?: ExecutableWithEvidence | null;
  status?: Status;
  protectedGame?: boolean;
  statusInspected: boolean;
  routeDeployed: boolean;
  canShowClassicDiff: boolean;
  isSetupDraft: boolean;
  currentGraphics?: GraphicsRouteStatus;
  summaryContext?: SetupSummaryContext;
  tr: TranslateFn;
}): SummaryItem {
  const {
    activeRoute,
    exe,
    target,
    status,
    protectedGame,
    statusInspected,
    routeDeployed,
    canShowClassicDiff,
    isSetupDraft,
    currentGraphics,
    summaryContext,
    tr,
  } = params;
  const label = tr("补帧");
  if (!exe || !activeRoute) {
    return { label, value: tr("未识别"), state: "unknown", stateLabel: "" };
  }
  const noNvidia = status?.hardware?.gpu?.nvidiaPresent === false;

  if (activeRoute === "mfg-scene-feed") {
    const deployed = currentGraphics?.filesPresent && !currentGraphics.error ? currentGraphics : undefined;
    const draftMult = summaryContext?.graphics?.multiplier;
    const state: SummaryItemState = isSetupDraft || draftMult !== undefined || summaryContext?.graphics?.mfgPackageId !== undefined || summaryContext?.graphics?.intelPackageId !== undefined
      ? "draft" : deployed ? "deployed" : "uninstalled";
    const effMult = draftMult ?? deployed?.multiplier;
    return {
      label,
      value: effMult ? tr("场景输入 · 固定 {0}×", [effMult]) : tr("场景输入 · Backspace 调节"),
      state,
      stateLabel: stateText(state, tr),
    };
  }
  if (activeRoute === "optifg") {
    const deployed = currentGraphics?.filesPresent && !currentGraphics.error ? currentGraphics : undefined;
    const state: SummaryItemState = isSetupDraft ? "draft" : deployed ? "deployed" : "uninstalled";
    const value = deployed
      ? deployed.enabled === false
        ? tr("关闭（OptiFG）")
        : deployed.enabled === true
          ? tr("OptiFG · FSR 帧生成（游戏内调节）")
          : tr("OptiFG · FSR 帧生成（待确认开关）")
      : tr("OptiFG · FSR 帧生成（游戏内调节）");
    return { label, value, state, stateLabel: stateText(state, tr) };
  }

  if (activeRoute === "xemfg-optiscaler") {
    const deployed = currentGraphics?.filesPresent && !currentGraphics.error ? currentGraphics : undefined;
    const state: SummaryItemState = isSetupDraft || summaryContext?.graphics?.upgradeHost || summaryContext?.graphics?.mfgPackageId !== undefined
      ? "draft" : deployed ? "deployed" : "uninstalled";
    return {
      label,
      value: tr("XeMFG · OptiScaler 菜单调节"),
      state,
      stateLabel: stateText(state, tr),
    };
  }

  if (activeRoute === "xemfg") {
    const deployed = currentGraphics?.filesPresent && !currentGraphics.error ? currentGraphics : undefined;
    const draftMult = summaryContext?.graphics?.multiplier;
    const draftXeMode = summaryContext?.graphics?.xeMode;
    if (draftMult != null) {
      return {
        label,
        value: tr("XeMFG · 固定 {0}×", [draftMult]),
        state: "draft",
        stateLabel: stateText("draft", tr),
      };
    }
    if (deployed) {
      const changed = Boolean(draftXeMode && draftXeMode !== (deployed.xeMode ?? "auto")) || summaryContext?.graphics?.mfgPackageId !== undefined || summaryContext?.graphics?.intelPackageId !== undefined;
      const state: SummaryItemState = isSetupDraft || changed ? "draft" : "deployed";
      const value =
        deployed.enabled === false
          ? tr("关闭")
          : deployed.dynamic === true
            ? tr("XeMFG · 动态倍率")
            : deployed.multiplier
              ? tr("XeMFG · 固定 {0}×", [deployed.multiplier])
              : tr("XeMFG · 未记录倍率");
      return { label, value, state, stateLabel: stateText(state, tr) };
    }
    const state: SummaryItemState = isSetupDraft || summaryContext?.graphics?.mfgPackageId !== undefined || summaryContext?.graphics?.intelPackageId !== undefined ? "draft" : "uninstalled";
    return { label, value: tr("XeMFG · 默认固定 2×"), state, stateLabel: stateText(state, tr) };
  }

  if (activeRoute === "anr" || activeRoute === "anr-addon") {
    const deployed = currentGraphics?.filesPresent && !currentGraphics.error ? currentGraphics : undefined;
    const draft = summaryContext?.graphics;
    const effMult = draft?.multiplier ?? deployed?.multiplier;
    const changed = Boolean(
      draft &&
      ((draft.multiplier !== undefined && draft.multiplier !== deployed?.multiplier) ||
        (draft.sceneCut !== undefined && draft.sceneCut !== deployed?.sceneCut)),
    );
    const state: SummaryItemState = isSetupDraft || changed ? "draft" : deployed ? "deployed" : "uninstalled";
    const value = effMult ? tr("ANR FG · 最高 {0}×", [effMult]) : tr("ANR FG · 默认 6×");
    return { label, value, state, stateLabel: stateText(state, tr) };
  }

  if (activeRoute === "sm86" || activeRoute === "sm86-delta") {
    const deployed = currentGraphics?.filesPresent && !currentGraphics.error ? currentGraphics : undefined;
    const draft = summaryContext?.graphics;
    const deployedMult = deployed ? (deployed.driverDefault ? 1 : deployed.multiplier) : undefined;
    const effEngine = draft?.engine ?? deployed?.engine ?? "DLSS";
    const effMult = draft?.multiplier ?? deployedMult;
    const changed = Boolean(
      draft &&
      ((draft.multiplier !== undefined && draft.multiplier !== deployedMult) ||
        (draft.engine !== undefined && draft.engine !== deployed?.engine) ||
        draft.nativeRuntimes !== undefined ||
        (["buildId","srMode","dlssQuality","xessQuality","rrMode"] as const).some(key=>draft[key] !== undefined && draft[key] !== deployed?.[key])),
    );
    const state: SummaryItemState = isSetupDraft || changed ? "draft" : deployed ? "deployed" : "uninstalled";
    const value =
      effMult === 1
        ? tr("{0} · 跟随驱动默认", [effEngine])
        : effMult
          ? tr("{0} · 最高 {1}×", [effEngine, effMult])
          : tr("{0} · 默认 4×", [effEngine]);
    return { label, value, state, stateLabel: stateText(state, tr) };
  }

  if (activeRoute === "encore") {
    if (noNvidia) {
      return { label, value: tr("不可用（需 NVIDIA RTX 显卡）"), state: "na", stateLabel: "" };
    }
    const deployedSettings = statusInspected && status?.encore?.installed && !status.encore.error
      ? status.encore.settings : undefined;
    const effective = summaryContext?.encore ?? deployedSettings;
    if (!effective) {
      return { label, value: tr("尚未读取该程序配置"), state: "unknown", stateLabel: "" };
    }
    const changed = Boolean(
      summaryContext?.encore &&
      ((deployedSettings && summaryContext.encore.mfgMode !== deployedSettings.mfgMode) ||
        (!deployedSettings && summaryContext.encore.mfgMode !== "off")),
    );
    const state: SummaryItemState = isSetupDraft || changed ? "draft" : deployedSettings ? "deployed" : "uninstalled";
    const value = effective.mfgMode === "off"
      ? tr("关闭")
      : `Encore · ${formatMfgMode(effective.mfgMode, tr)}`;
    return { label, value, state, stateLabel: stateText(state, tr) };
  }

  // Classic & standalone (native, feeder, renodx, optiscaler, wuwa-proxy)
  if (noNvidia) {
    return { label, value: tr("不可用（需 NVIDIA 显卡）"), state: "na", stateLabel: "" };
  }
  if (protectedGame) {
    if (installRoutes.standaloneTargetIssue(target)) {
      return { label, value: tr("当前程序不支持"), state: "na", stateLabel: "" };
    }
    if (!statusInspected || !status?.ok) {
      return { label, value: tr("尚未检测该程序"), state: "unknown", stateLabel: "" };
    }
    const deployedMode = status.mfg?.currentConfig?.mode || "off";
    const effMode = summaryContext?.draft?.mfgMode ?? deployedMode;
    const changed = Boolean(summaryContext?.draft && summaryContext.draft.mfgMode !== deployedMode);
    const state: SummaryItemState = isSetupDraft || changed ? "draft" : routeDeployed ? "deployed" : "uninstalled";
    return {
      label,
      value: formatMfgMode(effMode, tr),
      state,
      stateLabel: stateText(state, tr),
    };
  }

  const mfgSupported = !target || (installRoutes.supportsMfg(target) && !target.classicMfgIssue);
  if (!mfgSupported) {
    return { label, value: tr("当前程序不支持"), state: "na", stateLabel: "" };
  }
  if (!statusInspected || !status?.ok) {
    return { label, value: tr("尚未检测该程序"), state: "unknown", stateLabel: "" };
  }
  const rawDeployedMode = status.mfg?.currentConfig?.mode;
  const deployedMode = rawDeployedMode || "off";
  const effMode = summaryContext?.draft?.mfgMode ?? deployedMode;
  const changed = Boolean(summaryContext?.draft && summaryContext.draft.mfgMode !== deployedMode);
  const state: SummaryItemState = isSetupDraft || changed
    ? "draft"
    : routeDeployed || status.mfg?.currentConfig?.installed
      ? "deployed"
      : "uninstalled";
  const value = effMode === "off"
    ? tr("关闭")
    : `DLSS-G · ${formatMfgMode(effMode, tr)}`;
  let diff: SummaryItemDiff | undefined;
  if (canShowClassicDiff && changed && rawDeployedMode) {
    const before = formatMfgMode(rawDeployedMode, tr);
    const after = formatMfgMode(effMode, tr);
    if (before !== after) diff = { before, after };
  }
  return { label, value, state, stateLabel: stateText(state, tr), ...(diff && { diff }) };
}

export function buildSetupSummary(params: {
  exe?: ExecutableWithEvidence | null;
  target?: ExecutableWithEvidence | null;
  activeRoute: string;
  installed?: string;
  protectedGame?: boolean;
  details: Details;
  status?: Status;
  inspectedTarget: boolean;
  setupPending: boolean;
  summaryContext?: SetupSummaryContext;
  t?: TranslateFn;
}): SetupSummaryResult {
  const tr = params.t || identityTranslate;
  const {
    exe,
    target,
    activeRoute,
    installed,
    protectedGame,
    details,
    status,
    inspectedTarget,
    setupPending,
    summaryContext,
  } = params;
  const statusExe = activeRoute === "encore"
    ? (status?.encore?.exePath || status?.exePath || details.exePath)
    : (status?.exePath || details.exePath);
  const statusInspected = sameExecutable(exe?.path, statusExe);
  const currentGraphics =
    status?.graphicsRoute?.route === activeRoute && sameExecutable(status.graphicsRoute.exePath, exe?.path)
      ? status.graphicsRoute
      : undefined;
  const routeDeployed = protectedGame
    ? Boolean(
        installed === "wuwa-proxy" ||
        (statusInspected && (status?.installedRoute === "wuwa-proxy" || status?.mfg?.currentConfig?.installed)),
      )
    : activeRoute === "encore"
      ? Boolean(installed === "encore" || (statusInspected && status?.encore?.installed))
      : installRoutes.componentRoutes.includes(activeRoute)
        ? Boolean(currentGraphics?.filesPresent || (installed && installed === activeRoute))
        : Boolean(installed && installed === activeRoute);

  const isSetupDraft = summaryContext?.setupPending ?? setupPending;
  const classicRoute = !protectedGame && ["native", "feeder", "renodx", "optiscaler"].includes(activeRoute);
  const canShowClassicDiff = classicRoute && routeDeployed && statusInspected && inspectedTarget && Boolean(status?.ok);

  const inputItem = buildInputItem({
    activeRoute,
    exe,
    target,
    details,
    status,
    inspectedTarget,
    statusInspected,
    routeDeployed,
    isSetupDraft,
    currentGraphics,
    summaryContext,
    tr,
  });
  const neuralItem = buildNeuralItem({
    activeRoute,
    exe,
    target,
    status,
    protectedGame,
    statusInspected,
    routeDeployed,
    canShowClassicDiff,
    isSetupDraft,
    currentGraphics,
    summaryContext,
    tr,
  });
  const mfgItem = buildMfgItem({
    activeRoute,
    exe,
    target,
    status,
    protectedGame,
    statusInspected,
    routeDeployed,
    canShowClassicDiff,
    isSetupDraft,
    currentGraphics,
    summaryContext,
    tr,
  });

  const items: [SummaryItem, SummaryItem, SummaryItem] = [inputItem, neuralItem, mfgItem];
  const savedStack = status?.configuredRuntimeStack || status?.neural?.configuredRuntimeStack || status?.defaultRuntimeStack;
  const stackChanged = Boolean(
    statusInspected &&
    summaryContext?.draft?.runtimeStack &&
    savedStack &&
    summaryContext.draft.runtimeStack !== savedStack,
  );
  const hasDraft = isSetupDraft || stackChanged || Boolean(summaryContext?.hasOtherDrafts) || items.some(item => item.state === "draft");
  const hasDeployed = routeDeployed || items.some(item => item.state === "deployed");
  const allUnknown = items.every(item => item.state === "unknown" || item.state === "na");
  const overallState = hasDraft ? "draft" : hasDeployed ? "deployed" : allUnknown ? "unknown" : "uninstalled";
  const overallLabel =
    overallState === "draft"
      ? tr("含未应用草稿")
      : overallState === "deployed"
        ? tr("与已部署一致")
        : overallState === "uninstalled"
          ? tr("尚未部署")
          : tr("待检测");

  return {
    overallState,
    overallLabel,
    items,
    sharedRuntime: describeRouteSharedRuntimes(activeRoute, protectedGame, tr, statusInspected && status?.ok
      ? summaryContext?.draft || {neuralMode:status.neural?.mode || "off", mfgMode:status.mfg?.currentConfig?.mode || "off"}
      : undefined),
    apiEvidence: buildApiEvidence(exe, target, tr),
  };
}
