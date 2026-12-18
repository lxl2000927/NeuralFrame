import { sameExecutable } from "../domain.ts";
import type { Details, Draft, EncoreSettings, GraphicsRouteStatus, ResourcePreset, Status } from "../types";

type FieldChangeDescriptor = {
  before?: string;
  after: string;
};

/**
 * Conservatively omit the redundant "目标架构" row in Card A only when
 * we know for certain the top GameSetup section is displaying the exact same
 * executable with identical bitness and rendering API.
 */
export function shouldShowNeuralTargetArchitecture({
  exePath,
  status,
  details,
}: {
  exePath?: string;
  status?: Pick<Status, "exePath" | "bitness" | "graphicsApi">;
  details?: Pick<Details, "exePath" | "exes">;
}): boolean {
  if (!details?.exePath || !status?.exePath) return true;
  const target = exePath || status.exePath;
  if (!sameExecutable(status.exePath, target) || !sameExecutable(details.exePath, target)) {
    return true;
  }
  const topExe = details.exes?.find((item) => sameExecutable(item.path, target));
  if (!topExe || !topExe.bitness || !topExe.apiLabel || (topExe.apiOverride && topExe.apiOverride !== "auto")) return true;
  if (status.bitness && topExe.bitness !== status.bitness) return true;
  if (status.graphicsApi && topExe.apiLabel !== status.graphicsApi) return true;
  return false;
}

/**
 * Only fold Card A's "安装状态" row when the card header badge already
 * unambiguously states the exact same installation state. Ambiguous badges
 * such as "尚未测试", "实验性支持", or "不兼容" keep the explicit install row.
 */
export function shouldShowNeuralInstallStatus({
  nrInstalled,
  overallBadge,
}: {
  nrInstalled?: boolean | null;
  overallBadge?: string | null;
}): boolean {
  if (typeof nrInstalled !== "boolean" || !overallBadge) return true;
  const badge = overallBadge.trim();
  if (!badge) return true;
  if (nrInstalled && ["已安装","已部署","已验证可用"].includes(badge)) return false;
  if (!nrInstalled && ["未安装","尚未部署"].includes(badge)) return false;
  return true;
}

/**
 * For protected games, omit the duplicate "目标程序" row in Card B only
 * when the top GameSetup already represents the exact same executable.
 */
export function shouldShowMfgTargetProgram({
  protectedGame,
  gameDir,
  exePath,
  status,
  details,
}: {
  protectedGame?: boolean;
  gameDir?: string;
  exePath?: string;
  status?: Pick<Status, "exePath">;
  details?: Pick<Details, "exePath">;
}): boolean {
  if (!gameDir) return true;
  if (!protectedGame) return false;
  if (!details?.exePath || !status?.exePath || !exePath) return true;
  return !(sameExecutable(details.exePath, exePath) && sameExecutable(status.exePath, exePath));
}

export function resourcePresetShortLabel(preset?: ResourcePreset | null): string {
  if (preset === "auto") return "自动";
  if (preset === "saving") return "省显存模式";
  if (preset === "full") return "原生满血";
  return "";
}

export function runtimeStackShortLabel(stackId?: string | null): string {
  if (stackId === "baseline-310.9.1") return "基准组合 (310.9.1)";
  if (stackId === "oct2026-310.9.16") return "更新组合 (310.9.16)";
  return stackId || "";
}

/**
 * Compute safe single-field diff for classic/standalone neural on/off mode.
 * Never fabricates a saved state when status has not inspected the target.
 */
export function describeNeuralModeChange({
  base,
  draft,
  targetInspected,
  savedRawMode,
}: {
  base?: Pick<Draft, "neuralMode"> | null;
  draft: Pick<Draft, "neuralMode">;
  targetInspected: boolean;
  savedRawMode?: string | null;
}): FieldChangeDescriptor | null {
  if (!base) return null;
  const baseOn = base.neuralMode !== "off";
  const draftOn = draft.neuralMode !== "off";
  if (baseOn === draftOn) return null;
  const before = targetInspected && savedRawMode
    ? (savedRawMode === "off" ? "关闭" : "启用")
    : undefined;
  return {
    before,
    after: draftOn ? "启用" : "关闭",
  };
}

/**
 * Compute safe single-field diff for resource preset.
 */
export function describeResourcePresetChange({
  base,
  draft,
  targetInspected,
  savedResourcePreset,
}: {
  base?: Pick<Draft, "resourcePreset"> | null;
  draft: Pick<Draft, "resourcePreset">;
  targetInspected: boolean;
  savedResourcePreset?: ResourcePreset | null;
}): FieldChangeDescriptor | null {
  if (!base || draft.resourcePreset === base.resourcePreset) return null;
  const before = targetInspected && savedResourcePreset
    ? resourcePresetShortLabel(savedResourcePreset)
    : undefined;
  return {
    before,
    after: resourcePresetShortLabel(draft.resourcePreset),
  };
}

/**
 * Compute safe single-field diff for HDR input policy (QualityGuardMode).
 */
export function describeHdrPolicyChange({
  base,
  draft,
  targetInspected,
  mfgInstalled,
}: {
  base?: Pick<Draft, "hdrCompatibility"> | null;
  draft: Pick<Draft, "hdrCompatibility">;
  targetInspected: boolean;
  mfgInstalled?: boolean;
}): FieldChangeDescriptor | null {
  if (!base || draft.hdrCompatibility === base.hdrCompatibility) return null;
  const label = (hdr: boolean) => (hdr ? "HDR UI 保护" : "原生输入");
  return {
    before: targetInspected && mfgInstalled ? label(base.hdrCompatibility) : undefined,
    after: label(draft.hdrCompatibility),
  };
}

/**
 * Compute safe single-field diff for shared runtime stack.
 */
export function describeRuntimeStackChange({
  base,
  draft,
  targetInspected,
  configuredStackId,
}: {
  base?: Pick<Draft, "runtimeStack"> | null;
  draft: Pick<Draft, "runtimeStack">;
  targetInspected: boolean;
  configuredStackId?: string | null;
}): FieldChangeDescriptor | null {
  if (!base || draft.runtimeStack === base.runtimeStack) return null;
  return {
    before: targetInspected && configuredStackId ? runtimeStackShortLabel(configuredStackId) : undefined,
    after: runtimeStackShortLabel(draft.runtimeStack),
  };
}

/**
 * Build a minimal single-field restore patch for classic Draft.
 * Restoring neuralModelId preserves the current on/off state without altering
 * unrelated fields; restoring neuralMode/mfgMode/resourcePreset/hdrCompatibility/
 * runtimeStack touches strictly that one field.
 */
export function buildClassicFieldResetPatch(
  field: "neuralMode" | "neuralModelId" | "mfgMode" | "resourcePreset" | "hdrCompatibility" | "runtimeStack",
  base: Draft,
  draft: Draft,
  options: {
    neuralModeForModel?: (modelId: string) => Draft["neuralMode"];
    disabledModels?: string[];
    neuralUnavailable?: boolean;
    mfgAvailable?: boolean;
  } = {},
): Partial<Draft> | null {
  if (field === "neuralMode") {
    if (options.neuralUnavailable && base.neuralMode !== "off") return null;
    if (base.neuralMode === "off") return { neuralMode: "off" };
    return {
      neuralMode: options.neuralModeForModel ? options.neuralModeForModel(draft.neuralModelId) : base.neuralMode,
    };
  }
  if (field === "neuralModelId") {
    if (options.neuralUnavailable) return null;
    if (options.disabledModels?.includes(base.neuralModelId)) return null;
    return {
      neuralModelId: base.neuralModelId,
      ...(draft.neuralMode !== "off" && options.neuralModeForModel
        ? { neuralMode: options.neuralModeForModel(base.neuralModelId) }
        : {}),
    };
  }
  if (field === "mfgMode") {
    if (options.mfgAvailable === false && base.mfgMode !== "off") return null;
    return { mfgMode: base.mfgMode };
  }
  if (field === "resourcePreset") {
    if (options.neuralUnavailable) return null;
    return { resourcePreset: base.resourcePreset };
  }
  if (field === "hdrCompatibility") {
    return { hdrCompatibility: base.hdrCompatibility };
  }
  if (field === "runtimeStack") {
    return { runtimeStack: base.runtimeStack };
  }
  return null;
}

/**
 * Determine whether a FrameGenerationPanel fixed multiplier draft can be
 * safely restored without fabricating an unknown baseline.
 */
export function canRestoreFrameMultiplier({
  draftMultiplier,
  installed,
  hasResetCallback,
}: {
  draftMultiplier?: number;
  installed?: Pick<GraphicsRouteStatus, "enabled" | "dynamic" | "multiplier">;
  hasResetCallback: boolean;
}): "callback" | "fixed" | null {
  if (draftMultiplier == null) return null;
  if (hasResetCallback) return "callback";
  if (installed?.enabled === true && installed.dynamic === false && installed.multiplier != null) {
    return "fixed";
  }
  return null;
}

/**
 * Compute safe single-field diff for an Encore setting. Only reports a
 * change when the corresponding baseline field is explicitly known; only uses
 * `before` when `saved` (actual deployed on-disk settings) exists.
 */
export function describeEncoreFieldChange<K extends keyof EncoreSettings>({
  field,
  value,
  baseline,
  saved,
  format,
}: {
  field: K;
  value: EncoreSettings;
  baseline: Partial<EncoreSettings>;
  saved?: EncoreSettings;
  format: (v: EncoreSettings[K]) => string;
}): FieldChangeDescriptor | null {
  const baseVal = baseline[field];
  if (baseVal === undefined) return null;
  const curVal = value[field];
  if (curVal === baseVal) return null;
  if (typeof curVal === "number" && Number.isNaN(curVal)) return null;
  const after = format(curVal);
  const baseFormatted = format(baseVal);
  if (after === baseFormatted) return null;
  return {
    before: saved && saved[field] !== undefined ? format(saved[field]) : undefined,
    after,
  };
}
