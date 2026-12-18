import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { ChevronDown, ChevronRight, FileText, RefreshCw, ShieldCheck, TriangleAlert } from "lucide-react";
import { getBridge } from "../bridge";
import { Loading, Modal } from "../components";
import { errorText } from "../domain";
import { t } from "../i18n";
import {
  acceptDiagnosticsPreview,
  buildDiagnosticsPreviewArgs,
  buildDiagnosticsSaveArgs,
  canSubmitDiagnosticsExport,
  createIdleDiagnosticsPreview,
  createLoadingDiagnosticsPreview,
  type DiagnosticsExportMode,
  type DiagnosticsPreviewState,
} from "./diagnosticsExport";
import "./DiagnosticsExportModal.css";

function discardPreview(token?: string) {
  if (!token) return;
  // The main process also expires snapshots if the renderer goes away.
  void getBridge().discardDiagnosticsPreview?.(token).catch(() => {});
}

export function DiagnosticsExportModal({
  dir,
  gameName,
  activity,
  returnFocus,
  onClose,
  onSaved,
}: {
  dir: string;
  gameName: string;
  activity: string[];
  returnFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSaved: (mode: DiagnosticsExportMode) => void;
}) {
  const [mode, setMode] = useState<DiagnosticsExportMode>("share");
  const [previewExpanded, setPreviewExpanded] = useState(true);
  const [preview, setPreview] = useState<DiagnosticsPreviewState>(() => createIdleDiagnosticsPreview(dir, "share"));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const activeDirRef = useRef(dir);
  const activeModeRef = useRef<DiagnosticsExportMode>("share");
  const activityRef = useRef(activity);
  activityRef.current = activity;
  const requestSeqRef = useRef(0);
  const tokenRef = useRef<string | undefined>(undefined);
  const releasePreview = useCallback(() => {
    discardPreview(tokenRef.current);
    tokenRef.current = undefined;
  }, []);
  const shareRadioRef = useRef<HTMLButtonElement>(null);
  const fullRadioRef = useRef<HTMLButtonElement>(null);

  const loadPreview = useCallback(async (targetMode: DiagnosticsExportMode) => {
    const targetDir = dir;
    const seq = ++requestSeqRef.current;
    releasePreview();
    setPreview(createLoadingDiagnosticsPreview(targetDir, targetMode));
    setSaveError("");
    const bridge = getBridge();
    if (typeof bridge.previewDiagnostics !== "function") {
      if (seq === requestSeqRef.current && activeDirRef.current === targetDir && activeModeRef.current === targetMode) {
        setPreview({
          dir: targetDir,
          mode: targetMode,
          status: "error",
          error: t("当前环境暂不支持诊断预览。"),
        });
      }
      return;
    }
    try {
      const args = buildDiagnosticsPreviewArgs(targetMode, targetDir, activityRef.current);
      const response = await bridge.previewDiagnostics(...args);
      if (seq !== requestSeqRef.current || activeDirRef.current !== targetDir || activeModeRef.current !== targetMode) {
        discardPreview(response?.shareToken);
        return;
      }
      const next = acceptDiagnosticsPreview(
        createLoadingDiagnosticsPreview(targetDir, targetMode),
        targetDir,
        targetMode,
        response,
        t(targetMode === "full" ? "无法生成完整诊断预览。" : "无法生成精简诊断预览。"),
      );
      if (next.status === "ready") tokenRef.current = next.shareToken;
      else discardPreview(response?.shareToken);
      setPreview(current => (current.dir === targetDir && current.mode === targetMode ? next : current));
      if (next.status === "ready") setPreviewExpanded(true);
    } catch (cause) {
      if (seq !== requestSeqRef.current || activeDirRef.current !== targetDir || activeModeRef.current !== targetMode) {
        return;
      }
      setPreview(current =>
        current.dir === targetDir && current.mode === targetMode
          ? {
              dir: targetDir,
              mode: targetMode,
              status: "error",
              error: errorText(cause) || t(targetMode === "full" ? "无法生成完整诊断预览。" : "无法生成精简诊断预览。"),
            }
          : current,
      );
    }
  }, [dir, releasePreview]);

  useEffect(() => {
    activeDirRef.current = dir;
    activeModeRef.current = "share";
    setMode("share");
    setPreviewExpanded(true);
    void loadPreview("share");
    return () => {
      requestSeqRef.current++;
      releasePreview();
    };
  }, [dir, loadPreview, releasePreview]);

  const selectMode = (next: DiagnosticsExportMode) => {
    if (saving || next === mode) return;
    requestSeqRef.current++;
    releasePreview();
    activeModeRef.current = next;
    setMode(next);
    setSaveError("");
    setPreviewExpanded(true);
    if (next === "full") {
      // Switching to full mode clears the previous preview and never reads raw logs automatically.
      setPreview(createIdleDiagnosticsPreview(dir, "full"));
    } else {
      // Leaving full mode clears any raw log text immediately and fetches a fresh share preview token.
      void loadPreview("share");
    }
  };

  const handleModeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const next: DiagnosticsExportMode = mode === "share" ? "full" : "share";
    selectMode(next);
    (next === "share" ? shareRadioRef : fullRadioRef).current?.focus();
  };

  const canSubmit = canSubmitDiagnosticsExport(mode, dir, preview, saving);
  const currentPreview = preview.dir === dir && preview.mode === mode ? preview : createIdleDiagnosticsPreview(dir, mode);

  const submit = async () => {
    if (!canSubmit || !currentPreview.shareToken) return;
    const targetDir = dir;
    const targetMode = mode;
    const token = currentPreview.shareToken;
    setSaving(true);
    setSaveError("");
    try {
      const args = buildDiagnosticsSaveArgs(targetMode, targetDir, token);
      const result = await getBridge().saveDiagnostics(...args);
      if (activeDirRef.current !== targetDir || activeModeRef.current !== targetMode) return;
      if (result?.ok) {
        onSaved(targetMode);
      } else if (!result?.cancelled) {
        setSaveError(result?.message ? t(result.message) : t("导出诊断报告失败，请重试。"));
      }
    } catch (cause) {
      if (activeDirRef.current === targetDir && activeModeRef.current === targetMode) {
        setSaveError(errorText(cause));
      }
    } finally {
      if (activeDirRef.current === targetDir) setSaving(false);
    }
  };

  const handleClose = () => {
    if (saving) return;
    requestSeqRef.current++;
    releasePreview();
    setPreview(createIdleDiagnosticsPreview(dir, "share"));
    onClose();
  };

  return (
    <Modal
      title="导出诊断报告"
      className="diagnostics-export-modal"
      returnFocus={returnFocus}
      closeDisabled={saving}
      onClose={handleClose}
      footer={
        <>
          <button type="button" disabled={saving} onClick={handleClose}>
            {t("取消")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {saving
              ? t("正在保存…")
              : mode === "share"
                ? t("保存精简副本…")
                : t("保存完整报告…")}
          </button>
        </>
      }
    >
      <p className="diagnostics-export-lead">
        {t("为 {0} 导出故障排查文件。默认生成适合公开分享的精简副本，如需原始日志可主动切换并确认来源后预览。", [gameName])}
      </p>
      <div
        className="diagnostics-mode-group"
        role="radiogroup"
        aria-label={t("诊断报告导出模式")}
        onKeyDown={handleModeKeyDown}
      >
        <button
          ref={shareRadioRef}
          type="button"
          role="radio"
          aria-checked={mode === "share"}
          tabIndex={mode === "share" ? 0 : -1}
          disabled={saving}
          className="diagnostics-mode-card"
          data-mode="share"
          onClick={() => selectMode("share")}
        >
          <span className="diagnostics-mode-head">
            <span className="diagnostics-mode-title">
              <ShieldCheck size={15} aria-hidden="true" />
              {t("精简分享副本")}
            </span>
            <span className="diagnostics-mode-tag">{t("默认 · 推荐分享")}</span>
          </span>
          <p>{t("仅保留应用版本、路线、渲染 API、显卡与环境状态、错误码、阶段及恢复结果，不含路径、用户名和原始日志。")}</p>
        </button>
        <button
          ref={fullRadioRef}
          type="button"
          role="radio"
          aria-checked={mode === "full"}
          tabIndex={mode === "full" ? 0 : -1}
          disabled={saving}
          className="diagnostics-mode-card"
          data-mode="full"
          onClick={() => selectMode("full")}
        >
          <span className="diagnostics-mode-head">
            <span className="diagnostics-mode-title">
              <FileText size={15} aria-hidden="true" />
              {t("完整诊断报告")}
            </span>
            <span className="diagnostics-mode-tag" data-tone="warn">{t("含路径与原始日志")}</span>
          </span>
          <p>{t("附带游戏目录、本次会话活动和本地原始日志文件。需先点击确认来源并在系统弹窗同意后才会读取和预览。")}</p>
        </button>
      </div>

      {mode === "share" ? (
        <section className="diagnostics-preview-panel" aria-label={t("精简分享内容预览")}>
          <div className="diagnostics-preview-head">
            <strong>{t("精简分享内容预览")}</strong>
            <div className="diagnostics-preview-actions">
              <button
                type="button"
                disabled={saving || currentPreview.status === "loading"}
                onClick={() => void loadPreview("share")}
              >
                <RefreshCw
                  size={13}
                  className={currentPreview.status === "loading" ? "refresh-spinning" : undefined}
                  aria-hidden="true"
                />
                {t("刷新预览")}
              </button>
              <button
                type="button"
                aria-expanded={previewExpanded}
                onClick={() => setPreviewExpanded(open => !open)}
              >
                {previewExpanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                {t(previewExpanded ? "收起内容" : "查看内容")}
              </button>
            </div>
          </div>
          {previewExpanded && (
            <div className="diagnostics-preview-body">
              {currentPreview.status === "loading" ? (
                <Loading text={t("正在生成精简分享预览…")} />
              ) : currentPreview.status === "error" ? (
                <p className="error" role="alert">
                  {currentPreview.error || t("无法生成精简诊断预览。")}
                </p>
              ) : currentPreview.status === "ready" ? (
                <pre className="diagnostics-preview-text" tabIndex={0} data-copyable>
                  {currentPreview.previewText}
                </pre>
              ) : null}
            </div>
          )}
        </section>
      ) : (
        <div className="diagnostics-full-note">
          <div className="warning-banner" role="note">
            <TriangleAlert size={16} aria-hidden="true" />
            <span>
              {t("完整报告可能包含本机路径、用户名与第三方插件日志原文。切换至此模式不会自动读取日志；点击「确认来源并预览」后，程序会先在原生弹窗中列出具体日志文件，由您确认后在此预览。")}
            </span>
          </div>
          {currentPreview.status === "ready" ? (
            <section className="diagnostics-preview-panel" aria-label={t("完整诊断内容预览")}>
              <div className="diagnostics-preview-head">
                <strong>{t("完整诊断内容预览")}</strong>
                <div className="diagnostics-preview-actions">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void loadPreview("full")}
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    {t("重新确认并预览")}
                  </button>
                  <button
                    type="button"
                    aria-expanded={previewExpanded}
                    onClick={() => setPreviewExpanded(open => !open)}
                  >
                    {previewExpanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                    {t(previewExpanded ? "收起内容" : "查看内容")}
                  </button>
                </div>
              </div>
              {previewExpanded && (
                <div className="diagnostics-preview-body">
                  <pre className="diagnostics-preview-text" tabIndex={0} data-copyable>
                    {currentPreview.previewText}
                  </pre>
                </div>
              )}
            </section>
          ) : (
            <div className="diagnostics-full-gate">
              <div className="diagnostics-full-gate-copy">
                <strong>{t("尚未读取完整日志")}</strong>
                <small>
                  {activity.length > 0
                    ? t("确认来源后将一并附带本次会话活动（{0} 行），保存时不再重复发送原文。", [activity.length])
                    : t("当前会话暂无额外活动记录；确认来源后将读取检测到的游戏与插件日志并在此预览。")}
                </small>
              </div>
              <button
                type="button"
                className="primary"
                disabled={saving || currentPreview.status === "loading"}
                onClick={() => void loadPreview("full")}
              >
                {currentPreview.status === "loading" ? t("正在确认并读取…") : t("确认来源并预览")}
              </button>
            </div>
          )}
          {currentPreview.status === "loading" && (
            <div className="diagnostics-preview-body">
              <Loading text={t("正在确认日志来源并生成完整预览…")} />
            </div>
          )}
          {currentPreview.status === "cancelled" && (
            <p className="diagnostics-cancel-note" role="status">
              {t("已取消日志来源确认，未读取原始日志。可重新点击“确认来源并预览”或切回精简分享副本。")}
            </p>
          )}
          {currentPreview.status === "error" && (
            <p className="error" role="alert">
              {currentPreview.error || t("无法生成完整诊断预览。")}
            </p>
          )}
        </div>
      )}

      {saveError && (
        <p className="error" role="alert">
          {saveError}
        </p>
      )}
      <p className="diagnostics-export-footnote">
        {t("导出仅保存在您选择的本机位置，不会自动上传；离开完整模式会自动清除其原文预览，取消操作不会写入任何文件。")}
      </p>
    </Modal>
  );
}
