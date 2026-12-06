import { useLayoutEffect, useRef } from "react";

type Rect = { x: number; y: number; width: number; height: number };

export function SlidingPill({ activeSelector, activeKey, kind = "tab", revealInline = false }: {
  activeSelector: string;
  activeKey: string;
  kind?: "nav" | "tab";
  revealInline?: boolean;
}) {
  const pillRef = useRef<HTMLSpanElement>(null);
  const syncSelection = useRef<() => void>(undefined);

  useLayoutEffect(() => {
    const pill = pillRef.current!;
    const track = pill.parentElement!;
    let last: Rect | undefined;

    function position(animate: boolean, reveal: boolean) {
      const target = track.querySelector<HTMLElement>(activeSelector);
      const box = target?.getBoundingClientRect();
      if (!box?.width || !box.height) {
        last = undefined;
        delete track.dataset.pillReady;
        return;
      }
      const bounds = track.getBoundingClientRect();
      const left = box.left - bounds.left - track.clientLeft;
      const next = {
        x: left + track.scrollLeft, y: box.top - bounds.top - track.clientTop + track.scrollTop,
        width: box.width, height: box.height,
      };
      if (revealInline && reveal && track.scrollWidth > track.clientWidth) {
        // Scroll only the strip. A verification link may have focused a control in the panel.
        const delta = left < 0 ? left : Math.max(0, left + box.width - track.clientWidth);
        if (delta) track.scrollLeft += delta;
      }
      // ResizeObserver also delivers an initial notification. An unchanged destination
      // must not turn off a selection transition already in flight.
      if (last && Math.abs(last.x - next.x) < 0.5 && Math.abs(last.y - next.y) < 0.5 &&
          Math.abs(last.width - next.width) < 0.5 && Math.abs(last.height - next.height) < 0.5) return;
      pill.toggleAttribute("data-instant", !last || !animate);
      pill.style.width = `${next.width}px`;
      pill.style.height = `${next.height}px`;
      pill.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`;
      track.dataset.pillReady = "true";
      last = next;
    }

    syncSelection.current = () => position(true, true);
    const resize = new ResizeObserver(() => position(false, true));
    resize.observe(track);
    track.querySelectorAll("button").forEach(button => resize.observe(button));
    const onScroll = (event: Event) => {
      if (event.target !== track) position(false, false); // Sidebar items can scroll inside the track.
    };
    track.addEventListener("scroll", onScroll, true);
    return () => {
      resize.disconnect();
      track.removeEventListener("scroll", onScroll, true);
      delete track.dataset.pillReady;
      syncSelection.current = undefined;
    };
  }, [activeSelector, revealInline]);

  useLayoutEffect(() => { syncSelection.current?.(); }, [activeKey, activeSelector, revealInline]);
  return <span ref={pillRef} className="sliding-pill" aria-hidden="true" data-kind={kind} />;
}
