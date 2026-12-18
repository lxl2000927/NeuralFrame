import { useEffect, useReducer } from "react";
import { VERIFICATION_FRESH_MS } from "./verificationTrace";
import { onWindowVisibility, windowHidden } from "../windowVisibility";

// A suspended renderer can wake before its timeout runs. Check the same
// deadline on return and release the listeners as soon as it has passed.
export function watchExpiry(deadline: number, expire: () => void) {
  let timer: number;
  const stop = () => {
    window.clearTimeout(timer);
    window.removeEventListener("focus", check);
    unsubscribe();
  };
  const check = () => {
    window.clearTimeout(timer);
    if (windowHidden()) return;
    const remaining = deadline - Date.now();
    if (remaining > 0) {
      timer = window.setTimeout(check, Math.min(remaining, 0x7fffffff));
      return;
    }
    stop();
    expire();
  };
  window.addEventListener("focus", check);
  const unsubscribe = onWindowVisibility(check);
  check();
  return stop;
}

// One timer per visible panel, even when several metrics share a sample.
// Returning to the panel evaluates freshness before its first frame.
export function useVerificationClock(active: boolean, samples: (number | null | undefined)[], tickMs?: number) {
  const [, refresh] = useReducer(tick => tick + 1, 0);
  const now = Date.now();
  let next = Infinity;
  if (active) {
    for (const at of samples) {
      if (!at) continue;
      const deadline = at + VERIFICATION_FRESH_MS + 1;
      if (deadline > now && deadline < next) next = deadline;
    }
    // Only the diagnostics view displays a live age, and only for fresh samples.
    if (tickMs && Number.isFinite(next)) next = Math.min(next, now + tickMs);
  }
  useEffect(() => {
    if (Number.isFinite(next)) return watchExpiry(next, refresh);
  }, [next]);
  return now;
}
