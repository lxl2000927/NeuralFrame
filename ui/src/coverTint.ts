import { animateMotion, motionEnabled } from "./motion";

// Do not retain image elements or large data URIs. Shared cover URLs are
// versioned by the artwork provider and often recur in the dashboard/editor.
const tints = new Map<string, string>();
const fades = new WeakMap<HTMLElement, Animation>();

// Chromium 130 can crash in a CSS transition of a registered color when
// resizing during a game switch. Animate from the displayed color to the
// underlying style so an interruption never resets the tint or pins a theme.
export function updateCoverTint(surface: HTMLElement, image: HTMLImageElement | null) {
  const tint = image ? coverTint(image) ?? "" : "";
  if (surface.style.getPropertyValue("--cover-tone") === tint) return;
  const from = motionEnabled() && getComputedStyle(surface).getPropertyValue("--cover-tone");
  fades.get(surface)?.finish();
  fades.delete(surface);
  surface.style.setProperty("--cover-tone", tint);
  if (from) {
    const fade = animateMotion(surface, [{ "--cover-tone": from, offset: 0 }, { offset: 1 }],
      { duration: 220, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
    if (fade) fades.set(surface, fade);
  }
}

function coverTint(image: HTMLImageElement): string | undefined {
  try {
    const source = image.currentSrc || image.src;
    const key = source && source.length < 2048 ? source : undefined;
    const cached = key && tints.get(key);
    if (cached) return cached;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 12;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(image, 0, 0, 12, 12);
    const { data } = context.getImageData(0, 0, 12, 12);
    const bins = new Map<number, { weight: number; r: number; g: number; b: number }>();
    let dominant: ReturnType<typeof bins.get>;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b, alpha] = data.subarray(i, i + 4);
      if (alpha < 96) continue;
      const x = (i / 4) % 12, y = Math.floor(i / 48);
      const weight = alpha * (x < 2 || x > 9 || y < 2 || y > 9 ? 2 : 1);
      const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
      const bin = bins.get(key) || { weight: 0, r: 0, g: 0, b: 0 };
      bin.weight += weight;
      bin.r += r * weight;
      bin.g += g * weight;
      bin.b += b * weight;
      bins.set(key, bin);
      if (!dominant || bin.weight > dominant.weight) dominant = bin;
    }
    if (!dominant) return;
    const { r, g, b, weight } = dominant;
    const color = `rgb(${Math.round(r / weight)} ${Math.round(g / weight)} ${Math.round(b / weight)})`;
    if (key) {
      if (tints.size >= 96) tints.delete(tints.keys().next().value!);
      tints.set(key, color);
    }
    return color;
  } catch {
    return undefined;
  }
}
