// Independent of the renderer so the same timing rules can be checked at different refresh rates.
export function slideDuration(distance: number, released = false) {
  const travel = Math.min(1, Math.abs(distance) / 420);
  return Math.round(released ? 145 + 95 * travel : 212 + 68 * Math.sqrt(travel));
}

// Use elapsed time for rate-dependent effects, including displays above 60 Hz.
export function lightResponse(seconds: number) {
  return -Math.expm1(-6 * seconds);
}

export function edgeTravel(near: number, far: number, elapsedMs: number) {
  const step = Math.ceil(Math.max(0, 22 - Math.min(near, far)) / 3);
  return step * (near < far ? -1 : 1) * Math.min(50, Math.max(0, elapsedMs)) * .06;
}

export function resistEdge(value: number, min: number, max: number, limit: number) {
  const edge = Math.max(min, Math.min(value, max));
  const extra = value - edge;
  return !extra || limit <= 0 ? edge : edge + extra * limit / (limit * 2 + Math.abs(extra));
}

// Use the last pointer timestamp, not a frame counter. A quick stroke should
// relax even if the pointer stops over a tab without releasing the button.
export function pillStretch(vx: number, vy: number, ageMs: number, full: boolean) {
  const speed = Math.hypot(vx, vy);
  const remaining = 1 - Math.min(1, Math.max(0, ageMs - 8) / 112);
  const pull = Math.min(1, speed / 1.6) * remaining ** 2 * (full ? 1 : .75);
  const alongX = speed ? (vx / speed) ** 2 : 0;
  const stretch = .135 * pull;
  return {
    x: (full ? .029 : .022) + stretch * (alongX - .48),
    y: (full ? .044 : .034) + stretch * (.48 - alongX),
    moving: pull > 0,
  };
}

// Track only consecutive interaction frames, never run a permanent FPS probe.
// Both lens engines receive the same rAF timestamp. Count those frames once.
export function createFrameBudget() {
  let last = -1, normal = 1000 / 60, slow = 0, quick = 0, constrained = false;
  function sample(now: number) {
    if (now === last) return;
    const elapsed = now - last;
    const contiguous = last >= 0 && elapsed > 1 && elapsed < 125;
    last = now;
    if (!contiguous) {
      slow = quick = 0;
      return;
    }
    // Learn the cadence of 90/120/144+ Hz displays without reacting to a single dropped frame.
    normal += (Math.min(elapsed, 1000 / 60) - normal) * (elapsed < normal ? .12 : .025);
    if (elapsed > normal * 1.55) {
      quick = 0;
      if (++slow >= 7) constrained = true;
    } else {
      slow = Math.max(0, slow - 1);
      if (++quick >= 48) constrained = false;
    }
  }
  function pixelRatio(device: number, full: boolean, area: number) {
    const density = Math.min(device > 0 ? device : 1, full ? 2 : 1.5);
    const pixelLimit = full ? 1_200_000 : 650_000;
    const budget = Math.sqrt(pixelLimit / Math.max(1, area));
    // At 100% desktop scale a 1x cap alone would provide no relief.
    const cap = constrained ? Math.min(full ? 1.25 : 1, Math.max(.75, density * .82)) : density;
    return Math.min(density, budget, cap);
  }
  return {sample, pixelRatio};
}
export const glassBudget = createFrameBudget();
