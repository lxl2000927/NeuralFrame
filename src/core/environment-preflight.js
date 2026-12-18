'use strict';

// Read-only Windows environment snapshot for preflight checks and hardware view.
// Never mutates system settings, never treats registry preference as effective HAGS.
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { classifyDisplayAdapter, queryNvidiaSmi } = require('./install-guards');
const { inspectSystemVCRuntime } = require('./runtime-components');

const CACHE_TTL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;

function defaultRun(file, args, timeout = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      windowsHide: true,
      timeout,
      maxBuffer: MAX_OUTPUT_BYTES,
      encoding: 'utf8',
    }, (error, stdout) => {
      if (error) reject(error);
      else resolve(String(stdout || ''));
    });
  });
}

function parseBuildFromRelease(release) {
  const match = /^\d+\.\d+\.(\d+)/.exec(String(release || '').trim());
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function parseOptionalInt(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isSafeInteger(num) && num >= 0 ? num : null;
}

function normalizeState(value) {
  if (value === 'enabled' || value === 'disabled' || value === 'unknown') return value;
  return 'unknown';
}

function parseHwSchMode(value) {
  if (value === 2 || value === '2') return 'enabled';
  if (value === 1 || value === '1') return 'disabled';
  return 'unknown';
}

// QAI_DRIVERVERSION values returned by the desktop adapter, not the
// display driver's four-part file version (especially on hybrid systems).
function deriveWddmVersion(model) {
  if (model === 1102 || model === 1105) return '1.1';
  if (model !== 1000 && model !== 1200 && model !== 1300 &&
      !(Number.isInteger(model) && model >= 2000 && model <= 3200 && model % 100 === 0)) return null;
  return (model / 1000).toFixed(1);
}

function normalizeAdapters(rawRows, nvidiaRows) {
  const result = [];
  const byDevice = new Map();

  const add = (entry) => {
    const name = String(entry?.name || '').trim();
    if (!name) return;
    // Two physical cards can share a model and driver. Use the device ID
    // only for deduplication, never as a renderer or report field.
    const key = entry.pnpDeviceId?.toLowerCase();
    const kind = entry.kind || classifyDisplayAdapter(entry);
    const driver = typeof entry.driver === 'string' && entry.driver.trim() ? entry.driver.trim() : undefined;
    const existing = key && byDevice.get(key);
    if (existing) {
      if (!existing.driver && driver) existing.driver = driver;
      if (existing.kind === 'unknown' && kind !== 'unknown') existing.kind = kind;
      return;
    }
    const normalized = driver ? { name, kind, driver } : { name, kind };
    if (key) byDevice.set(key, normalized);
    result.push(normalized);
  };

  for (const row of Array.isArray(rawRows) ? rawRows : []) {
    if (!row || typeof row !== 'object') continue;
    const name = String(row.Name ?? row.name ?? '').trim();
    if (!name) continue;
    const pnpDeviceId = String(row.PNPDeviceID ?? row.pnpDeviceId ?? '').trim();
    const adapterCompatibility = String(row.AdapterCompatibility ?? row.adapterCompatibility ?? '').trim();
    const driver = String(row.DriverVersion ?? row.driver ?? '').trim();
    const kind = row.kind && ['integrated', 'discrete', 'virtual', 'basic', 'unknown'].includes(row.kind)
      ? row.kind
      : classifyDisplayAdapter({ name, pnpDeviceId, adapterCompatibility });
    add({ name, kind, driver: driver || undefined, pnpDeviceId });
  }

  const namesFromInventory = new Set(result.map(row => row.name.toLowerCase()));
  for (const row of Array.isArray(nvidiaRows) ? nvidiaRows : []) {
    if (!row?.name || namesFromInventory.has(String(row.name).trim().toLowerCase())) continue;
    add({ name: row.name, kind: 'discrete', driver: row.driver || undefined });
  }

  return result;
}

function computeHybridGraphics(adapters) {
  if (!Array.isArray(adapters) || !adapters.length) return null;
  let hasDiscrete = false;
  let hasIntegrated = false;
  for (const adapter of adapters) {
    if (adapter.kind === 'discrete') hasDiscrete = true;
    else if (adapter.kind === 'integrated') hasIntegrated = true;
  }
  if (hasDiscrete && hasIntegrated) return true;
  if (adapters.some(row => row.kind === 'unknown' || row.kind === 'basic')) return null;
  if (hasDiscrete || hasIntegrated) return false;
  return null;
}

function buildEnvironmentSnapshot(raw = {}, options = {}) {
  const now = typeof options.now === 'function' ? options.now() : Date.now();
  const platform = options.platform || process.platform;
  const osRelease = options.osRelease ?? os.release();
  const buildFromProbe = parseOptionalInt(raw.build);
  const build = buildFromProbe && buildFromProbe > 0
    ? buildFromProbe
    : (platform === 'win32' ? parseBuildFromRelease(osRelease) : null);
  const ubr = parseOptionalInt(raw.ubr);

  const preference = raw.hagsPreference !== undefined
    ? normalizeState(raw.hagsPreference)
    : parseHwSchMode(raw.hwSchMode);
  // Registry preference alone never proves active HAGS.
  const effective = raw.hagsEffective !== undefined ? normalizeState(raw.hagsEffective) : 'unknown';
  const source = typeof raw.hagsSource === 'string' && raw.hagsSource.trim()
    ? raw.hagsSource.trim()
    : (preference !== 'unknown' ? 'registry:HwSchMode' : 'unavailable');

  const adapters = normalizeAdapters(raw.adapters, raw.nvidiaAdapters);
  const wddm = typeof raw.wddm === 'string' && /^\d+\.\d+$/.test(raw.wddm.trim())
    ? raw.wddm.trim()
    : deriveWddmVersion(raw.desktopWddm);
  // A failed enumeration followed by a vendor-only fallback cannot rule
  // out an integrated GPU. An empty successful enumeration is distinct.
  const adapterStatus = Array.isArray(raw.adapters) ? 'ok' : 'unknown';
  const hybridGraphics = adapterStatus === 'ok' ? computeHybridGraphics(adapters) : null;

  const vcRuntime = raw.vcRuntime && typeof raw.vcRuntime === 'object'
    ? {
        x86: ['available', 'missing', 'unknown'].includes(raw.vcRuntime.x86) ? raw.vcRuntime.x86 : 'unknown',
        x64: ['available', 'missing', 'unknown'].includes(raw.vcRuntime.x64) ? raw.vcRuntime.x64 : 'unknown',
      }
    : (options.vcInspector || inspectSystemVCRuntime)(options.systemRoot, { platform });

  return {
    checkedAt: now,
    build,
    ubr,
    wddm,
    hags: { preference, effective, source },
    adapters,
    adapterStatus,
    hybridGraphics,
    vcRuntime,
  };
}

let win32ProbeScript;

async function executeProbe(options = {}) {
  const platform = options.platform || process.platform;
  const runner = options.runner || defaultRun;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const raw = {};

  if (platform === 'win32') {
    const powershell = path.join(options.systemRoot || process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    try {
      win32ProbeScript ??= require('node:fs').readFileSync(path.join(__dirname,'environment-preflight.ps1'),'utf8');
      const stdout = await runner(powershell, ['-NoProfile', '-NonInteractive', '-Command', win32ProbeScript], timeoutMs);
      const parsed = JSON.parse(String(stdout || '').replace(/^\uFEFF/, '') || '{}');
      if (parsed && typeof parsed === 'object') {
        raw.build = parsed.build;
        raw.ubr = parsed.ubr;
        raw.hwSchMode = parsed.hwSchMode;
        raw.desktopWddm = parsed.desktopWddm;
        if (Array.isArray(parsed.adapters)) raw.adapters = parsed.adapters;
        else if (parsed.adapters && typeof parsed.adapters === 'object') raw.adapters = [parsed.adapters];
      }
    } catch {
      // Partial or total PowerShell/CIM failure must never discard fallback fields.
    }

    // Only consult nvidia-smi as a lightweight fallback if CIM returned no NVIDIA adapter.
    const hasNvidiaFromCim = (raw.adapters || []).some(row =>
      /^PCI\\VEN_10DE/i.test(String(row?.PNPDeviceID || '')) || /\bnvidia\b/i.test(String(row?.Name || ''))
    );
    if (!hasNvidiaFromCim) {
      try {
        const nvidiaQuery = options.nvidiaQuery || ((runFn) => queryNvidiaSmi(['--query-gpu=name,driver_version', '--format=csv,noheader'], runFn));
        const smiOut = await nvidiaQuery((file, args) => runner(file, args, Math.min(timeoutMs, 3000)));
        if (typeof smiOut === 'string' && smiOut.trim()) {
          raw.nvidiaAdapters = smiOut.trim().split(/\r?\n/).filter(Boolean).map(line => {
            const [name, driver] = line.split(',').map(part => part.trim());
            return { name, driver };
          }).filter(row => row.name && row.driver && !/^(?:N\/A|unknown)$/i.test(row.name));
        }
      } catch { /* Non-NVIDIA machines or unavailable nvidia-smi is normal. */ }
    }
  } else if (platform === 'linux') {
    try {
      const pci = await runner('lspci', ['-Dnn'], timeoutMs);
      raw.adapters = String(pci || '').split(/\r?\n/)
        .filter(line => /\[03[0-9a-f]{2}\]:/i.test(line))
        .map(line => {
          const card = /\[03[0-9a-f]{2}\]:\s*(.*?)\s+\[([0-9a-f]{4}):[0-9a-f]{4}\]/i.exec(line);
          return card ? { name: card[1], pnpDeviceId: `PCI\\VEN_${card[2]}` } : null;
        })
        .filter(Boolean);
    } catch { /* lspci unavailable */ }
  }

  return buildEnvironmentSnapshot(raw, options);
}

function createEnvironmentProber(baseOptions = {}) {
  let cachedSnapshot = null;
  let inFlight = null;

  function probe(options = {}) {
    const merged = { ...baseOptions, ...options };
    const forceRefresh = Boolean(merged.forceRefresh);
    const nowFn = typeof merged.now === 'function' ? merged.now : Date.now;
    const ttl = Number.isFinite(merged.cacheTtlMs) && merged.cacheTtlMs >= 0 ? merged.cacheTtlMs : CACHE_TTL_MS;
    if (inFlight) return inFlight;
    const age = cachedSnapshot && nowFn() - cachedSnapshot.checkedAt;
    if (!forceRefresh && cachedSnapshot && age >= 0 && age < ttl) {
      return Promise.resolve(cachedSnapshot);
    }
    const request = executeProbe(merged)
      .then((snapshot) => {
        if (inFlight === request) cachedSnapshot = snapshot;
        return snapshot;
      })
      .finally(() => {
        if (inFlight === request) inFlight = null;
      });
    inFlight = request;
    return request;
  }

  probe.cached = () => {
    if (!cachedSnapshot) return null;
    const age = (baseOptions.now || Date.now)() - cachedSnapshot.checkedAt;
    return age >= 0 && age < (baseOptions.cacheTtlMs ?? CACHE_TTL_MS) ? cachedSnapshot : null;
  };
  probe.reset = () => {
    cachedSnapshot = null;
    inFlight = null;
  };
  return probe;
}

const defaultProber = createEnvironmentProber();

function probeEnvironment(options = {}) {
  const hasCustomDeps = Boolean(options && (options.runner || options.now || options.platform || options.osRelease !== undefined || options.systemRoot !== undefined || options.vcInspector || options.nvidiaQuery));
  if (hasCustomDeps) return executeProbe(options);
  return defaultProber(options);
}

function resetEnvironmentCache() {
  defaultProber.reset();
}

module.exports = {
  probeEnvironment,
  cachedEnvironment:defaultProber.cached,
  createEnvironmentProber,
  buildEnvironmentSnapshot,
  deriveWddmVersion,
  resetEnvironmentCache,
  CACHE_TTL_MS,
};
