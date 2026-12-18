import { ProgressBar } from "../ProgressBar";
import { createContext, useContext, useSyncExternalStore, type ContextType } from "react";
import { Check, Download, ShieldCheck, X } from "lucide-react";
import { t } from "../i18n";
import { size } from "../domain";
import "./DownloadAction.css";

import { transferMeter, type DownloadKind, type QueueItem, type Transfer, type createTransferProgress } from "../transferProgress";

export const DownloadContext = createContext<{
  transferProgress: ReturnType<typeof createTransferProgress>;
  activeKey: string | null;
  cancelling: boolean;
  cancel: () => void;
  requestDiscard: (target: Transfer) => void;
  queueItems:QueueItem[];
  removeQueued:(key:string)=>void;
  downloadRuntime: (id: string, cached: boolean) => Promise<boolean>;
} | null>(null);

function ActiveDownload({ context, className }: {
  context: NonNullable<ContextType<typeof DownloadContext>>; className?: string;
}) {
  const { transferProgress: store, cancelling, cancel, requestDiscard } = context;
  const row = useSyncExternalStore(store.subscribe, store.getSnapshot);
  if (!row || context.activeKey !== `${row.kind}:${row.id}`) return null;
  const { percent, multi, ready } = transferMeter(row);
  const transfer = row.stage === "download";
  const label = t(row.stage === "verify" || row.stage === "checking" ? "校验中" :
    transfer ? "下载中" : ready ? "已就绪" :
    row.stage === "queued" && row.kind !== "library" ? "等待中" : "准备中");
  const amount = percent == null ? "" : (multi ? t("总进度") + " " : "") + Math.floor(percent) + "%";
  const heading = !ready && amount && (transfer || row.stage === "ready") ? amount : label;
  const details = [
    !ready && heading !== amount && amount,
    transfer && row.speed > 0 && size(row.speed) + "/s",
    transfer && !!row.connections && t("{0} 连接", [row.connections]),
    transfer && row.source,
  ].filter(Boolean).join(" · ");
  return <div className="download-active" data-stage={row.stage === "ready" && !ready ? "prepare" : row.stage}>
    <span className="download-summary" title={[heading, details, row.sourceReason].filter(Boolean).join(" · ")}>
      <span>{ready && <Check size={14} aria-hidden="true" />}{heading}</span>
      {details && <span>{details}</span>}
    </span>
    {!ready && <button type="button" className={className} disabled={cancelling || (row.stage === "queued" && row.kind !== "library") || row.stage === "checking"}
      onClick={cancel}>{t(cancelling ? (transfer ? "正在暂停…" : "正在取消…") : (transfer ? "暂停" : "取消"))}</button>}
    {transfer && row.discardToken && <button type="button" className="danger download-discard" disabled={cancelling} data-tooltip={t("取消并清理")} aria-label={t("取消并清理")} onClick={() => requestDiscard(row)}><X size={12} aria-hidden="true" /></button>}
    <ProgressBar max={100} value={percent} aria-label={t("下载进度")} />
  </div>;
}

export function DownloadAction({ id, kind = "library", cached = false, label = "下载入库", bytes,
  disabled, blocked = false, onStart, upgrade, className }: {
  id: string; kind?: DownloadKind; cached?: boolean; label?: string; bytes?: number;
  disabled?: boolean; blocked?: boolean; onStart?: () => void; upgrade?: [string, string]; className?: string;
}) {
  const context = useContext(DownloadContext);
  const queueKey = `${kind}:${id}`;
  if (context?.activeKey === queueKey) return <ActiveDownload context={context} className={className} />;
  const caption = cached ? t("校验缓存") : upgrade ? t("更新 {0} → {1}", upgrade)
    : [t(label), bytes && size(bytes)].filter(Boolean).join(" ");
  if (context?.queueItems.some(item => item.key === queueKey))
    return <button type="button" className={className} data-tooltip={t("移出队列")} onClick={() => context.removeQueued(queueKey)}>
      <X size={14} aria-hidden="true" />{t("排队中 · 取消")}
    </button>;
  const canQueue = !!context?.activeKey && !blocked;
  return <button type="button" className={["download-start", className].filter(Boolean).join(" ")} disabled={blocked || (disabled && !canQueue)}
    onClick={onStart || (() => void context?.downloadRuntime(id, cached))}>
    {cached ? <ShieldCheck size={14} aria-hidden="true"/> : <Download size={14} aria-hidden="true"/>}
    {canQueue ? t("加入下载队列") : caption}
  </button>;
}
