import { ChevronRight, TriangleAlert } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { VersionPicker } from "../GlassControls";
import { Empty, Row } from "../components";
import { getBridge } from "../bridge";
import { errorText } from "../domain";
import { InstalledFiles, type PlannedFilePolicy } from "./InstalledFiles";
import { t } from "../i18n";
import type { EngineInfo, FileRow, Library, MessageFn } from "../types";
import { sameDigest, versionShortcuts } from "./fileTargets";
import {
  ENGINE_COMPONENTS,
  LATEST_OPTION_VALUE,
  OPTISCALER_COMPONENT,
  optionValueToPolicy,
  policiesEqual,
  policyToOptionValue,
  resolveEngineVersion,
  resolveOptiScalerVersion,
  resolveReplaceableVersion,
  type GameVersionPolicy,
  type PolicyOption,
  type ResolvedVersionState,
} from "../../../src/shared/game-version-policy.js";

type Package = Library["packages"][number];

export type RoutePolicyContext = {
  opti?: {
    installedVersion?: string | null;
    available: boolean;
    deployed: boolean;
  };
  mfg?: {
    current?: EngineInfo;
    available: boolean;
    deployedRoute?: string;
    xeMfg?: boolean;
    sceneFeed?: boolean;
    requireStreamline?: boolean;
  };
  encore?: {
    current?: EngineInfo;
    available: boolean;
    deployed: boolean;
  };
};

const isSpecialComponent = (component: string) =>
  ENGINE_COMPONENTS.includes(component as "encore" | "mfg-universal") || component === OPTISCALER_COMPONENT;

export function packageVersionLabel(pkg: Package) {
  const versions = [pkg.version, ...(pkg.compatibility.releaseVersions || [])];
  if (versions.length === 1) return pkg.version;
  return t("{0}（文件相同）", [versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).join(" / ")]);
}

function optionLabel(opt: PolicyOption): string {
  if (opt.kind === "package" && opt.pkg) {
    return [packageVersionLabel(opt.pkg), opt.source && t(opt.source)].filter(Boolean).join(" · ");
  }
  if (opt.kind === "optiscaler") {
    return [
      t(opt.label || opt.displayVersion || opt.version),
      opt.recommended ? t("推荐") : "",
      !opt.cached ? t("按需下载") : "",
    ].filter(Boolean).join(" · ");
  }
  return [
    opt.version,
    opt.recommended ? t("推荐") : "",
    !opt.cached ? t("按需下载") : "",
    opt.source && t(opt.source),
  ].filter(Boolean).join(" · ");
}

function dedupedOptionEntries(options: PolicyOption[]): [string, string][] {
  const raw = options.map(opt => [opt.optionValue, optionLabel(opt)] as [string, string]);
  const labels = new Set<string>();
  const duplicates = new Set<string>();
  for (const [, label] of raw) {
    if (labels.has(label)) duplicates.add(label);
    labels.add(label);
  }
  return raw.map(([id, label]) => [id, duplicates.has(label) ? `${label} · ${id.slice(0, 12)}` : label]);
}

function savedReplaceablePolicy(library: Library, component: string): GameVersionPolicy {
  const policies = library.profile?.policies || {};
  if (Object.hasOwn(policies, component)) return policies[component] || { mode: "recommended" };
  const legacyId = library.profile?.selected?.[component];
  return legacyId ? { mode: "pinned", packageId: legacyId } : { mode: "recommended" };
}

function effectiveReplaceablePolicy(library: Library, pending: Record<string, string>, component: string): GameVersionPolicy {
  if (Object.hasOwn(pending, component)) return optionValueToPolicy(component, pending[component]);
  return savedReplaceablePolicy(library, component);
}

function formatStatusHint(resolved: ResolvedVersionState, isPending: boolean, unavailableText: string): string {
  if (resolved.unavailable) return unavailableText;
  const installedText = resolved.installed.label || t("未安装");
  let plannedText: string;
  if (resolved.mode === "recommended") {
    plannedText = resolved.planned
      ? `${resolved.planned.displayVersion || resolved.planned.version}（${t("推荐")}${!resolved.planned.cached ? ` · ${t("按需下载")}` : ""}）`
      : t("跟随推荐组合");
  } else if (resolved.planned) {
    const ver = resolved.planned.displayVersion || resolved.planned.version;
    const tags = [
      resolved.mode === "latest" ? t("最新兼容") : "",
      !resolved.planned.cached ? t("按需下载") : "",
    ].filter(Boolean);
    plannedText = tags.length ? `${ver}（${tags.join(" · ")}）` : ver;
  } else {
    plannedText = t("跟随推荐组合");
  }

  let updateText = "";
  if (resolved.hasChange && resolved.planned) {
    const targetVer = resolved.planned.displayVersion || resolved.planned.version;
    updateText = resolved.hasUpdate ? t("可更新至 {0}", [targetVer]) : t("待切换至 {0}", [targetVer]);
  } else if (resolved.availableUpdate) {
    const availVer = resolved.availableUpdate.displayVersion || resolved.availableUpdate.version;
    updateText = t("有更新 {0}", [availVer]);
  } else if (resolved.installed.present) {
    updateText = resolved.alreadyInstalled ? t("已是当前目标") : "";
  }
  const parts = [
    resolved.mode === "pinned" ? t("固定版本") : "",
    resolved.installed.present ? t("已装 {0}", [installedText]) : installedText,
    `${t("拟用")} ${plannedText}`,
    updateText,
    isPending ? t("待应用") : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

function allReplaceableComponents(library: Library, rows: FileRow[], pending: Record<string, string>, gpuSm?: string | null, nvidiaPresent?: boolean | null) {
  const saved = library.profile?.selected || {};
  const savedPolicies = library.profile?.policies || {};
  const keys = new Set<string>();
  for (const pkg of library.packages) if (!isSpecialComponent(pkg.component)) keys.add(pkg.component);
  for (const pack of library.runtimePacks) if (!isSpecialComponent(pack.component)) keys.add(pack.component);
  for (const c of library.updates?.candidates || []) if (!isSpecialComponent(c.component)) keys.add(c.component);
  const eligibleComponents: string[] = [];
  for (const component of keys) {
    const resolved = resolveReplaceableVersion({ component, policy: { mode: "recommended" }, library, rows, gpuSm, nvidiaPresent });
    if (resolved.options.length > 0) eligibleComponents.push(component);
  }
  return new Set([
    ...eligibleComponents,
    ...Object.keys(saved).filter(k => !isSpecialComponent(k)),
    ...Object.keys(savedPolicies).filter(k => !isSpecialComponent(k)),
    ...Object.keys(pending).filter(k => !isSpecialComponent(k)),
  ]);
}

export function canPreviewComponentSelection(
  library: Library | null | undefined,
  rows: FileRow[] | undefined,
  selection: Record<string, string>,
  gpuSm?: string | null,
  nvidiaPresent?: boolean | null,
  pending: Record<string, string> = {},
  preset = false,
) {
  if (!library || !rows) return false;
  const saved = library.profile?.selected || {};
  const savedPolicies = library.profile?.policies || {};
  const activeComponents = new Set(preset ? Object.keys(pending).filter(k => !isSpecialComponent(k)) : [
    ...Object.keys(saved).filter(k => !isSpecialComponent(k)),
    ...Object.keys(savedPolicies).filter(k => !isSpecialComponent(k)),
    ...Object.keys(selection).filter(k => !isSpecialComponent(k)),
    ...Object.keys(pending).filter(k => !isSpecialComponent(k)),
  ]);
  let hasActionable = preset ? activeComponents.size > 0 :
    Object.keys(saved).length > 0 || Object.keys(pending).length > 0 || Object.keys(selection).length > 0;
  for (const component of activeComponents) {
    const policy = Object.hasOwn(pending, component)
      ? optionValueToPolicy(component, pending[component])
      : Object.hasOwn(savedPolicies, component) || !Object.hasOwn(selection, component)
        ? savedReplaceablePolicy(library, component)
        : optionValueToPolicy(component, selection[component]);
    const resolved = resolveReplaceableVersion({ component, policy, library, rows, gpuSm, nvidiaPresent });
    if (resolved.unavailable) return false;
    if (resolved.mode !== "recommended" || saved[component]) hasActionable = true;
  }
  return hasActionable;
}

export function GameComponentVersions({
  dir, message, library, rows, pending, combination, gpuSm, nvidiaPresent,
  manageNeuralInGraphics = false, focusFixedModel, onOpenGraphics, busy, onChange, onBrowse,
  routePolicy, preset = false, onPolicySaved, onPreviewOptiScaler, onPreviewEngine,
}: {
  dir: string; message: MessageFn;
  library: Library; rows: FileRow[]; pending: Record<string, string>;
  combination: string[]; gpuSm?: string | null; nvidiaPresent?: boolean | null; manageNeuralInGraphics?: boolean;
  focusFixedModel?: boolean; onOpenGraphics?: () => void; busy: boolean;
  onChange: (pending: Record<string, string>) => void;
  onBrowse: () => void;
  routePolicy?: RoutePolicyContext;
  preset?: boolean;
  onPolicySaved?: () => void;
  onPreviewOptiScaler?: () => void;
  onPreviewEngine?: (component: "encore" | "mfg-universal", optionValue: string) => void;
}) {
  const saved = library.profile?.selected || {};
  const savedPolicies = library.profile?.policies || {};
  const choices = useRef<HTMLDetailsElement>(null);
  const focused = useRef(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const currentPending = useRef<typeof pending | null>(pending);
  useLayoutEffect(() => {
    currentPending.current = pending;
    return () => { currentPending.current = null; };
  }, [pending]);

  const withdrawn = library.updates?.withdrawn?.filter(row => saved[row.component] === row.packageId ||
    library.packages.find(pkg => pkg.id === row.packageId)?.files?.some(file =>
      rows.some(installed => installed.present && installed.name.toLowerCase() === file.rel.toLowerCase() && sameDigest(installed.sha256, file.sha256)))) || [];

  const savedDlssNrPolicy = savedReplaceablePolicy(library, "dlss-nr");
  const hideNeuralDropdown = Boolean(!focusFixedModel && manageNeuralInGraphics &&
    !saved["dlss-nr"] && savedDlssNrPolicy.mode === "recommended" && !Object.hasOwn(pending, "dlss-nr"));

  const candidateComponents = allReplaceableComponents(library, rows, pending, gpuSm, nvidiaPresent);
  if (focusFixedModel) candidateComponents.add("dlss-nr");
  const replaceableList = [...candidateComponents].filter(id => !(hideNeuralDropdown && id === "dlss-nr"));

  const resolvedMap = new Map<string, ResolvedVersionState>();
  const resolvedCachedSelection: Record<string, string> = {};
  const plannedPoliciesForFiles: Record<string, PlannedFilePolicy> = {};
  for (const id of candidateComponents) {
    const policy = effectiveReplaceablePolicy(library, pending, id);
    const resolved = resolveReplaceableVersion({ component: id, policy, library, rows, gpuSm, nvidiaPresent });
    resolvedMap.set(id, resolved);
    const isPending = Object.hasOwn(pending, id);
    if (resolved.mode !== "recommended" && resolved.planned) {
      if (resolved.planned.cached && resolved.planned.packageId) {
        resolvedCachedSelection[id] = resolved.planned.packageId;
      } else {
        plannedPoliciesForFiles[id] = {
          version: resolved.planned.version,
          option: resolved.planned,
          cached: false,
          pending: isPending,
          clearing: false,
          mode: resolved.mode,
          alreadyInstalled: resolved.alreadyInstalled,
        };
      }
    } else if (resolved.mode === "recommended" && (saved[id] || isPending && savedReplaceablePolicy(library, id).mode !== "recommended")) {
      plannedPoliciesForFiles[id] = {
        version: "",
        cached: true,
        pending: true,
        clearing: true,
        mode: "recommended",
      };
    }
  }
  const hasEligibleNeural = (resolvedMap.get("dlss-nr")?.options.length || 0) > 0;

  const activeReplaceableCount = replaceableList.filter(id => {
    const r = resolvedMap.get(id);
    return r && r.mode !== "recommended";
  }).length;
  const pendingCount = Object.keys(pending).length;
  const replaceableUpdateCount = replaceableList.filter(id => {
    const r = resolvedMap.get(id);
    return Boolean(r && (r.hasChange || r.availableUpdate));
  }).length;

  function setReplaceablePolicy(component: string, nextPolicy: GameVersionPolicy) {
    const savedPolicy = savedReplaceablePolicy(library, component);
    const next = { ...pending };
    if (policiesEqual(nextPolicy, savedPolicy)) {
      delete next[component];
    } else {
      next[component] = policyToOptionValue(component, nextPolicy);
    }
    onChange(next);
  }

  async function persistPolicyPatch(patch: Record<string, GameVersionPolicy | null>, clearPending = false) {
    if (busy || savingPolicy) return;
    setSavingPolicy(true);
    try {
      const res = await getBridge().librarySavePolicies(dir, patch);
      if (!res.ok) throw Error(res.message || t("保存失败"));
      if (!currentPending.current) return;
      if (clearPending && currentPending.current === pending) onChange({});
      message(t("版本策略已保存，游戏文件将在应用时更新。"), "ok");
      onPolicySaved?.();
    } catch (e) {
      if (currentPending.current) message(errorText(e), "error");
    } finally {
      if (currentPending.current) setSavingPolicy(false);
    }
  }

  function savePendingReplaceablePolicies() {
    const patch: Record<string, GameVersionPolicy | null> = {};
    for (const [component, value] of Object.entries(pending)) {
      if (isSpecialComponent(component)) continue;
      const policy = optionValueToPolicy(component, value);
      patch[component] = policy;
    }
    if (!Object.keys(patch).length) return;
    void persistPolicyPatch(patch, true);
  }

  const focusVersion = useCallback((component: string) => {
    const details = choices.current;
    const label = t(library.definitions[component]?.name || component);
    const control = details?.querySelector<HTMLElement>(
      `input[role="combobox"][aria-label="${CSS.escape(label)}"]`,
    );
    if (!details || !control) return false;
    details.open = true;
    if ((control as HTMLInputElement).disabled) {
      const row = control.closest<HTMLElement>(".setting-row");
      if (!row) return false;
      row.tabIndex = -1;
      row.focus();
    } else control.focus();
    return true;
  }, [library.definitions]);

  useLayoutEffect(() => {
    if (focusFixedModel && !focused.current && !busy) focused.current = focusVersion("dlss-nr");
  }, [focusFixedModel, busy, focusVersion]);

  function openVersion(component: string) {
    if (busy) return;
    if (component === "dlss-nr" && hideNeuralDropdown) onOpenGraphics?.();
    else focusVersion(component);
  }

  const shortcut = versionShortcuts([...resolvedMap.values()].flatMap(state => state.options));

  // Resolve Engine & OptiScaler version policies
  const optiPolicy = savedPolicies[OPTISCALER_COMPONENT] || { mode: "recommended" as const };
  const optiResolved = resolveOptiScalerVersion({
    policy: optiPolicy,
    builds: library.optiscalerBuilds || [],
    installedVersion: routePolicy?.opti?.installedVersion || null,
    defaultVersion: library.defaultOptiVersion || "0.2.0-patch1",
  });
  const showOpti = Boolean(
    (library.optiscalerBuilds?.length || 0) > 0 &&
    (routePolicy?.opti?.available || routePolicy?.opti?.deployed || optiPolicy.mode !== "recommended"),
  );

  const mfgPolicy = savedPolicies["mfg-universal"] || { mode: "recommended" as const };
  const mfgResolved = resolveEngineVersion({
    component: "mfg-universal",
    policy: mfgPolicy,
    library,
    current: routePolicy?.mfg?.current,
    xeMfg: routePolicy?.mfg?.xeMfg,
    sceneFeed: routePolicy?.mfg?.sceneFeed,
    requireStreamline: routePolicy?.mfg?.requireStreamline,
  });
  const showMfg = Boolean(
    routePolicy?.mfg?.available || routePolicy?.mfg?.deployedRoute || mfgPolicy.mode !== "recommended",
  );

  const encorePolicy = savedPolicies.encore || { mode: "recommended" as const };
  const encoreResolved = resolveEngineVersion({
    component: "encore",
    policy: encorePolicy,
    library,
    current: routePolicy?.encore?.current,
  });
  const showEncore = Boolean(
    routePolicy?.encore?.available || routePolicy?.encore?.deployed || encorePolicy.mode !== "recommended",
  );

  const engineAndOptiRows: {
    key: "optiscaler" | "mfg-universal" | "encore";
    label: string;
    resolved: ResolvedVersionState;
    deployed: boolean;
    sceneFeedNote?: boolean;
    onPreview?: () => void;
  }[] = [];

  if (showOpti) {
    engineAndOptiRows.push({
      key: "optiscaler",
      label: t("OptiScaler"),
      resolved: optiResolved,
      deployed: Boolean(routePolicy?.opti?.deployed),
      onPreview: routePolicy?.opti?.deployed ? onPreviewOptiScaler : undefined,
    });
  }
  if (showMfg) {
    engineAndOptiRows.push({
      key: "mfg-universal",
      label: t(library.definitions["mfg-universal"]?.name || "MFG Unlocker 引擎"),
      resolved: mfgResolved,
      deployed: Boolean(routePolicy?.mfg?.deployedRoute),
      sceneFeedNote: Boolean(routePolicy?.mfg?.sceneFeed && !mfgResolved.recommended),
      onPreview: routePolicy?.mfg?.deployedRoute && onPreviewEngine
        ? () => {
            const val = mfgResolved.mode === "recommended"
              ? ""
              : mfgResolved.mode === "latest"
                ? LATEST_OPTION_VALUE
                : policyToOptionValue("mfg-universal", mfgResolved.policy);
            onPreviewEngine("mfg-universal", val);
          }
        : undefined,
    });
  }
  if (showEncore) {
    engineAndOptiRows.push({
      key: "encore",
      label: t(library.definitions.encore?.name || "RTX Encore 引擎"),
      resolved: encoreResolved,
      deployed: Boolean(routePolicy?.encore?.deployed),
      onPreview: routePolicy?.encore?.deployed && onPreviewEngine
        ? () => {
            const val = encoreResolved.mode === "recommended"
              ? ""
              : encoreResolved.mode === "latest"
                ? LATEST_OPTION_VALUE
                : policyToOptionValue("encore", encoreResolved.policy);
            onPreviewEngine("encore", val);
          }
        : undefined,
    });
  }

  const customEngineCount = engineAndOptiRows.filter(row => row.resolved.mode !== "recommended").length;
  const engineUpdateCount = engineAndOptiRows.filter(row => row.resolved.hasChange || row.resolved.availableUpdate).length;

  const files = rows.length ? (
    <InstalledFiles key={dir} dir={dir} rows={rows} library={library} busy={busy}
      selection={resolvedCachedSelection} pending={pending} saved={saved}
      plannedPolicies={plannedPoliciesForFiles} message={message}
      versionFor={shortcut} modelInGraphics={hideNeuralDropdown} onVersion={openVersion} />
  ) : <Empty>{t("尚未安装受管理的组件。")}</Empty>;

  const modelLink = hideNeuralDropdown && hasEligibleNeural && onOpenGraphics && (
    <div className="inline-actions">
      <span className="muted">{t("DLSS 神经渲染模型请在「画质与补帧」中统一选择。")}</span>
      <button type="button" disabled={busy} onClick={onOpenGraphics}>{t("前往画质与补帧")}</button>
    </div>
  );

  function versionEntries(state: ResolvedVersionState, defaultLabel: string): [string, string][] {
    const entries: [string, string][] = [["", defaultLabel]];
    if (state.latestCompatible || state.mode === "latest") entries.push([LATEST_OPTION_VALUE, t("跟随最新兼容")]);
    return entries.concat(dedupedOptionEntries(state.options.filter(option => !option.withdrawn)));
  }

  const controlsDisabled = busy || savingPolicy;

  return (
    <>
      {files}
      {(replaceableList.length > 0 || withdrawn.length > 0 || modelLink) && (
        <section className="game-version-settings" aria-label={t("组件版本设置")}>
          {withdrawn.map(row => (
            <div className="warning-banner" role="note" key={row.provider + row.tag + row.packageId}>
              <TriangleAlert size={16} aria-hidden="true" />
              <div className="inline-actions">
                <span>{t("{0} {1} 已退出上游正式发布列表。当前游戏版本已保留。", [t(library.definitions[row.component]?.name || row.component), row.tag])}</span>
                {(resolvedMap.get(row.component)?.options.some(opt => opt.packageId !== row.packageId)) && (
                  <button type="button" disabled={busy} onClick={() => openVersion(row.component)}>{t("选择其他版本")}</button>
                )}
              </div>
            </div>
          ))}
          {(replaceableList.length > 0) ? (
            <details className="advanced game-version-overrides" ref={choices}>
              <summary>
                <ChevronRight size={16} />
                <span>{t("自定义组件版本")}</span>
                <small key={`${pendingCount}-${activeReplaceableCount}-${replaceableUpdateCount}`}
                  className={pendingCount ? "num-flash" : undefined}
                  data-dirty={(pendingCount > 0 || replaceableUpdateCount > 0) || undefined}>
                  {pendingCount ? t("待应用 {0} 项", [pendingCount])
                    : activeReplaceableCount ? t("已配置 {0} 项", [activeReplaceableCount])
                      : replaceableUpdateCount ? t("有更新 {0} 项", [replaceableUpdateCount])
                        : t("跟随推荐组合")}
                </small>
              </summary>
              {combination.length > 0 && (
                <p className="combination-baseline">
                  <span>{t("当前推荐组合基准")} · </span>
                  <strong data-copyable>{combination.join(" · ")}</strong>
                </p>
              )}
              <p className="muted">{t("跟随推荐组合、跟随最新兼容，或直接选择一个版本来固定。仅保存策略不会改动游戏文件。未缓存的版本需确认下载并通过核验后才能预览。")}</p>
              {replaceableList.map(id => {
                const resolved = resolvedMap.get(id)!;
                const name = t(library.definitions[id]?.name || id);
                const isPending = Object.hasOwn(pending, id);
                const mode = resolved.mode;
                const pinValue = mode === "pinned" && resolved.planned ? resolved.planned.optionValue : policyToOptionValue(id, resolved.policy);
                const pinOptions = versionEntries(resolved, t("跟随推荐组合"));
                if (mode === "pinned" && pinValue && !pinOptions.some(([optId]) => optId === pinValue)) {
                  const cachedVer = library.packages.find(pkg => pkg.id === pinValue)?.version || resolved.policy.version;
                  pinOptions.push([pinValue, cachedVer ? t("{0}（当前不可用）", [cachedVer]) : t("原指定版本已不可用")]);
                }
                const hint = formatStatusHint(resolved, isPending, t("文件或适用条件已变化，请重新选择。"));
                return (
                  <Row key={id} label={name} hint={hint} copyHint={!resolved.unavailable && resolved.installed.present}>
                    <VersionPicker label={name} value={pinValue} options={pinOptions}
                      disabled={controlsDisabled || pinOptions.length === 1}
                      unavailable={resolved.unavailable ? pinValue : undefined}
                      change={nextVal => setReplaceablePolicy(id, optionValueToPolicy(id, nextVal))} />
                  </Row>
                );
              })}
              {modelLink}
              <div className="inline-actions">
                <button type="button" disabled={controlsDisabled} onClick={onBrowse}>{t("打开组件库")}</button>
                {!preset && pendingCount > 0 && (
                  <button type="button" disabled={controlsDisabled} onClick={savePendingReplaceablePolicies}>
                    {t("仅保存策略")}
                  </button>
                )}
                {(activeReplaceableCount > 0 || Object.keys(saved).length > 0) && (
                  <button type="button" disabled={controlsDisabled} onClick={() => {
                    const reset: Record<string, string> = {};
                    for (const id of replaceableList) {
                      const savedP = savedReplaceablePolicy(library, id);
                      if (savedP.mode !== "recommended" || saved[id]) reset[id] = "";
                    }
                    onChange(reset);
                  }}>{t("全部跟随推荐")}</button>
                )}
              </div>
            </details>
          ) : modelLink}
        </section>
      )}

      {engineAndOptiRows.length > 0 && (
        <section className="game-version-settings" aria-label={t("引擎与 OptiScaler 版本策略")}>
          <details className="advanced engine-version-policies" open={customEngineCount > 0 || engineUpdateCount > 0 || undefined}>
            <summary>
              <ChevronRight size={16} />
              <span>{t("引擎与 OptiScaler 版本策略")}</span>
              <small data-dirty={(customEngineCount > 0 || engineUpdateCount > 0) || undefined}>
                {engineUpdateCount ? t("可更新 {0} 项", [engineUpdateCount])
                  : customEngineCount ? t("已配置 {0} 项", [customEngineCount])
                    : t("跟随推荐")}
              </small>
            </summary>
            <p className="muted">{t("选择会自动保存到当前游戏配置，不会在后台修改游戏文件。未缓存的受支持版本将在点击预览后按需下载并核验。")}</p>
            {engineAndOptiRows.map(({ key, label, resolved, deployed, sceneFeedNote, onPreview }) => {
              const mode = resolved.mode;
              const pinValue = mode === "pinned" && resolved.planned ? resolved.planned.optionValue : policyToOptionValue(key, resolved.policy);
              const pinOptions = versionEntries(resolved, t("跟随推荐"));
              if (mode === "pinned" && pinValue && !pinOptions.some(([optId]) => optId === pinValue)) {
                pinOptions.push([pinValue, resolved.policy.version ? t("{0}（当前不可用）", [resolved.policy.version]) : t("原指定版本已不可用")]);
              }
              const baseHint = formatStatusHint(
                resolved,
                false,
                t("所选版本当前不可用，请重新选择或切回「跟随推荐」。"),
              );
              const extraNote = sceneFeedNote && mode === "recommended"
                ? t("当前路线需要支持场景输入的版本，可选择「跟随最新兼容」。")
                : !deployed && mode !== "recommended"
                  ? t("切换到对应路线应用时生效")
                  : "";
              const hint = [baseHint, extraNote].filter(Boolean).join(" · ");

              const canPreviewRow = Boolean(!library.inventory?.lock && deployed && onPreview && resolved.planned && !resolved.unavailable && resolved.hasChange);

              return (
                <Row key={key} label={label} hint={hint} copyHint={!resolved.unavailable && resolved.installed.present}>
                  <div className="version-policy-controls">
                    <VersionPicker label={label} value={pinValue} options={pinOptions}
                      disabled={controlsDisabled || pinOptions.length === 1}
                      unavailable={resolved.unavailable ? pinValue : undefined}
                      change={nextVal => {
                        const matched = resolved.options.find(opt => opt.optionValue === nextVal);
                        const policy = optionValueToPolicy(key, nextVal, { version: matched?.displayVersion || matched?.version });
                        void persistPolicyPatch({ [key]: policy });
                      }} />
                    {deployed && onPreview && (
                      <button
                        type="button"
                        aria-label={t("预览 {0} 版本变更", [label])}
                        className={canPreviewRow ? "primary" : undefined}
                        disabled={controlsDisabled || !canPreviewRow}
                        title={resolved.needsDownload ? t("预览前将按需下载并核验所需缓存") : undefined}
                        onClick={onPreview}
                      >
                        {t("预览版本变更")}
                      </button>
                    )}
                  </div>
                </Row>
              );
            })}
            {customEngineCount > 0 && (
              <div className="inline-actions">
                <button
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() => {
                    const patch: Record<string, GameVersionPolicy> = {};
                    for (const row of engineAndOptiRows) {
                      if (row.resolved.mode !== "recommended") patch[row.key] = { mode: "recommended" };
                    }
                    void persistPolicyPatch(patch);
                  }}
                >
                  {t("引擎与 OptiScaler 全部跟随推荐")}
                </button>
              </div>
            )}
          </details>
        </section>
      )}
    </>
  );
}
