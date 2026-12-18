'use strict';

const fs = require('node:fs');
const path = require('node:path');

const releaseTag = /^v?(\d+)\.(\d+)\.(\d+)/;
function newerRelease(current, latest) {
  const a = releaseTag.exec(current), b = releaseTag.exec(latest);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    if (Number(b[i]) > Number(a[i])) return true;
    if (Number(b[i]) < Number(a[i])) return false;
  }
  return false;
}

// Keep transfer state local to this registration. The desktop owns preferences,
// the exclusive writer and process lifetime, including the delayed Linux restart.
module.exports = function registerSoftwareUpdates({
  ipcMain, app, shell, net, getWindow, applicationVersion, releaseDistribution,
  loadState, saveState, exclusiveMutation, recordCrash, restart, uiText, runtime = process,
}) {
  const manualOnly = require('./core/distribution').isPreview(applicationVersion,releaseDistribution);
  const previewMessage = () => uiText('预览版请从原分发渠道手动获取更新。', 'Get preview updates manually from the original distribution channel.');
  const autoDownloadEnabled = () => !manualOnly && loadState().backgroundUpdates === true;
  let closing = false;

  // Launch and manual checks share one release and one optional transfer.
  // A verified download is never permission to launch an installer.
  let updateAnswer = null;
  let updateInFlight = null;
  let latestRelease;
  let updateTransfer = null;
  let updateDownloadController = null;
  let updateCandidate = null;
  let updateSwitching = false;
  let backgroundTransfer = false;
  let updateProgress;
  function updateCache() { return path.join(app.getPath('userData'),'software-updates'); }
  function updateSnapshot() {
    return {...(updateAnswer || {current:applicationVersion,latest:null,newer:false}),
      backgroundUpdates:autoDownloadEnabled(),downloading:!!updateTransfer,
      backgroundTransfer,...(updateProgress && {progress:updateProgress})};
  }
  function notifyUpdateState() {
    const sender = getWindow()?.webContents;
    if (sender && !sender.isDestroyed()) sender.send('update-state',updateSnapshot());
  }
  function prefetchUpdate(event) {
    if (closing || manualOnly) return;
    if (!updateSwitching && !updateTransfer && updateAnswer?.newer && updateAnswer.canInstall &&
        !updateAnswer.staged && updateCandidate && updateCandidate.prefetchable!==false && autoDownloadEnabled())
      void downloadUpdate(event,true);
  }
  ipcMain.handle('update-background', (event,enabled)=>{
    if (typeof enabled!=='boolean') throw Error('更新偏好无效。');
    if (manualOnly && enabled) throw Error(previewMessage());
    const state=loadState();
    state.backgroundUpdates=enabled;
    if (!saveState(state)) throw Error('设置保存失败');
    if (enabled && !updateInFlight) prefetchUpdate(event);
    if (!enabled && backgroundTransfer) cancelDownload();
    if (!enabled && updateAnswer) delete updateAnswer.downloadMessage;
    return updateSnapshot();
  });

  async function checkRelease() {
    const current = applicationVersion;
    const answer = {current, latest:null, newer:false};
    const currentImage = runtime.platform === 'linux' && runtime.env.APPIMAGE ? path.resolve(runtime.env.APPIMAGE) : null;
    const windows = runtime.platform === 'win32' && runtime.arch === 'x64';
    const imageChannel = currentImage && require('./core/appimage-update');
    if (windows) answer.platform = runtime.env.PORTABLE_EXECUTABLE_DIR || runtime.env.PORTABLE_EXECUTABLE_FILE ? 'windows-portable' : 'windows-setup';
    updateCandidate = null;
    if (manualOnly) return {...answer, channel:'preview', status:'manual', message:previewMessage()};
    if (currentImage) {
      answer.platform = 'linux-appimage';
      try {
        await imageChannel.recoverInterrupted(currentImage);
        answer.rollbackAvailable = fs.statSync(currentImage + '.previous', {throwIfNoEntry:false})?.isFile() === true;
      } catch (error) {
        answer.updateMessage = error.message;
      }
    }
    const repository = releaseDistribution?.channel === 'upstream' ? releaseDistribution.upstreamRepository : releaseDistribution?.releaseRepository;
    if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
      return { ...answer, channel: 'independent', status: 'unconfigured',
        message: '独立分支尚未配置软件发布源；插件可在组件库中单独检查更新。' };
    }
    try {
      const sources=require('./core/update-release');
      latestRelease ||= sources.createLookup(net,repository,current,releaseDistribution.channel==='independent');
      const {release,fromPage}=await latestRelease();
      if (release?.draft || release?.prerelease || !/^v?\d+\.\d+\.\d+$/.test(release?.tag_name)) return answer;
      const latest = String(release.tag_name || '').replace(/^v/, '');
      answer.latest = latest;
      answer.newer = newerRelease(current, latest);
      if ((windows || currentImage) && answer.newer && !answer.updateMessage) {
        try {
          const channel = windows ? require('./core/windows-update') : imageChannel;
          const options={repository,arch:runtime.arch,platform:answer.platform,
            fetchImpl:(url, init)=>net.fetch(url, init)};
          if (fromPage) release.assets=await sources.publishedAssets(release.tag_name,channel.releaseNames(latest,options),options);
          const candidate = await channel.resolve(release,options);
          answer.staged = await channel.isStaged(candidate, currentImage || windowsUpdateDirectory());
          if (windows && !answer.staged && await channel.isStaged(candidate,updateCache(),true))
            Object.assign(answer,{staged:true,prefetched:true});
          updateCandidate = candidate;
          Object.assign(answer, {canInstall:true, assetName:candidate.name, size:candidate.size});
        } catch (error) {
          answer.canInstall = false;
          answer.updateMessage = error.message;
        }
      }
      if (typeof release.body === 'string' && release.body.trim()) answer.notes = release.body.trim();
      if (typeof release.name === 'string' && release.name.trim()) answer.title = release.name.trim();
      if (typeof release.published_at === 'string' && release.published_at.trim()) answer.publishedAt = release.published_at.trim();
      return answer;
    } catch {
      // Offline, rate-limited or blocked: say nothing rather than worry anyone.
      return answer;
    }
  }
  ipcMain.handle('update-check', (event, refresh) => {
    if (updateInFlight) return updateInFlight;
    if (updateSwitching || updateTransfer || (!refresh && updateAnswer)) return updateSnapshot();
    updateInFlight = checkRelease().then(async answer => {
      updateAnswer=answer;
      if (manualOnly) return updateSnapshot();
      const storage=require('./core/update-storage');
      if (answer.platform?.startsWith('windows-')) await storage.sweep(updateCache(),{keep:updateCandidate?.sha256});
      else if (answer.platform==='linux-appimage') await require('./core/appimage-update').sweep(currentAppImage(),updateCandidate?.name);
      prefetchUpdate(event);
      return updateSnapshot();
    }).finally(() => { updateInFlight = null; });
    return updateInFlight;
  });
  function currentAppImage(){
    if(runtime.platform!=='linux'||!runtime.env.APPIMAGE)throw Error('仅 Linux AppImage 支持应用内更新');
    return path.resolve(runtime.env.APPIMAGE);
  }
  function windowsUpdateDirectory() {
    return path.join(app.getPath('downloads'), 'NeuralFrame');
  }
  function downloadUpdate(event,background=false) {
    if (manualOnly) return {...updateSnapshot(),ok:false,message:previewMessage()};
    if (closing) return {...updateSnapshot(),ok:false,message:uiText('正在退出软件。','The application is closing.')};
    if (updateTransfer) return updateTransfer;
    if ((updateInFlight && !background) || updateSwitching) return {...updateSnapshot(), ok:false, message:'软件更新操作正在进行'};
    if (!updateAnswer?.canInstall || !updateCandidate)
      return {...updateSnapshot(), ok:false, message:updateAnswer?.updateMessage || '没有可下载的软件更新'};
    if (updateAnswer.staged) return {...updateSnapshot(),ok:true};
    const windows = updateAnswer.platform.startsWith('windows-');
    const channel = windows ? require('./core/windows-update') : require('./core/appimage-update');
    const location = windows ? windowsUpdateDirectory() : currentAppImage();
    updateDownloadController = new AbortController();
    backgroundTransfer=background;
    updateProgress={received:0,total:updateCandidate.size};
    delete updateAnswer.downloadMessage;
    updateTransfer = channel.download(updateCandidate, location, {
      signal:updateDownloadController.signal,
      ...(windows && {cacheRoot:updateCache(),background}),
      fetchImpl:(url, options) => net.fetch(url, options),
      onProgress:progress => {
        updateProgress=progress;
        const sender=getWindow()?.webContents || event?.sender;
        if (sender && !sender.isDestroyed()) sender.send('update-progress',progress);
      },
    }).then(() => {
      updateAnswer = {...updateAnswer, staged:true,prefetched:windows && background};
      return {ok:true};
    }).catch(error => {
      if (background && !updateDownloadController.signal.aborted) updateAnswer.downloadMessage=error.message;
      return {ok:false,message:error.message};
    }).then(result=>{
      updateTransfer=null;
      updateDownloadController=null;
      backgroundTransfer=false;
      updateProgress=undefined;
      notifyUpdateState();
      return {...updateSnapshot(),...result};
    });
    notifyUpdateState();
    return updateTransfer;
  }
  ipcMain.handle('update-download', (event)=>downloadUpdate(event));
  function cancelDownload() {
    updateDownloadController?.abort(Error('已取消下载。'));
  }
  ipcMain.handle('update-cancel-download', cancelDownload);

  async function openWindowsUpdate() {
    if (updateSwitching || updateTransfer || updateInFlight) return {ok:false, message:'软件更新操作正在进行'};
    updateSwitching = true;
    try {
      const channel = require('./core/windows-update');
      const directory = windowsUpdateDirectory();
      const fromCache=!!updateAnswer?.prefetched;
      if (!updateAnswer?.staged || !updateCandidate || !await channel.isStaged(updateCandidate,fromCache ? updateCache() : directory,fromCache)) {
        updateAnswer = {...updateAnswer, staged:false,prefetched:false};
        throw Error('更新文件缺失或校验失败，请重新下载');
      }
      const file = fromCache ? await channel.publish(updateCandidate,updateCache(),directory) : path.join(directory,updateCandidate.name);
      updateAnswer={...updateAnswer,prefetched:false};
      notifyUpdateState();
      if (updateAnswer.platform === 'windows-portable') shell.showItemInFolder(file);
      else {
        const error = await shell.openPath(file);
        if (error) throw Error(error);
      }
      return {ok:true};
    } catch (error) {
      return {ok:false, message:error.message};
    } finally { updateSwitching = false; }
  }
  async function switchAppImage(rollback) {
    if (updateSwitching || updateTransfer || updateInFlight) return {ok:false, message:'软件更新操作正在进行'};
    updateSwitching = true;
    let current, warning;
    try {
      current = currentAppImage();
      const channel = require('./core/appimage-update');
      if (rollback) {
        await channel.rollback(current);
      } else {
        if (!updateAnswer?.staged || !updateCandidate) throw Error('请先下载并校验 AppImage 更新');
        await channel.apply(updateCandidate, current, channel.stagedPath(updateCandidate, current));
      }
    } catch (error) {
      if (!error.appImageSwitched) {
        updateSwitching = false;
        if (error.code === 'INVALID_STAGED') updateAnswer = {...updateAnswer, staged:false};
        return {ok:false, message:error.message};
      }
      recordCrash('AppImage backup finalization', error);
      warning = uiText('正在重启，备份收尾将在下次启动时重试。', 'Restarting. Backup finalization will be retried on launch.');
    }
    // Keep the switch reserved during the interval before the old process exits.
    restart(current);
    return {ok:true, message:warning};
  }
  function installUpdate(rollback) {
    if (manualOnly) return {ok:false,message:previewMessage()};
    return exclusiveMutation(() => !rollback && updateAnswer?.platform?.startsWith('windows-')
      ? openWindowsUpdate() : switchAppImage(rollback));
  }
  ipcMain.handle('update-apply', () => installUpdate(false));
  ipcMain.handle('update-rollback', () => installUpdate(true));

  return {
    onQuit() {
      closing = true;
      cancelDownload();
    },
    onReset() {
      if (backgroundTransfer) cancelDownload();
      if (updateAnswer) delete updateAnswer.downloadMessage;
      notifyUpdateState();
    },
  };
};
