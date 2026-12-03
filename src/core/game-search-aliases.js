'use strict';

const stores = {Steam:'steam', GOG:'gog', Xbox:'xbox'};
let namesById;

function searchAliases(game) {
  if (game.searchAliases) return game.searchAliases;
  const store = stores[game.launcher];
  const id = store === 'xbox' ? game.productId : game.id;
  if (!store || !id) return [];
  if (!namesById) {
    namesById = new Map();
    for (const {keys, names} of require('./game-search-names.json').entries) {
      for (const key of keys) {
        // Ambiguous store IDs cannot identify a particular title.
        namesById.set(key, namesById.has(key) ? null : names);
      }
    }
  }
  return namesById.get(store + ':' + String(id).toLowerCase()) || [];
}

module.exports = {searchAliases};
