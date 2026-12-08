import { t } from "./i18n";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { useMenuDisclosure } from "./menuFocus";

export function Select({
  label,
  value,
  onChange,
  options,
  disabled = false,
  disabledValues = [],
  editable = false,
  toggleLabel,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: string[][];
  disabled?: boolean;
  disabledValues?: string[];
  editable?: boolean;
  toggleLabel?: string;
}) {
  const rawItems = options.some(([id]) => id === value)
    ? options
    : [[value, t("{0}（当前配置）", [value])], ...options];
  const { open, present, panel: popup, setOpen, dismiss } = useMenuDisclosure();
  const [query, setQuery] = useState<string | null>(null);
  const all = rawItems.map(([id, text]) => [id, t(text)]);
  const caption = all.find(([key]) => key === value)?.[1] ?? value;
  const needle = editable && present ? query?.trim().toLocaleLowerCase() : "";
  const items = needle ? all.filter(([key, text]) => (key + " " + text).toLocaleLowerCase().includes(needle)) : all;
  const enabledIndices = items.flatMap(([key], index) => disabledValues.includes(key) ? [] : [index]);
  const selected = Math.max(
    0,
    items.findIndex(([id]) => id === value),
  );
  const [active, setActive] = useState(selected);
  const resolvedActive = enabledIndices.includes(active) ? active : (enabledIndices[0] ?? -1);
  const trigger = useRef<HTMLButtonElement | HTMLInputElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const optionsViewport = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ left: number; top: number } | null>(null);
  const pointerInPopup = useRef(false);
  const search = useRef({ text: "", at: 0 });
  const id = useId();
  const visible = open && !disabled;
  const choose = (index: number) => {
    const item = items[index];
    if (!item || disabledValues.includes(item[0])) return;
    if (item[0] !== value) onChange(item[0]);
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const field = wrapper.current ?? trigger.current, panel = popup.current;
    if (!visible || !field || !panel) return;
    const r = field.getBoundingClientRect();
    anchor.current = { left: r.left, top: r.top };
    const margin = 12, gap = 6, heightLimit = 280;
    const width = Math.min(Math.max(r.width, 180), innerWidth - 2 * margin);
    panel.style.width = `${width}px`;
    panel.style.maxHeight = `${heightLimit}px`;
    // offsetHeight includes wrapped names and ignores the opening scale animation.
    const below = innerHeight - margin - r.bottom - gap, above = r.top - margin - gap;
    const upward = below < panel.offsetHeight && above > below;
    panel.dataset.side = upward ? "above" : "below";
    panel.style.maxHeight = `${Math.max(0, Math.min(heightLimit, upward ? above : below))}px`;
    panel.style.left = `${Math.max(margin, Math.min(r.left, innerWidth - margin - width))}px`;
    panel.style.top = `${upward ? r.top - gap - panel.offsetHeight : r.bottom + gap}px`;
  }, [visible, items.length]);
  useEffect(() => {
    if (!present || disabled) return;
    // Page navigation can hide the trigger while its portal still lives in
    // document.body. Dismiss it even if the original close is still fading.
    const owner = trigger.current?.closest<HTMLElement>(".page-slot");
    const visibility = owner && new MutationObserver(() => { if (owner.hidden) dismiss(); });
    if (owner && visibility) visibility.observe(owner, { attributes: true, attributeFilter: ["hidden"] });
    const outside = (event: PointerEvent) => {
      if (
        !(wrapper.current ?? trigger.current)?.contains(event.target as Node) &&
        !popup.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    const scrolled = (event: Event) => {
      if (popup.current?.contains(event.target as Node)) return;
      // Focusing an off-screen control can deliver its scroll event after the
      // menu opens. Close only when scrolling actually moves the anchor.
      const rect = (wrapper.current ?? trigger.current)?.getBoundingClientRect(), previous = anchor.current;
      if (rect && previous && (Math.abs(rect.left - previous.left) > 1 || Math.abs(rect.top - previous.top) > 1)) dismiss();
    };
    const releasePopupPointer = () => {
      if (!pointerInPopup.current) return;
      pointerInPopup.current = false;
      if (open && !disabled && document.activeElement === document.body) trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("pointerup", releasePopupPointer, true);
    window.addEventListener("pointercancel", releasePopupPointer, true);
    document.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      pointerInPopup.current = false;
      visibility?.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("pointerup", releasePopupPointer, true);
      window.removeEventListener("pointercancel", releasePopupPointer, true);
      document.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [present, open, disabled, dismiss, setOpen]);
  useLayoutEffect(() => {
    const viewport = optionsViewport.current;
    const option = viewport?.querySelector<HTMLElement>(`[data-index="${resolvedActive}"]`);
    if (!visible || !viewport || !option) return;
    // Keep keyboard navigation inside the list; scrolling the page or dialog
    // would move the trigger and dismiss its menu.
    const top = option.offsetTop, bottom = top + option.offsetHeight;
    if (top < viewport.scrollTop) viewport.scrollTop = top;
    else if (bottom > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = bottom - viewport.clientHeight;
  }, [resolvedActive, visible, items.length]);
  useEffect(() => {
    if (disabled) dismiss();
  }, [disabled, dismiss]);
  const begin = () => {
    setQuery(null);
    const preferred = all.findIndex(([key]) => key === value && !disabledValues.includes(key));
    setActive(preferred >= 0 ? preferred : Math.max(0, all.findIndex(([key]) => !disabledValues.includes(key))));
    setOpen(true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    const key = event.key;
    if (key === "Escape") {
      if (visible) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
      return;
    }
    if (key === "Tab") {
      setOpen(false);
      return;
    }
    if (["ArrowDown", "ArrowUp"].includes(key) || (!editable && ["Home", "End"].includes(key))) {
      event.preventDefault();
      if (!enabledIndices.length) return;
      const current = enabledIndices.indexOf(resolvedActive);
      setActive(
        key === "Home"
          ? enabledIndices[0]
          : key === "End"
            ? enabledIndices[enabledIndices.length - 1]
            : !visible
              ? (enabledIndices.includes(selected) ? selected : enabledIndices[0])
              : enabledIndices[(current + (key === "ArrowDown" ? 1 : -1) + enabledIndices.length) % enabledIndices.length],
      );
      if (!visible) setQuery(null);
      setOpen(true);
    } else if (key === "Enter" || (!editable && key === " ")) {
      event.preventDefault();
      if (visible) choose(resolvedActive);
      else {
        setActive(enabledIndices.includes(selected) ? selected : enabledIndices[0] ?? -1);
        setQuery(null);
        setOpen(true);
      }
    } else if (
      !editable && key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      const now = Date.now();
      search.current = {
        text:
          (now - search.current.at < 700 ? search.current.text : "") +
          key.toLowerCase(),
        at: now,
      };
      const index = items.findIndex(([key, text]) =>
        !disabledValues.includes(key) && text.toLowerCase().startsWith(search.current.text),
      );
      if (index >= 0) {
        event.preventDefault();
        setActive(index);
        setQuery(null);
        setOpen(true);
      }
    }
  };
  const common = {
    role: "combobox",
    "aria-label": t(label),
    "aria-haspopup": "listbox" as const,
    "aria-expanded": visible,
    "aria-controls": visible ? id : undefined,
    "aria-activedescendant": visible && resolvedActive >= 0 && items[resolvedActive] ? `${id}-${resolvedActive}` : undefined,
    "data-value": value,
    disabled, onKeyDown, onBlur: () => { if (!pointerInPopup.current) setOpen(false); },
    ref: (node: HTMLButtonElement | HTMLInputElement | null) => { trigger.current = node; },
  };
  return (
    <>
      {editable ? <div className="version-picker" ref={wrapper}>
        <input {...common} type="text" aria-autocomplete="list" autoComplete="off" spellCheck={false}
          value={visible && query !== null ? query : caption}
          onFocus={event => event.currentTarget.select()}
          onClick={() => { if (!visible) begin(); }}
          onChange={event => {
            const text = event.currentTarget.value;
            setQuery(text);
            const needle = text.trim().toLocaleLowerCase();
            const matches = all.filter(([key, label]) => (key + " " + label).toLocaleLowerCase().includes(needle));
            setActive(Math.max(0, matches.findIndex(([key]) => !disabledValues.includes(key))));
            setOpen(true);
          }}/>
        <button type="button" tabIndex={-1} className="version-toggle" aria-label={toggleLabel}
          disabled={disabled} onPointerDown={e => e.preventDefault()}
          onClick={() => { trigger.current?.focus({ preventScroll: true }); if (visible) setOpen(false); else begin(); }}>
          <ChevronDown size={15} aria-hidden="true"/>
        </button>
      </div> : <button {...common} className="select-trigger" type="button" title={caption}
        onClick={() => { if (visible) setOpen(false); else begin(); }}>
        <span>{caption}</span><ChevronDown size={15} aria-hidden="true"/>
      </button>}
      {present && !disabled &&
        createPortal(
          <div
            ref={popup}
            className="select-popup"
            inert={!visible}
            aria-hidden={!visible || undefined}
            role="listbox"
            id={id}
            aria-label={t(label)}
            onPointerDown={() => { pointerInPopup.current = true; }}
          >
            <div ref={optionsViewport} className="select-options">
              {!items.length && <div className="select-empty">{t("没有匹配的版本")}</div>}
              {items.map(([key, text], index) => (
                <div
                  key={key}
                  id={`${id}-${index}`}
                  role="option"
                  aria-selected={key === value}
                  aria-disabled={disabledValues.includes(key) || undefined}
                  data-value={key}
                  data-index={index}
                  data-active={index === resolvedActive}
                  className="select-option"
                  onPointerMove={() => { if (!disabledValues.includes(key)) setActive(index); }}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => choose(index)}
                >
                  <span>{text}</span>
                  {key === value && <Check size={15} aria-hidden="true" />}
                </div>
              ))}
            </div>
          </div>,
          trigger.current?.closest("dialog") || document.body,
        )}
    </>
  );
}
