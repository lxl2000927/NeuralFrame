'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { isInside, filterExcluded } = require('../src/library');
const { knownFolders } = require('../src/core/history');

test('excluded roots and history folders respect the host filesystem case policy', t => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  t.after(() => Object.defineProperty(process, 'platform', original));
  const dirs = ['Games', 'games'].map(name => path.resolve('fixture', name));
  for (const platform of ['win32', 'linux']) {
    Object.defineProperty(process, 'platform', {...original, value:platform});
    assert.equal(isInside(path.join(dirs[1], 'Child'), dirs[0]), platform === 'win32');
    assert.equal(isInside(dirs[1], path.parse(dirs[1]).root), true);
    assert.equal(knownFolders({manual:dirs}).length, platform === 'win32' ? 1 : 2);
  }
});

test('excluded scan roots remove only games inside the selected folder', () => {
  const root = path.join('D:\\', 'Games');
  const games = [
    { name: 'Inside', dir: path.join(root, 'Inside') },
    { name: 'Root itself', dir: root },
    { name: 'Similar prefix', dir: path.join('D:\\', 'Games Backup', 'Keep') },
    { name: 'Elsewhere', dir: path.join('E:\\', 'Games', 'Keep') }
  ];

  assert.equal(isInside(path.join(root, 'Inside'), root), true);
  assert.equal(isInside(path.join('D:\\', 'Games Backup'), root), false);
  assert.deepEqual(filterExcluded(games, [root]).map((game) => game.name), [
    'Similar prefix', 'Elsewhere'
  ]);
});
