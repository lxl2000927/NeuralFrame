import { onWindowVisibility, windowHidden } from "./windowVisibility";

const CARD_SELECTOR = ".card-face, .module-card, .addon-entry, .game-overview, .home-continue, .graphics-module";

export function installGlassSpecular() {
  if (typeof window === "undefined" || !window.matchMedia("(hover: hover)").matches) return;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const glass = window.matchMedia("(prefers-reduced-transparency: no-preference) and (forced-colors: none)");
  let lastButton: HTMLButtonElement | null = null;
  let pendingCard: HTMLElement | null = null;
  let pendingButton: HTMLElement | null = null;
  let pendingX = 0;
  let pendingY = 0;
  let raf = 0;

  const update = (el: HTMLElement | null, r: DOMRect | undefined) => {
    if (!el || !r) return;
    el.style.setProperty("--gx", `${(pendingX - r.left).toFixed(1)}px`);
    el.style.setProperty("--gy", `${(pendingY - r.top).toFixed(1)}px`);
  };

  const flush = () => {
    raf = 0;
    if (windowHidden() || reducedMotion.matches || document.documentElement.dataset.safeGraphics === "true") return;
    // Read both bounds before either write, including for a button inside a glass card.
    const cardBounds = pendingCard?.isConnected ? pendingCard.getBoundingClientRect() : undefined;
    const buttonBounds = pendingButton?.isConnected ? pendingButton.getBoundingClientRect() : undefined;
    update(pendingCard, cardBounds);
    update(pendingButton, buttonBounds);
  };

  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType === "touch") return;
      if (windowHidden() || reducedMotion.matches || document.documentElement.dataset.safeGraphics === "true") return;
      if (!(event.target instanceof Element)) return;
      pendingCard = event.target.closest<HTMLElement>(glass.matches ? CARD_SELECTOR : ".card-face");
      const button = event.target.closest<HTMLButtonElement>("button:enabled");
      if (button !== lastButton) {
        lastButton = button;
        // The command-button CSS owns the exclusions. Read its opt-in only on entry.
        pendingButton = button && getComputedStyle(button).getPropertyValue("--pointer-glow-button").trim() === "1"
          ? button : null;
      }
      if (!pendingCard && !pendingButton) return;
      pendingX = event.clientX;
      pendingY = event.clientY;
      if (!raf) raf = window.requestAnimationFrame(flush);
    },
    { passive: true },
  );
  onWindowVisibility(() => {
    if (!windowHidden()) return;
    cancelAnimationFrame(raf);
    raf = 0;
    lastButton = pendingButton = pendingCard = null;
  });
}
