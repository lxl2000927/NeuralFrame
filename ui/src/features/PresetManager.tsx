import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {Download,Save,Trash2,Upload} from "lucide-react";
import {Empty, Modal} from "../components";
import {getBridge} from "../bridge";
import {dateTime,t} from "../i18n";
import {errorText,gameRouteLabels} from "../domain";
import {readPresets, savePresets} from "../presetStorage";
import type {GamePreset, MessageFn} from "../types";
import {createPreset,parsePreset,presetMatches} from "../../../src/core/preset-contract.js";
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
export function PresetManager({dir,gameName,route,current,gameManaged,onApply,onUndoComponents,onClose,message}:{
  dir:string;gameName:string;route:string;current:Record<string,unknown>;
  gameManaged:boolean;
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
  const [confirmingId,setConfirmingId]=useState<string|null>(null);
  const cancelButton=useRef<HTMLButtonElement>(null);
  const returnFocusId=useRef<string|null>(null);
  useLayoutEffect(()=>{
    if (confirmingId !== null) cancelButton.current?.focus();
  },[confirmingId]);
  const cancelConfirm=()=>{
    returnFocusId.current=confirmingId;
    setConfirmingId(null);
  };
  useEffect(()=>{setPresets(read(dir));setName("");setConfirmingId(null);setImportError("");setImportRoute("");nameInput.current?.focus();},[dir]);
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
  const save=()=>{
    try{
      if (!selected || busy || !name.trim()) return;
      const components=Object.fromEntries(Object.entries({...selected,...current.components as Record<string,string>}).filter(([,value])=>value));
      const preset=createPreset({name,gameName,route,settings:{...current,components,componentsComplete:true}});
      if (!hasSettings(preset.settings)) throw Error(t("此路线当前没有可保存的桌面参数"));
      store(previous=>[{...preset,id:crypto.randomUUID()},...previous]);setName("");message(t("预设已保存"), "ok");
    }catch(error){message(errorText(error), "error");}
  };
  const apply=(preset:Stored)=>{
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
        store(previous=>[{...preset,id:crypto.randomUUID()},...previous]);message(t("预设已导入，确认后再应用"), "ok");
      }else if(!result.cancelled)setImportError(result.message||t("导入失败"));
    }catch(error){setImportError(errorText(error));}finally{setBusy(false);}
  };
  return <Modal title={t("本地配置预设")} onClose={onClose} closeDisabled={busy}
    onCancel={confirmingId !== null ? cancelConfirm : () => { if (!busy) onClose(); }} footer={<>
    <button type="button" disabled={busy} onClick={()=>void importPreset()}><Upload size={14} aria-hidden="true"/>{t("导入预设")}</button>
    <button type="button" disabled={busy} onClick={onClose}>{t("关闭")}</button>
  </>}>
    <form className="preset-create" onSubmit={event=>{event.preventDefault();save();}}>
      <label>
        <span>{t("预设名称")}</span>
        <input ref={nameInput} className="text-field" value={name} maxLength={80} placeholder={t("例如：画质优先、低延迟")} onChange={event=>setName(event.target.value)}/>
      </label>
      <button type="submit" className="primary" disabled={!name.trim()||busy||!selected}><Save size={14} aria-hidden="true"/>{t("保存当前配置")}</button>
    </form>
    {importError&&<p className="error preset-import-error" role="alert">{t(importError)}</p>}
    {importRoute&&<p className="footnote">{t("导入的预设属于「{0}」，当前路线为「{1}」。",[t(gameRouteLabels[importRoute]||importRoute),t(gameRouteLabels[route]||route)])}</p>}
    <p className="footnote">{t("应用预设只修改未提交的草稿，仍需经过变更预览。导出不包含游戏路径、令牌或本机诊断开关。")}</p>
    {gameManaged&&<p className="footnote">{t("当前补帧模式由游戏菜单管理。预设仅保存可在桌面应用的参数和组件选择。")}</p>}
    {loadError&&<p className="error" role="alert">{t(loadError)} <button type="button" onClick={()=>setLoadRev(v=>v+1)}>{t("重试")}</button></p>}
    {rollback && <div className="preset-row preset-rollback">
      <div><strong>{t("上次预设的组件变更")}</strong><small>{t("{0} · 已替换 {1} 个组件文件",[rollback.name,rollback.files])}</small></div>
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
          <button type="button" disabled={busy||!!reason||(!!preset.settings.componentsComplete&&!selected)} onClick={()=>apply(preset)}>{t("应用")}</button>
          <button type="button" className="icon-button" disabled={busy} title={t("安全导出")} aria-label={t("导出预设 {0}",[preset.name])} onClick={()=>void exportPreset(preset)}><Download size={14} aria-hidden="true"/></button>
          <button ref={button=>{
            if (button && returnFocusId.current===preset.id) {
              returnFocusId.current=null;
              button.focus();
            }
          }} type="button" className="icon-button danger" disabled={busy} title={t("删除")} aria-label={t("删除预设 {0}",[preset.name])} onClick={()=>setConfirmingId(preset.id)}><Trash2 size={14} aria-hidden="true"/></button>
        </>}
      </div>
    </article>;})}</div>:<Empty>{t("当前游戏还没有本地预设。")}</Empty>}
  </Modal>;
}
