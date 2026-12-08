export function windowHidden() {
  return document.hidden || document.documentElement.hasAttribute("data-window-hidden");
}

export function setWindowVisible(visible: boolean) {
  const root = document.documentElement;
  if (root.hasAttribute("data-window-hidden") === !visible) return;
  root.toggleAttribute("data-window-hidden", !visible);
  document.dispatchEvent(new Event("neuralframe-window-visibility"));
}

export function onWindowVisibility(change: () => void) {
  document.addEventListener("visibilitychange", change);
  document.addEventListener("neuralframe-window-visibility", change);
  return () => {
    document.removeEventListener("visibilitychange", change);
    document.removeEventListener("neuralframe-window-visibility", change);
  };
}
