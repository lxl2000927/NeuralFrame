export type NoticeTone = "ok" | "error" | "info";
export type NoticeAction = { label: string; detail?: string; onClick: () => void };
export type MessageFn = (text: string, tone?: NoticeTone, actions?: NoticeAction[]) => void;
export type RecentGame = { dir: string; at: number; route?: string; managed?: boolean };
export type Game = {
  searchAliases?: string[];
  key: string;
  name: string;
  dir: string;
  launcher: string;
  poster: string | { url: string; custom?: boolean; tall?: boolean } | null;
  appid?: string | null;
  storeId?: string | null;
  favorite?: boolean;
  movedFrom?: string;
  hero?: string | null;
  tile?: string | null;
  cached?: { dir?: string; exe?: string | null; exes?: string[]; searchAliases?:string[]; titlePending?:boolean; api?: string | null; apiLabel?: string; ok?: boolean; installable?: boolean; dx12?: boolean; reason?: string; dlss?: string | null; hasDlss?: boolean; addon?: boolean; optiscaler?: boolean; managed?: boolean } | null;
};
export type ForeignInstallInfo = {
  id: string;
  tool: string;
  route?: string | null;
  exe?: string | null;
  date?: string | null;
  filesCount?: number;
  summary: string;
};
export type ReShadeEarlyLoadInfo = {
  needed: boolean;
  addons: string[];
  targets?: { iniRel: string; addons: string[] }[];
};
export type Model = {
  id: string;
  name: string;
  version?: string;
  catalogDate?: string;
  downloadId?: string;
  downloadSize?: number;
  importedAt?: string;
  availableOnDisk?: boolean;
  role?: string;
  sha256?: string | null;
  size?: number;
  architectures?: string[];
  smCounts?: Record<string, number>;
  compatStatus?: string;
  compatBadge?: string;
  compatReason?: string;
  sourceType?: string;
  upstreamRepo?: string;
  description?: string;
  bundled?: boolean;
  downloadable?: boolean;
};
export type CoCheck = {
  ok: boolean;
  badge?: string;
  message: string;
  [key: string]: unknown;
};
export type VramBudget = {
  resolution?: string;
  baseGame1080pMB?: number;
  criticalHeadroomMB?: number;
  warningHeadroomMB?: number | null;
  estimatedTotalMB?: number;
  vramTotalMB?: number | null;
  headroomMB?: number | null;
  usagePercent?: number | null;
  level?: string;
  totalAddedOverheadMB?: number;
  neuralOverheadMB?: number;
  mfgOverheadMB?: number;
  summary?: string;
};
export type ResourcePreset = "auto" | "saving" | "full";
export type ResourceTier = "saving" | "full";
export type EnvironmentState = 'enabled' | 'disabled' | 'unknown';
export type EnvironmentSnapshot = {
  checkedAt: number; build: number | null; ubr: number | null; wddm: string | null;
  hags: { preference: EnvironmentState; effective: EnvironmentState; source: string };
  adapterStatus?: 'ok' | 'unknown';
  adapters: { name: string; kind: 'integrated' | 'discrete' | 'virtual' | 'basic' | 'unknown'; driver?: string }[];
  hybridGraphics: boolean | null;
  vcRuntime: { x86: 'available' | 'missing' | 'unknown'; x64: 'available' | 'missing' | 'unknown' };
};
export type PreflightCheck = { id:string; level:'block'|'warn'|'info'; feature:string; reason:string; action?:'scheduling'|'perApp'|'vcRuntime'; files?:string[] };
export type DeploymentIssue = { rel:string; kind:'missing'|'changed'|'unreadable'|'notWritable'; phase:'preflight'|'beforeCommit'|'afterCommit' };
export type DeploymentOutcome = 'notStarted'|'rolledBack'|'recoveryPending'|'changedAfterCommit';
export type OverlayEvidence = { status:'ok'|'unreadable'|'unknown'; loaded:string[]; background:string[]; checkedAt:number };
export type StatusDiagnostics = {
  checks?: PreflightCheck[];
  preflightId?: string;
  gameName?: string;
  graphicsApi?: string;
  hardwareProfile?: string;
  hardwareProfileLabel?: string;
  resourcePreset?: ResourcePreset;
  resourceTier?: ResourceTier;
  resourceLabel?: string;
  neuralStatus?: string;
  mfgStatus?: string;
  dllConflicts?: { severity?: string; message?: string; code?: string }[];
  errorLogs?: string[];
  foreignInstalls?: ForeignInstallInfo[];
  reshadeEarlyLoad?: ReShadeEarlyLoadInfo;
  backupStatus?: string;
  combinedStatus?: string;
  combinedBadge?: string;
  coExecution?: {
    bothActive?: boolean;
    dllConflicts?: StatusDiagnostics["dllConflicts"];
    slChainCheck?: CoCheck;
    motionVectorCheck?: CoCheck;
    hudFlickerCheck?: CoCheck;
    reflexCheck?: CoCheck;
    backupCheck?: CoCheck;
    vramBudget?: VramBudget;
    dlssCompat?: {
      mode?: string;
      summary?: string;
      hook?: string;
      avoidedConflict?: string;
    };
  };
};
type NativeRuntimeFile = { rel: string; version: string | null };
export type EngineInfo = {
  version?: string; packageId?: string | null; recommended?: boolean; recommendedVersion?: string;
  verified?: boolean; compatible?: boolean; reason?: string; sha256?: string;
  capabilities?: { diagnosticLogging?: boolean; nrPassPlacement?: boolean; dlssCustomScaleMin?: number; spatialUpscaling?:boolean; [key: string]: unknown };
};
export type MfgAdvanced = {
  model?: number; structure?: number; tone?: number; characterMask?: boolean; character?: number; diagnosticLogging?: boolean;
};
export type NativeRuntimeKind = "sr" | "rr" | "fg" | "streamline";
export type GraphicsRouteSettings = {
  neural?:boolean; multiplier?:number; sceneCut?:boolean; engine?:"DLSS"|"XeSS";
  buildId?:string; mfgPackageId?:string; srMode?:string; dlssQuality?:"Quality"|"Performance"; xessQuality?:"Quality"|"Performance"; rrMode?:"Off"|"Mixed"|"Performance";
  xeMode?:"auto"|"compatibility"; intelPackageId?:string; upgradeHost?:boolean; nativeRuntimes?:NativeRuntimeKind[];
};
export type GraphicsRouteStatus = Omit<GraphicsRouteSettings,"multiplier"|"engine"> & {
  route:string; exePath:string; filesPresent:boolean; error?:string; providerVersion?:string; intelVersion?:string; driverDefault?:boolean;
  hostVersion?:string; controlRel?:string; vendor?:"nvidia"|"xemfg";
  multiplier?:number|null; enabled?:boolean|null; dynamic?:boolean|null; engine?:"DLSS"|"XeSS"|"FSR FG";
};
export type Status = {
  graphicsRoute?: GraphicsRouteStatus | null;
  installedRoute?: string | null;
  encore?: {available:boolean; reason?:string | null; version:string; installed:boolean; filesPresent?:boolean;
    exePath?:string; proxy?:string; error?:string; hasNativeDlss:boolean; settings:EncoreSettings;
    engine?:EngineInfo; recommendedVersion?:string; capabilities?:EngineInfo['capabilities']};
  standaloneProfile?: { defaults?: ProxySettings; target: ProxySettings; saved: ProxySettings | null; adapterVersion: number | null } | null;
  launcherProtected?: boolean;
  nativeRuntimeStack?: {
    indexAvailable: boolean;
    indexMissing?: boolean;
    sr?: NativeRuntimeFile;
    fg?: NativeRuntimeFile;
    streamline?: NativeRuntimeFile;
  } | null;
  configuredRuntimeStack?: string | null;
  configuredRuntimeStacks?: { neural?: string; mfg?: string };
  ok: boolean;
  cancelled?: boolean;
  message?: string;
  exePath?: string;
  graphicsApi?: string;
  hardwareProfile?: string;
  hardwareProfileSource?: HardwareProfileSource;
  hardwareProfileInfo?: HardwareProfile;
  hardwareProfiles?: Record<string, HardwareProfile>;
  resourcePreset?: ResourcePreset;
  resourceTier?: ResourceTier;
  autoResourceTier?: ResourceTier;
  defaultRuntimeStack?: string;
  gameName?: string;
  bitness?: number;
  diagnostics?: StatusDiagnostics;
  hardware?: { os?:string; gpu?: { name?: string; driver?:string; nvidiaPresent?: boolean | null; vramTotalMB?: number | null; architecture?: { family?: string; sm?: string | null } } };
  neural?: {
    installed?: boolean;
    runtimeVersion?: string;
    overallStatus?: string;
    overallBadge?: string;
    dependencies?: {
      hasNeuralDll?: boolean; hasConsumer?: boolean; hasDlssSrDll?: boolean; hasFeeder?: boolean;
      feederFileVersion?: string | null;
      dlssSrVersion?: string | null;
      consumerAddons?: string[];
      reshadeInstalled?: boolean;
      optiInstalled?: boolean;
    };
    gpuCompatibility?: { compatible?: boolean; status?: string; reason?: string; badge?: string };
    mode?: string;
    currentModel?: Model;
    rememberedModelId?: string | null;
    latestCompatibleModel?: Model | null;
    availableModels?: Model[];
    configuredRuntimeStack?: string;
    runtimeStacks?: RuntimeStack[];
    runtimeStack?: string | null;
  };
  mfg?: {
    engine?: EngineInfo; advanced?: MfgAdvanced; version?: string; packageId?: string;
    status?: string;
    statusBadge?: string;
    dlssg?: { version?: string; exists?: boolean; valid?: boolean };
    streamline?: { interposerVersion?: string | null };
    knownGame?: { title?: string; notes?: string };
    gpuSupport?: { nativeX2?: boolean; nativeX3X4?: boolean; unlockRequiredForX3X4?: boolean; modeBadges?: Record<string, { status: string; badge: string }> };
    runtimeVerification?: { effectiveMultiplier?: number | null };
    currentConfig?: { installed?:boolean; backend?:string; version?:string; mode?: string; settings?: { qualityGuardMode?: number; xemfgStandalone?: number } };
  };
};
export type Details = {
  ok: boolean;
  cancelled?: boolean;
  linux?: boolean;
  protonRequired?: boolean;
  launcherProtected?: boolean;
  currentDlss?: { rel: string; version?: string | null; bitness?: number } | null;
  newDlss?: string | null;
  addon?: boolean;
  reshade?: { installed?: boolean; version?: string | null };
  optiscaler?: { installed?: boolean; version?: string | null; nativeVulkan?:boolean; settings?:import("../../src/shared/optiscaler-controls.js").OptiValues;
    missingAcceleration?:import("../../src/shared/optiscaler-controls.js").AccelerationField[];
    presets?: {enabled:boolean; folder?:string; unavailable?:boolean; truncated?:boolean;
      items:{name:string; values:import("../../src/shared/optiscaler-controls.js").OptiValues}[]} };
  reason?: string;
  exePath?: string;
  api?: string;
  hasBackup?: boolean;
  files?: { name: string; version?: string; rel: string; featureMismatch?:boolean }[];
  exes?: GameExecutable[];
  targetPreflightId?: string;
  recommendedRoute?: string;
  installedRoute?: string;
  installedExe?: string;
  installedApi?: string;
  installedApiLabel?: string;
  installedReShadeProxy?: "dxgi" | "d3d11";
  preferredOptiVersion?: string;
  antiCheatWarning?: boolean;
  antiCheatComponents?: string[];
  foreignInstalls?: ForeignInstallInfo[];
};
export type GameExecutable = {
  performanceMonitor?: {installed:boolean; mode?:number; corner?:number};
  path: string; rel: string; api: string; apiLabel: string; bitness: number; size: number;
  recommendedRoute?: string | null; recommendationReason?: string | null; launcherProtected?: boolean;
  apiOverride?: string; reshadeProxy?: string; hasNativeDlss?: boolean; hasNativeUpscaler?: boolean;
  hasXeMfgDx12Upscaler?: boolean;
  hasXeMfgVkUpscaler?: boolean;
  hasXeMfgDlssSrDx12?: boolean; hasXeMfgDlssSrVk?: boolean; hasXeMfgDlssFgDx12?: boolean;
  hasXeMfgDlssRrDx12?: boolean; hasXeMfgDlssRrVk?: boolean;
  xeMfgOptiHost?: "dx12"|"dx12-vulkan"|null;
  xeMfgHostCurrent?:boolean;
  optiFgHost?:boolean; hasOptiFgDx12Upscaler?:boolean; optiFgInputs?:string[];
  hasOptiScalerConfig?:boolean;
  hasNativeFg?: boolean;
  hasNativeDlssFg?: boolean;
  hasGameStreamlineFg?: boolean;
  steamMiles?: boolean;
  sm86NativeKinds?: NativeRuntimeKind[];
  hasAnrAddonHost?: boolean;
  classicMfgIssue?: string | null;
  classicMfgBackend?: string;
  emulator?: { name: string; system?: string; hint?: string }; installIssue?: string;
  antiCheatWarning?: boolean;
  antiCheatComponents?: string[];
};
export type Draft = {
  neuralMode: string;
  neuralModelId: string;
  mfgMode: string;
  resourcePreset: ResourcePreset;
  runtimeStack: string;
  hdrCompatibility: boolean;
};
export type EncoreSettings = {
  runtimeFiles?: import("../../src/shared/encore-runtimes.js").EncoreRuntime[];
  mfgMode:string; neuralMode:string; neuralModelId:string; upscaling:string; motion:string;
  nrResolution:string; nrScale:number; nrPasses:number;
  nrPass1Placement?:string; nrPass2Placement?:string; nrPass3Placement?:string; nrPass4Placement?:string;
  dlssRenderScale?:string; dlssCustomScale?:number;
  spatialSharpness?:number; spatialAa?:string; spatialAaPlacement?:string; spatialAaQuality?:string;
};
export type RuntimeItem = {
  requestedMode?: string;
  appliedMode?: string;
  dynamicSupported?: boolean | null;
  state: string;
  label: string;
  detail: string;
  at?: number;
  fpsAt?: number;
  requestedMultiplier?: number;
  appliedMultiplier?: number;
  providerPresentations?: number;
  sourceFps?: number;
  reportedOutputFps?: number;
  source?: string;
  evidence?: string;
};
export type Runtime = {
  overlays?: OverlayEvidence;
  standalone?: {
    at: number; settings: ProxySettings; enabled: boolean; pending: boolean;
    evaluations: number; failures: number;
    actual: { stage: number; scale: number; passes: number; width: number; height: number;
      extentWidth: number; extentHeight: number; gpuMs: number } | null;
    stack: { fg: string | null; streamline: string | null; ota: boolean };
  };
  ok: boolean;
  message?: string;
  checkedAt: number;
  processState: string;
  process?: {exe: string; pid?: number; startedAt?: string; processBirth?: string; moduleError?: string | null} | null;
  lastApplied?: { at: string; restartRequired?: boolean; exePath?: string };
  nr: RuntimeItem;
  mfg: RuntimeItem;
  warnings?: string[];
  modules?: { name: string; path: string }[];
};
export type ProxySettings = Record<string, number | boolean | string>;
export type FileRow = {
  scope?: 'game' | 'shared';
  selectionTarget?: boolean;
  nativeRuntimeTarget?: boolean;
  featureMismatch?: boolean;
  nativeNeural?: boolean;
  externalOwner?: string;
  bitness?: number | null;
  routeSha256?: string;
  receiptSha256?: string;
  proxyRoute?: string;
  recordedVersion?: string;
  writtenAt?: string | null;
  name: string;
  rel: string;
  version?: string;
  category: string;
  present: boolean;
  size: number;
  source?: string;
  sha256?: string;
  lockState?: string;
};
export type Inventory = {
  ok: boolean;
  exePath?: string;
  lastApplied?: Runtime["lastApplied"] | null;
  message?: string;
  rows: FileRow[];
  lock?: { at: string } | null;
};
export type PreviewImpactRole =
  | "input" | "model" | "frame-generation" | "runtime" | "loader" | "motion"
  | "plugin" | "config" | "shader" | "record";
export type PreviewImpactAction = "write" | "restore" | "remove" | "reuse" | "keep";
export type PreviewImpactEntry = {
  role: PreviewImpactRole;
  scope: "game" | "shared";
  action: PreviewImpactAction;
  /** Game-relative path for in-game files, file name for cross-game resources. */
  file: string;
  /** Exact plan row key, used to locate the row in the file table. */
  path: string;
  provider?: string;
  version?: string;
};
export type PreviewImpact = {
  schema: "neuralframe-preview-impact";
  version: 1;
  kind: string;
  entries: PreviewImpactEntry[];
  counts: {
    game: Record<PreviewImpactAction, number>;
    shared: Record<PreviewImpactAction, number>;
  };
  unclassified: number;
  sharedChanges: number;
};
export type Preview = {
  checks?: PreflightCheck[];
  notices?: string[];
  lock?: Inventory["lock"];
  clearedSelections?: number;
  optionalDependencies?: string[];
  backupBytes?: number;
  impact?: PreviewImpact;
  token: string;
  dir: string;
  kind: string;
  rows: {
    rel: string;
    action: string;
    purpose?: 'reuse' | 'optional' | 'required';
    before?: { version?: string | null; sha256?: string; size?: number } | null;
    after?: { version?: string | null; sha256?: string; size?: number } | null;
    source?: string;
    backup?: { version?: string | null; create?: boolean } | null;
  }[];
  conflicts: string[];
  antiCheat?: { components: string[] };
  installRisk?: {
    route: string;
    exe: string;
    opti?: { version: string; devices: string[]; warnings: string[]; notes: string[] };
  };
  externalSteps?: { file: string; args: string[] }[];
};
export type ManagedUpdateChange = {
  rel: string;
  action: string;
  beforeVersion?: string | null;
  afterVersion?: string | null;
  size?: number;
};
export type ManagedUpdateGame = {
  checks?: PreflightCheck[];
  issues?: DeploymentIssue[];
  outcome?: DeploymentOutcome;
  dir: string;
  name: string;
  route?: string;
  status?: "ready" | "up-to-date" | "skipped";
  files?: number;
  bytes?: number;
  reason?: string;
  changes?: ManagedUpdateChange[];
  updated?: boolean;
  error?: string;
  warning?: string;
};
export type ManagedUpdateProgress = { dir: string; name?: string; index: number; total: number };
export type ManagedUpdateResult = Result & { token?: string; games?: ManagedUpdateGame[]; updatedCount?: number };
export type ResetGame = {dir:string; name:string; files?:number; restored?:boolean; error?:string; warning?:string};
export type ResetProgress = {dir:string; index:number; total:number};
export type ResetResult = Result & {games?:ResetGame[]; removedPackages?:number; removedBytes?:number};
export type Result = {
  checks?: PreflightCheck[];
  issues?: DeploymentIssue[];
  outcome?: DeploymentOutcome;
  componentName?:string;
  componentVersion?:string;
  package?:{component:string;version:string};
  compatibility?:ComponentCompatibility;
  ok: boolean;
  message?: string;
  code?: string;
  cancelled?: boolean;
  discarded?: boolean;
  preview?: Preview;
  recoveryBlocked?: boolean;
  dependencies?: string[];
  downloads?: { name: string; size: number }[];
  recordWarning?: string;
  mfgResult?: { skipped?: boolean } | null;
};
export type CompatibilityReport = {
  schema:"neuralframe-compatibility-report";version:1;generatedAt:string;readOnly:true;complete?:boolean;total?:number;
  scanStatus?:"stopped"|"error";
  rows:{name:string;exe?:string;candidateCount?:number;driverHint?:"afmf"|"afmf-fullscreen"|null;status:"supported"|"verify"|"unsupported"|"error";api:string;bitness:32|64|null;
    nativeDlss:boolean;nativeFg:boolean;nativeDlssFg:boolean;antiCheat:boolean;routes:string[];recommendedRoute:string;message:string}[];
};
export type BatchScanTaskStatus = "running"|"done"|"stopped"|"error";
export type BatchScanTask = {
  id:string;
  status:BatchScanTaskStatus;
  total:number;
  startedAt:string;
  finishedAt:string|null;
  currentGame:string|null;
  rows:CompatibilityReport["rows"];
  rowDirs?:string[];
  report?:CompatibilityReport;
  message?:string;
};
export type BatchScanProgress =
  | {taskId:string;status:"running";total:number;index:number;currentGame:string|null;row?:CompatibilityReport["rows"][number];dir?:string}
  | {taskId:string;status:Exclude<BatchScanTaskStatus, "running">;task:BatchScanTask};
export type GamePreset = ReturnType<typeof import("../../src/core/preset-contract").createPreset>;
export type DownloadSourceOptions = {mirror:string;priority:"mirror"|"official"};
export type DownloadCancelOptions = {discard:true; discardToken:string} | {discard?:false};
export type Progress = {
  name: string;
  stage: string;
  discardToken?: string;
  loaded?: number;
  total?: number;
  index?: number;
  count?: number;
  overallLoaded?: number;
  overallTotal?: number;
  source?: string;
  sourceReason?: string;
  connections?: number;
  id?: string;
};
export type ComponentCompatibility = {
  legacyOnly?: boolean;
  gameSelectable?: boolean;
  nativeOnly?: boolean;
  releaseVersions?: string[];
  patchCheck?: boolean;
  verificationIssue?: "failed" | "known-issue";
  assessment?: "supported" | "verify" | "unsupported" | "route" | "route-version" | "internal";
  kind?: "selectable" | "route" | "pending" | "internal";
  ready: boolean; label: string; reason: string;
};
export type ModelRequirements = {architectures: string[]; source: "fingerprint" | "catalog" | "binary"};
export type ComponentSource = {name: string; url?: string; kind?: "project" | "release"};
export type RemovableVersion = {id:string; name:string; version:string; reason:string; source?:string};
export type Library = {
  ok: boolean;
  code?: string;
  message?: string;
  root: string;
  definitions: Record<string, { name: string; internal?: boolean; pinned?: boolean; files?: string[] }>;
  packages: {
    id: string;
    component: string;
    version: string;
    source: string;
    releaseUrl?: string | null;
    files?: {rel: string; sha256: string; size: number; version?: string | null; bitness?: number | null}[];
    present: boolean;
    engine?: EngineInfo;
    compatibility: ComponentCompatibility;
    modelRequirements?: ModelRequirements;
  }[];
  warnings?: string[];
  runtimePacks: {
    repository?: string;
    upstreams?: ComponentSource[];
    id: string;
    component: string;
    packageIds?: string[];
    compatibility: ComponentCompatibility;
    modelRequirements?: ModelRequirements;
    name: string;
    version: string;
    size: number;
    downloaded: boolean;
    stored?: boolean;
    engine?: EngineInfo;
    url?: string;
    sha256?: string;
    files?: {path: string; sha256: string; size: number}[];
    cacheRoot?: string;
  }[];
  profile?: { selected: Record<string, string>; policies?: Record<string, import("../../src/shared/game-version-policy.js").GameVersionPolicy> };
  optiscalerBuilds?: import("../../src/shared/game-version-policy.js").OptiScalerPolicyBuild[];
  defaultOptiVersion?: string;
  inventory?: Inventory;
  rollback?: { id: string } | null;
  updates?: Updates;
  cache?: {
    totalBytes: number;
    removableBytes: number;
    partialBytes: number;
    packages: {id:string;component:string;version:string;source:string;at?:string|null;lastUsedAt?:string|null;size:number;removable:boolean;selected:boolean;bundled:boolean;protectedReason:string}[];
  };
};
export type ComponentAddition = { component: string; repo: string; tag: string; version: string; assetName?: string; assetUrl?: string };
export type ComponentAdditions = { checkedAt: string; items: ComponentAddition[] };
export type GithubAccess = { configured:boolean; available:boolean };
export type GithubQuota = { limit:number; remaining:number; resetAt:number };
export type Updates = {
  access?: GithubAccess;
  accessProblem?: "invalid" | "locked";
  quota?: GithubQuota;
  versionSource?: "public" | "mixed" | "token" | "anonymous";
  indexSchema?: 2 | 3;
  indexGeneratedAt?: string;
  indexProblem?: "expired" | "invalid" | "unavailable";
  indexFallbackFrom?: 3;
  indexFallbackReason?: "expired" | "invalid" | "unavailable";
  lastCompleteAt?: string;
  apiNextCheckAt?: number;
  repositoryChecks?: Record<string, {at:string; completeAt?:string; coverage:"full"|"partial"|"latest"; source?:"public"|"direct"|"published"}>;
  unavailableRepos?: string[];
  indexUnavailable?: boolean;
  optionalSourceStaleCount?: number;
  initialCheck?: boolean;
  freshAdditions?: ComponentAddition[];
  recentAdditions?: ComponentAdditions;
  recentModelAdditions?: ComponentAdditions;
  withdrawn?: {provider:string; component:string; tag:string; packageId:string}[];
  publishedCheck?: {at:string;checked:number;total:number};
  checkedAt: string | null;
  nextCheckAt?: number;
  cached?: boolean;
  candidates: {
    id: string;
    component: string;
    tag: string;
    name: string;
    url?: string;
    size: number;
    repo: string;
    version?: string;
    releaseOnly?: boolean;
    prerelease?: boolean;
    releaseUrl?: string;
    publishedAt?: string;
    provider?: string;
    downloadId?: string;
    cachedPackageId?: string;
    requiresArchiveDownload?: boolean;
    pairedPackId?: string;
    catalogModelId?: string;
    downloadable: boolean;
    stale?: boolean;
    sha256?: string | null;
    compatibility?: ComponentCompatibility;
    engine?: EngineInfo;
    modelRequirements?: ModelRequirements;
  }[];
  errors: { provider: string; message: string }[];
};
export type Settings = {
  folders: string[];
  hidden?: string[];
  stateFile: string;
  closeToTray: boolean;
  autoScanDrives: boolean;
  safeGraphics: boolean;
  rememberWindow: boolean;
  groupGamesByStore: boolean;
  roots: string[];
  excludedRoots: string[];
  posterDir: string;
  posterCount: number;
};
export type HistoryRow = {
  id: string;
  name: string;
  dir: string;
  date: string;
  action: string;
  route?: string;
  exe?: string;
  api?: string;
  added: number;
  replaced: number;
  imported?: boolean;
  files?: { rel: string; action: string; before?: string; after?: string; beforeHash?: string; afterHash?: string }[];
  configuration?: Record<string, string | null>;
};
export type OverlayPrefs = {
  enabled: boolean;
  theme: string;
  hotkey: { key: number; mods: number };
  custom?: { name: string; accent: string } | null;
};
export type OverlayResult<T> = { ok: true; value: T } | { ok: false; error: string };
export type OverlayEntry = { id: string; name: string; builtin?: boolean; architecture: number; ready: boolean; sha256?: string | null };
export type OverlayInstallation = { id: string; overlayId: string; name: string; directory: string; file: string; architecture: number; sha256: string };
export type OverlayLibrary = { overlays: OverlayEntry[]; installations: OverlayInstallation[]; errors: string[] };
export type OverlayBridgeState = { listening: boolean; connected: boolean; game: boolean; addon: boolean; addonFile?: string | null };
export interface Lab {
  boot(): Promise<{
    version: string;
    theme: string;
    lang?: string;
    safeGraphics?: boolean;
    maximized?: boolean;
    groupGamesByStore?: boolean;
  }>;
  window(action: string): Promise<{ maximized?: boolean } | void>;
  onWindowFocus?(fn: (focused: boolean) => void): () => void;
  onWindowVisibility?(fn: (visible: boolean) => void): () => void;
  onWindowMaximized?(fn: (maximized: boolean) => void): () => void;
  library(): Promise<Game[]>;
  bundledDlssVersion?(): Promise<string | null>;
  artFetch(
    dir: string,
    name: string,
    appid?: string | null,
    kind?: "tile" | "cover" | "hero",
    options?: { retry?: boolean; invalidUrl?: string },
  ): Promise<{ cover?: string; hero?: string; tile?: string; error?: string }>;
  scanCards(dirs: string[]): Promise<NonNullable<Game["cached"]>[]>;
  scan(dir: string): Promise<NonNullable<Game["cached"]>>;
  details(dir: string, priority?: "selection"): Promise<Details>;
  enhancedStatus(dir: string, profileId?: string, priority?: "selection"): Promise<Status>;
  enhancedApply(
    dir: string,
    config: Partial<Draft> & {hardwareProfile?: string; route?: "encore" | import("../../src/shared/install-routes.js").ComponentRoute; performanceMonitor?:number | {install?:true;mode?:number;corner?:number}; graphics?:GraphicsRouteSettings; exePath?: string; apiOverride?: string; encore?: Partial<EncoreSettings>;
      encorePackageId?:string; mfgPackageId?:string; mfgAdvanced?:MfgAdvanced; resetNeuralTuning?:boolean; replaceComponentModel?:boolean; expectedComponentModel?:string; rememberNeuralModelOnly?:boolean; applyEnginePolicy?:boolean},
    token?: string,
  ): Promise<Result>;
  componentInventory(dir: string): Promise<Inventory>;
  componentRuntime(dir: string): Promise<Runtime>;
  componentLock(dir: string, on: boolean): Promise<Result>;
  componentPrepare(ids: string[], source?: DownloadSourceOptions | string): Promise<Result>;
  componentCancelPrepare(options?:DownloadCancelOptions): Promise<Result>;
  onComponentProgress(fn: (p: Progress) => void): () => void;
  onJob(fn: (event: { dir?: string; code: string; params?: unknown; data?: unknown }) => void): () => void;
  restoreGame(dir: string, token?: string): Promise<Result>;
  restoreStatus(dir: string): Promise<{ canRestore: boolean }>;
  libraryComponents(dir?: string, view?: "catalog" | "engines"): Promise<Library>;
  librarySelection(dir: string, includePresetRollback?: boolean): Promise<Result & {selected?: Record<string,string>; policies?: NonNullable<Library["profile"]>["policies"]; presetRollback?: {id:string; name:string; files:number}}>;
  libraryCheck(manual?:boolean): Promise<Updates & Result>;
  libraryGithubToken(value:string|null): Promise<Result & {access?:GithubAccess;quota?:GithubQuota}>;
  libraryDownload(id: string, source?: DownloadSourceOptions | string): Promise<Result>;
  libraryCancel(options?:DownloadCancelOptions): Promise<Result>;
  onLibraryProgress(fn: (p: Progress) => void): () => void;
  librarySelect(
    dir: string,
    selection: Record<string, string>,
  ): Promise<Result>;
  librarySavePolicies(
    dir: string,
    patch: Record<string, import("../../src/shared/game-version-policy.js").GameVersionPolicy | null>,
  ): Promise<Result & { policies?: Record<string, import("../../src/shared/game-version-policy.js").GameVersionPolicy> }>;
  libraryApply(
    dir: string,
    token?: string,
    selection?: Record<string, string>,
    mode?: "patch",
    presetName?: string,
  ): Promise<Result>;
  libraryCheckRuntime(id: string): Promise<Result>;
  libraryRollback(dir: string, id: string, token?: string): Promise<Result>;
  libraryImport(component: string): Promise<Result>;
  libraryRemovalVersions(): Promise<Result & {versions?:RemovableVersion[]}>;
  libraryCacheInfo(): Promise<Result & {cache?:Library["cache"]}>;
  libraryRemoveVersions(ids:string[]): Promise<Result & {removedVersions?:number;warning?:string}>;
  libraryCleanCache(options?:{component?:string;olderThanDays?:number}): Promise<Result & {removedPackages?:number;removedBytes?:number;warning?:string;cache?:Library["cache"]}>;
  addGame(): Promise<{ dir?: string; ok?: boolean } | string | null>;
  addFolder(): Promise<unknown>;
  setPoster(dir: string): Promise<string | null>;
  hide(dir: string): Promise<boolean>;
  unhide(dir: string): Promise<boolean>;
  removeFolder(dir: string): Promise<unknown>;
  launchGame(dir: string): Promise<Result>;
  launchGameExe?(dir: string, exePath?: string): Promise<Result>;
  toggleFavorite(dir: string, on?: boolean): Promise<Result & { favorite?: boolean }>;
  acknowledgePresetMoves(dirs: string[]): Promise<Result>;
  reshadeEarlyLoad(dir: string, token?: string): Promise<Result & { addons?: string[] }>;
  previewManagedUpdates(): Promise<ManagedUpdateResult>;
  applyManagedUpdates(token: string, selectedDirs: string[]): Promise<ManagedUpdateResult>;
  onManagedUpdatesProgress(fn: (progress: ManagedUpdateProgress) => void): () => void;
  open(dir: string): Promise<unknown>;
  openComponentFolder(dir: string, rel: string, scope: 'game' | 'shared'): Promise<Result>;
  openProject(dest: string | {componentSource: string}): Promise<unknown>;
  settings(): Promise<Settings>;
  setTheme(theme: string): Promise<unknown>;
  setLang(lang: string): Promise<string>;
  setTrayLabels(labels: { show: string; quit: string }): Promise<unknown>;
  setSafeGraphics(on: boolean): Promise<{ ok: boolean; on: boolean; effective?: boolean }>;
  setRememberWindow(on: boolean): Promise<boolean>;
  setGroupGamesByStore(on: boolean): Promise<boolean>;
  excludeRoot(dir: string): Promise<unknown>;
  restoreScanRoot(dir: string): Promise<boolean>;
  resetLibrary(): Promise<boolean>;
  setCloseToTray(on: boolean): Promise<unknown>;
  setAutoScanDrives(on: boolean): Promise<unknown>;
  history(): Promise<{ rows: HistoryRow[]; warning?: boolean }>;
  clearHistory(): Promise<Result>;
  overlayPreferences(): Promise<{
    ok: boolean;
    value: OverlayPrefs;
    error?: string;
    code?: string;
  }>;
  saveOverlayPreferences(
    patch: Partial<OverlayPrefs>,
  ): Promise<{ ok: boolean; value: OverlayPrefs; error?: string }>;
  overlays(): Promise<OverlayResult<OverlayLibrary>>;
  overlayBridge(): Promise<OverlayResult<OverlayBridgeState>>;
  overlayAdd(): Promise<OverlayResult<OverlayEntry | null>>;
  overlayRemove(id: string): Promise<OverlayResult<void>>;
  overlaySource(): Promise<OverlayResult<void>>;
  overlayInstall(id: string): Promise<OverlayResult<OverlayInstallation | null>>;
  overlayUninstall(id: string): Promise<OverlayResult<void>>;
  previewDiagnostics(
    dir: string,
    mode?: "share" | "full",
    activity?: string,
  ): Promise<Result & { previewText?: string; shareToken?: string }>;
  discardDiagnosticsPreview(token: string): Promise<boolean>;
  saveDiagnostics(dir: string, activity: string, mode?: "share" | "full", shareToken?: string): Promise<Result>;
  presetExport(preset: GamePreset): Promise<Result & {file?:string}>;
  presetImport(): Promise<Result & {preset?:GamePreset}>;
  gamesBatchScan(dirs:string[]):Promise<Result & {task?:BatchScanTask;report?:CompatibilityReport}>;
  gamesBatchScanState():Promise<Result & {task?:BatchScanTask|null}>;
  gamesBatchScanStop(taskId:string):Promise<Result & {stopping?:boolean}>;
  onBatchScanProgress(callback:(progress:BatchScanProgress)=>void):()=>void;
  gamesExportScan(report:CompatibilityReport,format:"json"|"csv"):Promise<Result & {file?:string}>;
  /* ---- 补齐：preload 已暴露、UI 此前未声明的接口 ---- */
  checkUpdate(refresh?: boolean): Promise<UpdateInfo>;
  setBackgroundUpdates(enabled:boolean):Promise<UpdateInfo>;
  onUpdateState(callback:(state:UpdateInfo)=>void):()=>void;
  downloadUpdate():Promise<UpdateInfo & Result>;
  cancelUpdateDownload():Promise<void>;
  applyUpdate():Promise<Result>;
  rollbackUpdate():Promise<Result>;
  onUpdateProgress(callback:(progress:{phase:string;received:number;total:number})=>void):()=>void;
  copyText(text: string): Promise<boolean>;
  enhancedHardware(forceRefresh?: boolean, includeDisplay?: boolean): Promise<HardwareResult>;
  getEnvironment(options?:{forceRefresh?:boolean}):Promise<EnvironmentSnapshot>;
  gamePreflight(id: string, selection?: {index:number; route:string; mfgMode:string}):Promise<PreflightCheck[]>;
  openGraphicsSettings(target:'scheduling'|'perApp'|'vcRuntime'):Promise<Result>;
  checkBackgroundOverlays():Promise<OverlayEvidence>;
  install(dir: string, exePath: string, route: string, api: string, token?: string, optiSettings?:import("../../src/shared/optiscaler-controls.js").OptiChange): Promise<Result>;
  setApiOverride(dir: string, exePath: string, value: string): Promise<Result>;
  setReshadeProxy(dir: string, exePath: string, value: string): Promise<Result>;
  optiscalerBuilds(dir: string): Promise<{ builds: { version: string; label: string; cached?: boolean }[]; current: string }>;
  setOptiscalerBuild(dir: string, version: string): Promise<string | null>;
  addons(): Promise<AddonRow[]>;
  saveMonitorAddon(bitness: number): Promise<Result>;
  addonToggle(file: string, on: boolean): Promise<Result & { replaced?: string }>;
  addonPick(): Promise<AddonPick | { error: string } | null>;
  addonRemove(file: string): Promise<boolean>;
  addonSave(payload: { path: string; name: string; description: string; tag: string }): Promise<boolean>;
  recents(): Promise<RecentGame[]>;
  addGameByPath(dir: string): Promise<string | null>;
  pathForFile(file: File): string | null;
  gameMenu(dir: string, options?: unknown): Promise<unknown>;
  reset(): Promise<boolean>;
  previewResetDeployments(): Promise<Result & {token?:string; games?:ResetGame[]}>;
  resetWithCache(token?:string): Promise<ResetResult>;
  onResetProgress(fn:(progress: ResetProgress) => void): () => void;
  setSkin(skin: string): Promise<unknown>;
  setRail(rail: string): Promise<unknown>;
}
export type UpdateInfo = {
  current: string;
  latest: string | null;
  newer: boolean;
  status?: string;
  message?: string;
  notes?: string;
  title?: string;
  publishedAt?: string;
  channel?: string;
  platform?:string;canInstall?:boolean;assetName?:string;size?:number;staged?:boolean;
  backgroundUpdates?:boolean;downloading?:boolean;backgroundTransfer?:boolean;prefetched?:boolean;
  progress?:{received:number;total:number};downloadMessage?:string;
  rollbackAvailable?:boolean;updateMessage?:string;
};

export type HardwareProfile = {
  id: string;
  label?: string;
  shortLabel: string;
  gpuSeries: string;
  sm: string;
  ngxArch?: string;
  vramBudgetMB?: number;
  targetResolution: string;
  nrResolutionScale: number;
  nrHookPoint: number;
  nrPasses: number;
  nrMaxWorksets: number;
  mfgStrategy: string;
  mfgLabel?: string;
  nrLabel?: string;
  description?: string;
};
export type HardwareProfileSource = "selected" | "manifest" | "default" | "detected" | "blackwell-mobile" | "low-vram" | "fallback";
export type HardwareInfo = { checkedAt?: number; cpu: string; cpuCores: number; ramGB: number; os: string; gpu: { name: string; driver: string; detected?: boolean; nvidiaPresent?: boolean | null; architecture?: {sm?: string | null}; vramTotalMB: number | null; vramUsedMB: number | null; powerDefaultW: number | null; powerMaxW: number | null }; display?: { resolution?: string; refreshRateHz?: number } | null };
export type HardwareResult = Result & { hardwareProfile: string; hardwareProfileSource?: HardwareProfileSource; hardwareProfiles: Record<string, HardwareProfile>; hardware: HardwareInfo };
export type RuntimeStack = { id: string; name: string; dlssVersion: string; dlssgVersion?: string; streamlineVersion: string; feederVersion: string };

export type NeuralModelInfo = {
  id: string;
  name?: string;
  availableOnDisk?: boolean;
  version?: string;
  size?: number;
  [key: string]: unknown;
};

export type AddonRow = {
  path: string;
  label: string;
  file: string;
  size?: number;
  missing?: boolean;
  version?: string;
  active: boolean;
  custom?: boolean;
  notes?: string[];
  warn?: string | null;
  replaces?: boolean;
  caution?: string;
};
export type AddonPick = { path: string; file: string; size: number; version?: string; suggestedName?: string };

declare global {
  interface Window {
    lab?: Lab;
  }
}
