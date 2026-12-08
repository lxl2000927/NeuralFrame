import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowRight, Clock3, FolderOpen, Plus, Star } from "lucide-react";
import { Artwork, Loading } from "../components";
import { GlassButton } from "../liquid-glass/controls";
import { LibrarySearch } from "../GlassControls";
import { SlidingSegments } from "../SlidingSegments";
import { coverTint } from "../coverTint";
import { getBridge } from "../bridge";
import { useWindowReturn } from "../useWindowReturn";
import { errorText, gamePathKey, gameRouteLabels, launcherLabel } from "../domain";
import { dateTime, locale, t } from "../i18n";
import type { Game, MessageFn, RecentGame } from "../types";
import * as filters from "../../../src/renderer/game-filters.js";

function gameTitle(game: Game) {
  const han = /\p{Script=Han}/u;
  return locale() === "zh-CN" && !han.test(game.name)
    ? game.searchAliases?.find(alias => han.test(alias)) || game.name
    : game.name;
}

type Panel = "recent" | "favorites";
const panels = ["recent", "favorites"] as const;
const compactQuery = "(max-width: 1050px)";

export function HomeDashboard({
  games, active, refreshToken, loading, disabled, browse, drop, select, viewAll, message, renderFavorite,
}: {
  games: Game[]; active: boolean; refreshToken: number; loading: boolean; disabled: boolean;
  browse: () => void; drop: (dir: string) => Promise<void>; select: (dir: string) => void;
  viewAll: () => void; message: MessageFn; renderFavorite: (game: Game, title: string) => ReactNode;
}) {
  const [recent, setRecent] = useState<RecentGame[]>([]);
  const [query, setQuery] = useState("");
  const [panel, setPanel] = useState<Panel>("recent");
  const [compact, setCompact] = useState(() => matchMedia(compactQuery).matches);
  const [over, setOver] = useState(false);
  const [heroTint, setHeroTint] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const resultRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const returnRevision = useWindowReturn(active, disabled);
  const onHeroReady = useCallback((image: HTMLImageElement | null) => {
    setHeroTint(image ? coverTint(image) : undefined);
  }, []);
  const hasGames = games.length > 0;
  useEffect(() => {
    const media = matchMedia(compactQuery);
    const update = () => setCompact(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!active || !hasGames) return;
    let current = true;
    getBridge().recents().then(rows => { if (current) setRecent(rows); })
      .catch(e => { if (current) message(errorText(e), "error"); });
    return () => { current = false; };
  }, [active, hasGames, refreshToken, message, returnRevision]);
  if (loading && !hasGames) return <Loading text={t("正在读取游戏库…")} skeleton="rows"/>;
  const dropZone=<div
    className={`home-drop ${over ? "drag-over" : ""}`}
    onDragOver={e=>{
      if(e.dataTransfer.types.includes("Files")){e.preventDefault();e.dataTransfer.dropEffect=disabled?"none":"copy";setOver(!disabled);}
    }}
    onDragLeave={e=>{if(!(e.relatedTarget instanceof Node&&e.currentTarget.contains(e.relatedTarget)))setOver(false);}}
    onDrop={e=>{
      e.preventDefault();setOver(false);if(disabled||!e.dataTransfer.files.length)return;
      const dir=getBridge().pathForFile(e.dataTransfer.files[0]);
      if(dir)void drop(dir);else message(t("请选择游戏文件夹。"), "error");
    }}>
    <FolderOpen size={22}/>
    <span className="home-drop-copy"><strong>{t("将游戏文件夹拖到这里")}</strong><small>{t("选择已安装游戏的目录，只读取并添加。")}</small></span>
    <button className="primary" disabled={disabled} onClick={browse}>{t("添加游戏")}</button>
  </div>;
  if(!games.length)return <div className="home-intake home-intake-empty"><section className="home-empty">
    <h2>{t("从添加一款游戏开始")}</h2><p>{t("添加后即可检查神经渲染与帧生成路线。")}</p>{dropZone}
  </section></div>;

  const byDir = new Map(games.map(game => [gamePathKey(game.dir), game]));
  const [latest, ...others] = recent.flatMap(row => {
    const game = byDir.get(gamePathKey(row.dir));
    return game ? [{ ...row, game }] : [];
  }).slice(0, 9);
  const favorites = games.filter(game => game.favorite);
  const searching = Boolean(query.trim());
  const results = searching ? games.filter(game => filters.matchesQuery(game, query, t(launcherLabel(game.launcher)))) : [];
  const choose = (game: Game) => { setQuery(""); select(game.dir); };
  const labels = { recent: t("最近配置"), favorites: t("收藏") };
  const counts = { recent: others.length, favorites: favorites.length };
  const scheme = latest?.route ? t(gameRouteLabels[latest.route] || latest.route)
    : latest?.managed === undefined ? "" : t(latest.managed ? "已部署" : "尚未部署");
  const latestAliasSubtitle = latest && gameTitle(latest.game) !== latest.game.name ? latest.game.name : "";

  return <>
    <div className="home-tools">
      <LibrarySearch input={input} label={t("搜索游戏")} placeholder={t("搜索游戏名称或别名")}
        value={query} change={setQuery} onKeyDown={event => {
          if (event.key === "Enter" && results[0]) choose(results[0]);
          if (event.key === "ArrowDown" && results.length) {
            event.preventDefault();
            resultRefs.current[0]?.focus();
          }
        }}/>
      <GlassButton onClick={browse} disabled={disabled} title={t("选择或直接将游戏文件夹拖入窗口")} icon={<Plus/>}>{t("添加游戏")}</GlassButton>
      <GlassButton onClick={() => { setQuery(""); viewAll(); }}>{t("查看全部游戏（{0}）", [games.length])}</GlassButton>
    </div>
    {searching && <section className="home-panel home-results" aria-label={t("搜索结果")}>
      <h2>{t("搜索结果")} <small>{results.length}</small></h2>
      <div className="home-panel-scroll">
        {results.map((game, index) => <button type="button" ref={el => { resultRefs.current[index] = el; }} className="home-row" key={game.key} onClick={() => choose(game)}
          onKeyDown={e => {
            if (e.key === "Escape") { e.preventDefault(); setQuery(""); input.current?.focus(); return; }
            if (e.key === "ArrowDown") { e.preventDefault(); resultRefs.current[Math.min(results.length - 1, index + 1)]?.focus(); return; }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              if (index === 0) input.current?.focus();
              else resultRefs.current[index - 1]?.focus();
              return;
            }
            if (e.key === "Home") { e.preventDefault(); resultRefs.current[0]?.focus(); }
            if (e.key === "End") { e.preventDefault(); resultRefs.current[results.length - 1]?.focus(); }
          }}>
          <Artwork game={game}/><span><strong>{gameTitle(game)}</strong><small>{game.dir}</small></span><ArrowRight size={16} aria-hidden="true"/>
        </button>)}
        {!results.length && <p>{t("没有匹配的游戏")}</p>}
      </div>
    </section>}
    <div className="home-dashboard" hidden={searching}>
      {latest ? <section className="home-continue" aria-label={t("继续配置")}
        style={heroTint ? ({ "--cover-tint": heroTint } as CSSProperties) : undefined}>
        <Artwork game={latest.game} layout="cover" onImageReady={onHeroReady}/>
        <div className="home-continue-copy">
          <small className="home-continue-eyebrow">{t("上次配置")}</small>
          <h2>{gameTitle(latest.game)}</h2>
          <div className="home-continue-meta">
            {latestAliasSubtitle && <span>{latestAliasSubtitle}</span>}
            {scheme && <span className="home-route-pill" data-managed={latest.managed === false ? "false" : "true"}>{scheme}</span>}
            <time>{dateTime(latest.at)}</time>
          </div>
        </div>
        <GlassButton variant="tinted" onClick={() => choose(latest.game)}>{t("继续配置")}</GlassButton>
      </section> : <section className="home-continue">
        <div className="home-continue-copy"><h2>{t("选择游戏开始配置")}</h2>
          <span>{t("应用配置后，可以在这里继续。")}</span></div>
        <GlassButton variant="tinted" onClick={viewAll}>{t("选择游戏")}</GlassButton>
      </section>}
      {compact && <SlidingSegments className="home-segments" label={t("首页")} value={panel}
        items={panels.map(id => ({value:id, label:labels[id] + " " + counts[id]}))}
        onChange={setPanel}/>}
      <div className="home-panels">
        {panels.map(id => <section key={id} className="home-panel" id={"home-" + id}
          hidden={compact && panel !== id} role="region" aria-label={labels[id]}>
          {!compact && <h2>{id === "recent" ? <Clock3 size={17} aria-hidden="true"/> : <Star size={17} aria-hidden="true"/>} {labels[id]} <small>{counts[id]}</small></h2>}
          <div className={"home-panel-scroll home-" + id} tabIndex={0} aria-label={labels[id]}>
            {id === "recent" ? others.map(({game, at, route}) => {
              const rowRoute = route ? t(gameRouteLabels[route] || route) : "";
              return <button type="button" className="home-row" key={game.key} onClick={() => choose(game)}>
                <Artwork game={game}/><span><strong>{gameTitle(game)}</strong>
                  <small className="home-row-sub">
                    <span>{t(launcherLabel(game.launcher))}</span>
                    {rowRoute && <><span>·</span><span className="home-row-route">{rowRoute}</span></>}
                  </small>
                </span>
                <time>{dateTime(at)}</time>
              </button>;
            }) : favorites.map(game => renderFavorite(game, gameTitle(game)))}
            {!counts[id] && <p>{id === "recent" ? t("配置过的其他游戏会显示在这里。") : t("在游戏页点击星标，即可在这里快速打开。")}</p>}
          </div>
        </section>)}
      </div>
    </div>
  </>;
}
