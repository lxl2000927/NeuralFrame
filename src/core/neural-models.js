'use strict';
// 模块 A：最新 DLSS 5 神经渲染模型管理器 (Neural Rendering Manager)
// 负责识别 nvngx_dlssnr.dll、解析 CUDA Fatbin (0xBA55ED50) SM 架构、维护模型与 2026年10月运行时版本库、
// 校验 SHA-256 指纹、检测模型依赖、管理合法模型手动导入、执行版本切换、原版文件备份与一键回滚，并解析失败状态日志。

const fs = require('./preview-fs').fs;
const path = require('path');
const { resolvePayloadDir } = require('./payload-root');
const { RANKFTW_NR_SFV2, RANKFTW_NR_310916 } = require('./component-definitions');
const crypto = require('crypto');
const pe = require('./pe');
const journal = require('./file-journal');
const replaceFile = require('./replace-file');
const apply = require('./apply');
const { scanGame } = require('./scan');

// CUDA Fatbin 魔数头：0xBA55ED50 (小端序字节序列: 50 ED 55 BA 01 00 10 00)
const FATBIN_MAGIC = Buffer.from([0x50, 0xED, 0x55, 0xBA, 0x01, 0x00, 0x10, 0x00]);

// 缓存已扫描的 DLL 指纹与 CUDA Fatbin 架构信息，避免重复读取 165MB 大文件
const binaryInspectionCache = new Map();
const binaryContentCache = new Map();

// 三大硬件专属优化档位定义（笔记本 40 系保持原版黄金参数不动；新增 40 系桌面卡与 50 系桌面卡专属通道）
const HARDWARE_PROFILES = Object.freeze({
  rtx40_laptop: Object.freeze({
    id: 'rtx40_laptop',
    label: '💻 笔记本 40 系列 (默认黄金档)',
    shortLabel: '笔记本 40 系列',
    gpuSeries: 'RTX 40 Laptop',
    sm: '89',
    ngxArch: '0x190',
    vramBudgetMB: 8188,
    targetResolution: '1920x1080',
    nrResolutionScale: 0.75,
    nrHookPoint: 0,
    nrPasses: 1,
    nrMaxWorksets: 4,
    mfgStrategy: 'ada_laptop_safe',
    mfgLabel: '笔记本 40 系动态多帧生成黄金档 (Dynamic MFG + 原生输入模式 + Early DllMain)',
    nrLabel: '超分后 (NRHookPoint=0) + 75% 显存安全分辨率 (NRResolutionScale=0.75) + 边缘感知上采样 (Auto)',
    description: '专为 8GB 显存笔记本 RTX 40 系列调优：兼顾杀手3 (1工作集) 与 007/赛博朋克2077 (4工作集) 显存安全，杜绝 97% 显存溢出降速与过曝锐化。'
  }),
  rtx40_desktop: Object.freeze({
    id: 'rtx40_desktop',
    label: '🖥️ 40 系桌面卡 (满血画质 + 桌面低延迟补帧)',
    shortLabel: '40 系桌面卡',
    gpuSeries: 'RTX 40 Desktop',
    sm: '89',
    ngxArch: '0x190',
    vramBudgetMB: 16384,
    targetResolution: '2560x1440',
    nrResolutionScale: 1,
    nrHookPoint: 0,
    nrPasses: 1,
    nrMaxWorksets: 8,
    mfgStrategy: 'ada_desktop_ultra',
    mfgLabel: '40 系桌面卡高锐度低延迟补帧 (Dynamic MFG + V3 锐化 + Early DllMain 注入)',
    nrLabel: '100% Post-SR 满血全分辨率推理 (NRResolutionScale=1) + 8 工作集防卡顿缓冲 (40系桌面满血档)',
    description: '专为 RTX 4060Ti / 4070S / 4070Ti / 4080 / 4090D 台式机调优：启用 100% 完整分辨率、8 工作集大显存缓冲与桌面低延迟高锐度 MFG 补帧。'
  }),
  rtx50_desktop: Object.freeze({
    id: 'rtx50_desktop',
    label: '🚀 RTX 50 系列 (原生多帧生成控制)',
    shortLabel: 'RTX 50 系列',
    gpuSeries: 'RTX 50',
    sm: '120',
    ngxArch: '0x1B0',
    vramBudgetMB: 16384,
    targetResolution: '3840x2160',
    nrResolutionScale: 1,
    nrHookPoint: 0,
    nrPasses: 1,
    nrMaxWorksets: 8,
    mfgStrategy: 'blackwell_native',
    mfgLabel: 'RTX 50 原生多帧生成控制，无需解锁；实际倍率以游戏与运行库为准。',
    nrLabel: '100% 工作分辨率与 8 个工作集；模型需包含 sm_120，低显存设备可调整参数。',
    description: 'Blackwell 参考参数，不代表游戏已兼容或运行生效。RTX 50 原生支持多帧生成，应用时按实际显卡关闭 Ada 专用修补，保留倍率与动态模式控制。'
  })
});

// GPU 架构映射表：将显卡型号映射为 NVIDIA CUDA SM 架构编号与 NGX 硬件架构代号（兼容 Ti/S/D 连写及桌面/移动版识别）
function detectGpuArchitecture(gpuName) {
  const name = String(gpuName || '');
  const isLaptop = /\b(?:Laptop|Mobile|Max-Q|Notebook)\b/i.test(name);

  if (/(?:^|\b)RTX\s*50\d{2}/i.test(name) || /\bblackwell\b|\bGB20\d/i.test(name)) {
    return { family: 'Blackwell', code: 'blackwell', sm: '120', ngxArch: '0x1B0', series: 'RTX 50', isLaptop };
  }
  if (/(?:^|\b)RTX\s*40\d{2}/i.test(name) || /\bAda\b|\bL40|\bAD10\d/i.test(name)) {
    return {
      family: 'Ada Lovelace',
      code: 'ada',
      sm: '89',
      ngxArch: '0x190',
      series: 'RTX 40',
      isLaptop
    };
  }
  if (/(?:^|\b)RTX\s*30\d{2}/i.test(name) || /\bA\d000\b|\bGA10\d/i.test(name)) {
    return { family: 'Ampere', code: 'ampere', sm: '86', ngxArch: '0x170', series: 'RTX 30', isLaptop };
  }
  if (/(?:^|\b)RTX\s*20\d{2}/i.test(name) || /\bTITAN\s*RTX\b|\bTU10\d/i.test(name)) {
    return { family: 'Turing', code: 'turing', sm: '75', ngxArch: '0x160', series: 'RTX 20', isLaptop };
  }
  return { family: 'Unknown', code: 'unknown', sm: null, ngxArch: null, series: 'Unknown', isLaptop: false };
}

// 模型身份由文件 SHA-256 确定，目录名称和运行库版本不能作为独立模型的证据。
// 保留旧版重复选项的读取兼容性；只在用户应用时写入规范 ID。
const MODEL_ALIASES = Object.freeze({ '310.9.16-oct2026': '310.8.SF-v2' });
const normalizeModelId = id => Object.hasOwn(MODEL_ALIASES, id) ? MODEL_ALIASES[id] : id;
function isLegacyModel(model) {
  return ['legacy','legacy_blackwell','stock_blackwell'].includes(model?.role);
}
function matchesModelId(model, requestedId) {
  const id = normalizeModelId(requestedId);
  if (!id) return false;
  return id === (model.modelId || model.id) || (!!model.sha256 &&
    (id === `custom-${model.sha256.slice(0, 8)}` || id === `custom-${model.sha256.slice(0, 12)}`));
}
function findLocalModel(models, requestedId, expectedSha256) {
  return models.find(model => model.availableOnDisk && matchesModelId(model, requestedId) &&
    (!expectedSha256 || model.sha256 === expectedSha256));
}

function gameModelPaths(scan, exeDir, targetDir) {
  return new Set([path.join(targetDir,'nvngx_dlssnr.dll'), path.join(exeDir,'nvngx_dlssnr.dll'),
    ...(scan.dlssFiles || []).filter(file=>/^nvngx_dlssnr\.dll$/i.test(file.name)).map(file=>file.path)]);
}
function findGameModel(gameDir, scan, requestedId, expectedSha256, excludedPaths) {
  if (!scan.chosen || !requestedId) return null;
  const exeDir = path.dirname(scan.chosen.path);
  const targetDir = scan.chosen.bitness === 32 ? path.join(exeDir,'host64') : exeDir;
  for (const candidate of gameModelPaths(scan,exeDir,targetDir)) {
    if (excludedPaths?.has(path.resolve(candidate).toLowerCase())) continue;
    const file=journal.safePath(gameDir,path.relative(gameDir,candidate));
    if (!fs.existsSync(file)) continue;
    const model=inspectNeuralModelBinary(file);
    if (model.valid && matchesModelId(model,requestedId) && (!expectedSha256 || model.sha256 === expectedSha256))
      return {...model,id:model.modelId,availableOnDisk:true,installedSource:true};
  }
  return null;
}

const MODEL_DATABASE = Object.freeze([
  // catalogDate preserves the date listed by the Enhanced 2.3.0 catalog.
  // It is historical catalog metadata, not a verified release date or PE field.
  Object.freeze({
    id: '310.8.SF-v2',
    catalogDate: '2026-09-25',
    name: '310.8.SF-v2 · NeuralFrame',
    upstreamRepo: require('./runtime-catalog.json').packs.find(p=>p.id==='nr-3108').upstreams[0].name,
    role: 'latest_compatible',
    version: '310.8.0.0',
    sha256: '8270b350cd82de5ce89806872cdd6b6a9249b80836b91bbeb3573470744cc206',
    size: 165840496,
    architectures: Object.freeze(['75', '86', '89', '120']),
    smCounts: Object.freeze({ '75': 15, '86': 15, '89': 15, '120': 23 }),
    bundled: true,
    rtx40Status: 'verified',
    rtx40Badge: '架构匹配（需游戏验证）',
    sourceType: '随包内置 (Payload Bundled)',
    description: '随包模型的文件版本为 310.8.0.0，包含 sm_75/86/89/120 CUDA 模块。架构匹配不代表已在当前游戏中加载或生效。'
  }),
  Object.freeze({
    id: '310.8.SF-v2-rankftw',
    name: '310.8.SF-v2 · RankFTW',
    upstreamRepo: RANKFTW_NR_SFV2.repo,
    catalogDate: '2026-11-11',
    role: 'release',
    version: '310.8.2.0',
    sha256: RANKFTW_NR_SFV2.modelSha256,
    size: 165830144,
    architectures: Object.freeze(['75', '86', '89', '120']),
    smCounts: Object.freeze({ '75': 15, '86': 15, '89': 15, '120': 23 }),
    bundled: false,
    downloadId: RANKFTW_NR_SFV2.id,
    downloadSize: RANKFTW_NR_SFV2.size
  }),
  Object.freeze({
    id: '310.9.16',
    name: 'DLSS 5 NR 310.9.16.0 · RankFTW',
    catalogDate: '2026-10-16',
    version: '310.9.16.0',
    role: 'release',
    sha256: RANKFTW_NR_310916.modelSha256,
    size: 276162560,
    architectures: Object.freeze(['75', '86', '89', '120']),
    smCounts: Object.freeze({ '75': 15, '86': 15, '89': 15, '120': 29 }),
    bundled: false,
    sourceType: RANKFTW_NR_310916.repo,
    downloadId: RANKFTW_NR_310916.id,
    downloadSize: RANKFTW_NR_310916.size
  }),
  Object.freeze({
    id: '310.8.0-RTX40',
    catalogDate: '2026-09-17',
    name: 'DLSS 5 NR 310.8.0-RTX40 (Early Ada Lovelace Port)',
    role: 'legacy',
    version: '310.8.0.0',
    sha256: 'd2f76227f5bfaa1ff6fa2b7137b4b7561782235c04ce979873d7c3f01173b3a6',
    size: 165840496,
    architectures: Object.freeze(['89', '120']),
    smCounts: Object.freeze({ '89': 15, '120': 23 }),
    bundled: false,
    rtx40Status: 'experimental',
    rtx40Badge: '实验性支持',
    sourceType: '社区早期构建 (支持手动导入)',
    description: '早期针对 RTX 40 (sm_89) 移植的旧版神经渲染模型，已被包含完整多架构核函数的 310.8.SF-v2 取代，可作为 Legacy Model 手动导入切换。'
  }),
  Object.freeze({
    id: '310.8.SF',
    catalogDate: '2026-09-19',
    name: 'DLSS 5 NR 310.8.SF (ShortFuse v1 Multi-Arch)',
    role: 'legacy',
    version: '310.8.0.0',
    sha256: 'fb17b72bfdd92f7b1db91097d7f9f5d787344d399c70f642ceeb0427f8c66dc9',
    size: 165840496,
    architectures: Object.freeze(['75', '86', '89', '120']),
    smCounts: Object.freeze({ '75': 15, '86': 15, '89': 15, '120': 23 }),
    bundled: false,
    rtx40Status: 'experimental',
    rtx40Badge: '实验性支持',
    sourceType: '社区旧版构建 (支持手动导入)',
    description: 'ShortFuse v1 多架构神经渲染模型，支持 sm_75/86/89/120，属于 310.8.SF-v2 的前代 Legacy 模型。'
  }),
  Object.freeze({
    id: '310.8.Lecram',
    catalogDate: '2026-09-24',
    name: 'DLSS 5 NR 310.8.Lecram (Blackwell sm_120 Only)',
    role: 'legacy_blackwell',
    version: '310.8.0.0',
    sha256: 'a9095b37ccba8447bd8d9db1b82bf7eb17c2f342ff977e0807474e538101c227',
    size: 127702688,
    architectures: Object.freeze(['120']),
    smCounts: Object.freeze({ '120': 23 }),
    bundled: false,
    rtx40Status: 'incompatible',
    rtx40Badge: '不兼容',
    sourceType: '社区构建 (仅 RTX 50)',
    description: '仅包含 sm_120 (RTX 50 Blackwell) CUDA Fatbin 核函数，在 RTX 4070 Laptop 上运行会触发 feature 18 create failed with 0xbad00001。'
  }),
  Object.freeze({
    id: '310.8.0-stock',
    catalogDate: '2026-09-10',
    name: 'DLSS 5 NR 310.8.0 Official Stock (Blackwell sm_120 Only)',
    role: 'stock_blackwell',
    version: '310.8.0.0',
    sha256: null,
    size: 127702688,
    architectures: Object.freeze(['120']),
    smCounts: Object.freeze({ '120': 23 }),
    bundled: false,
    rtx40Status: 'incompatible',
    rtx40Badge: '不兼容',
    sourceType: 'NVIDIA 2026-09 首发原厂构建 (仅 RTX 50)',
    description: 'NVIDIA 2026年9月首发原厂 FP8 神经渲染模型，仅包含 sm_120 (RTX 50 Blackwell)，不支持 RTX 40 系列。'
  })
]);

// 可选的 NGX / Streamline / Feeder 运行时组件栈
const RUNTIME_STACKS = Object.freeze([
  Object.freeze({
    id: 'baseline-310.9.1',
    name: 'DLSS 310.9.1 + Streamline 2.13.0 + Feeder 1.17.0 (基准组件组合)',
    dlssVersion: '310.9.1.0',
    dlssgVersion: '310.9.1.0',
    streamlineVersion: '2.13.0.0',
    feederVersion: '1.17.0',
    renodxVersion: '8.5.0-rc10',
    status: 'verified',
    badge: '已验证可用',
    description: 'v2.2.9 基准验证运行时栈，配备升级版 RenoDX DLSS 5 (v8.5.0-rc10)，与内置 F8 游戏内嵌面板 (Overlay) 二进制指纹完全匹配。'
  }),
  Object.freeze({
    id: 'oct2026-310.9.16',
    name: 'DLSS 310.9.16 + Streamline 2.14.16.0 + Feeder 1.19.0 (可选组件组合)',
    dlssVersion: '310.9.16.0',
    dlssgVersion: '310.9.16.0',
    streamlineVersion: '2.14.16.0',
    feederVersion: '1.19.0',
    renodxVersion: '8.5.0-rc10',
    status: 'experimental',
    badge: '实验性支持',
    description: '此组合使用 310.9.16.0 版 NGX 运行库。神经渲染模型可在模型库中独立选择。'
  })
]);

// 扫描二进制缓冲区中的 CUDA Fatbin (0xBA55ED50) 容器，提取内嵌的 SM 架构与核函数计数
function scanBufferArchitectures(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 64) {
    return { architectures: [], smCounts: {}, containerCount: 0 };
  }
  const smCounts = {};
  let containerCount = 0;
  let pos = 0;
  while ((pos = buf.indexOf(FATBIN_MAGIC, pos)) !== -1) {
    if (pos + 16 > buf.length) break;
    const totalSize = Number(buf.readBigUInt64LE(pos + 8));
    if (totalSize > 0 && totalSize < 64 * 1024 * 1024 && pos + 16 + totalSize <= buf.length) {
      containerCount++;
      let cur = pos + 16;
      const end = pos + 16 + totalSize;
      while (cur + 64 <= end) {
        const kind = buf.readUInt16LE(cur);
        const hdrSize = buf.readUInt32LE(cur + 4);
        const payloadSize = Number(buf.readBigUInt64LE(cur + 8));
        const sm = buf.readUInt32LE(cur + 28);
        if ((kind === 1 || kind === 2) && hdrSize >= 64 && payloadSize > 0 && cur + hdrSize + payloadSize <= end) {
          const key = String(sm);
          smCounts[key] = (smCounts[key] || 0) + 1;
          cur += hdrSize + payloadSize;
        } else {
          break;
        }
      }
    }
    pos += 8;
  }
  const architectures = Object.keys(smCounts).sort((a, b) => Number(a) - Number(b));
  return { architectures, smCounts, containerCount };
}

// 识别 NGX DLL 的真实功能类型，严格防止将 DLSS SR / RR / FG 误认为 DLSS 5 神经渲染模型
function identifyNgxBuffer(buf, filePath = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 1024) {
    return { validPe: false, kind: 'invalid', reason: '文件过小或无法读取' };
  }
  // 检查 MZ 与 PE 签名
  if (buf[0] !== 0x4D || buf[1] !== 0x5A) {
    return { validPe: false, kind: 'not_pe', reason: '不是有效的 Windows PE 二进制文件' };
  }
  const hasAscii = (str) => buf.includes(Buffer.from(str, 'latin1'));
  const hasUtf16 = (str) => buf.includes(Buffer.from(str, 'utf16le'));
  const hasMarker = (str) => hasAscii(str) || hasUtf16(str);

  // 检查是否包含 DLSS 5 神经渲染特有的内部符号与 PDB 标识
  const hasDlssNrPdb = hasAscii('nvngx_dlssnr.pdb');
  const hasDlssNrCallbacks = hasAscii('DLSSNRGetStatsCallback') || hasAscii('DLSSNRComputeScalingRatioCallback');
  // 检查是否为传统 Super Resolution、Ray Reconstruction 或 Frame Generation
  // Callback symbols already distinguish NR. Avoid searching the entire model
  // for every absent fallback marker; keep SR/RR/FG precedence without them.
  if (!hasDlssNrCallbacks && hasAscii('nvngx_dlss.pdb')) {
    return {
      validPe: true,
      kind: 'dlss_sr',
      isNeuralRendering: false,
      reason: '该文件实际为传统 DLSS Super Resolution (nvngx_dlss.dll)，而非 DLSS 5 神经渲染模型'
    };
  }
  if (!hasDlssNrCallbacks && hasAscii('nvngx_dlssd.pdb')) {
    return {
      validPe: true,
      kind: 'dlss_rr',
      isNeuralRendering: false,
      reason: '该文件实际为 DLSS Ray Reconstruction 光线重建 (nvngx_dlssd.dll)，而非 DLSS 5 神经渲染模型'
    };
  }
  if (!hasDlssNrCallbacks && hasAscii('nvngx_dlssg.pdb')) {
    return {
      validPe: true,
      kind: 'dlss_fg',
      isNeuralRendering: false,
      reason: '该文件实际为 DLSS Frame Generation 帧生成 (nvngx_dlssg.dll)，而非 DLSS 5 神经渲染模型'
    };
  }

  if (hasDlssNrPdb || hasDlssNrCallbacks || hasAscii('source/features/dlssnr/') || hasMarker('NVSDK_NGX_D3D12_DLSSNR') || hasMarker('dlssnr')) {
    return {
      validPe: true,
      kind: 'dlss_nr',
      isNeuralRendering: true,
      hasDlssNrPdb,
      hasDlssNrCallbacks,
      reason: null
    };
  }

  return {
    validPe: true,
    kind: 'unknown_dll',
    isNeuralRendering: false,
    reason: `未检测到 NVIDIA NGX DLSS 5 Neural Rendering (Feature 18 / dlssnr) 内部特征符号: ${path.basename(filePath || '')}`
  };
}

// 扫描并验证单个 DLL 文件的完整特征（带文件状态缓存）
function inspectNeuralModelBinary(filePath, { fresh = false } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { exists: false, valid: false, reason: '文件不存在' };
  }
  if (!stat.isFile()) return { exists: false, valid: false, reason: '路径不是普通文件' };

  const cacheKey = path.resolve(filePath).toLowerCase();
  const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
  // Preview writes can produce different virtual files with equal sizes and
  // zero timestamps. A cached identity is only reusable for a real file.
  const cacheable = stat.ino !== undefined;
  const cached = cacheable && binaryInspectionCache.get(cacheKey);
  if (!fresh && cached && cached.stamp === stamp) return cached.result;

  const bitness = pe.getBitness(filePath, { dllOnly: true });
  const version = pe.getFileVersion(filePath);
  let buf;
  try {
    buf = fs.readFileSync(filePath);
  } catch (err) {
    return { exists: true, valid: false, reason: `读取失败: ${err.message}` };
  }

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  // Runtime views and the component library can contain identical DLL copies.
  // Every file is still hashed; only repeat parsing of identical bytes is skipped.
  const identical = binaryContentCache.get(sha256);
  if (identical) {
    const result = {...identical, filePath:path.resolve(filePath), fileName:path.basename(filePath)};
    if (cacheable) binaryInspectionCache.set(cacheKey, {stamp,result});
    return result;
  }
  const identity = identifyNgxBuffer(buf, filePath);
  const fatbin = identity.isNeuralRendering
    ? scanBufferArchitectures(buf)
    : { architectures: [], smCounts: {}, containerCount: 0 };

  const knownModel = MODEL_DATABASE.find((m) => m.sha256 && m.sha256 === sha256) || null;
  const valid = Boolean(
    bitness === 64 &&
    identity.isNeuralRendering &&
    fatbin.architectures.length > 0
  );

  let reason = identity.reason;
  if (!reason && bitness !== 64) {
    reason = 'DLSS 5 神经渲染运行时需要 x64 DLL。';
  }
  if (!reason && fatbin.architectures.length === 0) {
    reason = 'DLL 内部未检测到有效的 CUDA Fatbin (0xBA55ED50) 神经网络核函数容器';
  }

  const result = {
    exists: true,
    valid,
    filePath: path.resolve(filePath),
    fileName: path.basename(filePath),
    size: stat.size,
    bitness,
    version: version || '0.0.0.0',
    sha256,
    kind: identity.kind,
    isNeuralRendering: identity.isNeuralRendering,
    architectures: fatbin.architectures,
    smCounts: fatbin.smCounts,
    containerCount: fatbin.containerCount,
    modelId: knownModel ? knownModel.id : (valid ? `custom-${sha256.slice(0, 12)}` : null),
    modelName: knownModel ? knownModel.name : (valid ? `自定义 DLSS 5 NR (${version || '版本未知'})` : null),
    knownModel,
    reason
  };

  if (cacheable) binaryInspectionCache.set(cacheKey, { stamp, result });
  if (valid) {
    binaryContentCache.set(sha256, result);
    if (binaryContentCache.size > 16) binaryContentCache.delete(binaryContentCache.keys().next().value);
  }
  return result;
}

// 评估模型与当前 GPU 及所选硬件档位的兼容性状态，返回明确的徽章与解释
function modelDownloadFor(id, expectedSha256, gpuName) {
  const model = MODEL_DATABASE.find(entry => entry.id === normalizeModelId(id) && entry.downloadId);
  if (!model || (expectedSha256 && expectedSha256 !== model.sha256)) return null;
  const gpu = evaluateModelGpuCompatibility(model, gpuName);
  if (!gpu.compatible) throw Object.assign(new Error(gpu.reason), {code:'errModelGpuIncompatible'});
  return model;
}

function evaluateModelGpuCompatibility(modelOrInspection, gpuName = '') {
  const gpu = detectGpuArchitecture(gpuName);
  const archs = Array.isArray(modelOrInspection?.architectures) ? modelOrInspection.architectures : [];
  const sha256 = modelOrInspection?.sha256 || null;

  if (!gpu.sm) {
    return {
      compatible: false,
      status: 'untested',
      badge: '尚未测试',
      gpu,
      reason: gpuName ? `未能识别当前显卡 (${gpuName}) 的 CUDA SM 架构代号` : '未检测到显卡，无法判断模型兼容性。'
    };
  }

  const hasSm = archs.includes(gpu.sm);
  if (!hasSm) {
    return {
      compatible: false,
      status: 'incompatible',
      badge: '不兼容',
      gpu,
      reason: `该模型仅包含 [sm_${archs.join(', sm_') || '无'}] 架构核函数，缺少当前显卡 ${gpuName} 所需的 ${gpu.family} (sm_${gpu.sm}) 核函数；强行加载会触发 NGX Feature 18 创建失败 (0xbad00001)。`
    };
  }

  // 如果包含当前 GPU 的 SM 架构
  if (sha256 === MODEL_DATABASE[0].sha256) {
    return {
      compatible: true,
      status: 'verified',
      badge: '架构匹配（需游戏验证）',
      gpu,
      reason: `已匹配内置文件哈希与 sm_${gpu.sm} (${gpu.family}) CUDA 架构；这只是文件检查，实际加载与画质需在游戏中验证。`
    };
  }

  return {
    compatible: true,
    status: 'experimental',
    badge: '实验性支持',
    gpu,
    reason: `模型包含 sm_${gpu.sm} (${gpu.family}) CUDA Fatbin 核函数，与 ${gpuName} 架构匹配；实际运行效果尚需验证。`
  };
}

// 获取用户自定义导入的模型存储目录与索引文件
function customModelsRoot(userDataDir) {
  return path.join(path.resolve(userDataDir), 'neural-models');
}

// 写入前必须读取完整索引，不能把暂时离线的模型或读取失败当作空记录。
function readCustomModelsIndex(userDataDir) {
  const indexFile = path.join(customModelsRoot(userDataDir), 'index.json');
  let contents;
  try { contents = fs.readFileSync(indexFile, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  try {
    const rows = JSON.parse(contents.replace(/^\uFEFF/, ''));
    if (!Array.isArray(rows)) throw new SyntaxError('模型索引应为数组');
    return rows;
  } catch (cause) {
    throw Object.assign(new Error('neural-models/index.json 格式损坏，请修复后再导入。', {cause}), {code:'errProfileCorrupt'});
  }
}

function visibleCustomModels(userDataDir) {
  if (!userDataDir) return [];
  try { return readCustomModelsIndex(userDataDir).filter(row => typeof row?.filePath === 'string' && row.filePath); }
  catch { return []; }
}

// 列出所有已知与可用的 DLSS 5 神经渲染模型（合并内置 payload、持久化缓存、数据库条目与用户合法导入的模型）
function listNeuralModels({ payloadDir, userDataDir, gpuName = '', hardwareProfile = null } = {}) {
  const effectivePayloadDir = resolvePayloadDir(payloadDir);
  const persistentBundledPath = userDataDir
    ? path.join(customModelsRoot(userDataDir), 'bundled-310.8.SF-v2.dll')
    : null;
  const candidateBundledPaths = [
    effectivePayloadDir ? path.join(effectivePayloadDir, 'streamline', 'nvngx_dlssnr.dll') : null,
    persistentBundledPath
  ].filter(Boolean);

  let bundledInspection = null;
  for (const cand of candidateBundledPaths) {
    if (fs.existsSync(cand)) {
      const check = inspectNeuralModelBinary(cand);
      if (check?.valid && (cand !== persistentBundledPath || check.sha256 === MODEL_DATABASE[0].sha256)) {
        bundledInspection = check;
        break;
      }
    }
  }

  // 索引只提供用户备注；版本、身份、可用性均重新读取文件（带状态缓存）。
  const localSources = [];
  if (bundledInspection) localSources.push({ ...bundledInspection, sourceType: '配套版本 / 本地缓存', bundled: true });
  for (const row of visibleCustomModels(userDataDir)) {
    const info = inspectNeuralModelBinary(row.filePath);
    if (!info.valid || localSources.some(m => m.sha256 === info.sha256)) continue;
    localSources.push({ ...info, name: row.name, notes: row.notes, importedAt: row.importedAt, sourceType: '用户手动导入', bundled: false });
  }
  // The unified library is the persistent source for independently downloaded models.
  if(userDataDir){
    const library=new (require('./component-library').ComponentLibrary)(userDataDir);
    for(const p of library.catalog().packages.filter(p=>p.component==='dlss-nr')){
      const expected = p.files.find(f=>f.rel==='nvngx_dlssnr.dll')?.sha256;
      // An already verified source supplies this identity. Reading an identical
      // catalog copy cannot add a model; applying that package still verifies it.
      if (localSources.some(m=>m.sha256===expected)) continue;
      const file=require('./component-library').safe(library.directory(p),'nvngx_dlssnr.dll');
      const info=inspectNeuralModelBinary(file);
      if(info.valid&&info.sha256===expected&&!localSources.some(m=>m.sha256===info.sha256))localSources.push({...info,sourceType:'统一组件库',bundled:false});
    }
  }
  const asLocalModel = (info, entry = {}) => {
    const compat = evaluateModelGpuCompatibility(info, gpuName);
    return {
      ...entry,
      id: info.modelId,
      // 旧版自定义 ID 用 8 位哈希，导入记录用 12 位；两种形式均可读取。
      aliases: [`custom-${info.sha256.slice(0, 8)}`, `custom-${info.sha256.slice(0, 12)}`],
      name: entry.upstreamRepo ? entry.name : info.name || entry.name || info.modelName,
      role: entry.role || 'custom',
      version: info.version,
      sha256: info.sha256,
      size: info.size,
      architectures: info.architectures,
      smCounts: info.smCounts,
      bundled: info.bundled,
      availableOnDisk: true,
      filePath: info.filePath,
      sourceType: info.sourceType,
      importedAt: info.importedAt || null,
      description: info.notes || entry.description || '已读取本地文件；性能和游戏兼容性需实测。',
      compatStatus: compat.status,
      compatBadge: compat.badge,
      compatReason: compat.reason
    };
  };
  const models = MODEL_DATABASE.map(entry => {
    const local = localSources.find(info => entry.sha256 && info.sha256 === entry.sha256);
    if (local) return asLocalModel(local, entry);
    const bundledDownload = entry.id === '310.8.SF-v2';
    const downloadable = bundledDownload || !!entry.downloadId;
    return { ...entry, availableOnDisk: false, filePath: null, downloadable,
      downloadSize:bundledDownload ? require('./runtime-catalog.json').packs.find(p=>p.id==='nr-3108').size : entry.downloadSize || 0,
      compatStatus: 'untested', compatBadge: '未导入',
      compatReason: downloadable ? '下载入库后可查看本地 DLL 的架构校验结果。' : '仅为历史目录记录；本地无匹配文件，未进行二进制校验。' };
  });
  for (const info of localSources) {
    if (!models.some(m => m.sha256 === info.sha256)) models.push(asLocalModel(info));
  }

  return models;
}

// 合法来源的模型手动导入：执行严格的二进制 PE、NGX 符号与 CUDA Fatbin 校验
function importNeuralModel(sourceFilePath, userDataDir, meta = {}) {
  if (!sourceFilePath || !fs.existsSync(sourceFilePath)) {
    throw Object.assign(new Error('未找到指定的模型文件'), { code: 'errModelFileNotFound' });
  }
  const info = inspectNeuralModelBinary(sourceFilePath, {fresh:true});
  if (!info.valid) {
    throw Object.assign(new Error(info.reason || '无效的 DLSS 5 神经渲染模型文件'), {
      code: info.kind === 'dlss_sr' || info.kind === 'dlss_rr' || info.kind === 'dlss_fg'
        ? 'errNotNeuralRenderingModel'
        : 'errInvalidNeuralModel',
      details: info
    });
  }

  if (meta.expectedModelId && info.knownModel?.id !== normalizeModelId(meta.expectedModelId)) {
    throw Object.assign(new Error(`所选 DLL 与 ${meta.expectedModelId} 的目录指纹不符。如需导入这个文件，请在「组件库 → 导入」中按实际版本入库。`), {
      code: 'errModelFingerprintMismatch'
    });
  }
  const id = info.knownModel ? info.knownModel.id : (`custom-${info.sha256.slice(0, 12)}`);
  const rows = readCustomModelsIndex(userDataDir);
  const previous = rows.find(row => row?.sha256 === info.sha256);
  const root = customModelsRoot(userDataDir);
  const targetDir = path.join(root, info.sha256.slice(0, 16));
  fs.mkdirSync(targetDir, { recursive: true });
  const targetFile = path.join(targetDir, 'nvngx_dlssnr.dll');
  fs.copyFileSync(sourceFilePath, targetFile);

  const record = {
    ...previous,
    id,
    modelId: id,
    name: (meta.name || '').trim() || previous?.name || info.modelName,
    notes: (meta.notes || '').trim() || previous?.notes || null,
    version: info.version,
    size: info.size,
    sha256: info.sha256,
    architectures: info.architectures,
    smCounts: info.smCounts,
    filePath: targetFile,
    importedAt: new Date().toISOString()
  };
  const existing = rows.filter(row => row?.sha256 !== info.sha256);
  existing.push(record);
  require('./atomic-json-sync')(fs, path.join(root, 'index.json'), existing, {space:2, flush:true});
  return record;
}

// 解析游戏目录中的神经渲染运行时日志，提取成功状态或失败错误码（如 0xbad00001）
function parseNeuralRuntimeLogs(gameDir, exeDir) {
  const dirs = [...new Set([exeDir, gameDir, exeDir ? path.join(exeDir, 'host64') : null].filter(Boolean))];
  const logFiles = ['ReShade.log', 'dlss5-feed.log', 'dlss5-feed-host.log', 'OptiScaler.log'];
  const errors = [];
  let initialized = false;
  let evaluatedFrames = false;
  let loadedDllPath = null;

  for (const d of dirs) {
    for (const name of logFiles) {
      const full = path.join(d, name);
      if (!fs.existsSync(full)) continue;
      let text = '';
      try {
        const size = fs.statSync(full).size;
        const fd = fs.openSync(full, 'r');
        const readLen = Math.min(size, 256 * 1024);
        const buf = Buffer.alloc(readLen);
        fs.readSync(fd, buf, 0, readLen, Math.max(0, size - readLen));
        fs.closeSync(fd);
        text = buf.toString('utf8');
      } catch {
        continue;
      }

      if (/feature\s*18\s*create\s*failed\s*with\s*0xbad00001/i.test(text) || /0xbad00001/i.test(text)) {
        errors.push({
          file: path.relative(gameDir, full),
          code: '0xBAD00001 (NVSDK_NGX_Result_FAIL_FeatureNotSupported)',
          message: 'NGX Feature 18 (DLSS 5 神经渲染) 初始化失败：当前模型的 CUDA Fatbin 不支持该显卡架构或被驱动拦截。'
        });
      }
      if (/Failed to load nvngx_dlssnr\.dll/i.test(text) || /errNoNeuralRuntime/i.test(text)) {
        errors.push({
          file: path.relative(gameDir, full),
          code: 'DLL_LOAD_FAILED',
          message: '消费者插件未能加载 nvngx_dlssnr.dll。'
        });
      }
      if (/DLSSNR.*initialized|Neural Rendering.*active|CreateFeature.*18.*succeeded|dlss5-feed.*connected|NR runtime loaded|NR-VERDICT.*state=ENGAGED/i.test(text)) {
        initialized = true;
      }
      if (/EvaluateFeature.*18|dlss5-feed.*frame\s+\d+|DLSSNR.*Evaluate|NR-VERDICT.*evals=[1-9]\d*/i.test(text)) {
        evaluatedFrames = true;
      }
      const matchPath = text.match(/([A-Za-z]:\\[^\r\n"]*?nvngx_dlssnr\.dll)/i);
      if (matchPath) loadedDllPath = matchPath[1];
    }
  }

  return {
    initialized,
    evaluatedFrames,
    loadedDllPath,
    hasErrors: errors.length > 0,
    errors
  };
}

function hasNeuralAddon(dir, name) {
  const file = path.join(dir,name);
  return pe.getBitness(file,{dllOnly:true}) === (name.endsWith('32') ? 32 : 64) &&
    pe.hasExports(file,['NAME','DESCRIPTION'],name);
}

// 检查指定游戏目录的 DLSS 5 神经渲染完整状态、模型版本、依赖项与 GPU 兼容性
async function inspectGameNeuralStatus(gameDir, {
  payloadDir,
  userDataDir,
  gpuName = '',
  hardwareProfile = 'rtx40_laptop',
  scanResult
} = {}) {
  const effectivePayloadDir = resolvePayloadDir(payloadDir);
  const scan = scanResult || await scanGame(gameDir);
  const exePath = scan.chosen ? scan.chosen.path : null;
  const exeDir = exePath ? path.dirname(exePath) : gameDir;
  const bitness = scan.chosen ? scan.chosen.bitness : 64;
  const targetDir = bitness === 32 ? path.join(exeDir, 'host64') : exeDir;
  const profileInfo = HARDWARE_PROFILES[hardwareProfile] || HARDWARE_PROFILES.rtx40_laptop;

  const activeNrPath = [...gameModelPaths(scan,exeDir,targetDir)].find(p => fs.existsSync(p)) || null;
  const activeModelInfo = activeNrPath ? inspectNeuralModelBinary(activeNrPath) : null;

  // 检查关联的 nvngx_dlss.dll 与消费者插件依赖
  const dlssSrPath = [
    path.join(targetDir, 'nvngx_dlss.dll'),
    path.join(exeDir, 'nvngx_dlss.dll'),
    ...(scan.primaryDlss ? [scan.primaryDlss.path] : [])
  ].find((p) => p && pe.getBitness(p, {dllOnly:true}) === 64 && pe.matchesNvidiaFeature(p, 'sr')) || null;
  const dlssSrVersion = dlssSrPath ? pe.getFileVersion(dlssSrPath) : null;

  const renderAddons = ['renodx-dlss5.addon64', 'renodx-dlss.addon64'].filter(name => hasNeuralAddon(targetDir,name));
  const consumerAddons = [...renderAddons];
  const feederAddon = 'dlss5-feed.addon' + bitness;
  const hasFeeder = hasNeuralAddon(exeDir,feederAddon);
  if (hasFeeder) consumerAddons.push(feederAddon);
  const selectedRoute = exePath && scan.install?.exe && path.relative(path.resolve(gameDir,scan.install.exe),exePath) === ''
    ? scan.install.route : null;
  const optiInstalled = selectedRoute === 'optiscaler' && Boolean(scan.install.optiscaler?.installed);
  const needsFeeder = bitness === 32 || selectedRoute === 'feeder';
  const bridge = path.join(targetDir,'dlss5-feed-host64.exe');
  const hasBridge = bitness !== 32 || (pe.getBitness(bridge,{exeOnly:true}) === 64 &&
    pe.findMarkers(bridge,['dlss5-feed-host.log','pipe\\dlss5-feed.']).size === 2);
  const hasRenderer = renderAddons.length > 0 && (!needsFeeder || (hasFeeder && hasBridge));
  const wuwa = require('./wuthering-waves');
  const proxy = exePath && wuwa.gameRoot(gameDir, exePath) && wuwa.inspectProxy(exeDir,undefined,userDataDir);
  if (proxy) consumerAddons.push('version.dll');

  const dependencies = {
    hasNeuralDll: Boolean(activeModelInfo && activeModelInfo.valid),
    hasDlssSrDll: Boolean(dlssSrPath),
    hasFeeder,
    feederFileVersion: hasFeeder ? pe.getFileVersion(path.join(exeDir, feederAddon)) : null,
    dlssSrVersion,
    hasConsumer: selectedRoute === 'optiscaler' ? optiInstalled : Boolean(hasRenderer || proxy),
    consumerAddons,
    optiInstalled,
    reshadeInstalled: Boolean(scan.reshade && scan.reshade.installed),
    missing: []
  };
  if (!dependencies.hasNeuralDll) dependencies.missing.push('nvngx_dlssnr.dll');
  if (!dependencies.hasDlssSrDll && !(optiInstalled && scan.chosen?.hasNativeUpscaler)) dependencies.missing.push('nvngx_dlss.dll');
  if (!dependencies.hasConsumer) dependencies.missing.push('RenoDX / Feeder / OptiScaler 神经渲染消费者组件');

  const gpuCompat = activeModelInfo && activeModelInfo.valid
    ? evaluateModelGpuCompatibility(activeModelInfo, gpuName)
    : evaluateModelGpuCompatibility(MODEL_DATABASE[0], gpuName);

  const logs = parseNeuralRuntimeLogs(gameDir, exeDir);
  const availableModels = listNeuralModels({ payloadDir: effectivePayloadDir, userDataDir, gpuName, hardwareProfile });
  const compatibleModels = availableModels.filter(m => m.availableOnDisk && ['verified', 'experimental'].includes(m.compatStatus));
  const latestCompatible = compatibleModels.find(m => m.role === 'latest_compatible') || compatibleModels[0] || null;

  // 读取 manifest 中上次记录的神经渲染模式或模型 ID
  let manifestNr = null;
  try {
    const mfPath = path.join(apply.backupRoot(gameDir), 'manifest.json');
    if (fs.existsSync(mfPath)) {
      const manifest = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
      const appliesToTarget = manifest?.game?.exe ? exePath && path.relative(path.resolve(gameDir, manifest.game.exe), exePath) === ''
        : scan.exeCandidates?.length === 1;
      if (appliesToTarget) {
        manifestNr = manifest.neuralRendering || null;
      }
    }
  } catch {}

  // 确定当前模式：Off / Legacy Model / Latest Compatible Model
  let mode = 'off';
  const optiIni = path.join(exeDir, 'OptiScaler.ini');
  const config = require('./feeder-config');
  const optiEnabled = optiInstalled && /^true$/i.test(config.getIni(config.readText(optiIni), 'DlssNr', 'Enabled'));
  const renderIni = hasRenderer ? config.readText(path.join(targetDir,'ReShade.ini')) : '';
  const feederIni = needsFeeder && hasRenderer && exeDir !== targetDir ? config.readText(path.join(exeDir,'ReShade.ini')) : renderIni;
  const rendererEnabled = hasRenderer && renderAddons.some(name => config.enableAddons(renderIni,[name]) === renderIni) &&
    (!needsFeeder || config.enableAddons(feederIni,[feederAddon]) === feederIni);
  if (activeModelInfo?.valid && (proxy ? proxy.nr : selectedRoute === 'optiscaler' ? optiEnabled : rendererEnabled)) {
    if (manifestNr && manifestNr.mode && manifestNr.mode !== 'off') {
      mode = manifestNr.mode === 'oct2026_faster' ? 'latest_compatible' : manifestNr.mode;
    } else {
      mode = isLegacyModel(activeModelInfo.knownModel) ? 'legacy' : 'latest_compatible';
    }
  }

  // 判断当前运行时栈版本
  const runtimeStack = RUNTIME_STACKS.find(stack => stack.dlssVersion === dlssSrVersion)?.id || null;

  // 综合状态徽章
  let overallStatus = 'untested';
  let overallBadge = '尚未测试';
  if (activeModelInfo?.valid && gpuCompat.status === 'incompatible') {
    overallStatus = 'incompatible';
    overallBadge = '不兼容';
  } else if (activeModelInfo && activeModelInfo.valid && dependencies.missing.length === 0) {
    overallStatus = gpuCompat.status === 'verified' ? 'verified' : 'experimental';
    overallBadge = '文件已安装（需游戏验证）';
  }

  const effectiveModelObj = availableModels.find(m => activeModelInfo?.valid && m.sha256 === activeModelInfo.sha256) || null;
  let rememberedModelId = manifestNr?.mode === 'off' ? normalizeModelId(manifestNr.rememberedModelId || manifestNr.modelId) || null : null;
  if (typeof rememberedModelId === 'string' && rememberedModelId.startsWith('custom-')) {
    const known = availableModels.find(model => matchesModelId(model,rememberedModelId));
    if (known) rememberedModelId = known.id;
    else if (activeModelInfo?.valid && matchesModelId(activeModelInfo,rememberedModelId)) rememberedModelId = activeModelInfo.modelId;
  }

  return {
    ok: Boolean(scan.chosen),
    gameDir,
    exePath,
    exeDir,
    api: scan.chosen ? scan.chosen.apiLabel : null,
    bitness,
    mode,
    hardwareProfile: profileInfo.id,
    rememberedModelId,
    profileDetails: profileInfo,
    installed: Boolean(activeModelInfo && activeModelInfo.valid && dependencies.hasConsumer),
    currentModel: activeModelInfo?.valid ? {
      id: activeModelInfo.modelId,
      name: effectiveModelObj ? effectiveModelObj.name : activeModelInfo.modelName,
      version: activeModelInfo.version,
      sha256: activeModelInfo.sha256,
      size: activeModelInfo.size,
      architectures: activeModelInfo.architectures,
      smCounts: activeModelInfo.smCounts,
      path: activeModelInfo.filePath,
      rel: path.relative(gameDir, activeModelInfo.filePath)
    } : null,
    latestCompatibleModel: latestCompatible,
    legacyModelAlias: manifestNr?.modelId === '310.9.16-oct2026' ? manifestNr.modelId : null,
    runtimeVersion: dlssSrVersion,
    configuredRuntimeStack: RUNTIME_STACKS.some(s => s.id === manifestNr?.runtimeStack) ? manifestNr.runtimeStack : null,
    runtimeStack,
    runtimeStacks: RUNTIME_STACKS,
    gpuCompatibility: gpuCompat,
    dependencies,
    logs,
    hasBackup: scan.hasBackup,
    overallStatus,
    overallBadge,
    availableModels
  };
}

async function installStackSr(gameDir, manifest, source, target, onLog) {
  const selected = require('./component-deploy').resolveSource(gameDir, source, target);
  const version = pe.getFileVersion(selected), current = pe.getFileVersion(target);
  const ownership = require('./neural-file-ownership');
  const files = ownership.srFiles(gameDir,manifest);
  const rel = path.relative(gameDir,target);
  await ownership.adoptComponent(gameDir,manifest,files,rel);
  if (selected === source && current && version && apply.compareVersions(current,version) > 0 &&
      !ownership.sr.canLowerProvider(gameDir,manifest,files,rel,version)) {
    onLog({code:'skipNewerVersion',params:{rel,version:current,ours:version}});
    return;
  }
  await ownership.sr.install(gameDir,manifest,files,selected,target,{kind:'runtime',runtimeBitness:64,newVersion:version});
}

// 在游戏中切换或部署指定的神经渲染模型与可选的 310.9.16 运行时栈（全部通过 _DLSS5_Backup 事务追踪，支持一键回滚）
async function applyNeuralModelSelection(gameDir, options = {}, onLog = () => {}) {
  const selection = require('./component-deploy').claimGraphicsModel(gameDir, {
    neuralMode: options.mode ?? 'latest_compatible', neuralModelId: options.modelId, neuralModelSha256: options.expectedSha256
  });
  const {
    mode: requestedMode = 'latest_compatible',
    runtimeStack = null, // 'baseline-310.9.1' | 'oct2026-310.9.16'
    hardwareProfile = 'rtx40_laptop', // 'rtx40_laptop' | 'rtx40_desktop' | 'rtx50_desktop'
    resourcePreset = null, // 'auto' | 'saving' | 'full'
    resourceTier = null, // 'saving' | 'full'
    payloadDir,
    userDataDir,
    gpuName = ''
  } = options;
  const mode = requestedMode === 'oct2026_faster' ? 'latest_compatible' : requestedMode;
  const modelId = normalizeModelId(selection.neuralModelId);
  const effectivePayloadDir = resolvePayloadDir(payloadDir);

  const scan = require('./game-api').withGameApi(await scanGame(gameDir, options.exePath), options.apiOverride);
  if (!scan.chosen) throw Object.assign(new Error('未在游戏目录中找到可执行文件'), { code: 'errNoExe' });
  if (options.exePath && path.resolve(options.exePath).toLowerCase() !== path.resolve(scan.chosen.path).toLowerCase())
    throw Object.assign(new Error('所选游戏程序已不在扫描列表中，请重新选择。'), { code: 'errSelectedExeMissing' });
  const exePath = scan.chosen.path;
  const exeDir = path.dirname(exePath);
  const bitness = scan.chosen.bitness || 64;
  const targetDir = bitness === 32 ? path.join(exeDir, 'host64') : exeDir;

  if (!apply.canWrite(gameDir) || !apply.canWrite(exeDir)) {
    throw Object.assign(new Error('游戏目录无写入权限'), { code: 'errNoWriteAccess' });
  }

  return journal.transaction(gameDir, async () => {
    const manifest = apply.beginManifest(gameDir, exePath, scan.chosen.api || 'dxgi', {requireSameExe:true});
    const destNr = path.join(targetDir, 'nvngx_dlssnr.dll');
    const ownership = require('./neural-file-ownership');

    // 如果选择关闭神经渲染 ('off')，将已注入的 nvngx_dlssnr.dll 与消费者插件一并移除或从备份恢复，避免孤立插件提示“未安装 NR 运行时”
    if (mode === 'off') {
      const nr = manifest.neuralRendering;
      const legacyNeuralFile = rel => /^(?:nvngx_dlssnr\.dll|_?nvngx\.dll|renodx-dlss5?\.addon64|dlss5-feed\.addon(?:32|64))$/i.test(path.basename(rel));
      const noPreviousNr = !nr && !manifest.added.some(legacyNeuralFile) &&
        !manifest.replaced.some(row=>legacyNeuralFile(row.rel) && !['component-library','component-rollback'].includes(row.kind));
      const preference = options.rememberNeuralModelOnly === true || (nr?.mode === 'off' && typeof modelId === 'string' && !!modelId);
      if (preference && (nr?.mode === 'off' || noPreviousNr)) {
        // A previous Off already released its DLLs. They may now be original files
        // updated by the game. An active consumer still needs the normal disable path.
        const hasModel = fs.existsSync(destNr) || scan.dlssFiles.some(file=>/^nvngx_dlssnr\.dll$/i.test(file.name));
        if (!hasModel || (await inspectGameNeuralStatus(gameDir,{...options, scanResult:scan})).mode === 'off') {
          manifest.neuralRendering = {...nr, mode:'off', modelId:null, rememberedModelId:modelId || nr?.rememberedModelId || null,
            hardwareProfile, ...(resourcePreset && {resourcePreset}), ...(resourceTier && {resourceTier}),
            updatedAt:new Date().toISOString()};
          manifest.hardwareProfile = hardwareProfile;
          if (resourcePreset) manifest.resourcePreset = resourcePreset;
          await apply.saveActiveManifest(gameDir, manifest);
          return {ok:true, mode:'off', modelId:null, preferenceOnly:true};
        }
      }
      if (manifest.route === 'renodx')
        await apply.releaseMultipassStreamline(gameDir,exeDir,manifest,(code,params) => onLog({code,params}));
      const srFiles = ownership.srFiles(gameDir,manifest);
      for (const rel of Object.keys(srFiles)) {
        if (path.basename(rel).toLowerCase() !== 'nvngx_dlss.dll') throw Error('无效的 DLSS 超分备份记录：' + rel);
        await ownership.adoptComponent(gameDir,manifest,srFiles,rel);
        await ownership.sr.release(gameDir,manifest,srFiles,rel);
      }
      const deepTargets = [];
      for (const item of scan.dlssFiles || []) {
        if (/^nvngx_dlssnr\.dll$/i.test(item.name)) {
          deepTargets.push(item.path);
        } else if (!item.featureMismatch && /^nvngx_dlss\.dll$/i.test(item.name)) {
          deepTargets.push(path.join(path.dirname(item.path), 'nvngx_dlssnr.dll'));
        } else if (/^_?nvngx\.dll$/i.test(item.name) &&
                   manifest.replaced.some(record => path.relative(item.path, path.resolve(gameDir, record.rel)) === '')) {
          // Older versions could replace the NGX core. Off may restore its
          // recorded original without treating its directory as an SR site.
          deepTargets.push(item.path);
        }
      }
      const filesToDisable = manifest.route === 'optiscaler' ? [destNr] : [
        destNr,
        path.join(exeDir, 'nvngx_dlssnr.dll'),
        path.join(exeDir, 'renodx-dlss5.addon64'),
        path.join(exeDir, 'renodx-dlss.addon64'),
        path.join(exeDir, 'dlss5-feed.addon64'),
        path.join(exeDir, 'dlss5-feed.addon32'),
        path.join(targetDir, 'renodx-dlss5.addon64'),
        path.join(targetDir, 'renodx-dlss.addon64'),
        ...deepTargets
      ];
      const recordedModels = [...manifest.added,...manifest.replaced.map(row => row.rel)]
        .filter(rel => path.basename(rel).toLowerCase() === 'nvngx_dlssnr.dll')
        .map(rel => journal.safePath(gameDir,rel))
        .filter(file => manifest.route !== 'optiscaler' || path.relative(file,destNr) === '');
      const visited = new Set();
      for (const fileTarget of [...filesToDisable,...recordedModels]) {
        const normKey = path.resolve(fileTarget).toLowerCase();
        if (visited.has(normKey)) continue;
        visited.add(normKey);
        const rel = path.relative(gameDir, fileTarget);
        const rep = (manifest.replaced || []).find((r) => r.rel.toLowerCase() === rel.toLowerCase());
        const added = (manifest.added || []).some(a => a.toLowerCase() === rel.toLowerCase());
        if (!rep && !added) continue;
        if (path.basename(rel).toLowerCase() === 'nvngx_dlssnr.dll') {
          if (nr?.modelFiles && !Object.hasOwn(nr.modelFiles,path.normalize(rel).toLowerCase())) continue;
          if (!nr?.sha256 && ['component-library','component-rollback'].includes(rep?.kind)) continue;
        }
        apply.checkNeuralConsumer(gameDir,manifest,rel,rep,true);
        await ownership.checkModel(gameDir,manifest,rel,rep);
        if (rep) {
          const backupFile = apply.originalPath(gameDir, manifest, rep.rel);
          const originalHash = await apply.checkedOriginalHash(gameDir, manifest, rep);
          await journal.capture(gameDir, fileTarget);
          await replaceFile.copyFile(backupFile, fileTarget, { clearReadOnly: true });
          if (await require('./component-deploy').digest(fileTarget) !== originalHash) {
            throw Object.assign(new Error('神经模型原件还原校验失败：' + rep.rel), { code: 'errBackupInvalid' });
          }
          await journal.capture(gameDir,backupFile);
          await replaceFile.makeWritable(backupFile);
          await fs.promises.unlink(backupFile);
          manifest.replaced = manifest.replaced.filter(row => row !== rep);
          onLog({ code: 'neuralModelRestoredOriginal', params: { rel } });
        } else if (fs.existsSync(fileTarget)) {
          await journal.capture(gameDir, fileTarget);
          await replaceFile.makeWritable(fileTarget);
          await fs.promises.unlink(fileTarget);
          onLog({ code: 'neuralModelDisabled', params: { rel } });
        }
        manifest.added = manifest.added.filter(item => path.relative(item,rel) !== '');
        apply.setInstalledHash(manifest, rel, null);
        if (manifest.neuralConsumers) delete manifest.neuralConsumers[path.normalize(rel).toLowerCase()];
      }
      // 如果存在 OptiScaler.ini，将 [DlssNr] Enabled 设为 false
      const optiIni = path.join(exeDir, 'OptiScaler.ini');
      await require('./optiscaler-shared-config').configureNeural(gameDir, manifest, optiIni, false);
      manifest.hardwareProfile = hardwareProfile;
      if (resourcePreset) manifest.resourcePreset = resourcePreset;
      manifest.neuralRendering = {
        mode: 'off',
        filesReleased: true,
        modelId: null,
        rememberedModelId: modelId || normalizeModelId(manifest.neuralRendering?.rememberedModelId || manifest.neuralRendering?.modelId) || null,
        hardwareProfile,
        ...(resourcePreset ? { resourcePreset } : {}),
        ...(resourceTier ? { resourceTier } : {}),
        updatedAt: new Date().toISOString()
      };
      await apply.saveActiveManifest(gameDir, manifest);
      return { ok: true, mode: 'off', modelId: null };
    }

    if (manifest.route === 'optiscaler') require('./optiscaler').assertNeuralTarget(scan,manifest);

    // 查找要部署的目标模型文件（全系模型兼容笔记本 40 系、40 系桌面卡与 50 系桌面卡）
    const models = listNeuralModels({ payloadDir: effectivePayloadDir, userDataDir, gpuName, hardwareProfile });
    let chosenModel = null;
    if (modelId) {
      chosenModel = findLocalModel(models, modelId, selection.neuralModelSha256) ||
        findGameModel(gameDir,scan,modelId,selection.neuralModelSha256);
    }
    if (!chosenModel && !modelId) {
      if (mode === 'latest_compatible') {
        chosenModel = models.find((m) => m.availableOnDisk && m.id === '310.8.SF-v2') ||
          models.find((m) => m.availableOnDisk && m.compatStatus === 'verified') ||
          models.find((m) => m.availableOnDisk && m.compatStatus === 'experimental');
      } else if (mode === 'legacy') {
        chosenModel = models.find(m => m.availableOnDisk && isLegacyModel(m) && m.compatStatus !== 'incompatible');
      }
    }

    if (!chosenModel || !chosenModel.availableOnDisk || !chosenModel.filePath) {
      const entry = modelId && MODEL_DATABASE.find(m => m.id === modelId);
      if (entry && !options.allowIncompatibleGpu) {
        const compat = evaluateModelGpuCompatibility(entry, gpuName);
        if (compat.status === 'incompatible') {
          throw Object.assign(new Error(compat.reason), { code: 'errModelGpuIncompatible', compatibility: compat });
        }
      }
      throw Object.assign(
        new Error(entry?.downloadId ? `请先在模型库中将 ${entry.version} 下载入库。` :
          `所选模型 (${modelId || mode}) 尚未入库。请在模型库下载，或在「组件库 → 导入」中选择 nvngx_dlssnr.dll。`),
        { code: 'errModelNotOnDisk' }
      );
    }

    // 校验目标模型二进制文件合法性与 GPU 架构兼容性
    const binaryCheck = inspectNeuralModelBinary(chosenModel.filePath, {fresh:true});
    if (binaryCheck.sha256 !== chosenModel.sha256 || (selection.neuralModelSha256 && binaryCheck.sha256 !== selection.neuralModelSha256)) {
      throw Object.assign(new Error('所选神经模型的文件指纹已变化，请重新选择并预览。'), { code: 'errInvalidNeuralModel' });
    }
    if (!binaryCheck.valid) {
      throw Object.assign(new Error(binaryCheck.reason || '模型文件校验未通过'), { code: 'errInvalidNeuralModel' });
    }
    const compat = evaluateModelGpuCompatibility(binaryCheck, gpuName);
    if (!compat.compatible && !options.allowIncompatibleGpu) {
      throw Object.assign(new Error(compat.reason), { code: 'errModelGpuIncompatible', compatibility: compat });
    }
    ownership.srFiles(gameDir,manifest);
    const modelFiles = ownership.modelRecords(gameDir,manifest,destNr);
    const recordModel = file => { modelFiles[path.relative(gameDir,file).toLowerCase()] = binaryCheck.sha256; };
    const reusedModelIsOwned = file => {
      const rel = path.relative(gameDir,file);
      const same = item => path.relative(rel,item) === '';
      const replacement = manifest.replaced.find(row => same(row.rel));
      const owned = !!replacement || manifest.added.some(same);
      if (owned && (Object.hasOwn(modelFiles,rel.toLowerCase()) ||
          !['component-library','component-rollback'].includes(replacement?.kind))) recordModel(file);
      return owned;
    };
    const copyModel = async (destination, fixedSource = false) => {
      await apply.copyTracked(manifest,gameDir,chosenModel.filePath,destination,{
        kind:'runtime',runtimeBitness:64,newVersion:binaryCheck.version,fixedSource:fixedSource || !!chosenModel.installedSource
      });
      recordModel(destination);
      if (chosenModel.installedSource && await require('./component-deploy').digest(destination) !== binaryCheck.sha256)
        throw Object.assign(new Error('所选神经模型的文件指纹已变化，请重新选择并预览。'),{code:'errInvalidNeuralModel'});
    };

    // 使用受追踪拷贝部署 nvngx_dlssnr.dll（自动备份原版文件）
    if (manifest.route === 'optiscaler' && fs.existsSync(destNr) && fs.statSync(destNr).isFile() &&
        (pe.getBitness(destNr,{dllOnly:true}) !== 64 || !pe.matchesNvidiaFeature(destNr,'nr'))) {
      const tracked = [...manifest.added, ...manifest.replaced.map(row => row.rel)];
      if (tracked.some(rel => path.relative(path.resolve(gameDir,rel),destNr) === '')) {
        await apply.trackBeforeWrite(manifest,gameDir,destNr,{kind:'runtime',newVersion:binaryCheck.version});
        await replaceFile.makeWritable(destNr);
        await fs.promises.unlink(destNr);
      }
    }
    const optionalModel = manifest.route === 'optiscaler' && require('./optiscaler').releaseFor(manifest.optiscaler?.version).optionalModel;
    const rel = path.relative(gameDir,destNr);
    const sameFile = path.relative(chosenModel.filePath,destNr) === '';
    const sameModel = sameFile || ((optionalModel || chosenModel.installedSource) && fs.existsSync(destNr) &&
      inspectNeuralModelBinary(destNr,{fresh:true}).sha256 === binaryCheck.sha256);
    if (sameModel) {
      const owned = reusedModelIsOwned(destNr);
      require('./preview-fs').filePurpose(destNr,owned ? (optionalModel ? 'optional' : 'required') : 'reuse');
      onLog({code:'neuralModelKept',params:{rel}});
    } else {
      if (optionalModel) require('./preview-fs').filePurpose(destNr,'optional');
      await copyModel(destNr,!!optionalModel);
      onLog({ code: 'neuralModelInstalled', params: { id: chosenModel.id, version: binaryCheck.version } });
    }

    // 如果存在 OptiScaler.ini，确保 [DlssNr] Enabled=true
    const optiIni = path.join(exeDir, 'OptiScaler.ini');
    await require('./optiscaler-shared-config').configureNeural(gameDir, manifest, optiIni, true);

    const effectiveStack = runtimeStack || (hardwareProfile === 'rtx50_desktop' ? 'oct2026-310.9.16' : 'baseline-310.9.1');
    const fullResource = resourceTier ? resourceTier === 'full' : (hardwareProfile === 'rtx40_desktop' || hardwareProfile === 'rtx50_desktop');
    const resolvedTier = fullResource ? 'full' : 'saving';
    const saveSelection = async () => {
      manifest.hardwareProfile = hardwareProfile;
      if (resourcePreset) manifest.resourcePreset = resourcePreset;
      manifest.neuralRendering = {
        mode,
        modelId: chosenModel.id,
        modelVersion: binaryCheck.version,
        sha256: binaryCheck.sha256,
        modelFiles,
        architectures: binaryCheck.architectures,
        runtimeStack: effectiveStack || 'baseline-310.9.1',
        hardwareProfile,
        ...(resourcePreset ? { resourcePreset } : {}),
        resourceTier: resolvedTier,
        updatedAt: new Date().toISOString()
      };
      await apply.saveActiveManifest(gameDir, manifest);

      return {
        ok: true,
        mode,
        modelId: chosenModel.id,
        version: binaryCheck.version,
        sha256: binaryCheck.sha256,
        hardwareProfile,
        ...(resourcePreset ? { resourcePreset } : {}),
        resourceTier: resolvedTier,
        compatibility: compat
      };
    };
    if (manifest.route === 'optiscaler') return saveSelection();

    // Defaults for new fields or an explicit tuning reset. Resource presets
    // own resolution/workset budgets; these are configuration targets, not
    // measurements or guarantees of in-game VRAM usage or frame rate.
    if (manifest.route !== 'renodx') {
      const feederConfig = require('./feeder-config');
      const reshadeIniPath = path.join(targetDir, 'ReShade.ini');
      const isHost64 = targetDir !== exeDir;
      const isFeederRoute = isHost64 || manifest.route === 'feeder';
      const hasNativeStreamline = !isFeederRoute && scan.streamlineFiles.some(file => !file.featureMismatch && file.bitness === bitness);
      let iniText = feederConfig.readText(reshadeIniPath);
      if (!hasNativeStreamline && !isFeederRoute) {
        iniText = feederConfig.editIniField(iniText, 'RenoDX.DLSS5', 'EnableHooks', null);
      }
      const nrSettings = [
        ['OVERLAY', 'UiLanguage', 'zh-Hans'],
        ['ADDON', 'AddonPath', '.\\'],
        ['RenoDX DLSS', 'NRPasses', '1'],
        ['RenoDX.DLSS5', 'ConfigVersion', '7'],
        ...(isFeederRoute
          ? [['RenoDX.DLSS5', 'EnableHooks', '2'], ['RenoDX.DLSS5', 'NREnableUpscaling', '0']]
          : (hasNativeStreamline ? [['RenoDX.DLSS5', 'EnableHooks', '1']] : [])),
        ['RenoDX.DLSS5', 'NeuralUplift', '1'],
        ['RenoDX.DLSS5', 'NRAutoMask', '0'],
        ['RenoDX.DLSS5', 'NRChainedHistory', '1'],
        ['RenoDX.DLSS5', 'NRChromaClamp', '1'],
        ['RenoDX.DLSS5', 'NRCodecMode', '2'],
        ['RenoDX.DLSS5', 'NRColorStrength', '1'],
        ['RenoDX.DLSS5', 'NRDepthMode', '0'],
        ['RenoDX.DLSS5', 'NRDetailStability', '0'],
        ['RenoDX.DLSS5', 'NRDiffuseWhiteNits', '203'],
        ['RenoDX.DLSS5', 'NRFollowInputRes', '0'],
        ['RenoDX.DLSS5', 'NRGlobalTone', '1'],
        ['RenoDX.DLSS5', 'NRGpuTimers', '0'],
        ['RenoDX.DLSS5', 'NRIntensity', '1'],
        ['RenoDX.DLSS5', 'NRLinearUnitNits', '0'],
        ['RenoDX.DLSS5', 'NRLocalStructure', '1'],
        ['RenoDX.DLSS5', 'NRLocalTone', '1'],
        ['RenoDX.DLSS5', 'NRLookMode', '0'],
        ['RenoDX.DLSS5', 'NRLookUpsample', '1'],
        ['RenoDX.DLSS5', 'NRMaxWorksets', fullResource ? '8' : '4'],
        ['RenoDX.DLSS5', 'NRMVecScaleX', '1'],
        ['RenoDX.DLSS5', 'NRMVecScaleY', '1'],
        ['RenoDX.DLSS5', 'NRNormAttackStops', '4'],
        ['RenoDX.DLSS5', 'NRNormGovernor', '2'],
        ['RenoDX.DLSS5', 'NRNormReleaseStops', '0.5'],
        ['RenoDX.DLSS5', 'NRNormSlewStops', '0.02'],
        ['RenoDX.DLSS5', 'NRPaperWhiteScale', '2.5375'],
        ['RenoDX.DLSS5', 'NRPasses', '1'],
        ['RenoDX.DLSS5', 'NRPQCalibration', '1'],
        ['RenoDX.DLSS5', 'NRPreset', '0'],
        ['RenoDX.DLSS5', 'NRPreUpscale', '0'],
        ['RenoDX.DLSS5', 'NRProxyAnchor', '4'],
        ['RenoDX.DLSS5', 'NRResolutionScale', fullResource ? '1' : '0.75'],
        ['RenoDX.DLSS5', 'NRResponse', '1'],
        ['RenoDX.DLSS5', 'NRScreenshotKey', '116'],
        ['RenoDX.DLSS5', 'NRSkinIndependent', '1'],
        ['RenoDX.DLSS5', 'NRSkinStructure', '-1'],
        ['RenoDX.DLSS5', 'NRSourceEncoding', '0'],
        ['RenoDX.DLSS5', 'NRSourcePrimaries', '0'],
        ['RenoDX.DLSS5', 'NRStyle', '0'],
        ['RenoDX.DLSS5', 'NRToggleKey', isHost64 ? '0' : '117'],
        ['RenoDX.DLSS5', 'NRTransferMode', '0'],
        ['RenoDX.DLSS5', 'NRTransferStrength', '1'],
        ['RenoDX.DLSS5', 'NRUICorrection', '0'],
        ['RenoDX.DLSS5', 'NRHookPoint', '0'],
        ['RenoDX.DLSS5', 'UiLanguage', 'zh-Hans']
      ];
      // Reapplying NR should not erase tuning made in the in-game panel. Only
      // loader requirements are mandatory; a resource tier change updates its
      // budget, while an explicit reset restores the complete managed defaults.
      const previous = manifest.neuralRendering ?? (resourcePreset ? undefined : manifest);
      const budgetChanged = require('./hardware-profile').resourceBudgetChanged(
        previous, resourcePreset, resolvedTier, options.autoResourceTier);
      const budgetKeys = new Set(['NRFollowInputRes', 'NRResolutionScale', 'NRMaxWorksets']);
      const requiredKeys = new Set(['ConfigVersion', 'EnableHooks', 'NeuralUplift', 'NREnableUpscaling']);
      for (const [sec, k, v] of nrSettings) {
        if (options.resetNeuralTuning === true || feederConfig.getIni(iniText, sec, k) === null ||
            requiredKeys.has(k) || (isHost64 && k === 'NRToggleKey') ||
            (budgetChanged && budgetKeys.has(k))) {
          iniText = feederConfig.setIni(iniText, sec, k, v);
        }
      }
      await apply.writeTracked(manifest, gameDir, reshadeIniPath, iniText, { kind: 'config' });
    }
    const consumerName = manifest.route === 'renodx' ? 'renodx-dlss.addon64' : 'renodx-dlss5.addon64';
    if (manifest.route === 'renodx' && effectivePayloadDir) {
      const source = require('./scan').scanSource(effectivePayloadDir);
      await apply.installMultipassStreamline(gameDir,exeDir,bitness,scan,source.payload || [],manifest,(code,params) => onLog({code,params}));
    }
    await apply.enableAddonInIni(targetDir, consumerName, (code, params) => onLog({ code, params }), gameDir, manifest, effectivePayloadDir);

    // 同步部署 DLSS 超分基础运行时栈（笔记本 40 系列与 40 系桌面卡默认使用黄金稳定版 310.9.1.0，防止与游戏内置 sl.dlss 发生 ABI 冲突导致 game_failed）
    if (effectiveStack && effectivePayloadDir) {
      const stackDir = effectiveStack === 'oct2026-310.9.16'
        ? path.join(effectivePayloadDir, 'enhanced', 'streamline-2.14.16')
        : path.join(effectivePayloadDir, 'streamline');
      const srcDlss = path.join(stackDir, 'nvngx_dlss.dll');
      if (fs.existsSync(srcDlss)) {
        const destDlss = path.join(targetDir, 'nvngx_dlss.dll');
        await installStackSr(gameDir, manifest, srcDlss, destDlss, onLog);
        // 针对破解版 / 离线免安装版 UE4/UE5 与 Unity 游戏中藏在深层插件子目录的低版本 nvngx_dlss.dll (2.x/3.x)，
        // 自动执行深层原位备份升级，并同步放置 nvngx_dlssnr.dll（排除 ABI 不兼容的远古 DLSS 1.x）
        const seenDirs = new Set([path.resolve(targetDir).toLowerCase()]);
        for (const item of scan.dlssFiles || []) {
          if (item.featureMismatch || !/^nvngx_dlss\.dll$/i.test(item.name)) continue;
          if (item.bitness !== 64) continue;
          if (item.version && /^1\./.test(String(item.version).trim())) continue;
          const normItem = path.resolve(item.path).toLowerCase();
          if (normItem !== path.resolve(destDlss).toLowerCase() && fs.existsSync(item.path)) {
            await installStackSr(gameDir, manifest, srcDlss, item.path, onLog);
          }
          const itemDir = path.dirname(item.path);
          const normDir = path.resolve(itemDir).toLowerCase();
          if (!seenDirs.has(normDir) && fs.existsSync(itemDir)) {
            seenDirs.add(normDir);
            const deepNr = path.join(itemDir,'nvngx_dlssnr.dll');
            if (chosenModel.installedSource && fs.existsSync(deepNr) && inspectNeuralModelBinary(deepNr,{fresh:true}).sha256 === binaryCheck.sha256) {
              const owned = reusedModelIsOwned(deepNr);
              require('./preview-fs').filePurpose(deepNr,owned ? 'required' : 'reuse');
              continue;
            }
            await copyModel(deepNr);
          }
        }
      }
      if (manifest.route === 'feeder') {
        const feederDir = effectiveStack === 'oct2026-310.9.16'
          ? path.join(effectivePayloadDir, 'enhanced', 'feeder-1.19.0') : path.join(effectivePayloadDir, 'feeder');
        const addonName = bitness === 32 ? 'dlss5-feed.addon32' : 'dlss5-feed.addon64';
        const srcAddon = path.join(feederDir, addonName);
        if (fs.existsSync(srcAddon)) {
          await apply.copyTracked(manifest, gameDir, srcAddon, path.join(exeDir, addonName), {
            kind: 'feeder',
            newVersion: pe.getFileVersion(srcAddon)
          });
        }
      }
    }

    return saveSelection();
  });
}

function getHardwareProfileInfo(profileId = 'rtx40_laptop') {
  return HARDWARE_PROFILES[profileId] || HARDWARE_PROFILES.rtx40_laptop;
}

module.exports = {
  hasNeuralAddon,
  HARDWARE_PROFILES,
  getHardwareProfileInfo,
  MODEL_DATABASE,
  normalizeModelId,
  matchesModelId,
  isLegacyModel,
  findLocalModel,
  findGameModel,
  RUNTIME_STACKS,
  detectGpuArchitecture,
  scanBufferArchitectures,
  identifyNgxBuffer,
  inspectNeuralModelBinary,
  evaluateModelGpuCompatibility,
  modelDownloadFor,
  listNeuralModels,
  readCustomModelsIndex,
  importNeuralModel,
  parseNeuralRuntimeLogs,
  inspectGameNeuralStatus,
  applyNeuralModelSelection
};
