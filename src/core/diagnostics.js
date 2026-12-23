'use strict';
// Every report worth answering has needed the same four things: the app's own
// install log, the game's ReShade.log, the game's dlss5-feed.log, and which
// driver the person is on. Asking for them one at a time costs a round trip per
// report, and half arrive incomplete. This gathers them into one file.
//
// Nothing is collected that the person cannot see first: report() returns the
// list of sources so the app can show them before anything is written.
const fs = require('fs');
const path = require('path');

// A ReShade log from a long session runs to megabytes and the useful part is
// the end. Keep the tail, and say so where it was cut.
const TAIL_BYTES = 256 * 1024;
const BACKUP_DIR = '_DLSS5_Backup';
const ENCORE_LOG_DIR = 'rtx-encore-logs';
const ENCORE_LOG_LIMIT = 3;
// Encore v2 session and exception text logs. Do not gather arbitrary .log
// files, frame CSV/JSONL data or potentially huge memory dumps from the folder.
const encoreLogName = name => /^rtx-encore(?:-[0-9]{1,10}-[0-9]{1,20})?(?:\.crash)?\.log$/i.test(name) ||
  /^rtx-encore\.log\.previous-(?:legacy|[0-9]{8}-[0-9]{6}-[0-9]{3}-[0-9]{1,10})\.log$/i.test(name) ||
  /^rtx-encore\.gpu-bootstrap\.log$/i.test(name);

// The logs a game writes beside its executable, in the order they matter.
const GAME_LOGS = [
  'RTXMFG-Universal.log',
  'RTXMFG-Universal.status.json',
  path.join('MFG-Unlocker', 'RTXMFG-Universal.status.json'),
  'OptiScaler.log',
  'rtx-encore.jsonc',
  path.join('rtx-encore-logs', 'rtx-encore-status.json'),
  'dlss5-feed.log',
  'ReShade.log',
  path.join('host64', 'dlss5-feed-host.log'),
  path.join('host64', 'ReShade.log'),
  'dlss5-feed-crash.dmp.txt'
];

function readTail(file) {
  const handle = fs.openSync(file, 'r');
  try {
    // Logs may grow or rotate during export. Size and read the same handle,
    // cap even a small log, and omit unread bytes after a concurrent truncate.
    const stat = fs.fstatSync(handle);
    if (!stat.isFile()) throw new Error('The log is no longer a regular file');
    const size = stat.size, length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length), start = size - length;
    let read = 0;
    while (read < length) {
      const count = fs.readSync(handle, buffer, read, length - read, start + read);
      if (!count) break;
      read += count;
    }
    return { text: buffer.subarray(0, read).toString('utf8'), size, truncated: size > TAIL_BYTES };
  } finally {
    fs.closeSync(handle);
  }
}

// What would go in, without reading any of it. The app shows this and waits.
function sources({ gameDir, exeDir, userData }) {
  const found = [];
  const added = new Set();
  const add = (label, file, base = path.dirname(file)) => {
    let stat;
    try {
      // The chosen game root can itself be a library junction. Within it,
      // exported sources must be ordinary files, not links to unrelated data.
      const rel = path.relative(base, file);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
      let current = base;
      for (const segment of rel.split(path.sep)) {
        current = path.join(current, segment);
        if (fs.lstatSync(current).isSymbolicLink()) return;
      }
      stat = fs.lstatSync(file);
    } catch { return; }
    const key = path.resolve(file).toLowerCase();
    if (stat.isFile() && !added.has(key)) {
      found.push({ label, file, bytes: stat.size });
      added.add(key);
    }
  };
  const addEncoreLogs = base => {
    const folder = path.join(base, ENCORE_LOG_DIR), candidates = [];
    let handle;
    try {
      const stat = fs.lstatSync(folder);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return;
      handle = fs.opendirSync(folder);
      // The upstream preference retains at most 100 sessions; cap enumeration
      // too, so a foreign log folder cannot stall a diagnostics export.
      for (let budget = 512; budget > 0; budget--) {
        const entry = handle.readSync();
        if (!entry) break;
        if (!entry.isFile() || !encoreLogName(entry.name)) continue;
        const file = path.join(folder, entry.name), info = fs.lstatSync(file);
        if (info.isFile() && !info.isSymbolicLink()) candidates.push({file,name:entry.name,at:info.mtimeMs,crash:/\.crash\.log$/i.test(entry.name)});
      }
    } catch { /* A running game may rotate or remove a log during enumeration. */ }
    finally { handle?.closeSync(); }
    candidates.sort((a,b) => b.at-a.at || a.name.localeCompare(b.name));
    const counts = [0,0];
    for (const item of candidates) {
      const category = item.crash ? 1 : 0;
      if (counts[category]++ >= ENCORE_LOG_LIMIT) continue;
      add(`game: ${path.join(ENCORE_LOG_DIR,item.name)}`,item.file,base);
    }
  };
  const addMfgModLogs = base => {
    for (const entry of require('./mfg-config-paths').discoverModLogs(base, 3)) {
      add(`game: ${entry.rel}`, entry.file, base);
    }
  };
  if (exeDir) {
    for (const name of GAME_LOGS) add(`game: ${name}`, path.join(exeDir, name), exeDir);
    addMfgModLogs(exeDir);
    addEncoreLogs(exeDir);
  }
  if (gameDir) {
    add('install manifest', path.join(gameDir, BACKUP_DIR, 'manifest.json'), gameDir);
    // The executable's own folder is usually not the game folder.
    if (!exeDir || path.resolve(exeDir) !== path.resolve(gameDir)) {
      for (const name of GAME_LOGS) add(`game: ${name}`, path.join(gameDir, name), gameDir);
      addMfgModLogs(gameDir);
      addEncoreLogs(gameDir);
    }
  }
  if (userData) add('app crash log', path.join(userData, 'crash.log'));
  return found;
}

function section(title, body) {
  const rule = '='.repeat(72);
  return `${rule}\n${title}\n${rule}\n${body}\n`;
}

const ENV_STATES = new Set(['enabled', 'disabled', 'unknown']);
const ADAPTER_KINDS = new Set(['integrated', 'discrete', 'virtual', 'basic', 'unknown']);
const VC_STATES = new Set(['available', 'missing', 'unknown']);
const ISSUE_KINDS = new Set(['missing', 'changed', 'unreadable', 'notWritable']);
const ISSUE_PHASES = new Set(['preflight', 'beforeCommit', 'afterCommit']);
const OUTCOMES = new Set(['notStarted', 'rolledBack', 'recoveryPending', 'changedAfterCommit']);

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeLineText(value, maxLen = 120) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function safeBasename(rel) {
  if (typeof rel !== 'string') return '(unknown file)';
  const cleaned = rel.replace(/[\r\n\t\x00-\x1f\x7f]+/g, '').trim();
  if (!cleaned) return '(unknown file)';
  const base = path.win32.basename(path.posix.basename(cleaned));
  if (!base || base === '.' || base === '..' || /[\\/:]/.test(base)) return '(unknown file)';
  return base.slice(0, 120);
}

function formatFactValue(key, value) {
  if (value === undefined || value === null || value === '') return null;
  if (Array.isArray(value)) {
    const items = [];
    for (const item of value) {
      if (item === undefined || item === null || item === '') continue;
      if (typeof item === 'object' || typeof item === 'function' || typeof item === 'symbol') {
        throw new TypeError(`Diagnostic fact "${key}" contains a nested or unsupported value`);
      }
      items.push(sanitizeLineText(String(item), 240));
    }
    return items.length ? items.join(', ') : null;
  }
  if (typeof value === 'object' || typeof value === 'function' || typeof value === 'symbol') {
    throw new TypeError(`Diagnostic fact "${key}" cannot be a nested or unsupported value`);
  }
  return sanitizeLineText(String(value), 400);
}

// Convert an EnvironmentSnapshot and optional deployment issues/outcome into a
// flat whitelist of string / string[] facts safe to spread into report({ facts }).
// Never includes device IDs, command lines, third-party process names, or paths.
function formatEnvironmentFacts(snapshot, options = {}) {
  if (snapshot !== null && snapshot !== undefined && !isPlainObject(snapshot)) {
    throw new TypeError('Invalid environment snapshot');
  }
  if (options !== null && options !== undefined && !isPlainObject(options)) {
    throw new TypeError('Invalid environment fact options');
  }
  const opts = options || {};
  const issues = opts.issues === undefined ? [] : opts.issues;
  if (!Array.isArray(issues)) {
    throw new TypeError('Invalid deployment issues list');
  }

  const env = snapshot || null;
  if (env) {
    if (env.hags !== undefined && env.hags !== null && !isPlainObject(env.hags)) {
      throw new TypeError('Invalid HAGS field in environment snapshot');
    }
    if (env.vcRuntime !== undefined && env.vcRuntime !== null && !isPlainObject(env.vcRuntime)) {
      throw new TypeError('Invalid vcRuntime field in environment snapshot');
    }
    if (env.adapters !== undefined && env.adapters !== null && !Array.isArray(env.adapters)) {
      throw new TypeError('Invalid adapters field in environment snapshot');
    }
  }

  let windowsBuild = 'unknown';
  if (Number.isSafeInteger(env?.build) && env.build > 0) {
    windowsBuild = Number.isSafeInteger(env.ubr) && env.ubr >= 0
      ? `${env.build}.${env.ubr}`
      : String(env.build);
  }

  const rawWddm = typeof env?.wddm === 'string' ? env.wddm.trim() : '';
  const wddm = /^\d+(?:\.\d+)+$/.test(rawWddm) ? rawWddm : 'unknown';

  const hagsPreference = ENV_STATES.has(env?.hags?.preference) ? env.hags.preference : 'unknown';
  const hagsEffective = ENV_STATES.has(env?.hags?.effective) ? env.hags.effective : 'unknown';
  const rawSource = typeof env?.hags?.source === 'string' ? sanitizeLineText(env.hags.source, 48) : '';
  const hagsSource = /^(?:registry(?::HwSchMode)?|dxgi|unavailable)$/i.test(rawSource) ? rawSource : 'unknown';

  let displayAdapters = 'unknown';
  if (Array.isArray(env?.adapters)) {
    if (env.adapters.length === 0) {
      displayAdapters = env.adapterStatus === 'unknown' ? 'unknown' : 'none detected';
    } else {
      const formatted = [];
      for (const adapter of env.adapters.slice(0, 16)) {
        if (!isPlainObject(adapter)) {
          throw new TypeError('Invalid adapter entry in environment snapshot');
        }
        if (adapter.name !== undefined && adapter.name !== null && typeof adapter.name !== 'string') {
          throw new TypeError('Invalid adapter name in environment snapshot');
        }
        const name = sanitizeLineText(adapter.name || '', 100);
        if (!name || /[\\/]|:\s*\\|\b(?:VEN|DEV|SUBSYS)_[a-f0-9]{4}|\.(?:exe|dll)\b/i.test(name)) continue;
        const kind = ADAPTER_KINDS.has(adapter.kind) ? adapter.kind : 'unknown';
        const rawDriver = typeof adapter.driver === 'string' ? adapter.driver.trim() : '';
        const driver = /^\d+(?:\.\d+){1,3}$/.test(rawDriver) ? rawDriver : '';
        formatted.push(driver ? `${name} (${kind}, driver ${driver})` : `${name} (${kind})`);
      }
      displayAdapters = formatted.length ? formatted : 'unknown';
    }
  }

  const hybridGraphics = env?.hybridGraphics === true
    ? 'yes'
    : env?.hybridGraphics === false
      ? 'no'
      : 'unknown';

  const vcRuntimeX64 = VC_STATES.has(env?.vcRuntime?.x64) ? env.vcRuntime.x64 : 'unknown';
  const vcRuntimeX86 = VC_STATES.has(env?.vcRuntime?.x86) ? env.vcRuntime.x86 : 'unknown';

  const facts = {
    windowsBuild,
    wddm,
    hagsPreference,
    hagsEffective,
    hagsSource,
    displayAdapters,
    hybridGraphics,
    vcRuntimeX64,
    vcRuntimeX86,
  };

  if (opts.outcome !== undefined && opts.outcome !== null && opts.outcome !== '') {
    if (typeof opts.outcome !== 'string') {
      throw new TypeError('Invalid deployment outcome');
    }
    facts.deploymentOutcome = OUTCOMES.has(opts.outcome) ? opts.outcome : 'unknown';
  }

  if (issues.length > 0) {
    facts.deploymentIssues = issues.slice(0, 32).map(issue => {
      if (!isPlainObject(issue)) {
        throw new TypeError('Invalid deployment issue entry');
      }
      if (issue.rel !== undefined && issue.rel !== null && typeof issue.rel !== 'string') {
        throw new TypeError('Invalid deployment issue path');
      }
      const name = issue.rel === '.' && issue.kind === 'notWritable' ? '(game folder)' : safeBasename(issue.rel);
      const kind = ISSUE_KINDS.has(issue.kind) ? issue.kind : 'unknown';
      const phase = ISSUE_PHASES.has(issue.phase) ? issue.phase : 'unknown';
      return `${name} (${kind}, ${phase})`;
    });
  }

  return facts;
}

// `facts` is whatever the caller already knows - version, platform, GPU rows,
// the activity log. This module never goes looking for machine details of its
// own, so what ends up in the file stays predictable.
function report({ gameDir, exeDir, userData, facts = {}, now = new Date(), approvedSources }) {
  if (facts !== null && facts !== undefined && !isPlainObject(facts)) {
    throw new TypeError('Diagnostic facts must be a plain object');
  }
  if (approvedSources !== undefined && !Array.isArray(approvedSources)) throw Error('Invalid approved diagnostic sources');
  const approved = approvedSources === undefined ? null : new Set(approvedSources
    .filter(item => typeof item?.file === 'string')
    .map(item => path.resolve(item.file).toLowerCase()));
  // A game can rotate logs while its source list is being confirmed. Recheck
  // the ordinary-file allowlist, then only read paths from that exact list.
  const found = sources({ gameDir, exeDir, userData })
    .filter(item => !approved || approved.has(path.resolve(item.file).toLowerCase()));
  const factLines = [];
  for (const [key, value] of Object.entries(facts || {})) {
    if (key === 'activity' && typeof value === 'string') continue;
    const cleanKey = sanitizeLineText(key, 64);
    if (!cleanKey) continue;
    const formatted = formatFactValue(cleanKey, value);
    if (formatted !== null) factLines.push(`${cleanKey}: ${formatted}`);
  }
  const head = [
    'NeuralFrame diagnostics',
    `generated: ${now.toISOString()}`,
    ...factLines
  ].join('\n');

  let text = section('Environment', head);
  // The approved activity log is a multi-line source, not a single-line
  // hardware fact. Preserve the same size limit used at the IPC boundary.
  if (typeof facts?.activity === 'string' && facts.activity.trim() && facts.activity.length <= 512 * 1024)
    text += section('Activity', facts.activity.trim());
  if (!found.length) {
    text += section('Logs', 'No log files were found for this game.\n' +
      'Run the install once, launch the game, then save this again.');
    return { text, sources: found };
  }
  for (const item of found) {
    let body;
    try {
      const read = readTail(item.file);
      body = read.truncated
        ? `[the first ${read.size - TAIL_BYTES} bytes are omitted; this is the end of the file]\n\n${read.text}`
        : read.text;
    } catch (error) {
      body = `Could not be read: ${error.message}`;
    }
    text += section(`${item.label}  (${item.file}, ${item.bytes} bytes)`, body);
  }
  return { text, sources: found };
}

// Shareable reports are built from a small vocabulary, never by attempting to
// redact a full report. Even adapter names and file basenames can contain
// arbitrary user text. Only extract a known product family and model number.
function adapterModel(value) {
  if (typeof value !== 'string') return 'unknown';
  const model = /\b(?:(?:RTX|GTX)\s*(?:PRO\s*)?[A]?\d{3,4}(?:\s*Ti)?(?:\s*SUPER)?|RX\s*\d{3,4}(?:\s*(?:XTX|XT|GRE|M))?|ARC(?:\(TM\))?\s*[AB]\d{3}|(?:UHD|Iris Xe)\s*(?:Graphics)?\s*\d{0,4})\b/i.exec(value);
  if (model) return model[0].trim().replace(/\s+/g, ' ');
  return /\b(?:NVIDIA|AMD|Intel|Radeon)\b/i.exec(value)?.[0] || 'unknown';
}

const routes = new Set(['native', 'feeder', 'optiscaler', 'renodx', 'encore', 'wuwa-proxy', 'hud',
  ...require('../shared/install-routes').componentRoutes]);
const apis = new Set(require('../shared/rendering-api').choices.flatMap(row => [row.label, row.api, row.value]));
const failureCodes = new Set(['errDeploymentVerification', 'errNoWriteAccess', 'errPrerequisite',
  'errPreviewChanged', 'errBackendRecovery', 'errBackupInvalid', 'errRecoveryProcess',
  'errExternalOwnership', 'errVersionLocked', 'EACCES', 'EPERM', 'EROFS', 'EBUSY', 'ETXTBSY']);

function shareReport({version, electron, platform, snapshot, manifest, failure, recoveryPending, now = new Date()}) {
  const safeVersion = value => typeof value === 'string' && /^\d+\.\d+\.\d+(?:-(?:alpha|beta|preview|rc)(?:\.\d+)?)?$/.test(value)
    ? value : 'unknown';
  // Never include activity, log contents, game names, paths, raw error text,
  // identifiers or user-provided COM/display names in this format.
  const env = formatEnvironmentFacts(snapshot);
  const route = [failure?.route, manifest?.route].find(value => routes.has(value));
  const api = [failure?.api, manifest?.game?.apiLabel, manifest?.game?.api].find(value => apis.has(value));
  const adapters = snapshot?.adapters?.slice(0, 8).map(adapter => {
    const driver = typeof adapter.driver === 'string' && /^\d{1,6}(?:\.\d{1,6}){1,3}$/.test(adapter.driver)
      ? ', driver ' + adapter.driver : '';
    return adapterModel(adapter.name) + ' (' + (ADAPTER_KINDS.has(adapter.kind) ? adapter.kind : 'unknown') + driver + ')';
  });
  const lines = ['NeuralFrame diagnostics (summary)', 'generated: ' + now.toISOString(),
    'app: ' + safeVersion(version), 'electron: ' + safeVersion(electron),
    'platform: ' + (['win32', 'linux', 'darwin'].includes(platform) ? platform : 'unknown'),
    'route: ' + (route || 'unknown'), 'api: ' + (api || 'unknown'),
    'displayAdapters: ' + (adapters?.join(', ') || 'unknown')];
  for (const key of ['windowsBuild','wddm','hagsPreference','hagsEffective','hybridGraphics','vcRuntimeX64','vcRuntimeX86']) {
    lines.push(key + ': ' + env[key]);
  }
  lines.push('recoveryPending: ' + (typeof recoveryPending === 'boolean' ? recoveryPending : 'unknown'));
  if (failure) {
    lines.push('error: ' + (failureCodes.has(failure.code) ? failure.code : 'unknown'));
    if (ISSUE_PHASES.has(failure.phase)) lines.push('phase: ' + failure.phase);
    lines.push('deploymentOutcome: ' + (OUTCOMES.has(failure.outcome) ? failure.outcome : 'unknown'));
    const counts = new Map();
    for (const issue of failure.issues || []) {
      if (!ISSUE_KINDS.has(issue?.kind) || !ISSUE_PHASES.has(issue.phase)) continue;
      const name = issue.phase + ' / ' + issue.kind;
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    for (const [name, count] of counts) lines.push(name + ': ' + count);
  }
  return lines.join('\n') + '\n';
}

module.exports = { report, sources, formatEnvironmentFacts, shareReport, GAME_LOGS, TAIL_BYTES };
