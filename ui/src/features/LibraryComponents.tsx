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
  type RefObject,
} from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Package,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { createPortal } from "react-dom";
import { t, dateTime, useLanguage } from "../i18n";
import { Modal, Select } from "../components";
import { useExitTransition } from "../menuFocus";
import { motionEnabled } from "../motion";
import { useListMotion } from "../useListMotion";
import { LibrarySearch } from "../GlassControls";
import { SlidingSegments } from "../SlidingSegments";
import { CopyChip } from "./CopyChip";
import { LibraryHistoryRows } from "./LibraryHistoryRows";
import { componentSpec } from "./componentSpecs";
import { relatedComponent } from "./componentReferences";
import { size } from "../domain";
import { getBridge } from "../bridge";
import { DownloadAction } from "./DownloadAction";
import {
  applicationLabels,
  applicationVerdict,
  catalogAdditionResolver,
  catalogSearchIndex,
  libraryCategory,
  emptyFilters,
  filterLibrary,
  groupLibrary,
  isVerifiedSelectable,
  isWithdrawnRow,
  localState,
  newerUnverifiedVersions,
  pairedXeMfgEngine,
  releaseBadge,
  versionDistinguisherParts,
  versionHistory,
  versionLabel,
  versionAcquisition,
  sourceRoles,
  buildLabel,
  versionSources,
  versionProjectEvidence,
} from "./libraryCatalog";
import type { CatalogFilters, ComponentGroup, LibraryVersion } from "./libraryCatalog";
import type { ComponentAddition, Library, Updates } from "../types";
import "./Library.css";
import "./LibraryAdditions.css";

const noAdditions: ComponentAddition[] = [];
const noVersions: LibraryVersion[] = [];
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

const localLabels = {
  cached: "已入库",
  missing: "未下载",
  damaged: "文件异常",
};

// General descriptions can cover a component family. Test results must match
// this exact release and distribution, including when two builds share a tag.
function displayedEvidence(row: LibraryVersion) {
  const evidence = versionProjectEvidence(row);
  if (evidence.checkedAt || evidence.records.length || evidence.sources.length) return {...evidence, documented:true};
  const internal = row.compatibility?.kind === "internal";
  return {
    ...evidence,
    documented: false,
    label: internal ? "随软件维护" : "暂未收录该构建的测试记录",
    summary: internal
      ? "内置组件与软件版本配套，适用范围由所选游戏方案决定。"
      : "同一版本号可能对应不同发行构建。请结合本机条件和游戏页预览判断，其他构建的测试结果仅供参考。",
  };
}

function modelArchitectures(row: LibraryVersion) {
  return row.modelRequirements?.architectures.map(sm => "sm_" + sm).join(" / ");
}

function ComponentDigests({ row, expected }: { row: LibraryVersion; expected?: string | null }) {
  const recorded = row.packages.flatMap(pkg => pkg.files || []).filter(file => /^[a-f0-9]{64}$/i.test(file.sha256));
  const digest = (hash: string) => (
    <>
      <code title={hash} data-copyable>{hash.slice(0, 10)}…{hash.slice(-6)}</code>
      <CopyChip value={hash} label="复制文件指纹" />
    </>
  );
  return (
    <>
      {expected && /^[a-f0-9]{64}$/i.test(expected) && (
        <div>
          <dt>{t(row.pack ? "配套包预期 SHA-256" : "下载文件预期 SHA-256")}</dt>
          <dd>{digest(expected)}</dd>
        </div>
      )}
      {recorded.length > 0 && (
        <div>
          <dt>{t("入库文件 SHA-256 记录")}</dt>
          <dd>{recorded.length === 1 ? digest(recorded[0].sha256) : t("{0} 项，见文件明细", [recorded.length])}</dd>
        </div>
      )}
    </>
  );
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
        checking && !acquisition.disabled
          ? t("正在检查组件版本，完成后可下载或校验。")
          : acquisition.notice
            ? t(acquisition.notice)
            : undefined
      }
    >
      {info.state === "internal" ? (
        <span className="muted">{t("随软件维护")}</span>
      ) : row.compatibility?.legacyOnly ? (
        <span className="muted">{t("仅供维护旧安装")}</span>
      ) : pack ? (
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
        <span className="muted">{t("本地导入记录")}</span>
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

function ReleaseBadge({row}: {row: LibraryVersion}) {
  const badge = releaseBadge(row);
  if (!badge) return null;
  const hint = badge === "共享资源页"
    ? t("RTXManager 的资源页统一标为预发布。每个构建的验证状态请查看软件支持。")
    : undefined;
  return <small title={hint}>{t(badge)}</small>;
}

function VersionDetails({
  row,
  component,
  data,
  siblings = noVersions,
  withdrawn,
  onClose,
  onPaired,
  pairedLabel = "查看配套版本",
  related,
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
  siblings?: LibraryVersion[];
  withdrawn?: Updates["withdrawn"];
  onClose: () => void;
  onPaired?: () => void;
  pairedLabel?: string;
  related?: {name:string; open:()=>void};
  onPrev?: () => void;
  onNext?: () => void;
  positionLabel?: string;
  recent?: Set<Updates["candidates"][number]>;
  located?: ComponentAddition | null;
} & Actions) {
  const drawer = useRef<HTMLElement>(null);
  const [closing, setClosing] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    const list = panel.current?.closest(".page-slot")?.querySelector<HTMLElement>(".library-page");
    const background = [
      ...document.querySelectorAll<HTMLElement>(".titlebar, .sidebar"),
      ...(list ? [list] : []),
    ];
    const previous = background.map((element) => element.inert);
    background.forEach((element) => { element.inert = true; });
    return () => background.forEach((element, index) => { element.inert = previous[index]; });
  }, []);
  useLayoutEffect(() => {
    setClosing(false);
    if (panel.current) panel.current.scrollTop = 0;
    // A peer link is remounted with the row. Keep keyboard focus inside the drawer.
    if (!drawer.current?.contains(document.activeElement)) closeButton.current?.focus({preventScroll:true});
  }, [row.id]);
  useExitTransition(drawer, closing, "transform", onClose);
  const close = useCallback(() => setClosing(true), []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        closing || event.defaultPrevented ||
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
  }, [closing, close, onPrev, onNext]);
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
  const distParts = versionDistinguisherParts(row, siblings);
  const distribution = (distParts.length ? distParts : buildLabel(row) ? [buildLabel(row)] : [])
    .map(part => t(part))
    .join(" · ");
  const rowWithdrawn = isWithdrawnRow(row, withdrawn);
  const acquisition = versionAcquisition(row);
  const candidate = acquisition.candidate;
  const asset = row.pack ? row.pack.url?.split(/[?#]/)[0].split("/").pop()
    : candidate && !candidate.releaseOnly ? candidate.name : undefined;
  const name = data.definitions[component]?.name || component;
  const sources = sourceRoles(row);
  const spec = componentSpec(component);
  const project = displayedEvidence(row);
  return (
    <div className="component-sheet">
      <div className="component-scrim" aria-hidden="true" onClick={close}/>
    <aside ref={drawer} inert={closing}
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
            data-tooltip={`${t("关闭详情")} (Esc)`}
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
                data-tooltip={`${t("上一项")} (Alt+↑)`}
                onClick={onPrev}
              >
                <ChevronUp size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="component-drawer-nav-btn"
                disabled={!onNext}
                aria-label={t("下一项")}
                data-tooltip={`${t("下一项")} (Alt+↓)`}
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
          {t(pairedXeMfgEngine(row)
            ? "此版本提供实验性 XeMFG，可用于符合条件的 AMD、Intel 和 NVIDIA 显卡。DLSS-G 与 DLSS 神经渲染需要兼容的 NVIDIA 显卡。"
            : spec?.purpose || name)}
        </p>
        {located && <p className="component-located-release"><span className="component-recent-badge">{t("最近新增")}</span> {additionLabel(located)}</p>}
        <dl className="component-detail-meta component-essentials">
          <div>
            <dt>{t("版本")}</dt>
            <dd>
              <strong data-copyable>{versionLabel(row)}</strong>
              <CopyChip value={versionLabel(row)} label="复制版本号" />
              {distribution && <span className="component-paired">{distribution}</span>}
              <ReleaseBadge row={row} />
              {rowWithdrawn && <span className="component-stale">{t("已撤回")}</span>}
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
          {spec && <>
            <div>
              <dt>{t("组件类型")}</dt>
              <dd>{t(spec.role)}</dd>
            </div>
            <div>
              <dt>{t("接口与输入")}</dt>
              <dd>{t(spec.input)}</dd>
            </div>
          </>}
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
                modelArchitectures(row) || "—",
              ])}
            </small>
          )}
        </section>
        <section className="component-detail-section component-dependencies">
          <h3>{t("配套依赖与适用路线")}</h3>
          {project.documented && <p className="component-build-summary">
            <strong>{t("此构建")}</strong> {t(project.summary)}
          </p>}
          {component === "xemfg-intel" && row.pack?.version && (
            <p>{t("独立 XeMFG 将 Intel XeSS SDK {0} 与所选的 MFG Unlocker 配套使用。", [row.pack.version])}</p>
          )}
          <p>{t(spec?.dependencies || "随软件或所选安装路线维护，无需手动组合。")}</p>
          <p className="muted">{t(spec?.scope || "具体游戏能否使用，以游戏页的安装预览和运行诊断为准。")}</p>
          {related && <button type="button" className="component-text-button component-peer" onClick={related.open}>
            {t(spec?.relatedLabel || "关联组件")} · {related.name}<ChevronRight size={13} aria-hidden="true"/>
          </button>}
        </section>
        <dl className="component-detail-meta component-provenance">
          <div>
            <dt>{t("组件来源")}</dt>
            <dd>
              {sources.map(({source,role}) => (
                <div className="component-source-detail" key={source.name}>
                  {role && <span className="component-source-role">{t(role)}</span>}
                  {source.url ? (
                    <SourceLink url={source.url} label={t(source.name)} />
                  ) : (
                    <span>{t(source.name)}</span>
                  )}
                </div>
              ))}
            </dd>
          </div>
          {!!(row.pack?.size || candidate?.size) && (
            <div>
              <dt>{t("下载大小")}</dt>
              <dd>{size(row.pack?.size || candidate?.size || 0)}</dd>
            </div>
          )}
          {asset && (
            <div>
              <dt>{t(row.pack ? "配套包文件" : "发行文件")}</dt>
              <dd>
                <span data-copyable>{asset}</span>
                <CopyChip value={asset} label="复制文件名" />
              </dd>
            </div>
          )}
          <ComponentDigests row={row} expected={row.pack ? row.pack.sha256 : candidate?.sha256} />
        </dl>
        <section className="component-detail-section component-project-evidence">
          <div className="component-section-heading">
            <h3>{t("支持范围与测试记录")}</h3>
            <span className="muted">{t(project.label)}</span>
          </div>
          {!project.documented && <p className="muted">{t(project.summary)}</p>}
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
          <h3>{t("发布与入库记录")}</h3>
          {row.pack?.id && <dl className="component-detail-facts">
            <div><dt>{t("配套包标识")}</dt><dd data-copyable>{row.pack.id}</dd></div>
          </dl>}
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
                  {release.stale && <span className="component-stale">{t("旧记录")}</span>}
                </dd>
              </div>
              {!release.releaseOnly && (row.releases.length > 1 || release.name !== asset) && <div>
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
          <small className="muted">{t(component === "dlss-nr"
            ? "同名模型可能有不同的文件指纹。核对版本时请分别查看模型标识、发布标签和 SHA-256。"
            : row.pack && !row.releases.length && !row.packages.length
              ? "配套清单记录了此构建预期的文件和指纹。下载后可校验本地缓存。"
              : "发布标签、入库版本和文件版本可能不同。核对构建时，请比较同一文件的 SHA-256。")}</small>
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
                {t("配套包预期 SHA-256")}
                <br />
                {row.pack.sha256}
              </p>
              <CopyChip value={row.pack.sha256} label="复制文件指纹" />
            </div>
          )}
          {!row.pack && candidate?.sha256 && (
            <div className="component-copy-row">
              <p className="path">
                {t("下载文件预期 SHA-256")}
                <br />
                {candidate.sha256}
              </p>
              <CopyChip value={candidate.sha256} label="复制文件指纹" />
            </div>
          )}
          {!!row.pack?.files?.length && <h4>{t("配套清单 · 预期文件指纹")}</h4>}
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
          {row.packages.some(pkg => !!pkg.files?.length) && <h4>{t("入库文件 SHA-256 记录")}</h4>}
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
            actions.checking && !acquisition.disabled
              ? "正在检查组件版本，完成后可下载或校验。"
              : acquisition.notice ||
                  "下载与校验只处理组件库，不会自动应用到游戏。",
          )}
        </p>
        <div className="component-detail-actions">
          {onPaired ? (
            <button onClick={onPaired}>{t(pairedLabel)}</button>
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
  allVersions: LibraryVersion[];
  withdrawn?: Updates["withdrawn"];
  component: string;
  name: string;
  history?: boolean;
  exiting?: boolean;
  exitRef?: RefObject<HTMLTableRowElement | null>;
  selected: boolean;
  newerUnverified?: LibraryVersion[];
  historyCount?: number;
  recent?: ComponentAddition[];
  groupAdditions?: number;
  expanded?: boolean;
  onToggle: (component: string) => void;
  onDetails: (component: string, id: string, trigger: HTMLButtonElement) => void;
  onInspectNewer?: (component: string, id: string, trigger: HTMLButtonElement) => void;
};

const CatalogVersionRow = memo(function CatalogVersionRow({
  row, allVersions, withdrawn, component, name, history, exiting, exitRef, selected, newerUnverified = noVersions, historyCount = 0, recent = noAdditions, groupAdditions = 0, expanded, onToggle, onDetails, onInspectNewer, ...actions
}: RowProps) {
  useLanguage();
  const info = applicationVerdict(row, actions.gpuSm, actions.nvidiaPresent);
  const project = displayedEvidence(row);
  const version = versionLabel(row);
  const distinguisher = versionDistinguisherParts(row, allVersions).map(part => t(part)).join(" · ");
  const additionalVersions = [...new Set(recent.map(item => item.version).filter(label => label !== version))];
  const source = [buildLabel(row),...versionSources(row)].filter(Boolean).map(source => t(source)).join(" · ");
  const spec = componentSpec(component);
  const architectures = component === "dlss-nr" ? modelArchitectures(row) : undefined;
  const purpose = history ? "" : t(pairedXeMfgEngine(row)
    ? "支持实验性 XeMFG 和 DLSS-G 帧生成"
    : spec?.summary || name);
  const state = localState(row);
  const rowWithdrawn = isWithdrawnRow(row, withdrawn);
  const nameTrigger = useRef<HTMLButtonElement>(null);
  const latestUnverified = !history ? newerUnverified[0] : undefined;
  const latestUnverifiedVersion = latestUnverified ? versionLabel(latestUnverified) : "";
  const latestUnverifiedTag = latestUnverified
    ? versionDistinguisherParts(latestUnverified, allVersions).map(part => t(part)).join(" · ")
    : "";
  return (
    <tr
      ref={exitRef}
      inert={exiting}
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
          {distinguisher && <span className="component-build-tag" title={distinguisher}>{distinguisher}</span>}
          <ReleaseBadge row={row} />
        </div>
        {latestUnverified && (
          <button
            type="button"
            className="component-newer-unverified"
            data-newer-unverified={latestUnverified.id}
            title={[
              t("NeuralFrame 尚未核验新版的部署条件。点击查看详情。"),
              latestUnverifiedTag,
            ].filter(Boolean).join(" ")}
            onClick={event => onInspectNewer?.(component, latestUnverified.id, event.currentTarget)}
          >
            <span>
              {newerUnverified.length > 1
                ? t("另有更新未验证：{0} 等 {1} 项", [latestUnverifiedVersion, newerUnverified.length])
                : t("另有更新未验证：{0}", [latestUnverifiedVersion])}
            </span>
            <ChevronRight size={12} aria-hidden="true" />
          </button>
        )}
        {recent.length > 0 && <span className="component-recent-badge" title={recent.map(additionLabel).join("\n")}>
          {[t("最近新增"), ...additionalVersions].join(" · ")}
        </span>}
        <small className="component-source" title={source}>
          {source}
          {row.releases.length > 0 && row.releases.every(release => release.stale) &&
            <span className="component-stale">{t("旧记录")}</span>}
          {rowWithdrawn && <span className="component-stale">{t("已撤回")}</span>}
        </small>
      </td>
      <td>
        <span className="component-local-state" data-state={state}>{t(localLabels[state])}</span>
      </td>
      <td>
        <div className="component-software-summary">
          <span>{t("软件支持")}</span>
          <button className="component-text-button component-status" data-state={info.state}
            title={t(info.availability)} onClick={event => onDetails(component, row.id, event.currentTarget)}>
            {t(info.label)}<ChevronRight size={12} />
          </button>
        </div>
        {spec && (!history || architectures) && (
          <div className="component-interface">
            <span>{t(architectures ? row.modelRequirements?.source === "catalog" ? "目录架构" : "文件架构" : "组件接口")}</span>
            <span>{architectures || t(spec.input)}</span>
          </div>
        )}
        <div className="component-project-summary" title={t(project.summary)}>
          <span>{t("项目说明")}</span><span>{t(project.label)}</span>
        </div>
      </td>
      <td>
        <div className="component-row-actions">
          <VersionAction row={row} info={info} {...actions} />
          {historyCount > 0 && <button className="component-history-toggle"
            aria-label={t(expanded ? "收起 {0} 的其他版本（{1}）" : "展开 {0} 的其他版本（{1}）", [name, historyCount])}
            aria-expanded={expanded} onClick={() => onToggle(component)}>
            <span>{t("其他版本")}</span>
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
  withdrawn,
  recentAdditions = noAdditions,
  locateAddition,
  toolbar,
  ...actions
}: {
  active: boolean;
  data: Library;
  candidates: Updates["candidates"];
  withdrawn?: Updates["withdrawn"];
  recentAdditions?: ComponentAddition[];
  locateAddition?: { item: ComponentAddition; request: number } | null;
  toolbar?: ReactNode;
} & Actions) {
  const [savedFilters, setFilters] = useState<CatalogFilters>(emptyFilters);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterId = useId();
  const [{expanded, closing}, setHistories] = useState<{expanded: Set<string>; closing?: string}>(() => ({expanded: new Set()}));
  const exitRow = useRef<HTMLTableRowElement>(null);
  const finishCollapse = useCallback(() => {
    setHistories(state => state.closing === closing ? {expanded: state.expanded} : state);
  }, [closing]);
  useExitTransition(exitRow, !!closing, "opacity", finishCollapse);
  const [showInternal, setShowInternal] = useState(false);
  const catalog = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<{
    component: string;
    id: string;
    navigate?: boolean;
  } | null>(null);
  const [located, setLocated] = useState<ComponentAddition | null>(null);
  const [bypassFilters, setBypassFilters] = useState(false);
  const [revealedComponent, setRevealedComponent] = useState<string | null>(null);
  const handledLocate = useRef<number | null>(null);
  // Keep one return point through keyboard navigation, paired versions and peer links.
  // Clearing a filter temporarily can unmount the original button.
  const drawerOrigin = useRef<{
    page: HTMLElement; top: number; trigger: HTMLButtonElement | null;
    rowId?: string; returning?: boolean;
  } | null>(null);
  const rememberOrigin = useCallback((trigger: HTMLButtonElement | null, rowId?: string) => {
    const page = catalog.current?.closest<HTMLElement>(".page-scroll");
    if (page) drawerOrigin.current = {page, top:page.scrollTop, trigger, rowId};
  }, []);
  useLayoutEffect(() => {
    if (!active) {
      setSelected(null);
      setLocated(null);
      setBypassFilters(false);
      setRevealedComponent(null);
      drawerOrigin.current = null;
    }
    if (!active || !locateAddition) {
      handledLocate.current = null;
      return;
    }
    if (handledLocate.current === locateAddition.request) return;
    handledLocate.current = locateAddition.request;
    rememberOrigin(document.activeElement instanceof HTMLButtonElement ? document.activeElement : null);
    setSelected(null);
    setLocated(locateAddition.item);
    setBypassFilters(true);
    setRevealedComponent(locateAddition.item.component);
  }, [active, locateAddition, rememberOrigin]);
  const openDetails = useCallback((component: string, id: string, trigger: HTMLButtonElement) => {
    rememberOrigin(trigger, id);
    setSelected({ component, id });
  }, [rememberOrigin]);
  const inspectNewer = useCallback((component: string, id: string, trigger: HTMLButtonElement) => {
    rememberOrigin(trigger, id);
    setHistories(({ expanded: previous }) => {
      if (previous.has(component)) return { expanded: previous };
      const next = new Set(previous);
      next.add(component);
      return { expanded: next };
    });
    setLocated(null);
    setSelected({ component, id, navigate: true });
  }, [rememberOrigin]);
  function openRelated(component: string, id: string) {
    setBypassFilters(true);
    setLocated(null);
    setRevealedComponent(component);
    setSelected({component, id});
  }
  const toggleHistory = useCallback((component: string) => {
    const animate = motionEnabled();
    setHistories(({expanded: previous}) => {
      const next = new Set(previous);
      if (next.delete(component)) return {expanded: next, closing: animate ? component : undefined};
      next.add(component);
      return {expanded: next};
    });
  }, []);
  const closeDetails = useCallback(() => {
    if (drawerOrigin.current) drawerOrigin.current.returning = true;
    setLocated(null);
    setBypassFilters(false);
    setRevealedComponent(null);
    setSelected(null);
  }, []);
  useLayoutEffect(() => {
    const origin = drawerOrigin.current;
    if (selected || located || !origin?.returning) return;
    drawerOrigin.current = null;
    const {page, top, trigger, rowId} = origin;
    page.scrollTop = top;
    const row = rowId && catalog.current?.querySelector<HTMLElement>(`tr[data-version-id="${CSS.escape(rowId)}"]`);
    const target = trigger?.isConnected && trigger.getClientRects().length ? trigger
      : row ? row.querySelector<HTMLButtonElement>(trigger?.classList.contains("component-status") ? ".component-status" : ".component-name")
      : catalog.current?.querySelector<HTMLButtonElement>("[data-recent-additions]");
    (target || searchInput.current)?.focus({preventScroll:true});
  }, [selected, located]);
  const orderOptions = useMemo(
    () => ({ gpuSm: actions.gpuSm, nvidiaPresent: actions.nvidiaPresent, withdrawn }),
    [actions.gpuSm, actions.nvidiaPresent, withdrawn],
  );
  const groups = useMemo(
    () => groupLibrary(data, candidates, false, withdrawn)
      .map(group => versionHistory(group, orderOptions)),
    [data, candidates, withdrawn, orderOptions],
  );
  const groupVersions = useMemo(
    () => new Map(groups.map(group => [group.component, group.versions])),
    [groups],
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
  const language = useLanguage();
  const searching = !!resultQuery.trim();
  const searchIndex = useMemo(() => searching ? catalogSearchIndex(groups, data.definitions, language === "en" ? t : undefined) : undefined,
    [groups, data.definitions, language, searching]);
  const filtering =
    searching ||
    [
      effectiveFilters.local,
      effectiveFilters.application,
      effectiveFilters.source,
    ].some((value) => value !== "all");
  const filtered = useMemo(() => filterLibrary(groups, data, effectiveFilters, actions.gpuSm, actions.nvidiaPresent, searchIndex),
    [groups, data, effectiveFilters, actions.gpuSm, actions.nvidiaPresent, searchIndex]);
  const visible = useMemo(() => filtered.filter(
    (g) =>
      !data.definitions[g.component]?.internal ||
      g.component === located?.component ||
      (bypassing && g.component === revealedComponent) ||
      showInternal ||
      filtering ||
      filters.category === "internal",
  ).map(group => filtering ? versionHistory(group, orderOptions) : group),
    [filtered, data.definitions, located?.component, bypassing, revealedComponent, showInternal, filtering, filters.category, orderOptions]);
  const list = useRef<HTMLDivElement>(null);
  const layout = useMemo(() => ({visible, expanded, closing}), [visible, expanded, closing]);
  useListMotion(list, "tbody[data-component]", layout, active && visible.length <= 64);
  const sources = useMemo(() => [
    ...new Set(groups.flatMap((g) => g.versions.flatMap(versionSources))),
  ].sort(), [groups]);
  const patch = (value: Partial<CatalogFilters>) =>
    setFilters((current) => ({ ...current, ...value }));
  // The details drawer can resolve an addition outside the current filters,
  // including versions that have never been rendered by the paginated history.
  const selectedGroup = groups.find(g => g.component === (located?.component || selected?.component));
  const selectedRow = locatedRow || selectedGroup?.versions.find(row => row.id === selected?.id);
  const peer = selectedGroup && relatedComponent(selectedGroup.component);
  const peers = peer ? groups.find(group => group.component === peer)?.versions : undefined;
  // Show the corresponding ANR package when present. This only navigates the catalog.
  const sameRelease = selectedRow && (peer === "anr" || peer === "anr-addon")
    ? peers?.find(row => versionLabel(row) === versionLabel(selectedRow)) : undefined;
  const peerRow = sameRelease || peers?.[0];
  const selectedId = selectedRow?.id;
  useLayoutEffect(() => {
    if (!selectedId || (!bypassing && !selected?.navigate)) return;
    const row = catalog.current?.querySelector<HTMLElement>(`tr[data-version-id="${CSS.escape(selectedId)}"]`);
    row?.scrollIntoView({block:bypassing ? "center" : "nearest", behavior:"instant"});
  }, [selectedId, bypassing, selected?.navigate]);
  const paired = selectedGroup && selectedGroup.versions.length > 0 &&
    isVerifiedSelectable(selectedGroup.versions[0], actions.gpuSm, actions.nvidiaPresent)
    ? selectedGroup.versions[0]
    : selectedGroup?.versions.find((v) => v.pack && !v.compatibility?.legacyOnly);
  const navigableRows = useMemo(() => {
    const items: { component: string; row: LibraryVersion }[] = [];
    if (!selectedRow) return items;
    for (const { component, versions } of visible) {
      if (!versions.length) continue;
      items.push({ component, row: versions[0] });
      const revealing = bypassing && revealedComponent === component;
      if ((expanded.has(component) || revealing || filtering) && versions.length > 1) {
        for (const row of versions.slice(1)) items.push({ component, row });
      }
    }
    return items;
  }, [visible, expanded, filtering, bypassing, revealedComponent, selectedRow]);
  const selectedIndex = selectedGroup && selectedRow
    ? navigableRows.findIndex((item) => item.component === selectedGroup.component && item.row.id === selectedRow.id)
    : -1;
  const selectNavItem = useCallback((index: number) => {
    const target = navigableRows[index];
    if (!target) return;
    setLocated(null);
    setSelected({ component: target.component, id: target.row.id, navigate: true });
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
  const nonSearchFilters = filterChips.filter(chip => chip.key !== "query").length;
  return (
    <div className="component-catalog" ref={catalog}>
      <div className="component-toolbar">
        <LibrarySearch input={searchInput} label={t("搜索组件")} placeholder={t("搜索名称、用途、版本、文件或来源…")}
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
          {nonSearchFilters > 0 && (
            <span className="managed-count">
              {nonSearchFilters}
            </span>
          )}
        </button>
        <span
          className="component-result-count"
          data-measure={t("显示 {0} 类组件 · {1} 个版本", [groups.length, totalVersions])}
          title={t("版本数量包含折叠的其他版本与其他来源。")}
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
          <div className="component-list" ref={list} aria-busy={resultQuery !== filters.query}>
            <table>
              <thead>
                <tr>
                  <th>{t("组件 / 用途")}</th>
                  <th>{t("版本 / 来源")}</th>
                  <th>{t("本地状态")}</th>
                  <th>{t("软件支持与接口")}</th>
                  <th>{t("操作")}</th>
                </tr>
              </thead>
              {visible.map(({ component, versions }) => {
                const isExpanded = expanded.has(component) || (bypassing && revealedComponent === component);
                const exiting = !isExpanded && !filtering && closing === component;
                const allVersions = groupVersions.get(component) || versions;
                const newerUnverified = newerUnverifiedVersions({ component, versions }, orderOptions);
                const rowProps = {
                  ...actions, component, name: t(data.definitions[component]?.name || component),
                  allVersions, withdrawn, onDetails: openDetails, onToggle: toggleHistory,
                };
                const first = versions[0];
                return (
                  <tbody key={component} data-component={component} data-expanded={isExpanded && !filtering || undefined}>
                    <CatalogVersionRow row={first} {...rowProps}
                      selected={selectedRow?.id === first.id} expanded={isExpanded}
                      newerUnverified={newerUnverified} onInspectNewer={inspectNewer}
                      groupAdditions={versions.reduce((n,row) => n + (recent.rows.get(row)?.length || 0), 0)} recent={recent.rows.get(first)}
                      historyCount={filtering ? 0 : versions.length - 1} />
                    {(isExpanded || filtering || exiting) && versions.length > 1 && (
                      <LibraryHistoryRows versions={versions} exiting={exiting}
                        initialRows={filtering && visible.length > 1 && !isExpanded ? 1 : undefined}
                        reveal={selectedGroup?.component === component ? selectedRow : undefined} renderRow={row => (
                        <CatalogVersionRow key={row.id} row={row} {...rowProps} history exiting={exiting}
                          exitRef={exiting && row === versions[1] ? exitRow : undefined}
                          selected={selectedRow?.id === row.id} recent={recent.rows.get(row)} />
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
            siblings={selectedGroup.versions}
            withdrawn={withdrawn}
            recent={recent.releases}
            located={located}
            data={data}
            {...actions}
            onClose={closeDetails}
            related={peer && peerRow ? {
              name:[t(data.definitions[peer]?.name || peer), peers && peers.length > 1 && versionLabel(peerRow)].filter(Boolean).join(" · "),
              open:() => openRelated(peer, peerRow.id),
            } : undefined}
            onPrev={selectedIndex > 0 ? () => selectNavItem(selectedIndex - 1) : undefined}
            onNext={selectedIndex >= 0 && selectedIndex < navigableRows.length - 1 ? () => selectNavItem(selectedIndex + 1) : undefined}
            positionLabel={selectedIndex >= 0 && navigableRows.length > 1 ? `${selectedIndex + 1} / ${navigableRows.length}` : undefined}
            pairedLabel={paired?.pack ? "查看配套版本" : "查看已验证版本"}
            onPaired={
              paired && paired.id !== selectedRow.id
                ? () => openRelated(selectedGroup.component, paired.id)
                : undefined
            }
          />, catalog.current.closest(".page-slot")!
        )}
      </div>
    </div>
  );
}
