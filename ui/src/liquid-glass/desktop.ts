import { drawDom } from "./dom-snapshot";
import { glassDragEvent, switchChangeEvent } from "./drag";
import { mountCheckboxLens } from "./checkboxLens";
import { mountSliderLens } from "./sliderLens";
import { mountSwitchLens } from "./switchLens";
import { onWindowVisibility, windowHidden } from "../windowVisibility";
import { getGlassEngine, SPRINGS, stepSpring, type GlassView, type Rgb } from "./engine";

const thumb = ".liquid-thumb, .sliding-pill, .segment-thumb";
const menus = ".select-popup, .action-menu-items, .batch-export-menu";
const motionTargets = thumb + ", " + menus;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

// Only moving glass owns a view. Its local canvas is a 2D presentation surface.
// The upstream renderer draws all views with the same offscreen WebGL2 context.
function mountLens(host: HTMLElement, removed: () => void) {
  const engine = getGlassEngine();
  if (!engine) return;
  const canvas = document.createElement("canvas");
  canvas.className = "liquid-canvas";
  canvas.setAttribute("aria-hidden", "true");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const segment = host.classList.contains("segment-thumb");
  const selection = segment || host.classList.contains("sliding-pill");
  const whiteThumb = host.classList.contains("liquid-thumb");
  const travelling = selection || whiteThumb;
  const popup = host.matches(menus);
  const command = host.matches("button:not([role], [aria-haspopup], [aria-expanded])");
  const pad = whiteThumb ? 5 : 0;
  const track = host.parentElement!;
  // The selection's CSS face stays below the real labels. Only the moving
  // refraction overlays the labels, so retiring it never changes their stacking.
  const canvasParent = selection ? track : host;
  const fadeLens = !popup;
  if (fadeLens) canvas.style.opacity = "0";
  const spring = { x: 0, v: 0 };
  const stretch = { x: 0, v: 0 };
  const dragSpring = { x: 0, v: 0 };
  let held = false, moving = false, dragging = false, disposed = false;
  let lastX: number | undefined, lastY: number | undefined;
  let speed = 0, verticalTravel = false, trackScrollable = false;
  let color: Rgb = [0, 0, 0], surface: Rgb = [0, 0, 0], radius = 0, faceInset = 0;
  const snapshot = document.createElement("canvas");
  let origin: { left: number; top: number } | undefined;
  let lastSample = "", lastValue: string | undefined;
  const rgb = (css: string): Rgb => { const [r, g, b] = engine.resolveColor(css); return [r, g, b]; };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    view.visible = false;
    view.grow = undefined;
    engine.remove(view);
    if (selection) track.removeEventListener("scroll", refreshImage, true);
    canvas.remove();
    delete host.dataset.glassDrawn;
    if (whiteThumb) host.style.removeProperty("--lens-opacity");
    removed();
  };

  function capture(rect: DOMRect) {
    // Cache the whole strip once and sample a different part as the lens slides.
    // Popups start animating from scale(.93) + --menu-offset, so capture the full
    // unscaled client footprint plus overshoot margin around the current center.
    let left: number, top: number, right: number, bottom: number;
    if (popup) {
      const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
      const halfW = Math.max(rect.width, host.clientWidth) / 2 + 24;
      const halfH = Math.max(rect.height, host.clientHeight) / 2 + 24;
      left = Math.floor(Math.max(0, cx - halfW));
      top = Math.floor(Math.max(0, cy - halfH));
      right = Math.ceil(Math.min(innerWidth, cx + halfW));
      bottom = Math.ceil(Math.min(innerHeight, cy + halfH));
    } else {
      const bounds = travelling ? track.getBoundingClientRect() : rect;
      const capturePad = travelling ? pad + 8 : 16;
      left = Math.floor(Math.max(0, bounds.left) - capturePad);
      top = Math.floor(Math.max(0, bounds.top) - capturePad);
      right = Math.ceil(Math.min(innerWidth, bounds.right) + capturePad);
      bottom = Math.ceil(Math.min(innerHeight, bounds.bottom) + capturePad);
    }
    snapshot.width = Math.max(1, right - left);
    snapshot.height = Math.max(1, bottom - top);
    const paint = snapshot.getContext("2d")!;
    origin = { left, top };
    paint.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--surface");
    paint.fillRect(0, 0, snapshot.width, snapshot.height);
    const scope = travelling ? track : host.closest("dialog, .appbar, .component-toolbar, .apply-bar, .home-continue, .module-card, .setting-row, .inline-actions") ?? document.body;
    drawDom(paint, scope, {
      origin, region: { left, top, right, bottom }, cacheKey: document.documentElement.dataset.theme,
      skip: el => el === host || el.matches("canvas.liquid-canvas, canvas.switch-lens, iframe, [hidden], .liquid-thumb"),
      onStale: refreshImage,
    });
    lastSample = "";
  }
  const refreshImage = () => {
    if (disposed) return;
    view.dirty = true;
    engine.wake();
  };

  const view: GlassView = {
    canvas, ctx, dirty: true, visible: true,
    button: !travelling && !popup, pull: command, choices: false,
    step(dt) {
      if (!host.isConnected || !canvas.isConnected || host.closest("[hidden], [inert]") || windowHidden()) { dispose(); return false; }
      const springTarget = selection ? (dragging ? 1 : moving ? 0.65 : 0) : (held || moving || dragging ? 1 : 0);
      const pressing = stepSpring(spring, springTarget, SPRINGS.press, dt);
      const stretching = stepSpring(stretch, speed, SPRINGS.drag, dt);
      const swelling = selection ? stepSpring(dragSpring, dragging ? 1 : 0, SPRINGS.press, dt) : false;
      if (fadeLens || !moving) {
        const rawAlpha = selection ? clamp(spring.x / 0.65, 0, 1) : clamp(spring.x, 0, 1);
        const opacity = String(Math.round(rawAlpha * 1000) / 1000);
        if (canvas.style.opacity !== opacity) {
          canvas.style.opacity = opacity;
          if (whiteThumb) host.style.setProperty("--lens-opacity", opacity);
        }
      } else if (canvas.style.opacity !== "1") {
        canvas.style.opacity = "1";
      }
      if (command) view.grow = 1 + .018 * spring.x;
      speed = 0;
      const pullSettled = !view.held && (!view.pulled || (view.pulled.x === 0 && view.pulled.y === 0 && view.pulled.sx === 1 && view.pulled.sy === 1));
      if (!held && !moving && !dragging && !pressing && !stretching && !swelling && !engine.lit(view) && pullSettled) dispose();
      return pressing || stretching || swelling || moving || !pullSettled;
    },
    lens(refresh) {
      const box = host.getBoundingClientRect();
      if (!host.clientWidth || !host.clientHeight || disposed) return null;
      const trackValue = track.dataset.value;
      if (refresh || !origin) {
        const style = getComputedStyle(host);
        const face = segment ? getComputedStyle(host, "::before") : style;
        faceInset = segment ? parseFloat(face.left) || 0 : 0;
        color = rgb(style.getPropertyValue("--accent"));
        surface = rgb(style.getPropertyValue("--surface"));
        radius = parseFloat(face.borderTopLeftRadius) || host.clientHeight / 2;
        if (selection) {
          canvas.style.borderRadius = face.borderRadius;
          const trackCss = getComputedStyle(track);
          trackScrollable = /(auto|scroll)/.test(trackCss.overflowX) || /(auto|scroll)/.test(trackCss.overflowY);
        }
        capture(box);
      } else if (travelling && lastValue !== trackValue) capture(box);
      lastValue = trackValue;
      const w = host.clientWidth - faceInset * 2, h = host.clientHeight - faceInset * 2;
      const left = box.left + faceInset, top = box.top + faceInset;
      if (selection) {
        const bounds = track.getBoundingClientRect();
        const dx = left - bounds.left - track.clientLeft + track.scrollLeft;
        const dy = top - bounds.top - track.clientTop + track.scrollTop;
        // Never scale inside auto/scroll tracks (e.g. .tabs-capsule): an edge-touching scaled
        // canvas can transiently inflate scrollWidth and oscillate a scrollbar every frame.
        const canScale = !trackScrollable && track.scrollWidth <= track.clientWidth + 1 && track.scrollHeight <= track.clientHeight + 1;
        const swell = canScale ? 0.022 * clamp(dragSpring.x, -0.05, 1.1) : 0;
        const vel = canScale && dragging ? clamp(stretch.x, 0, 0.7) : 0;
        const sx = 1 + swell + (verticalTravel ? -0.02 : 0.035) * vel;
        const sy = 1 + swell + (verticalTravel ? 0.035 : -0.02) * vel;
        canvas.style.transform = Math.abs(sx - 1) < 0.0005 && Math.abs(sy - 1) < 0.0005
          ? `translate(${dx}px, ${dy}px)`
          : `translate(${dx}px, ${dy}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
        canvas.style.clipPath = host.style.clipPath;
      }
      if (travelling && lastX !== undefined && lastY !== undefined) {
        const dx = box.x - lastX, dy = box.y - lastY;
        speed = clamp(Math.hypot(dx, dy) / Math.max(h, 1), 0, 0.8);
        if (speed) verticalTravel = Math.abs(dy) > Math.abs(dx);
      }
      lastX = box.x;
      lastY = box.y;
      const p = clamp(spring.x, 0, 1.15);
      const hx = selection ? w / 2 : Math.min(w / 2 + pad, w / 2 * (1 + (travelling ? 0.08 * p + (verticalTravel ? -.12 : .16) * stretch.x : 0)));
      const hy = selection ? h / 2 : Math.min(h / 2 + pad, h / 2 * (1 + (travelling ? 0.14 * p + (verticalTravel ? .16 : -.12) * stretch.x : 0)));
      const x = left - pad - origin!.left, y = top - pad - origin!.top;
      const dark = document.documentElement.dataset.theme !== "light";
      const tune = selection
        ? (dark
          ? { rim: 1.22, fresnel: 1.18, inner: 0.55, reflection: 1.15, caustic: 1.0, saturation: 1.12, bendDepth: 0.95, mirror: 0.7 }
          : { rim: 1.18, fresnel: 1.08, inner: 0.22, reflection: 1.18, caustic: 0.9, saturation: 1.05, bendDepth: 0.92, mirror: 0.55 })
        : (dark
          ? { rim: 1.2, fresnel: 1.25, inner: 1.0, reflection: 1.15, caustic: 1.15, saturation: 1.16, bendDepth: popup ? 1.15 : 1.06, mirror: 0.9 }
          : { rim: 1.18, fresnel: 1.15, inner: 0.65, reflection: 1.2, caustic: 1.05, saturation: 1.08, bendDepth: popup ? 1.2 : 1.1, mirror: 0.85 });
      return {
        left: -pad, top: -pad, width: w + 2 * pad, height: h + 2 * pad,
        cx: w / 2 + pad, cy: h / 2 + pad, hx, hy, radius: Math.min(radius, h / 2, w / 2) * (whiteThumb ? 1.15 : 1),
        bodyX: 0, unit: Math.min(h, 46) / 120, bevel: selection ? 28 : popup ? 42 : 38, band: selection ? 14 : popup ? 22 : 19,
        shadow: selection ? (dark ? 0.08 : 0.05) : (dark ? 0.12 : 0.09), shadowSoftness: 18, shadowOffset: 8,
        strength: selection ? .55 + .35 * p : .58 + .36 * p,
        surface, color, edgeClear: selection ? .84 : .84, cursorLight: true, pointerLight: !selection, screenX: left + w / 2, screenY: top + h / 2,
        tune,
        reflection: {
          height: h,
          live: travelling,
          paint(around) { around.drawImage(snapshot, -x, -y); },
        },
        refraction: {
          paint(back) {
            const sample = [x, y, w, h].join(",");
            if (sample === lastSample) return false;
            lastSample = sample;
            back.drawImage(snapshot, -x, -y);
          },
          refract: selection ? 13 + 12 * p + 6 * stretch.x : popup ? 22 + 14 * p : 18 + 14 * p,
          magnify: selection ? .045 * p : .08 * p,
          dispersion: selection ? .10 : popup ? .12 : .11,
          blurCenter: selection ? .05 : .25,
          blurEdge: selection ? 1.1 : popup ? 2.0 : 1.5,
          blur: popup ? 1.2 : 0,
          blurMix: popup ? .45 : 1,
          frost: selection ? (dark ? .05 : .03) : popup ? (dark ? .20 : .16) : (dark ? .16 : .12),
        },
      };
    },
    drawn() { if (!disposed && !host.hasAttribute("data-glass-drawn")) host.dataset.glassDrawn = ""; },
    lost: dispose,
  };
  canvasParent.append(canvas);
  if (selection) track.addEventListener("scroll", refreshImage, true);
  engine.add(view);
  return {
    dispose,
    invalidate() { view.dirty = true; engine.wake(); },
    drag(active: boolean) { dragging = active; view.repaint = true; engine.wake(); },
    press(down: boolean) {
      held = down;
      // Even a tap released between frames gets the beginning of its spring.
      if (down && spring.x === 0) spring.v = 6;
      if (!down && command && !view.held && !engine.lit(view)) engine.light(view, { brief: true });
      engine.wake();
    },
    travel(on: boolean) { moving = on; engine.wake(); },
    pulse() { spring.v = 8; engine.light(view, { brief: true }); engine.wake(); },
  };
}

export function installDesktopGlass() {
  const root = document.documentElement;
  const media = matchMedia("(prefers-reduced-motion: no-preference) and (forced-colors: none) and (prefers-reduced-transparency: no-preference)");
  const live = new Map<HTMLElement, NonNullable<ReturnType<typeof mountLens>>>();
  const down = new Map<number, HTMLElement>();
  const keys = new Map<string, HTMLElement>();
  const allowed = () => !windowHidden() && root.dataset.safeGraphics === "false" && media.matches;
  const watch = new MutationObserver(() => {
    for (const [host, lens] of live) if (!host.isConnected || host.closest("[hidden], [inert]")) lens.dispose();
  });
  let scrollWatching = false;
  const onAncestorScroll = (event: Event) => {
    const scroller = event.target;
    for (const [host, lens] of live) {
      if (scroller === document || (scroller instanceof Node && scroller.contains(host))) lens.invalidate();
    }
  };
  const stopScrollWatch = () => {
    if (!scrollWatching) return;
    scrollWatching = false;
    document.removeEventListener("scroll", onAncestorScroll, true);
  };
  function clear() {
    for (const lens of live.values()) lens.dispose();
    down.clear();
    keys.clear();
    watch.disconnect();
    stopScrollWatch();
  }
  function lensFor(host: HTMLElement, initial?: boolean | PointerEvent | KeyboardEvent) {
    if (!allowed() || !host.isConnected || host.closest("[hidden], [inert]") || !host.getClientRects().length) return;
    const current = live.get(host);
    if (current) return current;
    const removed = () => {
      live.delete(host);
      if (!live.size) { watch.disconnect(); stopScrollWatch(); }
    };
    const parent = host.parentElement;
    const lens = parent?.classList.contains("liquid-switch")
      ? mountSwitchLens(host, removed, initial)
      : parent?.classList.contains("liquid-range")
        ? mountSliderLens(host, removed, typeof initial === "boolean" ? undefined : initial)
        : parent?.classList.contains("liquid-checkbox")
          ? mountCheckboxLens(host, removed, initial)
          : mountLens(host, removed);
    if (lens) {
      if (!live.size) {
        watch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden", "inert"], childList: true });
        if (!scrollWatching) {
          scrollWatching = true;
          document.addEventListener("scroll", onAncestorScroll, { capture: true, passive: true });
        }
      }
      live.set(host, lens);
    }
    return lens;
  }
  function target(el: EventTarget | null) {
    if (!(el instanceof Element)) return;
    const control = el.closest<HTMLElement>(".liquid-switch, .liquid-range, .liquid-checkbox, .library-search, .version-picker, button");
    if (control) {
      if (control.matches(":disabled, [data-disabled]") || control.closest("[inert]")) return;
      if (control.matches(".liquid-switch, .liquid-range")) return control.querySelector<HTMLElement>(".liquid-thumb");
      if (control.matches(".liquid-checkbox")) return control.querySelector<HTMLElement>(".checkbox-box");
      if (control.matches(".library-search, .version-picker, .select-trigger, .glass-button, .primary")) return control;
      if (getComputedStyle(control).getPropertyValue("--pointer-glow-button").trim() === "1") return control;
      return;
    }
    if (el.closest("a, input, select, textarea, summary")) return;
    const checkbox = el.closest("label")?.querySelector<HTMLElement>(".liquid-checkbox:not([data-disabled])");
    if (checkbox && !checkbox.closest("[inert]")) return checkbox.querySelector<HTMLElement>(".checkbox-box");
  }
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  document.addEventListener(switchChangeEvent, event => {
    if (event.target instanceof HTMLElement && event instanceof CustomEvent && typeof event.detail === "boolean")
      lensFor(event.target, event.detail)?.invalidate();
  }, options);
  document.addEventListener(glassDragEvent, event => {
    const host = event.target;
    if (!(host instanceof HTMLElement) || !(event instanceof CustomEvent) || typeof event.detail !== "boolean") return;
    const lens = live.get(host) ?? (event.detail ? lensFor(host) : undefined);
    lens?.drag(event.detail);
  }, options);
  // Register before the upstream capture listeners so new views receive the
  // original press coordinates without replaying a pointer event into React.
  window.addEventListener("pointerdown", e => {
    if (!allowed() || e.button !== 0) return;
    const host = target(e.target);
    if (!host) return;
    if (host.parentElement?.classList.contains("liquid-switch") && (!e.isPrimary || Array.from(down.values()).includes(host))) return;
    lensFor(host, e)?.press(true);
    down.set(e.pointerId, host);
  }, options);
  const release = (e: PointerEvent) => {
    const host = down.get(e.pointerId);
    if (host) live.get(host)?.press(false);
    down.delete(e.pointerId);
  };
  window.addEventListener("pointerup", release, options);
  window.addEventListener("pointercancel", release, options);
  window.addEventListener("pointermove", e => {
    if (down.size && e.pointerType === "mouse" && !(e.buttons & 1)) {
      const host = down.get(e.pointerId);
      if (host) { live.get(host)?.press(false); down.delete(e.pointerId); }
    }
  }, { capture: true, passive: true, signal: listeners.signal });
  const navKeys = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Escape", "F6"]);
  const caretKeys = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);
  window.addEventListener("keydown", e => {
    const isCheckbox = e.target instanceof HTMLInputElement && e.target.type === "checkbox";
    const inTextField = (e.target instanceof HTMLInputElement && e.target.type !== "range" && !isCheckbox) || e.target instanceof HTMLTextAreaElement;
    if ((navKeys.has(e.key) && !(inTextField && caretKeys.has(e.key))) || (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      root.dataset.focusInput = "keyboard";
    }
    if (!allowed() || e.repeat || (isCheckbox ? e.key !== " " : ![" ", "Enter"].includes(e.key)) || inTextField) return;
    const host = target(e.target);
    if (host) { lensFor(host, e)?.press(true); keys.set(e.code, host); }
  }, options);
  document.addEventListener("pointerdown", () => { delete root.dataset.focusInput; }, options);
  document.addEventListener("keyup", e => {
    const host = keys.get(e.code);
    if (host) live.get(host)?.press(false);
    keys.delete(e.code);
  }, options);
  const transition = (event: TransitionEvent) => {
    const host = event.target;
    if (!(host instanceof HTMLElement) || !host.matches(motionTargets) || event.pseudoElement || host.parentElement?.matches(".liquid-switch, .liquid-range, .liquid-checkbox")) return;
    if (!["left", "transform", "translate"].includes(event.propertyName)) return;
    if (event.type === "transitionrun") lensFor(host)?.travel(true);
    else live.get(host)?.travel(false);
  };
  for (const name of ["transitionrun", "transitionend", "transitioncancel"] as const) document.addEventListener(name, transition, options);
  document.addEventListener("change", e => {
    if (!allowed() || !(e.target instanceof HTMLInputElement) || e.target.type !== "checkbox" || e.target.disabled) return;
    const host = e.target.closest(".liquid-checkbox")?.querySelector<HTMLElement>(".checkbox-box");
    if (!host) return;
    const existing = live.get(host);
    if (existing) existing.invalidate();
    else lensFor(host, !e.target.checked)?.pulse();
  }, { signal: listeners.signal });
  document.addEventListener("input", e => {
    if (e.target instanceof HTMLInputElement && e.target.type === "range") {
      const host = target(e.target);
      if (host && !Array.from(down.values()).includes(host)) lensFor(host)?.pulse();
      else if (host) live.get(host)?.invalidate();
    }
  }, options);
  const preferences = new MutationObserver(() => {
    if (!allowed()) clear();
    else live.forEach(lens => lens.invalidate());
  });
  const visibility = () => {
    clear();
    preferences.disconnect();
    if (!windowHidden()) preferences.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-safe-graphics"] });
  };
  visibility();
  media.addEventListener("change", clear, options);
  const unsubscribe = onWindowVisibility(visibility);
  // A focus transfer between controls also emits a capturing blur. It must
  // not release a pointer which is still holding the new control.
  window.addEventListener("blur", clear, { signal: listeners.signal });
  return () => { clear(); preferences.disconnect(); listeners.abort(); unsubscribe(); };
}
