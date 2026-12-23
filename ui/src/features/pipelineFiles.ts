import type { FileRow, Status } from "../types";

const PIPELINE_GROUPS: { label: string; routes: string[]; files: string[]; ownsProxies?: boolean }[] = [
  { label: "叠加层与宿主", routes: ["native", "renodx", "feeder"], files: ["ReShade64.dll", "ReShade32.dll", "ReShade64.json", "ReShade32.json", "dlss5-lab-overlay.addon64", "dlss5-zh-cn.addon64", "dlss5-zh-cn.addon32"] },
  { label: "神经渲染", routes: ["native", "renodx", "feeder", "wuwa-proxy"], files: ["nvngx_dlssnr.dll", "renodx-dlss5.addon64", "renodx-dlss.addon64"] },
  { label: "帧生成", routes: ["native", "renodx", "wuwa-proxy", "anr", "anr-addon", "mfg-scene-feed"], files: ["nvngx_dlssg.dll", "renodx-mfgunlock.addon64", "MFGUnlocker.dll", "MFGUnlocker.asi", "RTXMFG.dll", "dlssg_for_sm86.addon64"] },
  { label: "RTX Encore", routes: ["encore"], ownsProxies: true, files: ["rtx-encore.dll"] },
  { label: "XeMFG / OptiScaler", routes: ["optiscaler", "optifg", "xemfg", "xemfg-optiscaler", "anr", "anr-addon"], ownsProxies: true, files: ["OptiScaler.dll", "OptiScaler.asi", "libxess_fg.dll", "libxell.dll", "amd_fidelityfx_dx12.dll", "amd_fidelityfx_vk.dll"] },
  { label: "老游戏管线", routes: ["feeder"], ownsProxies: true, files: ["dlss5-feed.addon64", "dlss5-feed.addon32", "dlss5-feed-host64.exe", "DLSS5_Feed.fx"] },
  { label: "DLSS 与 Streamline", routes: ["native", "renodx", "sm86", "sm86-delta"], files: ["nvngx_dlss.dll", "nvngx_dlssd.dll", "sl.interposer.dll", "sl.common.dll", "sl.dlss.dll", "sl.dlss_g.dll", "sl.reflex.dll"] },
];

export const baseName = (row: { name?: string; rel?: string }) =>
  (row.rel || row.name || "").split(/[\\/]/).pop() || "";
const byFile = new Map(PIPELINE_GROUPS.flatMap(group => group.files.map(file => [file.toLowerCase(), group] as const)));

export function fileGroup(row: FileRow) {
  if (row.scope === "shared") return "跨游戏共享组件";
  if (row.nativeNeural) return "游戏原生神经渲染组件";
  const group = byFile.get(baseName(row).toLowerCase()) || (row.proxyRoute &&
    PIPELINE_GROUPS.find(candidate => candidate.ownsProxies && candidate.routes.includes(row.proxyRoute!)));
  if (group) return group.label;
  return row.category === "配置" || row.category === "着色器 / 资源" ? "配置与资源" : "其他检测到的文件";
}

const order = ["游戏原生神经渲染组件", ...PIPELINE_GROUPS.map(item => item.label), "其他检测到的文件", "配置与资源", "跨游戏共享组件"];

export function buildPipelineGroups(rows: FileRow[], status?: Status) {
  const activeRoute = status?.graphicsRoute?.route || status?.installedRoute || (status?.encore?.installed ? "encore" : "");
  const groups = new Map<string, FileRow[]>();
  for (const {routes, label} of PIPELINE_GROUPS) if (routes.includes(activeRoute)) groups.set(label, []);
  for (const row of rows) {
    if (!row.present) continue;
    const label = fileGroup(row);
    const existing = groups.get(label);
    if (existing) existing.push(row);
    else groups.set(label, [row]);
  }
  return order.filter(label => groups.has(label)).map(label => ({label, present:groups.get(label)!}));
}

// A name can occur at several paths and bitnesses. Keep those copies together
// even if one path belongs to another loader or to a shared resource.
export function groupDiskFiles(rows: FileRow[]) {
  const files = new Map<string, FileRow[]>();
  for (const row of rows) {
    const name = row.name.toLowerCase();
    const copies = files.get(name);
    if (copies) copies.push(row);
    else files.set(name, [row]);
  }
  const groups = new Map<string, [string, FileRow[]][]>();
  for (const [name, copies] of files) {
    const labels = new Set(copies.map(fileGroup));
    const label = labels.size === 1 ? fileGroup(copies[0]) : "多处同名文件";
    const group = groups.get(label);
    if (group) group.push([name, copies]);
    else groups.set(label, [[name, copies]]);
  }
  return [...order, "多处同名文件"].filter(label => groups.has(label)).map(label => ({label, files: groups.get(label)!}));
}
