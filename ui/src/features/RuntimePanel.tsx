import { useEffect, useMemo, useRef, useState } from "react";
import { Camera, Check, ChevronRight, Copy, RefreshCw } from "lucide-react";
import { locale, t } from "../i18n";
import { getBridge } from "../bridge";
import { windowHidden } from "../windowVisibility";
import { Empty, Switch } from "../components";
import { LibrarySearch } from "../GlassControls";
import { errorText, frameRouteLabels, gamePathKey, usesFramePanel } from "../domain";
import { useRuntimeProbe } from "./useRuntimeProbe";
import { baseName, buildPipelineGroups } from "./pipelineFiles";
import {
  GRAPHICS_MODULE_RE,
  inventoryPath,
  runtimeModuleIndex,
  runtimeReadings,
  runtimeSnapshot,
  type RuntimeSnapshot,
} from "./runtimeReadings";
import { RuntimeComparison, sampleTime } from "./RuntimeComparison";
import { RuntimeOverlayEvidence, RuntimeTelemetry } from "./RuntimeTelemetry";
import { Facts } from "./TechnicalFacts";
import { useVerificationClock } from "./useVerificationClock";
import { FrameSettingsReadout } from "./FrameGenerationPanel";
import { StandaloneRuntimeReadback } from "./StandaloneStatus";
import type { StandaloneNeuralProfile } from "./standaloneProfile";
import type { Inventory, MessageFn, Runtime, Status } from "../types";

const frameDiskInfo:Record<keyof typeof frameRouteLabels, [string,string]> = {
  optifg:["OptiFG 磁盘配置","这些值来自 OptiScaler 配置文件。实际补帧效果请在游戏内查看。"],
  xemfg:["XeMFG 磁盘配置","这些值来自 XeMFG 配置文件。当前没有 XeMFG 专用的实时帧率或倍率读数。"],
  "xemfg-optiscaler":["XeMFG 磁盘配置","插件和宿主来自游戏目录。实际补帧倍率请在游戏内的 OptiScaler 菜单中查看。"],
  "mfg-scene-feed":["MFG 场景输入磁盘配置","此处显示 MFG-Unlocker/RTXMFG-Universal.json 中的设置。请在游戏中按 Backspace 查看实际倍率。"],
};

function splitModulePath(fullPath: string): [string, string] {
  const index = Math.max(fullPath.lastIndexOf("\\"), fullPath.lastIndexOf("/"));
  if (index < 0) return ["", fullPath];
  return [fullPath.slice(0, index + 1), fullPath.slice(index + 1)];
}

export function RuntimePanel({
  result,
  inv,
  appliedAt,
  target,
  architecture,
  frozen,
  pendingMode,
  onSnapshot,
  onInventory,
  refreshToken,
  dir,
  status,
  standaloneNeural,
  routeLabel,
  pendingRouteLabel,
  launchRevision,
  auto,
  onAutoChange,
  moduleQuery: controlledModuleQuery,
  onModuleQueryChange,
  graphicsOnly: controlledGraphicsOnly,
  onGraphicsOnlyChange,
  onRuntime,
  message,
  active,
}: {
  dir: string;
  refreshToken: number;
  status?: Status;
  standaloneNeural?: StandaloneNeuralProfile | null;
  target: string;
  architecture: string;
  frozen?: RuntimeSnapshot;
  pendingMode?: string | number;
  onSnapshot: (value: RuntimeSnapshot | null) => void;
  routeLabel?: string;
  pendingRouteLabel?: string;
  launchRevision: number;
  auto: boolean;
  onAutoChange: (auto: boolean) => void;
  moduleQuery?: string;
  onModuleQueryChange?: (value: string) => void;
  graphicsOnly?: boolean;
  onGraphicsOnlyChange?: (value: boolean) => void;
  result: Runtime | null;
  inv: Inventory | null;
  appliedAt?: number;
  onRuntime: (r: Runtime) => void;
  onInventory: (value: Inventory | null) => void;
  message: MessageFn;
  active: boolean;
}) {
  const [localModuleQuery, setLocalModuleQuery] = useState(""),
    [localGraphicsOnly, setLocalGraphicsOnly] = useState(false),
    [copiedKey, setCopiedKey] = useState("");
  const moduleQuery = controlledModuleQuery ?? localModuleQuery;
  const setModuleQuery = onModuleQueryChange ?? setLocalModuleQuery;
  const graphicsOnly = controlledGraphicsOnly ?? localGraphicsOnly;
  const setGraphicsOnly = onGraphicsOnlyChange ?? setLocalGraphicsOnly;

  const moduleSearchRef = useRef<HTMLInputElement>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (copyTimer.current) window.clearTimeout(copyTimer.current); }, []);
  const copySnippet = (key: string, text: string, okMsg: string) => {
    void getBridge()
      .copyText(text)
      .then((done) => {
        if (done) {
          setCopiedKey(key);
          if (copyTimer.current) window.clearTimeout(copyTimer.current);
          copyTimer.current = window.setTimeout(() => setCopiedKey(""), 1600);
        }
        message(done ? okMsg : t("复制失败"), done ? "ok" : "error");
      })
      .catch((e) => message(errorText(e), "error"));
  };
  useEffect(() => {
    if (!active) return;
    let alive = true;
    if (windowHidden()) return;
    getBridge()
      .componentInventory(dir)
      .then((i) => {
        if (alive) onInventory(i.ok ? i : null);
      })
      .catch(() => {
        if (alive) onInventory(null);
      });
    return () => {
      alive = false;
    };
  }, [dir, active, refreshToken, onInventory]);
  const pollDelay = result?.processState === "stopped" ? 20000 : 5000;
  const { busy, settled, error: probeError, refresh } = useRuntimeProbe({ dir, active, target,
    revision:refreshToken, launch:launchRevision, autoDelay:auto ? pollDelay : undefined, onRuntime });
  const now = useVerificationClock(active, [
    result?.checkedAt, result?.nr.at, result?.mfg.at, result?.mfg.fpsAt, result?.standalone?.at,
  ], result?.processState === "running" ? 5000 : undefined);
  const pipelineGroups = useMemo(
    () => (inv?.rows?.length ? buildPipelineGroups(inv.rows, status) : []),
    [inv?.rows, status],
  );
  const presentPipelineCount = useMemo(
    () => (inv?.rows ? inv.rows.filter((r) => r.present).length : 0),
    [inv?.rows],
  );
  const readings = runtimeReadings(result, target, now, {appliedAt, inventory:inv});
  const liveProcess = !probeError && readings.matched;
  const moduleIndex = useMemo(() => runtimeModuleIndex(liveProcess ? result?.modules : undefined, dir, inv, target),
    [liveProcess, result?.modules, dir, inv, target]);
  const capture = (at: number) => runtimeSnapshot({runtime:result, target, now:at, modules:moduleIndex.files, status, appliedAt, inventory:inv});
  const current = liveProcess ? capture(now) : null;
  function freeze() {
    const next = capture(Date.now());
    if (next) onSnapshot(next);
  }
  function isLoadedFile(row: Inventory["rows"][number]) {
    return moduleIndex.paths.has(inventoryPath(dir, row));
  }
  const filteredModules = useMemo(() => {
    const list = result?.modules || [];
    const q = moduleQuery.trim().toLowerCase();
    return list.filter((m) => {
      if (graphicsOnly && !GRAPHICS_MODULE_RE.test(m.name || baseName({rel: m.path}))) return false;
      if (q && !(m.path || "").toLowerCase().includes(q) && !(m.name || "").toLowerCase().includes(q)) return false;
      return true;
    });
  }, [result?.modules, moduleQuery, graphicsOnly]);
  const mfgHeading = t(usesFramePanel(status?.graphicsRoute?.route) ? "DLSS-G 运行诊断" : "DLSS-G / 多帧生成");
  const isFilteringModules = Boolean(moduleQuery.trim() || graphicsOnly);
  const modulesCopied = copiedKey === "modules";
  return (
    <div className="tab-panel-body" data-runtime-ready={settled || undefined}>
      <div className="section-toolbar">
        <h2>{t("运行时检测")}</h2>
        <div className="inline-actions">
          <button type="button" onClick={freeze} disabled={!current || busy}
            title={t(current ? "保存当前检测值，刷新时继续对比" : "等待目标游戏运行后再冻结快照")}>
            <Camera size={15} aria-hidden="true" />{t(frozen ? "更新快照" : "冻结快照")}
          </button>
          {frozen && <button type="button" onClick={() => onSnapshot(null)}>{t("解除快照")}</button>}
          <button disabled={busy} onClick={refresh}>
            <RefreshCw size={16} className={busy ? "refresh-spinning" : undefined} />
            {t(busy ? "检测中…" : "立即检测")}
          </button>
          <label className="check-label">
            <Switch
              checked={auto}
              onChange={onAutoChange}
            />
            {t("自动刷新")}
          </label>
          {auto && (
            <span className="runtime-poll-pill" data-running={liveProcess || undefined}>
              <i aria-hidden="true" />
              {result?.processState === "stopped" ? t("待机 · 每 20 秒") : t("每 5 秒")}
            </span>
          )}
        </div>
      </div>
      {probeError && (
        <p className="error" role="status">
          {probeError}{" "}
          <button type="button" disabled={busy} onClick={refresh}>{t("重试")}</button>
        </p>
      )}
      {result && !probeError && (
        <>
          {result.process?.exe && <p className="runtime-exe-banner">{t(liveProcess ? "运行中的程序" : "可执行文件")} · <span className="path">{result.process.exe}</span></p>}
          {readings.other && <p className="runtime-exe-banner">{t("检测目标")} · <span className="path">{target}</span></p>}
          {result.processState === "running" && (
            <Facts className="diag-specs runtime-process" rows={[
              ["进程 ID", result.process?.pid ?? "—", true],
              ["目标架构", architecture],
              ["检测时间", sampleTime(result.checkedAt)],
              ["进程匹配", t(!readings.fresh ? "运行记录已过期" : readings.matched ? "目标进程匹配" : "目标进程未匹配"), false, readings.matched ? "ok" : "muted"],
            ]} />
          )}
          {result.processState === "stopped" ? (
            <section data-verification-target="output" className="runtime-offline-card" aria-label={t("运行时检测")}>
              <div className="runtime-offline-head">
                <strong className="runtime-state-pill" data-tone="muted">{t(readings.fresh ? "游戏未运行" : "运行记录已过期")}</strong>
                <span className="runtime-offline-targets">{t("DLSS 神经渲染")} · {mfgHeading}</span>
                {routeLabel && <span className="diag-context-chip">{t("当前路线")} · <strong>{routeLabel}</strong></span>}
                {pendingRouteLabel && <span className="diag-context-chip">{t("待应用方案")} · <strong>{pendingRouteLabel}</strong></span>}
              </div>
              <p>{t("启动游戏并进入实际渲染场景后，此处将实时采集 DLSS 神经渲染与多帧生成遥测。")}</p>
            </section>
          ) : (
            <RuntimeTelemetry result={result} mfgHeading={mfgHeading} readings={readings} current={current}
              now={now} status={status} pendingMode={pendingMode} copiedKey={copiedKey} copySnippet={copySnippet} />
          )}
          {readings.matched && readings.overlays && <RuntimeOverlayEvidence overlays={readings.overlays} />}
          <p className="muted runtime-checked-note">
            <span>
              {t("检测于 {0}", [new Date(result.checkedAt).toLocaleTimeString(locale())])}
            </span>
            {" · "}
            {t("DLL 加载不代表渲染已生效。")}
            {readings.fps && <span>{t("输出比取自插件帧率采样，未测量显示器呈现帧率或输入延迟。")}</span>}
          </p>
        </>
      )}
      {status?.launcherProtected && standaloneNeural && (
        <StandaloneRuntimeReadback
          profile={standaloneNeural}
          runtime={result}
          readings={readings}
          probeError={probeError}
        />
      )}
      {frozen && <RuntimeComparison frozen={frozen} current={current} pendingMode={pendingMode} />}
      {status?.graphicsRoute && usesFramePanel(status.graphicsRoute.route) && <section className="runtime-block" aria-label={t(frameDiskInfo[status.graphicsRoute.route][0])}>
        <h2>{t(frameDiskInfo[status.graphicsRoute.route][0])}</h2>
        <FrameSettingsReadout installed={status.graphicsRoute}/>
        <p className="footnote">{t(frameDiskInfo[status.graphicsRoute.route][1])}</p>
      </section>}
      {result ? (
        <>
          {pipelineGroups.length ? (
            <details className="advanced">
              <summary>
                <ChevronRight size={16} />
                <span>{t("管线组件")}</span>
                <small>
                  {t("已检测 {0} 个文件", [presentPipelineCount])}
                  {moduleIndex.paths.size > 0 && ` · ${t("实载联动已启用")}`}
                </small>
              </summary>
              <div className="pipeline-grid">
                {pipelineGroups.map(({ label, present }) => {
                  const loadedCount = present.filter(isLoadedFile).length;
                  return (
                    <div className="pipeline-row" key={label} data-empty={!present.length || undefined}>
                      <div className="pipeline-head">
                        <strong>{t(label)}</strong>
                        <span className={present.length ? "positive" : "muted"}>
                          {t("已检测 {0} 个文件", [present.length])}
                          {loadedCount > 0 ? ` · ${t("已加载 {0}", [loadedCount])}` : ""}
                        </span>
                      </div>
                      {present.length ? (
                        <div className="pipeline-chips">
                          {present.map((r) => {
                            const name = baseName(r);
                            const isLoaded = isLoadedFile(r);
                            return (
                              <span
                                className="pipeline-file-chip"
                                key={r.rel || name}
                                data-loaded={isLoaded || undefined}
                                title={isLoaded ? t("已加载到当前游戏进程") : r.rel || name}
                              >
                                {isLoaded && <i aria-hidden="true" />}
                                <span data-copyable>{name}</span>
                                {!isLoaded && moduleIndex.unverifiedNames.has(gamePathKey(name, dir)) && <small>{t("同名模块 · 路径未确认")}</small>}
                                {r.version && <small data-copyable>{r.version}</small>}
                              </span>
                            );
                          })}
                        </div>
                      ) : (
                        <small>{t("未部署")}</small>
                      )}
                    </div>
                  );
                })}
              </div>
              <p className="footnote">
                {t(
                  "这里反映磁盘上的文件；游戏运行时会与进程已加载模块交叉标记。Streamline 由游戏自带时以游戏目录版本为准。",
                )}
              </p>
            </details>
          ) : null}
          {!probeError && !!result.modules?.length && (
            <details data-verification-target="modules" className="advanced runtime-modules-details">
              <summary>
                <ChevronRight size={16} />
                <span>{t("已加载模块")}</span>
                <small>
                  {!liveProcess && <>{t(readings.fresh ? "目标进程未匹配" : "运行记录已过期")} · </>}
                  {isFilteringModules
                    ? t("命中 {0} / {1} 个模块", [filteredModules.length, result.modules.length])
                    : t("{0} 个模块", [result.modules.length])}
                </small>
              </summary>
              <div className="runtime-modules-toolbar">
                <LibrarySearch
                  input={moduleSearchRef}
                  size="sm"
                  label={t("筛选已加载模块")}
                  placeholder={t("筛选模块名称或路径…")}
                  value={moduleQuery}
                  change={setModuleQuery}
                />
                <button
                  type="button"
                  aria-pressed={graphicsOnly}
                  onClick={() => setGraphicsOnly(!graphicsOnly)}
                >
                  {t("仅看图形与注入模块")}
                </button>
                <button
                  type="button"
                  disabled={!filteredModules.length}
                  data-copied={modulesCopied || undefined}
                  onClick={() =>
                    copySnippet(
                      "modules",
                      filteredModules.map((m) => m.path || m.name).join("\n"),
                      t("已复制模块列表"),
                    )
                  }
                >
                  {modulesCopied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                  {t(modulesCopied ? "已复制" : "复制列表")}
                </button>
              </div>
              <div className="runtime-modules-list">
                {filteredModules.length ? (
                  filteredModules.map((m) => {
                    const [dirPart, filePart] = splitModulePath(m.path || m.name);
                    return (
                      <p className="path" key={m.path || m.name}>
                        {dirPart && <span className="module-dir">{dirPart}</span>}
                        <strong className="module-name">{filePart}</strong>
                      </p>
                    );
                  })
                ) : (
                  <p className="muted">{t("没有匹配的已加载模块。")}</p>
                )}
              </div>
            </details>
          )}
        </>
      ) : (
        <Empty>
          {busy
            ? t("正在检查游戏进程和运行日志…")
            : <>{t("暂无本次检测结果，请重试。")} <button onClick={refresh}>{t("重试")}</button></>}
        </Empty>
      )}
    </div>
  );
}
