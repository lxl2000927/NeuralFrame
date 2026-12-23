export type OptiBuildChannel = "forwarded" | "original" | "localized" | "feeder-presr";
export type OptiBuildProvider = "optiscaler" | "shyvortex-presr" | "optiscaler-presr" | "feeder-presr";

export interface OptiBuildCapabilities {
  readonly controls: boolean;
  readonly presets: boolean;
  readonly passes: boolean;
  readonly acceleration: boolean;
  readonly dlss12VulkanBridge: boolean;
  readonly nativeVulkanNr: boolean;
  readonly xemfgGameMaxFrames: boolean;
}

export interface OptiBuild {
  readonly id: string;
  readonly upstreamVersion: string;
  readonly provider: OptiBuildProvider;
  readonly repo: string;
  readonly upstreamRepo: string | null;
  readonly channel: OptiBuildChannel;
  readonly label: string | null;
  readonly optionalUpdate: boolean;
  readonly optionalModel: boolean;
  readonly evidenceId: string | null;
  readonly capabilities: OptiBuildCapabilities;
}

export interface OptiBuildPair {
  readonly original: string | null;
  readonly localized: string | null;
}

export const DEFAULT_OPTI_BUILD_ID: string;
export const OPTI_BUILDS: readonly OptiBuild[];
export function getOptiBuild(id?: string | null): OptiBuild | null;
export function optiBuildIdFor(source?: string | null, upstreamVersion?: string | null): string | null;
export function optiPairFor(upstreamVersion?: string | null): OptiBuildPair | null;
export function isOptiChannelVersion(version?: string | null): boolean;
