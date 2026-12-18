import type { PreflightCheck, StatusDiagnostics, VramBudget } from "./types";

type CheckId = "conflicts" | "streamline" | "motion" | "hud" | "memory" | "reflex" | "backup";
export type DiagnosticCheck = { id: CheckId; title: string; state: "pass" | "warn" | "danger" | "idle" | "estimate" | "unknown"; message: string };
function hasVramData(budget?: VramBudget): budget is VramBudget & { vramTotalMB: number; usagePercent: number } {
  if (!budget?.vramTotalMB || !Number.isFinite(budget.vramTotalMB) || budget.vramTotalMB <= 0 ||
      budget.usagePercent == null || !Number.isFinite(budget.usagePercent) || budget.usagePercent < 0) return false;
  return [budget.estimatedTotalMB, budget.baseGame1080pMB, budget.neuralOverheadMB, budget.mfgOverheadMB]
    .every(value => value == null || (Number.isFinite(value) && value >= 0));
}

export function vramEstimateLevel(budget?: VramBudget) {
  if (!hasVramData(budget)) return "unknown";
  // Legacy reports only exposed a percentage. Never override the estimator's level.
  if (budget.level == null) return budget.usagePercent >= 92 ? "caution" : "safe";
  return ["safe", "caution", "critical"].includes(budget.level) ? budget.level : "unknown";
}

export function vramMeter(budget?: VramBudget) {
  if (!hasVramData(budget)) return null;
  const { vramTotalMB: total, estimatedTotalMB: used, usagePercent: usage } = budget;
  // The printed percentage is rounded. Draw at MiB precision so that the edge
  // stays on the correct side of the threshold. Clip overcommit at capacity.
  const nr = budget.neuralOverheadMB ?? 0;
  const mfg = budget.mfgOverheadMB ?? 0;
  const estimate = used ?? usage * total / 100;
  const base = budget.baseGame1080pMB ?? Math.max(0, estimate - nr - mfg);
  if (!Number.isFinite(estimate)) return null;
  // Keep one scale for the segments and limit markers, even above capacity.
  const pct = (mb: number) => 100 * Math.min(1, mb / total);
  const basePct = pct(base);
  const nrEnd = pct(base + nr);
  const thresholds = (["warning", "critical"] as const).flatMap(kind => {
    const mb = kind === "warning" ? budget.warningHeadroomMB : budget.criticalHeadroomMB;
    return mb && Number.isFinite(mb) && mb > 0
      ? [{kind, mb, position: Math.max(0, 100 * (1 - mb / total))}] : [];
  });
  const headroom = Number.isFinite(budget.headroomMB) ? budget.headroomMB
    : used != null ? total - used : undefined;
  return {usage, headroom, base, basePct, nrPct:nrEnd - basePct, mfgPct:pct(base + nr + mfg) - nrEnd, thresholds};
}

// The main-process error log includes a second rendering of each DLL conflict.
// Keep independent errors (including similar messages from other subsystems).
export function diagnosticErrorLogs(diagnostics: StatusDiagnostics) {
  const duplicates = new Set(diagnosticConflicts(diagnostics)?.map(entry =>
    `[Conflict:${entry.severity?.toUpperCase()}] ${entry.message}`));
  return diagnostics.errorLogs?.filter(entry => !duplicates.has(entry));
}
// These are disk/configuration checks. None establishes successful GPU execution.
export function diagnosticConflicts(diagnostics: StatusDiagnostics) {
  return diagnostics.coExecution?.dllConflicts ?? diagnostics.dllConflicts;
}
function conflictSummary(diagnostics: StatusDiagnostics) {
  const conflictRows = diagnosticConflicts(diagnostics);
  const blockers = conflictRows?.filter(item => item.severity === "error") || [];
  return {conflictRows, blockers:blockers.length, firstBlocker:blockers[0]};
}

// The report describes the inspected executable and its installed modules.
// A selection may point elsewhere, or intentionally turn frame generation off.
const dlssGConflicts = new Set(["CONFLICT_DLSSG_TO_FSR3", "CONFLICT_FAKE_DLSSG", "UNSUPPORTED_API_FOR_MFG", "UNSUPPORTED_BITNESS_FOR_MFG"]);
export function graphicsBlockers(report: ReturnType<typeof diagnosticSummary> | undefined, selection: {
  sameTarget: boolean; sameRoute: boolean; apiChanged: boolean; dlssG: boolean; route: string;
}, targetChecks: PreflightCheck[]) {
  const {sameTarget, sameRoute, apiChanged, dlssG, route} = selection;
  const blocks = new Map<string,PreflightCheck>();
  if (sameTarget) {
    for (const check of report?.preflightChecks || []) {
      if (check.level !== "block") continue;
      const applies = check.id.startsWith("dlssg-") ? dlssG
        : check.id.startsWith("vc-feeder-") ? route === "feeder"
        : check.id.startsWith("vc-optiscaler-") ? ["optiscaler","anr-addon","xemfg-optiscaler","optifg"].includes(route)
        : sameRoute;
      if (applies) blocks.set(check.id,check);
    }
  }
  for (const check of targetChecks) {
    if (check.level === "block") blocks.set(check.id,check);
  }
  const conflicts = sameTarget ? report?.conflictRows?.filter(row => row.severity === "error" &&
    (!dlssGConflicts.has(row.code || "") || dlssG) &&
    !(apiChanged && row.code === "UNSUPPORTED_API_FOR_MFG")) || [] : [];
  return {checks:[...blocks.values()], conflicts, count:blocks.size + conflicts.length};
}

export function diagnosticSummary(diagnostics: StatusDiagnostics) {
  const conflicts = conflictSummary(diagnostics);
  const errorLogs = diagnosticErrorLogs(diagnostics);
  const preflightChecks = diagnostics.checks || [];
  const preflightBlockerList = preflightChecks.filter(check => check.level === "block");
  const preflightBlockers = preflightBlockerList.length;
  const firstPreflightBlocker = preflightBlockerList[0];
  const preflightWarns = preflightChecks.filter(check => check.level === "warn").length;
  const budgetLevel = vramEstimateLevel(diagnostics.coExecution?.vramBudget);
  const priority = (check: DiagnosticCheck) => {
    if (check.state === "danger") return 0;
    if (check.id === "memory" && budgetLevel === "critical") return 1;
    return check.state === "warn" ? 2 : 3;
  };
  const checks = diagnosticChecks(diagnostics, conflicts).sort((a,b) => priority(a) - priority(b));
  const attention = !!(errorLogs?.length || diagnostics.reshadeEarlyLoad?.needed ||
    preflightBlockers || preflightWarns ||
    diagnostics.combinedStatus === "incompatible" || checks.some(check => check.state === "warn" || check.state === "danger"));
  const tone = (conflicts.blockers || preflightBlockers) ? "danger" : attention ? "warn" : undefined;
  return {
    ...conflicts,
    preflightChecks,
    preflightBlockers,
    firstPreflightBlocker,
    errorLogs,
    budgetLevel,
    checks,
    attention,
    tone,
  };
}

export function diagnosticChecks(diagnostics: StatusDiagnostics, {conflictRows:conflicts, blockers} = conflictSummary(diagnostics)): DiagnosticCheck[] {
  const d = diagnostics.coExecution || {};
  const level = vramEstimateLevel(d.vramBudget);
  return [
    { id: "conflicts", title: "模块 DLL 冲突检查", state: !conflicts ? "unknown" : blockers ? "danger" : conflicts.length ? "warn" : "pass",
      message: !conflicts ? "尚无检查数据" : conflicts.length ? "请查看「冲突与错误详情」。" : "无 DLL 命名或 Hook 冲突" },
    { id: "streamline", title: "Streamline / NGX 注入链协同", state: !d.slChainCheck ? "unknown" : d.slChainCheck.ok ? "pass" : "warn",
      message: d.slChainCheck?.message || "尚无检查数据" },
    { id: "motion", title: "运动矢量与补帧质量保护", state: !d.motionVectorCheck ? "unknown" : !d.bothActive ? "idle" : d.motionVectorCheck.configurationSupported === false ? "unknown" : d.motionVectorCheck.mitigationActive ? "pass" : "warn",
      message: !d.motionVectorCheck ? "尚无检查数据" : !d.bothActive ? "未同时配置神经渲染与补帧，无需检查双模块协同。" : d.motionVectorCheck.configurationSupported === false ? d.motionVectorCheck.message : d.motionVectorCheck.mitigationActive ? "已检测到边界伪影缓解配置，实际插帧质量需在游戏中确认。" : "未检测到边界伪影缓解配置。" },
    { id: "hud", title: "HUD / HDR 闪烁与拖影抑制", state: !d.hudFlickerCheck || d.hudFlickerCheck.configurationSupported === false ? "unknown" : d.hudFlickerCheck.hdrGameNeedsGuard ? "warn" : "pass",
      message: !d.hudFlickerCheck ? "尚无检查数据" : d.hudFlickerCheck.configurationSupported === false ? d.hudFlickerCheck.message : d.hudFlickerCheck.hdrGameNeedsGuard ? "此游戏有 HDR UI 保护建议，请按实际 HDR 状态选择输入策略。" : String(d.hudFlickerCheck.qualityGuardMode) === "2" ? "已配置 HDR UI 保护；画面稳定性需在游戏中确认。" : "当前采用原生输入策略；画面稳定性需在游戏中确认。" },
    { id: "memory", title: "显存预算", state: level === "unknown" ? "unknown" : level === "safe" ? "estimate" : "warn",
      message: level === "unknown" ? "尚无有效显存预算数据" : "按硬件档位和配置的神经渲染、补帧模式估算。游戏实际占用需在运行时测量。" },
    { id: "reflex", title: "Reflex 帧同步与延迟控制", state: !d.reflexCheck ? "unknown" : d.reflexCheck.hasReflexDll ? "pass" : "unknown",
      message: !d.reflexCheck ? "尚无检查数据" : d.reflexCheck.hasReflexDll ? "已检测到 Reflex DLL，是否执行需在游戏中验证。" : "未检测到独立 Reflex DLL，无法据此判断延迟控制是否生效。" },
    { id: "backup", title: "游戏退出后完整恢复能力", state: !d.backupCheck ? "unknown" : !d.backupCheck.ok ? "warn" : d.backupCheck.hasManifest === false ? "idle" : "pass",
      message: d.backupCheck?.message || "尚无检查数据" },
  ];
}
