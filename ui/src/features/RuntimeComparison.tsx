import { useState } from "react";
import { t, locale, dateTime } from "../i18n";
import { frameModeLabel } from "./PendingSetting";
import { differentProcess, type RuntimeSnapshot } from "./runtimeReadings";

export function sampleTime(at?: number) {
  return at && Number.isFinite(at) ? new Date(at).toLocaleTimeString(locale(), {hour12:false}) : "—";
}

function normalizeValue(value: string | number | undefined | null) {
  return value === undefined || value === null || value === "" ? undefined : value;
}

// Probe and FPS timestamps advance on refresh even when no metric changes.
// Process start time is identity information and should still be compared.
type Metric = [label: string, value: (snapshot: RuntimeSnapshot) => string | number | undefined, compare?: boolean];
const metrics: Metric[] = [
  ["进程 ID", value => value.pid],
  ["进程启动", value => value.startedAt && dateTime(value.startedAt)],
  ["检测时间", value => sampleTime(value.checkedAt), false],
  ["帧率采样", value => sampleTime(value.fps?.at), false],
  ["磁盘模型", value => value.model],
  ["神经渲染状态", value => t(value.nr)],
  ["MFG 状态", value => t(value.mfg)],
  ["已保存倍率", value => value.savedMode && frameModeLabel(value.savedMode)],
  ["插件请求", value => value.requested && frameModeLabel(value.requested)],
  ["插件接受", value => value.applied && frameModeLabel(value.applied)],
  ["基础帧率", value => value.fps && value.fps.source.toFixed(1) + " FPS" || undefined],
  ["插件上报输出", value => value.fps && value.fps.output.toFixed(1) + " FPS" || undefined],
  ["采样输出比", value => value.fps?.ratio != null ? "≈ " + value.fps.ratio.toFixed(2) + "×" : undefined],
];

function ModulePaths({ value }: { value: RuntimeSnapshot | null }) {
  if (!value) return <span>—</span>;
  if (!value.modules.length) return <span>{t(value.moduleError ? "模块读取受限" : "未匹配到图形模块")}</span>;
  return <ul>{value.modules.map(({path, version}, index) => (
    <li key={path + index}>
      <code data-copyable>{path}</code>
      {version && <small>{t("磁盘版本")} · {version}</small>}
    </li>
  ))}</ul>;
}

export function RuntimeComparison({ frozen, current, pendingMode }: {
  frozen: RuntimeSnapshot;
  current: RuntimeSnapshot | null;
  pendingMode?: string | number;
}) {
  const [changedOnly, setChangedOnly] = useState(false);
  const hasCurrent = Boolean(current);
  const rows = metrics.flatMap(([label, get, compare = true]) => {
    const before = normalizeValue(get(frozen));
    const after = current ? normalizeValue(get(current)) : undefined;
    if (before === undefined && after === undefined) return [];
    const changed = hasCurrent && compare && before !== after;
    return [{ label, before, after, changed }];
  });
  const changes = rows.filter(row => row.changed);
  const filterChanged = hasCurrent && changedOnly;
  const visibleRows = filterChanged ? changes : rows;

  return (
    <section className="runtime-comparison" aria-label={t("快照对比")}>
      <header>
        <h3>{t("快照对比")}{current && differentProcess(frozen, current) && <> · {t("跨进程对比")}</>}</h3>
        <small>{t("冻结于 {0}", [dateTime(frozen.capturedAt)])}</small>
        {pendingMode != null && <span className="pending-setting">{t("待应用倍率")} · {frameModeLabel(pendingMode)}</span>}
        <button
          type="button"
          className="runtime-compare-filter"
          aria-pressed={filterChanged}
          disabled={!hasCurrent}
          onClick={() => setChangedOnly(value => !value)}
        >
          {t("仅看变化")} <span className="runtime-compare-count">{changes.length}</span>
        </button>
      </header>
      <div className="path">{frozen.exe}</div>
      <table>
        <thead>
          <tr>
            <th scope="col">{t("参数")}</th>
            <th scope="col">{t("冻结快照")}</th>
            <th scope="col">{t(current ? "当前检测" : "等待目标进程")}</th>
          </tr>
        </thead>
        <tbody>
          {visibleRows.length ? visibleRows.map(({ label, before, after, changed }) => (
            <tr key={label} data-changed={changed || undefined}>
              <th scope="row">{t(label)}</th>
              <td data-copyable>{before ?? "—"}</td>
              <td data-copyable>{after ?? "—"}</td>
            </tr>
          )) : (
            <tr className="runtime-compare-empty">
              <td colSpan={3}>{t("与冻结快照相比暂无参数变化")}</td>
            </tr>
          )}
        </tbody>
      </table>
      <details>
        <summary>{t("加载路径与磁盘版本")} · {frozen.modules.length} / {current?.modules.length ?? "—"}</summary>
        <div className="runtime-compare-paths">
          <div><strong>{t("冻结快照")}</strong><ModulePaths value={frozen}/></div>
          <div><strong>{t("当前检测")}</strong><ModulePaths value={current}/></div>
        </div>
      </details>
      <small>{t("快照仅保留在本次会话中。刷新只更新当前检测，帧率来自插件采样。")}</small>
    </section>
  );
}
