import { useLayoutEffect, useRef, type RefObject } from "react";
import { animateMotion, motionEnabled } from "./motion";

type Place = { x: number; y: number; animation?: Animation; dx?: number; dy?: number };

// Measure only on list changes. offsetTop/Left ignore our in-flight translate;
// carry over the unplayed part before redirecting a row on another keystroke.
export function useListMotion(container: RefObject<HTMLElement | null>, selector: string,
  revision: unknown, active = true, fadeNew = true) {
  const previous = useRef<Map<HTMLElement, Place>>(new Map());
  useLayoutEffect(() => {
    const root = container.current;
    const last = previous.current;
    const next = new Map<HTMLElement, Place>();
    previous.current = next;
    if (active && root && motionEnabled() && !root.closest("[hidden], [data-scrolling]")) {
      const rows = root.querySelectorAll<HTMLElement>(selector);
      // For large libraries, leave visibility and layout to content-visibility.
      if (rows.length <= 64) {
        for (const row of rows) {
          if (row.offsetHeight) next.set(row, { x: row.offsetLeft, y: row.offsetTop });
        }
      }
    }
    for (const [row, old] of last) {
      const current = next.get(row);
      if (current && current.x === old.x && current.y === old.y) {
        next.set(row, old);
        continue;
      }
      const progress = old.animation?.effect?.getComputedTiming().progress ?? 1;
      old.animation?.finish();
      if (!current) continue;
      const dx = old.x - current.x + (old.dx || 0) * (1 - progress);
      const dy = old.y - current.y + (old.dy || 0) * (1 - progress);
      if (Math.hypot(dx, dy) > 420) continue;
      current.dx = dx;
      current.dy = dy;
      current.animation = animateMotion(row, [
        { translate: `${dx}px ${dy}px` }, { translate: "0 0" },
      ], { duration: 165 });
    }
    if (fadeNew && last.size && next.size <= 24) {
      for (const [row, current] of next) {
        if (!last.has(row)) current.animation = animateMotion(row, [{ opacity: .5 }, { opacity: 1 }], { duration: 120 });
      }
    }
  }, [container, selector, revision, active, fadeNew]);
  useLayoutEffect(() => () => {
    previous.current.forEach(place => place.animation?.finish());
    previous.current.clear();
  }, []);
}
