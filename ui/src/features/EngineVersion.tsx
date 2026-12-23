import { useEffect, useState, type ReactNode } from "react";
import { Select } from "../components";
import { getBridge } from "../bridge";
import { errorText } from "../domain";
import { t } from "../i18n";
import type { EngineInfo, Library } from "../types";
import { collectEngineOptions, resolveEngineVersion } from "../../../src/shared/game-version-policy.js";

// The picker needs local packages, runtime packs and the latest engine
// releases. Leave cache statistics and the full catalog to the library.
export function useEngineLibrary(enabled:boolean, revision:number) {
  const [data,setData] = useState<Library>();
  const [error,setError] = useState("");
  const [retry,setRetry] = useState(0);
  useEffect(()=>{
    if (!enabled) return;
    let live = true;
    void getBridge().libraryComponents(undefined, "engines").then(result=>{
      if (!live) return;
      if (!result.ok) throw Error(result.message || t("读取组件失败"));
      setData(result); setError("");
    }).catch(e=>{
      if (live) { setData(undefined); setError(errorText(e)); }
    });
    return ()=>{live=false;};
  },[enabled,revision,retry]);
  return {data,error,retry:()=>setRetry(v=>v+1)};
}

export function selectedEngine(library:Library|undefined, component:string, selection:string|undefined, current?:EngineInfo) {
  if (selection === undefined && current?.version) return current;
  if (!library) return undefined;
  const unavailable:EngineInfo = {verified:false, compatible:false, reason:"所选组件已不可用，请重新选择"};
  if (selection) return selectableEngines(library,component).find(p => p.id === selection)?.engine || unavailable;
  const policy = selection === undefined && library.profile?.policies?.[component];
  if (policy && policy.mode !== "recommended") {
    return resolveEngineVersion({component, policy, library}).planned?.engine as EngineInfo | undefined || unavailable;
  }
  return library.runtimePacks.find(p=>p.component===component && p.engine?.recommended)?.engine;
}

export function selectableEngines(library:Library|undefined, component:string, xeMfg=false, sceneFeed=false, requireStreamline=false) {
  if (!library) return [];
  return collectEngineOptions({component, library, xeMfg, sceneFeed, requireStreamline})
    .filter(option => !option.withdrawn && !option.prerelease && !option.stale)
    .map(option => ({id:option.optionValue, version:option.version, source:option.source, cached:option.cached,
      engine:option.engine as EngineInfo | undefined}));
}

export function EngineVersion({component,library,current,value,onChange,onBrowse,error,onRetry,xeMfg=false,sceneFeed=false,requireStreamline=false,children}: {
  component:string; library?:Library; current?:EngineInfo; value?:string;
  onChange:(value:string|undefined)=>void; onBrowse:()=>void; error?:string; onRetry:()=>void; xeMfg?:boolean; sceneFeed?:boolean; requireStreamline?:boolean; children?:ReactNode;
}) {
  const recommendation = library?.runtimePacks.find(p=>p.component===component && p.engine?.recommended);
  const selected = selectedEngine(library,component,value,current);
  const latest = library?.updates?.candidates.find(c=>c.component===component && !c.stale);
  const saved = library?.profile?.policies?.[component];
  const firstTarget = !current?.version && !sceneFeed && saved && saved.mode !== "recommended"
    ? selectedEngine(library,component,undefined) : undefined;
  const options = [
    ["__keep__",current?.version ? t("保留已安装版本 {0}",[current.version]) : sceneFeed
      ? t(requireStreamline ? "请选择已核验的完整包" : "请选择支持场景输入的版本")
      : firstTarget ? firstTarget.version ? t("首次安装按版本策略使用 {0}",[firstTarget.version]) : t("所选组件已不可用，请重新选择")
        : t("首次安装使用推荐版本")],
    ...(!sceneFeed ? [["",t("使用推荐版本 {0}",[recommendation?.version || "—"])]] : []),
    ...selectableEngines(library,component,xeMfg,sceneFeed,requireStreamline)
      .map(p=>[p.id,[p.engine?.version || p.version, p.engine?.recommended ? t("推荐") : t("已验证"),
        !p.cached && t("按需下载"), p.source].filter(Boolean).join(" · ")]),
  ];
  if (value && !options.some(([id])=>id===value)) options.push([value,t("所选组件已不可用，请重新选择")]);
  return <section className="module-field engine-version" aria-label={t("引擎版本")}>
    <span>{t("引擎版本")}</span>
    <Select label={t(component==='encore' ? "Encore 引擎版本" : sceneFeed ? "MFG 场景输入引擎版本" : xeMfg ? "XeMFG 引擎版本" : "鸣潮独立加载器版本")}
      value={value === undefined ? "__keep__" : value} options={options} onChange={v=>onChange(v==='__keep__'?undefined:v)}/>
    {(!sceneFeed || current?.version) && (
      <p className="footnote" data-copyable={!!(current?.version || recommendation?.version || selected?.version)}>
        {sceneFeed ? t("已安装版本 {0}",[current?.version || "—"]) : t("已安装：{0} · 推荐：{1}",[current?.version || t("未安装"),recommendation?.version || "—"])}
        {value !== undefined && selected?.version ? ` · ${t("待应用：{0}",[selected.version])}` : ""}
      </p>
    )}
    {library?.updates && (
      <p className="footnote" data-copyable={!!(latest?.engine?.version || latest?.tag)}>{t("上游最新（上次检查）：{0}",[latest?.engine?.version || latest?.tag || t("尚未检查")])}</p>
    )}
    <p className="footnote">{t(sceneFeed
      ? requireStreamline
        ? "RTX 场景输入需要完整的 RTXMFG-Streamline 配套文件。仅含 MFGUnlocker.dll 的包可用于常规路线或 AMD、Intel 显卡。"
        : "这里只显示组件库中已核验、支持场景输入的版本。请手动选择。"
      : "可选择已通过核验的版本。未缓存的版本需确认下载。仅调整参数会保留已安装的引擎。")}</p>
    {children}
    {error && <p className="error" role="alert">{error} <button onClick={onRetry}>{t("重试")}</button></p>}
    <button onClick={onBrowse}>{t("管理引擎版本与更新")}</button>
  </section>;
}
