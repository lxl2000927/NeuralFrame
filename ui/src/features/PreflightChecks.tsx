import { useState } from "react";
import { AlertTriangle, ExternalLink, Info, ShieldAlert } from "lucide-react";
import { getBridge } from "../bridge";
import { errorText } from "../domain";
import { t } from "../i18n";
import type { DeploymentIssue, DeploymentOutcome, PreflightCheck } from "../types";
import "./PreflightChecks.css";

export type GraphicsSettingsTarget = "scheduling" | "perApp" | "vcRuntime";

export const ACTION_LABELS: Record<GraphicsSettingsTarget, string> = {
  scheduling: "打开图形计划设置",
  perApp: "打开应用 GPU 设置",
  vcRuntime: "查看运行库指引",
};

const MANUAL_GUIDANCE: Record<GraphicsSettingsTarget, string> = {
  scheduling: "请手动打开 Windows 设置 → 系统 → 显示 → 图形 → 默认图形设置，开启「硬件加速 GPU 计划」后重启电脑。",
  perApp: "请手动打开 Windows 设置 → 系统 → 显示 → 图形，为该游戏程序指定「高性能」GPU。",
  vcRuntime: "请手动安装 Microsoft Visual C++ 2015–2022 Redistributable（对应 x64 / x86 版本）后重试。",
};

const OUTCOME_COPY: Record<DeploymentOutcome, { title: string; detail: string; tone: "danger" | "warn" }> = {
  notStarted: {
    title: "尚未更改游戏文件",
    detail: "应用前检查未通过，请核对下方提示后重新预览。",
    tone: "warn",
  },
  rolledBack: {
    title: "已恢复到应用前状态",
    detail: "已核对恢复结果，请排查下方文件后再重新预览。",
    tone: "warn",
  },
  recoveryPending: {
    title: "自动恢复暂停，需要恢复",
    detail: "请保留游戏目录中的 _DLSS5_Backup，在游戏页恢复原始文件。",
    tone: "danger",
  },
  changedAfterCommit: {
    title: "已写入，复查时文件内容发生变化",
    detail: "请在游戏页重新核对组件清单和磁盘文件，避免重复安装。",
    tone: "danger",
  },
};

const ISSUE_KIND_LABELS: Record<DeploymentIssue["kind"], string> = {
  missing: "文件缺失",
  changed: "内容已变化",
  unreadable: "无法读取",
  notWritable: "无法写入",
};

const ISSUE_PHASE_LABELS: Record<DeploymentIssue["phase"], string> = {
  preflight: "应用前检查",
  beforeCommit: "提交前核验",
  afterCommit: "提交后复查",
};

export async function openGraphicsSettingsAction(target: GraphicsSettingsTarget): Promise<{ ok: boolean; guidance?: string }> {
  const open = getBridge().openGraphicsSettings;
  if (typeof open !== "function") {
    return { ok: false, guidance: t(MANUAL_GUIDANCE[target]) };
  }
  try {
    const result = await open(target);
    if (result?.ok) return { ok: true };
    const reason = result?.message ? `${t(result.message)} ` : "";
    return { ok: false, guidance: `${reason}${t(MANUAL_GUIDANCE[target])}`.trim() };
  } catch (err) {
    return { ok: false, guidance: `${errorText(err)} ${t(MANUAL_GUIDANCE[target])}`.trim() };
  }
}

export function PreflightCheckList({
  checks,
  title,
  compact = false,
  focusId,
}: {
  checks?: PreflightCheck[] | null;
  title?: string;
  compact?: boolean;
  focusId?: string;
}) {
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [guidanceById, setGuidanceById] = useState<Record<string, string>>({});

  if (!checks || checks.length === 0) return null;

  const hasBlock = checks.some((check) => check.level === "block");
  const handleAction = async (check: PreflightCheck) => {
    if (!check.action) return;
    setOpeningId(check.id);
    const res = await openGraphicsSettingsAction(check.action);
    setOpeningId((current) => (current === check.id ? null : current));
    if (!res.ok && res.guidance) {
      setGuidanceById((prev) => ({ ...prev, [check.id]: res.guidance! }));
    } else if (res.ok) {
      setGuidanceById((prev) => {
        if (!prev[check.id]) return prev;
        const next = { ...prev };
        delete next[check.id];
        return next;
      });
    }
  };

  return (
    <div
      className="preflight-checks"
      data-compact={compact || undefined}
      data-blocking={hasBlock || undefined}
      role={hasBlock ? "alert" : "status"}
    >
      {title && <strong className="preflight-checks-title">{title}</strong>}
      <ul className="preflight-checks-list">
        {checks.map((check) => {
          const level = check.level;
          const Icon = level === "block" ? ShieldAlert : level === "warn" ? AlertTriangle : Info;
          const levelLabel = level === "block" ? "阻断" : level === "warn" ? "提醒" : "说明";
          const guidance = guidanceById[check.id];
          return (
            <li key={check.id} className="preflight-check-item" data-level={level} data-check-id={check.id}
              data-verification-target={check.id === focusId ? "blocker" : undefined}>
              <div className="preflight-check-head">
                <span className="preflight-check-badge" data-level={level}>
                  <Icon size={12} aria-hidden="true" />
                  {t(levelLabel)}
                </span>
                {check.feature && <span className="preflight-check-feature">{t(check.feature)}</span>}
                {check.action && (
                  <button
                    type="button"
                    className="preflight-check-action"
                    disabled={openingId === check.id}
                    onClick={() => void handleAction(check)}
                  >
                    {t(ACTION_LABELS[check.action])}
                    <ExternalLink size={11} aria-hidden="true" />
                  </button>
                )}
              </div>
              <p className="preflight-check-reason">{t(check.reason)}</p>
              {!!check.files?.length && (
                <div className="preflight-check-files">
                  {check.files.map((file) => (
                    <code key={file}>{file}</code>
                  ))}
                </div>
              )}
              {guidance && <p className="preflight-check-guidance">{guidance}</p>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function DeploymentIssuesPanel({
  outcome,
  issues,
  message,
  compact = false,
}: {
  outcome?: DeploymentOutcome;
  issues?: DeploymentIssue[];
  message?: string;
  compact?: boolean;
}) {
  if (!outcome && (!issues || issues.length === 0)) return null;
  const copy = outcome ? OUTCOME_COPY[outcome] : null;
  const tone = copy?.tone || "danger";

  return (
    <div className="deployment-issues-panel" data-tone={tone} data-compact={compact || undefined} role="alert">
      {copy && (
        <div className="deployment-outcome-head">
          <ShieldAlert size={15} aria-hidden="true" />
          <div>
            <strong>{t(copy.title)}</strong>
            <p>{t(copy.detail)}</p>
          </div>
        </div>
      )}
      {message && !/^err[A-Z]\w+$/.test(message) && (!copy || message !== copy.detail) && (
        <p className="deployment-outcome-message">{t(message)}</p>
      )}
      {!!issues?.length && (
        <ul className="deployment-issues-list">
          {issues.map((issue, index) => (
            <li key={`${issue.rel}-${issue.phase}-${issue.kind}-${index}`}>
              <code className="path">{issue.rel === "." ? t("游戏目录")
                : issue.rel === "共享组件" ? t("共享组件") : issue.rel}</code>
              <span className="deployment-issue-pill" data-kind={issue.kind}>
                {t(ISSUE_KIND_LABELS[issue.kind] || issue.kind)}
              </span>
              <span className="deployment-issue-phase">
                {t(ISSUE_PHASE_LABELS[issue.phase] || issue.phase)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
