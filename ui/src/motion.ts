import { onWindowVisibility, windowHidden } from "./windowVisibility";
import { motionKey, type MotionQuality } from "./motionPreferences";

export function applyMotionQuality(value: MotionQuality) {
  document.documentElement.dataset.motion = value;
  if (!motionEnabled()) stopMotion();
  try { localStorage.setItem(motionKey, value); }
  catch { /* The current window can still use the selected quality. */ }
}

const reduced = matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)");
export function motionEnabled() {
  const { motion, safeGraphics, gameRunning, background } = document.documentElement.dataset;
  if (gameRunning !== undefined && background !== undefined) return false;
  return motion !== "reduced" && safeGraphics !== "true" && !reduced.matches && !windowHidden();
}

export function fullMotion() {
  return document.documentElement.dataset.motion === "full";
}

// These effects are finite with no forwards fill. Finish them on interruption
// so CSS immediately takes over. Chromium 130 can retain the animation and
// its detached target indefinitely after cancel(), including an entire editor.
const animations = new Set<Animation>();
function stopMotion() {
  themeTransition?.skipTransition();
  for (const animation of animations) animation.finish();
  animations.clear();
}

export function animateMotion(element: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
  if (!motionEnabled() || !element.isConnected) return;
  const animation = element.animate(keyframes, { easing: "cubic-bezier(.2,.76,.28,1)", ...options });
  animations.add(animation);
  const forget = () => animations.delete(animation);
  void animation.finished.then(forget, forget);
  return animation;
}

// A single cross-fade avoids transitioning thousands of rows and nested glass surfaces.
let themeTransition: ViewTransition | undefined;
export function transitionTheme(apply: () => void) {
  themeTransition?.skipTransition();
  if (!motionEnabled() || !document.startViewTransition) {
    apply();
    return;
  }
  const transition = document.startViewTransition(apply);
  themeTransition = transition;
  // Chromium rejects ready when a second theme change interrupts the first.
  void transition.ready.catch(() => {});
  void transition.finished.finally(() => {
    if (themeTransition === transition) themeTransition = undefined;
  });
}

// Limit decorative work when another window has focus, including an active game.
// Reuse renderer lifecycle events instead of polling the process list.
export function installBackgroundMotion() {
  const root = document.documentElement;
  const stopIfNeeded = () => { if (!motionEnabled()) stopMotion(); };
  // A running-game sample can expire while a different page is visible.
  // Only change the global pause selector when we are actually in the background.
  const pause = () => {
    const state = root.hasAttribute("data-game-running") ? "game" : "";
    if (root.dataset.background !== state) root.dataset.background = state;
    stopIfNeeded();
  };
  const resume = () => root.removeAttribute("data-background");
  // Scroll takes priority over tilting covers or revealing the next row of artwork.
  // A single trailing timer also covers wheels that produce no scrollend event.
  let scrolling: HTMLElement | undefined;
  let release: number | undefined;
  const endScroll = () => {
    clearTimeout(release);
    scrolling?.removeAttribute("data-scrolling");
    scrolling = undefined;
  };
  const scroll = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches(".page-scroll, .home-panel-scroll, .game-list-scroll, .detail-scroll, .component-drawer-body")) return;
    if (scrolling !== target) {
      endScroll();
      scrolling = target;
      target.setAttribute("data-scrolling", "");
    }
    clearTimeout(release);
    release = window.setTimeout(endScroll, 115);
  };
  document.addEventListener("scroll", scroll, { capture: true, passive: true });
  const observer = new MutationObserver(() => {
    if (root.hasAttribute("data-background")) pause();
    else stopIfNeeded();
  });
  observer.observe(root, { attributes: true, attributeFilter: ["data-safe-graphics", "data-game-running"] });
  const unsubscribe = onWindowVisibility(stopIfNeeded);
  reduced.addEventListener("change", stopIfNeeded);
  if (!document.hasFocus()) pause();
  window.addEventListener("blur", pause);
  window.addEventListener("focus", resume);
  return () => {
    document.removeEventListener("scroll", scroll, true);
    endScroll();
    observer.disconnect();
    unsubscribe();
    reduced.removeEventListener("change", stopIfNeeded);
    stopMotion();
    window.removeEventListener("blur", pause);
    window.removeEventListener("focus", resume);
    resume();
  };
}
