import { useEffect, useRef, useState } from "react";
import { getBridge } from "../bridge";
import { errorText, otherRunningExecutable } from "../domain";
import { dateTime, t } from "../i18n";
import { Switch } from "../components";
import { onWindowVisibility, windowHidden } from "../windowVisibility";
import type { ProxySettings, Runtime, Status } from "../types";
import "./StandaloneStatus.css";

const choices: Record<string, string[]> = {
  dlss5HookStage: ["自动", "超分前", "超分后", "呈现前"],
  dlss5UpsampleFilter: ["双线性", "双三次", "最近邻", "边缘感知"],
  dlss5UiCorrection: ["自动", "关闭", "开启"],
};
function format(key: string, value: unknown): string {
  if (value == null) return "—";
  if (choices[key]) return t(choices[key][Number(value)] || "未知");
  if (typeof value === "boolean") return t(value ? "开启" : "关闭");
  if (key === "dlss5ResolutionScale") return `${value}%`;
  if (key === "dlss5OverallIntensity") return `${Math.round(Number(value) * 100)}%`;
  return String(value);
}
const rows = [
  ["神经渲染开关", "dlss5"],
  ["工作分辨率", "dlss5ResolutionScale"], ["自动分辨率", "dlss5ResolutionScaleAuto"],
  ["执行时机", "dlss5HookStage"], ["推理次数", "dlss5PassCount"],
  ["上采样", "dlss5UpsampleFilter"], ["自动遮罩", "dlss5CharacterMask"],
  ["UI 校正", "dlss5UiCorrection"], ["渲染强度", "dlss5OverallIntensity"],
];

function useTelemetryClock(runtime: Runtime | null | undefined, active = true) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active || !runtime) return;
    const update = () => setNow(Date.now());
    update();
    const stamps = [runtime.standalone?.at, runtime.nr.at, runtime.mfg.at, runtime.checkedAt];
    const timers = stamps.flatMap(at => {
      const remaining = (at || 0) + 30001 - Date.now();
      return Number.isFinite(remaining) && remaining > 0 ? [window.setTimeout(update, remaining)] : [];
    });
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [active, runtime]);
  return now;
}

export function StandaloneRuntimeFacts({ runtime, now }: { runtime: Runtime; now?: number }) {
  const internalNow = useTelemetryClock(runtime, now === undefined);
  const clock = now ?? internalNow;
  const s = runtime.standalone;
  const fresh = !!s && !!s.at && clock - s.at <= 30000;
  const nrAt = runtime.nr.at ?? runtime.checkedAt;
  const fgAt = runtime.mfg.at ?? runtime.checkedAt;
  const nrStale = !!nrAt && clock - nrAt > 30000;
  const fgStale = !!fgAt && clock - fgAt > 30000;
  const actual = fresh && !nrStale && runtime.nr.state === "active" ? s.actual : null;
  return <div className="standalone-live">
    <p><b>{t("神经渲染")}</b> · {t(nrStale ? "运行记录已过期" : runtime.nr.label)}</p>
    {actual && <p>{t("实际工作参数")} · {format("dlss5HookStage", actual.stage)} · {actual.scale}% · {actual.extentWidth}×{actual.extentHeight}
      {" · "}{t("推理 {0} 次", [actual.passes])}
      {actual.gpuMs >= 0 && <> · GPU {actual.gpuMs.toFixed(2)} ms</>}</p>}
    <p><b>{t("补帧")}</b> · {t(fgStale ? "运行记录已过期" : runtime.mfg.label)}<br />{t(fgStale ? "超过 30 秒没有新遥测，请刷新检测。" : runtime.mfg.detail)}</p>
    {!fgStale && runtime.mfg.requestedMode === "dynamic" && <p>{t("动态补帧支持")}: {t(runtime.mfg.dynamicSupported == null ? "等待运行库确认" : runtime.mfg.dynamicSupported ? "运行库支持" : "当前运行库不支持，未作为动态生效")}</p>}
    {fresh && <p>{t("实际加载运行库")} · DLSS FG <span data-copyable={!!s.stack.fg}>{s.stack.fg || "—"}</span> / Streamline <span data-copyable={!!s.stack.streamline}>{s.stack.streamline || "—"}</span>
      {s.stack.ota && <> · NVIDIA OTA</>}</p>}
  </div>;
}

export function StandaloneStatus({ dir, exePath, profile, enabled, active = true, onRuntime }: {
  dir: string; exePath?: string; profile: NonNullable<Status["standaloneProfile"]>; enabled: boolean; active?: boolean;
  onRuntime?: (value: Runtime | null) => void;
}) {
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [auto, setAuto] = useState(false);
  const probeRef = useRef<() => void>(() => {});
  const now = useTelemetryClock(runtime, active);
  useEffect(() => {
    setRuntime(null);
    setError("");
  }, [dir]);
  useEffect(() => {
    if (!active || !dir) return;
    let alive = true, pending = false;
    async function probe() {
      if (pending || windowHidden()) return;
      pending = true;
      try {
        const result = await getBridge().componentRuntime(dir);
        if (!result.ok) throw Error(result.message || t("检测失败"));
        if (alive) { setRuntime(result); onRuntime?.(result); setError(""); }
      } catch (e) {
        if (alive) { setRuntime(null); onRuntime?.(null); setError(errorText(e)); }
      } finally { pending = false; }
    }
    probeRef.current = () => void probe();
    void probe();
    const unsubscribeVisibility = onWindowVisibility(() => void probe());
    return () => { alive = false; probeRef.current = () => {}; unsubscribeVisibility(); };
  }, [dir, active, profile.saved, retry, onRuntime]);
  useEffect(() => {
    if (!active || !dir || !auto) return;
    const timer = window.setInterval(() => probeRef.current(), 5000);
    return () => window.clearInterval(timer);
  }, [dir, active, auto]);
  const other = otherRunningExecutable(runtime,exePath);
  const current = other ? undefined : runtime?.standalone;
  const fresh = !!current && !!current.at && now - current.at <= 30000;
  const saved = profile.saved;
  const target: ProxySettings = { ...profile.target, dlss5: enabled };
  const readback: Record<string, unknown> = { ...current?.settings, dlss5: current?.enabled };
  const drift = fresh && Object.entries(target).some(([key, value]) => readback[key] !== undefined && readback[key] !== value);
  return <section className="standalone-status" aria-label={t("独立加载参数与运行状态")}>
    <header><h3>{t("独立加载参数与运行状态")}</h3><div className="standalone-controls">
      <small>{runtime ? dateTime(runtime.checkedAt) : t("正在读取本次进程…")}</small>
      <label><Switch checked={auto} onChange={setAuto} />{t("每 5 秒自动检测")}</label>
      <button type="button" onClick={() => setRetry(v => v + 1)}>{t("刷新检测")}</button>
    </div></header>
    {error ? <p className="error">{error} <button onClick={() => setRetry(v => v + 1)}>{t("重试")}</button></p>
      : other ? <p className="path">{t("正在运行的是其他程序：{0}",[other])}</p> : runtime && <StandaloneRuntimeFacts runtime={runtime} now={now} />}
    <details className="standalone-parameters"><summary>{t("档位参数对照")}</summary>
    <p className="muted">{t("待应用参数按所选渲染资源开销计算；已保存来自配置文件；组件回读来自当前游戏进程。默认手动刷新，可开启每 5 秒自动检测。")}</p>
    <div className="standalone-table"><table><thead><tr><th scope="col">{t("神经渲染参数")}</th><th scope="col">{t("待应用")}</th><th scope="col">{t("已保存")}</th><th scope="col">{t("组件回读")}</th></tr></thead>
      <tbody>{rows.map(([label, key]) => <tr key={key}><th scope="row">{t(label)}</th><td>{format(key, target[key])}</td>
        <td>{format(key, saved?.[key])}</td><td>{format(key, fresh ? readback[key] : undefined)}</td></tr>)}</tbody></table></div>
    <p className="muted">{t("独立组件不提供 RenoDX 的 4/8 工作集上限、曝光治理和专用补帧补丁接口；这些设置未迁移，也不会显示为已生效。")}</p>
    </details>
    {saved && !profile.adapterVersion && <p className="standalone-notice">{t("旧版部署尚未应用完整参数，请点击“仅应用神经渲染设置”。")}</p>}
    {drift && <p className="standalone-notice">{t("组件回读与待应用参数不同，可能尚未应用或已在游戏面板调整。")}</p>}
    {fresh && current.pending && <p>{t("组件正在等待应用新参数；回读值不代表已经生效。")}</p>}
  </section>;
}
