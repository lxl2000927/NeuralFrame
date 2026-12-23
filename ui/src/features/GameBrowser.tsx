import { memo, useCallback, useEffect, type RefObject, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { animateMotion } from "../motion";
import { slideDuration } from "../motionTiming";
import { useListMotion } from "../useListMotion";
import { LibrarySearch } from "../GlassControls";
import { ArrowUpCircle, FolderPlus, Plus, ScanSearch, SlidersHorizontal, Star, X } from "lucide-react";
import { Artwork, Empty, Select } from "../components";
import { getBridge } from "../bridge";
import { displayGameName, groupByLauncher, launcherLabel } from "../domain";
import { locale, t } from "../i18n";
import { onWindowVisibility, windowHidden } from "../windowVisibility";
import { readStorage, writeStorage } from "../storage.ts";
import type { Game } from "../types";
import { gameMenuEvents, type GameMenuHandler } from "../GameCard";
import * as filters from "../../../src/shared/game-filters.js";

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

// A draft or selection only affects the corresponding rows. Language is a
// prop because localized labels are read through the shared translation table.
const GameRow = memo(function GameRow({game, selected, selectedRow, dirty, grouped, bundledDlss, language, matchedExe, menu, onSelect}: {
  game: Game;
  selected: boolean;
  selectedRow?: RefObject<HTMLButtonElement | null>;
  dirty: boolean;
  grouped: boolean;
  bundledDlss: string | null;
  language: string;
  matchedExe?: string;
  menu: RefObject<GameMenuHandler>;
  onSelect: (dir: string) => void;
}) {
  const menuHandlers = gameMenuEvents(game, (item, position) => menu.current(item, position));
  const { subtitle, deployed, upgradable } = rowMeta(game, grouped, bundledDlss);
  return (
    <button
      ref={selectedRow}
      onContextMenu={menuHandlers.onContextMenu}
      onKeyDown={(e) => {
        menuHandlers.onKeyDown(e);
        if (e.defaultPrevented) return;
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
        const rows = Array.from(e.currentTarget.closest(".game-list")?.querySelectorAll<HTMLButtonElement>(".game-row") || []);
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
          target.focus({ preventScroll: true });
          // A changed selection is revealed by the shared layout effect.
          if (target.getAttribute("aria-pressed") === "true") target.scrollIntoView({ block: "nearest" });
          else target.click();
        }
      }}
      className={`game-row ${selected ? "selected" : ""}`}
      aria-pressed={selected}
      onClick={() => onSelect(game.dir)}
    >
      <Artwork game={game} />
      <span className="game-row-copy">
        <strong title={game.name}>
          {game.favorite && <Star size={12} className="game-row-star" aria-hidden="true" />}
          {displayGameName(game, language)}
        </strong>
        <small data-deployed={deployed || undefined} title={matchedExe}>
          {matchedExe ? matchedExe + " · " + subtitle : subtitle}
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
});

export type GameLibraryActions = {
  busy: boolean;
  loading: boolean;
  managedUpdateCount: number | null;
  onAddGame: () => void;
  onAddFolder: () => void;
  onBatchScan: () => void;
  onManagedUpdates: () => void;
};

export function GameBrowser({
  games,
  selected,
  onSelect,
  grouped,
  openMenu,
  dirtyDirs,
  active = true,
  refreshToken = 0,
  libraryActions,
}: {
  games: Game[];
  selected: string;
  onSelect: (dir: string) => void;
  grouped: boolean;
  openMenu: GameMenuHandler;
  dirtyDirs?: ReadonlySet<string>;
  active?: boolean;
  refreshToken?: number;
  libraryActions?: GameLibraryActions;
}) {
  const menu = useRef(openMenu);
  useLayoutEffect(() => { menu.current = openMenu; }, [openMenu]);
  const [query, setQuery] = useState("");
  const [criteria, setCriteria] = useState(all);
  const [bundledDlss, setBundledDlss] = useState<string | null>(null);
  const needsBundledVersion = useMemo(() => games.some(game =>
    Boolean(game.cached?.dlss && (game.cached.managed || game.cached.optiscaler || game.cached.addon)),
  ), [games]);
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
  const drag = useRef<{ id: number; startX: number; startWidth: number; initialStyle: string; pending: number; min: number; max: number } | null>(null);
  const frame = useRef<number | null>(null);
  const displayWidth = useCallback((width: number) => {
    asideRef.current?.style.setProperty("--game-list-width", `${width}px`);
    separatorRef.current?.setAttribute("aria-valuenow", String(width));
  }, []);
  const endResize = useCallback((pointerId?: number, clientX?: number) => {
    const current = drag.current;
    if (!current || (pointerId !== undefined && current.id !== pointerId)) return;
    drag.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    const separator = separatorRef.current;
    if (separator?.hasPointerCapture(current.id)) separator.releasePointerCapture(current.id);
    const width = clientX === undefined ? current.startWidth
      : clampWidth(current.startWidth + clientX - current.startX, current);
    if (width !== current.startWidth) {
      displayWidth(width);
      writeStorage(widthKey, String(width));
    } else {
      // A cancelled first drag must leave the responsive default intact.
      asideRef.current?.style.setProperty("--game-list-width", current.initialStyle);
      separator?.setAttribute("aria-valuenow", String(current.startWidth));
    }
  }, [displayWidth]);
  useLayoutEffect(() => {
    const list = asideRef.current!;
    const searchBar = searchBarRef.current!;
    const saved = Number(readStorage(widthKey));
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
      endResize();
    };
  }, [endResize, displayWidth]);
  useLayoutEffect(() => {
    if (!active) { endResize(); return; }
    const cancel = () => endResize();
    const stop = onWindowVisibility(() => { if (windowHidden()) cancel(); });
    window.addEventListener("blur", cancel);
    window.addEventListener("pagehide", cancel);
    return () => {
      stop();
      window.removeEventListener("blur", cancel);
      window.removeEventListener("pagehide", cancel);
    };
  }, [active, endResize]);
  const [expanded, setExpanded] = useState(false);
  const listScroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (expanded && listScroll.current) listScroll.current.scrollTop = 0;
  }, [expanded]);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const lastRow = useRef<{ row: HTMLElement; offset: number; animation?: Animation }>(undefined);
  useLayoutEffect(() => {
    const row = selectedRow.current;
    const last = lastRow.current;
    const progress = last?.animation?.effect?.getComputedTiming().progress ?? 1;
    last?.animation?.finish();
    lastRow.current = undefined;
    if (!active || !row) return;
    // Reveal the selection before starting the highlight. Scrolling afterwards
    // forces Chromium to resolve the new animation styles a second time.
    row.scrollIntoView({ block: "nearest" });
    const offset = last?.row.isConnected && last.row !== row
      ? last.row.offsetTop - row.offsetTop + last.offset * (1 - progress) : 0;
    // A decorative pseudo-element travels behind the rows. Never move the buttons
    // or create a WebGL texture covering a potentially very long game list.
    const animation = offset && Math.abs(offset) < (listScroll.current?.clientHeight || 0)
      ? animateMotion(row, [{ transform: `translateY(${offset}px)` }, { transform: "translateY(0)" }],
        { pseudoElement: "::before", duration: slideDuration(offset) }) : undefined;
    lastRow.current = { row, offset, animation };
  }, [selected, active]);
  const update = useCallback((key: keyof typeof all, value: string) =>
    setCriteria((prev) => ({ ...prev, [key]: value })), []);
  const language = locale();
  const activeCount = Object.values(criteria).filter((v) => v !== "all").length;
  const activeChips = useMemo(() => {
    const list: [keyof typeof all, string][] = [];
    if (criteria.favorite !== "all") {
      list.push(["favorite", t("已收藏")]);
    }
    if (criteria.api !== "all") {
      list.push([
        "api",
        criteria.api === "dx11-dx12" ? "DirectX 11 / 12" : t(apiNames[criteria.api] || criteria.api),
      ]);
    }
    if (criteria.dlss !== "all") {
      list.push([
        "dlss",
        criteria.dlss.startsWith("version:")
          ? "DLSS " + criteria.dlss.slice(8)
          : t(dlssFilterNames[criteria.dlss] || criteria.dlss),
      ]);
    }
    if (criteria.addon !== "all") {
      list.push(["addon", t(criteria.addon === "present" ? "有附加组件" : "无附加组件")]);
    }
    return list;
  }, [criteria, language]);
  const collator = useMemo(
    () => new Intl.Collator(language, { numeric: true }),
    [language],
  );
  const needle = query.normalize("NFKC").trim().toLowerCase();
  const visible = useMemo(() => games.filter(game =>
    filters.matches(game, criteria, bundledDlss) &&
    filters.matchesQuery(game, needle, t(launcherLabel(game.launcher))),
  ).sort((a, b) => (Number(Boolean(b.favorite)) - Number(Boolean(a.favorite))) ||
    collator.compare(displayGameName(a,language),displayGameName(b,language))), [games, criteria, bundledDlss, needle, collator, language]);
  const groups = useMemo(() => groupByLauncher(visible, grouped).map(group => ({
    ...group,
    readyInGroup: group.name ? group.games.filter(filters.canInstall).length : 0,
  })), [visible, grouped]);
  useListMotion(listScroll, ".game-row", groups, active && visible.length <= 64);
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
  const chips = useMemo<[keyof typeof all, string, string][]>(() => counts ? [
    ...(counts.favorites > 0 || criteria.favorite === "only" ? [["favorite", "only", t("已收藏 {0}", [counts.favorites])] as [keyof typeof all, string, string]] : []),
    ...(counts.upgradable > 0 || criteria.dlss === "upgradable" ? [["dlss", "upgradable", t("可升级 {0}", [counts.upgradable])] as [keyof typeof all, string, string]] : []),
    ["api", "DirectX 12", `DirectX 12 · ${counts.dx12}`],
    ["dlss", "ready", t("可配置 {0}", [counts.ready])],
    ["dlss", "present", t("有 DLSS {0}", [counts.dlss])],
  ] : [], [counts, criteria.favorite, criteria.dlss, language]);
  const resize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current || !asideRef.current || !active) return;
    event.preventDefault();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { return; }
    const initialStyle = asideRef.current.style.getPropertyValue("--game-list-width");
    const startWidth = asideRef.current.offsetWidth;
    drag.current = { id: event.pointerId, startX: event.clientX, startWidth, initialStyle, pending: startWidth, ...widthLimits(asideRef.current) };
  };
  const moveResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (current?.id !== event.pointerId) return;
    current.pending = clampWidth(current.startWidth + event.clientX - current.startX, current);
    if (frame.current === null) frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (drag.current !== current) return;
      displayWidth(current.pending);
    });
  };
  const cancelResize = (event: ReactPointerEvent<HTMLDivElement>) => endResize(event.pointerId);
  return (
    <>
    <aside className="game-list" ref={asideRef}>
      <div className="game-list-scroll" ref={listScroll}>
        <div className="game-search-bar" ref={searchBarRef}>
          <div className="game-search glass-search-tools">
            <LibrarySearch input={searchInput} size="md" label={t("搜索游戏")} placeholder={t("搜索游戏或 EXE 文件名…")} value={query} change={setQuery}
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
              data-tooltip={t("筛选游戏")}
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
        {groups.map(({ name, games: list, readyInGroup }) => (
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
            {list.map(game => {
              const rowBundledDlss = game.cached?.dlss && (game.cached.addon || game.cached.managed || game.cached.optiscaler)
                ? bundledDlss
                : null;
              return <GameRow key={game.key} game={game} grouped={Boolean(name)}
                matchedExe={needle ? filters.matchedExecutable(game, needle) : undefined}
                bundledDlss={rowBundledDlss} language={language} menu={menu} onSelect={onSelect}
                dirty={Boolean(dirtyDirs?.has(game.dir))} selected={game.dir === selected}
                selectedRow={game.dir === selected ? selectedRow : undefined} />;
            })}
          </div>
        ))}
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
      <div className="list-footer">
        <span className="list-count" role="status">
          {t("显示 {0} / {1}", [visible.length, games.length])}
        </span>
        {libraryActions && (
          <div className="game-list-actions">
            <button
              type="button"
              className="icon-button"
              disabled={libraryActions.busy}
              aria-label={t("添加游戏")}
              data-tooltip={t("添加游戏")}
              onClick={libraryActions.onAddGame}
            >
              <Plus size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-button"
              disabled={libraryActions.busy}
              aria-label={t("添加扫描文件夹")}
              data-tooltip={t("添加扫描文件夹")}
              onClick={libraryActions.onAddFolder}
            >
              <FolderPlus size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-button"
              disabled={libraryActions.busy || !games.length}
              aria-label={t("批量扫描")}
              data-tooltip={t("批量扫描")}
              onClick={libraryActions.onBatchScan}
            >
              <ScanSearch size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-button game-list-upgrade"
              disabled={libraryActions.busy || libraryActions.loading}
              aria-label={libraryActions.managedUpdateCount
                ? `${t("升级已部署")} (${libraryActions.managedUpdateCount})`
                : t("升级已部署")}
              data-tooltip={libraryActions.managedUpdateCount
                ? t("上次检查有 {0} 款游戏可升级", [libraryActions.managedUpdateCount])
                : t("升级已部署")}
              onClick={libraryActions.onManagedUpdates}
            >
              <ArrowUpCircle size={15} aria-hidden="true" />
              {!!libraryActions.managedUpdateCount && (
                <span className="managed-count" aria-hidden="true">{libraryActions.managedUpdateCount}</span>
              )}
            </button>
          </div>
        )}
      </div>
    </aside>
    <div className="game-list-resizer" ref={separatorRef} role="separator" aria-label={t("调整游戏列表宽度")} aria-orientation="vertical" aria-valuemin={180} aria-valuemax={520} tabIndex={0}
      onPointerDown={resize} onPointerMove={moveResize} onPointerUp={event => endResize(event.pointerId, event.clientX)} onPointerCancel={cancelResize} onLostPointerCapture={cancelResize}
      onKeyDown={event => {
        if (drag.current || !asideRef.current || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        const width = clampWidth(asideRef.current.offsetWidth + (event.key === "ArrowRight" ? 16 : -16), widthLimits(asideRef.current));
        displayWidth(width);
        writeStorage(widthKey, String(width));
      }} />
    </>
  );
}
