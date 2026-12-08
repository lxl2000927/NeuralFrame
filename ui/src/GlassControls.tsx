import type { KeyboardEvent, RefObject } from "react";
import { Select } from "./Select";
import { Search, X } from "lucide-react";
import { t } from "./i18n";

export function LibrarySearch({ input, label, placeholder, value, change, onKeyDown, size = "lg", className = "", inputType = "search" }: {
  input: RefObject<HTMLInputElement | null>; label: string; placeholder: string; value: string;
  change: (value: string) => void; onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  size?: "sm" | "md" | "lg"; className?: string; inputType?: "search" | "text";
}) {
  return <div className={className ? `library-search ${className}` : "library-search"} data-size={size}>
    <Search size={16} aria-hidden="true"/>
    <input type={inputType} ref={input} aria-label={label} placeholder={placeholder} value={value}
      onChange={event => change(event.currentTarget.value)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key === "Escape" && value) {
        event.preventDefault();
        event.stopPropagation();
        change("");
      } else onKeyDown?.(event);
    }}/>
    {value && <button className="search-clear" type="button" aria-label={t("清除搜索")}
      onPointerDown={event => { if (event.button === 0) event.preventDefault(); }}
      onClick={() => { change(""); input.current?.focus(); }}><X size={14} aria-hidden="true"/></button>}
  </div>;
}

export function VersionPicker({ label, options, value, disabled, change, unavailable }: {
  label: string; options: string[][]; value: string; disabled: boolean;
  change: (id: string) => void; unavailable?: string;
}) {
  return <Select editable label={label} toggleLabel={t("{0}版本列表", [label])}
    options={options} value={value} disabled={disabled} disabledValues={unavailable ? [unavailable] : []}
    onChange={change}/>;
}
