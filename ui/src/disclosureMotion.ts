import { animateMotion, motionEnabled } from "./motion";

// Chromium versions without ::details-content still perform the native toggle.
// Measure on either side of that toggle so focus, open and keyboard activation stay native.
export function installDisclosureMotion() {
  if (CSS.supports("selector(details::details-content)")) return;
  const playing = new WeakMap<HTMLDetailsElement, Animation>();
  document.addEventListener("click", event => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const details = event.target.closest("summary")?.parentElement;
    if (!(details instanceof HTMLDetailsElement) || !motionEnabled()) return;
    const style = getComputedStyle(details);
    const duration = parseFloat(style.getPropertyValue("--disclosure-duration"));
    if (!duration) return;
    const before = details.getBoundingClientRect().height;
    const wasOpen = details.open;
    requestAnimationFrame(() => {
      if (!details.isConnected || !motionEnabled() || wasOpen === details.open) return;
      playing.get(details)?.finish();
      const after = details.getBoundingClientRect().height;
      if (Math.abs(after - before) < 1) return;
      const animation = animateMotion(details, [
        { height: `${before}px`, overflow: "clip" },
        { height: `${after}px`, overflow: "clip" },
      ], { duration, easing: style.getPropertyValue("--ease-fluid").trim() });
      if (!animation) return;
      playing.set(details, animation);
      const clear = () => { if (playing.get(details) === animation) playing.delete(details); };
      void animation.finished.then(clear, clear);
    });
  });
}
