'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const features = require('../src/shared/feature-i18n');

const placeholders = text => (text.match(/\{\d+\}/g) || []).sort();

// Independent registry of all 38 supported feature-i18n language codes
// (extracted from the original renderer i18n registry before retiring src/renderer/).
const EXPECTED_LANGUAGES = Object.freeze([
  'ar', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'en', 'es',
  'fa', 'fi', 'fil', 'fr', 'hi', 'hr', 'hu', 'id', 'it', 'ja',
  'ko', 'ms', 'nb', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sr',
  'sv', 'th', 'tr', 'uk', 'ur', 'vi', 'zh', 'zh-TW',
]);

test('all 38 registered languages own every feature translation with matching placeholders', () => {
  assert.equal(EXPECTED_LANGUAGES.length, 38);
  assert.deepEqual(Object.keys(features.catalog).sort(), [...EXPECTED_LANGUAGES]);
  for (const code of EXPECTED_LANGUAGES) {
    assert.equal(features.locale(code), code, `${code} must resolve to itself without falling back`);
    const strings = features.strings(code);
    for (const key of features.keys) {
      assert.ok(Object.hasOwn(strings, key), `${code}.${key} missing`);
      assert.equal(typeof strings[key], 'string', `${code}.${key}`);
      assert.ok(strings[key].trim(), `${code}.${key} empty`);
      assert.deepEqual(placeholders(strings[key]), placeholders(features.catalog.en[key]), `${code}.${key}`);
      const rendered = features.t(code, key, 7, 18);
      assert.ok(typeof rendered === 'string' && rendered.trim(), `${code}.${key} rendered empty`);
      if (placeholders(features.catalog.en[key]).includes('{0}')) assert.ok(rendered.includes('7'), `${code}.${key} {0}`);
      if (placeholders(features.catalog.en[key]).includes('{1}')) assert.ok(rendered.includes('18'), `${code}.${key} {1}`);
    }
    if (code !== 'en') {
      for (const key of ['searchGames', 'clearFilters', 'antiCheatWarning', 'antiCheatContinue']) {
        assert.notEqual(strings[key], features.catalog.en[key], `${code}.${key} silently falls back to English`);
      }
    }
  }
});

test('locale resolution, interpolation and main-process integration remain predictable', () => {
  assert.equal(features.locale('pt-BR'), 'pt');
  assert.equal(features.locale('ZH-hant'), 'zh-TW');
  assert.equal(features.locale('xx'), 'en');
  assert.equal(features.t('en', 'filteredCount', 7, 18), '7 of 18 shown');
  assert.equal(features.t('ja', 'filteredCount', 7, 18), '18 件中 7 件表示');
  assert.equal(features.t('en', 'filteredCount', '{1}', 18), '{1} of 18 shown');
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(main, /require\('\.\/src\/shared\/feature-i18n'\)/);
});
