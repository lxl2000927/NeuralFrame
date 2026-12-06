import { useCallback, useLayoutEffect, useRef, useState } from "react";

// Release focus and hit testing as soon as a menu closes. Retain its surface
// only while Chromium is actually painting the outgoing opacity transition.
export function useMenuDisclosure() {
  const [phase, setPhase] = useState<"closed" | "open" | "closing">("closed");
  const panel = useRef<HTMLDivElement>(null);
  const setOpen = useCallback((open: boolean) => {
    if (open) setPhase("open");
    else setPhase(current => current === "open" ? "closing" : current);
  }, []);
  const dismiss = useCallback(() => setPhase("closed"), []);
  useLayoutEffect(() => {
    if (phase !== "closing") return;
    const fade = panel.current?.getAnimations().find(animation =>
      animation instanceof CSSTransition && animation.transitionProperty === "opacity");
    if (!fade) {
      dismiss();
      return;
    }
    let active = true;
    const finish = () => { if (active) dismiss(); };
    // A change to reduced motion or safe graphics cancels the running fade.
    fade.finished.then(finish, finish);
    return () => { active = false; };
  }, [phase, dismiss]);
  return { open: phase === "open", present: phase !== "closed", panel, setOpen, dismiss };
}

export function moveMenuFocus(panel: HTMLElement | null, key: string, options?: FocusOptions) {
  if (!panel) return false;
  const items = Array.from(panel.querySelectorAll<HTMLButtonElement>("button:enabled"));
  if (!items.length) return false;
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  let next: number;
  switch (key) {
    case "Home": next = 0; break;
    case "End": next = items.length - 1; break;
    case "ArrowDown": next = (index + 1) % items.length; break;
    case "ArrowUp": next = index <= 0 ? items.length - 1 : index - 1; break;
    default: return false;
  }
  items[next].focus(options);
  return true;
}
