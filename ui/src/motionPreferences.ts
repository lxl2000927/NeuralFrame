export type MotionQuality = "full" | "balanced" | "reduced";
export const motionKey = "neuralframe.motionQuality";

export function motionQuality(value: string | null | undefined): MotionQuality {
  return value === "full" || value === "reduced" ? value : "balanced";
}

export function readMotionQuality() {
  try { return motionQuality(localStorage.getItem(motionKey)); }
  catch { return "balanced"; }
}
