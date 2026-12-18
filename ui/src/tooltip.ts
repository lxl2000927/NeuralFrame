import { onWindowVisibility, windowHidden } from "./windowVisibility";

// One non-interactive popover for short, explicitly labelled hints. Keep native
// titles for diagnostic data and explanations of why an action is unavailable.
export function installTooltips() {
  let button: HTMLElement | undefined;
  let timer: number | undefined;
  const tip = document.createElement("div");
  tip.id = "control-tooltip";
  tip.className = "control-tooltip";
  tip.setAttribute("role", "tooltip");
  tip.popover = "manual";
  const watch = new MutationObserver(() => {
    if (!button?.isConnected || button.closest("[hidden], [inert]") || button.dataset.tooltip !== tip.textContent) dismiss();
  });
  const dismiss = () => {
    if (!button) return;
    clearTimeout(timer);
    watch.disconnect();
    if (button?.getAttribute("aria-describedby") === tip.id) button.removeAttribute("aria-describedby");
    button = undefined;
    if (tip.matches(":popover-open")) tip.hidePopover();
    // A hidden tip must not keep a closed dialog and its content alive.
    if (tip.parentElement && tip.parentElement !== document.body) {
      void Promise.allSettled(tip.getAnimations().map(a => a.finished)).then(() => {
        if (!tip.matches(":popover-open")) tip.remove();
      });
    }
  };
  function show(anchor: HTMLElement) {
    const text = anchor.dataset.tooltip;
    if (button !== anchor || !text || windowHidden() || !anchor.isConnected || anchor.closest("[hidden], [inert]") ||
        !anchor.matches(":hover, :focus-visible") || anchor.matches("[aria-expanded=true], :active")) return;
    const rect = anchor.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight) return;
    const layer = anchor.closest("dialog") || document.body;
    if (tip.parentElement !== layer) layer.append(tip);
    tip.textContent = text;
    if (!anchor.hasAttribute("aria-describedby") && anchor.getAttribute("aria-label") !== text && anchor.textContent?.trim() !== text)
      anchor.setAttribute("aria-describedby", tip.id);
    tip.showPopover();
    // Only follow the anchor's ancestry. Byte counters, list updates and other
    // moving controls elsewhere in the document need no observer callbacks.
    for (let node: HTMLElement | null = anchor; node; node = node.parentElement) {
      watch.observe(node, { childList: true, attributeFilter: ["hidden", "inert", "data-tooltip"] });
    }
    const width = tip.offsetWidth, height = tip.offsetHeight;
    const above = rect.bottom + height + 16 > innerHeight && rect.top > height + 16;
    const center = rect.left + rect.width / 2;
    tip.style.left = Math.round(Math.max(8, Math.min(innerWidth - width - 8, center - width / 2))) + "px";
    tip.style.top = Math.round(above ? rect.top - height - 7 : Math.min(innerHeight - height - 8, rect.bottom + 7)) + "px";
    tip.dataset.side = above ? "above" : "below";
  }
  const targetOf = (node: EventTarget | null) => node instanceof Element ? node.closest<HTMLElement>("[data-tooltip]") : null;
  function schedule(event: PointerEvent | FocusEvent) {
    if (event instanceof PointerEvent && (event.pointerType === "touch" || event.buttons)) return;
    const next = targetOf(event.target);
    if (button === next || (!button && !next)) return;
    dismiss();
    if (!next || event.type === "focusin" && !next.matches(":focus-visible")) return;
    button = next;
    timer = window.setTimeout(() => show(next), 420);
  }
  function leave(event: PointerEvent | FocusEvent) {
    if (button && targetOf(event.target) === button && !(event.relatedTarget instanceof Node && button.contains(event.relatedTarget))) dismiss();
  }
  document.addEventListener("pointerover", schedule, true);
  document.addEventListener("pointerout", leave, true);
  document.addEventListener("focusin", schedule);
  document.addEventListener("focusout", leave);
  document.addEventListener("pointerdown", dismiss, true);
  document.addEventListener("keydown", dismiss, true);
  document.addEventListener("scroll", dismiss, { capture: true, passive: true });
  window.addEventListener("blur", dismiss);
  window.addEventListener("resize", dismiss);
  onWindowVisibility(dismiss);
}
