import { t, locale, dateTime } from "../i18n";
import sm86Modes from "../../../src/shared/sm86-modes.js";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Activity,
  Play,
  FolderOpen,
  Package,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  ChevronRight,
  LockKeyhole,
  Copy,
  Check,
  RefreshCw,
  Star,
} from "lucide-react";
import { getBridge } from "../bridge";
import { coverTint } from "../coverTint";
import { useWindowReturn } from "../useWindowReturn";
import { windowHidden } from "../windowVisibility";
import type { useJobLog } from "../useJobLog";
import { SessionLog } from "./SessionLog";
import { Artwork, Checkbox, Empty, Loading, Row, Select, Switch } from "../components";
import { LibrarySearch } from "../GlassControls";
import { SlidingPill } from "../SlidingPill";
import { InstalledFiles } from "./InstalledFiles";
import { DeploymentVerification, inventoryPath } from "./DeploymentVerification";
import { GameComponentVersions, canPreviewComponentSelection, packageVersionLabel } from "./GameComponentVersions";
import { GameBrowser } from "./GameBrowser";
import type { GameMenuHandler } from "../GameCard";
import { GameSetup, resolveSetup, type SetupSelection } from "./GameSetup";
import { anrNeuralReason, componentRoutes, standaloneTargetIssue, supportsMfg, type ComponentRoute } from "../../../src/shared/install-routes.js";
import * as renderingApi from "../../../src/shared/rendering-api.js";
import type { GraphicsRouteSettings, NativeRuntimeKind } from "../types";
import { ActionMenu, GraphicsActions } from "./GraphicsActions";
import { DiagnosticsPanel } from "./GameReports";
import { diagnosticChecks } from "../diagnostics";
import { VERIFICATION_FRESH_MS, freshVerificationSample } from "./verificationTrace";
import { GraphicsPanels } from "./GraphicsPanels";
import { EncorePanel, defaultEncore, encoreSettingsIssue } from "./EncorePanel";
import {selected as encoreRuntimeFiles} from "../../../src/shared/encore-runtimes.js";
import { FrameGenerationPanel, FrameSettingsReadout } from "./FrameGenerationPanel";
import { frameModeLabel, PendingSetting } from "./PendingSetting";
import { EngineVersion, selectableEngines, selectedEngine, useEngineLibrary } from "./EngineVersion";
import { StandaloneTuning } from "./StandaloneTuning";
import {PresetManager} from "./PresetManager";
import "./GameGraphics.css";
import { StandaloneRuntimeFacts } from "./StandaloneStatus";
import { invalidateGameInspection, useGameDetails, useGameStatus } from "./useGameInspection";
import { useRestoreStatus } from "./useRestoreStatus";
import {
  applyPatch,
  changedFields,
  errorText,
  formatRuntimeStack,
  launcherLabel,
  frameRouteLabels,
  gamePathKey,
  gameRouteLabels,
  mfgGpuReason,
  modelArchitectureLimit,
  neuralModeForModel,
  neuralGpuReason,
  normalizePresetDraft,
  readDraft,
  recommendedNeuralModelId,
  resolveDraftResourceTier,
  resourcePresets,
  sameExecutable,
  usesFramePanel,
} from "../domain";
import type {
  Details,
  Draft,
  Game,
  Inventory,
  Library,
  MessageFn,
  Result,
  Runtime,
  RuntimeItem,
  Status,
  EncoreSettings,
  EngineInfo,
  MfgAdvanced,
} from "../types";
export type Run = (
  operation: (token?: string) => Promise<Result>,
) => Promise<boolean>;
type DeploymentOperation = Parameters<Run>[0];
type Props = {
  gameLog: ReturnType<typeof useJobLog>;
  browserRevision: number;
  onBrowseEngines: () => void;
  games: Game[];
  grouped: boolean;
  openMenu: GameMenuHandler;
  selected: string;
  onSelect: (dir: string) => void;
  drafts: Record<string, Partial<Draft>>;
  setDraft: (dir: string, draft?: Partial<Draft>) => void;
  draftReset?: { seq: number; dir?: string };
  busy: boolean;
  run: Run;
  message: MessageFn;
  ask?: (title: string, body: string, confirm?: string) => Promise<boolean>;
  onToggleFavorite?: (dir: string) => void;
  active?: boolean;
  refreshToken?: number;
};
type EditorDraft = { setup: SetupSelection | null; components: Record<string, string>; componentPreset?:string; encore?:Record<string,EncoreSettings | undefined>;
  otherSetups?:Record<string,SetupSelection>;
  modelReplacements?:Record<string,{packageId?:string;modelId:string} | undefined>;
  graphics?:Record<string,GraphicsRouteSettings | undefined>;
  encoreEngines?:Record<string,string|undefined>; mfgPackageId?:string; mfgAdvanced?:MfgAdvanced; resetNeuralTuning?:boolean };
const emptyEditorDraft: EditorDraft = { setup: null, components: {} };
type AppliedSetup = { dir: string; exe: string; route: string; at: number };
function editorDraftHasEdits(draft?: EditorDraft) {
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
const routeHotkeys: Record<string, [string, string]> = {
  native:["Home","ReShade"], feeder:["Home","ReShade"], renodx:["Home","ReShade"],
  optiscaler:["Insert","OptiScaler"], optifg:["Insert","OptiScaler"], "xemfg-optiscaler":["Insert","OptiScaler"],
  anr:["Insert","OptiScaler"], "anr-addon":["Insert","OptiScaler"], encore:["Insert","Encore"],
  xemfg:["Backspace","XeMFG"], "wuwa-proxy":["Backspace","独立面板"],
};
export function Games(props: Props) {
  // Keep unapplied route/component choices when an editor or tab unmounts.
  // Component values are only user overrides; "" explicitly means paired default.
  const [editorDrafts, setEditorDrafts] = useState<Record<string, EditorDraft>>({});
  const [dirtyByDir, setDirtyByDir] = useState<Record<string, boolean>>({});
  const [runtimeAutoRefresh, setRuntimeAutoRefresh] = useState(false);
  const [lastApply, setLastApply] = useState<AppliedSetup | null>(null);
  const reportDirty = useCallback((dir: string, dirty: boolean) => {
    setDirtyByDir((previous) => (previous[dir] === dirty ? previous : { ...previous, [dir]: dirty }));
  }, []);
  const clearDirty = useCallback((dir: string) => {
    setDirtyByDir((previous) => {
      if (!(dir in previous)) return previous;
      const next = { ...previous };
      delete next[dir];
      return next;
    });
  }, []);
  useEffect(() => {
    if (!props.draftReset?.seq) return;
    const targetDir = props.draftReset.dir;
    setLastApply(current => !targetDir || current?.dir === targetDir ? null : current);
    if (!targetDir) {
      setEditorDrafts({});
      setDirtyByDir({});
      return;
    }
    setEditorDrafts((previous) => {
      if (!(targetDir in previous)) return previous;
      const next = { ...previous };
      delete next[targetDir];
      return next;
    });
    setDirtyByDir((previous) => {
      if (!(targetDir in previous)) return previous;
      const next = { ...previous };
      delete next[targetDir];
      return next;
    });
  }, [props.draftReset]);
  const selected = props.games.find((g) => g.dir === props.selected);
  const dirtyDirs = new Set<string>();
  for (const game of props.games) {
    const dir = game.dir;
    const pendingTarget = dirtyByDir[dir] ?? Boolean(props.drafts[dir] || editorDrafts[dir]?.setup);
    if (pendingTarget || editorDraftHasEdits(editorDrafts[dir])) dirtyDirs.add(dir);
  }
  return (
    <div className="games-workspace">
      <GameBrowser key={props.browserRevision} games={props.games} selected={props.selected} onSelect={props.onSelect} grouped={props.grouped}
        openMenu={props.openMenu} dirtyDirs={dirtyDirs} active={props.active} refreshToken={props.refreshToken} />
      {selected ? (
        <GameEditor key={selected.dir} {...props} game={selected}
          editorDraft={editorDrafts[selected.dir] || emptyEditorDraft}
          lastApply={lastApply?.dir === selected.dir ? lastApply : null} onApplied={setLastApply}
          runtimeAutoRefresh={runtimeAutoRefresh}
          onRuntimeAutoRefreshChange={setRuntimeAutoRefresh}
          onDirtyChange={reportDirty}
          onClearDirty={clearDirty}
          onEdit={patch => setEditorDrafts(previous => ({ ...previous,
            [selected.dir]: { ...(previous[selected.dir] || emptyEditorDraft),
              ...(patch.components !== undefined && {componentPreset:undefined}), ...patch },
          }))} />
      ) : (
        <Empty>{t("选择一款游戏，查看配置和组件。")}</Empty>
      )}
    </div>
  );
}
function GameEditor({
  gameLog,
  onBrowseEngines,
  game,
  editorDraft,
  lastApply,
  onApplied,
  runtimeAutoRefresh,
  onRuntimeAutoRefreshChange,
  onDirtyChange,
  onClearDirty,
  onEdit,
  drafts,
  setDraft,
  run,
  busy: operationBusy,
  message,
  onToggleFavorite,
  active = true,
  refreshToken = 0,
}: Props & {
  game: Game;
  editorDraft: EditorDraft;
  lastApply: AppliedSetup | null;
  onApplied: (apply: AppliedSetup | null) => void;
  runtimeAutoRefresh: boolean;
  onRuntimeAutoRefreshChange: (auto: boolean) => void;
  onDirtyChange?: (dir: string, dirty: boolean) => void;
  onClearDirty?: (dir: string) => void;
  onEdit: (patch: Partial<EditorDraft>) => void;
}) {
  const setupSelection = editorDraft.setup;
  const [tint, setTint] = useState<string>();
  const updateTint = useCallback((image: HTMLImageElement | null) => setTint(image ? coverTint(image) : undefined), []);
  const [tab, setTab] = useState("graphics"),
    [showAntiCheatNote, setShowAntiCheatNote] = useState(false),
    [presetOpen, setPresetOpen] = useState(false),
    [undoing, setUndoing] = useState(false),
    [revision, setRevision] = useState(0),
    [runtime, setRuntime] = useState<Runtime | null>(null),
    [savedSelection, setSavedSelection] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    if (!active || tab !== "graphics") return;
    let alive = true;
    void getBridge().librarySelection?.(game.dir).then(res => {
      if (alive) setSavedSelection(res.ok && res.selected ? res.selected : null);
    }).catch(() => { if (alive) setSavedSelection(null); });
    return () => { alive = false; };
  }, [game.dir, active, tab, revision, refreshToken]);
  // Window return reads lists/telemetry only. Re-inspecting a game's files is
  // explicit, so focus changes never replace the configuration being edited.
  const { rows: logRows, lines: activity, clear: clearActivity } = gameLog;
  const panelId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const runtimeSummary = useRuntimeSummary(runtime);
  const [inventorySnapshot, setInventorySnapshot] = useState<{revision: number; refreshToken: number; value: Inventory | null}>();
  const receiveInventory = useCallback((value: Inventory | null) => {
    setInventorySnapshot({revision, refreshToken, value});
  }, [revision, refreshToken]);
  const verifiedInventory = inventorySnapshot?.revision === revision && inventorySnapshot.refreshToken === refreshToken
    ? inventorySnapshot.value : null;
  const [verificationTarget, setVerificationTarget] = useState<"files" | "modules" | "output" | null>(null);
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || !verificationTarget) return;
    function focusSection() {
      const target = panel?.querySelector<HTMLElement>(`[data-verification-target="${verificationTarget}"]`) ||
        (verificationTarget === "modules" && panel?.querySelector<HTMLElement>(".runtime-offline-card, .runtime-checked-note"));
      if (!target) return false;
      if (target instanceof HTMLDetailsElement) target.open = true;
      const focus = target.querySelector<HTMLElement>("summary") || target;
      if (!target.matches("details")) focus.tabIndex = -1;
      focus.focus({preventScroll:true});
      focus.scrollIntoView({block:"nearest"});
      setVerificationTarget(null);
      return true;
    }
    if (focusSection()) return;
    const observer = new MutationObserver(focusSection);
    observer.observe(panel, {childList:true, subtree:true});
    return () => observer.disconnect();
  }, [verificationTarget, tab]);
  const focusFrameEngine = useRef(false);
  const focusModel = useRef(false);
  const [focusFixedModel, setFocusFixedModel] = useState(false);
  function openModelVersion() {
    setFocusFixedModel(true);
    setTab("components");
  }
  const recovery = useRestoreStatus(game.dir, active, revision, refreshToken);
  const detailRead = useGameDetails(game.dir, active, revision, refreshToken);
  const statusRead = useGameStatus(game.dir, "", active, revision, refreshToken);
  // GameEditor is keyed by game directory. Keep its last complete layout while
  // the two phases of a same-game refresh arrive; only fresh data can be edited.
  const previous = useRef<{details: Details; status: Status} | undefined>(undefined);
  const freshDetails = detailRead?.value, freshStatus = statusRead?.value;
  const failedRead = detailRead?.error || statusRead?.error || freshDetails?.ok === false || freshStatus?.ok === false;
  useLayoutEffect(() => {
    if (failedRead) previous.current = undefined;
    else if (freshDetails && freshStatus) previous.current = {details:freshDetails, status:freshStatus};
  }, [freshDetails, freshStatus, failedRead]);
  const retained = !failedRead && (!freshDetails || !freshStatus) ? previous.current : undefined;
  const details = retained?.details || freshDetails;
  const status = retained?.status || freshStatus;
  const diagnostics = status?.diagnostics;
  const checksWarning = useMemo(() => diagnostics && (
    diagnostics.reshadeEarlyLoad?.needed || !!diagnostics.errorLogs?.length ||
    diagnostics.combinedStatus === "incompatible" || diagnosticChecks(diagnostics).some(check => check.state === "warn")
  ), [diagnostics]);
  const busy = operationBusy || undoing || !!retained;
  const gpu = status?.hardware?.gpu;
  const noNvidia = gpu?.nvidiaPresent === false;
  const statusError = statusRead?.error || (status && !status.ok && (status.message || t("未识别到可配置的游戏程序，请核对游戏目录。")));
  const error = tab === "graphics" || tab === "checks" ? statusError : undefined;
  const loadingPanel = (tab === "graphics" || tab === "checks") && !status;
  const selectedSetup = details ? resolveSetup(details,setupSelection,status?.hardware) : null;
  const setSetupSelection = (setup: SetupSelection | null) => onEdit({setup});
  const installedHotkey = selectedSetup?.exe && selectedSetup.installed ? routeHotkeys[selectedSetup.installed] : undefined;
  const hostStack = selectedSetup?.route === 'optiscaler';
  const selectedProtected = selectedSetup?.protectedGame ?? status?.launcherProtected;
  const route = selectedProtected ? "wuwa-proxy" : selectedSetup?.route;
  const deployedRoute = details?.installedRoute || status?.installedRoute || status?.graphicsRoute?.route ||
    (status?.encore?.installed ? "encore" : undefined);
  const selectedExePath = selectedSetup?.exe?.path || setupSelection?.exePath || '';
  const selectedExeKey = gamePathKey(selectedExePath, game.dir);
  const modelScope = JSON.stringify([selectedExeKey,route]);
  const modelChoice = editorDraft.modelReplacements?.[modelScope];
  const encoreSelected = !selectedProtected && selectedSetup?.route === "encore";
  const savedModel = savedSelection?.["dlss-nr"];
  const pendingModel = editorDraft.components["dlss-nr"];
  const modelChanged = pendingModel !== undefined && (savedSelection === null || pendingModel !== (savedModel || ""));
  const engineLibrary = useEngineLibrary(active && tab === 'graphics' && (presetOpen || !!status?.launcherProtected || encoreSelected ||
    ['sm86','sm86-delta','xemfg','xemfg-optiscaler'].includes(selectedSetup?.route || '') || !!savedModel || !!pendingModel),refreshToken + revision);
  function packageModel(id?: string) {
    const pkg = id ? engineLibrary.data?.packages.find(item => item.id === id && item.component === "dlss-nr") : undefined;
    const sha256 = pkg?.files?.find(file => file.rel === "nvngx_dlssnr.dll")?.sha256;
    const model = sha256 && (status?.neural?.availableModels?.find(item => item.sha256 === sha256) ||
      (status?.neural?.currentModel?.sha256 === sha256 ? status.neural.currentModel : undefined));
    return {pkg, model:model || undefined};
  }
  const pinnedModel = packageModel(savedModel).model;
  const replacement = modelChoice?.modelId && savedModel &&
    (modelChoice.packageId === savedModel || modelChoice.packageId === undefined) &&
    modelChoice.modelId !== pinnedModel?.id
    ? { packageId: savedModel, modelId: modelChoice.modelId } : undefined;
  const inspectedExe = status?.exePath || details?.exePath;
  const targetInspected = !selectedExePath || !inspectedExe || sameExecutable(selectedExePath,inspectedExe,game.dir);
  const base = status?.ok ? readDraft(status) : null;
  if (base && (pinnedModel || !targetInspected)) {
    base.neuralModelId = pinnedModel?.id || recommendedNeuralModelId(status?.neural,gpu?.architecture?.sm);
    if (base.neuralMode !== "off") base.neuralMode = neuralModeForModel(base.neuralModelId);
  }
  const previousDraft = base && { ...base, ...drafts[game.dir] };
  const scopedModelId = (replacement || !savedModel) && modelChoice?.modelId || base?.neuralModelId;
  const savedDraft = previousDraft && scopedModelId && previousDraft.neuralModelId !== scopedModelId ? {...previousDraft,neuralModelId:scopedModelId,
    neuralMode:previousDraft.neuralMode === "off" ? "off" : neuralModeForModel(scopedModelId)} : previousDraft;
  const standaloneIssue = selectedProtected ? selectedSetup?.deploymentIssue || standaloneTargetIssue(selectedSetup?.target) : null;
  const draft = hostStack && base && savedDraft
    ? {...savedDraft, runtimeStack:base.runtimeStack, hdrCompatibility:base.hdrCompatibility}
    : selectedProtected && base && savedDraft ? {...savedDraft, runtimeStack:base.runtimeStack, hdrCompatibility:false} : savedDraft;
  const savedChanges = base && savedDraft ? changedFields(base, savedDraft) : [];
  const changes = base && draft ? changedFields(base, draft) : savedChanges;
  const protectedSubtarget = status?.ok && selectedProtected && !status.launcherProtected && !sameExecutable(selectedSetup?.exe?.path, status.exePath);
  const graphicsRoute = !selectedProtected && componentRoutes.includes(selectedSetup?.route || "")
    ? selectedSetup!.route as ComponentRoute : null;
  const singlePassTuning = !["renodx","optiscaler"].includes(selectedSetup?.route || "");
  const combination: string[] = [];
  if (route && !(noNvidia && !graphicsRoute && !encoreSelected && !selectedProtected)) {
    combination.push(t(gameRouteLabels[route] || route));
    if (!graphicsRoute && !encoreSelected && !noNvidia && (selectedProtected || singlePassTuning) && draft) {
      const preset = resourcePresets.find(([id]) => id === draft.resourcePreset);
      if (preset) combination.push(t(preset[1]));
    }
    const stack = !hostStack && !graphicsRoute && !encoreSelected && !selectedProtected &&
      status?.neural?.runtimeStacks?.find(item => item.id === draft?.runtimeStack);
    if (stack && draft && (draft.neuralMode !== "off" || draft.mfgMode !== "off")) combination.push(formatRuntimeStack(stack, route, draft));
  }
  const frameRoute = usesFramePanel(graphicsRoute) ? graphicsRoute : null;
  useEffect(()=>{
    if (!focusFrameEngine.current || !graphicsRoute || !status?.ok) return;
    const activeRadio = panelRef.current?.querySelector<HTMLButtonElement>('.game-setup [role="radiogroup"] [role="radio"][aria-checked="true"]');
    if (activeRadio) { focusFrameEngine.current = false; activeRadio.focus(); }
  }, [graphicsRoute, status?.ok]);
  useLayoutEffect(() => {
    if (tab !== "graphics" || !focusModel.current || !status?.ok || busy) return;
    const field = panelRef.current?.querySelector<HTMLElement>("[data-model-picker]");
    if (!field) return;
    (field.querySelector<HTMLButtonElement>('[role="combobox"]:not(:disabled)') || field).focus();
    focusModel.current = false;
  }, [tab,status?.ok,busy]);
  const graphicsKey = JSON.stringify([selectedExeKey,graphicsRoute]);
  const graphicsDraft = editorDraft.graphics?.[graphicsKey];
  function selectExecutable(exePath:string) {
    if (!details || sameExecutable(selectedSetup?.exe?.path,exePath)) return;
    const otherSetups = {...editorDraft.otherSetups};
    const routeHasDraft = graphicsDraft || replacement || (encoreSelected &&
      (editorDraft.encore?.[selectedExeKey] || editorDraft.encoreEngines?.[selectedExeKey] !== undefined));
    if (selectedExePath && (setupSelection?.explicitRoute || setupSelection?.previousApi || routeHasDraft)) {
      otherSetups[selectedExeKey] = {...setupSelection,exePath:selectedExePath,route:setupSelection?.route || selectedSetup?.route || ""};
    }
    const key = gamePathKey(exePath,game.dir);
    const saved = otherSetups[key];
    delete otherSetups[key];
    let route = saved?.route ?? setupSelection?.route ?? "";
    if (!saved && route && route !== "encore" && !resolveSetup(details,{exePath,route:""},status?.hardware).selectable.includes(route)) route = "";
    onEdit({otherSetups,setup:{...saved,exePath,route}});
  }
  const currentGraphics = status?.graphicsRoute?.route === graphicsRoute && sameExecutable(status?.graphicsRoute?.exePath,selectedSetup?.exe?.path) ? status?.graphicsRoute : undefined;
  const graphicsValues = {...currentGraphics,...graphicsDraft};
  const intelOptions = [["",t("跟随推荐组合")],...(engineLibrary.data?.packages || [])
    .filter(p=>p.component==="xemfg-intel" && p.present && p.compatibility.gameSelectable).map(p=>[p.id,packageVersionLabel(p)])];
  if (currentGraphics?.intelPackageId && !intelOptions.some(([id])=>id===currentGraphics.intelPackageId))
    intelOptions.push([currentGraphics.intelPackageId,currentGraphics.intelVersion || t("当前安装版本")]);
  const nativeKinds = selectedSetup?.exe?.sm86NativeKinds || [];
  const selectedKinds = graphicsValues.nativeRuntimes || [];
  const milesR3 = graphicsRoute === "sm86-delta" && selectedSetup?.exe?.steamMiles;
  const gameSwitch = graphicsRoute === "xemfg" && selectedSetup?.exe?.hasGameStreamlineFg &&
    selectedSetup.target?.apiLabel === "DirectX 12" && /\bRTX\s*(?:20|30|40|50)\d\d/i.test(gpu?.name || "");
  const sm86Builds = (engineLibrary.data?.runtimePacks || []).filter(p=>p.component===graphicsRoute &&
    (p.id===graphicsRoute || p.id===currentGraphics?.buildId || p.downloaded || engineLibrary.data?.packages.some(local=>local.present &&
      local.component===p.component && local.files?.some(file=>file.sha256===p.sha256))));
  const missingBuild = graphicsRoute?.startsWith("sm86") && graphicsDraft?.buildId && graphicsDraft.buildId!==graphicsRoute &&
    !sm86Builds.some(p=>p.id===graphicsDraft.buildId);
  const missingIntel = frameRoute==="xemfg" && graphicsDraft?.intelPackageId && !intelOptions.some(([id])=>id===graphicsDraft.intelPackageId);
  const missingProvider = (frameRoute==="xemfg" || frameRoute==="xemfg-optiscaler") && graphicsDraft?.mfgPackageId &&
    !selectableEngines(engineLibrary.data,"mfg-universal",true).some(p=>p.id===graphicsDraft.mfgPackageId);
  const unavailableChoice = "所选组件已不可用，请重新选择";
  const graphicsIssue = selectedSetup?.graphicsIssue || ((missingBuild || missingIntel || missingProvider) &&
    (engineLibrary.data ? unavailableChoice : engineLibrary.error || "读取游戏配置…")) || undefined;
  if (missingIntel) intelOptions.push([graphicsDraft!.intelPackageId!,t(unavailableChoice)]);
  const anrNeuralIssue = graphicsRoute === 'anr' && status?.ok
    ? anrNeuralReason(selectedSetup?.exe, status.hardware?.gpu?.architecture?.sm) : null;
  const fixedXeMfg = currentGraphics?.enabled === true && currentGraphics.dynamic === false;
  const nextGraphicsDrafts = (patch:GraphicsRouteSettings, replace = false) => {
    const next = replace ? {...patch} : {...graphicsDraft, ...patch};
    for (const key of ['buildId','mfgPackageId','intelPackageId','srMode','dlssQuality','xessQuality','rrMode'] as const) {
      if (next[key]===undefined || next[key]===currentGraphics?.[key]) delete next[key];
    }
    if (next.intelPackageId==="" && !currentGraphics?.intelPackageId) delete next.intelPackageId;
    if (next.upgradeHost !== undefined && Boolean(next.upgradeHost) === Boolean(currentGraphics?.upgradeHost)) delete next.upgradeHost;
    if (patch.buildId === graphicsRoute) {
      delete next.dlssQuality; delete next.xessQuality; delete next.rrMode;
    }
    if (currentGraphics?.filesPresent && !currentGraphics.error) {
      if (graphicsRoute === "xemfg") {
        // Setting a multiplier also enables fixed mode, even when the stored number matches.
        if (fixedXeMfg && next.multiplier === currentGraphics.multiplier) delete next.multiplier;
        if (next.xeMode === (currentGraphics.xeMode ?? "auto")) delete next.xeMode;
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
    return {...editorDraft.graphics, [graphicsKey]:Object.keys(next).length ? next : undefined};
  };
  const patchGraphics = (patch:GraphicsRouteSettings) => onEdit({graphics:nextGraphicsDrafts(patch)});
  const displayedStatus = status;
  const targetApi = selectedSetup?.target?.api;
  const installedApi = details?.installedApi;
  const installedApiLabel = details?.installedApiLabel;
  const apiChanged = !!selectedSetup?.installed && !!installedApi && !!targetApi &&
    (installedApi !== targetApi || (targetApi === "dxgi" && !!installedApiLabel && selectedSetup.target?.apiLabel !== installedApiLabel));
  // Keep the selected executable across rescans, even when its installation already matches.
  const setupMatchesInstall = selectedSetup?.installed && selectedSetup.route === selectedSetup.installed &&
    (!installedApi || targetApi === installedApi) && !apiChanged;
  const optiBuildChanged = setupMatchesInstall && selectedSetup?.route === "optiscaler" && !!details?.optiscaler?.version &&
    !!details.preferredOptiVersion && details.optiscaler.version !== details.preferredOptiVersion;
  const installedProxy = details?.installedReShadeProxy;
  const selectableProxy = targetApi === "dxgi" || (selectedSetup?.route === "feeder" && ["ddraw","d3d8","d3d9"].includes(targetApi || ""));
  const requiresDxgi = selectedSetup?.target?.apiLabel === "DirectX 12";
  const expectedProxy = requiresDxgi ? "dxgi" : selectedSetup?.exe?.reshadeProxy || "dxgi";
  const proxyChanged = setupMatchesInstall && installedProxy && selectableProxy &&
    ["native","renodx","feeder"].includes(selectedSetup.route) && expectedProxy !== installedProxy;
  const setupPending = !!selectedSetup?.route && !selectedProtected && ((!!setupSelection && !setupMatchesInstall) || apiChanged || !!optiBuildChanged || !!proxyChanged);
  const encoreKey = selectedExeKey;
  const statusExe = status?.encore?.exePath || status?.exePath || details?.exePath;
  const currentEncore = sameExecutable(selectedExePath, statusExe, game.dir) ? status?.encore : undefined;
  const encoreStatus = status ? {...status,encore:currentEncore,neural:targetInspected ? status.neural :
    status.neural && {...status.neural,currentModel:undefined}} : undefined;
  const encoreBase = {...(currentEncore?.installed ? currentEncore.settings : defaultEncore)};
  if (pinnedModel) encoreBase.neuralModelId = pinnedModel.id;
  else if (!currentEncore?.installed) encoreBase.neuralModelId = recommendedNeuralModelId(status?.neural,gpu?.architecture?.sm,true);
  const normalizeEncore = (v: EncoreSettings) => ({
    ...v,
    dlssRenderScale: v.dlssRenderScale || "game",
    dlssCustomScale: v.dlssRenderScale === "custom" ? v.dlssCustomScale : undefined,
    spatialSharpness: Number.isNaN(v.spatialSharpness) ? undefined : v.spatialSharpness,
    nrPass1Placement: v.nrPass1Placement || "inherit",
    nrPass2Placement: v.nrPass2Placement || "inherit",
    nrPass3Placement: v.nrPass3Placement || "inherit",
    nrPass4Placement: v.nrPass4Placement || "inherit",
    runtimeFiles: encoreRuntimeFiles(v),
  });
  const encoreEquals = (a: EncoreSettings, b?: EncoreSettings) =>
    !!b && JSON.stringify(normalizeEncore(a)) === JSON.stringify(normalizeEncore(b));
  const savedEncore = editorDraft.encore?.[encoreKey];
  const encoreDraft = savedEncore && modelChoice && !replacement && savedModel
    ? {...savedEncore,neuralModelId:encoreBase.neuralModelId,neuralMode:savedEncore.neuralMode === "off" ? "off" : neuralModeForModel(encoreBase.neuralModelId)}
    : savedEncore || encoreBase;
  const nextEncoreDrafts = (encore?:EncoreSettings) => ({
    ...editorDraft.encore,
    [encoreKey]: encoreEquals(encoreBase, encore) ? undefined : encore,
  });
  const encorePackageId = editorDraft.encoreEngines?.[encoreKey];
  const installedEncoreEngine = currentEncore?.installed ? currentEncore.engine : undefined;
  const nextReplacement = (modelId:string) => ({...editorDraft.modelReplacements,
    [modelScope]:modelId !== (encoreSelected ? encoreBase.neuralModelId : base?.neuralModelId)
      ? {packageId:savedSelection === null ? undefined : (savedModel || ""),modelId} : undefined});
  function modelRequest(modelId?:string) {
    if (modelId && replacement?.modelId === modelId) {
      if (savedSelection && (!savedModel || pinnedModel?.id === modelId)) return {neuralModelId:modelId};
      return {neuralModelId:modelId,replaceComponentModel:true,expectedComponentModel:replacement.packageId};
    }
    return {neuralModelId:savedModel && pinnedModel ? pinnedModel.id : modelId};
  }
  function modelLabel(id: string) {
    const {pkg,model} = packageModel(id);
    return model?.name || (pkg && [pkg.version, t(pkg.source)].filter(Boolean).join(" · ")) || id;
  }
  const encoreEngine = selectedEngine(engineLibrary.data,'encore',encorePackageId,installedEncoreEngine) || currentEncore?.engine;
  const mfgEngine = selectedEngine(engineLibrary.data,'mfg-universal',editorDraft.mfgPackageId,status?.mfg?.engine);
  const nextMfgAdvanced = (patch: MfgAdvanced, engine: EngineInfo | undefined, reset = editorDraft.resetNeuralTuning, replace = false) => {
    const next = replace ? {...patch} : {...editorDraft.mfgAdvanced, ...patch};
    if (!reset && status?.mfg?.advanced) {
      for (const key of Object.keys(next) as (keyof MfgAdvanced)[]) {
        if (next[key] === status.mfg.advanced[key]) delete next[key];
      }
    }
    if (engine?.capabilities?.diagnosticLogging === false) delete next.diagnosticLogging;
    return next;
  };
  const changeMfgEngine = (mfgPackageId?:string) => {
    const next = selectedEngine(engineLibrary.data,'mfg-universal',mfgPackageId,status?.mfg?.engine);
    onEdit({mfgPackageId,mfgAdvanced:nextMfgAdvanced({},next)});
  };
  const encoreChanged = !encoreEquals(encoreBase, encoreDraft) || encorePackageId !== undefined;
  const advancedChanges = Object.keys(editorDraft.mfgAdvanced || {}).length;
  const resetTuning = singlePassTuning && !!editorDraft.resetNeuralTuning;
  const extraChanges = advancedChanges + Number(editorDraft.mfgPackageId !== undefined) + Number(resetTuning);
  const encoreIssue = selectedSetup?.encoreIssue || currentEncore?.error || (noNvidia && "Encore 首批适配需要识别到 NVIDIA RTX 20 / 30 / 40 / 50 显卡。") || (!status?.ok ? t("读取游戏配置…")
    : encoreSettingsIssue(encoreDraft,encoreStatus || status,selectedSetup?.exe?.hasNativeDlss,encoreEngine,encoreBase));
  const targets = details ? [details, ...(details.exes || [])] : [];
  const antiCheatWarning = targets.some(target => target.antiCheatWarning);
  const antiCheatNames = [...new Set(targets.flatMap(target => target.antiCheatComponents || []))];

  const notifyMissingModel = (modelId?: string, neural = displayedStatus?.neural) => {
    if (!modelId) return;
    const entry = neural?.availableModels?.find((item) => item.id === modelId);
    if (!entry || entry.availableOnDisk || entry.downloadable || neural?.currentModel?.id === modelId) return;
    message(t("所选模型尚未入库，请前往左侧「组件」页导入本地 nvngx_dlssnr.dll。"), "info");
  };

  const patchDraft = (patch: Partial<Draft>, fromBase = false) => {
    const origin = fromBase ? base : savedDraft;
    if (!origin || !base) return;
    const editPatch: Partial<EditorDraft> = {};
    if (patch.neuralModelId && patch.neuralModelId !== origin.neuralModelId) {
      notifyMissingModel(patch.neuralModelId);
      editPatch.modelReplacements = nextReplacement(patch.neuralModelId);
    } else if (fromBase && patch.neuralModelId === base?.neuralModelId && modelChoice) {
      editPatch.modelReplacements = { ...editorDraft.modelReplacements, [modelScope]: undefined };
    }
    if (patch.neuralMode === "off" && editorDraft.resetNeuralTuning) {
      editPatch.resetNeuralTuning = undefined;
    }
    if (Object.keys(editPatch).length) onEdit(editPatch);
    const next = { ...origin, ...patch };
    if (hostStack) {
      next.runtimeStack = origin.runtimeStack;
      next.hdrCompatibility = origin.hdrCompatibility;
    }
    if (selectedProtected && base) {
      next.hdrCompatibility = false;
      next.runtimeStack = base.runtimeStack;
    }
    setDraft(game.dir, Object.fromEntries(changedFields(base, next).map(key => [key, next[key]])));
  };
  const presetRoute = selectedProtected ? "wuwa-proxy" : selectedSetup?.route || "";
  const hostManaged = graphicsRoute === "optifg" || graphicsRoute === "xemfg-optiscaler";
  const gameManagedXeMfg = graphicsRoute === "xemfg" && graphicsDraft?.multiplier == null && !!currentGraphics && !fixedXeMfg;
  const presetSettings:Record<string,unknown> = {components:editorDraft.components};
  const presetModelId = encoreSelected ? (encoreRuntimeFiles(encoreDraft).includes("nr") && encoreDraft.neuralModelId)
    : !graphicsRoute && draft?.neuralModelId;
  const pendingPresetModel = pendingModel ? packageModel(pendingModel).model : undefined;
  const presetReplacesModel = replacement && replacement.modelId === presetModelId &&
    (!pendingModel || pendingPresetModel?.id !== presetModelId);
  const presetModel = (mode:string) => pendingModel && !presetReplacesModel ? {
    neuralModelId:pendingPresetModel?.id, neuralMode:mode !== "off" && pendingPresetModel ? neuralModeForModel(pendingPresetModel.id) : mode,
  } : {};
  if (presetReplacesModel) {
    presetSettings.components = {...editorDraft.components, "dlss-nr":""};
  }
  if (encoreSelected) {
    presetSettings.encore={...encoreDraft,...presetModel(encoreDraft.neuralMode),runtimeFiles:encoreRuntimeFiles(encoreDraft)};
    presetSettings.encorePackageId=encorePackageId ?? installedEncoreEngine?.packageId ?? (installedEncoreEngine?.recommended ? "" : undefined);
  } else if (graphicsRoute) {
    if (!hostManaged && !gameManagedXeMfg) {
      const saved = currentGraphics?.filesPresent && !currentGraphics.error ? currentGraphics : undefined;
      const fallback = graphicsRoute.startsWith("anr") ? 6 : graphicsRoute.startsWith("sm86") ? 4 : 2;
      presetSettings.graphics = {
        multiplier:graphicsDraft?.multiplier ?? (saved?.driverDefault ? 1 : saved?.multiplier) ?? (currentGraphics ? undefined : fallback),
        engine:graphicsDraft?.engine ?? saved?.engine ?? (!currentGraphics && graphicsRoute.startsWith("sm86") ? "DLSS" : undefined),
        sceneCut:graphicsDraft?.sceneCut ?? saved?.sceneCut ?? (!currentGraphics && graphicsRoute.startsWith("anr") ? true : undefined),
        neural:graphicsDraft?.neural ?? saved?.neural ?? (!currentGraphics && graphicsRoute==="anr" ? false : undefined),
        xeMode:gameSwitch ? graphicsValues.xeMode ?? "auto" : undefined,
        nativeRuntimes:graphicsRoute.startsWith("sm86") ? graphicsValues.nativeRuntimes : undefined,
        ...(graphicsRoute.startsWith("sm86") && {buildId:graphicsValues.buildId,srMode:graphicsValues.srMode,
          dlssQuality:graphicsValues.dlssQuality,xessQuality:graphicsValues.xessQuality,rrMode:graphicsValues.rrMode}),
        ...(graphicsRoute==="xemfg" && {mfgPackageId:graphicsValues.mfgPackageId,intelPackageId:graphicsValues.intelPackageId}),
      };
    } else if (graphicsRoute.startsWith("xemfg") && (gameSwitch || graphicsValues.mfgPackageId !== undefined || graphicsValues.intelPackageId !== undefined))
      presetSettings.graphics={mfgPackageId:graphicsValues.mfgPackageId,...(gameSwitch && {xeMode:graphicsValues.xeMode ?? "auto"}),
        ...(graphicsRoute==="xemfg" && {intelPackageId:graphicsValues.intelPackageId})};
  } else if (draft) {
    presetSettings.draft={...draft,...presetModel(draft.neuralMode)};
    presetSettings.resetNeuralTuning=editorDraft.resetNeuralTuning;
    if (selectedProtected) {
      presetSettings.mfgPackageId=editorDraft.mfgPackageId ?? status?.mfg?.engine?.packageId ?? (status?.mfg?.engine?.recommended ? "" : undefined);
      presetSettings.mfgAdvanced=resetTuning ? editorDraft.mfgAdvanced : {...status?.mfg?.advanced,...editorDraft.mfgAdvanced};
    }
  }
  const applyPreset = (settings:Record<string,unknown>, name:string, pinnedModelPackage?:string) => {
    const patch:Partial<EditorDraft>={};
    const presetPin = packageModel(pinnedModelPackage).model;
    let replacingPinnedModel = false;
    if (encoreSelected) {
      if (settings.encore) {
        const saved = settings.encore as Partial<EncoreSettings>;
        const next: EncoreSettings = {...encoreBase,runtimeFiles:undefined,...saved};
        if (selectedSetup?.exe?.hasNativeDlss === false) {
          delete next.dlssRenderScale;
          delete next.dlssCustomScale;
        }
        if (presetPin && encoreRuntimeFiles(next).includes("nr")) {
          next.neuralModelId=presetPin.id;
          if (next.neuralMode !== "off") next.neuralMode=neuralModeForModel(presetPin.id);
        }
        replacingPinnedModel = !!savedModel && next.neuralModelId !== encoreBase.neuralModelId && encoreRuntimeFiles(next).includes("nr");
        patch.encore = nextEncoreDrafts(next);
        patch.modelReplacements = nextReplacement(next.neuralModelId);
      }
      if (typeof settings.encorePackageId==="string") {
        const nextPkg = settings.encorePackageId === "" && installedEncoreEngine?.recommended ? undefined : settings.encorePackageId;
        patch.encoreEngines={...editorDraft.encoreEngines,[encoreKey]:nextPkg};
      }
    } else if (graphicsRoute) {
      if (graphicsRoute!=="optifg" && settings.graphics) patch.graphics=nextGraphicsDrafts(settings.graphics as GraphicsRouteSettings, true);
    } else {
      if (base && settings.draft) {
        const incoming = normalizePresetDraft(settings.draft as Record<string, unknown>,!!pinnedModelPackage);
        if (presetPin) {
          incoming.neuralModelId=presetPin.id;
          if (incoming.neuralMode && incoming.neuralMode !== "off") incoming.neuralMode=neuralModeForModel(presetPin.id);
        }
        replacingPinnedModel = !!savedModel && !!incoming.neuralModelId && incoming.neuralModelId !== base.neuralModelId;
        patchDraft(incoming, true);
      }
      patch.resetNeuralTuning = typeof settings.resetNeuralTuning === "boolean" ? settings.resetNeuralTuning : undefined;
      if (selectedProtected) {
        if (typeof settings.mfgPackageId==="string") {
          patch.mfgPackageId = settings.mfgPackageId === "" && status?.mfg?.engine?.recommended ? undefined : settings.mfgPackageId;
        } else {
          patch.mfgPackageId = undefined;
        }
        const engine = patch.mfgPackageId === undefined ? selectedEngine(engineLibrary.data,'mfg-universal',undefined,status?.mfg?.engine)
          : selectedEngine(engineLibrary.data,'mfg-universal',patch.mfgPackageId,status?.mfg?.engine);
        patch.mfgAdvanced = nextMfgAdvanced((settings.mfgAdvanced || {}) as MfgAdvanced,engine,patch.resetNeuralTuning,settings.mfgAdvanced !== undefined);
      }
    }
    if (settings.components) {
      const choices = settings.components as Record<string,string>;
      patch.components = {...(!settings.componentsComplete && editorDraft.components), ...choices};
      // The graphics confirmation releases this package together with the model change.
      if (replacingPinnedModel && choices["dlss-nr"] === "") delete patch.components["dlss-nr"];
      const componentKeys = Object.keys(patch.components);
      if (componentKeys.length && (settings.componentsComplete || componentKeys.every(key => Object.hasOwn(choices, key))))
        patch.componentPreset = name;
      if (componentKeys.length && tab === "graphics") {
        message(t("预设包含 {0} 项组件版本设置，请在「组件与版本」页预览并应用。", [componentKeys.length]), "info");
      }
    }
    onEdit(patch);
  };
  const refresh = () => {
    invalidateGameInspection(game.dir);
    setRevision((v) => v + 1);
  };
  const runDeployment = async (operation: DeploymentOperation, exe?: string, appliedRoute?: string) => {
    let changesFiles = false;
    const ok = await run(async token => {
      const result = await operation(token);
      if (result.preview) changesFiles = result.preview.rows.some(row => row.action !== "keep") ||
        Boolean(result.preview.externalSteps?.length);
      return result;
    });
    if (ok && changesFiles && exe && appliedRoute) {
      onApplied({dir:game.dir, exe, route:appliedRoute, at:Date.now()});
      setRuntime(null);
    }
    return ok;
  };
  const executeEncore = async () => {
    const exe = selectedSetup?.exe;
    if (!exe || !status?.ok || encoreIssue) return;
    const {neuralMode,neuralModelId,mfgMode,...encore} = encoreDraft;
    const modelReq = encoreRuntimeFiles(encoreDraft).includes("nr") ? modelRequest(neuralModelId) : {neuralModelId};
    if (await runDeployment(token=>getBridge().enhancedApply(game.dir,{
      route:"encore",exePath:exe.path,apiOverride:exe.apiOverride || "auto",neuralMode,...modelReq,mfgMode,encore,encorePackageId,
    },token), exe.path, "encore")) {
      const nextComponents = modelReq.replaceComponentModel && editorDraft.components["dlss-nr"] !== undefined
        ? Object.fromEntries(Object.entries(editorDraft.components).filter(([k]) => k !== "dlss-nr")) : undefined;
      onEdit({setup:null,
        ...(nextComponents !== undefined && {components:nextComponents}),
        modelReplacements:{...editorDraft.modelReplacements,[modelScope]:undefined},
        encore:{...editorDraft.encore,[encoreKey]:undefined},encoreEngines:{...editorDraft.encoreEngines,[encoreKey]:undefined}});
      onClearDirty?.(game.dir);
    }
  };
  const executeGraphics = async () => {
    const exe = selectedSetup?.exe;
    if (!graphicsRoute || !exe || !status?.ok || graphicsIssue || (anrNeuralIssue && graphicsValues.neural)) return;
    let graphics = graphicsDraft;
    if (graphicsRoute === "optifg") graphics = undefined;
    if (graphicsRoute === "xemfg-optiscaler") graphics = {
      ...(graphicsDraft?.upgradeHost && !exe.xeMfgHostCurrent && {upgradeHost:true}),
      ...(graphicsDraft?.mfgPackageId !== undefined && {mfgPackageId:graphicsDraft.mfgPackageId})};
    if (graphicsRoute === "xemfg") {
      graphics = {...(graphicsDraft?.multiplier != null || !currentGraphics ? {multiplier:graphicsDraft?.multiplier ?? 2} : {}),
        ...(graphicsDraft?.intelPackageId !== undefined && {intelPackageId:graphicsDraft.intelPackageId}),
        ...(gameSwitch && graphicsDraft?.xeMode && {xeMode:graphicsDraft.xeMode}),
        ...(graphicsDraft?.mfgPackageId !== undefined && {mfgPackageId:graphicsDraft.mfgPackageId})};
      if (!Object.keys(graphics).length) graphics = undefined;
    }
    if (await runDeployment(token => getBridge().enhancedApply(game.dir,{route:graphicsRoute,exePath:exe.path,
      apiOverride:exe.apiOverride || "auto",graphics},token), exe.path, graphicsRoute)) {
      onEdit({setup:null,graphics:{...editorDraft.graphics,[graphicsKey]:undefined}});
      onClearDirty?.(game.dir);
    }
  };
  type ApplyScope = NonNullable<Parameters<typeof applyPatch>[2]>;
  const requestedModes = (scope:ApplyScope) => {
    if (!base || !draft) return {};
    const config = scope === "changed" && !changes.length && extraChanges ? {resourcePreset:draft.resourcePreset}
      : applyPatch(base,draft,scope,status?.launcherProtected);
    if (scope !== "mfg" && resetTuning) config.neuralMode = draft.neuralMode;
    // Independent edits to a legacy installation keep that module's own stack.
    // Only a joint apply or an edited stack selector reconciles a split receipt.
    if (config.runtimeStack && draft.runtimeStack === base.runtimeStack) {
      const module = config.neuralMode !== undefined && config.mfgMode === undefined ? "neural"
        : config.mfgMode !== undefined && config.neuralMode === undefined ? "mfg" : null;
      if (module) config.runtimeStack = status?.configuredRuntimeStacks?.[module] || config.runtimeStack;
    }
    return config;
  };
  const classicIssue = selectedSetup?.target && !selectedSetup.protectedGame
    ? selectedSetup.target.classicMfgIssue : null;
  const willReplaceSavedModel = Boolean(savedModel && replacement?.packageId === savedModel && replacement.modelId === draft?.neuralModelId);
  const requestedConfig = (scope: ApplyScope) => {
    const requested = requestedModes(scope);
    const config = {
      ...requested,
      exePath: status?.exePath || details?.exePath || undefined,
      ...(status?.launcherProtected && scope !== "neural" && editorDraft.mfgPackageId !== undefined ? {mfgPackageId:editorDraft.mfgPackageId} : {}),
      ...(status?.launcherProtected && scope !== 'mfg' && advancedChanges ? {mfgAdvanced:editorDraft.mfgAdvanced} : {}),
      ...(scope !== 'mfg' && resetTuning ? {resetNeuralTuning:true} : {}),
      ...(requested.neuralModelId && modelRequest(requested.neuralModelId)),
    };
    if (hostStack || selectedProtected) {
      delete config.runtimeStack;
      delete config.hdrCompatibility;
    }
    return config;
  };
  const configIssue = (config:ReturnType<typeof requestedConfig>) => {
    if (selectedSetup?.deploymentIssue) return selectedSetup.deploymentIssue;
    if (standaloneIssue && ((config.neuralMode && config.neuralMode !== "off") || (config.mfgMode && config.mfgMode !== "off"))) return standaloneIssue;
    if (config.neuralMode && config.neuralMode !== "off") {
      if (noNvidia) return neuralGpuReason;
      const nr = displayedStatus?.neural;
      const id = config.neuralModelId ?? draft?.neuralModelId;
      const model = nr?.availableModels?.find(item => item.id === id) ?? (nr?.currentModel?.id === id ? nr?.currentModel : undefined);
      if (model && modelArchitectureLimit(model, displayedStatus?.hardware?.gpu?.architecture?.sm) === "本机显卡不支持")
        return "所选神经渲染模型不支持本机显卡，请选择兼容模型。";
    }
    if (config.mfgMode && config.mfgMode !== "off") return noNvidia ? mfgGpuReason : classicIssue;
    const cleaningStandalone = status?.installedRoute === "wuwa-proxy" && (config.neuralMode === "off" || config.mfgMode === "off");
    if (status?.launcherProtected && !cleaningStandalone && !status.mfg?.engine && !status.mfg?.currentConfig?.installed &&
        base?.mfgMode === "off" && base.neuralMode === "off" && (!config.neuralMode || config.neuralMode === "off") &&
        (config.mfgPackageId !== undefined || config.mfgAdvanced))
      return "请先启用鸣潮独立加载，再应用高级设置或切换加载器版本。";
    return null;
  };
  const applyIssue = (scope:ApplyScope) => {
    try { return configIssue(requestedConfig(scope)); } catch (e) { return errorText(e); }
  };
  const execute = async (scope: ApplyScope = "changed") => {
    if (encoreSelected) { await executeEncore(); return; }
    if (setupPending) {
      message(t("请先预览并应用安装方式，再应用该路线的参数。"), "info");
      return;
    }
    if (!base || !displayedStatus?.ok) return;
    try {
      const config = requestedConfig(scope);
      const issue = configIssue(config);
      if (issue) {
        message(t(issue), "error");
        return;
      }
      if (
        await runDeployment(token => getBridge().enhancedApply(game.dir, config, token), config.exePath, deployedRoute || route)
      ) {
        // Submitted fields now come from the next status read, including shared settings.
        const scoped = scope === "mfg" || scope === "neural";
        const remaining = Object.entries(drafts[game.dir] || {}).filter(([key]) =>
          scoped ? !Object.hasOwn(config, key) : hostStack && (key === "runtimeStack" || key === "hdrCompatibility"));
        setDraft(game.dir, Object.fromEntries(remaining));
        const nextComponents = "replaceComponentModel" in config && config.replaceComponentModel && editorDraft.components["dlss-nr"] !== undefined
          ? Object.fromEntries(Object.entries(editorDraft.components).filter(([k]) => k !== "dlss-nr")) : undefined;
        onEdit({
          ...(scope !== "neural" ? { mfgPackageId: undefined } : {}),
          ...(nextComponents !== undefined ? { components: nextComponents } : {}),
          ...(scope !== "mfg" ? {
            mfgAdvanced: undefined,
            resetNeuralTuning: undefined,
            modelReplacements: { ...editorDraft.modelReplacements, [modelScope]: undefined },
          } : {}),
        });
        if (scope === "both" || scope === "enableBoth" || scope === "changed") onClearDirty?.(game.dir);
      }
    } catch (e) {
      message(errorText(e), "error");
    }
  };
  const previewRecommendedSetup = !details?.installedRoute && !selectedProtected && !setupPending && !changes.length && !extraChanges &&
    !!selectedSetup?.route && selectedSetup.route === selectedSetup.recommended && selectedSetup.selectable.includes(selectedSetup.route);
  const installSetup = async () => {
    if (encoreSelected) { await executeEncore(); return; }
    if (!status?.ok || !selectedSetup || (!setupPending && !previewRecommendedSetup)) return;
    const { exe, route, selectable } = selectedSetup;
    if (!exe || !selectable.includes(route)) return;
    if (await runDeployment(token => getBridge().install(game.dir, exe.path, route, exe.apiOverride || "auto", token), exe.path, route)) {
      onEdit({ setup: null });
      onClearDirty?.(game.dir);
    }
  };
  const revertSetupPreferences = async () => {
    if (undoing) return false;
    setUndoing(true);
    try {
      if (apiChanged && selectedSetup?.exe) {
        const exe = selectedSetup.exe;
        const previous = setupSelection?.previousApi || "auto";
        const effective = renderingApi.resolve(exe,previous);
        const previousMatches = effective.api === installedApi && (!installedApiLabel || effective.label === installedApiLabel);
        const restored = previousMatches ? previous : renderingApi.choices.find(item=>item.api===installedApi && item.label===installedApiLabel)?.value ||
          (installedApi === "dxgi" ? selectedSetup.installed === "native" ? "d3d12" : "d3d11" : installedApi);
        const result = await getBridge().setApiOverride(game.dir,exe.path,restored);
        if (!result.ok) throw Error(result.message || result.code || t("保存失败"));
        if (setupSelection?.previousApi) onEdit({ setup: { ...setupSelection, previousApi: undefined } });
        refresh();
      }
      if (proxyChanged && selectedSetup?.exe && installedProxy) {
        const result = requiresDxgi
          ? await getBridge().setApiOverride(game.dir, selectedSetup.exe.path, selectedSetup.exe.apiLabel === "DirectX 11" ? "auto" : "d3d11")
          : await getBridge().setReshadeProxy(game.dir, selectedSetup.exe.path, installedProxy);
        if (!result.ok) throw Error(result.message || result.code || t("保存失败"));
        refresh();
      }
      if (optiBuildChanged && details?.optiscaler?.version) {
        const restored = await getBridge().setOptiscalerBuild(game.dir,details.optiscaler.version);
        if (restored !== details.optiscaler.version) throw Error(t("保存失败"));
        refresh();
      }
      return true;
    } catch (error) {
      message(errorText(error),"error");
      return false;
    } finally {
      setUndoing(false);
    }
  };
  function setupAfterUndo(): Partial<EditorDraft> {
    const defaultExe = details && resolveSetup(details, null, status?.hardware).exe?.path;
    const key = defaultExe && gamePathKey(defaultExe, game.dir);
    const saved = key && editorDraft.otherSetups?.[key];
    if (!key || !saved) return {setup:null};
    const otherSetups = {...editorDraft.otherSetups};
    delete otherSetups[key];
    return {setup:saved, otherSetups};
  }
  const undoGraphics = async () => {
    if (!(await revertSetupPreferences())) return;
    setDraft(game.dir,undefined);
    onEdit({...setupAfterUndo(),mfgPackageId:undefined,mfgAdvanced:undefined,resetNeuralTuning:undefined,modelReplacements:{...editorDraft.modelReplacements,[modelScope]:undefined}});
  };
  const undoRouteGraphics = async () => {
    if (!(await revertSetupPreferences())) return;
    onEdit({...setupAfterUndo(),graphics:{...editorDraft.graphics,[graphicsKey]:undefined}});
  };
  const undoEncore = async () => {
    if (!(await revertSetupPreferences())) return;
    onEdit({...setupAfterUndo(),modelReplacements:{...editorDraft.modelReplacements,[modelScope]:undefined},
      encore:{...editorDraft.encore,[encoreKey]:undefined},encoreEngines:{...editorDraft.encoreEngines,[encoreKey]:undefined}});
  };
  const clearAfterRestore = () => {
    onApplied(null);
    setDraft(game.dir, undefined);
    onEdit({...emptyEditorDraft, otherSetups:undefined, graphics:undefined, encore:undefined, encoreEngines:undefined,modelReplacements:undefined,
      mfgPackageId:undefined, mfgAdvanced:undefined, resetNeuralTuning:undefined});
    setComponentBar({ canPreview: false, hasRollback: false, overrides: 0 });
    setSavedSelection(null);
    onClearDirty?.(game.dir);
    setRuntime(null);
  };
  const restore = async () => {
    if (!recovery?.canRestore) return;
    if (await run(token => getBridge().restoreGame(game.dir, token))) clearAfterRestore();
  };
  const engineNames:Record<string,string> = {
    nvidia:t("NVIDIA DLSS 帧生成"), anr:"ANR FG B20", "anr-addon":"ANR FG B20 · OptiScaler Add-on",
    ...frameRouteLabels,
    sm86:"Dlssg_for_sm86", "sm86-delta":t(selectedSetup?.exe?.steamMiles ? "Dlssg_for_sm86 · 迈尔斯" : "Dlssg_for_sm86 · 三角洲"),
  };
  const engineName = status?.launcherProtected ? t("鸣潮独立加载器") : t(engineNames[graphicsRoute || "nvidia"]);
  const graphicsBlocked = !!graphicsIssue || !selectedSetup?.exe || !status?.ok || !!(anrNeuralIssue && graphicsValues.neural);
  const graphicsBlockedReason = graphicsBlocked
    ? graphicsIssue ? t(graphicsIssue)
      : !selectedSetup?.exe ? t("先选择安装方式或路线")
        : !status?.ok ? t("读取游戏配置…")
          : anrNeuralIssue && graphicsValues.neural ? t(anrNeuralIssue) : undefined
    : undefined;
  const alternative = graphicsRoute && !frameRoute ? {
    supportedModes: graphicsRoute.startsWith("anr") ? t("2×–6× · 实验性") :
      graphicsValues.engine === "XeSS" ? "XeSS · 2×–4×" : "DLSS · 2×–6×",
    blocked: graphicsBlocked,
    blockedReason: graphicsBlockedReason,
    neuralControl: graphicsRoute === 'anr' && (selectedSetup?.exe?.hasNativeDlss || graphicsValues.neural) && <label className="setup-field">
      <span>{t("同时启用 DLSS 神经渲染")}</span>
      <Select label={t("同时启用 DLSS 神经渲染")} value={String(graphicsValues.neural ?? false)} disabled={!status?.ok || !!(anrNeuralIssue && !graphicsValues.neural)}
        options={[["true",t("开启")],["false",t("关闭")]]} onChange={value=>patchGraphics({neural:value === "true"})}/>
    </label>,
    fields: <>
      {currentGraphics && (!currentGraphics.filesPresent || currentGraphics.error) && <p className="error" role="alert">{t(currentGraphics.error || "配套文件尚不完整")}</p>}
      {graphicsIssue && <p className="error" role="alert">{t(graphicsIssue)}</p>}
      {anrNeuralIssue && <p>{t(anrNeuralIssue)}</p>}
      <p>{graphicsRoute.startsWith('anr') ? t("在游戏中启用 DLSS 帧生成。Insert 可打开 OptiScaler 菜单。")
        : t("在游戏中启用 DLSS 帧生成，重启后读取配置。")}</p>
      <p>{t(graphicsRoute.startsWith('anr') ? "显卡范围：RTX 20 及更新、GTX 16、Radeon RX 5000 及更新、Steam Deck、Intel Arc A/B。" : "显卡范围：GeForce RTX 20、30、40、50 系列。")}</p>
      <div className="setup-fields">
        {graphicsRoute.startsWith('sm86') && <label className="setup-field"><span>{t("sm86 组件版本")}</span>
          <Select label={t("sm86 组件版本")} value={graphicsValues.buildId || graphicsRoute}
            options={[...sm86Builds.map(p=>[p.id,t(p.name)]),...(missingBuild ? [[graphicsValues.buildId!,t(unavailableChoice)]] : [])]} onChange={buildId=>patchGraphics({buildId,
                ...(graphicsValues.srMode && !sm86Modes.srModes(graphicsRoute,buildId).includes(graphicsValues.srMode) && {srMode:"Off"})})}/></label>}
        {graphicsRoute.startsWith('sm86') && <label className="setup-field"><span>{t("超分模式")}</span>
          <Select label={t("超分模式")} value={graphicsValues.srMode || "Off"}
            options={sm86Modes.srModes(graphicsRoute,graphicsValues.buildId).map(mode=>[mode,mode==="Off" ? t("关闭") : mode])}
            onChange={srMode=>patchGraphics({srMode})}/></label>}
        {graphicsRoute.startsWith('sm86') && graphicsValues.buildId && graphicsValues.buildId!==graphicsRoute &&
          <><label className="setup-field"><span>{t("帧生成质量")}</span><Select label={t("帧生成质量")}
            value={(graphicsValues.engine==='XeSS' ? graphicsValues.xessQuality : graphicsValues.dlssQuality) || "Quality"}
            options={[["Quality",t("质量")],["Performance",t("性能")]]} onChange={value=>patchGraphics({
              [graphicsValues.engine==='XeSS' ? 'xessQuality' : 'dlssQuality']:value})}/></label>
          <label className="setup-field"><span>{t("光线重建模式")}</span><Select label={t("光线重建模式")} value={graphicsValues.rrMode || "Off"}
            options={[["Off",t("关闭")],["Mixed",t("混合精度")],["Performance",t("性能")]]} onChange={value=>patchGraphics({rrMode:value as GraphicsRouteSettings['rrMode']})}/>
            <small>{t("光线重建加速需要 RTX 20 / 30 系列和 R580 或更新驱动。")}</small></label></>}
        {graphicsRoute.startsWith('sm86') && <label className="setup-field"><span>{t("补帧算法")}</span>
          <Select label={t("补帧算法")} value={graphicsValues.engine || "DLSS"} options={[["DLSS","DLSS"],["XeSS","XeSS"]]}
            onChange={value=>patchGraphics({engine:value as "DLSS"|"XeSS",...(value === 'XeSS' && (graphicsValues.multiplier || 4) > 4 ? {multiplier:4} : {})})}/></label>}
        <div className="setup-field"><span>{t("倍率上限")}</span>
          <Select label={t("倍率上限")} value={String(graphicsValues.multiplier || (graphicsRoute.startsWith('anr') ? 6 : 4))}
            options={[...(milesR3 ? [1] : []),2,3,4,...(graphicsRoute.startsWith('anr') || graphicsRoute.startsWith('sm86') && graphicsValues.engine !== 'XeSS' ? [5,6] : [])].map(n=>[String(n),n===1 ? t("跟随驱动默认") : n+"×"])}
            onChange={value=>patchGraphics({multiplier:Number(value)})}/>
          {graphicsDraft?.multiplier != null && <PendingSetting
            before={currentGraphics?.driverDefault ? frameModeLabel(1) : currentGraphics?.multiplier != null ? frameModeLabel(currentGraphics.multiplier) : undefined}
            after={frameModeLabel(graphicsDraft.multiplier)}/>}</div>
        {graphicsRoute.startsWith('anr') && <label className="setup-field"><span>{t("切镜保护")}</span>
          <Select label={t("切镜保护")} value={String(graphicsValues.sceneCut ?? true)}
            options={[["true",t("开启")],["false",t("关闭")]]} onChange={value=>patchGraphics({sceneCut:value === "true"})}/></label>}
      </div>
      {milesR3 && <p className="footnote">{t("倍率会同步到 NVIDIA 的《迈尔斯》游戏配置。选择驱动默认或还原部署可恢复原设置。")}</p>}
      {graphicsRoute.startsWith("sm86") && <fieldset className="sm86-runtimes"><legend>{t("更新游戏现有运行库")}</legend>
        {(["sr","rr","fg","streamline"] as NativeRuntimeKind[]).map(kind=>{
          const selected=selectedKinds.includes(kind), available=nativeKinds.includes(kind);
          const labels={sr:"DLSS 超分辨率",rr:"DLSS 光线重建",fg:"DLSS 帧生成",streamline:"Streamline 插件"};
          return <label key={kind}><Checkbox checked={selected} disabled={!available && !selected}
            onChange={checked=>patchGraphics({nativeRuntimes:checked ? [...selectedKinds,kind] : selectedKinds.filter(k=>k!==kind)})}/>
            <span>{t(labels[kind])}</span>{!available && <small>{t("未检测到")}</small>}</label>;
        })}
        <p className="footnote">{t("仅更新当前程序已识别的文件。取消勾选并应用可单独还原这一组。")}</p>
      </fieldset>}
    </>,
  } : undefined;
  const pendingCount = changes.length + extraChanges;
  const hasUnappliedGraphics = !protectedSubtarget && (
    graphicsRoute ? Boolean(setupPending || graphicsDraft)
    : encoreSelected ? Boolean(encoreChanged || setupPending)
    : Boolean(setupPending || pendingCount > 0)
  );
  const previewRoute = hasUnappliedGraphics || selectedSetup?.installed !== selectedSetup?.route;
  const componentPendingCount = Object.keys(editorDraft.components).length;
  const applyDirty = tab === "graphics" && hasUnappliedGraphics;
  const footerDirty = applyDirty || (tab === "components" && componentPendingCount > 0);
  const previewIsPrimary = footerDirty;
  // After "撤销" removes the focused button, hand focus to the action that
  // replaces it instead of dropping focus back to the document body.
  const footerFallbackRef = useRef<HTMLButtonElement>(null);
  const footerActionsRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const [compactFooter, setCompactFooter] = useState(false);
  const footerExe = selectedSetup?.exe?.rel || selectedExePath || "";
  const fileNameAt = Math.max(footerExe.lastIndexOf("/"), footerExe.lastIndexOf("\\")) + 1;
  useLayoutEffect(() => {
    const footer = footerRef.current;
    if (!footer) return;
    const update = () => setCompactFooter(footer.clientWidth <= 720);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(footer);
    return () => observer.disconnect();
  }, []);
  const focusAfterFooterChange = (target: { current: HTMLButtonElement | null }) => {
    requestAnimationFrame(() => requestAnimationFrame(() => target.current?.focus({ preventScroll: true })));
  };
  // Undo can also switch the selected route and replace its entire action set.
  const focusApplyBarAction = () => requestAnimationFrame(() => requestAnimationFrame(() => {
    const actions = footerActionsRef.current;
    const target = actions?.querySelector<HTMLButtonElement>("button.primary:enabled") ||
      actions?.querySelector<HTMLButtonElement>("button:enabled:not([aria-haspopup])") ||
      actions?.querySelector<HTMLButtonElement>("button:enabled");
    target?.focus({ preventScroll: true });
  }));
  const [launchRevision, setLaunchRevision] = useState(0);
  const [launching, setLaunching] = useState(false);
  const appliedAt = lastApply && selectedSetup?.ownsInstall && !retained && !setupPending &&
    lastApply.route === deployedRoute && route === deployedRoute && sameExecutable(lastApply.exe, selectedExePath, game.dir)
    ? lastApply.at : undefined;
  const returnRevision = useWindowReturn(active && (tab === "components" || tab === "runtime" ||
    (tab === "graphics" && !!appliedAt)), operationBusy);
  useEffect(() => {
    if (!active || !appliedAt || tab !== "graphics") return;
    let alive = true;
    let retry: number | undefined;
    // A just-completed apply can encounter the process probe's short-lived
    // cache. Only recheck once if that result predates the confirmed change.
    const inspect = async (allowRetry: boolean) => {
      try {
        const [reading, inv] = await Promise.all([
          getBridge().componentRuntime(game.dir),
          getBridge().componentInventory(game.dir).catch(() => null),
        ]);
        if (!alive) return;
        if (inv?.ok) receiveInventory(inv);
        if (!reading.ok) return;
        if (reading.checkedAt < appliedAt && allowRetry) {
          retry = window.setTimeout(() => void inspect(false), 2500);
        } else {
          setRuntime(current => current && current.checkedAt > reading.checkedAt ? current : reading);
        }
      } catch { /* The diagnostic view retains its manual retry. */ }
    };
    void inspect(true);
    return () => { alive = false; window.clearTimeout(retry); };
  }, [active, appliedAt, game.dir, tab, returnRevision, receiveInventory]);
  async function launchSelectedGame() {
    if (launching) return false;
    setLaunching(true);
    const bridge = getBridge();
    try {
      const targetExe = selectedSetup?.exe?.path || details?.exePath;
      const result = await (bridge.launchGameExe ? bridge.launchGameExe(game.dir, targetExe) : bridge.launchGame(game.dir));
      if (result.ok) {
        setLaunchRevision(v => v + 1);
        return true;
      }
      message(result.message || t("启动失败"), "error");
    } catch (error) {
      message(errorText(error), "error");
    } finally { setLaunching(false); }
    return false;
  }
  const openVerification = (section: "files" | "modules" | "output") => {
    setTab(section === "files" ? "components" : "runtime");
    setVerificationTarget(section);
  };
  const launchButton = (verifyAfterLaunch: boolean) => (
    <button className="launch-button" data-secondary={previewIsPrimary || undefined}
      disabled={!details?.exePath || busy || launching}
      onClick={async () => { if (await launchSelectedGame() && verifyAfterLaunch) openVerification("output"); }}>
      <Play size={14} className="launch-play-icon" fill="currentColor" strokeWidth={0} aria-hidden="true" />
      {t("启动游戏")}
    </button>
  );
  const presetButton = <button disabled={busy || !status?.ok || !presetRoute}
    title={!status?.ok ? t("读取游戏配置…") : !presetRoute ? t("先选择安装方式或路线") : undefined}
    onClick={() => setPresetOpen(true)}>{t("配置预设")}</button>;
  const menuPreset = compactFooter && !protectedSubtarget ? presetButton : null;
  const [componentBar, setComponentBar] = useState<{ canPreview: boolean; blockedReason?: string; hasRollback: boolean; overrides: number }>({
    canPreview: false,
    hasRollback: false,
    overrides: 0,
  });
  const componentActionsRef = useRef<{ preview?: () => void; rollback?: () => void }>({});
  const handleComponentActionState = useCallback((next: ComponentActionState) => {
    componentActionsRef.current = { preview: next.preview, rollback: next.rollback };
    setComponentBar((prev) =>
      prev.canPreview === next.canPreview && prev.blockedReason === next.blockedReason && prev.hasRollback === next.hasRollback && prev.overrides === next.overrides
        ? prev
        : { canPreview: next.canPreview, blockedReason: next.blockedReason, hasRollback: next.hasRollback, overrides: next.overrides },
    );
  }, []);
  const savedOverrideCount = componentBar.overrides || Object.values(savedSelection || {}).filter(Boolean).length;
  const footerStatus = operationBusy ? t("正在处理…") : retained ? t("读取游戏配置…") : tab === "graphics"
    ? graphicsRoute ? t(setupPending || graphicsDraft ? "配置待应用" : "配置已读取") : encoreSelected ? t(encoreChanged || setupPending ? "Encore 配置待应用" : "Encore 配置已读取") : setupPending ? (pendingCount ? t("先应用安装方式，再确认 {0} 项画质与补帧修改", [pendingCount]) : t("安装方式待应用")) : pendingCount
      ? (pendingCount === 1 ? t("1 项待应用修改") : t("{0} 项待应用修改", [pendingCount]))
      : t(status?.ok ? "配置已读取" : error ? "操作未完成" : "读取游戏配置…")
    : tab === "components"
      ? componentPendingCount
        ? t("{0} 项组件版本待应用", [componentPendingCount])
        : componentBar.overrides
          ? t("已指定 {0} 项版本覆盖", [componentBar.overrides])
          : t("版本锁定与恢复由组件记录管理")
      : tab === "checks"
        ? t("基于磁盘文件与当前配置的静态检查及显存估算")
        : t("仅显示当前进程和有效时间内的证据");
  // The parent owns all route drafts. Only the install target and classic settings need the inspected baseline.
  const pendingTarget = setupPending || savedChanges.length > 0 || (!base && Boolean(drafts[game.dir]));
  useEffect(() => {
    if (!status && !details) return;
    onDirtyChange?.(game.dir, pendingTarget);
  }, [game.dir, status, details, pendingTarget, onDirtyChange]);
  const editorBody = (
    <div className="game-detail-body">
      <div className="game-overview">
        <div className="game-detail-top">
          <div className="game-identity">
            <Artwork game={game} layout="banner" large onImageReady={updateTint} />
            <div>
              <div className="game-title-line">
                <h1 title={game.name}>{game.name}</h1>
                <span>{t(launcherLabel(game.launcher))}</span>
              </div>
              <p className="path">
                <span title={game.dir}>{game.dir}</span>
                <button
                  className="icon-button"
                  aria-label={t("复制游戏目录")}
                  title={t("复制路径")}
                  onClick={() => {
                    void getBridge()
                      .copyText(game.dir)
                      .then((done) =>
                        message(done ? t("已复制路径") : t("复制失败"), done ? "ok" : "error"),
                      )
                      .catch((e) => message(errorText(e), "error"));
                  }}
                >
                  <Copy size={13} />
                </button>
              </p>
            </div>
          </div>
          <div className="game-actions">
            {onToggleFavorite && (
              <button
                type="button"
                className="icon-button favorite-button"
                aria-pressed={Boolean(game.favorite)}
                aria-label={t(game.favorite ? "取消收藏" : "收藏置顶")}
                title={t(game.favorite ? "取消收藏" : "收藏置顶")}
                onClick={() => onToggleFavorite(game.dir)}
              >
                <Star size={16} />
              </button>
            )}
            <button
              className="icon-button"
              aria-label={t("打开游戏目录")}
              title={t("打开游戏目录")}
              onClick={() => {
                void getBridge()
                  .open(game.dir)
                  .catch((e) => message(errorText(e), "error"));
              }}
            >
              <FolderOpen />
            </button>
            {launchButton(false)}
          </div>
        </div>
        <div className="installed-strip">
          <span
            title={details?.files
              ?.map((f) => `${f.name} ${f.version || ""}`)
              .join("\n")}
          >
            {t("已检测组件：")}
            {!details
              ? t("读取中…")
              : details.files?.length
                ? t("{0} 个文件", [details.files.length])
                : t("未发现 DLSS 运行库")}
          </span>
          {antiCheatWarning && <button type="button" className="anti-cheat-badge"
            aria-expanded={showAntiCheatNote} aria-controls={`${panelId}-anti-cheat`}
            onClick={() => setShowAntiCheatNote(open => !open)}>
            <ShieldAlert size={13} aria-hidden="true" />
            {t(antiCheatNames.length ? "检测到反作弊" : "反作弊提醒")}
            <ChevronRight size={12} aria-hidden="true" />
          </button>}
          {installedHotkey && <span className="installed-hotkeys" aria-label={t("游戏内快捷键")}>
            <span className="hotkey-chip"><kbd>{installedHotkey[0]}</kbd> {t(installedHotkey[1])}</span>
          </span>}
          <span className="runtime-summary" data-running={runtimeSummary.running || undefined}>
            <i />{runtimeSummary.label}
          </span>
        </div>
        {antiCheatWarning && <div className="game-anti-cheat-note" id={`${panelId}-anti-cheat`} hidden={!showAntiCheatNote}>
          <strong>{t("关于此游戏")}</strong>
          <p>{antiCheatNames.length > 0
            ? t("检测到反作弊组件：{0}。", [antiCheatNames.join(locale() === "en-US" ? ", " : "、")])
            : t("此游戏有反作弊提示。")}{" "}{t("安装第三方 DLL 或叠加层前，请确认该游戏允许使用这些组件。")}</p>
        </div>}
      </div>
      {selectedSetup?.ownsInstall && deployedRoute && selectedExePath && !retained && <DeploymentVerification
        key={selectedExeKey} dir={game.dir} exe={selectedExePath} route={deployedRoute}
        inventory={verifiedInventory} runtime={runtime} appliedAt={appliedAt}
        hotkey={installedHotkey?.[0]} launchAction={launchButton(true)} inDiagnostics={tab === "runtime"}
        onFiles={() => openVerification("files")} onRuntime={openVerification} />}
      <div className="tabs" role="tablist" aria-label={game.name} onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        const tabs = Array.from(e.currentTarget.querySelectorAll("button"));
        const from = tabs.indexOf(e.target as HTMLButtonElement);
        if (from < 0) return;
        e.preventDefault();
        const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1
          : (from + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        tabs[next].focus();
        tabs[next].click();
      }}>
        <div className="tabs-capsule" role="presentation">
          <SlidingPill activeSelector='[role="tab"][aria-selected="true"]' activeKey={verificationTarget ?? tab} dragAxis="horizontal" revealInline />
          {[
            {
              id: "graphics",
              label: t("画质与补帧"),
              icon: SlidersHorizontal,
              dot: pendingCount > 0 || setupPending || graphicsDraft || encoreChanged ? "accent" : undefined,
            },
            {
              id: "components",
              label: t("组件与版本"),
              icon: Package,
              dot: componentPendingCount > 0 || savedOverrideCount > 0 ? "accent" : undefined,
            },
            {
              id: "checks",
              label: t("兼容与显存"),
              icon: ShieldCheck,
              dot: checksWarning ? "warn" : undefined,
            },
            {
              id: "runtime",
              label: t("运行诊断"),
              icon: Activity,
              dot: runtimeSummary.running ? "live" : undefined,
            },
          ].map(({ id, label, icon: Icon, dot }) => (
            <button
              role="tab"
              id={`${panelId}-${id}`}
              aria-controls={panelId}
              tabIndex={tab === id ? 0 : -1}
              aria-selected={tab === id}
              key={id}
              onClick={() => { setFocusFixedModel(false); setVerificationTarget(null); setTab(id); }}
            >
              <Icon size={14} aria-hidden="true" />
              <span>{label}</span>
              {dot && <i className="tab-dot" data-tone={dot} aria-hidden="true" />}
            </button>
          ))}
        </div>
      </div>
      <div ref={panelRef} className="detail-scroll" data-tab={tab} role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${tab}`} tabIndex={0}>
        <div className="game-tab-content">
          {tab === "graphics" && status?.diagnostics?.reshadeEarlyLoad?.needed && (
            <div className="warning-banner early-load-banner" role="alert">
              <div>
                <strong>{t("ReShade 插件加载过晚失败（error 1114）")}</strong>
                <p>
                  {t("上次运行日志显示 {0} 因加载时机过晚未能初始化，可写入 LoadFromDllMain 提前加载修复。", [
                    status.diagnostics.reshadeEarlyLoad.addons.join(", "),
                  ])}
                </p>
              </div>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => {
                  void run((token) => getBridge().reshadeEarlyLoad(game.dir, token));
                }}
              >
                {t("提前加载插件")}
              </button>
            </div>
          )}
          {details && <div hidden={tab !== "graphics"}>
            <GameSetup dir={game.dir} details={details} status={status} busy={busy} componentRevision={refreshToken}
              summaryContext={{setupPending, graphics:graphicsRoute ? graphicsDraft : undefined,
                encore:encoreSelected ? encoreDraft : undefined,
                draft:!graphicsRoute && !encoreSelected && changes.length ? draft : undefined,
                hasOtherDrafts: graphicsRoute ? Boolean(graphicsDraft) : encoreSelected ? encoreChanged : Boolean(changes.length || extraChanges)}}
              selection={setupSelection} onChange={setSetupSelection} onSelectExe={selectExecutable} onViewFrameRoute={selection=>{
                focusFrameEngine.current = true; setSetupSelection(selection);
              }} message={message} onUpdated={refresh} />
          </div>}
          {tab === "graphics" && detailRead?.error && <p className="error" role="alert">
            {t(detailRead.error)} <button onClick={refresh}>{t("重试")}</button>
          </p>}
          {error && (
            <div className="error" role="alert">
              {t(error)}
              <button onClick={refresh}>{t("重试")}</button>
            </div>
          )}
          {loadingPanel && !error && <Loading text={t("读取游戏配置…")} skeleton="table" />}
          {recovery?.error && tab === "graphics" &&
            <p className="error" role="alert">{t(recovery.error)} <button onClick={refresh}>{t("重试")}</button></p>}
          {protectedSubtarget && tab === "graphics" && <p className="error" role="alert">{t("请从鸣潮游戏目录打开独立加载器配置。")}</p>}
          {status?.ok && !protectedSubtarget && tab === "graphics" && route && draft && (
            <fieldset disabled={busy}>
              {encoreSelected ? <EncorePanel value={encoreDraft} baseline={encoreBase} status={encoreStatus || status} engine={encoreEngine} hasNativeDlss={selectedSetup?.exe?.hasNativeDlss} issue={encoreIssue}
                changed={encoreChanged || setupPending || !currentEncore?.installed || !currentEncore.filesPresent || !!currentEncore.error}
                pin={savedModel || modelChanged ? {
                  name: savedSelection === null ? t("尚未读取") : savedModel ? modelLabel(savedModel) : t("跟随推荐组合"),
                  pinned: !!savedModel,
                  pending: modelChanged ? (pendingModel ? modelLabel(pendingModel) : t("跟随推荐组合")) : undefined,
                  onOpen: openModelVersion,
                  onClearPending: () => {
                    const next = { ...editorDraft.components };
                    delete next["dlss-nr"];
                    onEdit({ components: next });
                  },
                  willReplace: !!savedModel && replacement?.packageId === savedModel && replacement.modelId === encoreDraft.neuralModelId && encoreRuntimeFiles(encoreDraft).includes("nr"),
                } : undefined}
                engineControl={<EngineVersion component="encore" library={engineLibrary.data} current={installedEncoreEngine} value={encorePackageId}
                  onChange={value=>onEdit({encoreEngines:{...editorDraft.encoreEngines,[encoreKey]:value}})} onBrowse={onBrowseEngines}
                  error={engineLibrary.error} onRetry={engineLibrary.retry}/>}
                onChange={encore=>{
                  if (encore.neuralModelId !== encoreDraft.neuralModelId) notifyMissingModel(encore.neuralModelId, (encoreStatus || status)?.neural);
                  onEdit({encore:nextEncoreDrafts(encore),
                  ...(encore.neuralModelId !== encoreDraft.neuralModelId && {modelReplacements:nextReplacement(encore.neuralModelId)})});
                }} onApply={()=>void executeEncore()}/> : <>
              {frameRoute ? <FrameGenerationPanel installed={currentGraphics} route={frameRoute} optiFgInputs={selectedSetup?.target?.optiFgInputs}
                nativeMode={gameSwitch ? graphicsValues.xeMode || "auto" : undefined}
                controls={<>{frameRoute!=="optifg" && <EngineVersion component="mfg-universal" xeMfg library={engineLibrary.data}
                  current={currentGraphics?.providerVersion ? {version:currentGraphics.providerVersion,packageId:currentGraphics.mfgPackageId} : undefined}
                  value={graphicsDraft?.mfgPackageId} onChange={mfgPackageId=>patchGraphics({mfgPackageId})}
                  onBrowse={onBrowseEngines} error={engineLibrary.error} onRetry={engineLibrary.retry}/>}
                  {frameRoute==="xemfg" && <label className="setup-field"><span>{t("Intel XeSS 帧生成与 XeLL")}</span>
                    <Select label={t("Intel XeSS 帧生成与 XeLL")} value={graphicsValues.intelPackageId || ""}
                      options={intelOptions}
                      onChange={value=>patchGraphics({intelPackageId:value})}/></label>}
                  {gameSwitch ? <label className="setup-field"><span>{t("XeMFG 接入方式")}</span>
                  <Select label={t("XeMFG 接入方式")} value={graphicsValues.xeMode || "auto"}
                    options={[["auto",t("自动 · 使用游戏内帧生成开关")],["compatibility",t("兼容模式 · 交换链")]]}
                    onChange={value=>patchGraphics({xeMode:value as "auto"|"compatibility"})}/></label> :
                  frameRoute === "xemfg-optiscaler" && selectedSetup?.exe?.xeMfgHostCurrent && !currentGraphics?.upgradeHost ?
                  <p className="footnote">{t("当前宿主已是 1.7.2 配套版本。")}</p> :
                  frameRoute === "xemfg-optiscaler" ? <label className="setup-field"><span><Checkbox checked={!!graphicsValues.upgradeHost}
                    disabled={currentGraphics?.upgradeHost} onChange={upgradeHost=>patchGraphics({upgradeHost})}/> {t("同步更新已识别的 OptiScaler 宿主")}</span>
                    <small>{t("原宿主随部署备份，还原时恢复。")}</small></label> : undefined}</>}
                draftMultiplier={graphicsDraft?.multiplier} issue={graphicsIssue} blocked={graphicsBlocked} blockedReason={graphicsBlockedReason} vulkan={selectedSetup?.target?.api === "vulkan"}
                change={multiplier=>patchGraphics({multiplier})} apply={()=>void executeGraphics()}/> :
                displayedStatus && <GraphicsPanels active={active} onRuntime={setRuntime} gameDir={game.dir} status={displayedStatus}
                exePath={selectedSetup?.exe?.path || displayedStatus.exePath} base={base} draft={graphicsRoute && base ? base : draft} onChange={patchDraft}
                alternative={alternative} selectedEngineName={engineName} advancedDraft={editorDraft.mfgAdvanced}
                noNativeDlss={selectedSetup?.exe?.hasNativeDlss === false && !selectedProtected}
                nrRoute={selectedSetup?.route} setupPending={setupPending} hostStack={hostStack}
                mfgSupported={status.launcherProtected ? !standaloneIssue : !selectedSetup?.target || (supportsMfg(selectedSetup.target) && !selectedSetup.target.classicMfgIssue)}
                mfgIssue={standaloneIssue || selectedSetup?.target?.classicMfgIssue}
                engineControl={status.launcherProtected && <EngineVersion component="mfg-universal" library={engineLibrary.data} current={status.mfg?.engine}
                  value={editorDraft.mfgPackageId} onChange={changeMfgEngine} onBrowse={onBrowseEngines} error={engineLibrary.error} onRetry={engineLibrary.retry}/>}
                neuralAdvanced={status.launcherProtected && <StandaloneTuning value={{...status.mfg?.advanced,...editorDraft.mfgAdvanced}} engine={mfgEngine}
                  resourcePreset={draft.resourcePreset} autoResourceTier={resolveDraftResourceTier(displayedStatus, "auto")}
                  onResourcePresetChange={resourcePreset => patchDraft({ resourcePreset })}
                  onChange={patch=>onEdit({mfgAdvanced:nextMfgAdvanced(patch,mfgEngine)})} enabled={draft.neuralMode!=='off'}
                  onReset={()=>onEdit({resetNeuralTuning:true,mfgAdvanced:undefined})} resetPending={!!editorDraft.resetNeuralTuning}/>}
                onResetTuning={singlePassTuning ? ()=>onEdit({resetNeuralTuning:true}) : undefined} resetPending={resetTuning}
                modelOverrideNote={savedModel || modelChanged ? {
                    pinned: !!savedModel,
                    current: savedSelection === null ? t("尚未读取") : savedModel ? modelLabel(savedModel) : t("跟随推荐组合"),
                    pending: modelChanged ? (pendingModel ? modelLabel(pendingModel) : t("跟随推荐组合")) : undefined,
                    willReplace: willReplaceSavedModel,
                    onOpenComponents: openModelVersion,
                    onClearPending: () => {
                      const next = { ...editorDraft.components };
                      delete next["dlss-nr"];
                      onEdit({ components: next });
                    },
                  } : undefined}
                neuralApplyIssue={applyIssue("neural")} mfgApplyIssue={applyIssue("mfg")}
                onApply={scope => { if (graphicsRoute) void executeGraphics(); else void execute(scope); }} />}
              </>}
            </fieldset>
          )}
          {tab === "graphics" && route && draft && !frameRoute && <p className="footnote">{t("这些是磁盘配置与待应用参数。实际渲染效果和补帧倍率请查看运行诊断。")}</p>}
          {tab === "components" && (
            <GameComponents
              onInventory={receiveInventory}
              focusFixedModel={focusFixedModel}
              combination={combination}
              gpuSm={gpu?.architecture?.sm}
              nvidiaPresent={gpu?.nvidiaPresent}
              manageNeuralInGraphics={!!status?.ok && !graphicsRoute && !encoreSelected && !protectedSubtarget && !noNvidia && !standaloneIssue}
              onOpenGraphics={() => {
                focusModel.current = true;
                setTab("graphics");
              }}
              onBrowse={onBrowseEngines}
              refreshToken={refreshToken + returnRevision}
              active={active}
              recovery={recovery}
              onRefresh={refresh}
              onRestore={clearAfterRestore}
              applyReviewed={(operation, exe) => runDeployment(operation, exe, deployedRoute)}
              pending={editorDraft.components}
              presetName={editorDraft.componentPreset}
              onChange={components => onEdit({ components })}
              onActionState={handleComponentActionState}
              dir={game.dir}
              run={run}
              busy={busy}
              message={message}
            />
          )}
          {tab === "checks" && status?.diagnostics && (
            <DiagnosticsPanel
              diagnostics={status.diagnostics}
              busy={busy}
              onRefresh={refresh}
              onOpenGraphics={() => setTab("graphics")}
              onOpenComponents={() => setTab("components")}
              onFixEarlyLoad={() => {
                void run((token) => getBridge().reshadeEarlyLoad(game.dir, token));
              }}
            />
          )}
          {tab === "checks" && status?.ok && !status.diagnostics && (
            <Empty>{t("当前游戏暂无静态兼容性与显存估算数据。")}</Empty>
          )}
          {tab === "runtime" && (
            <RuntimePanel refreshToken={refreshToken + returnRevision}
              onInventory={receiveInventory}
              active={active}
              dir={game.dir}
              status={status}
              routeLabel={deployedRoute ? t(gameRouteLabels[deployedRoute] || deployedRoute) : details?.ok && status?.ok ? t("尚未部署") : undefined}
              pendingRouteLabel={setupPending && setupSelection?.explicitRoute && route && route !== selectedSetup?.installed ? t(gameRouteLabels[route] || route) : undefined}
              launchRevision={launchRevision}
              auto={runtimeAutoRefresh}
              onAutoChange={onRuntimeAutoRefreshChange}
              onRuntime={setRuntime}
              message={message}
            />
          )}
          {tab === "graphics" && <SessionLog rows={logRows} clear={clearActivity} />}
        </div>
      </div>
    </div>
  );
  const exportDiagnostics = () => {
    void getBridge()
      .saveDiagnostics(game.dir, activity.join("\n"))
      .then((r) => {
        if (r?.ok) message(t("诊断报告已导出"), "ok");
        else if (r?.message) message(r.message, "error");
      })
      .catch((e) => message(errorText(e), "error"));
  };
  return (
    <section className="game-detail" style={tint ? { "--cover-tint": tint } as CSSProperties : undefined}>
      {editorBody}
      <div ref={footerRef} className="apply-bar" data-dirty={footerDirty || undefined} data-compact={compactFooter || undefined}>
        <span
          key={
            tab === "graphics"
              ? `${setupPending}-${pendingCount}-${encoreChanged}`
              : tab === "components"
                ? `components-${componentPendingCount}`
                : tab
          }
          className={tab === "graphics" ? "apply-scope" : undefined}
        >
          <span className={footerDirty && !operationBusy ? "num-flash" : undefined} title={footerStatus}>
            {compactFooter && tab === "graphics" && !busy && !graphicsRoute && !encoreSelected && setupPending && pendingCount
              ? t("{0} 项待应用修改", [pendingCount + 1]) : footerStatus}
          </span>
          {tab === "graphics" && selectedExePath && !retained &&
            <small className="apply-target" title={selectedExePath}>
              <bdi data-copyable>{fileNameAt > 0 && <span className="apply-exe-dir">{footerExe.slice(0, fileNameAt)}</span>}<span className="apply-exe-name">{footerExe.slice(fileNameAt)}</span></bdi>
              <span>{selectedSetup?.target?.apiLabel || t("API 待确认")}</span>
            </small>}
        </span>
        <div ref={footerActionsRef}>
          {tab === "graphics" && !protectedSubtarget && !compactFooter && presetButton}
          {tab === "graphics" && protectedSubtarget ? (
            <>
              <span className="apply-blocked">{t("当前程序与已部署目标不一致，请重新检测或恢复。")}</span>
              <button className="primary" disabled={busy} onClick={refresh}>{t("重新检测文件")}</button>
              <ActionMenu>
                <button className="danger" disabled={busy || !recovery?.canRestore} onClick={()=>void restore()}>{t("一键卸载并恢复")}</button>
              </ActionMenu>
            </>
          ) : tab === "graphics" && graphicsRoute ? (
            <>
              {hasUnappliedGraphics && (
                <button disabled={busy} onClick={() => {
                  void undoRouteGraphics().finally(focusApplyBarAction);
                }}>{t("撤销")}</button>
              )}
              {previewRoute ? (
                <button className="primary" title={graphicsBlockedReason} disabled={busy || graphicsBlocked}
                  onClick={()=>void executeGraphics()}>{t("预览并应用")}</button>
              ) : (
                <button className="primary" disabled={busy}
                  title={!status?.ok ? t("读取游戏配置…") : undefined} onClick={refresh}>{t("重新检测文件")}</button>
              )}
              <ActionMenu>
                {menuPreset}
                {previewRoute ? <button disabled={busy} onClick={refresh}>{t("重新检测文件")}</button> :
                  <button disabled={busy || graphicsBlocked} title={graphicsBlockedReason} onClick={()=>void executeGraphics()}>{t("重新应用当前配置")}</button>}
                <button className="danger" disabled={busy || !recovery?.canRestore} onClick={()=>void restore()}>{t("一键卸载并恢复")}</button>
              </ActionMenu>
            </>
          ) : tab === "graphics" && encoreSelected ? (
            <>
              {hasUnappliedGraphics && (
                <button disabled={busy} onClick={() => {
                  void undoEncore().finally(focusApplyBarAction);
                }}>{t("撤销")}</button>
              )}
              {previewRoute ? (
                <button className="primary" title={encoreIssue ? t(encoreIssue) : undefined} disabled={busy || !status?.ok || !!encoreIssue}
                  onClick={()=>void executeEncore()}>{t("预览并应用")}</button>
              ) : (
                <button className="primary" disabled={busy}
                  title={!status?.ok ? t("读取游戏配置…") : undefined} onClick={refresh}>{t("重新检测文件")}</button>
              )}
              <ActionMenu>
                {menuPreset}
                {previewRoute ? <button disabled={busy} onClick={refresh}>{t("重新检测文件")}</button> :
                  <button disabled={busy || !status?.ok || !!encoreIssue} onClick={()=>void executeEncore()}>{t("重新应用当前配置")}</button>}
                <button className="danger" disabled={busy || !recovery?.canRestore} onClick={()=>void restore()}>{t("一键卸载并恢复")}</button>
              </ActionMenu>
            </>
          ) : tab === "graphics" ? (
            <GraphicsActions draft={route ? draft : null} status={displayedStatus} configured={Boolean(selectedSetup?.installed)}
              changed={!!changes.length || !!extraChanges || setupPending} busy={busy}
              setupAction={setupPending || previewRecommendedSetup ? installSetup : undefined}
              setupBlocked={!selectedSetup?.selectable.includes(selectedSetup.route) || !status?.ok}
              setupBlockedReason={(selectedSetup?.routeIssues.get(selectedSetup.route) || selectedSetup?.deploymentIssue) ?? undefined}
              applyIssue={applyIssue}
              canRestore={!!recovery?.canRestore} undo={() => { void undoGraphics().finally(focusApplyBarAction); }}
              apply={execute} restore={restore} rescan={refresh} menuPreset={menuPreset} />
          ) : tab === "components" ? (
            <>
              {componentPendingCount > 0 && (
                <button disabled={busy} onClick={() => { onEdit({ components: {} }); focusAfterFooterChange(footerFallbackRef); }}>{t("撤销草稿")}</button>
              )}
              <button className={componentPendingCount > 0 ? "primary" : undefined}
                disabled={busy || !componentBar.canPreview}
                title={busy ? t("正在处理…") : !componentBar.canPreview ? (componentBar.blockedReason || (!componentPendingCount && !componentBar.overrides ? t("当前没有可预览的版本变更") : t("当前组件版本选择不可用，请检查标记项"))) : undefined}
                onClick={() => componentActionsRef.current.preview?.()}>{t("预览版本变更")}</button>
              <ActionMenu triggerRef={node => { footerFallbackRef.current = node; }}>
                {componentBar.hasRollback && (
                  <button disabled={busy} onClick={() => componentActionsRef.current.rollback?.()}>{t("回滚上次组件更新")}</button>
                )}
                <button disabled={busy} onClick={exportDiagnostics}>{t("导出诊断报告")}</button>
              </ActionMenu>
            </>
          ) : (
            <button ref={footerFallbackRef} disabled={busy} onClick={exportDiagnostics}>
              {t("导出诊断报告")}
            </button>
          )}
        </div>
      </div>
      {presetOpen && <PresetManager dir={game.dir} gameName={game.name} route={presetRoute} current={presetSettings} gameManaged={hostManaged || gameManagedXeMfg}
        onUndoComponents={id=>{
          setPresetOpen(false);
          void runDeployment(token=>getBridge().libraryRollback(game.dir,id,token), details?.exePath, deployedRoute).then(ok=>{
            if (ok) {
              onEdit({ components: {} });
              onClearDirty?.(game.dir);
            }
          });
        }}
        onApply={applyPreset} onClose={()=>setPresetOpen(false)} message={message}/>}
    </section>
  );
}
function useRuntimeSummary(runtime: Runtime | null) {
  const checkedAt = runtime?.checkedAt;
  const [expiredAt, setExpiredAt] = useState<number>();
  useEffect(() => {
    if (!checkedAt || !freshVerificationSample(checkedAt, Date.now())) return;
    const expiresAt = checkedAt + VERIFICATION_FRESH_MS + 1;
    const update = () => { if (Date.now() >= expiresAt) setExpiredAt(checkedAt); };
    const timer = setTimeout(update, Math.max(0, expiresAt - Date.now()));
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [checkedAt]);
  const stale = !!runtime && (checkedAt === expiredAt || !freshVerificationSample(checkedAt, Date.now()));
  const running = !stale && runtime?.processState === "running";
  return {running, label: t(!runtime ? "运行状态未检测" : stale ? "运行记录已过期" : running ? "游戏运行中" : runtime.nr.label)};
}
type ComponentActionState = {
  canPreview: boolean;
  blockedReason?: string;
  hasRollback: boolean;
  overrides: number;
  preview: () => void;
  rollback?: () => void;
};
function GameComponents({
  onInventory,
  combination, gpuSm, nvidiaPresent, manageNeuralInGraphics = false, focusFixedModel, onOpenGraphics, onBrowse,
  refreshToken,
  active,
  recovery,
  onRefresh,
  onRestore,
  applyReviewed,
  dir,
  run,
  busy,
  message,
  pending,
  presetName,
  onChange,
  onActionState,
}: {
  active: boolean;
  combination: string[];
  gpuSm?: string | null;
  nvidiaPresent?: boolean | null;
  manageNeuralInGraphics?: boolean;
  focusFixedModel?: boolean;
  onOpenGraphics?: () => void;
  onBrowse: () => void;
  refreshToken: number;
  recovery: ReturnType<typeof useRestoreStatus>;
  onRefresh: () => void;
  onRestore: () => void;
  applyReviewed: (operation: DeploymentOperation, exe?: string) => Promise<boolean>;
  dir: string;
  run: Run;
  busy: boolean;
  message: MessageFn;
  pending: Record<string, string>;
  presetName?: string;
  onChange: (pending: Record<string, string>) => void;
  onActionState?: (state: ComponentActionState) => void;
  onInventory: (value: Inventory | null) => void;
}) {
  const [rev, setRev] = useState(0);
  const [locking, setLocking] = useState(false);
  const request = useMemo(() => ({ dir, rev, active, refreshToken }), [dir, rev, active, refreshToken]);
  const [read, setRead] = useState<{ request: typeof request; library?: Library; error?: string }>();
  const library = read?.library;
  const current = active && read?.request === request;
  const error = current && read?.error;
  useEffect(() => {
    if (!request.active) return;
    let alive = true;
    getBridge().libraryComponents(request.dir)
      .then((l) => {
        if (alive) {
          if (!l.ok || !l.inventory?.ok)
            throw Error(l.message || l.inventory?.message || t("组件读取失败"));
          setRead({ request, library: l });
          onInventory(l.inventory);
        }
      })
      .catch((e) => {
        if (alive) {
          setRead({ request, error: errorText(e) });
          onInventory(null);
        }
      });
    return () => {
      alive = false;
    };
  }, [request, onInventory]);
  const inventory = library?.inventory;
  const saved = library?.profile?.selected || {};
  const selection = useMemo(
    () => Object.fromEntries(Object.entries({ ...saved, ...pending }).filter(([, value]) => value)),
    [saved, pending],
  );
  const refresh = useCallback(() => setRev((v) => v + 1), []);
  const refreshAll = () => {
    onRefresh();
    refresh();
  };
  const previewSelection = useMemo(
    () => (presetName ? Object.fromEntries(Object.entries(pending).filter(([, id]) => id)) : selection),
    [presetName, pending, selection],
  );
  const canPreview = useMemo(
    () => current && canPreviewComponentSelection(library, inventory?.rows, previewSelection, gpuSm, nvidiaPresent),
    [current, library, inventory?.rows, previewSelection, gpuSm, nvidiaPresent],
  );
  const previewBlockedReason = useMemo(() => {
    if (!current || canPreview) return undefined;
    if (!Object.keys(pending).length && !Object.keys(saved).length) return t("当前没有可预览的版本变更");
    return t("存在不可用的组件版本选择（对应文件未部署或包不在组件库），请先改回「跟随推荐组合」");
  }, [current, canPreview, pending, saved]);
  const triggerPreview = useCallback(() => {
    if (!canPreview) return;
    void applyReviewed(token => getBridge().libraryApply(dir, token, pending, "patch", presetName), inventory?.exePath).then(ok => {
      if (ok) onChange({});
    });
  }, [canPreview, dir, pending, presetName, onChange, inventory, applyReviewed]);
  const rollbackId = current ? library?.rollback?.id : undefined;
  const triggerRollback = useMemo(
    () =>
      rollbackId
        ? () => {
            void applyReviewed(token => getBridge().libraryRollback(dir, rollbackId, token), inventory?.exePath).then(ok => {
              if (ok) onChange({});
            });
          }
        : undefined,
    [dir, rollbackId, onChange, inventory, applyReviewed],
  );
  const overrides = Object.keys(saved).length;
  useLayoutEffect(() => {
    onActionState?.({
      canPreview,
      blockedReason: previewBlockedReason,
      hasRollback: Boolean(rollbackId),
      overrides,
      preview: triggerPreview,
      rollback: triggerRollback,
    });
  }, [onActionState, canPreview, previewBlockedReason, rollbackId, overrides, triggerPreview, triggerRollback]);
  const restoreRow = (
    <div className="restore-row" data-has-backup={recovery?.canRestore || undefined}>
      {recovery?.error ? <span className="error" role="alert">
        {t("无法读取备份状态")} · {t(recovery.error)} <button onClick={onRefresh}>{t("重试")}</button>
      </span> : <span className="muted">
        {!recovery ? t("正在检查备份…") : recovery.canRestore
          ? t("使用游戏目录中的原始备份恢复文件。") : t("未检测到可恢复的原始备份文件。")}
      </span>}
      <button
        className="danger"
        disabled={busy || !recovery?.canRestore}
        onClick={() => {
          void run((token) => getBridge().restoreGame(dir, token)).then((ok) => {
            if (ok) onRestore();
          });
        }}
      >
        {t("恢复原始文件")}
      </button>
    </div>
  );
  if (error || !inventory || !library) {
    const state = error ? (
      <div className="error">
        {t(error)}
        <button onClick={refreshAll}>{t("重试")}</button>
      </div>
    ) : <Loading text={t("读取组件与版本记录…")} skeleton="table" />;
    return <>{state}{restoreRow}</>;
  }
  const lockIssues = inventory.rows.filter(row => row.lockState === "drift").length;
  const presentCount = inventory.rows.filter(row => row.present).length;
  const missingCount = inventory.rows.length - presentCount;
  const pendingUpdates = Object.keys(pending).length;
  const nativeNeuralRows = inventory.rows.filter(row => row.present && row.nativeNeural);
  return (
    <div className="tab-panel-body">
      <div className="section-toolbar">
        <h2 data-verification-target="files">{t("已安装组件与文件")}</h2>
        <ActionMenu><button disabled={busy} onClick={refreshAll}>{t("重新检测文件")}</button></ActionMenu>
      </div>
      {inventory.rows.length > 0 && (
        <div className="component-summary-strip">
          <span className="diag-context-chip">{t("已检测文件")} · <strong>{presentCount}</strong></span>
          {pendingUpdates > 0 && (
            <span className="diag-context-chip" data-tone="ok">{t("待应用版本变更")} · <strong>{pendingUpdates}</strong></span>
          )}
          {lockIssues > 0 && (
            <span className="diag-context-chip" data-tone="warn">{t("偏离锁定")} · <strong>{lockIssues}</strong></span>
          )}
          {missingCount > 0 && (
            <span className="diag-context-chip" data-tone="danger">{t("缺失文件")} · <strong>{missingCount}</strong></span>
          )}
        </div>
      )}
      {nativeNeuralRows.length > 0 && (
        <details className="advanced">
          <summary><ChevronRight size={16} />{t("检测到游戏原生神经渲染组件")}</summary>
          <div className="native-neural-list">
            {nativeNeuralRows.map(row => <div className="path" key={row.rel}>{row.rel}</div>)}
          </div>
        </details>
      )}
      <div className="settings-table">
        <Row
          label={
            inventory.lock
              ? inventory.lock.at
                ? t("当前组合已锁定 · {0}", [dateTime(inventory.lock.at)])
                : t("当前组合已锁定")
              : t("版本未锁定")
          }
          hint={
            lockIssues
              ? t("检测到 {0} 项文件偏离锁定或缺失，建议核对下方状态", [lockIssues])
              : t("锁定后，管理器会阻止组件文件被替换")
          }
        >
          <button
            disabled={busy || locking || (!inventory.lock && !inventory.rows.some(row => row.present))}
            onClick={() => {
              if (locking) return;
              setLocking(true);
              void getBridge()
                .componentLock(dir, !inventory.lock)
                .then((r) => {
                  if (!r.ok) throw Error(r.message);
                  refresh();
                })
                .catch((e) => message(errorText(e), "error"))
                .finally(() => setLocking(false));
            }}
          >
            <LockKeyhole size={16} />
            {inventory.lock ? t("解除锁定") : t("锁定当前组合")}
          </button>
        </Row>
      </div>
      {inventory.rows.length ? (
        <InstalledFiles key={dir} dir={dir} rows={inventory.rows} packages={library.packages} selection={selection} message={message} />
      ) : (
        <Empty>{t("尚未安装受管理的组件。")}</Empty>
      )}
      <GameComponentVersions library={library} rows={inventory.rows} selection={selection} pending={pending}
        combination={combination} gpuSm={gpuSm} nvidiaPresent={nvidiaPresent} manageNeuralInGraphics={manageNeuralInGraphics}
        focusFixedModel={focusFixedModel} onOpenGraphics={onOpenGraphics} busy={busy || !current} onChange={onChange}
        onBrowse={onBrowse}/>
      {restoreRow}
    </div>
  );
}
const PIPELINE_GROUPS: { label: string; routes: string[]; files: string[]; ownsProxies?: boolean }[] = [
  { label: "神经渲染", routes: ["native", "renodx", "feeder", "wuwa-proxy"], files: ["nvngx_dlssnr.dll", "renodx-dlss5.addon64"] },
  { label: "帧生成", routes: ["native", "renodx", "wuwa-proxy", "anr", "anr-addon"], files: ["nvngx_dlssg.dll", "renodx-mfgunlock.addon64", "MFGUnlocker.dll", "dlssg_for_sm86.addon64"] },
  { label: "RTX Encore", routes: ["encore"], ownsProxies: true, files: ["rtx-encore.dll"] },
  { label: "XeMFG / OptiScaler", routes: ["optiscaler", "optifg", "xemfg", "xemfg-optiscaler", "anr", "anr-addon"], ownsProxies: true, files: ["OptiScaler.dll", "OptiScaler.asi", "libxess_fg.dll", "libxell.dll", "amd_fidelityfx_dx12.dll", "amd_fidelityfx_vk.dll"] },
  { label: "老游戏管线", routes: ["feeder"], ownsProxies: true, files: ["dlss5-feed.addon64", "dlss5-feed.addon32", "dlss5-feed-host64.exe", "DLSS5_Feed.fx"] },
  { label: "叠加层与宿主", routes: ["native", "renodx", "feeder"], files: ["ReShade64.dll", "ReShade32.dll", "dlss5-lab-overlay.addon64", "dlss5-zh-cn.addon64", "dlss5-zh-cn.addon32"] },
  { label: "DLSS 与 Streamline", routes: ["native", "renodx", "sm86", "sm86-delta"], files: ["nvngx_dlss.dll", "nvngx_dlssd.dll", "sl.interposer.dll", "sl.common.dll", "sl.dlss.dll", "sl.dlss_g.dll", "sl.reflex.dll"] },
];
const GRAPHICS_MODULE_RE = /^(?:version|dinput8|winmm|dxgi|opengl32|ddraw|d3d\d+(?:on\d+)?r?)\.dll$|^sl\.|\.addon(?:32|64)?$|nvngx|dlss|streamline|reshade|encore|optiscaler|xess|xell|xefx|fidelityfx|fsr|mfg|renodx|vulkan|nvapi|amdxc/i;
const baseName = (row: { name?: string; rel?: string }) =>
  (row.rel || row.name || "").split(/[\\/]/).pop() || "";
function buildPipelineGroups(rows: Inventory["rows"], status?: Status) {
  const activeRoute =
    status?.graphicsRoute?.route ||
    status?.installedRoute ||
    (status?.encore?.installed ? "encore" : "");
  const groups = PIPELINE_GROUPS.map(def => ({ ...def, present: [] as Inventory["rows"] }));
  const extra: Inventory["rows"] = [];
  const nativeNeural: Inventory["rows"] = [];
  for (const row of rows) {
    if (!row.present) continue;
    if (row.nativeNeural) { nativeNeural.push(row); continue; }
    const name = baseName(row).toLowerCase();
    const group = groups.find(def => def.files.some(file => file.toLowerCase() === name) ||
      (def.ownsProxies && row.proxyRoute && def.routes.includes(row.proxyRoute)));
    (group ? group.present : extra).push(row);
  }
  const result = groups.filter(group => group.present.length || group.routes.includes(activeRoute))
    .map(({label, present}) => ({label, present}));
  if (nativeNeural.length) result.unshift({ label: "游戏原生神经渲染组件", present: nativeNeural });
  if (extra.length) result.push({ label: "其他检测到的文件", present: extra });
  return result;
}
const frameDiskInfo:Record<keyof typeof frameRouteLabels, [string,string]> = {
  optifg:["OptiFG 磁盘配置","这些值来自 OptiScaler 配置文件。实际补帧效果请在游戏内查看。"],
  xemfg:["XeMFG 磁盘配置","这些值来自 XeMFG 配置文件。当前没有 XeMFG 专用的实时帧率或倍率读数。"],
  "xemfg-optiscaler":["XeMFG 磁盘配置","插件和宿主来自游戏目录。实际补帧倍率请在游戏内的 OptiScaler 菜单中查看。"],
};

function splitModulePath(fullPath: string): [string, string] {
  const index = Math.max(fullPath.lastIndexOf("\\"), fullPath.lastIndexOf("/"));
  if (index < 0) return ["", fullPath];
  return [fullPath.slice(0, index + 1), fullPath.slice(index + 1)];
}

function RuntimePanel({
  onInventory,
  refreshToken,
  dir,
  status,
  routeLabel,
  pendingRouteLabel,
  launchRevision,
  auto,
  onAutoChange,
  onRuntime,
  message,
  active,
}: {
  dir: string;
  refreshToken: number;
  status?: Status;
  routeLabel?: string;
  pendingRouteLabel?: string;
  launchRevision: number;
  auto: boolean;
  onAutoChange: (auto: boolean) => void;
  onRuntime: (r: Runtime | null) => void;
  onInventory: (value: Inventory | null) => void;
  message: MessageFn;
  active: boolean;
}) {
  const [result, setResult] = useState<Runtime | null>(null),
    [busy, setBusy] = useState(false),
    [now, setNow] = useState(Date.now()),
    [inv, setInv] = useState<Inventory | null>(null),
    [moduleQuery, setModuleQuery] = useState(""),
    [graphicsOnly, setGraphicsOnly] = useState(false),
    [copiedKey, setCopiedKey] = useState("");
  const probeRef = useRef<() => void>(() => {});
  const moduleSearchRef = useRef<HTMLInputElement>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (copyTimer.current) window.clearTimeout(copyTimer.current); }, []);
  const copySnippet = (key: string, text: string, okMsg: string) => {
    void getBridge()
      .copyText(text)
      .then((done) => {
        if (done) {
          setCopiedKey(key);
          if (copyTimer.current) window.clearTimeout(copyTimer.current);
          copyTimer.current = window.setTimeout(() => setCopiedKey(""), 1600);
        }
        message(done ? okMsg : t("复制失败"), done ? "ok" : "error");
      })
      .catch((e) => message(errorText(e), "error"));
  };
  useEffect(() => {
    if (!active) return;
    let alive = true;
    setInv(null);
    getBridge()
      .componentInventory(dir)
      .then((i) => {
        if (alive) { setInv(i.ok ? i : null); onInventory(i.ok ? i : null); }
      })
      .catch(() => {
        if (alive) { setInv(null); onInventory(null); }
      });
    return () => {
      alive = false;
    };
  }, [dir, active, refreshToken, onInventory]);
  useEffect(() => {
    if (!active) {
      setBusy(false);
      return;
    }
    let alive = true,
      inFlight = false;
    const probe = async () => {
      if (inFlight) return;
      if (windowHidden()) {
        if (alive) setBusy(false);
        return;
      }
      inFlight = true;
      setBusy(true);
      try {
        const r = await getBridge().componentRuntime(dir);
        if (alive) {
          if (!r.ok) throw Error(r.message || t("检测失败"));
          setResult(r);
          setNow(Date.now());
          onRuntime(r);
        }
      } catch (e) {
        if (alive) {
          setResult(null);
          onRuntime(null);
          message(errorText(e), "error");
        }
      } finally {
        inFlight = false;
        if (alive) setBusy(false);
      }
    };
    probeRef.current = probe;
    void probe();
    return () => {
      alive = false;
      setBusy(false);
      probeRef.current = () => {};
    };
  }, [dir, active, message, onRuntime, refreshToken, launchRevision]);
  const pollDelay = result?.processState === "stopped" ? 20000 : 5000;
  useEffect(() => {
    if (!active || !auto) return;
    const timer = setInterval(() => probeRef.current(), pollDelay);
    return () => clearInterval(timer);
  }, [active, auto, pollDelay]);
  useEffect(() => {
    if (!active || !result) return;
    const update = () => setNow(Date.now());
    const timers = [...new Set([result.checkedAt, result.nr.at, result.mfg.at, result.mfg.fpsAt, result.standalone?.at])].flatMap(at => {
      const expires = (at || 0) + VERIFICATION_FRESH_MS + 1 - Date.now();
      return expires > 0 ? [setTimeout(update, expires)] : [];
    });
    const freshnessTick = result.processState === "running" ? setInterval(update, 5000) : undefined;
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      timers.forEach(clearTimeout);
      if (freshnessTick) clearInterval(freshnessTick);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [active, result]);
  const pipelineGroups = useMemo(
    () => (inv?.rows?.length ? buildPipelineGroups(inv.rows, status) : []),
    [inv?.rows, status],
  );
  const presentPipelineCount = useMemo(
    () => (inv?.rows ? inv.rows.filter((r) => r.present).length : 0),
    [inv?.rows],
  );
  const freshProcessSample = freshVerificationSample(result?.checkedAt, now);
  const liveProcess = freshProcessSample && result?.processState === "running";
  const modules = result?.modules;
  const moduleIndex = useMemo(() => {
    const paths = new Set<string>();
    const unverifiedNames = new Set<string>();
    if (liveProcess) {
      for (const module of modules || []) {
        if (/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(module.path || "")) {
          paths.add(gamePathKey(module.path));
        } else {
          const name = module.name || baseName({rel: module.path});
          if (name) unverifiedNames.add(gamePathKey(name, dir));
        }
      }
    }
    return {paths, unverifiedNames};
  }, [liveProcess, modules, dir]);
  function isLoadedFile(row: Inventory["rows"][number]) {
    return moduleIndex.paths.has(inventoryPath(dir, row));
  }
  const filteredModules = useMemo(() => {
    const list = result?.modules || [];
    const q = moduleQuery.trim().toLowerCase();
    return list.filter((m) => {
      if (graphicsOnly && !GRAPHICS_MODULE_RE.test(m.name || baseName({rel: m.path}))) return false;
      if (q && !(m.path || "").toLowerCase().includes(q) && !(m.name || "").toLowerCase().includes(q)) return false;
      return true;
    });
  }, [result?.modules, moduleQuery, graphicsOnly]);
  const item = (keyId: string, name: string, data: RuntimeItem) => {
    const ageMs = data.at ? Math.max(0, now - data.at) : null;
    const stale = !freshProcessSample || (ageMs != null && ageMs > VERIFICATION_FRESH_MS);
    const aging = ageMs != null && !stale && ageMs >= 20000;
    const tone = stale
      ? "muted"
      : data.state === "active"
        ? "ok"
        : data.state === "error"
          ? "danger"
          : data.state === "pending" || data.state === "waiting" || data.state === "limited"
            ? "warn"
            : "muted";
    const freshFps = !stale && (!data.fpsAt || now - data.fpsAt <= VERIFICATION_FRESH_MS) &&
      data.sourceFps !== undefined && data.reportedOutputFps !== undefined;
    const fpsRatio = freshFps && data.sourceFps! > 0 && data.reportedOutputFps! > 0
      ? data.reportedOutputFps! / data.sourceFps! : null;
    const hasKpi = data.requestedMode === "dynamic" || Boolean(data.requestedMultiplier) || freshFps;
    const freshnessText = ageMs == null
      ? null
      : stale
        ? t("记录已超过 30 秒")
        : ageMs < 5000
          ? t("刚刚更新")
          : t("{0} 秒前更新", [Math.floor(ageMs / 1000)]);
    const evidenceCopied = copiedKey === `ev:${keyId}`;
    return (
      <section className="runtime-card" data-tone={tone} data-aging={aging || undefined}>
        <div className="runtime-card-head">
          <h2>{name}</h2>
          <strong
            className="runtime-state-pill"
            data-tone={tone}
            data-live={(!stale && data.state === "active") || undefined}
          >
            {stale ? t("运行记录已过期") : t(data.label)}
          </strong>
        </div>
        <p data-copyable={!stale && data.state === "error"}>
          {stale ? t("超过 30 秒没有新遥测，请刷新检测。") : t(data.detail)}
        </p>
        {hasKpi && (
          <div className="runtime-kpi-grid">
            {data.requestedMode === "dynamic" ? (
              <div className="runtime-kpi runtime-kpi-wide">
                <span>{t("请求动态补帧")}</span>
                <strong key={String(data.appliedMode === "dynamic")} className="num-flash">
                  {t(data.appliedMode === "dynamic" ? "组件已应用动态控制" : "尚未确认动态控制生效")}
                </strong>
              </div>
            ) : data.requestedMultiplier ? (
              <div className="runtime-kpi">
                <span>{t("倍率请求 / 应用")}</span>
                <strong key={`${data.requestedMultiplier}-${data.appliedMultiplier}`} className="num-flash">
                  {data.requestedMultiplier}× / {data.appliedMultiplier ? `${data.appliedMultiplier}×` : "—"}
                </strong>
              </div>
            ) : null}
            {freshFps && (
              <>
                <div className="runtime-kpi">
                  <span>{t("基础 / 输出 FPS")}</span>
                  <strong>
                    {data.sourceFps!.toFixed(1)} → {data.reportedOutputFps!.toFixed(1)}
                  </strong>
                </div>
                {fpsRatio != null && (
                  <div className="runtime-kpi">
                    <span>{t("实测输出倍率")}</span>
                    <strong className="positive">
                      ≈ {fpsRatio.toFixed(2)}×
                    </strong>
                  </div>
                )}
              </>
            )}
          </div>
        )}
        <div className="runtime-card-foot">
          {freshnessText && <small className="runtime-freshness" data-aging={aging || undefined}>{freshnessText}</small>}
        </div>
        {data.evidence && (
          <details className="runtime-evidence-details">
            <summary>
              <ChevronRight size={12} aria-hidden="true" />
              <span>{t("判断依据")}</span>
            </summary>
            <div className="runtime-evidence-body">
              <pre>{data.evidence}</pre>
              <button
                type="button"
                className="runtime-copy-btn"
                data-copied={evidenceCopied || undefined}
                onClick={() => copySnippet(`ev:${keyId}`, data.evidence!, t("已复制判断依据"))}
              >
                {evidenceCopied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                {t(evidenceCopied ? "已复制" : "复制依据")}
              </button>
            </div>
          </details>
        )}
      </section>
    );
  };
  const mfgHeading = t(usesFramePanel(status?.graphicsRoute?.route) ? "DLSS-G 运行诊断" : "DLSS-G / 多帧生成");
  const isFilteringModules = Boolean(moduleQuery.trim() || graphicsOnly);
  const modulesCopied = copiedKey === "modules";
  return (
    <div className="tab-panel-body">
      <div className="section-toolbar">
        <h2>{t("运行时检测")}</h2>
        <div className="inline-actions">
          <button disabled={busy} onClick={() => probeRef.current()}>
            <RefreshCw size={16} className={busy ? "refresh-spinning" : undefined} />
            {t(busy ? "检测中…" : "立即检测")}
          </button>
          <label className="check-label">
            <Switch
              checked={auto}
              onChange={onAutoChange}
            />
            {t("自动刷新")}
          </label>
          {auto && (
            <span className="runtime-poll-pill" data-running={liveProcess || undefined}>
              <i aria-hidden="true" />
              {result?.processState === "stopped" ? t("待机 · 每 20 秒") : t("每 5 秒")}
            </span>
          )}
        </div>
      </div>
      {status?.graphicsRoute && usesFramePanel(status.graphicsRoute.route) && <section className="runtime-block" aria-label={t(frameDiskInfo[status.graphicsRoute.route][0])}>
        <h2>{t(frameDiskInfo[status.graphicsRoute.route][0])}</h2>
        <FrameSettingsReadout installed={status.graphicsRoute}/>
        <p className="footnote">{t(frameDiskInfo[status.graphicsRoute.route][1])}</p>
      </section>}
      {result ? (
        <>
          {result.process?.exe && <p className="runtime-exe-banner">{t(liveProcess ? "运行中的程序" : "可执行文件")} · <span className="path">{result.process.exe}</span></p>}
          {pipelineGroups.length ? (
            <details className="advanced">
              <summary>
                <ChevronRight size={16} />
                <span>{t("管线组件")}</span>
                <small>
                  {t("已检测 {0} 个文件", [presentPipelineCount])}
                  {moduleIndex.paths.size > 0 && ` · ${t("实载联动已启用")}`}
                </small>
              </summary>
              <div className="pipeline-grid">
                {pipelineGroups.map(({ label, present }) => {
                  const loadedCount = present.filter(isLoadedFile).length;
                  return (
                    <div className="pipeline-row" key={label} data-empty={!present.length || undefined}>
                      <div className="pipeline-head">
                        <strong>{t(label)}</strong>
                        <span className={present.length ? "positive" : "muted"}>
                          {t("已检测 {0} 个文件", [present.length])}
                          {loadedCount > 0 ? ` · ${t("已加载 {0}", [loadedCount])}` : ""}
                        </span>
                      </div>
                      {present.length ? (
                        <div className="pipeline-chips">
                          {present.map((r) => {
                            const name = baseName(r);
                            const isLoaded = isLoadedFile(r);
                            return (
                              <span
                                className="pipeline-file-chip"
                                key={r.rel || name}
                                data-loaded={isLoaded || undefined}
                                title={isLoaded ? t("已加载到当前游戏进程") : r.rel || name}
                              >
                                {isLoaded && <i aria-hidden="true" />}
                                <span data-copyable>{name}</span>
                                {!isLoaded && moduleIndex.unverifiedNames.has(gamePathKey(name, dir)) && <small>{t("同名模块 · 路径未确认")}</small>}
                                {r.version && <small data-copyable>{r.version}</small>}
                              </span>
                            );
                          })}
                        </div>
                      ) : (
                        <small>{t("未部署")}</small>
                      )}
                    </div>
                  );
                })}
              </div>
              <p className="footnote">
                {t(
                  "这里反映磁盘上的文件；游戏运行时会与进程已加载模块交叉标记。Streamline 由游戏自带时以游戏目录版本为准。",
                )}
              </p>
            </details>
          ) : null}
          {result.processState === "stopped" ? (
            <section data-verification-target="output" className="runtime-offline-card" aria-label={t("运行时检测")}>
              <div className="runtime-offline-head">
                <strong className="runtime-state-pill" data-tone="muted">{t("游戏未运行")}</strong>
                <span className="runtime-offline-targets">{t("DLSS 神经渲染")} · {mfgHeading}</span>
                {routeLabel && <span className="diag-context-chip">{t("当前路线")} · <strong>{routeLabel}</strong></span>}
                {pendingRouteLabel && <span className="diag-context-chip">{t("待应用方案")} · <strong>{pendingRouteLabel}</strong></span>}
              </div>
              <p>{t("启动游戏并进入实际渲染场景后，此处将实时采集 DLSS 神经渲染与多帧生成遥测。")}</p>
            </section>
          ) : (
            <div data-verification-target="output" className="runtime-telemetry-grid">
              {item("nr", t("DLSS 神经渲染"), result.nr)}
              {item("mfg", mfgHeading, result.mfg)}
            </div>
          )}
          {result.standalone && <section className="runtime-block"><h2>{t("独立加载实际参数")}</h2><StandaloneRuntimeFacts runtime={result} now={now} /></section>}
          <p className="muted runtime-checked-note">
            <span>
              {t("检测于 {0}", [new Date(result.checkedAt).toLocaleTimeString(locale())])}
            </span>
            {" · "}
            {t("DLL 加载不代表渲染已生效。")}
          </p>
          {!!result.modules?.length && (
            <details data-verification-target="modules" className="advanced runtime-modules-details">
              <summary>
                <ChevronRight size={16} />
                <span>{t("已加载模块")}</span>
                <small>
                  {isFilteringModules
                    ? t("命中 {0} / {1} 个模块", [filteredModules.length, result.modules.length])
                    : t("{0} 个模块", [result.modules.length])}
                </small>
              </summary>
              <div className="runtime-modules-toolbar">
                <LibrarySearch
                  input={moduleSearchRef}
                  size="sm"
                  label={t("筛选已加载模块")}
                  placeholder={t("筛选模块名称或路径…")}
                  value={moduleQuery}
                  change={setModuleQuery}
                />
                <button
                  type="button"
                  aria-pressed={graphicsOnly}
                  onClick={() => setGraphicsOnly((v) => !v)}
                >
                  {t("仅看图形与注入模块")}
                </button>
                <button
                  type="button"
                  disabled={!filteredModules.length}
                  data-copied={modulesCopied || undefined}
                  onClick={() =>
                    copySnippet(
                      "modules",
                      filteredModules.map((m) => m.path || m.name).join("\n"),
                      t("已复制模块列表"),
                    )
                  }
                >
                  {modulesCopied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                  {t(modulesCopied ? "已复制" : "复制列表")}
                </button>
              </div>
              <div className="runtime-modules-list">
                {filteredModules.length ? (
                  filteredModules.map((m) => {
                    const [dirPart, filePart] = splitModulePath(m.path || m.name);
                    return (
                      <p className="path" key={m.path || m.name}>
                        {dirPart && <span className="module-dir">{dirPart}</span>}
                        <strong className="module-name">{filePart}</strong>
                      </p>
                    );
                  })
                ) : (
                  <p className="muted">{t("没有匹配的已加载模块。")}</p>
                )}
              </div>
            </details>
          )}
        </>
      ) : (
        <Empty>
          {busy
            ? t("正在检查游戏进程和运行日志…")
            : <>{t("暂无本次检测结果，请重试。")} <button onClick={() => probeRef.current()}>{t("重试")}</button></>}
        </Empty>
      )}
    </div>
  );
}
