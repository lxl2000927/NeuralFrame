import { ProgressBar } from "../ProgressBar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, FolderOpen, RefreshCw } from "lucide-react";
import { getBridge } from "../bridge";
import { Checkbox, Empty, Loading, Modal } from "../components";
import { errorText, gamePathKey, gameRouteLabels, size } from "../domain";
import { t } from "../i18n";
import { DeploymentIssuesPanel, PreflightCheckList } from "./PreflightChecks";
import type { Game, ManagedUpdateGame, ManagedUpdateProgress, MessageFn } from "../types";

function isManagedUpdateSucceeded(item: ManagedUpdateGame) {
  return Boolean(
    item.updated &&
    !item.error &&
    !item.issues?.length &&
    item.outcome !== "changedAfterCommit" &&
    item.outcome !== "recoveryPending" &&
    item.outcome !== "rolledBack" &&
    item.outcome !== "notStarted",
  );
}

function resultBadgeFor(item: ManagedUpdateGame): { label: string; action: string; status: string } {
  if (item.outcome === "changedAfterCommit") return { label: "提交后发生变化", action: "remove", status: "error" };
  if (item.outcome === "recoveryPending") return { label: "待恢复", action: "remove", status: "error" };
  if (item.outcome === "rolledBack") return { label: "已回滚", action: "remove", status: "error" };
  if (item.outcome === "notStarted") return { label: "未开始写入", action: "skipped", status: "error" };
  if (item.status === "skipped") return { label: "已跳过", action: "skipped", status: "skipped" };
  if (isManagedUpdateSucceeded(item)) return { label: "升级完成", action: "add", status: "done" };
  return { label: "升级失败", action: "remove", status: "error" };
}

export function ManagedUpdatesModal({
  games,
  onClose,
  onOpenGame,
  onInventoryChanged,
  onCount,
  message,
}: {
  games: Game[];
  onClose: () => void;
  onOpenGame?: (dir: string) => void;
  onInventoryChanged?: (dirs: string[]) => Promise<void> | void;
  onCount: (count: number | null) => void;
  message: MessageFn;
}) {
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const applyingRef = useRef(false);
  const [error, setError] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [rows, setRows] = useState<ManagedUpdateGame[]>([]);
  const [choices, setChoices] = useState<Map<string, boolean>>(() => new Map());
  const libraryGames = useMemo(() => new Map(games.map(game => [gamePathKey(game.dir), game])), [games]);
  const [progress, setProgress] = useState<ManagedUpdateProgress | null>(null);
  const [results, setResults] = useState<ManagedUpdateGame[] | null>(null);
  const requestId = useRef(0);
  const [hasPreview, setHasPreview] = useState(false);

  const loadPreview = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    setResults(null);
    setToken(null);
    try {
      const res = await getBridge().previewManagedUpdates();
      if (id !== requestId.current) return;
      if (!res.ok) throw Error(res.message || t("检查可升级游戏失败"));
      const list = res.games || [];
      setRows(list);
      setToken(res.token || null);
      const ready = new Set(list.filter(g => g.status === "ready" && !g.checks?.some(c => c.level === "block")).map(g => gamePathKey(g.dir)));
      setChoices(previous => new Map([...previous].filter(([dir]) => ready.has(dir))));
      setHasPreview(true);
      onCount(ready.size);
    } catch (e) {
      if (id !== requestId.current) return;
      setError(errorText(e));
      setHasPreview(false);
      onCount(null);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [onCount]);

  useEffect(() => {
    void loadPreview();
    return () => { requestId.current++; };
  }, [loadPreview]);

  useEffect(() => {
    return getBridge().onManagedUpdatesProgress?.((p) => {
      if (applyingRef.current) setProgress(p);
    });
  }, []);

  const readyRows = useMemo(() => rows.filter((r) => r.status === "ready" && !r.checks?.some(c => c.level === "block")), [rows]);
  const libraryReady = readyRows.filter(row => libraryGames.has(gamePathKey(row.dir)));
  const selected = useMemo(() => new Set(readyRows.filter(row => {
    const key = gamePathKey(row.dir);
    return choices.get(key) ?? libraryGames.has(key);
  }).map(row => row.dir)), [readyRows, choices, libraryGames]);
  const upToDateCount = useMemo(() => rows.filter((r) => r.status === "up-to-date").length, [rows]);
  const skippedCount = useMemo(() => rows.filter((r) => r.status === "skipped").length, [rows]);
  const selectedCount = useMemo(
    () => readyRows.filter((r) => selected.has(r.dir)).length,
    [readyRows, selected],
  );
  const selectedBytes = useMemo(
    () => readyRows.filter((r) => selected.has(r.dir)).reduce((sum, r) => sum + (r.bytes || 0), 0),
    [readyRows, selected],
  );

  const toggleDir = (dir: string, checked: boolean) => {
    setChoices(previous => new Map(previous).set(gamePathKey(dir), checked));
  };

  const openFolder = async (dir: string) => {
    try {
      const error = await getBridge().open(dir);
      if (error) throw Error(String(error));
    } catch (error) {
      setError(errorText(error));
    }
  };

  const applySelected = async () => {
    if (!token || !selectedCount || applyingRef.current) return;
    applyingRef.current = true;
    const activeToken = token;
    setToken(null);
    setApplying(true);
    setError("");
    setProgress(null);
    const targetDirs = readyRows.filter((r) => selected.has(r.dir)).map((r) => r.dir);
    try {
      const res = await getBridge().applyManagedUpdates(activeToken, targetDirs);
      const outcome = res.games || [];
      setHasPreview(false);
      if (outcome.length) setResults([...outcome].sort((a,b) =>
        Number(isManagedUpdateSucceeded(a)) - Number(isManagedUpdateSucceeded(b))));
      const succeeded = outcome.filter(isManagedUpdateSucceeded).map((item) => item.dir);
      const unresolved = outcome.filter((item) => !isManagedUpdateSucceeded(item) && item.status !== "skipped");
      onCount(res.ok && unresolved.length === 0 ? readyRows.length - succeeded.length : null);
      const invalidated = unresolved.filter(item =>
        item.outcome === "changedAfterCommit" || item.outcome === "recoveryPending").map(item => item.dir);
      if (succeeded.length || invalidated.length) await onInventoryChanged?.([...succeeded, ...invalidated]);
      if (res.ok && unresolved.length === 0) {
        message(t("已升级 {0} 款已部署游戏的组件。", [succeeded.length]), "ok");
      } else {
        setError(res.message || t("部分游戏升级未完成或提交后发生变化，请逐项核对详情。"));
      }
    } catch (e) {
      setError(errorText(e));
      setHasPreview(false);
      onCount(null);
    } finally {
      applyingRef.current = false;
      setApplying(false);
      setProgress(null);
    }
  };

  return (
    <Modal
      title={t("升级已部署游戏")}
      className="batch-modal managed-updates-modal"
      closeDisabled={applying}
      onClose={() => {
        if (!applyingRef.current) onClose();
      }}
      footer={
        <>
          <button type="button" aria-busy={loading} disabled={loading || applying} onClick={() => void loadPreview()}>
            <RefreshCw size={14} className={loading ? "refresh-spinning" : undefined} />
            {t("重新检查")}
          </button>
          <div className="managed-updates-footer-right">
            <button type="button" disabled={applying} onClick={onClose}>
              {t(results ? "完成" : "取消")}
            </button>
            {hasPreview && !results && (
              <button
                type="button"
                className="primary"
                disabled={loading || applying || !token || selectedCount === 0}
                onClick={() => void applySelected()}
              >
                {applying
                  ? t("正在升级…")
                  : selectedCount > 0
                    ? t("升级所选（{0}）", [selectedCount])
                    : t(readyRows.length ? "未选择游戏" : "无可升级项")}
              </button>
            )}
          </div>
        </>
      }
    >
      <div className="managed-updates-body">
        <p className="muted batch-intro">{t("从本地组件库升级已部署文件。库外游戏需单独勾选。要获取线上新版本，请先在组件库检查更新并下载。")}</p>

        {loading && !hasPreview && <Loading text={t("正在模拟检查已部署游戏的组件版本…")} skeleton="rows" />}

        {applying && (
          <div className="batch-progress" role="status" aria-live="polite">
            <span className="batch-progress-copy">
              {progress
                ? t("正在升级 {0} / {1}：{2}", [progress.index, progress.total, progress.name || progress.dir])
                : t("正在应用组件升级…")}
            </span>
            {progress && (
              <ProgressBar className="batch-progress-bar" aria-label={t("整体进度")} max={Math.max(progress.total, 1)} value={progress.index} />
            )}
          </div>
        )}

        {error && (
          <div role="alert" className="error">
            <span>{t(error)}</span>
          </div>
        )}

        {hasPreview && !results && rows.length === 0 && (
          <Empty>{t("当前游戏库中暂无已部署本软件配置的游戏。")}</Empty>
        )}

        {hasPreview && !results && rows.length > 0 && (
          <>
            <div className="preview-summary managed-updates-summary">
              <strong>
                {t("共检查 {0} 款已部署游戏", [rows.length])}
              </strong>
              <span className="file-action-badge" data-action="replace">
                {t("可升级")} {readyRows.length}
              </span>
              <span className="file-action-badge" data-action="keep">
                {t("本地无可升级版本")} {upToDateCount}
              </span>
              {skippedCount > 0 && (
                <span className="file-action-badge" data-action="skipped">
                  {t("已跳过")} {skippedCount}
                </span>
              )}
              {selectedBytes > 0 && (
                <span className="preview-size-meta">
                  {t("预计写入 {0}", [size(selectedBytes)])}
                </span>
              )}
              {readyRows.length > 1 && (
                <div className="managed-updates-select-actions">
                  <button
                    type="button"
                    disabled={loading || applying || libraryReady.every(row => selected.has(row.dir))}
                    onClick={() => setChoices(previous => {
                      const next = new Map(previous);
                      for (const row of libraryReady) next.set(gamePathKey(row.dir), true);
                      return next;
                    })}
                  >
                    {t("全选库内游戏")}
                  </button>
                  <button
                    type="button"
                    disabled={loading || applying || selectedCount === 0}
                    onClick={() => setChoices(new Map(readyRows.map(row => [gamePathKey(row.dir), false])))}
                  >
                    {t("取消全选")}
                  </button>
                </div>
              )}
            </div>

            <div className="managed-updates-list">
              {rows.map((row) => {
                const blockedByChecks = Boolean(row.checks?.some(c => c.level === "block"));
                const isReady = row.status === "ready" && !blockedByChecks;
                const checked = isReady && selected.has(row.dir);
                const game = libraryGames.get(gamePathKey(row.dir));
                const routeName = row.route ? t(gameRouteLabels[row.route] || row.route) : "";
                return (
                  <div key={row.dir} className="managed-update-item" data-status={blockedByChecks ? "error" : row.status}>
                    <div className="managed-update-head">
                      <label className="managed-update-check">
                        {isReady && (
                          <Checkbox
                            checked={checked}
                            disabled={loading || applying}
                            onChange={(next) => toggleDir(row.dir, next)}
                          />
                        )}
                        <strong>{game?.name || row.name || row.dir}</strong>
                      </label>
                      <div className="managed-update-badges">
                        {!game && <span className="managed-route-pill" data-tone="warn">{t("游戏库外")}</span>}
                        {routeName && <span className="managed-route-pill">{routeName}</span>}
                        {blockedByChecks ? (
                          <span className="file-action-badge" data-action="remove">
                            {t("前置条件未满足")}
                          </span>
                        ) : isReady ? (
                          <span className="file-action-badge" data-action="replace">
                            {t("{0} 个文件可更新", [row.files || 0])}
                          </span>
                        ) : row.status === "up-to-date" ? (
                          <span className="file-action-badge" data-action="keep">
                            {t("本地无可升级版本")}
                          </span>
                        ) : (
                          <span className="file-action-badge" data-action="skipped">
                            {t("已跳过")}
                          </span>
                        )}
                        {game && onOpenGame ? (
                          <button
                            type="button"
                            className="batch-jump"
                            disabled={applying}
                            onClick={() => {
                              onClose();
                              onOpenGame(game.dir);
                            }}
                          >
                            {t("查看游戏")}
                            <ArrowRight size={12} aria-hidden="true" />
                          </button>
                        ) : (
                          <button type="button" className="batch-jump" disabled={applying} onClick={() => void openFolder(row.dir)}>
                            {t("打开游戏目录")}<FolderOpen size={12} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="path">{row.dir}</p>
                    {row.reason && <p className="managed-update-reason">{t(row.reason)}</p>}
                    {!!row.checks?.length && <PreflightCheckList checks={row.checks} compact />}
                    {isReady && row.changes && row.changes.length > 0 && (
                      <ul className="managed-update-changes">
                        {row.changes.map((c) => (
                          <li key={c.rel}>
                            <code>{c.rel}</code>
                            <span data-copyable={!!(c.beforeVersion || c.afterVersion)}>
                              {c.beforeVersion || "—"} → <b>{c.afterVersion || "—"}</b>
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {results && (
          <div className="managed-updates-list">
            {results.map((item) => {
              const badge = resultBadgeFor(item);
              const succeeded = isManagedUpdateSucceeded(item);
              const game = libraryGames.get(gamePathKey(item.dir));
              return (
                <div key={item.dir} className="managed-update-item" data-status={badge.status}>
                  <div className="managed-update-head">
                    <strong>
                      {succeeded && <CheckCircle2 size={15} className="managed-ok-icon" aria-hidden="true" />}
                      {game?.name || item.name || item.dir}
                    </strong>
                    <div className="managed-update-badges">
                      <span className="file-action-badge" data-action={badge.action}>
                        {t(badge.label)}
                      </span>
                      {game && onOpenGame ? (
                        <button
                          type="button"
                          className="batch-jump"
                          onClick={() => {
                            onClose();
                            onOpenGame(game.dir);
                          }}
                        >
                          {t("查看游戏")}
                          <ArrowRight size={12} aria-hidden="true" />
                        </button>
                      ) : (
                        <button type="button" className="batch-jump" onClick={() => void openFolder(item.dir)}>
                          {t("打开游戏目录")}
                          <FolderOpen size={12} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="path">{item.dir}</p>
                  {item.reason && <p className="managed-update-reason">{t(item.reason)}</p>}
                  {item.warning && <p className="managed-update-reason">{t(item.warning)}</p>}
                  {(item.outcome || item.issues?.length) ? (
                    <DeploymentIssuesPanel outcome={item.outcome} issues={item.issues} message={item.error} compact />
                  ) : item.error ? (
                    <p className="error">{t(item.error)}</p>
                  ) : null}
                  {!succeeded && !!item.checks?.length && <PreflightCheckList checks={item.checks} compact />}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
