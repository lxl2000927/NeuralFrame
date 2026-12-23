'use strict';

// Pure, frontend-safe manifest of pinned OptiScaler build identities, channel
// mappings, pairing, presentation metadata and reviewed capabilities. Never
// import Node built-ins, file manifests, digests or download URLs here.
const DEFAULT_OPTI_BUILD_ID = '0.2.0-patch1';
const SHYVORTEX_REPO = 'ShyVortex/OptiScaler-NR-PreSR-MFG';
const RTXFG_REPO = 'pandaligx/RTX-FG-Manager';
const DAGHERBOU_REPO = 'Dagherbou/OptiScaler_DLSSNR';
const FEEDER_PRESR_REPO = 'jlrouzies-fr/OptiScaler-DLSSNR-PreSR-Multipass';

const build = ({
  id,
  upstreamVersion = id,
  provider,
  repo,
  upstreamRepo = null,
  channel,
  label = null,
  optionalUpdate = false,
  optionalModel = false,
  evidenceId = null,
  capabilities = {}
}) => Object.freeze({
  id,
  upstreamVersion,
  provider,
  repo,
  upstreamRepo,
  channel,
  label,
  optionalUpdate: !!optionalUpdate,
  optionalModel: !!optionalModel,
  evidenceId,
  capabilities: Object.freeze({
    controls: !!capabilities.controls,
    presets: !!capabilities.presets,
    passes: !!capabilities.passes,
    acceleration: !!capabilities.acceleration,
    dlss12VulkanBridge: !!capabilities.dlss12VulkanBridge,
    nativeVulkanNr: !!capabilities.nativeVulkanNr,
    xemfgGameMaxFrames: !!capabilities.xemfgGameMaxFrames
  })
});

const shyBuild = (upstreamVersion, { id = upstreamVersion, optionalUpdate = false, evidenceId = id, capabilities = {} } = {}) =>
  build({
    id,
    upstreamVersion,
    provider: 'shyvortex-presr',
    repo: SHYVORTEX_REPO,
    channel: 'original',
    label: upstreamVersion + ' · ShyVortex 原版 · Pre-SR / MFG',
    optionalUpdate,
    optionalModel: true,
    evidenceId,
    capabilities: { controls: true, nativeVulkanNr: true, ...capabilities }
  });

const rtxfgBuild = (upstreamVersion, { id = upstreamVersion + '+rtxfg', optionalUpdate = true, evidenceId = id, capabilities = {} } = {}) =>
  build({
    id,
    upstreamVersion,
    provider: 'optiscaler-presr',
    repo: RTXFG_REPO,
    upstreamRepo: SHYVORTEX_REPO,
    channel: 'localized',
    label: upstreamVersion + ' · RTXManager · 简体中文菜单',
    optionalUpdate,
    optionalModel: true,
    evidenceId,
    capabilities: { controls: true, ...capabilities }
  });

// Exact order mirrors src/core/optiscaler.js RELEASES; index 0 is the default.
const OPTI_BUILDS = Object.freeze([
  build({
    id: '0.2.0-patch1',
    provider: 'optiscaler',
    repo: DAGHERBOU_REPO,
    channel: 'forwarded',
    capabilities: { nativeVulkanNr: true }
  }),
  shyBuild('0.10.17', { capabilities: { presets: true, passes: true, acceleration: true, xemfgGameMaxFrames: true } }),
  shyBuild('0.10.16', { capabilities: { presets: true, passes: true, acceleration: true } }),
  shyBuild('0.10.11', { capabilities: { presets: true, acceleration: true } }),
  shyBuild('0.10.10'),
  shyBuild('0.10.0', { id: '0.10.0+shyvortex', optionalUpdate: true }),
  shyBuild('0.9.97', { id: '0.9.97+shyvortex', optionalUpdate: true }),
  build({
    id: '0.8.92-presr',
    upstreamVersion: '0.8.92',
    provider: 'feeder-presr',
    repo: FEEDER_PRESR_REPO,
    channel: 'feeder-presr',
    label: '0.8.92 - pre-SR multipass',
    capabilities: { dlss12VulkanBridge: true, nativeVulkanNr: true }
  }),
  rtxfgBuild('0.9.97', { id: '0.9.97', optionalUpdate: false, evidenceId: null }),
  rtxfgBuild('0.10.0', { id: '0.10.0' }),
  rtxfgBuild('0.10.16', { capabilities: { presets: true, passes: true } }),
  rtxfgBuild('0.10.11', { capabilities: { presets: true } }),
  rtxfgBuild('0.10.10'),
  build({
    id: '0.1.1.5-dlssnr',
    provider: 'optiscaler',
    repo: DAGHERBOU_REPO,
    channel: 'forwarded'
  })
]);

const byId = new Map();
const providerByRepo = new Map();
const providers = new Set();
const idBySourceVersion = new Map();
const pairByUpstream = new Map();

for (const entry of OPTI_BUILDS) {
  byId.set(entry.id, entry);
  providers.add(entry.provider);
  providerByRepo.set(entry.repo.toLowerCase(), entry.provider);
  idBySourceVersion.set(JSON.stringify([entry.provider, entry.upstreamVersion]), entry.id);
  if (entry.channel === 'original' || entry.channel === 'localized') {
    const pair = pairByUpstream.get(entry.upstreamVersion) || { original: null, localized: null };
    pair[entry.channel] = entry.id;
    pairByUpstream.set(entry.upstreamVersion, pair);
  }
}
for (const [version, pair] of pairByUpstream) {
  pairByUpstream.set(version, Object.freeze(pair));
}

function getOptiBuild(id) {
  return typeof id === 'string' ? byId.get(id) ?? null : null;
}

function optiBuildIdFor(source, upstreamVersion) {
  if (typeof source !== 'string' || typeof upstreamVersion !== 'string' || !source || !upstreamVersion) return null;
  const provider = providers.has(source) ? source : providerByRepo.get(source.toLowerCase());
  if (!provider) return null;
  return idBySourceVersion.get(JSON.stringify([provider, upstreamVersion])) ?? null;
}

function optiPairFor(upstreamVersion) {
  return typeof upstreamVersion === 'string' ? pairByUpstream.get(upstreamVersion) ?? null : null;
}

function isOptiChannelVersion(version) {
  return typeof version === 'string' && pairByUpstream.has(version);
}

module.exports = {
  DEFAULT_OPTI_BUILD_ID,
  OPTI_BUILDS,
  getOptiBuild,
  optiBuildIdFor,
  optiPairFor,
  isOptiChannelVersion
};
