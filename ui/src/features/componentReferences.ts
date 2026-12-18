import type { FileRow, Status } from "../types";
import type { LibraryVersion } from "./libraryCatalog";

export type ComponentReference = {
  component: string;
  name: string;
  provider?: boolean;
  version?: string;
  sha256?: string | null;
  source?: string;
};

// Only distinctive component names are useful hints. A generic proxy name
// (dxgi.dll, version.dll, winmm.dll) alone cannot identify its owner.
const fileTypes: Record<string, string> = {
  "nvngx_dlss.dll":"dlss-sr", "nvngx_dlssg.dll":"dlss-fg", "nvngx_dlssd.dll":"dlss-rr", "nvngx_dlssnr.dll":"dlss-nr",
  "renodx-dlss5.addon64":"renodx-nr", "renodx-dlss.addon64":"renodx-multipass",
  "renodx-mfgunlock.addon64":"mfg-renodx", "mfgunlocker.dll":"mfg-universal", "mfgunlocker.asi":"mfg-universal", "rtxmfg.dll":"mfg-universal",
  "rtx-encore.dll":"encore", "optiscaler.dll":"optiscaler", "optiscaler.asi":"optiscaler",
  "libxess_fg.dll":"xemfg-intel", "libxell.dll":"xemfg-intel",
  "reshade32.dll":"reshade", "reshade64.dll":"reshade", "reshade32.json":"reshade", "reshade64.json":"reshade",
  "dlss5-lab-overlay.addon64":"overlay", "dlss5_feed.fx":"feeder",
  "dlss5-zh-cn.addon32":"localization", "dlss5-zh-cn.addon64":"localization",
  "dlss5-feed.addon32":"feeder", "dlss5-feed.addon64":"feeder", "dlss5-feed-host64.exe":"feeder",
};
export function componentForFile(row: Pick<FileRow, "name" | "featureMismatch" | "proxyRoute" | "routeSha256">) {
  if (row.featureMismatch) return undefined;
  const key = row.name.toLowerCase();
  if (/^sl\.[\w.]+\.dll$/.test(key)) return "streamline";
  if (key === "winmm.dll" && row.proxyRoute === "feeder") return "preloader";
  // The inventory only supplies a proxy owner after a receipt hash match.
  if (row.proxyRoute === "encore" || row.proxyRoute === "sm86" || row.proxyRoute === "sm86-delta") return row.proxyRoute;
  // A route-pinned DLL may instead be an ANR provider with the same name.
  if (key === "nvngx_dlssg.dll" && row.routeSha256) return undefined;
  return Object.hasOwn(fileTypes,key) ? fileTypes[key] : undefined;
}

const providers = new Map<string, [string, string]>([
  ["optifg", ["optiscaler", "OptiScaler · OptiFG"]],
  ["xemfg", ["mfg-universal", "MFG Unlocker · XeMFG"]],
  ["xemfg-optiscaler", ["mfg-universal", "MFG Unlocker · XeMFG"]],
  ["anr", ["anr", "ANR FG"]],
  ["anr-addon", ["anr-addon", "ANR FG"]],
  ["sm86", ["sm86", "Dlssg_for_sm86"]],
  ["sm86-delta", ["sm86-delta", "Dlssg_for_sm86"]],
  ["renodx-mfgunlock", ["mfg-renodx", "MFGAdaUnlock-RenoDX"]],
  ["mfg-unlocker-asi", ["mfg-universal", "MFG-Unlocker ASI"]],
  ["standalone", ["mfg-universal", "MFG Universal"]],
  ["encore", ["encore", "RTX Encore"]],
]);

// Use the installed route exclusively. A pending engine choice is not evidence
// for an installed provider, even when both releases have the same version.
export function deployedProvider({ graphicsRoute, launcherProtected, mfg, encore }: Status): ComponentReference | undefined {
  const installed = mfg?.currentConfig;
  if (graphicsRoute?.filesPresent === false) return;
  const route = graphicsRoute?.route || (launcherProtected && mfg?.version ? "standalone" : installed?.backend);
  // These backends are only reported for files found on disk. Their installed
  // flag denotes the enabled setting, which may be off while the file remains.
  if (!graphicsRoute && installed?.installed === false &&
    route !== "renodx-mfgunlock" && route !== "mfg-unlocker-asi") return;
  const identity = route && providers.get(route);
  if (!identity) return;
  const version = graphicsRoute ? graphicsRoute.providerVersion : route === "encore" ? encore?.version : mfg?.version || installed?.version;
  return {component:identity[0], name:identity[1], version, provider:true};
}

// A shared binary may appear in more than one release. Return all matches,
// including ambiguous ones, so callers never infer a build from a version.
export function matchingBuilds(versions: LibraryVersion[], hash?: string | null) {
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return [];
  const digest = hash.toLowerCase();
  const matches = (file: {sha256?: string | null}) => file.sha256?.toLowerCase() === digest;
  return versions.filter(row => row.pack?.files?.some(matches) ||
    row.packages.some(pkg => pkg.files?.some(matches)) || row.releases.some(matches));
}

const related: Record<string, string> = {
  anr:"anr-addon", "anr-addon":"anr", sm86:"sm86-delta", "sm86-delta":"sm86",
  "renodx-nr":"dlss-nr", "dlss-nr":"renodx-nr", "renodx-multipass":"renodx-nr",
  "mfg-universal":"xemfg-intel", "xemfg-intel":"mfg-universal", "mfg-renodx":"dlss-fg",
  "dlss-fg":"mfg-renodx", "dlss-sr":"streamline", "dlss-rr":"dlss-sr", streamline:"dlss-sr",
  reshade:"renodx-nr", feeder:"reshade", preloader:"feeder", localization:"reshade", overlay:"reshade",
  optiscaler:"anr-addon", encore:"dlss-nr",
};
export function relatedComponent(id: string) {
  return Object.hasOwn(related, id) ? related[id] : undefined;
}
