import { t, dateTime } from "../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileUp, HardDrive, Trash2, Globe, GitBranch, ChevronDown, ChevronRight, History, RefreshCw, TriangleAlert, Info } from "lucide-react";
import { getBridge } from "../bridge";
import { readDownloadSources, saveDownloadSources, subscribeDownloadSources } from "../downloadSources.ts";
import { useWindowReturn } from "../useWindowReturn";
import { Checkbox, Empty, Loading, Modal, Select } from "../components";
import { errorText, size } from "../domain";
import { LibraryComponents } from "./LibraryComponents";
import { ComponentAccess, VersionSource, useTimeLeft } from "./ComponentAccess";
import { buildLabel, catalogAdditionResolver, groupLibrary, latestSourceAdditions, updateReadiness } from "./libraryCatalog";
import {
  INVALID_TOKEN_ERROR,
  RATE_LIMIT_ERROR,
  describeLibraryUpdates,
  lastReleaseCheck,
  primaryUpdateNotice,
  type UpdateStatusBanner,
} from "./libraryUpdateStatus";
import type { ComponentAddition, ComponentAdditions, Library as LibraryData, MessageFn, NoticeAction, RemovableVersion, Updates } from "../types";
import type { Run } from "./Games";

function additionReadiness(resolve:ReturnType<typeof catalogAdditionResolver>, item:ComponentAddition, gpu:{sm?:string|null;nvidiaPresent?:boolean|null}) {
  const match = resolve(item);
  return t(match ? updateReadiness(match.row,gpu.sm || null,gpu.nvidiaPresent) : "未验证");
}

function additionBuildTag(resolve:ReturnType<typeof catalogAdditionResolver>, item:ComponentAddition) {
  const match = resolve(item);
  const label = match ? buildLabel(match.row) : "";
  return label ? t(label) : "";
}

const noCandidates: Updates["candidates"] = [];


function additionsSummary(items: ComponentAddition[]) {
  return t("{0} 个组件有新增，共 {1} 个版本。", [new Set(items.map(item => item.component)).size, items.length]);
}

function additionLabel(item: ComponentAddition, definitions?: LibraryData["definitions"]) {
  return [t(definitions?.[item.component]?.name || item.component), item.version].join(" · ");
}

function StatusBannerRow({ banner, active }: { banner: UpdateStatusBanner; active: boolean }) {
  const ms = useTimeLeft(active ? banner.countdownUntil : undefined);
  const ready = !!(active && banner.countdownUntil && ms <= 0);
  if (ready && banner.id === "api-cooldown-background") return null;
  const tone = ready ? "info" : banner.tone;
  const Icon = tone === "info" ? Info : TriangleAlert;
  return (
    <div
      className="warning-banner library-status-banner"
      data-status-kind={banner.kind}
      data-tone={tone}
      role="status"
      title={banner.title}
    >
      <Icon size={16} aria-hidden="true" />
      <span>
        {ready ? t("上次刷新遇到 GitHub 限流，现在可以重新检查版本。") : banner.text}
        {banner.countdownUntil && ms > 0 && " " + (ms > 60000
          ? t("约剩 {0} 分钟。", [Math.ceil(ms / 60000)])
          : t("剩余约 {0} 秒", [Math.ceil(ms / 1000)]))}
      </span>
    </div>
  );
}

function UpdateStatusBanners({ active, banners }: { active: boolean; banners: UpdateStatusBanner[] }) {
  if (!banners.length) return null;
  return (
    <>
      {banners.map(banner => (
        <StatusBannerRow key={banner.id} banner={banner} active={active} />
      ))}
    </>
  );
}

function libraryError(
  result: { message?: string; code?: string },
  fallback: string,
) {
  return (
    result.message ||
    (result.code === "errJobBusy"
      ? t("另一项操作正在进行，请稍后重试。")
      : fallback)
  );
}
export function Library({
  active,
  navigate,
  downloadVersion,
  onVersionsRemoved,
  run,
  busy,
  message,
  refreshToken = 0,
}: {
  active: boolean;
  navigate: (page:string) => void;
  downloadVersion: (id: string, cached: boolean) => Promise<boolean>;
  onVersionsRemoved: () => void;
  run: Run;
  busy: boolean;
  message: MessageFn;
  refreshToken?: number;
}) {
  const [data, setData] = useState<LibraryData | null>(null),
    [error, setError] = useState(""),
    [rev, setRev] = useState(0);
  const [checking, setChecking] = useState(false),
    [updates, setUpdates] = useState<Updates | null>(null);
  const checkingRef = useRef(false);
  const [importComponent, setImportComponent] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [viewingAdditions, setViewingAdditions] = useState<(ComponentAdditions & {sourceSummary?:boolean}) | null>(null);
  const [location, setLocation] = useState<{item: ComponentAddition; request: number} | null>(null);
  const locationSequence = useRef(0);
  const recent = updates?.recentAdditions;
  const locate = useCallback((item: ComponentAddition) => {
    navigate("library");
    setViewingAdditions(null);
    setLocation({item, request: ++locationSequence.current});
  }, [navigate]);
  useEffect(() => {
    if (!active) {
      setViewingAdditions(null);
      setLocation(null);
      cacheRequest.current++;
      setCache(undefined);
      setLoadingCache(false);
    }
  }, [active]);
  const cacheButton = useRef<HTMLButtonElement>(null);
  const cacheRequest = useRef(0);
  const [cache, setCache] = useState<LibraryData["cache"]>();
  const [loadingCache, setLoadingCache] = useState(false);
  const [removalOpen, setRemovalOpen] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [cacheComponent,setCacheComponent] = useState("");
  const [cacheAge,setCacheAge] = useState("0");
  const [importError, setImportError] = useState("");
  const [gpu, setGpu] = useState<{sm?: string | null; nvidiaPresent?: boolean | null}>({});
  const showVersions=!!viewingAdditions;
  const resolveRecent = useMemo(()=>catalogAdditionResolver(showVersions && data ? groupLibrary(data,updates?.candidates || noCandidates,false,updates?.withdrawn) : []),[showVersions,data,updates]);
  const importing = active && importOpen;
  const returnRevision = useWindowReturn(active, busy || importing || checking);
  const closeImport = () => {
    setImportError("");
    setImportOpen(false);
  };
  const submitImport = async () => {
    setImportError("");
    const ok = await run(async () => {
      try {
        const result = await getBridge().libraryImport(importComponent);
        if (!result.ok && !result.cancelled)
          setImportError(libraryError(result, t("操作未完成")));
        return result;
      } catch (error) {
        setImportError(errorText(error));
        throw error;
      }
    });
    if (ok) closeImport();
  };
  useEffect(() => {
    if (!active) return;
    let alive = true;
    getBridge()
      .libraryComponents(undefined, "catalog")
      .then((r) => {
        if (alive) {
          if (!r.ok) throw Error(libraryError(r, t("组件读取失败")));
          setData(r);
          setUpdates((current) =>
            current && lastReleaseCheck(current) > lastReleaseCheck(r.updates)
              ? current
              : r.updates || null,
          );
          setError("");
        }
      })
      .catch((e) => {
        if (alive) setError(errorText(e) || t("组件读取失败"));
      });
    return () => {
      alive = false;
    };
  }, [active, rev, refreshToken, returnRevision]);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    // Use the physical GPU, never the user's chosen tuning profile. This cached
    // hardware read runs independently and does not hold up the component list.
    const updateGpu = (sm?: string | null, nvidiaPresent?: boolean | null) => {
      if (!alive) return;
      // A warm tab switch normally gets the same adapter before the catalog.
      // Avoid rendering the previous catalog again while the new one loads.
      setGpu(current => current.sm === sm && current.nvidiaPresent === nvidiaPresent
        ? current : {sm, nvidiaPresent});
    };
    getBridge()
      .enhancedHardware(false, false)
      .then((result) => {
        const adapter = result.ok ? result.hardware?.gpu : undefined;
        updateGpu(adapter?.architecture?.sm, adapter?.nvidiaPresent);
      })
      .catch(() => updateGpu());
    return () => {
      alive = false;
    };
  }, [active, rev, refreshToken, returnRevision]);
  const refresh = () => setRev((v) => v + 1);
  const openCache = async () => {
    const request = ++cacheRequest.current;
    setLoadingCache(true);
    try {
      const result = await getBridge().libraryCacheInfo();
      if (request !== cacheRequest.current) return;
      if (!result.ok || !result.cache) throw Error(libraryError(result,t("组件读取失败")));
      setCache(result.cache);
    } catch (cause) { if (request === cacheRequest.current) message(errorText(cause),"error"); }
    finally { if (request === cacheRequest.current) setLoadingCache(false); }
  };
  const cleanCache = async () => {
    setCleaning(true);
    try {
      await run(async () => {
        const result = await getBridge().libraryCleanCache({component:cacheComponent,olderThanDays:Number(cacheAge)});
        if (!result.ok) throw Error(result.message || t("缓存清理失败"));
        setCache(undefined);
        message(t("已清理 {0} 个版本，释放约 {1}。", [result.removedPackages || 0, size(result.removedBytes || 0)]) + (result.warning ? ` ${result.warning}` : ""), result.warning ? "info" : "ok");
        return result;
      });
    } finally { setCleaning(false); }
  };
  const cacheRows = cache?.packages.filter(row=>(!cacheComponent||row.component===cacheComponent) &&
    (cacheAge==="0"||Date.parse(row.lastUsedAt||row.at||"")<Date.now()-Number(cacheAge)*86400000)) || [];
  const cacheComponents = [...new Set(cache?.packages.map(row=>row.component)||[])];
  const checkUpdates = useCallback(
    async (notify = true, definitions?: LibraryData["definitions"]) => {
      if (checkingRef.current) return;
      checkingRef.current = true;
      setChecking(true);
      try {
        const r = await getBridge().libraryCheck(notify);
        if (!r.ok) throw Error(libraryError(r, t("无法检查组件更新")));
        setUpdates(r);
        if (r.cancelled) {
          if (notify) message(r.message || t("已取消检查，保留上次结果。"), "info");
        } else if (notify) {
          let sourceNotice = primaryUpdateNotice(r);
          if (!sourceNotice && r.cached && r.nextCheckAt)
            sourceNotice = t("已显示上次检查结果。可在 {0} 后重新检查。", [dateTime(r.nextCheckAt)]);
          if (!sourceNotice && r.errors.length)
            sourceNotice = t("部分来源检查失败，请查看组件库中的来源提示。");
          let releaseNotice = "";
          const fresh = r.freshAdditions || [];
          let actions: NoticeAction[] | undefined;
          if (fresh.length) {
            const resolve = catalogAdditionResolver(groupLibrary(data || {packages:[],runtimePacks:[]},r.candidates,false,r.withdrawn));
            const single = fresh.length === 1;
            releaseNotice = single ? t("发现新版本 · {0}", [additionLabel(fresh[0], definitions)]) : additionsSummary(fresh);
            actions = fresh.slice(0, 3).map(item => ({
              label: single ? item.assetName || t("查看版本") : additionLabel(item, definitions),
              detail: [additionReadiness(resolve,item,gpu),additionBuildTag(resolve,item),single ? item.repo : item.assetName || item.repo].filter(Boolean).join(" · "),
              onClick: () => locate(item),
            }));
            if (fresh.length > 3) {
              const batch = {checkedAt: r.checkedAt || "", items: fresh};
              actions.push({label: t("查看全部"), onClick: () => {
                navigate("library");
                setViewingAdditions(batch);
              }});
            }
          } else if (r.initialCheck) {
            const count = r.candidates.filter(item => !item.stale).length;
            releaseNotice = t("首次检查，已收录 {0} 条版本记录。", [count]);
          } else if (!sourceNotice) {
            releaseNotice = r.cached ? t("已显示上次检查结果。")
              : t("检查完成，组件库未发现新的发布版本。");
          }
          const summary = [releaseNotice, sourceNotice].filter(Boolean).join(" ");
          if (!fresh.length && r.candidates.length) {
            const items=latestSourceAdditions(r.candidates);
            if (items.length) actions=[{label:t("查看验证状态"),onClick:()=>{
              navigate("library");
              setViewingAdditions({checkedAt:r.checkedAt || "",items,sourceSummary:true});
            }}];
          }
          if (summary) message(summary, "info", actions);
        }
      } catch (e) {
        message(errorText(e), "error");
      } finally {
        checkingRef.current = false;
        setChecking(false);
      }
    },
    [message, locate, navigate, data, gpu],
  );
  const updateSummary = useMemo(() => describeLibraryUpdates(updates), [updates]);
  const toolbar = (
    <div className="inline-actions library-actions">
      {checking ? (
        <button onClick={() => void getBridge().libraryCancel()}>
          <RefreshCw size={14} className="refresh-spinning" aria-hidden="true" />
          {t("取消检查")}
        </button>
      ) : (
        <button disabled={busy} onClick={() => void checkUpdates(true, data?.definitions)}>
          <RefreshCw size={14} aria-hidden="true" />
          {t("检查更新")}
        </button>
      )}
      <button type="button" onClick={() => setViewingAdditions(recent || {checkedAt: "", items: []})} data-recent-additions="">
        <History size={15} aria-hidden="true" />{t("最近新增")}{!!recent?.items.length && <span className="managed-count">{recent.items.length}</span>}
      </button>
      <button type="button" ref={cacheButton} aria-busy={loadingCache || undefined} disabled={busy || checking || loadingCache || !data} onClick={() => void openCache()}>
        <HardDrive size={15} aria-hidden="true" />
        {t("缓存管理")}
      </button>
      <button type="button" disabled={busy || checking || !data} onClick={() => setRemovalOpen(true)}>
        <Trash2 size={15} aria-hidden="true" />{t("删除版本")}
      </button>
      <button
        type="button"
        disabled={busy || checking || !data}
        onClick={() => {
          setImportComponent("");
          setImportError("");
          setImportOpen(true);
        }}
      >
        <FileUp size={15} aria-hidden="true" />
        {t("导入")}
      </button>
    </div>
  );
  return (
    <div className="page-scroll library-page">
      <div className="library-intro">
        <p className="muted">
          {t("下载只加入组件库；选择版本和应用配置请前往游戏页。")}
        </p>
        <small className="library-update-status">
          {updateSummary.lastCheckAt
            ? t("上次检查：{0}", [dateTime(updateSummary.lastCheckAt)])
            : t("尚未获取组件版本，可检查更新。")}
        </small>
        {!updateSummary.neverChecked && (
          <small className="library-update-status" data-last-success="">
            {updateSummary.lastSuccessAt
              ? updateSummary.lastSuccessScope === "partial"
                ? t("最后成功时间：{0}（部分来源）", [dateTime(updateSummary.lastSuccessAt)])
                : t("最后成功同步：{0}", [dateTime(updateSummary.lastSuccessAt)])
              : t("最后成功时间：尚无记录（首次无缓存）")}
          </small>
        )}
        {updateSummary.staleCount > 0 && (updateSummary.indexProblem || updateSummary.partialSources || updateSummary.rateLimited) && (
          <small className="library-update-status library-stale-note" data-stale-count={updateSummary.staleCount}>
            {t("保留旧记录 {0} 条", [updateSummary.staleCount])}
          </small>
        )}
        {recent && <small className="library-update-status">{t("最近新增于 {0}", [dateTime(recent.checkedAt)])}</small>}
        {updates && <VersionSource updates={updates}/>}
      </div>
      {updates?.withdrawn?.map(row =>
        <div className="warning-banner" role="note" key={row.provider + row.tag + row.packageId}>
          <TriangleAlert size={16} aria-hidden="true"/>
          <span>{t("{0} {1} 已退出上游正式发布列表。本地版本已保留，可在游戏页选择其他版本并预览。",
            [t(data?.definitions[row.component]?.name || row.component), row.tag])}</span>
        </div>)}
      <DownloadSources message={message}>
        {active && updates?.access && <ComponentAccess access={updates.access} quota={updates.quota}
          disabled={busy || checking} message={message} changed={(access, quota) =>
            setUpdates(prev => prev && {...prev, access, quota, accessProblem:undefined, apiNextCheckAt:undefined,
              errors:prev.errors.filter(e=>e.message !== INVALID_TOKEN_ERROR && e.message !== RATE_LIMIT_ERROR)})}/>}
      </DownloadSources>
      {!data && toolbar}
      {active && viewingAdditions && (
        <Modal title={viewingAdditions.sourceSummary ? "组件版本验证状态" : "最近新增"} onClose={() => setViewingAdditions(null)}>
          {viewingAdditions.items.length ? <>
            <p className="recent-additions-summary">
              {viewingAdditions.sourceSummary ? t("各发布源最近收录的版本") : additionsSummary(viewingAdditions.items)} <small>{viewingAdditions.checkedAt && dateTime(viewingAdditions.checkedAt)}</small>
            </p>
            <ul className="recent-additions-list">{viewingAdditions.items.map(item =>
              <li key={JSON.stringify([item.component, item.repo, item.tag, item.version, item.assetName])}>
                <button type="button" onClick={() => locate(item)}>
                  <span><strong>{additionLabel(item, data?.definitions)}</strong>
                    <small>{[additionReadiness(resolveRecent,item,gpu), additionBuildTag(resolveRecent,item)].filter(Boolean).join(" · ")}</small>
                    <small>{[item.repo, item.tag !== item.version && item.tag, item.assetName].filter(Boolean).join(" · ")}</small>
                  </span><ChevronRight size={16} aria-hidden="true" />
                </button>
              </li>)}</ul>
          </> : <p>{t("暂无新增记录。首次检查会建立版本基线，后续发现的新版本会显示在这里。")}</p>}
        </Modal>
      )}
      {importing && (
        <Modal
          title="导入本地组件"
          onClose={closeImport}
          closeDisabled={busy}
          footer={
            <>
              <button disabled={busy} onClick={closeImport}>{t("取消")}</button>
              <button
                className="primary"
                disabled={busy || !importComponent}
                onClick={() => void submitImport()}
              >
                {t("选择文件并导入…")}
              </button>
            </>
          }
        >
          {importError && (
            <p className="error" role="alert">
              {t(importError)}
            </p>
          )}
          <p>{t("选择组件类型后导入 DLL、插件文件或完整 ZIP 包。只加入组件库，不会立即写入游戏。")}</p>
          <Select
            label={t("导入组件类型")}
            value={importComponent}
            onChange={setImportComponent}
            disabled={busy}
            options={[
              ["", t("选择组件类型")],
              ...Object.entries(data?.definitions || {})
                .filter(([id, def]) => !def.internal && !def.pinned && (def.files?.length || id === "optiscaler"))
                .map(([id, def]) => [id, t(def.name)]),
            ]}
          />
        </Modal>
      )}
      {active && removalOpen && <VersionRemoval onClose={() => setRemovalOpen(false)} onRemoved={(count, warning) => {
        setRemovalOpen(false);
        onVersionsRemoved();
        message(t("已删除 {0} 个本地版本。", [count]) + (warning ? ' ' + warning : ''), warning ? 'info' : 'ok');
      }}/>}
      {active && cache && data && (
        <Modal
          title="组件缓存管理" returnFocus={cacheButton}
          onClose={() => !cleaning && setCache(undefined)}
          closeDisabled={cleaning}
          footer={<>
            <button disabled={cleaning} onClick={() => setCache(undefined)}>{t("关闭")}</button>
            <button className="primary" disabled={cleaning || (!cacheRows.some(row=>row.removable) && (!!cacheComponent||cacheAge!=="0"||!cache.partialBytes))} onClick={() => void cleanCache()}>
              {t(cleaning ? "正在清理…" : "清理可释放缓存")}
            </button>
          </>}
        >
          <p>{t("组件缓存共 {0}，可安全释放约 {1}（含 {2} 临时下载）。", [size(cache.totalBytes), size(cache.removableBytes), size(cache.partialBytes)])}</p>
          <p className="muted">{t("只清理未引用且可重新下载的版本与临时文件；手动导入、内置组件、游戏选择和恢复备份会保留。")}</p>
          <div className="cache-filters"><Select label={t("缓存组件筛选")} value={cacheComponent} onChange={setCacheComponent}
            options={[["",t("全部组件")],...cacheComponents.map(id=>[id,t(data.definitions[id]?.name||id)])]}/>
            <Select label={t("闲置时间")} value={cacheAge} onChange={setCacheAge} options={[["0",t("不限")],["30",t("30 天未使用")],["90",t("90 天未使用")]]}/></div>
          {cacheRows.length ? <div className="cache-table"><table>
            <thead><tr><th>{t("组件 / 版本")}</th><th>{t("最近使用")}</th><th>{t("大小")}</th><th>{t("处理方式")}</th></tr></thead>
            <tbody>{cacheRows.map(row => <tr key={row.id}>
              <td><strong>{t(data.definitions[row.component]?.name || row.component)}</strong><br /><small data-copyable>{row.version}</small></td>
              <td><small>{row.lastUsedAt?dateTime(row.lastUsedAt):row.at?t("入库 {0}",[dateTime(row.at)]):t("无使用记录")}</small></td>
              <td>{size(row.size)}</td>
              <td>{t(row.removable ? "可清理" : row.protectedReason)}</td>
            </tr>)}</tbody>
          </table></div> : <Empty>{t("没有符合当前筛选条件的缓存项。")}</Empty>}
        </Modal>
      )}
      {error && (
        <div className="error">
          {t(error)}
          <button onClick={refresh}>{t("重试")}</button>
        </div>
      )}
      {!data && !error ? (
        <Loading skeleton="rows" />
      ) : (
        data && (
          <>
            {updates && <UpdateStatusBanners active={active} banners={updateSummary.banners} />}
            <LibraryComponents
              active={active}
              data={data}
              candidates={updates?.candidates || noCandidates}
              withdrawn={updates?.withdrawn}
              recentAdditions={recent?.items}
              locateAddition={location}
              busy={busy}
              checking={checking}
              downloadVersion={downloadVersion}
              gpuSm={gpu.sm || null}
              nvidiaPresent={gpu.nvidiaPresent}
              toolbar={toolbar}
            />
            {!!data.warnings?.length && (
              <details className="advanced">
                <summary>{t("旧模型迁移提示")}</summary>
                <ul>
                  {data.warnings.map((warning, index) => (
                    <li key={index} className="path">
                      {t(warning)}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )
      )}
    </div>
  );
}

function VersionRemoval({onClose, onRemoved}: {onClose:()=>void; onRemoved:(count:number, warning?:string)=>void}) {
  const [versions, setVersions] = useState<RemovableVersion[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const [loadError, setLoadError] = useState("");
  const [removeError, setRemoveError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    getBridge().libraryRemovalVersions().then(result => {
      if (!active) return;
      if (!result.ok) throw Error(libraryError(result, t("无法读取本地版本")));
      const nextVersions = result.versions || [];
      const removable = new Set(nextVersions.filter(v => !v.reason).map(v => v.id));
      setVersions(nextVersions);
      setSelected(current => current.filter(id => removable.has(id)));
      setLoadError("");
    }).catch(cause => { if (active) setLoadError(errorText(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [revision]);
  const listStale = loading || Boolean(loadError);
  const removableIds = useMemo(() => new Set(versions.filter(v => !v.reason).map(v => v.id)), [versions]);
  const validSelected = useMemo(() => selected.filter(id => removableIds.has(id)), [selected, removableIds]);
  const canSubmit = !deleting && !listStale && validSelected.length > 0;
  const remove = async () => {
    const targets = versions.filter(v => !v.reason && selected.includes(v.id)).map(v => v.id);
    if (deletingRef.current || deleting || listStale || !targets.length) return;
    deletingRef.current = true;
    setDeleting(true);
    setRemoveError("");
    try {
      const result = await getBridge().libraryRemoveVersions(targets);
      if (!result.ok) throw Error(libraryError(result, t("删除版本失败")));
      onRemoved(result.removedVersions || 0, result.warning);
    } catch (cause) {
      setSelected([]);
      setRemoveError(errorText(cause));
      setRevision(old => old + 1);
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  };
  return <Modal title="删除版本" closeDisabled={deleting} onClose={() => !deleting && onClose()} footer={<>
    <button type="button" disabled={deleting} onClick={onClose}>{t("取消")}</button>
    <button type="button" className="danger" disabled={!canSubmit} onClick={() => void remove()}>
      {t("删除所选版本（{0}）", [listStale ? 0 : validSelected.length])}
    </button>
  </>}>
    <p>{t("勾选要从本机删除的组件版本。游戏或回滚记录引用的版本会受到保护。")}</p>
    {removeError && <p className="error" role="alert">{removeError}</p>}
    {loadError && (
      <p className="error" role="alert">
        {loadError}
        {!loading && (
          <>{" "}<button type="button" onClick={() => setRevision(old => old + 1)}>{t("重试")}</button></>
        )}
      </p>
    )}
    {loading && !versions.length ? <Loading/> : versions.length ? <div className="cache-table"><table>
      <thead><tr><th>{t("组件 / 版本")}</th><th>{t("处理方式")}</th></tr></thead>
      <tbody>{versions.map(v => <tr key={v.id}>
        <td><label><Checkbox disabled={deleting || listStale || !!v.reason}
          checked={!listStale && validSelected.includes(v.id)} onChange={on => {
            if (deleting || listStale || v.reason) return;
            setSelected(current => on ? (current.includes(v.id) ? current : [...current, v.id]) : current.filter(id => id !== v.id));
          }}/>
          <span>{t(v.name)} · {v.version}</span></label>
          {v.source && <small className="version-removal-source">{t(v.source)}</small>}</td>
        <td>{t(v.reason || "可删除")}</td>
      </tr>)}</tbody>
    </table></div> : !loadError && <p>{t("暂无本地版本。")}</p>}
  </Modal>;
}

function DownloadSources({ message, children }: { message: MessageFn; children: React.ReactNode }) {
  const [open,setOpen] = useState(false);
  const [saved,setSaved] = useState(readDownloadSources);
  const [draft,setDraft] = useState(saved);
  const [error,setError] = useState("");
  useEffect(() => subscribeDownloadSources(() => {
    const next = readDownloadSources();
    setSaved(next);
    setDraft(next);
    setError("");
  }), []);
  const prefix = draft.mirror.trim();
  const changed = prefix !== saved.mirror || draft.priority !== saved.priority;
  const save = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (prefix) {
      try {
        const url = new URL(prefix);
        if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw Error();
      } catch {
        setError(t("请填写 HTTPS 镜像前缀，不含账号、查询参数或片段。"));
        return;
      }
    }
    const result = saveDownloadSources({ mirror: prefix, priority: draft.priority });
    setSaved(result.active);
    if (!result.ok) {
      setError(t("无法保存下载设置，当前仍沿用已生效配置。请检查本机存储空间或权限后重试。"));
      return;
    }
    setDraft(result.active);
    setError("");
    message(t("下载设置已保存。"), "ok");
  };
  return <details className="source-settings" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><Globe size={17}/><strong>{t("下载源设置")}</strong><span>{t(!saved.mirror ? "GitHub 直连" : saved.priority==="official" ? "GitHub 优先" : "镜像优先")}</span><ChevronDown size={16}/></summary>
    <form onSubmit={save} noValidate>
      <label className="source-address"><span>{t("自定义下载镜像前缀")}</span>
        <input type="url" className="text-field" value={draft.mirror} placeholder="https://mirror.example/" aria-invalid={!!error}
          aria-describedby={error ? "mirror-input-error" : undefined}
          onChange={e=>{setDraft({...draft,mirror:e.target.value});setError("");}}/></label>
      {error && <p className="error" id="mirror-input-error" role="alert">{error}</p>}
      <fieldset className="source-options" disabled={!prefix}><legend>{t("下载源优先级")}</legend>
        {([["official","GitHub 优先","失败时使用镜像"],["mirror","镜像优先","失败时使用 GitHub"]] as const).map(([id,title,hint])=>
          <label key={id}><input type="radio" name="download-source" value={id} checked={(prefix ? draft.priority : "official")===id}
            onChange={()=>setDraft({...draft,priority:id})}/><span><strong>{t(title)}</strong><small>{t(hint)}</small></span></label>)}
      </fieldset>
      <footer><small><GitBranch size={14}/>{t(prefix ? "文件指纹来自官方元数据" : "未配置镜像，使用 GitHub 直连。")}</small>
        <button type="submit" className="primary" disabled={!changed}>{t("保存下载设置")}</button></footer>
    </form>
    {open && children}
  </details>;
}
