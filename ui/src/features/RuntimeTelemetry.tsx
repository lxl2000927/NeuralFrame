import { Check, ChevronRight, Copy, Layers } from "lucide-react";
import { t } from "../i18n";
import type { Runtime, Status } from "../types";
import type { RuntimeOverlayReading, runtimeReadings, RuntimeSnapshot } from "./runtimeReadings";
import { frameModeLabel } from "./PendingSetting";
import { Facts, type Fact } from "./TechnicalFacts";
import { sampleTime } from "./RuntimeComparison";
import { formatStandaloneValue } from "./standaloneProfile";
import "./RuntimeTelemetry.css";

export function RuntimeTelemetry({
  result, mfgHeading, readings, current, now, status, pendingMode, copiedKey, copySnippet,
}: {
  result: Runtime;
  mfgHeading: string;
  readings: ReturnType<typeof runtimeReadings>;
  current: RuntimeSnapshot | null;
  now: number;
  status?: Status;
  pendingMode?: string | number;
  copiedKey: string;
  copySnippet: (key:string,text:string,message:string) => void;
}) {
  const loaded = (pattern: RegExp) => {
    const files = current?.modules.filter(file => pattern.test(file.name)) || [];
    if (!files.length) return undefined;
    return files.map(file => <span className="runtime-file" key={file.path} title={file.path} data-copyable>{file.name}</span>);
  };
  const item = (keyId: "nr" | "mfg", name: string) => {
    const data = result[keyId];
    const sample = readings[keyId];
    const ageMs = sample.timed && data.at ? Math.max(0, now - data.at) : null;
    const stale = sample.expired;
    const unmatched = readings.running && !readings.matched;
    const missingTime = data.state === "active" && !sample.timed;
    const aging = ageMs != null && ageMs >= 20000;
    const tone = stale || unmatched || missingTime || sample.pending || !readings.running ? "muted"
      : sample.output ? "ok"
      : data.state === "error" ? "danger"
      : ["pending","limited","restart"].includes(data.state) ? "warn" : "muted";
    const label = stale ? "运行记录已过期" : unmatched ? "目标进程未匹配"
      : sample.pending || missingTime ? "采样时间未确认" : data.label || "等待本次运行采样";
    const detail = stale ? "没有有效的新采样，请刷新检测。" : unmatched ? "当前进程与检测目标未能匹配，已排除本次运行数据。"
      : sample.pending || (missingTime ? "缺少有效采样时间，暂时无法确认输出。" : data.detail);
    const fps = keyId === "mfg" ? readings.fps : null;
    const fpsRatio = fps?.ratio;
    const requested = keyId === "mfg" ? readings.requested : undefined;
    const hasKpi = requested || fps;
    const freshnessText = ageMs == null ? null
      : ageMs < 5000 ? t("刚刚更新") : t("{0} 秒前更新", [Math.floor(ageMs / 1000)]);
    const isStandalone = Boolean(status?.launcherProtected || result.standalone);
    const liveStandalone = readings.standalone;
    const standaloneActual = keyId === "nr" && sample.output && liveStandalone?.actual ? liveStandalone.actual : null;
    const standaloneStack = keyId === "mfg" ? liveStandalone?.stack : null;
    const presentations = keyId === "mfg" && sample.timed && data.providerPresentations != null
      ? data.providerPresentations : null;
    const dynamicSupport = keyId === "mfg" && sample.timed && data.requestedMode === "dynamic"
      ? (data.dynamicSupported == null ? "等待运行库确认" : data.dynamicSupported ? "运行库支持" : "当前运行库不支持，未作为动态生效")
      : null;
    const loaderModule = isStandalone ? loaded(/^version\.dll$/i) : undefined;
    const nrPlugins = loaded(/^renodx-dlss5?\.|^dlss5-feed\./i);
    const nrHosts = loaded(/^reshade\d*\.dll$|^optiscaler\.dll$/i);
    const mfgPlugins = loaded(/^renodx-mfg|^(?:rtxmfg|mfgunlocker|dlssg_for_sm86)\./i);
    const facts: Fact[] = keyId === "nr" ? [
      ["磁盘模型", current?.model, true],
      ["模型模块", loaded(/^nvngx_dlssnr\.dll$/i)],
      ...(isStandalone
        ? [
            ["独立加载器", loaderModule] as Fact,
            ...(nrPlugins ? [["渲染插件", nrPlugins] as Fact] : []),
            ...(nrHosts ? [["插件宿主", nrHosts] as Fact] : []),
          ]
        : [
            ["渲染插件", nrPlugins] as Fact,
            ["插件宿主", nrHosts] as Fact,
          ]),
      ["CUDA 架构", status?.hardware?.gpu?.architecture?.sm && "sm_" + status.hardware.gpu.architecture.sm],
      ["推理输出", sample.output ? t("已观察到神经渲染输出") : t("暂无有效采样"), false, sample.output ? "ok" : "muted"],
      ...(standaloneActual ? [[
        "实际工作参数",
        `${formatStandaloneValue("dlss5HookStage", standaloneActual.stage, t)} · ${standaloneActual.scale}% · ${standaloneActual.extentWidth}×${standaloneActual.extentHeight} · ${t("推理 {0} 次", [standaloneActual.passes])}${standaloneActual.gpuMs >= 0 ? ` · GPU ${standaloneActual.gpuMs.toFixed(2)} ms` : ""}`,
        true,
        "ok",
      ] as Fact] : []),
      ...(isStandalone && liveStandalone?.pending ? [["参数状态", t("参数等待应用 · 回读值尚未生效"), false, "warn"] as Fact] : []),
    ] : [
      ["补帧模块", loaded(/^nvngx_dlssg\.dll$|^libxess_fg\.dll$/i)],
      ...(isStandalone
        ? [
            ["独立加载器", loaderModule] as Fact,
            ...(mfgPlugins ? [["补帧插件", mfgPlugins] as Fact] : []),
          ]
        : [["补帧插件", mfgPlugins] as Fact]),
      ["已保存倍率", current?.savedMode && frameModeLabel(current.savedMode)],
      ["待应用倍率", pendingMode != null ? frameModeLabel(pendingMode) : undefined, false, "warn"],
      ["插件接受", !requested && current?.applied ? frameModeLabel(current.applied) : undefined],
      ...(presentations != null ? [["实际呈现", t("{0} 帧", [presentations]), false, "ok"] as Fact] : []),
      ...(dynamicSupport ? [["动态补帧支持", t(dynamicSupport), false,
        dynamicSupport === "运行库支持" ? "ok" : dynamicSupport.includes("不支持") ? "warn" : "muted"] as Fact] : []),
      ...(standaloneStack ? [[
        "实际加载运行库",
        <>DLSS FG <span data-copyable={!!standaloneStack.fg}>{standaloneStack.fg || "—"}</span> / Streamline <span data-copyable={!!standaloneStack.streamline}>{standaloneStack.streamline || "—"}</span>{standaloneStack.ota && <> · NVIDIA OTA</>}</>,
        false,
      ] as Fact] : []),
      ["帧率采样", fps ? sampleTime(fps.at) : t(readings.fpsPending || (readings.fpsExpired ? "帧率采样已过期" : "暂无有效采样")), false, fps ? "accent" : "muted"],
    ];
    const evidenceCopied = copiedKey === `ev:${keyId}`;
    return (
      <section className="runtime-card" data-tone={tone} data-aging={aging || undefined}>
        <div className="runtime-card-head">
          <h2>{name}</h2>
          <strong
            className="runtime-state-pill"
            data-tone={tone}
            data-live={sample.output || undefined}
          >
            {t(label)}
          </strong>
        </div>
        <p data-copyable={tone === "danger"}>
          {t(detail)}
        </p>
        {readings.matched && (sample.pending || stale || missingTime ||
          (keyId === "mfg" && (readings.fpsPending || readings.fpsExpired))) &&
          (data.at || data.fpsAt || data.sourceFps != null || data.reportedOutputFps != null) && (
          <details className="runtime-raw-sample">
            <summary>{t("原始采样（未计入本次实测）")}</summary>
            <Facts rows={[
              ["采样时间", data.at ? sampleTime(data.at) : "—"],
              ["帧率采样", data.fpsAt ? sampleTime(data.fpsAt) : undefined],
              ["基础 / 插件输出 FPS", data.sourceFps != null || data.reportedOutputFps != null
                ? `${data.sourceFps ?? "—"} → ${data.reportedOutputFps ?? "—"}` : undefined, true],
            ]} />
          </details>
        )}
        {hasKpi && (
          <div className="runtime-kpi-grid">
            {requested === "dynamic" ? (
              <div className="runtime-kpi runtime-kpi-wide">
                <span>{t("请求动态补帧")}</span>
                <strong key={String(data.appliedMode === "dynamic")} className="num-flash">
                  {t(data.appliedMode === "dynamic" ? "组件已应用动态控制" : "尚未确认动态控制生效")}
                </strong>
              </div>
            ) : requested ? (
              <div className="runtime-kpi">
                <span>{t("插件请求 / 接受")}</span>
                <strong key={`${data.requestedMultiplier}-${data.appliedMultiplier}`} className="num-flash">
                  {frameModeLabel(requested)} / {readings.applied ? frameModeLabel(readings.applied) : "—"}
                </strong>
              </div>
            ) : null}
            {fps && (
              <>
                <div className="runtime-kpi">
                  <span>{t("基础 / 插件输出 FPS")}</span>
                  <strong>
                    {fps.source.toFixed(1)} → {fps.output.toFixed(1)}
                  </strong>
                </div>
                {fpsRatio != null && (
                  <div className="runtime-kpi">
                    <span>{t("采样输出比")}</span>
                    <strong className="positive">
                      ≈ {fpsRatio.toFixed(2)}×
                    </strong>
                  </div>
                )}
              </>
            )}
          </div>
        )}
        <Facts rows={facts} />
        <div className="runtime-card-foot">
          {freshnessText && <small className="runtime-freshness" data-aging={aging || undefined}>{freshnessText}</small>}
        </div>
        {!unmatched && !stale && !sample.pending && !missingTime && data.evidence && (
          <details className="runtime-evidence-details">
            <summary>
              <ChevronRight size={12} aria-hidden="true" />
              <span>{t("判断依据")}</span>
            </summary>
            <div className="runtime-evidence-body">
              <pre>{data.evidence}</pre>
              <button
                type="button"
                className="runtime-copy-btn"
                data-copied={evidenceCopied || undefined}
                onClick={() => copySnippet(`ev:${keyId}`, data.evidence!, t("已复制判断依据"))}
              >
                {evidenceCopied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                {t(evidenceCopied ? "已复制" : "复制依据")}
              </button>
            </div>
          </details>
        )}
      </section>
    );
  };
  return (
    <div data-verification-target="output" className="runtime-telemetry-grid">
      {item("nr", t("DLSS 神经渲染"))}
      {item("mfg", mfgHeading)}
    </div>
  );
}

export function RuntimeOverlayEvidence({ overlays }: { overlays?: RuntimeOverlayReading | null }) {
  if (!overlays) return null;
  const { status, loaded, background, checkedAt, stale } = overlays;
  const pillTone = stale
    ? "muted"
    : status === "unreadable"
      ? "warn"
      : status === "unknown"
        ? "muted"
        : loaded.length > 0
          ? "warn"
          : "ok";
  const pillLabel = stale
    ? t("采样已过期")
    : status === "unreadable"
      ? t("未能读取")
      : status === "unknown"
        ? t("状态未知")
        : loaded.length > 0
          ? t("进程已加载 {0} 个叠加层模块", [loaded.length])
          : t("未发现已知叠加层模块");

  return (
    <section className="runtime-block runtime-overlay-section" aria-label={t("第三方叠加层模块证据")}>
      <div className="runtime-overlay-head">
        <h2>
          <Layers size={15} aria-hidden="true" />
          <span>{t("第三方叠加层模块证据")}</span>
        </h2>
        <div className="runtime-overlay-meta">
          <strong className="runtime-state-pill" data-tone={pillTone}>{pillLabel}</strong>
          {checkedAt && <small className="muted">{sampleTime(checkedAt)}</small>}
        </div>
      </div>

      {status === "unreadable" ? (
        <p className="runtime-overlay-note">
          {t("没有足够权限或未能读取当前游戏进程已加载模块；无法读取不代表未加载第三方叠加层。")}
        </p>
      ) : status === "unknown" ? (
        <p className="runtime-overlay-note">
          {t("本次运行检测未能确认当前进程的第三方叠加层模块状态。")}
        </p>
      ) : (
        <>
          {loaded.length > 0 ? (
            <div className="runtime-overlay-group">
              <span className="runtime-overlay-group-label">{t("已加载到当前游戏进程的叠加层模块")}</span>
              <div className="runtime-overlay-chips">
                {loaded.map((name) => (
                  <span className="runtime-overlay-chip" data-kind="loaded" key={name} data-copyable>
                    {name}
                  </span>
                ))}
              </div>
              <p className="runtime-overlay-note">
                {t("以上模块已加载到当前游戏进程；仅作为排查线索，不证明它们已引发冲突或异常。")}
              </p>
            </div>
          ) : (
            <p className="runtime-overlay-note">
              {t("当前游戏进程已加载模块中未匹配到常见第三方叠加层模块。")}
            </p>
          )}
          {background.length > 0 && (
            <div className="runtime-overlay-group">
              <span className="runtime-overlay-group-label">{t("后台运行的相关程序（未证明已注入本游戏）")}</span>
              <div className="runtime-overlay-chips">
                {background.map((name) => (
                  <span className="runtime-overlay-chip" data-kind="background" key={name} data-copyable>
                    {name}
                  </span>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
