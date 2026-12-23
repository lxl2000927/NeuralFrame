import { useExitTransition } from "./menuFocus";
import { useListMotion } from "./useListMotion";
import { useJobLog } from "./useJobLog";
import { installDesktopGlass } from "./liquid-glass/desktop";
import { applyMotionQuality, installBackgroundMotion, transitionTheme } from "./motion";
import { readStorage, removeStorage, writeStorage } from "./storage.ts";
import { resetDownloadSources } from "./downloadSources.ts";
import { onWindowVisibility, windowHidden } from "./windowVisibility";
import { readMotionQuality } from "./motionPreferences";
import { t, useLanguage, setLanguage } from "./i18n";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { createPortal } from "react-dom";
import {
  Home,
  Gamepad2,
  Package,
  Layers,
  History as HistoryIcon,
  Settings as SettingsIcon,
  Minus,
  Square,
  X,
  Puzzle,
  Info,
  FolderOpen,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";
import { getBridge } from "./bridge";
import { Loading, useTopModal } from "./components";
import { SlidingPill } from "./SlidingPill";
import { retryMissingArtwork } from "./useArtwork";
import { GameCard, showGameMenu, type CardAction, type GameMenuHandler } from "./GameCard";
import { HomeDashboard } from "./features/Home";
import { errorText, gamePathKey } from "./domain";
import { movePresets } from "./presetStorage";
import { TransferFeedback, useOperation } from "./useOperation";
import {BatchScan} from "./features/BatchScan";
import {ManagedUpdatesModal} from "./features/ManagedUpdatesModal";
import type { SettingsCategory } from "./features/Utilities";
import type { Draft, Game, NoticeAction, NoticeTone, UpdateInfo } from "./types";
import type { Run } from "./features/Games";
import mark from "../../assets/neuralframe/mark-ui.png";
function preloadablePage<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  let ready: ComponentType<P> | undefined;
  let pending: ReturnType<typeof load> | undefined;
  const preload = () => pending ||= load().then(module => {
    ready = module.default;
    return module;
  }, error => { pending = undefined; throw error; });
  const LazyPage = lazy(preload);
  function Page(props: P) {
    // A preloaded screen can render on the first click without a Suspense fallback.
    // Keep the chosen component stable after mount so navigation preserves edits.
    const [Screen] = useState<ComponentType<P>>(() => ready || LazyPage);
    return <Screen {...props} />;
  }
  return Object.assign(Page, { preload });
}
const Games = preloadablePage(async () => ({ default: (await import("./features/Games")).Games }));
const Library = preloadablePage(async () => ({ default: (await import("./features/Library")).Library }));
const Addons = preloadablePage(async () => ({ default: (await import("./features/Addons")).Addons }));
const Settings = preloadablePage(async () => ({ default: (await import("./features/Utilities")).Settings }));
const History = preloadablePage(async () => ({ default: (await import("./features/History")).History }));
const Overlay = preloadablePage(async () => ({ default: (await import("./features/Overlay")).Overlay }));
const nav = [
  { id: "home", label: "首页", icon: Home },
  { id: "games", label: "游戏", icon: Gamepad2 },
  { id: "library", label: "组件", title: "组件库", icon: Package },
  { id: "addons", label: "附加组件", icon: Puzzle },
  { id: "overlay", label: "叠加层", icon: Layers },
  { id: "history", label: "历史", title: "操作历史", icon: HistoryIcon },
];
const settingsPage = { id: "settings", label: "设置", icon: SettingsIcon };
type Notice = { id: number; text: string; tone: NoticeTone; actions?: NoticeAction[] };
// Feature pages still report a bare string; only an explicit tone overrides
// this, so a failure never reads like a success.
const noticeTone = (text: string): NoticeTone =>
  /失败|无法|不能|不支持|冲突|错误|异常|取消|未完成|缺少|无效|拒绝|超时|不匹配|未找到|中断|\b(fail|failed|error|invalid|unable|cannot|unsupported|conflict|missing|denied|timeout|mismatch|not found|interrupted|cancelled|canceled)\b/i.test(text)
    ? "error"
    : /完成|成功|已应用|已还原|已保存|已就绪|已恢复|已复制|已隐藏|已导出|已移除|\b(saved|copied|applied|restored|ready|completed|succeeded|exported|removed|hidden)\b/i.test(text)
      ? "ok"
      : "info";
const noticeDuration = (tone: NoticeTone) => (tone === "error" ? 9000 : tone === "ok" ? 4000 : 5200);
const TOAST_MIN_RESUME_MS = 1500;
let toastWindowBlurred = false;
let toastBlurWatcherInstalled = false;
const toastBlurListeners = new Set<() => void>();
function installToastBlurWatcher() {
  if (toastBlurWatcherInstalled || typeof window === "undefined") return;
  toastBlurWatcherInstalled = true;
  const setBlurred = (next: boolean) => {
    if (toastWindowBlurred === next) return;
    toastWindowBlurred = next;
    toastBlurListeners.forEach((fn) => fn());
  };
  window.addEventListener("blur", () => setBlurred(true));
  window.addEventListener("focus", () => setBlurred(false));
  document.addEventListener("pointerdown", () => setBlurred(false), true);
  document.addEventListener("keydown", () => setBlurred(false), true);
}
function isToastWindowPaused() {
  return windowHidden() || toastWindowBlurred;
}
function ToastItem({
  item,
  inModal,
  onDismiss,
}: {
  item: Notice;
  inModal: boolean;
  onDismiss: (id: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(false);
  const [closing, setClosing] = useState(false);
  const [windowPaused, setWindowPaused] = useState(() => {
    installToastBlurWatcher();
    return isToastWindowPaused();
  });
  const dismiss = useCallback(() => onDismiss(item.id), [item.id, onDismiss]);
  useExitTransition(ref, closing, "opacity", dismiss);
  useEffect(() => {
    installToastBlurWatcher();
    const sync = () => setWindowPaused(isToastWindowPaused());
    sync();
    toastBlurListeners.add(sync);
    const stopVisibility = onWindowVisibility(sync);
    return () => {
      toastBlurListeners.delete(sync);
      stopVisibility();
    };
  }, []);
  const duration = Math.max(0, (item.actions?.length ? 12000 : noticeDuration(item.tone)) - 160);
  const remainingRef = useRef(duration);
  const startedAtRef = useRef<number | null>(null);
  const paused = held || windowPaused;
  useEffect(() => {
    remainingRef.current = duration;
    startedAtRef.current = null;
  }, [item.id, duration]);
  useEffect(() => {
    if (closing) return;
    if (paused) {
      if (startedAtRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingRef.current = Math.min(duration, Math.max(TOAST_MIN_RESUME_MS, remainingRef.current - elapsed));
        startedAtRef.current = null;
      }
      return;
    }
    const wait = Math.max(0, remainingRef.current);
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      remainingRef.current = 0;
      startedAtRef.current = null;
      setClosing(true);
    }, wait);
    return () => {
      window.clearTimeout(timer);
      if (startedAtRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingRef.current = Math.min(duration, Math.max(TOAST_MIN_RESUME_MS, remainingRef.current - elapsed));
        startedAtRef.current = null;
      }
    };
  }, [item.id, duration, paused, closing]);
  return (
    <div
      ref={ref} inert={closing} aria-hidden={closing || undefined}
      className={`toast toast-${item.tone}${closing ? " toast-closing" : ""}`}
      role={inModal ? undefined : item.tone === "error" ? "alert" : "status"}
      aria-live={item.tone === "error" ? "assertive" : "polite"}
      aria-atomic="true"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={(e) => setHeld(e.currentTarget.matches(":focus-within"))}
      onFocus={() => setHeld(true)}
      onBlur={(e) => setHeld(e.currentTarget.matches(":hover"))}
    >
      <span className="toast-icon" aria-hidden="true">
        {item.tone === "error" ? (
          <AlertCircle size={16} />
        ) : item.tone === "ok" ? (
          <CheckCircle2 size={16} />
        ) : (
          <Info size={16} />
        )}
      </span>
      <div className="toast-text" data-copyable={item.tone === "error"}>{t(item.text)}
        {item.actions?.map((action, index) => (
          <button key={index} className="toast-action" type="button" onClick={() => {
            onDismiss(item.id);
            action.onClick();
          }}>
            {action.label}{action.detail && <small>{action.detail}</small>}
          </button>
        ))}
      </div>
      <button
        className="toast-close"
        type="button"
        aria-label={t("关闭提示")}
        onClick={() => setClosing(true)}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
const pages: { id: string; label: string; title?: string; icon: typeof Home }[] = [
  ...nav,
  settingsPage,
];
export default function App() {
  useLanguage();
  useEffect(() => {
    const online = () => retryMissingArtwork(true);
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, []);
  useEffect(() => {
    const commonPages = [Games, Library, Overlay, Settings, History, Addons];
    let cancelled = false;
    let idle: number;
    const next = () => {
      const page = commonPages.shift();
      if (!cancelled && page) idle = window.requestIdleCallback(() => {
        void page.preload().catch(() => {}).finally(next);
      }, { timeout: 2000 });
    };
    next();
    return () => { cancelled = true; window.cancelIdleCallback(idle); };
  }, []);
  const [page, setPage] = useState("home"),
    [visited, setVisited] = useState(() => new Set(["home"])),
    [refreshToken, setRefreshToken] = useState(0),
    [games, setGames] = useState<Game[]>([]),
    [selected, setSelected] = useState(""),
    [monitorTarget, setMonitorTarget] = useState<{dir:string;path:string} | null>(null),
    [loading, setLoading] = useState(true),
    [notices, setNotices] = useState<Notice[]>([]),
    [homeDragOver, setHomeDragOver] = useState(false),
    [draftReset, setDraftReset] = useState<{ seq: number; dir?: string }>({ seq: 0 }),
    [maximized, setMaximized] = useState(false),
    [launchRelease, setLaunchRelease] = useState<UpdateInfo>(),
    [runningVersion, setRunningVersion] = useState(__APP_VERSION__),
    [settingsView, setSettingsView] = useState<{category: SettingsCategory; releaseOpen: boolean}>({category: "appearance", releaseOpen: false}),
    [cardBusy, setCardBusy] = useState(""),
    [motion, setMotion] = useState(readMotionQuality),
    [fontScale,setFontScale] = useState(()=>Math.max(12,Math.min(18,Number(readStorage("neuralframe.fontScale"))||14))),
    [batchOpen,setBatchOpen] = useState(false),
    [managedUpdatesOpen,setManagedUpdatesOpen] = useState(false),
    [managedUpdateCount,setManagedUpdateCount] = useState<number | null>(null),
    [settingsRevision, setSettingsRevision] = useState(0),
    [libraryRevision, setLibraryRevision] = useState(0),
    [groupGames, setGroupGames] = useState(false),
    [libraryViewRevision, setLibraryViewRevision] = useState(0),
    [theme, setTheme] = useState(() =>
      readStorage("neuralframe.theme") === "light" ? "light" : "dark",
    ),
    [drafts, setDrafts] = useState<Record<string, Partial<Draft>>>({});
  const gameLog = useJobLog(selected);
  const themeRequest = useRef(0);
  const savedTheme = useRef({ request: 0, value: theme });
  const noticeId = useRef(0);
  const revisionClock = useRef(0);
  const cardScans = useRef(new Map<string, symbol>());
  const gamesRef = useRef(games);
  gamesRef.current = games;
  const toastStackRef = useRef<HTMLDivElement>(null);
  const topModal = useTopModal();
  const latestNoticeId = notices.length ? notices[notices.length - 1].id : 0;
  const lastPromoted = useRef<{ id: number; host: HTMLDialogElement | null }>({ id: 0, host: null });
  useLayoutEffect(() => {
    if (!latestNoticeId) {
      lastPromoted.current = { id: 0, host: topModal };
      return;
    }
    const stack = toastStackRef.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!stack?.showPopover) return;
    const needsPromote = !stack.matches(":popover-open") || latestNoticeId > lastPromoted.current.id || topModal !== lastPromoted.current.host;
    if (!needsPromote) return;
    try {
      if (stack.matches(":popover-open")) stack.hidePopover?.();
      stack.showPopover();
    } catch {}
    lastPromoted.current = { id: Math.max(lastPromoted.current.id, latestNoticeId), host: topModal };
  }, [latestNoticeId, topModal]);
  useListMotion(toastStackRef, ".toast", notices, true, false);
  const [scanningCards, setScanningCards] = useState<ReadonlySet<string>>(() => new Set());
  const dismissNotice = useCallback((id: number) => {
    setNotices((previous) => previous.filter((item) => item.id !== id));
  }, []);
  const setNotice = useCallback((text: string, tone?: NoticeTone, actions?: NoticeAction[]) => {
    if (!text) {
      setNotices([]);
      return;
    }
    const resolved = tone || noticeTone(text);
    setNotices((previous) => {
      const deduped = previous.filter((item) => !(item.text === text && item.tone === resolved));
      const next = [...deduped, { id: ++noticeId.current, text, tone: resolved, actions }];
      if (next.length <= 3) return next;
      const dropIndex = next.findIndex((item) => item.tone !== "error");
      next.splice(dropIndex >= 0 ? dropIndex : 0, 1);
      return next;
    });
  }, []);
  useEffect(() => {
    if (!homeDragOver) return;
    if (page !== "home" || !games.length) {
      setHomeDragOver(false);
      return;
    }
    const clear = () => setHomeDragOver(false);
    window.addEventListener("drop", clear);
    window.addEventListener("dragend", clear);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("drop", clear);
      window.removeEventListener("dragend", clear);
      window.removeEventListener("blur", clear);
    };
  }, [homeDragOver, page, games.length]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "f") return;
      const modalLayer = document.querySelector('dialog[open], [aria-modal="true"]');
      const scope = modalLayer || document.querySelector(".page-slot:not([hidden])");
      const input = scope?.querySelector<HTMLInputElement>(".search-box input, .library-search input");
      if (!input || input.disabled) return;
      event.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const refreshData = () => setRefreshToken(++revisionClock.current);
  const operation = useOperation(setNotice, refreshData);

  const navigate = useCallback((id: string) => {
    setVisited((previous) =>
      previous.has(id) ? previous : new Set([...previous, id]),
    );
    setPage(id);
  }, []);
  const libraryRequest = useRef(0);
  const setGameDraft = (dir: string, next?: Partial<Draft>) => setDrafts(previous => {
    const updated = { ...previous };
    if (next && Object.keys(next).length) updated[dir] = next;
    else delete updated[dir];
    return updated;
  });
  const [scanning,setScanning] = useState(false);
  const load = async (preferredDir?: string) => {
    const request = ++libraryRequest.current;
    setLoading(true);
    setScanning(false);
    try {
      const g = await getBridge().library();
      if (request !== libraryRequest.current) return;
      const movedGames = g.filter((item) => Boolean(item.movedFrom));
      if (movedGames.length > 0) {
        const completed = [];
        for (const item of movedGames) {
          if (!item.movedFrom) continue;
          try {
            movePresets(localStorage, item.movedFrom, item.dir);
            completed.push(item.dir);
          } catch (error) { setNotice(errorText(error), "error"); }
        }
        if (completed.length) void getBridge().acknowledgePresetMoves?.(completed).catch(() => {});
      }
      setGames(g);
      setRefreshToken(++revisionClock.current);
      // Artwork requests belong to visible Artwork instances, independently of
      // the library scan. Offscreen games must not delay the selected game's art.
      const pending = g.filter(game => !game.cached || game.cached.titlePending);
      if (pending.length) {
        setScanning(true);
        void (async () => {
          for (let start = 0; start < pending.length;) {
            if (request !== libraryRequest.current) return;
            // Show the first result immediately, then update the grid and its disk cache in batches.
            const dirs = pending.slice(start, start + (start === 0 ? 1 : 16)).map(game => game.dir);
            start += dirs.length;
            try {
              const rows = await getBridge().scanCards(dirs);
              if (request !== libraryRequest.current) return;
              const scanned = new Map(dirs.map((dir,i) => [dir,rows[i]]));
              setGames(current => current.map(item => scanned.has(item.dir) ? {...item,cached:scanned.get(item.dir)} : item));
            } catch (e) { if (request === libraryRequest.current) setNotice(errorText(e), "error"); }
          }
          if (request === libraryRequest.current) setScanning(false);
        })();
      }
      const preferred = preferredDir && gamePathKey(preferredDir);
      const picked = preferred && g.find(game => gamePathKey(game.dir) === preferred);
      setSelected(previous => picked ? picked.dir : g.some(game => game.dir === previous) ? previous : g[0]?.dir || "");
    } catch (e) {
      if (request === libraryRequest.current) setNotice(errorText(e), "error");
    } finally {
      if (request === libraryRequest.current) setLoading(false);
    }
  };
  const commitTheme = (value: string, request: number, animate: boolean) => {
    if (request < savedTheme.current.request) return;
    savedTheme.current = { request, value };
    if (request !== themeRequest.current) return;
    const root = document.documentElement;
    if (root.dataset.theme !== value) {
      if (animate) transitionTheme(() => {
        if (request === themeRequest.current) root.dataset.theme = value;
      });
      else root.dataset.theme = value;
    }
    writeStorage("neuralframe.theme", value);
  };
  const readPreferences = async () => {
    const request = ++themeRequest.current;
    const boot = await getBridge().boot();
    if (boot.version) setRunningVersion(boot.version);
    if (typeof boot.maximized === "boolean") setMaximized(boot.maximized);
    document.documentElement.dataset.safeGraphics = String(boot.safeGraphics === true);
    setLanguage(boot.lang || "zh");
    if (boot.theme === "dark" || boot.theme === "light") {
      if (request === themeRequest.current) setTheme(boot.theme);
      commitTheme(boot.theme, request, false);
    }
    setGroupGames(boot.groupGamesByStore !== false);
  };
  useLayoutEffect(() => applyMotionQuality(motion), [motion]);
  useEffect(installBackgroundMotion, []);
  useEffect(() => { installToastBlurWatcher(); }, []);
  useEffect(installDesktopGlass, []);
  useEffect(() => {
    void load();
    void readPreferences().catch((e) => setNotice(errorText(e), "error"));
    const offMaximized = getBridge().onWindowMaximized?.(setMaximized);
    const offUpdates = getBridge().onUpdateState?.(setLaunchRelease);
    let mounted = true;
    void getBridge().checkUpdate?.().then(result => {
      if (mounted) setLaunchRelease(result);
    }).catch(() => { /* The library is usable offline. */ });
    return () => { mounted = false; offMaximized?.(); offUpdates?.(); };
  }, []);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = savedTheme.current.value;
  }, []);
  useEffect(()=>{
    document.documentElement.style.setProperty("--user-font-size",`${fontScale}px`);
    writeStorage("neuralframe.fontScale",String(fontScale));
  },[fontScale]);
  const add = async (open = false) => {
    try {
      const picked = await getBridge().addGame();
      if (picked) {
        await load(typeof picked === "string" ? picked : picked.dir);
        if (open) navigate("games");
      }
    } catch (e) {
      setNotice(errorText(e), "error");
    }
  };
  const dropGame = async (dir: string) => {
    try {
      const picked = await getBridge().addGameByPath(dir);
      if (!picked) throw Error(t("请选择游戏文件夹。"));
      await load(picked);
      navigate("games");
    } catch (e) { setNotice(errorText(e), "error"); }
  };
  const addFolder = async () => {
    try { if (await getBridge().addFolder()) { await load(); setLibraryRevision(v => v+1); } }
    catch (e) { setNotice(errorText(e), "error"); }
  };
  const changeTheme = async (value: string) => {
    const request = ++themeRequest.current;
    // The next key press must see this selection even before the first cross-fade starts.
    setTheme(value);
    try {
      await getBridge().setTheme(value);
    } catch (e) {
      if (request !== themeRequest.current) return;
      const previous = savedTheme.current.value;
      setTheme(previous);
      commitTheme(previous, request, false);
      setNotice(errorText(e), "error");
      return;
    }
    commitTheme(value, request, true);
  };
  const windowAction = (action: string) => {
    void getBridge()
      .window(action)
      .then((res) => {
        if (res && typeof res === "object" && typeof res.maximized === "boolean") {
          setMaximized(res.maximized);
        }
      })
      .catch((e) => setNotice(errorText(e), "error"));
  };
  const toggleGameFavorite = async (dir: string) => {
    try {
      const res = await getBridge().toggleFavorite(dir);
      if (!res.ok) throw Error(res.message || t("保存失败"));
      setGames((current) =>
        current.map((item) => (item.dir === dir ? { ...item, favorite: Boolean(res.favorite) } : item)),
      );
      setNotice(t(res.favorite ? "已收藏并置顶" : "已取消收藏"), "ok");
    } catch (e) {
      setNotice(errorText(e), "error");
    }
  };
  const select = (dir: string) => {
    setSelected(dir);
    navigate("games");
  };
  const scanCard = async (dir: string) => {
    const pending = cardScans.current;
    const request = Symbol(dir);
    pending.set(dir, request);
    setScanningCards(new Set(pending.keys()));
    try {
      const cached = await getBridge().scan(dir);
      // A scan after applying or restoring settings takes precedence over an earlier manual scan.
      if (pending.get(dir) === request)
        setGames(current => current.map(game => game.dir === dir ? { ...game, cached } : game));
    } catch (e) {
      if (pending.get(dir) === request) setNotice(errorText(e), "error");
    } finally {
      if (pending.get(dir) === request) {
        pending.delete(dir);
        setScanningCards(new Set(pending.keys()));
      }
    }
  };
  const runForGame: Run = async action => {
    const dir = selected;
    const done = await operation.run(action);
    if (done && dir) void scanCard(dir);
    return done;
  };
  const cardAction = async (game: Game, action: CardAction) => {
    if (action === "details") return select(game.dir);
    if (action === "open" || action === "copy") {
      try {
        if (action === "copy") {
          const ok = await getBridge().copyText(game.dir);
          setNotice(t(ok ? "已复制路径" : "复制失败"), ok ? "ok" : "error");
        }
        else { const error = await getBridge().open(game.dir); if (error) throw Error(String(error)); }
      } catch(e) { setNotice(errorText(e), "error"); }
      return;
    }
    if (cardBusy || operation.busy) return;
    if (action === "scan") {
      if (!cardScans.current.has(game.dir)) await scanCard(game.dir);
      return;
    }
    setCardBusy(game.dir);
    try {
      if (action === "poster") {
        const url = await getBridge().setPoster(game.dir);
        if (url)
          setGames((current) =>
            current.map((g) =>
              g.dir === game.dir
                ? { ...g, poster: { url, custom: true, tall: true } }
                : g,
            ),
          );
      } else if (action === "restore") {
        if (await operation.run(token => getBridge().restoreGame(game.dir, token))) {
          setDrafts(previous => { const next = {...previous}; delete next[game.dir]; return next; });
          setDraftReset(previous => ({ seq: previous.seq + 1, dir: game.dir }));
          await scanCard(game.dir);
        }
      } else if (
        await operation.ask(
          t("隐藏游戏"),
          t("将“{0}”从游戏库中隐藏？不会删除游戏文件，可在设置中恢复。", [
            game.name,
          ]),
          t("隐藏"),
        )
      ) {
        await getBridge().hide(game.dir);
        setGames((current) => current.filter((g) => g.dir !== game.dir));
        setSelected((current) =>
          current === game.dir ? (gamesRef.current.find((g) => g.dir !== game.dir)?.dir || "") : current,
        );
        setLibraryRevision((v) => v + 1);
        setNotice(t("已隐藏“{0}”，可在设置中恢复。", [game.name]), "ok");
      }
    } catch (e) {
      setNotice(errorText(e), "error");
    } finally {
      setCardBusy("");
    }
  };
  const menuOpen = useRef(false);
  const openMenu:GameMenuHandler = (game,position) => {
    if (menuOpen.current) return;
    menuOpen.current = true;
    void showGameMenu(game,position,!!cardBusy || operation.busy,cardAction,setNotice)
      .finally(() => { menuOpen.current = false; });
  };
  const openHomeGame = (dir?: string) => {
    setLibraryViewRevision(value => value + 1);
    if (dir) setSelected(dir);
    navigate("games");
  };
  const renderNavItem = ({ id, label, icon: Icon }: (typeof nav)[number]) => {
    const current = page === id ? "page" : undefined;
    return (
      <button key={id} className={current ? "nav-item active" : "nav-item"} data-tooltip={t(label)}
        aria-current={current} onClick={() => navigate(id)}
        onPointerEnter={() => {
          if (id === "games") void import("./features/Games");
          else if (id === "library") void import("./features/Library");
          else if (id === "addons") void import("./features/Addons");
          else if (id === "history") void import("./features/History");
          else if (id === "overlay") void import("./features/Overlay");
          else if (id === "settings") void import("./features/Utilities");
        }}>
        <Icon aria-hidden="true" />
        <span>{t(label)}</span>
      </button>
    );
  };
  return (
    <TransferFeedback feedback={operation.feedback}><div className="app-shell">
      <header
        className="titlebar"
        onDoubleClick={() => windowAction("maximize")}
      >
        <img src={mark} alt="" />
        <strong>NeuralFrame</strong>
        <span>{runningVersion}</span>
        {launchRelease?.newer && launchRelease.latest && <button
          className="release-notice" onClick={() => { navigate("settings"); setSettingsView({category: "updates", releaseOpen: true}); }}
          onDoubleClick={event => event.stopPropagation()}>
          {t(launchRelease.staged ? "更新 {0} 已就绪" : launchRelease.downloading ? "正在下载 {0}" : "发现新版本 {0}", [launchRelease.latest])}
        </button>}
        <div className="window-controls" onDoubleClick={(event) => event.stopPropagation()}>
          <button
            aria-label={t("最小化")}
            onClick={() => windowAction("minimize")}
          >
            <Minus size={15} />
          </button>
          <button
            aria-label={t(maximized ? "向下还原" : "最大化")}
            onClick={() => windowAction("maximize")}
          >
            {maximized ? (
              <svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
                <rect x="1.5" y="3.5" width="7.5" height="7.5" rx="1" />
                <path d="M4.5 3.5V2.2c0-.4.3-.7.7-.7h5.6c.4 0 .7.3.7.7v5.6c0 .4-.3.7-.7.7H9.5" />
              </svg>
            ) : (
              <Square size={13} />
            )}
          </button>
          <button
            aria-label={t("关闭窗口")}
            onClick={() => windowAction("close")}
          >
            <X size={17} />
          </button>
        </div>
      </header>
      <nav className="sidebar" id="primary-navigation" aria-label={t("主导航")}>
        <SlidingPill activeSelector=".nav-item.active" activeKey={page} kind="nav" dragAxis="vertical" />
        <div className="nav-primary">{nav.map(renderNavItem)}</div>
        {renderNavItem(settingsPage)}
      </nav>
      <main
        className="app-content"
        data-page={page}
        onDragOver={(e) => {
          if (page === "home" && games.length > 0 && e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            const blocked = loading || operation.busy;
            e.dataTransfer.dropEffect = blocked ? "none" : "copy";
            setHomeDragOver(!blocked);
          }
        }}
        onDragLeave={(e) => {
          if (page === "home" && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) {
            setHomeDragOver(false);
          }
        }}
        onDrop={(e) => {
          if (page !== "home" || !games.length) return;
          e.preventDefault();
          setHomeDragOver(false);
          if (loading || operation.busy || !e.dataTransfer.files.length) return;
          const dir = getBridge().pathForFile(e.dataTransfer.files[0]);
          if (dir) void dropGame(dir);
          else setNotice(t("请选择游戏文件夹。"), "error");
        }}
      >
        <div className="page-content">
          {pages
            .filter(({ id }) => visited.has(id))
            .map(({ id, label }) => (
              <section
                className="page-slot"
                key={id}
                hidden={page !== id}
                aria-label={t("{0}页面", [label])}
              >
                <Suspense fallback={<Loading skeleton={id === "settings" || id === "overlay" || id === "addons" ? "cards" : id === "games" || id === "home" ? "rows" : "table"} />}>
                  {id === "games" &&
                    (loading && !games.length ? (
                      <Loading text={t("读取游戏库…")} skeleton="rows" />
                    ) : (
                      <Games
                        gameLog={gameLog}
                        key={settingsRevision}
                        onBrowseEngines={() => navigate("library")}
                        games={games}
                        browserRevision={libraryViewRevision}
                        grouped={groupGames}
                        openMenu={openMenu}
                        selected={selected}
                        onSelect={setSelected}
                        drafts={drafts}
                        setDraft={setGameDraft}
                        draftReset={draftReset}
                        run={runForGame}
                        busy={operation.busy}
                        message={setNotice}
                        ask={operation.ask}
                        onToggleFavorite={(dir) => { void toggleGameFavorite(dir); }}
                        active={page === "games"}
                        refreshToken={refreshToken}
                        libraryActions={{
                          busy: operation.busy,
                          loading,
                          managedUpdateCount,
                          onAddGame: () => void add(),
                          onAddFolder: () => void addFolder(),
                          onBatchScan: () => setBatchOpen(true),
                          onManagedUpdates: () => setManagedUpdatesOpen(true),
                        }}
                      />
                    ))}
                  {id === "home" && (
                    <>
                      <div className="page-scroll home-page">
                        <HomeDashboard games={games} active={page === "home"} refreshToken={refreshToken} loading={loading}
                          scanning={scanning} onScan={() => { retryMissingArtwork(); void load(); }}
                          disabled={loading || operation.busy} browse={() => void add(true)} drop={dropGame}
                          select={openHomeGame} viewAll={() => openHomeGame()} message={setNotice}
                          renderFavorite={(game, title) => <GameCard key={game.key} game={game} title={title} openMenu={openMenu}
                            busy={Boolean(cardBusy) || operation.busy} scanning={scanningCards.has(game.dir)}
                            onSelect={openHomeGame} onAction={(item, action) => { void cardAction(item, action); }}/>}/>
                      </div>
                      {homeDragOver && games.length > 0 && (
                        <div className="home-drop-overlay" aria-hidden="true">
                          <div className="home-drop-overlay-card">
                            <FolderOpen size={22} />
                            <span>
                              <strong>{t("将游戏文件夹拖到这里")}</strong>
                              <small>{t("选择已安装游戏的目录，只读取并添加。")}</small>
                            </span>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                  {id === "library" && (
                    <Library
                      key={settingsRevision}
                      onVersionsRemoved={() => setRefreshToken(++revisionClock.current)}
                      downloadVersion={operation.downloadVersion}
                      navigate={navigate}
                      active={page === "library"}
                      run={operation.run}
                      busy={operation.busy}
                      message={setNotice}
                      refreshToken={refreshToken}
                    />
                  )}{" "}
                  {id === "addons" && <Addons message={setNotice} ask={operation.ask} active={page === "addons"} refreshToken={refreshToken}/>}
                  {id === "overlay" && <Overlay message={setNotice} active={page === "overlay"} refreshToken={refreshToken}
                    onOpenGame={select}
                    monitor={{games,dir:selected,onGame:setSelected,target:monitorTarget,onTarget:setMonitorTarget,
                      run:operation.run,busy:operation.busy}}/>}
                  {id === "history" && (
                    <History
                      message={setNotice}
                      ask={operation.ask}
                      games={games}
                      onOpenGame={select}
                      active={page === "history"} refreshToken={refreshToken}
                    />
                  )}{" "}
                  {id === "settings" && (
                    <Settings
                      category={settingsView.category}
                      onCategory={category => setSettingsView({category, releaseOpen: false})}
                      update={{result:launchRelease, onResult:setLaunchRelease, version:runningVersion,
                        open:page === "settings" && settingsView.releaseOpen,
                        onOpen:open => setSettingsView(view => ({...view, releaseOpen: open && view.category === "updates"}))}}
                      active={page === "settings"}
                      refreshToken={refreshToken}
                      operationBusy={operation.busy}
                      message={setNotice}
                      theme={theme}
                      onTheme={changeTheme}
                      motion={motion}
                      onMotion={setMotion}
                      libraryRevision={libraryRevision}
                      onLibraryChange={load}
                      onLibraryReset={async () => {
                        setDrafts({});
                        setDraftReset(previous => ({ seq: previous.seq + 1 }));
                        await load();
                      }}
                      onSettingsReset={async () => {
                        const sourcesReset = resetDownloadSources();
                        removeStorage("neuralframe.gameListWidth");
                        setFontScale(14);
                        setMotion("balanced");
                        setSettingsRevision(value => value + 1);
                        setDrafts({});
                        await readPreferences();
                        await load();
                        return sourcesReset ? undefined : t("下载源设置未重置。请检查本机存储空间或权限后，在组件页重新保存下载设置。");
                      }}
                      onGroupingChange={setGroupGames}
                      fontScale={fontScale}
                      onFontScale={setFontScale}
                      ask={operation.ask}
                    />
                  )}
                </Suspense>
              </section>
            ))}
        </div>
      </main>
      {notices.length > 0 && (() => {
        const stack = (
          <div ref={toastStackRef} popover="manual" className="toast-stack">
            {notices.map((item) => (
              <ToastItem key={item.id} item={item} inModal={!!topModal} onDismiss={dismissNotice} />
            ))}
          </div>
        );
        return topModal ? createPortal(stack, topModal) : stack;
      })()}
      {batchOpen && <BatchScan games={games} onClose={()=>setBatchOpen(false)} onOpenGame={select} message={setNotice}/>}
      {managedUpdatesOpen && (
        <ManagedUpdatesModal
          games={games}
          onCount={setManagedUpdateCount}
          onClose={() => setManagedUpdatesOpen(false)}
          onOpenGame={select}
          onInventoryChanged={async (dirs) => {
            for (const dir of dirs) {
              const game = gamesRef.current.find(item => gamePathKey(item.dir) === gamePathKey(dir));
              if (game) await scanCard(game.dir);
            }
            refreshData();
          }}
          message={setNotice}
        />
      )}
      {operation.dialog}
    </div></TransferFeedback>
  );
}
