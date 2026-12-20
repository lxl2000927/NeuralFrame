import { useMemo, useState } from "react";
import { getBridge } from "../bridge";
import { Activity, ChevronDown, Download, ExternalLink } from "lucide-react";
import { displayGameName, errorText, gamePathKey, launcherLabel, sameExecutable } from "../domain";
import { Select } from "../components";
import { SlidingPill } from "../SlidingPill";
import { locale, t } from "../i18n";
import type { Game, GameExecutable } from "../types";
import type { Run } from "./Games";
import { useGameDetails, useInspectionRevision } from "./useGameInspection";
import { effective } from "../../../src/shared/rendering-api.js";
import { platformAllowsRoute, supportsPerformanceMonitor } from "../../../src/shared/install-routes.js";
import "./PerformanceMonitor.css";

type MonitorDraft = {mode?:number;corner?:number};
export type MonitorTarget = {dir:string; path:string};
type Props = {
  games:Game[]; dir:string; onGame:(dir:string)=>void;
  target:MonitorTarget | null; onTarget:(target:MonitorTarget)=>void;
  active:boolean; refreshToken:number; busy:boolean; run:Run;
};
export type MonitorControls = Omit<Props,"active" | "refreshToken">;

export function PerformanceMonitor({games,dir,onGame,target,onTarget,active,refreshToken,busy,run}:Props) {
  const language = locale();
  const gameOptions = useMemo<[string, string][]>(() => {
    const labels = games.map(game => {
      const title = displayGameName(game, language);
      return {title, platform:[title,t(launcherLabel(game.launcher))].filter(Boolean).join(" · ")};
    });
    const counts = new Map<string, number>();
    const platforms = new Map<string, number>();
    for (const {title,platform} of labels) {
      counts.set(title, (counts.get(title) || 0) + 1);
      platforms.set(platform, (platforms.get(platform) || 0) + 1);
    }
    return games.map((game, index) => {
      const {title,platform} = labels[index];
      return [game.dir, counts.get(title) === 1 ? title : platforms.get(platform) === 1 ? platform : platform + " · " + game.dir];
    });
  }, [games, language]);
  const [drafts,setDrafts] = useState<Record<string,MonitorDraft>>({});
  const [retry,setRetry] = useState(0);
  const [exportBits,setExportBits] = useState("");
  const [saving,setSaving] = useState(false);
  const [fileMessage,setFileMessage] = useState<{text:string;tone:"ok"|"error"} | null>(null);
  const revision = useInspectionRevision(dir);
  const read = useGameDetails(dir,active,retry + revision,refreshToken);
  const details = read?.value;
  const exes = details?.exes || [];
  const explicit = target?.dir === dir ? target.path : undefined;
  const exe = explicit ? exes.find(item=>sameExecutable(item.path,explicit)) :
    exes.find(item=>sameExecutable(item.rel,details?.installedExe,item.path)) || exes.find(item=>sameExecutable(item.path,details?.exePath)) || exes[0];
  const api = exe && effective(exe,exe.apiOverride || "auto");
  const previewOnly = !!exe && ((exe.launcherProtected ?? details?.launcherProtected) === true ||
    !!api && supportsPerformanceMonitor(api) && !platformAllowsRoute(!!details?.linux, api.api, "hud"));
  const draftKey = exe ? JSON.stringify([gamePathKey(dir),gamePathKey(exe.path),previewOnly]) : "";
  const changeDraft = (draft:MonitorDraft) => setDrafts(previous => {
    const next = {...previous};
    if (draft.mode === undefined && draft.corner === undefined) delete next[draftKey];
    else next[draftKey] = draft;
    return next;
  });
  let issue = read?.error || "";
  if (!dir) issue = "请先添加游戏。";
  else if (!issue) {
    if (!details) issue = "读取游戏配置…";
    else if (explicit && !exe) issue = "所选游戏程序已不在扫描列表中，请重新选择。";
    else if (!previewOnly) {
      if (!exe || !api || !supportsPerformanceMonitor(api)) issue = "当前程序或渲染 API 不支持 F7 性能监控。";
      else if (exe.installIssue) issue = exe.installIssue;
      else if (details.protonRequired) issue = "请在 Steam 中用 Proton 启动一次并确认兼容环境。";
      else if (details.installedExe && (!sameExecutable(details.installedExe,exe.rel,exe.path) || details.installedApi && details.installedApi !== api.api))
        issue = "请为当前已部署的游戏程序和渲染 API 配置性能监控。";
    }
  }
  const installed = !!exe?.performanceMonitor?.installed;
  const bits = exportBits || (exe?.bitness === 32 ? "32" : "64");
  const saveFile = async () => {
    setSaving(true);
    setFileMessage(null);
    try {
      const result = await getBridge().saveMonitorAddon(Number(bits));
      if (result.ok) setFileMessage({text:t("已保存 {0} 位 F7 插件。", [bits]),tone:"ok"});
      else if (!result.cancelled) setFileMessage({text:t(result.message || "保存失败"),tone:"error"});
    } catch (error) { setFileMessage({text:errorText(error),tone:"error"}); }
    finally { setSaving(false); }
  };
  return <section className="monitor-panel" aria-label={t("F7 性能监控")}>
    <header className="monitor-heading"><Activity aria-hidden="true" size={18}/><h2>{t("F7 性能监控")}</h2>
      {exe && !issue && <span className="monitor-installed" data-installed={!previewOnly && installed} data-preview={previewOnly || undefined}>{t(previewOnly ? "仅预览" : installed ? "已安装" : "未安装")}</span>}</header>
    <fieldset className="monitor-body" disabled={busy}>
      <div className="monitor-target">
        <label><span>{t("目标游戏")}</span><Select label={t("目标游戏")} value={dir} disabled={!games.length}
          options={gameOptions} onChange={onGame}/></label>
        {!!exes.length && <label><span>{t("可执行文件")}</span><Select label={t("可执行文件")} value={exe?.path || explicit || ""} disabled={!!exe && exes.length < 2}
          options={exes.map(item=>[item.path,item.rel])} onChange={path=>onTarget({dir,path})}/></label>}
      </div>
      {issue ? (read?.error
        ? <p className="error" role="alert">{t(issue)} <button type="button" onClick={()=>setRetry(v=>v+1)}>{t("重试")}</button></p>
        : <p className="monitor-issue" role="status">{t(issue)}</p>)
        : exe && <MonitorSettings key={draftKey} draft={drafts[draftKey] || {}} setDraft={changeDraft} exe={exe} dir={dir} run={previewOnly ? undefined : run}/>}
    </fieldset>
    <dl className="monitor-compat">
      <div>
        <dt>{t("依赖与联动")}</dt>
        <dd>{t("基于 ReShade（add-on 版）原生运行，无需 NeuralFrame 后台常驻；可独立部署，也可与 DLSS 5、补帧及 OptiScaler（LoadReshade）并存。")}</dd>
      </div>
      <div>
        <dt>{t("适用范围")}</dt>
        <dd>{t("支持 32/64 位 DX9–DX12、OpenGL、Vulkan（32 位 DX8/DDraw 经 dgVoodoo）；鸣潮独立加载器与 Proton Vulkan 仅支持预览。")}</dd>
      </div>
    </dl>
    <details className="monitor-export"><summary><Download size={15} aria-hidden="true"/>{t("导出插件文件")}<ChevronDown size={15} aria-hidden="true"/></summary><div className="monitor-files">
      <Select label={t("插件位数")} value={bits} options={[["64","64-bit"],["32","32-bit"]]} onChange={value=>{setExportBits(value);setFileMessage(null);}} disabled={saving}/>
      <button disabled={saving} onClick={()=>void saveFile()}><Download size={15}/>{t("保存 F7 插件文件")}</button>
      <button onClick={()=>void getBridge().openProject("f7Source").then(ok=>{if (!ok) setFileMessage({text:t("无法打开项目链接"),tone:"error"});}).catch(error=>setFileMessage({text:errorText(error),tone:"error"}))}>
        <ExternalLink size={14}/>{t("F7 面板源码")}</button>
      {fileMessage && <small role={fileMessage.tone === "error" ? "alert" : "status"} data-tone={fileMessage.tone}>{fileMessage.text}</small>}
    </div></details>
  </section>;
}

function MonitorSettings({exe,dir,run,draft,setDraft}:{exe:GameExecutable;dir:string;run?:Run;draft:MonitorDraft;setDraft:(value:MonitorDraft)=>void}) {
  const saved = run ? exe.performanceMonitor : undefined;
  const defaultMode = saved?.mode ?? (saved?.installed ? 0 : 1);
  const defaultCorner = saved?.corner ?? 1;
  const mode = draft.mode ?? defaultMode;
  const corner = draft.corner ?? defaultCorner;
  const changed = mode !== defaultMode || corner !== defaultCorner;
  const apply = async () => {
    if (!run) return;
    // Send only edited fields so an independent change from the Home menu survives.
    const patch = {...(!saved?.installed && {install:true as const}), ...(mode !== defaultMode && {mode}), ...(corner !== defaultCorner && {corner})};
    if (await run(token=>getBridge().enhancedApply(dir,{exePath:exe.path,apiOverride:exe.apiOverride || "auto",
      performanceMonitor:patch},token))) setDraft({});
  };
  return <div className="monitor-editor">
    <div className="monitor-controls-row">
      <fieldset className="monitor-modes"><legend>{t("监控显示模式")}</legend>
        <div>
          <SlidingPill activeSelector="input:checked" activeKey={String(mode)} dragAxis="horizontal"/>
          {["隐藏","精简","详细"].map((label,index)=><label key={label}>
            <input type="radio" name={`mode-${exe.path}`} checked={mode === index} onChange={()=>setDraft({...draft,mode:index === defaultMode ? undefined : index})}/>
            <span>{t(label)}</span>
          </label>)}
        </div>
      </fieldset>
      <fieldset className="monitor-modes monitor-position" data-hidden={mode === 0 || undefined}>
        <legend>{t("浮窗位置")}{mode === 0 && <small className="monitor-hidden-tag">· {t("浮窗已隐藏")}</small>}</legend>
        <div>
          <SlidingPill activeSelector="input:checked" activeKey={String(corner)} dragAxis="horizontal"/>
          {["左上","右上","左下","右下"].map((label,index)=><label key={label}>
            <input type="radio" name={`corner-${exe.path}`} checked={corner === index} onChange={()=>setDraft({...draft,corner:index === defaultCorner ? undefined : index})}/>
            <span>{t(label)}</span>
          </label>)}
        </div>
      </fieldset>
      {run && <button className="primary monitor-apply" disabled={saved?.installed && !changed} onClick={()=>void apply()}>{t(saved?.installed ? "预览监控设置" : "预览安装并应用设置")}</button>}
    </div>
    {run ? <p className="monitor-keys"><kbd>F7</kbd>{t("切换显示模式")}<kbd>Home</kbd>{t("调整浮窗位置")}</p>
      : <p className="monitor-issue">{t("当前路线仅支持预览 F7 显示模式和浮窗位置。")}</p>}
  </div>;
}
