import { roundRect, scaleOptics } from "./controls/glass/draw";
import { SPRINGS, stepSpring } from "./engine";
import { lerp, pressedLens, saturate, sliderOptics } from "./controls/glass/physics";
import { getGlassRuntime, type GlassViewHandle, type GlassViewSpec } from "./controls/glass/runtime";

const boxDesign = 76;
const margin = 36;
const restRadius = 23;
const swellScale = 1.2;

// Matches the SVG checkmark path in controls.tsx ("M4.6 9.3L7.6 12.3L13.5 5.9" in 18x18 viewBox)
function drawCheckmark(
  ctx: CanvasRenderingContext2D,
  originX: number,
  originY: number,
  size: number,
  progress: number,
) {
  const t = saturate(progress);
  if (t <= 0.01) return;
  const cx = originX + size / 2;
  const cy = originY + size / 2;
  const scale = 0.86 + 0.14 * t;
  const pt = (nx: number, ny: number): [number, number] => [
    cx + (nx - 0.5) * size * scale,
    cy + (ny - 0.5) * size * scale,
  ];
  const [x0, y0] = pt(4.6 / 18, 9.3 / 18);
  const [x1, y1] = pt(7.6 / 18, 12.3 / 18);
  const [x2, y2] = pt(13.5 / 18, 5.9 / 18);
  const seg1 = Math.hypot(x1 - x0, y1 - y0);
  const seg2 = Math.hypot(x2 - x1, y2 - y1);
  const drawLen = (seg1 + seg2) * t;

  ctx.save();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = (2.1 / 18) * size;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.globalAlpha = Math.min(1, t * 2.6);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  if (drawLen <= seg1) {
    const k = drawLen / seg1;
    ctx.lineTo(lerp(x0, x1, k), lerp(y0, y1, k));
  } else {
    ctx.lineTo(x1, y1);
    const k = Math.min(1, (drawLen - seg1) / seg2);
    ctx.lineTo(lerp(x1, x2, k), lerp(y1, y2, k));
  }
  ctx.stroke();
  ctx.restore();
}

export function mountCheckboxLens(
  box: HTMLElement,
  removed: () => void,
  initial?: boolean | PointerEvent | KeyboardEvent,
) {
  const host = box.parentElement;
  const input = host?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!host || !input) return;

  // Measure the unscaled host box so CSS hover scale on .checkbox-box never shifts or inflates the canvas.
  const boxPx = Math.min(host.clientWidth, host.clientHeight);
  if (!Number.isFinite(boxPx) || boxPx <= 0) return;

  const unit = boxPx / boxDesign;
  const rest = { w: boxDesign, h: boxDesign };
  const expanded = { w: boxDesign * swellScale, h: boxDesign * swellScale };
  const expandedRadius = restRadius * swellScale;
  const baseOptics = scaleOptics(sliderOptics, expanded.h / 120);
  const runtime = getGlassRuntime();
  if (!runtime) return;

  const canvas = document.createElement("canvas");
  canvas.className = "switch-lens checkbox-lens";
  canvas.setAttribute("aria-hidden", "true");

  const startChecked = typeof initial === "boolean" ? initial : input.checked;
  const fill = { x: Number(startChecked), v: 0 };
  const press = { x: 0, v: 0 };
  let held = false, bgKey = "";
  let view: GlassViewHandle | null = null;

  function dispose() {
    view?.dispose();
    view = null;
    canvas.remove();
    delete box.dataset.glassDrawn;
    removed();
  }

  const canvasDesign = boxDesign + 2 * margin;
  const spec: GlassViewSpec = {
    width: canvasDesign * unit,
    height: canvasDesign * unit,
    unit,
    cursorLight: true,
    hasFg: false,
    lost: dispose,
    drawn() {
      if (view && !box.hasAttribute("data-glass-drawn")) box.dataset.glassDrawn = "";
    },
    step(dt) {
      if (!host.isConnected || !canvas.isConnected || host.closest("[hidden], [inert]")) {
        dispose();
        return false;
      }
      const target = Number(input.checked);
      const filling = stepSpring(fill, target, SPRINGS.press, dt);
      const swelling = stepSpring(press, held ? 1 : 0, SPRINGS.press, dt);
      const nearRest = !held && Math.abs(fill.x - target) < 0.004 && Math.abs(fill.v) < 0.04
        && Math.abs(press.x) < 0.008 && Math.abs(press.v) < 0.04;
      if (nearRest || (!held && !filling && !swelling)) {
        dispose();
        return false;
      }
      return filling || swelling;
    },
    draw(bg, _fg, tokens, theme, { resized }) {
      const dark = theme === "dark";
      const fillAlpha = saturate(fill.x);
      const checkProgress = saturate((fill.x - 0.12) / 0.88);
      const pc = saturate(press.x);
      // Expand the painted body alongside the swollen lens so checked blue fills out to the
      // glass bevel cleanly without a white/dark surface halo ring, and unchecked edges never double up.
      const bodyScale = lerp(1, swellScale, Math.max(-0.08, Math.min(1.12, press.x)));
      const nextKey = `${theme}:${Math.round(fillAlpha * 400)}:${Math.round(bodyScale * 200)}`;
      const reuseBg = !resized && nextKey === bgKey;
      const center = (margin + boxDesign / 2) * unit;

      if (!reuseBg) {
        bg.clearRect(0, 0, spec.width, spec.height);
        const bodyPx = boxPx * bodyScale;
        const bodyOrigin = center - bodyPx / 2;
        const bodyRadius = restRadius * bodyScale * unit;

        // Unchecked crystal well beneath the glass cap
        roundRect(bg, bodyOrigin, bodyOrigin, bodyPx, bodyPx, bodyRadius);
        bg.fillStyle = dark ? "#242c38" : "#f7fafd";
        bg.fill();
        if (fillAlpha < 0.99) {
          bg.save();
          bg.globalAlpha = 1 - fillAlpha;
          bg.lineWidth = Math.max(1, 1.15 * (boxPx / 18));
          bg.strokeStyle = dark ? "rgba(255, 255, 255, 0.28)" : "rgba(28, 52, 78, 0.28)";
          roundRect(bg, bodyOrigin + 0.6, bodyOrigin + 0.6, bodyPx - 1.2, bodyPx - 1.2, Math.max(1, bodyRadius - 0.6));
          bg.stroke();
          bg.restore();
        }

        // Checked luminous accent fill
        if (fillAlpha > 0.005) {
          bg.save();
          bg.globalAlpha = fillAlpha;
          roundRect(bg, bodyOrigin, bodyOrigin, bodyPx, bodyPx, bodyRadius);
          bg.fillStyle = tokens.accent;
          bg.fill();
          bg.restore();
        }

        // Keep checkmark at base box scale so the lens's real optical magnification scales it naturally
        drawCheckmark(bg, center - boxPx / 2, center - boxPx / 2, boxPx, checkProgress);
        bgKey = nextKey;
      }

      const optics = {
        ...baseOptics,
        refraction: 20,
        restRefraction: 4,
        bevelWidth: 24,
        magnification: 0.14,
        dispersion: 0.14,
        blurCenter: 0.04,
        blurEdge: 1.0,
        rimIntensity: dark ? lerp(0.32, 0.72, pc) : lerp(0.28, 0.64, pc),
        topReflection: dark ? lerp(0.1, 0.22, pc) : lerp(0.06, 0.16, pc),
        innerShading: dark ? lerp(0.04, 0.09, pc) : lerp(0.02, 0.06, pc),
        causticStrength: lerp(0.04, 0.12, pc),
        shadowOpacity: dark ? lerp(0.06, 0.18, pc) : lerp(0.05, 0.14, pc),
        shadowSoftness: 16,
        shadowOffset: 8,
      };
      const lens = pressedLens(press.x, rest, expanded, 0, optics);
      return {
        ...lens,
        radius: Math.min(lerp(restRadius, expandedRadius, pc), Math.min(lens.hx, lens.hy) - 1),
        reuseBg,
        x: margin + boxDesign / 2,
        y: margin + boxDesign / 2,
        stretchX: 1,
        stretchY: 1,
        shiftX: 0,
      };
    },
  };

  Object.assign(canvas.style, {
    width: `${spec.width}px`,
    height: `${spec.height}px`,
    left: "50%",
    top: "50%",
    transform: "translate(-50%, -50%)",
  });
  host.append(canvas);
  view = runtime.createView(canvas, () => spec, typeof initial === "boolean" ? undefined : initial);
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
      press.v = 9;
      invalidate();
    },
  };
}
