'use strict';
const fs = require('./preview-fs').fs;
const path = require('node:path');
const isProxy = file => /^(?:version|winmm|dinput8|dxgi|d3d(?:8|9|10|11|12)|ddraw|opengl32|dbghelp|dbgcore|winhttp)\.dll$/i.test(path.basename(file));

// A mod manager may supply these files only while the game is running.
const cyberpunk = new Map([['version.dll', 'Cyber Engine Tweaks'], ['winmm.dll', 'RED4ext']]);

function reservation(file) {
  const name = path.basename(file).toLowerCase();
  const owner = cyberpunk.get(name);
  if (!owner) return null;
  const dir = path.dirname(file);
  // Reservations depend on the real game, including while simulating writes.
  if (!require('node:fs').lstatSync(path.join(dir, 'Cyberpunk2077.exe'), {throwIfNoEntry:false})?.isFile()) return null;
  return `《赛博朋克 2077》的 ${name} 已为 ${owner} 预留。`;
}

function product(file) {
  return isProxy(file) ? require('./foreign-installs').proxyProduct(file) : null;
}

function occupied(file) {
  const name = path.basename(file);
  const hint = product(file);
  return `目标已由现有文件 ${name} 占用，` + (hint ? `文件标识为 ${hint}。` : '来源未确认。');
}

// A reservation takes precedence even when no file is currently on disk.
function unavailable(file) {
  return reservation(file) || (fs.existsSync(file) ? occupied(file) : null);
}

module.exports = {reservation, isProxy, product, occupied, unavailable};
