'use strict';
const {packs} = require('./runtime-catalog.json');
const {defaultBuild}=require('../shared/sm86-modes');
const {PROVIDERS}=require('./component-sources');

// Pack IDs distinguish the author's proxy from the separately signed RTXManager build.
function sm86Pack(route, id = defaultBuild(route), root) {
  const pack = packs.find(p=>p.id===id) || require('./component-patches').index(root).packs.get(id);
  if (!['sm86','sm86-delta'].includes(route) || pack?.component!==route) throw Error('所选 sm86 版本与当前路线不匹配。');
  return pack;
}
function legacySm86(pack) {
  return pack.component==='sm86' && pack.repository===PROVIDERS['sm86-complete'].repo;
}

// The caller supplies only the receipt for the same executable and route.
// Before build IDs were recorded, 'sm86' meant the 0.4.2 downstream build.
function assertSm86Selection(id, receipt, root) {
  const pack=sm86Pack('sm86',id,root);
  const installed=receipt && (receipt.graphicsRoute?.buildId ?? 'sm86');
  if (legacySm86(pack) && pack.id!==installed)
    throw Error('此 sm86 版本仅供已安装它的游戏继续使用。新安装请选择原版。');
}
module.exports = {sm86Pack,legacySm86,assertSm86Selection};
