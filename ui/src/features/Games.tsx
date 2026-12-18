import { t, locale, dateTime } from "../i18n";
import sm86Modes from "../../../src/shared/sm86-modes.js";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Camera,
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
import { animateMotion } from "../motion";
import { updateCoverTint } from "../coverTint";
import { useWindowReturn } from "../useWindowReturn";
import { windowHidden } from "../windowVisibility";
import { useRuntimeProbe } from "./useRuntimeProbe";
import type { useJobLog } from "../useJobLog";
import { SessionLog } from "./SessionLog";
import { Artwork, Empty, Loading, Row, Switch } from "../components";
import { LibrarySearch } from "../GlassControls";
import { SlidingPill } from "../SlidingPill";
import { baseName, buildPipelineGroups } from "./pipelineFiles";
import { fileDrift } from "./fileTargets";
import { DeploymentVerification } from "./DeploymentVerification";
import { GRAPHICS_MODULE_RE, inventoryPath, newestRuntime, runtimeModuleIndex, runtimeProcess, runtimeReadings, runtimeSnapshot, type RuntimeSnapshot } from "./runtimeReadings";
import { RuntimeComparison, sampleTime } from "./RuntimeComparison";
import { RuntimeOverlayEvidence, RuntimeTelemetry } from "./RuntimeTelemetry";
import { Facts, targetArchitecture } from "./TechnicalFacts";
import { GameComponentVersions, canPreviewComponentSelection, packageVersionLabel } from "./GameComponentVersions";
import { GameBrowser, type GameLibraryActions } from "./GameBrowser";
import type { GameMenuHandler } from "../GameCard";
import { GameSetup, resolveSetup, type SetupSelection } from "./GameSetup";
import { anrNeuralReason, componentRoutes, standaloneTargetIssue, supportsMfg, type ComponentRoute } from "../../../src/shared/install-routes.js";
import type { GraphicsRouteSettings } from "../types";
import { ActionMenu, GraphicsActions } from "./GraphicsActions";
import { DiagnosticsPanel } from "./GameReports";
import { diagnosticSummary, graphicsBlockers } from "../diagnostics";
import { GraphicsBlockerNotice, useGraphicsPreflight } from "./GraphicsPreflight";
import { VERIFICATION_FRESH_MS } from "./verificationTrace";
import { useVerificationClock, watchExpiry } from "./useVerificationClock";
import { GraphicsPanels } from "./GraphicsPanels";
import { GameComponentScope } from "./ComponentLink";
import { EncorePanel, encoreSettingsIssue } from "./EncorePanel";
import { selected as encoreRuntimeFiles } from "../../../src/shared/encore-runtimes.js";
import { FrameSettingsReadout } from "./FrameGenerationPanel";
import { EngineVersion, selectableEngines, selectedEngine, useEngineLibrary } from "./EngineVersion";
import { FrameRouteSection, UNAVAILABLE_COMPONENT_CHOICE, buildAlternativeRouteView } from "./RouteGraphicsControls";
import { DiagnosticsExportModal } from "./DiagnosticsExportModal";
import {
  type AppliedSetup,
  type ApplyScope,
  type EditorDraft,
  buildClassicApplyConfig,
  buildDraftPatch,
  buildEncoreApplyPayload,
  buildGraphicsApplyPayload,
  clearedEditorDraftAfterRestore,
  computePendingSummary,
  computeRevertPreferencesPlan,
  computeSetupState,
  draftScopeKey,
  editorDraftHasEdits,
  emptyEditorDraft,
  encoreSettingsEqual,
  mergeEditorDraft,
  nextEncoreDraftsMap,
  nextModelReplacements,
  normalizeGraphicsDrafts,
  normalizeMfgAdvanced,
  postClassicApplyState,
  postEncoreApplyPatch,
  resolveEncoreBase,
  resolveEncoreDraft,
  resolvePackageModel,
  resolveScopedDrafts,
  restorePresetDraft,
  serializePresetSettings,
  setupAfterUndo,
  switchExecutableDraft,
  undoClassicGraphicsPatch,
  undoEncorePatch,
  undoRouteGraphicsPatch,
  validateClassicApplyConfig,
} from "./gameDrafts";
import { StandaloneTuning } from "./StandaloneTuning";
import {PresetManager} from "./PresetManager";
import "./GameGraphics.css";
import { StandaloneRuntimeFacts } from "./StandaloneStatus";
import { invalidateGameInspection, useGameDetails, useGameStatus } from "./useGameInspection";
import { useRestoreStatus } from "./useRestoreStatus";
import {
  displayGameName,
  errorText,
  formatRuntimeStack,
  launcherLabel,
  frameRouteLabels,
  gamePathKey,
  gameRouteLabels,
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
  PreflightCheck,
  Result,
  Runtime,
  Status,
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
  libraryActions?: GameLibraryActions;
};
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
  const [tab, setTab] = useState("graphics");
  const [snapshots, setSnapshots] = useState<Map<string, RuntimeSnapshot>>(() => new Map());
  const updateSnapshot = useCallback((id: string, value: RuntimeSnapshot | null) => {
    setSnapshots(previous => {
      const next = new Map(previous);
      if (value) next.set(id, value);
      else next.delete(id);
      return next;
    });
  }, []);
  const [lastApply, setLastApply] = useState<AppliedSetup | null>(null);
  const hasTargetDraft = Boolean(props.drafts[props.selected] || editorDrafts[props.selected]?.setup);
  const reportDirty = useCallback((dir: string, dirty: boolean) => {
    // A pristine game needs no entry. Keep an explicit false when inspection
    // proves that an existing draft matches the saved install target.
    setDirtyByDir(previous => {
      if (previous[dir] === dirty || (!dirty && !hasTargetDraft && !(dir in previous))) return previous;
      return { ...previous, [dir]: dirty };
    });
  }, [hasTargetDraft]);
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
  // Only the decorative surface persists between games. The editor (including
  // all editable values and validation) remains keyed to its own directory.
  const surface = useRef<HTMLElement>(null);
  const lastCover = useRef<string>(undefined);
  useLayoutEffect(() => {
    const previous = lastCover.current;
    lastCover.current = undefined;
    const art = surface.current?.querySelector<HTMLElement>(".game-identity .artwork");
    if (!previous || !art || previous === art.querySelector("img")?.src) return;
    const fade = animateMotion(art, [{opacity: .94}, {opacity: 0}], { pseudoElement: "::after", duration: 165 });
    if (!fade) return;
    art.style.setProperty("--previous-cover", `url(${JSON.stringify(previous)})`);
    const clear = () => art.style.removeProperty("--previous-cover");
    void fade.finished.then(clear, clear);
    return () => { fade.finish(); clear(); };
  }, [selected?.dir]);
  const updateTint = useCallback((image: HTMLImageElement | null) => {
    const section = surface.current;
    if (!section || image && !section.contains(image)) return;
    lastCover.current = image?.currentSrc || image?.src;
    updateCoverTint(section, image);
  }, []);
  const dirtyDirs = useMemo(() => {
    const dirty = new Set<string>();
    for (const { dir } of props.games) {
      const pendingTarget = dirtyByDir[dir] ?? Boolean(props.drafts[dir] || editorDrafts[dir]?.setup);
      if (pendingTarget || editorDraftHasEdits(editorDrafts[dir])) dirty.add(dir);
    }
    return dirty;
  }, [props.games, props.drafts, dirtyByDir, editorDrafts]);
  return (
    <div className="games-workspace">
      <GameBrowser key={props.browserRevision} games={props.games} selected={props.selected} onSelect={props.onSelect} grouped={props.grouped}
        openMenu={props.openMenu} dirtyDirs={dirtyDirs} active={props.active} refreshToken={props.refreshToken}
        libraryActions={props.libraryActions} />
      {selected ? (
        <section className="game-detail" ref={surface}>
          <GameEditor key={selected.dir} {...props} game={selected} updateTint={updateTint}
            editorDraft={editorDrafts[selected.dir] || emptyEditorDraft}
            lastApply={lastApply?.dir === selected.dir ? lastApply : null} onApplied={setLastApply}
            snapshots={snapshots} onSnapshot={updateSnapshot}
            tab={tab} setTab={setTab}
            runtimeAutoRefresh={runtimeAutoRefresh}
            onRuntimeAutoRefreshChange={setRuntimeAutoRefresh}
            onDirtyChange={reportDirty}
            onClearDirty={clearDirty}
            onEdit={patch => setEditorDrafts(previous => ({ ...previous,
              [selected.dir]: mergeEditorDraft(previous[selected.dir], patch),
            }))} />
        </section>
      ) : (
        <Empty>{t("选择一款游戏，查看配置和组件。")}</Empty>
      )}
    </div>
  );
}
// A quick cache miss should not flash placeholder rows between games. The
// container exposes busy state immediately and unmount cancels the timer.
function GamePanelLoading({ text }: { text: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 120);
    return () => window.clearTimeout(timer);
  }, []);
  return visible ? <Loading text={text} skeleton="table" /> : null;
}

function GameEditor({
  updateTint,
  gameLog,
  onBrowseEngines,
  game,
  editorDraft,
  lastApply,
  onApplied,
  snapshots,
  onSnapshot,
  tab,
  setTab,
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
  updateTint: (image: HTMLImageElement | null) => void;
  game: Game;
  editorDraft: EditorDraft;
  lastApply: AppliedSetup | null;
  onApplied: (apply: AppliedSetup | null) => void;
  snapshots: ReadonlyMap<string, RuntimeSnapshot>;
  tab: string;
  setTab: (id: string) => void;
  onSnapshot: (id: string, value: RuntimeSnapshot | null) => void;
  runtimeAutoRefresh: boolean;
  onRuntimeAutoRefreshChange: (auto: boolean) => void;
  onDirtyChange?: (dir: string, dirty: boolean) => void;
  onClearDirty?: (dir: string) => void;
  onEdit: (patch: Partial<EditorDraft>) => void;
}) {
  const setupSelection = editorDraft.setup;
  const favoriteButton = useRef<HTMLButtonElement>(null);
  const wasFavorite = useRef(game.favorite);
  useLayoutEffect(() => {
    const star = favoriteButton.current?.querySelector("svg");
    if (star && wasFavorite.current !== game.favorite) {
      animateMotion(star, game.favorite ? [
        { transform: "scale(.8) rotate(-12deg)" }, { transform: "scale(1.18) rotate(5deg)", offset: .55 },
        { transform: "none" },
      ] : [{ transform: "scale(.86)" }, { transform: "none" }], { duration: game.favorite ? 245 : 145 });
    }
    wasFavorite.current = game.favorite;
  }, [game.favorite]);
  const [showAntiCheatNote, setShowAntiCheatNote] = useState(false),
    [presetOpen, setPresetOpen] = useState(false),
    [diagnosticsOpen, setDiagnosticsOpen] = useState(false),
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
  const receiveRuntime = useCallback((reading: Runtime) => {
    setRuntime(current => newestRuntime(current, reading));
  }, []);
  useLayoutEffect(() => {
    if (tab !== "graphics" && panelRef.current) panelRef.current.scrollTop = 0;
  }, [tab]);
  const [inventorySnapshot, setInventorySnapshot] = useState<{revision: number; refreshToken: number; value: Inventory | null}>();
  const receiveInventory = useCallback((value: Inventory | null) => {
    setInventorySnapshot({revision, refreshToken, value});
  }, [revision, refreshToken]);
  const verifiedInventory = inventorySnapshot?.revision === revision && inventorySnapshot.refreshToken === refreshToken
    ? inventorySnapshot.value : null;
  const [verificationTarget, setVerificationTarget] = useState<"files" | "modules" | "output" | "blocker" | null>(null);
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || !verificationTarget) return;
    function focusSection() {
      // The first render can still show the previous panel's observation.
      // Wait for this visit's probe before picking a section or its fallback.
      const runtimeSection = verificationTarget === "modules" || verificationTarget === "output";
      if (runtimeSection && !panel?.querySelector("[data-runtime-ready]")) return false;
      const target = panel?.querySelector<HTMLElement>(`[data-verification-target="${verificationTarget}"]`) ||
        (runtimeSection && panel?.querySelector<HTMLElement>(".runtime-offline-card, .runtime-checked-note, [data-runtime-ready] .error")) ||
        (verificationTarget === "blocker" && panel?.querySelector<HTMLElement>(".checks-panel h2"));
      if (!target) return false;
      const details = target.closest("details");
      if (details) details.open = true;
      const focus = target.querySelector<HTMLElement>("summary") || target;
      if (!target.matches("details")) focus.tabIndex = -1;
      focus.focus({preventScroll:true});
      focus.scrollIntoView({block:verificationTarget === "blocker" ? "center" : "nearest"});
      setVerificationTarget(null);
      return true;
    }
    if (focusSection()) return;
    const observer = new MutationObserver(focusSection);
    observer.observe(panel, {childList:true, subtree:true, attributeFilter:["data-runtime-ready"]});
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
  const cancelledRead = Boolean(
    (detailRead?.cancelled || statusRead?.cancelled) &&
    !detailRead?.error &&
    !statusRead?.error &&
    freshDetails?.ok !== false &&
    freshStatus?.ok !== false,
  );
  const failedRead = detailRead?.error || statusRead?.error ||
    (freshDetails && !freshDetails.ok && !freshDetails.cancelled) ||
    (freshStatus && !freshStatus.ok && !freshStatus.cancelled);
  useLayoutEffect(() => {
    if (failedRead) previous.current = undefined;
    else if (freshDetails && freshStatus) previous.current = {details:freshDetails, status:freshStatus};
  }, [freshDetails, freshStatus, failedRead]);
  const retained = !failedRead && (!freshDetails || !freshStatus) ? previous.current : undefined;
  const details = retained?.details || freshDetails;
  // A status arriving ahead of details can describe a different route than
  // the selected executable. Do not build the editing panels twice.
  const status = retained?.status || (freshDetails || failedRead ? freshStatus : undefined);
  const originalDiagnostics = status?.diagnostics;
  const preflightId = originalDiagnostics?.preflightId;
  const readEnvironment = active && tab === "checks" && !retained;
  const [environment, setEnvironment] = useState<{id:string; checks:PreflightCheck[]}>();
  useEffect(() => {
    if (!readEnvironment || !preflightId) return;
    const inspect = getBridge().gamePreflight;
    if (typeof inspect !== "function") return;
    let cancelled = false;
    void inspect(preflightId).then(checks => {
      if (!cancelled && Array.isArray(checks)) setEnvironment({id:preflightId, checks});
    }).catch(() => {
      if (!cancelled) setEnvironment({id:preflightId, checks:[{
        id:"environmentUnavailable", level:"info", feature:"系统环境", reason:"未能读取环境信息，请稍后刷新。",
      }]});
    });
    return () => { cancelled = true; };
  }, [readEnvironment, preflightId]);
  const diagnostics = useMemo(() => originalDiagnostics && environment && environment.id === preflightId
    ? {...originalDiagnostics, checks:environment.checks}
    : originalDiagnostics, [originalDiagnostics, environment, preflightId]);
  const report = useMemo(() => diagnostics && diagnosticSummary(diagnostics), [diagnostics]);
  const busy = operationBusy || undoing || !!retained;
  const gpu = status?.hardware?.gpu;
  const noNvidia = gpu?.nvidiaPresent === false;
  const statusError = statusRead?.error || (status && !status.ok && !status.cancelled && (status.message || t("未识别到可配置的游戏程序，请核对游戏目录。")));
  const error = tab === "graphics" || tab === "checks" ? statusError : undefined;
  const loadingPanel = (tab === "graphics" || tab === "checks") && !status && !cancelledRead;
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
  const runtimeTarget = status?.exePath || details?.exePath || selectedExePath;
  const runtimeSummary = useRuntimeSummary(runtime, active, runtimeTarget);
  const pendingExeLabel = runtimeSummary.running && runtime?.process?.exe && selectedExePath &&
    !sameExecutable(runtime.process.exe,selectedExePath,game.dir)
    ? t("运行 {0} · 待应用 {1}", executableLabels(runtime.process.exe,selectedExePath,game.dir))
    : undefined;
  const snapshotKey = JSON.stringify([gamePathKey(game.dir), gamePathKey(runtimeTarget, game.dir)]);
  const modelScope = draftScopeKey(selectedExeKey, route);
  const modelChoice = editorDraft.modelReplacements?.[modelScope];
  const encoreSelected = !selectedProtected && selectedSetup?.route === "encore";
  const savedModel = savedSelection?.["dlss-nr"];
  const pendingModel = editorDraft.components["dlss-nr"];
  const modelChanged = pendingModel !== undefined && (savedSelection === null || pendingModel !== (savedModel || ""));
  const engineLibrary = useEngineLibrary(active && tab === 'graphics' && (presetOpen || !!status?.launcherProtected || encoreSelected ||
    ['sm86','sm86-delta','xemfg','xemfg-optiscaler'].includes(selectedSetup?.route || '') || !!savedModel || !!pendingModel),refreshToken + revision);
  const packageModel = (id?: string) => resolvePackageModel(engineLibrary.data, status, id);
  const pinnedModel = packageModel(savedModel).model;
  const {
    targetInspected,
    replacement,
    base,
    savedDraft,
    draft,
    savedChanges,
    changes,
  } = resolveScopedDrafts({
    status,
    details,
    selectedExePath,
    gameDir: game.dir,
    gameDraft: drafts[game.dir],
    modelChoice,
    savedModel,
    pinnedModel,
    hostStack,
    selectedProtected,
    gpuSm: gpu?.architecture?.sm,
  });
  const standaloneIssue = selectedProtected ? selectedSetup?.deploymentIssue || standaloneTargetIssue(selectedSetup?.target) : null;
  const protectedSubtarget = status?.ok && selectedProtected && !status.launcherProtected && !sameExecutable(selectedSetup?.exe?.path, status.exePath);
  const graphicsRoute = !selectedProtected && componentRoutes.includes(selectedSetup?.route || "")
    ? selectedSetup!.route as ComponentRoute : null;
  const singlePassTuning = !["renodx","optiscaler"].includes(selectedSetup?.route || "");
  const combination: string[] = [];
  let pendingStack: string | undefined;
  if (route && !(noNvidia && !graphicsRoute && !encoreSelected && !selectedProtected)) {
    combination.push(t(gameRouteLabels[route] || route));
    if (!graphicsRoute && !encoreSelected && !noNvidia && (selectedProtected || singlePassTuning) && draft) {
      const preset = resourcePresets.find(([id]) => id === draft.resourcePreset);
      if (preset) combination.push(t(preset[1]));
    }
    const stack = !hostStack && !graphicsRoute && !encoreSelected && !selectedProtected &&
      status?.neural?.runtimeStacks?.find(item => item.id === draft?.runtimeStack);
    if (stack && draft && (draft.neuralMode !== "off" || draft.mfgMode !== "off")) {
      const stackLabel = formatRuntimeStack(stack, route, draft);
      combination.push(stackLabel);
      if (base && draft.runtimeStack !== base.runtimeStack) pendingStack = stackLabel;
    }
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
  const graphicsKey = draftScopeKey(selectedExeKey, graphicsRoute);
  const graphicsDraft = editorDraft.graphics?.[graphicsKey];
  function selectExecutable(exePath:string) {
    if (!details) return;
    const patch = switchExecutableDraft({
      gameDir: game.dir,
      selectedSetupExePath: selectedSetup?.exe?.path,
      selectedSetupRoute: selectedSetup?.route,
      setupSelection,
      selectedExePath,
      selectedExeKey,
      editorDraft,
      graphicsDraft,
      replacement,
      encoreSelected,
      nextExePath: exePath,
      selectableRoutesForExe: targetExe => resolveSetup(details, { exePath: targetExe, route: "" }, status?.hardware).selectable,
    });
    if (patch) onEdit(patch);
  }
  const currentGraphics = status?.graphicsRoute?.route === graphicsRoute && sameExecutable(status?.graphicsRoute?.exePath,selectedSetup?.exe?.path) ? status?.graphicsRoute : undefined;
  const defaultSm86 = graphicsRoute?.startsWith("sm86") ? sm86Modes.defaultBuild(graphicsRoute) : undefined;
  const graphicsValues = {...currentGraphics,...graphicsDraft};
  if (defaultSm86) graphicsValues.buildId ??= currentGraphics && graphicsRoute ? graphicsRoute : defaultSm86;
  const intelOptions = [["",t("跟随推荐组合")],...(engineLibrary.data?.packages || [])
    .filter(p=>p.component==="xemfg-intel" && p.present && p.compatibility.gameSelectable).map(p=>[p.id,packageVersionLabel(p)])];
  if (currentGraphics?.intelPackageId && !intelOptions.some(([id])=>id===currentGraphics.intelPackageId))
    intelOptions.push([currentGraphics.intelPackageId,currentGraphics.intelVersion || t("当前安装版本")]);
  const nativeKinds = selectedSetup?.exe?.sm86NativeKinds || [];
  const selectedKinds = graphicsValues.nativeRuntimes || [];
  const milesR3 = graphicsRoute === "sm86-delta" && selectedSetup?.exe?.steamMiles;
  const silverPalaceRisk=sm86Modes.silverPalaceRisk(selectedSetup?.exe?.path,graphicsRoute,graphicsValues.buildId,graphicsValues.engine,graphicsValues.enabled);
  const gameSwitch = graphicsRoute === "xemfg" && selectedSetup?.exe?.hasGameStreamlineFg &&
    selectedSetup.target?.apiLabel === "DirectX 12" && /\bRTX\s*(?:20|30|40|50)\d\d/i.test(gpu?.name || "");
  const sm86Builds = (engineLibrary.data?.runtimePacks || []).filter(p=>p.component===graphicsRoute &&
    (p.id===defaultSm86 || p.id===graphicsRoute || p.id===currentGraphics?.buildId || p.downloaded || p.stored || engineLibrary.data?.packages.some(local=>local.present &&
      local.component===p.component && local.files?.some(file=>file.sha256===p.sha256))))
    .sort((a,b)=>Number(b.id===defaultSm86)-Number(a.id===defaultSm86));
  const missingBuild = graphicsRoute?.startsWith("sm86") && graphicsDraft?.buildId && graphicsDraft.buildId!==graphicsRoute &&
    !sm86Builds.some(p=>p.id===graphicsDraft.buildId);
  const missingIntel = frameRoute==="xemfg" && graphicsDraft?.intelPackageId && !intelOptions.some(([id])=>id===graphicsDraft.intelPackageId);
  const missingProvider = (frameRoute==="xemfg" || frameRoute==="xemfg-optiscaler") && graphicsDraft?.mfgPackageId &&
    !selectableEngines(engineLibrary.data,"mfg-universal",true).some(p=>p.id===graphicsDraft.mfgPackageId);
  const unavailableChoice = UNAVAILABLE_COMPONENT_CHOICE;
  const graphicsIssue = selectedSetup?.graphicsIssue || ((missingBuild || missingIntel || missingProvider) &&
    (engineLibrary.data ? unavailableChoice : engineLibrary.error || "读取游戏配置…")) || undefined;
  if (missingIntel) intelOptions.push([graphicsDraft!.intelPackageId!,t(unavailableChoice)]);
  const anrNeuralIssue = graphicsRoute === 'anr' && status?.ok
    ? anrNeuralReason(selectedSetup?.exe, status.hardware?.gpu?.architecture?.sm) : null;
  const fixedXeMfg = currentGraphics?.enabled === true && currentGraphics.dynamic === false;
  const nextGraphicsDrafts = (patch:GraphicsRouteSettings, replace = false) =>
    normalizeGraphicsDrafts({
      editorGraphics: editorDraft.graphics,
      graphicsKey,
      graphicsDraft,
      currentGraphics,
      graphicsRoute,
      patch,
      replace,
    });
  const patchGraphics = (patch:GraphicsRouteSettings) => onEdit({graphics:nextGraphicsDrafts(patch)});
  const displayedStatus = status;
  const {
    installedApi,
    installedApiLabel,
    apiChanged,
    optiBuildChanged,
    installedProxy,
    requiresDxgi,
    proxyChanged,
    optiSettings,
    setupPending,
    optiParameterCount,
    pendingSetupIssue,
  } = computeSetupState({
    selectedSetup,
    details,
    setupSelection,
    selectedProtected,
    encoreSelected,
    graphicsRoute,
  });
  const encoreKey = selectedExeKey;
  const statusExe = status?.encore?.exePath || status?.exePath || details?.exePath;
  const currentEncore = sameExecutable(selectedExePath, statusExe, game.dir) ? status?.encore : undefined;
  const encoreStatus = status ? {...status,encore:currentEncore,neural:targetInspected ? status.neural :
    status.neural && {...status.neural,currentModel:undefined}} : undefined;
  const encoreBase = resolveEncoreBase({ currentEncore, status, pinnedModel, gpuSm: gpu?.architecture?.sm });
  const savedEncore = editorDraft.encore?.[encoreKey];
  const encoreDraft = resolveEncoreDraft({ savedEncore, encoreBase, modelChoice, replacement, savedModel });
  const externalXe = selectedProtected && status?.mfg?.currentConfig?.settings?.xemfgStandalone === 1;
  const selectedMode = graphicsRoute || externalXe || noNvidia ? "off" : encoreSelected ? encoreDraft.mfgMode
    : !selectedProtected && (!supportsMfg(selectedSetup?.target) || selectedSetup?.target?.classicMfgIssue) ? "off"
    : !targetInspected ? drafts[game.dir]?.mfgMode || "off"
    : draft?.mfgMode || "off";
  const dlssG = /^(x[2-6]|dynamic)$/.test(selectedMode);
  const targetChecks = useGraphicsPreflight(
    active && !retained && (tab === "graphics" || tab === "checks") && !!status?.ok && !protectedSubtarget,
    details?.targetPreflightId, selectedSetup?.exe ? details?.exes?.indexOf(selectedSetup.exe) ?? -1 : -1,
    route || "", dlssG ? selectedMode : "off",
  );
  const blockers = graphicsBlockers(report, {sameTarget:targetInspected, sameRoute:route === deployedRoute,
    apiChanged, dlssG, route:route || ""},targetChecks);
  const nextEncoreDrafts = (encore?: Parameters<typeof encoreSettingsEqual>[0]) =>
    nextEncoreDraftsMap(editorDraft.encore, encoreKey, encoreBase, encore);
  const encorePackageId = editorDraft.encoreEngines?.[encoreKey];
  const installedEncoreEngine = currentEncore?.installed ? currentEncore.engine : undefined;
  const nextReplacement = (modelId:string) => nextModelReplacements({
    current: editorDraft.modelReplacements,
    modelScope,
    modelId,
    baselineModelId: encoreSelected ? encoreBase.neuralModelId : base?.neuralModelId,
    savedSelection,
    savedModel,
  });
  function modelLabel(id: string) {
    const {pkg,model} = packageModel(id);
    return model?.name || (pkg && [pkg.version, t(pkg.source)].filter(Boolean).join(" · ")) || id;
  }
  const encoreEngine = selectedEngine(engineLibrary.data,'encore',encorePackageId,installedEncoreEngine) || currentEncore?.engine;
  const mfgEngine = selectedEngine(engineLibrary.data,'mfg-universal',editorDraft.mfgPackageId,status?.mfg?.engine);
  const nextMfgAdvanced = (
    patch: NonNullable<EditorDraft["mfgAdvanced"]>,
    engine: ReturnType<typeof selectedEngine>,
    reset = editorDraft.resetNeuralTuning,
    replace = false,
  ) => normalizeMfgAdvanced({
    currentDraft: editorDraft.mfgAdvanced,
    patch,
    engine,
    savedAdvanced: status?.mfg?.advanced,
    reset,
    replace,
  });
  const changeMfgEngine = (mfgPackageId?:string) => {
    const next = selectedEngine(engineLibrary.data,'mfg-universal',mfgPackageId,status?.mfg?.engine);
    onEdit({mfgPackageId,mfgAdvanced:nextMfgAdvanced({},next)});
  };
  const encoreChanged = !encoreSettingsEqual(encoreBase, encoreDraft) || encorePackageId !== undefined;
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
    if (!base || !savedDraft) return;
    const { nextGameDraft, editPatch, modelChangedTo } = buildDraftPatch({
      base,
      savedDraft,
      patch,
      fromBase,
      hostStack,
      selectedProtected,
      savedSelection,
      savedModel,
      modelScope,
      modelChoice,
      editorDraft,
    });
    if (modelChangedTo) notifyMissingModel(modelChangedTo);
    if (editPatch) onEdit(editPatch);
    setDraft(game.dir, nextGameDraft);
  };
  const presetRoute = selectedProtected ? "wuwa-proxy" : selectedSetup?.route || "";
  const hostManaged = graphicsRoute === "optifg" || graphicsRoute === "xemfg-optiscaler";
  const gameManagedXeMfg = graphicsRoute === "xemfg" && graphicsDraft?.multiplier == null && !!currentGraphics && !fixedXeMfg;
  const pendingPresetModel = pendingModel ? packageModel(pendingModel).model : undefined;
  const presetSettings = serializePresetSettings({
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
    gameSwitch: Boolean(gameSwitch),
    draft,
    selectedProtected,
    status,
    resetTuning,
    replacement,
    pendingModel,
    pendingPresetModel,
  });
  const applyPreset = (settings:Record<string,unknown>, name:string, pinnedModelPackage?:string) => {
    const restored = restorePresetDraft({
      settings,
      name,
      pinnedModelPackage,
      encoreSelected,
      encoreBase,
      hasNativeDlss: selectedSetup?.exe?.hasNativeDlss,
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
      engineLibrary: engineLibrary.data,
      hostStack,
      selectedProtected,
      tab,
    });
    if (restored.modelChangedTo) notifyMissingModel(restored.modelChangedTo);
    if (restored.nextGameDraft !== undefined) setDraft(game.dir, restored.nextGameDraft);
    if (restored.componentPresetNoticeCount) {
      message(t("预设包含 {0} 项组件版本设置，请在「组件与版本」页预览并应用。", [restored.componentPresetNoticeCount]), "info");
    }
    onEdit(restored.editorPatch);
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
    const { payload, replacedComponentModel } = buildEncoreApplyPayload({
      encoreDraft,
      exe,
      encorePackageId,
      replacement,
      savedSelection,
      savedModel,
      pinnedModel,
    });
    if (await runDeployment(token=>getBridge().enhancedApply(game.dir, payload, token), exe.path, "encore")) {
      onEdit(postEncoreApplyPatch(editorDraft, encoreKey, modelScope, replacedComponentModel));
      onClearDirty?.(game.dir);
    }
  };
  const executeGraphics = async () => {
    const exe = selectedSetup?.exe;
    if (!graphicsRoute || !exe || !status?.ok || graphicsIssue || (anrNeuralIssue && graphicsValues.neural)) return;
    const payload = buildGraphicsApplyPayload({
      graphicsRoute,
      graphicsDraft,
      currentGraphics,
      defaultSm86,
      graphicsValues,
      exe,
      gameSwitch: Boolean(gameSwitch),
    });
    if (await runDeployment(token => getBridge().enhancedApply(game.dir, payload, token), exe.path, graphicsRoute)) {
      onEdit({setup:null,graphics:{...editorDraft.graphics,[graphicsKey]:undefined}});
      onClearDirty?.(game.dir);
    }
  };
  const classicIssue = selectedSetup?.target && !selectedSetup.protectedGame
    ? selectedSetup.target.classicMfgIssue : null;
  const willReplaceSavedModel = Boolean(savedModel && replacement?.packageId === savedModel && replacement.modelId === draft?.neuralModelId);
  const requestedConfig = (scope: ApplyScope) => buildClassicApplyConfig({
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
  });
  const configIssue = (config:ReturnType<typeof requestedConfig>) => validateClassicApplyConfig({
    config,
    deploymentIssue: selectedSetup?.deploymentIssue,
    standaloneIssue,
    noNvidia,
    displayedStatus,
    draft,
    classicIssue,
    status,
    base,
  });
  const applyIssue = (scope:ApplyScope) => {
    if (pendingSetupIssue) return pendingSetupIssue;
    try { return configIssue(requestedConfig(scope)); } catch (e) { return errorText(e); }
  };
  const execute = async (scope: ApplyScope = "changed") => {
    if (encoreSelected) { await executeEncore(); return; }
    if (setupPending) {
      message(t(pendingSetupIssue || "请先预览并应用安装方式，再应用该路线的参数。"), "info");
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
        const { remainingGameDraft, editorPatch, clearDirty } = postClassicApplyState({
          gameDraft: drafts[game.dir],
          config,
          scope,
          hostStack,
          editorDraft,
          modelScope,
        });
        setDraft(game.dir, remainingGameDraft);
        onEdit(editorPatch);
        if (clearDirty) onClearDirty?.(game.dir);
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
    if (await runDeployment(token => getBridge().install(game.dir, exe.path, route, exe.apiOverride || "auto", token, optiSettings), exe.path, route)) {
      onEdit({ setup: null });
      onClearDirty?.(game.dir);
    }
  };
  const revertSetupPreferences = async () => {
    if (undoing) return false;
    setUndoing(true);
    try {
      const steps = computeRevertPreferencesPlan({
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
      });
      for (const step of steps) {
        if (step.kind === "apiOverride") {
          const result = await getBridge().setApiOverride(game.dir, step.exePath, step.value);
          if (!result.ok) throw Error(result.message || result.code || t("保存失败"));
          if (step.clearPreviousApi && setupSelection?.previousApi) {
            onEdit({ setup: { ...setupSelection, previousApi: undefined } });
          }
          refresh();
        } else if (step.kind === "reshadeProxy") {
          const result = await getBridge().setReshadeProxy(game.dir, step.exePath, step.value);
          if (!result.ok) throw Error(result.message || result.code || t("保存失败"));
          refresh();
        } else if (step.kind === "optiBuild") {
          const restored = await getBridge().setOptiscalerBuild(game.dir, step.version);
          if (restored !== step.version) throw Error(t("保存失败"));
          refresh();
        }
      }
      return true;
    } catch (error) {
      message(errorText(error),"error");
      return false;
    } finally {
      setUndoing(false);
    }
  };
  const nextSetupAfterUndo = () => setupAfterUndo({
    defaultExePath: details && resolveSetup(details, null, status?.hardware).exe?.path,
    gameDir: game.dir,
    editorDraft,
  });
  const undoGraphics = async () => {
    if (!(await revertSetupPreferences())) return;
    setDraft(game.dir,undefined);
    onEdit(undoClassicGraphicsPatch(editorDraft, modelScope, nextSetupAfterUndo()));
  };
  const undoRouteGraphics = async () => {
    if (!(await revertSetupPreferences())) return;
    onEdit(undoRouteGraphicsPatch(editorDraft, graphicsKey, nextSetupAfterUndo()));
  };
  const undoEncore = async () => {
    if (!(await revertSetupPreferences())) return;
    onEdit(undoEncorePatch(editorDraft, encoreKey, modelScope, nextSetupAfterUndo()));
  };
  const clearAfterRestore = () => {
    onApplied(null);
    setDraft(game.dir, undefined);
    onEdit(clearedEditorDraftAfterRestore());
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
  const alternative = graphicsRoute && !frameRoute
    ? buildAlternativeRouteView({
        graphicsRoute,
        statusOk: Boolean(status?.ok),
        exe: selectedSetup?.exe,
        currentGraphics,
        graphicsValues,
        graphicsDraft,
        graphicsIssue,
        graphicsBlocked,
        graphicsBlockedReason,
        anrNeuralIssue,
        sm86Builds,
        missingBuild: Boolean(missingBuild),
        milesR3: Boolean(milesR3),
        silverPalaceRisk: Boolean(silverPalaceRisk),
        nativeKinds,
        selectedKinds,
        patchGraphics,
      })
    : undefined;
  const { pendingCount, hasUnappliedGraphics, previewRoute, pendingMode } = computePendingSummary({
    graphicsRoute,
    encoreSelected,
    protectedSubtarget,
    setupPending,
    graphicsDraft,
    encoreChanged,
    changesCount: changes.length,
    extraChanges,
    selectedSetupInstalled: selectedSetup?.installed,
    selectedSetupRoute: selectedSetup?.route,
    targetInspected,
    encoreDraft,
    encoreBase,
    draft,
    base,
  });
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
    if (!active || !footer) return;
    // Hidden pages report zero width. Keep the last layout until we can
    // measure the visible page again, before its first frame is painted.
    const update = () => {
      const width = footer.clientWidth;
      if (width) setCompactFooter(width <= 720);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(footer);
    return () => observer.disconnect();
  }, [active]);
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
  const lastAppliedAt = lastApply && selectedSetup?.ownsInstall && !setupPending &&
    lastApply.route === deployedRoute && route === deployedRoute && sameExecutable(lastApply.exe, selectedExePath, game.dir)
    ? lastApply.at : undefined;
  const appliedAt = retained ? undefined : lastAppliedAt;
  const returnRevision = useWindowReturn(active && (tab === "components" || tab === "runtime" ||
    tab === "graphics"), operationBusy);
  useEffect(() => {
    if (!active || !appliedAt || tab !== "graphics") return;
    let alive = true;
    let retry: number | undefined;
    // A just-completed apply can encounter the process probe's short-lived
    // cache. Only recheck once if that result predates the confirmed change.
    const inspect = async (allowRetry: boolean) => {
      if (windowHidden()) return;
      try {
        const [reading, inv] = await Promise.all([
          getBridge().componentRuntime(game.dir),
          getBridge().componentInventory(game.dir).catch(() => null),
        ]);
        if (!alive || windowHidden()) return;
        if (inv?.ok) receiveInventory(inv);
        if (!reading.ok) return;
        if (reading.checkedAt < appliedAt && allowRetry) {
          retry = window.setTimeout(() => void inspect(false), 2500);
        } else {
          receiveRuntime(reading);
        }
      } catch { /* The diagnostic view retains its manual retry. */ }
    };
    void inspect(true);
    return () => { alive = false; window.clearTimeout(retry); };
  }, [active, appliedAt, game.dir, tab, returnRevision, receiveInventory, receiveRuntime]);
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
    ? graphicsRoute ? t(setupPending || graphicsDraft ? "配置待应用" : "配置已读取")
      : encoreSelected ? t(encoreChanged || setupPending ? "Encore 配置待应用" : "Encore 配置已读取")
      : optiParameterCount ? t("{0} 项 OptiScaler 参数待应用",[optiParameterCount])
      : setupPending ? (pendingCount ? t("先应用安装方式，再确认 {0} 项画质与补帧修改", [pendingCount]) : t("安装方式待应用")) : pendingCount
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
    <div className="game-detail-body" data-refreshing={!!retained || undefined}>
      <div className="game-overview">
        <div className="game-detail-top">
          <div className="game-identity">
            <Artwork game={game} layout="banner" large onImageReady={updateTint} />
            <div>
              <div className="game-title-line">
                <h1 title={game.name}>{displayGameName(game,locale())}</h1>
                <span>{t(launcherLabel(game.launcher))}</span>
              </div>
              <p className="path">
                <span title={game.dir}>{game.dir}</span>
                <button
                  className="icon-button"
                  aria-label={t("复制游戏目录")}
                  data-tooltip={t("复制路径")}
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
                ref={favoriteButton}
                className="icon-button favorite-button"
                aria-pressed={Boolean(game.favorite)}
                aria-label={t(game.favorite ? "取消收藏" : "收藏置顶")}
                data-tooltip={t(game.favorite ? "取消收藏" : "收藏置顶")}
                onClick={() => onToggleFavorite(game.dir)}
              >
                <Star size={16} />
              </button>
            )}
            <button
              className="icon-button"
              aria-label={t("打开游戏目录")}
              data-tooltip={t("打开游戏目录")}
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
            title={details?.files?.length ? [t("DLSS、Streamline 和其他超分运行库"),
              ...details.files.map(f => [f.name, f.version, f.featureMismatch && t("组件身份与文件名不符")].filter(Boolean).join(" "))].join("\n") : undefined}
          >
            {!details
              ? t("读取中…")
              : details.files?.length
                ? t("图形运行库 · {0} 个文件", [details.files.length])
                : t("未发现图形运行库")}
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
          <span className="runtime-summary" data-running={runtimeSummary.running || undefined}
            title={pendingExeLabel ? runtime?.process?.exe + " → " + selectedExePath : undefined}>
            <i /><span>{pendingExeLabel || runtimeSummary.label}</span>
          </span>
        </div>
        {antiCheatWarning && <div className="game-anti-cheat-note" id={`${panelId}-anti-cheat`} hidden={!showAntiCheatNote}>
          <strong>{t("关于此游戏")}</strong>
          <p>{antiCheatNames.length > 0
            ? t("检测到反作弊组件：{0}。", [antiCheatNames.join(locale() === "en-US" ? ", " : "、")])
            : t("此游戏有反作弊提示。")}{" "}{t("安装第三方 DLL 或叠加层前，请确认该游戏允许使用这些组件。")}</p>
        </div>}
      </div>
      <div className="tabs" role="tablist" aria-label={displayGameName(game,locale())} onKeyDown={(e) => {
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
              compact: t("图形与补帧"),
              icon: SlidersHorizontal,
              dot: pendingCount > 0 || setupPending || graphicsDraft || encoreChanged ? "accent" : undefined,
            },
            {
              id: "components",
              label: t("组件与版本"),
              compact: t("组件版本"),
              icon: Package,
              dot: componentPendingCount > 0 || savedOverrideCount > 0 ? "accent" : undefined,
            },
            {
              id: "checks",
              label: t("兼容与显存"),
              compact: t("检查与显存"),
              icon: ShieldCheck,
              dot: blockers.count ? "danger" : report?.tone,
            },
            {
              id: "runtime",
              label: t("运行诊断"),
              compact: t("诊断"),
              icon: Activity,
              dot: runtimeSummary.running ? "live" : undefined,
            },
          ].map(({ id, label, compact, icon: Icon, dot }) => (
            <button
              role="tab"
              aria-label={label}
              title={label}
              id={`${panelId}-${id}`}
              aria-controls={panelId}
              tabIndex={tab === id ? 0 : -1}
              aria-selected={tab === id}
              key={id}
              onClick={() => { setFocusFixedModel(false); setVerificationTarget(null); setTab(id); }}
            >
              <Icon size={14} aria-hidden="true" />
              <span>
                <span className="tab-full">{label}</span>
                <span className="tab-compact">{compact}</span>
                {dot && <i className="tab-dot" data-tone={dot} aria-hidden="true" />}
              </span>
            </button>
          ))}
        </div>
      </div>
      {selectedSetup?.ownsInstall && deployedRoute && selectedExePath && <DeploymentVerification
        key={selectedExeKey} dir={game.dir} exe={selectedExePath} route={deployedRoute}
        refreshing={!!retained} inventory={retained ? inventorySnapshot?.value ?? null : verifiedInventory}
        runtime={runtime} active={active} appliedAt={lastAppliedAt}
        hotkey={installedHotkey?.[0]} launchAction={launchButton(true)} inDiagnostics={tab === "runtime"}
        onFiles={() => openVerification("files")} onRuntime={openVerification} />}
      <div ref={panelRef} className="detail-scroll" data-tab={tab} role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${tab}`} tabIndex={0}>
        <div className="game-tab-content" aria-busy={!!retained || loadingPanel} inert={!!retained && tab === "graphics"}>
          {tab === "graphics" && status?.ok && route && !protectedSubtarget && blockers.count > 0 && (
            <GraphicsBlockerNotice key={`${selectedExeKey}:${route}:${blockers.checks[0]?.id}`} issues={blockers} busy={busy}
              onDetails={report ? () => { setVerificationTarget("blocker"); setTab("checks"); } : undefined}/>
          )}
          {tab === "graphics" && targetInspected && status?.diagnostics?.reshadeEarlyLoad?.needed && (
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
          {details && (status || failedRead) && <div className="game-setup-panel" hidden={tab !== "graphics"}>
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
          {cancelledRead && (tab === "graphics" || tab === "checks") && !failedRead && (
            <div className="warning-banner" role="status">
              <span>{t("本次游戏配置读取已取消，未修改任何文件。")}</span>
              <button type="button" onClick={refresh}>{t("重新读取")}</button>
            </div>
          )}
          {loadingPanel && !error && <GamePanelLoading text={t("读取游戏配置…")} />}
          {recovery?.error && tab === "graphics" &&
            <p className="error" role="alert">{t(recovery.error)} <button onClick={refresh}>{t("重试")}</button></p>}
          {protectedSubtarget && tab === "graphics" && <p className="error" role="alert">{t("请从鸣潮游戏目录打开独立加载器配置。")}</p>}
          {tab === "graphics" && pendingSetupIssue && status?.ok && draft && (
            <div className="graphics-stage" role="status">
              <SlidersHorizontal size={16} aria-hidden="true" />
              <div>
                <strong>{optiParameterCount ? t("OptiScaler 参数待应用")
                  : !targetInspected ? t("可执行文件已切换")
                  : apiChanged ? t("渲染 API 已更改")
                  : proxyChanged ? t("ReShade 加载文件已更改")
                  : optiBuildChanged ? t("OptiScaler 版本已更改") : t("安装方式待应用")}</strong>
                <span>{t("下方设置可继续编辑，修改会保留为草稿。")} {t(pendingSetupIssue)}</span>
              </div>
              {selectedSetup?.selectable.includes(selectedSetup.route) && (
                <button type="button" className="component-text-button" disabled={busy}
                  onClick={() => footerActionsRef.current?.querySelector<HTMLButtonElement>("button.primary:enabled")?.focus({preventScroll:true})}>
                  {t("定位到底栏")}<ChevronRight size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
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
              {frameRoute ? <FrameRouteSection
                frameRoute={frameRoute}
                currentGraphics={currentGraphics}
                optiFgInputs={selectedSetup?.target?.optiFgInputs}
                gameSwitch={Boolean(gameSwitch)}
                graphicsValues={graphicsValues}
                graphicsDraft={graphicsDraft}
                engineLibrary={engineLibrary.data}
                engineLibraryError={engineLibrary.error}
                onRetryEngineLibrary={engineLibrary.retry}
                onBrowseEngines={onBrowseEngines}
                intelOptions={intelOptions}
                xeMfgHostCurrent={selectedSetup?.exe?.xeMfgHostCurrent}
                graphicsIssue={graphicsIssue}
                graphicsBlocked={graphicsBlocked}
                graphicsBlockedReason={graphicsBlockedReason}
                vulkan={selectedSetup?.target?.api === "vulkan"}
                patchGraphics={patchGraphics}
                onApply={() => void executeGraphics()}
              /> :
                displayedStatus && <GraphicsPanels active={active && !retained} onRuntime={receiveRuntime} gameDir={game.dir} status={displayedStatus} details={details}
                runtime={runtime} runtimeContext={{inventory:verifiedInventory, appliedAt}} returnRevision={returnRevision}
                exePath={selectedSetup?.exe?.path || displayedStatus.exePath} base={base} draft={graphicsRoute && base ? base : draft} onChange={patchDraft}
                alternative={alternative} selectedEngineName={engineName} advancedDraft={editorDraft.mfgAdvanced}
                nativeDlss={selectedSetup?.exe?.hasNativeDlss}
                nrRoute={selectedSetup?.route} hostStack={hostStack}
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
              pendingStack={pendingStack}
              target={runtimeTarget}
              deployedRoute={deployedRoute}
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
          {tab === "checks" && status && diagnostics && report && (
            <DiagnosticsPanel
              report={report}
              selectedBlocks={blockers}
              selectedTarget={targetInspected ? undefined : footerExe}
              diagnostics={diagnostics}
              status={status}
              details={details}
              pending={hasUnappliedGraphics || componentPendingCount > 0}
              pendingMode={pendingMode}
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
              result={runtime} appliedAt={appliedAt} inv={verifiedInventory}
              target={runtimeTarget}
              architecture={targetArchitecture(status,details)}
              frozen={snapshots.get(snapshotKey)}
              pendingMode={pendingMode}
              onSnapshot={value => onSnapshot(snapshotKey, value)}
              onInventory={receiveInventory}
              active={active}
              dir={game.dir}
              status={status}
              routeLabel={deployedRoute ? t(gameRouteLabels[deployedRoute] || deployedRoute) : details?.ok && status?.ok ? t("尚未部署") : undefined}
              pendingRouteLabel={setupPending && setupSelection?.explicitRoute && route && route !== selectedSetup?.installed ? t(gameRouteLabels[route] || route) : undefined}
              launchRevision={launchRevision}
              auto={runtimeAutoRefresh}
              onAutoChange={onRuntimeAutoRefreshChange}
              onRuntime={receiveRuntime}
              message={message}
            />
          )}
          {tab === "graphics" && <SessionLog rows={logRows} clear={clearActivity} />}
        </div>
      </div>
    </div>
  );
  useEffect(() => {
    if (!active) setDiagnosticsOpen(false);
  }, [active]);
  const exportDiagnostics = () => {
    setDiagnosticsOpen(true);
  };
  return (
    <>
      <GameComponentScope game={displayGameName(game,locale())} library={engineLibrary.data} active={active}>
        {editorBody}
      </GameComponentScope>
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
          {tab === "graphics" && selectedExePath &&
            <small className="apply-target" title={selectedExePath} inert={!!retained}>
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
              parametersOnly={optiParameterCount>0}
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
        library={engineLibrary.data} catalogError={engineLibrary.error} retryCatalog={engineLibrary.retry}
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
      {active && diagnosticsOpen && (
        <DiagnosticsExportModal
          key={game.dir}
          dir={game.dir}
          gameName={displayGameName(game, locale())}
          activity={activity}
          returnFocus={footerFallbackRef}
          onClose={() => setDiagnosticsOpen(false)}
          onSaved={mode => {
            setDiagnosticsOpen(false);
            message(t(mode === "share" ? "精简诊断副本已导出" : "完整诊断报告已导出"), "ok");
          }}
        />
      )}
    </>
  );
}
function useRuntimeSummary(runtime: Runtime | null, active: boolean, target: string) {
  const checkedAt = runtime?.checkedAt;
  const now = useVerificationClock(active, [checkedAt]);
  const probe = runtimeProcess(runtime, target, now);
  const running = probe.matched;
  useEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-game-running", running);
    // Keep the global motion hint accurate without rendering a hidden editor.
    if (!active && running && checkedAt) {
      return watchExpiry(checkedAt + VERIFICATION_FRESH_MS + 1, () => root.removeAttribute("data-game-running"));
    }
  }, [active, running, checkedAt]);
  useEffect(() => () => document.documentElement.removeAttribute("data-game-running"), []);
  return {running, label: t(!runtime ? "运行状态未检测" : !probe.fresh ? "运行记录已过期"
    : running ? "游戏运行中" : probe.running ? "目标进程未匹配" : runtime.nr.label)};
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
  target,
  deployedRoute,
  pendingStack,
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
  target: string;
  deployedRoute?: string;
  pendingStack?: string;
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
    ) : <GamePanelLoading text={t("读取组件与版本记录…")} />;
    return <>{state}{restoreRow}</>;
  }
  const lockIssues = inventory.rows.filter(row => row.lockState === "drift").length;
  const changedFiles = inventory.rows.filter(fileDrift).length;
  const sharedFiles = inventory.rows.filter(row => row.scope === "shared").length;
  const executable = inventory.exePath || target;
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
          <span className="diag-context-chip" title={t("包含运行库、宿主、插件和配置文件")}>{t("已检测文件")} · <strong>{presentCount}</strong></span>
          {pendingUpdates > 0 && (
            <span className="diag-context-chip" data-tone="warn">{t("待应用版本变更")} · <strong>{pendingUpdates}</strong></span>
          )}
          {changedFiles > 0 && <span className="diag-context-chip" data-tone="warn">{t("指纹已变化")} · <strong>{changedFiles}</strong></span>}
          {lockIssues > 0 && (
            <span className="diag-context-chip" data-tone="warn">{t("偏离锁定")} · <strong>{lockIssues}</strong></span>
          )}
          {missingCount > 0 && (
            <span className="diag-context-chip" data-tone="danger">{t("缺失文件")} · <strong>{missingCount}</strong></span>
          )}
        </div>
      )}
      <Facts className="diag-specs file-context" rows={[
        ["目标程序", executable && <span title={executable} data-copyable>{baseName({rel:executable})}</span>],
        ["已部署方案", deployedRoute ? t(gameRouteLabels[deployedRoute] || deployedRoute) : t("未记录")],
        ["文件范围", sharedFiles ? t("游戏目录 · 跨游戏共享 {0} 项", [sharedFiles]) : t("本游戏目录")],
        ["回滚记录", t(!current ? "正在读取" : rollbackId ? "有可回滚记录" : "暂无记录")],
      ]} />
      {pendingStack && <p className="component-stack-pending">
        <strong>{t("画质页草稿 · 共享运行库")}</strong> <span data-copyable>{pendingStack}</span>
      </p>}
      {nativeNeuralRows.length > 0 && (
        <details className="advanced">
          <summary><ChevronRight size={16} />{t("检测到游戏原生神经渲染组件")}</summary>
          <div className="native-neural-list">
            {nativeNeuralRows.map(row => <div className="path" key={row.rel}>{row.rel}</div>)}
          </div>
        </details>
      )}
      <div className="settings-table version-lock">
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
      <GameComponentVersions dir={dir} message={message} library={library} rows={inventory.rows} selection={selection} pending={pending}
        combination={combination} gpuSm={gpuSm} nvidiaPresent={nvidiaPresent} manageNeuralInGraphics={manageNeuralInGraphics}
        focusFixedModel={focusFixedModel} onOpenGraphics={onOpenGraphics} busy={busy || !current} onChange={onChange}
        onBrowse={onBrowse}/>
      {restoreRow}
    </div>
  );
}
const frameDiskInfo:Record<keyof typeof frameRouteLabels, [string,string]> = {
  optifg:["OptiFG 磁盘配置","这些值来自 OptiScaler 配置文件。实际补帧效果请在游戏内查看。"],
  xemfg:["XeMFG 磁盘配置","这些值来自 XeMFG 配置文件。当前没有 XeMFG 专用的实时帧率或倍率读数。"],
  "xemfg-optiscaler":["XeMFG 磁盘配置","插件和宿主来自游戏目录。实际补帧倍率请在游戏内的 OptiScaler 菜单中查看。"],
};

function executableLabels(running:string, draft:string, dir:string) {
  const paths = [running,draft];
  const names = paths.map(file=>splitModulePath(file)[1]);
  if (!sameExecutable(names[0],names[1],dir)) return names;
  const base = gamePathKey(dir);
  const prefix = base.endsWith("/") ? base : base + "/";
  return paths.map(file=>gamePathKey(file,dir).startsWith(prefix) ? file.slice(prefix.length) : file);
}

function splitModulePath(fullPath: string): [string, string] {
  const index = Math.max(fullPath.lastIndexOf("\\"), fullPath.lastIndexOf("/"));
  if (index < 0) return ["", fullPath];
  return [fullPath.slice(0, index + 1), fullPath.slice(index + 1)];
}

function RuntimePanel({
  result,
  inv,
  appliedAt,
  target,
  architecture,
  frozen,
  pendingMode,
  onSnapshot,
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
  target: string;
  architecture: string;
  frozen?: RuntimeSnapshot;
  pendingMode?: string | number;
  onSnapshot: (value: RuntimeSnapshot | null) => void;
  routeLabel?: string;
  pendingRouteLabel?: string;
  launchRevision: number;
  auto: boolean;
  onAutoChange: (auto: boolean) => void;
  result: Runtime | null;
  inv: Inventory | null;
  appliedAt?: number;
  onRuntime: (r: Runtime) => void;
  onInventory: (value: Inventory | null) => void;
  message: MessageFn;
  active: boolean;
}) {
  const [moduleQuery, setModuleQuery] = useState(""),
    [graphicsOnly, setGraphicsOnly] = useState(false),
    [copiedKey, setCopiedKey] = useState("");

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
    if (windowHidden()) return;
    getBridge()
      .componentInventory(dir)
      .then((i) => {
        if (alive) onInventory(i.ok ? i : null);
      })
      .catch(() => {
        if (alive) onInventory(null);
      });
    return () => {
      alive = false;
    };
  }, [dir, active, refreshToken, onInventory]);
  const pollDelay = result?.processState === "stopped" ? 20000 : 5000;
  const { busy, settled, error: probeError, refresh } = useRuntimeProbe({ dir, active, target,
    revision:refreshToken, launch:launchRevision, autoDelay:auto ? pollDelay : undefined, onRuntime });
  const now = useVerificationClock(active, [
    result?.checkedAt, result?.nr.at, result?.mfg.at, result?.mfg.fpsAt, result?.standalone?.at,
  ], result?.processState === "running" ? 5000 : undefined);
  const pipelineGroups = useMemo(
    () => (inv?.rows?.length ? buildPipelineGroups(inv.rows, status) : []),
    [inv?.rows, status],
  );
  const presentPipelineCount = useMemo(
    () => (inv?.rows ? inv.rows.filter((r) => r.present).length : 0),
    [inv?.rows],
  );
  const readings = runtimeReadings(result, target, now, {appliedAt, inventory:inv});
  const liveProcess = readings.matched;
  const moduleIndex = useMemo(() => runtimeModuleIndex(liveProcess ? result?.modules : undefined, dir, inv, target),
    [liveProcess, result?.modules, dir, inv, target]);
  const capture = (at: number) => runtimeSnapshot({runtime:result, target, now:at, modules:moduleIndex.files, status, appliedAt, inventory:inv});
  const current = readings.matched ? capture(now) : null;
  function freeze() {
    const next = capture(Date.now());
    if (next) onSnapshot(next);
  }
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
  const mfgHeading = t(usesFramePanel(status?.graphicsRoute?.route) ? "DLSS-G 运行诊断" : "DLSS-G / 多帧生成");
  const isFilteringModules = Boolean(moduleQuery.trim() || graphicsOnly);
  const modulesCopied = copiedKey === "modules";
  return (
    <div className="tab-panel-body" data-runtime-ready={settled || undefined}>
      <div className="section-toolbar">
        <h2>{t("运行时检测")}</h2>
        <div className="inline-actions">
          <button type="button" onClick={freeze} disabled={!current || busy}
            title={t(current ? "保存当前检测值，刷新时继续对比" : "等待目标游戏运行后再冻结快照")}>
            <Camera size={15} aria-hidden="true" />{t(frozen ? "更新快照" : "冻结快照")}
          </button>
          {frozen && <button type="button" onClick={() => onSnapshot(null)}>{t("解除快照")}</button>}
          <button disabled={busy} onClick={refresh}>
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
      {probeError && <p className="error" role="status">{probeError}</p>}
      {result && (
        <>
          {result.process?.exe && <p className="runtime-exe-banner">{t(liveProcess ? "运行中的程序" : "可执行文件")} · <span className="path">{result.process.exe}</span></p>}
          {readings.other && <p className="runtime-exe-banner">{t("检测目标")} · <span className="path">{target}</span></p>}
          {result.processState === "running" && (
            <Facts className="diag-specs runtime-process" rows={[
              ["进程 ID", result.process?.pid ?? "—", true],
              ["目标架构", architecture],
              ["检测时间", sampleTime(result.checkedAt)],
              ["进程匹配", t(!readings.fresh ? "运行记录已过期" : readings.matched ? "目标进程匹配" : "目标进程未匹配"), false, readings.matched ? "ok" : "muted"],
            ]} />
          )}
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
            <RuntimeTelemetry result={result} mfgHeading={mfgHeading} readings={readings} current={current}
              now={now} status={status} pendingMode={pendingMode} copiedKey={copiedKey} copySnippet={copySnippet} />
          )}
          {readings.matched && result.standalone && <section className="runtime-block"><h2>{t("独立加载实际参数")}</h2><StandaloneRuntimeFacts runtime={result} readings={readings} /></section>}
          {readings.matched && readings.overlays && <RuntimeOverlayEvidence overlays={readings.overlays} />}
          <p className="muted runtime-checked-note">
            <span>
              {t("检测于 {0}", [new Date(result.checkedAt).toLocaleTimeString(locale())])}
            </span>
            {" · "}
            {t("DLL 加载不代表渲染已生效。")}
            {readings.fps && <span>{t("输出比取自插件帧率采样，未测量显示器呈现帧率或输入延迟。")}</span>}
          </p>
        </>
      )}
      {frozen && <RuntimeComparison frozen={frozen} current={current} pendingMode={pendingMode} />}
      {status?.graphicsRoute && usesFramePanel(status.graphicsRoute.route) && <section className="runtime-block" aria-label={t(frameDiskInfo[status.graphicsRoute.route][0])}>
        <h2>{t(frameDiskInfo[status.graphicsRoute.route][0])}</h2>
        <FrameSettingsReadout installed={status.graphicsRoute}/>
        <p className="footnote">{t(frameDiskInfo[status.graphicsRoute.route][1])}</p>
      </section>}
      {result ? (
        <>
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
          {!!result.modules?.length && (
            <details data-verification-target="modules" className="advanced runtime-modules-details">
              <summary>
                <ChevronRight size={16} />
                <span>{t("已加载模块")}</span>
                <small>
                  {!liveProcess && <>{t(readings.fresh ? "目标进程未匹配" : "运行记录已过期")} · </>}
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
            : <>{t("暂无本次检测结果，请重试。")} <button onClick={refresh}>{t("重试")}</button></>}
        </Empty>
      )}
    </div>
  );
}
