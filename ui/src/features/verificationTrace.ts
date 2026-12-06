import { gamePathKey } from "../domain.ts";

// A successful output sample only proves the runtime window it came from.
// Keep that window as short as the verification row itself.
export const VERIFICATION_FRESH_MS = 30_000;
export const VERIFICATION_OUTPUTS = ["neural", "frame"] as const;
export type VerificationOutput = (typeof VERIFICATION_OUTPUTS)[number];
export type VerificationTrace = {
  fingerprint: string;
  route: string;
  /** One timestamp per output. The two are evidence for different things. */
  samples: Partial<Record<VerificationOutput, number>>;
  /** A pre-split record's single observation. Its output is unknown, never guessed. */
  legacyAt?: number;
};
export type VerificationHistoryRow = {
  /** null marks a legacy observation whose output type was never recorded. */
  output: VerificationOutput | null;
  at: number;
  current: boolean;
};
export type VerificationObservation = Partial<Record<VerificationOutput, number | undefined>>;

export function verificationTraceKey(dir: string, exe: string) {
  return "neuralframe.verified-output." + JSON.stringify([gamePathKey(dir), gamePathKey(exe)]);
}

export function freshVerificationSample(at: number | null | undefined, now: number) {
  return !!at && at <= now + 2000 && now - at <= VERIFICATION_FRESH_MS;
}

function timestamp(value: unknown): number | undefined {
  return typeof value === "number" && value > 0 && Number.isFinite(new Date(value).getTime()) ? value : undefined;
}

// Reads both the split record and the older single-`at` record. The old shape
// is kept as an untyped observation instead of being assigned to either output.
export function parseVerificationTrace(raw: string | null | undefined): VerificationTrace | null {
  try {
    const item = JSON.parse(String(raw ?? "null"));
    if (!item || typeof item.fingerprint !== "string" || typeof item.route !== "string") return null;
    const samples: Partial<Record<VerificationOutput, number>> = {};
    for (const output of VERIFICATION_OUTPUTS) {
      const at = timestamp(item.samples?.[output]);
      if (at !== undefined) samples[output] = at;
    }
    const legacyAt = timestamp(item.at) ?? timestamp(item.legacyAt);
    if (legacyAt === undefined && !VERIFICATION_OUTPUTS.some(output => samples[output] !== undefined)) return null;
    return { fingerprint: item.fingerprint, route: item.route, samples, ...(legacyAt !== undefined && { legacyAt }) };
  } catch {
    return null;
  }
}

export function serializeVerificationTrace(trace: VerificationTrace) {
  return JSON.stringify(trace);
}

// Records each output on its own, and only while its sample is fresh. A sample
// from one output is never reused to stand in for the other, and a new
// combination starts with its own samples.
export function recordVerificationSample(
  trace: VerificationTrace | null,
  input: { fingerprint: string; route: string; observed: VerificationObservation; now: number },
): VerificationTrace | null {
  const same = trace && trace.fingerprint === input.fingerprint ? trace : null;
  const samples: Partial<Record<VerificationOutput, number>> = { ...same?.samples };
  let changed = false;
  for (const output of VERIFICATION_OUTPUTS) {
    const at = input.observed[output];
    if (at === undefined || !freshVerificationSample(at, input.now) || at <= (samples[output] || 0)) continue;
    samples[output] = at;
    changed = true;
  }
  if (!changed) return null;
  return {
    fingerprint: input.fingerprint,
    route: input.route,
    samples,
    ...(same?.legacyAt !== undefined && { legacyAt: same.legacyAt }),
  };
}

// The typed observations that can be shown for this combination (or as older
// history when the combination fingerprint moved on). The untyped legacy row
// is only shown while it has not been superseded by a typed observation.
export function verificationHistory(
  trace: VerificationTrace | null,
  fingerprint?: string | null,
): VerificationHistoryRow[] {
  if (!trace) return [];
  const current = !!fingerprint && trace.fingerprint === fingerprint;
  const rows = VERIFICATION_OUTPUTS.filter(output => trace.samples[output] !== undefined)
    .map(output => ({ output: output as VerificationOutput, at: trace.samples[output] as number, current }));
  if (rows.length) return rows;
  return trace.legacyAt === undefined ? [] : [{ output: null, at: trace.legacyAt, current }];
}
