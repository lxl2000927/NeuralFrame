'use strict';

const stores={Steam:'steam',GOG:'gog',Xbox:'xbox'};
let storeIndex,nameIndex;
const normalized=s=>typeof s==='string' ? s.replace(/[™®]/g,'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase() : '';

function unique(index,key,names) {
  // The same title can belong to a remake, sequel or distinct game. Never
  // resolve ambiguity using iteration order or a substring match.
  if (!key) return;
  if (!index.has(key)) index.set(key,names);
  else if (index.get(key)!==names) index.set(key,null);
}
function storesById() {
  if (storeIndex) return storeIndex;
  storeIndex=new Map();
  for (const {keys,names} of require('./game-search-names.json').entries)
    for (const key of keys) unique(storeIndex,key,names);
  return storeIndex;
}
function loadNames() {
  if (nameIndex) return;
  nameIndex=new Map();
  for (const {names,storeOnly} of require('./game-search-names.json').entries) {
    if (!storeOnly) for (const title of names) unique(nameIndex,normalized(title),names);
  }
}
function verifiedTitle(name) {
  loadNames();
  return nameIndex.get(normalized(name)) || [];
}
function searchAliases(game) {
  if (game.searchAliases) return game.searchAliases;
  const store=stores[game.launcher];
  if (store) {
    const id=store==='xbox' ? game.productId : game.id;
    return id && storesById().get(store+':'+String(id).toLowerCase()) || [];
  }
  if (game.launcher==='Epic Games') {
    if (!game.epicSlug && !game.manifestTitle) return [];
    loadNames();
    const byId=storesById().get('epic:'+normalized(game.epicSlug));
    const byTitle=game.manifestTitle ? nameIndex.get(normalized(game.name)) : null;
    if (byId && byTitle && byId!==byTitle) return [];
    return byId || byTitle || [];
  }
  if (game.launcher==='NetEase Games') {
    const title=normalized(game.name);
    return verifiedTitle(title==='once human global' ? 'once human' : title);
  }
  return [];
}

// The worker reads ProductName from the selected PE resource. An unverified
// folder, publisher or executable basename by itself is never an identity.
function executableTitle(game,product,exe) {
  if (!game || !product || !exe || game.launcher==='Steam' || game.searchAliases?.length) return null;
  const key=normalized(product);
  if (!key || key.length>160) return null;
  const stem=normalized(exe.split(/[\\/]/).pop().replace(/(?:-Win64-Shipping)?\.exe$/i,''));
  const compact=s=>s.replace(/[\s:_-]/g,'');
  if (key!==normalized(game.name) && (compact(key).length<5 || compact(key)!==compact(stem))) return null;
  return key;
}
module.exports={searchAliases,executableTitle,verifiedTitle};
