'use strict';
const classic = ['Off','M-INT8','L-INT8','M-FP16','L-FP16'];
const extended = [...classic,'Auto-PERF','Auto-INT8','M-PERF','L-PERF'];
// Only a new standard setup should select the upstream hotfix automatically.
// Legacy receipts without a build ID use the original route ID.
function defaultBuild(route) {
  return route==='sm86' ? 'sm86-043-bugfix2-stock' : route;
}
function supportsQuality(route,buildId) {
  // Both 0.4.2 distributions predate the 0.4.3 quality controls and RR.
  return !!buildId && buildId !== route && buildId !== 'sm86-042-stock';
}
function srModes(route,buildId) {
  return supportsQuality(route,buildId) ? extended : classic;
}
// A client filename on its own is insufficient. Keep the title match
// independent of launcher names and language preferences.
function silverPalaceClient(exe) {
  return typeof exe==='string' && /(?:^|[\\/])SilverPalace[\\/]Binaries[\\/]Win64[\\/]SilverPalaceClient-Win64-Shipping\.exe$/i.test(exe);
}
const silverPalaceNotice='《白银之城》使用 sm86 原版 0.4.3-bugfix2 与 XeSS 补帧时可能出现运动矢量兼容问题。可切回 DLSS。NeuralFrame 不会改写或锁定 Engine.ini。';
function silverPalaceRisk(exe,route,build,engine,enabled) {
  return route==='sm86' && build==='sm86-043-bugfix2-stock' && engine==='XeSS' &&
    (enabled===undefined || enabled===true) && silverPalaceClient(exe);
}
module.exports = {srModes,defaultBuild,supportsQuality,silverPalaceClient,silverPalaceNotice,silverPalaceRisk};
