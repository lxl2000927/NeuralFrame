import type { FileRow, Library } from "../types";
import type { PolicyOption } from "../../../src/shared/game-version-policy.js";
import { componentForFile } from "./componentReferences.ts";

type Package = Library["packages"][number];
type File = NonNullable<Package["files"]>[number];
type Choice = { file: File; pkg: Package; pending: boolean; clearing: boolean };

export function sameDigest(a?: string, b?: string) {
  return a && b ? a.toLowerCase() === b.toLowerCase() : undefined;
}

export function fileDrift(row: FileRow) {
  // A matching file receipt cannot override a conflicting pinned route hash.
  return row.present && (sameDigest(row.receiptSha256, row.sha256) === false ||
    sameDigest(row.routeSha256, row.sha256) === false);
}

// The disk column describes the file we actually read. Changing the pending
// target cannot change this result. A version string alone is not a hash.
export function diskFileStatus(row: FileRow, matched?: Set<string>): {label:string; tone:"danger"|"warn"|"ok"|"unconfirmed"} {
  if (!row.present) return {label:"文件缺失", tone:"danger"};
  if (row.featureMismatch) return {label:"组件身份与文件名不符", tone:"danger"};
  if (row.lockState === "drift") return {label:"偏离锁定", tone:"warn"};
  if (fileDrift(row)) return {label:"指纹已变化", tone:"warn"};
  const source = row.externalOwner || row.source?.trim();
  const recorded = sameDigest(row.receiptSha256, row.sha256) || sameDigest(row.routeSha256, row.sha256);
  if (!matched?.size && !recorded && (!source || source === "现有文件，来源未记录")) {
    return {label:"文件存在 · 来源未确认", tone:"unconfirmed"};
  }
  return {label:"已安装", tone:"ok"};
}

export function canTargetFile(row: FileRow) {
  return row.present && !!row.selectionTarget && !row.featureMismatch && !row.externalOwner;
}

// A package may fit a different copy in the same game. Offer a shortcut
// only for the exact file, bitness and deployment scope it can target.
export function versionShortcuts(eligible: (Package | PolicyOption)[]) {
  const all = new Set<string>(), native = new Set<string>();
  for (const pkg of eligible) {
    if ("optionValue" in pkg) {
      if (pkg.withdrawn) continue;
      const index = pkg.nativeOnly ? native : all;
      for (const key of pkg.targetKeys || []) index.add(pkg.component + "/" + key);
      continue;
    }
    const index = pkg.compatibility.nativeOnly ? native : all;
    for (const file of pkg.files || []) {
      index.add([pkg.component, file.rel.toLowerCase(), file.bitness].join("/"));
    }
  }
  return (row: FileRow) => {
    if (!canTargetFile(row) || (row.bitness !== 32 && row.bitness !== 64)) return;
    const component = componentForFile(row);
    if (!component) return;
    const key = [component, row.name.toLowerCase(), row.bitness].join("/");
    if (all.has(key) || (row.nativeRuntimeTarget && native.has(key))) return component;
  };
}

export function fileTargets(
  packages: Library["packages"],
  selection: Record<string, string>,
  pending: Record<string, string>,
  saved: Record<string, string>,
) {
  const selected = new Map<string, Choice>();
  const native = new Map<string, Choice>();
  const clearing = new Map<string, Choice>();
  const sources = new Map<string, Set<string>>();
  for (const pkg of packages) {
    const chosen = pkg.id === selection[pkg.component] && pkg.present && pkg.compatibility.ready;
    const reset = pkg.id === saved[pkg.component] && pending[pkg.component] === "";
    for (const file of pkg.files || []) {
      const hash = file.sha256?.toLowerCase();
      if (hash && pkg.source && pkg.present) {
        const key = [file.rel.toLowerCase(), file.bitness, hash].join("/");
        const matches = sources.get(key);
        if (matches) matches.add(pkg.source);
        else sources.set(key, new Set([pkg.source]));
      }
      if (!chosen && !reset) continue;
      const index = reset ? clearing : pkg.compatibility.nativeOnly ? native : selected;
      index.set(file.rel.toLowerCase() + "/" + file.bitness,
        {file, pkg, pending:Object.hasOwn(pending, pkg.component), clearing:reset});
    }
  }
  function target(row: FileRow) {
    if (!canTargetFile(row)) return {};
    const name = row.name.toLowerCase();
    const key = name + "/" + row.bitness;
    const choice = selected.get(key) ?? (row.nativeRuntimeTarget ? native.get(key) : undefined);
    if (choice) return {choice, selected:choice.file};
    const reset = clearing.get(key);
    if (reset && (!reset.pkg.compatibility.nativeOnly || row.nativeRuntimeTarget)) return {choice:reset};
    const hasOtherBitness = (files: Map<string, Choice>) => files.has(name + "/32") || files.has(name + "/64");
    return {mismatch:hasOtherBitness(selected) || (!!row.nativeRuntimeTarget && hasOtherBitness(native))};
  }
  function matchingSources(row: FileRow) {
    if (!row.present || row.featureMismatch || !row.sha256) return;
    return sources.get([row.name.toLowerCase(), row.bitness, row.sha256.toLowerCase()].join("/"));
  }
  return {target, matchingSources};
}
