import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {Download,Save,Trash2,Upload} from "lucide-react";
import {Empty, Modal} from "../components";
import {getBridge} from "../bridge";
import {dateTime,t,tWithLiterals} from "../i18n";
import {errorText,gameRouteLabels} from "../domain";
import {readPresets, savePresets} from "../presetStorage";
import type {GamePreset, Library, MessageFn} from "../types";
import {createPreset,parsePreset,presetMatches,type PresetBuild} from "../../../src/core/preset-contract.js";
import {comparePreset,describeBuilds,type BuildDifference} from "../../../src/core/preset-builds.js";
import {CANDIDATE_PREFIX,LATEST_OPTION_VALUE,PACK_PREFIX} from "../../../src/shared/game-version-policy.js";
import "./PresetManager.css";

type Stored=GamePreset&{id:string};
function read(dir:string):Stored[]{
  try {return readPresets(localStorage,dir).flatMap(item=>{
    try {return typeof item?.id==="string" ? [{...parsePreset(JSON.stringify(item)),id:item.id}] : [];} catch {return [];}
  });}catch{return [];}
}
function hasSettings(settings:Record<string,unknown>){
  return Object.entries(settings).some(([key,value])=>key!=="componentsComplete" && value !== undefined && (value===null || typeof value!=="object" || Object.keys(value).length>0));
}
const differenceLabels={
  "match":"目录指纹一致", "unknown":"无法确认", "missing":"本机未找到",
  "different-package":"本机仅有其他包", "different-files":"文件指纹不同", "default":"恢复默认选择",
};

function BuildCell({build}:{build?:PresetBuild}) {
  if (!build?.packageId) return <>{build ? t("默认选择") : "—"}</>;
  const id=build.packageId;
  return <div className="preset-build">
    {build.version && <strong>{build.version}</strong>}
    <code title={id} data-copyable>{id.length>22 ? id.slice(0,12)+"…"+id.slice(-6) : id}</code>
    {(build.files?.length || build.archiveSha256) && <details>
      <summary>SHA-256</summary>
      {build.archiveSha256 && <code data-copyable>{t("压缩包")} · {build.archiveSha256}</code>}
      {build.files?.map(file=><code data-copyable key={file.name}>{file.name} · {file.sha256}</code>)}
    </details>}
  </div>;
}

function PresetReview({preset,rows,library}:{preset:GamePreset;rows:BuildDifference[];library?:Library}) {
  return <section className="preset-review">
    <h3>{preset.name}</h3>
    <p>{t(gameRouteLabels[preset.route]||preset.route)} · {dateTime(preset.createdAt)}</p>
    {rows.length ? <>
      <table>
        <thead><tr><th scope="col">{t("组件")}</th><th scope="col">{t("预设指定")}</th>
          <th scope="col">{t("本机可用")}</th><th scope="col">{t("差异")}</th></tr></thead>
        <tbody>{rows.map(({wanted,local,state,count})=>
          <tr key={JSON.stringify([wanted.component,wanted.kind,wanted.packageId])}>
            <th scope="row">{t(library?.definitions[wanted.component]?.name || wanted.component)}</th>
            <td><BuildCell build={wanted}/></td>
            <td><BuildCell build={local}/>{count>1 && <small>{t("另有 {0} 个包",[count-1])}</small>}</td>
            <td data-state={state}>{t(differenceLabels[state])}</td>
          </tr>)}</tbody>
      </table>
      <p className="footnote">{t("只比对本机目录记录，不会下载或替换组件。缺少可比指纹时无法确认构建，应用前仍会校验文件。")}</p>
    </> : <p className="footnote">{t("此预设未指定组件包。")}</p>}
  </section>;
}

export function PresetManager({dir,gameName,route,current,gameManaged,library,catalogError,retryCatalog,onApply,onUndoComponents,onClose,message}:{
  dir:string;gameName:string;route:string;current:Record<string,unknown>;
  gameManaged:boolean;
  library?:Library;catalogError?:string;retryCatalog:()=>void;
  onApply:(settings:Record<string,unknown>,name:string,pinnedModelPackage?:string)=>void;onUndoComponents:(id:string)=>void;onClose:()=>void;message:MessageFn;
}){
  const [presets,setPresets]=useState<Stored[]>(()=>read(dir));
  const [name,setName]=useState("");
  const nameInput=useRef<HTMLInputElement>(null);
  const [busy,setBusy]=useState(false);
  const [selected,setSelected]=useState<Record<string,string>|null>(null);
  const [rollback,setRollback]=useState<{id:string;name:string;files:number}>();
  const [loadError,setLoadError]=useState("");
  const [loadRev,setLoadRev]=useState(0);
  const [importError,setImportError]=useState("");
  const [importRoute,setImportRoute]=useState("");
  const [review,setReview]=useState<{preset:GamePreset;mode:"import"} | {preset:Stored;mode:"apply"}>();
  const [confirmingId,setConfirmingId]=useState<string|null>(null);
  const cancelButton=useRef<HTMLButtonElement>(null);
  const returnFocusId=useRef<string|null>(null);
  const reviewCancel=useRef<HTMLButtonElement>(null);
  const importButton=useRef<HTMLButtonElement>(null);
  const returnToApply=useRef<string|null>(null);
  const returnToImport=useRef(false);
  useLayoutEffect(()=>{
    if (review) {
      const dialog=reviewCancel.current?.closest("dialog");
      dialog?.querySelector(".modal-body")?.scrollTo(0,0);
      reviewCancel.current?.focus();
    } else if (returnToImport.current) {
      returnToImport.current=false;
      importButton.current?.focus();
    }
  },[review]);
  useLayoutEffect(()=>{
    if (confirmingId !== null) cancelButton.current?.focus();
  },[confirmingId]);
  const cancelConfirm=()=>{
    returnFocusId.current=confirmingId;
    setConfirmingId(null);
  };
  useEffect(()=>{setPresets(read(dir));setName("");setConfirmingId(null);setReview(undefined);setImportError("");setImportRoute("");nameInput.current?.focus();},[dir]);
  useEffect(()=>{
    let alive=true;
    setSelected(null);
    setRollback(undefined);
    setLoadError("");
    void getBridge().librarySelection(dir,true).then(result=>{
      if (!result.ok || !result.selected) throw Error(result.message||t("组件读取失败"));
      if (alive) {setSelected(result.selected);setRollback(result.presetRollback);}
    }).catch(error=>{if (alive) setLoadError(errorText(error));});
    return()=>{alive=false;};
  },[dir,loadRev]);
  const store=(update:(previous:Stored[])=>Stored[])=>{
    savePresets(localStorage,dir,update(readPresets(localStorage,dir)));
    setPresets(read(dir));
  };
  const hasPendingVersion = Object.values((current.components || {}) as Record<string,string>).some(value =>
    value === LATEST_OPTION_VALUE || value.startsWith(CANDIDATE_PREFIX) || value.startsWith(PACK_PREFIX));
  const save=()=>{
    try{
      if (!selected || busy || !name.trim() || hasPendingVersion) return;
      const components=Object.fromEntries(Object.entries({...selected,...current.components as Record<string,string>}).filter(([,value])=>value));
      const preset=describeBuilds(createPreset({name,gameName,route,settings:{...current,components,componentsComplete:true}}),library);
      if (!hasSettings(preset.settings)) throw Error(t("此路线当前没有可保存的桌面参数"));
      store(previous=>[{...preset,id:crypto.randomUUID()},...previous]);setName("");message(t("预设已保存"), "ok");
    }catch(error){message(errorText(error), "error");}
  };
  const apply=(preset:GamePreset)=>{
    if (!presetMatches(preset,route,gameName) || !hasSettings(preset.settings)) return;
    const settings={...preset.settings};
    if (settings.componentsComplete) {
      if (!selected) return;
      const target=settings.components as Record<string,string>;
      const names=new Set([...Object.keys(selected),...Object.keys(target)]);
      settings.components=Object.fromEntries([...names].filter(key=>(selected[key]||"")!==(target[key]||"")).map(key=>[key,target[key]||""]));
    }
    const pinnedModelPackage=(preset.settings.components as Record<string,string>|undefined)?.["dlss-nr"];
    onApply(settings,preset.name,pinnedModelPackage);onClose();message(t("预设已载入草稿，请检查变更预览"), "info");
  };
  const exportPreset=async(preset:Stored)=>{
    setBusy(true);try{
      const {id:_id,...value}=preset;
      const result=await getBridge().presetExport(value);
      if(result.ok)message(t("预设已安全导出"), "ok");
      else if(!result.cancelled)message(result.message||t("导出失败"), "error");
    }catch(error){message(errorText(error), "error");}finally{setBusy(false);}
  };
  const importPreset=async()=>{
    setImportError("");
    setImportRoute("");
    setBusy(true);try{
      const result=await getBridge().presetImport();
      if(result.ok&&result.preset){
        const preset=parsePreset(JSON.stringify(result.preset));
        if(!presetMatches(preset,route,gameName)){setImportRoute(preset.route);throw Error(t("预设路线与当前游戏配置路线不一致"));}
        setConfirmingId(null);
        setReview({preset,mode:"import"});
      }else if(!result.cancelled)setImportError(result.message||t("导入失败"));
    }catch(error){setImportError(errorText(error));}finally{setBusy(false);}
  };
  const effective={...selected,...current.components as Record<string,string>};
  if (review) {
    const importing=review.mode==="import";
    const rows=comparePreset(review.preset,library,effective);
    const blocked=!importing && rows.some(row=>row.state==="different-files");
    const cancel=()=>{
      returnToImport.current=importing;
      if (review.mode==="apply") returnToApply.current=review.preset.id;
      setReview(undefined);setImportError("");
    };
    const confirm=()=>{
      if (!importing) return apply(review.preset);
      try {
        store(previous=>[{...review.preset,id:crypto.randomUUID()},...previous]);
        cancel();
        message(t("预设已导入，确认后再应用"),"ok");
      } catch (error) {setImportError(errorText(error));}
    };
    return <Modal title={t(importing?"导入前核对":"载入草稿前核对")} onClose={cancel} className="preset-review-dialog"
      footer={<>
        <button type="button" ref={reviewCancel} onClick={cancel}>{t("取消")}</button>
        <button type="button" className="primary" disabled={blocked} onClick={confirm}>
          {t(importing?"仅导入预设":"载入草稿")}
        </button>
      </>}>
      <PresetReview preset={review.preset} rows={rows} library={library}/>
      {blocked && <p className="error" role="alert">{t("同一包的文件指纹已变化，请先核对本机组件。")}</p>}
      {importError && <p className="error" role="alert">{t(importError)}</p>}
      {!library && !!rows.length && <p className="footnote" role="status">
        {catalogError || t("正在读取组件…")} {catalogError && <button type="button" onClick={retryCatalog}>{t("重试")}</button>}
      </p>}
      <p className="footnote">{t(importing?"导入只保存到本地预设列表，不会修改草稿。":"载入后仍需检查变更预览，确认后才会写入游戏。")}</p>
    </Modal>;
  }
  return <Modal title={t("本地配置预设")} onClose={onClose} closeDisabled={busy}
    onCancel={confirmingId !== null ? cancelConfirm : () => { if (!busy) onClose(); }} footer={<>
    <button type="button" ref={importButton} disabled={busy} onClick={()=>void importPreset()}><Upload size={14} aria-hidden="true"/>{t("导入预设")}</button>
    <button type="button" disabled={busy} onClick={onClose}>{t("关闭")}</button>
  </>}>
    <form className="preset-create" onSubmit={event=>{event.preventDefault();save();}}>
      <label>
        <span>{t("预设名称")}</span>
        <input ref={nameInput} className="text-field" value={name} maxLength={80} placeholder={t("例如：画质优先、低延迟")} onChange={event=>setName(event.target.value)}/>
      </label>
      <button type="submit" className="primary" disabled={!name.trim()||busy||!selected||hasPendingVersion}><Save size={14} aria-hidden="true"/>{t("保存当前配置")}</button>
    </form>
    {hasPendingVersion&&<p className="footnote">{t("预设会记录具体的组件版本。请先应用当前版本选择，或改选已缓存的固定版本再保存预设。")}</p>}
    {importError&&<p className="error preset-import-error" role="alert">{t(importError)}</p>}
    {importRoute&&<p className="footnote">{t("导入的预设属于「{0}」，当前路线为「{1}」。",[t(gameRouteLabels[importRoute]||importRoute),t(gameRouteLabels[route]||route)])}</p>}
    <p className="footnote">{t("应用预设只修改未提交的草稿，仍需经过变更预览。导出不包含游戏路径、令牌或本机诊断开关。")}</p>
    {gameManaged&&<p className="footnote">{t("当前补帧模式由游戏菜单管理。预设仅保存可在桌面应用的参数和组件选择。")}</p>}
    {loadError&&<p className="error" role="alert">{t(loadError)} <button type="button" onClick={()=>setLoadRev(v=>v+1)}>{t("重试")}</button></p>}
    {rollback && <div className="preset-row preset-rollback">
      <div><strong>{t("上次预设的组件变更")}</strong><small>{tWithLiterals("{0} · 已替换 {1} 个组件文件",[rollback.name,rollback.files])}</small></div>
      <button type="button" disabled={busy} onClick={()=>onUndoComponents(rollback.id)}>{t("预览撤销组件变更")}</button>
    </div>}
    {presets.length?<div className="preset-list">{presets.map(preset=>{
      const compatible=presetMatches(preset,route,gameName);
      const reason=!compatible?"预设路线与当前游戏配置路线不一致":!hasSettings(preset.settings)?"此预设未记录可应用的参数":"";
      return <article className="preset-row" key={preset.id}>
      <div><strong>{preset.name}</strong><small>{dateTime(preset.createdAt)} · {t(gameRouteLabels[preset.route]||preset.route)}</small>{reason&&<small className="preset-reason">{t(reason)}</small>}</div>
      <div className="inline-actions">
        {confirmingId===preset.id ? <>
          <button type="button" className="danger" disabled={busy} onClick={()=>{try{store(previous=>previous.filter(row=>row?.id!==preset.id));setConfirmingId(null);message(t("预设已删除"), "ok");nameInput.current?.focus();}catch(error){message(errorText(error), "error");}}}>{t("确认删除")}</button>
          <button ref={cancelButton} type="button" disabled={busy} onClick={cancelConfirm}>{t("取消")}</button>
        </> : <>
          <button type="button" ref={button=>{
            if(button && returnToApply.current===preset.id) {
              returnToApply.current=null;
              button.focus();
            }
          }} disabled={busy||!!reason||(!!preset.settings.componentsComplete&&!selected)}
            onClick={()=>{setImportError("");setConfirmingId(null);
              if (comparePreset(preset,library,effective).length) setReview({mode:"apply",preset});
              else apply(preset);
            }}>{t("应用")}</button>
          <button type="button" className="icon-button" disabled={busy} data-tooltip={t("安全导出")} aria-label={tWithLiterals("导出预设 {0}",[preset.name])} onClick={()=>void exportPreset(preset)}><Download size={14} aria-hidden="true"/></button>
          <button ref={button=>{
            if (button && returnFocusId.current===preset.id) {
              returnFocusId.current=null;
              button.focus();
            }
          }} type="button" className="icon-button danger" disabled={busy} data-tooltip={t("删除")} aria-label={tWithLiterals("删除预设 {0}",[preset.name])} onClick={()=>setConfirmingId(preset.id)}><Trash2 size={14} aria-hidden="true"/></button>
        </>}
      </div>
    </article>;})}</div>:<Empty>{t("当前游戏还没有本地预设。")}</Empty>}
  </Modal>;
}
