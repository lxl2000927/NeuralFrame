export const glassDragEvent = "neuralframe-glass-drag";
export const switchChangeEvent = "neuralframe-switch-change";

// A direct manipulation can move a lens without starting a CSS transition.
export function notifyGlassDrag(lens: HTMLElement, active: boolean) {
  lens.dispatchEvent(new CustomEvent(glassDragEvent, { bubbles: true, detail: active }));
}
