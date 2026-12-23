import { Fragment, useMemo, useState } from "react";
import { ChevronRight, FolderOpen } from "lucide-react";
import { getBridge } from "../bridge";
import { PathText } from "../components";
import { t } from "../i18n";
import { errorText } from "../domain";
import { diskFileStatus, fileDrift, fileTargets, sameDigest } from "./fileTargets";
import { groupDiskFiles } from "./pipelineFiles";
import { componentForFile } from "./componentReferences";
import { optionTargetsRow, type PolicyOption } from "../../../src/shared/game-version-policy.js";
import { CopyChip } from "./CopyChip";
import { ComponentLink } from "./ComponentLink";
import type { FileRow, Library, MessageFn } from "../types";

type StatusTone = ReturnType<typeof diskFileStatus>["tone"];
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

export type PlannedFilePolicy = {
  option?: PolicyOption;
  version: string;
  cached: boolean;
  pending: boolean;
  clearing: boolean;
  mode: string;
  alreadyInstalled?: boolean;
};

export function InstalledFiles({dir, rows, library, selection, pending, saved, plannedPolicies, message, busy, versionFor, modelInGraphics, onVersion}: {
  dir: string; rows: FileRow[]; library: Library; selection: Record<string, string>;
  pending: Record<string,string>; saved: Record<string,string>;
  plannedPolicies?: Record<string, PlannedFilePolicy>;
  message: MessageFn; busy: boolean; modelInGraphics: boolean;
  versionFor: (row: FileRow) => string | undefined;
  onVersion: (component: string) => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const { packages } = library;
  const {target:selectedTarget, matchingSources} = useMemo(
    () => fileTargets(packages, selection, pending, saved), [packages, selection, pending, saved],
  );
  const groups = useMemo(() => groupDiskFiles(rows), [rows]);
  function planFor(row: FileRow) {
    const component = componentForFile(row);
    const plan = component ? plannedPolicies?.[component] : undefined;
    return plan?.option && !optionTargetsRow(plan.option, row) ? undefined : plan;
  }
  function diskStatus(row: FileRow) {
    return diskFileStatus(row, matchingSources(row));
  }
  function sources(group: FileRow[]) {
    const owners = new Set<string>();
    const choices = new Set<string>();
    for (const row of group) {
      const owner = row.externalOwner || row.source;
      const matched = matchingSources(row);
      if (owner && owner !== "现有文件，来源未记录") owners.add(t(owner));
      if (matched?.size && (!owner || !matched.has(owner))) {
        owners.add(t("指纹匹配 · {0}", [[...matched].map(value => t(value)).join(" / ")]));
      } else if ((!owner || owner === "现有文件，来源未记录") && diskStatus(row).tone !== "unconfirmed") {
        owners.add(t("来源未记录"));
      }
      const {choice} = selectedTarget(row);
      if (choice) choices.add(choice.clearing ? t("待取消指定") :
        [t(choice.pending ? "待应用" : "已指定"), t(choice.pkg.source) || choice.pkg.version].join(" · "));
      else if (plannedPolicies) {
        const plan = planFor(row);
        if (plan) {
          choices.add(plan.clearing ? t("待取消指定")
            : [t(plan.pending ? "待应用" : plan.mode === "latest" ? "跟随最新兼容" : "已指定"), plan.cached ? plan.version : t("按需下载")].join(" · "));
        }
      }
    }
    return <td className="file-sources">
      {[...owners].map(value => <span key={value}>{value}</span>)}
      {!owners.size && !choices.size && "—"}
      {[...choices].map(value => <strong key={value}>{value}</strong>)}
    </td>;
  }
  function target(row: FileRow) {
    const {selected, mismatch, choice} = selectedTarget(row);
    if (choice?.clearing) return t("跟随推荐组合");
    if (selected) {
      const digestMatch = sameDigest(selected.sha256, row.sha256);
      if (selected.version && selected.version === row.version && digestMatch === false)
        return t("{0}（文件不同，SHA-256 {1}）", [selected.version, selected.sha256.slice(0, 12)]);
      const label = selected.version || (selected.sha256 ? "SHA-256 " + selected.sha256.slice(0, 12) : t("版本未知"));
      if (digestMatch === undefined && selected.version && selected.version === row.version)
        return t("{0}（文件指纹待核对）", [label]);
      return label;
    }
    if (mismatch) return t("所选文件位数不匹配");
    if (plannedPolicies) {
      const plan = planFor(row);
      if (plan?.clearing) return t("跟随推荐组合");
      if (plan) return plan.cached ? plan.version : `${plan.version}（${t("按需下载")}）`;
    }
    if (row.routeSha256) {
      const value = sameDigest(row.routeSha256, row.sha256) && row.version || "SHA-256 " + row.routeSha256.slice(0, 12);
      return t("{0}（安装记录）", [value]);
    }
    if (row.recordedVersion) return t("{0}（安装记录）", [row.recordedVersion]);
    return t("未选择替换");
  }
  function targetTone(row: FileRow): TargetTone {
    const {selected, mismatch, choice} = selectedTarget(row);
    if (selected) {
      const digestMatch = sameDigest(selected.sha256, row.sha256);
      if (digestMatch !== undefined) return digestMatch ? "recorded" : "update";
      return "update";
    }
    if (mismatch) return "mismatch";
    if (choice?.clearing) return "update";
    if (plannedPolicies) {
      const plan = planFor(row);
      if (plan?.clearing) return "update";
      if (plan) return plan.alreadyInstalled ? "recorded" : "update";
    }
    if (row.routeSha256 || row.recordedVersion) return "recorded";
    return "idle";
  }
  function groupTargetTone(group: FileRow[]): TargetTone {
    const tones = group.map(targetTone);
    if (tones.includes("mismatch")) return "mismatch";
    if (tones.includes("update")) return "update";
    if (tones.includes("recorded")) return "recorded";
    return "idle";
  }
  function renderStatusBadges(group: FileRow[]) {
    const seen = new Map<string, StatusTone>();
    for (const item of group) {
      const {label, tone} = diskStatus(item);
      seen.set(t(label), tone);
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
  function inspect(row: FileRow) {
    const component = componentForFile(row);
    return component && row.present && <ComponentLink component={component} name={row.name}
      version={row.version} sha256={row.sha256} source={row.externalOwner || row.source} library={library}/>;
  }
  function versionLink(row: FileRow, component?: string) {
    if (!component) return null;
    const model = modelInGraphics && component === "dlss-nr";
    return <button type="button" className="file-version-link" disabled={busy}
      aria-label={t(model ? "为 {0} 选择模型" : "为 {0} 选择版本", [row.name])}
      onClick={() => onVersion(component)}>
      {t(model ? "选择模型" : "选择版本")}<ChevronRight size={12} aria-hidden="true"/>
    </button>;
  }
  function location(row: FileRow, showDetails = false) {
    return <div className="file-location-body">
      <p className="path"><PathText value={row.rel} />{showDetails && inspect(row)}</p>
      <p className="file-location-source">{[row.category && t(row.category), row.bitness ? row.bitness + "-bit" : null, t(row.source)].filter(Boolean).join(" · ")}</p>
      {row.present && sameDigest(row.receiptSha256, row.sha256) === false &&
        <p className="path">{t("文件记录 SHA-256")} · {row.receiptSha256}</p>}
      {row.present && sameDigest(row.routeSha256, row.sha256) === false && !sameDigest(row.routeSha256, row.receiptSha256) &&
        <p className="path">{t("部署方案 SHA-256")} · {row.routeSha256}</p>}
      {row.sha256 && (
        <p className="sha-copy-row">
          <code className="path" title={row.sha256}>{row.sha256}</code>
          <CopyChip className="icon-button sha-copy-btn" label="复制文件指纹" value={row.sha256}
            onResult={ok => message(t(ok ? "已复制文件指纹" : "复制失败"), ok ? "ok" : "error")}/>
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
    <thead><tr><th>{t("组件 / 文件")}</th><th>{t("磁盘版本")}</th><th>{t("目标版本")}</th><th>{t("来源与归属")}</th><th>{t("磁盘状态")}</th></tr></thead>
    {groups.map(({label, files}) => <tbody key={label}>
      {groups.length > 1 && <tr className="file-group-title"><th colSpan={5} scope="rowgroup">{t(label)} <span>{files.length}</span></th></tr>}
      {files.map(([name, group]) => {
      const row = group[0], multiple = group.length > 1;
      const tone = groupTargetTone(group);
      const component = versionFor(row);
      const sharedShortcut = component && group.every(copy => versionFor(copy) === component) ? component : undefined;
      const hasMissing = group.some(item => !item.present);
      const hasDrift = group.some(item => item.lockState === "drift" || item.featureMismatch || fileDrift(item));
      return <Fragment key={name}><tr
        data-pending-update={tone === "update" || undefined}
        data-missing={hasMissing || undefined}
        data-drift={(!hasMissing && hasDrift) || undefined}
      >
        <td><strong data-copyable>{t(row.name)}</strong>{!multiple && inspect(row)}
          {multiple
            ? <div><button type="button" className="file-locations-toggle" aria-expanded={expanded.has(name)} onClick={() => toggle(name)}><ChevronRight size={13} aria-hidden="true" />{t("{0} 个文件位置", [group.length])}</button></div>
            : <details className="file-location-details"><summary><ChevronRight size={12} aria-hidden="true" /><span>{t("路径与来源")}</span></summary>{location(row)}</details>}
        </td>
        <td>{summarizeVersions(group, onDisk, item => !!item.version)}</td>
        <td>
          <span className={`file-target-value${tone === "update" ? " num-flash" : ""}`} data-state={tone}>
            {summarizeVersions(group, target, item => hasTargetVersion(targetTone(item)))}
          </span>
          {versionLink(row, sharedShortcut)}
        </td>
        {sources(group)}
        <td>{renderStatusBadges(group)}</td>
      </tr>{multiple && expanded.has(name) && group.map(copy => {
        const copyTone = targetTone(copy);
        const copyStatus = diskStatus(copy);
        return <tr key={copy.rel} className="file-copy-subrow"
          data-pending-update={copyTone === "update" || undefined}
          data-missing={!copy.present || undefined}
          data-drift={(copy.present && (copy.lockState === "drift" || copy.featureMismatch || fileDrift(copy))) || undefined}
        >
          <td>{location(copy,true)}</td>
          <td><span data-copyable={!!copy.version}>{onDisk(copy)}</span></td>
          <td>
            <span className="file-target-value" data-state={copyTone} data-copyable={hasTargetVersion(copyTone)}>
              {target(copy)}
            </span>
            {!sharedShortcut && versionLink(copy, versionFor(copy))}
          </td>
          {sources([copy])}
          <td><span className="file-status-badge" data-tone={copyStatus.tone}>{t(copyStatus.label)}</span></td>
        </tr>;
      })}</Fragment>;
    })}</tbody>)}
  </table></div>;
}
