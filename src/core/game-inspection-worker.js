'use strict';
// Only browsing uses this worker. Mutations and preview-fs stay on their
// original path so a worker cannot escape an installation preview context.
const { parentPort } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const { scanGame } = require('./scan');
const { inspectCombinedStatus } = require('./combined-manager');
const { getFileVersion, getBitness, productName } = require('./pe');
const { safePath } = require('./file-journal');
const scanCache = require('./scan-cache');

// Old library cards already have an EXE. Read that one file to enrich their
// titles without invalidating the renderer scan or walking the game again.
function titleEvidence(dir,rel,knownBitness) {
  if (typeof rel!=='string' || !/\.exe$/i.test(rel)) return {};
  try {
    const exe=safePath(dir,rel);
    const bits=knownBitness || getBitness(exe,{exeOnly:true});
    if (!bits) return {};
    if (bits===64 && require('../shared/sm86-modes').silverPalaceClient(exe))
      return {clientTitle:'Silver Palace'};
    if (bits===64 && /^AzurPromilia\.exe$/i.test(path.basename(exe))) {
      const data=safePath(path.dirname(exe),'AzurPromilia_Data');
      if (fs.existsSync(data) && fs.lstatSync(data).isDirectory()) return {clientTitle:'Azur Promilia'};
    }
    return {productName:productName(exe)};
  } catch { return {}; }
}

// Details needs only the SR version. A full payload scan also hashes the
// Feeder distribution, which belongs to installation and integrity checks.
function bundledDlssVersion(payloadDir) {
  if (!payloadDir) return null;
  const streamline = path.join(payloadDir, 'streamline');
  const dir = fs.existsSync(streamline) ? streamline : payloadDir;
  try {
    const file = fs.readdirSync(dir).find(name => /^nvngx_dlss\.dll$/i.test(name));
    return file ? getFileVersion(path.join(dir, file)) : null;
  } catch {
    return null;
  }
}

// The parent dispatches one read at a time so queued selections can be replaced.
parentPort.on('message', async ({ id, task, dir, options }) => {
  try {
    require('./component-patches').useProfile(options.userDataDir);
    if (task === 'scan' || task === 'inspect') {
      scanCache.configure(options.userDataDir ? path.join(options.userDataDir, 'inspection-symbols-v1.json') : null);
    }
    if (task === 'bundled-dlss-version') {
      parentPort.postMessage({ id, result: bundledDlssVersion(options.payloadDir) });
      return;
    }
    if (task === 'discover') {
      const { discover } = require('../library');
      const result = discover(options.folders, options.scanDrives, options.excludedRoots);
      parentPort.postMessage({ id, result });
      return;
    }
    if (task === 'restore-status') {
      const result = require('./game-menu').hasBackup(dir, {reportReadErrors:true});
      parentPort.postMessage({id,result});
      return;
    }
    if (task === 'inventory') {
      const { ComponentReview, diskInfo } = require('./component-review');
      const result = await new ComponentReview(options.userDataDir).inventory(dir, diskInfo);
      parentPort.postMessage({ id, result });
      return;
    }
    if (task === 'models') {
      const { listNeuralModels } = require('./neural-models');
      parentPort.postMessage({ id, result: listNeuralModels(options) });
      return;
    }
    if (task==='title') {
      parentPort.postMessage({id,result:titleEvidence(dir,options.exe)});
      return;
    }
    if (!['scan', 'inspect'].includes(task)) throw Error('Unknown inspection task');
    if (task === 'inspect' && !fs.existsSync(dir)) throw Error('无效的游戏目录');
    const scan = await scanGame(dir, options.preferredExe);
    if (task === 'scan') {
      if (options.readProduct && scan.chosen?.path && !scan.chosen.encrypted)
        Object.assign(scan,titleEvidence(dir,scan.chosen.rel,scan.chosen.bitness));
      parentPort.postMessage({ id, result: scan });
      return;
    }
    // The header and install routes only need the file scan. Send it before
    // hardware detection and model verification, without walking the game twice.
    const {inspectPerformanceMonitor} = require('./optional-graphics');
    const {readGamePreference, setupTarget} = require('./game-api');
    const renderingApi = require('../shared/rendering-api');
    const setupTargets = {};
    for (const exe of scan.exeCandidates) {
      const api = readGamePreference(options.apiOverrides, dir, exe.path);
      const apiOverride = renderingApi.valid(api) ? api : 'auto';
      const target = setupTarget(dir,scan,exe,apiOverride);
      setupTargets[exe.path] = {apiOverride,target};
      exe.performanceMonitor = inspectPerformanceMonitor(dir,target,scan.install);
    }
    parentPort.postMessage({ id, phase: 'details', result: { scan, setupTargets, newDlss: bundledDlssVersion(options.payloadDir) } });
    let status;
    try { status = await inspectCombinedStatus(dir, { ...options, scanResult: scan }); }
    catch (error) { status = { ok: false, message: error.message }; }
    parentPort.postMessage({ id, result: { status } });
  } catch (error) {
    parentPort.postMessage({ id, error: error.message, code: error.code });
  } finally {
    await scanCache.flush();
  }
});
