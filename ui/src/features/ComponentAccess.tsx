import { useEffect, useRef, useState } from "react";
import { KeyRound } from "lucide-react";
import { t, dateTime } from "../i18n";
import { getBridge } from "../bridge";
import { onWindowVisibility, windowHidden } from "../windowVisibility";
import type { GithubAccess, GithubQuota, MessageFn, Updates } from "../types";

export function useTimeLeft(deadline?: number) {
  const [, refresh] = useState(0);
  const ms = deadline ? Math.max(0, deadline - Date.now()) : 0;
  useEffect(() => {
    if (!deadline || ms <= 0) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (windowHidden()) return;
      timer = window.setTimeout(() => refresh(n => n + 1),
        Math.min(ms, ms > 60000 ? 60000 : 1000));
    };
    const resume = () => { window.clearTimeout(timer); if (!windowHidden()) refresh(n => n + 1); };
    schedule();
    const stop = onWindowVisibility(resume);
    return () => { window.clearTimeout(timer); stop(); };
  }, [deadline, ms]);
  return ms;
}

function Quota({ quota }: { quota: GithubQuota }) {
  const ms = useTimeLeft(quota.resetAt);
  const delay = ms > 60000 ? t("{0} 分钟", [Math.ceil(ms / 60000)]) : t("{0} 秒", [Math.ceil(ms / 1000)]);
  return <small>{ms ? t("上次查询剩余 {0}/{1} 次，约 {2} 后重置。", [quota.remaining, quota.limit, delay])
    : t("额度已到重置时间，下次查询将更新余量。")}</small>;
}

type Props = {
  access: GithubAccess;
  quota?: GithubQuota;
  disabled: boolean;
  message: MessageFn;
  changed: (access: GithubAccess, quota?: GithubQuota) => void;
};

function sourceTimes(updates: Updates) {
  const notes = [];
  if (updates.checkedAt) notes.push(t("本次检查 {0}", [dateTime(updates.checkedAt)]));
  if (updates.lastCompleteAt) notes.push(t("最后成功同步 {0}", [dateTime(updates.lastCompleteAt)]));
  if (updates.indexGeneratedAt) notes.push(t("公共索引生成于 {0}", [dateTime(updates.indexGeneratedAt)]));
  if (updates.indexSchema) notes.push(t("公共索引格式 v{0}", [updates.indexSchema]));
  if (updates.indexFallbackFrom === 3 && updates.indexFallbackReason) {
    notes.push(updates.indexFallbackReason === "expired" ? t("公共索引 v3 已过期，已回退 v2")
      : updates.indexFallbackReason === "invalid" ? t("公共索引 v3 校验未通过，已回退 v2")
      : t("公共索引 v3 暂时不可用，已回退 v2"));
  }
  if (updates.indexProblem === "expired") notes.push(t("公共索引状态：已过期（超过 24 小时）"));
  else if (updates.indexProblem === "invalid") notes.push(t("公共索引状态：校验未通过"));
  else if (updates.indexProblem === "unavailable" || updates.indexUnavailable) notes.push(t("公共索引状态：暂时不可用"));
  if (updates.apiNextCheckAt && updates.apiNextCheckAt > Date.now()) {
    notes.push(t("GitHub 直连冷却至 {0}", [dateTime(updates.apiNextCheckAt)]));
  }
  const detail = new Set(updates.unavailableRepos);
  for (const [repo, check] of Object.entries(updates.repositoryChecks ?? {})) {
    // Each v3 source has its own timestamp. Keep the tooltip focused on gaps
    // and direct checks instead of listing every successful public request.
    if (updates.indexSchema === 3 && check.source === "public" && check.coverage === "full") continue;
    if (check.coverage !== "full" || (updates.indexGeneratedAt && check.at !== updates.indexGeneratedAt)) detail.add(repo);
  }
  for (const repo of detail) {
    const last = updates.repositoryChecks?.[repo]?.completeAt;
    notes.push(last ? t("{0} · 上次完整核对 {1}", [repo, dateTime(last)]) : t("{0} · 暂未取得完整记录", [repo]));
  }
  return notes.join("\n") || undefined;
}

export function VersionSource({ updates }: { updates: Updates }) {
  const count = updates.candidates.length - (updates.optionalSourceStaleCount ?? 0);
  if (updates.versionSource === "mixed")
    return <small className="library-update-status" title={sourceTimes(updates)}>{t("GitHub API 与公共索引 · {0} 条版本记录", [count])}</small>;
  if (updates.versionSource === "public" && updates.indexGeneratedAt)
    return <small className="library-update-status" title={sourceTimes(updates)}>{t("公共索引 · {0} 条版本记录 · 生成于 {1}",
      [count, dateTime(updates.indexGeneratedAt)])}</small>;
  if (updates.publishedCheck?.checked || !updates.versionSource) return null;
  return <small className="library-update-status" title={sourceTimes(updates)}>{t(updates.versionSource === "token"
    ? "上次查询 · GitHub API · 个人 Token" : "上次查询 · GitHub API · 匿名查询")}</small>;
}

export function ComponentAccess({access, quota, disabled, message, changed}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [hasValue, setHasValue] = useState(false);
  const [error, setError] = useState("");
  const submit = async (remove: boolean) => {
    if (pending || disabled) return;
    const value = remove ? null : input.current?.value.trim();
    if (!remove && !value) return;
    if (input.current) input.current.value = "";
    setHasValue(false);
    setError("");
    setPending(true);
    try {
      const result = await getBridge().libraryGithubToken(value ?? null);
      if (!result.ok || !result.access) {
        setError(t(result.code === "invalid" ? "Token 无效或已过期，请检查后重试。"
          : result.code === "verify" ? "无法验证 Token，请检查 GitHub 连接后重试。"
          : result.code === "locked" ? "系统加密存储不可用，无法保存 Token。"
          : result.code === "busy" ? "组件更新正在进行"
          : "无法更改本机保存的 Token。"));
        return;
      }
      changed(result.access, result.quota);
      message(t(remove ? "已移除 Token，下次检查优先使用公共索引。" : "Token 已验证并加密保存，下次检查使用个人额度。"), "ok");
    } catch {
      setError(t("无法更改本机保存的 Token。"));
    } finally { setPending(false); }
  };
  return <form className="component-access" onSubmit={e => { e.preventDefault(); void submit(false); }} autoComplete="off">
    <div className="access-summary">
      <strong><KeyRound size={16} aria-hidden="true" />{t("版本查询")}</strong>
      <small>{t(access.configured ? "优先使用个人额度，查询失败时尝试公共索引。"
        : "默认使用公共索引，无需 Token。索引不可用时尝试匿名查询。")}</small>
      {quota && <Quota quota={quota}/>}
    </div>
    <div className="access-entry">
      {access.available && <label className="source-address">
        <span>{t(access.configured ? "更换 GitHub Token" : "GitHub Token（可选）")}</span>
        <input type="password" ref={input} className="text-field" maxLength={260}
          autoComplete="off" spellCheck={false} disabled={disabled || pending}
          onChange={e => { setHasValue(!!e.target.value.trim()); setError(""); }}
          placeholder={t(access.configured ? "已保存，输入新 Token 可替换" : "仅需公共仓库只读权限")}/>
      </label>}
      <small>{t(access.available ? "仅在本机加密保存，不发送给下载镜像。"
        : "系统加密存储不可用，无法保存 Token。")}</small>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="access-actions">
        {access.configured && <button type="button" disabled={disabled || pending}
          onClick={() => void submit(true)}>{t("移除 Token")}</button>}
        {access.available && <button type="submit" disabled={disabled || pending || !hasValue}>
          {t(pending ? "处理中…" : "验证并保存")}</button>}
      </div>
    </div>
  </form>;
}
