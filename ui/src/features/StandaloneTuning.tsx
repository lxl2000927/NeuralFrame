import { useState } from "react";
import { Checkbox, Select } from "../components";
import { RangeSlider } from "../liquid-glass/controls";
import { t } from "../i18n";
import { workingResolution } from "./TechnicalFacts";
import { PendingFieldFeedback } from "./PendingFieldFeedback";
import { resourcePresetShortLabel } from "./graphicsPanelHelpers";
import { formatStandaloneNumber, STANDALONE_MODEL_LABELS, standaloneValuesEqual } from "./standaloneProfile";
import type { MfgAdvanced, ResourcePreset, ResourceTier } from "../types";

function StrengthControl({
  label,
  value,
  saved,
  changed,
  min,
  max,
  change,
  onReset,
}: {
  label: string;
  value: number;
  saved?: number;
  changed: boolean;
  min: number;
  max: number;
  change: (n: number) => void;
  onReset?: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <div className="module-field" data-changed={changed ? "true" : undefined}>
      <span className="mode-caption">
        {label}
        <small>{t("范围 {0} 至 {1}", [min, max])}</small>
      </span>
      <div className="strength-inputs">
        <RangeSlider aria-label={label} min={min} max={max} step={0.05} value={value} onValueChange={change} />
        <input
          className="text-field"
          type="number"
          aria-label={label}
          min={min}
          max={max}
          step="any"
          value={editing ?? value}
          onFocus={(e) => setEditing(e.currentTarget.value)}
          onChange={(e) => {
            setEditing(e.currentTarget.value);
            const n = e.currentTarget.valueAsNumber;
            if (Number.isFinite(n) && n >= min && n <= max) change(n);
          }}
          onBlur={() => setEditing(null)}
        />
      </div>
      {changed && (
        <PendingFieldFeedback
          before={saved != null ? formatStandaloneNumber(saved) : undefined}
          after={formatStandaloneNumber(value)}
          fieldLabel={label}
          onReset={onReset}
        />
      )}
    </div>
  );
}

const DEFAULTS = { model: 0, structure: 1, tone: 1, character: -1, characterMask: false } as const;

export function StandaloneTuning({
  value,
  draftAdvanced,
  savedAdvanced,
  resourcePreset,
  baseResourcePreset,
  savedResourcePreset,
  autoResourceTier,
  onResourcePresetChange,
  onChange,
  onResetField,
  onReset,
  resetPending,
  enabled,
}: {
  value: MfgAdvanced;
  draftAdvanced?: MfgAdvanced;
  savedAdvanced?: MfgAdvanced;
  resourcePreset: ResourcePreset;
  baseResourcePreset?: ResourcePreset;
  savedResourcePreset?: ResourcePreset;
  autoResourceTier: ResourceTier;
  onResourcePresetChange: (value: ResourcePreset) => void;
  onChange: (patch: MfgAdvanced) => void;
  onResetField?: (field: "model" | "structure" | "tone" | "character" | "characterMask" | "resourcePreset") => void;
  onReset: () => void;
  resetPending: boolean;
  enabled: boolean;
}) {
  const fields: ["structure" | "tone" | "character", string, string, number, number, number][] = [
    ["structure", "结构强度", "dlss5StructureIntensity", 0, 2, 1],
    ["tone", "色调强度", "dlss5ToneIntensity", 0, 2, 1],
    ["character", "人物强度", "dlss5CharacterIntensity", -1, 2, -1],
  ];
  const autoHint = workingResolution(autoResourceTier);
  const resourceOptions: [string, string][] = [
    ["auto", t("自动（按本机显存 · 当前 {0}）", [autoHint])],
    ["saving", t("省显存模式（75% 工作分辨率）")],
    ["full", t("原生满血（100% 工作分辨率）")],
  ];
  const resourceChanged = Boolean(baseResourcePreset && resourcePreset !== baseResourcePreset);
  const effectiveModel = Number(resetPending && draftAdvanced?.model === undefined ? DEFAULTS.model : (value.model ?? 0));
  const savedModel = savedAdvanced?.model;
  const modelChanged = Boolean(
    draftAdvanced?.model !== undefined ||
    (resetPending && savedModel !== undefined && savedModel !== effectiveModel),
  );
  const effectiveMask = resetPending && draftAdvanced?.characterMask === undefined
    ? DEFAULTS.characterMask
    : (value.characterMask ?? true);
  const savedMask = savedAdvanced?.characterMask;
  const maskChanged = Boolean(
    draftAdvanced?.characterMask !== undefined ||
    (resetPending && savedMask !== undefined && savedMask !== effectiveMask),
  );

  return (
    <section className="module-compat module-advanced" aria-label={t("神经渲染高级参数")}>
      <h3>{t("神经渲染高级参数")}</h3>
      <p className="footnote">{t("保留游戏内调整的外观参数。以下修改在预览并应用后写入，需重启游戏。")}</p>
      <div className="module-fields">
        <div className="module-field" data-changed={resourceChanged ? "true" : undefined}>
          <span>{t("渲染资源开销")}</span>
          <Select
            label={t("渲染资源开销")}
            value={resourcePreset}
            options={resourceOptions}
            onChange={(v) => onResourcePresetChange(v as ResourcePreset)}
          />
          {resourceChanged && (
            <PendingFieldFeedback
              before={savedResourcePreset ? t(resourcePresetShortLabel(savedResourcePreset)) : undefined}
              after={t(resourcePresetShortLabel(resourcePreset))}
              fieldLabel={t("渲染资源开销")}
              onReset={onResetField ? () => onResetField("resourcePreset") : undefined}
            />
          )}
        </div>
        <div className="module-field" data-changed={modelChanged ? "true" : undefined}>
          <span>{t("神经渲染模型策略")}</span>
          <Select
            label={t("神经渲染模型策略")}
            value={String(effectiveModel)}
            options={[["0", "Model A"], ["1", "Model B"], ["2", "Model C"]]}
            onChange={(v) => onChange({ model: Number(v) })}
          />
          {modelChanged && (
            <PendingFieldFeedback
              before={savedModel != null ? (STANDALONE_MODEL_LABELS[savedModel] || String(savedModel)) : undefined}
              after={STANDALONE_MODEL_LABELS[effectiveModel] || String(effectiveModel)}
              fieldLabel={t("神经渲染模型策略")}
              onReset={!resetPending && onResetField ? () => onResetField("model") : undefined}
            />
          )}
        </div>
        {fields.map(([key, label, settingKey, min, max, fallback]) => {
          const current = Number(resetPending && draftAdvanced?.[key] === undefined ? DEFAULTS[key] : (value[key] ?? fallback));
          const savedVal = savedAdvanced?.[key];
          const changed = Boolean(
            draftAdvanced?.[key] !== undefined ||
            (resetPending && savedVal !== undefined && !standaloneValuesEqual(settingKey, savedVal, current)),
          );
          return (
            <StrengthControl
              key={key}
              label={t(label)}
              min={min}
              max={max}
              value={current}
              saved={savedVal}
              changed={changed}
              change={(n) => onChange({ [key]: n })}
              onReset={!resetPending && onResetField ? () => onResetField(key) : undefined}
            />
          );
        })}
        <div className="module-field" data-changed={maskChanged ? "true" : undefined}>
          <label>
            <Checkbox checked={effectiveMask} onChange={(characterMask) => onChange({ characterMask })} />
            {t("人物遮罩")}
          </label>
          {maskChanged && (
            <PendingFieldFeedback
              before={savedMask != null ? t(savedMask ? "开启" : "关闭") : undefined}
              after={t(effectiveMask ? "开启" : "关闭")}
              fieldLabel={t("人物遮罩")}
              onReset={!resetPending && onResetField ? () => onResetField("characterMask") : undefined}
            />
          )}
        </div>
        <button type="button" disabled={!enabled || resetPending} onClick={onReset}>
          {t(resetPending ? "重置待应用" : "重置神经渲染调校")}
        </button>
        {resetPending && <p className="footnote">{t("应用时恢复默认的神经渲染调校参数。")}</p>}
      </div>
    </section>
  );
}
