import { drawTrack, scaleOptics } from "./controls/glass/draw";
import { SPRINGS, stepSpring } from "./engine";
import { pressedLens, saturate, sliderOptics } from "./controls/glass/physics";
import { getGlassRuntime, type GlassViewHandle, type GlassViewSpec } from "./controls/glass/runtime";

const margin = { x: 60, top: 50, bottom: 130 };
const lensScale = 1.3;

export function mountSwitchLens(thumb: HTMLElement, removed: () => void,
  initial?: boolean | PointerEvent | KeyboardEvent) {
  const button = thumb.parentElement!;
  // Measure the visible rail once per gesture. The button includes extra space for hit testing.
  const rail = getComputedStyle(button.querySelector(".switch-rail")!);
  const face = getComputedStyle(thumb);
  const unit = parseFloat(rail.height) / 60;
  const track = { w: parseFloat(rail.width) / unit, h: 60 };
  if (!Number.isFinite(track.w) || track.w <= 0) return;
  const knob = { w: parseFloat(face.width) / unit, h: parseFloat(face.height) / unit };
  const pad = parseFloat(face.left) / unit, travel = track.w - knob.w - 2 * pad;
  const expanded = { w: knob.w * lensScale, h: knob.h * lensScale };
  const optics = { ...scaleOptics(sliderOptics, expanded.h / 120), refraction: 24, dispersion: .08, cornerRadius: 999 };
  const runtime = getGlassRuntime();
  if (!runtime) return;
  const canvas = document.createElement("canvas");
  canvas.className = "switch-lens";
  canvas.setAttribute("aria-hidden", "true");
  // The CSS thumb may already be halfway across the track on a cold first drag.
  const fraction = button.style.getPropertyValue("--drag-fraction");
  const start = fraction ? Number(fraction) : Number(typeof initial === "boolean" ? initial : button.ariaChecked === "true");
  const state = { x: start, v: 0 };
  const press = { x: 0, v: 0 };
  let held = false, dragTo: number | null = null, lastX = NaN, bgKey = "";
  let view: GlassViewHandle | null = null;
  function dispose() {
    view?.dispose();
    view = null;
    canvas.remove();
    thumb.style.removeProperty("transform");
    removed();
  }
  const spec: GlassViewSpec = {
    width: (track.w + 2 * margin.x) * unit,
    height: (track.h + margin.top + margin.bottom) * unit,
    unit, cursorLight: true, hasFg: false, lost: dispose,
    step(dt) {
      if (!button.isConnected || !canvas.isConnected || button.closest("[hidden], [inert]")) {
        dispose();
        return false;
      }
      const target = dragTo ?? Number(button.ariaChecked === "true");
      const crossing = dragTo === null && Math.abs(state.x - target) > .08;
      const moving = stepSpring(state, target, dragTo === null ? SPRINGS.slide : SPRINGS.drag, dt);
      const swelling = stepSpring(press, held || crossing ? 1 : 0, SPRINGS.press, dt);
      if (!held && dragTo === null && !moving && !swelling) dispose();
      return moving || swelling;
    },
    draw(bg, _fg, tokens, theme, { resized }) {
      const fill = saturate(state.x);
      const nextKey = `${theme}:${Math.round(fill * 1000)}`;
      const reuseBg = !resized && nextKey === bgKey;
      if (!reuseBg) {
        bg.clearRect(0, 0, spec.width, spec.height);
        drawTrack(bg, { x: margin.x * unit, y: (margin.top + track.h / 2) * unit, length: track.w * unit,
          height: track.h * unit, fillEnd: (margin.x + track.w) * unit,
          track: tokens.track, accent: tokens.accent, fillOpacity: fill });
        bgKey = nextKey;
      }
      // A second press can take hold of the knob mid-flight at its drawn position.
      if (lastX !== state.x) thumb.style.transform = `translateX(${state.x * travel * unit}px)`;
      lastX = state.x;
      const stretchX = 1 + Math.min(Math.abs(state.v) * 0.032, 0.14);
      const stretchY = 1 / Math.sqrt(stretchX);
      const shiftX = Math.max(-5, Math.min(5, state.v * 0.7));
      return { ...pressedLens(press.x, knob, expanded, 1, optics), reuseBg,
        x: margin.x + pad + knob.w / 2 + state.x * travel, y: margin.top + track.h / 2,
        stretchX, stretchY, shiftX, frostCenter: "#ffffff", frostEdge: "#e9ebef" };
    },
  };
  Object.assign(canvas.style, { width: `${spec.width}px`, height: `${spec.height}px`,
    left: `${-margin.x * unit}px`, top: `calc(50% - ${(margin.top + track.h / 2) * unit}px)` });
  button.append(canvas);
  view = runtime.createView(canvas, () => spec, typeof initial === "boolean" ? undefined : initial);
  if (!view) { canvas.remove(); return; }
  const invalidate = () => view?.invalidate();
  return {
    dispose, invalidate, pulse: invalidate, travel: invalidate,
    press(down: boolean) { held = down; invalidate(); },
    drag(active: boolean) {
      dragTo = active ? Number(button.style.getPropertyValue("--drag-fraction")) : null;
      if (!active) held = false;
      invalidate();
    },
  };
}
