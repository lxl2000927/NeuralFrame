import { useRef } from "react";
import {
  Activity,
  ArrowRight,
  Gauge,
  HardDrive,
  Link2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SunMedium,
} from "lucide-react";
import { t } from "../i18n";
import { diagnosticChecks, diagnosticConflicts, vramEstimateLevel } from "../diagnostics";
import type { StatusDiagnostics } from "../types";

const checkIcons = [
  ShieldAlert,
  Link2,
  Activity,
  SunMedium,
  HardDrive,
  Gauge,
  RotateCcw,
];

function DiagnosticValue({ text }: { text: string }) {
  const last = text.slice(-1);
  return <b title={text}>{last === "。" || last === "）"
    ? <>{text.slice(0, -1)}<span className="diag-end-mark">{last}</span></>
    : text}</b>;
}

export function DiagnosticsPanel({
  diagnostics,
  busy = false,
  onRefresh,
  onFixEarlyLoad,
  onOpenGraphics,
  onOpenComponents,
}: {
  diagnostics: StatusDiagnostics;
  busy?: boolean;
  onRefresh?: () => void;
  onFixEarlyLoad?: () => void;
  onOpenGraphics?: () => void;
  onOpenComponents?: () => void;
}) {
  const evidenceRef = useRef<HTMLDetailsElement>(null);
  const d = diagnostics.coExecution || {};
  const conflictRows = diagnosticConflicts(diagnostics);
  const conflicts = conflictRows?.length || 0;
  const errors = diagnostics.errorLogs?.length || 0;
  const foreignInstalls = diagnostics.foreignInstalls || [];
  const earlyLoad = diagnostics.reshadeEarlyLoad;
  const budget = d.vramBudget;
  const budgetLevel = vramEstimateLevel(budget);
  const combinedTone = diagnostics.combinedStatus === "verified" ? "ok"
    : ["experimental", "incompatible"].includes(diagnostics.combinedStatus || "") ? "warn" : "";
  const usagePct = Math.max(0, Number(budget?.usagePercent) || 0);
  const pct = Math.min(100, usagePct);
  const totalMb = Number(budget?.vramTotalMB) || 0;
  const estTotalMb = Number(budget?.estimatedTotalMB) || 0;
  const nrMb = Math.max(0, Number(budget?.neuralOverheadMB) || 0);
  const mfgMb = Math.max(0, Number(budget?.mfgOverheadMB) || 0);
  const baseMb = Math.max(0, estTotalMb - nrMb - mfgMb);
  const hasSegments = totalMb > 0 && budget?.usagePercent != null;
  const rawBasePct = hasSegments ? (baseMb / totalMb) * 100 : 0;
  const rawNrPct = hasSegments ? (nrMb / totalMb) * 100 : 0;
  const rawMfgPct = hasSegments ? (mfgMb / totalMb) * 100 : 0;
  const rawSum = rawBasePct + rawNrPct + rawMfgPct;
  const segmentScale = rawSum > 0 ? pct / rawSum : 0;
  const basePct = rawBasePct * segmentScale;
  const nrPct = rawNrPct * segmentScale;
  const mfgPct = rawMfgPct * segmentScale;
  const vramTone = budgetLevel === "critical" ? "danger" : budgetLevel === "caution" ? "warn" : budgetLevel === "safe" ? "ok" : "";
  const resourceLabel = diagnostics.resourceLabel || (diagnostics.resourceTier === "full" ? "100% 原生满血" : diagnostics.resourceTier === "saving" ? "75% 省显存" : undefined);
  const rows: [string, string, ("ok" | "warn" | "danger")?][] = [
    [t("神经渲染状态"), diagnostics.neuralStatus || "—"],
    [t("MFG 状态"), diagnostics.mfgStatus || "—"],
    [t("无 DLSS / 低版本 / 破解兼容"), d.dlssCompat?.summary || "—"],
    [t("DLL 冲突"), !conflictRows ? t("尚无检查数据") : conflicts ? t("{0} 项冲突", [String(conflicts)]) : t("无冲突（0 项冲突）"), !conflictRows ? undefined : conflicts ? "danger" : "ok"],
    [t("错误日志"), !diagnostics.errorLogs ? t("尚无检查数据") : errors ? t("{0} 项异常", [String(errors)]) : t("无错误记录（0 项异常）"), !diagnostics.errorLogs ? undefined : errors ? "warn" : "ok"],
    [t("备份状态"), diagnostics.backupStatus || "—", d.backupCheck?.ok === false ? "warn" : d.backupCheck?.hasManifest ? "ok" : undefined],
  ];
  const scrollToEvidence = () => {
    const el = evidenceRef.current;
    if (!el) return;
    el.open = true;
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };
  return (
    <section className="runtime-block checks-panel">
      <div className="section-toolbar">
        <div>
          <h2>{t("兼容性与诊断")}</h2>
          <p className="muted">
            {t("以下为文件与配置检查及显存估算。实际加载状态请查看游戏的运行诊断。")}
          </p>
        </div>
        <div className="inline-actions">
          {diagnostics.combinedBadge && (
            <span className={`module-badge ${combinedTone}`}>
              {t(diagnostics.combinedStatus === "verified" ? "配置检查通过" : diagnostics.combinedBadge)}
            </span>
          )}
          {onRefresh && (
            <button type="button" disabled={busy} onClick={onRefresh}>
              <RefreshCw size={15} className={busy ? "refresh-spinning" : undefined} />
              {t("重新检查")}
            </button>
          )}
        </div>
      </div>
      {(resourceLabel || diagnostics.graphicsApi) && (
        <div className="diag-context-strip">
          {resourceLabel && <span className="diag-context-chip">{t("渲染资源开销")} · <strong>{t(resourceLabel)}</strong></span>}
          {diagnostics.graphicsApi && <span className="diag-context-chip">{t("图形 API")} · <strong>{t(diagnostics.graphicsApi)}</strong></span>}
        </div>
      )}
      <div className="diag-overview">
        <div className="diag-table">
          {rows.map(([label, value, tone]) => (
            <div className="diag-row" key={label} data-tone={tone}>
              <span>{label}</span>
              <DiagnosticValue text={t(value)} />
            </div>
          ))}
        </div>
        {budget && (
          <div className="vram-bar" data-tone={vramTone || undefined}>
            <div className="vram-head">
              <span>
                {t("1080p 显存参考估算")}
                {budget.totalAddedOverheadMB != null
                  ? ` · ${t("附加开销 +{0} MiB", [budget.totalAddedOverheadMB])}`
                  : ""}
              </span>
              {hasSegments ? (
                <div className="vram-hero">
                  <strong className="vram-pct num-flash" key={usagePct} data-tone={vramTone || undefined}>{usagePct}%</strong>
                  <span className="vram-hero-detail">
                    <DiagnosticValue text={t("参考占用 {0} / {1} MiB（预计余量 {2} MiB）", [
                      budget.estimatedTotalMB ?? "—", budget.vramTotalMB, budget.headroomMB ?? "—",
                    ])} />
                  </span>
                </div>
              ) : (
                <DiagnosticValue text={budget.estimatedTotalMB == null ? t(budget.summary || "暂无显存估算") : t("参考占用 {0} MiB，未检测到显存容量", [budget.estimatedTotalMB ?? "—"])} />
              )}
            </div>
            {hasSegments && (
              <div className="vram-track" role="meter" aria-label={t("1080p 显存参考估算")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-valuetext={`${usagePct}%`}>
                {basePct > 0 && (
                  <i
                    className={`vram-seg-base ${budgetLevel === "critical" ? "danger" : budgetLevel === "caution" ? "warn" : ""}`}
                    style={{ width: `${basePct}%` }}
                  />
                )}
                {nrPct > 0 && <i className="vram-seg-nr" style={{ width: `${nrPct}%` }} />}
                {mfgPct > 0 && <i className="vram-seg-mfg" style={{ width: `${mfgPct}%` }} />}
                <span className="vram-threshold" aria-hidden="true" title={t("92% 高占用警戒线")} />
              </div>
            )}
            {budget.neuralOverheadMB != null && budget.mfgOverheadMB != null && (
              <div className="vram-legend">
                {baseMb > 0 && <span className="vram-legend-item"><i className={`vram-dot-base ${vramTone}`} />{t("游戏基线 {0} MiB", [baseMb])}</span>}
                <span className="vram-legend-item"><i className="vram-dot-nr" />{t("神经渲染 +{0} MiB", [budget.neuralOverheadMB])}</span>
                <span className="vram-legend-item"><i className="vram-dot-mfg" />{t("多帧生成 +{0} MiB", [budget.mfgOverheadMB])}</span>
              </div>
            )}
            <small className="vram-res-note">{t("1440p / 4K 分辨率下显存占用会进一步升高，实际余量以游戏运行为准。")}</small>
          </div>
        )}
      </div>
      {earlyLoad?.needed && (
        <div className="warning-banner early-load-banner" role="alert">
          <div>
            <strong>{t("ReShade 插件加载过晚失败（error 1114）")}</strong>
            <p>
              {t("上次运行日志显示 {0} 因加载时机过晚未能初始化，可写入 LoadFromDllMain 提前加载修复。", [
                earlyLoad.addons.join(", "),
              ])}
            </p>
          </div>
          {onFixEarlyLoad && (
            <button type="button" className="primary" disabled={busy} onClick={onFixEarlyLoad}>
              {t("提前加载插件")}
            </button>
          )}
        </div>
      )}
      {foreignInstalls.length > 0 && (
        <div className="warning-banner foreign-install-banner" role="status">
          <div>
            <strong>{t("外部工具记录提示")}</strong>
            {foreignInstalls.map((item) => (
              <p key={`${item.id}-${item.route || ""}`}>
                {item.id === "dlss5-master"
                  ? item.route
                    ? t("检测到 DLSS 5 Master 安装记录（路线：{0}，涉及 {1} 个文件）。", [item.route, item.filesCount ?? 0])
                    : t("检测到 DLSS 5 Master 安装记录（涉及 {0} 个文件）。", [item.filesCount ?? 0])
                  : item.id === "dlss5-manager"
                    ? t("检测到 DLSS5Manager 安装记录（当前目录存在 {0} 个关联文件）。", [item.filesCount ?? 0])
                    : item.id === "rhi"
                      ? t("检测到 RHI 部署记录（{0}）。", [item.route || "Mod"])
                      : item.id === "unrecorded-reshade"
                        ? t("检测到非本软件记录的 ReShade（{0}），应用配置前建议核对备份预览。", [item.route || "ReShade"])
                        : item.id === "unrecorded-optiscaler"
                          ? t("检测到非本软件记录的 OptiScaler 配置文件（OptiScaler.ini）。")
                          : item.summary}
              </p>
            ))}
          </div>
        </div>
      )}
      {!!(conflicts || errors) && <details className="diagnostic-evidence" ref={evidenceRef} open>
        <summary>{t("冲突与错误详情")}</summary>
        <ul data-copyable>{conflictRows?.map((c, i) => <li key={`conflict-${i}`}><strong>{c.code || t("DLL 冲突")}</strong> · {t(c.message || t("未知冲突"))}</li>)}
          {(diagnostics.errorLogs || []).map((text, i) => <li key={`error-${i}`}>{t(text)}</li>)}
        </ul>
      </details>}
      <div className="check-grid">
        {diagnosticChecks(diagnostics).map((check, index) => {
          const title = check.title;
          const Icon = checkIcons[index] || ShieldAlert;
          const action =
            check.state !== "warn"
              ? null
              : index === 0 && (conflicts || errors)
                ? { label: t("查看冲突详情"), onClick: scrollToEvidence }
                : (index === 2 || index === 3 || index === 4) && onOpenGraphics
                  ? { label: t("前往画质与补帧"), onClick: onOpenGraphics }
                  : index === 6 && onOpenComponents
                    ? { label: t("前往组件与版本"), onClick: onOpenComponents }
                    : null;
          return (
            <div className="check-card" key={title} data-state={check.state}>
              <div className="check-head">
                <strong>
                  <Icon size={14} className="check-icon" aria-hidden="true" />
                  <span>{t(title)}</span>
                </strong>
                <span className={`module-badge ${check.state === "pass" ? "ok" : check.state === "warn" ? "warn" : ""}`}>
                  {t(check.state === "pass" ? "配置检查通过" : check.state === "warn" ? "需注意" : check.state === "estimate" ? "参考估算" : check.state === "idle" ? "无需检查" : "尚未确认")}
                </span>
              </div>
              <small>{t(check.message)}</small>
              {action && (
                <button type="button" className="check-action-btn" onClick={action.onClick}>
                  {action.label}
                  <ArrowRight size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
