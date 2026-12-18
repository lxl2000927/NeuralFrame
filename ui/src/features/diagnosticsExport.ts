export type DiagnosticsExportMode = "share" | "full";

export type DiagnosticsPreviewResponse = {
  ok: boolean;
  previewText?: string;
  shareToken?: string;
  message?: string;
  cancelled?: boolean;
};

export type DiagnosticsPreviewState = {
  dir: string;
  mode: DiagnosticsExportMode;
  status: "idle" | "loading" | "ready" | "cancelled" | "error";
  previewText?: string;
  shareToken?: string;
  error?: string;
};

export function createIdleDiagnosticsPreview(
  dir: string,
  mode: DiagnosticsExportMode = "share",
): DiagnosticsPreviewState {
  return { dir, mode, status: "idle" };
}

export function createLoadingDiagnosticsPreview(
  dir: string,
  mode: DiagnosticsExportMode,
): DiagnosticsPreviewState {
  // Always discard any prior preview text and token when starting a new preview.
  return { dir, mode, status: "loading" };
}

export function acceptDiagnosticsPreview(
  current: DiagnosticsPreviewState,
  requestDir: string,
  requestMode: DiagnosticsExportMode,
  response: DiagnosticsPreviewResponse | null | undefined,
  fallbackError = "无法生成诊断预览。",
): DiagnosticsPreviewState {
  // Never let a late response from another game or another export mode overwrite active state.
  if (current.dir !== requestDir || current.mode !== requestMode) return current;
  if (response && !response.ok && response.cancelled) {
    return { dir: requestDir, mode: requestMode, status: "cancelled" };
  }
  if (
    response?.ok &&
    typeof response.previewText === "string" &&
    typeof response.shareToken === "string" &&
    response.shareToken.trim().length > 0
  ) {
    return {
      dir: requestDir,
      mode: requestMode,
      status: "ready",
      previewText: response.previewText,
      shareToken: response.shareToken,
    };
  }
  return {
    dir: requestDir,
    mode: requestMode,
    status: "error",
    error: response?.message || fallbackError,
  };
}

export function canSubmitDiagnosticsExport(
  mode: DiagnosticsExportMode,
  dir: string,
  preview: DiagnosticsPreviewState,
  saving: boolean,
): boolean {
  if (saving || !dir) return false;
  return (
    preview.dir === dir &&
    preview.mode === mode &&
    preview.status === "ready" &&
    typeof preview.previewText === "string" &&
    typeof preview.shareToken === "string" &&
    preview.shareToken.trim().length > 0
  );
}

export function buildDiagnosticsPreviewArgs(
  mode: DiagnosticsExportMode,
  dir: string,
  activityLines: readonly string[],
): [dir: string, mode: DiagnosticsExportMode, activity?: string] {
  if (mode === "full") {
    return [dir, "full", activityLines.join("\n")];
  }
  return [dir, "share"];
}

export function buildDiagnosticsSaveArgs(
  mode: DiagnosticsExportMode,
  dir: string,
  shareToken: string,
): [dir: string, activity: "", mode: DiagnosticsExportMode, shareToken: string] {
  // Both share and full modes save from the server-side preview bound to shareToken;
  // raw activity text is never re-sent on save.
  return [dir, "", mode, shareToken];
}
