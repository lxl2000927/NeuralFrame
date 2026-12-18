import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { t } from "../i18n";
import type { LibraryVersion } from "./libraryCatalog";

// The pinned or first matching version is already rendered by the group header.
const batchSize = 12;

export function LibraryHistoryRows({ versions, initialRows = batchSize, renderRow, reveal, exiting }: {
  versions: LibraryVersion[];
  exiting?: boolean;
  initialRows?: number;
  renderRow: (row: LibraryVersion) => ReactNode;
  reveal?: LibraryVersion;
}) {
  // Typing another letter often leaves the same matches. Keep their mounted
  // rows and paging budget, and reset the budget when the result set changes.
  const [page, setPage] = useState<{matches: LibraryVersion[]; end: number} | null>(null);
  const sameMatches = page && (page.matches === versions || (page.matches.length === versions.length &&
    page.matches.every((row, index) => row === versions[index])));
  const end = sameMatches ? page.end : 1 + initialRows;
  if (page && !sameMatches) setPage(null);
  const revealOutsideBatch = reveal && versions.indexOf(reveal) >= end;
  const remaining = versions.length - end - (revealOutsideBatch ? 1 : 0);
  const more = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<{ group: HTMLTableSectionElement; index: number } | null>(null);
  const loadMore = useCallback(() => {
    const group = more.current?.closest("tbody");
    if (group && more.current === document.activeElement) {
      focusNext.current = { group, index: end };
    }
    setPage({matches: versions, end: Math.min(end + batchSize, versions.length)});
  }, [end, versions]);

  useEffect(() => {
    const button = more.current;
    if (!button || reveal || exiting) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadMore();
    }, { root: button.closest(".page-scroll"), rootMargin: "160px 0px" });
    observer.observe(button);
    return () => observer.disconnect();
  }, [loadMore, reveal, exiting]);

  useLayoutEffect(() => {
    if (!focusNext.current) return;
    const { group, index } = focusNext.current;
    focusNext.current = null;
    group.rows[index]?.querySelector<HTMLButtonElement>(".component-history-name")?.focus();
  }, [end]);

  return <>
    {versions.slice(1, end).map(renderRow)}
    {revealOutsideBatch && renderRow(reveal)}
    {remaining > 0 && <tr className="component-history-more" inert={exiting}>
      <td colSpan={5}>
        <button type="button" ref={more} className="component-text-button" onClick={loadMore}>
          {t("显示更多版本（剩余 {0}）", [remaining])}
          <ChevronDown size={14} />
        </button>
      </td>
    </tr>}
  </>;
}
