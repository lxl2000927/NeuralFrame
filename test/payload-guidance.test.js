'use strict';
// #220: the message told people to run a build command. They had installed the
// app and had no npm; the real causes were antivirus quarantine and, for the
// portable build, a half-finished self-extraction into %TEMP%.
const test = require('node:test');
const assert = require('node:assert/strict');
const { missingPayload } = require('../src/core/payload-guidance');

test('from source it still says the thing a developer needs', () => {
  const { code, message } = missingPayload({ packaged: false, appRoot: 'C:\\src\\app', resourcesPath: 'ignored' });
  assert.equal(code, 'errPayloadMissing');
  assert.match(message, /npm run payload/);
  assert.ok(message.includes('C:\\src\\app\\payload'), message);
});

test('an installed copy is told about antivirus, never about npm', () => {
  const { message } = missingPayload({ packaged: true, resourcesPath: 'C:\Program Files\DLSS 5 Swapper\resources', appRoot: 'x' });
  assert.doesNotMatch(message, /npm/, 'nobody who installed this has npm');
  assert.match(message, /antivirus/i);
  assert.match(message, /quarantine/i);
  assert.match(message, /No game files were changed/, 'and is told nothing was broken');
});

test('a portable copy reports its actual extraction path without telling the user to delete data', () => {
  const { message } = missingPayload({
    packaged: true, portable: true, appRoot: 'x',
    resourcesPath: 'C:\\Users\\me\\AppData\\Local\\Temp\\ns123.tmp\\app\\resources',
    temp: 'C:\\Users\\me\\AppData\\Local\\Temp'
  });
  assert.ok(message.includes('ns123.tmp\\app\\resources'), message);
  assert.doesNotMatch(message, /delete|DLSS5-Swapper/i);
  assert.match(message, /installer instead/, 'and offered the way out that does not re-extract');
  assert.doesNotMatch(message, /npm/);
});

test('portable recovery never guesses a temp or roaming profile name', () => {
  const { message } = missingPayload({ packaged: true, portable: true, appRoot: 'x', resourcesPath: 'y' });
  assert.ok(message.includes(require('node:path').join('y','payload')), message);
  assert.doesNotMatch(message, /%TEMP%|Roaming|DLSS5-Swapper/i);
});
