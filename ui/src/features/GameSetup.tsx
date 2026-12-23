import { type CSSProperties, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, Info } from "lucide-react";
import { t } from "../i18n";
import { getBridge } from "../bridge";
import { navigateRadioGroup, PathText, Select } from "../components";
import { errorText, gameRouteLabels as routes, getRouteCardMeta, isNvidiaOnlyRoute, neuralGpuReason, sameExecutable, size, usesFramePanel } from "../domain";
import type { Details, ForeignInstallInfo, MessageFn, Status } from "../types";
import { buildSetupSummary, type ExecutableWithEvidence, type SetupSummaryContext } from "./setupSummary";
import * as installRoutes from "../../../src/shared/install-routes.js";
import * as renderingApi from "../../../src/shared/rendering-api.js";
import { supported as supportsOptiControls, type OptiChange } from "../../../src/shared/optiscaler-controls.js";
import { OptiControls } from "./OptiControls";
export type { SetupSummaryContext };

export function formatForeignInstall(item: ForeignInstallInfo) {
  if (item.id === "dlss5-master") {
    return item.route
      ? t("检测到 DLSS 5 Master 安装记录（路线：{0}，涉及 {1} 个文件）。", [item.route, item.filesCount ?? 0])
      : t("检测到 DLSS 5 Master 安装记录（涉及 {0} 个文件）。", [item.filesCount ?? 0]);
  }
  if (item.id === "dlss5-manager") {
    return t("检测到 DLSS5Manager 安装记录（当前目录存在 {0} 个关联文件）。", [item.filesCount ?? 0]);
  }
  if (item.id === "rhi") {
    return t("检测到 RHI 部署记录（{0}）。", [item.route || "Mod"]);
  }
  if (item.id === "unrecorded-reshade") {
    return t("检测到非本软件记录的 ReShade（{0}），应用配置前建议核对备份预览。", [item.route || "ReShade"]);
  }
  if (item.id === "unrecorded-optiscaler") {
    return t("检测到非本软件记录的 OptiScaler 配置文件（OptiScaler.ini）。");
  }
  return item.summary;
}

export type SetupSelection = { exePath: string; route: string; explicitRoute?: boolean; previousApi?: string; optiSettings?: OptiChange };
export function resolveSetup(details: Details, selection: SetupSelection | null, hardware?: Status["hardware"]) {
  const exes = details.exes || [];
  const exe = selection ? exes.find(item => sameExecutable(item.path, selection.exePath)) :
    exes.find(item => sameExecutable(item.rel, details.installedExe, item.path)) ||
    exes.find(item => sameExecutable(item.path, details.exePath)) || exes[0];
  const protectedGame = exe?.launcherProtected ?? details.launcherProtected;
  const target = exe ? renderingApi.effective({...exe, launcherProtected:protectedGame,
    antiCheatWarning:exe.antiCheatWarning || details.antiCheatWarning}, exe.apiOverride || "auto") : null;
  const available: string[] = target ? [...installRoutes.routesFor(target),
    ...installRoutes.componentRoutesFor(target)] : [];
  const detectedRecommendation = exe?.recommendedRoute === undefined ? details.recommendedRoute : exe.recommendedRoute;
  const deploymentIssue = details.protonRequired ? "请在 Steam 中用 Proton 启动一次并确认兼容环境。" :
    installRoutes.vulkanSwitchIssue(details.installedApi,target);
  const routeIssues = new Map<string, string>();
  for (const id of available) {
    const platformAllowed = installRoutes.platformAllowsRoute(details.linux ?? /^Linux\b/i.test(hardware?.os || ""), target!.api, id);
    const issue = exe?.installIssue || deploymentIssue ||
      (!platformAllowed && "此方案不支持 Proton 下的 Vulkan。可以选择游戏支持的 DirectX 模式。") ||
      installRoutes.routeGpuReason(id, hardware?.gpu);
    if (issue) routeIssues.set(id, issue);
  }
  const selectable = available.filter(id => !routeIssues.has(id));
  const {route:recommended,reason:recommendationReason} = installRoutes.availableRecommendation(selectable,detectedRecommendation,exe?.recommendationReason);
  const ownsInstall = details.installedExe ? sameExecutable(exe?.rel, details.installedExe, exe?.path)
    : !selection || sameExecutable(exe?.path, details.exePath);
  const installed = ownsInstall ? details.installedRoute : undefined;
  const wanted = selection?.route || installed || recommended || "";
  const wantedOptional = installRoutes.componentRoutes.includes(wanted) && wanted;
  if (wantedOptional && !available.includes(wantedOptional) && !protectedGame) {
    routeIssues.set(wantedOptional, (usesFramePanel(wantedOptional) && installRoutes.graphicsRouteReasons[wantedOptional](target)) || "当前程序或渲染 API 不支持所选路线。");
    available.push(wantedOptional);
  }
  const encoreIssue = target ? installRoutes.encoreReason(target) || routeIssues.get("encore") : "所选游戏程序已不在扫描列表中，请重新选择。";
  // Keep an installed backend visible even if a game update changes eligibility.
  if (wanted === "encore" && !available.includes("encore")) {
    available.push("encore");
    if (encoreIssue) routeIssues.set("encore", encoreIssue);
  }
  const route = available.includes(wanted) ? wanted : recommended;
  const graphicsIssue = routeIssues.get(route);
  const afmf = !selectable.some(id => id !== "mfg-scene-feed") && available.includes("feeder") && !exe?.installIssue && !deploymentIssue && installRoutes.afmfDriverMode(target,hardware);
  return { exe, target, available, selectable, routeIssues, route, encoreIssue, graphicsIssue, afmf, protectedGame, recommended, recommendationReason, installed, ownsInstall, deploymentIssue };
}

export function GameSetup({ dir, details, status, busy, selection, summaryContext, componentRevision, onChange, onSelectExe, onViewFrameRoute, message, onUpdated }: {
  dir: string; details: Details; status?: Status; busy: boolean;
  selection: SetupSelection | null;
  summaryContext?: SetupSummaryContext; componentRevision:number;
  onChange: (selection: SetupSelection | null) => void; onSelectExe: (exePath:string) => void; onViewFrameRoute: (selection: SetupSelection) => void;
  message: MessageFn; onUpdated: () => void;
}) {
  const { exe, target, available, selectable, routeIssues, route, protectedGame, recommended, recommendationReason, installed, ownsInstall, afmf, deploymentIssue } = resolveSetup(details, selection, status?.hardware);
  const routeGroupId = useId();
  const commonIssue = exe?.installIssue || deploymentIssue;
  const [saving, setSaving] = useState(false);
  const [prefSaved, setPrefSaved] = useState(false);
  const [builds, setBuilds] = useState<{ builds: { version: string; label: string; cached?: boolean }[]; current: string } | null>(null);
  const lock = useRef(false);
  // 旧保存仍要使缓存失效，但不能将发起时的选择写回新草稿。
  const currentSelection = useRef<SetupSelection | null | undefined>(selection);
  useLayoutEffect(() => {
    currentSelection.current = selection;
    return () => { currentSelection.current = undefined; };
  }, [selection]);
  useEffect(() => { setPrefSaved(false); }, [dir, exe?.path]);
  useEffect(() => {
    if (route !== "optiscaler" || protectedGame) return;
    let alive = true;
    getBridge().optiscalerBuilds(dir).then(result => { if (alive) setBuilds(result); })
      .catch(e => { if (alive) message(errorText(e), "error"); });
    return () => { alive = false; };
  }, [dir, route, protectedGame, details.preferredOptiVersion, componentRevision, message]);
  const save = async (fn: () => Promise<void>) => {
    if (lock.current || busy) return;
    lock.current = true; setSaving(true);
    try {
      await fn();
      if (currentSelection.current === selection) {
        setPrefSaved(true);
        message(t("偏好已保存，游戏文件将在应用时更新。"), "ok");
      }
      onUpdated();
    } catch (e) { message(errorText(e), "error"); }
    finally { lock.current = false; setSaving(false); }
  };
  const chooseRoute = (value: string) => {
    if (exe && selectable.includes(value)) onChange({ ...selection, exePath: exe.path, route: value, explicitRoute:true });
  };
  const separate = ["optiscaler","encore",...installRoutes.componentRoutes];
  const backend = protectedGame ? "native" : separate.includes(route) ? route : "reshade";
  const gpu = status?.hardware?.gpu;
  const classicGpuIssue = gpu?.nvidiaPresent === false && !protectedGame && ["native","feeder","renodx","optiscaler"].includes(route);
  const frameRoute = classicGpuIssue && recommended;
  const preferredRecommended = protectedGame ? undefined : recommended;
  const routeOrder = ["native", "feeder", "optiscaler", "renodx", "anr", "anr-addon", "sm86", "sm86-delta", "xemfg", "xemfg-optiscaler", "optifg", "mfg-scene-feed", "encore"];
  const orderedRoutes = protectedGame ? ["wuwa-proxy"] : [...new Set(available)].sort((a, b) => {
    const aRec = a === preferredRecommended ? 0 : a === installed ? 1 : 2;
    const bRec = b === preferredRecommended ? 0 : b === installed ? 1 : 2;
    if (aRec !== bRec) return aRec - bRec;
    const ai = routeOrder.indexOf(a), bi = routeOrder.indexOf(b);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  });
  const activeRoute = protectedGame ? "wuwa-proxy" : route;
  const focusRoute = selectable.includes(activeRoute) ? activeRoute : orderedRoutes.find(id => selectable.includes(id));
  const pendingRoute = !protectedGame && !!selection && selectable.includes(route) && installed !== route;
  const choices = orderedRoutes.map(id => {
    const {title, summary, tags} = getRouteCardMeta(id, target);
    const isRecommended = !protectedGame && id === preferredRecommended;
    const isInstalled = !protectedGame && id === installed;
    const issue = routeIssues.get(id);
    // Leave enough space for both status pills. Menu keys and extra details
    // move to the description without being lost from the radio's text alternative.
    const limit = isRecommended || isInstalled || issue ? 1 : 2;
    return {id, cardId:routeGroupId + "-" + id, title, summary, tags:tags.slice(0,limit),
      extra:tags.slice(limit), isRecommended, isInstalled, issue};
  });
  const chosen = choices.find(item => item.id === activeRoute);
  const currentVersion = protectedGame ? status?.nativeRuntimeStack?.sr?.version || details.currentDlss?.version : details.currentDlss?.version;
  const inspectedTarget = sameExecutable(exe?.path, details.exePath);
  const hasNeuralConsumer = status?.neural?.dependencies?.hasConsumer;
  const summary = buildSetupSummary({
    exe: exe as ExecutableWithEvidence | undefined,
    target: target as ExecutableWithEvidence | null,
    activeRoute,
    installed,
    protectedGame,
    details,
    status,
    inspectedTarget,
    setupPending: pendingRoute,
    summaryContext,
    t,
  });
  const singleState = summary.items.every(item => item.state === summary.overallState);
  const hasApiEvidence = !!summary.apiEvidence.evidence || (exe?.apiOverride || "auto") !== "auto" ||
    summary.apiEvidence.label !== exe?.apiLabel;
  const installedBackend = installed === "wuwa-proxy" ? "version.dll"
    : installed === "hud" ? t("无")
    : installed === "encore" ? "RTX Encore"
    : installed && installRoutes.componentRoutes.includes(installed) ? t(routes[installed])
    : ownsInstall && details.optiscaler?.installed ? "OptiScaler"
    : details.reshade?.installed ? "ReShade" : t("无");
  const files = details.files || [];
  const foreignInstalls = details.foreignInstalls || [];
  const unavailableRoutes: [string, string][] = [];
  if (!protectedGame && target) {
    const encoreReason = installRoutes.encoreReason(target);
    if (encoreReason && !target.antiCheatWarning) unavailableRoutes.push(["RTX Encore", encoreReason]);
    if (!available.includes("native")) {
      const why = target.bitness !== 64 || target.emulator
        ? "需要 64 位原生 PC 游戏程序。"
        : target.apiLabel !== "DirectX 12"
          ? "需要 DirectX 12 渲染程序。"
          : "未检测到游戏原生 DLSS 超分运行库（nvngx_dlss.dll）。";
      unavailableRoutes.push([routes.native || "原生 DLSS + ReShade", why]);
    }
    if (!available.includes("optiscaler")) {
      const code = installRoutes.optiReason(target);
      unavailableRoutes.push([
        "OptiScaler",
        code === "optiNeedsDlss"
          ? "需要游戏包含原生 DLSS、FSR 2/3 或 XeSS 超分运行库。"
          : "仅支持 64 位 DirectX 11、DirectX 12 和 Vulkan 游戏。",
      ]);
    }
    if (!available.includes("renodx")) {
      unavailableRoutes.push([
        routes.renodx || "RenoDX DLSS Tool",
        target.bitness !== 64
          ? "RenoDX 多通道插件仅支持 64 位游戏。"
          : "仅支持 DirectX 9、DirectX 11 和 DirectX 12 渲染程序。",
      ]);
    }
    for (const id of ["xemfg", "xemfg-optiscaler", "optifg"] as const) {
      if (!available.includes(id)) {
        const why = installRoutes.graphicsRouteReasons[id]?.(target);
        if (why) unavailableRoutes.push([routes[id] || id, why]);
      }
    }
    if (!available.includes("sm86")) {
      unavailableRoutes.push([
        routes.sm86 || "Dlssg_for_sm86",
        "需要包含原生 DLSS 帧生成（nvngx_dlssg.dll）的 64 位 DirectX 12 游戏。",
      ]);
    }
    if (!available.includes("anr")) {
      unavailableRoutes.push([
        routes.anr || "ANR FG",
        "需要包含原生 DLSS 帧生成（nvngx_dlssg.dll）的 64 位 DirectX 12 或 Vulkan 游戏。",
      ]);
    }
  }
  return <section className="settings-section game-setup" data-graphics-section="setup" aria-label={t("安装与运行环境")}>
    <h2>{t("安装与运行环境")}</h2>
    <fieldset disabled={busy || saving}>
      <div className="setup-fields">
        <label className="setup-field setup-target"><span>{t("可执行文件")}</span>
          <Select label={t("可执行文件")} value={exe?.path || selection?.exePath || ""} disabled={!details.exes?.length || details.launcherProtected}
            onChange={onSelectExe}
            options={(details.exes || []).map(item => [item.path,
              `${item.rel} — ${item.apiLabel} — ${item.bitness}-bit — ${size(item.size)}`])} />
        </label>
        <label className="setup-field setup-target"><span>{t("渲染 API")}</span>
          <Select label={t("渲染 API")} value={exe?.apiOverride || "auto"} disabled={!exe}
            options={[["auto", t("自动（检测到：{0}）", [exe?.apiLabel || t("未知")])], ...renderingApi.choices.map(item => [item.value, item.label])]}
            onChange={value => void save(async () => {
              if (!exe) return;
              const result = await getBridge().setApiOverride(dir, exe.path, value);
              if (!result.ok) throw Error(result.message || result.code || t("保存失败"));
              if (currentSelection.current === selection && installed && details.installedApi && !protectedGame)
                onChange({...selection,exePath:exe.path,route:selection?.route || "",previousApi:selection?.previousApi || exe.apiOverride || "auto"});
            })} />
        </label>
        <div className="setup-field setup-wide route-picker">
          <div className="mode-caption">
            <span>{t("实现方案")}</span>
            {protectedGame && <small id={routeGroupId + "-scope"}>{t("由启动器保护路线固定")}</small>}
            {!protectedGame && preferredRecommended && (
              <p className="route-recommendation" id={routeGroupId + "-reason"}>
                <strong>{t("推荐使用 {0}", [t(getRouteCardMeta(preferredRecommended, target).title)])}</strong>
                {recommendationReason && <span>{t(recommendationReason)}</span>}
              </p>
            )}
            {!protectedGame && preferredRecommended && available.includes(preferredRecommended) && (
              <button type="button" className="component-text-button route-reset-btn" disabled={route === preferredRecommended}
                aria-hidden={route === preferredRecommended || undefined} onClick={() => chooseRoute(preferredRecommended)}>
                {t("恢复推荐方案")}
              </button>
            )}
          </div>
          <div className="route-cards" role="radiogroup" aria-label={t("实现方案")} data-value={activeRoute}
            style={{ "--route-count": Math.max(1, orderedRoutes.length) } as CSSProperties} onKeyDown={navigateRadioGroup}>
            {choices.map(({id, cardId, title, tags, summary, extra, isRecommended, isInstalled, issue}) => {
              const needsNvidiaTag = gpu?.nvidiaPresent === false && isNvidiaOnlyRoute(id);
              const note = issue && issue !== commonIssue ? issue : null;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  className="route-card"
                  data-route={id}
                  aria-checked={activeRoute === id}
                  aria-labelledby={cardId + "-head " + cardId + "-tags"}
                  aria-describedby={[(summary || extra.length > 0) && cardId + "-summary", note && cardId + "-note",
                    commonIssue && routeGroupId + "-issue", isRecommended && routeGroupId + "-reason",
                    protectedGame && routeGroupId + "-scope"].filter(Boolean).join(" ") || undefined}
                  tabIndex={id === focusRoute ? 0 : -1}
                  disabled={protectedGame || !selectable.includes(id)}
                  title={issue ? t(issue) : undefined}
                  onClick={() => chooseRoute(id)}
                >
                  <span id={cardId + "-head"} className="route-card-head">
                    <strong>{t(title)}</strong>
                    <Check size={15} className="route-check" aria-hidden="true" />
                  </span>
                  <span id={cardId + "-tags"} className="route-card-tags">
                    {isRecommended && <span className="route-pill recommended">{t("推荐")}</span>}
                    {isInstalled && <span className="route-pill installed">{t("已安装")}</span>}
                    {needsNvidiaTag && <span className="route-tag warn">{t("需 N 卡")}</span>}
                    {!needsNvidiaTag && issue && <span className="route-tag warn">{t("不可用")}</span>}
                    {tags.map(tag => <span key={tag} className="route-tag">{t(tag)}</span>)}
                  </span>
                  {note && <span id={cardId + "-note"} className="route-card-note">{t(note)}</span>}
                </button>
              );
            })}
          </div>
          <div className="route-explanation" hidden={!chosen}>
            <Info size={15} aria-hidden="true" />
            <div className="route-descriptions">
              {choices.map(({id, cardId, summary, extra}) => (
                <p key={id} id={cardId + "-summary"} className="route-description" data-selected={id === activeRoute}>
                  {summary && t(summary)}
                  {extra.length > 0 && <span>{extra.map(tag => t(tag)).join(" · ")}</span>}
                </p>
              ))}
            </div>
          </div>
          {commonIssue && <p id={routeGroupId + "-issue"} className="error" role="alert">{t(commonIssue)}</p>}
          {exe?.installIssue && deploymentIssue && deploymentIssue !== commonIssue &&
            <p className="error" role="alert">{t(deploymentIssue)}</p>}
          {pendingRoute && chosen && <p className="route-change" role="status">{installed
            ? t("已安装 {0} → 待应用 {1}", [t(getRouteCardMeta(installed, target).title), t(chosen.title)])
            : t("此程序尚未安装 · 待应用 {0}", [t(chosen.title)])}</p>}
        </div>
        {protectedGame && <p className="footnote setup-wide">{t("官方启动器会校验游戏文件。主程序与实现方案固定；模型、加载器版本和补帧倍率可在下方调整。")}</p>}
        {!protectedGame && backend === "reshade" && target && (target.api === "dxgi" || (route === "feeder" && ["d3d8", "d3d9", "ddraw"].includes(target.api))) && target.apiLabel !== "DirectX 12" &&
          <label className="setup-field setup-wide"><span>{t("ReShade 加载文件")}</span>
            <Select label={t("ReShade 加载文件")} value={exe?.reshadeProxy || "dxgi"} options={[["dxgi", "dxgi.dll"], ["d3d11", "d3d11.dll"]]}
              onChange={value => void save(async () => {
                if (!exe) return;
                const result = await getBridge().setReshadeProxy(dir, exe.path, value);
                if (!result.ok) throw Error(result.message || result.code || t("保存失败"));
              })} />
          </label>}
        {!protectedGame && route === "optiscaler" &&
          <label className="setup-field setup-wide"><span>{t("OptiScaler 构建版本")}</span>
            <Select label={t("OptiScaler 构建版本")} value={builds?.current || ""} disabled={!builds}
              options={(builds?.builds || []).map(item => [item.version, item.cached === false ? t("{0} · 按需下载", [t(item.label)]) : t(item.label)])}
              onChange={value => void save(async () => {
                const current = await getBridge().setOptiscalerBuild(dir, value);
                if (!current) throw Error(t("保存失败"));
                if (currentSelection.current !== selection) return;
                if (selection?.optiSettings && selection.optiSettings.version!==current)
                  onChange({...selection,optiSettings:undefined});
                setBuilds(previous => previous ? { ...previous, current } : previous);
              })} />
          </label>}
        {!protectedGame && route==="optiscaler" && exe && builds && supportsOptiControls(builds.current) &&
          <OptiControls key={exe.path+"|"+builds.current} version={builds.current} api={target?.apiLabel}
            hardware={status?.hardware} windows={details.linux===false || (details.linux==null && /^Windows\b/i.test(status?.hardware?.os || ""))}
            message={message} host={ownsInstall && details.optiscaler?.installed ? details.optiscaler : undefined}
            draft={selection?.optiSettings?.version===builds.current ? selection.optiSettings.values : undefined}
            onChange={values=>{
              setPrefSaved(false);
              onChange({...selection,exePath:exe.path,route,
                optiSettings:Object.keys(values).length ? {version:builds.current,values} : undefined});
            }}/>}
      </div>
    </fieldset>
    <p className="setup-pref-note" data-saved={prefSaved || undefined} role={prefSaved ? "status" : undefined}>
      {t(prefSaved ? "偏好已保存，游戏文件将在应用时更新。" : "渲染 API 与加载项偏好会立即保存到管理器，游戏文件将在应用时更新。")}
    </p>
    {classicGpuIssue && <p className="error">{t(neuralGpuReason)}</p>}
    {!protectedGame && !selectable.length && available.length > 0 && !exe?.installIssue && !deploymentIssue &&
      <p className="error">{t("当前程序、图形 API 与显卡没有匹配的安装路线。")}</p>}
    {frameRoute && exe && <button disabled={busy || saving} onClick={()=>onViewFrameRoute({exePath:exe.path,route:frameRoute,explicitRoute:true})}>{t("查看 {0} 设置", [t(routes[frameRoute])])}</button>}
    {afmf && <div className="footnote">
      <p>{t("此显卡可在 AMD Software: Adrenalin Edition 中设置 AFMF 驱动补帧。")}
        {afmf === "afmf-fullscreen" && " " + t("RX 6000 系列需要独占全屏。")}</p>
      <button onClick={()=>void getBridge().openProject("amd-afmf").then(ok=>{if (!ok) message(t("无法打开项目链接"), "error");}).catch(e=>message(errorText(e), "error"))}>{t("查看 AMD 官方 AFMF 说明")}</button>
    </div>}
    <div className="setup-inspection">
      <div className="setup-status">
        <div className="setup-combo" aria-label={t("方案组合摘要")}>
          <div className="setup-combo-head">
            <span>{t("当前方案组合")}</span>
            <span className="setup-state-text" data-state={summary.overallState}>{summary.overallLabel}</span>
          </div>
          <dl className="setup-combo-grid">
            {summary.items.map(item => (
              <div className="setup-combo-item" key={item.label}>
                <dt>
                  <span>{item.label}</span>
                  {!singleState && item.stateLabel && <span className="setup-state-tag" data-state={item.state}>{item.stateLabel}</span>}
                </dt>
                <dd data-state={item.state}>
                  <span>{item.value}</span>
                  {item.diff && (
                    <small className="setup-combo-diff">
                      <span>{item.diff.before}</span>
                      <span className="setup-combo-arrow" aria-hidden="true">→</span>
                      <span className="setup-combo-after">{item.diff.after}</span>
                    </small>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>
        <dl className="setup-facts">
          {summary.sharedRuntime && (
            <div>
              <dt>{t("共享运行库")}</dt>
              <dd>{summary.sharedRuntime.summary}</dd>
            </div>
          )}
          <div><dt>{t("架构")}</dt><dd>{exe?.bitness ? `${exe.bitness}-bit` : t("未知")}</dd></div>
          {hasApiEvidence && <div>
            <dt>{t("渲染 API")}</dt>
            <dd className="setup-positive">
              <span>{summary.apiEvidence.label}</span>
              {summary.apiEvidence.evidence && (
                <span className="setup-version-note" data-copyable>{summary.apiEvidence.evidence}</span>
              )}
            </dd>
          </div>}
          {inspectedTarget && <div><dt>{t("已安装的后端")}</dt><dd>{installedBackend}</dd></div>}
          {inspectedTarget ? <div><dt>DLSS</dt><dd><span data-copyable={!!currentVersion}>{currentVersion || t("未检测到")}</span>
            {protectedGame ? <span className="setup-version-note">{t("保留游戏原版")}</span>
              : details.newDlss && details.newDlss !== currentVersion && selection && backend === "reshade"
                ? <><span className="setup-version-arrow">→</span><span className="setup-positive" data-copyable>{details.newDlss}</span></> : null}</dd></div>
            : <div><dt>DLSS</dt><dd>{t(exe?.hasNativeDlss === undefined ? "尚未检测" : exe.hasNativeDlss ? "检测到原生超分" : "未检测到原生超分")}</dd></div>}
          {inspectedTarget && <><div><dt>{t("神经渲染插件")}</dt><dd>{t(hasNeuralConsumer === undefined ? "尚未检测" : hasNeuralConsumer ? "已安装" : "未安装")}</dd></div>
          <div><dt>ReShade</dt><dd data-copyable={!!(details.reshade?.installed && details.reshade.version)}>{details.reshade?.installed ? details.reshade.version || t("已安装") : t("未安装")}</dd></div></>}
        </dl>
      </div>
      <div className="setup-evidence">
        {!protectedGame && target?.antiCheatWarning && <p className="footnote">RTX Encore：{t(installRoutes.encoreReason(target)!)}</p>}
        {!protectedGame && unavailableRoutes.length > 0 && (
          <details className="setup-unavailable-routes">
            <summary>
              <span>{t("其他路线不可用原因")}</span>
              <span>{t("{0} 项", [unavailableRoutes.length])}</span>
              <ChevronDown size={15} />
            </summary>
            <ul className="setup-unavailable-list">
              {unavailableRoutes.map(([label, reason]) => (
                <li key={label}>
                  <strong>{t(label)}</strong>
                  <span>{t(reason)}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {inspectedTarget && foreignInstalls.length > 0 && (
          <div className="warning-banner foreign-install-banner" role="status">
            <div>
              <strong>{t("外部工具记录提示")}</strong>
              {foreignInstalls.map((item) => (
                <p key={`${item.id}-${item.route || ""}`}>{formatForeignInstall(item)}</p>
              ))}
            </div>
          </div>
        )}
        {inspectedTarget && <details className="setup-files" open>
          <summary><span>{t("检测到的组件文件")}</span><span>{t("{0} 个", [files.length])}</span><ChevronDown size={15} /></summary>
          <div className="setup-file-list">
            {files.length ? files.map(file => <div className="setup-file" key={file.rel}>
              <code><PathText value={file.rel} /></code><span data-copyable={!!file.version && !file.featureMismatch}>{file.featureMismatch ? t("组件身份与文件名不符") : file.version || "—"}</span>
            </div>) : <p className="setup-empty">{t("未检测到组件文件")}</p>}
          </div>
        </details>}
      </div>
    </div>
    {!exe && selection ? <p className="error">{t("所选游戏程序已不在扫描列表中，请重新选择。")}</p>
      : !protectedGame && !available.length && <p className="error">{t("当前 API 或程序位数没有可用路线，可核对程序或手动指定 API。")}</p>}
  </section>;
}
