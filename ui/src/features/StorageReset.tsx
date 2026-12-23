import { ProgressBar } from "../ProgressBar";
import { useEffect, useRef, useState } from "react";
import { getBridge } from "../bridge";
import { Checkbox, Loading, Modal } from "../components";
import { errorText, size } from "../domain";
import { t } from "../i18n";
import type { ResetGame, ResetProgress, ResetResult } from "../types";

export function StorageReset({onClose, onReset, onGamesChanged}: {
  onClose: () => void;
  onReset: () => Promise<string | undefined>;
  onGamesChanged: () => Promise<void>;
}) {
  const [includeGames, setIncludeGames] = useState(false);
  const [phase, setPhase] = useState<"options" | "checking" | "applying" | "result">("options");
  const [token, setToken] = useState("");
  const [games, setGames] = useState<ResetGame[]>([]);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ResetResult>();
  const [progress, setProgress] = useState<ResetProgress>();
  const applying = useRef(false);
  const checkRequestId = useRef(0);
  useEffect(() => getBridge().onResetProgress(setProgress), []);
  useEffect(() => () => { checkRequestId.current++; }, []);

  async function checkGames() {
    const id = ++checkRequestId.current;
    setToken(""); setGames([]); setResult(undefined); setError(""); setPhase("checking");
    try {
      const preview = await getBridge().previewResetDeployments();
      if (id !== checkRequestId.current) return;
      if (!preview.ok || !preview.token) throw Error(preview.message || t("无法检查游戏部署"));
      setGames(preview.games || []);
      setToken(preview.token);
    } catch (e) { if (id === checkRequestId.current) setError(errorText(e)); }
    finally { if (id === checkRequestId.current) setPhase("options"); }
  }

  async function apply() {
    if (applying.current || (includeGames && !token)) return;
    applying.current = true;
    setPhase("applying"); setProgress(undefined); setError("");
    try {
      const response = await getBridge().resetWithCache(includeGames ? token : undefined);
      setResult(response);
      setGames(response.games || []);
      if (response.ok) setError((await onReset()) ?? "");
      else if (response.games?.some(game => game.restored)) await onGamesChanged();
    } catch (e) { setError(errorText(e)); }
    finally { applying.current = false; setPhase("result"); }
  }

  const working = phase === "checking" || phase === "applying";
  const blocked = games.some(game => !!game.error);
  const ready = games.filter(game => !game.error).length;
  const hasResults = phase === "result";
  const impact = !includeGames || (token && !games.length)
    ? t("清理可再下载的缓存并重置设置。游戏文件和回滚备份保留。")
    : !token ? t("检查游戏与备份后再确认还原范围。")
    : blocked ? t("可还原 {0} 款，另有 {1} 款受阻。全部还原成功后才清理缓存和重置设置。", [ready, games.length-ready])
    : t("将还原 {0} 款游戏，清理缓存并重置设置。组件回滚备份保留。", [ready]);
  return <Modal title="清理缓存并恢复初始状态" closeDisabled={phase === "applying"} onClose={() => { if (!applying.current) onClose(); }}
    footer={<>
      {!hasResults && <small role="status" id="reset-impact">{impact}</small>}
      <button type="button" disabled={phase === "applying"} onClick={onClose}>{t(hasResults ? "关闭" : "取消")}</button>
      {includeGames && !working && !result?.ok && (!token || blocked || hasResults) &&
        <button type="button" onClick={() => void checkGames()}>{t("重新检查")}</button>}
      {!hasResults && <button type="button" className="danger" aria-describedby="reset-impact" disabled={working || (includeGames && (!token || (blocked && !ready)))}
        onClick={() => void apply()}>{t(includeGames && games.length ? "还原并清理" : "清理并重置")}</button>}
    </>}>
    {!hasResults && <>
      <p>{t("清理未引用且可重新下载的组件及临时下载，恢复管理器设置和游戏库索引。手动导入的组件、回滚备份、操作历史和叠加层配置会保留。")}</p>
      <label className="reset-games-choice"><Checkbox checked={includeGames} disabled={working}
        onChange={checked => {
          setIncludeGames(checked);
          if (checked) void checkGames();
          else { setToken(""); setGames([]); setError(""); }
        }}/>{t("同时还原所有已部署游戏")}</label>
      {includeGames && <p className="muted">{t("请先关闭游戏。还原会移除 NeuralFrame 部署的文件、恢复备份并解除对应游戏的版本锁定。")}</p>}
      {phase === "checking" && <Loading text={t("正在检查游戏部署和备份…")} />}
      {phase === "applying" && <div className="reset-progress" role="status">
        {progress ? <>
          <ProgressBar value={progress.index} max={Math.max(1, progress.total)} aria-label={t("还原进度")} />
          <span>{t("正在还原 {0}/{1} · {2}", [progress.index, progress.total, progress.dir])}</span>
        </> : <Loading text={t("正在处理…")} />}
      </div>}
      {token && !games.length && <p>{t("未发现已部署的游戏。")}</p>}
    </>}
    {games.length > 0 && <ul className="reset-game-list">{games.map(game =>
      <li key={game.dir}>
        <strong>{game.name}</strong><small className="path">{game.dir}</small>
        <span className={game.error ? "inline-note-error" : game.warning ? "inline-note-warn" : "muted"}>{game.error ? t(game.error) :
          game.restored ? [t("已还原"), t(game.warning)].filter(Boolean).join(" · ") : t("涉及 {0} 个文件", [game.files || 0])}</span>
      </li>)}</ul>}
    {hasResults && result?.ok && <p role="status">
      {!error && t("设置已重置。界面硬件加速设置将在重启后生效。")} {t("已清理 {0} 个版本，释放约 {1}。", [result.removedPackages || 0, size(result.removedBytes || 0)])}
    </p>}
    {error && <p className="error" role="alert">{t(error)}</p>}
    {result?.message && <p className="error" role="alert">{t(result.message)}</p>}
  </Modal>;
}
