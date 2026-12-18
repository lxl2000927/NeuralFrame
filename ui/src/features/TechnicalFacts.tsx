import type { ReactNode } from "react";
import { t } from "../i18n";
import { sameExecutable } from "../domain";
import type { Details, Status } from "../types";

export type FactTone = "ok" | "warn" | "danger" | "accent" | "muted";
export type Fact = [label: string, value: ReactNode, copyable?: boolean, tone?: FactTone];

export function Facts({
  rows,
  className = "",
}: {
  rows: Fact[];
  className?: string;
}) {
  const visible = rows.filter(([, value]) => value != null && value !== false);
  if (!visible.length) return null;
  return (
    <dl className={`module-facts ${className}`.trim()}>
      {visible.map(([label, value, copyable, tone]) => (
        <div key={label} data-tone={tone}>
          <dt>{t(label)}</dt>
          <dd data-copyable={copyable}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function workingResolution(tier?: string, withWorksets = false) {
  if (tier === "full") return t(withWorksets ? "100% 工作分辨率 · 8 工作集" : "100% 工作分辨率");
  if (tier === "saving") return t(withWorksets ? "75% 工作分辨率 · 4 工作集" : "75% 工作分辨率");
  return t("未识别");
}

export function targetArchitecture(status?: Status, details?: Details) {
  const target = status?.exePath || details?.exePath;
  const exe = details?.exes?.find(file => sameExecutable(file.path, target));
  const bitness = status?.bitness || exe?.bitness;
  const api = status?.graphicsApi || exe?.apiLabel || status?.diagnostics?.graphicsApi;
  return [bitness === 64 ? "x64" : bitness === 32 ? "x86" : null, api && t(api)].filter(Boolean).join(" · ") || t("未识别");
}
