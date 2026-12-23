import { PerformanceMonitor, type MonitorControls } from "./PerformanceMonitor";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  ArrowRight,
  Check,
  ChevronRight,
  Code2,
  Eye,
  Keyboard,
  Layers,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { getBridge } from "../bridge";
import { useWindowReturn } from "../useWindowReturn";
import { onWindowVisibility, windowHidden } from "../windowVisibility";
import { Loading, Modal, Switch } from "../components";
import { ActionMenu } from "./GraphicsActions";
import { errorText, gameContainingDirectory } from "../domain";
import { t, useLanguage } from "../i18n";
import { keyFromEvent, keyLabel } from "../overlay-hotkey";
import type {
  MessageFn,
  OverlayPrefs,
  OverlayLibrary,
  OverlayBridgeState,
  OverlayResult,
} from "../types";
import "./Overlay.css";

const THEMES = [
  { id: "blue", name: "蔚蓝", accent: "#56b4f5" },
  { id: "teal", name: "青碧", accent: "#4fd1c5" },
  { id: "purple", name: "紫晶", accent: "#a78bfa" },
];

function dotInk(hex: string) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return "#0f1318";
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 145 ? "#ffffff" : "#0f1318";
}

type Appearance = Pick<OverlayPrefs, "theme" | "custom">;
type AppearanceDraft = {
  theme?: string;
  customName?: string;
  customAccent?: string;
  customRemoved?: boolean;
};
type SaveScope = "appearance" | "hotkey" | "enabled" | "repair";

function sameAppearance(a: Appearance, b: Appearance) {
  return (
    a.theme === b.theme &&
    a.custom?.name === b.custom?.name &&
    a.custom?.accent === b.custom?.accent
  );
}

// Only edited fields override fresh settings from another window or a
// partial save. Never turn a saved theme into an unrequested replacement.
function resolveAppearance(prefs: OverlayPrefs | null, draft: AppearanceDraft): Appearance | null {
  if (!prefs) return null;
  if (draft.customRemoved) return {theme:draft.theme ?? "blue", custom:null};
  const theme = draft.theme ?? prefs.theme;
  const hasCustom = prefs.custom || theme === "custom" ||
    draft.customName !== undefined || draft.customAccent !== undefined;
  return {
    theme,
    custom:hasCustom ? {
      name:draft.customName ?? prefs.custom?.name ?? t("我的主题"),
      accent:draft.customAccent ?? prefs.custom?.accent ?? "#38bdf8",
    } : null,
  };
}

function pruneAppearanceDraft(draft: AppearanceDraft, saved: OverlayPrefs): AppearanceDraft {
  const next = {...draft};
  if (next.theme === saved.theme) delete next.theme;
  if (next.customRemoved && !saved.custom) delete next.customRemoved;
  if (next.customName === saved.custom?.name) delete next.customName;
  if (next.customAccent === saved.custom?.accent) delete next.customAccent;
  return next;
}

function Preview({
  theme,
  custom,
  hotkey,
}: {
  theme: string;
  custom: OverlayPrefs["custom"];
  hotkey: OverlayPrefs["hotkey"];
}) {
  const language = useLanguage();
  const frame = useRef<HTMLIFrameElement>(null);
  const configure = useCallback(
    () =>
      frame.current?.contentWindow?.postMessage(
        {
          type: "neuralframe-preview-config",
          theme,
          custom,
          hotkey: keyLabel(hotkey),
          language,
          motion: document.documentElement.dataset.motion,
          safeGraphics:
            document.documentElement.dataset.safeGraphics === "true",
        },
        "*",
      ),
    [theme, custom, hotkey.key, hotkey.mods, language],
  );
  useEffect(configure, [configure]);
  useEffect(() => {
    const observer = new MutationObserver(configure);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-safe-graphics", "data-motion"],
    });
    return () => observer.disconnect();
  }, [configure]);
  return (
    <div className="overlay-preview-stage">
      <iframe
        ref={frame}
        src="./overlay-preview.html"
        onLoad={configure}
        title={t("交互式面板预览")}
      />
    </div>
  );
}

export function Overlay({
  message,
  active = true,
  refreshToken = 0,
  onOpenGame,
  monitor,
}: {
  message: MessageFn;
  active?: boolean;
  refreshToken?: number;
  onOpenGame?: (dir: string) => void;
  monitor: MonitorControls;
}) {
  const [prefs, setPrefs] = useState<OverlayPrefs | null>(null);
  const [canRepairPrefs, setCanRepairPrefs] = useState(false);
  const [library, setLibrary] = useState<OverlayLibrary | null>(null);
  const [bridge, setBridge] = useState<OverlayBridgeState | null>(null);
  const [prefsError, setPrefsError] = useState(""),
    [libraryError, setLibraryError] = useState(""),
    [bridgeError, setBridgeError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false),
    prefsRevision = useRef(0),
    libraryRevision = useRef(0);
  const [appearanceDraft, setAppearanceDraft] = useState<AppearanceDraft>({});
  const [windowVisible, setWindowVisible] = useState(!windowHidden());
  const [dialogError, setDialogError] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [hotkey, setHotkey] = useState<OverlayPrefs["hotkey"] | null>(null);
  const [keyError, setKeyError] = useState("");
  const currentAppearance = resolveAppearance(prefs, appearanceDraft);
  const appearanceDirty = !!(
    prefs &&
    currentAppearance &&
    !sameAppearance(currentAppearance, prefs)
  );
  const returnRevision = useWindowReturn(
    active,
    busy || !!hotkey || previewOpen,
  );
  const capture = useRef<HTMLButtonElement>(null);
  const refreshBridge = useRef<() => void>(() => {});
  const readPrefs = useCallback(async () => {
    const revision = ++prefsRevision.current;
    setPrefsError("");
    setCanRepairPrefs(false);
    try {
      const settings = await getBridge().overlayPreferences();
      if (revision !== prefsRevision.current) return;
      if (!settings.ok) {
        setCanRepairPrefs(settings.code === "INVALID_OVERLAY_PREFS");
        throw Error(settings.error);
      }
      setPrefs(settings.value);
      setAppearanceDraft((current) =>
        pruneAppearanceDraft(current, settings.value),
      );
    } catch (e) {
      if (revision === prefsRevision.current) setPrefsError(errorText(e));
    }
  }, []);
  const readLibrary = useCallback(async () => {
    const revision = ++libraryRevision.current;
    setLibraryError("");
    try {
      const entries = await getBridge().overlays();
      if (revision !== libraryRevision.current) return;
      if (!entries.ok) throw Error(entries.error);
      setLibrary(entries.value);
    } catch (e) {
      if (revision === libraryRevision.current) setLibraryError(errorText(e));
    }
  }, []);
  useEffect(() => {
    if (!active || windowHidden()) return;
    void readPrefs();
    void readLibrary();
    return () => {
      ++prefsRevision.current;
      ++libraryRevision.current;
    };
  }, [active, refreshToken, returnRevision, readPrefs, readLibrary]);
  // The install preference says nothing about service or game connection health.
  // Poll only this lightweight status while the page and window are visible.
  useEffect(() => {
    if (!active) return;
    let disposed = false,
      revision = 0,
      timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const request = ++revision;
      if (windowHidden() || disposed) return;
      try {
        const result = await getBridge().overlayBridge();
        if (disposed || request !== revision) return;
        if (!result.ok) throw Error(result.error);
        setBridge(result.value);
        setBridgeError("");
      } catch (e) {
        if (!disposed && request === revision) {
          setBridge(null);
          setBridgeError(errorText(e));
        }
      } finally {
        if (!disposed && request === revision) timer = setTimeout(poll, 5000);
      }
    };
    const refresh = () => {
      clearTimeout(timer);
      ++revision;
      if (!windowHidden()) void poll();
    };
    refreshBridge.current = refresh;
    const unsubscribeVisibility = onWindowVisibility(() => {
      setWindowVisible(!windowHidden());
      // Cancel immediately on hide. useWindowReturn coalesces visibility and
      // focus notifications and restarts polling once on return.
      if (windowHidden()) refresh();
    });
    setWindowVisible(!windowHidden());
    refresh();
    return () => {
      disposed = true;
      refreshBridge.current = () => {};
      ++revision;
      clearTimeout(timer);
      unsubscribeVisibility();
    };
  }, [active, refreshToken, returnRevision]);
  useEffect(() => {
    if (hotkey) capture.current?.focus();
  }, [Boolean(hotkey)]);
  useEffect(() => {
    if (!active && !busy) {
      setPreviewOpen(false);
      setHotkey(null);
    }
  }, [active, busy]);

  const save = async (patch: Partial<OverlayPrefs>, scope: SaveScope) => {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setDialogError("");
    try {
      const result = await getBridge().saveOverlayPreferences(patch);
      if (!result.ok) throw Error(result.error);
      ++prefsRevision.current;
      setPrefs(result.value);
      const applied = scope === "appearance" || scope === "repair";
      setAppearanceDraft(current => applied ? {} : pruneAppearanceDraft(current, result.value));
      setPrefsError("");
      setCanRepairPrefs(false);
      const saved = scope === "appearance" ? t("F8 面板外观已应用并保存。")
        : scope === "repair" ? t("已恢复 F8 面板默认设置。")
        : scope === "hotkey" ? t("面板快捷键已保存。") : t("后续安装选项已保存。");
      const remaining = !applied && resolveAppearance(result.value, appearanceDraft);
      const kept = remaining && !sameAppearance(remaining, result.value);
      message(kept ? saved + " " + t("外观草稿已保留。") : saved, "ok");
      return true;
    } catch (e) {
      const text = errorText(e);
      setDialogError(text);
      message(text, "error");
      return false;
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  const action = async (
    fn: () => Promise<OverlayResult<unknown>>,
    success?: string,
  ) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      const result = await fn();
      if (!result.ok) throw Error(result.error);
      // null is the native dialog's cancelled result, never an installation.
      if (result.value !== null && success) {
        message(t(success), "ok");
        await readLibrary();
        refreshBridge.current();
      }
    } catch (e) {
      message(errorText(e), "error");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  const themes = [
    ...THEMES,
    {
      id: "custom",
      name: "自定义",
      accent: currentAppearance?.custom?.accent || "#38bdf8",
    },
  ];
  const activeAccent =
    themes.find((item) => item.id === currentAppearance?.theme)?.accent ||
    "#56b4f5";
  const builtin = library?.overlays.find((entry) => entry.builtin);
  const customEntries =
    library?.overlays.filter((entry) => !entry.builtin) || [];
  const updateDraft = (updater: (current: AppearanceDraft) => AppearanceDraft) => {
    setAppearanceDraft((current) => {
      const next = updater(current);
      return prefs ? pruneAppearanceDraft(next, prefs) : next;
    });
  };
  const selectTheme = (theme: string) => {
    if (!prefs || busy) return;
    setDialogError("");
    // A hidden, invalid custom draft must not prevent applying a built-in theme.
    // Keep untouched fields synced with saved preferences while preserving valid edits.
    updateDraft((current) => {
      const next: AppearanceDraft = { ...current, theme };
      if (theme === "custom") {
        delete next.customRemoved;
      } else if (next.customName !== undefined && !next.customName.trim()) {
        // An invalid name also invalidates the paired accent change.
        delete next.customName;
        delete next.customAccent;
      }
      return next;
    });
  };
  const editCustom = (patch: Partial<NonNullable<OverlayPrefs["custom"]>>) => {
    if (!prefs || busy) return;
    updateDraft((current) => {
      const next: AppearanceDraft = { ...current, theme: "custom" };
      delete next.customRemoved;
      if ("name" in patch) next.customName = patch.name;
      if ("accent" in patch) next.customAccent = patch.accent;
      return next;
    });
  };
  const removeCustomTheme = () => {
    if (!prefs || busy) return;
    updateDraft(() => ({ theme: "blue", customRemoved: true }));
  };
  const applyAppearance = async () => {
    if (!currentAppearance || !appearanceDirty) return;
    await save(currentAppearance, "appearance");
  };
  const connection = !bridge
    ? t("状态未知")
    : !bridge.listening
      ? t("未连接")
      : bridge.connected
        ? t(bridge.game ? "已连接 · 有运行数据" : "已连接 · 等待数据")
        : t("等待游戏连接");
  return (
    <div className="page-scroll overlay-page">
      <div className="overlay-intro">
        <p>{t("管理 NeuralFrame 游戏内面板的外观、快捷键与插件安装。")}</p>
        <div className="overlay-intro-actions">
          <ActionMenu label="更多叠加层操作">
            <button
              disabled={busy}
              onClick={() => void action(() => getBridge().overlaySource())}
            >
              <Code2 size={14} />
              {t("开发者文件")}
            </button>
          </ActionMenu>
        </div>
      </div>
      <PerformanceMonitor {...monitor} active={active} refreshToken={refreshToken}/>

      <section
        id="overlay-appearance-preview"
        className="overlay-workbench"
        data-dirty={appearanceDirty || undefined}
        aria-label={t("面板外观")}
      >
        <header className="overlay-workbench-head">
          <div className="overlay-workbench-title">
            <Layers aria-hidden="true" size={18} />
            <h2>{t("F8 内置控制面板")}</h2>
            <small
              className="overlay-draft-badge"
              data-dirty={appearanceDirty || undefined}
            >
              {t(appearanceDirty ? "外观尚未应用" : "当前外观已保存")}
            </small>
          </div>
          <button
            type="button"
            className="overlay-open-preview"
            disabled={!prefs}
            onClick={() => setPreviewOpen(true)}
          >
            <Eye size={14} aria-hidden="true" />
            {t("交互预览")}
          </button>
        </header>
        <div className="overlay-status-band">
          <div className="overlay-health" role="group" aria-label={t("面板状态")}>
            <div
              data-state={
                bridge?.addon === false
                  ? "error"
                  : bridge?.addon
                    ? "ready"
                    : "neutral"
              }
            >
              <span>{t("插件文件")}</span>
              <strong>
                {t(!bridge ? "状态未知" : bridge.addon ? "文件齐全" : "文件缺失")}
              </strong>
            </div>
            <div
              data-state={
                bridge?.listening === false
                  ? "error"
                  : bridge?.listening
                    ? "ready"
                    : "neutral"
              }
            >
              <span>{t("本地服务")}</span>
              <strong>
                {t(!bridge ? "状态未知" : bridge.listening ? "运行中" : "未运行")}
              </strong>
            </div>
            <div
              data-state={
                bridge?.listening && bridge.connected ? "connected" : "neutral"
              }
            >
              <span>{t("游戏连接")}</span>
              <strong>{connection}</strong>
            </div>
          </div>
          <p className="overlay-connection-hint muted" role="status">
            {t(
              bridge?.connected && bridge.listening
                ? "请保持 NeuralFrame 运行，使用 {0} 打开已连接的内置面板。"
                : "游戏加载面板插件后才会建立连接；文件齐全或服务运行不代表已经安装到游戏。",
              [prefs ? keyLabel(prefs.hotkey) : "…"],
            )}
          </p>
          {bridgeError && (
            <p className="error" role="alert">
              {t(bridgeError)}{" "}
              <button onClick={() => refreshBridge.current()}>{t("重试")}</button>
            </p>
          )}
          {bridge?.addon === false && (
            <p className="error">{t("缺少内置面板插件，游戏无法加载 F8 面板。")}</p>
          )}
          {bridge?.listening === false && (
            <p className="error">{t("叠加层服务未运行，请重启 NeuralFrame。")}</p>
          )}
          {prefsError && (
            <p className="error" role="alert">
              {t(prefsError)}{" "}
              <button onClick={() => void readPrefs()}>{t("重试")}</button>
              {canRepairPrefs && <button disabled={busy} onClick={() => void save({}, "repair")}>{t("恢复默认设置")}</button>}
            </p>
          )}
        </div>
        {!prefs ? (
          !prefsError && (
            <div className="overlay-workbench-loading">
              <Loading text={t("读取面板设置…")} />
            </div>
          )
        ) : (
          <div className="overlay-workbench-body">
            <div className="overlay-appearance-col">
              <span className="overlay-col-label">{t("主题配色")}</span>
              <div
                className="overlay-theme-options"
                role="group"
                aria-label={t("主题配色")}
              >
                {themes.map((theme) => (
                  <button
                    key={theme.id}
                    disabled={busy}
                    aria-pressed={currentAppearance?.theme === theme.id}
                    onClick={() => selectTheme(theme.id)}
                    style={
                      {
                        "--theme-color": theme.accent,
                        "--dot-ink": dotInk(theme.accent),
                      } as CSSProperties
                    }
                  >
                    <span className="overlay-color-dot" aria-hidden="true">
                      {currentAppearance?.theme === theme.id && (
                        <Check size={12} />
                      )}
                    </span>
                    {t(theme.name)}
                  </button>
                ))}
              </div>
              {currentAppearance?.theme === "custom" &&
                currentAppearance.custom && (
                  <div className="overlay-custom-fields">
                    <label>
                      {t("主题名称")}
                      <input
                        className="text-field"
                        value={currentAppearance.custom.name}
                        maxLength={32}
                        disabled={busy}
                        onChange={(e) => editCustom({ name: e.target.value })}
                      />
                    </label>
                    <div className="overlay-color-field">
                      <label htmlFor="overlay-custom-accent">
                        {t("强调色")}
                      </label>
                      <div className="overlay-color-control">
                        <input
                          id="overlay-custom-accent"
                          type="color"
                          value={currentAppearance.custom.accent}
                          disabled={busy}
                          onChange={(e) =>
                            editCustom({ accent: e.target.value })
                          }
                        />
                        <code className="overlay-hex-code" aria-hidden="true">
                          {currentAppearance.custom.accent.toUpperCase()}
                        </code>
                      </div>
                    </div>
                    <button
                      className="icon-button danger"
                      aria-label={t("删除自定义主题")}
                      data-tooltip={t("删除自定义主题")}
                      disabled={busy}
                      onClick={removeCustomTheme}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                )}
              <div className="overlay-appearance-footer">
                <p className="muted overlay-theme-hint">
                  {t(
                    "选择配色仅改变预览；应用后同步到已连接的 NeuralFrame 面板。",
                  )}
                </p>
                <div className="inline-actions overlay-appearance-actions">
                  <button
                    disabled={busy || !appearanceDirty}
                    onClick={() => {
                      setAppearanceDraft({});
                      setDialogError("");
                    }}
                  >
                    {t("撤销")}
                  </button>
                  <button
                    className="primary"
                    disabled={
                      busy ||
                      !appearanceDirty ||
                      (currentAppearance?.theme === "custom" &&
                        !currentAppearance.custom?.name.trim())
                    }
                    onClick={() => void applyAppearance()}
                  >
                    {t("应用外观")}
                  </button>
                </div>
              </div>
              {dialogError && !hotkey && (
                <p className="error" role="alert">
                  {t(dialogError)}
                </p>
              )}
            </div>
            <div className="overlay-control-col">
              <span className="overlay-col-label">{t("快捷键与安装")}</span>
              <div className="overlay-setting-line">
                <span>{t("面板快捷键")}</span>
                <button
                  className="overlay-hotkey-trigger"
                  disabled={busy}
                  onClick={() => {
                    setHotkey({ ...prefs.hotkey });
                    setKeyError("");
                    setDialogError("");
                  }}
                >
                  <Keyboard size={14} aria-hidden="true" />
                  <kbd className="overlay-key-cap">
                    {keyLabel(prefs.hotkey)}
                  </kbd>
                </button>
              </div>
              <label className="check-label overlay-install-toggle">
                <Switch
                  checked={prefs.enabled}
                  disabled={busy}
                  onChange={(checked) => void save({ enabled: checked }, "enabled")}
                />
                {t("随支持的安装路线添加内置面板")}
              </label>
              <p className="muted overlay-setting-note">
                {t(
                  "此开关仅决定后续安装是否附带面板，不会卸载已有插件。快捷键与此开关单独保存。",
                )}
              </p>
            </div>
          </div>
        )}
        <dl className="overlay-compat">
          <div>
            <dt>{t("联动组件")}</dt>
            <dd>
              {t(
                "游戏内实时调节 RenoDX（DLSS 5 参数与画质风格）、Feeder（无原生 DLSS 的深度与运动矢量）以及 ReShade .fx 着色器。",
              )}
            </dd>
          </div>
          <div>
            <dt>{t("适用与运行")}</dt>
            <dd>
              {t(
                "支持 64 位 DX11 / DX12（原生 DLSS / Feeder + ReShade 路线），需保持 NeuralFrame 后台运行；鸣潮独立加载器与 Encore 面板由各自组件管理。",
              )}
            </dd>
          </div>
        </dl>
      </section>

      <section className="overlay-management" aria-label={t("面板插件与安装")}>
        <div className="overlay-management-heading">
          <div>
            <h2>{t("面板插件与安装")}</h2>
            <p className="muted">
              {t("安装到游戏需要已有支持插件的 ReShade，并匹配游戏位数。")}
            </p>
          </div>
          <button
            disabled={busy}
            onClick={() =>
              void action(
                () => getBridge().overlayAdd(),
                "自定义叠加层已添加到组件库。",
              )
            }
          >
            <Plus size={15} />
            {t("导入面板插件…")}
          </button>
        </div>
        {libraryError && (
          <p className="error" role="alert">
            {t(libraryError)}{" "}
            <button onClick={() => void readLibrary()}>{t("重试")}</button>
          </p>
        )}
        {!library ? (
          !libraryError && <Loading text={t("读取组件与版本记录…")} />
        ) : (
          <>
            <div className="overlay-entry overlay-builtin">
              <div>
                <strong>{t("内置 F8 面板插件")}</strong>
                <div className="overlay-entry-meta">
                  <span
                    className="overlay-meta-tag"
                    data-tone={builtin?.ready ? "ok" : "error"}
                  >
                    {t(builtin?.ready ? "本地可用" : "插件文件缺失")}
                  </span>
                  {builtin?.architecture && (
                    <span className="overlay-meta-tag">
                      {builtin.architecture}-bit
                    </span>
                  )}
                </div>
              </div>
              <button
                disabled={busy || !builtin?.ready}
                onClick={() =>
                  void action(
                    () => getBridge().overlayInstall("builtin"),
                    "叠加层已安装到游戏目录。",
                  )
                }
              >
                {t("安装到游戏…")}
              </button>
            </div>
            <details
              key={`custom-${customEntries.length > 0 ? "some" : "none"}`}
              className="overlay-management-details"
              open={customEntries.length > 0 || undefined}
            >
              <summary>
                <ChevronRight size={14} aria-hidden="true" />
                {t("自定义面板插件")}
                <small>{customEntries.length}</small>
              </summary>
              {customEntries.length ? (
                customEntries.map((entry) => (
                  <article className="overlay-entry" key={entry.id}>
                    <div>
                      <strong>{entry.name}</strong>
                      <div className="overlay-entry-meta">
                        <span
                          className="overlay-meta-tag"
                          data-tone={entry.ready ? "ok" : "error"}
                        >
                          {t(entry.ready ? "本地可用" : "文件异常")}
                        </span>
                        <span className="overlay-meta-tag">
                          {entry.architecture}-bit
                        </span>
                      </div>
                      <p className="muted">
                        {t("外部原生插件不支持此处的主题预览。")}
                      </p>
                    </div>
                    <div className="inline-actions">
                      <button
                        disabled={busy || !entry.ready}
                        onClick={() =>
                          void action(
                            () => getBridge().overlayInstall(entry.id),
                            "叠加层已安装到游戏目录。",
                          )
                        }
                      >
                        {t("安装到游戏…")}
                      </button>
                      <button
                        className="icon-button danger"
                        aria-label={t("从组件库移除 {0}", [entry.name])}
                        data-tooltip={t("从组件库移除")}
                        disabled={busy}
                        onClick={() =>
                          void action(
                            () => getBridge().overlayRemove(entry.id),
                            "已移除",
                          )
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </article>
                ))
              ) : (
                <p className="muted overlay-empty-note">
                  {t(
                    "可导入 .addon64 或 .addon32 文件；只加入插件库，不会立即安装到游戏。",
                  )}
                </p>
              )}
            </details>
            <details
              key={`installs-${library.installations.length > 0 ? "some" : "none"}`}
              className="overlay-management-details overlay-installations"
              open={library.installations.length > 0 || undefined}
            >
              <summary>
                <ChevronRight size={14} aria-hidden="true" />
                {t("已有安装记录")}
                <small>{library.installations.length}</small>
              </summary>
              {library.installations.length ? (
                library.installations.map((entry) => {
                  const matchedGame = gameContainingDirectory(monitor.games, entry.directory);
                  return (
                    <article className="overlay-entry" key={entry.id}>
                      <div>
                        <strong>
                          {entry.overlayId === "builtin"
                            ? t("内置 F8 面板插件")
                            : entry.name}
                        </strong>
                        <p className="path" title={entry.directory}>
                          {entry.directory}
                        </p>
                        <small>{t("安装记录不代表游戏当前已加载面板。")}</small>
                      </div>
                      <div className="inline-actions">
                        {matchedGame && onOpenGame && (
                          <button
                            type="button"
                            onClick={() => onOpenGame(matchedGame.dir)}
                          >
                            <ArrowRight size={14} />
                            {t("前往游戏配置")}
                          </button>
                        )}
                        <button
                          disabled={busy}
                          onClick={() =>
                            void action(
                              () => getBridge().overlayUninstall(entry.id),
                              "已移除",
                            )
                          }
                        >
                          {t("仅移除叠加层")}
                        </button>
                      </div>
                    </article>
                  );
                })
              ) : (
                <p className="muted overlay-empty-note">
                  {t("暂无面板安装记录。")}
                </p>
              )}
            </details>
            {!!library.errors.length && (
              <div className="error" role="alert">
                {library.errors.map((text, i) => (
                  <p key={i}>{t(text)}</p>
                ))}
              </div>
            )}
          </>
        )}
      </section>
      {active && previewOpen && prefs && currentAppearance && (
        <Modal
          title={t("外观预览")}
          className="overlay-preview-modal"
          dismissOnBackdrop
          closeDisabled={busy}
          onClose={() => {
            if (!busy) setPreviewOpen(false);
          }}
          footer={
            <>
              <span
                className="overlay-draft-badge overlay-preview-footer-status"
                data-dirty={appearanceDirty || undefined}
              >
                {t(appearanceDirty ? "外观尚未应用" : "当前外观已保存")}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => setPreviewOpen(false)}
              >
                {t("关闭预览")}
              </button>
              <button
                type="button"
                className="primary"
                disabled={
                  busy ||
                  !appearanceDirty ||
                  (currentAppearance.theme === "custom" &&
                    !currentAppearance.custom?.name.trim())
                }
                onClick={() => void applyAppearance()}
              >
                {t("使用此主题")}
              </button>
            </>
          }
        >
          <div className="overlay-preview-modal-bar">
            <div
              className="overlay-preview-themes"
              role="group"
              aria-label={t("预览主题配色")}
            >
              {themes.map((theme) => (
                <button
                  key={theme.id}
                  type="button"
                  disabled={busy}
                  aria-pressed={currentAppearance.theme === theme.id}
                  onClick={() => selectTheme(theme.id)}
                  style={
                    {
                      "--theme-color": theme.accent,
                      "--dot-ink": dotInk(theme.accent),
                    } as CSSProperties
                  }
                >
                  <span className="overlay-color-dot" aria-hidden="true">
                    {currentAppearance.theme === theme.id && (
                      <Check size={11} />
                    )}
                  </span>
                  {t(theme.name)}
                </button>
              ))}
              {currentAppearance.theme === "custom" &&
                currentAppearance.custom && (
                  <>
                    <label className="overlay-preview-color">
                      <input
                        type="color"
                        aria-label={t("强调色")}
                        value={currentAppearance.custom.accent}
                        disabled={busy}
                        onChange={(e) => editCustom({ accent: e.target.value })}
                      />
                    </label>
                    <input
                      className="text-field overlay-preview-name"
                      aria-label={t("主题名称")}
                      placeholder={t("主题名称")}
                      maxLength={32}
                      value={currentAppearance.custom.name}
                      disabled={busy}
                      onChange={(e) => editCustom({ name: e.target.value })}
                    />
                  </>
                )}
            </div>
            <small className="overlay-preview-note">
              {t("修改仅在预览内生效")}
            </small>
          </div>
          <div
            className="overlay-preview-canvas"
            style={{ "--preview-accent": activeAccent } as CSSProperties}
          >
            {active && windowVisible && (
              <Preview
                theme={currentAppearance.theme}
                custom={currentAppearance.custom}
                hotkey={prefs.hotkey}
              />
            )}
          </div>
        </Modal>
      )}
      {active && hotkey && (
        <Modal
          title={t("更改面板快捷键")}
          closeDisabled={busy}
          onClose={() => {
            if (!busy) setHotkey(null);
          }}
          footer={
            <>
              <button
                type="button"
                className="overlay-hotkey-reset"
                disabled={busy || (hotkey.key === 119 && hotkey.mods === 0)}
                onClick={() => {
                  setHotkey({ key: 119, mods: 0 });
                  setKeyError("");
                  capture.current?.focus();
                }}
              >
                <RotateCcw size={13} aria-hidden="true" />
                {t("恢复默认 (F8)")}
              </button>
              <button disabled={busy} onClick={() => setHotkey(null)}>
                {t("取消")}
              </button>
              <button
                className="primary"
                disabled={busy || Boolean(keyError)}
                onClick={() =>
                  void save({ hotkey }, "hotkey").then((ok) => {
                    if (ok) setHotkey(null);
                  })
                }
              >
                {t("保存")}
              </button>
            </>
          }
        >
          <p>{t("点击下方区域并按下组合键，例如 F9 或 Ctrl + Shift + O。")}</p>
          <button
            ref={capture}
            className="overlay-key-capture"
            aria-label={t("录制面板快捷键")}
            disabled={busy}
            onKeyDown={(e) => {
              if (["Tab", "Escape"].includes(e.key)) return;
              e.preventDefault();
              e.stopPropagation();
              if (["Control", "Alt", "Shift"].includes(e.key)) return;
              const next = keyFromEvent(e);
              if (next) {
                setHotkey(next);
                setKeyError("");
              } else setKeyError(t("此按键保留或不受支持，请选择其他组合键。"));
            }}
          >
            <span className="overlay-capture-badge" aria-hidden="true">
              {t("按下任意组合键")}
            </span>
            <span className="overlay-capture-keys">
              {keyLabel(hotkey)
                .split(" + ")
                .map((part, idx) => (
                  <span className="overlay-capture-part" key={`${part}-${idx}`}>
                    {idx > 0 && (
                      <span className="overlay-capture-plus" aria-hidden="true">
                        +
                      </span>
                    )}
                    <kbd>{part}</kbd>
                  </span>
                ))}
            </span>
          </button>
          <p className="muted">
            {t(
              "支持字母、数字及 Ctrl / Alt / Shift 组合。F7 用于性能监控，Home、Escape 和 Windows 键保留。",
            )}
          </p>
          {(keyError || dialogError) && (
            <p className="error" role="alert">
              {t(keyError || dialogError)}
            </p>
          )}
        </Modal>
      )}
    </div>
  );
}
