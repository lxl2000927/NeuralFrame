import type { Draft, Game, GameExecutable, Library, Model, ResourcePreset, ResourceTier, Runtime, RuntimeStack, Status, Updates } from "./types";
import installRoutes from "../../src/shared/install-routes.js";
import { normalizePresetModel } from "../../src/core/preset-contract.js";

export function launcherLabel(launcher: string) {
  return launcher === "Added by hand" ? "手动添加" : launcher === "NetEase Games" ? "网易游戏" :
    launcher === "Standalone" ? "独立客户端" : launcher;
}

const han=/\p{Script=Han}/u;
export function displayGameName(game:Game,language:string) {
  if (language!=="zh-CN" || han.test(game.name)) return game.name;
  const aliases=game.searchAliases?.length ? game.searchAliases : game.launcher!=="Steam" && game.cached?.searchAliases;
  if (!aliases || !aliases.length) return game.name;
  // Retain the user's own label even when the binary provides search terms.
  if (game.launcher==="Added by hand") {
    const compact=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/[\s:_-]/g,"");
    if (!aliases.some(title=>compact(title)===compact(game.name))) return game.name;
  }
  return aliases.find(title=>han.test(title)) || game.name;
}

export function gamePathKey(path: string, ownerPath = path) {
  const posix = ownerPath.startsWith("/") && !ownerPath.startsWith("//");
  const normalized = posix ? path : path.replace(/\\/g, "/").toLowerCase();
  return normalized.replace(/\/+$/, "") || (normalized.startsWith("/") ? "/" : "");
}

export function sameExecutable(a?: string | null, b?: string | null, ownerPath?: string) {
  return !!a && !!b && gamePathKey(a, ownerPath) === gamePathKey(b, ownerPath);
}

export function gameContainingDirectory(games: Game[], directory: string) {
  if (!directory) return;
  const target = gamePathKey(directory);
  let owner: Game | undefined;
  let longest = 0;
  for (const game of games) {
    if (!game.dir) continue;
    const root = gamePathKey(game.dir);
    if (root.length > longest && (target === root || target.startsWith(root === "/" ? "/" : root + "/"))) {
      owner = game;
      longest = root.length;
    }
  }
  return owner;
}

export function otherRunningExecutable(runtime?: Runtime | null, selected?: string | null) {
  const running = runtime?.process?.exe;
  return selected && running && !sameExecutable(running, selected) ? running : undefined;
}

export function libraryUpgrade(candidate: Updates["candidates"][number], packages: Library["packages"]): [string, string] | undefined {
  // Model releases can be parallel builds for different GPU architectures or
  // release tags of the packaging app; a larger number is not a successor.
  if (candidate.component === "dlss-nr") return;
  const numericTag = /^([a-z][a-z0-9._]*[-_])?v?(\d+(?:\.\d+){1,3})$/i;
  const target = numericTag.exec(candidate.tag);
  if (!target) return;
  const compare = (a: string, b: string) => {
    const left = a.split("."), right = b.split(".");
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const diff = Number(left[i] || 0) - Number(right[i] || 0);
      if (diff) return diff;
    }
    return 0;
  };
  let latest: string | undefined;
  for (const p of packages) {
    if (!p.present || p.component !== candidate.component || p.source !== candidate.repo) continue;
    const local = numericTag.exec(p.version);
    if (local && local[1]?.toLowerCase() === target[1]?.toLowerCase() &&
        (!latest || compare(local[2], latest) > 0)) latest = local[2];
  }
  if (latest && compare(latest, target[2]) < 0) return [latest, target[2]];
}

export function modelArchitectureLimit(model: Model, gpuSm?: string | null, profileSm?: string) {
  if (model.compatStatus === "incompatible") return "本机显卡不支持";
  const sm = gpuSm || profileSm;
  if (!sm || !model.architectures?.length || model.architectures.includes(String(sm))) return "";
  return gpuSm ? "本机显卡不支持" : "当前档位不支持";
}
export const neuralGpuReason = "当前未检测到 NVIDIA 显卡，DLSS 神经渲染需要兼容的 NVIDIA RTX 显卡。";
export const mfgGpuReason = "当前经典补帧路线使用 NVIDIA DLSS-G，需要 NVIDIA 显卡。";
export const frameRouteLabels = {
  xemfg:"XeMFG 独立帧生成", "xemfg-optiscaler":"XeMFG · OptiScaler 插件", optifg:"OptiFG · FSR 帧生成",
  "mfg-scene-feed":"MFG 场景输入（实验性 · 无 DLSS）",
} as const;
export function usesFramePanel(route?:string|null): route is keyof typeof frameRouteLabels {
  return !!route && Object.hasOwn(frameRouteLabels, route);
}
export const gameRouteLabels:Record<string,string> = {
  native:"原生 DLSS（RenoDX）", feeder:"Feeder + ReShade", renodx:"RenoDX DLSS Tool", optiscaler:"OptiScaler DLSS-NR",
  encore:"Encore 新增帧生成（实验性）", anr:"ANR FG B20", "anr-addon":"ANR FG B20 · OptiScaler Add-on",
  sm86:"Dlssg_for_sm86","sm86-delta":"Dlssg_for_sm86 · 三角洲 / 迈尔斯",
  "wuwa-proxy":"鸣潮兼容路线（version.dll）", streamline:"旧版通用预设", ...frameRouteLabels,
};
export type RouteCardMeta = { title: string; tags: string[]; summary: string };
export const nvidiaOnlyRoutes = new Set(["native", "feeder", "renodx", "optiscaler", "encore", "sm86", "sm86-delta"]);
export function isNvidiaOnlyRoute(route?: string | null) {
  return !!route && nvidiaOnlyRoutes.has(route);
}
const routeCardMetaMap: Record<string, RouteCardMeta> = {
  native: {
    title: "原生 DLSS（RenoDX）",
    tags: ["画质 + 补帧", "可选 F8 面板"],
    summary: "通过 RenoDX 接入游戏原生 DLSS 管线，使用本机兼容的神经渲染模型。",
  },
  feeder: {
    title: "Feeder + ReShade",
    tags: ["画质增强", "无原生 DLSS 适用", "可选 F8 面板"],
    summary: "Feeder 向渲染插件提供游戏画面和运动数据，用于无原生 DLSS 游戏的神经渲染（需 NVIDIA RTX 显卡）。",
  },
  renodx: {
    title: "RenoDX DLSS Tool",
    tags: ["画质 + 补帧", "多遍渲染", "Home 菜单"],
    summary: "通过 ReShade 多遍渲染插件处理 DX9/11/12 画面，适合常规单遍路线不适用的游戏。",
  },
  optiscaler: {
    title: "OptiScaler DLSS-NR",
    tags: ["画质 + 补帧", "超分输入转换", "Insert 菜单"],
    summary: "通过 OptiScaler 宿主转换 DLSS / FSR / XeSS 输入，并在游戏内按 Insert 菜单调节。",
  },
  encore: {
    title: "RTX Encore",
    tags: ["新增补帧 · 实验性", "最高 6×", "Insert 菜单"],
    summary: "为没有原生帧生成的 64 位离线游戏强开 DLSS 帧生成与图像处理，不支持反作弊游戏。",
  },
  anr: {
    title: "ANR FG B20",
    tags: ["最高 6× 补帧", "A/I/N 卡可用", "Insert 菜单"],
    summary: "社区多帧生成方案，支持 NVIDIA / AMD / Intel 显卡（有原生 DLSS 时可联用神经渲染）。",
  },
  "anr-addon": {
    title: "ANR FG B20 · OptiScaler Add-on",
    tags: ["最高 6× 补帧", "复用 OptiScaler", "Insert 菜单"],
    summary: "复用已有的 OptiScaler 宿主，在 OptiScaler.ini 中切换帧生成输入和提供程序，并将 DisableHudless 设为 false。",
  },
  sm86: {
    title: "Dlssg_for_sm86",
    tags: ["DLSS / XeSS 补帧", "最高 6×", "RTX 20–50"],
    summary: "面向有原生 DLSS-G 的 64 位 DX12 游戏，提供 DLSS 或 XeSS 多帧生成算法切换。",
  },
  "sm86-delta": {
    title: "Dlssg_for_sm86 · 三角洲",
    tags: ["专用补帧", "最高 6×", "RTX 20–50"],
    summary: "针对《三角洲行动》或《漫威蜘蛛侠：迈尔斯》适配的社区多帧生成专版。",
  },
  xemfg: {
    title: "XeMFG 独立帧生成",
    tags: ["独立补帧 · 最高 6×", "A/I/N 卡可用", "Backspace 菜单"],
    summary: "基于 Intel XeFG 的独立多帧生成（version.dll），支持非 RTX 40/50 显卡与 AMD/Intel 显卡。",
  },
  "xemfg-optiscaler": {
    title: "XeMFG · OptiScaler 插件",
    tags: ["复用 OptiScaler", "A/I/N 卡可用", "Insert 菜单"],
    summary: "复用游戏已有的 OptiScaler 10 宿主运行 Intel XeFG 帧生成，游戏内按 Insert 调节倍率。",
  },
  optifg: {
    title: "OptiFG · FSR 帧生成",
    tags: ["复用 OptiScaler", "A/I/N 卡可用", "Insert 菜单"],
    summary: "复用游戏已有的 OptiScaler 与 AMD FSR 帧生成运行库，适合 DX12 非原生补帧游戏。",
  },
  "mfg-scene-feed": {
    title: "MFG 场景输入（实验性 · 无 DLSS）",
    tags: ["实验性 · 无 DLSS", "需已核验 1.8.0", "Backspace 菜单"],
    summary: "在没有原生 DLSS 的 64 位 DX11、DX12 游戏中尝试帧生成。请手动选择 MFG Unlocker 1.8.0，进游戏后按 Backspace 调整。",
  },
  "wuwa-proxy": {
    title: "鸣潮兼容路线（version.dll）",
    tags: ["启动器保护", "画质 + 补帧", "动态 / 最高 6×"],
    summary: "保留官方启动器校验的原版游戏文件，通过主程序旁的 version.dll 独立加载神经渲染与补帧。",
  },
};
export function getRouteCardMeta(route: string, target?: Partial<GameExecutable> | null): RouteCardMeta {
  const meta = routeCardMetaMap[route] || {title: gameRouteLabels[route] || route, tags: [], summary: ""};
  const hostMfg = target?.classicMfgBackend === "mfg-unlocker-asi";
  const classicMfg = installRoutes.supportsMfg(target) && (route === "optiscaler"
    ? hostMfg && target?.classicMfgIssue === null : target?.hasNativeDlssFg && (hostMfg || !target.classicMfgIssue));
  const tags = meta.tags.filter(tag => tag !== "可选 F8 面板" || installRoutes.overlayRoutes(target).includes(route))
    .map(tag => tag === "画质 + 补帧" && route !== "wuwa-proxy" && !classicMfg ? "画质增强" : tag);
  const title = route === "sm86-delta" && target?.steamMiles ? "Dlssg_for_sm86 · 迈尔斯" : meta.title;
  return {...meta, title, tags};
}
export function groupByLauncher(games: Game[], grouped: boolean) {
  if (!grouped) return [{ name: "", games }];
  const groups = new Map<string, Game[]>();
  for (const game of games) {
    const list = groups.get(game.launcher);
    if (list) list.push(game);
    else groups.set(game.launcher, [game]);
  }
  return Array.from(groups, ([name, games]) => ({ name, games }))
    .sort((a, b) => Number(b.name === "Steam") - Number(a.name === "Steam"));
}

export const profiles = [
  ["rtx40_laptop", "RTX 40 笔记本"],
  ["rtx40_desktop", "RTX 40 桌面显卡"],
  ["rtx50_desktop", "RTX 50 系列"],
];
export const resourcePresets: [ResourcePreset, string][] = [
  ["auto", "自动（按本机显存）"],
  ["saving", "省显存模式（75%）"],
  ["full", "原生满血（100%）"],
];
export function resolveDraftResourceTier(status?: Status | null, preset?: ResourcePreset): ResourceTier {
  if (preset === "saving" || preset === "full") return preset;
  if (status?.autoResourceTier === "saving" || status?.autoResourceTier === "full") return status.autoResourceTier;
  const vram = status?.hardware?.gpu?.vramTotalMB;
  if (typeof vram === "number" && Number.isFinite(vram) && vram > 0) return vram > 10 * 1024 ? "full" : "saving";
  if (status?.resourceTier === "saving" || status?.resourceTier === "full") return status.resourceTier;
  return status?.hardwareProfile === "rtx40_desktop" || status?.hardwareProfile === "rtx50_desktop" ? "full" : "saving";
}
export function normalizePresetDraft(input: Record<string, unknown>, pinned = false): Partial<Draft> {
  const { hardwareProfile, ...rest } = normalizePresetModel(input,pinned);
  const next = { ...rest } as Partial<Draft>;
  if (!next.resourcePreset && typeof hardwareProfile === "string") {
    if (hardwareProfile === "rtx40_laptop") next.resourcePreset = "saving";
    else if (hardwareProfile === "rtx40_desktop" || hardwareProfile === "rtx50_desktop") next.resourcePreset = "full";
  }
  return next;
}
export function readDraft(status: Status): Draft {
  const nr = status.neural,
    fg = status.mfg?.currentConfig;
  const gpuSm = status.hardware?.gpu?.architecture?.sm || (status.hardwareProfile === "rtx50_desktop" ? "120" : null);
  let resourcePreset: ResourcePreset = status.resourcePreset || "auto";
  if (!status.resourcePreset && (status.hardwareProfileSource === "manifest" || status.hardwareProfileSource === "selected")) {
    const legacyTier: ResourceTier = status.hardwareProfile === "rtx40_desktop" || status.hardwareProfile === "rtx50_desktop" ? "full" : "saving";
    if (legacyTier !== resolveDraftResourceTier(status, "auto")) resourcePreset = legacyTier;
  }
  return {
    neuralMode: nr?.mode || "off",
    neuralModelId: (nr?.mode === "off" && nr.rememberedModelId) ||
      (!(status.launcherProtected && nr?.gpuCompatibility?.status === "incompatible") && nr?.currentModel?.id) ||
      (nr?.mode === "legacy" && nr.gpuCompatibility?.status !== "incompatible" && "310.8.0-RTX40") || recommendedNeuralModelId(nr, gpuSm),
    mfgMode: fg?.mode || "off",
    resourcePreset,
    runtimeStack:
      status.configuredRuntimeStack || nr?.configuredRuntimeStack || status.defaultRuntimeStack || defaultStack(gpuSm),
    hdrCompatibility: !status.launcherProtected && fg?.settings?.qualityGuardMode === 2,
  };
}
export function changedFields(base: Draft, draft: Draft) {
  return (Object.keys(draft) as (keyof Draft)[]).filter(
    (k) => base[k] !== draft[k],
  );
}
export function defaultStack(gpuSmOrProfile?: string | null) {
  return gpuSmOrProfile === "120" || gpuSmOrProfile === "rtx50_desktop" ? "oct2026-310.9.16" : "baseline-310.9.1";
}
export function formatRuntimeStack(stack: RuntimeStack, route?: string, modes?: Pick<Draft,"neuralMode"|"mfgMode">) {
  const nr = modes?.neuralMode !== "off";
  const parts = nr ? [`DLSS SR ${stack.dlssVersion}`] : [];
  if (modes?.mfgMode !== "off" && stack.dlssgVersion) parts.push(`FG ${stack.dlssgVersion}`);
  if (nr && route === "feeder" && stack.feederVersion) parts.push(`Feeder ${stack.feederVersion}`);
  return parts.join(" / ");
}
export function recommendedNeuralModelId(neural?: Status["neural"], gpuSm?: string | null, encore = false) {
  const suitable = (model: Model) => !modelArchitectureLimit(model, gpuSm) &&
    (!encore || !model.version || /^310\.(?:8\.0|9\.16)(?:\.0)?$/.test(model.version));
  const local = neural?.latestCompatibleModel;
  if (local && suitable(local)) return local.id;
  const models = neural?.availableModels?.filter(suitable) || [];
  return (models.find(m => m.availableOnDisk) ||
    models.find(m => m.role === "latest_compatible" && m.downloadable) ||
    models.find(m => m.downloadable))?.id || "310.8.SF-v2";
}
export function neuralModeForModel(modelId?: string | null) {
  return ["310.8.0-RTX40","310.8.SF","310.8.Lecram","310.8.0-stock"].includes(modelId || "") ? "legacy" : "latest_compatible";
}
export function neuralChoice(draft: Draft, mode: string) {
  const legacy = "310.8.0-RTX40";
  if (mode === "off") return { neuralMode: "off" };
  if (mode === "on") {
    return {
      neuralMode: neuralModeForModel(draft.neuralModelId),
      neuralModelId: draft.neuralModelId,
    };
  }
  return {
    neuralMode: mode,
    neuralModelId: mode === "legacy" ? legacy
      : mode === "latest_compatible" && draft.neuralModelId === legacy ? "310.8.SF-v2" : draft.neuralModelId,
  };
}
export function applyPatch(base: Draft, draft: Draft, scope: "changed" | "neural" | "mfg" | "both" | "enableBoth" = "changed", standalone = false): Partial<Draft> & {rememberNeuralModelOnly?: boolean} {
  if (
    !["off", "legacy", "latest_compatible"].includes(draft.neuralMode) ||
    !(standalone ? ["off", "x2", "x3", "x4", "x5", "x6", "dynamic", "follow"] : ["off", "x2", "x3", "x4"]).includes(draft.mfgMode) ||
    !["auto", "saving", "full"].includes(draft.resourcePreset) ||
    !["baseline-310.9.1", "oct2026-310.9.16"].includes(draft.runtimeStack)
  )
    throw Error("此组件配置包含尚不支持的值，请重新选择。");
  const fields = changedFields(base, draft).filter(key => !standalone || key !== "hdrCompatibility");
  if (!standalone && fields.includes("runtimeStack") && (
    (scope === "neural" && (draft.mfgMode !== "off" || base.mfgMode !== "off")) ||
    (scope === "mfg" && (draft.neuralMode !== "off" || base.neuralMode !== "off"))
  )) throw Error("共享运行库已更改，请在页面底部一起预览并应用。");
  const {hdrCompatibility, ...common} = draft;
  const input = standalone ? {} : {hdrCompatibility};
  const rememberOnly = base.neuralMode === "off" && draft.neuralMode === "off";
  if (scope === "enableBoth") {
    return {
      ...common, ...input,
      neuralMode: draft.neuralMode === "off" ? neuralModeForModel(draft.neuralModelId) : draft.neuralMode,
      mfgMode: draft.mfgMode === "off" ? (standalone ? "dynamic" : "x2") : draft.mfgMode,
    };
  }
  if (scope !== "changed") {
    return {
      resourcePreset: draft.resourcePreset,
      runtimeStack: draft.runtimeStack,
      ...(scope !== "mfg" ? { neuralMode: draft.neuralMode, neuralModelId: draft.neuralModelId, ...(rememberOnly && {rememberNeuralModelOnly:true}) } : {}),
      ...(scope !== "neural" ? { mfgMode: draft.mfgMode, ...input } : {}),
    };
  }
  if (!fields.length) throw Error("没有待应用的修改。");
  const patch: Partial<Draft> & {rememberNeuralModelOnly?: boolean} = { resourcePreset: draft.resourcePreset };
  if (
    fields.some((k) =>
      [
        "neuralMode",
        "neuralModelId",
        "runtimeStack",
        "resourcePreset",
      ].includes(k),
    ) &&
    (draft.neuralMode !== "off" || fields.includes("neuralMode") || fields.includes("neuralModelId"))
  ) {
    patch.neuralMode = draft.neuralMode;
    patch.neuralModelId = draft.neuralModelId;
    if (rememberOnly) patch.rememberNeuralModelOnly = true;
    patch.runtimeStack = draft.runtimeStack;
  }
  if (
    fields.some((k) =>
      ["mfgMode", "hdrCompatibility", "resourcePreset", "runtimeStack"].includes(k),
    ) &&
    (draft.mfgMode !== "off" || fields.includes("mfgMode"))
  ) {
    patch.mfgMode = draft.mfgMode;
    patch.runtimeStack = draft.runtimeStack;
    if (!standalone) patch.hdrCompatibility = draft.hdrCompatibility;
  }
  if (!patch.neuralMode && !patch.mfgMode)
    throw Error("相关功能尚未开启，请先选择要应用的神经渲染或补帧模式。");
  return patch;
}
export const errorText = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
export function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${Number((bytes / 1024).toFixed(1))} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}
