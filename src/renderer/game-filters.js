'use strict';

// Pure predicates shared by the renderer and regression tests. Filtering never
// changes the library or scans; counts and options come from the full library.
(function (root) {
  const normalized = (value) => String(value || '').normalize('NFKC').trim().toLowerCase();
  // Search words use Unicode folding. Filesystem identities do not, and
  // case differences are significant for a Linux library.
  const normalizedDir = value => {
    const dir = String(value);
    return (dir.startsWith('/') && !dir.startsWith('//') ? dir : dir.replace(/\\/g, '/').toLowerCase()).replace(/\/+$/, '');
  };
  const exeBaseName = (value) => {
    if (typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (!trimmed) return '';
    const base = trimmed.split(/[\\/]/).pop() || '';
    return /\.exe$/i.test(base) ? base : '';
  };
  const exeNamesFor = (game) => {
    const scan = game && game.cached;
    if (!scan) return [];
    if (game.dir && scan.dir && normalizedDir(game.dir) !== normalizedDir(scan.dir)) return [];
    const out = [];
    const seen = new Set();
    const add = (raw) => {
      const base = exeBaseName(raw);
      if (!base) return;
      const key = normalized(base);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(base);
      }
    };
    add(scan.exe);
    if (Array.isArray(scan.exes)) {
      for (const item of scan.exes) add(item);
    }
    return out;
  };
  const hasDlss = (game) => Boolean(game.cached && (game.cached.hasDlss ?? game.cached.dlss));
  const canInstall = (game) => Boolean(game.cached && (game.cached.installable ?? game.cached.ok));
  const apiKey = (game) => {
    const scan = game.cached;
    if (!scan) return 'pending';
    return scan.dx12 ? 'DirectX 12' : (scan.api || scan.reason || 'unknown');
  };
  const isInstalled = (game, newDlss) => {
    const scan = game && game.cached;
    if (scan && scan.managed) return true;
    if (scan && scan.optiscaler) return true;
    return Boolean(scan && scan.addon && (
      scan.bitness === 32 || (scan.dlss && newDlss && scan.dlss === newDlss)
    ));
  };
  const parseVersionParts = (text) => {
    const m = String(text || '').match(/(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?/);
    return m ? m.slice(1).map((part) => Number(part || 0)) : null;
  };
  const isNewerVersion = (candidate, current) => {
    const a = parseVersionParts(candidate);
    const b = parseVersionParts(current);
    if (!a || !b) return false;
    for (let i = 0; i < 4; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return false;
  };
  const hasDlssUpdate = (game, newDlss) => {
    const scan = game && game.cached;
    if (!scan || !newDlss || !scan.dlss) return false;
    if (!isInstalled(game, newDlss)) return false;
    return isNewerVersion(newDlss, scan.dlss);
  };

  function matchedExecutable(game, query) {
    const needle = normalized(query);
    if (!needle) return;
    return exeNamesFor(game).find(name => normalized(name).includes(needle));
  }
  function matchesQuery(game, query, launcherLabel) {
    const needle = normalized(query);
    if (!needle) return true;
    const display = launcherLabel === undefined ? game.name : [game.name, game.launcher, launcherLabel].join(' ');
    const aliases = game.searchAliases?.length ? game.searchAliases : game.launcher !== 'Steam' && game.cached?.searchAliases;
    return normalized(display).includes(needle) ||
      (Array.isArray(aliases) && aliases.some(value => normalized(value).includes(needle))) ||
      !!matchedExecutable(game, needle);
  }
  function matches(game, filters = {}, newDlss = null) {
    const query = normalized(filters.query);
    if (query && !matchesQuery(game, query)) return false;
    if (filters.favorite === 'only' && !game.favorite) return false;
    const scan = game.cached;
    if (filters.api && filters.api !== 'all') {
      const api = apiKey(game);
      if (filters.api === 'dx11-dx12') {
        if (!['DirectX 11', 'DirectX 12'].includes(api)) return false;
      } else if (api !== filters.api) return false;
    }
    const dlss = filters.dlss || 'all';
    if (dlss === 'ready' && !canInstall(game)) return false;
    if (dlss === 'present' && !hasDlss(game)) return false;
    // Unscanned/failed folders are not evidence that a game lacks DLSS.
    if (dlss === 'absent' && (!canInstall(game) || hasDlss(game))) return false;
    if (dlss === 'installed' && !isInstalled(game, newDlss)) return false;
    if (dlss === 'upgradable' && !hasDlssUpdate(game, newDlss)) return false;
    if (dlss.startsWith('version:') && (!scan || scan.dlss !== dlss.slice(8))) return false;
    if (filters.addon === 'present' && !(scan && scan.addon)) return false;
    if (filters.addon === 'absent' && (!canInstall(game) || scan.addon)) return false;
    return true;
  }

  function versions(games) {
    return [...new Set(games.map((game) => game.cached && game.cached.dlss).filter(Boolean))]
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  }

  const api = { matches, matchesQuery, exeNamesFor, matchedExecutable, versions, hasDlss, canInstall, isInstalled, hasDlssUpdate, isNewerVersion, apiKey };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.gameFilters = api;
})(typeof window !== 'undefined' ? window : globalThis);
