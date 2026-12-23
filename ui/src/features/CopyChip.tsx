import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, Copy } from "lucide-react";
import { getBridge } from "../bridge";
import { t } from "../i18n";
import "./CopyChip.css";

export function CopyChip({ value, label, className = "component-copy-chip", onResult }: {
  value: string; label: string; className?: string; onResult?: (ok: boolean) => void;
}) {
  const [result, setResult] = useState<boolean>();
  const request = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    setResult(undefined);
    return () => {
      request.current++;
      window.clearTimeout(timer.current);
    };
  }, [value]);

  async function copy() {
    const id = ++request.current;
    let ok = false;
    try {
      ok = await getBridge().copyText(value);
    } catch {
      // A rejected bridge call and an unavailable clipboard both allow a retry.
    }
    if (id !== request.current) return;
    window.clearTimeout(timer.current);
    setResult(ok);
    timer.current = window.setTimeout(() => setResult(undefined), 1500);
    onResult?.(ok);
  }

  const Icon = result === undefined ? Copy : result ? Check : CircleAlert;
  const title = t(result === undefined ? label : result ? "已复制" : "复制失败");
  return <button type="button" className={className} aria-label={title} data-tooltip={title}
    data-copied={result || undefined} data-copy-failed={result === false || undefined}
    onClick={() => void copy()}>
    <Icon size={12} aria-hidden="true" />
  </button>;
}
