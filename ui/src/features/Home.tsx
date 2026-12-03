import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, FolderOpen } from "lucide-react";
import { Artwork, Loading } from "../components";
import { getBridge } from "../bridge";
import { useWindowReturn } from "../useWindowReturn";
import { errorText, gamePathKey } from "../domain";
import { dateTime, t } from "../i18n";
import { useJobLog } from "../useJobLog";
import { SessionLogList } from "./SessionLog";
import type { Game, MessageFn } from "../types";

type Message = MessageFn;
export function HomeShelf({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ previous: false, next: false });
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    const update = () => {
      const previous = element.scrollLeft > 1;
      const next = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
      setEdges(old => old.previous === previous && old.next === next ? old : { previous, next });
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    element.addEventListener("scroll", update, { passive: true });
    update();
    return () => { observer.disconnect(); element.removeEventListener("scroll", update); };
  }, [count]);
  const scroll = (direction: number) => {
    const element = row.current;
    const card = element?.firstElementChild;
    if (!element || !card) return;
    const gap = parseFloat(getComputedStyle(element).columnGap);
    const step = card.getBoundingClientRect().width + gap;
    const pageSize = Math.max(1, Math.round((element.clientWidth + gap) / step));
    const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches||document.documentElement.dataset.safeGraphics==="true";
    element.scrollBy({ left: direction * step * pageSize, behavior: reduced ? "instant" : "smooth" });
  };
  const overflow = edges.previous || edges.next;
  return <div className="home-shelf" role="group" aria-label={label}>
    {overflow && <button className="shelf-previous" disabled={!edges.previous} aria-label={t("向前浏览游戏")} onClick={() => scroll(-1)}><ChevronLeft size={20} /></button>}
    <div className="home-games" ref={row}>{children}</div>
    {overflow && <button className="shelf-next" disabled={!edges.next} aria-label={t("向后浏览游戏")} onClick={() => scroll(1)}><ChevronRight size={20} /></button>}
  </div>;
}

export function HomeIntake({
  games, active, refreshToken, loading, disabled, browse, drop, select, message,
}: {
  games: Game[]; active: boolean; refreshToken: number; loading: boolean; disabled: boolean;
  browse: () => void; drop: (dir: string) => Promise<void>; select: (dir: string) => void; message: Message;
}) {
  const [recent, setRecent] = useState<{ dir: string; at: number }[]>([]);
  const returnRevision = useWindowReturn(active, disabled);
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!active) return;
    let current = true;
    getBridge().recents().then(rows => { if (current) setRecent(rows); })
      .catch(e => { if (current) message(errorText(e), "error"); });
    return () => { current = false; };
  }, [active, refreshToken, message, returnRevision]);
  const byDir = new Map(games.map(game => [gamePathKey(game.dir), game]));
  const matches = recent.flatMap(entry => {
    const game = byDir.get(gamePathKey(entry.dir));
    return game ? [{ game, at: entry.at }] : [];
  }).slice(0, 8);
  if(loading&&!games.length)return <div className="home-intake home-loading"><Loading text={t("正在读取游戏库…")} skeleton="rows"/></div>;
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
  if(!matches.length)return null;
  return <div className="home-intake home-intake-compact">
    <section className="home-recents"><h2>{t("最近配置的游戏")}</h2><div className="recent-list">
      {matches.map(({game,at})=><button key={game.key} onClick={()=>select(game.dir)}><Artwork game={game}/><span><strong>{game.name}</strong><small>{dateTime(at)}</small></span></button>)}
    </div></section>
  </div>;
}

export function HomeActivity({ message }: { message: Message }) {
  const { rows, lines, clear } = useJobLog();
  return <section className="home-activity"><div className="section-toolbar"><h2>{t("活动日志")}</h2><div className="inline-actions">
    <button disabled={!lines.length} onClick={()=>void getBridge().copyText(lines.join("\n")).then(ok=>message(t(ok?"已复制日志":"复制失败"), ok ? "ok" : "error")).catch(e=>message(errorText(e), "error"))}>{t("复制日志")}</button>
    <button disabled={!lines.length} onClick={clear}>{t("清空日志")}</button>
  </div></div>{rows.length?<div className="home-activity-log"><SessionLogList rows={rows} /></div>:<p className="muted">{t("本次运行还没有操作记录。")}</p>}</section>;
}
