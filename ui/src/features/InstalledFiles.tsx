import { Fragment, useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Copy, FolderOpen } from "lucide-react";
import { getBridge } from "../bridge";
import { t } from "../i18n";
import { errorText } from "../domain";
import type { FileRow, Library, MessageFn } from "../types";

type StatusTone = "ok" | "warn" | "danger";
type TargetTone = "update" | "mismatch" | "recorded" | "idle";

function hasTargetVersion(tone: TargetTone) {
  return tone === "update" || tone === "recorded";
}

function summarizeVersions(group: FileRow[], read: (row: FileRow) => string, canCopy: (row: FileRow) => boolean) {
  const labels = new Map(group.map(row => [read(row), canCopy(row)] as const));
  return <span>{Array.from(labels, ([label, copyable], index) =>
    <Fragment key={label}>{index > 0 && " / "}<span data-copyable={copyable}>{label}</span></Fragment>
  )}</span>;
}

function status(row: FileRow) {
  if (!row.present) return t("文件缺失");
  if (row.lockState === "drift") return t("偏离锁定");
  if (row.featureMismatch) return t("组件身份与文件名不符");
  return t("已安装");
}

function statusTone(row: FileRow): StatusTone {
  if (!row.present) return "danger";
  if (row.lockState === "drift" || row.featureMismatch) return "warn";
  return "ok";
}

export function InstalledFiles({dir, rows, packages, selection, message}: {
  dir: string; rows: FileRow[]; packages: Library["packages"]; selection: Record<string, string>;
  message: MessageFn;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [copiedKey, setCopiedKey] = useState<string>("");
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (copyTimer.current) window.clearTimeout(copyTimer.current); }, []);
  const markCopied = (key: string) => {
    setCopiedKey(key);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopiedKey(""), 1600);
  };
  const selectedFiles = new Map<string, NonNullable<Library["packages"][number]["files"]>[number]>();
  const nativeFiles = new Map(selectedFiles);
  for (const pkg of packages) {
    if (pkg.id !== selection[pkg.component] || !pkg.present || !pkg.compatibility.ready) continue;
    for (const file of pkg.files || []) {
      const files = pkg.compatibility.nativeOnly ? nativeFiles : selectedFiles;
      files.set(file.rel.toLowerCase() + "/" + file.bitness, file);
    }
  }
  const groups = new Map<string, FileRow[]>();
  for (const row of rows) {
    const name = row.name.toLowerCase(), group = groups.get(name);
    if (group) group.push(row);
    else groups.set(name, [row]);
  }
  function selectedTarget(row: FileRow) {
    if (!row.present || !row.selectionTarget) return {};
    const name = row.name.toLowerCase();
    const eligible = row.nativeRuntimeTarget ? [selectedFiles, nativeFiles] : [selectedFiles];
    const selected = eligible.map(files => files.get(name + "/" + row.bitness)).find(Boolean);
    const mismatch = !selected && eligible.some(files => files.has(name + "/32") || files.has(name + "/64"));
    return {selected, mismatch};
  }
  function target(row: FileRow) {
    const {selected, mismatch} = selectedTarget(row);
    if (selected) {
      if (selected.version && selected.version === row.version && row.sha256 && selected.sha256 !== row.sha256)
        return t("{0}（文件不同，SHA-256 {1}）", [selected.version, selected.sha256.slice(0, 12)]);
      return selected.version || "SHA-256 " + selected.sha256.slice(0, 12);
    }
    if (mismatch) return t("所选文件位数不匹配");
    if (row.routeSha256) {
      const value = row.routeSha256 === row.sha256 && row.version || "SHA-256 " + row.routeSha256.slice(0, 12);
      return t("{0}（安装记录）", [value]);
    }
    if (row.recordedVersion) return t("{0}（安装记录）", [row.recordedVersion]);
    return t("未选择替换");
  }
  function targetTone(row: FileRow): TargetTone {
    const {selected, mismatch} = selectedTarget(row);
    if (selected) {
      const changed = (selected.sha256 && row.sha256 ? selected.sha256 !== row.sha256 : selected.version !== row.version);
      return changed ? "update" : "recorded";
    }
    if (mismatch) return "mismatch";
    if (row.routeSha256 || row.recordedVersion) return "recorded";
    return "idle";
  }
  function groupTargetTone(group: FileRow[]): TargetTone {
    const tones = group.map(targetTone);
    if (tones.includes("update")) return "update";
    if (tones.includes("mismatch")) return "mismatch";
    if (tones.includes("recorded")) return "recorded";
    return "idle";
  }
  function renderStatusBadges(group: FileRow[]) {
    const seen = new Map<string, StatusTone>();
    for (const item of group) {
      const label = status(item);
      if (!seen.has(label)) seen.set(label, statusTone(item));
      if (item.externalOwner) seen.set(t(item.externalOwner), "warn");
    }
    const entries = [...seen.entries()];
    return entries.map(([label, tone], index) => (
      <Fragment key={label}>
        {index > 0 && " / "}
        <span className="file-status-badge" data-tone={tone}>{label}</span>
      </Fragment>
    ));
  }
  async function openFolder(row: FileRow) {
    try {
      const result = await getBridge().openComponentFolder(dir, row.rel, row.scope || "game");
      if (!result.ok) message(t(result.message || "无法打开文件夹"), "error");
    } catch (error) { message(errorText(error), "error"); }
  }
  function location(row: FileRow) {
    const shaKey = `${row.rel}:${row.sha256 || ""}`;
    const copied = copiedKey === shaKey;
    return <div className="file-location-body">
      <p className="path">{row.rel}</p>
      <p className="file-location-source">{t(row.source)}</p>
      {row.sha256 && (
        <p className="sha-copy-row">
          <code className="path" title={row.sha256}>{row.sha256}</code>
          <button
            type="button"
            className="icon-button sha-copy-btn"
            data-copied={copied || undefined}
            aria-label={t("复制文件指纹")}
            title={t(copied ? "已复制文件指纹" : "复制文件指纹")}
            onClick={() => {
              void getBridge()
                .copyText(row.sha256!)
                .then((done) => {
                  if (done) markCopied(shaKey);
                  message(done ? t("已复制文件指纹") : t("复制失败"), done ? "ok" : "error");
                })
                .catch((e) => message(errorText(e), "error"));
            }}
          >
            {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          </button>
        </p>
      )}
      {row.present && (
        <button type="button" className="file-open-folder-btn" onClick={() => void openFolder(row)}>
          <FolderOpen size={12} aria-hidden="true" />
          {t("打开所在文件夹")}
        </button>
      )}
    </div>;
  }
  function toggle(name: string) {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });
  }
  const onDisk = (row: FileRow) => row.version || t(row.present ? "无版本信息" : "文件缺失");
  return <div className="table-wrap"><table className="installed-files-table">
    <thead><tr><th>{t("组件 / 文件")}</th><th>{t("磁盘版本")}</th><th>{t("目标版本")}</th><th>{t("状态")}</th></tr></thead>
    <tbody>{Array.from(groups, ([name, group]) => {
      const row = group[0], multiple = group.length > 1;
      const tone = groupTargetTone(group);
      const hasMissing = group.some(item => !item.present);
      const hasDrift = group.some(item => item.lockState === "drift" || item.featureMismatch);
      return <Fragment key={name}><tr
        data-pending-update={tone === "update" || undefined}
        data-missing={hasMissing || undefined}
        data-drift={(!hasMissing && hasDrift) || undefined}
      >
        <td><strong data-copyable>{t(row.name)}</strong>
          {multiple
            ? <div><button type="button" className="file-locations-toggle" aria-expanded={expanded.has(name)} onClick={() => toggle(name)}><ChevronRight size={13} aria-hidden="true" />{t("{0} 个文件位置", [group.length])}</button></div>
            : <details className="file-location-details"><summary><ChevronRight size={12} aria-hidden="true" /><span>{t("路径与来源")}</span></summary>{location(row)}</details>}
        </td>
        <td>{summarizeVersions(group, onDisk, item => !!item.version)}</td>
        <td><span className={`file-target-value${tone === "update" ? " num-flash" : ""}`} data-state={tone}>{summarizeVersions(group, target, item => hasTargetVersion(targetTone(item)))}</span></td>
        <td>{renderStatusBadges(group)}</td>
      </tr>{multiple && expanded.has(name) && group.map(copy => {
        const copyTone = targetTone(copy);
        return <tr key={copy.rel} className="file-copy-subrow"
          data-pending-update={copyTone === "update" || undefined}
          data-missing={!copy.present || undefined}
          data-drift={(copy.present && (copy.lockState === "drift" || copy.featureMismatch)) || undefined}
        >
          <td>{location(copy)}</td>
          <td data-copyable={!!copy.version}>{onDisk(copy)}</td>
          <td><span className="file-target-value" data-state={copyTone} data-copyable={hasTargetVersion(copyTone)}>{target(copy)}</span></td>
          <td><span className="file-status-badge" data-tone={statusTone(copy)}>{status(copy)}</span></td>
        </tr>;
      })}</Fragment>;
    })}</tbody>
  </table></div>;
}
