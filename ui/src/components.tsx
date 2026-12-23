export { Checkbox, Switch } from "./liquid-glass/controls";
import { t } from "./i18n";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Gamepad2, X, LoaderCircle } from "lucide-react";
import type { Game } from "./types";
import { useExitTransition } from "./menuFocus";
import { motionEnabled } from "./motion";
import { useArtwork } from "./useArtwork";
export { Select } from "./Select";
export function navigateRadioGroup(event: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]:enabled')];
  const current = radios.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  event.preventDefault();
  const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
  const next = event.key === "Home" ? 0 : event.key === "End" ? radios.length - 1 : (current + step + radios.length) % radios.length;
  radios[next].focus();
  radios[next].click();
}
export function Artwork({
  game,
  large = false,
  layout = "thumbnail",
  onImageReady,
}: {
  game: Game;
  large?: boolean;
  layout?: "thumbnail" | "cover" | "banner";
  onImageReady?: (image: HTMLImageElement | null) => void;
}) {
  const [backdropSource, setBackdropSource] = useState<string>();
  const [loadedSource, setLoadedSource] = useState<string>();
  const {ref, url, tile, hero, custom, failed} = useArtwork(game, layout);
  const candidates = layout === "thumbnail"
    ? [url, hero, tile]
    : custom ? [url, tile, hero] : [tile, hero, url];
  const source = candidates.find(Boolean);
  const heroCover = layout === "cover" && !!hero && !tile && !(custom && url);
  const imageRef = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const image = imageRef.current;
    if (source && image?.complete && image.naturalWidth > 0) setLoadedSource(source);
  }, [source]);
  useEffect(() => {
    if (!onImageReady) return;
    const image = imageRef.current;
    if (!image) { onImageReady(null); return; }
    const loaded = () => onImageReady(image.naturalWidth ? image : null);
    if (image.complete) loaded();
    else onImageReady(null);
    image.addEventListener("load", loaded);
    return () => image.removeEventListener("load", loaded);
  }, [source, onImageReady]);
  return (
    <span
      ref={ref}
      className={`artwork ${large ? "large" : ""}`}
      data-ready={!source || loadedSource === source || undefined}
    >
      {source ? (
        <>
          {layout === "cover" && backdropSource === source && (
            <span
              aria-hidden="true"
              className="card-backdrop"
              style={{ backgroundImage: `url(${JSON.stringify(source)})` }}
            />
          )}
          <img
            ref={imageRef}
            src={source}
            data-hero={heroCover || undefined}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={(event) => {
              setLoadedSource(source);
              if (layout === "cover") {
                const { naturalWidth, naturalHeight } = event.currentTarget;
                setBackdropSource(naturalWidth / naturalHeight < 16 / 9 - 0.035 ? source : undefined);
              }
            }}
            onError={() => failed(source)}
          />
        </>
      ) : (
        <Gamepad2 aria-hidden="true" />
      )}
    </span>
  );
}
/** Prefer breaking before a filename, leaving the copied path unchanged. */
export function PathText({ value }: { value: string }) {
  const start = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\")) + 1;
  return start && start < value.length
    ? <>{value.slice(0, start)}<wbr />{value.slice(start)}</>
    : value;
}

export function RecordSummary({ children, className }: { children: ReactNode; className?: string }) {
  const press = useRef<{ x: number; y: number } | null>(null);
  return (
    <summary
      className={className}
      onPointerDown={event => { press.current = { x: event.clientX, y: event.clientY }; }}
      onPointerCancel={() => { press.current = null; }}
      onClick={event => {
        const start = press.current;
        press.current = null;
        // Click coordinates are rounded, even when pointerdown landed between pixels.
        if (!start || !event.detail || Math.hypot(event.clientX - start.x, event.clientY - start.y) < 2) return;
        // Chromium also clicks the disclosure when a drag finishes selecting a record.
        const selection = event.currentTarget.ownerDocument.getSelection();
        if (selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true)) {
          event.preventDefault();
        }
      }}
    >{children}</summary>
  );
}

export function Row({
  label,
  hint,
  copyLabel,
  copyHint,
  children,
}: {
  label: string;
  hint?: string;
  copyLabel?: boolean;
  copyHint?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="setting-row">
      <div className="setting-label">
        <span data-copyable={copyLabel}>{t(label)}</span>
        {hint && <small data-copyable={copyHint}>{t(hint)}</small>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty-state">{children}</div>;
}
type SkeletonKind = "cards" | "rows" | "table";
export function Loading({
  text = t("正在读取…"),
  skeleton,
  delay = 120,
}: {
  text?: string;
  skeleton?: SkeletonKind;
  delay?: number;
}) {
  const [shown, setShown] = useState(delay <= 0);
  useEffect(() => {
    if (delay <= 0) {
      setShown(true);
      return;
    }
    setShown(false);
    const timer = window.setTimeout(() => setShown(true), delay);
    return () => window.clearTimeout(timer);
  }, [delay]);
  if (!shown) return null;
  if (skeleton === "cards")
    return (
      <div className="skeleton-grid" role="status" aria-label={t(text)}>
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="skeleton skeleton-card" />
        ))}
      </div>
    );
  if (skeleton === "rows")
    return (
      <div className="skeleton-rows" role="status" aria-label={t(text)}>
        {Array.from({ length: 6 }).map((_, i) => (
          <div className="skeleton-row" key={i}>
            <div className="skeleton skeleton-avatar" />
            <div style={{ flex: 1 }}>
              <div className="skeleton skeleton-line w60" />
              <div className="skeleton skeleton-line w40" />
            </div>
          </div>
        ))}
      </div>
    );
  if (skeleton === "table")
    return (
      <div className="skeleton-stack" role="status" aria-label={t(text)}>
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="skeleton skeleton-line w80" />
        ))}
      </div>
    );
  return (
    <div className="loading" role="status">
      <LoaderCircle size={18} aria-hidden="true" />
      {t(text)}
    </div>
  );
}
const openModals: HTMLDialogElement[] = [];
const modalListeners = new Set<() => void>();
const notifyModals = () => { modalListeners.forEach(fn => fn()); };
export function useTopModal(): HTMLDialogElement | null {
  const [top, setTop] = useState<HTMLDialogElement | null>(() => openModals[openModals.length - 1] ?? null);
  useEffect(() => {
    const sync = () => setTop(openModals[openModals.length - 1] ?? null);
    sync();
    modalListeners.add(sync);
    return () => { modalListeners.delete(sync); };
  }, []);
  return top;
}
export function Modal({
  title,
  children,
  footer,
  onClose,
  onCancel = onClose,
  className = "",
  dismissOnBackdrop = false,
  returnFocus,
  closeDisabled = false,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  onCancel?: () => void;
  className?: string;
  dismissOnBackdrop?: boolean;
  returnFocus?: RefObject<HTMLElement | null>;
  closeDisabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const titleId = useId();
  const [closing, setClosing] = useState(false);
  const finish = useCallback(() => {
    setClosing(false);
    if (!closeDisabled) onClose();
  }, [closeDisabled, onClose]);
  useExitTransition(ref, closing, "opacity", finish);
  function dismiss() {
    if (closing || closeDisabled) return;
    if (motionEnabled()) setClosing(true);
    else onClose();
  }
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const previousFocus = returnFocus?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    // Anchor to the invoking control without making a fixed-position popup
    // inside the dialog inherit an ongoing transform.
    if (previousFocus && previousFocus !== document.body && motionEnabled()) {
      const box = previousFocus.getBoundingClientRect();
      const x = box.left + box.width / 2 - innerWidth / 2;
      const y = box.top + box.height / 2 - innerHeight / 2;
      dialog.style.transformOrigin = `clamp(8%, calc(50% + ${x}px), 92%) clamp(8%, calc(50% + ${y}px), 92%)`;
      dialog.style.setProperty("--modal-offset", `${Math.max(-9, Math.min(9, y * .033))}px`);
    }
    dialog.showModal();
    openModals.push(dialog);
    notifyModals();
    return () => {
      const idx = openModals.lastIndexOf(dialog);
      if (idx >= 0) openModals.splice(idx, 1);
      notifyModals();
      dialog.close();
      const origin = returnFocus?.current ?? previousFocus;
      if (origin?.isConnected && !origin.closest("[hidden], [inert]")) origin.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal ${className}`}
      data-closing={closing || undefined} inert={closing}
      aria-labelledby={titleId}
      onPointerDown={e => {
        const box = e.currentTarget.getBoundingClientRect();
        backdropPress.current = e.target === e.currentTarget &&
          (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom);
      }}
      onClick={e => {
        const box = e.currentTarget.getBoundingClientRect();
        const outside = e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
        if (dismissOnBackdrop && backdropPress.current && e.target === e.currentTarget && outside) dismiss();
        backdropPress.current = false;
      }}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (onCancel === onClose) dismiss();
        else if (!closing) onCancel();
      }}
    >
      <header>
        <h2 id={titleId}>{t(title)}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("关闭对话框")}
          disabled={closeDisabled}
          onClick={dismiss}
        >
          <X aria-hidden="true" />
        </button>
      </header>
      <div className="modal-body">{children}</div>
      {footer && <footer>{footer}</footer>}
    </dialog>
  );
}
