'use strict';
// What was promised on the tracker for the next release, each pinned where it
// lives so it cannot quietly come undone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('DirectDraw gets dgVoodoo the way DX8 and DX9 do (#292, #279, #150)', () => {
  assert.match(read('main.js'),
    /if \(api === 'd3d8' \|\| api === 'd3d9' \|\| api === 'ddraw'\) \{\s*try \{\s*p\.source\.feeder\.dgVoodooDir = await ensureDgVoodoo/);
});

test('the overlay message no longer claims an install that has not finished (#275, #292)', () => {
  const jobLog = read('ui', 'src', 'useJobLog.ts');
  const match = jobLog.match(/overlaySkipped:\s*"([^"]+)"/);
  assert.ok(match, 'overlaySkipped has a spoken message');
  const enLocale = JSON.parse(read('ui', 'src', 'locales', 'en.json'));
  const zh = match[1];
  const en = enLocale[zh];
  assert.equal(typeof en, 'string');
  assert.doesNotMatch(en, /DLSS was installed normally/);
  assert.doesNotMatch(zh, /DLSS.*已安装|正常安装/);
  assert.match(en, /Skipped the in-game overlay/i);
});

test('the driver warning stays advisory rather than claiming neural rendering cannot run (#300, #278, #270)', () => {
  const features = require('../src/shared/feature-i18n');
  for (const key of ['driverNeuralFault', 'optiDriverOld']) {
    const en = features.catalog.en[key];
    assert.equal(typeof en, 'string', key);
    assert.doesNotMatch(en, /cannot run the neural pass/i);
  }
  assert.match(features.catalog.en.driverNeuralFault, /Installing anyway is fine/i);
  assert.match(features.catalog.en.optiDriverOld, /normally still runs on an older driver/i);
  const reqs = read('src', 'core', 'route-requirements.js');
  assert.match(reqs, /id:\s*'driver-optiscaler-blackwell',\s*level:\s*'warn'/);
});

test('a game folder Windows will not let us write to is refused in words, up front (#301)', () => {
  assert.match(read('src', 'core', 'backend-manager.js'),
    /if \(!core\.canWrite\(config\.gameDir\)\) throw Object\.assign\(new Error\('errNoWriteAccess'\), \{ code: 'errNoWriteAccess' \}\);/);
  const { writeFailure } = require('../src/core/deployment-result');
  const err = writeFailure('nvngx_dlss.dll', Object.assign(new Error('EACCES'), { code: 'EACCES' }), 'preflight');
  assert.equal(err.code, 'errNoWriteAccess');
  assert.equal(err.outcome, 'notStarted');
  assert.ok(err.message.length > 0 && err.message !== 'errNoWriteAccess');
  const enLocale = JSON.parse(read('ui', 'src', 'locales', 'en.json'));
  assert.match(enLocale[err.message] || '', /Could not write.*permissions/i);
});

test('browsing the library does not repair or modify game files', () => {
  const main = read('main.js');
  const library=main.slice(main.indexOf("ipcMain.handle('library'"),main.indexOf("ipcMain.handle('scan'"));
  const details=main.slice(main.indexOf("ipcMain.handle('details'"),main.indexOf("ipcMain.handle('set-api-override'"));
  assert.doesNotMatch(library, /repairReadOnlyConfigs\(lastGames\)/);
  assert.doesNotMatch(details, /await makeReShadeConfigWritable/);
});

test('the uninstaller says uninstalling does not restore games (#266)', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.build.nsis.include, 'build/installer.nsh');
  const script = read('build', 'installer.nsh');
  assert.match(script, /!macro customUnInit/);
  assert.match(script, /Restore originals/);
  assert.match(script, /isUpdated/, 'and it stays out of the way of an update');
});
