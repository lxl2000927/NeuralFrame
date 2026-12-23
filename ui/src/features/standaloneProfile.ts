import { resolveDraftResourceTier } from "../domain.ts";
import type { Draft, MfgAdvanced, ProxySettings, Runtime, Status } from "../types";

export const STANDALONE_MODEL_LABELS = ["Model A", "Model B", "Model C"] as const;

const CHOICES: Record<string, readonly string[]> = {
  dlss5Model: STANDALONE_MODEL_LABELS,
  dlss5HookStage: ["自动", "超分前", "超分后", "呈现前"],
  dlss5UpsampleFilter: ["双线性", "双三次", "最近邻", "边缘感知"],
  dlss5UiCorrection: ["自动", "关闭", "开启"],
};

const ADVANCED_TO_SETTING = [
  ["model", "dlss5Model"],
  ["structure", "dlss5StructureIntensity"],
  ["tone", "dlss5ToneIntensity"],
  ["characterMask", "dlss5CharacterMask"],
  ["character", "dlss5CharacterIntensity"],
] as const;

const FLOAT_KEYS = new Set([
  "dlss5StructureIntensity",
  "dlss5ToneIntensity",
  "dlss5CharacterIntensity",
  "dlss5OverallIntensity",
]);

export const STANDALONE_READBACK_ROWS: readonly (readonly [label: string, key: string])[] = [
  ["神经渲染开关", "dlss5"],
  ["工作分辨率", "dlss5ResolutionScale"],
  ["自动分辨率", "dlss5ResolutionScaleAuto"],
  ["神经渲染模型策略", "dlss5Model"],
  ["结构强度", "dlss5StructureIntensity"],
  ["色调强度", "dlss5ToneIntensity"],
  ["人物强度", "dlss5CharacterIntensity"],
  ["人物遮罩", "dlss5CharacterMask"],
  ["执行时机", "dlss5HookStage"],
  ["推理次数", "dlss5PassCount"],
  ["上采样", "dlss5UpsampleFilter"],
  ["UI 校正", "dlss5UiCorrection"],
  ["渲染强度", "dlss5OverallIntensity"],
];

export const STANDALONE_DIFF_ROWS: readonly (readonly [label: string, key: string])[] = [
  ["神经渲染开关", "dlss5"],
  ["神经渲染模型", "neuralModelId"],
  ...STANDALONE_READBACK_ROWS.slice(1),
];

export function formatStandaloneNumber(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

export function formatStandaloneValue(
  key: string,
  value: unknown,
  translate: (text: string) => string = (text) => text,
): string {
  if (value == null || value === "") return "—";
  if (key === "neuralModelId") return String(value);
  if (key === "dlss5Model") {
    const label = STANDALONE_MODEL_LABELS[Number(value)];
    return label || translate("未知");
  }
  if (CHOICES[key]) return translate(CHOICES[key][Number(value)] || "未知");
  if (typeof value === "boolean") return translate(value ? "开启" : "关闭");
  if (key === "dlss5ResolutionScale") return `${value}%`;
  if (key === "dlss5OverallIntensity") return `${Math.round(Number(value) * 100)}%`;
  if (FLOAT_KEYS.has(key) && typeof value === "number") return formatStandaloneNumber(value);
  return String(value);
}

export function standaloneValuesEqual(key: string, a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (FLOAT_KEYS.has(key) || key === "dlss5ResolutionScale" || key === "dlss5PassCount" || key === "dlss5Model") {
    const na = Number(a);
    const nb = Number(b);
    return Number.isFinite(na) && Number.isFinite(nb) && Math.abs(na - nb) < 1e-6;
  }
  return false;
}

export type StandaloneDiffRow = {
  key: string;
  label: string;
  saved: unknown;
  pending: unknown;
  changed: boolean;
};

export type StandaloneNeuralProfile = {
  savedSettings: ProxySettings | null;
  targetSettings: ProxySettings;
  savedAdvanced?: MfgAdvanced;
  savedModelId?: string;
  pendingModelId?: string;
  rows: StandaloneDiffRow[];
  changedRows: StandaloneDiffRow[];
  changedCount: number;
  adapterOutdated: boolean;
};

export function computeStandaloneNeuralProfile({
  status,
  base,
  draft,
  advancedDraft,
  resetPending = false,
  targetInspected = true,
}: {
  status: Status;
  base?: Draft | null;
  draft: Draft;
  advancedDraft?: MfgAdvanced;
  resetPending?: boolean;
  targetInspected?: boolean;
}): StandaloneNeuralProfile | null {
  const profile = status.standaloneProfile;
  if (!profile) return null;

  const effectiveTier = resolveDraftResourceTier(status, draft.resourcePreset);
  const rawSaved = profile.saved;
  const savedAdvanced = status.mfg?.advanced;

  let savedSettings: ProxySettings | null = rawSaved ? { ...rawSaved } : null;
  if (savedSettings && savedAdvanced) {
    for (const [field, setting] of ADVANCED_TO_SETTING) {
      const value = savedAdvanced[field];
      if (value !== undefined) savedSettings[setting] = value;
    }
  }

  const targetSettings: ProxySettings = {
    ...(resetPending ? profile.defaults ?? profile.target : profile.target),
  };
  if (!resetPending && savedSettings) {
    for (const [, setting] of ADVANCED_TO_SETTING) {
      if (savedSettings[setting] !== undefined) targetSettings[setting] = savedSettings[setting];
    }
  }
  if (resetPending || draft.resourcePreset !== (base?.resourcePreset ?? status.resourcePreset)) {
    targetSettings.dlss5ResolutionScale = effectiveTier === "full" ? 100 : 75;
    targetSettings.dlss5ResolutionScaleAuto = false;
  }
  if (advancedDraft) {
    for (const [field, setting] of ADVANCED_TO_SETTING) {
      const value = advancedDraft[field];
      if (value !== undefined) targetSettings[setting] = value;
    }
  }
  targetSettings.dlss5 = draft.neuralMode !== "off";

  const nr = status.neural;
  const savedModelId = targetInspected
    ? (nr?.mode === "off" && nr.rememberedModelId) || nr?.currentModel?.id || undefined
    : undefined;
  const pendingModelId = draft.neuralModelId || undefined;
  const modelChanged = Boolean(
    (base && draft.neuralModelId !== base.neuralModelId) ||
    (targetInspected && draft.neuralMode !== "off" && savedModelId && pendingModelId && savedModelId !== pendingModelId),
  );

  const rows: StandaloneDiffRow[] = STANDALONE_DIFF_ROWS.map(([label, key]) => {
    if (key === "neuralModelId") {
      return {
        key,
        label,
        saved: savedModelId,
        pending: pendingModelId,
        changed: modelChanged,
      };
    }
    const saved = savedSettings?.[key];
    const pending = targetSettings[key];
    const explicitEdit = Boolean(
      advancedDraft &&
      ADVANCED_TO_SETTING.some(([field, setting]) => setting === key && advancedDraft[field] !== undefined),
    );
    const presetEdited =
      (key === "dlss5ResolutionScale" || key === "dlss5ResolutionScaleAuto") &&
      draft.resourcePreset !== (base?.resourcePreset ?? status.resourcePreset);
    const switchEdited = key === "dlss5" && draft.neuralMode !== (base?.neuralMode ?? "off");
    const changed = savedSettings !== null
      ? (saved !== undefined ? !standaloneValuesEqual(key, saved, pending) : explicitEdit && pending !== undefined)
      : (explicitEdit || presetEdited || switchEdited);
    return { key, label, saved, pending, changed };
  });

  const derivedSavedAdvanced: MfgAdvanced | undefined = savedAdvanced
    ? { ...savedAdvanced }
    : savedSettings
      ? {
          ...(typeof savedSettings.dlss5Model === "number" ? { model: savedSettings.dlss5Model } : {}),
          ...(typeof savedSettings.dlss5StructureIntensity === "number" ? { structure: savedSettings.dlss5StructureIntensity } : {}),
          ...(typeof savedSettings.dlss5ToneIntensity === "number" ? { tone: savedSettings.dlss5ToneIntensity } : {}),
          ...(typeof savedSettings.dlss5CharacterMask === "boolean" ? { characterMask: savedSettings.dlss5CharacterMask } : {}),
          ...(typeof savedSettings.dlss5CharacterIntensity === "number" ? { character: savedSettings.dlss5CharacterIntensity } : {}),
        }
      : undefined;

  const changedRows = rows.filter((row) => row.changed);
  return {
    savedSettings,
    targetSettings,
    savedAdvanced: derivedSavedAdvanced,
    savedModelId,
    pendingModelId,
    rows,
    changedRows,
    changedCount: changedRows.length,
    adapterOutdated: Boolean(rawSaved && !profile.adapterVersion),
  };
}

export type StandaloneReadbackRow = {
  key: string;
  label: string;
  saved: unknown;
  pending: unknown;
  readback: unknown;
  pendingChanged: boolean;
  drift: boolean;
};

export function computeStandaloneReadback(
  profile: StandaloneNeuralProfile | null | undefined,
  standalone: Runtime["standalone"] | undefined,
): {
  fresh: boolean;
  pendingApply: boolean;
  rows: StandaloneReadbackRow[];
  driftRows: StandaloneReadbackRow[];
  hasDrift: boolean;
} {
  const fresh = Boolean(standalone);
  const pendingApply = Boolean(standalone?.pending);
  const readbackMap: Record<string, unknown> = fresh
    ? { ...standalone!.settings, dlss5: standalone!.enabled }
    : {};
  const rows: StandaloneReadbackRow[] = STANDALONE_READBACK_ROWS.map(([label, key]) => {
    const saved = profile?.savedSettings?.[key];
    const pending = profile?.targetSettings[key];
    const readback = fresh ? readbackMap[key] : undefined;
    const pendingChanged = Boolean(
      profile?.savedSettings && saved !== undefined && pending !== undefined && !standaloneValuesEqual(key, saved, pending),
    );
    const drift = Boolean(
      fresh && !pendingApply && pending !== undefined && readback !== undefined && !standaloneValuesEqual(key, pending, readback),
    );
    return { key, label, saved, pending, readback, pendingChanged, drift };
  });
  const driftRows = rows.filter((row) => row.drift);
  return { fresh, pendingApply, rows, driftRows, hasDrift: driftRows.length > 0 };
}

export type StandaloneMfgLimit = {
  text: string;
  params?: string[];
  tone: "warn" | "muted" | "ok";
  live: boolean;
};

export function describeStandaloneMfgLimit({
  status,
  draftMode,
  mfgSupported,
  mfgIssue,
  noNvidia,
  liveMfg,
  liveTimed,
}: {
  status: Status;
  draftMode: string;
  mfgSupported: boolean;
  mfgIssue?: string | null;
  noNvidia: boolean;
  liveMfg?: Runtime["mfg"];
  liveTimed: boolean;
}): StandaloneMfgLimit {
  if (liveTimed && liveMfg?.state === "limited") {
    return {
      text: liveMfg.detail || liveMfg.label || "当前 DLSS-G 运行库上限为 2×",
      tone: "warn",
      live: true,
    };
  }
  if (liveTimed && liveMfg?.requestedMode === "dynamic" && liveMfg.dynamicSupported === false) {
    return {
      text: "当前运行库不支持动态补帧，动态模式未生效",
      tone: "warn",
      live: true,
    };
  }
  const externalXeMfg = noNvidia && status.mfg?.currentConfig?.settings?.xemfgStandalone === 1;
  if (externalXeMfg) {
    return { text: "外部 XeMFG 已配置 · NVIDIA DLSS-G 不可用", tone: "warn", live: false };
  }
  if (noNvidia) {
    return { text: "需要 NVIDIA 显卡才能启用 DLSS-G 多帧生成", tone: "warn", live: false };
  }
  if (!mfgSupported && mfgIssue) {
    return { text: mfgIssue, tone: "warn", live: false };
  }
  const sm = status.hardware?.gpu?.architecture?.sm;
  const fgVersion = status.nativeRuntimeStack?.indexAvailable ? status.nativeRuntimeStack.fg?.version : null;
  const adaLowDlssg = sm === "89" && typeof fgVersion === "string" && /^310\.[1-6]\./.test(fgVersion);
  const savedMode = status.mfg?.currentConfig?.mode;
  const highFixed = /^x[3-6]$/.test(draftMode) || /^x[3-6]$/.test(savedMode || "");
  if (adaLowDlssg) {
    return {
      text: "RTX 40 搭配磁盘 DLSS-G {0} 时固定倍率上限 2×（实际以运行加载版本为准）",
      params: [fgVersion],
      tone: highFixed ? "warn" : "muted",
      live: false,
    };
  }
  if (status.nativeRuntimeStack?.indexMissing) {
    return { text: "未检测到官方资源清单。动态补帧和 5×、6× 倍率支持取决于游戏实际加载的 DLSS-G 运行库。", tone: "muted", live: false };
  }
  if (status.mfg?.gpuSupport?.nativeX3X4) {
    return { text: "RTX 50 原生支持至 4×；动态与 5× / 6× 取决于实际加载的运行库", tone: "muted", live: false };
  }
  return { text: "动态与 5× / 6× 上限以当前显卡与实际加载的 DLSS-G 运行库为准", tone: "muted", live: false };
}
