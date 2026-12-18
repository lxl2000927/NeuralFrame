import { useEffect, useMemo, useState, type ReactNode } from "react";
import { dateTime, t } from "../i18n";
import { gamePathKey, gameRouteLabels, sameExecutable, usesFramePanel } from "../domain";
import { inventoryApplication, inventoryPath, runtimeReadings } from "./runtimeReadings";
import { fileDrift } from "./fileTargets";
import type { Inventory, Runtime } from "../types";
import {
  freshVerificationSample, parseVerificationTrace, recordVerificationSample,
  serializeVerificationTrace, verificationHistory, verificationTraceKey,
} from "./verificationTrace.ts";
import type { VerificationHistoryRow, VerificationOutput } from "./verificationTrace.ts";
import { useVerificationClock } from "./useVerificationClock";
import "./DeploymentVerification.css";

type Props = {
  dir: string;
  exe: string;
  route: string;
  inventory: Inventory | null;
  runtime: Runtime | null;
  active: boolean;
  refreshing: boolean;
  appliedAt?: number;
  hotkey?: string;
  launchAction: ReactNode;
  inDiagnostics: boolean;
  onFiles: () => void;
  onRuntime: (section: "modules" | "output") => void;
};


export function DeploymentVerification({dir, exe, route, inventory, runtime, active, refreshing, appliedAt, hotkey, launchAction, inDiagnostics, onFiles, onRuntime}: Props) {
  const key = verificationTraceKey(dir, exe);
  const [trace, setTrace] = useState(() => parseVerificationTrace(localStorage.getItem(key)));
  const checked = runtime?.checkedAt, sample = runtime?.mfg.at, fps = runtime?.mfg.fpsAt, neuralAt = runtime?.nr.at;
  const now = useVerificationClock(active, [checked, sample, fps, neuralAt]);

  const disk = useMemo(() => {
    if (!inventory?.ok || !sameExecutable(inventory.exePath, exe)) return null;
    const binaries = inventory.rows.filter(row => /\.(?:dll|asi|addon(?:32|64)?)$/i.test(row.name));
    const owned = binaries.filter(row => !row.externalOwner && (row.routeSha256 || row.receiptSha256 || row.scope === "shared"));
    const confirmed = owned.filter(row => row.present && row.sha256 && !row.featureMismatch && row.lockState !== "drift" && !fileDrift(row));
    const changed = owned.length !== confirmed.length;
    const paths = new Set(confirmed.filter(row => row.scope !== "shared").map(row => inventoryPath(dir, row)));
    const applied = inventoryApplication(inventory,exe);
    const fingerprint = applied?.at && paths.size && !changed && binaries.every(row => !row.present || row.sha256)
      ? JSON.stringify([route, applied.at, binaries.map(row => [inventoryPath(dir,row),row.sha256?.toLowerCase() || null]).sort()])
      : "";
    return {paths, changed, fingerprint, applied};
  }, [inventory, exe, dir, route]);
  const fresh = (time?: number) => freshVerificationSample(time, now);
  const readings = runtimeReadings(runtime, exe, now, {appliedAt, inventory});
  const running = readings.matched;
  const {started, restart} = readings;
  const currentSession = readings.currentSession;
  const loaded = currentSession && !!disk && runtime?.modules?.some(module =>
    !!module.path && disk.paths.has(gamePathKey(module.path)));
  const activeOutput = currentSession && !usesFramePanel(route) && readings.mfg.output;
  const activeNeural = currentSession && !usesFramePanel(route) && readings.nr.output;
  const frames = runtime?.mfg;
  const ratio = activeOutput ? readings.fps?.ratio : null;
  useEffect(() => {
    // The previous view may still be visible while refreshing. Never record it as new evidence.
    if (refreshing || !disk?.fingerprint || !loaded) return;
    const next = recordVerificationSample(trace, {
      fingerprint: disk.fingerprint, route, now: Date.now(),
      observed: {neural: activeNeural ? neuralAt : undefined, frame: activeOutput ? sample : undefined},
    });
    if (!next) return;
    setTrace(next);
    try { localStorage.setItem(key, serializeVerificationTrace(next)); } catch { /* Storage is optional. */ }
  }, [key, disk, refreshing, loaded, activeNeural, activeOutput, neuralAt, sample, route, trace]);
  const observedOutputs = new Set<VerificationOutput>([
    ...(activeNeural ? ["neural" as const] : []),
    ...(activeOutput ? ["frame" as const] : []),
  ]);
  const history = verificationHistory(trace, disk?.fingerprint)
    .filter(row => !row.output || !observedOutputs.has(row.output));
  const historyText = (row: VerificationHistoryRow) => {
    const routeLabel = t(gameRouteLabels[trace?.route || ""] || trace?.route || "");
    const date = dateTime(new Date(row.at).toISOString());
    if (!row.output)
      return t(row.current ? "本组合上次观察到输出：{0} · {1}" : "历史输出记录：{0} · {1}", [routeLabel, date]);
    if (row.output === "neural")
      return t(row.current ? "本组合上次观察到神经渲染输出：{0} · {1}" : "历史神经渲染记录：{0} · {1}", [routeLabel, date]);
    return t(row.current ? "本组合上次观察到补帧输出：{0} · {1}" : "历史补帧记录：{0} · {1}", [routeLabel, date]);
  };
  const fileLabel = disk?.changed ? t("受管文件待核对") : disk?.paths.size ? t("已核对受管文件") : t("已记录部署");
  const loadLabel = restart ? t("等待游戏重启") : loaded ? t("已匹配受管模块") :
    running && runtime?.process?.moduleError ? t("模块读取受限") : t("待验证加载");
  const output = restart ? t("重启后验证") : usesFramePanel(route) ? t("需在游戏内确认") :
    activeOutput ? (ratio ? t("插件实测 {0}×", [ratio.toFixed(2)]) : t("已观察到补帧输出")) :
    activeNeural ? t("已观察到神经渲染输出") :
    currentSession && readings.mfg.timed && frames?.state === "off" ? t("补帧已关闭") : t("待采样");
  const checkedAfterApply = !!appliedAt && checked !== undefined && checked >= appliedAt && fresh(checked);
  const waitingForLaunch = checkedAfterApply && runtime?.processState === "stopped" && !disk?.changed;
  function nextStep() {
    if (disk?.changed) return t("请先核对有变化的受管文件。");
    if (waitingForLaunch) return t("等待启动游戏。");
    if (!checkedAfterApply || !running) return t("请核对目标游戏的运行状态。");
    if (restart) return t("请重启游戏，再验证本次配置。");
    if (!Number.isFinite(started)) return t("尚未确认当前游戏的启动时间。");
    if (usesFramePanel(route) && hotkey) return t("进入游戏后按 {0} 查看输出。", [hotkey]);
    if (runtime?.process?.moduleError) return t("模块读取受限，请查看运行诊断。");
    if (readings.mfg.pending || readings.nr.pending) return t(readings.mfg.pending || readings.nr.pending!);
    if (currentSession && readings.mfg.timed && frames?.state === "off") return t("本次运行记录显示补帧已关闭。");
    return t("进入实际游戏场景后查看运行证据。");
  }
  const fileTone = disk?.changed ? "warn" : disk?.paths.size ? "ok" : "muted";
  const loadTone = restart || (running && runtime?.process?.moduleError) ? "warn" : loaded ? "ok" : "muted";
  const outputTone = restart ? "warn" : activeOutput ? "ok" : activeNeural ? "neural" : "muted";
  return <section className="deployment-verification" aria-label={t("部署验证")} aria-busy={refreshing} inert={refreshing}>
    {appliedAt && !activeOutput && !activeNeural && <div className="verification-next">
      <strong>{t("配置已写入")}</strong>
      <span>{nextStep()}</span>
      {waitingForLaunch ? launchAction : !inDiagnostics && !disk?.changed &&
        <button type="button" className="component-text-button" onClick={() => onRuntime("output")}>{t("运行诊断")}</button>}
    </div>}
    <span>{refreshing ? t("读取中…") : t("部署验证")}</span>
    <button type="button" data-tone={fileTone} onClick={onFiles}>{t("文件")} · {fileLabel}</button>
    <button type="button" data-tone={loadTone} onClick={() => onRuntime("modules")}>{t("加载")} · {loadLabel}</button>
    <button type="button" data-tone={outputTone} onClick={() => onRuntime("output")}>{t("输出")} · {output}</button>
    {history.map(row => <small key={row.output || "legacy"}>{historyText(row)}</small>)}
  </section>;
}
