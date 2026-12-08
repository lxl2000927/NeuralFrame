'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const renodx = require('./renodx-release');
function run(file, args) {
  return new Promise((resolve, reject) => execFile(file, args, { windowsHide: true, timeout: 20000, maxBuffer: 4 * 1024 * 1024 },
    (error, stdout) => error ? reject(error) : resolve(stdout)));
}
function helperFiles(gameDir, exePath) {
  const dir = exePath ? path.dirname(exePath) : gameDir;
  const name = 'dlss5-feed-host64.exe';
  return [path.join(dir,'host64',name),path.join(dir,name)];
}
function matchingProcesses(processes, gameDir, exePath, locked = executableLocked) {
  const root = path.resolve(gameDir).toLowerCase() + path.sep;
  return processes.filter(p => {
    if (p.ProcessId === process.pid) return false;
    if (p.ExecutablePath) return path.resolve(p.ExecutablePath).toLowerCase().startsWith(root);
    const name = String(p.Name).toLowerCase();
    if (exePath && name === path.basename(exePath).toLowerCase()) return true;
    // Every Feeder install uses the same helper name. When Windows omits the
    // path, check the target game's own helper before blocking a change.
    return name === 'dlss5-feed-host64.exe' && helperFiles(gameDir,exePath).some(file => locked(file));
  });
}
// Windows rejects opening a mapped image for writing. An ordinary permission
// failure needs a process lookup to distinguish an idle file from a running one.
function executableLocked(exePath, permissionDenied) {
  let handle;
  try {
    handle = fs.openSync(exePath, 'r+');
    return false;
  } catch (error) {
    // Windows denies write access to a read-only image even when it is idle.
    if (error.code === 'EPERM' || error.code === 'EACCES') permissionDenied?.(exePath);
    return error.code === 'EBUSY' || error.code === 'ETXTBSY';
  } finally {
    if (handle !== undefined) { try { fs.closeSync(handle); } catch { /* already gone */ } }
  }
}

const powershell = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
async function imagesInUse(files, locked, runner) {
  const denied = new Set();
  if (files.some(file => locked(file, deniedPath => denied.add(path.resolve(deniedPath).toLowerCase())))) return true;
  if (!denied.size || process.platform !== 'win32') return false;
  const names = new Set([...denied].map(file => path.basename(file)));
  // Get-Process uses the native process list and still works when WMI is unavailable.
  try {
    const output = await runner(powershell(), ['-NoProfile', '-NonInteractive', '-Command',
      "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false); @(Get-Process | Select-Object ProcessName,Path) | ConvertTo-Json -Compress"]);
    const data = JSON.parse(output || '[]');
    return (Array.isArray(data) ? data : [data]).some(row => row.Path
      ? denied.has(path.resolve(row.Path).toLowerCase())
      : names.has(String(row.ProcessName).toLowerCase() + '.exe'));
  } catch {
    // PowerShell itself can be disabled. tasklist has names even for protected processes.
    const tasklist = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/tasklist.exe');
    for (const name of names) {
      const output = await runner(tasklist, ['/FI', 'IMAGENAME eq ' + name, '/FO', 'CSV', '/NH']);
      if (/^"/m.test(output)) return true;
    }
    return false;
  }
}

function gameImagesInUse(gameDir, exePath, locked = executableLocked, runner = run) {
  const helpers = helperFiles(gameDir, exePath);
  return imagesInUse(exePath ? [exePath, ...helpers] : helpers, locked, runner);
}

async function assertGameClosed(gameDir, exePath, runner = run, locked = executableLocked) {
  if (require('./preview-fs').active()) return; // Preview never opens or changes game files.
  let data;
  try {
    const output = await runner(powershell(), ['-NoProfile', '-NonInteractive', '-Command',
      "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false); $ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process | Select-Object ProcessId,Name,ExecutablePath) | ConvertTo-Json -Compress"]);
    data = JSON.parse(output || '[]');
  } catch {
    // The process list is unavailable: PowerShell restricted by policy, a cold
    // WMI call past its timeout, or a machine where it simply fails. This used
    // to refuse the install outright, which is a diagnostic becoming a wall -
    // people with a closed game could not install at all. Fall back to asking
    // the executable itself.
    if (await gameImagesInUse(gameDir,exePath,locked,runner)) {
      throw Object.assign(new Error('Close the game and helper first: an executable is in use.'), { code: 'errGameRunning' });
    }
    return;
  }
  const rows = Array.isArray(data) ? data : [data];
  const matches = matchingProcesses(rows, gameDir, exePath, locked);
  if (matches.length) throw Object.assign(new Error(`Close the game and helper first: ${matches.map(p => p.Name).join(', ')}`), { code: 'errGameRunning' });
  if (rows.some(row => !row.ExecutablePath && String(row.Name).toLowerCase() === 'dlss5-feed-host64.exe') &&
      await imagesInUse(helperFiles(gameDir,exePath),locked,runner)) {
    throw Object.assign(new Error('Close the game helper first: dlss5-feed-host64.exe'), {code:'errGameRunning'});
  }
}
// Two separate questions, because only one of them is a hard requirement.
// The card is: DLSS-NR runs on the RTX 50 path. The driver is not: the model
// file (nvngx_dlssnr.dll) ships with this app rather than being taken from the
// installed driver, so an older driver still runs an OptiScaler install - which
// is what people who rolled back off 616.x to keep RenoDX working are seeing.
const OPTI_DRIVER = 61656;
// The model needs a Blackwell card. That is the GeForce RTX 50 series and
// also the professional RTX PRO Blackwell boards, which nvidia-smi reports
// as "NVIDIA RTX PRO 6000 Blackwell ..." - a newer card than this gate was
// written for, and it was refused for not being called 50-something.
const blackwell = row => /\bRTX\s*50\d{2}\b/i.test(row.name) ||
  (/\bRTX\s*PRO\b/i.test(row.name) && /\bblackwell\b/i.test(row.name));
const driverNumber = row => {
  const [major, minor] = String(row.driver).split('.');
  return Number(major) * 100 + Number(minor);
};
// Measured upstream by the Feeder author across three machines: with the
// RenoDX DLSS 5 consumer (v4.6 and v4.7), every neural evaluate faults inside
// NVIDIA's own NGX runtime on 616.64 and 616.86, while 616.56 completes.
// Reported as DLSS5-Feeder issue #54.
//
// The fault was the consumer's, not the driver's: the 6.x line passes the same
// self-test 300/300 on 617.14, and that is what this app now installs. So the
// question is asked about the build rather than about the driver - on a payload
// carrying one of the 4.x consumers - and everyone on a current driver is left
// alone instead of being warned about something that has been fixed. It never
// stopped an install and still does not.
const NEURAL_FAULT_DRIVER = 61664;
function driverNeuralFault(rows, consumer = renodx.CONSUMER.sha256) {
  if (!renodx.faults(consumer)) return false;
  return (rows || []).some(row => /nvidia|rtx|gtx/i.test(row.name) && driverNumber(row) >= NEURAL_FAULT_DRIVER);
}
function driverNames(rows) { return (rows || []).map(row => `${row.name} - ${row.driver}`).join(', '); }
function gpuModelSupported(rows) { return rows.some(blackwell); }
function driverSupported(rows) { return rows.some(row => blackwell(row) && driverNumber(row) >= OPTI_DRIVER); }
function gpuSupported(rows) { return gpuModelSupported(rows) && driverSupported(rows); }
function queryNvidiaSmi(args, runner = run) {
  return runner(process.platform === 'win32' ? 'nvidia-smi.exe' : 'nvidia-smi', args);
}
// Enumerate all display controllers only when NVIDIA telemetry is unavailable.
// An unidentified controller may be a discrete GPU without its vendor driver.
async function displayAdapters(runner = run, platform = process.platform) {
  let rows = [];
  try {
    if (platform === 'win32') {
      const powershell = path.join(process.env.SystemRoot || 'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
      const data = JSON.parse(await runner(powershell,['-NoProfile','-NonInteractive','-Command',
        "$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_VideoController -Property Name,PNPDeviceID | Select-Object Name,PNPDeviceID) | ConvertTo-Json -Compress"], 4000));
      rows = (Array.isArray(data) ? data : [data]).map(row => ({
        name: String(row?.Name || '').trim(), vendor: /^PCI\\VEN_([0-9a-f]{4})/i.exec(row?.PNPDeviceID)?.[1].toLowerCase()
      }));
    } else if (platform === 'linux') {
      const pci = await runner('lspci',['-Dnn'],4000);
      rows = pci.split(/\r?\n/).filter(line => /\[03[0-9a-f]{2}\]:/i.test(line)).map(line => {
        const card = /\[03[0-9a-f]{2}\]:\s*(.*?)\s+\[([0-9a-f]{4}):[0-9a-f]{4}\]/i.exec(line);
        return {name:card?.[1] || '',vendor:card?.[2]?.toLowerCase()};
      });
    }
  } catch { /* Driver and system inventory can both be unavailable. */ }
  const nvidia = rows.find(row => row.vendor === '10de' && /\bRTX\b/i.test(row.name)) ||
    rows.find(row => row.vendor === '10de');
  const knownOther = rows.length > 0 && rows.every(row => ['1002','8086'].includes(row.vendor));
  const primary = nvidia || rows.find(row => row.vendor === '1002' && /\bRX\s*(?:[5-9]\d{3}|\d{5})/i.test(row.name)) ||
    rows.find(row => row.vendor === '1002' && /\bRX\s*\d/i.test(row.name)) ||
    rows.find(row => row.vendor === '8086' && /\bArc\b/i.test(row.name)) ||
    rows.find(row => row.vendor === '1002') || rows[0];
  return {name:primary?.name || '', nvidiaPresent:nvidia ? true : knownOther ? false : null};
}
function assertNeuralGpu(nvidiaPresent) {
  if (nvidiaPresent === false) throw Object.assign(
    new Error('此安装方式需要 NVIDIA 显卡运行 DLSS 神经渲染。已检测到的显示适配器均非 NVIDIA。'),
    {code:'errNeuralGpuUnsupported'});
}
async function gpuInfo(runner = run) {
  try {
    const output = await queryNvidiaSmi(['--query-gpu=name,driver_version', '--format=csv,noheader'], runner);
    return output.trim().split(/\r?\n/).filter(Boolean).map(line => {
      const [name, driver] = line.split(',').map(s => s.trim());
      return { name, driver };
    });
  } catch { return null; }
}
const antiCheatMarkers = [
  ['Easy Anti-Cheat', /easyanticheat|(?:^|[-_])eaclauncher/i],
  ['BattlEye', /battleye|(?:^|[-_])belauncher/i],
  ['EA AntiCheat', /eaanticheat/i],
  ['AntiCheatExpert', /^(?:AntiCheatExpert|ACE-CORE\.sys|ACE-Base64\.dll)$/i],
  ['HoYoKProtect', /^HoYoKProtect\.sys$/i],
];
function antiCheatComponents(gameDir) {
  const queue = [[gameDir, 0]];
  const components = new Set();
  let examined = 0;
  while (queue.length && examined < 2000) {
    const [dir, depth] = queue.shift();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (examined >= 2000) break;
      examined++;
      for (const [name, marker] of antiCheatMarkers) {
        if (marker.test(entry.name)) components.add(name);
      }
      if (entry.isDirectory() && depth < 2 && !/^_DLSS5_Backup$|^node_modules$/i.test(entry.name)) queue.push([path.join(dir, entry.name), depth + 1]);
    }
  }
  return [...components];
}
function antiCheatPresent(gameDir) {
  return antiCheatComponents(gameDir).length > 0;
}
module.exports = { assertGameClosed, executableLocked, gameImagesInUse, matchingProcesses, queryNvidiaSmi, displayAdapters, assertNeuralGpu, gpuInfo, gpuSupported, gpuModelSupported, driverSupported, driverNeuralFault, driverNames, antiCheatComponents, antiCheatPresent };
