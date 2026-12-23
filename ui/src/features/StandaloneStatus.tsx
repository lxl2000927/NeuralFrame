import { t } from "../i18n";
import type { Runtime } from "../types";
import type { runtimeReadings } from "./runtimeReadings";
import {
  computeStandaloneReadback,
  formatStandaloneValue,
  type StandaloneNeuralProfile,
} from "./standaloneProfile";
import "./StandaloneStatus.css";

export function StandaloneNeuralDiff({ profile }: { profile: StandaloneNeuralProfile }) {
  const { rows, changedRows, changedCount, savedSettings, adapterOutdated } = profile;
  const badge = changedCount > 0
    ? t("{0} 项待应用差异", [changedCount])
    : savedSettings
      ? t("与已保存一致")
      : t("尚未写入配置");

  return (
    <div className="standalone-diff-block">
      {changedCount > 0 && (
        <div className="standalone-diff-summary" aria-label={t("待应用神经渲染差异")}>
          <span className="standalone-diff-summary-label">{t("待应用差异")}</span>
          <div className="standalone-diff-chips">
            {changedRows.map((row) => (
              <span className="standalone-diff-chip" key={row.key}>
                <strong>{t(row.label)}</strong>
                <span>{formatStandaloneValue(row.key, row.saved, t)} → {formatStandaloneValue(row.key, row.pending, t)}</span>
              </span>
            ))}
          </div>
        </div>
      )}
      <details className="standalone-parameters">
        <summary>
          <span>{t("档位参数对照")}</span>
          <small className="standalone-summary-badge" data-dirty={changedCount > 0 || undefined}>{badge}</small>
        </summary>
        <p className="muted">{t("已保存来自配置文件，待应用按当前所选模型、资源开销和调校计算；运行中的组件回读与实测请查看「运行诊断」。")}</p>
        <div className="standalone-table">
          <table>
            <thead>
              <tr>
                <th scope="col">{t("神经渲染参数")}</th>
                <th scope="col">{t("已保存")}</th>
                <th scope="col">{t("待应用")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} data-changed={row.changed || undefined}>
                  <th scope="row">{t(row.label)}</th>
                  <td>{formatStandaloneValue(row.key, row.saved, t)}</td>
                  <td>{formatStandaloneValue(row.key, row.pending, t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted">{t("独立组件不提供 RenoDX 的 4/8 工作集上限、曝光治理和专用补帧补丁接口；这些设置未迁移，也不会显示为已生效。")}</p>
      </details>
      {adapterOutdated && (
        <p className="standalone-notice">{t("旧版部署尚未应用完整参数，请点击“仅应用神经渲染设置”。")}</p>
      )}
    </div>
  );
}

export function StandaloneRuntimeReadback({
  profile,
  runtime,
  readings,
  probeError,
}: {
  profile: StandaloneNeuralProfile;
  runtime: Runtime | null;
  readings: ReturnType<typeof runtimeReadings>;
  probeError?: string;
}) {
  const effectiveStandalone = probeError ? undefined : readings.standalone;
  const { fresh, pendingApply, rows, driftRows, hasDrift } = computeStandaloneReadback(profile, effectiveStandalone);

  let pillTone: "ok" | "warn" | "danger" | "muted" = "muted";
  let pillLabel = t("等待当前进程回读");
  let statusNote: string | null = null;

  if (probeError) {
    pillTone = "danger";
    pillLabel = t("检测失败");
    statusNote = t("未能读取本次进程状态，已清除回读值。");
  } else if (readings.other) {
    pillTone = "muted";
    pillLabel = t("其他程序运行中");
    statusNote = t("正在运行的是其他程序：{0}", [readings.other]);
  } else if (readings.running && !readings.matched) {
    pillTone = "muted";
    pillLabel = t("目标进程未匹配");
    statusNote = t("当前进程与检测目标未能匹配，已排除本次运行数据。");
  } else if (runtime?.processState === "stopped") {
    pillTone = "muted";
    pillLabel = t(readings.fresh ? "游戏未运行" : "运行记录已过期");
  } else if (runtime && (!readings.fresh || readings.standaloneExpired)) {
    pillTone = "muted";
    pillLabel = t("运行记录已过期");
    statusNote = t("超过 30 秒没有新遥测，请刷新检测。");
  } else if (readings.standalonePending) {
    pillTone = "muted";
    pillLabel = t(readings.restart ? "等待游戏重启" : "采样时间未确认");
    statusNote = t(readings.standalonePending);
  } else if (fresh && pendingApply) {
    pillTone = "warn";
    pillLabel = t("参数等待应用");
    statusNote = t("组件正在等待应用新参数；回读值不代表已经生效。");
  } else if (fresh && hasDrift) {
    pillTone = "warn";
    pillLabel = t("{0} 项回读差异", [driftRows.length]);
    statusNote = t("组件回读与待应用参数不同，可能尚未应用或已在游戏面板调整。");
  } else if (fresh) {
    pillTone = "ok";
    pillLabel = t("回读与待应用一致");
  }

  return (
    <section className="runtime-block standalone-readback" aria-label={t("独立加载参数回读")}>
      <div className="standalone-readback-head">
        <h2>{t("独立加载参数回读")}</h2>
        <strong className="runtime-state-pill" data-tone={pillTone}>{pillLabel}</strong>
      </div>
      {statusNote && (
        <p className={pillTone === "warn" ? "standalone-notice" : "muted"} data-copyable={!!readings.other}>
          {statusNote}
        </p>
      )}
      <details className="standalone-parameters">
        <summary>
          <span>{t("档位参数对照")}</span>
          {fresh && hasDrift && (
            <small className="standalone-summary-badge" data-dirty="true">{t("{0} 项回读差异", [driftRows.length])}</small>
          )}
        </summary>
        <p className="muted">{t("已保存来自配置文件；待应用按当前配置页选项计算；组件回读仅取自匹配且未过期的当前游戏进程。")}</p>
        <div className="standalone-table">
          <table>
            <thead>
              <tr>
                <th scope="col">{t("神经渲染参数")}</th>
                <th scope="col">{t("已保存")}</th>
                <th scope="col">{t("待应用")}</th>
                <th scope="col">{t("组件回读")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.key}
                  data-changed={row.pendingChanged || undefined}
                  data-drift={row.drift || undefined}
                >
                  <th scope="row">{t(row.label)}</th>
                  <td>{formatStandaloneValue(row.key, row.saved, t)}</td>
                  <td>{formatStandaloneValue(row.key, row.pending, t)}</td>
                  <td>{formatStandaloneValue(row.key, row.readback, t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
