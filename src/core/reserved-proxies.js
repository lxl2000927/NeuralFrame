'use strict';
const fs = require('node:fs');
const path = require('node:path');

// A mod manager may supply these files only while the game is running.
const cyberpunk = new Map([['version.dll', 'Cyber Engine Tweaks'], ['winmm.dll', 'RED4ext']]);

function reservation(file) {
  const name = path.basename(file).toLowerCase();
  const owner = cyberpunk.get(name);
  if (!owner) return null;
  const dir = path.dirname(file);
  if (!fs.lstatSync(path.join(dir, 'Cyberpunk2077.exe'), {throwIfNoEntry:false})?.isFile()) return null;
  return `《赛博朋克 2077》的 ${name} 已为 ${owner} 预留。`;
}

module.exports = {reservation};
