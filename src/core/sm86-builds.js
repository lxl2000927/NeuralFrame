'use strict';
const {packs} = require('./runtime-catalog.json');
const {defaultBuild}=require('../shared/sm86-modes');

// Pack IDs distinguish the author's proxy from the separately signed RTXManager build.
function sm86Pack(route, id = defaultBuild(route), root) {
  const pack = packs.find(p=>p.id===id) || require('./component-patches').index(root).packs.get(id);
  if (!['sm86','sm86-delta'].includes(route) || pack?.component!==route) throw Error('所选 sm86 版本与当前路线不匹配。');
  return pack;
}
module.exports = {sm86Pack};
