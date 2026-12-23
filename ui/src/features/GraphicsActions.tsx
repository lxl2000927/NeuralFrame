import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Ellipsis, Undo2 } from "lucide-react";
import type { Draft, Status } from "../types";
import type { applyPatch } from "../domain";
import { t } from "../i18n";
import { moveMenuFocus, useMenuDisclosure } from "../menuFocus";

export function ActionMenu({ children, label = "更多操作", triggerRef }: {
  children: ReactNode; label?: string; triggerRef?: (node: HTMLButtonElement | null) => void;
}) {
  const { open, present, panel, setOpen } = useMenuDisclosure();
  const [side, setSide] = useState<"above" | "below">("above");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const initialFocus = useRef<"Home" | "End">("Home");
  // A menu near the bottom of the window must open upward, and one with room
  // below should expand downward; otherwise the anchored panel is clipped.
  useLayoutEffect(() => {
    if (!open || !trigger.current || !panel.current) return;
    const button = trigger.current, menu = panel.current;
    const place = () => {
      const anchor = button.getBoundingClientRect();
      const below = innerHeight - anchor.bottom - 12;
      const above = anchor.top - 12;
      const nextSide = below >= menu.offsetHeight || below >= above ? "below" : "above";
      setSide(nextSide);
      const menuWidth = menu.offsetWidth;
      const naturalLeft = anchor.right - menuWidth;
      const clampedLeft = Math.max(12, Math.min(naturalLeft, innerWidth - 12 - menuWidth));
      const shiftRight = Math.round(clampedLeft - naturalLeft);
      menu.style.insetInlineEnd = shiftRight ? `${-shiftRight}px` : "";
      const originX = Math.round(Math.max(14, Math.min(menuWidth - 14, anchor.left + anchor.width / 2 - clampedLeft)));
      menu.style.transformOrigin = `${originX}px ${nextSide === "above" ? "bottom" : "top"}`;
    };
    place();
    moveMenuFocus(menu, initialFocus.current, { preventScroll: true });
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, panel]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onBlur = () => setOpen(false);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", onBlur);
    };
  }, [open, setOpen]);
  return <div className="action-menu" ref={root} onBlur={e => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
  }} onKeyDown={e => {
    if (open && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      trigger.current?.focus();
      setOpen(false);
      return;
    }
    if (open && e.key === "Tab") {
      trigger.current?.focus();
      setOpen(false);
      return;
    }
    if (open) {
      if (moveMenuFocus(panel.current, e.key)) e.preventDefault();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      initialFocus.current = e.key === "ArrowUp" ? "End" : "Home";
      setOpen(true);
    }
  }}>
    <button ref={node => { trigger.current = node; triggerRef?.(node); }} type="button" className="icon-button" aria-label={t(label)} data-tooltip={t(label)} aria-expanded={open}
      onClick={() => {
        initialFocus.current = "Home";
        setOpen(!open);
      }}><Ellipsis size={17} /></button>
    {present && <div ref={panel} className="action-menu-items" data-side={side} inert={!open} aria-hidden={!open || undefined} onPointerDownCapture={e => {
      if (!(e.target as Element).closest("button:enabled")) e.preventDefault();
    }} onClick={e => {
      if (!(e.target as Element).closest("button:enabled")) return;
      if (root.current?.contains(document.activeElement)) trigger.current?.focus();
      setOpen(false);
    }}>{children}</div>}
  </div>;
}

type Scope = NonNullable<Parameters<typeof applyPatch>[2]>;
export function GraphicsActions({ draft, status, configured, changed, busy, canRestore, undo, apply, restore, rescan, setupAction, parametersOnly, setupBlocked, setupBlockedReason, applyIssue, menuPreset }: {
  draft?: Draft | null; status?: Status; configured?: boolean; changed: boolean; busy: boolean; canRestore: boolean;
  undo: () => void; apply: (scope: Scope) => void; restore: () => void;
  rescan: () => void;
  setupAction?: () => void;
  parametersOnly?: boolean;
  setupBlocked: boolean;
  setupBlockedReason?: string;
  menuPreset: ReactNode;
  applyIssue: (scope: Scope) => string | null | undefined;
}) {
  const disabled = busy || !draft || !status?.ok;
  const enableBoth = !!status?.launcherProtected && !changed && draft?.neuralMode === "off" && draft.mfgMode === "off";
  const issue = !setupAction && (changed || enableBoth) ? applyIssue(enableBoth ? "enableBoth" : "changed") : null;
  // A deployed classic route with no pending edits keeps one useful action:
  // rescan, instead of a disabled preview and a disabled revert.
  const rescanPrimary = !!configured && !changed && !setupAction && !enableBoth;
  const primaryBlocked = setupAction ? busy || setupBlocked : disabled || (!changed && !enableBoth) || !!issue;
  const enableBothIssue = status?.launcherProtected && !enableBoth ? applyIssue("enableBoth") : null;
  const bothIssue = applyIssue("both");
  const blockedReason = primaryBlocked
    ? busy ? t("正在处理…")
      : !status?.ok ? t("读取游戏配置…")
        : setupAction && setupBlockedReason ? t(setupBlockedReason)
          : issue ? t(issue)
            : !changed && !enableBoth && !setupAction ? t("没有待应用的修改。")
              : t("先选择安装方式或路线")
    : undefined;
  return <>
    {changed && <button disabled={busy} onClick={undo}>{t("撤销")}</button>}
    {rescanPrimary ? (
      <button className="primary" disabled={busy} onClick={rescan}>{t("重新检测文件")}</button>
    ) : (
      <button className="primary" title={blockedReason}
        disabled={primaryBlocked}
        onClick={() => setupAction ? setupAction() : apply(enableBoth ? "enableBoth" : "changed")}>
        {t(parametersOnly ? "预览并应用参数" : setupAction ? (changed ? "预览并应用安装方式" : "预览推荐方案") : enableBoth ? "一键启用神经渲染与补帧" : "预览并应用")}
      </button>
    )}
    <ActionMenu>
      {menuPreset}
      {!rescanPrimary && <button disabled={busy} onClick={rescan}>{t("重新检测文件")}</button>}
      {status?.launcherProtected && !enableBoth && <button disabled={disabled || !!enableBothIssue}
        title={enableBothIssue ? t(enableBothIssue) : undefined}
        onClick={() => apply("enableBoth")}>{t("一键启用神经渲染与补帧")}</button>}
      <button disabled={disabled || !!bothIssue} title={bothIssue ? t(bothIssue) : undefined}
        onClick={() => apply("both")}>{t("重新应用当前配置")}</button>
      <button className="danger" disabled={busy || !canRestore} onClick={restore}><Undo2 size={15} />{t("一键卸载并恢复")}</button>
    </ActionMenu>
  </>;
}
