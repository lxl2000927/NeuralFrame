import { t, dateTime, locale } from "../i18n";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Copy,
  FolderOpen,
  Trash2,
  ChevronRight,
} from "lucide-react";
import { getBridge } from "../bridge";
import { useWindowReturn } from "../useWindowReturn";
import { Empty, Loading, PathText, RecordSummary, Select } from "../components";
import { LibrarySearch } from "../GlassControls";
import { errorText, frameRouteLabels, gamePathKey, profiles, resourcePresets } from "../domain";
import type { Game, HistoryRow, MessageFn } from "../types";

const actionNames: Record<string, string> = {
  install: "安装 / 更新",
  restore: "恢复原始文件",
  recovery: "故障恢复",
  "component-update": "组件版本更新",
  "component-rollback": "组件版本回滚",
  add: "新增",
  replace: "替换",
  remove: "删除",
};
function changeSummary(row: HistoryRow) {
  if (row.action === "component-rollback") return t("回滚 {0} 个文件", [row.replaced]);
  if (row.action === "component-update") return t("更新 {0} 个文件", [row.replaced]);
  return t(row.action === "restore" ? "恢复 {0} 个 · 移除 {1} 个" : "替换 {0} 个 · 新增 {1} 个", [row.replaced, row.added]);
}
const routeNames: Record<string, string> = {
  "component-library": "组件库",
  native: "原生 DLSS",
  feeder: "Feeder",
  renodx: "RenoDX",
  optiscaler: "OptiScaler",
  encore:"RTX Encore", anr:"ANR FG", "anr-addon":"ANR FG · OptiScaler Add-on",
  ...frameRouteLabels,
  sm86:"Dlssg_for_sm86", "sm86-delta":"Dlssg_for_sm86 · 三角洲 / 迈尔斯", hud:"F7 性能监控",
};
function historyRoute(row: HistoryRow) {
  return [t(routeNames[row.route || ""] || row.route), row.api].filter(Boolean).join(" · ");
}
function summaryField(value?: string) {
  const text = value?.replace(/[\r\n\u2028\u2029]+/g, " ").trim() || "";
  // Imported histories can contain paths even in the title, route and API.
  return /(?:[a-z]:\/|\\|file:|:\/\/|(?:^|[^\p{L}\p{N}_.-])\/(?=\S)|\/[^\s/]+\/)/iu.test(text) ? "" : text;
}
function formatHistoryRows(list: HistoryRow[], includePaths: boolean) {
  return list.map(row => {
    const title = includePaths ? row.name || row.dir : summaryField(row.name) || t("未知游戏");
    const action = t(actionNames[row.action] || row.action);
    const route = includePaths ? historyRoute(row) : [
      summaryField(t(routeNames[row.route || ""] || row.route)), summaryField(row.api),
    ].filter(Boolean).join(" · ");
    const file = includePaths ? row.exe : summaryField(row.exe?.split(/[\\/]/).at(-1));
    return [
      `[${dateTime(row.date)}] ${includePaths ? action : summaryField(action) || t("未记录")} · ${title}`,
      includePaths && row.dir, file, route, changeSummary(row),
    ].filter(Boolean).join("\n");
  }).join("\n\n");
}
const configurationNames: Record<string, string> = {
  resourcePreset: "渲染资源开销",
  hardwareProfile: "硬件档位",
  neuralMode: "神经渲染",
  neuralModelId: "神经渲染模型",
  mfgMode: "补帧倍率",
  neuralRuntimeStack: "神经渲染底层运行库",
  mfgRuntimeStack: "补帧底层运行库",
  qualityGuardMode: "帧生成输入源策略",
};
function configurationValue(key: string, value: string | null) {
  if (!value) return "—";
  if (key === "qualityGuardMode") {
    if (value === "2") return t("HDR UI 保护 · QualityGuardMode 2");
    if (value === "0") return t("原生输入 · QualityGuardMode 0");
  }
  if (key === "resourcePreset")
    return t(resourcePresets.find(([id]) => id === value)?.[1] || value);
  if (key === "hardwareProfile")
    return t(profiles.find(([id]) => id === value)?.[1] || value);
  if (key === "mfgMode")
    return value === "off" ? t("关闭") : value.replace(/^x(\d+)$/, "$1×");
  if (key === "neuralMode")
    return t(
      (
        {
          off: "关闭",
          legacy: "启用（旧版模型）",
          latest_compatible: "启用",
        } as Record<string, string>
      )[value] || value,
    );
  return value;
}

const HistoryEntry = memo(function HistoryEntry({
  row,
  expanded,
  onToggle,
  matchedDir,
  onOpenGame,
  message,
}: {
  row: HistoryRow;
  expanded: boolean;
  onToggle: (id:string, open:boolean) => void;
  matchedDir?: string;
  onOpenGame?: (dir: string) => void;
  message: MessageFn;
}) {
  const changes = changeSummary(row);
  const preview = [historyRoute(row), changes].filter(Boolean).join(" · ");
  const actionTone = row.action === "install" ? "ok"
    : row.action === "component-update" ? "neural"
    : row.action === "component-rollback" || row.action === "recovery" ? "warn"
    : row.action === "restore" ? "muted" : undefined;

  return (
    <details
      className="history-entry"
      open={expanded}
      onToggle={(event) => onToggle(row.id, event.currentTarget.open)}
    >
      <RecordSummary>
        <ChevronRight size={15} aria-hidden="true" />
        <strong className="history-name" title={row.name || row.dir}>{row.name || row.dir}</strong>
        <span className="history-preview" title={preview}>{preview}</span>
        <time dateTime={row.date}>{dateTime(row.date)}</time>
        <span className="history-action" data-tone={actionTone}>
          {t(actionNames[row.action] || row.action)}
        </span>
      </RecordSummary>
      {expanded && (
        <div className="history-body">
          <dl className="history-metadata">
            <dt>{t("文件变更")}</dt>
            <dd>{changes}</dd>
            <dt>{t("游戏目录")}</dt>
            <dd data-copyable>{row.dir}</dd>
            <dt>{t("目标程序")}</dt>
            <dd data-copyable={!!row.exe}>{row.exe ? <PathText value={row.exe} /> : t("未记录")}</dd>
            <dt>{t(row.action.startsWith("component-") ? "操作方式" : "安装方式")}</dt>
            <dd>
              {t(routeNames[row.route || ""] || row.route || t("未记录"))}
            </dd>
            <dt>{t("图形 API")}</dt>
            <dd>{row.api || t("未记录")}</dd>
            <dt>{t("记录来源")}</dt>
            <dd>
              {row.imported ? t("从旧备份导入的快照") : t("管理器操作记录")}
            </dd>
            {row.configuration &&
              Object.entries(row.configuration)
                .filter(([, v]) => v)
                .map(([key, value]) => (
                  <div className="history-config-row" key={key}>
                    <dt>{t(configurationNames[key] || key)}</dt>
                    <dd data-copyable>{configurationValue(key, value)}</dd>
                  </div>
                ))}
          </dl>
          {row.files?.length ? (
            <div className="table-wrap">
              <table className="history-table">
                <thead>
                  <tr>
                    <th>{t("文件")}</th>
                    <th>{t("操作")}</th>
                    <th>{t(row.action === "install" ? "备份版本 → 目标版本" : "变更前 → 变更后")}</th>
                  </tr>
                </thead>
                <tbody>
                  {row.files.map((f, i) => (
                    <tr key={i}>
                      <td className="path"><PathText value={f.rel} /></td>
                      <td>{t(actionNames[f.action] || f.action)}</td>
                      <td>
                        <span title={f.beforeHash} data-copyable={!!(f.before || f.beforeHash)}>{f.before || (f.beforeHash ? `SHA-256 ${f.beforeHash.slice(0, 12)}` : "—")}</span>
                        {" → "}
                        <span title={f.afterHash} data-copyable={!!(f.after || f.afterHash)}>{f.after || (f.afterHash ? `SHA-256 ${f.afterHash.slice(0, 12)}` : "—")}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">
              {t("旧记录未保存逐文件明细，只能显示当时记录的数量。")}
            </p>
          )}
          <div className="inline-actions">
            {matchedDir && onOpenGame ? (
              <button
                type="button"
                onClick={() => onOpenGame(matchedDir)}
              >
                <ArrowRight size={16} />
                {t("前往游戏配置")}
              </button>
            ) : null}
            <button
              onClick={() => {
                void getBridge()
                  .open(row.dir)
                  .then((error) => {
                    if (error) message(String(error), "error");
                  })
                  .catch((e) => message(errorText(e), "error"));
              }}
            >
              <FolderOpen size={16} />
              {t("打开游戏目录")}
            </button>
            <button
              onClick={() => {
                void getBridge()
                  .copyText(JSON.stringify(row, null, 2))
                  .then(ok => message(t(ok ? "记录已复制。" : "复制失败"), ok ? "ok" : "error"))
                  .catch((e) => message(errorText(e), "error"));
              }}
            >
              <Copy size={16} />
              {t("复制完整记录")}
            </button>
          </div>
        </div>
      )}
    </details>
  );
});

export function History({
  message,
  ask,
  games,
  onOpenGame,
  active = true,
  refreshToken = 0,
}: {
  message: MessageFn;
  ask: (title: string, body: string, confirm?: string) => Promise<boolean>;
  games?: Game[];
  onOpenGame?: (dir: string) => void;
  active?: boolean;
  refreshToken?: number;
}) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null),
    [error, setError] = useState(""),
    [query, setQuery] = useState(""),
    [action, setAction] = useState("");
  const request = useRef(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const [expandedIds,setExpandedIds] = useState<Set<string>>(() => new Set());
  const onToggle = useCallback((id:string, open:boolean) => {
    setExpandedIds(previous => {
      if (previous.has(id) === open) return previous;
      const next = new Set(previous);
      if (open) next.add(id); else next.delete(id);
      return next;
    });
  }, []);
  const [warning,setWarning] = useState(false);
  const returnRevision = useWindowReturn(active);
  const load = useCallback(async () => {
    const revision = ++request.current;
    try {
      const result = await getBridge().history();
      if (revision !== request.current) return;
      setRows(result.rows);
      setExpandedIds(previous => {
        if (!previous.size) return previous;
        const kept = new Set(result.rows.filter(row => previous.has(row.id)).map(row => row.id));
        return kept.size === previous.size ? previous : kept;
      });
      setError("");
      setWarning(!!result.warning);
    } catch (e) {
      if (revision !== request.current) return;
      setRows(null);
      setWarning(false);
      setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    if (active) void load();
    return () => { ++request.current; };
  }, [active, refreshToken, returnRevision, load]);

  const gamesByDir = useMemo(() => {
    const index = new Map<string, string>();
    if (games) {
      for (const game of games) index.set(gamePathKey(game.dir), game.dir);
    }
    return index;
  }, [games]);

  const language = locale();
  const search = query.trim().toLowerCase();
  const isFiltered = Boolean(search || action);
  const searchIndex = useMemo(() => rows?.map(row => ({
    row, text:[row.name, row.dir, row.exe, historyRoute(row)].join(" ").toLowerCase(),
  })), [rows, language]);
  const filtered = useMemo(() => !isFiltered ? rows : searchIndex?.filter(({row,text}) =>
    (!action || row.action === action) && (!search || text.includes(search)),
  ).map(item => item.row), [rows, searchIndex, isFiltered, action, search]);

  const copyHistory = async (includePaths: boolean) => {
    const entries = includePaths ? rows : filtered;
    if (!entries?.length) return;
    try {
      const ok = await getBridge().copyText(formatHistoryRows(entries, includePaths));
      if (!ok) return message(t("复制失败"), "error");
      message(includePaths ? t("历史记录已复制") : t("已复制 {0} 条摘要，已隐去绝对路径。", [entries.length]), "ok");
    } catch (e) { message(errorText(e), "error"); }
  };

  return (
    <div className="page-scroll history-page">
      <div className="section-toolbar">
        <div>
          <p className="muted">{t("查看组件变更、安装配置与恢复记录。")}</p>
        </div>
        <div className="inline-actions">
          {isFiltered && <button
            disabled={!filtered?.length}
            data-tooltip={t("复制当前筛选结果的摘要，隐去绝对路径")}
            onClick={() => void copyHistory(false)}
          >
            <Copy size={16} />{t("复制筛选结果（{0}）", [filtered?.length || 0])}
          </button>}
          <button disabled={!rows?.length} data-tooltip={t("包含全部记录及文件路径")} onClick={() => void copyHistory(true)}>
            <Copy size={16} />{t("复制全部历史")}
          </button>

          <button
            className="danger"
            disabled={!rows?.length && !warning}
            onClick={() => {
              void (async () => {
                if (
                  !(await ask(
                    t("清除操作历史"),
                    t(
                      "只清除历史列表，游戏文件、原始备份和版本锁定记录会保留。",
                    ),
                    t("清除历史"),
                  ))
                )
                  return;
                try {
                  const r = await getBridge().clearHistory();
                  if (!r.ok) throw Error(r.message || t("清除失败"));
                  await load();
                  message(t("已清除操作历史"), "ok");
                } catch (e) {
                  message(errorText(e), "error");
                }
              })();
            }}
          >
            <Trash2 size={16} aria-hidden="true" />
            {t("清除历史")}
          </button>
        </div>
      </div>
      <div className="history-filters">
        <LibrarySearch
          input={searchInput}
          size="md"
          inputType="text"
          label={t("搜索历史")}
          placeholder={t("搜索游戏、目录、程序、路线或 API…")}
          value={query}
          change={setQuery}
        />
        <Select
          label={t("历史操作类型")}
          value={action}
          onChange={setAction}
          options={[
            ["", t("全部操作")],
            ["install", t("安装 / 更新")],
            ["component-update", t("组件版本更新")],
            ["component-rollback", t("组件版本回滚")],
            ["restore", t("恢复原始文件")],
            ["recovery", t("故障恢复")],
          ]}
        />
        {rows && (
          <small className="history-count">
            {t("{0} 条记录", [filtered?.length || 0])}
          </small>
        )}
      </div>
      {error && <p className="error" role="alert">{t(error)} <button type="button" onClick={() => void load()}>{t("重试")}</button></p>}
      {warning && <p className="error" role="alert">{t("部分历史记录无法读取。")}</p>}
      {!rows ? (
        !error && <Loading skeleton="rows" />
      ) : !filtered?.length ? (
        <Empty>
          <p>{rows.length ? t("没有匹配的记录。") : t("暂无操作记录。")}</p>
          {rows.length > 0 && (query || action) && (
            <button type="button" onClick={() => { setQuery(""); setAction(""); searchInput.current?.focus(); }}>
              {t("清空筛选")}
            </button>
          )}
        </Empty>
      ) : (
        <div className="history-list">
          {filtered.map((r) => (
            <HistoryEntry
              key={language + r.id}
              row={r}
              expanded={expandedIds.has(r.id)}
              onToggle={onToggle}
              matchedDir={gamesByDir.get(gamePathKey(r.dir))}
              onOpenGame={onOpenGame}
              message={message}
            />
          ))}
        </div>
      )}
    </div>
  );
}
