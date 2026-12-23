'use strict';

// Keep the catalog and the game's latest-compatible policy on the same grammar.
// Only the upstream channel can tell us whether a shared release page flags
// the page or an individual package as a preview.
const numbers = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const previewStages = Object.freeze({
  rc: -1, beta: -2, b: -2, preview: -2, pre: -2, alpha: -3, a: -3,
  dev: -4, nightly: -4, snapshot: -4, canary: -4, experimental: -4,
});

function componentVersionParts(raw, prerelease = false) {
  const label = typeof raw === 'string' ? raw.trim() : '';
  // Prefer a dotted version over product digits in names such as "DLSS 5 v8.5.0".
  // ANR also uses build numbers such as B20 and FG-V.B20.
  const dotted = /\d+(?:\.\d+)+/.exec(label);
  const build = !dotted && /^(?:(?:FG-V\.)?B|v)?(\d+)(?=$|[-_. ]|rc|beta|alpha|preview|pre)/i.exec(label);
  const version = dotted?.[0] || build?.[1] || '';
  const suffix = label.slice(dotted ? dotted.index + dotted[0].length : build?.[0]?.length || 0).toLowerCase();
  // A PreSR channel is a variant, while "pre", "rc.2" and "Beta 10" are previews.
  const preview = /^[-_. ]*(rc|beta|b|alpha|a|preview|pre|dev|nightly|snapshot|canary|experimental)(?![a-z])[-_. ]*(\d+(?:\.\d+)*)?/.exec(suffix);
  const fix = /^[-_. ]*(?:bugfix|hotfix|patch|fix|hf|v)(?![a-z])[-_. ]*(\d+(?:\.\d+)*)?/.exec(suffix);
  const delta = /^\+rtxfg\.(\d+)(?:\.hf(\d+))?/.exec(suffix);
  return {
    version: version.replace(/(?:\.0)+$/, ''),
    // Keep a named patch ahead of its base in history. Selection also
    // checks the release's explicit prerelease flag, even for a patch.
    stage: preview ? previewStages[preview[1]] : fix || delta ? 1 : prerelease ? -1 : 0,
    revision: delta?.[1] || fix?.[1] || preview?.[2] || '0',
    hotfix: delta?.[2] || '0',
  };
}

function compareVersionParts(a, b) {
  return numbers.compare(a.version, b.version) ||
    a.stage - b.stage ||
    numbers.compare(a.revision, b.revision) ||
    numbers.compare(a.hotfix, b.hotfix);
}

function compareVersionStrings(a, b) {
  const left = componentVersionParts(a);
  const right = componentVersionParts(b);
  if (!left.version && !right.version) return numbers.compare(a || '', b || '');
  return compareVersionParts(left, right);
}

module.exports = { componentVersionParts, compareVersionParts, compareVersionStrings };
