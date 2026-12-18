import { type CSSProperties, type ReactNode } from "react";
import { navigateRadioGroup } from "./components";
import { SlidingPill } from "./SlidingPill";

export function SlidingSegments<T extends string>({ className, label, value, items, onChange }: {
  className: string; label: string; value: T;
  items: { value: T; label: ReactNode }[]; onChange: (value: T) => void;
}) {
  const selected = items.findIndex(item => item.value === value);

  return <div role="radiogroup" aria-label={label} className={`sliding-segments ${className}`} data-value={value}
    style={{ "--segment-count": items.length } as CSSProperties} onKeyDown={navigateRadioGroup}>
    <SlidingPill kind="segment" activeSelector='[role="radio"][aria-checked="true"]' activeKey={value} dragAxis="horizontal" />
    {items.map((item, index) => <button key={item.value} type="button" role="radio"
      aria-checked={selected === index} tabIndex={Math.max(0, selected) === index ? 0 : -1}
      onClick={() => { if (index !== selected) onChange(item.value); }}>
      {item.label}
    </button>)}
  </div>;
}
