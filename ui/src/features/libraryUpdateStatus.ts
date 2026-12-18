import { dateTime, t } from "../i18n.ts";
import type { Updates } from "../types.ts";

export const RATE_LIMIT_ERROR = "GitHub 请求已限流";
export const INVALID_TOKEN_ERROR = "GitHub Token 验证失败";

export type IndexProblemKind = "expired" | "invalid" | "unavailable";

export type UpdateStatusBanner = {
  id: string;
  kind:
    | "access"
    | "index-expired"
    | "index-invalid"
    | "index-unavailable"
    | "direct-cooldown"
    | "first-run-no-cache"
    | "partial-optional"
    | "partial-sources"
    | "source-error";
  tone: "warn" | "info";
  text: string;
  title?: string;
  countdownUntil?: number;
};

export type LibraryUpdateSummary = {
  lastCheckAt: string | null;
  lastCompleteAt: string | null;
  lastSuccessAt: string | null;
  lastSuccessScope: "complete" | "partial" | "none";
  neverChecked: boolean;
  firstRunNoCache: boolean;
  hasRetainedCache: boolean;
  staleCount: number;
  indexProblem: IndexProblemKind | null;
  rateLimited: boolean;
  directCooldownUntil: number;
  directCooldownActive: boolean;
  partialSources: boolean;
  unavailableRepoCount: number;
  banners: UpdateStatusBanner[];
};

export function lastReleaseCheck(result?: Updates | null): string {
  const index = result?.checkedAt || "";
  const published = result?.publishedCheck?.checked ? result.publishedCheck.at : "";
  return published > index ? published : index;
}

export function resolveIndexProblem(updates?: Updates | null): IndexProblemKind | null {
  if (!updates) return null;
  if (updates.indexProblem === "expired" || updates.indexProblem === "invalid" || updates.indexProblem === "unavailable") {
    return updates.indexProblem;
  }
  return updates.indexUnavailable ? "unavailable" : null;
}

function validTimestamp(value?: string | null): string | null {
  return typeof value === "string" && value.length > 0 && Number.isFinite(Date.parse(value)) ? value : null;
}

function latestRepoSuccess(updates: Updates): string | null {
  let latestMs = -Infinity;
  let latestIso: string | null = null;
  for (const row of Object.values(updates.repositoryChecks || {})) {
    const candidate = validTimestamp(row.completeAt) || validTimestamp(row.at);
    if (!candidate) continue;
    const parsed = Date.parse(candidate);
    if (parsed > latestMs) {
      latestMs = parsed;
      latestIso = candidate;
    }
  }
  return latestIso;
}

export function resolveLastSuccess(updates?: Updates | null): {
  lastCompleteAt: string | null;
  lastSuccessAt: string | null;
  scope: "complete" | "partial" | "none";
} {
  if (!updates) return { lastCompleteAt: null, lastSuccessAt: null, scope: "none" };
  const explicitComplete = validTimestamp(updates.lastCompleteAt);
  if (explicitComplete) {
    return { lastCompleteAt: explicitComplete, lastSuccessAt: explicitComplete, scope: "complete" };
  }
  const repoChecks = Object.values(updates.repositoryChecks || {});
  if (repoChecks.length > 0) {
    const completeTimes = repoChecks.map(row => validTimestamp(row.completeAt)).filter((v): v is string => Boolean(v));
    if (completeTimes.length === repoChecks.length && !(updates.unavailableRepos?.length)) {
      const oldestComplete = completeTimes.reduce((min, cur) => (Date.parse(cur) < Date.parse(min) ? cur : min));
      return { lastCompleteAt: oldestComplete, lastSuccessAt: oldestComplete, scope: "complete" };
    }
    const partial = latestRepoSuccess(updates);
    if (partial) return { lastCompleteAt: null, lastSuccessAt: partial, scope: "partial" };
  }
  const problem = resolveIndexProblem(updates);
  const generated = validTimestamp(updates.indexGeneratedAt);
  if (updates.versionSource === "public" && generated && !problem && !updates.errors.length) {
    return { lastCompleteAt: generated, lastSuccessAt: generated, scope: "complete" };
  }
  const checked = validTimestamp(lastReleaseCheck(updates));
  if (checked && !problem && !updates.errors.length && updates.candidates.length > 0) {
    return { lastCompleteAt: checked, lastSuccessAt: checked, scope: "complete" };
  }
  if (updates.publishedCheck?.checked) {
    const publishedAt = validTimestamp(updates.publishedCheck.at);
    if (publishedAt) return { lastCompleteAt: null, lastSuccessAt: publishedAt, scope: "partial" };
  }
  return { lastCompleteAt: null, lastSuccessAt: null, scope: "none" };
}

export function optionalSourceNotice(updates: Updates): string {
  const count = updates.optionalSourceStaleCount;
  if (count === undefined) return "";
  return count
    ? t("RTXManager 定制包暂时无法刷新，已保留 {0} 条历史记录。其他来源正常。", [count])
    : t("RTXManager 定制包暂时无法刷新，其他来源正常。");
}

export function describeLibraryUpdates(updates?: Updates | null, now = Date.now()): LibraryUpdateSummary {
  if (!updates) {
    return {
      lastCheckAt: null,
      lastCompleteAt: null,
      lastSuccessAt: null,
      lastSuccessScope: "none",
      neverChecked: true,
      firstRunNoCache: true,
      hasRetainedCache: false,
      staleCount: 0,
      indexProblem: null,
      rateLimited: false,
      directCooldownUntil: 0,
      directCooldownActive: false,
      partialSources: false,
      unavailableRepoCount: 0,
      banners: [],
    };
  }

  const lastCheckAt = validTimestamp(lastReleaseCheck(updates));
  const { lastCompleteAt, lastSuccessAt, scope: lastSuccessScope } = resolveLastSuccess(updates);
  const indexProblem = resolveIndexProblem(updates);
  const hasRetainedCache = updates.candidates.length > 0;
  const staleCount = updates.candidates.filter(item => item.stale).length;
  const rateLimited = updates.errors.some(e => e.message === RATE_LIMIT_ERROR);
  const neverChecked =
    !lastCheckAt &&
    !hasRetainedCache &&
    !updates.errors.length &&
    !indexProblem &&
    !updates.accessProblem &&
    !updates.apiNextCheckAt;
  const firstRunNoCache = !hasRetainedCache && !lastCompleteAt && !neverChecked;

  const apiCooldown = typeof updates.apiNextCheckAt === "number" && Number.isFinite(updates.apiNextCheckAt)
    ? updates.apiNextCheckAt
    : 0;
  const rateCooldown = rateLimited && typeof updates.nextCheckAt === "number" && Number.isFinite(updates.nextCheckAt)
    ? updates.nextCheckAt
    : 0;
  const directCooldownUntil = Math.max(apiCooldown, rateCooldown);
  const directCooldownActive = directCooldownUntil > now;

  const banners: UpdateStatusBanner[] = [];

  if (updates.accessProblem === "invalid") {
    banners.push({
      id: "access-invalid",
      kind: "access",
      tone: "warn",
      text: t("GitHub Token 已失效，请在下载源设置中更换或移除。"),
    });
  } else if (updates.accessProblem === "locked") {
    banners.push({
      id: "access-locked",
      kind: "access",
      tone: "warn",
      text: t("无法解密本机 Token，已切换到默认查询。"),
    });
  }

  const successTitle = lastSuccessAt ? t("最后成功时间：{0}。", [dateTime(lastSuccessAt)]) : undefined;

  const directResult = !updates.indexUnavailable &&
    (updates.versionSource === "anonymous" || updates.versionSource === "token") &&
    updates.candidates.some(row => !row.stale);
  if (indexProblem && directResult) {
    const issue = indexProblem === "expired" ? t("公共索引已过期") :
      indexProblem === "invalid" ? t("公共索引校验失败") : t("公共索引暂时不可用");
    banners.push({
      id: "direct-fallback",
      kind: `index-${indexProblem}`,
      tone: "info",
      text: t("{0}，已通过 GitHub 直连刷新可用来源。", [issue]),
    });
  } else if (indexProblem === "expired") {
    banners.push({
      id: "index-expired",
      title: successTitle,
      kind: "index-expired",
      tone: "warn",
      text: hasRetainedCache
        ? t("公共索引已超过 24 小时有效期。已保留旧列表，不据此判定撤回或自动替换。")
        : t("公共索引已超过 24 小时有效期，当前本机尚无缓存列表；可稍后重试或配置 GitHub Token，内置与已入库组件仍可使用。"),
    });
  } else if (indexProblem === "invalid") {
    banners.push({
      id: "index-invalid",
      title: successTitle,
      kind: "index-invalid",
      tone: "warn",
      text: hasRetainedCache
        ? t("公共索引校验失败，已拒绝覆盖并保留旧版本列表（不据此判定撤回或自动替换）。")
        : t("公共索引校验失败且本机尚无缓存列表；可稍后重试或配置 GitHub Token，内置与已入库组件仍可使用。"),
    });
  } else if (indexProblem === "unavailable") {
    banners.push({
      id: "index-unavailable",
      title: successTitle,
      kind: "index-unavailable",
      tone: "warn",
      text: hasRetainedCache
        ? t("公共索引暂时不可用，已保留上次的版本记录。")
        : t("公共索引暂时不可用，且本机尚无缓存版本列表；可稍后重试或配置 GitHub Token，内置与已入库组件仍可使用。"),
    });
  }

  if (rateLimited && directCooldownUntil > 0) {
    if (!directCooldownActive) {
      banners.push({
        id: "direct-cooldown-ready",
        kind: "direct-cooldown",
        tone: "info",
        text: t("上次刷新遇到 GitHub 限流，现在可以重新检查版本。"),
      });
    } else if (updates.publishedCheck?.checked) {
      const { checked, total } = updates.publishedCheck;
      banners.push({
        id: "direct-cooldown-published",
        kind: "direct-cooldown",
        tone: "warn",
        countdownUntil: directCooldownUntil,
        text: t("已从 {0}/{1} 个项目发布页核对最新正式版。完整版本列表可在 {2} 后刷新，已有校验值的版本仍可下载。", [
          String(checked),
          String(total),
          dateTime(directCooldownUntil),
        ]),
      });
    } else if (indexProblem) {
      banners.push({
        id: "direct-cooldown-with-index",
        kind: "direct-cooldown",
        tone: "warn",
        countdownUntil: directCooldownUntil,
        text: t("GitHub 直连冷却中，{0} 后可重新直连；公共索引恢复后仍可优先查询，已有校验值的版本仍可下载。", [
          dateTime(directCooldownUntil),
        ]),
      });
    } else {
      banners.push({
        id: "direct-cooldown",
        kind: "direct-cooldown",
        tone: "warn",
        countdownUntil: directCooldownUntil,
        text: t("GitHub 暂时限制了版本查询，{0} 后可重新检查。已有校验值的版本仍可下载。", [
          dateTime(directCooldownUntil),
        ]),
      });
    }
  } else if (!rateLimited && apiCooldown > now) {
    banners.push({
      id: "api-cooldown-background",
      kind: "direct-cooldown",
      tone: "info",
      countdownUntil: apiCooldown,
      text: t("GitHub 直连冷却中，{0} 后可恢复直连；当前优先使用公共索引。", [dateTime(apiCooldown)]),
    });
  }

  if (firstRunNoCache && !indexProblem) {
    banners.push({
      id: "first-run-no-cache",
      kind: "first-run-no-cache",
      tone: "warn",
      text: t("首次检查尚未取得在线版本列表（本机尚无历史缓存），内置与已入库组件仍可使用。"),
    });
  }

  const optionalNotice = optionalSourceNotice(updates);
  const nonSuppressedErrors = updates.errors.filter(
    ({ message }) =>
      !(directCooldownUntil && message === RATE_LIMIT_ERROR) &&
      !(updates.accessProblem === "invalid" && message === INVALID_TOKEN_ERROR),
  );
  const unavailableRepoCount = updates.unavailableRepos?.length ?? 0;
  const partialSources = Boolean(
    optionalNotice ||
    (nonSuppressedErrors.length > 0 && (hasRetainedCache || unavailableRepoCount > 0)),
  );

  if (optionalNotice) {
    banners.push({
      id: "partial-optional",
      kind: "partial-optional",
      tone: "warn",
      text: optionalNotice + (updates.optionalSourceStaleCount ? " " + t("旧记录不会据此判定撤回或自动替换。") : ""),
    });
  } else if (nonSuppressedErrors.length > 0) {
    if (hasRetainedCache && (staleCount > 0 || unavailableRepoCount > 0)) {
      banners.push({
        id: "partial-sources-summary",
        title: successTitle,
        kind: "partial-sources",
        tone: "warn",
        text: unavailableRepoCount > 0
          ? t("有 {0} 个仓库未刷新。已保留旧列表，不据此判定撤回或自动替换。", [unavailableRepoCount])
          : t("部分来源暂时不可用。已保留 {0} 条旧记录，不据此判定撤回或自动替换。", [staleCount]),
      });
    }
    const groups = new Map<string, string[]>();
    for (const { message, provider } of nonSuppressedErrors) {
      const group = groups.get(message) || [];
      group.push(provider);
      groups.set(message, group);
    }
    for (const [message, providers] of groups) {
      banners.push({
        id: "source-error:" + message,
        kind: "source-error",
        tone: "warn",
        title: providers.join(", "),
        text: `${providers.length === 1 ? providers[0] : t("{0} 个来源未刷新", [providers.length])} · ${t(message)}`,
      });
    }
  }

  return {
    lastCheckAt,
    lastCompleteAt,
    lastSuccessAt,
    lastSuccessScope,
    neverChecked,
    firstRunNoCache,
    hasRetainedCache,
    staleCount,
    indexProblem,
    rateLimited,
    directCooldownUntil,
    directCooldownActive,
    partialSources,
    unavailableRepoCount,
    banners,
  };
}

export function primaryUpdateNotice(updates: Updates, now = Date.now()): string {
  const summary = describeLibraryUpdates(updates, now);
  // A toast can also contain a new release and its actions. Leave the
  // per-source breakdown in the catalog so those actions stay reachable.
  const lead = summary.banners.find(item => item.kind !== "source-error" && item.kind !== "partial-sources");
  if (lead) return lead.text;
  if (summary.banners.length > 0) return t("部分来源检查失败，请查看组件库中的来源提示。");
  return "";
}
