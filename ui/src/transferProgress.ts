export type DownloadKind = "library" | "runtime";
export type QueueItem = { key: string; id: string };
export type Transfer = {
  sessionId: number;
  discardToken?: string;
  kind: "prepare" | DownloadKind;
  id?: string;
  name: string;
  stage: string;
  loaded: number;
  total: number;
  index?: number;
  count?: number;
  overallLoaded?: number;
  overallTotal?: number;
  source?: string;
  sourceReason?: string;
  connections?: number;
  speed: number;
  note?: string;
};

// A runtime emits "ready" once per package. Only the last package can
// complete a row. Intermediate events keep their aggregate byte position.
export function transferMeter(row: Transfer) {
  const multi = (row.count ?? 0) > 1;
  const ready = row.stage === "ready" && (!multi || row.index === row.count);
  const total = multi ? row.overallTotal : row.total;
  const loaded = multi ? row.overallLoaded : row.loaded;
  const measurable = total !== undefined && total > 0 && Number.isFinite(total) && loaded !== undefined && Number.isFinite(loaded);
  const showingBytes = row.stage === "download" || (multi && ["prepare", "verify", "ready"].includes(row.stage));
  const percent = ready ? 100 : showingBytes && measurable
    ? Math.max(0, Math.min(multi && row.index !== row.count ? 99 : 100, loaded / total * 100)) : undefined;
  return { multi, ready, percent };
}

// Download controls and the preparation dialog subscribe to byte-level updates.
export function createTransferProgress() {
  let current: Transfer | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    // Only the preparation dialog needs to redraw here for each byte sample.
    // Inline transfers change the provider snapshot only when a different row takes over.
    getTarget: () => current?.kind === "prepare" ? current
      : current?.id ? `${current.kind}:${current.id}` : null,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    publish(next: Transfer | null) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}
