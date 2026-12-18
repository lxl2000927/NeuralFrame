import { t } from "../i18n";

export function frameModeLabel(mode?: string | number | null) {
  if (mode === 1) return t("跟随驱动默认");
  if (typeof mode === "number") return mode + "×";
  if (mode && /^x\d+$/.test(mode)) return mode.slice(1) + "×";
  if (mode === "dynamic") return t("动态");
  if (mode === "follow") return t("跟随游戏");
  if (mode === "host") return t("OptiScaler 游戏内菜单");
  if (mode === "off") return t("关闭");
  return t("未记录");
}

export function PendingSetting({before, after}: {before?: string; after: string}) {
  if (before === after) return null;
  return <small className="pending-setting">
    {before ? t("已保存 {0} → 待应用 {1}", [before, after]) : t("尚未配置 → 待应用 {0}", [after])}
  </small>;
}
