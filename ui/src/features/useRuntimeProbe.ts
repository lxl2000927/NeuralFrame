import { useEffect, useRef, useState } from "react";
import { getBridge } from "../bridge";
import { errorText } from "../domain";
import { t } from "../i18n";
import type { Runtime } from "../types";
import { onWindowVisibility, windowHidden } from "../windowVisibility";
import type { RuntimeContext } from "./runtimeReadings";

export type ReadingProps = {
  runtime: Runtime | null;
  runtimeContext: RuntimeContext;
  returnRevision: number;
  onRuntime: (value: Runtime) => void;
};

// One reader per visible panel. The editor owns the latest successful value
// and coalesces window-return events. The interval only schedules later reads.
export function useRuntimeProbe({dir, active, target, revision, launch, autoDelay, onRuntime, afterApply}: {
  dir: string;
  active: boolean;
  target?: string;
  revision: number;
  launch?: number;
  autoDelay?: number;
  onRuntime: ReadingProps["onRuntime"];
  afterApply?: number;
}) {
  const [phase, setPhase] = useState<"idle" | "reading" | "settled">("idle");
  const [error, setError] = useState("");
  const probe = useRef<() => void>(() => {});
  useEffect(() => {
    if (!active) return;
    let alive = true, pending = false;
    const read = async () => {
      if (pending || windowHidden()) return;
      pending = true;
      setPhase("reading");
      try {
        const value = await getBridge().componentRuntime(dir);
        if (alive && !windowHidden()) {
          if (!value.ok) throw Error(value.message || t("检测失败"));
          onRuntime(value);
          setError("");
        }
      } catch (cause) {
        if (alive && !windowHidden()) setError(errorText(cause));
      } finally {
        pending = false;
        if (alive) setPhase("settled");
      }
    };
    probe.current = read;
    setError("");
    // The editor reads both runtime and inventory just after applying.
    if (!afterApply) void read();
    return () => { alive = false; probe.current = () => {}; setPhase("idle"); };
  }, [active, dir, target, revision, launch, onRuntime, afterApply]);
  useEffect(() => {
    if (!active || !autoDelay) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearInterval(timer);
      if (!windowHidden()) timer = window.setInterval(() => probe.current(), autoDelay);
    };
    schedule();
    const stop = onWindowVisibility(schedule);
    return () => { stop(); window.clearInterval(timer); };
  }, [active, autoDelay, revision]);
  return {busy:phase === "reading", settled:phase === "settled", error, refresh: () => probe.current()};
}
