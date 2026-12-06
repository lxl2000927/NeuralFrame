import { t } from "./i18n";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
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
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: string[][];
  disabled?: boolean;
  disabledValues?: string[];
}) {
  const rawItems = options.some(([id]) => id === value)
    ? options
    : [[value, t("{0}（当前配置）", [value])], ...options];
  const items = rawItems.map(([id, text]) => [id, t(text)]);
  const enabledIndices = items.flatMap(([key], index) => disabledValues.includes(key) ? [] : [index]);
  const selected = Math.max(
    0,
    items.findIndex(([id]) => id === value),
  );
  const { open, present, panel: popup, setOpen, dismiss } = useMenuDisclosure();
  const [active, setActive] = useState(selected);
  const [position, setPosition] = useState({
    left: 0,
    top: 0,
    width: 0,
    maxHeight: 280,
  });
  const trigger = useRef<HTMLButtonElement>(null);
  const anchor = useRef<{ left: number; top: number } | null>(null);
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
    if (!visible || !trigger.current) return;
    const r = trigger.current.getBoundingClientRect();
    anchor.current = { left: r.left, top: r.top };
    const below = innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const upward =
      below < Math.min(200, items.length * 36 + 10) && above > below;
    const maxHeight = Math.min(
      280,
      Math.max(40, upward ? above - 6 : below - 6),
    );
    const width = Math.min(Math.max(r.width, 180), innerWidth - 24);
    // Measure after setting width so wrapped version names anchor above correctly.
    if (popup.current) {
      popup.current.dataset.side = upward ? "above" : "below";
      popup.current.style.width = `${width}px`;
      popup.current.style.maxHeight = `${maxHeight}px`;
    }
    const height = Math.min(
      maxHeight,
      (popup.current?.scrollHeight || items.length * 36 + 8) + 2,
    );
    setPosition({
      left: Math.max(12, Math.min(r.left, innerWidth - width - 12)),
      top: upward ? r.top - height - 6 : r.bottom + 6,
      width,
      maxHeight,
    });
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
        !trigger.current?.contains(event.target as Node) &&
        !popup.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    const scrolled = (event: Event) => {
      if (popup.current?.contains(event.target as Node)) return;
      // Focusing an off-screen control can deliver its scroll event after the
      // menu opens. Close only when scrolling actually moves the anchor.
      const rect = trigger.current?.getBoundingClientRect(), previous = anchor.current;
      if (rect && previous && (Math.abs(rect.left - previous.left) > 1 || Math.abs(rect.top - previous.top) > 1)) dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      visibility?.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [present, disabled, dismiss, setOpen]);
  useEffect(() => {
    if (visible)
      popup.current
        ?.querySelector(`[data-index="${active}"]`)
        ?.scrollIntoView({ block: "nearest" });
  }, [active, visible]);
  useEffect(() => {
    if (disabled) dismiss();
  }, [disabled, dismiss]);
  return (
    <>
      <button
        ref={trigger}
        className="select-trigger"
        role="combobox"
        type="button"
        aria-label={t(label)}
        aria-haspopup="listbox"
        aria-expanded={visible}
        aria-controls={visible ? id : undefined}
        aria-activedescendant={visible ? `${id}-${active}` : undefined}
        data-value={value}
        disabled={disabled}
        title={items[selected]?.[1]}
        onClick={() => {
          setActive(enabledIndices.includes(selected) ? selected : enabledIndices[0] ?? selected);
          setOpen(!open);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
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
          if (["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) {
            event.preventDefault();
            if (!enabledIndices.length) return;
            const current = enabledIndices.indexOf(active);
            setActive(
              key === "Home"
                ? enabledIndices[0]
                : key === "End"
                  ? enabledIndices[enabledIndices.length - 1]
                  : !visible
                    ? (enabledIndices.includes(selected) ? selected : enabledIndices[0])
                    : enabledIndices[(current + (key === "ArrowDown" ? 1 : -1) + enabledIndices.length) % enabledIndices.length],
            );
            setOpen(true);
          } else if (key === "Enter" || key === " ") {
            event.preventDefault();
            if (visible) choose(active);
            else {
              setActive(enabledIndices.includes(selected) ? selected : enabledIndices[0] ?? selected);
              setOpen(true);
            }
          } else if (
            key.length === 1 &&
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
              setOpen(true);
            }
          }
        }}
      >
        <span>{items[selected]?.[1]}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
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
            style={position}
          >
            {items.map(([key, text], index) => (
              <div
                key={key}
                id={`${id}-${index}`}
                role="option"
                aria-selected={key === value}
                aria-disabled={disabledValues.includes(key) || undefined}
                data-value={key}
                data-index={index}
                data-active={index === active}
                className="select-option"
                onPointerMove={() => { if (!disabledValues.includes(key)) setActive(index); }}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => choose(index)}
              >
                <span>{text}</span>
                {key === value && <Check size={15} aria-hidden="true" />}
              </div>
            ))}
          </div>,
          trigger.current?.closest("dialog") || document.body,
        )}
    </>
  );
}
