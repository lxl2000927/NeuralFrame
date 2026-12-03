import { RefreshCw } from "lucide-react";
import { t } from "../i18n";
import { diagnosticChecks, diagnosticConflicts, vramEstimateLevel } from "../diagnostics";
import type { StatusDiagnostics } from "../types";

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
}: {
  diagnostics: StatusDiagnostics;
  busy?: boolean;
  onRefresh?: () => void;
  onFixEarlyLoad?: () => void;
}) {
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
  const pct = Math.max(0, Math.min(100, Number(budget?.usagePercent) || 0));
  const resourceLabel = diagnostics.resourceLabel || (diagnostics.resourceTier === "full" ? "100% 原生满血" : diagnostics.resourceTier === "saving" ? "75% 省显存" : undefined);
  const rows: [string, string, ("ok" | "warn" | "danger")?][] = [
    [t("神经渲染状态"), diagnostics.neuralStatus || "—"],
    [t("MFG 状态"), diagnostics.mfgStatus || "—"],
    [t("无 DLSS / 低版本 / 破解兼容"), d.dlssCompat?.summary || "—"],
    [t("DLL 冲突"), !conflictRows ? t("尚无检查数据") : conflicts ? t("{0} 项冲突", [String(conflicts)]) : t("无冲突（0 项冲突）"), !conflictRows ? undefined : conflicts ? "danger" : "ok"],
    [t("错误日志"), !diagnostics.errorLogs ? t("尚无检查数据") : errors ? t("{0} 项异常", [String(errors)]) : t("无错误记录（0 项异常）"), !diagnostics.errorLogs ? undefined : errors ? "warn" : "ok"],
    [t("备份状态"), diagnostics.backupStatus || "—", d.backupCheck?.ok === false ? "warn" : d.backupCheck?.hasManifest ? "ok" : undefined],
  ];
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
              <RefreshCw size={15} />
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
          <div className="vram-bar">
            <div className="vram-head">
              <span>
                {t("1080p 显存参考估算")}
                {budget.totalAddedOverheadMB != null
                  ? ` · ${t("附加开销 +{0} MiB", [budget.totalAddedOverheadMB])}`
                  : ""}
              </span>
              <DiagnosticValue text={budget.estimatedTotalMB == null ? t(budget.summary || "暂无显存估算") : budget.usagePercent == null || !budget.vramTotalMB
                  ? t("参考占用 {0} MiB，未检测到显存容量", [budget.estimatedTotalMB ?? "—"])
                  : t("参考占用 {0} / {1} MiB（{2}% · 预计余量 {3} MiB）", [
                  budget.estimatedTotalMB ?? "—", budget.vramTotalMB,
                  budget.usagePercent, budget.headroomMB ?? "—",
                ])} />
            </div>
            {!!budget.vramTotalMB && budget.usagePercent != null && <div className="vram-track" role="meter" aria-label={t("1080p 显存参考估算")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
              <i style={{ width: `${pct}%` }} className={budgetLevel === "critical" ? "danger" : budgetLevel === "caution" ? "warn" : ""} />
            </div>}
            {budget.neuralOverheadMB != null && budget.mfgOverheadMB != null && (
              <small className="vram-breakdown">{t("神经渲染 +{0} MiB · 多帧生成 +{1} MiB", [budget.neuralOverheadMB, budget.mfgOverheadMB])}</small>
            )}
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
      {!!(conflicts || errors) && <details className="diagnostic-evidence" open>
        <summary>{t("冲突与错误详情")}</summary>
        <ul>{conflictRows?.map((c, i) => <li key={`conflict-${i}`}><strong>{c.code || t("DLL 冲突")}</strong> · {t(c.message || t("未知冲突"))}</li>)}
          {(diagnostics.errorLogs || []).map((text, i) => <li key={`error-${i}`}>{t(text)}</li>)}
        </ul>
      </details>}
      <div className="check-grid">
        {diagnosticChecks(diagnostics).map((check, index) => {
          const title = check.title;
          return (
            <div className="check-card" key={title}>
              <div className="check-head">
                <strong>
                  {index + 1}. {t(title)}
                </strong>
                <span className={`module-badge ${check.state === "pass" ? "ok" : check.state === "warn" ? "warn" : ""}`}>
                  {t(check.state === "pass" ? "配置检查通过" : check.state === "warn" ? "需注意" : check.state === "estimate" ? "参考估算" : check.state === "idle" ? "无需检查" : "尚未确认")}
                </span>
              </div>
              <small>{t(check.message)}</small>
            </div>
          );
        })}
      </div>
    </section>
  );
}
