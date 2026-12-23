import sm86Modes from "../../../src/shared/sm86-modes.js";
import * as renderingApiModule from "../../../src/shared/rendering-api.js";
const renderingApi = "default" in renderingApiModule
  ? (renderingApiModule as unknown as { default: typeof renderingApiModule }).default
  : renderingApiModule;
import { selected as encoreRuntimeFiles } from "../../../src/shared/encore-runtimes.js";
import type { ComponentRoute } from "../../../src/shared/install-routes.js";
import {
  applyPatch,
  changedFields,
  gamePathKey,
  mfgGpuReason,
  modelArchitectureLimit,
  neuralGpuReason,
  neuralModeForModel,
  normalizePresetDraft,
  readDraft,
  recommendedNeuralModelId,
  sameExecutable,
} from "../domain.ts";
import type {
  Details,
  Draft,
  EncoreSettings,
  EngineInfo,
  GameExecutable,
  GraphicsRouteSettings,
  GraphicsRouteStatus,
  Library,
  MfgAdvanced,
  Model,
  Status,
} from "../types.ts";
import type { SetupSelection, resolveSetup } from "./GameSetup.tsx";

type ResolvedSetup = ReturnType<typeof resolveSetup>;

export type GraphicsRouteValues = Partial<Omit<GraphicsRouteStatus, "multiplier" | "engine">> &
  Partial<Omit<GraphicsRouteSettings, "multiplier" | "engine">> & {
    multiplier?: number | null;
    engine?: GraphicsRouteStatus["engine"];
  };

export type ModelReplacement = { packageId?: string; modelId: string };

export type EditorDraft = {
  setup: SetupSelection | null;
  components: Record<string, string>;
  componentPreset?: string;
  encore?: Record<string, EncoreSettings | undefined>;
  otherSetups?: Record<string, SetupSelection>;
  modelReplacements?: Record<string, ModelReplacement | undefined>;
  graphics?: Record<string, GraphicsRouteSettings | undefined>;
  encoreEngines?: Record<string, string | undefined>;
  mfgPackageId?: string;
  mfgAdvanced?: MfgAdvanced;
  resetNeuralTuning?: boolean;
};

export type AppliedSetup = { dir: string; exe: string; route: string; at: number };
export type ApplyScope = NonNullable<Parameters<typeof applyPatch>[2]>;

export const emptyEditorDraft: EditorDraft = { setup: null, components: {} };

export const defaultEncoreSettings: EncoreSettings = {
  mfgMode: "off",
  neuralMode: "off",
  neuralModelId: "310.8.SF-v2",
  upscaling: "off",
  motion: "game",
  nrResolution: "custom",
  nrScale: 75,
  nrPasses: 1,
};

export function draftScopeKey(exeKey: string, route?: string | null): string {
  return JSON.stringify([exeKey, route]);
}

export function editorDraftHasEdits(draft?: EditorDraft): boolean {
  if (!draft) return false;
  return Boolean(
    Object.keys(draft.components).length > 0 ||
    Object.values(draft.modelReplacements || {}).some(Boolean) ||
    Object.values(draft.encore || {}).some(Boolean) ||
    Object.values(draft.graphics || {}).some(Boolean) ||
    Object.values(draft.encoreEngines || {}).some(value => value !== undefined) ||
    draft.mfgPackageId !== undefined ||
    (draft.mfgAdvanced && Object.keys(draft.mfgAdvanced).length > 0) ||
    draft.resetNeuralTuning,
  );
}

export function mergeEditorDraft(
  current: EditorDraft | undefined,
  patch: Partial<EditorDraft>,
): EditorDraft {
  return {
    ...(current || emptyEditorDraft),
    ...(patch.components !== undefined && { componentPreset: undefined }),
    ...patch,
  };
}

export function clearedEditorDraftAfterRestore(): Partial<EditorDraft> {
  return {
    ...emptyEditorDraft,
    otherSetups: undefined,
    graphics: undefined,
    encore: undefined,
    encoreEngines: undefined,
    modelReplacements: undefined,
    mfgPackageId: undefined,
    mfgAdvanced: undefined,
    resetNeuralTuning: undefined,
  };
}

export function resolvePackageModel(
  library: Library | undefined,
  status: Status | undefined,
  id?: string,
) {
  const pkg = id ? library?.packages.find(item => item.id === id && item.component === "dlss-nr") : undefined;
  const sha256 = pkg?.files?.find(file => file.rel === "nvngx_dlssnr.dll")?.sha256;
  const model = sha256 && (status?.neural?.availableModels?.find(item => item.sha256 === sha256) ||
    (status?.neural?.currentModel?.sha256 === sha256 ? status.neural.currentModel : undefined));
  return { pkg, model: model || undefined };
}

export function resolveSelectedEngine(
  library: Library | undefined,
  component: string,
  selection: string | undefined,
  current?: EngineInfo,
): EngineInfo | undefined {
  if (selection === undefined && current?.version) return current;
  if (selection && library) {
    return library.packages.find(p => p.present && p.id === selection && p.component === component)?.engine ||
      { verified: false, compatible: false, reason: "所选组件已不可用，请重新选择" };
  }
  if (selection) return undefined;
  return library?.runtimePacks.find(p => p.component === component && p.engine?.recommended)?.engine;
}

export function resolvePinnedReplacement(
  modelChoice: ModelReplacement | undefined,
  savedModel: string | undefined,
  pinnedModel: Model | undefined,
): { packageId: string; modelId: string } | undefined {
  if (
    modelChoice?.modelId &&
    savedModel &&
    (modelChoice.packageId === savedModel || modelChoice.packageId === undefined) &&
    modelChoice.modelId !== pinnedModel?.id
  ) {
    return { packageId: savedModel, modelId: modelChoice.modelId };
  }
  return undefined;
}

export function resolveScopedDrafts(params: {
  status?: Status;
  details?: Details;
  selectedExePath: string;
  gameDir: string;
  gameDraft?: Partial<Draft>;
  modelChoice?: ModelReplacement;
  savedModel?: string;
  pinnedModel?: Model;
  hostStack: boolean;
  selectedProtected?: boolean;
  gpuSm?: string | null;
}) {
  const {
    status,
    details,
    selectedExePath,
    gameDir,
    gameDraft,
    modelChoice,
    savedModel,
    pinnedModel,
    hostStack,
    selectedProtected,
    gpuSm,
  } = params;
  const replacement = resolvePinnedReplacement(modelChoice, savedModel, pinnedModel);
  const inspectedExe = status?.exePath || details?.exePath;
  const targetInspected = !selectedExePath || !inspectedExe || sameExecutable(selectedExePath, inspectedExe, gameDir);
  const base = status?.ok ? readDraft(status) : null;
  if (base && (pinnedModel || !targetInspected)) {
    base.neuralModelId = pinnedModel?.id || recommendedNeuralModelId(status?.neural, gpuSm);
    if (base.neuralMode !== "off") base.neuralMode = neuralModeForModel(base.neuralModelId);
  }
  const previousDraft = base && { ...base, ...gameDraft };
  const scopedModelId = ((replacement || !savedModel) && modelChoice?.modelId) || base?.neuralModelId;
  const savedDraft = previousDraft && scopedModelId && previousDraft.neuralModelId !== scopedModelId
    ? {
        ...previousDraft,
        neuralModelId: scopedModelId,
        neuralMode: previousDraft.neuralMode === "off" ? "off" : neuralModeForModel(scopedModelId),
      }
    : previousDraft;
  const draft = hostStack && base && savedDraft
    ? { ...savedDraft, runtimeStack: base.runtimeStack, hdrCompatibility: base.hdrCompatibility }
    : selectedProtected && base && savedDraft
      ? { ...savedDraft, runtimeStack: base.runtimeStack, hdrCompatibility: false }
      : savedDraft;
  const savedChanges = base && savedDraft ? changedFields(base, savedDraft) : [];
  const changes = base && draft ? changedFields(base, draft) : savedChanges;
  return { targetInspected, replacement, base, previousDraft, savedDraft, draft, savedChanges, changes };
}

export function nextModelReplacements(params: {
  current?: Record<string, ModelReplacement | undefined>;
  modelScope: string;
  modelId: string;
  baselineModelId?: string;
  savedSelection: Record<string, string> | null;
  savedModel?: string;
}): Record<string, ModelReplacement | undefined> {
  const { current, modelScope, modelId, baselineModelId, savedSelection, savedModel } = params;
  return {
    ...current,
    [modelScope]: modelId !== baselineModelId
      ? { packageId: savedSelection === null ? undefined : (savedModel || ""), modelId }
      : undefined,
  };
}

export function buildDraftPatch(params: {
  base: Draft;
  savedDraft: Draft;
  patch: Partial<Draft>;
  fromBase?: boolean;
  hostStack: boolean;
  selectedProtected?: boolean;
  savedSelection: Record<string, string> | null;
  savedModel?: string;
  modelScope: string;
  modelChoice?: ModelReplacement;
  editorDraft: EditorDraft;
}) {
  const {
    base,
    savedDraft,
    patch,
    fromBase = false,
    hostStack,
    selectedProtected,
    savedSelection,
    savedModel,
    modelScope,
    modelChoice,
    editorDraft,
  } = params;
  const origin = fromBase ? base : savedDraft;
  const editPatch: Partial<EditorDraft> = {};
  let modelChangedTo: string | undefined;
  if (patch.neuralModelId && patch.neuralModelId !== origin.neuralModelId) {
    modelChangedTo = patch.neuralModelId;
    editPatch.modelReplacements = nextModelReplacements({
      current: editorDraft.modelReplacements,
      modelScope,
      modelId: patch.neuralModelId,
      baselineModelId: base.neuralModelId,
      savedSelection,
      savedModel,
    });
  } else if (fromBase && patch.neuralModelId === base.neuralModelId && modelChoice) {
    editPatch.modelReplacements = { ...editorDraft.modelReplacements, [modelScope]: undefined };
  }
  if (patch.neuralMode === "off" && editorDraft.resetNeuralTuning) {
    editPatch.resetNeuralTuning = undefined;
  }
  const next = { ...origin, ...patch };
  if (hostStack) {
    next.runtimeStack = origin.runtimeStack;
    next.hdrCompatibility = origin.hdrCompatibility;
  }
  if (selectedProtected) {
    next.hdrCompatibility = false;
    next.runtimeStack = base.runtimeStack;
  }
  const nextGameDraft = Object.fromEntries(changedFields(base, next).map(key => [key, next[key]])) as Partial<Draft>;
  return {
    nextGameDraft,
    editPatch: Object.keys(editPatch).length ? editPatch : undefined,
    modelChangedTo,
  };
}

export function switchExecutableDraft(params: {
  gameDir: string;
  selectedSetupExePath?: string;
  selectedSetupRoute?: string;
  setupSelection: SetupSelection | null;
  selectedExePath: string;
  selectedExeKey: string;
  editorDraft: EditorDraft;
  graphicsDraft?: GraphicsRouteSettings;
  replacement?: { packageId: string; modelId: string };
  encoreSelected: boolean;
  nextExePath: string;
  selectableRoutesForExe: (exePath: string) => string[];
}): Partial<EditorDraft> | null {
  const {
    gameDir,
    selectedSetupExePath,
    selectedSetupRoute,
    setupSelection,
    selectedExePath,
    selectedExeKey,
    editorDraft,
    graphicsDraft,
    replacement,
    encoreSelected,
    nextExePath,
    selectableRoutesForExe,
  } = params;
  if (sameExecutable(selectedSetupExePath, nextExePath)) return null;
  const otherSetups = { ...editorDraft.otherSetups };
  const routeHasDraft = Boolean(
    graphicsDraft ||
    replacement ||
    (encoreSelected && (editorDraft.encore?.[selectedExeKey] || editorDraft.encoreEngines?.[selectedExeKey] !== undefined)),
  );
  if (
    selectedExePath &&
    (setupSelection?.explicitRoute || setupSelection?.previousApi || setupSelection?.optiSettings || routeHasDraft)
  ) {
    otherSetups[selectedExeKey] = {
      ...setupSelection,
      exePath: selectedExePath,
      route: setupSelection?.route || selectedSetupRoute || "",
    };
  }
  const key = gamePathKey(nextExePath, gameDir);
  const saved = otherSetups[key];
  delete otherSetups[key];
  let route = saved?.route ?? setupSelection?.route ?? "";
  if (!saved && route && route !== "encore" && !selectableRoutesForExe(nextExePath).includes(route)) {
    route = "";
  }
  return { otherSetups, setup: { ...saved, exePath: nextExePath, route } };
}

export function setupAfterUndo(params: {
  defaultExePath?: string;
  gameDir: string;
  editorDraft: EditorDraft;
}): Partial<EditorDraft> {
  const { defaultExePath, gameDir, editorDraft } = params;
  const key = defaultExePath && gamePathKey(defaultExePath, gameDir);
  const saved = key && editorDraft.otherSetups?.[key];
  if (!key || !saved) return { setup: null };
  const otherSetups = { ...editorDraft.otherSetups };
  delete otherSetups[key];
  return { setup: saved, otherSetups };
}

export function normalizeGraphicsDrafts(params: {
  editorGraphics?: Record<string, GraphicsRouteSettings | undefined>;
  graphicsKey: string;
  graphicsDraft?: GraphicsRouteSettings;
  currentGraphics?: GraphicsRouteStatus;
  graphicsRoute: ComponentRoute | null;
  patch: GraphicsRouteSettings;
  replace?: boolean;
}): Record<string, GraphicsRouteSettings | undefined> {
  const {
    editorGraphics,
    graphicsKey,
    graphicsDraft,
    currentGraphics,
    graphicsRoute,
    patch,
    replace = false,
  } = params;
  const fixedXeMfg = currentGraphics?.enabled === true && currentGraphics.dynamic === false;
  const next = replace ? { ...patch } : { ...graphicsDraft, ...patch };
  // An individual reset removes the override. Leaving an undefined key
  // would mask the saved reading and keep the game marked as dirty.
  for (const key of Object.keys(next) as (keyof GraphicsRouteSettings)[]) {
    if (next[key] === undefined) delete next[key];
  }
  for (const key of ["buildId", "mfgPackageId", "intelPackageId", "srMode", "dlssQuality", "xessQuality", "rrMode"] as const) {
    if (next[key] === currentGraphics?.[key]) delete next[key];
  }
  if (next.intelPackageId === "" && !currentGraphics?.intelPackageId) delete next.intelPackageId;
  if (next.upgradeHost !== undefined && Boolean(next.upgradeHost) === Boolean(currentGraphics?.upgradeHost)) {
    delete next.upgradeHost;
  }
  if (patch.buildId && graphicsRoute && !sm86Modes.supportsQuality(graphicsRoute, patch.buildId)) {
    delete next.dlssQuality;
    delete next.xessQuality;
    delete next.rrMode;
  }
  if (currentGraphics?.filesPresent && !currentGraphics.error) {
    if (graphicsRoute === "xemfg") {
      // Setting a multiplier also enables fixed mode, even when the stored number matches.
      if (fixedXeMfg && next.multiplier === currentGraphics.multiplier) delete next.multiplier;
      if (next.xeMode === (currentGraphics.xeMode ?? "auto")) delete next.xeMode;
    } else if (graphicsRoute === "mfg-scene-feed") {
      if (next.multiplier === currentGraphics.multiplier) delete next.multiplier;
    } else if (graphicsRoute === "anr" || graphicsRoute === "anr-addon") {
      for (const key of ["multiplier", "sceneCut", "neural"] as const) {
        if (next[key] === currentGraphics[key]) delete next[key];
      }
    } else if (graphicsRoute?.startsWith("sm86")) {
      if (next.engine === currentGraphics.engine) delete next.engine;
      if (next.multiplier === currentGraphics.multiplier) delete next.multiplier;
      const savedKinds = currentGraphics.nativeRuntimes || [];
      const draftKinds = next.nativeRuntimes;
      if (draftKinds && draftKinds.length === savedKinds.length && savedKinds.every(kind => draftKinds.includes(kind))) {
        delete next.nativeRuntimes;
      }
    }
  }
  return { ...editorGraphics, [graphicsKey]: Object.keys(next).length ? next : undefined };
}

export function buildGraphicsApplyPayload(params: {
  graphicsRoute: ComponentRoute;
  graphicsDraft?: GraphicsRouteSettings;
  currentGraphics?: GraphicsRouteStatus;
  defaultSm86?: string;
  graphicsValues: GraphicsRouteValues;
  exe: Pick<GameExecutable, "path" | "apiOverride" | "xeMfgHostCurrent">;
  gameSwitch: boolean;
}) {
  const { graphicsRoute, graphicsDraft, currentGraphics, defaultSm86, graphicsValues, exe, gameSwitch } = params;
  let graphics: GraphicsRouteSettings | undefined = graphicsDraft;
  if (defaultSm86 && !currentGraphics) graphics = { ...graphicsDraft, buildId: graphicsValues.buildId };
  if (graphicsRoute === "optifg") graphics = undefined;
  if (graphicsRoute === "xemfg-optiscaler") {
    graphics = {
      ...(graphicsDraft?.upgradeHost && !exe.xeMfgHostCurrent && { upgradeHost: true }),
      ...(graphicsDraft?.mfgPackageId !== undefined && { mfgPackageId: graphicsDraft.mfgPackageId }),
    };
  }
  if (graphicsRoute === "mfg-scene-feed") {
    graphics = {
      ...(graphicsDraft?.mfgPackageId !== undefined && { mfgPackageId: graphicsDraft.mfgPackageId }),
      ...(graphicsDraft?.intelPackageId !== undefined && { intelPackageId: graphicsDraft.intelPackageId }),
      ...(graphicsDraft?.multiplier !== undefined && { multiplier: graphicsDraft.multiplier }),
    };
    if (!Object.keys(graphics).length) graphics = undefined;
  }
  if (graphicsRoute === "xemfg") {
    graphics = {
      ...(graphicsDraft?.multiplier != null || !currentGraphics ? { multiplier: graphicsDraft?.multiplier ?? 2 } : {}),
      ...(graphicsDraft?.intelPackageId !== undefined && { intelPackageId: graphicsDraft.intelPackageId }),
      ...(gameSwitch && graphicsDraft?.xeMode && { xeMode: graphicsDraft.xeMode }),
      ...(graphicsDraft?.mfgPackageId !== undefined && { mfgPackageId: graphicsDraft.mfgPackageId }),
    };
    if (!Object.keys(graphics).length) graphics = undefined;
  }
  return {
    route: graphicsRoute,
    exePath: exe.path,
    apiOverride: exe.apiOverride || "auto",
    graphics,
  };
}

export function normalizeEncoreSettings(value: EncoreSettings) {
  return {
    ...value,
    dlssRenderScale: value.dlssRenderScale || "game",
    dlssCustomScale: value.dlssRenderScale === "custom" ? value.dlssCustomScale : undefined,
    spatialSharpness: Number.isNaN(value.spatialSharpness) ? undefined : value.spatialSharpness,
    nrPass1Placement: value.nrPass1Placement || "inherit",
    nrPass2Placement: value.nrPass2Placement || "inherit",
    nrPass3Placement: value.nrPass3Placement || "inherit",
    nrPass4Placement: value.nrPass4Placement || "inherit",
    runtimeFiles: encoreRuntimeFiles(value),
  };
}

export function encoreSettingsEqual(a: EncoreSettings, b?: EncoreSettings): boolean {
  return !!b && JSON.stringify(normalizeEncoreSettings(a)) === JSON.stringify(normalizeEncoreSettings(b));
}

export function resolveEncoreBase(params: {
  currentEncore?: Status["encore"];
  status?: Status;
  pinnedModel?: Model;
  gpuSm?: string | null;
}): EncoreSettings {
  const { currentEncore, status, pinnedModel, gpuSm } = params;
  const encoreBase: EncoreSettings = { ...(currentEncore?.installed ? currentEncore.settings : defaultEncoreSettings) };
  if (pinnedModel) encoreBase.neuralModelId = pinnedModel.id;
  else if (!currentEncore?.installed) encoreBase.neuralModelId = recommendedNeuralModelId(status?.neural, gpuSm, true);
  return encoreBase;
}

export function resolveEncoreDraft(params: {
  savedEncore?: EncoreSettings;
  encoreBase: EncoreSettings;
  modelChoice?: ModelReplacement;
  replacement?: { packageId: string; modelId: string };
  savedModel?: string;
}): EncoreSettings {
  const { savedEncore, encoreBase, modelChoice, replacement, savedModel } = params;
  if (savedEncore && modelChoice && !replacement && savedModel) {
    return {
      ...savedEncore,
      neuralModelId: encoreBase.neuralModelId,
      neuralMode: savedEncore.neuralMode === "off" ? "off" : neuralModeForModel(encoreBase.neuralModelId),
    };
  }
  return savedEncore || encoreBase;
}

export function nextEncoreDraftsMap(
  editorEncore: Record<string, EncoreSettings | undefined> | undefined,
  encoreKey: string,
  encoreBase: EncoreSettings,
  encore?: EncoreSettings,
): Record<string, EncoreSettings | undefined> {
  return {
    ...editorEncore,
    [encoreKey]: encoreSettingsEqual(encoreBase, encore) ? undefined : encore,
  };
}

export function normalizeMfgAdvanced(params: {
  currentDraft?: MfgAdvanced;
  patch: MfgAdvanced;
  engine?: EngineInfo;
  savedAdvanced?: MfgAdvanced;
  reset?: boolean;
  replace?: boolean;
}): MfgAdvanced {
  const { currentDraft, patch, engine, savedAdvanced, reset = false, replace = false } = params;
  const next = replace ? { ...patch } : { ...currentDraft, ...patch };
  if (!reset && savedAdvanced) {
    for (const key of Object.keys(next) as (keyof MfgAdvanced)[]) {
      if (next[key] === savedAdvanced[key]) delete next[key];
    }
  }
  if (engine?.capabilities?.diagnosticLogging === false) delete next.diagnosticLogging;
  return next;
}

export function buildModelRequest(params: {
  modelId?: string;
  replacement?: { packageId: string; modelId: string };
  savedSelection: Record<string, string> | null;
  savedModel?: string;
  pinnedModel?: Model;
}) {
  const { modelId, replacement, savedSelection, savedModel, pinnedModel } = params;
  if (modelId && replacement?.modelId === modelId) {
    if (savedSelection && (!savedModel || pinnedModel?.id === modelId)) return { neuralModelId: modelId };
    return { neuralModelId: modelId, replaceComponentModel: true as const, expectedComponentModel: replacement.packageId };
  }
  return { neuralModelId: savedModel && pinnedModel ? pinnedModel.id : modelId };
}

export function buildEncoreApplyPayload(params: {
  encoreDraft: EncoreSettings;
  exe: Pick<GameExecutable, "path" | "apiOverride">;
  encorePackageId?: string;
  replacement?: { packageId: string; modelId: string };
  savedSelection: Record<string, string> | null;
  savedModel?: string;
  pinnedModel?: Model;
}) {
  const { encoreDraft, exe, encorePackageId, replacement, savedSelection, savedModel, pinnedModel } = params;
  const { neuralMode, neuralModelId, mfgMode, ...encore } = encoreDraft;
  const modelReq = encoreRuntimeFiles(encoreDraft).includes("nr")
    ? buildModelRequest({ modelId: neuralModelId, replacement, savedSelection, savedModel, pinnedModel })
    : { neuralModelId };
  return {
    payload: {
      route: "encore" as const,
      exePath: exe.path,
      apiOverride: exe.apiOverride || "auto",
      neuralMode,
      ...modelReq,
      mfgMode,
      encore,
      encorePackageId,
    },
    replacedComponentModel: "replaceComponentModel" in modelReq && Boolean(modelReq.replaceComponentModel),
  };
}

export function postEncoreApplyPatch(
  editorDraft: EditorDraft,
  encoreKey: string,
  modelScope: string,
  replacedComponentModel: boolean,
): Partial<EditorDraft> {
  const nextComponents = replacedComponentModel && editorDraft.components["dlss-nr"] !== undefined
    ? Object.fromEntries(Object.entries(editorDraft.components).filter(([k]) => k !== "dlss-nr"))
    : undefined;
  return {
    setup: null,
    ...(nextComponents !== undefined && { components: nextComponents }),
    modelReplacements: { ...editorDraft.modelReplacements, [modelScope]: undefined },
    encore: { ...editorDraft.encore, [encoreKey]: undefined },
    encoreEngines: { ...editorDraft.encoreEngines, [encoreKey]: undefined },
  };
}

export function buildClassicRequestedModes(params: {
  base: Draft | null;
  draft: Draft | null;
  changes: (keyof Draft)[];
  extraChanges: number;
  scope: ApplyScope;
  status?: Status;
  resetTuning: boolean;
}) {
  const { base, draft, changes, extraChanges, scope, status, resetTuning } = params;
  if (!base || !draft) return {};
  const config = scope === "changed" && !changes.length && extraChanges
    ? { resourcePreset: draft.resourcePreset } as Partial<Draft> & { rememberNeuralModelOnly?: boolean }
    : applyPatch(base, draft, scope, status?.launcherProtected);
  if (scope !== "mfg" && resetTuning) config.neuralMode = draft.neuralMode;
  // Independent edits to a legacy installation keep that module's own stack.
  // Only a joint apply or an edited stack selector reconciles a split receipt.
  if (config.runtimeStack && draft.runtimeStack === base.runtimeStack) {
    const module = config.neuralMode !== undefined && config.mfgMode === undefined ? "neural"
      : config.mfgMode !== undefined && config.neuralMode === undefined ? "mfg" : null;
    if (module) config.runtimeStack = status?.configuredRuntimeStacks?.[module] || config.runtimeStack;
  }
  return config;
}

export function splitMfgAdvanced(advanced?: MfgAdvanced): { neural?: MfgAdvanced; loader?: MfgAdvanced } {
  if (!advanced) return {};
  const { diagnosticLogging, ...rest } = advanced;
  const neural = Object.keys(rest).length ? rest : undefined;
  const loader = diagnosticLogging !== undefined ? { diagnosticLogging } : undefined;
  return { neural, loader };
}

export function buildClassicApplyConfig(params: {
  base: Draft | null;
  draft: Draft | null;
  changes: (keyof Draft)[];
  extraChanges: number;
  scope: ApplyScope;
  status?: Status;
  details?: Details;
  editorDraft: EditorDraft;
  advancedChanges: number;
  resetTuning: boolean;
  hostStack: boolean;
  selectedProtected?: boolean;
  replacement?: { packageId: string; modelId: string };
  savedSelection: Record<string, string> | null;
  savedModel?: string;
  pinnedModel?: Model;
}) {
  const {
    base,
    draft,
    changes,
    extraChanges,
    scope,
    status,
    details,
    editorDraft,
    advancedChanges,
    resetTuning,
    hostStack,
    selectedProtected,
    replacement,
    savedSelection,
    savedModel,
    pinnedModel,
  } = params;
  const requested = buildClassicRequestedModes({ base, draft, changes, extraChanges, scope, status, resetTuning });
  const modelReq = requested.neuralModelId
    ? buildModelRequest({ modelId: requested.neuralModelId, replacement, savedSelection, savedModel, pinnedModel })
    : undefined;
  const { neural: neuralAdvanced, loader: loaderAdvanced } = splitMfgAdvanced(editorDraft.mfgAdvanced);
  const scopedAdvanced = !status?.launcherProtected || !advancedChanges
    ? undefined
    : scope === "mfg"
      ? loaderAdvanced
      : scope === "neural"
        ? neuralAdvanced
        : editorDraft.mfgAdvanced;
  const config = {
    ...requested,
    exePath: status?.exePath || details?.exePath || undefined,
    ...(status?.launcherProtected && scope !== "neural" && editorDraft.mfgPackageId !== undefined
      ? { mfgPackageId: editorDraft.mfgPackageId }
      : {}),
    ...(scopedAdvanced ? { mfgAdvanced: scopedAdvanced } : {}),
    ...(scope !== "mfg" && resetTuning ? { resetNeuralTuning: true } : {}),
    ...modelReq,
  };
  if (hostStack || selectedProtected) {
    delete config.runtimeStack;
    delete config.hdrCompatibility;
  }
  return config;
}

export function validateClassicApplyConfig(params: {
  config: ReturnType<typeof buildClassicApplyConfig>;
  deploymentIssue?: string | null;
  standaloneIssue?: string | null;
  noNvidia: boolean;
  displayedStatus?: Status;
  draft: Draft | null;
  classicIssue?: string | null;
  status?: Status;
  base: Draft | null;
}): string | null {
  const { config, deploymentIssue, standaloneIssue, noNvidia, displayedStatus, draft, classicIssue, status, base } = params;
  if (deploymentIssue) return deploymentIssue;
  if (standaloneIssue && ((config.neuralMode && config.neuralMode !== "off") || (config.mfgMode && config.mfgMode !== "off"))) {
    return standaloneIssue;
  }
  if (config.neuralMode && config.neuralMode !== "off") {
    if (noNvidia) return neuralGpuReason;
    const nr = displayedStatus?.neural;
    const id = config.neuralModelId ?? draft?.neuralModelId;
    const model = nr?.availableModels?.find(item => item.id === id) ?? (nr?.currentModel?.id === id ? nr?.currentModel : undefined);
    if (model && modelArchitectureLimit(model, displayedStatus?.hardware?.gpu?.architecture?.sm) === "本机显卡不支持") {
      return "所选神经渲染模型不支持本机显卡，请选择兼容模型。";
    }
  }
  if (config.mfgMode && config.mfgMode !== "off") return noNvidia ? mfgGpuReason : (classicIssue ?? null);
  const cleaningStandalone = status?.installedRoute === "wuwa-proxy" && (config.neuralMode === "off" || config.mfgMode === "off");
  if (
    status?.launcherProtected &&
    !cleaningStandalone &&
    !status.mfg?.engine &&
    !status.mfg?.currentConfig?.installed &&
    base?.mfgMode === "off" &&
    base.neuralMode === "off" &&
    (!config.neuralMode || config.neuralMode === "off") &&
    (config.mfgPackageId !== undefined || config.mfgAdvanced)
  ) {
    return "请先启用鸣潮独立加载，再应用高级设置或切换加载器版本。";
  }
  return null;
}

export function postClassicApplyState(params: {
  gameDraft?: Partial<Draft>;
  config: ReturnType<typeof buildClassicApplyConfig>;
  scope: ApplyScope;
  hostStack: boolean;
  editorDraft: EditorDraft;
  modelScope: string;
}) {
  const { gameDraft, config, scope, hostStack, editorDraft, modelScope } = params;
  const scoped = scope === "mfg" || scope === "neural";
  const remainingEntries = Object.entries(gameDraft || {}).filter(([key]) =>
    scoped ? !Object.hasOwn(config, key) : hostStack && (key === "runtimeStack" || key === "hdrCompatibility"),
  );
  const remainingGameDraft = Object.fromEntries(remainingEntries) as Partial<Draft>;
  const nextComponents = "replaceComponentModel" in config && config.replaceComponentModel && editorDraft.components["dlss-nr"] !== undefined
    ? Object.fromEntries(Object.entries(editorDraft.components).filter(([k]) => k !== "dlss-nr"))
    : undefined;
  const { neural: remainingNeuralAdvanced, loader: remainingLoaderAdvanced } = splitMfgAdvanced(editorDraft.mfgAdvanced);
  const editorPatch: Partial<EditorDraft> = {
    ...(scope !== "neural" ? { mfgPackageId: undefined } : {}),
    ...(nextComponents !== undefined ? { components: nextComponents } : {}),
    ...(scope === "mfg"
      ? { mfgAdvanced: remainingNeuralAdvanced }
      : scope === "neural"
        ? {
            mfgAdvanced: remainingLoaderAdvanced,
            resetNeuralTuning: undefined,
            modelReplacements: { ...editorDraft.modelReplacements, [modelScope]: undefined },
          }
        : {
            mfgAdvanced: undefined,
            resetNeuralTuning: undefined,
            modelReplacements: { ...editorDraft.modelReplacements, [modelScope]: undefined },
          }),
  };
  const clearDirty = scope === "both" || scope === "enableBoth" || scope === "changed";
  return { remainingGameDraft, editorPatch, clearDirty };
}

export function computeSetupState(params: {
  selectedSetup: Pick<ResolvedSetup, "installed" | "route" | "target" | "exe"> | null;
  details?: Details;
  setupSelection: SetupSelection | null;
  selectedProtected?: boolean;
  encoreSelected: boolean;
  graphicsRoute: ComponentRoute | null;
}) {
  const { selectedSetup, details, setupSelection, selectedProtected, encoreSelected, graphicsRoute } = params;
  const targetApi = selectedSetup?.target?.api;
  const installedApi = details?.installedApi;
  const installedApiLabel = details?.installedApiLabel;
  const apiChanged = Boolean(
    selectedSetup?.installed &&
    installedApi &&
    targetApi &&
    (installedApi !== targetApi || (targetApi === "dxgi" && !!installedApiLabel && selectedSetup.target?.apiLabel !== installedApiLabel)),
  );
  // Keep the selected executable across rescans, even when its installation already matches.
  const setupMatchesInstall = Boolean(
    selectedSetup?.installed &&
    selectedSetup.route === selectedSetup.installed &&
    (!installedApi || targetApi === installedApi) &&
    !apiChanged,
  );
  const optiBuildChanged = Boolean(
    setupMatchesInstall &&
    selectedSetup?.route === "optiscaler" &&
    details?.optiscaler?.version &&
    details.preferredOptiVersion &&
    details.optiscaler.version !== details.preferredOptiVersion,
  );
  const installedProxy = details?.installedReShadeProxy;
  const selectableProxy = targetApi === "dxgi" || (selectedSetup?.route === "feeder" && ["ddraw", "d3d8", "d3d9"].includes(targetApi || ""));
  const requiresDxgi = selectedSetup?.target?.apiLabel === "DirectX 12";
  const expectedProxy = requiresDxgi ? "dxgi" : selectedSetup?.exe?.reshadeProxy || "dxgi";
  const proxyChanged = Boolean(
    setupMatchesInstall &&
    installedProxy &&
    selectableProxy &&
    ["native", "renodx", "feeder"].includes(selectedSetup?.route || "") &&
    expectedProxy !== installedProxy,
  );
  const optiSettings = selectedSetup?.route === "optiscaler" &&
    setupSelection?.optiSettings &&
    setupSelection.optiSettings.version === details?.preferredOptiVersion &&
    sameExecutable(setupSelection.exePath, selectedSetup.exe?.path)
    ? setupSelection.optiSettings
    : undefined;
  const setupPending = Boolean(
    selectedSetup?.route &&
    !selectedProtected &&
    ((!!setupSelection && !setupMatchesInstall) || apiChanged || optiBuildChanged || proxyChanged || optiSettings),
  );
  const optiParameterCount = setupPending &&
    setupMatchesInstall &&
    optiSettings &&
    details?.optiscaler?.installed &&
    details.optiscaler.version === optiSettings.version
    ? Object.keys(optiSettings.values).length
    : 0;
  // Encore and component routes submit the target and its settings together.
  // Classic settings can only be written after the target itself is deployed.
  const pendingSetupIssue = setupPending && !encoreSelected && !graphicsRoute
    ? (optiParameterCount ? "请先应用 OptiScaler 参数，再应用下方设置。" : "请先预览并应用安装方式，再应用该路线的参数。")
    : undefined;
  return {
    targetApi,
    installedApi,
    installedApiLabel,
    apiChanged,
    setupMatchesInstall,
    optiBuildChanged,
    installedProxy,
    selectableProxy,
    requiresDxgi,
    expectedProxy,
    proxyChanged,
    optiSettings,
    setupPending,
    optiParameterCount,
    pendingSetupIssue,
  };
}

export type RevertPreferenceStep =
  | { kind: "apiOverride"; exePath: string; value: string; clearPreviousApi: boolean }
  | { kind: "reshadeProxy"; exePath: string; value: string }
  | { kind: "optiBuild"; version: string };

export function computeRevertPreferencesPlan(params: {
  apiChanged: boolean;
  proxyChanged: boolean;
  optiBuildChanged: boolean;
  selectedSetup: Pick<ResolvedSetup, "installed" | "exe"> | null;
  setupSelection: SetupSelection | null;
  details?: Details;
  installedApi?: string;
  installedApiLabel?: string;
  installedProxy?: "dxgi" | "d3d11";
  requiresDxgi: boolean;
}): RevertPreferenceStep[] {
  const {
    apiChanged,
    proxyChanged,
    optiBuildChanged,
    selectedSetup,
    setupSelection,
    details,
    installedApi,
    installedApiLabel,
    installedProxy,
    requiresDxgi,
  } = params;
  const steps: RevertPreferenceStep[] = [];
  if (apiChanged && selectedSetup?.exe && installedApi) {
    const exe = selectedSetup.exe;
    const previous = setupSelection?.previousApi || "auto";
    const effective = renderingApi.resolve(exe, previous);
    const previousMatches = effective.api === installedApi && (!installedApiLabel || effective.label === installedApiLabel);
    const restored = previousMatches
      ? previous
      : renderingApi.choices.find(item => item.api === installedApi && item.label === installedApiLabel)?.value ||
        (installedApi === "dxgi" ? (selectedSetup.installed === "native" ? "d3d12" : "d3d11") : installedApi);
    steps.push({ kind: "apiOverride", exePath: exe.path, value: restored, clearPreviousApi: Boolean(setupSelection?.previousApi) });
  }
  if (proxyChanged && selectedSetup?.exe && installedProxy) {
    if (requiresDxgi) {
      steps.push({
        kind: "apiOverride",
        exePath: selectedSetup.exe.path,
        value: selectedSetup.exe.apiLabel === "DirectX 11" ? "auto" : "d3d11",
        clearPreviousApi: false,
      });
    } else {
      steps.push({ kind: "reshadeProxy", exePath: selectedSetup.exe.path, value: installedProxy });
    }
  }
  if (optiBuildChanged && details?.optiscaler?.version) {
    steps.push({ kind: "optiBuild", version: details.optiscaler.version });
  }
  return steps;
}

export function undoClassicGraphicsPatch(
  editorDraft: EditorDraft,
  modelScope: string,
  setupPatch: Partial<EditorDraft>,
): Partial<EditorDraft> {
  return {
    ...setupPatch,
    mfgPackageId: undefined,
    mfgAdvanced: undefined,
    resetNeuralTuning: undefined,
    modelReplacements: { ...editorDraft.modelReplacements, [modelScope]: undefined },
  };
}

export function undoRouteGraphicsPatch(
  editorDraft: EditorDraft,
  graphicsKey: string,
  setupPatch: Partial<EditorDraft>,
): Partial<EditorDraft> {
  return {
    ...setupPatch,
    graphics: { ...editorDraft.graphics, [graphicsKey]: undefined },
  };
}

export function undoEncorePatch(
  editorDraft: EditorDraft,
  encoreKey: string,
  modelScope: string,
  setupPatch: Partial<EditorDraft>,
): Partial<EditorDraft> {
  return {
    ...setupPatch,
    modelReplacements: { ...editorDraft.modelReplacements, [modelScope]: undefined },
    encore: { ...editorDraft.encore, [encoreKey]: undefined },
    encoreEngines: { ...editorDraft.encoreEngines, [encoreKey]: undefined },
  };
}

export function serializePresetSettings(params: {
  editorDraft: EditorDraft;
  encoreSelected: boolean;
  encoreDraft: EncoreSettings;
  encorePackageId?: string;
  installedEncoreEngine?: EngineInfo;
  graphicsRoute: ComponentRoute | null;
  hostManaged: boolean;
  gameManagedXeMfg: boolean;
  currentGraphics?: GraphicsRouteStatus;
  graphicsDraft?: GraphicsRouteSettings;
  graphicsValues: GraphicsRouteValues;
  gameSwitch: boolean;
  draft: Draft | null;
  selectedProtected?: boolean;
  status?: Status;
  resetTuning: boolean;
  replacement?: { packageId: string; modelId: string };
  pendingModel?: string;
  pendingPresetModel?: Model;
}): Record<string, unknown> {
  const {
    editorDraft,
    encoreSelected,
    encoreDraft,
    encorePackageId,
    installedEncoreEngine,
    graphicsRoute,
    hostManaged,
    gameManagedXeMfg,
    currentGraphics,
    graphicsDraft,
    graphicsValues,
    gameSwitch,
    draft,
    selectedProtected,
    status,
    resetTuning,
    replacement,
    pendingModel,
    pendingPresetModel,
  } = params;
  const presetSettings: Record<string, unknown> = { components: editorDraft.components };
  const presetModelId = encoreSelected
    ? (encoreRuntimeFiles(encoreDraft).includes("nr") && encoreDraft.neuralModelId)
    : !graphicsRoute && draft?.neuralModelId;
  const presetReplacesModel = Boolean(
    replacement && replacement.modelId === presetModelId && (!pendingModel || pendingPresetModel?.id !== presetModelId),
  );
  const presetModel = (mode: string) =>
    pendingModel && !presetReplacesModel
      ? {
          neuralModelId: pendingPresetModel?.id,
          neuralMode: mode !== "off" && pendingPresetModel ? neuralModeForModel(pendingPresetModel.id) : mode,
        }
      : {};
  if (presetReplacesModel) {
    presetSettings.components = { ...editorDraft.components, "dlss-nr": "" };
  }
  if (encoreSelected) {
    presetSettings.encore = { ...encoreDraft, ...presetModel(encoreDraft.neuralMode), runtimeFiles: encoreRuntimeFiles(encoreDraft) };
    presetSettings.encorePackageId =
      encorePackageId ?? installedEncoreEngine?.packageId ?? (installedEncoreEngine?.recommended ? "" : undefined);
  } else if (graphicsRoute) {
    if (!hostManaged && !gameManagedXeMfg) {
      const saved = currentGraphics?.filesPresent && !currentGraphics.error ? currentGraphics : undefined;
      const fallback = graphicsRoute.startsWith("anr") ? 6 : graphicsRoute.startsWith("sm86") ? 4 : 2;
      presetSettings.graphics = {
        multiplier: graphicsDraft?.multiplier ?? (saved?.driverDefault ? 1 : saved?.multiplier) ?? (currentGraphics ? undefined : fallback),
        engine: graphicsDraft?.engine ?? saved?.engine ?? (!currentGraphics && graphicsRoute.startsWith("sm86") ? "DLSS" : undefined),
        sceneCut: graphicsDraft?.sceneCut ?? saved?.sceneCut ?? (!currentGraphics && graphicsRoute.startsWith("anr") ? true : undefined),
        neural: graphicsDraft?.neural ?? saved?.neural ?? (!currentGraphics && graphicsRoute === "anr" ? false : undefined),
        xeMode: gameSwitch ? graphicsValues.xeMode ?? "auto" : undefined,
        nativeRuntimes: graphicsRoute.startsWith("sm86") ? graphicsValues.nativeRuntimes : undefined,
        ...(graphicsRoute.startsWith("sm86") && {
          buildId: graphicsValues.buildId,
          srMode: graphicsValues.srMode,
          dlssQuality: graphicsValues.dlssQuality,
          xessQuality: graphicsValues.xessQuality,
          rrMode: graphicsValues.rrMode,
        }),
        ...(graphicsRoute === "xemfg" && {
          mfgPackageId: graphicsValues.mfgPackageId,
          intelPackageId: graphicsValues.intelPackageId,
        }),
      };
    } else if (
      graphicsRoute.startsWith("xemfg") &&
      (gameSwitch || graphicsValues.mfgPackageId !== undefined || graphicsValues.intelPackageId !== undefined)
    ) {
      presetSettings.graphics = {
        mfgPackageId: graphicsValues.mfgPackageId,
        ...(gameSwitch && { xeMode: graphicsValues.xeMode ?? "auto" }),
        ...(graphicsRoute === "xemfg" && { intelPackageId: graphicsValues.intelPackageId }),
      };
    }
  } else if (draft) {
    presetSettings.draft = { ...draft, ...presetModel(draft.neuralMode) };
    presetSettings.resetNeuralTuning = editorDraft.resetNeuralTuning;
    if (selectedProtected) {
      presetSettings.mfgPackageId =
        editorDraft.mfgPackageId ?? status?.mfg?.engine?.packageId ?? (status?.mfg?.engine?.recommended ? "" : undefined);
      presetSettings.mfgAdvanced = resetTuning ? editorDraft.mfgAdvanced : { ...status?.mfg?.advanced, ...editorDraft.mfgAdvanced };
    }
  }
  return presetSettings;
}

export function restorePresetDraft(params: {
  settings: Record<string, unknown>;
  name: string;
  pinnedModelPackage?: string;
  encoreSelected: boolean;
  encoreBase: EncoreSettings;
  hasNativeDlss?: boolean;
  savedModel?: string;
  savedSelection: Record<string, string> | null;
  modelScope: string;
  modelChoice?: ModelReplacement;
  encoreKey: string;
  installedEncoreEngine?: EngineInfo;
  editorDraft: EditorDraft;
  graphicsRoute: ComponentRoute | null;
  currentGraphics?: GraphicsRouteStatus;
  graphicsKey: string;
  graphicsDraft?: GraphicsRouteSettings;
  base: Draft | null;
  savedDraft: Draft | null;
  status?: Status;
  engineLibrary?: Library;
  hostStack: boolean;
  selectedProtected?: boolean;
  tab: string;
}) {
  const {
    settings,
    name,
    pinnedModelPackage,
    encoreSelected,
    encoreBase,
    hasNativeDlss,
    savedModel,
    savedSelection,
    modelScope,
    modelChoice,
    encoreKey,
    installedEncoreEngine,
    editorDraft,
    graphicsRoute,
    currentGraphics,
    graphicsKey,
    graphicsDraft,
    base,
    savedDraft,
    status,
    engineLibrary,
    hostStack,
    selectedProtected,
    tab,
  } = params;

  const patch: Partial<EditorDraft> = {};
  let draftEditPatch: Partial<EditorDraft> | undefined;
  let nextGameDraft: Partial<Draft> | undefined;
  let modelChangedTo: string | undefined;
  const presetPin = resolvePackageModel(engineLibrary, status, pinnedModelPackage).model;
  let replacingPinnedModel = false;

  if (encoreSelected) {
    if (settings.encore) {
      const saved = settings.encore as Partial<EncoreSettings>;
      const next: EncoreSettings = { ...encoreBase, runtimeFiles: undefined, ...saved };
      if (hasNativeDlss === false) {
        delete next.dlssRenderScale;
        delete next.dlssCustomScale;
      }
      if (presetPin && encoreRuntimeFiles(next).includes("nr")) {
        next.neuralModelId = presetPin.id;
        if (next.neuralMode !== "off") next.neuralMode = neuralModeForModel(presetPin.id);
      }
      replacingPinnedModel = Boolean(savedModel && next.neuralModelId !== encoreBase.neuralModelId && encoreRuntimeFiles(next).includes("nr"));
      patch.encore = nextEncoreDraftsMap(editorDraft.encore, encoreKey, encoreBase, next);
      patch.modelReplacements = nextModelReplacements({
        current: editorDraft.modelReplacements,
        modelScope,
        modelId: next.neuralModelId,
        baselineModelId: encoreBase.neuralModelId,
        savedSelection,
        savedModel,
      });
    }
    if (typeof settings.encorePackageId === "string") {
      const nextPkg = settings.encorePackageId === "" && installedEncoreEngine?.recommended ? undefined : settings.encorePackageId;
      patch.encoreEngines = { ...editorDraft.encoreEngines, [encoreKey]: nextPkg };
    }
  } else if (graphicsRoute) {
    if (graphicsRoute !== "optifg" && settings.graphics) {
      patch.graphics = normalizeGraphicsDrafts({
        editorGraphics: editorDraft.graphics,
        graphicsKey,
        graphicsDraft,
        currentGraphics,
        graphicsRoute,
        patch: settings.graphics as GraphicsRouteSettings,
        replace: true,
      });
    }
  } else {
    if (base && savedDraft && settings.draft) {
      const incoming = normalizePresetDraft(settings.draft as Record<string, unknown>, Boolean(pinnedModelPackage));
      if (presetPin) {
        incoming.neuralModelId = presetPin.id;
        if (incoming.neuralMode && incoming.neuralMode !== "off") incoming.neuralMode = neuralModeForModel(presetPin.id);
      }
      replacingPinnedModel = Boolean(savedModel && incoming.neuralModelId && incoming.neuralModelId !== base.neuralModelId);
      const built = buildDraftPatch({
        base,
        savedDraft,
        patch: incoming,
        fromBase: true,
        hostStack,
        selectedProtected,
        savedSelection,
        savedModel,
        modelScope,
        modelChoice,
        editorDraft,
      });
      nextGameDraft = built.nextGameDraft;
      draftEditPatch = built.editPatch;
      modelChangedTo = built.modelChangedTo;
    }
    patch.resetNeuralTuning = typeof settings.resetNeuralTuning === "boolean" ? settings.resetNeuralTuning : undefined;
    if (selectedProtected) {
      if (typeof settings.mfgPackageId === "string") {
        patch.mfgPackageId = settings.mfgPackageId === "" && status?.mfg?.engine?.recommended ? undefined : settings.mfgPackageId;
      } else {
        patch.mfgPackageId = undefined;
      }
      const engine = resolveSelectedEngine(engineLibrary, "mfg-universal", patch.mfgPackageId, status?.mfg?.engine);
      patch.mfgAdvanced = normalizeMfgAdvanced({
        currentDraft: editorDraft.mfgAdvanced,
        patch: (settings.mfgAdvanced || {}) as MfgAdvanced,
        engine,
        savedAdvanced: status?.mfg?.advanced,
        reset: patch.resetNeuralTuning,
        replace: settings.mfgAdvanced !== undefined,
      });
    }
  }

  let componentPresetNoticeCount = 0;
  if (settings.components) {
    const choices = settings.components as Record<string, string>;
    patch.components = { ...(!settings.componentsComplete && editorDraft.components), ...choices };
    // The graphics confirmation releases this package together with the model change.
    if (replacingPinnedModel && choices["dlss-nr"] === "") delete patch.components["dlss-nr"];
    const componentKeys = Object.keys(patch.components);
    if (componentKeys.length && (settings.componentsComplete || componentKeys.every(key => Object.hasOwn(choices, key)))) {
      patch.componentPreset = name;
    }
    if (componentKeys.length && tab === "graphics") {
      componentPresetNoticeCount = componentKeys.length;
    }
  }

  return {
    editorPatch: { ...draftEditPatch, ...patch },
    nextGameDraft,
    modelChangedTo,
    componentPresetNoticeCount,
  };
}

export function computePendingSummary(params: {
  graphicsRoute: ComponentRoute | null;
  encoreSelected: boolean;
  protectedSubtarget?: boolean;
  setupPending: boolean;
  graphicsDraft?: GraphicsRouteSettings;
  encoreChanged: boolean;
  changesCount: number;
  extraChanges: number;
  selectedSetupInstalled?: string | null;
  selectedSetupRoute?: string;
  targetInspected: boolean;
  encoreDraft: EncoreSettings;
  encoreBase: EncoreSettings;
  draft: Draft | null;
  base: Draft | null;
}) {
  const {
    graphicsRoute,
    encoreSelected,
    protectedSubtarget,
    setupPending,
    graphicsDraft,
    encoreChanged,
    changesCount,
    extraChanges,
    selectedSetupInstalled,
    selectedSetupRoute,
    targetInspected,
    encoreDraft,
    encoreBase,
    draft,
    base,
  } = params;
  const pendingCount = changesCount + extraChanges;
  const hasUnappliedGraphics = !protectedSubtarget && (
    graphicsRoute ? Boolean(setupPending || graphicsDraft)
    : encoreSelected ? Boolean(encoreChanged || setupPending)
    : Boolean(setupPending || pendingCount > 0)
  );
  const previewRoute = hasUnappliedGraphics || selectedSetupInstalled !== selectedSetupRoute;
  const pendingMode = !targetInspected || protectedSubtarget ? undefined
    : graphicsRoute ? graphicsDraft?.multiplier
    : encoreSelected ? (encoreDraft.mfgMode !== encoreBase.mfgMode ? encoreDraft.mfgMode : undefined)
    : draft && base?.mfgMode !== draft.mfgMode ? draft.mfgMode : undefined;
  return { pendingCount, hasUnappliedGraphics, previewRoute, pendingMode };
}
