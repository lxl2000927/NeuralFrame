import { motionFrames } from "./motionFrames.ts";
import { notifyGlassDrag } from "./liquid-glass/drag";
import { fullMotion, motionEnabled } from "./motion";
import { edgeTravel, pillStretch, resistEdge } from "./motionTiming";

export type DragAxis = "horizontal" | "vertical" | "grid";
export type PillRect = Pick<DOMRect, "x" | "y" | "width" | "height"> & { stretchX?: number; stretchY?: number };
export type ReleaseVelocity = { x: number; y: number };
type PillControl = HTMLButtonElement | HTMLInputElement;
export const pillControls = 'button, input[type="radio"]';

// clientLeft/clientTop round the border to whole CSS pixels. Under fractional
// desktop scaling the real padding origin can be a third or half a pixel away.
export function trackBorder(style: CSSStyleDeclaration) {
  return { left: parseFloat(style.borderLeftWidth) || 0, top: parseFloat(style.borderTopWidth) || 0 };
}

function controlAt(element: Element) {
  const control = element.closest<PillControl>(pillControls) ?? element.closest("label")?.control;
  if (control instanceof HTMLButtonElement || (control instanceof HTMLInputElement && control.type === "radio")) return control;
}

export function bindPillDrag(track: HTMLElement, pillEl: HTMLElement, axis: DragAxis,
  preview: (box: PillRect, bounds: DOMRect) => void, finish: (target?: PillControl, velocity?: ReleaseVelocity) => void) {
  const listeners = new AbortController();
  let cancel: (() => void) | undefined;
  let suppressClick = false;
  track.dataset.pillAxis = axis;

  track.addEventListener("pointerdown", down => {
    if (cancel || down.button !== 0 || !down.isPrimary) return;
    suppressClick = false;
    const control = down.target instanceof Element ? controlAt(down.target) : undefined;
    if (control && (!track.contains(control) || control.matches(":disabled, [aria-disabled=true]"))) return;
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
    const border = trackBorder(cs);
    const padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0;
    const padT = parseFloat(cs.paddingTop) || 0, padB = parseFloat(cs.paddingBottom) || 0;
    const grabX = down.clientX - sourceLeft, grabY = down.clientY - sourceTop;
    const gesture = new AbortController();
    const options = { signal: gesture.signal };
    const strip = axis === "vertical" ? navScroller :
      axis === "horizontal" ? track : null;
    const vertical = axis === "vertical";
    const scroller = strip && (vertical ? strip.scrollHeight > strip.clientHeight : strip.scrollWidth > strip.clientWidth) ? strip : null;
    const horizontal = axis === "horizontal" ||
      (axis === "grid" && cs.gridTemplateRows.split(" ").length === 1);
    let x = down.clientX, y = down.clientY, dragging = false, drawFrame = 0;
    let lastScroll = 0, remainder = 0;
    let vx = 0, vy = 0, lastMove = down.timeStamp;
    const elastic = motionEnabled() && !scroller;
    const inset = pillEl.classList.contains("segment-thumb") ? 2 : 0;
    const limitX = elastic ? Math.min(2, padL + inset, padR + inset) : 0;
    const limitY = elastic ? Math.min(2, padT + inset, padB + inset) : 0;

    let pressing = false;
    // The press starts only on the visible face. Do not shift the selection
    // to another button or interrupt a slide until the user actually drags.
    if (onFace && elastic && !pillEl.getAnimations().length) {
      pressing = true;
      pillEl.removeAttribute("data-instant");
      pillEl.setAttribute("data-pressed", "");
      const swell = fullMotion() ? .062 : .046;
      pillEl.style.setProperty("--hold-x", String(1 + Math.min(swell * .6, limitX * 2 / width)));
      pillEl.style.setProperty("--hold-y", String(1 + Math.min(swell, limitY * 2 / height)));
      notifyGlassDrag(pillEl, true);
    }
    function releasePress() {
      if (!pressing) return;
      pressing = false;
      pillEl.removeAttribute("data-pressed");
      pillEl.style.removeProperty("--hold-x");
      pillEl.style.removeProperty("--hold-y");
      if (!dragging) notifyGlassDrag(pillEl, false);
    }

    // Preview only the label that would be activated on release. Never
    // change checked state, keyboard focus or the underlying page mid-drag.
    let candidate: PillControl | undefined;
    let pointerMoved = false;
    function previewTarget(next?: PillControl) {
      if (next === candidate) return;
      candidate?.removeAttribute("data-pill-preview");
      candidate = next;
      candidate?.setAttribute("data-pill-preview", "");
    }
    function draw(now: number) {
      drawFrame = 0;
      // Even when the pointer just left the edge, paint the latest position.
      if (scroller && edgeScroll(scroller, now)) drawFrame = motionFrames.input(draw);
      else lastScroll = remainder = 0;
      const box = track.getBoundingClientRect();
      const left = box.left + border.left, top = box.top + border.top;
      const minX = left + (scroller && !vertical ? 0 : padL);
      const maxX = Math.max(minX, left + track.clientWidth - (scroller && !vertical ? 0 : padR) - width);
      const minY = top + (scroller && vertical ? 0 : padT);
      const maxY = Math.max(minY, top + track.clientHeight - (scroller && vertical ? 0 : padB) - height);
      // Use the free space along the track. Clamp the two ends independently
      // so a growing lens cannot create a scrollbar or shift the grab point.
      const px = vertical ? box.left + sourceLeft - initialTrack.left : resistEdge(x - grabX, minX, maxX, limitX);
      const py = horizontal ? box.top + sourceTop - initialTrack.top : resistEdge(y - grabY, minY, maxY, limitY);
      const stretch = elastic && motionEnabled()
        ? pillStretch(vertical ? 0 : vx, horizontal ? 0 : vy, now - lastMove, fullMotion()) : null;
      if (stretch?.moving) drawFrame = motionFrames.input(draw);
      const stretchX = stretch ? Math.min(stretch.x,
        2 * Math.max(0, limitX + Math.min(px - minX, maxX - px)) / width) : 0;
      const stretchY = stretch ? Math.min(stretch.y,
        2 * Math.max(0, limitY + Math.min(py - minY, maxY - py)) / height) : 0;
      // A settling lens still animates after the pointer stops. Hit test only
      // when the pointer or a scrollable strip can change the drop target.
      if (pointerMoved || scroller) {
        previewTarget(dropTarget());
        pointerMoved = false;
      }
      releasePress();
      preview({ x:px, y:py, width, height, stretchX, stretchY }, box);
      notifyGlassDrag(pillEl, true);
    }

    // A held pointer at a clipped edge can reach the remaining tabs. Stop
    // scheduling as soon as the strip stops scrolling or the gesture ends.
    function edgeScroll(strip: HTMLElement, now: number) {
      const box = strip.getBoundingClientRect();
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) return false;
      const near = vertical ? y - box.top : x - box.left;
      const far = vertical ? box.bottom - y : box.right - x;
      const delta = edgeTravel(near, far, lastScroll ? now - lastScroll : 1000 / 60);
      if (!delta) return false;
      lastScroll = now;
      const prop = vertical ? "scrollTop" : "scrollLeft";
      const before = strip[prop];
      const limit = vertical ? strip.scrollHeight - strip.clientHeight : strip.scrollWidth - strip.clientWidth;
      if (!motionEnabled()) {
        strip[prop] = delta > 0 ? limit : 0;
        return false;
      }
      if (delta < 0 ? before <= 0 : before >= limit - .5) return false;
      const target = before + delta + remainder;
      strip[prop] = target;
      // Preserve subpixel travel even when the platform rounds scroll offsets.
      remainder = Math.max(-1, Math.min(1, target - strip[prop]));
      return strip[prop] !== before || Math.abs(target - before) < 1;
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
      motionFrames.cancel(drawFrame);
      releasePress();
      if (!dragging) return;
      previewTarget();
      notifyGlassDrag(pillEl, false);
      if (track.hasPointerCapture(down.pointerId)) track.releasePointerCapture(down.pointerId);
      delete track.dataset.dragging;
      finish(target, target && performance.now() - lastMove < 80 ? { x:vx, y:vy } : { x:0, y:0 });
    }
    cancel = () => { suppressClick = true; end(); };
    window.addEventListener("pointermove", event => {
      if (event.pointerId !== down.pointerId) return;
      if (!(event.buttons & 1)) { cancel?.(); return; }
      const elapsed = Math.max(4, event.timeStamp - lastMove);
      const mix = Math.min(1, elapsed / 20);
      vx += ((event.clientX - x) / elapsed - vx) * mix;
      vy += ((event.clientY - y) / elapsed - vy) * mix;
      x = event.clientX; y = event.clientY; lastMove = event.timeStamp;
      if (!dragging) {
        const dx = Math.abs(x - down.clientX), dy = Math.abs(y - down.clientY);
        if ((vertical ? dy : horizontal ? dx : Math.max(dx, dy)) < 5) return;
        dragging = true;
        suppressClick = true;
        track.dataset.dragging = "";
        try { track.setPointerCapture(event.pointerId); } catch { end(); return; }
      }
      pointerMoved = true;
      if (!drawFrame) drawFrame = motionFrames.input(draw);
    }, options);
    window.addEventListener("pointerup", event => {
      if (event.pointerId !== down.pointerId) return;
      x = event.clientX; y = event.clientY;
      end(dragging ? dropTarget() : undefined);
    }, options);
    const interrupted = (event: PointerEvent) => { if (event.pointerId === down.pointerId) cancel?.(); };
    window.addEventListener("pointercancel", interrupted, options);
    track.addEventListener("lostpointercapture", event => { if (event.target === track) interrupted(event); }, options);
    window.addEventListener("blur", cancel, options);
    window.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        if (dragging || pressing) { event.preventDefault(); event.stopPropagation(); }
        cancel?.();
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
