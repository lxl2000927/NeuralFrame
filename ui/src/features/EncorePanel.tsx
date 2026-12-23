import { Checkbox, Select } from "../components";
import { t } from "../i18n";
import { modelArchitectureLimit, neuralModeForModel, recommendedNeuralModelId } from "../domain";
import type { ReactNode } from "react";
import type { EncoreSettings, Status, EngineInfo } from "../types";
import { frameModeLabel } from "./PendingSetting";
import { PendingFieldFeedback } from "./PendingFieldFeedback";
import { describeEncoreFieldChange } from "./graphicsPanelHelpers";
import * as spatial from "../../../src/shared/encore-spatial.js";
import * as runtimes from "../../../src/shared/encore-runtimes.js";

export const defaultEncore: EncoreSettings = {mfgMode:"off",neuralMode:"off",neuralModelId:"310.8.SF-v2",
  upscaling:"off",motion:"game",nrResolution:"custom",nrScale:75,nrPasses:1};
const spatialEngines = [['mwsr','MWSR'],['nis','NVIDIA Image Scaling (NIS)'],['fsr1','AMD FSR 1']];
const isSpatial = (engine:string) => spatial.engines.includes(engine);
const validNrScale = (scale:number) => Number.isInteger(scale) && scale >= 33 && scale <= 100;

function encoreModels(neural:Status["neural"]) {
  const models = [...(neural?.availableModels || [])];
  const installed = neural?.currentModel;
  if (installed && !models.some(item=>item.id===installed.id)) models.push(installed);
  return models;
}

export function encoreSettingsIssue(value:EncoreSettings,status:Status,hasNativeDlss?:boolean,engine?:EngineInfo,baseline?:EncoreSettings):string | null {
  const runtimeIssue = runtimes.issue(value);
  if (runtimeIssue) return runtimeIssue;
  if (hasNativeDlss && value.upscaling !== 'off') return "游戏已有原生 DLSS，请先关闭附加超分。";
  if ((!['off','dlss'].includes(value.upscaling) && !isSpatial(value.upscaling)) || !['off','x2','x3','x4','x5','x6'].includes(value.mfgMode))
    return "当前配置使用了未适配的引擎或补帧模式，请重新选择。";
  if (!['game','encore','shader','quality','fast'].includes(value.motion)) return "Encore 参数包含尚未适配的值，请重新选择。";
  if (engine?.compatible === false) return engine.reason || "所选引擎版本未验证，请选择推荐版本或其他已验证版本。";
  const switchingEngine = !!status.encore?.installed && !!engine?.version && status.encore.version !== engine.version;
  const spatialError = spatial.settingsIssue(value,!!engine?.capabilities?.spatialUpscaling,baseline,switchingEngine);
  if (spatialError) return spatialError;
  const scaleChanged = value.dlssRenderScale !== baseline?.dlssRenderScale || value.dlssCustomScale !== baseline?.dlssCustomScale;
  if (hasNativeDlss !== false && (scaleChanged || switchingEngine) && value.dlssRenderScale === 'custom' && (!Number.isInteger(value.dlssCustomScale) ||
      Number(value.dlssCustomScale) < (engine?.capabilities?.dlssCustomScaleMin || 50) || Number(value.dlssCustomScale) > 100))
    return "DLSS 自定义比例超出所选引擎支持范围。";
  for (const key of ['nrPass1Placement','nrPass2Placement','nrPass3Placement','nrPass4Placement'] as const) {
    const changed = value[key] !== undefined && value[key] !== baseline?.[key];
    if (value[key] !== undefined && (changed || switchingEngine && value.neuralMode !== 'off') &&
        ((!engine?.capabilities?.nrPassPlacement && (changed || value[key] !== 'inherit')) || !['inherit','before-sr','after-sr','present'].includes(value[key]!)))
      return "所选引擎不支持此逐遍处理位置，请调整设置或选择新版引擎。";
  }
  if (value.neuralMode !== 'off') {
    if (!['legacy','latest_compatible'].includes(value.neuralMode) || !Number.isInteger(value.nrPasses) || value.nrPasses < 1 || value.nrPasses > 4 ||
        !['render','output','quality','balanced','performance','ultra-performance','custom'].includes(value.nrResolution))
      return "Encore 参数包含尚未适配的值，请重新选择。";
    if (!validNrScale(value.nrScale))
      return "NR 分辨率比例必须是 33–100 之间的整数。";
  }
  if (runtimes.selected(value).includes('nr')) {
    const available = encoreModels(status.neural);
    const model = available.find(item=>item.id===value.neuralModelId);
    if (available.length > 0 && !model) return "此模型版本尚未适配 Encore，请重新选择。";
    if (model?.version && !/^310\.(?:8\.0|9\.16)(?:\.0)?$/.test(model.version)) return "此模型版本尚未适配 Encore，请重新选择。";
    if (model && modelArchitectureLimit(model,status.hardware?.gpu?.architecture?.sm)) return "此模型与本机显卡架构不匹配，请重新选择。";
  }
  return null;
}

export function EncorePanel({value,baseline,pin,status,hasNativeDlss,issue,changed,onChange,onApply,engine,engineControl}: {
  value:EncoreSettings;status:Status;hasNativeDlss?:boolean;issue?:string | null;changed?:boolean;onChange:(value:EncoreSettings)=>void;onApply:()=>void;
  baseline:EncoreSettings;
  pin?:{name:string;pinned?:boolean;pending?:string;willReplace:boolean;onOpen:()=>void;onClearPending?:()=>void};
  engine?:EngineInfo;engineControl?:ReactNode;
}) {
  const selected = runtimes.selected(value);
  const saved = status.encore?.installed && !status.encore.error ? status.encore.settings : undefined;
  const savedModel = pin?.pinned ? pin.name : saved && runtimes.selected(saved).includes("nr") ? saved.neuralModelId : undefined;
  const change = (patch:Partial<EncoreSettings>) => {
    const next = {...value,...patch};
    if (patch.nrResolution && patch.nrResolution !== "custom" && !validNrScale(next.nrScale)) {
      next.nrScale = validNrScale(baseline.nrScale) ? baseline.nrScale : defaultEncore.nrScale;
    }
    if (next.runtimeFiles && !patch.runtimeFiles) {
      const needed = new Set(next.runtimeFiles);
      if (next.mfgMode!=='off') needed.add('fg');
      if (next.upscaling==='dlss') needed.add('sr');
      if (next.neuralMode!=='off') needed.add('nr');
      next.runtimeFiles=runtimes.kinds.filter(kind=>needed.has(kind));
    }
    onChange(next);
  };
  const selectFiles = (runtimeFiles:runtimes.EncoreRuntime[]) => change({runtimeFiles,
    ...(!runtimeFiles.includes('fg') && {mfgMode:'off'}),
    ...(!runtimeFiles.includes('nr') && {neuralMode:'off'}),
    ...(!runtimeFiles.includes('sr') && value.upscaling==='dlss' && {upscaling:'off'})});
  const recommendedId = recommendedNeuralModelId(status.neural,status.hardware?.gpu?.architecture?.sm,true);
  const models = encoreModels(status.neural).sort((a,b) => Number(b.id === recommendedId) - Number(a.id === recommendedId));
  const supportsSpatial = !!engine?.capabilities?.spatialUpscaling;
  const srLabel = supportsSpatial ? t("附加超分引擎") : t("附加 DLSS 超分");
  const srOptions = [["off",t("关闭（保留游戏设置）")]];
  if (!hasNativeDlss) srOptions.push(["dlss",supportsSpatial ? "NVIDIA DLSS" : t("启用（游戏分辨率 / DLAA）")],...(supportsSpatial ? spatialEngines : []));
  if (!srOptions.some(([id])=>id===value.upscaling)) srOptions.push([value.upscaling,t("游戏内自定义值（保留）")]);
  const mfgModes = [["off",t("关闭")],...[2,3,4,5,6].map(n=>["x"+n,n+"×"+(n>4?" · "+t("实验性"):"")])];
  if (!mfgModes.some(([id])=>id===value.mfgMode)) mfgModes.push([value.mfgMode,t("游戏内使用了其他模式，请重新选择")]);
  const motionLabels: Record<string, string> = {
    game: t("优先游戏运动矢量，缺失时估计"),
    encore: "RTX Encore",
    shader: "Shader (vort)",
    quality: "Optical Flow · " + t("质量"),
    fast: "Optical Flow · " + t("速度"),
  };
  const nrResolutionLabels: Record<string, string> = {
    render: t("跟随渲染分辨率"),
    output: t("输出分辨率"),
    quality: t("质量"),
    balanced: t("平衡"),
    performance: t("性能"),
    "ultra-performance": t("超高性能"),
    custom: t("自定义"),
  };
  const dlssScaleLabels: Record<string, string> = {
    game: t("跟随游戏"),
    dlaa: "DLAA",
    ultra: t("极高质量"),
    quality: t("质量"),
    balanced: t("平衡"),
    performance: t("性能"),
    "ultra-performance": t("超高性能"),
    custom: t("自定义"),
  };
  const formatUpscaling = (id?: string) => {
    if (!id || id === "off") return t("关闭");
    if (id === "dlss") return supportsSpatial ? "NVIDIA DLSS" : t("启用");
    return spatialEngines.find(([k]) => k === id)?.[1] || id;
  };
  function fieldDiff<K extends keyof EncoreSettings>(field: K, format: (raw: EncoreSettings[K]) => string) {
    return describeEncoreFieldChange({field, value, baseline, saved, format});
  }
  const motionDiff = fieldDiff("motion", v => motionLabels[v] || v);
  const upscalingDiff = fieldDiff("upscaling", formatUpscaling);
  const dlssScaleCurrent = value.dlssRenderScale || "game";
  const dlssScaleBase = baseline.dlssRenderScale || "game";
  const dlssScaleChanged = hasNativeDlss && dlssScaleCurrent !== dlssScaleBase;
  const dlssCustomChanged = Boolean(
    hasNativeDlss &&
    value.dlssRenderScale === "custom" &&
    baseline.dlssRenderScale === "custom" &&
    baseline.dlssCustomScale != null &&
    value.dlssCustomScale != null &&
    !Number.isNaN(value.dlssCustomScale) &&
    value.dlssCustomScale !== baseline.dlssCustomScale,
  );
  const spatialAaLabels: Record<string, string> = { off: t("关闭"), smaa: "SMAA 1x", fxaa: "FXAA 3.11" };
  const spatialPlacementLabels: Record<string, string> = { before: t("缩放前"), after: t("缩放后") };
  const spatialQualityLabels: Record<string, string> = { low: t("低"), medium: t("中"), high: t("高"), ultra: t("极高") };
  const placementLabels: Record<string, string> = {
    inherit: t("跟随全局"),
    "before-sr": t("超分前（实验性）"),
    "after-sr": t("超分后"),
    present: t("最终画面"),
  };
  const savedSpatial = saved && isSpatial(saved.upscaling) ? saved : undefined;
  const spatialSharpnessCurrent = value.spatialSharpness ?? spatial.defaults.spatialSharpness;
  const spatialSharpnessBase = baseline.spatialSharpness ?? spatial.defaults.spatialSharpness;
  const spatialSharpnessChanged = !Number.isNaN(spatialSharpnessCurrent) && spatialSharpnessCurrent !== spatialSharpnessBase;
  const spatialAaCurrent = value.spatialAa ?? spatial.defaults.spatialAa;
  const spatialAaBase = baseline.spatialAa ?? spatial.defaults.spatialAa;
  const spatialAaChanged = spatialAaCurrent !== spatialAaBase;
  const spatialPlaceCurrent = value.spatialAaPlacement ?? spatial.defaults.spatialAaPlacement;
  const spatialPlaceBase = baseline.spatialAaPlacement ?? spatial.defaults.spatialAaPlacement;
  const spatialPlaceChanged = spatialPlaceCurrent !== spatialPlaceBase;
  const spatialQualCurrent = value.spatialAaQuality ?? spatial.defaults.spatialAaQuality;
  const spatialQualBase = baseline.spatialAaQuality ?? spatial.defaults.spatialAaQuality;
  const spatialQualChanged = spatialQualCurrent !== spatialQualBase;
  const encoreNeuralDiff = fieldDiff("neuralMode", v => t(v === "off" ? "关闭" : "启用"));
  const nrResDiff = fieldDiff("nrResolution", v => nrResolutionLabels[v] || v);
  const nrScaleDiff = fieldDiff("nrScale", v => `${v}%`);
  const nrPassesDiff = fieldDiff("nrPasses", String);
  return <div>
    <p className="footnote">{t("Encore 适用于没有原生帧生成的离线游戏。请勿在联网或带反作弊保护的游戏中启用。应用后重启游戏，按 Insert 打开面板。")}</p>
    {issue && <p className="error" role="alert">{t(issue)}</p>}
    <details className="module-compat">
      <summary><strong>{t("Encore 配套运行库")}</strong> · {selected.length ? selected.map(kind=>({fg:"DLSS-G",sr:"DLSS SR",nr:"DLSS NR"}[kind])).join(" / ") : t("仅安装补丁")}</summary>
      <div className="module-fields">
        {runtimes.kinds.map(kind=><label key={kind}><Checkbox checked={selected.includes(kind)}
          onChange={checked=>selectFiles(runtimes.kinds.filter(item=>item===kind ? checked : selected.includes(item)))}/>
          {t({fg:"补帧 · DLSS-G 与 Streamline",sr:"超分辨率 · DLSS SR",nr:"神经渲染 · DLSS NR"}[kind])}</label>)}
        <button type="button" disabled={!selected.length} onClick={()=>selectFiles([])}>{t("仅安装补丁")}</button>
      </div>
    </details>
    <div className="graphics-modules">
      <section className="graphics-module" data-graphics-section="mfg" aria-label={t("Encore 帧生成配置")}>
        <header className="module-heading"><div><span className="module-eyebrow">RTX Encore <span data-copyable>{engine?.version || status.encore?.version}</span></span><h2>{t("新增帧生成")}</h2></div>
          <span className="module-badge">{t(status.encore?.installed ? status.encore.filesPresent ? "已部署 · 待运行验证" : "配套文件缺失或已变化" : "尚未部署")}</span></header>
        <div className="module-fields">
          {engineControl}
          <div className="module-field" data-changed={value.mfgMode !== baseline.mfgMode ? "true" : undefined}><span>{t("DLSS 帧生成倍率")}</span>
            <Select label={t("DLSS 帧生成倍率")} value={value.mfgMode} options={mfgModes} onChange={mfgMode=>change({mfgMode})}/>
            {value.mfgMode !== baseline.mfgMode && (
              <PendingFieldFeedback
                before={saved && frameModeLabel(saved.mfgMode)}
                after={frameModeLabel(value.mfgMode)}
                fieldLabel={t("DLSS 帧生成倍率")}
                onReset={() => change({ mfgMode: baseline.mfgMode })}
              />
            )}</div>
          <div className="module-field" data-changed={motionDiff ? "true" : undefined}><span>{t("运动估计来源")}</span>
            <Select label={t("运动估计来源")} value={value.motion} onChange={motion=>change({motion})} options={Object.entries(motionLabels)}/>
            {motionDiff && (
              <PendingFieldFeedback
                before={motionDiff.before}
                after={motionDiff.after}
                fieldLabel={t("运动估计来源")}
                onReset={() => change({ motion: baseline.motion })}
              />
            )}</div>
          <p className="footnote">{t("使用配套 Streamline 2.14.16 / DLSS-G 310.9.16；原生帧生成和未知文件不会被覆盖。")}</p>
          <p className="footnote">{t("新增帧生成属于实验性功能；HUD 可能参与插帧，倍率选择不代表实际输出倍率。")}</p>
        </div>
      </section>
      <section className="graphics-module" data-graphics-section="neural" aria-label={t("Encore 图像配置")}>
        <header className="module-heading"><div><span className="module-eyebrow">RTX Encore · NR / SR</span><h2>{t("图像处理")}</h2></div></header>
        <div className="module-fields">
          <div className="module-field" data-changed={upscalingDiff ? "true" : undefined}><span>{srLabel}</span>
            <Select label={srLabel} value={value.upscaling} disabled={hasNativeDlss && value.upscaling === 'off'}
              options={srOptions} onChange={upscaling=>change({upscaling})}/>
            {upscalingDiff && (
              <PendingFieldFeedback
                before={upscalingDiff.before}
                after={upscalingDiff.after}
                fieldLabel={srLabel}
                onReset={!(hasNativeDlss && baseline.upscaling !== "off") ? () => change({ upscaling: baseline.upscaling }) : undefined}
              />
            )}</div>
          {!hasNativeDlss && supportsSpatial && isSpatial(value.upscaling) && <div className="encore-subfields">
            <p className="footnote">{t("空间超分输出到屏幕分辨率。DX11 / DX12 需使用较低的同宽高比窗口分辨率，每边最多放大 2 倍。Vulkan 取决于游戏呈现方式。")}</p>
            <div className="module-field" data-changed={spatialSharpnessChanged ? "true" : undefined}>
              <label className="module-field-control"><span>{t("空间超分锐化（0–100%）")}</span>
                <input className="text-field" type="number" min={0} max={100} step={1} value={Number.isNaN(value.spatialSharpness) ? '' : value.spatialSharpness ?? 30} onChange={e=>change({spatialSharpness:e.target.valueAsNumber})}/></label>
              {spatialSharpnessChanged && (
                <PendingFieldFeedback
                  before={savedSpatial ? `${savedSpatial.spatialSharpness ?? spatial.defaults.spatialSharpness}%` : undefined}
                  after={`${spatialSharpnessCurrent}%`}
                  fieldLabel={t("空间超分锐化（0–100%）")}
                  onReset={() => change({ spatialSharpness: baseline.spatialSharpness })}
                />
              )}
            </div>
            <div className="module-field" data-changed={spatialAaChanged ? "true" : undefined}><span>{t("空间超分抗锯齿")}</span>
              <Select label={t("空间超分抗锯齿")} value={spatialAaCurrent}
                options={Object.entries(spatialAaLabels)} onChange={spatialAa=>change({spatialAa})}/>
              {spatialAaChanged && (
                <PendingFieldFeedback
                  before={savedSpatial ? (spatialAaLabels[savedSpatial.spatialAa ?? spatial.defaults.spatialAa] || savedSpatial.spatialAa) : undefined}
                  after={spatialAaLabels[spatialAaCurrent] || spatialAaCurrent}
                  fieldLabel={t("空间超分抗锯齿")}
                  onReset={() => change({ spatialAa: baseline.spatialAa })}
                />
              )}
            </div>
            {(value.spatialAa==='smaa' || value.spatialAa==='fxaa') && <div className="module-field" data-changed={spatialPlaceChanged ? "true" : undefined}><span>{t("抗锯齿处理位置")}</span>
              <Select label={t("抗锯齿处理位置")} value={spatialPlaceCurrent} options={Object.entries(spatialPlacementLabels)}
                onChange={spatialAaPlacement=>change({spatialAaPlacement})}/>
              {spatialPlaceChanged && (
                <PendingFieldFeedback
                  before={savedSpatial ? (spatialPlacementLabels[savedSpatial.spatialAaPlacement ?? spatial.defaults.spatialAaPlacement] || savedSpatial.spatialAaPlacement) : undefined}
                  after={spatialPlacementLabels[spatialPlaceCurrent] || spatialPlaceCurrent}
                  fieldLabel={t("抗锯齿处理位置")}
                  onReset={() => change({ spatialAaPlacement: baseline.spatialAaPlacement })}
                />
              )}
            </div>}
            {value.spatialAa==='smaa' && <div className="module-field" data-changed={spatialQualChanged ? "true" : undefined}><span>{t("SMAA 质量")}</span>
              <Select label={t("SMAA 质量")} value={spatialQualCurrent} options={Object.entries(spatialQualityLabels)}
                onChange={spatialAaQuality=>change({spatialAaQuality})}/>
              {spatialQualChanged && (
                <PendingFieldFeedback
                  before={savedSpatial ? (spatialQualityLabels[savedSpatial.spatialAaQuality ?? spatial.defaults.spatialAaQuality] || savedSpatial.spatialAaQuality) : undefined}
                  after={spatialQualityLabels[spatialQualCurrent] || spatialQualCurrent}
                  fieldLabel={t("SMAA 质量")}
                  onReset={() => change({ spatialAaQuality: baseline.spatialAaQuality })}
                />
              )}
            </div>}
          </div>}
          {hasNativeDlss && <p className="footnote">{t("游戏已有原生 DLSS 超分，请在游戏中设置。")}</p>}
          {hasNativeDlss && <>
            <div className="module-field" data-changed={dlssScaleChanged ? "true" : undefined}><span>{t("原生 DLSS 超分比例")}</span>
              <Select label={t("原生 DLSS 超分比例")} value={dlssScaleCurrent} onChange={dlssRenderScale=>change({dlssRenderScale,
                ...(dlssRenderScale === 'custom' && value.dlssCustomScale == null ? {dlssCustomScale:67} : {})})}
                options={Object.entries(dlssScaleLabels)}/>
              {dlssScaleChanged && (
                <PendingFieldFeedback
                  before={saved ? (dlssScaleLabels[saved.dlssRenderScale || "game"] || saved.dlssRenderScale || t("跟随游戏")) : undefined}
                  after={dlssScaleLabels[dlssScaleCurrent] || dlssScaleCurrent}
                  fieldLabel={t("原生 DLSS 超分比例")}
                  onReset={() => change({
                    dlssRenderScale: baseline.dlssRenderScale,
                    ...(baseline.dlssRenderScale === "custom" ? { dlssCustomScale: baseline.dlssCustomScale } : {}),
                  })}
                />
              )}
            </div>
            {value.dlssRenderScale === 'custom' && <div className="module-field" data-changed={dlssCustomChanged ? "true" : undefined}>
              <label className="module-field-control"><span>{t("DLSS 自定义比例（{0}–100%）",[engine?.capabilities?.dlssCustomScaleMin || 50])}</span>
                <input className="text-field" aria-label={t("DLSS 自定义比例")} type="number" min={engine?.capabilities?.dlssCustomScaleMin || 50} max={100} step={1}
                  value={Number.isNaN(value.dlssCustomScale) ? '' : value.dlssCustomScale ?? 67} onChange={e=>change({dlssCustomScale:e.target.valueAsNumber})}/></label>
              {dlssCustomChanged && (
                <PendingFieldFeedback
                  before={saved?.dlssRenderScale === "custom" && saved.dlssCustomScale != null ? `${saved.dlssCustomScale}%` : undefined}
                  after={`${value.dlssCustomScale}%`}
                  fieldLabel={t("DLSS 自定义比例")}
                  onReset={() => change({ dlssCustomScale: baseline.dlssCustomScale })}
                />
              )}
            </div>}
          </>}
          <div className="module-field" data-changed={encoreNeuralDiff ? "true" : undefined}><span>{t("神经渲染")}</span>
            <Select label={t("Encore 神经渲染")} value={value.neuralMode === "legacy" ? "latest_compatible" : value.neuralMode}
              options={[["off",t("关闭")],["latest_compatible",t("启用")]]}
              onChange={neuralMode=>change({neuralMode:neuralMode === "off" ? "off" : neuralModeForModel(value.neuralModelId)})}/>
            {encoreNeuralDiff && (
              <PendingFieldFeedback
                before={encoreNeuralDiff.before}
                after={encoreNeuralDiff.after}
                fieldLabel={t("神经渲染")}
                onReset={() => change({ neuralMode: baseline.neuralMode === "off" ? "off" : neuralModeForModel(value.neuralModelId) })}
              />
            )}</div>
          {selected.includes('nr') && <>
            <div className="module-field" data-changed={value.neuralModelId !== baseline.neuralModelId ? "true" : undefined}><span>{t("神经渲染模型")}</span>
              <Select label={t("神经渲染模型")} value={value.neuralModelId} options={models.length
                ? models.map(m=>[m.id,[m.name || m.id,m.id === recommendedId && t("推荐"),
                  m.version && !/^310\.(?:8\.0|9\.16)(?:\.0)?$/.test(m.version) ? t("Encore 版本未适配") : modelArchitectureLimit(m,status.hardware?.gpu?.architecture?.sm) ? t("本机显卡不支持") : '',
                  t(m.availableOnDisk ? "已入库" : m.id === status.neural?.currentModel?.id ? "游戏目录已有此模型" : m.downloadable ? "按需下载" : "未导入")].filter(Boolean).join(' · ')]) : [[value.neuralModelId,value.neuralModelId]]}
                onChange={neuralModelId=>change({neuralModelId,...(value.neuralMode !== "off" && {neuralMode:neuralModeForModel(neuralModelId)})})}/>
              {value.neuralModelId !== baseline.neuralModelId && (
                <PendingFieldFeedback
                  before={savedModel}
                  after={value.neuralModelId}
                  fieldLabel={t("神经渲染模型")}
                  onReset={() => change({
                    neuralModelId: baseline.neuralModelId,
                    ...(value.neuralMode !== "off" ? { neuralMode: neuralModeForModel(baseline.neuralModelId) } : {}),
                  })}
                />
              )}</div>
          </>}
          {pin && <div className="component-sync-note" role="status">
            <span>{t("当前指定的组件模型 · {0}",[pin.name])}</span>
            {pin.pending && <span>{t("待应用的组件模型 · {0}。在「组件与版本」中确认后生效。",[pin.pending])}</span>}
            {pin.willReplace && <span>{t("应用后将清除此游戏原先指定的神经渲染组件版本。")}</span>}
            <div className="inline-actions">
              {pin.pending && pin.onClearPending && <button type="button" onClick={pin.onClearPending}>{t("撤销待应用的模型变更")}</button>}
              <button type="button" onClick={pin.onOpen}>{t(pin.pinned ? "查看固定版本" : "前往组件与版本")}</button>
            </div>
          </div>}
          {value.neuralMode !== 'off' && <div className="encore-subfields">
            <div className="module-field" data-changed={nrResDiff ? "true" : undefined}><span>{t("NR 工作分辨率")}</span>
              <Select label={t("NR 工作分辨率")} value={value.nrResolution} onChange={nrResolution=>change({nrResolution})} options={Object.entries(nrResolutionLabels)}/>
              {nrResDiff && (
                <PendingFieldFeedback
                  before={nrResDiff.before}
                  after={nrResDiff.after}
                  fieldLabel={t("NR 工作分辨率")}
                  onReset={() => change({ nrResolution: baseline.nrResolution })}
                />
              )}</div>
            {value.nrResolution === "custom" && <div className="module-field" data-changed={nrScaleDiff ? "true" : undefined}><label className="module-field-control"><span>{t("NR 分辨率比例（33–100%）")}</span>
              <input className="text-field" type="number" min={33} max={100} step={1} value={Number.isNaN(value.nrScale) ? '' : value.nrScale} onChange={e=>change({nrScale:e.target.valueAsNumber})}/></label>
              {nrScaleDiff && (
                <PendingFieldFeedback
                  before={nrScaleDiff.before}
                  after={nrScaleDiff.after}
                  fieldLabel={t("NR 分辨率比例（33–100%）")}
                  onReset={() => change({ nrScale: baseline.nrScale })}
                />
              )}</div>}
            <div className="module-field" data-changed={nrPassesDiff ? "true" : undefined}><span>{t("NR 处理次数")}</span>
              <Select label={t("NR 处理次数")} value={String(value.nrPasses)} options={[1,2,3,4].map(n=>[String(n),String(n)])}
                onChange={v=>change({nrPasses:Number(v)})}/>
              {nrPassesDiff && (
                <PendingFieldFeedback
                  before={nrPassesDiff.before}
                  after={nrPassesDiff.after}
                  fieldLabel={t("NR 处理次数")}
                  onReset={() => change({ nrPasses: baseline.nrPasses })}
                />
              )}</div>
            <details className="module-compat"><summary>{t("逐遍处理位置")}</summary>
              {!engine?.capabilities?.nrPassPlacement && <p className="footnote">{t("需要已适配的 Encore 2.4.1 或更高版本；现有配置值保持不变。")}</p>}
              {([1,2,3,4] as const).slice(0,value.nrPasses).map(n=>{
                const key = `nrPass${n}Placement` as const;
                const options = Object.entries(placementLabels);
                if (value[key] && !options.some(([id])=>id===value[key])) options.push([value[key]!,t("游戏内自定义值（保留）")]);
                const curPlace = value[key] || "inherit";
                const basePlace = baseline[key] || "inherit";
                const placeChanged = engine?.capabilities?.nrPassPlacement && curPlace !== basePlace;
                const savedPlace = saved && saved.neuralMode !== "off" ? (saved[key] || "inherit") : undefined;
                return <div className="module-field" key={n} data-changed={placeChanged ? "true" : undefined}><span>{t("第 {0} 遍",[n])}</span>
                  <Select label={t("第 {0} 遍处理位置",[n])} value={curPlace} disabled={!engine?.capabilities?.nrPassPlacement}
                    options={options} onChange={v=>change({[key]:v})}/>
                  {placeChanged && (
                    <PendingFieldFeedback
                      before={savedPlace ? (placementLabels[savedPlace] || savedPlace) : undefined}
                      after={placementLabels[curPlace] || curPlace}
                      fieldLabel={t("第 {0} 遍处理位置", [n])}
                      onReset={() => change({ [key]: baseline[key] })}
                    />
                  )}
                </div>;
              })}
              <p className="footnote">{t("混合处理位置需要兼容的原生 DLSS；超分前路径不支持 RR / DLAA。设置仍需在游戏中验证，修改后重启游戏。")}</p>
            </details>
          </div>}
          <p className="footnote">{t("保留游戏内设置的处理顺序、曝光、风格、菜单和其他参数。模型仍需通过指纹与显卡架构检查。")}</p>
        </div>
      </section>
    </div>
    <div className="module-actions encore-actions">
      <button className="module-command" disabled={!!issue || changed === false} title={issue ? t(issue) : changed === false ? t("当前没有待应用的更改") : undefined} onClick={onApply}>{t("预览并应用 Encore 配置")}</button>
    </div>
  </div>;
}
