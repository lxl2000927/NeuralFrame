import { drawTrack, scaleOptics } from "./controls/glass/draw";
import { SPRINGS, stepSpring } from "./engine";
import { pressedLens, saturate, sliderOptics } from "./controls/glass/physics";
import { getGlassRuntime, type GlassViewHandle, type GlassViewSpec } from "./controls/glass/runtime";

const margin = { x: 64, top: 68, bottom: 132 };
const lensScale = 1.32;

export function mountSliderLens(
  thumb: HTMLElement,
  removed: () => void,
  initial?: PointerEvent | KeyboardEvent,
) {
  const range = thumb.parentElement!;
  const railEl = range.querySelector<HTMLElement>(".range-rail");
  const fillEl = range.querySelector<HTMLElement>(".range-fill");
  if (!railEl || !fillEl) return;

  const rangeRect = range.getBoundingClientRect();
  const railRect = railEl.getBoundingClientRect();
  const face = getComputedStyle(thumb);
  const knobPx = { w: parseFloat(face.width), h: parseFloat(face.height) };
  if (!Number.isFinite(knobPx.h) || knobPx.h <= 0 || railRect.width <= 0) return;

  const unit = knobPx.h / 86;
  const rail = {
    x: (railRect.left - rangeRect.left) / unit,
    length: railRect.width / unit,
    height: Math.max(railRect.height / unit, 18),
  };
  const knob = { w: knobPx.w / unit, h: knobPx.h / unit };
  const expanded = { w: knob.w * lensScale, h: knob.h * lensScale };
  const optics = { ...scaleOptics(sliderOptics, expanded.h / 120), refraction: 28, dispersion: .09, cornerRadius: 999 };
  const runtime = getGlassRuntime();
  if (!runtime) return;

  const canvas = document.createElement("canvas");
  canvas.className = "switch-lens slider-lens";
  canvas.setAttribute("aria-hidden", "true");

  const readFraction = () => {
    const raw = parseFloat(range.style.getPropertyValue("--fraction"));
    return Number.isFinite(raw) ? saturate(raw) : 0;
  };
  const state = { x: readFraction(), v: 0 };
  const press = { x: 0, v: 0 };
  let held = false, bgKey = "", palette = "", track = "", accent = "";
  let view: GlassViewHandle | null = null;

  function dispose() {
    view?.dispose();
    view = null;
    canvas.remove();
    delete thumb.dataset.glassDrawn;
    removed();
  }

  const spec: GlassViewSpec = {
    width: (rail.length + 2 * margin.x) * unit,
    height: (knob.h + margin.top + margin.bottom) * unit,
    unit,
    cursorLight: true,
    hasFg: false,
    lost: dispose,
    drawn() {
      if (view && !thumb.hasAttribute("data-glass-drawn")) thumb.dataset.glassDrawn = "";
    },
    step(dt) {
      if (!range.isConnected || !canvas.isConnected || range.closest("[hidden], [inert]")) {
        dispose();
        return false;
      }
      const target = readFraction();
      const moving = stepSpring(state, target, held ? SPRINGS.drag : SPRINGS.slide, dt);
      const swelling = stepSpring(press, held ? 1 : 0, SPRINGS.press, dt);
      if (!held && !moving && !swelling) dispose();
      return moving || swelling;
    },
    draw(bg, _fg, tokens, theme, { resized }) {
      if (palette !== theme || resized) {
        palette = theme;
        accent = getComputedStyle(fillEl).backgroundColor || tokens.accent;
        track = getComputedStyle(railEl).backgroundColor || tokens.track;
      }
      const fillFrac = saturate(state.x);
      const nextKey = `${theme}:${accent}:${track}:${Math.round(fillFrac * 1000)}`;
      const reuseBg = !resized && nextKey === bgKey;
      const cy = margin.top + knob.h / 2;
      if (!reuseBg) {
        bg.clearRect(0, 0, spec.width, spec.height);
        drawTrack(bg, {
          x: margin.x * unit,
          y: cy * unit,
          length: rail.length * unit,
          height: rail.height * unit,
          fillEnd: (margin.x + rail.length * fillFrac) * unit,
          track,
          accent,
          fillOpacity: 1,
        });
        bgKey = nextKey;
      }
      const stretchX = 1 + Math.min(Math.abs(state.v) * 0.04, 0.15);
      const stretchY = 1 / Math.sqrt(stretchX);
      const shiftX = Math.max(-6, Math.min(6, state.v * 0.9));
      return {
        ...pressedLens(press.x, knob, expanded, 1, optics),
        reuseBg,
        x: margin.x + rail.length * fillFrac,
        y: cy,
        stretchX,
        stretchY,
        shiftX,
        frostCenter: "#ffffff",
        frostEdge: "#e9ebef",
      };
    },
  };

  Object.assign(canvas.style, {
    width: `${spec.width}px`,
    height: `${spec.height}px`,
    left: `${(rail.x - margin.x) * unit}px`,
    top: `calc(50% - ${(margin.top + knob.h / 2) * unit}px)`,
  });
  range.append(canvas);
  view = runtime.createView(canvas, () => spec, initial);
  if (!view) {
    canvas.remove();
    return;
  }
  const invalidate = () => view?.invalidate();
  return {
    dispose,
    invalidate,
    drag: invalidate,
    travel: invalidate,
    press(down: boolean) {
      held = down;
      if (down && press.x === 0) press.v = 6;
      invalidate();
    },
    pulse() {
      press.v = 11;
      invalidate();
    },
  };
}
