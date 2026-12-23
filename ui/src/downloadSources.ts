import { readStorage, removeStorage, writeStorage } from "./storage.ts";

export type DownloadSourcePriority = "mirror" | "official";
export type DownloadSourceConfig = {
  mirror: string;
  priority: DownloadSourcePriority;
};

export const DOWNLOAD_SOURCES_KEY = "neuralframe.downloadSources";
const LEGACY_MIRROR_KEY = "neuralframe.githubMirror";
const LEGACY_PRIORITY_KEY = "neuralframe.downloadSourcePriority";

const listeners = new Set<() => void>();

function normalizePriority(value: unknown): DownloadSourcePriority {
  return value === "official" ? "official" : "mirror";
}

function normalizeConfig(config: Partial<DownloadSourceConfig>): DownloadSourceConfig {
  return {
    mirror: typeof config.mirror === "string" ? config.mirror.trim() : "",
    priority: normalizePriority(config.priority),
  };
}

function notifyListeners() {
  listeners.forEach(listener => listener());
}

export function subscribeDownloadSources(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readDownloadSources(): DownloadSourceConfig {
  const raw = readStorage(DOWNLOAD_SOURCES_KEY);
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw) as { v?: unknown; mirror?: unknown; priority?: unknown };
      if (parsed && typeof parsed === "object" && typeof parsed.mirror === "string") {
        return normalizeConfig({
          mirror: parsed.mirror,
          priority: parsed.priority as DownloadSourcePriority,
        });
      }
    } catch {
      /* Ignore corrupted JSON and fall back to legacy keys. */
    }
  }
  return normalizeConfig({
    mirror: readStorage(LEGACY_MIRROR_KEY) || "",
    priority: normalizePriority(readStorage(LEGACY_PRIORITY_KEY)),
  });
}

export function saveDownloadSources(next: DownloadSourceConfig): {
  ok: boolean;
  active: DownloadSourceConfig;
} {
  const normalized = normalizeConfig(next);
  const payload = JSON.stringify({
    v: 1,
    mirror: normalized.mirror,
    priority: normalized.priority,
  });
  if (!writeStorage(DOWNLOAD_SOURCES_KEY, payload)) {
    return { ok: false, active: readDownloadSources() };
  }
  // Best-effort cleanup of legacy keys; DOWNLOAD_SOURCES_KEY takes precedence on restart.
  removeStorage(LEGACY_MIRROR_KEY);
  removeStorage(LEGACY_PRIORITY_KEY);
  notifyListeners();
  return { ok: true, active: normalized };
}

export function resetDownloadSources(): boolean {
  // Keep an explicit direct setting even if a legacy mirror cannot be removed.
  return saveDownloadSources({ mirror: "", priority: "mirror" }).ok;
}
