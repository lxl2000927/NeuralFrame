import { ChevronRight, TriangleAlert } from "lucide-react";
import { useCallback, useLayoutEffect, useRef } from "react";
import { VersionPicker } from "../GlassControls";
import { Empty, Row } from "../components";
import { InstalledFiles } from "./InstalledFiles";
import { t } from "../i18n";
import type { FileRow, Library, MessageFn } from "../types";
import { canTargetFile, sameDigest, versionShortcuts } from "./fileTargets";

type Package = Library["packages"][number];

function eligiblePackages(library:Library, rows:FileRow[], gpuSm?: string | null, nvidiaPresent?: boolean | null) {
  const targets=rows.filter(row=>canTargetFile(row) && (row.bitness===32 || row.bitness===64));
  const key=(row:FileRow)=>row.name.toLowerCase()+"/"+row.bitness;
  const all=new Set(targets.map(key)), native=new Set(targets.filter(row=>row.nativeRuntimeTarget).map(key));
  return library.packages.filter(pkg=>fitsGame(pkg,pkg.compatibility.nativeOnly ? native : all,gpuSm,nvidiaPresent));
}
function fitsGame(pkg: Package, targetFiles: Set<string>, gpuSm?: string | null, nvidiaPresent?: boolean | null) {
  if (!pkg.present || !pkg.compatibility.ready) return false;
  if (pkg.component === "dlss-nr" && nvidiaPresent === false) return false;
  const architectures = pkg.modelRequirements?.architectures;
  if (gpuSm && architectures?.length && !architectures.includes(gpuSm)) return false;
  return pkg.files?.some(file => targetFiles.has(file.rel.toLowerCase() + "/" + file.bitness));
}

export function packageVersionLabel(pkg:Package) {
  const versions=[pkg.version,...(pkg.compatibility.releaseVersions || [])];
  if (versions.length===1) return pkg.version;
  return t("{0}（文件相同）",[versions.sort((a,b)=>b.localeCompare(a,undefined,{numeric:true})).join(" / ")]);
}
function versionOptions(packages: Package[]) {
  const options = packages.map(pkg => [pkg.id, [packageVersionLabel(pkg),pkg.source && t(pkg.source)].filter(Boolean).join(" · ")]);
  const labels = new Set<string>(), duplicates = new Set<string>();
  for (const [,label] of options) {
    if (labels.has(label)) duplicates.add(label);
    labels.add(label);
  }
  return options.sort((a,b) => b[1].localeCompare(a[1],undefined,{numeric:true}))
    .map(([id,label]) => [id,duplicates.has(label) ? label + " · " + id.slice(0,12) : label]);
}

export function canPreviewComponentSelection(
  library: Library | null | undefined,
  rows: FileRow[] | undefined,
  selection: Record<string, string>,
  gpuSm?: string | null,
  nvidiaPresent?: boolean | null,
) {
  if (!library || !rows) return false;
  const saved = library.profile?.selected || {};
  const eligible = eligiblePackages(library,rows,gpuSm,nvidiaPresent);
  const count = Object.keys(selection).length;
  const invalid = Object.entries(selection).some(([component, id]) => !eligible.some(pkg => pkg.component === component && pkg.id === id));
  return !invalid && (count > 0 || Object.keys(saved).length > 0);
}

export function GameComponentVersions({dir, message, library, rows, selection, pending, combination, gpuSm, nvidiaPresent, manageNeuralInGraphics = false, focusFixedModel, onOpenGraphics, busy,
  onChange, onBrowse}: {
  dir: string; message: MessageFn;
  library: Library; rows: FileRow[]; selection: Record<string,string>; pending: Record<string,string>;
  combination: string[]; gpuSm?: string | null; nvidiaPresent?: boolean | null; manageNeuralInGraphics?: boolean;
  focusFixedModel?: boolean; onOpenGraphics?: () => void; busy: boolean;
  onChange: (pending: Record<string,string>) => void;
  onBrowse: () => void;
}) {
  const saved = library.profile?.selected || {};
  const eligible = eligiblePackages(library,rows,gpuSm,nvidiaPresent);
  const choices = useRef<HTMLDetailsElement>(null);
  const focused = useRef(false);
  const withdrawn = library.updates?.withdrawn?.filter(row => saved[row.component] === row.packageId ||
    library.packages.find(pkg => pkg.id === row.packageId)?.files?.some(file =>
      rows.some(installed => installed.present && installed.name.toLowerCase() === file.rel.toLowerCase() && sameDigest(installed.sha256, file.sha256)))) || [];
  const hideNeuralDropdown = Boolean(!focusFixedModel && manageNeuralInGraphics && !saved["dlss-nr"] && !pending["dlss-nr"]);
  const hasEligibleNeural = eligible.some(pkg => pkg.component === "dlss-nr");
  // A saved or drafted override must remain clearable after a game update or cache removal.
  const components = new Set([
    ...eligible.map(pkg => pkg.component).filter(id => !(hideNeuralDropdown && id === "dlss-nr")),
    ...Object.keys(saved),
    ...Object.keys(pending),
    ...(focusFixedModel ? ["dlss-nr"] : []),
  ]);
  const count = Object.keys(selection).length;
  const pendingCount = Object.keys(pending).length;
  function change(component: string, id: string) {
    const next = {...pending};
    if (id === (saved[component] || "")) delete next[component]; else next[component] = id;
    onChange(next);
  }
  const focusVersion = useCallback((component: string) => {
    const details = choices.current;
    const label = t(library.definitions[component]?.name || component);
    const control = details?.querySelector<HTMLInputElement>(`input[role="combobox"][aria-label="${CSS.escape(label)}"]`);
    if (!details || !control) return false;
    details.open = true;
    if (control.disabled) {
      const row = control.closest<HTMLElement>(".setting-row");
      if (!row) return false;
      row.tabIndex = -1;
      row.focus();
    } else control.focus();
    return true;
  },[library.definitions]);
  useLayoutEffect(() => {
    if (focusFixedModel && !focused.current && !busy) focused.current = focusVersion("dlss-nr");
  },[focusFixedModel,busy,focusVersion]);
  function openVersion(component: string) {
    if (busy) return;
    if (component === "dlss-nr" && hideNeuralDropdown) onOpenGraphics?.();
    else focusVersion(component);
  }
  const shortcut = versionShortcuts(eligible);
  const files = rows.length ? (
    <InstalledFiles key={dir} dir={dir} rows={rows} library={library} busy={busy}
      selection={selection} pending={pending} saved={saved} message={message}
      versionFor={shortcut} modelInGraphics={hideNeuralDropdown} onVersion={openVersion}/>
  ) : <Empty>{t("尚未安装受管理的组件。")}</Empty>;

  const modelLink = hideNeuralDropdown && hasEligibleNeural && onOpenGraphics && (
    <div className="inline-actions">
      <span className="muted">{t("DLSS 神经渲染模型请在「画质与补帧」中统一选择。")}</span>
      <button type="button" disabled={busy} onClick={onOpenGraphics}>{t("前往画质与补帧")}</button>
    </div>
  );
  if (!components.size && !withdrawn.length) {
    return <>{files}{modelLink && <section className="game-version-settings" aria-label={t("组件版本设置")}>{modelLink}</section>}</>;
  }

  return <>{files}<section className="game-version-settings" aria-label={t("组件版本设置")}>
    {withdrawn.map(row => <div className="warning-banner" role="note" key={row.provider + row.tag + row.packageId}>
      <TriangleAlert size={16} aria-hidden="true"/>
      <div className="inline-actions"><span>{t("{0} {1} 已退出上游正式发布列表。当前游戏版本已保留。", [t(library.definitions[row.component]?.name || row.component), row.tag])}</span>
        {eligible.some(pkg => pkg.component === row.component && pkg.id !== row.packageId) &&
          <button type="button" disabled={busy} onClick={() => openVersion(row.component)}>{t("选择其他版本")}</button>}
      </div>
    </div>)}
    <details className="advanced game-version-overrides" ref={choices}>
      <summary><ChevronRight size={16}/><span>{t("自定义组件版本")}</span>
        <small key={`${pendingCount}-${count}`} className={pendingCount ? "num-flash" : undefined} data-dirty={pendingCount > 0 || undefined}>
          {pendingCount ? t("待应用 {0} 项", [pendingCount]) : count ? t("已指定 {0} 项",[count]) : t("跟随推荐组合")}
        </small>
      </summary>
      {combination.length > 0 && (
        <p className="combination-baseline">
          <span>{t("当前推荐组合基准")} · </span>
          <strong data-copyable>{combination.join(" · ")}</strong>
        </p>
      )}
      <p className="muted">{t("可为当前游戏指定已入库的版本。改回「跟随推荐组合」后，下次应用配置时使用组合版本。需要立即还原磁盘文件时，请使用回滚。")}</p>
      {[...components].map(id => {
        const packages = eligible.filter(pkg => pkg.component === id);
        const value = selection[id] || "";
        const unavailable = value && !packages.some(pkg => pkg.id === value);
        const options = [["", t("跟随推荐组合")], ...versionOptions(packages)];
        if (unavailable) {
          const version = library.packages.find(pkg => pkg.id === value)?.version;
          options.push([value, version ? t("{0}（当前不可用）",[version]) : t("原指定版本已不可用")]);
        }
        const name = t(library.definitions[id]?.name || id);
        const selectedPkg = value ? packages.find(pkg => pkg.id === value) : undefined;
        const filenames = new Set((selectedPkg ? [selectedPkg] : packages)
          .flatMap(pkg => (pkg.files || []).map(file => file.rel.toLowerCase() + "/" + file.bitness)));
        const nativeOnly = selectedPkg?.compatibility.nativeOnly;
        const diskVersions = [...new Set(rows.filter(row => canTargetFile(row) && (!nativeOnly || row.nativeRuntimeTarget) &&
          filenames.has(row.name.toLowerCase() + "/" + row.bitness)).flatMap(row => row.version ? [row.version] : []))];
        const isPending = Object.hasOwn(pending, id);
        const targetLabel = selectedPkg ? [packageVersionLabel(selectedPkg),t(selectedPkg.source)].filter(Boolean).join(" · ") : value || t("跟随推荐组合");
        const hint = unavailable ? t("文件或适用条件已变化，请重新选择。")
          : isPending && diskVersions.length ? `${t("磁盘版本")} ${diskVersions.join(" / ")} → ${targetLabel}`
          : isPending ? t("待应用") + " · " + targetLabel
          : diskVersions.length ? t("磁盘版本") + " · " + diskVersions.join(" / ") : undefined;
        return <Row key={id} label={name} hint={hint} copyHint={!unavailable && diskVersions.length > 0}>
          <VersionPicker label={name} value={value} disabled={busy || options.length === 1} options={options}
            unavailable={unavailable ? value : undefined} change={next => change(id,next)}/>
        </Row>;
      })}
      {!components.size && <p>{t("当前没有可单独替换的已入库版本。")}</p>}
      {modelLink}
      <div className="inline-actions">
        <button type="button" disabled={busy} onClick={onBrowse}>{t("打开组件库")}</button>
        {!!count && <button type="button" disabled={busy} onClick={() =>
          onChange(Object.fromEntries(Object.keys(saved).map(id => [id,""])))}>{t("全部跟随推荐")}</button>}
      </div>
    </details>
  </section></>;
}
