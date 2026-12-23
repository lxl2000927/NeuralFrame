import { useState } from "react";
import { FolderOpen } from "lucide-react";
import { Select } from "../components";
import { getBridge } from "../bridge";
import { t } from "../i18n";
import type { Details, MessageFn, Status } from "../types";
import { OptiPassControls } from "./OptiPassControls";
import { accelerationFields, accelerationSupport, accelerationSupported, fields, nrFields, passesSupported, passState, presetsSupported,
  xemfgGameMaxFramesSupported, type AccelerationField, type OptiField, type OptiValues } from "../../../src/shared/optiscaler-controls.js";

const names: Record<OptiField,string> = {
  RunBeforeSR:"渲染顺序", WorkingScale:"模型工作分辨率", Passes:"渲染次数", Intensity:"首轮强度"
};

function display(field:OptiField,value:string) {
  if (value==="auto") return t("跟随原版默认值");
  if (value==="custom") return t("保留游戏内自定义值");
  if (field==="RunBeforeSR") return t(value==="true" ? "超分前（Pre-SR）" : "超分后（Post-SR）");
  if (field==="Passes") return value==="1" ? t("1 次") : t("{0} 次",[value]);
  return Math.round(Number(value)*100)+"%";
}

type Props = {
  version:string; api?:string; host?:Details["optiscaler"]; windows:boolean; hardware?:Status["hardware"];
  draft?:OptiValues; onChange:(values:OptiValues)=>void; message:MessageFn;
};

function Presets({host,version,api,message,merge}:Pick<Props,"host"|"version"|"api"|"message"> & {merge:(values:OptiValues)=>void}) {
  const presets=host?.presets;
  const [selected,setSelected]=useState("");
  const item=presets?.items.find(row=>row.name===selected);
  const params=(Object.keys(fields) as OptiField[]).filter(key=>item?.values[key]);
  const recognized=Object.fromEntries(Object.entries(item?.values || {}).filter(([key])=>Object.hasOwn(nrFields(version),key)));
  const perPass=Object.keys(recognized).filter(key=>/^Pass[23]/.test(key)).length;
  const guidance=api!=="DirectX 12" ? t("画面校准需要 DirectX 12。")
    : !presets?.enabled ? t("校准前需在游戏中运行神经渲染。") : t("在游戏内选择预设和渲染通道后开始校准。");
  async function openFolder() {
    if (!presets?.folder) return;
    try {
      const error=await getBridge().open(presets.folder);
      if (error) message(String(error),"error");
    } catch { message(t("无法打开预设目录，请刷新后重试。"),"error"); }
  }
  return <section className="opti-extension">
    <div className="opti-controls-title">
      <strong>{t("NR 预设与画面校准")}</strong>
      {presets?.folder && <button type="button" title={presets.folder} onClick={openFolder}>
        <FolderOpen size={14} aria-hidden="true"/>{t("打开预设目录")}
      </button>}
    </div>
    <div className="opti-specs"><span>{api}</span><span>Insert → DLSS Neural Rendering</span><span>nr-presets/*.ini</span></div>
    {presets?.unavailable ? <p>{t("预设目录不可读。请检查路径和文件权限。")}</p> :
      presets && presets.items.length>0 ? <>
        <div className="opti-preset-picker">
          <Select label={t("游戏内命名预设")} value={item?.name || ""} onChange={setSelected}
            options={[["",t("选择预设（{0}）",[presets.items.length])],...presets.items.map(row=>[row.name,row.name])]} />
          <button type="button" disabled={!params.length && !perPass} onClick={()=>merge(recognized)}>{t("填入已识别参数")}</button>
        </div>
        {item && <p>{params.length || perPass ? [...params.map(key=>t(names[key])+" "+display(key,item.values[key]!)),
          ...(perPass ? [t("{0} 项分轮参数",[perPass])] : [])].join(" · ") :
          t("此预设没有可填入的标准参数，请在游戏内载入。")}</p>}
        {presets.truncated && <p>{t("这里只显示部分预设，完整列表请在游戏内查看。")}</p>}
      </> : <p>{t("在游戏内首次保存命名预设后，可在此查看。预设保存在游戏程序旁，切换或卸载构建时保留。")}</p>}
    <p>{guidance} {api==="DirectX 12" && presets?.enabled && t("取消可恢复原值，提前停止可保留最佳值。")}</p>
    <p>{passesSupported(version) ? t("只填入可识别的参数，保留神经渲染开关。请核对各轮设置后预览并应用。") :
      t("填入后请预览并应用。完整预设在游戏内载入，不改 NR 开关，不含逐通道分辨率和通道借用。")}</p>
  </section>;
}

export function OptiControls({version,api,host,windows,hardware,draft={},onChange,message}:Props) {
  const current=host?.settings || {};
  const incomplete=host?.version===version ? host.missingAcceleration : undefined;
  const changed=Object.keys(draft).length;
  const support=accelerationSupport(version,windows,hardware?.gpu);
  function merge(values:OptiValues) {
    const next={...draft,...values};
    const effective={...current,...next};
    const {count}=passState(effective);
    for (const key of Object.keys(next) as (keyof OptiValues)[]) {
      // Don't send hidden drafts. Leave saved settings for inactive passes intact.
      const n=key.startsWith("Pass2") ? 2 : key.startsWith("Pass3") ? 3 : undefined;
      const inactive=n && (n>count || (key!==`Pass${n}Reapply` && effective[`Pass${n}Reapply`]==="true"));
      const unchanged=next[key]===(current[key] || "auto") && !incomplete?.includes(key as AccelerationField);
      if (inactive || unchanged || next[key]===undefined) delete next[key];
    }
    onChange(next);
  }
  return <div className="setup-wide opti-controls" role="group" aria-label={t("OptiScaler 神经渲染参数")}>
    <div className="opti-controls-title">
      <strong>{t("神经渲染参数")}</strong>
      <button type="button" disabled={!changed} onClick={()=>onChange({})}>{t("撤销参数修改")}</button>
    </div>
    <div className="setup-fields">
      {(Object.keys(fields) as OptiField[]).map(key=>{
        const saved=current[key] || "auto";
        const label=t(names[key]);
        const options=saved==="custom" ? ["custom",...fields[key]] : fields[key];
        return <label key={key} className="setup-field">
          <span>{label}{draft[key] && <small className="opti-pending">{t("待应用")}</small>}</span>
          <Select label={label} value={draft[key] || saved}
            options={options.map(value=>[value,display(key,value)])}
            onChange={value=>merge({[key]:value})}/>
        </label>;
      })}
    </div>
    <p>{t("仅修改选中的参数。模型工作分辨率只影响神经渲染，应用参数不会自动开启模型。")}</p>
    {xemfgGameMaxFramesSupported(version) && <p>{t("此版本启用 XeMFG（Source=Game）时，MaxInterpolatedFrames 上限会生效（默认 3，即 4×），并保留已有配置。")}</p>}
    {passesSupported(version) && <OptiPassControls values={{...current,...draft}} draft={draft} merge={merge}
      nativeVulkan={api==="Vulkan" && !!host?.nativeVulkan}/>}
    {presetsSupported(version) && <Presets version={version} api={api} host={host} message={message} merge={merge}/>}
    {accelerationSupported(version) && <section className="opti-extension">
      <div className="opti-controls-title"><strong>{t("DLSS 超分与光线重建加速")}</strong>
        <span className="opti-version">sm86 · 0.4.3-bugfix2</span>
      </div>
      <div className="setup-fields">
        {(Object.keys(accelerationFields) as AccelerationField[]).map(key=>{
          const sr=key==="AmpereMfgSrMode", allowed=sr ? support.sr : support.rr;
          const label=sr ? t("超分加速（SR）") : t("光线重建加速（RR）");
          const saved=current[key] || "auto";
          if (!allowed && !draft[key] && (saved==="Off" || saved==="auto")) return null;
          const modes=allowed ? accelerationFields[key] : ["Off"];
          const missing=incomplete?.includes(key);
          const options=missing ? ["missing",...modes] : modes.includes(saved) ? modes : [saved,...modes];
          return <label key={key} className="setup-field">
            <span>{label}{draft[key] && <small className="opti-pending">{t("待应用")}</small>}</span>
            <Select label={label} value={draft[key] || (missing ? "missing" : saved)}
              onChange={value=>merge({[key]:value==="missing" ? undefined : value})}
              options={options.map(mode=>[mode,mode==="missing" ? t("{0} · 配套文件不完整",[saved]) : mode==="Off" ? t("关闭") : mode==="auto" ? t("跟随原版默认值")
                : mode==="custom" ? t("保留游戏内自定义值") : mode])} />
            {missing && allowed && !draft[key] && <small>{t("重新选择模式可预览修复。已修改的文件不会被覆盖。")}</small>}
          </label>;
        })}
      </div>
      {!support.rr && <p>{!support.sr ? t("仅适用于 Windows 上的 RTX 20 / 30 系列，RR 另需 580 或更新的驱动。")
        : t("当前驱动未确认达到 580，暂不提供 RR 加速。")}</p>}
      {support.sr && <p>{t("按需从上游原包核验并提取到 OptiScaler 私有目录。不会替换游戏原生 DLSS。需在游戏内启用 RTX 20/30 MFG 解锁器，保存后重启游戏。")}</p>}
    </section>}
  </div>;
}
