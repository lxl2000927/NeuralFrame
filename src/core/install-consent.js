'use strict';

const preview = require('./preview-fs');
const antiCheatWarning = require('../shared/anti-cheat-warning');

// Facts come exclusively from the selected executable and system detection.
// Settings-only writes retain the anti-cheat check but do not install a host.
async function inspect({dir, target, route, optiVersion}, {compatibility, guards, text}) {
  const detected = compatibility.antiCheatDetails(dir, target.path);
  const facts = {route, exe:target.path, api:target.api, bitness:target.bitness};
  if (detected.antiCheatWarning) facts.antiCheat = {components:detected.antiCheatComponents.slice().sort()};
  if (route === 'optiscaler' && optiVersion) {
    const gpu = await guards.gpuInfo();
    const devices = gpu?.length ? gpu.map(g=>[g.name,g.driver].filter(Boolean).join(' — ')).filter(Boolean).sort() : [];
    facts.opti = {
      version:optiVersion,
      devices:devices.length ? devices : [text('errOptiHardware')],
      warnings:[gpu?.length && !guards.gpuModelSupported(gpu) && text('optiCardOld'),
        gpu?.length && !guards.driverSupported(gpu) && text('optiDriverOld')].filter(Boolean),
      notes:['optiHint','optiBridgeHint','backendHint'].map(key=>text(key)),
    };
  }
  return facts;
}

async function confirm(dir, facts, {language, text, show}) {
  const {antiCheat,opti,exe} = facts;
  if (!antiCheat && !opti) return true;
  const options = antiCheat ? antiCheatWarning.dialogOptions(language,dir,exe) : {
    type:'warning', title:'OptiScaler DLSS-NR', message:text('optiConfirm'),
    buttons:[text('installOpti'),text('cancel')], defaultId:1, cancelId:1, noLink:true
  };
  if (opti) {
    options.detail = [options.detail, antiCheat && text('optiConfirm'), 'OptiScaler '+opti.version,
      ...opti.devices, ...opti.warnings, ...opti.notes].filter(Boolean).join('\n\n');
  }
  const {response} = await show(options);
  return response === (antiCheat ? 1 : 0);
}

async function review(input, deps) {
  const facts = await inspect(input,deps);
  const state = preview.active();
  if (state) state.installRisk = facts;
  else {
    const reviewed = preview.reviewedInstall();
    if (reviewed) {
      // Detect a last-moment risk or target change even after re-planning.
      if (JSON.stringify(facts)!==JSON.stringify(reviewed)) {
        throw Object.assign(Error('安装目标或风险提示已变化，请重新预览。'),{code:'errPreviewChanged'});
      }
    } else if (!await deps.confirm(input.dir,facts)) return {cancelled:true};
  }
  return {antiCheatAcknowledged:!!facts.antiCheat};
}

module.exports = {review, confirm};
