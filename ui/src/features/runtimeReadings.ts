import { gamePathKey, otherRunningExecutable, sameExecutable } from "../domain.ts";
import type { Inventory, OverlayEvidence, Runtime, RuntimeItem, Status } from "../types";
import { freshVerificationSample } from "./verificationTrace.ts";

// A driver preference of 1 means "default" in setup. A numeric observation
// from a plug-in is a multiplier, including when the observed value is 1.
function pluginMode(mode?: string, multiplier?: number) {
  if (mode === "dynamic" || mode === "follow") return mode;
  if (!multiplier || !Number.isFinite(multiplier) || multiplier <= 0) return undefined;
  return multiplier === 1 ? "x1" : multiplier;
}

export function savedFrameMode(status?: Status) {
  const mode = status?.mfg?.currentConfig?.mode;
  return mode === "follow" && status?.graphicsRoute?.driverDefault ? 1 : mode;
}

// A probe can report a running process without being able to read its path.
// Only a positive match can light up the game header or a module on disk.
export function runtimeProcess(runtime: Runtime | null | undefined, target: string | undefined, now: number) {
  const fresh = !!runtime?.ok && freshVerificationSample(runtime.checkedAt, now);
  const running = fresh && runtime?.processState === "running";
  const other = running ? otherRunningExecutable(runtime, target) : undefined;
  const matched = running && sameExecutable(runtime?.process?.exe, target);
  return { fresh, running, matched, other };
}

export type RuntimeContext = {
  appliedAt?: number;
  inventory?: Pick<Inventory, "ok" | "exePath" | "lastApplied"> | null;
};

// Multiple panels can finish a read at different times. Only a successful,
// newer probe of this directory can replace the current value.
export function newestRuntime(current: Runtime | null, next: Runtime) {
  if (!next.ok || !Number.isFinite(next.checkedAt)) return current;
  if (!current) return next;
  if (current.checkedAt !== next.checkedAt) return current.checkedAt > next.checkedAt ? current : next;
  const prior = Date.parse(current.process?.startedAt || "");
  const started = Date.parse(next.process?.startedAt || "");
  if (Number.isFinite(started) && (!Number.isFinite(prior) || started > prior)) return next;
  if (Number.isFinite(prior) && Number.isFinite(started) && started < prior) return current;
  // Windows reports a 64-bit creation time. Keep the full precision when
  // two process starts land in the same millisecond or have no ISO stamp.
  const birth = next.process?.processBirth;
  const previousBirth = current.process?.processBirth;
  if (birth && previousBirth && /^\d{1,20}$/.test(birth) && /^\d{1,20}$/.test(previousBirth) &&
      (prior === started || (!Number.isFinite(prior) && !Number.isFinite(started)))) {
    const a = BigInt(birth), b = BigInt(previousBirth);
    if (a !== b) return a > b ? next : current;
  }
  // A cached process reading can be paired with a freshly written receipt.
  // Update the boundary only, without changing a single sample timestamp.
  if (next.lastApplied && (!current.lastApplied || Date.parse(next.lastApplied.at) > Date.parse(current.lastApplied.at)))
    return {...current,lastApplied:next.lastApplied};
  return current;
}

export function inventoryApplication(inventory:RuntimeContext["inventory"], target?:string) {
  if (!inventory?.ok || !sameExecutable(inventory.exePath,target)) return null;
  const receipt=inventory.lastApplied;
  return receipt && (!receipt.exePath || sameExecutable(receipt.exePath,target)) ? receipt : null;
}

export type RuntimeOverlayReading = {
  status: OverlayEvidence["status"];
  loaded: string[];
  background: string[];
  checkedAt?: number;
  stale: boolean;
};

// Tie overlay evidence strictly to a matched, fresh game process sample.
// Loaded process modules and background program names stay separate, and an
// unreadable module list is never reported as "none found".
export function runtimeOverlayEvidence(
  runtime: Runtime | null | undefined,
  target: string | undefined,
  now: number,
): RuntimeOverlayReading | null {
  const probe = runtimeProcess(runtime, target, now);
  if (!probe.matched || !runtime?.overlays) return null;
  const raw = runtime.overlays;
  const status: OverlayEvidence["status"] =
    raw.status === "ok" || raw.status === "unreadable" || raw.status === "unknown"
      ? raw.status
      : "unknown";
  const dedupe = (list?: string[]) =>
    [...new Set((list || []).map((item) => String(item || "").trim()).filter(Boolean))];
  const checkedAt = Number.isFinite(raw.checkedAt) && raw.checkedAt > 0 ? raw.checkedAt : undefined;
  const stale = checkedAt != null ? !freshVerificationSample(checkedAt, now) : false;
  return {
    status,
    loaded: dedupe(raw.loaded),
    background: dedupe(raw.background),
    checkedAt,
    stale,
  };
}

// A process probe, plug-in state and an FPS sample have independent lifetimes.
// An untimed module lookup is valid for the probe, never evidence of output.
export function runtimeReadings(runtime: Runtime | null | undefined, target: string | undefined, now: number,
    {appliedAt, inventory}: RuntimeContext = {}) {
  const probe = runtimeProcess(runtime, target, now);
  const { fresh, matched } = probe;
  const started = Date.parse(runtime?.process?.startedAt || "");
  const disk = inventoryApplication(inventory,target);
  const last = runtime?.lastApplied;
  const receipt = last && (!last.exePath || sameExecutable(last.exePath, target)) &&
    (!disk || !Number.isFinite(Date.parse(last.at)) || !Number.isFinite(Date.parse(disk.at)) ||
      Date.parse(last.at) >= Date.parse(disk.at)) ? last : disk;
  const receiptAt = Date.parse(receipt?.at || "");
  const written = Math.max(appliedAt || 0, Number.isFinite(receiptAt) ? receiptAt : 0);
  const restartAfter = Math.max(appliedAt || 0, receipt?.restartRequired && Number.isFinite(receiptAt) ? receiptAt : 0);
  const restart = matched && started < restartAfter;
  const currentSession = matched && Number.isFinite(started) && !restart && (!receipt || Number.isFinite(receiptAt));
  // Keep the tolerance for small clock skew relative to "now". It never
  // permits data from before the process start or a new configuration.
  const current = (at?: number) => currentSession && freshVerificationSample(at, now) &&
    at! >= started && at! >= written;
  function reason(at?: number) {
    if (!matched) return;
    if (restart) return "请重启游戏，再验证本次配置。";
    if (!Number.isFinite(started)) return "尚未确认当前游戏的启动时间。";
    if (receipt && !Number.isFinite(receiptAt)) return "无法确认配置写入时间，等待新数据。";
    if (at && at < started) return "样本早于本次启动，等待新数据。";
    if (at && at < written) return "样本早于本次配置，等待新数据。";
  }
  function readItem(item?: RuntimeItem) {
    const timed = current(item?.at);
    const pending = reason(item?.at);
    const expired = !!item && (!fresh || (matched && !pending && item.at != null && !timed));
    const output = timed && item?.state === "active";
    const mode = timed && !["error","off","restart"].includes(item?.state || "") ? item : undefined;
    return { timed, expired, output, mode, pending };
  }
  const nr = readItem(runtime?.nr);
  const mfg = readItem(runtime?.mfg);
  const standalonePending = runtime?.standalone ? reason(runtime.standalone.at) : undefined;
  const standaloneTimed = current(runtime?.standalone?.at);
  const standaloneExpired = Boolean(runtime?.standalone && (!fresh || (matched && !standalonePending && !standaloneTimed)));
  const standalone = standaloneTimed ? runtime?.standalone : undefined;
  const sample = runtime?.mfg;
  const source = sample?.sourceFps;
  const output = sample?.reportedOutputFps;
  const fps = mfg.output && current(sample?.fpsAt) &&
    source != null && Number.isFinite(source) && source >= 0 &&
    output != null && Number.isFinite(output) && output >= 0
    ? { at: sample!.fpsAt!, source, output, ratio: output > 0 && source > 0 ? output / source : null }
    : null;
  const fpsPending = mfg.output && sample?.fpsAt != null ? reason(sample.fpsAt) : undefined;
  const fpsExpired = mfg.output && !fpsPending && sample?.fpsAt != null && !current(sample.fpsAt);
  const requested = pluginMode(mfg.mode?.requestedMode, mfg.mode?.requestedMultiplier);
  const applied = pluginMode(mfg.mode?.appliedMode, mfg.mode?.appliedMultiplier);
  const overlays = runtimeOverlayEvidence(runtime, target, now);
  return {...probe, started, restart, currentSession, nr, mfg, standalone, standalonePending, standaloneExpired, fps, fpsPending, fpsExpired, requested, applied, overlays};
}

export function inventoryPath(dir: string, row: Inventory["rows"][number]) {
  return gamePathKey(row.scope === "shared" ? row.rel : dir.replace(/[\\/]$/, "") + "/" + row.rel);
}

export const GRAPHICS_MODULE_RE = /^(?:version|dinput8|winmm|dxgi|opengl32|ddraw|d3d\d+(?:on\d+)?r?)\.dll$|^sl\.|\.addon(?:32|64)?$|nvngx|dlss|streamline|reshade|encore|optiscaler|xess|xell|xefx|fidelityfx|fsr|mfg|renodx|vulkan|nvapi|amdxc/i;
type SnapshotFile = {name:string; path:string; version?:string};

export function runtimeModuleIndex(modules: Runtime["modules"], dir: string, inventory?: Inventory | null, target?: string) {
  const rows = inventory?.ok && (!inventory.exePath || sameExecutable(inventory.exePath, target)) ? inventory.rows : [];
  const diskByPath = new Map(rows.filter(row => row.present && !row.featureMismatch).map(row => [inventoryPath(dir, row), row]));
  const files: SnapshotFile[] = [];
  const paths = new Set<string>();
  const unverifiedNames = new Set<string>();
  for (const module of modules || []) {
    if (/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(module.path || "")) {
      const key = gamePathKey(module.path);
      if (paths.has(key)) continue;
      paths.add(key);
      const name = module.name || module.path.split(/[\\/]/).pop() || "";
      const row = diskByPath.get(key);
      if (row || GRAPHICS_MODULE_RE.test(name)) {
        files.push({name, path:module.path, version:row?.version || undefined});
      }
    } else {
      const name = module.name || module.path?.split(/[\\/]/).pop();
      if (name) unverifiedNames.add(gamePathKey(name, dir));
    }
  }
  // A stable order keeps frozen and current paths aligned during a refresh.
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { paths, unverifiedNames, files };
}

// A snapshot only contains the values that were visible at capture. No polling
// references, filenames from other sessions or translatable UI strings.
export function runtimeSnapshot({
  runtime, target, now, modules, status, appliedAt, inventory,
}: {
  runtime?: Runtime | null;
  target?: string;
  now: number;
  modules: SnapshotFile[];
  status?: Status;
} & RuntimeContext) {
  const live = runtimeReadings(runtime, target, now, {appliedAt, inventory});
  if (!runtime?.process?.exe || !live.matched) return null;
  const config = sameExecutable(status?.exePath, target) ? status : undefined;
  return {
    capturedAt: now,
    checkedAt: runtime.checkedAt,
    exe: runtime.process.exe,
    pid: runtime.process.pid,
    startedAt: runtime.process.startedAt,
    processBirth: runtime.process.processBirth,
    savedMode: savedFrameMode(config),
    model: config?.neural?.currentModel?.id,
    requested: live.requested,
    applied: live.applied,
    nr: live.nr.timed ? runtime.nr.label : undefined,
    mfg: live.mfg.timed ? runtime.mfg.label : undefined,
    fps: live.fps,
    modules,
    moduleError: !!runtime.process.moduleError,
  };
}

export type RuntimeSnapshot = NonNullable<ReturnType<typeof runtimeSnapshot>>;

export function differentProcess(a: RuntimeSnapshot, b: RuntimeSnapshot) {
  if (!sameExecutable(a.exe,b.exe) || (a.pid != null && b.pid != null && a.pid !== b.pid)) return true;
  if (a.processBirth && b.processBirth) return a.processBirth !== b.processBirth;
  const first = Date.parse(a.startedAt || ""), second = Date.parse(b.startedAt || "");
  return Number.isFinite(first) && Number.isFinite(second) && first !== second;
}
