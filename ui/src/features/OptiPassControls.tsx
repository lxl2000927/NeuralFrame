import { Select } from "../components";
import { t } from "../i18n";
import { passOptions, passState, resolutionOptions, type OptiValues, type PassField,
  type PassOption, type ResolutionOption } from "../../../src/shared/optiscaler-controls.js";

type Props = {
  values: OptiValues;
  draft: OptiValues;
  merge: (patch: OptiValues) => void;
  nativeVulkan: boolean;
};
const resolutions=Object.keys(resolutionOptions) as ResolutionOption[];
const spatial=resolutions.filter(key=>key.startsWith("Spatial") && key!=="SpatialCompression");
const levels=passOptions.BorrowLevel.slice(1);
const choices:Partial<Record<PassOption,string[]>>={
  Preset:["自动选择","原始模型","优化模型"],
  Style:["标准","自然","电影"],
  ScalingDownscaler:["FSR 1","Bicubic","Catmull-Rom","Lanczos 2","Lanczos 3","Kaiser 2","Kaiser 3","MAGIC"],
  Transfer:["经典","匹配残差","匹配残差 + 独立超分","光照与色彩","光照与色彩 + 独立超分","边缘感知"],
  PrivateUpscaler:["DLSS SR","FSR 2.2","FSR (FidelityFX)","XeSS"]
};
function display(option:PassOption,value:string) {
  if (value==="auto") return option==="LocalTone" ? t("默认（0%）") : t("沿用首轮");
  if (value==="custom") return t("保留游戏内自定义值");
  if (value==="true" || value==="false") return t(value==="true" ? "开启" : "关闭");
  if (value==="-1") return t("跟随局部结构");
  const label=choices[option]?.[Number(value)];
  return label ? t(label) : Math.round(Number(value)*100)+"%";
}

function Pass({n,values,draft,merge,nativeVulkan}:Props & {n:2|3}) {
  const {independent,borrowing}=passState(values);
  const key=(suffix:PassOption):PassField=>`Pass${n}${suffix}`;
  const get=(suffix:PassOption)=>values[key(suffix)] || "auto";
  const title=t("第 {0} 轮",[n]);
  const label=(text:string)=>t("第 {0} 轮 · {1}",[n,t(text)]);
  const repeat=get("Reapply")==="true";
  const level=get("BorrowLevel");
  const mode=repeat ? "repeat" : get("BorrowBelow")==="true" ? (level==="auto" ? "32" : level)
    : get("BorrowTransformer")==="true" ? "transformer" : "full";
  const ownSize=resolutions.some(suffix=>get(suffix)!=="auto");
  const disabled=borrowing && !ownSize;
  const quarter=get("WorkingScale")==="0.25";
  const compressed=get("SpatialCompression")==="true";
  const reset=(keys:PassOption[])=>Object.fromEntries(keys.filter(k=>get(k)!=="auto").map(k=>[key(k),"auto"]));
  function setMode(next:string) {
    const patch:OptiValues={};
    // Reset the other mode even if it was set outside NeuralFrame. An active
    // BorrowBelow would otherwise silently override the Transformer switch.
    for (const [suffix,on] of [["Reapply",next==="repeat"],["BorrowBelow",levels.includes(next)],
      ["BorrowTransformer",next==="transformer"]] as const) {
      if (on || get(suffix)==="true" || get(suffix)==="custom") patch[key(suffix)]=on ? "true" : "auto";
    }
    if (levels.includes(next)) patch[key("BorrowLevel")]=next;
    else if (draft[key("BorrowLevel")]) patch[key("BorrowLevel")]=undefined;
    merge(patch);
  }
  function field(suffix:PassOption,name:string) {
    const value=get(suffix);
    const options=value==="custom" ? ["custom",...passOptions[suffix]] : passOptions[suffix];
    return <label className="setup-field">
      <span>{t(name)}{draft[key(suffix)] && <small className="opti-pending">{t("待应用")}</small>}</span>
      <Select label={label(name)} value={value} onChange={next=>merge({[key(suffix)]:next})}
        disabled={disabled && Object.hasOwn(resolutionOptions,suffix)}
        disabledValues={suffix==="Transfer" && nativeVulkan ? ["2","4"] :
          suffix==="WorkingScale" && compressed ? ["0.25"] : suffix==="SpatialCompression" && quarter ? ["true"] : []}
        options={options.map(item=>[item,display(suffix,item)])}/>
    </label>;
  }
  return <section className="opti-pass" aria-label={title}>
    <div className="opti-controls-title">
      <strong>{title}{Object.keys(draft).some(k=>k.startsWith("Pass"+n)) &&
        <small className="opti-pending">{t("待应用")}</small>}</strong>
      {!repeat && ownSize && <button type="button" onClick={()=>merge(reset(resolutions))}>{t("恢复首轮分辨率与缩放")}</button>}
    </div>
    <div className="setup-fields">
      <label className="setup-field">
        <span>{t("计算方式")}</span>
        <Select label={label("计算方式")} value={mode} onChange={setMode}
          disabledValues={independent || nativeVulkan ? ["transformer",...levels] : []}
          options={[["full",t("完整计算")],["transformer",t("复用首轮 Transformer")],
            ...levels.map(x=>[x,t("复用 1/{0} 及以下",[x])]),["repeat",t("重复上一轮改动")],
            ...(mode==="custom" ? [["custom",t("保留游戏内自定义值")]] : [])]}/>
      </label>
      {!repeat && field("Intensity","渲染强度")}
      {!repeat && field("WorkingScale","工作分辨率")}
      {!repeat && field("Style","画面风格")}
    </div>
    {!repeat && (quarter || compressed) && <p role={quarter && compressed ? "alert" : undefined}>
      {t("工作分辨率为 25% 时，请关闭外围压缩，或提高工作分辨率。")}
    </p>}
    {repeat ? <p>{t("本轮直接重复上一轮的变化，跳过模型计算和独立画质设置。")}</p> :
      <details>
        <summary>{t("更多画质与缩放设置")}</summary>
        <div className="setup-fields">
          {field("Preset","模型预设")}{field("AutoMask","自动遮罩")}
          {field("LocalStructure","局部结构")}{field("LocalTone","局部色调")}
          {field("SkinStructure","皮肤结构")}{field("ScalingDownscaler","缩小滤镜")}
          {field("Transfer","放大方式")}{field("PrivateUpscaler","独立超分")}
          {field("SpatialCompression","外围压缩")}
          <label className="setup-field">
            <span>{t("压缩布局")}</span>
            <Select label={label("压缩布局")} disabled={disabled} value={layout()} onChange={setLayout}
              options={[["auto",t("沿用首轮")],...layouts.map(([c,w])=>[String(c),t("中心 {0}% · 工作区 {1}%",[c,w])]),
                ...(layout()==="custom" ? [["custom",t("保留游戏内自定义值")]] : [])]}/>
          </label>
        </div>
        <p>{t("分辨率低于 100% 时使用放大方式，高于 100% 时使用缩小滤镜。压缩布局按水平和垂直两轴居中设置。")}</p>
      </details>}
  </section>;

  function layout() {
    if (spatial.every(k=>get(k)==="auto")) return "auto";
    return layouts.find(([c,w])=>spatial.every(k=>get(k)===axis(k,c,w)))?.[0].toString() || "custom";
  }
  function setLayout(value:string) {
    const row=layouts.find(([c])=>String(c)===value);
    if (value==="auto") merge(reset(spatial));
    if (row) merge(Object.fromEntries(spatial.map(k=>[key(k),axis(k,row[0],row[1])])));
  }
}
const layouts=[[80,90],[70,85],[60,80]] as const;
function axis(k:ResolutionOption,center:number,work:number) {
  return String(k.startsWith("SpatialCenter") ? center : k.startsWith("SpatialWork") ? work : 0);
}

export function OptiPassControls(props:Props) {
  const {count,independent,borrowing}=passState(props.values);
  return <section className="opti-extension">
    <div className="opti-controls-title"><strong>{t("分轮画质与计算复用")}</strong></div>
    {count<2 ? <p>{t("将渲染次数设为 2 或 3 次，即可分别设置后续轮次。")}</p> : <>
      <p>{props.nativeVulkan ? t("原生 Vulkan 不支持计算复用，请使用 DX12 或桥接到 DX12。")
        : t("复用首轮计算需要 DX12 或 DX12 桥接，以及受支持的 310.8 或 310.9.16 模型文件。实际状态请在游戏内确认。")}</p>
      <p>{independent ? t("已有轮次使用独立分辨率或缩放。全部恢复为沿用首轮后可启用复用。")
        : borrowing ? t("计算复用期间各轮共用首轮分辨率。将各轮改为完整计算后可单独调整缩放。")
        : t("仅复用 Transformer 时画面最接近完整计算。复用范围从 1/32 增至 1/2，可节省更多计算，画面变化也更明显。")}</p>
      {borrowing && (independent || props.nativeVulkan) && <p role="alert">{t("当前设置冲突，请先关闭复用或恢复首轮缩放，再预览。")}</p>}
      <Pass {...props} n={2}/>
      {count>=3 && <Pass {...props} n={3}/>}
    </>}
  </section>;
}
