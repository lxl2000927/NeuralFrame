import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  ExternalLink,
  Package,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { createPortal } from "react-dom";
import { t, dateTime, useLanguage } from "../i18n";
import { Modal, Select } from "../components";
import { LibrarySearch } from "../GlassControls";
import { SlidingSegments } from "../SlidingSegments";
import { LibraryHistoryRows } from "./LibraryHistoryRows";
import { size } from "../domain";
import { getBridge } from "../bridge";
import { DownloadAction } from "./DownloadAction";
import {
  applicationLabels,
  applicationVerdict,
  catalogAdditionResolver,
  libraryCategory,
  emptyFilters,
  filterLibrary,
  groupLibrary,
  localState,
  pairedXeMfgEngine,
  versionLabel,
  versionAcquisition,
  versionSourceDetails,
  versionSources,
  versionProjectEvidence,
} from "./libraryCatalog";
import type { CatalogFilters, ComponentGroup, LibraryVersion } from "./libraryCatalog";
import type { ComponentAddition, Library, Updates } from "../types";
import "./Library.css";
import "./LibraryAdditions.css";

const noAdditions: ComponentAddition[] = [];
const noRecentReleases = new Set<Updates["candidates"][number]>();

function additionLabel(item: ComponentAddition) {
  return [item.repo, item.tag, item.version !== item.tag && item.version, item.assetName].filter(Boolean).join(" · ");
}

const categories = [
  ["all", "全部"],
  ["nr", "神经渲染"],
  ["fg", "帧生成"],
  ["runtime", "运行库与加载"],
  ["internal", "软件内置"],
];
const CategoryPicker = memo(function CategoryPicker({groups, data, category, onChange}: {
  groups: ComponentGroup[]; data: Library; category: string; onChange: (value: string) => void;
}) {
  useLanguage();
  const counts = new Map<string, number>([["all", groups.length]]);
  for (const {component} of groups) {
    const id = libraryCategory(component, data);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  const options = categories.map(([value, label]) => {
    const count = counts.get(value) || 0;
    return {value, name:t(label), count, countLabel:t("{0} 类", [count])};
  });
  return <div className="component-category-picker">
    <SlidingSegments className="component-category-segments" label={t("组件分类")} value={category}
      items={options.map(({value, name, count, countLabel}) => ({
        value, label:<span className="component-category-label">{name} <span className="component-category-count" aria-hidden="true">{count}</span>
          <span className="component-count-description">{countLabel}</span></span>,
      }))} onChange={onChange}/>
    <div className="component-category-menu">
      <span>{t("组件分类")}</span>
      <Select label="组件分类" value={category} onChange={onChange}
        options={options.map(({value, name, countLabel}) => [value, name + " · " + countLabel])}/>
    </div>
  </div>;
});
const purposes: Record<string, string> = {
  "dlss-nr": "神经渲染模型；不同来源和架构的版本分别保留。",
  "renodx-nr": "在 ReShade / RenoDX 路线中调用神经渲染模型。",
  "renodx-multipass": "为多通道渲染路线提供配套处理。",
  feeder: "为 Feeder 路线提供图像输入与宿主程序；不等于帧生成解锁。",
  "mfg-renodx":
    "RenoDX 多帧生成插件；支持条件内为 RTX 20–40 提供解锁，为 RTX 50 提供原生多帧生成控制。",
  "mfg-universal":
    "独立加载器，提供多帧生成与神经渲染控制；RTX 50 使用原生多帧生成。",
  "xemfg-intel": "Intel XeFG 帧生成与 XeLL 低延迟运行库，为 XeMFG 提供配套文件。",
  "dlss-fg":
    "帧生成运行库；需游戏或渲染后端提供对应输入。RTX 50 原生支持多帧生成。",
  "dlss-sr": "DLSS 超分辨率运行库；用于游戏已支持的超分链路。",
  streamline: "连接 DLSS 功能的配套运行库，随安装路线成组部署。",
  "dlss-rr": "光线重建运行库；仅在游戏支持相应功能时使用。",
  reshade: "加载 RenoDX 插件和相关图像处理组件。",
  optiscaler: "可选的图形功能转接路线；下载新版本不会自动替换当前路线。",
  encore: "集成超分、神经渲染与帧生成的可选后端；部分无原生补帧游戏也可使用。",
  preloader: "32 位旧游戏的配套预加载器。",
  localization: "游戏内中文面板适配，随软件维护。",
  overlay: "游戏内 F8 叠加层，随软件维护。",
};
const localLabels = {
  cached: "已入库",
  missing: "未下载",
  damaged: "文件异常",
};
// These describe supported combinations, not new installation selections.
const dependencies: Record<string, string> = {
  "dlss-nr":
    "模型需要神经渲染后端调用；可用于已适配的 RenoDX、独立加载或 Encore 路线，单独下载不会启用渲染。",
  "renodx-nr":
    "需要支持插件的 ReShade、兼容的神经渲染模型及游戏图像输入；由游戏页核对安装条件。",
  "renodx-multipass":
    "与支持多通道的神经渲染路线配套，不是独立的模型或帧生成运行库。",
  feeder:
    "包含图像输入插件、宿主与着色器；与 ReShade 及神经渲染模型配套，组件按路线成组准备。",
  "mfg-renodx":
    "DLSS-G 路线需要对应的原生帧生成链路和 ReShade / RenoDX 加载环境；其他后端按对应版本的项目说明检查。",
  "mfg-universal":
    "独立加载器与运行库按路线配套；鸣潮可在已适配引擎版本中选择，保留启动器校验文件。",
  "xemfg-intel": "独立 XeMFG 将 Intel XeSS SDK 3.0.2 与所选的 MFG Unlocker 配套使用。OptiScaler 插件路线会校验游戏已有的宿主和 Intel 运行库。",
  "dlss-fg":
    "需要游戏或已适配后端提供帧生成输入；只替换这个 DLL 不会为游戏新增补帧链路。",
  "dlss-sr":
    "用于游戏已有的 DLSS 超分链路；是否可以替换，由游戏页的文件检查与安装预览决定。",
  streamline: "与所选 DLSS 运行库成组部署；不要按版本号单独混搭。",
  "dlss-rr":
    "需要游戏提供光线重建支持及对应输入；下载 DLL 不会增加游戏原本没有的功能。",
  reshade:
    "为 RenoDX、Feeder 和支持的面板插件提供加载环境；需匹配游戏位数与图形 API。",
  encore:
    "需匹配支持的引擎、图形 API 与固定配套运行库；在游戏页选择 Encore 并预览安装条件。",
  optiscaler:
    "需游戏具备可适配的超分接口及受支持的图形 API；由游戏页检查路线是否可用。",
  overlay:
    "NeuralFrame 面板需要支持插件的 ReShade；主题与快捷键在叠加层页设置。",
};
function componentPurpose(component: string, name: string, row: LibraryVersion) {
  return pairedXeMfgEngine(row)
    ? "此版本提供实验性 XeMFG，可用于符合条件的 AMD、Intel 和 NVIDIA 显卡。DLSS-G 与 DLSS 神经渲染需要兼容的 NVIDIA 显卡。"
    : purposes[component] || name;
}

function verdict(row: LibraryVersion, gpuSm: string | null, nvidiaPresent?: boolean | null) {
  const result = applicationVerdict(row, gpuSm, nvidiaPresent);
  for (const field of [
    "label",
    "availability",
    "reason",
    "next",
    "shortReason",
    "nextShort",
    "downloadLabel",
    "evidence",
  ] as const)
    result[field] = t(result[field]);
  return result;
}

type Actions = {
  busy: boolean;
  checking?: boolean;
  downloadVersion: (id: string, cached: boolean) => Promise<boolean>;
  gpuSm: string | null;
  nvidiaPresent?: boolean | null;
};
function VersionAction({
  row,
  busy,
  checking = false,
  downloadVersion,
  info,
}: { row: LibraryVersion; info: ReturnType<typeof applicationVerdict> } & Actions) {
  const { pack } = row;
  const acquisition = versionAcquisition(row);
  const { candidate, cached } = acquisition;
  return (
    <div
      className="component-action"
      title={
        checking
          ? t("正在检查组件版本，完成后可下载或校验。")
          : acquisition.notice
            ? t(acquisition.notice)
            : undefined
      }
    >
      {pack ? (
        <DownloadAction
          kind="runtime"
          id={pack.id}
          cached={cached}
          disabled={busy || checking}
          blocked={checking}
          label={info.downloadLabel}
        />
      ) : candidate?.releaseOnly ? (
        <span className="muted">{t("仅发布记录")}</span>
      ) : candidate ? (
        <DownloadAction
          id={candidate.downloadId || candidate.id}
          cached={cached}
          label={info.downloadLabel}
          disabled={busy || checking || acquisition.disabled}
          blocked={checking || acquisition.disabled}
          onStart={() =>
            void downloadVersion(candidate.downloadId || candidate.id, cached)
          }
        />
      ) : (
        <span className="muted">
          {t(info.state === "internal" ? "随软件维护" : "本地导入记录")}
        </span>
      )}
      {pack?.size || candidate?.size ? (
        <small>{size(pack?.size || candidate?.size || 0)}</small>
      ) : null}
    </div>
  );
}

function SourceLink({ url, label }: { url: string; label: string }) {
  const [error, setError] = useState(false);
  return (
    <>
      <button
        className="component-text-button source-link"
        onClick={async () => {
          try {
            setError(
              !(await getBridge().openProject({ componentSource: url })),
            );
          } catch {
            setError(true);
          }
        }}
      >
        {label}
        <ExternalLink size={13} />
      </button>
      {error && (
        <small role="alert">
          {t("无法打开项目链接")}
          <br />
          {url}
        </small>
      )}
    </>
  );
}

function CopyChip({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);
  return (
    <button
      type="button"
      className="component-copy-chip"
      data-copied={copied || undefined}
      aria-label={t(copied ? "已复制" : label)}
      title={t(copied ? "已复制" : label)}
      onClick={() => {
        void getBridge().copyText(value).then((ok) => {
          if (!ok) return;
          setCopied(true);
          if (timer.current) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
    </button>
  );
}

function VersionDetails({
  row,
  component,
  data,
  onClose,
  onPaired,
  onPrev,
  onNext,
  positionLabel,
  recent = noRecentReleases,
  located,
  ...actions
}: {
  row: LibraryVersion;
  component: string;
  data: Library;
  onClose: () => void;
  onPaired?: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  positionLabel?: string;
  recent?: Set<Updates["candidates"][number]>;
  located?: ComponentAddition | null;
} & Actions) {
  const [closing, setClosing] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    const list = panel.current?.closest(".page-slot")?.querySelector<HTMLElement>(".library-page");
    const background = [
      ...document.querySelectorAll<HTMLElement>(".titlebar, .sidebar, .appbar"),
      ...(list ? [list] : []),
    ];
    const previous = background.map((element) => element.inert);
    background.forEach((element) => { element.inert = true; });
    return () => background.forEach((element, index) => { element.inert = previous[index]; });
  }, []);
  useEffect(() => {
    setClosing(false);
    if (panel.current) panel.current.scrollTop = 0;
  }, [row.id]);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(onClose, 180);
    return () => window.clearTimeout(timer);
  }, [closing, onClose]);
  const close = useCallback(() => {
    if (
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      document.documentElement.dataset.safeGraphics === "true"
    )
      onClose();
    else setClosing(true);
  }, [onClose]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        panel.current?.closest("[hidden]") ||
        document.querySelector("dialog[open]")
      )
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        if (event.key === "ArrowUp" && onPrev) {
          event.preventDefault();
          onPrev();
        } else if (event.key === "ArrowDown" && onNext) {
          event.preventDefault();
          onNext();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [close, onPrev, onNext]);
  const trapFocus = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab") return;
    const root = panel.current?.closest<HTMLElement>(".component-drawer");
    if (!root) return;
    const items = [...root.querySelectorAll<HTMLElement>(
      'button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])',
    )].filter((element) =>
      !element.hasAttribute("disabled") &&
      element.tabIndex >= 0 &&
      element.getClientRects().length > 0 &&
      !element.closest("[inert]"));
    if (!items.length) {
      event.preventDefault();
      root.focus();
      return;
    }
    const first = items[0], last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !root.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !root.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  };
  const info = verdict(row, actions.gpuSm, actions.nvidiaPresent);
  const acquisition = versionAcquisition(row);
  const candidate = acquisition.candidate;
  const name = data.definitions[component]?.name || component;
  const sources = versionSourceDetails(row);
  const project = versionProjectEvidence(row);
  return (
    <div className="component-sheet">
      <div className="component-scrim" aria-hidden="true" onClick={close}/>
    <aside
      className={`component-drawer${closing ? " is-closing" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={trapFocus}
    >
      <header>
        <div className="component-drawer-heading">
          <small>
            <Package size={13} aria-hidden="true" />
            {t("组件详情")}
            {positionLabel && <span className="component-drawer-position">{positionLabel}</span>}
          </small>
          <h2 id={titleId}>{t(name)}</h2>
        </div>
        <div className="component-drawer-controls">
          <button
            ref={closeButton}
            type="button"
            className="component-drawer-close"
            aria-label={t("关闭详情")}
            title={`${t("关闭详情")} (Esc)`}
            onClick={close}
          >
            <X size={16} aria-hidden="true" />
          </button>
          {(onPrev || onNext) && (
            <div className="component-drawer-nav">
              <button
                type="button"
                className="component-drawer-nav-btn"
                disabled={!onPrev}
                aria-label={t("上一项")}
                title={`${t("上一项")} (Alt+↑)`}
                onClick={onPrev}
              >
                <ChevronUp size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="component-drawer-nav-btn"
                disabled={!onNext}
                aria-label={t("下一项")}
                title={`${t("下一项")} (Alt+↓)`}
                onClick={onNext}
              >
                <ChevronDown size={15} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </header>
      <div className="component-drawer-body" ref={panel}>
        <div className="component-drawer-content" key={row.id}>
        <p className="component-detail-purpose">
          {t(componentPurpose(component,name,row))}
        </p>
        {located && <p className="component-located-release"><span className="component-recent-badge">{t("最近新增")}</span> {additionLabel(located)}</p>}
        <dl className="component-detail-meta">
          <div>
            <dt>{t("版本")}</dt>
            <dd>
              <strong data-copyable>{versionLabel(row)}</strong>
              <CopyChip value={versionLabel(row)} label="复制版本号" />
              {row.pack && (
                <span className="component-paired">{t("配套版本")}</span>
              )}
            </dd>
          </div>
          <div>
            <dt>{t("组件来源")}</dt>
            <dd>
              {sources.map((source) => (
                <div className="component-source-detail" key={source.name}>
                  {source.url ? (
                    <SourceLink url={source.url} label={source.name} />
                  ) : (
                    <span>{t(source.name)}</span>
                  )}
                </div>
              ))}
            </dd>
          </div>
          <div>
            <dt>{t("本地文件")}</dt>
            <dd>
              <span className="component-local-state" data-state={localState(row)}>
                {t(localLabels[localState(row)])}
              </span>
            </dd>
          </div>
          {!!(row.pack?.size || candidate?.size) && (
            <div>
              <dt>{t("下载大小")}</dt>
              <dd>{size(row.pack?.size || candidate?.size || 0)}</dd>
            </div>
          )}
        </dl>
        <section className="component-verdict" data-state={info.state}>
          <div className="component-verdict-heading">
            <h3>{t("NeuralFrame 支持情况")}</h3>
            <span className="component-support-badge" data-state={info.state}>
              {info.label}
            </span>
          </div>
          <dl className="component-verdict-facts">
            <div className="component-application">
              <dt>{t("能否应用")}</dt>
              <dd>{info.availability}</dd>
            </div>
            <div>
              <dt>{t("原因")}</dt>
              <dd>{info.reason}</dd>
            </div>
            <div>
              <dt>{t("下一步")}</dt>
              <dd>{info.next}</dd>
            </div>
          </dl>
          <small className="component-evidence-note">{info.evidence}</small>
          {component === "dlss-nr" && (
            <small>
              {t("本机 CUDA：{0} · 模型 CUDA：{1}", [
                actions.gpuSm ? "sm_" + actions.gpuSm : "—",
                row.modelRequirements?.architectures
                  .map((sm) => "sm_" + sm)
                  .join(" / ") || "—",
              ])}
            </small>
          )}
        </section>
        <section className="component-detail-section component-project-evidence">
          <div className="component-section-heading">
            <h3>{t("支持范围与测试记录")}</h3>
            <span className="muted">{t(project.label)}</span>
          </div>
          <p className="muted">{t(project.summary)}</p>
          {!!project.records.length && (
            <dl className="component-project-records">
              {project.records.map((record, index) => (
                <div key={record.scope + index}>
                  <dt>{t(record.scope)}</dt>
                  <dd>
                    <span>{t(record.status)}</span>
                    {record.detail && <small>{t(record.detail)}</small>}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          <div className="component-project-links">
            {project.sources.map((source) => (
              <SourceLink
                key={source.url}
                url={source.url}
                label={t(source.label || "查看项目说明")}
              />
            ))}
          </div>
          {project.checkedAt && (
            <small className="muted">
              {t("资料核对日期：{0}", [dateTime(project.checkedAt)])}
            </small>
          )}
        </section>
        <section className="component-detail-section">
          <h3>{t("配套依赖与适用路线")}</h3>
          <p>
            {t(
              (pairedXeMfgEngine(row) ? "独立 XeMFG 配套使用 Intel XeFG 和 XeLL 3.0.2。插件版需游戏中已有适配的 OptiScaler 10 宿主及 Intel 运行库。鸣潮沿用独立加载器和游戏原版 DLSS 文件。" : dependencies[component]) ||
                "随软件或所选安装路线维护，无需手动组合。",
            )}
          </p>
          <p className="muted">
            {t("具体游戏能否使用，以游戏页的安装预览和运行诊断为准。")}
          </p>
        </section>
        <section className="component-detail-section">
          <h3>{t("发布与入库记录")}</h3>
          {candidate?.publishedAt && (
            <small className="muted">
              {t("发布时间：{0}", [dateTime(candidate.publishedAt)])}
            </small>
          )}
          {row.releases.map((release) => (
            <dl className="component-detail-facts" key={release.id}>
              <div>
                <dt>{t("发布标签")}</dt>
                <dd>{release.releaseOnly && release.releaseUrl
                  ? <SourceLink url={release.releaseUrl} label={release.tag} />
                  : <span data-copyable>{release.tag}</span>}
                  {recent.has(release) && <span className="component-recent-badge">{t("最近新增")}</span>}
                </dd>
              </div>
              {!release.releaseOnly && <div>
                <dt>{t("下载文件")}</dt>
                <dd data-copyable>{release.name}</dd>
              </div>}
              {release.catalogModelId && (
                <div>
                  <dt>{t("模型标识")}</dt>
                  <dd data-copyable>{release.catalogModelId}</dd>
                </div>
              )}
            </dl>
          ))}
          {row.packages.map((pkg) => (
            <p key={pkg.id} data-copyable>{t("入库版本 {0}", [pkg.version])}</p>
          ))}
          <small className="muted">
            {t(
              "发布标签、入库版本和 DLL 文件版本可能不同；同名模型按文件指纹区分。来源记录不能证明社区是否修改过文件。",
            )}
          </small>
        </section>
        <details className="component-file-details">
          <summary>{t("文件、缓存与指纹")}</summary>
          <div className="component-copy-row">
            <p className="path">{row.pack?.cacheRoot || data.root}</p>
            <CopyChip value={row.pack?.cacheRoot || data.root} label="复制路径" />
          </div>
          {row.pack?.sha256 && (
            <div className="component-copy-row">
              <p className="path">
                {t("配套压缩包 SHA-256")}
                <br />
                {row.pack.sha256}
              </p>
              <CopyChip value={row.pack.sha256} label="复制文件指纹" />
            </div>
          )}
          {!row.pack && candidate?.sha256 && (
            <div className="component-copy-row">
              <p className="path">
                {t("下载文件 SHA-256")}
                <br />
                {candidate.sha256}
              </p>
              <CopyChip value={candidate.sha256} label="复制文件指纹" />
            </div>
          )}
          {row.pack?.files?.map((file) => (
            <div className="component-file" key={file.path}>
              <code>{file.path}</code>
              <small>{size(file.size)}</small>
              <div className="component-copy-row">
                <code>{file.sha256}</code>
                {file.sha256 && <CopyChip value={file.sha256} label="复制文件指纹" />}
              </div>
            </div>
          ))}
          {row.packages.map((pkg) => (
            <div key={pkg.id}>
              <div className="component-copy-row">
                <p className="path">
                  {data.root}
                  {"/packages/"}
                  {pkg.id}
                </p>
                <CopyChip value={`${data.root}/packages/${pkg.id}`} label="复制路径" />
              </div>
              {pkg.files?.map((file) => (
                <div className="component-file" key={file.rel}>
                  <code>{file.rel}</code>
                  <small>
                    {[file.version, size(file.size)]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                  <div className="component-copy-row">
                    <code>{file.sha256}</code>
                    {file.sha256 && <CopyChip value={file.sha256} label="复制文件指纹" />}
                  </div>
                </div>
              ))}
            </div>
          ))}
          {!row.pack?.files?.length &&
            !row.packages.some((p) => p.files?.length) && (
              <p>{t("文件明细将在入库校验后显示。")}</p>
            )}
        </details>
        </div>
      </div>
      <footer>
        <p
          className={`component-download-note${acquisition.disabled && candidate ? " error" : ""}`}
          role="status"
        >
          {t(
            actions.checking
              ? "正在检查组件版本，完成后可下载或校验。"
              : acquisition.notice ||
                  "下载与校验只处理组件库，不会自动应用到游戏。",
          )}
        </p>
        <div className="component-detail-actions">
          {onPaired ? (
            <button onClick={onPaired}>{t("查看配套版本")}</button>
          ) : (
            <span
              className="component-local-state"
              data-state={localState(row)}
            >
              {t(localLabels[localState(row)])}
            </span>
          )}
          <VersionAction row={row} info={info} {...actions} />
        </div>
      </footer>
    </aside>
    </div>
  );
}

type RowProps = Actions & {
  row: LibraryVersion;
  component: string;
  name: string;
  history?: boolean;
  selected: boolean;
  historyCount?: number;
  recent?: ComponentAddition[];
  groupAdditions?: number;
  expanded?: boolean;
  onToggle: (component: string) => void;
  onDetails: (component: string, id: string, trigger: HTMLButtonElement) => void;
};

const CatalogVersionRow = memo(function CatalogVersionRow({
  row, component, name, history, selected, historyCount = 0, recent = noAdditions, groupAdditions = 0, expanded, onToggle, onDetails, ...actions
}: RowProps) {
  useLanguage();
  const info = applicationVerdict(row, actions.gpuSm, actions.nvidiaPresent);
  const project = versionProjectEvidence(row);
  const version = versionLabel(row);
  const additionalVersions = [...new Set(recent.map(item => item.version).filter(label => label !== version))];
  const source = versionSources(row).map(source => t(source)).join(" · ");
  const purpose = history ? "" : t(componentPurpose(component, name, row));
  const state = localState(row);
  const nameTrigger = useRef<HTMLButtonElement>(null);
  return (
    <tr
      data-version-id={row.id}
      data-history={history || undefined}
      data-selected={selected || undefined}
      onClick={(event) => {
        if (window.getSelection()?.toString()) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest("button, a, input, select, summary, [data-copyable]")) return;
        if (nameTrigger.current) onDetails(component, row.id, nameTrigger.current);
      }}
    >
      <td>
        {history ? (
          <button ref={nameTrigger} className="component-text-button component-name component-history-name"
            aria-label={t("查看 {0} 版本：{1}", [name, version])}
            onClick={event => onDetails(component, row.id, event.currentTarget)}>
            <span aria-hidden="true">↳</span><span>{name}</span><ChevronRight size={14} />
          </button>
        ) : (
          <>
            <div className="component-heading">
              <button ref={nameTrigger} className="component-text-button component-name"
                onClick={event => onDetails(component, row.id, event.currentTarget)}>
                {name}<ChevronRight size={14} />
              </button>
              {groupAdditions > 0 && <span className="component-recent-badge">{t("新增 {0} 项", [groupAdditions])}</span>}
            </div>
            <div className="component-description"><span title={purpose}>{purpose}</span></div>
          </>
        )}
      </td>
      <td>
        <div className="component-version-label">
          <strong title={version} data-copyable>{version}</strong>
          {row.releases[0]?.prerelease && <small>{t("预发布")}</small>}
          {row.pack && <span className="component-paired">{t("配套")}</span>}
        </div>
        {recent.length > 0 && <span className="component-recent-badge" title={recent.map(additionLabel).join("\n")}>
          {[t("最近新增"), ...additionalVersions].join(" · ")}
        </span>}
        <small className="component-source" title={source}>{source}</small>
      </td>
      <td>
        <span className="component-local-state" data-state={state}>{t(localLabels[state])}</span>
      </td>
      <td>
        <div className="component-project-summary" title={t(project.summary)}>
          <span>{t("项目说明")}</span><span>{t(project.label)}</span>
        </div>
        <div className="component-software-summary">
          <span>{t("软件支持")}</span>
          <button className="component-text-button component-status" data-state={info.state}
            title={t(info.availability)} onClick={event => onDetails(component, row.id, event.currentTarget)}>
            {t(info.label)}<ChevronRight size={12} />
          </button>
        </div>
      </td>
      <td>
        <div className="component-row-actions">
          <VersionAction row={row} info={info} {...actions} />
          {historyCount > 0 && <button className="component-history-toggle"
            aria-label={t(expanded ? "收起 {0} 的历史版本（{1}）" : "展开 {0} 的历史版本（{1}）", [name, historyCount])}
            aria-expanded={expanded} onClick={() => onToggle(component)}>
            <span>{t("历史版本")}</span>
            <span className="component-history-count">{historyCount}</span>
            <ChevronDown size={14} />
          </button>}
        </div>
      </td>
    </tr>
  );
});

export function LibraryComponents({
  active,
  data,
  candidates,
  recentAdditions = noAdditions,
  locateAddition,
  toolbar,
  ...actions
}: {
  active: boolean;
  data: Library;
  candidates: Updates["candidates"];
  recentAdditions?: ComponentAddition[];
  locateAddition?: { item: ComponentAddition; request: number } | null;
  toolbar?: ReactNode;
} & Actions) {
  const [savedFilters, setFilters] = useState<CatalogFilters>(emptyFilters);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterId = useId();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [showInternal, setShowInternal] = useState(false);
  const catalog = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [selected, setSelected] = useState<{
    component: string;
    id: string;
  } | null>(null);
  const [located, setLocated] = useState<ComponentAddition | null>(null);
  const [bypassFilters, setBypassFilters] = useState(false);
  const [revealedComponent, setRevealedComponent] = useState<string | null>(null);
  const handledLocate = useRef<number | null>(null);
  const beforeLocate = useRef<{page:HTMLElement; top:number} | null>(null);
  useLayoutEffect(() => {
    if (!active) {
      setSelected(null);
      setLocated(null);
      setBypassFilters(false);
      setRevealedComponent(null);
      opener.current = null;
      beforeLocate.current = null;
    }
    if (!active || !locateAddition) {
      handledLocate.current = null;
      return;
    }
    if (handledLocate.current === locateAddition.request) return;
    handledLocate.current = locateAddition.request;
    opener.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    const page = catalog.current?.closest<HTMLElement>(".page-scroll");
    if (page && !beforeLocate.current) beforeLocate.current = {page, top:page.scrollTop};
    setSelected(null);
    setLocated(locateAddition.item);
    setBypassFilters(true);
    setRevealedComponent(locateAddition.item.component);
  }, [active, locateAddition]);
  const preserveScroll = useCallback((change: () => void) => {
    const page = catalog.current?.closest<HTMLElement>(".page-scroll");
    const top = page?.scrollTop;
    change();
    if (page && top != null)
      window.requestAnimationFrame(() => {
        page.scrollTop = top;
      });
  }, []);
  const openDetails = useCallback((component: string, id: string, trigger: HTMLButtonElement) => {
    opener.current = trigger;
    preserveScroll(() => setSelected({ component, id }));
  }, [preserveScroll]);
  const toggleHistory = useCallback((component: string) => {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(component)) next.delete(component);
      else next.add(component);
      return next;
    });
  }, []);
  const closeDetails = useCallback(() => {
    const origin = beforeLocate.current;
    beforeLocate.current = null;
    setLocated(null);
    setBypassFilters(false);
    setRevealedComponent(null);
    if (!origin) {
      preserveScroll(() => setSelected(null));
      return;
    }
    const trigger = opener.current;
    setSelected(null);
    window.requestAnimationFrame(() => {
      origin.page.scrollTop = origin.top;
      const target = trigger?.isConnected && trigger.getClientRects().length ? trigger
        : catalog.current?.querySelector<HTMLButtonElement>("[data-recent-additions]") || searchInput.current;
      target?.focus({preventScroll:true});
    });
  }, [preserveScroll]);
  useLayoutEffect(() => {
    if (selected || located) return;
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
    opener.current = null;
  }, [selected, located]);
  const groups = useMemo(
    () => groupLibrary(data, candidates),
    [data, candidates],
  );
  const selectCategory = useCallback((category: string) =>
    setFilters(current => current.category === category ? current : {...current, category}), []);
  const resolveAddition = useMemo(() => catalogAdditionResolver(groups), [groups]);
  const recent = useMemo(() => {
    const rows = new Map<LibraryVersion, ComponentAddition[]>();
    const releases = new Set<Updates["candidates"][number]>();
    for (const item of recentAdditions) {
      const target = resolveAddition(item);
      if (!target) continue;
      const matches = rows.get(target.row);
      if (matches) matches.push(item);
      else rows.set(target.row, [item]);
      for (const release of target.releases) releases.add(release);
    }
    return {rows, releases};
  }, [resolveAddition, recentAdditions]);
  const locatedRow = located && resolveAddition(located)?.row;
  const bypassing = bypassFilters && (!!locatedRow || !!selected);
  const filters = bypassing ? emptyFilters : savedFilters;
  const deferredQuery = useDeferredValue(savedFilters.query);
  const {category, local, application, source} = filters;
  const resultQuery = bypassing ? "" : deferredQuery;
  const effectiveFilters = useMemo(() => ({query:resultQuery, category, local, application, source}),
    [resultQuery, category, local, application, source]);
  const filtering =
    !!effectiveFilters.query.trim() ||
    [
      effectiveFilters.local,
      effectiveFilters.application,
      effectiveFilters.source,
    ].some((value) => value !== "all");
  const filtered = useMemo(() => filterLibrary(groups, data, effectiveFilters, actions.gpuSm, actions.nvidiaPresent),
    [groups, data, effectiveFilters, actions.gpuSm, actions.nvidiaPresent]);
  const visible = filtered.filter(
    (g) =>
      !data.definitions[g.component]?.internal ||
      g.component === located?.component ||
      (bypassing && g.component === revealedComponent) ||
      showInternal ||
      filtering ||
      filters.category === "internal",
  );
  const sources = useMemo(() => [
    ...new Set(groups.flatMap((g) => g.versions.flatMap(versionSources))),
  ].sort(), [groups]);
  const patch = (value: Partial<CatalogFilters>) =>
    setFilters((current) => ({ ...current, ...value }));
  // The details drawer can resolve an addition outside the current filters,
  // including versions that have never been rendered by the paginated history.
  const selectedGroup = groups.find(g => g.component === (located?.component || selected?.component));
  const selectedRow = locatedRow || selectedGroup?.versions.find(row => row.id === selected?.id);
  useLayoutEffect(() => {
    if (!locatedRow) return;
    const row = catalog.current?.querySelector<HTMLElement>(`tr[data-version-id="${CSS.escape(locatedRow.id)}"]`);
    row?.scrollIntoView({block:"center", behavior:"instant"});
  }, [locatedRow]);
  const paired = selectedGroup && selectedGroup.versions.find((v) => v.pack);
  const navigableRows = useMemo(() => {
    const items: { component: string; row: LibraryVersion }[] = [];
    if (!selectedRow) return items;
    for (const { component, versions } of visible) {
      if (!versions.length) continue;
      items.push({ component, row: versions[0] });
      const revealing = (!!locatedRow && located?.component === component) || (bypassing && revealedComponent === component);
      if ((expanded.has(component) || revealing || filtering) && versions.length > 1) {
        for (const row of versions.slice(1)) items.push({ component, row });
      }
    }
    return items;
  }, [visible, expanded, filtering, located, locatedRow, bypassing, revealedComponent, selectedRow]);
  const selectedIndex = selectedGroup && selectedRow
    ? navigableRows.findIndex((item) => item.component === selectedGroup.component && item.row.id === selectedRow.id)
    : -1;
  const selectNavItem = useCallback((index: number) => {
    const target = navigableRows[index];
    if (!target) return;
    setLocated(null);
    setSelected({ component: target.component, id: target.row.id });
    const rowEl = catalog.current?.querySelector<HTMLElement>(`tr[data-version-id="${CSS.escape(target.row.id)}"]`);
    rowEl?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [navigableRows]);
  const versionCount = visible.reduce((n, g) => n + g.versions.length, 0);
  const totalVersions = useMemo(() => groups.reduce((n, g) => n + g.versions.length, 0), [groups]);
  const filterChips = [
    { key: "query" as const, value: filters.query.trim(), label: t("搜索") },
    {
      key: "local" as const,
      value:
        filters.local === "all"
          ? ""
          : t(localLabels[filters.local as keyof typeof localLabels]),
      label: t("本地"),
    },
    {
      key: "application" as const,
      value:
        filters.application === "all"
          ? ""
          : t(applicationLabels[filters.application]),
      label: t("应用"),
    },
    {
      key: "source" as const,
      value: filters.source === "all" ? "" : t(filters.source),
      label: t("来源"),
    },
  ].filter((chip) => chip.value);
  return (
    <div className="component-catalog" ref={catalog}>
      <div className="component-toolbar">
        <LibrarySearch input={searchInput} label={t("搜索组件")} placeholder={t("搜索名称、版本、文件或来源…")}
          value={filters.query} change={query => patch({ query })}/>
        {toolbar}
      </div>
      <div className="component-navigation">
        <CategoryPicker groups={groups} data={data} category={filters.category} onChange={selectCategory}/>
        <button
          type="button"
          className="component-filter-toggle"
          aria-expanded={filtersOpen}
          aria-controls={filterId}
          onClick={() => setFiltersOpen((value) => !value)}
        >
          <SlidersHorizontal size={14} aria-hidden="true" />
          {t("筛选")}
          {filterChips.filter((chip) => chip.key !== "query").length > 0 && (
            <span className="managed-count">
              {filterChips.filter((chip) => chip.key !== "query").length}
            </span>
          )}
        </button>
        <span
          className="component-result-count"
          data-measure={t("显示 {0} 类组件 · {1} 个版本", [groups.length, totalVersions])}
          title={t("版本数量包含折叠的历史版本与其他来源。")}
        >
          <span aria-live="polite">{t("显示 {0} 类组件 · {1} 个版本", [visible.length, versionCount])}</span>
        </span>
      </div>
      <div id={filterId} className="component-filters" hidden={!filtersOpen}>
        <div className="component-filter-item">
          <span>{t("本地")}</span>
          <Select
            label={t("本地状态筛选")}
            value={filters.local}
            onChange={(local) => patch({ local })}
            options={[
              ["all", t("全部状态")],
              ...Object.entries(localLabels).map(([key, label]) => [
                key,
                t(label),
              ]),
            ]}
          />
        </div>
        <div className="component-filter-item">
          <span>{t("应用")}</span>
          <Select
            label={t("应用条件筛选")}
            value={filters.application}
            onChange={(application) => patch({ application })}
            options={[
              ["all", t("全部条件")],
              ...Object.entries(applicationLabels).map(([key, label]) => [
                key,
                t(label),
              ]),
            ]}
          />
        </div>
        <div className="component-filter-item">
          <span>{t("来源")}</span>
          <Select
            label={t("来源筛选")}
            value={filters.source}
            onChange={(source) => patch({ source })}
            options={[
              ["all", t("全部来源")],
              ...sources.map((source) => [source, t(source)]),
            ]}
          />
        </div>
      </div>
      {filterChips.length > 0 && (
        <div className="component-filter-chips">
          {filterChips.map((chip) => (
            <button
              type="button"
              key={chip.key}
              title={chip.value}
              aria-label={t("移除筛选：{0}", [chip.label])}
              onClick={() =>
                patch({ [chip.key]: chip.key === "query" ? "" : "all" })
              }
            >
              <span>
                {chip.label} · {chip.value}
              </span>
              <X size={12} aria-hidden="true" />
            </button>
          ))}
          <button
            type="button"
            className="component-text-button"
            onClick={() => setFilters(emptyFilters)}
          >
            {t("清空筛选")}
          </button>
        </div>
      )}
      <div className="component-workspace">
        <div className="component-list-area">
          <div className="component-list" aria-busy={resultQuery !== filters.query}>
            <table>
              <thead>
                <tr>
                  <th>{t("组件 / 用途")}</th>
                  <th>{t("版本 / 来源")}</th>
                  <th>{t("本地状态")}</th>
                  <th>{t("项目说明 / 软件支持")}</th>
                  <th>{t("操作")}</th>
                </tr>
              </thead>
              {visible.map(({ component, versions }) => {
                const revealing = !!locatedRow && located?.component === component;
                const isExpanded = expanded.has(component) || revealing;
                const rowProps = {
                  ...actions, component, name: t(data.definitions[component]?.name || component),
                  onDetails: openDetails, onToggle: toggleHistory,
                };
                const first = versions[0];
                return (
                  <tbody key={component} data-component={component}>
                    <CatalogVersionRow key={first.id} row={first} {...rowProps}
                      selected={selectedRow?.id === first.id} expanded={isExpanded}
                      groupAdditions={versions.reduce((n,row) => n + (recent.rows.get(row)?.length || 0), 0)} recent={recent.rows.get(first)}
                      historyCount={filtering ? 0 : versions.length - 1} />
                    {(isExpanded || filtering) && versions.length > 1 && (
                      <LibraryHistoryRows versions={versions}
                        initialRows={filtering && visible.length > 1 && !isExpanded ? 1 : undefined}
                        reveal={revealing ? locatedRow : undefined} renderRow={row => (
                        <CatalogVersionRow key={row.id} row={row} {...rowProps} history selected={selectedRow?.id === row.id} recent={recent.rows.get(row)} />
                      )} />
                    )}
                  </tbody>
                );
              })}
            </table>
            {!visible.length && (
              <div className="component-empty">
                <Search size={24} />
                <h3>{t("没有匹配的组件")}</h3>
                <p>{t("试试减少筛选条件，或检查更新以获取更多版本。")}</p>
                <button onClick={() => setFilters(emptyFilters)}>
                  {t("清空筛选")}
                </button>
              </div>
            )}
          </div>
          {filters.category === "all" &&
            !filtering &&
            groups.some((g) => data.definitions[g.component]?.internal) && (
              <button
                className="component-text-button component-internal-toggle"
                aria-expanded={showInternal}
                onClick={() => setShowInternal(!showInternal)}
              >
                <ChevronDown size={14} />
                {t(showInternal ? "收起软件内置组件" : "显示软件内置组件")}
              </button>
            )}
        </div>
        {active && located && !selectedRow && <Modal title="组件详情" onClose={closeDetails}>
          <p role="status">{t("此版本已不在当前在线目录中。")}</p>
          <p>{t(data.definitions[located.component]?.name || located.component)} · {additionLabel(located)}</p>
        </Modal>}
        {active && selectedRow && selectedGroup && catalog.current?.closest(".page-slot") && createPortal(
          <VersionDetails
            row={selectedRow}
            component={selectedGroup.component}
            recent={recent.releases}
            located={located}
            data={data}
            {...actions}
            onClose={closeDetails}
            onPrev={selectedIndex > 0 ? () => selectNavItem(selectedIndex - 1) : undefined}
            onNext={selectedIndex >= 0 && selectedIndex < navigableRows.length - 1 ? () => selectNavItem(selectedIndex + 1) : undefined}
            positionLabel={selectedIndex >= 0 && navigableRows.length > 1 ? `${selectedIndex + 1} / ${navigableRows.length}` : undefined}
            onPaired={
              paired && paired.id !== selectedRow.id
                ? () => { setLocated(null); setSelected({ component: selectedGroup.component, id: paired.id }); }
                : undefined
            }
          />, catalog.current.closest(".page-slot")!
        )}
      </div>
    </div>
  );
}
