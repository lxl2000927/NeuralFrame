import type { ComponentCompatibility } from "../types";

export function isVerificationFailed(compatibility?: ComponentCompatibility): boolean {
  return compatibility?.verificationIssue === "failed";
}

export function libraryDownloadNotice(component: string, state: ComponentCompatibility): {
  template: string;
  tone: "ok" | "info";
  includeReason: boolean;
} {
  if (state.verificationIssue === "known-issue") {
    return { template: "{0} 已入库，此版本有已知加载问题。{1}", tone: "info", includeReason: true };
  }
  if (isVerificationFailed(state)) {
    return { template: "{0} 已入库，NeuralFrame 验证未通过。{1}", tone: "info", includeReason: true };
  }
  if (state.assessment === "route-version") {
    return { template: "{0} 已入库，不可单独替换。{1}", tone: "info", includeReason: true };
  }
  if (state.assessment === "unsupported" || state.kind === "pending") {
    return { template: "{0} 已入库，NeuralFrame 尚未验证此版本的部署条件。{1}", tone: "info", includeReason: true };
  }
  if (component === "dlss-nr") {
    return { template: "{0} 已入库。游戏页会按显卡架构筛选模型。", tone: "ok", includeReason: false };
  }
  if (state.gameSelectable && state.kind === "route") {
    return { template: "{0} 已入库。{1}", tone: "ok", includeReason: true };
  }
  if (state.gameSelectable || state.ready) {
    return { template: "{0} 已入库，可在匹配的游戏中选择。", tone: "ok", includeReason: false };
  }
  return { template: "{0} 已入库。{1}", tone: "info", includeReason: true };
}
