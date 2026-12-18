'use strict';
const LOW_VRAM_THRESHOLD_MB = 8192;

function parseResolution(value) {
  if (!value) return null;
  const match = typeof value === 'string' && /^(\d{3,5})\s*[x×X]\s*(\d{3,5})$/.exec(value.trim());
  const width = match ? Number(match[1]) : value.width;
  const height = match ? Number(match[2]) : value.height;
  return [width,height].every(n => Number.isInteger(n) && n > 0 && n < 100000) ? {width,height} : null;
}

// One pixel budget also covers portrait displays and ultrawide monitors.
// A single long edge is insufficient (e.g. 1080 × 1920 or 2560 × 1080).
function isHighResolution(resolution) {
  const parsed = parseResolution(resolution);
  return !!parsed && parsed.width * parsed.height >= 2560 * 1440;
}
function isHighResLowVram(resolution, vramTotalMB) {
  return Number.isFinite(vramTotalMB) && vramTotalMB > 0 &&
    vramTotalMB <= LOW_VRAM_THRESHOLD_MB && isHighResolution(resolution);
}
module.exports = {parseResolution, isHighResolution, isHighResLowVram, LOW_VRAM_THRESHOLD_MB};
