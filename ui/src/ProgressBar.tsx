import type { CSSProperties } from "react";

// Keep the semantic value instantaneous. Only the painted fill interpolates.
export function ProgressBar({ value, max, className = "", "aria-label": label }: {
  value?: number; max: number; className?: string; "aria-label": string;
}) {
  const known = Number.isFinite(max) && max > 0;
  const limit = known ? max : 1;
  const current = value !== undefined && Number.isFinite(value) && known
    ? Math.min(limit, Math.max(0, value)) : undefined;
  return <span className={`progress-meter ${className}`} data-indeterminate={current === undefined || undefined}
    style={current === undefined ? undefined : { "--filled": current / limit } as CSSProperties}>
    <progress value={current} max={limit} aria-label={label} />
  </span>;
}
