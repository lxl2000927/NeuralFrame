import type { BatchScanProgress, BatchScanTask } from "../types";

// One copy of the arrays per batch. A terminal event carries the complete
// snapshot, including any rows still queued in the renderer.
export function mergeBatchEvents(base: BatchScanTask, events: BatchScanProgress[]) {
  if (base.status !== "running") return {task:base, gap:false};
  let {rows, rowDirs = [], currentGame} = base;
  let latest = rows.length;
  for (const event of events) {
    if (event.taskId !== base.id) continue;
    if (event.status !== "running") return {task:event.task, gap:false};
    latest = Math.max(latest, event.index);
    if (!event.row) {
      if (event.index === rows.length) currentGame = event.currentGame;
      continue;
    }
    if (event.index !== rows.length + 1) continue;
    if (rows === base.rows) {
      rows = rows.slice();
      rowDirs = rowDirs.slice();
      while (rowDirs.length < base.rows.length) rowDirs.push("");
    }
    rows.push(event.row);
    rowDirs.push(event.dir || "");
    currentGame = event.currentGame;
  }
  const task = rows === base.rows && currentGame === base.currentGame ? base : {...base, rows, rowDirs, currentGame};
  return {task, gap:latest > rows.length};
}

export function createBatchQueue(publish: (task:BatchScanTask) => void, read: () => Promise<BatchScanTask | null>) {
  let current: BatchScanTask | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue: BatchScanProgress[] = [];
  let closed = false, syncing = false;

  function flush(base: BatchScanTask, canSync = true) {
    clearTimeout(timer);
    timer = undefined;
    const {task, gap} = mergeBatchEvents(base, queue);
    queue = [];
    if (current !== task) publish(task);
    current = task;
    if (gap && canSync) void repair(task);
  }

  async function repair(expected: BatchScanTask) {
    syncing = true;
    // Queue new rows while the snapshot is in flight. A terminal notification
    // may overtake the read and must never be replaced by a running snapshot.
    const fresh = await read().catch(() => null);
    syncing = false;
    if (closed || current !== expected) return;
    const valid = fresh?.id === expected.id &&
      (fresh.status !== "running" || fresh.rows.length >= expected.rows.length);
    flush(valid ? fresh : expected, false);
  }

  return {
    start(task: BatchScanTask) { if (!closed) flush(task); },
    receive(event: BatchScanProgress) {
      if (closed || (current && (current.status !== "running" || current.id !== event.taskId))) return;
      queue.push(event);
      const base = current;
      if (!base) return;
      if (event.status !== "running") flush(base);
      else if (!timer && !syncing) timer = setTimeout(() => flush(base), 40);
    },
    close() {
      closed = true;
      clearTimeout(timer);
      queue = [];
    },
  };
}
