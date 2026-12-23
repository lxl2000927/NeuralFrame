import { useEffect, useRef, useState } from "react";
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
import { motionEnabled } from "../motion";
import { type diagnosticSummary, type graphicsBlockers, vramMeter } from "../diagnostics";
import { formatForeignInstall } from "./GameSetup";
import type { Details, Status, StatusDiagnostics } from "../types";
import { Facts, targetArchitecture, workingResolution } from "./TechnicalFacts";
import { frameModeLabel } from "./PendingSetting";
import { PreflightCheckList } from "./PreflightChecks";
import { savedFrameMode } from "./runtimeReadings";
import "./GameReports.css";

const checkIcons = {
  conflicts: ShieldAlert, streamline: Link2, motion: Activity, hud: SunMedium,
  memory: HardDrive, reflex: Gauge, backup: RotateCcw,
};

function DiagnosticValue({ text }: { text: string }) {
  const last = text.slice(-1);
  return <b title={text}>{last === "。" || last === "）"
    ? <>{text.slice(0, -1)}<span className="diag-end-mark">{last}</span></>
    : text}</b>;
}

export function DiagnosticsPanel({
  report,
  diagnostics,
  status,
  details,
  pending,
  pendingMode,
  environmentStatus = "idle",
  selectedBlocks,
  selectedTarget,
  busy = false,
  onRefresh,
  onFixEarlyLoad,
  onOpenGraphics,
  onOpenComponents,
}: {
  diagnostics: StatusDiagnostics;
  report: ReturnType<typeof diagnosticSummary>;
  status: Status;
  details?: Details;
  pending: boolean;
  pendingMode?: string | number;
  environmentStatus?: "idle" | "pending" | "ready" | "error";
  selectedBlocks?: ReturnType<typeof graphicsBlockers>;
  selectedTarget?: string;
  busy?: boolean;
  onRefresh?: () => void;
  onFixEarlyLoad?: () => void;
  onOpenGraphics?: () => void;
  onOpenComponents?: () => void;
}) {
  const evidenceRef = useRef<HTMLDetailsElement>(null);
  const firstBlockerRef = useRef<HTMLLIElement>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [highlightedBlocker, setHighlightedBlocker] = useState(false);
  useEffect(() => () => {
    if (highlightTimer.current !== null) clearTimeout(highlightTimer.current);
  }, []);
  const d = diagnostics.coExecution || {};
  const {conflictRows, preflightChecks, preflightBlockers, errorLogs, blockers, firstBlocker, budgetLevel, checks, attention} = report;
  const conflicts = conflictRows?.length || 0;
  const errors = errorLogs?.length || 0;
  const blockingConflict = blockers > 0;
  // Keep the focused row mounted when the full diagnostic probe resolves.
  // Two EXEs can each have a different missing file with the same check ID.
  const selectionChecks = selectedBlocks?.checks || [];
  const hasPreflightBlock = preflightBlockers > 0 || selectionChecks.length > 0;
  const installedChecks = preflightChecks.filter(item => selectedTarget || !selectionChecks.some(check => check.id === item.id));
  const focusId = selectionChecks[0]?.id;
  const foreignInstalls = diagnostics.foreignInstalls || [];
  const earlyLoad = diagnostics.reshadeEarlyLoad;
  const budget = d.vramBudget;
  const verified = diagnostics.combinedStatus === "verified";
  const incompatible = diagnostics.combinedStatus === "incompatible";
  const hasHardBlock = Boolean((selectedBlocks && selectionChecks.length) || blockingConflict || hasPreflightBlock || incompatible);
  const awaitingEnvironment = environmentStatus === "pending" && !hasHardBlock;
  const failedEnvironment = environmentStatus === "error" && !hasHardBlock;
  const combinedTone = blockingConflict || hasPreflightBlock || incompatible
    ? "danger"
    : awaitingEnvironment ? ""
    : failedEnvironment ? "warn"
    : verified ? (attention ? "warn" : "ok")
    : diagnostics.combinedStatus === "experimental" ? "warn" : "";
  const combinedLabel = selectedBlocks && selectionChecks.length
    ? t("所选方案有 {0} 项阻断",[String(selectedBlocks.count)])
    : blockingConflict
    ? t("存在阻断冲突")
    : hasPreflightBlock
      ? t("存在前置条件阻断")
      : incompatible
        ? t(diagnostics.combinedBadge || "不兼容")
        : awaitingEnvironment
          ? t("正在核对环境…")
          : failedEnvironment
            ? t("未能核对环境")
            : t(verified ? (attention ? "需注意" : "配置检查通过") : diagnostics.combinedBadge || "");
  const meter = vramMeter(budget);
  const { usage: usagePct, base: baseMb, basePct, nrPct, mfgPct } = meter || {
    usage: 0, base: budget?.baseGame1080pMB ?? 0, basePct: 0, nrPct: 0, mfgPct: 0,
  };
  const vramTone = budgetLevel === "critical" ? "danger" : budgetLevel === "caution" ? "warn" : budgetLevel === "safe" ? "ok" : "";
  const headroom = meter?.headroom;
  const memoryDelta = headroom == null ? t("余量未知")
    : t(headroom < 0 ? "预计超出 {0} MiB" : "预计余量 {0} MiB", [Math.abs(headroom)]);
  const gpu = status.hardware?.gpu;
  const tier = diagnostics.resourceTier ?? status.resourceTier;
  const resourceLabel = tier ? [
    diagnostics.resourcePreset === "auto" && t("自动"),
    workingResolution(tier, !status.launcherProtected && ["native", "feeder"].includes(status.installedRoute || details?.installedRoute || "")),
  ].filter(Boolean).join(" · ") : t(diagnostics.resourceLabel || "未记录");
  const configMode = savedFrameMode(status);
  const gpuLabel = [gpu?.architecture?.family, gpu?.architecture?.sm && "sm_" + gpu.architecture.sm]
    .filter(Boolean).join(" · ") || gpu?.name || t("未识别");
  const limits = meter?.thresholds.map(({kind, mb, position}) => ({
    kind, position, label: t(kind === "warning" ? "余量 < {0} MiB 提醒" : "余量 < {0} MiB 高风险", [mb]),
  }));
  const rows: [string, string, ("ok" | "warn" | "danger")?][] = [
    [t("神经渲染状态"), diagnostics.neuralStatus || "—"],
    [t("MFG 状态"), diagnostics.mfgStatus || "—"],
    [t("无 DLSS / 低版本 / 破解兼容"), d.dlssCompat?.summary || "—"],
    [
      t("DLL 冲突"),
      !conflictRows
        ? t("尚无检查数据")
        : blockingConflict
          ? blockers === conflicts
            ? t("{0} 项阻断冲突", [String(blockers)])
            : t("{0} 项阻断 · 共 {1} 项冲突", [String(blockers), String(conflicts)])
          : conflicts
            ? t("{0} 项冲突", [String(conflicts)])
            : t("无冲突（0 项冲突）"),
      !conflictRows ? undefined : blockingConflict ? "danger" : conflicts ? "warn" : "ok",
    ],
    [t("错误日志"), !errorLogs ? t("尚无检查数据") : errors ? t("{0} 项异常", [String(errors)]) : t("无错误记录（0 项异常）"), !errorLogs ? undefined : errors ? "warn" : "ok"],
    [t("备份状态"), diagnostics.backupStatus || "—", d.backupCheck?.ok === false ? "warn" : d.backupCheck?.hasManifest ? "ok" : undefined],
  ];
  const scrollToEvidence = (focusFirstBlocker = false) => {
    const el = evidenceRef.current;
    if (!el) return;
    el.open = true;
    const behavior = motionEnabled() ? "smooth" : "instant";
    if (focusFirstBlocker && firstBlockerRef.current) {
      const target = firstBlockerRef.current;
      target.scrollIntoView({ behavior, block: "center" });
      target.focus({ preventScroll: true });
      setHighlightedBlocker(true);
      if (highlightTimer.current !== null) clearTimeout(highlightTimer.current);
      highlightTimer.current = setTimeout(() => {
        highlightTimer.current = null;
        setHighlightedBlocker(false);
      }, 1800);
      return;
    }
    el.querySelector("summary")?.focus({preventScroll:true});
    el.scrollIntoView({ behavior, block: "nearest" });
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
          {!!(conflicts || errors) && (
            <button type="button" className="diagnostic-jump" data-blocking={blockingConflict || undefined}
              onClick={() => scrollToEvidence(blockingConflict)}>
              <ShieldAlert size={14} aria-hidden="true"/>
              {blockers ? t("定位首个阻断冲突（{0} 项）", [blockers]) : t("查看 {0} 项冲突与异常", [conflicts + errors])}
              <ArrowRight size={13} aria-hidden="true"/>
            </button>
          )}
          {(diagnostics.combinedBadge || blockingConflict || hasPreflightBlock || incompatible || awaitingEnvironment || failedEnvironment) && (
            <span className={`module-badge ${combinedTone}`}>
              {combinedLabel}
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
      <Facts className="diag-specs" rows={[
        ["目标架构", targetArchitecture(status, details)],
        ["显卡架构", gpuLabel, true],
        ["资源档位", resourceLabel],
        ["估算依据", pending ? t("磁盘配置 · 未计入草稿") : t("磁盘配置 · 静态估算"), false, pending ? "warn" : undefined],
        ["已保存倍率", configMode && frameModeLabel(configMode)],
        ["待应用倍率", pendingMode != null ? frameModeLabel(pendingMode) : undefined, false, "warn"],
      ]} />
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
                {budget.totalAddedOverheadMB != null && Number.isFinite(budget.totalAddedOverheadMB) && budget.totalAddedOverheadMB >= 0
                  ? ` · ${t("附加开销 +{0} MiB", [budget.totalAddedOverheadMB])}`
                  : ""}
              </span>
              {meter ? (
                <div className="vram-hero">
                  <strong className="vram-pct num-flash" key={usagePct} data-tone={vramTone || undefined}>{usagePct}%</strong>
                  <strong className="vram-headroom" data-tone={vramTone || undefined}>{memoryDelta}</strong>
                  <span className="vram-hero-detail">
                    <DiagnosticValue text={t("参考占用 {0} / {1} MiB", [budget.estimatedTotalMB ?? "—", budget.vramTotalMB])} />
                  </span>
                </div>
              ) : (
                <DiagnosticValue text={budget.estimatedTotalMB != null && Number.isFinite(budget.estimatedTotalMB) &&
                  budget.estimatedTotalMB >= 0 && !budget.vramTotalMB
                  ? t("参考占用 {0} MiB，未检测到显存容量", [budget.estimatedTotalMB])
                  : t(budget.summary || "暂无显存估算")} />
              )}
            </div>
            {meter && (
              <div className="vram-track" role="meter" aria-label={t("1080p 显存参考估算")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, usagePct)} aria-valuetext={`${usagePct}%`}>
                {basePct > 0 && (
                  <i
                    className={`vram-seg-base ${budgetLevel === "critical" ? "danger" : budgetLevel === "caution" ? "warn" : ""}`}
                    style={{ transform: `scaleX(${basePct / 100})` }}
                  />
                )}
                {nrPct > 0 && <i className="vram-seg-nr" style={{ transform: `translateX(${basePct}%) scaleX(${nrPct / 100})` }} />}
                {mfgPct > 0 && <i className="vram-seg-mfg" style={{ transform: `translateX(${basePct + nrPct}%) scaleX(${mfgPct / 100})` }} />}
                {limits?.map(({kind, position, label}) => (
                  <span className="vram-threshold" key={kind} data-limit={kind} style={{left:position + "%"}} aria-hidden="true" title={label} />
                ))}
              </div>
            )}
            {budget.neuralOverheadMB != null && budget.mfgOverheadMB != null &&
              [baseMb, budget.neuralOverheadMB, budget.mfgOverheadMB].every(value => Number.isFinite(value) && value >= 0) && (
              <div className="vram-legend">
                {baseMb > 0 && <span className="vram-legend-item"><i className={`vram-dot-base ${vramTone}`} />{t("游戏基线 {0} MiB", [baseMb])}</span>}
                <span className="vram-legend-item"><i className="vram-dot-nr" />{t("神经渲染 +{0} MiB", [budget.neuralOverheadMB])}</span>
                <span className="vram-legend-item"><i className="vram-dot-mfg" />{t("多帧生成 +{0} MiB", [budget.mfgOverheadMB])}</span>
              </div>
            )}
            {!!limits?.length && (
              <div className="vram-limits">{limits.map(({kind, label}) =>
                <span key={kind} data-limit={kind}>{label}</span>)}</div>
            )}
            {budget.estimatedTotalMB != null && (
              <small className="vram-res-note">
                {t("以上仅为 1080p 静态参考估算；1440p / 4K 下显存占用会升高，显示器分辨率不代表游戏实际渲染分辨率。")}
              </small>
            )}
          </div>
        )}
      </div>
      {selectionChecks.length > 0 && (
        <div className="diag-preflight-section" data-scope="selection">
          <PreflightCheckList checks={selectionChecks} focusId={focusId}
            title={selectedTarget ? t("所选方案前置条件 · {0}",[selectedTarget]) : t("所选方案前置条件")}/>
        </div>
      )}
      {installedChecks.length > 0 && (
        <div className="diag-preflight-section">
          <PreflightCheckList
            checks={installedChecks}
            title={t(installedChecks.some(check => check.level === "block") ? "当前路线前置条件检查（存在阻断项）" : "当前路线环境与显存提示")}
          />
        </div>
      )}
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
                {formatForeignInstall(item)}
              </p>
            ))}
          </div>
        </div>
      )}
      {!!(conflicts || errors) && <details className="diagnostic-evidence" ref={evidenceRef} open>
        <summary>{t("冲突与错误详情")}</summary>
        <ul data-copyable>
          {conflictRows?.map((c, i) => {
            const isBlocker = c.severity === "error";
            const isFirstBlocker = c === firstBlocker;
            return (
              <li
                key={`conflict-${i}`}
                ref={isFirstBlocker ? firstBlockerRef : undefined}
                data-verification-target={!focusId && c === selectedBlocks?.conflicts[0] ? "blocker" : undefined}
                tabIndex={isFirstBlocker ? -1 : undefined}
                data-tone={isBlocker ? "danger" : "warn"}
                data-first-blocker={isFirstBlocker ? "true" : undefined}
                data-highlighted={isFirstBlocker && highlightedBlocker ? "true" : undefined}
              >
                <span className="diagnostic-conflict-level" data-tone={isBlocker ? "danger" : "warn"}>
                  {t(isBlocker ? "阻断" : "提醒")}
                </span>
                <strong>{c.code || t("DLL 冲突")}</strong> {t(c.message || "未知冲突")}
              </li>
            );
          })}
          {errorLogs?.map((text, i) => <li key={`error-${i}`}>{t(text)}</li>)}
        </ul>
      </details>}
      <div className="check-grid">
        {checks.map(check => {
          const { id, title, state:cardState } = check;
          const Icon = checkIcons[id];
          const isBlockingCard = cardState === "danger";
          const badgeTone = cardState === "pass" ? "ok" : cardState === "danger" ? "danger" : cardState === "warn" ? "warn" : "";
          const badgeLabel = cardState === "danger"
            ? t("阻断冲突")
            : t(check.state === "pass" ? "配置检查通过" : check.state === "warn" ? "需注意" : check.state === "estimate" ? "参考估算" : check.state === "idle" ? "无需检查" : "尚未确认");
          const action =
            cardState !== "warn" && cardState !== "danger"
              ? null
              : id === "conflicts" && (conflicts || errors)
                ? {
                    label: t(isBlockingCard ? "定位首个阻断" : "查看冲突详情"),
                    onClick: () => scrollToEvidence(isBlockingCard),
                  }
                : (id === "motion" || id === "hud" || id === "memory") && onOpenGraphics
                  ? { label: t("前往画质与补帧"), onClick: onOpenGraphics }
                  : id === "backup" && onOpenComponents
                    ? { label: t("前往组件与版本"), onClick: onOpenComponents }
                    : null;
          return (
            <div className="check-card" key={id} data-check={id} data-state={cardState} data-blocking={isBlockingCard || undefined}>
              <div className="check-head">
                <strong>
                  <Icon size={14} className="check-icon" aria-hidden="true" />
                  <span>{t(title)}</span>
                </strong>
                <span className={`module-badge ${badgeTone}`}>
                  {badgeLabel}
                </span>
              </div>
              {id === "conflicts" && !!conflictRows?.length && (
                <strong className="check-conflicts">{[...new Set(conflictRows.map(item => item.code || t("DLL 冲突")))].join(" · ")}</strong>
              )}
              {check.message !== "尚无检查数据" && <small>{t(check.message)}</small>}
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
