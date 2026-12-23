import type { EngineInfo, FileRow, Library } from "../../ui/src/types";

export type GameVersionPolicyMode = "recommended" | "latest" | "pinned";

export interface GameVersionPolicy {
  mode: GameVersionPolicyMode;
  packageId?: string;
  candidateId?: string;
  packId?: string;
  buildVersion?: string;
  version?: string;
  label?: string;
}

export interface PolicyDownloadRequirement {
  dependency: string;
  name: string;
  size: number;
}

export interface PolicyOption {
  kind: "package" | "pack" | "candidate" | "optiscaler";
  component: string;
  optionValue: string;
  packageId?: string;
  candidateId?: string;
  packId?: string;
  buildVersion?: string;
  version: string;
  displayVersion?: string;
  releaseVersions?: string[];
  label?: string;
  channel?: string;
  source?: string;
  cached: boolean;
  recommended: boolean;
  optionalUpdate?: boolean;
  trustedAdapter?: boolean;
  prerelease?: boolean;
  withdrawn?: boolean;
  stale?: boolean;
  nativeOnly?: boolean;
  targetKeys?: string[];
  size?: number;
  sha256?: string | null;
  dependency?: string;
  downloadName?: string;
  files?: { rel: string; sha256: string; size: number; version?: string | null; bitness?: number | null }[];
  engine?: EngineInfo;
  pkg?: Library["packages"][number];
  pack?: Library["runtimePacks"][number];
  candidate?: NonNullable<Library["updates"]>["candidates"][number];
}

export interface ResolvedVersionState {
  component: string;
  mode: GameVersionPolicyMode;
  policy: GameVersionPolicy;
  options: PolicyOption[];
  installed: {
    present: boolean;
    version: string | null;
    label: string | null;
    versions?: string[];
    hashes?: string[];
    packageId?: string | null;
    recommended?: boolean;
    rows?: FileRow[];
  };
  recommended: PolicyOption | null;
  latestCompatible: PolicyOption | null;
  planned: PolicyOption | null;
  unavailable: boolean;
  needsDownload: PolicyDownloadRequirement | null;
  alreadyInstalled: boolean;
  hasChange: boolean;
  hasUpdate: boolean;
  availableUpdate: PolicyOption | null;
}

export interface OptiScalerPolicyBuild {
  version: string;
  label: string;
  cached: boolean;
  optionalUpdate?: boolean;
  stale?: boolean;
  withdrawn?: boolean;
  prerelease?: boolean;
  channel?: string;
  upstreamVersion?: string;
  size?: number;
}

export const POLICY_MODES: readonly GameVersionPolicyMode[];
export const LATEST_OPTION_VALUE: "__latest__";
export const CANDIDATE_PREFIX: "candidate:";
export const PACK_PREFIX: "pack:";
export const ENGINE_COMPONENTS: readonly ("encore" | "mfg-universal")[];
export const OPTISCALER_COMPONENT: "optiscaler";

export function compareVersionStrings(a?: string | null, b?: string | null): number;
export function validatePolicyEntry(component: string, entry: unknown): GameVersionPolicy | null;
export function normalizePolicies(
  rawPolicies?: Record<string, unknown> | null,
  legacySelected?: Record<string, string> | null,
  optiPreference?: string | null,
  defaultOptiVersion?: string,
): Record<string, GameVersionPolicy>;
export function policyToOptionValue(component: string, policy?: GameVersionPolicy | null): string;
export function optionValueToPolicy(
  component: string,
  value?: string | null,
  meta?: { version?: string; label?: string },
): GameVersionPolicy;
export function policiesEqual(a?: GameVersionPolicy | null, b?: GameVersionPolicy | null): boolean;
export function optionTargetsRow(option: PolicyOption, row: FileRow): boolean;
export function collectReplaceableOptions(params: {
  component: string;
  library?: Library;
  rows?: FileRow[];
  gpuSm?: string | null;
  nvidiaPresent?: boolean | null;
}): PolicyOption[];
export function resolveReplaceableVersion(params: {
  component: string;
  policy?: GameVersionPolicy | null;
  library?: Library;
  rows?: FileRow[];
  gpuSm?: string | null;
  nvidiaPresent?: boolean | null;
}): ResolvedVersionState;
export function collectEngineOptions(params: {
  component: string;
  library?: Library;
  xeMfg?: boolean;
  sceneFeed?: boolean;
  requireStreamline?: boolean;
}): PolicyOption[];
export function resolveEngineVersion(params: {
  component: string;
  policy?: GameVersionPolicy | null;
  library?: Library;
  current?: EngineInfo | null;
  xeMfg?: boolean;
  sceneFeed?: boolean;
  requireStreamline?: boolean;
}): ResolvedVersionState;
export function collectOptiScalerOptions(params: {
  builds?: OptiScalerPolicyBuild[];
  defaultVersion?: string;
}): PolicyOption[];
export function resolveOptiScalerVersion(params: {
  policy?: GameVersionPolicy | null;
  builds?: OptiScalerPolicyBuild[];
  installedVersion?: string | null;
  defaultVersion?: string;
}): ResolvedVersionState;
