import { useEffect, useState } from "react";
import { ChevronRight, ExternalLink, ShieldAlert } from "lucide-react";
import { getBridge } from "../bridge";
import type { graphicsBlockers } from "../diagnostics";
import { t } from "../i18n";
import type { PreflightCheck } from "../types";
import { ACTION_LABELS, openGraphicsSettingsAction } from "./PreflightChecks";

const empty: PreflightCheck[] = [];

// A scan already identifies the game. All active DLSS-G multipliers share
// the same prerequisites. Keep them visible across edits and tab changes.
export function useGraphicsPreflight(active:boolean, id:string | undefined, index:number, route:string, mfgMode:string) {
  const key = JSON.stringify([id,index,route,mfgMode !== "off"]);
  const [result,setResult] = useState<{key:string; checks:PreflightCheck[]}>();
  const ready = result?.key === key;
  useEffect(() => {
    if (ready || !active || !id || index < 0 || !route) return;
    const inspect = getBridge().gamePreflight;
    if (typeof inspect !== "function") return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void inspect(id,{index, route, mfgMode}).then(checks => {
        if (!cancelled && Array.isArray(checks)) setResult({key,checks});
      }).catch(() => {
        // A failed read is not evidence of a block. The deployment review
        // and the explicit diagnostic probe remain independent.
        if (!cancelled) setResult({key,checks:empty});
      });
    }, 100);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [active, id, index, route, mfgMode, key, ready]);
  return ready ? result.checks : empty;
}

export function GraphicsBlockerNotice({issues,busy,onDetails}: {
  issues: ReturnType<typeof graphicsBlockers>; busy:boolean; onDetails?:()=>void;
}) {
  const [opening,setOpening] = useState(false);
  const [guidance,setGuidance] = useState<string>();
  const first = issues.checks[0], conflict = issues.conflicts[0];
  const action = first?.action;
  const reason = first?.reason || conflict?.message || conflict?.code || "DLL 冲突";
  return <div className="graphics-blockers" role="alert">
    <ShieldAlert size={17} aria-hidden="true"/>
    <div>
      <strong>{t("所选方案有 {0} 项阻断",[String(issues.count)])}</strong>
      <span>{t(reason)}</span>
      {guidance && <p>{guidance}</p>}
    </div>
    <div className="inline-actions">
      {action && <button type="button" disabled={busy || opening} onClick={async () => {
        setOpening(true);
        const result = await openGraphicsSettingsAction(action);
        setGuidance(result.guidance);
        setOpening(false);
      }}>{t(ACTION_LABELS[action])}<ExternalLink size={13} aria-hidden="true"/></button>}
      {onDetails && <button type="button" disabled={busy} onClick={onDetails}>
        {t("兼容与显存")}<ChevronRight size={14} aria-hidden="true"/>
      </button>}
    </div>
  </div>;
}
