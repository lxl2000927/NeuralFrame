import { locale, t } from "./i18n";
import { useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { ShieldAlert } from "lucide-react";
import { Modal } from "./components";
import { DownloadContext, type DownloadKind, type QueueItem } from "./features/DownloadAction";
import { getBridge } from "./bridge";
import { errorText, size } from "./domain";
import type { DownloadCancelOptions, NoticeTone, Preview, Result } from "./types";
function FileChanges({ rows }: { rows: Preview["rows"] }) {
  const actions: Record<string, string> = {
    add: "新增",
    replace: "替换",
    remove: "删除",
    keep: "保留",
  };
  const version = (file: Preview["rows"][number]["before"]) =>
    file?.version || (file?.sha256 ? file.sha256.slice(0, 12) : "—");
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>{t("文件")}</th>
            <th>{t("操作")}</th>
            <th>{t("版本 / 指纹")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.rel}>
              <td className="path">
                {row.rel}
                {row.purpose && <small> · {t({reuse:"复用游戏原件",optional:"选装运行库",required:"方案必需"}[row.purpose])}</small>}
                {(row.source || row.backup) && (
                  <details>
                    <summary>{t("路径与来源")}</summary>
                    {row.source && (
                      <small className="block">{t(row.source)}</small>
                    )}
                    {row.backup && (
                      <small className="block">
                        {t(
                          row.backup.create
                            ? "应用时备份原始文件"
                            : "已有原始备份",
                        )}{" "}
                        · {row.backup.version || t("无版本信息")}
                      </small>
                    )}
                  </details>
                )}
              </td>
              <td>
                <span className="file-action-badge" data-action={row.action}>
                  {t(actions[row.action] || row.action)}
                </span>
              </td>
            <td>
              <span title={row.before?.sha256}>{version(row.before)}</span> →{" "}
              <span title={row.after?.sha256}>{version(row.after)}</span>
              {(row.after?.size || row.before?.size) ? (
                <small className="preview-row-size"> · {size(row.after?.size || row.before?.size || 0)}</small>
              ) : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
  );
}
type Transfer = {
  sessionId: number;
  discardToken?: string;
  kind: "prepare" | DownloadKind;
  id?: string;
  name: string;
  stage: string;
  loaded: number;
  total: number;
  index?: number;
  count?: number;
  overallLoaded?: number;
  overallTotal?: number;
  source?: string;
  sourceReason?: string;
  connections?: number;
  speed: number;
  note?: string;
};
// Download controls and the preparation dialog subscribe to byte-level updates.
function createTransferProgress() {
  let current: Transfer | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    publish(next: Transfer | null) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

type Prompt = {
  id: number;
  title: string;
  body: ReactNode;
  confirm: string;
  alternative?: { label: string; select: () => void };
  blocked?: boolean;
  resolve: (v: boolean) => void;
};
const percentOf = (t: Transfer) =>
  t.total > 0 ? Math.max(0, Math.min(100, (t.loaded / t.total) * 100)) : 0;
const speedText = (bytes: number) => (bytes > 0 ? `${size(bytes)}/s` : "");
function remainingText(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return t("剩余约 {0} 秒", [Math.max(1, Math.round(seconds))]);
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return t("剩余约 {0} 分 {1} 秒", [minutes, rest]);
}
export function useOperation(
  onMessage: (s: string, tone?: NoticeTone) => void,
  onCompleted?: () => void,
) {
  const running = useRef(false);
  const transferSession = useRef(0);
  const transferTail = useRef<Promise<boolean>>(Promise.resolve(true));
  const queued = useRef(new Map<string, QueueItem>());
  const [queueItems,setQueueItems] = useState<QueueItem[]>([]);
  const nextPromptId = useRef(0);
  const cancelMode = useRef<"pause"|"discard"|"cancel">("cancel");
  const rate = useRef({ key: "", at: 0, bytes: 0, speed: 0 });
  const lastPaint = useRef(0);
  const [busy, setBusy] = useState(false),
    [prompts, setPrompts] = useState<Prompt[]>([]),
    [cancelling, setCancelling] = useState(false);
  const [transferProgress] = useState(createTransferProgress);
  // A single monotonic sample per asset keeps the speed honest when ranges
  // arrive in parallel and the reported byte count jumps.
  const absorb = (next: Omit<Transfer, "speed">) => {
    const key = `${next.discardToken ?? ""}|${next.name}|${next.stage}|${next.index ?? 0}|${next.total > 0}|${(next.overallTotal ?? 0) > 0}`;
    const now = Date.now();
    const seen = rate.current;
    if (seen.key !== key) rate.current = { key, at: now, bytes: next.loaded, speed: 0 };
    else if (next.stage === "download" && now - lastPaint.current < 120 && (next.total <= 0 || next.loaded < next.total)) return;
    else if (now - seen.at >= 500) {
      const speed = ((next.loaded - seen.bytes) * 1000) / (now - seen.at);
      rate.current = { key, at: now, bytes: next.loaded, speed: Math.max(0, speed) };
    }
    lastPaint.current = now;
    transferProgress.publish({ ...next, speed: rate.current.speed });
  };
  const ask = (
    title: string,
    body: ReactNode,
    confirm = t("继续"),
    blocked = false,
    alternative?: Prompt["alternative"],
  ) => new Promise<boolean>(resolve => {
    const next = { id: ++nextPromptId.current, title, body, confirm, blocked, alternative, resolve };
    setPrompts(queue => [...queue, next]);
  });
  const prompt = prompts[0];
  const finish = (ok: boolean) => {
    if (!prompt) return;
    setPrompts(queue => queue.filter(item => item !== prompt));
    prompt.resolve(ok);
  };
  async function run(operation: (token?: string) => Promise<Result>) {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    try {
      const prepare = async (dependencies: string[]) => {
        const sessionId = ++transferSession.current;
        rate.current = { key: "", at: 0, bytes: 0, speed: 0 };
        setCancelling(false);
        absorb({ sessionId, kind: "prepare", name: t("组件"), stage: "queued", loaded: 0, total: 0, note: t("检查本地缓存…") });
        const dispose = getBridge().onComponentProgress((p) =>
          absorb({
            sessionId,
            discardToken: p.discardToken,
            kind: "prepare",
            name: p.name || t("组件"),
            stage: p.stage || "prepare",
            loaded: p.loaded || 0,
            total: p.total || 0,
            index: p.index,
            count: p.count,
            overallLoaded: p.overallLoaded,
            overallTotal: p.overallTotal,
            source: p.source, sourceReason:p.sourceReason, connections:p.connections,
            note: p.stage === "verify" ? t("正在校验下载内容，请稍候。")
              : p.stage === "ready" ? t("已就绪，正在写入缓存…") : undefined,
          }),
        );
        try {
          const prepared = await getBridge().componentPrepare(
            dependencies,
            sourceOptions(),
          );
          if (prepared.cancelled) return false;
          if (!prepared.ok)
            throw Error(prepared.message || t("组件准备未完成"));
          return true;
        } finally {
          dispose();
          transferProgress.publish(null);
          setCancelling(false);
        }
      };
      let result = await operation();
      for (let i = 0; result.dependencies?.length && i < 3; i++) {
        if (!(await ask(t("准备配套组件"), <>
          <p>{result.downloads?.length === 0
            ? t("将使用本地缓存或内置文件准备组件。")
            : t("优先复用本地缓存，只下载缺少的配套组件。")}</p>
          <ul>{result.downloads?.map(p => <li key={p.name}>{t(p.name)} · {size(p.size)}</li>)}</ul>
        </>, result.downloads?.length ? t("下载组件") : t("准备缓存")))) return false;
        if (!(await prepare(result.dependencies))) return false;
        result = await operation();
      }
      let attemptedOptional = false;
      while (result.preview) {
        const plan = result.preview;
        const offerLumenite = plan.optionalDependencies?.includes("lumenite");
        let prepareOptional = false;
        const changed = plan.rows.filter((row) => row.action !== "keep");
        const kept = plan.rows.filter((row) => row.action === "keep");
        const addedCount = changed.filter((row) => row.action === "add").length;
        const replacedCount = changed.filter((row) => row.action === "replace").length;
        const removedCount = changed.filter((row) => row.action === "remove").length;
        const writeBytes = changed
          .filter((row) => row.action === "add" || row.action === "replace")
          .reduce((sum, row) => sum + (row.after?.size || 0), 0);
        const backupBytes = plan.backupBytes ?? changed
          .filter((row) => row.action === "replace" && row.backup?.create)
          .reduce((sum, row) => sum + (row.before?.size || 0), 0);
        if (
          !(await ask(
            t("应用前变更预览"),
            <>
              <p className="path">{plan.dir}</p>
              {plan.notices?.map(note => <p key={note}>{t(note)}</p>)}
              {plan.kind === "restore" && plan.lock && <p>{t("恢复原始文件将同时解除此游戏的版本锁定。")}</p>}
              {!!plan.clearedSelections && <p>{t("恢复后，此游戏的 {0} 项自定义组件版本选择将清除。",[plan.clearedSelections])}</p>}
              {offerLumenite && <p>{t("此预览使用内置 vort_Motion 光流，可离线应用。")}</p>}
              {changed.length > 0 && (
                <div className="preview-summary">
                  <strong>{t("共 {0} 项文件变更", [changed.length])}</strong>
                  {addedCount > 0 && (
                    <span className="file-action-badge" data-action="add">
                      {t("新增")} {addedCount}
                    </span>
                  )}
                  {replacedCount > 0 && (
                    <span className="file-action-badge" data-action="replace">
                      {t("替换")} {replacedCount}
                    </span>
                  )}
                  {removedCount > 0 && (
                    <span className="file-action-badge" data-action="remove">
                      {t("删除")} {removedCount}
                    </span>
                  )}
                  {(writeBytes > 0 || backupBytes > 0) && (
                    <span className="preview-size-meta">
                      {writeBytes > 0 ? t("预计写入 {0}", [size(writeBytes)]) : ""}
                      {writeBytes > 0 && backupBytes > 0 ? " · " : ""}
                      {backupBytes > 0 ? t("新增备份 {0}", [size(backupBytes)]) : ""}
                    </span>
                  )}
                </div>
              )}
              {plan.antiCheat && (
                <div className="warning-banner" role="note">
                  <ShieldAlert size={16} aria-hidden="true" />
                  <div>
                    <strong>
                      {plan.antiCheat.components.length
                        ? t("检测到反作弊组件：{0}。", [
                            plan.antiCheat.components.join(locale() === "en-US" ? ", " : "、"),
                          ])
                        : t("此游戏有反作弊提示。")}
                    </strong>{" "}
                    {t("安装第三方 DLL 或叠加层前，请确认该游戏允许使用这些组件。")}
                  </div>
                </div>
              )}
              {plan.conflicts.length > 0 && (
                <div className="error" role="alert">
                  {t("版本锁定或文件冲突阻止了此次操作。")}
                  <ul>
                    {plan.conflicts.map((reason) => (
                      <li key={reason} className="path">
                        {t(reason)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {changed.length ? (
                <FileChanges rows={changed} />
              ) : (
                <p>{t("没有需要修改的文件。")}</p>
              )}
              {!!kept.length && (
                <details className="advanced">
                  <summary>{t("保留的文件（{0}）", [kept.length])}</summary>
                  <FileChanges rows={kept} />
                </details>
              )}
              {plan.externalSteps?.map((s, i) => (
                <p className="path" key={i}>
                  {s.file} {s.args.join(" ")}
                </p>
              ))}
              {!plan.conflicts.length &&
                !!(changed.length || plan.externalSteps?.length) && (
                  <p>{t("应用后请重新启动游戏，以加载修改后的组件。")}</p>
                )}
            </>,
            t("确认应用"),
            plan.conflicts.length > 0,
            offerLumenite && !attemptedOptional ? {label:t("准备 LumeniteFX 并重新预览"), select:() => {prepareOptional = true;}} : undefined,
          ))
        ) {
          if (!prepareOptional) return false;
          attemptedOptional = true;
          try {
            if (!(await prepare(["lumenite"]))) return false;
          } catch (error) {
            onMessage(errorText(error), "info");
          }
          result = await operation();
          continue;
        }
        result = await operation(plan.token);
        break;
      }
      if (result.cancelled) return false;
      if (!result.ok)
        throw Error(result.message || result.code || t("操作未完成"));
      const completion = result.mfgResult?.skipped
        ? t("神经渲染配置已处理，当前游戏的 API 或位数不支持多帧生成。")
        : t("操作完成。");
      if (result.recordWarning) onMessage(result.recordWarning, "info");
      else onMessage(completion, "ok");
      onCompleted?.();
      return true;
    } catch (e) {
      onMessage(errorText(e), "error");
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  const sourceOptions = () => ({mirror:localStorage.getItem("neuralframe.githubMirror") || "",
    priority:(localStorage.getItem("neuralframe.downloadSourcePriority") === "official" ? "official" : "mirror") as "mirror"|"official"});
  const executeTransfer = (kind: DownloadKind, id: string, cached: boolean) => run(async () => {
    const bridge = getBridge();
    const sessionId = ++transferSession.current;
    cancelMode.current="cancel";
    rate.current = { key: "", at: 0, bytes: 0, speed: 0 };
    setCancelling(false);
    const subscribe = kind === "library" ? bridge.onLibraryProgress : bridge.onComponentProgress;
    const dispose = subscribe(p => {
      absorb({
        sessionId, kind, id, discardToken:p.discardToken,
        name: p.name || id,
        stage: p.stage || "download",
        loaded: p.loaded || 0,
        total: p.total || 0,
        source: p.source, sourceReason:p.sourceReason, connections:p.connections,
        index: p.index,
        count: p.count,
        overallLoaded: p.overallLoaded,
        overallTotal: p.overallTotal,
        note: p.stage === "verify" ? t("正在校验下载内容，请稍候。") : undefined,
      });
    });
    absorb({ sessionId, kind, id, name: id, stage: cached ? "checking" : "queued", loaded: 0, total: 0 });
    try {
      const result=kind === "library" ? await bridge.libraryDownload(id, sourceOptions()) : await bridge.componentPrepare(["runtime:" + id], sourceOptions());
      if(result.cancelled){
        const mode=cancelMode.current as "pause"|"discard"|"cancel";
        onMessage(t(result.discarded?"已取消下载并清理临时分段。":mode==="pause"?"已暂停下载，已保留可续传数据。":"已取消下载。"), "info");
      }
      return result;
    } finally {
      dispose();
      transferProgress.publish(null);
      setCancelling(false);
    }
  });
  const runTransfer = (kind: DownloadKind, id: string, cached: boolean) => {
    const key = `${kind}:${id}`;
    if (queued.current.has(key)) return Promise.resolve(true);
    const item = {key, id};
    queued.current.set(key, item);
    setQueueItems([...queued.current.values()]);
    const execute = async () => {
      if (queued.current.get(key) !== item) return false;
      queued.current.delete(key);
      setQueueItems([...queued.current.values()]);
      return executeTransfer(kind, id, cached);
    };
    const result = transferTail.current.then(execute, execute);
    transferTail.current = result.catch(() => false);
    return result;
  };
  const downloadVersion = (id: string, cached = false) => runTransfer("library", id, cached);
  const downloadRuntime = (id: string, cached: boolean) => runTransfer("runtime", id, cached);
  const cancelProgress = async (discardToken?: string): Promise<Result> => {
    const progress = transferProgress.getSnapshot();
    if (!progress || cancelling || (progress.stage === "queued" && progress.kind !== "library") ||
      (discardToken !== undefined && (progress.stage !== "download" || progress.discardToken !== discardToken))) {
      return {ok:false, code:"transferChanged"};
    }
    const options: DownloadCancelOptions = discardToken !== undefined ? {discard:true, discardToken} : {discard:false};
    cancelMode.current=options.discard?"discard":progress.stage==="download"?"pause":"cancel";
    setCancelling(true);
    let result: Result;
    try {
      const bridge = getBridge();
      result = await (progress.kind === "library" ? bridge.libraryCancel(options) : bridge.componentCancelPrepare(options));
    } catch (error) {
      result = {ok:false, message:errorText(error)};
    }
    if (!result.ok) {
      if (transferProgress.getSnapshot()?.sessionId === progress.sessionId) {
        cancelMode.current = "cancel";
        setCancelling(false);
      }
      if (!options.discard && result.message) onMessage(result.message, "error");
    }
    return result;
  };
  const dialog = prompt && (
    <Modal
      key={prompt.id}
      title={prompt.title}
      onClose={() => finish(false)}
      footer={
        <>
          <button onClick={() => finish(false)}>{t("取消")}</button>
          {prompt.alternative && <button onClick={() => { prompt.alternative?.select(); finish(false); }}>{prompt.alternative.label}</button>}
          <button
            className="primary"
            disabled={prompt.blocked}
            onClick={() => finish(true)}
          >
            {prompt.confirm}
          </button>
        </>
      }
    >
      {prompt.body}
    </Modal>
  );
  const removeQueued = (key:string) => {
    const item=queued.current.get(key);
    if(!item)return;
    queued.current.delete(key);
    setQueueItems([...queued.current.values()]);
    onMessage(t("已移出队列：{0}",[item.id]), "info");
  };
  return { run, ask, busy, dialog, downloadVersion, feedback: {
    transferProgress, cancelling, cancelProgress, downloadRuntime, queueItems, removeQueued,
  } };
}

type DiscardConfirmation = {
  token: string;
  name: string;
  feedback?: string;
};

export function TransferFeedback({feedback, children}: {
  feedback: ReturnType<typeof useOperation>["feedback"]; children: ReactNode;
}) {
  const {transferProgress, cancelling, cancelProgress, ...downloads} = feedback;
  const progress = useSyncExternalStore(transferProgress.subscribe, transferProgress.getSnapshot);
  const [discardConfirm, setDiscardConfirm] = useState<DiscardConfirmation | null>(null);
  const requestDiscard = (target: Transfer) => {
    if (!target.discardToken) return;
    const name = target.name && target.name !== t("组件") ? t(target.name) : target.id || t("组件");
    setDiscardConfirm({ token: target.discardToken, name });
  };
  const confirmDiscard = async () => {
    if (!discardConfirm) return;
    const result = await cancelProgress(discardConfirm.token);
    setDiscardConfirm(current => {
      if (current !== discardConfirm) return current;
      if (result.ok) return null;
      return {...current, feedback:result.code === "transferChanged" ? t("当前任务已变化，未执行清理。") : result.message || t("操作未完成")};
    });
  };
  const row = progress && progress.kind !== "prepare" && progress.id
    ? { ...progress, kind: progress.kind, id: progress.id, cancelling, cancel:()=>void cancelProgress(),
      discard:progress.discardToken ? ()=>requestDiscard(progress) : undefined } : null;
  return <DownloadContext.Provider value={{...downloads, row}}>
    {children}
    {progress?.kind === "prepare" && <PreparationDialog progress={progress} cancelling={cancelling} cancelProgress={cancelProgress} onRequestDiscard={()=>requestDiscard(progress)} />}
    {discardConfirm && <Modal title={t("取消并清理下载")} onClose={()=>setDiscardConfirm(null)} footer={discardConfirm.feedback
      ? <button key="dismiss" autoFocus onClick={()=>setDiscardConfirm(null)}>{t("关闭")}</button> : <>
      <button onClick={()=>setDiscardConfirm(null)}>{t("保留下载")}</button>
      <button className="danger" disabled={cancelling} onClick={()=>void confirmDiscard()}>{t("确认取消并清理")}</button>
    </>}>
      {discardConfirm.feedback ? <p role="status">{discardConfirm.feedback}</p> : <>
      <p>{t("将停止 {0}，删除本次下载的临时分段；已入库组件和其他任务不受影响。",[discardConfirm.name])}</p>
      <p className="muted">{t("普通暂停会保留可续传数据；只有确认清理才会删除临时分段。")}</p>
      </>}
    </Modal>}
  </DownloadContext.Provider>;
}

function PreparationDialog({progress, cancelling, cancelProgress, onRequestDiscard}: {
  progress: Transfer; cancelling: boolean; cancelProgress: () => void; onRequestDiscard: () => void;
}) {
  const percent = percentOf(progress);
  const downloading = progress.stage === "download";
  const stageLabel = progress.stage === "verify" ? t("校验文件")
    : progress.stage === "ready" ? t("已就绪")
      : downloading ? t("下载中") : t("准备中");
  const eta = downloading && progress.speed > 0 && progress.total > progress.loaded
    ? remainingText((progress.total - progress.loaded) / progress.speed)
    : "";
  return (
    <Modal
      title={t("准备组件")}
      onClose={()=>cancelProgress()}
      footer={
        <>
          <button onClick={()=>cancelProgress()} disabled={cancelling || progress.stage === "queued"}>
            {t(cancelling ? (downloading ? "正在暂停…" : "正在取消…") : (downloading ? "暂停下载" : "取消下载"))}
          </button>
          {downloading && progress.discardToken && <button className="danger" onClick={onRequestDiscard} disabled={cancelling}>{t("取消并清理")}</button>}
        </>
      }
    >
      <div className="transfer">
        <p className="transfer-head" role="status">
          <span className="transfer-name">
            {progress.count && progress.count > 1 && progress.index
              ? `${progress.index}/${progress.count} · `
              : ""}
            {t(progress.name)}
          </span>
          <span className="transfer-stage">{stageLabel}</span>
        </p>
        <progress
          max={100}
          value={downloading ? percent : undefined}
          aria-label={t("下载进度")}
        />
        {!!progress.count && progress.count > 1 && !!progress.overallTotal && (
          <div className="transfer-overall">
            <small>{t("整体进度")}</small>
            <progress max={100} value={Math.min(100, (progress.overallLoaded || 0) / progress.overallTotal * 100)} aria-label={t("整体下载进度")} />
            <small>{size(progress.overallLoaded || 0)} / {size(progress.overallTotal)}</small>
          </div>
        )}
        <p className="transfer-meta">
          {downloading && progress.total > 0 && (
            <span>{size(progress.loaded)} / {size(progress.total)} · {percent.toFixed(0)}%</span>
          )}
          {downloading && progress.speed > 0 && <span>{speedText(progress.speed)}</span>}
          {downloading && !!progress.connections && <span>{t("{0} 连接",[progress.connections])}</span>}
          {progress.source && <span title={progress.sourceReason}>{progress.source}</span>}
          {eta && <span>{eta}</span>}
          {progress.note && <span>{progress.note}</span>}
        </p>
      </div>
    </Modal>
  );
}
