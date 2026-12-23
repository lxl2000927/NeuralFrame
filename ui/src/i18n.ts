import { useSyncExternalStore } from "react";
import english from "./locales/en.json" with { type: "json" };
import { readStorage, writeStorage } from "./storage.ts";

export type Language = "zh" | "en";
const catalog: Record<string, string> = english;
const reverse = new Map(Object.entries(catalog).map(([zh, en]) => [en, zh]));
let current: Language = readStorage("neuralframe.language") === "en" ? "en" : "zh";
const listeners = new Set<() => void>();
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const patterns = Object.entries(catalog)
  .filter(([key]) => /\{\d+\}/.test(key))
  .flatMap(([zh, en]) => {
    const pattern = (text: string) =>
      new RegExp(
        "^" +
          text
            .split(/(\{\d+\})/)
            .map((part) =>
              /^\{\d+\}$/.test(part) ? "([\\s\\S]*?)" : escape(part),
            )
            .join("") +
          "$",
      );
    return [
      {
        zh,
        en,
        from: pattern(zh),
        order: [...zh.matchAll(/\{(\d+)\}/g)].map((m) => m[1]),
        language: "en",
      },
      {
        zh,
        en,
        from: pattern(en),
        order: [...en.matchAll(/\{(\d+)\}/g)].map((m) => m[1]),
        language: "zh",
      },
    ];
  });
const prefixes = Object.entries(catalog).filter(
  ([zh, en]) => zh.endsWith("：") && en.endsWith(": "),
);
export function locale() {
  return current === "en" ? "en-US" : "zh-CN";
}
export function t(
  source: string | null | undefined,
  values: unknown[] = [],
): string {
  if (!source) return "";
  // Most Chinese UI strings are already exact catalog keys. Avoid walking every
  // dynamic backend-message pattern on each render; retain that fallback for
  // interpolated messages which are not exact keys.
  if (current === "zh" && !values.length && Object.hasOwn(catalog, source))
    return source;
  let result =
    current === "en"
      ? catalog[source] || source
      : reverse.get(source) || source;
  if (!values.length && result === source) {
    for (const entry of patterns) {
      if (entry.language !== current) continue;
      const match = source.match(entry.from);
      if (match)
        return (current === "en" ? entry.en : entry.zh).replace(
          /\{(\d+)\}/g,
          (_, i) => t(match[entry.order.indexOf(i) + 1] || ""),
        );
    }
    for (const [zh, en] of prefixes) {
      const from = current === "en" ? zh : en;
      if (source.startsWith(from))
        return (current === "en" ? en : zh) + source.slice(from.length);
    }
  }
  return result.replace(/\{(\d+)\}/g, (token, i) =>
    i in values
      ? typeof values[i] === "string"
        ? t(values[i] as string)
        : String(values[i] ?? "")
      : token,
  );
}
// User-defined names can look like translated status messages. Translate
// the template once, leaving names (including "$&" and "{0}") untouched.
export function tWithLiterals(source: string, values: readonly (string | number)[]) {
  return t(source).replace(/\{(\d+)\}/g, (token, i) => i in values ? String(values[i]) : token);
}

// History, the game library and update lists share just two date styles per
// locale. Creating a formatter for every row is particularly expensive on mount.
const dateFormats = new Map<string, Intl.DateTimeFormat>();
export function dateTime(value: string | number | Date) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "—";
  // An editorial date has no local time. Keep the same calendar day in every time zone.
  const dateOnly = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const key = locale() + (dateOnly ? "-date" : "-time");
  let format = dateFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale(), {
      dateStyle: "medium",
      ...(dateOnly ? {timeZone:"UTC"} : {timeStyle:"medium"}),
    });
    dateFormats.set(key, format);
  }
  return format.format(date);
}
export function setLanguage(value: string, persist = true) {
  const next: Language = value === "en" ? "en" : "zh";
  const changed = next !== current;
  current = next;
  if (persist) writeStorage("neuralframe.language", current);
  if (typeof document !== "undefined") document.documentElement.lang = locale();
  if (persist && typeof window !== "undefined")
    void window.lab
      ?.setTrayLabels?.({ show: t("打开 NeuralFrame"), quit: t("退出") })
      .catch(() => {});
  if (changed) for (const listener of listeners) listener();
}
export function useLanguage() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
