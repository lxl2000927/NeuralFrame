import { drawDom } from "./dom-snapshot";
import { glassDragEvent, switchChangeEvent } from "./drag";
import { rendererReady } from "./lensProgram";
import { mountCheckboxLens } from "./checkboxLens";
import { mountSliderLens } from "./sliderLens";
import { mountSwitchLens } from "./switchLens";
import { onWindowVisibility, windowHidden } from "../windowVisibility";
import { fullMotion, motionEnabled } from "../motion";
import { trackBorder } from "../pillDrag";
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
  const pad = whiteThumb ? 5 : 0;
  const track = host.parentElement!;
  // The moving edge and the stationary face share the same layer below native text.
  const canvasParent = selection ? track : host;
  if (selection) canvas.classList.add("selection-lens");
  const fadeLens = !popup;
  if (fadeLens) canvas.style.opacity = "0";
  const spring = { x: 0, v: 0 };
  const flowX = { x: 0, v: 0 }, flowY = { x: 0, v: 0 };
  let lastTransform = "", border = { left: 0, top: 0 };
  let held = false, moving = false, dragging = false, disposed = false;
  let lastX: number | undefined, lastY: number | undefined, frameTime = 1 / 60;
  let velocityX = 0, velocityY = 0;
  let color: Rgb = [0, 0, 0], surface: Rgb = [0, 0, 0], radius = 0, faceInset = 0;
  const snapshot = document.createElement("canvas");
  let origin: { left: number; top: number } | undefined;
  let lastSample = "";
  const rgb = (css: string): Rgb => { const [r, g, b] = engine.resolveColor(css); return [r, g, b]; };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    view.visible = false;
    view.grow = undefined;
    engine.remove(view);
    canvas.remove();
    snapshot.width = snapshot.height = 0;
    delete host.dataset.glassDrawn;
    if (whiteThumb) host.style.removeProperty("--lens-opacity");
    removed();
  };

  function capture(rect: DOMRect) {
    // Cache the whole strip once and sample a different part as the lens slides.
    // Popups open with a scale and --menu-offset, so capture the full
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
    const width = Math.max(1, right - left), height = Math.max(1, bottom - top);
    if (snapshot.width !== width) snapshot.width = width;
    if (snapshot.height !== height) snapshot.height = height;
    const paint = snapshot.getContext("2d")!;
    paint.reset();
    lastSample = "";
    origin = { left, top };
    paint.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--surface");
    paint.fillRect(0, 0, snapshot.width, snapshot.height);
    const anchor = popup && host.id && document.activeElement?.getAttribute("aria-controls") === host.id
      ? document.activeElement : host;
    // A listbox can be portalled to body. Limit snapshot traversal to its local
    // surface instead of visiting every game or component row behind it.
    const scope = travelling ? track : anchor.closest(
      ".inline-actions, .game-actions, .list-footer, .home-tools, .component-toolbar, .apply-bar, .home-continue, .module-card, .settings-table, .section-toolbar, .graphics-module, .setup-card, .component-drawer, dialog",
    ) ?? (popup ? anchor.parentElement?.closest(".game-tab-content, .settings-panel, .page-slot") || anchor.parentElement : track);
    if (!scope || scope === document.body) return;
    drawDom(paint, scope, {
      origin, region: { left, top, right, bottom }, cacheKey: document.documentElement.dataset.theme,
      skip: el => el === host || el.matches("canvas.liquid-canvas, canvas.switch-lens, iframe, [hidden], .liquid-thumb, .checkbox-lens"),
      onStale: refreshImage,
    });
  }
  const refreshImage = () => {
    if (disposed) return;
    view.dirty = true;
    engine.wake();
  };

  const view: GlassView = {
    canvas, ctx, dirty: true, visible: true,
    button: false, pull: false, choices: false,
    step(dt) {
      if (!host.isConnected || !canvas.isConnected || host.closest("[hidden], [inert]") || windowHidden()) { dispose(); return false; }
      frameTime = Math.max(dt, 1 / 360);
      const springTarget = selection ? (dragging ? 1 : moving ? 0.65 : 0) : (held || moving || dragging ? 1 : 0);
      const pressing = stepSpring(spring, springTarget, SPRINGS.press, dt);
      // The static face remains in place. A fully transparent rim can retire
      // on its first zero crossing instead of drawing a subpixel spring tail.
      if (selection && !springTarget && spring.x <= .003 && spring.v <= 0) {
        dispose();
        return false;
      }
      // Keep the sign when reversing. Only the light and the bend trail the
      // pointer; the lens itself always shares the CSS face's position.
      const alongX = stepSpring(flowX, velocityX, SPRINGS.drag, dt);
      const alongY = stepSpring(flowY, velocityY, SPRINGS.drag, dt);
      const stretching = alongX || alongY;
      if (fadeLens || !moving) {
        const rawAlpha = clamp(selection ? spring.x / .76 : spring.x, 0, 1);
        const opacity = String(Math.round(rawAlpha * 1000) / 1000);
        if (canvas.style.opacity !== opacity) {
          canvas.style.opacity = opacity;
          if (whiteThumb) host.style.setProperty("--lens-opacity", opacity);
        }
      } else if (canvas.style.opacity !== "1") {
        canvas.style.opacity = "1";
      }
      velocityX = velocityY = 0;
      const pullSettled = !view.held && (!view.pulled || (view.pulled.x === 0 && view.pulled.y === 0 && view.pulled.sx === 1 && view.pulled.sy === 1));
      if (!held && !moving && !dragging && !pressing && !stretching && !engine.lit(view) && pullSettled) dispose();
      return pressing || stretching || moving || !pullSettled;
    },
    lens(refresh) {
      const box = host.getBoundingClientRect();
      if (!host.clientWidth || !host.clientHeight || disposed) return null;
      const full = fullMotion();
      if (refresh || !origin) {
        const style = getComputedStyle(host);
        const face = segment ? getComputedStyle(host, "::before") : style;
        faceInset = segment ? parseFloat(face.left) || 0 : 0;
        color = rgb(style.getPropertyValue("--accent"));
        surface = rgb(style.getPropertyValue("--surface"));
        radius = parseFloat(face.borderTopLeftRadius) || host.clientHeight / 2;
        if (selection) {
          canvas.style.borderRadius = face.borderRadius;
          border = trackBorder(getComputedStyle(track));
        }
        capture(box);
      }
      const w = host.clientWidth - faceInset * 2, h = host.clientHeight - faceInset * 2;
      if (w <= 0 || h <= 0) return null;
      const left = box.left + faceInset, top = box.top + faceInset;
      if (selection) {
        const bounds = track.getBoundingClientRect();
        const dx = left - bounds.left - border.left + track.scrollLeft;
        const dy = top - bounds.top - border.top + track.scrollTop;
        // One geometry for CSS and WebGL, including fractional DPI, stretch and re-grabs.
        const sx = (box.width - 2 * faceInset) / w, sy = (box.height - 2 * faceInset) / h;
        const transform = `translate(${dx}px, ${dy}px) scale(${sx.toFixed(5)}, ${sy.toFixed(5)})`;
        if (lastTransform !== transform) canvas.style.transform = lastTransform = transform;
        if (canvas.style.clipPath !== host.style.clipPath) canvas.style.clipPath = host.style.clipPath;
      }
      const centerX = box.x + box.width / 2, centerY = box.y + box.height / 2;
      if (travelling && lastX !== undefined && lastY !== undefined) {
        const dx = centerX - lastX, dy = centerY - lastY;
        const scale = Math.max(h * 60 * frameTime, Math.hypot(dx, dy));
        velocityX = dx / scale;
        velocityY = dy / scale;
      }
      lastX = centerX;
      lastY = centerY;
      const stretch = Math.hypot(flowX.x, flowY.x);
      const verticalTravel = Math.abs(flowY.x) > Math.abs(flowX.x);
      const p = clamp(spring.x, 0, 1.15);
      const hx = selection ? w / 2 : Math.min(w / 2 + pad, w / 2 * (1 + (travelling ? 0.08 * p + (verticalTravel ? -.12 : .16) * stretch : 0)));
      const hy = selection ? h / 2 : Math.min(h / 2 + pad, h / 2 * (1 + (travelling ? 0.14 * p + (verticalTravel ? .16 : -.12) * stretch : 0)));
      const x = left - pad - origin!.left, y = top - pad - origin!.top;
      const dark = document.documentElement.dataset.theme !== "light";
      const tune = selection
        ? (dark
          ? { rim: 1.22, fresnel: 1.18, inner: .55, reflection: 1.15, caustic: 1.05, saturation: 1.12, bendDepth: .98, mirror: .78 }
          : { rim: 1.18, fresnel: 1.08, inner: .25, reflection: 1.18, caustic: .9, saturation: 1.05, bendDepth: .94, mirror: .62 })
        : popup
          ? (dark
            ? { rim: 1.2, fresnel: 1.25, inner: 1.0, reflection: 1.15, caustic: 1.15, saturation: 1.16, bendDepth: 1.15, mirror: 0.9 }
            : { rim: 1.18, fresnel: 1.15, inner: 0.65, reflection: 1.2, caustic: 1.05, saturation: 1.08, bendDepth: 1.2, mirror: 0.85 })
          : (dark
            ? { rim: 0.92, fresnel: 0.88, inner: 0.35, reflection: 0.85, caustic: 0.45, saturation: 1.06, bendDepth: 0.85, mirror: 0.55 }
            : { rim: 0.85, fresnel: 0.72, inner: 0.18, reflection: 0.82, caustic: 0.35, saturation: 1.03, bendDepth: 0.82, mirror: 0.42 });
      const softControlEdge = !travelling && !popup;
      return {
        left: -pad, top: -pad, width: w + 2 * pad, height: h + 2 * pad,
        cx: w / 2 + pad, cy: h / 2 + pad, hx, hy, radius: Math.min(radius, h / 2, w / 2) * (whiteThumb ? 1.15 : 1),
        bodyX: 0, unit: Math.min(h, 46) / 120, bevel: selection ? 30 : popup ? 42 : 28, band: selection ? 23 : popup ? 22 : 16,
        shadow: selection ? (dark ? 0.08 : 0.05) : popup ? (dark ? 0.12 : 0.09) : (dark ? 0.05 : 0.03), shadowSoftness: 18, shadowOffset: 8,
        strength: selection ? .56 + .35 * p + .13 * stretch : softControlEdge ? .36 + .28 * p : .56 + .34 * p,
        edgeOverlay: selection ? {
          width: Math.min((full ? 7.8 : 6.6) + 1.6 * stretch, h * .26, w * .18),
          opacity: full ? .96 : .84, flowX: flowX.x, flowY: flowY.x,
        } : softControlEdge ? {
          width: Math.min(full ? 6.5 : 5.5, h * .24, w * .18),
          opacity: dark ? .72 : .62, flowX: 0, flowY: 0,
        } : undefined,
        surface, color, edgeClear: .84, cursorLight: true, pointerLight: !selection, screenX: centerX, screenY: centerY,
        tune,
        reflection: {
          height: h,
          live: travelling && (moving || dragging),
          paint(around) { around.drawImage(snapshot, -x, -y); },
        },
        refraction: {
          paint(back) {
            const sample = [x, y, w, h, back.canvas.width, back.canvas.height].join(",");
            if (sample === lastSample) return false;
            lastSample = sample;
            back.drawImage(snapshot, -x, -y);
          },
          refract: selection ? 13 + (full ? 13 : 10) * p + 8 * stretch : popup ? 21 + 13 * p : 9 + 6 * p,
          magnify: selection ? (full ? .048 : .036) * p : popup ? .07 * p : .03 * p,
          dispersion: selection ? (full ? .105 : .08) : popup ? .105 : .035,
          // Sample a softer mip of the track only. The deeper bend can
          // otherwise bring a second copy of a nearby label into the rim.
          blurCenter: selection ? 5 : .16,
          blurEdge: selection ? 5.5 : popup ? 1.6 : 1.0,
          blur: popup ? 1.2 : 0,
          blurMix: popup ? .45 : 1,
          frost: selection ? (dark ? .085 : .05) : popup ? (dark ? .17 : .14) : (dark ? .08 : .05),
        },
      };
    },
    drawn() { if (!disposed && !host.hasAttribute("data-glass-drawn")) host.dataset.glassDrawn = ""; },
    lost: dispose,
  };
  canvasParent.append(canvas);
  engine.add(view);
  return {
    dispose,
    invalidate() { view.dirty = true; engine.wake(); },
    drag(active: boolean) { dragging = active; view.repaint = true; engine.wake(); },
    press(down: boolean) {
      held = down;
      // Even a tap released between frames gets the beginning of its spring.
      if (down && spring.x === 0) spring.v = 6;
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
  const allowed = () => root.dataset.safeGraphics === "false" && media.matches && motionEnabled();
  // Dispose views scrolled out of a clipping ancestor, even while held.
  const viewport = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) live.get(entry.target as HTMLElement)?.dispose();
    }
  }, { rootMargin: "4px" });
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
    if (!allowed() || !host.isConnected || host.closest("[hidden], [inert]")) return;
    const current = live.get(host);
    if (current) return current;
    const rect = host.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom < 0 || rect.right < 0 || rect.top > innerHeight || rect.left > innerWidth) return;
    const removed = () => {
      viewport.unobserve(host);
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
      viewport.observe(host);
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
  // Linking can outlast a tap or an entire page change. Pick up only gestures
  // that are still live, never replay the events that requested a renderer.
  document.addEventListener(rendererReady, () => {
    if (!allowed()) return;
    for (const host of [...down.values(), ...keys.values()]) {
      if (!live.has(host)) lensFor(host)?.press(true);
    }
    for (const host of document.querySelectorAll<HTMLElement>(
      ".sliding-pill[data-pressed], .segment-thumb[data-pressed], [data-dragging] > :is(.sliding-pill, .segment-thumb, .liquid-thumb)",
    )) lensFor(host)?.drag(true);
  }, options);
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
  window.addEventListener("lostpointercapture", e => {
    if (e.target instanceof HTMLInputElement && e.target.type === "range") release(e);
  }, options);
  // A cold shader link can outlast a whole click. Queue the desktop program
  // on the first real approach to a control. No view, snapshot or frame is
  // created until an actual gesture, and the smaller switch renderer stays lazy.
  let approaching = true;
  window.addEventListener("pointermove", e => {
    if (approaching && e.isTrusted && e.pointerType === "mouse" && !e.buttons &&
        (e.movementX || e.movementY) && allowed() && e.target instanceof Element &&
        e.target.closest("[data-pill-axis], .library-search, .version-picker, button:enabled:not(.liquid-switch)")) {
      approaching = false;
      getGlassEngine();
    }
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
    if (!windowHidden()) preferences.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-safe-graphics", "data-motion", "data-background"] });
  };
  visibility();
  media.addEventListener("change", clear, options);
  const unsubscribe = onWindowVisibility(visibility);
  // A focus transfer between controls also emits a capturing blur. It must
  // not release a pointer which is still holding the new control.
  window.addEventListener("blur", clear, { signal: listeners.signal });
  return () => { clear(); preferences.disconnect(); listeners.abort(); unsubscribe(); };
}
