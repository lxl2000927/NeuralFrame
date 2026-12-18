import { useState } from "react";
import { Checkbox, Select } from "../components";
import { RangeSlider } from "../liquid-glass/controls";
import { t } from "../i18n";
import { workingResolution } from "./TechnicalFacts";
import type { EngineInfo, MfgAdvanced, ResourcePreset, ResourceTier } from "../types";

function StrengthControl({label, value, min, max, change}: {
  label:string; value:number; min:number; max:number; change:(n:number)=>void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  return <div className="module-field">
    <span className="mode-caption">{label}<small>{t("范围 {0} 至 {1}", [min, max])}</small></span>
    <div className="strength-inputs">
      <RangeSlider aria-label={label} min={min} max={max} step={0.05} value={value}
        onValueChange={change} />
      <input className="text-field" type="number" aria-label={label} min={min} max={max} step="any"
        value={editing ?? value} onFocus={e => setEditing(e.currentTarget.value)}
        onChange={e => {
          setEditing(e.currentTarget.value);
          const n = e.currentTarget.valueAsNumber;
          if (Number.isFinite(n) && n >= min && n <= max) change(n);
        }} onBlur={() => setEditing(null)} />
    </div>
  </div>;
}

export function StandaloneTuning({value,engine,resourcePreset,autoResourceTier,onResourcePresetChange,onChange,onReset,resetPending,enabled}: {
  value:MfgAdvanced;engine?:EngineInfo;
  resourcePreset:ResourcePreset;autoResourceTier:ResourceTier;
  onResourcePresetChange:(value:ResourcePreset)=>void;
  onChange:(patch:MfgAdvanced)=>void;
  onReset:()=>void;resetPending:boolean;enabled:boolean;
}) {
  const fields:[keyof MfgAdvanced,string,number,number,number][] = [
    ["structure","结构强度",0,2,1],["tone","色调强度",0,2,1],["character","人物强度",-1,2,-1],
  ];
  const autoHint = workingResolution(autoResourceTier);
  const resourceOptions: [string, string][] = [
    ["auto", t("自动（按本机显存 · 当前 {0}）", [autoHint])],
    ["saving", t("省显存模式（75% 工作分辨率）")],
    ["full", t("原生满血（100% 工作分辨率）")],
  ];
  return <section className="module-compat module-advanced" aria-label={t("神经渲染高级参数")}>
    <h3>{t("神经渲染高级参数")}</h3>
    <p className="footnote">{t("保留游戏内调整的外观参数。以下修改在预览并应用后写入，需重启游戏。")}</p>
    <div className="module-fields">
      <div className="module-field"><span>{t("渲染资源开销")}</span>
        <Select label={t("渲染资源开销")} value={resourcePreset}
          options={resourceOptions} onChange={v=>onResourcePresetChange(v as ResourcePreset)}/></div>
      <div className="module-field"><span>{t("神经渲染模型策略")}</span>
        <Select label={t("神经渲染模型策略")} value={String(value.model ?? 0)}
          options={[["0","Model A"],["1","Model B"],["2","Model C"]]} onChange={v=>onChange({model:Number(v)})}/></div>
      {fields.map(([key,label,min,max,fallback])=><StrengthControl key={key} label={t(label)} min={min} max={max}
        value={Number(value[key] ?? fallback)} change={n => onChange({[key]:n})} />)}
      <label><Checkbox checked={value.characterMask ?? true} onChange={characterMask=>onChange({characterMask})}/>{t("人物遮罩")}</label>
      <label><Checkbox disabled={!engine?.capabilities?.diagnosticLogging} checked={!!engine?.capabilities?.diagnosticLogging && !!value.diagnosticLogging}
        onChange={diagnosticLogging=>onChange({diagnosticLogging})}/>{t("插件诊断日志")}</label>
      {!engine?.capabilities?.diagnosticLogging && <p className="footnote">{t("插件诊断日志需要已适配的 MFG 1.7.1 或更高版本。")}</p>}
      <button type="button" disabled={!enabled || resetPending} onClick={onReset}>{t(resetPending ? "重置待应用" : "重置神经渲染调校")}</button>
      {resetPending && <p className="footnote">{t("应用时恢复默认的神经渲染调校参数。")}</p>}
    </div>
  </section>;
}
