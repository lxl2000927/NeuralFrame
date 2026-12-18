import { useLayoutEffect, useRef, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { notifyGlassDrag, switchChangeEvent } from "./drag";
import { motionFrames } from "../motionFrames";
import { onWindowVisibility, windowHidden } from "../windowVisibility";

export function GlassButton({ variant = "clear", loading, disabled, icon, className = "", children, ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "clear" | "tinted"; loading?: boolean; icon?: ReactNode }) {
  return <button type="button" {...props} className={`glass-button ${variant === "tinted" ? "primary" : ""} ${className}`}
    disabled={disabled || loading} aria-busy={loading || undefined}>
    {icon && <span className={loading ? "refresh-spinning" : "glass-button-icon"} aria-hidden="true">{icon}</span>}
    {children}
  </button>;
}

export function RangeSlider({ min, max, step, value, onValueChange, "aria-label": label }: {
  min: number; max: number; step: number; value: number; onValueChange: (value: number) => void; "aria-label": string;
}) {
  const fraction = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  return <div className="liquid-range" data-value={value} style={{ "--fraction": fraction } as CSSProperties}>
    <span aria-hidden="true" className="range-rail"><span className="range-fill"/></span>
    <span aria-hidden="true" className="liquid-thumb"/>
    <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
      onChange={event => onValueChange(event.currentTarget.valueAsNumber)}/>
  </div>;
}

export function Checkbox({ checked, disabled = false, onChange, "aria-label": label, className = "" }: {
  checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void; "aria-label"?: string; className?: string;
}) {
  return <span className={className ? `liquid-checkbox ${className}` : "liquid-checkbox"}
    data-checked={checked ? "true" : undefined} data-disabled={disabled ? "true" : undefined}>
    <span className="checkbox-box" aria-hidden="true">
      <svg className="checkbox-mark" viewBox="0 0 18 18" fill="none">
        <path d="M4.6 9.3L7.6 12.3L13.5 5.9"/>
      </svg>
    </span>
    <input type="checkbox" checked={checked} disabled={disabled} aria-label={label}
      onChange={event => onChange(event.currentTarget.checked)}/>
  </span>;
}

export function Switch({ checked, disabled = false, onChange, "aria-label": label, "aria-describedby": description }: {
  checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void; "aria-label"?: string; "aria-describedby"?: string;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const press = useRef<{ id: number; x: number; travel: number; start: number; dragging: boolean;
    fraction: number; frame: number; trail: { x: number; time: number }[] } | null>(null);
  const swallowClick = useRef(false);
  const stopWatchingPress = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => {
    stopWatchingPress.current?.();
    if (press.current?.frame) motionFrames.cancel(press.current.frame);
  }, []);
  const previous = useRef(checked);
  useLayoutEffect(() => {
    if (previous.current === checked) return;
    thumb.current?.dispatchEvent(new CustomEvent(switchChangeEvent, { bubbles: true, detail: previous.current }));
    previous.current = checked;
  }, [checked]);
  function reset(button: HTMLButtonElement) {
    stopWatchingPress.current?.();
    stopWatchingPress.current = undefined;
    if (press.current?.frame) motionFrames.cancel(press.current.frame);
    if (press.current && thumb.current) notifyGlassDrag(thumb.current, false);
    press.current = null;
    delete button.dataset.dragging;
    button.style.removeProperty("--drag-fraction");
  }
  function cancel(button: HTMLButtonElement) {
    const start = press.current;
    if (!start) return;
    swallowClick.current = true;
    reset(button);
    if (button.hasPointerCapture(start.id)) button.releasePointerCapture(start.id);
  }
  useLayoutEffect(() => {
    if (disabled && buttonRef.current) cancel(buttonRef.current);
  }, [disabled]);
  return <button ref={buttonRef} type="button" className="liquid-switch" role="switch" aria-label={label} aria-checked={checked}
    aria-describedby={description}
    data-value={checked} disabled={disabled}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0 || press.current) return;
      const button = e.currentTarget;
      const knob = thumb.current!;
      const gutter = parseFloat(getComputedStyle(knob).left) || 0;
      const track = button.getBoundingClientRect(), face = knob.getBoundingClientRect();
      const travel = Math.max(1, track.width - face.width - 2 * (button.clientLeft + gutter));
      const offset = face.left - track.left - button.clientLeft - gutter;
      swallowClick.current = false;
      press.current = { id: e.pointerId, x: e.clientX, travel, start: Math.max(0, Math.min(1, offset / travel)),
        dragging: false, fraction: NaN, frame: 0, trail: [{ x: e.clientX, time: e.timeStamp }] };
      const page = button.closest<HTMLElement>(".page-slot");
      const interrupt = () => cancel(button);
      const checkVisible = () => { if (windowHidden() || page?.hidden) interrupt(); };
      const observer = page && new MutationObserver(checkVisible);
      if (page && observer) observer.observe(page, { attributes: true, attributeFilter: ["hidden"] });
      const unsubscribe = onWindowVisibility(checkVisible);
      window.addEventListener("blur", interrupt);
      stopWatchingPress.current = () => {
        observer?.disconnect();
        unsubscribe();
        window.removeEventListener("blur", interrupt);
      };
      try {
        button.setPointerCapture(e.pointerId);
      } catch {
        cancel(button);
      }
    }}
    onPointerMove={e => {
      const start = press.current;
      if (!start || start.id !== e.pointerId) return;
      if (!(e.buttons & 1)) { cancel(e.currentTarget); return; }
      start.trail.push({ x: e.clientX, time: e.timeStamp });
      while (start.trail.length > 2 && (e.timeStamp - start.trail[0].time > 80 || start.trail.length > 32)) start.trail.shift();
      const dx = e.clientX - start.x;
      const button = e.currentTarget;
      if (!start.dragging) {
        if (Math.abs(dx) < 3) return;
        start.dragging = true;
        button.dataset.dragging = "";
      }
      // Keep every sample for flick velocity, but only render the latest position per frame.
      const fraction = Math.min(1, Math.max(0, start.start + dx / start.travel));
      if (start.fraction === fraction) return;
      start.fraction = fraction;
      if (start.frame) return;
      start.frame = motionFrames.input(() => {
        start.frame = 0;
        if (press.current !== start || !thumb.current?.isConnected) return;
        button.style.setProperty("--drag-fraction", String(start.fraction));
        notifyGlassDrag(thumb.current, true);
      });
    }}
    onPointerUp={e => {
      const start = press.current;
      if (start?.id !== e.pointerId) return;
      const box = e.currentTarget.getBoundingClientRect();
      reset(e.currentTarget);
      if (start.dragging) {
        swallowClick.current = true;
        if (e.clientX < 0 || e.clientX >= window.innerWidth || e.clientY < box.top - 8 || e.clientY > box.bottom + 8) return;
        const first = start.trail[0], elapsed = e.timeStamp - first.time;
        const speed = elapsed > 0 && elapsed <= 160 ? (e.clientX - first.x) / elapsed : 0;
        const next = Math.abs(speed) >= .11 ? speed > 0 : start.start + (e.clientX - start.x) / start.travel > .5;
        if (next !== checked) onChange(next);
      } else if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) {
        swallowClick.current = true;
      }
    }}
    onLostPointerCapture={e => { if (press.current?.id === e.pointerId) cancel(e.currentTarget); }}
    onPointerCancel={e => { if (press.current?.id === e.pointerId) cancel(e.currentTarget); }}
    onKeyDown={e => {
      if (e.key === "Escape" && press.current) {
        e.preventDefault();
        e.stopPropagation();
        cancel(e.currentTarget);
      }
    }}
    onBlur={e => cancel(e.currentTarget)}
    onClick={e => {
      if (!swallowClick.current || e.detail === 0) onChange(!checked);
      swallowClick.current = false;
    }}>
    <span className="switch-rail" aria-hidden="true"/>
    <span ref={thumb} className="liquid-thumb" aria-hidden="true"/>
  </button>;
}
