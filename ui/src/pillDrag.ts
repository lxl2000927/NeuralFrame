export type DragAxis = "horizontal" | "vertical" | "grid";
export type PillRect = Pick<DOMRect, "x" | "y" | "width" | "height">;
type PillControl = HTMLButtonElement | HTMLInputElement;
export const pillControls = 'button, input[type="radio"]';

function controlAt(element: Element) {
  const control = element.closest<PillControl>(pillControls) ?? element.closest("label")?.control;
  if (control instanceof HTMLButtonElement || (control instanceof HTMLInputElement && control.type === "radio")) return control;
}

export function bindPillDrag(track: HTMLElement, axis: DragAxis,
  preview: (box: PillRect) => void, finish: (target?: PillControl) => void) {
  const listeners = new AbortController();
  let cancel: (() => void) | undefined;
  let suppressClick = false;
  track.dataset.pillAxis = axis;

  track.addEventListener("pointerdown", down => {
    if (cancel || down.button !== 0 || !down.isPrimary) return;
    suppressClick = false;
    const control = down.target instanceof Element ? controlAt(down.target) : undefined;
    if (control && (!track.contains(control) || control.matches(":disabled, [aria-disabled=true]"))) return;
    const pillEl = track.querySelector<HTMLElement>(".sliding-pill")!;
    const face = pillEl.getBoundingClientRect();
    const pillHidden = pillEl.style.clipPath === "inset(100%)";
    const navScroller = axis === "vertical" ? track.querySelector<HTMLElement>(".nav-primary") : null;
    const navRect = navScroller?.getBoundingClientRect();
    const faceInsideNav = navRect && (!control || navScroller?.contains(control));
    const faceTop = faceInsideNav ? Math.max(face.top, navRect.top) : face.top;
    const faceBottom = faceInsideNav ? Math.min(face.bottom, navRect.bottom) : face.bottom;
    const onFace = track.hasAttribute("data-pill-ready") && !pillHidden && faceBottom > faceTop &&
      down.clientX >= face.left && down.clientX <= face.right &&
      down.clientY >= faceTop && down.clientY <= faceBottom;
    const source = onFace ? face : control?.getBoundingClientRect();
    if (!source) return;
    const { left: sourceLeft, top: sourceTop, width, height } = source;
    const initialTrack = track.getBoundingClientRect();
    const cs = getComputedStyle(track);
    const padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0;
    const padT = parseFloat(cs.paddingTop) || 0, padB = parseFloat(cs.paddingBottom) || 0;
    const grabX = down.clientX - sourceLeft, grabY = down.clientY - sourceTop;
    const gesture = new AbortController();
    const options = { signal: gesture.signal };
    const strip = axis === "vertical" ? track.querySelector<HTMLElement>(".nav-primary") :
      axis === "horizontal" ? track : null;
    const vertical = axis === "vertical";
    const scroller = strip && (vertical ? strip.scrollHeight > strip.clientHeight : strip.scrollWidth > strip.clientWidth) ? strip : null;
    const horizontal = axis === "horizontal" ||
      (axis === "grid" && getComputedStyle(track).gridTemplateRows.split(" ").length === 1);
    let x = down.clientX, y = down.clientY, dragging = false, scrollFrame = 0;

    function draw() {
      const box = track.getBoundingClientRect();
      const left = box.left + track.clientLeft, top = box.top + track.clientTop;
      const minX = left + (scroller && !vertical ? 0 : padL);
      const maxX = Math.max(minX, left + track.clientWidth - (scroller && !vertical ? 0 : padR) - width);
      const minY = top + (scroller && vertical ? 0 : padT);
      const maxY = Math.max(minY, top + track.clientHeight - (scroller && vertical ? 0 : padB) - height);
      preview({
        x: vertical ? box.left + sourceLeft - initialTrack.left : Math.max(minX, Math.min(x - grabX, maxX)),
        y: horizontal ? box.top + sourceTop - initialTrack.top : Math.max(minY, Math.min(y - grabY, maxY)),
        width, height,
      });
    }

    // A held pointer at a clipped edge can reach the remaining tabs. Stop
    // scheduling as soon as the strip stops scrolling or the gesture ends.
    function edgeScroll() {
      scrollFrame = 0;
      if (!scroller) return;
      const box = scroller.getBoundingClientRect();
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) return;
      const near = vertical ? y - box.top : x - box.left;
      const far = vertical ? box.bottom - y : box.right - x;
      const delta = Math.ceil(Math.max(0, 22 - Math.min(near, far)) / 3) * (near < far ? -1 : 1);
      const prop = vertical ? "scrollTop" : "scrollLeft";
      const before = scroller[prop];
      if (!delta) return;
      const instant = document.documentElement.dataset.safeGraphics === "true" || matchMedia("(prefers-reduced-motion: reduce)").matches;
      scroller[prop] += instant ? Math.sign(delta) * (vertical ? scroller.scrollHeight : scroller.scrollWidth) : delta;
      if (scroller[prop] !== before) {
        draw();
        if (!instant) scrollFrame = requestAnimationFrame(edgeScroll);
      }
    }

    function dropTarget() {
      const hit = document.elementFromPoint(x, y);
      if (!hit || !track.contains(hit)) return;
      const target = controlAt(hit);
      if (target) return track.contains(target) && !target.matches(":disabled, [aria-disabled=true]") ? target : undefined;
      // Accept the narrow gutters between tabs, but leave the empty sidebar
      // space above Settings as a place to cancel a drag.
      return Array.from(track.querySelectorAll<PillControl>(pillControls)).find(item => {
        if (item.matches(":disabled, [aria-disabled=true]")) return false;
        const box = item.getBoundingClientRect();
        if (box.width <= 0) return false;
        const top = navScroller?.contains(item) && navRect ? Math.max(box.top, navRect.top) : box.top;
        const bottom = navScroller?.contains(item) && navRect ? Math.min(box.bottom, navRect.bottom) : box.bottom;
        return bottom > top && x >= box.left - 3 && x <= box.right + 3 && y >= top - 3 && y <= bottom + 3;
      });
    }

    function end(target?: PillControl) {
      cancel = undefined;
      gesture.abort();
      cancelAnimationFrame(scrollFrame);
      if (!dragging) return;
      if (track.hasPointerCapture(down.pointerId)) track.releasePointerCapture(down.pointerId);
      delete track.dataset.dragging;
      finish(target);
    }
    cancel = () => end();
    window.addEventListener("pointermove", event => {
      if (event.pointerId !== down.pointerId) return;
      if (!(event.buttons & 1)) { end(); return; }
      x = event.clientX; y = event.clientY;
      if (!dragging) {
        const dx = Math.abs(x - down.clientX), dy = Math.abs(y - down.clientY);
        if ((vertical ? dy : horizontal ? dx : Math.max(dx, dy)) < 5) return;
        dragging = true;
        suppressClick = true;
        track.dataset.dragging = "";
        try { track.setPointerCapture(event.pointerId); } catch {}
      }
      draw();
      if (scroller && !scrollFrame) edgeScroll();
    }, options);
    window.addEventListener("pointerup", event => {
      if (event.pointerId !== down.pointerId) return;
      x = event.clientX; y = event.clientY;
      end(dragging ? dropTarget() : undefined);
    }, options);
    const interrupted = (event: PointerEvent) => { if (event.pointerId === down.pointerId) end(); };
    window.addEventListener("pointercancel", interrupted, options);
    track.addEventListener("lostpointercapture", event => { if (event.target === track) interrupted(event); }, options);
    window.addEventListener("blur", cancel, options);
    window.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        if (dragging) { event.preventDefault(); event.stopPropagation(); }
        end();
      }
    }, options);
  }, { signal: listeners.signal });

  track.addEventListener("click", event => {
    if (suppressClick && event.detail > 0) {
      event.preventDefault();
      event.stopPropagation();
      suppressClick = false;
    }
  }, { capture: true, signal: listeners.signal });
  return {
    cancel: () => cancel?.(),
    dispose() { cancel?.(); listeners.abort(); delete track.dataset.pillAxis; },
  };
}
