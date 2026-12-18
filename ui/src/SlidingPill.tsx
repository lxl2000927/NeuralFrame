import { useLayoutEffect, useRef } from "react";
import { onWindowVisibility, windowHidden } from "./windowVisibility";
import { bindPillDrag, pillControls, trackBorder, type DragAxis, type PillRect, type ReleaseVelocity } from "./pillDrag";
import { slideDuration } from "./motionTiming";

export function SlidingPill({ activeSelector, activeKey, kind = "tab", revealInline = false, dragAxis }: {
  activeSelector: string;
  activeKey: string;
  kind?: "nav" | "tab" | "segment";
  revealInline?: boolean;
  dragAxis?: DragAxis;
}) {
  const pillRef = useRef<HTMLSpanElement>(null);
  const positionedKey = useRef(activeKey);
  const syncSelection = useRef<() => void>(undefined);

  useLayoutEffect(() => {
    const pill = pillRef.current!;
    const track = pill.parentElement!;
    let last: PillRect | undefined;
    // This is a live declaration. Read it after binding the gesture styles.
    const trackStyle = getComputedStyle(track);
    let border: ReturnType<typeof trackBorder>;

    function applyClip(box: PillRect | undefined, targetEl?: HTMLElement | null) {
      if (!box?.width || !box.height || track.hasAttribute("data-dragging")) {
        pill.style.removeProperty("clip-path");
        return;
      }
      const scroller = targetEl && targetEl.parentElement !== track && track.contains(targetEl.parentElement)
        ? targetEl.parentElement : null;
      if (!scroller) {
        pill.style.removeProperty("clip-path");
        return;
      }
      const sr = scroller.getBoundingClientRect();
      const clipTop = Math.max(0, sr.top - box.y);
      const clipBottom = Math.max(0, box.y + box.height - sr.bottom);
      if (clipTop + clipBottom >= box.height) pill.style.clipPath = "inset(100%)";
      else if (clipTop > 0.5 || clipBottom > 0.5) pill.style.clipPath = `inset(${clipTop}px 0 ${clipBottom}px 0)`;
      else pill.style.removeProperty("clip-path");
    }

    function place(box: PillRect | undefined, animate: boolean, reveal: boolean, targetEl?: HTMLElement | null,
      release?: ReleaseVelocity, trackRect?: DOMRect) {
      if (!box?.width || !box.height) {
        last = undefined;
        delete track.dataset.pillReady;
        return;
      }
      const bounds = trackRect ?? track.getBoundingClientRect();
      const left = box.x - bounds.left - border.left;
      const next = {
        x: left + track.scrollLeft, y: box.y - bounds.top - border.top + track.scrollTop,
        width: box.width, height: box.height, stretchX:box.stretchX, stretchY:box.stretchY,
      };
      if (revealInline && reveal && track.scrollWidth > track.clientWidth) {
        // Scroll only the strip. A verification link may have focused a control in the panel.
        const delta = left < 0 ? left : Math.max(0, left + box.width - track.clientWidth);
        if (delta) track.scrollLeft += delta;
      }
      const samePos = last && Math.abs(last.x - next.x) < 0.5 && Math.abs(last.y - next.y) < 0.5 &&
          Math.abs(last.width - next.width) < 0.5 && Math.abs(last.height - next.height) < 0.5 &&
          last.stretchX === next.stretchX && last.stretchY === next.stretchY;
      // Only clip immediately on instant/scroll/resize updates; animated slides sync clip-path on transitionend.
      if (!animate || !last || samePos) applyClip(box, targetEl);
      else pill.style.removeProperty("clip-path");
      // ResizeObserver also delivers an initial notification. An unchanged destination
      // must not turn off a selection transition already in flight.
      if (samePos) return;
      if (last && animate) {
        const from = pill.getBoundingClientRect();
        const dx = box.x - from.x, dy = box.y - from.y;
        const distance = Math.hypot(dx, dy);
        // CSS retargets the in-flight transform. Only carry velocity towards the
        // actual hit target, never fling a selection past the user's release.
        const speed = release ? (dx * release.x + dy * release.y) / Math.max(1, distance) : 0;
        const duration = Math.max(dragAxis === "vertical" && !release ? 240 : 0, slideDuration(distance, !!release));
        pill.style.setProperty("--slide-duration", duration + "ms");
        if (release) {
          const launch = Math.max(.28, Math.min(.86, .48 + speed * .2));
          const rebound = !revealInline && distance < 140 ? 1.15 : 1;
          pill.style.setProperty("--ease-slide", `cubic-bezier(.18,${launch},.3,${rebound})`);
        } else pill.style.removeProperty("--ease-slide");
      }
      pill.toggleAttribute("data-instant", !last || !animate);
      if (last?.width !== next.width) pill.style.width = `${next.width}px`;
      if (last?.height !== next.height) pill.style.height = `${next.height}px`;
      const scale = next.stretchX || next.stretchY
        ? ` scale(${1 + (next.stretchX || 0)}, ${1 + (next.stretchY || 0)})`
        : " scale(var(--hold-x, 1), var(--hold-y, 1))";
      pill.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)${scale}`;
      if (!last) track.dataset.pillReady = "true";
      last = next;
    }

    const owner = track.closest<HTMLElement>(".page-slot");
    const visible = () => !windowHidden() && !owner?.hidden;
    const selected = () => track.querySelector<HTMLElement>(activeSelector);
    function position(animate: boolean, reveal: boolean) {
      if (!track.hasAttribute("data-dragging")) {
        const active = selected();
        place(active?.getBoundingClientRect(), animate, reveal, active);
      }
    }
    const drag = dragAxis && bindPillDrag(track, pill, dragAxis, (box, bounds) => place(box, false, false, null, undefined, bounds), (target, velocity) => {
      if (!visible()) return;
      const dest = target ?? selected();
      place(dest?.getBoundingClientRect(), true, !!target, dest, velocity);
      if (target) {
        target.focus({ preventScroll: true });
        if (!target.matches(activeSelector)) target.click();
      }
    });
    syncSelection.current = () => { if (visible()) position(true, true); };
    const resize = new ResizeObserver(() => {
      border = trackBorder(trackStyle);
      position(false, true);
    });
    const resume = () => {
      resize.disconnect();
      drag?.cancel();
      last = undefined;
      if (!visible()) { delete track.dataset.pillReady; return; }
      border = trackBorder(trackStyle);
      position(false, true);
      resize.observe(track);
      track.querySelectorAll(pillControls).forEach(control => resize.observe(control));
    };
    const visibility = new MutationObserver(resume);
    const onVisibility = () => {
      visibility.disconnect();
      if (owner && !windowHidden()) visibility.observe(owner, { attributes: true, attributeFilter: ["hidden"] });
      resume();
    };
    const unsubscribe = onWindowVisibility(onVisibility);
    onVisibility();
    const onScroll = (event: Event) => {
      if (visible() && event.target !== track) position(false, false); // Sidebar items can scroll inside the track.
    };
    const onSettled = (event: TransitionEvent) => {
      if (event.target === pill && event.propertyName === "transform" && visible() && !track.hasAttribute("data-dragging")) {
        const active = selected();
        applyClip(active?.getBoundingClientRect(), active);
      }
    };
    track.addEventListener("scroll", onScroll, true);
    pill.addEventListener("transitionend", onSettled);
    return () => {
      drag?.dispose();
      resize.disconnect();
      visibility.disconnect();
      unsubscribe();
      track.removeEventListener("scroll", onScroll, true);
      pill.removeEventListener("transitionend", onSettled);
      delete track.dataset.pillReady;
      syncSelection.current = undefined;
    };
  }, [activeSelector, revealInline, dragAxis]);

  useLayoutEffect(() => {
    const track = pillRef.current?.parentElement;
    if (track) track.dataset.value = activeKey;
    if (positionedKey.current !== activeKey) {
      positionedKey.current = activeKey;
      syncSelection.current?.();
    }
  }, [activeKey, activeSelector, revealInline]);
  return <span ref={pillRef} className={kind === "segment" ? "segment-thumb" : "sliding-pill"} aria-hidden="true" data-kind={kind} />;
}
