'use strict';

// Pure, synchronous route/feature requirement evaluation against an EnvironmentSnapshot.
// Never mutates state, never triggers system probes, never hard-blocks on unknown data.
const path = require('node:path');
const { inspectVCRuntime } = require('./runtime-components');
const { gpuModelSupported, driverSupported } = require('./install-guards');
const {parseResolution, isHighResolution, isHighResLowVram, LOW_VRAM_THRESHOLD_MB} = require('../shared/display-budget');

const MIN_DLSSG_WINDOWS_BUILD = 19041;

function parseDriverNumber(driverVersion) {
  const match = /^(\d{3,4})\.(\d{1,2})$/.exec(String(driverVersion || '').trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number(match[2].padEnd(2, '0'));
}

function evaluateRequirements(context = {}, environment = null, deps = {}) {
  if (!context || typeof context !== 'object') return [];
  const kind = String(context.kind || '').trim();
  const route = String(context.route || '').trim();

  // Recovery, restore, rollback, and F7 performance monitor never inherit DLSS-G/graphics blocks.
  if (kind === 'restore' || kind === 'component-rollback' || route === 'hud') {
    return [];
  }

  const checks = [];
  const env = environment && typeof environment === 'object' ? environment : null;

  // 1. Explicit DLSS-G prerequisites (Windows Build >= 19041 and HAGS).
  if (context.requiresDlssG === true) {
    const build = env?.build;
    if (Number.isSafeInteger(build) && build > 0 && build < MIN_DLSSG_WINDOWS_BUILD) {
      checks.push({
        id: 'dlssg-windows-build',
        level: 'block',
        feature: 'DLSS-G',
        reason: `当前 Windows 版本为 Build ${build}，DLSS-G 帧生成需要 Windows 10 2004（Build 19041）或更高版本。`,
      });
    }

    const pref = env?.hags?.preference || 'unknown';
    const eff = env?.hags?.effective || 'unknown';
    if (eff === 'disabled' && pref !== 'enabled') {
      checks.push({
        id: 'dlssg-hags-disabled',
        level: 'block',
        feature: 'DLSS-G',
        reason: '当前系统已关闭硬件加速 GPU 计划（HAGS），DLSS-G 帧生成需要开启此项并重启电脑。',
        action: 'scheduling',
      });
    } else if ((eff === 'disabled' && pref === 'enabled') || (eff === 'enabled' && pref === 'disabled')) {
      checks.push({
        id: 'dlssg-hags-mismatch',
        level: 'warn',
        feature: 'DLSS-G',
        reason: '硬件加速 GPU 计划（HAGS）的注册表偏好与当前生效状态不一致，请在系统图形设置中核实并重启电脑。',
        action: 'scheduling',
      });
    } else if (eff === 'unknown' && pref === 'disabled') {
      checks.push({
        id: 'dlssg-hags-preference-disabled',
        level: 'warn',
        feature: 'DLSS-G',
        reason: '系统注册表显示硬件加速 GPU 计划（HAGS）偏好为关闭；DLSS-G 帧生成通常需要开启此项并重启电脑，请核实当前生效状态。',
        action: 'scheduling',
      });
    } else if (eff === 'unknown' && pref === 'enabled') {
      checks.push({
        id: 'dlssg-hags-preference-only',
        level: 'info',
        feature: 'DLSS-G',
        reason: '仅读取到硬件加速 GPU 计划（HAGS）的注册表开启偏好，未能确认当前实际生效状态；若帧生成未生效请在系统图形设置中核实。',
        action: 'scheduling',
      });
    } else if (eff === 'unknown' && pref === 'unknown') {
      checks.push({
        id: 'dlssg-hags-unknown',
        level: 'info',
        feature: 'DLSS-G',
        reason: '未能确认硬件加速 GPU 计划（HAGS）状态；若 DLSS-G 帧生成未生效，请在系统图形设置中核实。',
        action: 'scheduling',
      });
    }
  }

  // 2. VC++ runtime prerequisites (local-first, then SystemRoot; unreadable never hard-blocks).
  const vcProbe = deps.inspectVCRuntime || inspectVCRuntime;
  const systemRoot = Object.hasOwn(deps, 'systemRoot') ? deps.systemRoot : process.env.SystemRoot;

  const evaluateVcTarget = ({ idPrefix, feature, bitness, dir, extra = [] }) => {
    const hasDir = typeof dir === 'string' && dir.trim().length > 0;
    const report = vcProbe(bitness, hasDir ? dir : null, systemRoot, extra, deps);
    const archLabel = bitness === 32 ? 'x86（32 位）' : 'x64（64 位）';
    if (report.wrongBitness.length > 0) {
      checks.push({
        id: `${idPrefix}-wrong-bitness`,
        level: hasDir ? 'block' : 'warn',
        feature,
        reason: `检测到与 ${archLabel} 不匹配的 Visual C++ 运行库文件，组件将无法正常加载。`,
        action: 'vcRuntime',
        files: [...report.wrongBitness],
      });
    }
    if (report.missing.length > 0) {
      checks.push({
        id: `${idPrefix}-missing`,
        level: hasDir ? 'block' : 'warn',
        feature,
        reason: `缺少必需的 ${archLabel} Microsoft Visual C++ 运行库文件，请安装对应运行库后重试。`,
        action: 'vcRuntime',
        files: [...report.missing],
      });
    }
    if (report.unreadable.length > 0) {
      checks.push({
        id: `${idPrefix}-unreadable`,
        level: 'warn',
        feature,
        reason: `未能确认 ${archLabel} Visual C++ 运行库状态（系统目录不可读或缺少 SystemRoot），如启动异常请核实运行库。`,
        action: 'vcRuntime',
        files: [...report.unreadable],
      });
    }
  };

  if (context.requiresOptiScaler === true) {
    evaluateVcTarget({
      idPrefix: 'vc-optiscaler-x64',
      feature: 'OptiScaler',
      bitness: 64,
      dir: context.exeDir,
      extra: ['msvcp140_atomic_wait.dll'],
    });
  }

  if (context.requiresFeeder === true) {
    const bits = context.bitness === 32 ? 32 : context.bitness === 64 ? 64 : null;
    if (bits !== null) {
      evaluateVcTarget({
        idPrefix: `vc-feeder-${bits === 32 ? 'x86' : 'x64'}`,
        feature: 'Feeder',
        bitness: bits,
        dir: context.exeDir,
      });
    }
    if (bits === 32) {
      const helperDir = typeof context.helperDir === 'string' && context.helperDir.trim()
        ? context.helperDir
        : (typeof context.exeDir === 'string' && context.exeDir.trim() ? path.join(context.exeDir, 'host64') : null);
      evaluateVcTarget({
        idPrefix: 'vc-feeder-host64',
        feature: 'Feeder (host64)',
        bitness: 64,
        dir: helperDir,
      });
    }
  }

  // 3. Hybrid graphics advisory (never infers which GPU the game currently runs on).
  if (env?.hybridGraphics === true) {
    checks.push({
      id: 'hybrid-graphics',
      level: 'warn',
      feature: '多显卡',
      reason: '检测到独立显卡与核显共存；如游戏未运行在独显上或加载异常，请在 Windows 图形设置中为该游戏指定高性能 GPU。',
      action: 'perApp',
    });
  }

  // 4. Evidence-based driver baseline (reuse existing RTX 50 OptiScaler 616.56 rule only).
  if (context.requiresOptiScaler === true && typeof context.driverVersion === 'string' && context.driverVersion.trim()) {
    const driverNum = parseDriverNumber(context.driverVersion);
    // Never apply the selected card's driver to a second, different model.
    const candidates = (Array.isArray(env?.adapters) ? env.adapters : [])
      .filter(a => a?.kind === 'discrete' && /\b(?:NVIDIA|RTX|GTX)\b/i.test(a.name));
    const name = typeof context.gpuName === 'string' && context.gpuName.trim() || (candidates.length === 1 && candidates[0].name);
    const gpuRows = name && driverNum !== null ? [{name, driver:(driverNum / 100).toFixed(2)}] : [];
    if (gpuModelSupported(gpuRows) && !driverSupported(gpuRows)) {
      checks.push({
        id: 'driver-optiscaler-blackwell',
        level: 'warn',
        feature: 'OptiScaler',
        reason: `当前 NVIDIA 驱动（${context.driverVersion.trim()}）低于 RTX 50 OptiScaler 参考基线（616.56），可按实际运行情况决定是否升级驱动。`,
      });
    }
  }

  // 5. High-resolution display + <= 8 GiB VRAM candidate advisory (display != render resolution).
  const parsedResolution = parseResolution(context.resolution);
  const vramTotalMB = context.vramTotalMB;
  if (isHighResLowVram(parsedResolution, vramTotalMB)) {
    checks.push({
      id: 'vram-high-res-low-vram',
      level: 'warn',
      feature: '显存余量',
      reason: `当前显示器分辨率为 ${parsedResolution.width} × ${parsedResolution.height}，显存为 ${Math.round(vramTotalMB)} MiB（不超过 8 GiB）。显示器分辨率不代表游戏实际渲染分辨率，高分辨率下开启神经渲染或帧生成可能更容易显存紧张。`,
    });
  }

  return checks;
}

module.exports = {
  evaluateRequirements,
  parseResolution,
  isHighResolution,
  parseDriverNumber,
  MIN_DLSSG_WINDOWS_BUILD,
  LOW_VRAM_THRESHOLD_MB,
};
