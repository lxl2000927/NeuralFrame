'use strict';

const { detectHardwareEnvironment } = require('./core/combined-manager');
const { selectHardwareProfile } = require('./core/hardware-profile');
const { createDisplayReader } = require('./core/display-info');
const neuralModels = require('./core/neural-models');
const { MFG_UNLOCKERS } = require('./core/mfg-manager');
const {createGamePreflight} = require('./core/game-preflight');
const {probeEnvironment} = require('./core/environment-preflight');

const settings = new Map([
  ['scheduling','ms-settings:display-advancedgraphics-default'],
  ['perApp','ms-settings:display-advancedgraphics'],
  ['vcRuntime','https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist/']
]);

module.exports = function registerHardwareIpc({ ipcMain, screen, shell, window, inspections, payloadRoot, userData }) {
  const currentDisplay = createDisplayReader(screen);
  const catalog = neuralModels.HARDWARE_PROFILES;
  const checks = createGamePreflight({display:() => currentDisplay(window())});
  ipcMain.handle('get-environment', (_event, refresh) => probeEnvironment({forceRefresh:refresh === true}));
  ipcMain.handle('game-preflight', (_event, id, selection) => checks.inspect(id, selection));
  ipcMain.handle('check-background-overlays', () => require('./core/overlay-evidence').checkBackgroundOverlays());
  ipcMain.handle('open-graphics-settings', async (_event, target) => {
    const uri = settings.get(target);
    if (!uri || (target !== 'vcRuntime' && process.platform !== 'win32'))
      return {ok:false, message:'当前系统不支持此设置入口。'};
    try {
      await shell.openExternal(uri);
      return {ok:true};
    } catch {
      return {ok:false, message:target === 'vcRuntime' ? '请在 Microsoft Learn 查看 Visual C++ 可再发行程序包。' :
        '请在 Windows 设置 → 系统 → 显示 → 图形中查看。'};
    }
  });

  ipcMain.handle('enhanced-hardware', async (_event, forceRefresh, includeDisplay) => {
    try {
      const refresh = forceRefresh === true;
      const [hardware, display] = await Promise.all([
        detectHardwareEnvironment(refresh),
        // Component compatibility only needs the GPU. DPI-aware monitor probing
        // launches PowerShell on Windows and must not delay that answer.
        includeDisplay === false ? null : currentDisplay(window(), refresh).catch(() => null)
      ]);
      if (refresh) inspections().setHardware(hardware);
      // The retired app-wide preset must not silently override automatic
      // hardware matching now that its settings control has been removed.
      const selection = selectHardwareProfile({ gpu: hardware.gpu });
      return {
        ok: true,
        hardwareProfile: selection.id,
        hardwareProfileSource: selection.source,
        hardwareProfiles: catalog,
        hardware: { ...hardware, display, activeProfile: selection.id, activeProfileInfo: catalog[selection.id] }
      };
    } catch (error) {
      return { ok: false, message: error.message };
    }
  });

  ipcMain.handle('enhanced-models', async (_event, requestedProfile) => {
    try {
      const { gpu } = await detectHardwareEnvironment();
      const { id } = selectHardwareProfile({ requestedProfile, gpu });
      const models = await inspections().run('models', null, {
        payloadDir: payloadRoot(), userDataDir: userData(), gpuName: gpu.name, hardwareProfile: id
      });
      return { ok: true, models, runtimeStacks: neuralModels.RUNTIME_STACKS, unlockers: MFG_UNLOCKERS,
        hardwareProfile: id, hardwareProfiles: catalog };
    } catch (error) {
      return { ok: false, message: error.message };
    }
  });
  return checks;
};
