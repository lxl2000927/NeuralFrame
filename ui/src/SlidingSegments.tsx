import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { navigateRadioGroup } from "./components";
import { notifyGlassDrag } from "./liquid-glass/drag";

type Press = { pointerId: number; x: number; slot: number; width: number; dragging: boolean };

export function SlidingSegments<T extends string>({ className, label, value, items, onChange }: {
  className: string; label: string; value: T;
  items: { value: T; label: ReactNode }[]; onChange: (value: T) => void;
}) {
  const press = useRef<Press | null>(null);
  const suppressPointerClick = useRef(false);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const selected = items.findIndex(item => item.value === value);
  const slotAt = (x: number, start: Press) =>
    Math.max(0, Math.min(items.length - 1, start.slot + (x - start.x) / start.width));

  function reset(track: HTMLDivElement) {
    const wasDragging = press.current?.dragging;
    const pointerId = press.current?.pointerId;
    press.current = null;
    if (pointerId !== undefined && track.hasPointerCapture(pointerId)) track.releasePointerCapture(pointerId);
    delete track.dataset.dragging;
    track.style.removeProperty("--drag-slot");
    if (wasDragging && thumbRef.current) notifyGlassDrag(thumbRef.current, false);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const start = press.current;
    if (!start || start.pointerId !== event.pointerId) return;
    if (!(event.buttons & 1)) { reset(event.currentTarget); return; }
    if (!start.dragging) {
      if (Math.abs(event.clientX - start.x) < 5) return;
      start.dragging = true;
      suppressPointerClick.current = true;
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
      event.currentTarget.dataset.dragging = "";
      if (thumbRef.current) notifyGlassDrag(thumbRef.current, true);
    }
    event.currentTarget.style.setProperty("--drag-slot", String(slotAt(event.clientX, start)));
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    const start = press.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const track = event.currentTarget;
    if (start.dragging && event.type === "pointerup") {
      const box = track.getBoundingClientRect();
      if (event.clientY >= box.top - 8 && event.clientY <= box.bottom + 8) {
        const slot = Math.round(slotAt(event.clientX, start));
        track.querySelectorAll("button")[slot]?.focus({ preventScroll: true });
        if (slot !== selected) onChange(items[slot].value);
      }
    }
    reset(track);
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && press.current?.dragging) {
      event.preventDefault();
      event.stopPropagation();
      reset(event.currentTarget);
      return;
    }
    navigateRadioGroup(event);
  }

  return <div role="radiogroup" aria-label={label} className={`sliding-segments ${className}`} data-value={value}
    style={{ "--segment-count": items.length, "--selected-slot": Math.max(0, selected) } as CSSProperties}
    onKeyDown={onKeyDown} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
    onLostPointerCapture={event => { if (event.target === event.currentTarget) end(event); }}
    onPointerLeave={event => {
      if (press.current?.pointerId === event.pointerId && !press.current.dragging) reset(event.currentTarget);
    }}>
    <span ref={thumbRef} className="segment-thumb" aria-hidden="true" hidden={selected < 0}/>
    {items.map((item, index) => <button key={item.value} type="button" role="radio"
      aria-checked={selected === index} tabIndex={Math.max(0, selected) === index ? 0 : -1}
      onPointerDown={event => {
        if (event.isPrimary && event.button === 0) {
          suppressPointerClick.current = false;
          press.current = { pointerId: event.pointerId, x: event.clientX, slot: index,
            width: Math.max(1, event.currentTarget.getBoundingClientRect().width), dragging: false };
        }
      }}
      onClick={event => {
        if (event.detail > 0 && suppressPointerClick.current) return;
        if (index !== selected) onChange(item.value);
      }}>
      {item.label}
    </button>)}
  </div>;
}
