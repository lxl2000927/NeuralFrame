import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { LibrarySearch } from "../GlassControls";
import { SlidersHorizontal, Star, X } from "lucide-react";
import { Artwork, Empty, Select } from "../components";
import { getBridge } from "../bridge";
import { groupByLauncher, launcherLabel } from "../domain";
import { locale, t } from "../i18n";
import type { Game } from "../types";
import { gameMenuEvents, type GameMenuHandler } from "../GameCard";
import * as filters from "../../../src/renderer/game-filters.js";

const all = { api: "all", dlss: "all", addon: "all", favorite: "all" };
const widthKey = "neuralframe.gameListWidth";
const clampWidth = (width: number, { min, max }: { min: number; max: number }) => Math.max(min, Math.min(max, Math.round(width)));
const widthLimits = (list: HTMLElement) => {
  const min = Math.min(180, parseFloat(getComputedStyle(list).getPropertyValue("--game-list-default")) || 290);
  const max = Math.max(min, Math.min(520, Math.floor((list.parentElement?.clientWidth || 0) * 0.45)));
  return { min, max };
};
const apiNames: Record<string, string> = {
  pending: "待扫描",
  unknown: "API 未识别",
  error: "扫描失败",
  "no-graphics-exe": "未识别图形程序",
  "no-exe": "没有可执行文件",
  "renderer-in-dll": "渲染器位于 DLL",
};
const dlssFilterNames: Record<string, string> = {
  ready: "可配置",
  present: "有 DLSS",
  absent: "无 DLSS",
  installed: "已安装",
  upgradable: "可升级",
};

function rowMeta(game: Game, groupedHeader: boolean, bundledDlss: string | null) {
  const scan = game.cached;
  const rawApi = filters.apiKey(game);
  const shortApi = scan?.ok && !apiNames[rawApi]
    ? rawApi.replace(/^DirectX\s+/, "DX")
    : "";
  const deployed = filters.isInstalled(game, bundledDlss);
  const upgradable = filters.hasDlssUpdate(game, bundledDlss);
  const status = deployed
    ? t("已部署")
    : filters.hasDlss(game)
      ? "DLSS"
      : scan && !scan.ok
        ? t(apiNames[rawApi] || "未检测")
        : "";
  const launcher = t(launcherLabel(game.launcher));
  const parts = groupedHeader
    ? [shortApi, status].filter(Boolean)
    : [launcher, shortApi, status].filter(Boolean);
  return {
    subtitle: parts.length ? parts.join(" · ") : launcher,
    deployed,
    upgradable,
  };
}

export function GameBrowser({
  games,
  selected,
  onSelect,
  grouped,
  openMenu,
  dirtyDirs,
  active = true,
  refreshToken = 0,
}: {
  games: Game[];
  selected: string;
  onSelect: (dir: string) => void;
  grouped: boolean;
  openMenu: GameMenuHandler;
  dirtyDirs?: ReadonlySet<string>;
  active?: boolean;
  refreshToken?: number;
}) {
  const [query, setQuery] = useState("");
  const [criteria, setCriteria] = useState(all);
  const [bundledDlss, setBundledDlss] = useState<string | null>(null);
  const needsBundledVersion = games.some(game =>
    Boolean(game.cached?.dlss && (game.cached.managed || game.cached.optiscaler || game.cached.addon)),
  );
  useEffect(() => {
    if (!active || !needsBundledVersion) return;
    let current = true;
    void getBridge().bundledDlssVersion?.().catch(() => null).then(version => {
      if (current) setBundledDlss(version);
    });
    return () => { current = false; };
  }, [active, needsBundledVersion, refreshToken]);
  const asideRef = useRef<HTMLElement>(null);
  const separatorRef = useRef<HTMLDivElement>(null);
  const searchBarRef = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const drag = useRef<{ id: number; startX: number; startWidth: number; pending: number; min: number; max: number } | null>(null);
  const frame = useRef<number | null>(null);
  const displayWidth = (width: number) => {
    asideRef.current?.style.setProperty("--game-list-width", `${width}px`);
    separatorRef.current?.setAttribute("aria-valuenow", String(width));
  };
  useLayoutEffect(() => {
    const list = asideRef.current!;
    const searchBar = searchBarRef.current!;
    const saved = Number(localStorage.getItem(widthKey));
    if (Number.isFinite(saved) && saved >= 150 && saved <= 520) displayWidth(saved);
    const sync = () => {
      if (!list.offsetWidth) return;
      const { min, max } = widthLimits(list);
      list.style.setProperty("--game-search-bar-height", `${searchBar.offsetHeight}px`);
      separatorRef.current?.setAttribute("aria-valuemin", String(min));
      separatorRef.current?.setAttribute("aria-valuemax", String(max));
      separatorRef.current?.setAttribute("aria-valuenow", String(list.offsetWidth));
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(list.parentElement!);
    observer.observe(searchBar, {box: "border-box"});
    return () => {
      observer.disconnect();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, []);
  const [expanded, setExpanded] = useState(false);
  const listScroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (expanded && listScroll.current) listScroll.current.scrollTop = 0;
  }, [expanded]);
  useEffect(() => {
    const row = asideRef.current?.querySelector<HTMLElement>(".game-row.selected");
    row?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const update = (key: keyof typeof all, value: string) =>
    setCriteria((prev) => ({ ...prev, [key]: value }));
  const activeCount = Object.values(criteria).filter((v) => v !== "all").length;
  const activeChips: [keyof typeof all, string][] = [];
  if (criteria.favorite !== "all") {
    activeChips.push(["favorite", t("已收藏")]);
  }
  if (criteria.api !== "all") {
    activeChips.push([
      "api",
      criteria.api === "dx11-dx12" ? "DirectX 11 / 12" : t(apiNames[criteria.api] || criteria.api),
    ]);
  }
  if (criteria.dlss !== "all") {
    activeChips.push([
      "dlss",
      criteria.dlss.startsWith("version:")
        ? "DLSS " + criteria.dlss.slice(8)
        : t(dlssFilterNames[criteria.dlss] || criteria.dlss),
    ]);
  }
  if (criteria.addon !== "all") {
    activeChips.push(["addon", t(criteria.addon === "present" ? "有附加组件" : "无附加组件")]);
  }
  const language = locale();
  const collator = useMemo(
    () => new Intl.Collator(language, { numeric: true }),
    [language],
  );
  const needle = query.normalize("NFKC").trim().toLowerCase();
  const visible = useMemo(() => games.filter(game =>
    filters.matches(game, criteria, bundledDlss) &&
    filters.matchesQuery(game, needle, t(launcherLabel(game.launcher))),
  ).sort((a, b) => (Number(Boolean(b.favorite)) - Number(Boolean(a.favorite))) || collator.compare(a.name, b.name)), [games, criteria, bundledDlss, needle, collator]);
  const groups = useMemo(() => groupByLauncher(visible, grouped), [visible, grouped]);
  const counts = useMemo(() => {
    if (!expanded) return null;
    const apis = new Set(["DirectX 12", "DirectX 11", "DirectX 10", "DirectX 9", "DirectX 8", "Vulkan", "OpenGL"]);
    let dx12 = 0, ready = 0, dlss = 0, favorites = 0, upgradable = 0;
    for (const game of games) {
      const api = filters.apiKey(game);
      apis.add(api);
      if (api === "DirectX 12") dx12++;
      if (filters.canInstall(game)) ready++;
      if (filters.hasDlss(game)) dlss++;
      if (game.favorite) favorites++;
      if (filters.hasDlssUpdate(game, bundledDlss)) upgradable++;
    }
    if (criteria.api !== "all" && criteria.api !== "dx11-dx12") apis.add(criteria.api);
    return { apis, dx12, ready, dlss, favorites, upgradable, versions: filters.versions(games) };
  }, [games, expanded, bundledDlss, criteria.api]);
  const chips: [keyof typeof all, string, string][] = counts ? [
    ...(counts.favorites > 0 || criteria.favorite === "only" ? [["favorite", "only", t("已收藏 {0}", [counts.favorites])] as [keyof typeof all, string, string]] : []),
    ...(counts.upgradable > 0 || criteria.dlss === "upgradable" ? [["dlss", "upgradable", t("可升级 {0}", [counts.upgradable])] as [keyof typeof all, string, string]] : []),
    ["api", "DirectX 12", `DirectX 12 · ${counts.dx12}`],
    ["dlss", "ready", t("可配置 {0}", [counts.ready])],
    ["dlss", "present", t("有 DLSS {0}", [counts.dlss])],
  ] : [];
  const resize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current || !asideRef.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const startWidth = asideRef.current.offsetWidth;
    drag.current = { id: event.pointerId, startX: event.clientX, startWidth, pending: startWidth, ...widthLimits(asideRef.current) };
  };
  const moveResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (current?.id !== event.pointerId) return;
    current.pending = clampWidth(current.startWidth + event.clientX - current.startX, current);
    if (frame.current === null) frame.current = requestAnimationFrame(() => {
      frame.current = null;
      displayWidth(current.pending);
    });
  };
  const finishResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (current?.id !== event.pointerId) return;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    const width = event.type === "pointerup" ? clampWidth(current.startWidth + event.clientX - current.startX, current) : current.pending;
    if (width !== current.startWidth || asideRef.current?.offsetWidth !== width) displayWidth(width);
    if (width !== current.startWidth) localStorage.setItem(widthKey, String(width));
    drag.current = null;
  };
  return (
    <>
    <aside className="game-list" ref={asideRef}>
      <div className="game-list-scroll" ref={listScroll}>
        <div className="game-search-bar" ref={searchBarRef}>
          <div className="game-search glass-search-tools">
            <LibrarySearch input={searchInput} size="md" label={t("搜索游戏")} placeholder={t("搜索游戏…")} value={query} change={setQuery}
              onKeyDown={event => {
                if (event.key !== "ArrowDown" && event.key !== "Enter") return;
                const first = asideRef.current?.querySelector<HTMLButtonElement>(".game-row");
                if (!first) return;
                event.preventDefault();
                first.focus();
                if (event.key === "Enter") first.click();
              }}/>
            <button
              className="game-search-filter"
              aria-label={t("筛选游戏")}
              title={t("筛选游戏")}
              aria-expanded={expanded}
              data-active={activeCount > 0 || undefined}
              aria-controls="game-list-filters"
              onClick={() => setExpanded(!expanded)}
            >
              <SlidersHorizontal size={16} aria-hidden="true" />
              {activeCount > 0 && <span>{activeCount}</span>}
            </button>
          </div>
          {!expanded && activeChips.length > 0 && (
            <div className="game-active-filters">
              {activeChips.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  title={label}
                  aria-label={t("移除筛选：{0}", [label])}
                  onClick={() => update(key, "all")}
                >
                  <span>{label}</span>
                  <X size={12} aria-hidden="true" />
                </button>
              ))}
              <button
                type="button"
                className="game-filter-clear"
                onClick={() => { setQuery(""); setCriteria(all); }}
              >
                {t("清除筛选")}
              </button>
            </div>
          )}
        </div>
        {counts && (
          <div id="game-list-filters" className="game-list-filters">
            <span>{t("渲染 API")}</span>
            <Select
              label={t("渲染 API")}
              value={criteria.api}
              onChange={(v) => update("api", v)}
              options={[
                ["all", t("所有图形 API")],
                ["dx11-dx12", "DirectX 11 / 12"],
                ...Array.from(counts.apis, (api) => [api, t(apiNames[api] || api)]),
              ]}
            />
            <span>{t("DLSS 状态")}</span>
            <Select
              label={t("DLSS 状态")}
              value={criteria.dlss}
              onChange={(v) => update("dlss", v)}
              options={[
                ["all", t("全部状态")],
                ["ready", t("可配置")],
                ["present", t("有 DLSS")],
                ["absent", t("无 DLSS")],
                ["installed", t("已安装")],
                ...(counts.upgradable > 0 || criteria.dlss === "upgradable" ? [["upgradable", t("可升级")]] : []),
                ...counts.versions.map((v) => ["version:" + v, "DLSS " + v]),
                ...(criteria.dlss.startsWith("version:") && !counts.versions.includes(criteria.dlss.slice(8))
                  ? [[criteria.dlss, "DLSS " + criteria.dlss.slice(8)]] : []),
              ]}
            />
            <span>{t("附加组件")}</span>
            <Select
              label={t("附加组件筛选")}
              value={criteria.addon}
              onChange={(v) => update("addon", v)}
              options={[
                ["all", t("全部状态")],
                ["present", t("有附加组件")],
                ["absent", t("无附加组件")],
              ]}
            />
            <div className="quick-filters">
              {chips.map(([key, value, label]) => (
                <button
                  key={`${key}-${value}`}
                  aria-pressed={criteria[key] === value}
                  onClick={() =>
                    update(key, criteria[key] === value ? "all" : value)
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              disabled={!query && !activeCount}
              onClick={() => {
                setQuery("");
                setCriteria(all);
              }}
            >
              {t("清除筛选")}
            </button>
          </div>
        )}
        {groups.map(({ name, games: list }) => {
          const readyInGroup = name ? list.filter(filters.canInstall).length : 0;
          return (
          <div key={name}>
            {name && (
              <h3 className="game-group-name">
                <span>
                  {t(launcherLabel(name))} · {list.length}
                </span>
                {readyInGroup > 0 && (
                  <small className="game-group-ready">
                    {t("{0} 可配置", [readyInGroup])}
                  </small>
                )}
              </h3>
            )}
            {list.map((game) => {
              const menuHandlers = gameMenuEvents(game, openMenu);
              const { subtitle, deployed, upgradable } = rowMeta(game, Boolean(name), bundledDlss);
              const dirty = Boolean(dirtyDirs?.has(game.dir));
              return (
                <button
                  key={game.key}
                  onContextMenu={menuHandlers.onContextMenu}
                  onKeyDown={(e) => {
                    menuHandlers.onKeyDown(e);
                    if (e.defaultPrevented) return;
                    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
                    const rows = Array.from(asideRef.current?.querySelectorAll<HTMLButtonElement>(".game-row") || []);
                    const current = rows.indexOf(e.currentTarget);
                    if (current < 0 || rows.length < 2) return;
                    e.preventDefault();
                    const nextIndex = e.key === "Home"
                      ? 0
                      : e.key === "End"
                        ? rows.length - 1
                        : Math.max(0, Math.min(rows.length - 1, current + (e.key === "ArrowDown" ? 1 : -1)));
                    const target = rows[nextIndex];
                    if (target && target !== e.currentTarget) {
                      target.focus();
                      target.scrollIntoView({ block: "nearest" });
                      target.click();
                    }
                  }}
                  className={`game-row ${game.dir === selected ? "selected" : ""}`}
                  aria-pressed={game.dir === selected}
                  onClick={() => onSelect(game.dir)}
                >
                  <Artwork game={game} />
                  <span className="game-row-copy">
                    <strong>
                      {game.favorite && <Star size={12} className="game-row-star" aria-hidden="true" />}
                      {game.name}
                    </strong>
                    <small data-deployed={deployed || undefined}>
                      {subtitle}
                    </small>
                  </span>
                  {upgradable && !dirty && (
                    <i
                      className="game-row-update"
                      aria-hidden="true"
                      title={t("DLSS 运行库有更新版本（{0} → {1}）", [
                        game.cached?.dlss || "—",
                        bundledDlss || "—",
                      ])}
                    />
                  )}
                  {dirty && (
                    <i
                      className="game-row-dirty"
                      title={t("有待应用的修改")}
                      aria-label={t("有待应用的修改")}
                    />
                  )}
                </button>
              );
            })}
          </div>
          );
        })}
        {!visible.length && (
          <Empty>
            {t(games.length ? "没有匹配的游戏" : "添加游戏或扫描游戏目录")}
            {games.length > 0 && !expanded && !activeChips.length && query && (
              <div className="inline-actions">
                <button type="button" onClick={() => { setQuery(""); setCriteria(all); }}>
                  {t("清除筛选")}
                </button>
              </div>
            )}
          </Empty>
        )}
      </div>
      <div className="list-count" role="status">
        {t("显示 {0} / {1}", [visible.length, games.length])}
      </div>
    </aside>
    <div className="game-list-resizer" ref={separatorRef} role="separator" aria-label={t("调整游戏列表宽度")} aria-orientation="vertical" aria-valuemin={180} aria-valuemax={520} tabIndex={0}
      onPointerDown={resize} onPointerMove={moveResize} onPointerUp={finishResize} onPointerCancel={finishResize}
      onKeyDown={event => {
        if (!asideRef.current || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        const width = clampWidth(asideRef.current.offsetWidth + (event.key === "ArrowRight" ? 16 : -16), widthLimits(asideRef.current));
        displayWidth(width);
        localStorage.setItem(widthKey, String(width));
      }} />
    </>
  );
}
