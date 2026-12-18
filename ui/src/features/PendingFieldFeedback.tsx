import { RotateCcw } from "lucide-react";
import { t } from "../i18n";
import { PendingSetting } from "./PendingSetting";

export function PendingFieldFeedback({
  before,
  after,
  fieldLabel,
  onReset,
  resetDisabled = false,
}: {
  before?: string;
  after: string;
  fieldLabel: string;
  onReset?: () => void;
  resetDisabled?: boolean;
}) {
  if (before === after) return null;
  return (
    <div className="pending-field-bar" data-changed="true">
      <PendingSetting before={before} after={after} />
      {onReset && (
        <button
          type="button"
          className="pending-field-reset"
          disabled={resetDisabled}
          aria-label={t(before ? "恢复{0}的已保存值" : "撤销{0}的修改", [fieldLabel])}
          title={t("仅撤销此项修改，保留其他草稿")}
          onClick={event => {
            // The reset button disappears on success. Keep keyboard focus in
            // this field, on the newly selected radio or the original input.
            const trigger = event.currentTarget;
            const field = trigger.closest(".module-field, .setup-field");
            onReset();
            requestAnimationFrame(() => {
              if (!field?.isConnected || (document.activeElement !== document.body && document.activeElement !== trigger)) return;
              field.querySelector<HTMLElement>(
                'button[role="radio"][aria-checked="true"]:enabled,button[role="combobox"]:enabled,input:enabled',
              )?.focus({preventScroll:true});
            });
          }}
        >
          <RotateCcw size={11} aria-hidden="true" />
          <span>{t("恢复")}</span>
        </button>
      )}
    </div>
  );
}
