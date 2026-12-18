'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const diagnostics = require('./core/diagnostics');
const {pathKey} = require('./core/path-key');

module.exports = function registerDiagnostics({
  app, ipcMain, BrowserWindow, dialog, uiText, applicationVersion, runtime = process,
  scanGame, guards, probeEnvironment, lastFailure, readManifest, hasPendingRecovery,
}) {
  // Only the initiating renderer can save a preview. Keep multiple entries for
  // overlapping game selections and never accept report text from the renderer.
  const previews = new WeakMap();
  const invalid = () => ({ok:false, message:uiText('诊断预览已失效，请重新打开。', 'Reopen diagnostics to refresh the preview.')});
  const validDir = dir => typeof dir === 'string' && path.isAbsolute(dir) && !dir.includes('\0');
  async function shareReport(dir) {
    const snapshot = await probeEnvironment().catch(() => null);
    let manifest, recoveryPending;
    try { manifest = readManifest(dir); } catch { /* partial report */ }
    try { recoveryPending = hasPendingRecovery(dir); } catch { /* unreadable */ }
    const previewText = diagnostics.shareReport({
      version:applicationVersion, electron:runtime.versions?.electron, platform:runtime.platform,
      manifest, snapshot, failure:lastFailure(dir), recoveryPending,
    });
    return {text:previewText, count:0};
  }

  async function fullReport(window, dir, activity, preview=false) {
    const userData = app.getPath('userData');
    let exeDir = null;
    try {
      const scan = await scanGame(dir);
      if (scan.chosen) exeDir = path.dirname(scan.chosen.path);
    } catch { /* the folder alone is still worth reporting */ }

    const found = diagnostics.sources({ gameDir: dir, exeDir, userData });
    const list = found.length
      ? found.map(item => `\u2022 ${item.file}  (${Math.ceil(item.bytes / 1024)} KB)`).join('\n')
      : uiText('尚未找到此游戏的日志文件。','No log files were found for this game yet.');
    const consent = await dialog.showMessageBox(window, {
      type: 'question', title: uiText('保存诊断报告','Save diagnostics'),
      message: uiText('将以下日志合并为一份诊断文件', 'These logs will be included in one report'),
      detail: list + '\n\n' + uiText(
        '还将包含应用版本、Windows 与图形调度状态、显卡和驱动、运行库、本次会话中该游戏最近的部署异常文件名、游戏路径和活动日志。分享前请检查内容。',
        'Includes app version, Windows and GPU scheduling, adapters and drivers, runtimes, recent deployment issues for this game in this session (file names), game paths and activity log. Review before sharing.'),
      buttons: [uiText('取消','Cancel'), preview ? uiText('预览完整报告','Preview full report') :
        uiText('选择保存位置','Choose where to save')], defaultId: 0, cancelId: 0
    });
    if (consent.response !== 1) return { ok: false, cancelled: true };

    let gpu = null;
    const snapshot = await probeEnvironment().catch(() => null);
    if (!snapshot?.adapters?.length) {
      try { gpu = guards.driverNames(await guards.gpuInfo()); } catch { /* advice only */ }
    }
    const { text, sources } = diagnostics.report({
      gameDir: dir, exeDir, userData, approvedSources: found,
      facts: {
        app: applicationVersion, electron: runtime.versions?.electron, platform: `${runtime.platform} ${os.release()}`,
        ...diagnostics.formatEnvironmentFacts(snapshot, lastFailure(dir)),
        gpu, game: path.basename(dir), 'game folder': dir, 'executable folder': exeDir,
        activity: typeof activity === 'string' && activity.length <= 512 * 1024 ? activity : null
      }
    });
    return {text, count:sources.length};
  }

  const release = (pending, token) => {
    clearTimeout(pending.get(token)?.timer);
    return pending.delete(token);
  };
  ipcMain.handle('discard-diagnostics-preview', (event, token) => {
    const pending = previews.get(event.sender);
    return pending ? release(pending, token) : false;
  });
  ipcMain.handle('preview-diagnostics', async (event, dir, mode='share', activity) => {
    if (!validDir(dir) || !['share','full'].includes(mode)) return invalid();
    try {
      const report = mode==='share' ? await shareReport(dir) :
        await fullReport(BrowserWindow.fromWebContents(event.sender), dir, activity, true);
      if (report.cancelled) return report;
      if (event.sender.isDestroyed?.()) return invalid();
      const shareToken = crypto.randomUUID();
      let pending = previews.get(event.sender);
      if (!pending) {
        pending = new Map();
        previews.set(event.sender, pending);
        event.sender.once?.('destroyed', () => {
          for (const token of pending.keys()) release(pending, token);
        });
      }
      if (pending.size >= 4) release(pending, pending.keys().next().value);
      const ttl = 10 * 60_000;
      const timer = setTimeout(() => pending.delete(shareToken), ttl);
      timer.unref();
      pending.set(shareToken, {dir:pathKey(dir), mode, report, expires:Date.now()+ttl, timer});
      return {ok:true, previewText:report.text, shareToken};
    } catch (error) {
      return {ok:false, message:error.message};
    }
  });

  ipcMain.handle('save-diagnostics', async (event, dir, activity, mode, token) => {
    if (!validDir(dir)) return invalid();
    const window = BrowserWindow.fromWebContents(event.sender);
    let entry, result;
    const pending = previews.get(event.sender);
    if (mode === 'share' || mode === 'full') {
      entry = pending?.get(token);
      if (!entry || entry.mode !== mode || entry.busy || entry.expires <= Date.now() || entry.dir !== pathKey(dir)) return invalid();
      entry.busy = true;
      result = entry.report;
    } else if (mode === undefined && token === undefined) {
      // Legacy clients also require the separate native source confirmation.
      result = await fullReport(window, dir, activity);
      if (result.cancelled) return result;
    } else return invalid();

    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const kind = mode==='share' ? 'summary' : 'diagnostics';
      const picked = await dialog.showSaveDialog(window, {
        title:uiText('保存诊断报告', 'Save diagnostics'),
        defaultPath:path.join(app.getPath('documents'), 'NeuralFrame-' + kind + '-' + stamp + '.txt'),
        filters:[{name:'Text', extensions:['txt']}],
      });
      if (picked.canceled || !picked.filePath) return {ok:false, cancelled:true};
      if (entry && (pending.get(token) !== entry || entry.expires <= Date.now())) return invalid();
      await fs.promises.writeFile(picked.filePath, result.text, 'utf8');
      if (entry) release(pending,token);
      return {ok:true, file:picked.filePath, count:result.count};
    } catch (error) {
      return {ok:false, message:error.message};
    } finally {
      if (entry) entry.busy = false;
    }
  });
};
