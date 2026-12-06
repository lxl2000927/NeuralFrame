'use strict';

// Some projects retain their tag and encode the logical version in an asset
// name that changes on repack. The version already includes the build/hotfix.
function additionVariant(provider, assetName = '') {
  const name = assetName.toLowerCase();
  if (['sm86','sm86-complete','sm86-delta','optiscaler-presr','reshade'].includes(provider)) return '';
  if (provider === 'smartergamers-nr' && /^nvngx_dlssnr\.(dll|zip)$/.test(name)) return '';
  return name;
}

module.exports = {additionVariant};
