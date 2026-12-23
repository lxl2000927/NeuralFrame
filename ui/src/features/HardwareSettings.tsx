import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ExternalLink, Layers, RefreshCw } from "lucide-react";
import { getBridge } from "../bridge";
import { Loading, Row } from "../components";
import { errorText } from "../domain";
import { dateTime, t } from "../i18n";
import type { EnvironmentSnapshot, EnvironmentState, HardwareResult, OverlayEvidence } from "../types";
import { openGraphicsSettingsAction, type GraphicsSettingsTarget } from "./PreflightChecks";
import { isHighResLowVram } from "../../../src/shared/display-budget.js";
import "./HardwareSettings.css";

const ENV_STATE_LABELS: Record<EnvironmentState, string> = {
  enabled: "已开启",
  disabled: "已关闭",
  unknown: "未知",
};

const VC_STATE_LABELS: Record<"available" | "missing" | "unknown", string> = {
  available: "已就绪",
  missing: "缺失",
  unknown: "未知",
};

const ADAPTER_KIND_LABELS: Record<EnvironmentSnapshot["adapters"][number]["kind"], string> = {
  discrete: "独显",
  integrated: "核显",
  virtual: "虚拟屏",
  basic: "基础驱动",
  unknown: "未知",
};

export function HardwareSettings({active, refreshToken, disabled}: {
  active: boolean; refreshToken: number; disabled: boolean;
}) {
  const [data, setData] = useState<HardwareResult>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  const forceNext = useRef(false);

  const [env, setEnv] = useState<EnvironmentSnapshot | null>(null);
  const [envLoading, setEnvLoading] = useState(false);
  const [envError, setEnvError] = useState("");
  const [envRevision, setEnvRevision] = useState(0);
  const envGeneration = useRef(0);
  const envForceNext = useRef(false);

  const [actionGuidance, setActionGuidance] = useState<Partial<Record<GraphicsSettingsTarget, string>>>({});
  const [openingTarget, setOpeningTarget] = useState<GraphicsSettingsTarget | null>(null);

  const [bgOverlays, setBgOverlays] = useState<OverlayEvidence | null>(null);
  const [bgLoading, setBgLoading] = useState(false);
  const [bgError, setBgError] = useState("");
  const bgGeneration = useRef(0);

  const bridge = getBridge();
  const hasEnvironmentApi = typeof bridge.getEnvironment === "function";
  const hasBackgroundOverlayApi = typeof bridge.checkBackgroundOverlays === "function";

  const triggerForceRefresh = useCallback(() => {
    forceNext.current = true;
    envForceNext.current = true;
    setRevision(value => value + 1);
  }, []);

  const triggerEnvRefresh = useCallback(() => {
    envForceNext.current = true;
    setEnvRevision(value => value + 1);
  }, []);

  useEffect(() => {
    if (!active) return;
    const request = ++generation.current;
    const force = forceNext.current;
    forceNext.current = false;
    setLoading(true);
    getBridge().enhancedHardware(force).then(result => {
      if (request !== generation.current) return;
      if (!result.ok) throw Error(result.message || t("硬件检测失败"));
      if (result.hardware.gpu?.detected === false) {
        setData(previous => previous?.hardware.gpu?.detected === false ? result : previous ?? result);
        throw Error(t("未能识别显卡，请重新检测。"));
      }
      setData(result);
      setError("");
    }).catch(err => {
      // Preserve last successful readings and timestamp when a refresh fails.
      if (request === generation.current) setError(errorText(err));
    }).finally(() => {
      if (request === generation.current) setLoading(false);
    });
    return () => {
      ++generation.current;
      setLoading(false);
    };
  }, [active, refreshToken, revision]);

  useEffect(() => {
    if (!active) return;
    const getEnv = getBridge().getEnvironment;
    if (typeof getEnv !== "function") return;
    const request = ++envGeneration.current;
    const forceRefresh = envForceNext.current;
    envForceNext.current = false;
    setEnvLoading(true);
    getEnv({ forceRefresh }).then(snapshot => {
      if (request !== envGeneration.current) return;
      if (snapshot && typeof snapshot === "object") {
        setEnv(snapshot);
        setEnvError("");
      } else {
        setEnvError(t("未能读取系统图形环境"));
      }
    }).catch(err => {
      if (request === envGeneration.current) setEnvError(errorText(err));
    }).finally(() => {
      if (request === envGeneration.current) setEnvLoading(false);
    });
    return () => {
      ++envGeneration.current;
      setEnvLoading(false);
    };
  }, [active, refreshToken, revision, envRevision]);

  useEffect(() => {
    if (!active) {
      ++bgGeneration.current;
      setBgLoading(false);
    }
    return () => {
      ++bgGeneration.current;
    };
  }, [active]);

  const handleOpenSettings = async (target: GraphicsSettingsTarget) => {
    setOpeningTarget(target);
    const res = await openGraphicsSettingsAction(target);
    setOpeningTarget(current => (current === target ? null : current));
    setActionGuidance(prev => {
      const next = { ...prev };
      if (!res.ok && res.guidance) next[target] = res.guidance;
      else delete next[target];
      return next;
    });
  };

  // Manual user-triggered background overlay check only (never polled).
  const handleCheckBackgroundOverlays = async () => {
    const check = getBridge().checkBackgroundOverlays;
    if (typeof check !== "function") {
      setBgError(t("当前版本暂不支持后台叠加层检查。"));
      return;
    }
    const request = ++bgGeneration.current;
    setBgLoading(true);
    setBgError("");
    try {
      const result = await check();
      if (request !== bgGeneration.current) return;
      setBgOverlays(result);
    } catch (err) {
      if (request === bgGeneration.current) setBgError(errorText(err));
    } finally {
      if (request === bgGeneration.current) setBgLoading(false);
    }
  };

  // The tab stays mounted to keep its last reading. Don't build an idle
  // placeholder or start its animation before the first actual visit.
  if (!active && !data) return null;
  const hardware = data?.hardware, gpu = hardware?.gpu;
  const power = gpu?.powerDefaultW || gpu?.powerMaxW
    ? t("默认 {0} W / 最高 {1} W", [gpu?.powerDefaultW || "—", gpu?.powerMaxW || "—"]) : t("功耗信息不可用");
  const lastCheckedAt = gpu?.detected !== false && hardware?.checkedAt;
  const preservedStale = Boolean((loading || error) && data);
  const showLowVramAdvisory = isHighResLowVram(hardware?.display?.resolution, gpu?.vramTotalMB);
  const anyLoading = loading || envLoading;

  const buildLabel = env?.build != null
    ? (env.ubr != null ? `Build ${env.build}.${env.ubr}` : `Build ${env.build}`)
    : t("未知");
  const wddmHint = env?.wddm ? t("桌面显示适配器 · WDDM {0}", [env.wddm]) : t("WDDM 未知");
  const hagsPref = env?.hags?.preference || "unknown";
  const hagsEff = env?.hags?.effective || "unknown";
  const hagsSource = env?.hags?.source || "unknown";
  const vcX64 = env?.vcRuntime?.x64 || "unknown";
  const vcX86 = env?.vcRuntime?.x86 || "unknown";
  const vcNeedsAttention = vcX64 !== "available" || vcX86 !== "available";

  return <section className="hardware-settings" aria-label={t("硬件信息")}>
    <div className="hardware-settings-head">
      <div className="hardware-settings-meta">
        <h2>{t("硬件信息")}</h2>
        <small className="hardware-checked-at">
          {lastCheckedAt ? t("上次硬件检测 {0}", [dateTime(lastCheckedAt)]) : t("尚未成功检测")}
          {loading && data && " · " + t("正在刷新，当前显示上次读数")}
        </small>
      </div>
      <button
        type="button"
        className="hardware-refresh-btn"
        disabled={anyLoading || disabled}
        onClick={triggerForceRefresh}
      >
        <RefreshCw size={14} className={anyLoading ? "refresh-spinning" : undefined} aria-hidden="true" />
        {t(anyLoading ? "正在检测…" : "强制刷新")}
      </button>
    </div>
    {error && (
      <p className="error hardware-error" role="alert">
        <span>
          {t(error)}
          {lastCheckedAt && ` · ${t("已保留上次成功检测读数。")}`}
        </span>
        <button type="button" disabled={anyLoading || disabled} onClick={triggerForceRefresh}>
          {t("重试")}
        </button>
      </p>
    )}
    {!data ? !error && <Loading text={t("读取硬件信息…")} skeleton="rows" /> :
      <div className="settings-table hardware-information" aria-busy={loading} data-stale={preservedStale || undefined}>
        <Row label={t("本机物理显卡")} hint={gpu?.architecture?.sm ? "CUDA sm_" + gpu.architecture.sm : undefined}>
          <span data-copyable={gpu?.detected !== false && !!gpu?.name}>{gpu?.detected === false ? t("未识别") : gpu?.name || "—"}</span>
        </Row>
        <Row label={t("显存")}><span>{gpu?.vramTotalMB ? `${gpu.vramTotalMB} MiB` : t("显存信息不可用")}</span></Row>
        <Row label={t("显卡驱动与功耗上限")} hint={power}><span data-copyable={!!gpu?.driver}>{gpu?.driver || "—"}</span></Row>
        <Row label={t("处理器与系统内存")} hint={[hardware?.cpuCores ? t("{0} 个逻辑核心", [hardware.cpuCores]) : "", hardware?.ramGB ? `${hardware.ramGB} GB RAM` : ""].filter(Boolean).join(" · ")}>
          <span>{hardware?.cpu || "—"}</span>
        </Row>
        <Row label={t("当前显示器")}><span>{[hardware?.display?.resolution?.replace("x", " × "), hardware?.display?.refreshRateHz ? `${hardware.display.refreshRateHz} Hz` : ""].filter(Boolean).join(" · ") || t("显示器信息不可用")}</span></Row>
      </div>
    }

    {showLowVramAdvisory && hardware?.display?.resolution && gpu?.vramTotalMB && (
      <div className="hardware-advisory-banner" role="note">
        <AlertTriangle size={15} aria-hidden="true" />
        <div>
          <strong>{t("高分辨率显示器与 8 GiB 及以下显存提醒")}</strong>
          <p>
            {t("当前显示器分辨率为 {0}，物理显存为 {1} MiB。显示器分辨率不代表游戏实际渲染分辨率；在 1440p / 4K 下开启神经渲染或多帧生成时，显存余量可能更紧张，请以游戏内实际占用为准。", [
              hardware.display.resolution.replace("x", " × "),
              Math.round(gpu.vramTotalMB),
            ])}
          </p>
        </div>
      </div>
    )}

    {hasEnvironmentApi && (
      <div className="hardware-env-section">
        <div className="hardware-subhead">
          <h3>{t("系统图形环境")}</h3>
          {env?.checkedAt && (
            <small className="hardware-checked-at">
              {t("环境采样 {0}", [dateTime(env.checkedAt)])}
              {envLoading && " · " + t("正在刷新…")}
            </small>
          )}
        </div>
        {envError && (
          <p className="error hardware-error" role="alert">
            <span>
              {t(envError)}
              {env?.checkedAt && ` · ${t("已保留上次环境采样。")}`}
            </span>
            <button type="button" disabled={envLoading || disabled} onClick={triggerEnvRefresh}>
              {t("重试")}
            </button>
          </p>
        )}
        {!env ? (
          active && envLoading && <Loading text={t("读取系统图形环境…")} skeleton="rows" />
        ) : (
          <div className="settings-table hardware-env-table" aria-busy={envLoading}>
            <Row label={t("Windows 版本与图形驱动模型")} hint={wddmHint}>
              <span data-copyable>{buildLabel}</span>
            </Row>
            <Row
              label={t("硬件加速 GPU 计划（HAGS）")}
              hint={t("来源：{0}（注册表偏好不等于已生效状态）", [hagsSource])}
            >
              <div className="hardware-inline-stack">
                <div className="hardware-pills">
                  <span className="hardware-state-pill" data-state="preference">
                    {t("偏好")} · {t(ENV_STATE_LABELS[hagsPref])}
                  </span>
                  <span className="hardware-state-pill" data-state={hagsEff}>
                    {t("生效")} · {t(ENV_STATE_LABELS[hagsEff])}
                  </span>
                  <button
                    type="button"
                    className="hardware-mini-btn"
                    disabled={openingTarget === "scheduling"}
                    onClick={() => void handleOpenSettings("scheduling")}
                  >
                    {t("打开图形计划设置")}
                    <ExternalLink size={11} aria-hidden="true" />
                  </button>
                </div>
                {actionGuidance.scheduling && (
                  <small className="hardware-guidance">{actionGuidance.scheduling}</small>
                )}
              </div>
            </Row>
            <Row
              label={t("显示适配器与多显卡")}
              hint={
                env.hybridGraphics === true
                  ? t("检测到独立显卡与核显共存；如游戏未运行在独显上，可在系统图形设置中指定高性能 GPU。")
                  : env.hybridGraphics === false
                    ? t("未检测到独显与核显共存")
                    : t("未能确认是否为混合显卡输出")
              }
            >
              <div className="hardware-inline-stack">
                {env.adapters.length === 0 ? (
                  <span>{t(env.adapterStatus === 'unknown' ? "未能读取显示适配器信息" : "未检测到显示适配器")}</span>
                ) : (
                  <ul className="hardware-adapter-list">
                    {env.adapters.map((adapter, idx) => (
                      <li key={`${adapter.name}-${adapter.kind}-${idx}`}>
                        <span className="hardware-adapter-kind" data-kind={adapter.kind}>
                          {t(ADAPTER_KIND_LABELS[adapter.kind])}
                        </span>
                        <span className="hardware-adapter-name" data-copyable>{adapter.name}</span>
                        {adapter.driver && <small className="hardware-adapter-driver">{adapter.driver}</small>}
                      </li>
                    ))}
                  </ul>
                )}
                {env.hybridGraphics === true && (
                  <div className="hardware-pills">
                    <button
                      type="button"
                      className="hardware-mini-btn"
                      disabled={openingTarget === "perApp"}
                      onClick={() => void handleOpenSettings("perApp")}
                    >
                      {t("打开应用 GPU 设置")}
                      <ExternalLink size={11} aria-hidden="true" />
                    </button>
                  </div>
                )}
                {actionGuidance.perApp && (
                  <small className="hardware-guidance">{actionGuidance.perApp}</small>
                )}
              </div>
            </Row>
            <Row
              label={t("系统 Visual C++ 运行库")}
              hint={t("仅表示系统目录概览，安装前仍会按游戏目录本地优先复查。")}
            >
              <div className="hardware-inline-stack">
                <div className="hardware-pills">
                  <span className="hardware-state-pill" data-state={vcX64 === "available" ? "enabled" : vcX64 === "missing" ? "disabled" : "unknown"}>
                    x64：{t(VC_STATE_LABELS[vcX64])}
                  </span>
                  <span className="hardware-state-pill" data-state={vcX86 === "available" ? "enabled" : vcX86 === "missing" ? "disabled" : "unknown"}>
                    x86：{t(VC_STATE_LABELS[vcX86])}
                  </span>
                  {vcNeedsAttention && (
                    <button
                      type="button"
                      className="hardware-mini-btn"
                      disabled={openingTarget === "vcRuntime"}
                      onClick={() => void handleOpenSettings("vcRuntime")}
                    >
                      {t("查看运行库指引")}
                      <ExternalLink size={11} aria-hidden="true" />
                    </button>
                  )}
                </div>
                {actionGuidance.vcRuntime && (
                  <small className="hardware-guidance">{actionGuidance.vcRuntime}</small>
                )}
              </div>
            </Row>
          </div>
        )}
      </div>
    )}

    {hasBackgroundOverlayApi && (
      <div className="hardware-env-section">
        <div className="hardware-subhead">
          <h3>{t("后台第三方叠加层检查")}</h3>
          <button
            type="button"
            className="hardware-mini-btn"
            disabled={bgLoading || disabled}
            onClick={() => void handleCheckBackgroundOverlays()}
          >
            <Layers size={12} aria-hidden="true" />
            {t(bgLoading ? "正在检查…" : "手动检查后台程序")}
          </button>
        </div>
        <p className="muted hardware-overlay-intro">
          {t("仅在点击时执行一次只读进程名单检查，不自动轮询、不结束进程。后台存在某程序不代表其已注入游戏或造成冲突。")}
        </p>
        {bgError && (
          <p className="error hardware-error" role="alert">
            <span>{t(bgError)}</span>
          </p>
        )}
        {bgOverlays && (
          <div className="hardware-overlay-result" data-status={bgOverlays.status} role="status">
            <div className="hardware-overlay-head">
              <strong>
                {bgOverlays.status === "unreadable"
                  ? t("未能读取后台进程列表")
                  : bgOverlays.status === "unknown"
                    ? t("后台叠加层状态未知")
                    : bgOverlays.background.length > 0
                      ? t("检测到 {0} 个后台叠加层相关程序", [bgOverlays.background.length])
                      : t("未检测到常见第三方叠加层后台程序")}
              </strong>
              {bgOverlays.checkedAt > 0 && (
                <small className="hardware-checked-at">{dateTime(bgOverlays.checkedAt)}</small>
              )}
            </div>
            {bgOverlays.status === "unreadable" ? (
              <p>{t("当前权限受限或进程列表不可读；无法读取不代表没有第三方叠加层正在运行。")}</p>
            ) : bgOverlays.status === "unknown" ? (
              <p>{t("未能确认后台进程状态，请按需重试。")}</p>
            ) : bgOverlays.background.length > 0 ? (
              <>
                <div className="hardware-pills">
                  {bgOverlays.background.map((name) => (
                    <span className="hardware-overlay-chip" key={name}>{name}</span>
                  ))}
                </div>
                <small className="hardware-guidance">
                  {t("仅表示这些程序当前在后台运行，不证明已注入游戏或引发冲突；如遇黑屏或闪退可作为排查线索。")}
                </small>
              </>
            ) : (
              <p>{t("本次检查未在常见第三方叠加层名单中发现后台进程。")}</p>
            )}
          </div>
        )}
      </div>
    )}
  </section>;
}
