'use strict';

const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');

const tools = [
  ['RTSS', ['rtss'], ['rtsshooks.dll','rtsshooks64.dll']],
  ['MSI Afterburner', ['msiafterburner'], []],
  ['Special K', ['skif','skifsvc32','skifsvc64','specialk'], ['specialk32.dll','specialk64.dll']],
  ['GamePP', ['gamepp','gamepp64'], ['gamepphook.dll','gamepphook64.dll']],
  ['Discord', ['discord','discordcanary','discordptb'], ['discordhook.dll','discordhook64.dll']],
  ['NVIDIA Overlay', ['nvidia overlay','nvidia share'], ['nvspcap.dll','nvspcap64.dll']],
  ['OBS Studio', ['obs64','obs32'], ['graphics-hook32.dll','graphics-hook64.dll']],
  ['Overwolf', ['overwolf'], ['owclient.dll','owclient64.dll']],
  ['Bandicam', ['bdcam'], ['bdcam.dll','bdcam64.dll']],
  ['Steam Overlay', [], ['gameoverlayrenderer.dll','gameoverlayrenderer64.dll']]
];
const processes = new Map(), modules = new Map();
for (const [label, names, dlls] of tools) {
  for (const name of names) processes.set(name,label);
  for (const dll of dlls) modules.set(dll,label);
}

function evidence(status, checkedAt, loaded = [], background = []) {
  return {status, checkedAt, loaded, background};
}

// Called only with the unambiguous process from RuntimeStatus. Do not combine
// its modules with observations from another process or an older session.
function loadedOverlays(proc, checkedAt) {
  if (!proc || !proc.pid || !(proc.processBirth || proc.startedAt)) return evidence('unknown',checkedAt);
  if (proc.moduleError || !Array.isArray(proc.modules) || !proc.modules.length) return evidence('unreadable',checkedAt);
  const loaded = new Set();
  for (const item of proc.modules) {
    const name = path.win32.basename(item?.path || item?.name || '').toLowerCase();
    const label = modules.get(name);
    if (label) loaded.add(label);
  }
  return evidence('ok', checkedAt, [...loaded]);
}

// Only return matched process names, never command lines, paths or a complete
// process inventory. The script is built exclusively from the fixed names above.
async function readKnownNames() {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    "$known = @(" + [...processes.keys()].map(name => "'"+name+"'").join(',') + ")",
    'Get-Process | Where-Object { $known -contains $_.ProcessName } | Select-Object -ExpandProperty ProcessName -Unique'
  ].join('; ');
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const {stdout} = await promisify(execFile)(exe, ['-NoProfile','-NonInteractive','-Command',command],
    {windowsHide:true, timeout:4000, maxBuffer:32 * 1024, encoding:'utf8'});
  return stdout.split(/\r?\n/);
}
function createBackgroundCheck({read = readKnownNames, clock = Date.now, platform = process.platform} = {}) {
  let cached, pending;
  return async function check() {
    if (platform !== 'win32') return evidence('unknown',clock());
    if (cached && clock() >= cached.checkedAt && clock() - cached.checkedAt < 5000) return cached;
    if (!pending) {
      pending = Promise.resolve().then(read).then(names => {
        const found = new Set();
        for (const name of names) {
          const label = processes.get(name.trim().toLowerCase().replace(/\.exe$/,''));
          if (label) found.add(label);
        }
        return cached = evidence('ok',clock(),[],[...found]);
      }).catch(() => evidence('unreadable',clock())).finally(() => {pending = null;});
    }
    return pending;
  };
}

module.exports = {loadedOverlays, createBackgroundCheck, checkBackgroundOverlays:createBackgroundCheck()};
