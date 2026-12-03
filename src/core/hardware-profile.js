'use strict';

const { HARDWARE_PROFILES, detectGpuArchitecture } = require('./neural-models');

const RESOURCE_PRESETS = Object.freeze(['auto', 'saving', 'full']);

function isValidResourcePreset(value) {
  return typeof value === 'string' && RESOURCE_PRESETS.includes(value);
}

function legacyProfileToTier(profileId) {
  if (profileId === 'rtx40_desktop' || profileId === 'rtx50_desktop') return 'full';
  if (profileId === 'rtx40_laptop') return 'saving';
  return null;
}

// Compare against the NR selection that last wrote the budget. A separate
// frame-generation apply may already have changed the top-level preset.
function resourceBudgetChanged(previous, preset, tier, autoTier) {
  const oldTier = previous?.resourceTier || legacyProfileToTier(previous?.hardwareProfile);
  const oldPreset = previous?.resourcePreset ||
    (oldTier && autoTier && oldTier !== autoTier ? oldTier : 'auto');
  return Boolean((oldTier && oldTier !== tier) || (preset && preset !== oldPreset));
}

function autoResourceTier(gpu = {}) {
  const detected = gpu?.detected !== false;
  const vram = detected ? gpu?.vramTotalMB : null;
  if (Number.isFinite(vram) && vram > 0) {
    return { tier: vram > 10 * 1024 ? 'full' : 'saving', source: 'vram' };
  }
  const name = detected ? String(gpu?.name || '') : '';
  const arch = detectGpuArchitecture(name);
  if (!arch.isLaptop && (
    arch.code === 'blackwell' ||
    (arch.code === 'ada' && !/\b40(?:50|60)(?!\s*Ti)/i.test(name)) ||
    /\b(?:3080\s*Ti|3090|2080\s*Ti|TITAN)\b/i.test(name)
  )) {
    return { tier: 'full', source: 'gpu-fallback' };
  }
  return { tier: 'saving', source: 'fallback' };
}

function defaultRuntimeStackForGpu(gpu = {}, fallbackProfile = null) {
  const name = gpu?.detected === false ? '' : gpu?.name;
  const arch = detectGpuArchitecture(name);
  return arch.code === 'blackwell' || fallbackProfile === 'rtx50_desktop'
    ? 'oct2026-310.9.16'
    : 'baseline-310.9.1';
}

function resolveResourcePreset({ requestedPreset, manifestPreset, manifestProfile, gpu = {} } = {}) {
  const auto = autoResourceTier(gpu);
  let preset = 'auto';
  let source = auto.source;
  if (isValidResourcePreset(requestedPreset)) {
    preset = requestedPreset;
    source = 'selected';
  } else if (isValidResourcePreset(manifestPreset)) {
    preset = manifestPreset;
    source = 'manifest';
  } else {
    const legacyTier = legacyProfileToTier(manifestProfile);
    if (legacyTier && legacyTier !== auto.tier) {
      preset = legacyTier;
      source = 'manifest';
    }
  }
  const tier = preset === 'auto' ? auto.tier : preset;
  const name = gpu?.detected === false ? '' : gpu?.name;
  const arch = detectGpuArchitecture(name);
  const profileId = tier === 'saving'
    ? 'rtx40_laptop'
    : arch.code === 'blackwell' ? 'rtx50_desktop' : 'rtx40_desktop';
  return {
    preset,
    tier,
    autoTier: auto.tier,
    source,
    scale: tier === 'full' ? 1 : 0.75,
    maxWorksets: tier === 'full' ? 8 : 4,
    profileId,
  };
}

// Keep the deployed preset ID separate from why it was selected. A borrowed
// preset describes the settings to use, not the physical model of the GPU.
function selectHardwareProfile({ requestedProfile, manifestProfile, defaultProfile, gpu = {} } = {}) {
  for (const [id, source] of [[requestedProfile, 'selected'], [manifestProfile, 'manifest'], [defaultProfile, 'default']]) {
    if (typeof id === 'string' && Object.hasOwn(HARDWARE_PROFILES, id)) return { id, source };
  }

  const name = gpu?.detected === false ? '' : gpu?.name;
  const arch = detectGpuArchitecture(name);
  if (arch.code === 'blackwell') {
    return { id: 'rtx50_desktop', source: arch.isLaptop ? 'blackwell-mobile' : 'detected' };
  }
  if (/\bRTX\s*40\d{2}/i.test(name || '')) {
    if (arch.isLaptop) return { id: 'rtx40_laptop', source: 'detected' };
    if (Number.isFinite(gpu.vramTotalMB) && gpu.vramTotalMB > 0 && gpu.vramTotalMB < 10 * 1024) {
      return { id: 'rtx40_laptop', source: 'low-vram' };
    }
    return { id: 'rtx40_desktop', source: 'detected' };
  }
  return { id: 'rtx40_laptop', source: 'fallback' };
}

module.exports = {
  RESOURCE_PRESETS,
  isValidResourcePreset,
  legacyProfileToTier,
  resourceBudgetChanged,
  autoResourceTier,
  defaultRuntimeStackForGpu,
  resolveResourcePreset,
  selectHardwareProfile,
};
