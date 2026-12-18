import { ProgressBar } from "../ProgressBar";
import { useEffect, useState } from "react";
import {
  ArrowRight,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { getBridge } from "../bridge";
import { Modal, Row, Switch } from "../components";
import { errorText, size } from "../domain";
import { t } from "../i18n";
import type { MessageFn, UpdateInfo } from "../types";

function releaseText(update: UpdateInfo) {
  if (update.staged && update.latest) return t("更新 {0} 已就绪",[update.latest]);
  if (update.newer && update.latest)
    return t("发现新版本 {0}（当前 {1}）", [update.latest, update.current]);
  if (update.latest && update.latest !== update.current)
    return t("本机版本 {0}，发布源版本 {1}", [update.current, update.latest]);
  if (update.latest) return t("当前已是最新版本 {0}", [update.latest]);
  return t(update.message || "暂时无法读取发布源，稍后再试。");
}
async function openProjectLink(
  key: "github" | "releases",
  message: MessageFn,
) {
  try {
    if (!(await getBridge().openProject(key)))
      throw Error(t("无法打开项目链接"));
  } catch (e) {
    message(errorText(e), "error");
  }
}
function ReleaseNotes({text}: {text: string}) {
  return <div className="release-notes">{text.trim().split(/\r?\n\s*\r?\n/).map((block, i) => {
    const lines = block.trim().split(/\r?\n/);
    if (lines.length === 1 && /^#{1,6}\s/.test(lines[0]))
      return <h3 key={i}>{lines[0].replace(/^#{1,6}\s+/, "")}</h3>;
    if (lines.every(line => /^\s*[-*]\s+/.test(line)))
      return <ul key={i}>{lines.map((line, j) => <li key={j}>{line.replace(/^\s*[-*]\s+/, "")}</li>)}</ul>;
    return <p key={i}>{block}</p>;
  })}</div>;
}

export type UpdateProps = {
  result?: UpdateInfo;
  version: string;
  onResult: (result: UpdateInfo) => void;
  open: boolean;
  onOpen: (open: boolean) => void;
};

export function SoftwareUpdate({
  result,
  version,
  onResult,
  open,
  onOpen,
  message,
  ask,
}: UpdateProps & { message: MessageFn; ask: (title: string, body: string, confirm?: string) => Promise<boolean> }) {
  const [task, setTask] = useState<
    "check" | "download" | "apply" | "rollback"
  >();
  const [received, setProgress] = useState<{
    received: number;
    total: number;
  }>();
  const [error, setError] = useState("");
  const [saving,setSaving]=useState(false);
  useEffect(() => {
    const bridge=getBridge();
    let current=true;
    const stop=bridge.onUpdateProgress(value=>{ current=false; setProgress(value); });
    // Settings can remount halfway through a transfer. Read the current
    // snapshot without starting another check or overwriting a newer event.
    if (result?.downloading) void bridge.checkUpdate().then(snapshot=>{
      if (current && snapshot.downloading && snapshot.progress) setProgress(snapshot.progress);
    }).catch(()=>{});
    return ()=>{current=false;stop();};
  },[result?.downloading]);
  const downloading=task==="download" || !!result?.downloading;
  const progress=received || result?.progress;
  const issue=error || result?.downloadMessage || result?.updateMessage;
  useEffect(()=>{ if (!downloading) setProgress(undefined); },[downloading]);
  const linux = result?.platform === "linux-appimage";
  const portable = result?.platform === "windows-portable";
  const saveBackground=async (enabled:boolean)=>{
    if (saving) return;
    setSaving(true);
    setError("");
    try { onResult(await getBridge().setBackgroundUpdates(enabled)); }
    catch (cause) { setError(errorText(cause)); }
    finally { setSaving(false); }
  };
  const act = async (type: NonNullable<typeof task>) => {
    if (task || downloading || saving) return;
    if (
      type === "apply" &&
      linux &&
      !(await ask(
        t("安装并重启"),
        t("将替换当前 AppImage 并重启。上一版本会保留为备份，是否继续？"),
        t("安装并重启"),
      ))
    )
      return;
    if (
      type === "rollback" &&
      !(await ask(
        t("恢复上一版本"),
        t("恢复上一版本并重启？当前版本会保留为 rejected 备份。"),
        t("恢复并重启"),
      ))
    )
      return;
    setTask(type);
    setError("");
    try {
      const bridge = getBridge();
      if (type === "check") {
        const answer = await bridge.checkUpdate(true);
        onResult(answer);
        if (answer.newer) onOpen(true);
      } else if (type === "download") {
        setProgress(undefined);
        const answer = await bridge.downloadUpdate();
        onResult(answer);
        if (!answer.ok) throw Error(answer.message || t("下载失败"));
      } else {
        const answer = await (type === "apply"
          ? bridge.applyUpdate()
          : bridge.rollbackUpdate());
        if (!answer.ok) {
          await bridge.checkUpdate().then(onResult).catch(() => {});
          throw Error(answer.message || t("更新失败"));
        }
        if (linux) message(t(answer.message || "正在重启"), "info");
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setTask(undefined);
    }
  };
  const action = result?.staged
    ? linux
      ? "安装并重启"
      : portable
        ? "显示便携版文件"
        : "打开安装程序"
    : "下载更新";
  return (
    <>
      <div className="settings-table">
        <Row
          label={"NeuralFrame " + version}
          copyLabel
          copyHint={!!result?.latest}
          hint={
            downloading && !open
              ? progress
                ? t("正在后台下载更新：{0} / {1} MB", [
                    (progress.received / 1048576).toFixed(1),
                    (progress.total / 1048576).toFixed(1),
                  ])
                : t("正在后台下载更新…")
              : result
                ? releaseText(result)
                : t("从发布源读取最新版本号。")
          }
        >
          {(result?.newer || result?.notes) && (
            <button onClick={() => onOpen(true)}>
              {t(result.newer ? "查看更新" : "版本说明")}
            </button>
          )}
          {result?.status !== "manual" && <button type="button" disabled={!!task || downloading || saving} onClick={() => void act("check")}>
            <RefreshCw size={15} className={task === "check" ? "refresh-spinning" : undefined} aria-hidden="true" />
            {t(task === "check" ? "检查中…" : "检查更新")}
          </button>}
        </Row>
        {result?.status !== "manual" && (linux || result?.platform?.startsWith("windows-")) && <Row label={t("自动预下载更新")}
          hint={t("启动或检查更新时，后台下载并校验新版本。不会自动安装或重启。关闭后停止本次自动下载。")}>
          <Switch aria-label={t("自动预下载更新")} checked={!!result?.backgroundUpdates}
            disabled={saving || task==="check" || task==="apply" || task==="rollback"}
            onChange={value=>void saveBackground(value)} />
        </Row>}
        {result?.rollbackAvailable && (
          <Row
            label={t("恢复上一版本")}
            hint={t("使用更新前保留的 AppImage 备份并重启。")}
          >
            <button type="button" disabled={!!task || downloading || saving} onClick={() => void act("rollback")}>
              <RotateCcw size={15} aria-hidden="true" />
              {t("恢复并重启")}
            </button>
          </Row>
        )}
      </div>
      {!open && issue && (
        <p className="error" role="alert">
          {t(issue)}
        </p>
      )}
      <div className="settings-update-links">
        <button type="button" onClick={() => void openProjectLink("github", message)}>
          <ExternalLink size={14} aria-hidden="true" />
          GitHub
        </button>
        <button type="button" onClick={() => void openProjectLink("releases", message)}>
          <ExternalLink size={14} aria-hidden="true" />
          {t("版本发布与更新说明")}
        </button>
      </div>
      {open && result && (
        <Modal
          title={result.newer ? "软件更新" : "版本说明"}
          className="software-update"
          closeDisabled={task === "apply"}
          onClose={() => {
            if (task === "apply") return;
            setError("");
            onOpen(false);
          }}
          footer={
            <>
              <button
                type="button"
                disabled={task === "apply"}
                onClick={() => {
                  setError("");
                  onOpen(false);
                }}
              >
                {t(result.newer ? "稍后再说" : "关闭")}
              </button>
              {result.newer && downloading && (
                <button type="button" onClick={() => void getBridge().cancelUpdateDownload().catch(cause => setError(errorText(cause)))}>
                  {t("取消下载")}
                </button>
              )}
              {result.newer &&
                (result.canInstall ? (
                  <button
                    type="button"
                    className="primary"
                    disabled={!!task || downloading || saving}
                    onClick={() =>
                      void act(result.staged ? "apply" : "download")
                    }
                  >
                    <Download size={15} aria-hidden="true" />
                    {t(downloading ? "正在下载…" : action)}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void openProjectLink("releases", setError)}
                  >
                    <ExternalLink size={15} aria-hidden="true" />
                    {t("打开发行页")}
                  </button>
                ))}
            </>
          }
        >
          <p className="update-version" data-copyable>
            {result.newer && (
              <>
                <span>v{result.current}</span>
                <ArrowRight size={16} aria-hidden="true" />
              </>
            )}
            <strong>v{result.latest}</strong>
          </p>
          {result.assetName && (
            <p className="update-file" data-copyable>
              {result.assetName}{result.size ? ` · ${size(result.size)}` : ""}
            </p>
          )}
          {downloading && (
            <div className="update-progress" role="status">
              <ProgressBar
                aria-label={t("下载更新")}
                value={progress?.received}
                max={progress?.total || 0}
              />
              {progress &&
                t("已下载 {0} / {1} MB", [
                  (progress.received / 1048576).toFixed(1),
                  (progress.total / 1048576).toFixed(1),
                ])}
            </div>
          )}
          {result.staged && (
            <p role="status">
              {t(
                result.prefetched
                  ? "更新已在后台下载并校验。确认后才会导出到下载文件夹。"
                  : linux
                  ? "更新已下载并通过校验"
                  : "已校验并保存到下载文件夹中的 NeuralFrame 目录。",
              )}
            </p>
          )}
          {issue && (
            <p className="error" role="alert">
              {t(issue)}
            </p>
          )}
          {result.notes && <ReleaseNotes text={result.notes} />}
        </Modal>
      )}
    </>
  );
}
