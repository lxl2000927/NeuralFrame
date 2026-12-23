export type InspectionResult = {
  ok: boolean;
  cancelled?: boolean;
};

export type InspectionEntry<T extends InspectionResult> = {
  dir: string;
  promise: Promise<void>;
  value?: T;
  error?: string;
  cancelled?: boolean;
  expiresAt: number;
  subscribers: number;
};

export function isCancelledInspection(value?: InspectionResult | null): boolean {
  return Boolean(value && !value.ok && value.cancelled === true);
}

export function createInspectionStore<T extends InspectionResult>(options: {
  ttlMs?: number;
  maxEntries?: number;
  maxCancelledRetries?: number;
  now?: () => number;
  formatError?: (error: unknown) => string;
  normalizeDir?: (dir: string) => string;
} = {}) {
  const ttlMs = options.ttlMs ?? 30_000;
  const maxEntries = options.maxEntries ?? 32;
  const maxCancelledRetries = options.maxCancelledRetries ?? 1;
  const now = options.now ?? (() => Date.now());
  const formatError = options.formatError ?? ((error: unknown) =>
    error instanceof Error ? error.message : String(error));
  const normalizeDir = options.normalizeDir ?? ((dir: string) => dir);
  const cache = new Map<string, InspectionEntry<T>>();

  function invalidate(dir: string) {
    const target = normalizeDir(dir);
    for (const [key, entry] of cache) {
      if (normalizeDir(entry.dir) === target) cache.delete(key);
    }
  }

  function clear() {
    cache.clear();
  }

  function get(key: string) {
    return cache.get(key);
  }

  function acquire(key: string, dir: string, read: () => Promise<T>) {
    let entry = cache.get(key);
    let started = false;
    if (!entry || entry.expiresAt <= now()) {
      // Expiry is checked on activation or refresh, never halfway through an
      // edit. A late response can only update its original, detached entry.
      const pending: InspectionEntry<T> = {
        dir,
        expiresAt: Infinity,
        subscribers: 0,
        promise: Promise.resolve(),
      };
      const runAttempt = (attempt: number): Promise<void> =>
        Promise.resolve().then(() => read()).then(
          value => {
            if (isCancelledInspection(value)) {
              // If an active subscriber was unexpectedly superseded (e.g. rapid A->B->A),
              // retry at most maxCancelledRetries times and never loop infinitely.
              if (pending.subscribers > 0 && attempt < maxCancelledRetries && cache.get(key) === pending) {
                return runAttempt(attempt + 1);
              }
              pending.cancelled = true;
              pending.expiresAt = 0;
              if (!pending.subscribers && cache.get(key) === pending) cache.delete(key);
              return;
            }
            pending.value = value;
            pending.cancelled = false;
            pending.expiresAt = value.ok ? now() + ttlMs : 0;
          },
          error => {
            pending.error = formatError(error);
            pending.cancelled = false;
            pending.expiresAt = 0;
          },
        );
      pending.promise = runAttempt(0);
      cache.delete(key);
      cache.set(key, pending);
      if (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
      entry = pending;
      started = true;
    }
    const current = entry;
    current.subscribers++;
    const release = () => {
      current.subscribers = Math.max(0, current.subscribers - 1);
      // Another view mounted in the same navigation can still join this read.
      // A later return to a superseded or cancelled selection must enqueue it again.
      queueMicrotask(() => {
        if (
          !current.subscribers &&
          (current.expiresAt === Infinity || current.cancelled) &&
          cache.get(key) === current
        ) {
          cache.delete(key);
        }
      });
    };
    return { entry: current, started, release };
  }

  return { cache, get, invalidate, clear, acquire };
}
