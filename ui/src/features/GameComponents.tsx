import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, LockKeyhole } from "lucide-react";
import { dateTime, t } from "../i18n";
import { getBridge } from "../bridge";
import { isLockableFile } from "../../../src/shared/component-files.js";
import { Loading, Row } from "../components";
import { errorText, gamePathKey, gameRouteLabels } from "../domain";
import { baseName } from "./pipelineFiles";
import { fileDrift } from "./fileTargets";
import { Facts } from "./TechnicalFacts";
import { GameComponentVersions, canPreviewComponentSelection, type RoutePolicyContext } from "./GameComponentVersions";
import { ENGINE_COMPONENTS, OPTISCALER_COMPONENT } from "../../../src/shared/game-version-policy.js";
import { ActionMenu } from "./GraphicsActions";
import type { useRestoreStatus } from "./useRestoreStatus";
import type { DeploymentOperation, Run } from "./Games";
import type { Inventory, Library, MessageFn } from "../types";

const MAX_CACHED_LIBRARIES = 16;
const cachedGameLibraries = new Map<string, Library>();

function readCachedGameLibrary(dir: string): Library | undefined {
  const key = gamePathKey(dir);
  const hit = cachedGameLibraries.get(key);
  if (!hit) return undefined;
  cachedGameLibraries.delete(key);
  cachedGameLibraries.set(key, hit);
  return hit;
}

function writeCachedGameLibrary(dir: string, library: Library) {
  const key = gamePathKey(dir);
  cachedGameLibraries.delete(key);
  cachedGameLibraries.set(key, library);
  if (cachedGameLibraries.size > MAX_CACHED_LIBRARIES) {
    cachedGameLibraries.delete(cachedGameLibraries.keys().next().value!);
  }
}

export function clearCachedGameLibrary(dir: string) {
  cachedGameLibraries.delete(gamePathKey(dir));
}

// A quick cache miss should not flash placeholder rows between games. The
// container exposes busy state immediately and unmount cancels the timer.
export function GamePanelLoading({ text, footer }: { text: string; footer?: ReactNode }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 120);
    return () => window.clearTimeout(timer);
  }, []);
  return visible ? (
    <>
      <Loading text={text} skeleton="table" delay={0} />
      {footer}
    </>
  ) : null;
}

export type ComponentActionState = {
  canPreview: boolean;
  revalidating?: boolean;
  blockedReason?: string;
  hasRollback: boolean;
  canRollback: boolean;
  overrides: number;
  preview: () => void;
  rollback?: () => void;
};

export function GameComponents({
  onInventory,
  target,
  deployedRoute,
  pendingStack,
  combination, gpuSm, nvidiaPresent, manageNeuralInGraphics = false, focusFixedModel, onOpenGraphics, onBrowse,
  refreshToken,
  active,
  recovery,
  onRefresh,
  onRestore,
  applyReviewed,
  dir,
  run,
  busy,
  message,
  pending,
  presetName,
  onChange,
  onActionState,
  routePolicy,
  onPolicySaved,
  onPreviewOptiScaler,
  onPreviewEngine,
}: {
  active: boolean;
  combination: string[];
  target: string;
  deployedRoute?: string;
  pendingStack?: string;
  gpuSm?: string | null;
  nvidiaPresent?: boolean | null;
  manageNeuralInGraphics?: boolean;
  focusFixedModel?: boolean;
  onOpenGraphics?: () => void;
  onBrowse: () => void;
  refreshToken: number;
  recovery: ReturnType<typeof useRestoreStatus>;
  onRefresh: () => void;
  onRestore: () => void;
  applyReviewed: (operation: DeploymentOperation, exe?: string) => Promise<boolean>;
  dir: string;
  run: Run;
  busy: boolean;
  message: MessageFn;
  pending: Record<string, string>;
  presetName?: string;
  onChange: (pending: Record<string, string>) => void;
  onActionState?: (state: ComponentActionState) => void;
  onInventory: (value: Inventory | null) => void;
  routePolicy?: RoutePolicyContext;
  onPolicySaved?: () => void;
  onPreviewOptiScaler?: () => void;
  onPreviewEngine?: (component: "encore" | "mfg-universal", optionValue: string) => void;
}) {
  const [rev, setRev] = useState(0);
  const [locking, setLocking] = useState(false);
  const lockingRef = useRef(false);
  const request = useMemo(() => ({ dir, rev, active, refreshToken }), [dir, rev, active, refreshToken]);
  const [read, setRead] = useState<{ dir: string; request?: typeof request; library?: Library; error?: string }>(() => {
    const cached = readCachedGameLibrary(dir);
    return cached ? { dir, library: cached } : { dir };
  });
  const current = active && read.request === request;
  const error = current && read.error;
  const library = read.dir === dir ? read.library : readCachedGameLibrary(dir);
  const revalidating = Boolean(!busy && library && !current && !error);
  useEffect(() => {
    if (!request.active) return;
    let alive = true;
    getBridge().libraryComponents(request.dir)
      .then((l) => {
        if (alive) {
          if (!l.ok || !l.inventory?.ok)
            throw Error(l.message || l.inventory?.message || t("组件读取失败"));
          writeCachedGameLibrary(request.dir, l);
          setRead({ dir: request.dir, request, library: l });
          onInventory(l.inventory);
        }
      })
      .catch((e) => {
        if (alive) {
          clearCachedGameLibrary(request.dir);
          setRead({ dir: request.dir, request, error: errorText(e) });
          onInventory(null);
        }
      });
    return () => {
      alive = false;
    };
  }, [request, onInventory]);
  const inventory = library?.inventory;
  const saved = library?.profile?.selected || {};
  const selection = useMemo(
    () => Object.fromEntries(Object.entries({ ...saved, ...pending }).filter(([, value]) => value)),
    [saved, pending],
  );
  const refresh = useCallback(() => setRev((v) => v + 1), []);
  const refreshAll = () => {
    onRefresh();
    refresh();
  };
  const previewSelection = useMemo(
    () => (presetName ? Object.fromEntries(Object.entries(pending).filter(([, id]) => id)) : selection),
    [presetName, pending, selection],
  );
  const previewEligible = useMemo(
    () => canPreviewComponentSelection(library, inventory?.rows, previewSelection, gpuSm, nvidiaPresent, pending, Boolean(presetName)),
    [library, inventory?.rows, previewSelection, gpuSm, nvidiaPresent, pending, presetName],
  );
  const savedReplaceablePoliciesCount = useMemo(
    () => Object.entries(library?.profile?.policies || {}).filter(([k, v]) =>
      !ENGINE_COMPONENTS.includes(k as "encore" | "mfg-universal") && k !== OPTISCALER_COMPONENT && v?.mode && v.mode !== "recommended").length,
    [library?.profile?.policies],
  );
  const canPreview = current && previewEligible && !inventory?.lock;
  const previewBlockedReason = useMemo(() => {
    if (!current || canPreview) return undefined;
    if (inventory?.lock) return t("当前组合已锁定，请先解除锁定。");
    if (!Object.keys(pending).length && !Object.keys(saved).length && !savedReplaceablePoliciesCount) return t("当前没有可预览的版本变更");
    return t("存在不可用的组件版本选择（对应文件未部署或包不在组件库），请先改回「跟随推荐组合」");
  }, [current, canPreview, pending, saved, savedReplaceablePoliciesCount, inventory?.lock]);
  const triggerPreview = useCallback(() => {
    if (!canPreview) return;
    void applyReviewed(token => getBridge().libraryApply(dir, token, pending, "patch", presetName), inventory?.exePath).then(ok => {
      if (ok) onChange({});
    });
  }, [canPreview, dir, pending, presetName, onChange, inventory, applyReviewed]);
  const rollbackId = current ? library?.rollback?.id : undefined;
  const displayRollbackId = library?.rollback?.id;
  const triggerRollback = useMemo(
    () =>
      rollbackId
        ? () => {
            void applyReviewed(token => getBridge().libraryRollback(dir, rollbackId, token), inventory?.exePath).then(ok => {
              if (ok) onChange({});
            });
          }
        : undefined,
    [dir, rollbackId, onChange, inventory, applyReviewed],
  );
  const overrides = new Set([...Object.keys(saved), ...Object.entries(library?.profile?.policies || {})
    .filter(([id, policy]) => !ENGINE_COMPONENTS.includes(id as "encore" | "mfg-universal") &&
      id !== OPTISCALER_COMPONENT && policy.mode !== "recommended").map(([id]) => id)]).size;
  useLayoutEffect(() => {
    onActionState?.({
      canPreview,
      revalidating: revalidating && previewEligible,
      blockedReason: previewBlockedReason,
      hasRollback: Boolean(displayRollbackId),
      canRollback: Boolean(rollbackId),
      overrides,
      preview: triggerPreview,
      rollback: triggerRollback,
    });
  }, [onActionState, canPreview, revalidating, previewEligible, previewBlockedReason, displayRollbackId, rollbackId, overrides, triggerPreview, triggerRollback]);
  const restoreRow = (
    <div className="restore-row" data-has-backup={recovery?.canRestore || undefined}>
      {recovery?.error ? <span className="error" role="alert">
        {t("无法读取备份状态")} · {t(recovery.error)} <button onClick={onRefresh}>{t("重试")}</button>
      </span> : <span className="muted">
        {!recovery ? t("正在检查备份…") : recovery.canRestore
          ? t("使用游戏目录中的原始备份恢复文件。") : t("未检测到可恢复的原始备份文件。")}
      </span>}
      <button
        className="danger"
        disabled={busy || !recovery?.canRestore}
        onClick={() => {
          void run((token) => getBridge().restoreGame(dir, token)).then((ok) => {
            if (ok) onRestore();
          });
        }}
      >
        {t("恢复原始文件")}
      </button>
    </div>
  );
  if (error) {
    return (
      <>
        <div className="error">
          {t(error)}
          <button onClick={refreshAll}>{t("重试")}</button>
        </div>
        {restoreRow}
      </>
    );
  }
  if (!inventory || !library) {
    return <GamePanelLoading text={t("读取组件与版本记录…")} footer={restoreRow} />;
  }
  const lockIssues = inventory.rows.filter(row => row.lockState === "drift").length;
  const changedFiles = inventory.rows.filter(fileDrift).length;
  const sharedFiles = inventory.rows.filter(row => row.scope === "shared").length;
  const executable = inventory.exePath || target;
  const presentCount = inventory.rows.filter(row => row.present).length;
  const missingCount = inventory.rows.length - presentCount;
  const pendingUpdates = Object.keys(pending).length;
  const nativeNeuralRows = inventory.rows.filter(row => row.present && row.nativeNeural);
  const hasLockableFiles = inventory.rows.some(isLockableFile);
  const canToggleLock = Boolean(current && !error && !busy && !locking && (inventory.lock || hasLockableFiles));
  return (
    <div className="tab-panel-body" data-revalidating={revalidating ? "true" : undefined}>
      <div className="section-toolbar">
        <h2 data-verification-target="files">{t("已安装组件与文件")}</h2>
        <ActionMenu><button disabled={busy} onClick={refreshAll}>{t("重新检测文件")}</button></ActionMenu>
      </div>
      {inventory.rows.length > 0 && (
        <div className="component-summary-strip">
          <span className="diag-context-chip" title={t("包含运行库、宿主、插件和配置文件")}>{t("已检测文件")} · <strong>{presentCount}</strong></span>
          {pendingUpdates > 0 && (
            <span className="diag-context-chip" data-tone="warn">{t("待应用版本变更")} · <strong>{pendingUpdates}</strong></span>
          )}
          {changedFiles > 0 && <span className="diag-context-chip" data-tone="warn">{t("指纹已变化")} · <strong>{changedFiles}</strong></span>}
          {lockIssues > 0 && (
            <span className="diag-context-chip" data-tone="warn">{t("偏离锁定")} · <strong>{lockIssues}</strong></span>
          )}
          {missingCount > 0 && (
            <span className="diag-context-chip" data-tone="danger">{t("缺失文件")} · <strong>{missingCount}</strong></span>
          )}
        </div>
      )}
      <Facts className="diag-specs file-context" rows={[
        ["目标程序", executable && <span title={executable} data-copyable>{baseName({rel:executable})}</span>],
        ["已部署方案", deployedRoute ? t(gameRouteLabels[deployedRoute] || deployedRoute) : t("未记录")],
        ["文件范围", sharedFiles ? t("游戏目录 · 跨游戏共享 {0} 项", [sharedFiles]) : t("本游戏目录")],
        ["回滚记录", t(displayRollbackId ? "有可回滚记录" : "暂无记录")],
      ]} />
      {pendingStack && <p className="component-stack-pending">
        <strong>{t("画质页草稿 · 共享运行库")}</strong> <span data-copyable>{pendingStack}</span>
      </p>}
      {nativeNeuralRows.length > 0 && (
        <details className="advanced">
          <summary><ChevronRight size={16} />{t("检测到游戏原生神经渲染组件")}</summary>
          <div className="native-neural-list">
            {nativeNeuralRows.map(row => <div className="path" key={row.rel}>{row.rel}</div>)}
          </div>
        </details>
      )}
      <div className="settings-table version-lock">
        <Row
          label={
            inventory.lock
              ? inventory.lock.at
                ? t("当前组合已锁定 · {0}", [dateTime(inventory.lock.at)])
                : t("当前组合已锁定")
              : t("版本未锁定")
          }
          hint={
            lockIssues
              ? t("检测到 {0} 项文件偏离锁定或缺失，建议核对下方状态", [lockIssues])
              : current && !inventory.lock && !hasLockableFiles
                ? t("当前没有可锁定的组件文件。")
                : t("锁定后，管理器会阻止组件文件被替换")
          }
        >
          <button
            disabled={!canToggleLock}
            onClick={() => {
              if (!canToggleLock || lockingRef.current) return;
              const nextLock = !inventory.lock;
              lockingRef.current = true;
              setLocking(true);
              void getBridge()
                .componentLock(dir, nextLock)
                .then((r) => {
                  if (!r.ok) throw Error(r.message);
                  refresh();
                })
                .catch((e) => message(errorText(e), "error"))
                .finally(() => {
                  lockingRef.current = false;
                  setLocking(false);
                });
            }}
          >
            <LockKeyhole size={16} />
            {inventory.lock ? t("解除锁定") : t("锁定当前组合")}
          </button>
        </Row>
      </div>
      <GameComponentVersions key={dir} preset={Boolean(presetName)} dir={dir} message={message} library={library} rows={inventory.rows} pending={pending}
        combination={combination} gpuSm={gpuSm} nvidiaPresent={nvidiaPresent} manageNeuralInGraphics={manageNeuralInGraphics}
        focusFixedModel={focusFixedModel} onOpenGraphics={onOpenGraphics} busy={busy || !current} onChange={onChange}
        onBrowse={onBrowse} routePolicy={routePolicy}
        onPolicySaved={() => { clearCachedGameLibrary(dir); refresh(); onPolicySaved?.(); }}
        onPreviewOptiScaler={onPreviewOptiScaler}
        onPreviewEngine={onPreviewEngine}/>
      {restoreRow}
    </div>
  );
}
