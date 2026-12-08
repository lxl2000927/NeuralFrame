import type { PreviewImpactEntry } from "../types.ts";

// One compact line per functional role, in the order the dialog reads best.
export const IMPACT_ORDER = [
  "input", "model", "frame-generation", "runtime", "loader", "motion", "plugin", "config", "shader", "record",
] as const;
// Long groups are shortened for display; the complete list stays in the
// tooltip and in the file table below the summary.
export const IMPACT_GROUP_LIMIT = 3;
export type ImpactGroup = {
  key: string;
  role: PreviewImpactEntry["role"];
  scope: PreviewImpactEntry["scope"];
  action: PreviewImpactEntry["action"];
  provider?: string;
  /** Display values: file name/path plus the version when known. */
  items: string[];
  /** Exact plan row keys, used to locate the matching rows in the file table. */
  files: string[];
};

export function groupImpactEntries(entries: PreviewImpactEntry[]): ImpactGroup[] {
  const groups = new Map<string, ImpactGroup>();
  for (const entry of entries) {
    const key = `${entry.scope}:${entry.role}:${entry.action}:${entry.provider || ""}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, role: entry.role, scope: entry.scope, action: entry.action, provider: entry.provider, items: [], files: [] };
      groups.set(key, group);
    }
    group.items.push(entry.version ? `${entry.file} ${entry.version}` : entry.file);
    group.files.push(entry.path);
  }
  const roleOrder = (role: PreviewImpactEntry["role"]) => {
    const index = IMPACT_ORDER.indexOf(role);
    return index === -1 ? IMPACT_ORDER.length : index;
  };
  return [...groups.values()].sort((a, b) =>
    roleOrder(a.role) - roleOrder(b.role) ||
    (a.scope === b.scope ? 0 : a.scope === "game" ? -1 : 1) ||
    a.action.localeCompare(b.action));
}

export function shortenedGroup(group: ImpactGroup) {
  return { shown: group.items.slice(0, IMPACT_GROUP_LIMIT), hidden: Math.max(0, group.items.length - IMPACT_GROUP_LIMIT) };
}

// Clicking the same group again clears the location, so the full table returns.
export type ImpactLocation = Pick<ImpactGroup, "key" | "files">;

export function toggleImpactLocation(current: ImpactLocation | null, group: ImpactLocation): ImpactLocation | null {
  return current?.key === group.key ? null : group;
}

export function locateRows<T extends { rel: string }>(rows: T[], located: ImpactLocation | null): T[] {
  if (!located) return rows;
  const files = new Set(located.files);
  return rows.filter(row => files.has(row.rel));
}
