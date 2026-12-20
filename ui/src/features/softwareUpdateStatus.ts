import { t } from "../i18n.ts";
import type { UpdateInfo } from "../types";

export function releaseText(update: UpdateInfo) {
  if (update.staged && update.latest) return t("更新 {0} 已就绪", [update.latest]);
  if (update.newer && update.latest)
    return t("发现新版本 {0}（当前 {1}）", [update.latest, update.current]);
  if (update.latest && update.latest !== update.current)
    return t("本机版本 {0}，发布源版本 {1}", [update.current, update.latest]);
  if (update.latest) return t("当前已是最新版本 {0}", [update.latest]);
  return t(update.message || "暂时无法读取发布源，稍后再试。");
}
