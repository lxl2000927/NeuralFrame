import { useLayoutEffect, useRef } from "react";
import { onWindowVisibility, windowHidden } from "./windowVisibility";
import { bindPillDrag, pillControls, type DragAxis, type PillRect } from "./pillDrag";
import { notifyGlassDrag } from "./liquid-glass/drag";

export function SlidingPill({ activeSelector, activeKey, kind = "tab", revealInline = false, dragAxis }: {
  activeSelector: string;
  activeKey: string;
  kind?: "nav" | "tab";
  revealInline?: boolean;
  dragAxis?: DragAxis;
}) {
  const pillRef = useRef<HTMLSpanElement>(null);
  const syncSelection = useRef<() => void>(undefined);

  useLayoutEffect(() => {
    const pill = pillRef.current!;
    const track = pill.parentElement!;
    let last: PillRect | undefined;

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

    function place(box: PillRect | undefined, animate: boolean, reveal: boolean, targetEl?: HTMLElement | null) {
      if (!box?.width || !box.height) {
        last = undefined;
        delete track.dataset.pillReady;
        return;
      }
      const bounds = track.getBoundingClientRect();
      const left = box.x - bounds.left - track.clientLeft;
      const next = {
        x: left + track.scrollLeft, y: box.y - bounds.top - track.clientTop + track.scrollTop,
        width: box.width, height: box.height,
      };
      if (revealInline && reveal && track.scrollWidth > track.clientWidth) {
        // Scroll only the strip. A verification link may have focused a control in the panel.
        const delta = left < 0 ? left : Math.max(0, left + box.width - track.clientWidth);
        if (delta) track.scrollLeft += delta;
      }
      const samePos = last && Math.abs(last.x - next.x) < 0.5 && Math.abs(last.y - next.y) < 0.5 &&
          Math.abs(last.width - next.width) < 0.5 && Math.abs(last.height - next.height) < 0.5;
      // Only clip immediately on instant/scroll/resize updates; animated slides sync clip-path on transitionend.
      if (!animate || !last || samePos) applyClip(box, targetEl);
      else pill.style.removeProperty("clip-path");
      // ResizeObserver also delivers an initial notification. An unchanged destination
      // must not turn off a selection transition already in flight.
      if (samePos) return;
      pill.toggleAttribute("data-instant", !last || !animate);
      if (last?.width !== next.width) pill.style.width = `${next.width}px`;
      if (last?.height !== next.height) pill.style.height = `${next.height}px`;
      pill.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`;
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
    const drag = dragAxis && bindPillDrag(track, dragAxis, box => {
      place(box, false, false);
      notifyGlassDrag(pill, true);
    }, target => {
      notifyGlassDrag(pill, false);
      if (!visible()) return;
      const dest = target ?? selected();
      place(dest?.getBoundingClientRect(), true, !!target, dest);
      if (target) {
        target.focus({ preventScroll: true });
        if (!target.matches(activeSelector)) target.click();
      }
    });
    syncSelection.current = () => { if (visible()) position(true, true); };
    const resize = new ResizeObserver(() => position(false, true));
    const resume = () => {
      resize.disconnect();
      drag?.cancel();
      last = undefined;
      if (!visible()) { delete track.dataset.pillReady; return; }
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
    syncSelection.current?.();
  }, [activeKey, activeSelector, revealInline]);
  return <span ref={pillRef} className="sliding-pill" aria-hidden="true" data-kind={kind} />;
}
