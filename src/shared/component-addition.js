'use strict';

// Some projects retain their tag and encode the logical version in an asset
// name that changes on repack. The version already includes the build/hotfix.
function additionVariant(provider, assetName = '') {
  const name = assetName.toLowerCase();
  if (['sm86','sm86-delta','optiscaler-presr','reshade'].includes(provider)) return '';
  return name;
}

module.exports = {additionVariant};
