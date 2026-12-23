'use strict';

// Documentation evidence is intentionally independent of file availability and
// installation policy. Each entry refers to an exact release, not the current
// default branch or all releases of a component.
const CHECKED_AT = '2026-11-14';
const SOURCES = {
  shy01017: {label:'ShyVortex · OptiScaler NR 0.10.17',url:'https://github.com/ShyVortex/OptiScaler-NR-PreSR-MFG/releases/tag/v0.10.17'},
  shy01016: {label:'ShyVortex · OptiScaler NR 0.10.16',url:'https://github.com/ShyVortex/OptiScaler-NR-PreSR-MFG/releases/tag/v0.10.16'},
  zh01016: {label:'RTXManager · 4.3.59',url:'https://github.com/pandaligx/RTX-FG-Manager/releases/tag/v4.3.59'},
  shy01011: {label:'ShyVortex · OptiScaler NR 0.10.11',url:'https://github.com/ShyVortex/OptiScaler-NR-PreSR-MFG/releases/tag/v0.10.11'},
  zh01011: {label:'RTXManager · OptiScaler 中文菜单',url:'https://github.com/pandaligx/RTX-FG-Manager/blob/83d82ab5a54745bd51f18b75e340c15ab0f9c052/packaging/optiscaler-menu-zh-CN/README.md'},
  sm86043fix2: {label:'Dlssg_for_sm86 0.4.3-bugfix2',url:'https://github.com/sdli1995/dlssg_for_sm86/releases/tag/0.4.3-bugfix2'},
  shy01010: {label:'ShyVortex · OptiScaler NR 0.10.10',url:'https://github.com/ShyVortex/OptiScaler-NR-PreSR-MFG/releases/tag/v0.10.10'},
  shy0100: {label:'ShyVortex · OptiScaler NR 0.10.0',url:'https://github.com/ShyVortex/OptiScaler-NR-PreSR-MFG/releases/tag/v0.10.0'},
  shy0997: {label:'ShyVortex · OptiScaler NR 0.9.97',url:'https://github.com/ShyVortex/OptiScaler-NR-PreSR-MFG/releases/tag/v0.9.97'},
  zh01010: {label:'RTXManager · OptiScaler 中文菜单',url:'https://github.com/pandaligx/RTX-FG-Manager/blob/e5f3b74fd7cc576b3c0d924ffe61ab135821c013/packaging/optiscaler-menu-zh-CN/README.md'},
  xeHost181: {label:'dashdogy · OptiScaler 1.8.1',url:'https://github.com/dashdogy/OptiScaler/releases/tag/mfgunlocker-v1.8.1'},
  xeHost180: {label:'dashdogy · OptiScaler 1.8.0',url:'https://github.com/dashdogy/OptiScaler/releases/tag/mfgunlocker-v1.8.0'},
  xeHost172: {label:'dashdogy · OptiScaler 1.7.2',url:'https://github.com/dashdogy/OptiScaler/releases/tag/mfgunlocker-v1.7.2'},
  universal181: {label:'MFG Unlocker 1.8.1',url:'https://github.com/dashdogy/MFG-Unlocker/releases/tag/v1.8.1'},
  universal180: {label:'MFG Unlocker 1.8.0',url:'https://github.com/dashdogy/MFG-Unlocker/releases/tag/v1.8.0'},
  universal173: {label:'MFG Unlocker 1.7.3',url:'https://github.com/dashdogy/MFG-Unlocker/releases/tag/v1.7.3'},
  encore270: {label:'RTX Encore 2.7.0',url:'https://github.com/SilyNoMeta/rtx-encore/releases/tag/v2.7.0'},
  encore252: {label:'RTX Encore 2.5.2',url:'https://github.com/SilyNoMeta/rtx-encore/releases/tag/v2.5.2'},
  sm86043: {label:'Dlssg_for_sm86 0.4.3',url:'https://github.com/sdli1995/dlssg_for_sm86/releases/tag/0.4.3'},
  managerCatalog: {label:'RTX-FG-Manager · 4.3.49',url:'https://github.com/pandaligx/RTX-FG-Manager/blob/fd3329cca62f452bddedc7a7a9572f47a9db7549/cloud/bundles/catalog.json'},
  renodx190: { label: 'RenoDX MFG 1.9.0 版本说明', url: 'https://github.com/mavismmg/MFGAdaUnlock-RenoDx/blob/1.9.0/docs/releases/1.9.0.md' },
  renodx155: { label: 'RenoDX MFG 1.5.5 版本说明', url: 'https://github.com/mavismmg/MFGAdaUnlock-RenoDx/blob/1.5.5/docs/releases/1.5.5.md' },
  universal171: { label: 'MFG Unlocker 1.7.1 项目说明', url: 'https://github.com/dashdogy/MFG-Unlocker/blob/v1.7.1/README.md' },
  universal172: {label:'MFG Unlocker 1.7.2',url:'https://github.com/dashdogy/MFG-Unlocker/releases/tag/v1.7.2'},
  xemfg172: {label:'XeMFG 1.7.2',url:'https://github.com/dashdogy/MFG-Unlocker/blob/v1.7.2/docs/xemfg.md'},
  delta442: {label:'RTX-FG-Manager 4.3.42',url:'https://github.com/pandaligx/RTX-FG-Manager/releases/tag/v4.3.42'},
  xemfg171: { label: 'MFG Unlocker 1.7.1 XeMFG 输入与设置', url: 'https://github.com/dashdogy/MFG-Unlocker/blob/v1.7.1/docs/xemfg.md' },
  intel302: { label: 'Intel XeSS SDK 3.0.2 发行版', url: 'https://github.com/intel/xess/releases/tag/v3.0.2' },
  universal170: { label: 'MFG Unlocker 1.7.0 项目说明', url: 'https://github.com/dashdogy/MFG-Unlocker/blob/v1.7.0/README.md' },
  encore242: {label:'Encore 2.4.2 更新记录',url:'https://github.com/SilyNoMeta/rtx-encore/releases/tag/v2.4.2'},
  encore251: {label:'Encore 2.5.1 更新记录',url:'https://github.com/SilyNoMeta/rtx-encore/releases/tag/v2.5.1'},
  encore250: {label:'Encore 2.5.0 空间超分指南',url:'https://github.com/SilyNoMeta/rtx-encore/blob/v2.5.0/docs/GAMES-WITHOUT-DLSS.md'},
  anrB18: {label:'ANR FG B18 发布说明',url:'https://github.com/apex-compute/ANR/releases/tag/FG-V.B18'},
  anrB20: {label:'ANR FG B20 发布说明',url:'https://github.com/apex-compute/ANR/releases/tag/FG-V.B20'},
  sm86042: {label:'Dlssg_for_sm86 0.4.2 发布说明',url:'https://github.com/sdli1995/dlssg_for_sm86/releases/tag/0.4.2'},
  pipo10: {label:'Pipo sm86-10 作者发布说明',url:'https://github.com/pipotoufikxyz-lgtm/dlssg_for_sm86-MFG-version/releases/tag/sm86-10'},
  delta436: {label:'RTX-FG-Manager 4.3.36 发布说明',url:'https://github.com/pandaligx/RTX-FG-Manager/releases/tag/v4.3.36'},
  encore241: { label: 'Encore 2.4.1 更新记录', url: 'https://github.com/SilyNoMeta/rtx-encore/blob/v2.4.1/CHANGELOG.md#241' },
  encore230: { label: 'Encore 2.3.0 项目说明', url: 'https://github.com/SilyNoMeta/rtx-encore/blob/v2.3.0/README.md' },
  feeder117: { label: 'DLSS5 Feeder 1.17.0 版本说明', url: 'https://github.com/jlrouzies-fr/DLSS5-Feeder/releases/tag/v1.17.0' },
  feeder119: { label: 'DLSS5 Feeder 1.19.0 版本说明', url: 'https://github.com/jlrouzies-fr/DLSS5-Feeder/releases/tag/v1.19.0' },
  streamline214: { label: 'Streamline 2.14.16 帧生成集成说明', url: 'https://github.com/NVIDIA-RTX/Streamline/blob/v2.14.16/docs/ProgrammingGuideDLSS_G.md' },
  dlss310916: { label: 'NVIDIA DLSS 310.9.16 版本说明', url: 'https://github.com/NVIDIA/DLSS/releases/tag/v310.9.16' },
  reshade680: { label: 'ReShade 6.8.0 项目说明', url: 'https://github.com/crosire/reshade/blob/v6.8.0/README.md' },
};
const catalog = new Map();
const record = (scope, status, detail) => ({ scope, status, detail });
function add(component, versions, label, summary, records, sourceIds, checkedAt = CHECKED_AT) {
  const evidence = { label, summary, records, sources: sourceIds.map(id => SOURCES[id]), checkedAt };
  for (const version of versions) catalog.set(`${component}:${version}`, evidence);
}

add('mfg-renodx', ['1.9.0'], '已整理支持范围与测试记录',
  '1.9.0 分别记录 XMX、NVIDIA 帧生成与 RTX 50 原生功能的状态，各路线的测试结果不能互相替代。', [
    record('RTX 30 · XMX', '已有实卡反馈', 'RTX 3060 Ti 测试版和 RTX 3080 有 XMX 运行反馈；3080 的 Onimusha 测试需将游戏 DLSSG 310.5.2 换为 310.9.x。'),
    record('RTX 20 / 30 · NVIDIA 帧生成', '实卡确认尚未完成', '项目只记录了在 RTX 4070 SUPER 上模拟 RTX 30 的检查；这不等同于 RTX 20 / 30 实卡确认。RTX 20 在该版本说明中列为尚未测试。'),
    record('RTX 50 · Dynamic MFG', '控制原生多帧生成', '不修改 RTX 50 的原生帧生成模块；RTX 5090D 的测试者确认此版本恢复了 Dynamic MFG 开关。'),
  ], ['renodx190']);

add('mfg-renodx', ['1.5.5'], '已有指定环境的功能测试',
  '1.5.5 主要修复 XeMFG 文件部署与同步问题，DLSS-G 后端未变更；公开测试限定于指定硬件与游戏。', [
    record('RTX 4070 SUPER · 驱动 621.01', '已记录游戏内功能检查', 'Elden Ring 修复缺失的 libxess_fg.dll 后可启动 XeMFG；关闭强制垂直同步后记录到 4 倍帧生成。'),
    record('Dragon’s Dogma 2 · XeMFG', '已记录游戏内功能检查', '替换过旧的 libxess_fg.dll 后可启动 XeMFG，记录了 Streamline 路线的 4 倍 / 6 倍运行检查。'),
    record('测试范围', '未包含画质与延迟测量', '上述记录是功能检查，不是所有游戏、显卡的兼容保证，也未测量图像质量或实际输入延迟。'),
  ], ['renodx155']);

const native50 = record('RTX 50', '原生多帧生成 · 菜单控制', 'RTX 50 已原生支持 DLSS 多帧生成；项目不修改 NVIDIA 的帧生成代码，只提供相关菜单控制。');
const nativeIntegration = record('DLSS 多帧生成', '需要游戏原生集成', '需要游戏已有 Streamline DLSS 帧生成集成；可用倍率还取决于显卡、运行库及驱动设置，菜单出现不代表游戏已生效。');
add('mfg-universal',['1.7.2'],'已整理项目支持说明',
  '固定倍率 XeMFG 可复用 RTX 游戏的原生帧生成开关。',[
    native50, nativeIntegration,
    record('XeMFG 接入方式','DX12 · 原生 Streamline 帧生成','RTX 20–50 可在游戏里启停固定倍率 XeMFG，也可选择交换链兼容模式。'),
  ],['universal172','xemfg172'],'2026-11-23');
add('mfg-universal', ['1.7.1'], '已整理项目支持说明',
  '1.7.1 对 DLSS 多帧生成、神经渲染和实验性 XeMFG 分别说明条件，不能把其中一条路线的支持范围用于全部功能。', [
    native50,
    nativeIntegration,
    record('DLSS 5 神经渲染', '需要模型与游戏输入', '要求可用的 SR / DLAA / RR 路径及匹配显卡的模型；1.7.1 新增的 DX11 菜单和神经渲染支持不等于 DX11 DLSS 多帧生成支持。'),
    record('独立 XeMFG', '实验性路线', '可通过独立路线或 OptiScaler 使用；这是另一条帧生成路径，不能替代 DLSS 多帧生成的原生集成要求。'),
  ], ['universal171', 'xemfg171'], '2026-11-19');
add('xemfg-intel', ['3.0.2'], '已整理版本说明与验证范围',
  '独立 XeMFG 使用此版本的 Intel 帧生成与低延迟运行库。游戏需要提供运动矢量和深度。', [
    record('DirectX 12', '实验性路线', 'DX12 可使用游戏启用的 DLSS-G、DLSS 超分或光线重建、XeSS 或 FSR 3.1 及更新版超分输入。'),
    record('Vulkan', '独立 XeMFG', '独立版从 Vulkan 游戏的 DLSS 超分或光线重建获取输入。OptiScaler 插件需要与 Vulkan 适配的宿主。'),
  ], ['intel302', 'xemfg172'], '2026-11-23');
add('mfg-universal', ['1.7.0'], '已整理项目支持说明',
  '1.7.0 将 RTX 20 的 DLSS 多帧生成列为实验性；神经渲染需要另备兼容模型，未沿用后续版本的 DX11 新增说明。', [
    native50,
    nativeIntegration,
    record('RTX 20 · DLSS 多帧生成', '实验性支持', '该版本项目说明将 RTX 20 支持标为实验性；不能据此承诺所有 RTX 20 游戏均可运行。'),
    record('DLSS 5 神经渲染', '模型不包含在组件中', '通过 SR / DLAA / RR 路径接入；项目不提供或自动下载模型，需另备匹配显卡的模型文件。'),
  ], ['universal170']);

add('mfg-universal',['1.8.1'],'已整理版本说明与验证范围',
  '作者改进了无原生 DLSS 游戏的场景输入。1.8.0 的 RTXMFG-Streamline 配套文件可继续使用。使用专用 OptiScaler 宿主时，作者建议单独更新宿主。',[],['universal181'],'2026-12-23');
add('mfg-universal',['1.8.0'],'已整理版本说明与验证范围',
  '首次启动时，配置和日志移至 MFG-Unlocker 目录。已有 DLSS 帧生成的游戏只需要主文件。RTX 显卡在没有 DLSS 的游戏中使用场景输入时，需另装 RTXMFG-Streamline。',[],['universal180'],'2026-12-23');
add('mfg-universal',['1.7.3'],'已整理版本说明与验证范围',
  '作者修复了独立 XeMFG 在部分 DLSS 帧生成游戏中固定输出 2× 的问题。',[],['universal173'],'2026-12-05');
add('encore',['2.7.0'],'已整理项目支持说明',
  '作者为部分 RTX 30 配置启用了光线重建性能优化，并迁移旧版 Encore 192 设置。此处仅列出上游改动，具体可用版本请看 NeuralFrame 验证状态。',[],['encore270'],'2026-12-23');
add('encore',['2.5.2'],'已整理版本说明与验证范围',
  '作者修复了《无人深空》搭配 ReShade 6.8 时的 Vulkan 神经渲染问题，发布时仍待游戏内验证。',[],['encore252'],'2026-12-05');
add('sm86',['0.4.3-bugfix2'],'已整理版本说明与验证范围',
  '作者修复了上个热修复版在 Windows 10 上的加载问题。原版和定制版使用不同的文件指纹。',[],['sm86043fix2'],'2026-12-12');
add('sm86',['0.4.3-bugfix'],'已整理版本说明与验证范围',
  '作者已确认此版存在加载问题，建议改用 0.4.3-bugfix2。',[],['sm86043fix2'],'2026-12-12');
add('optiscaler',['0.10.17'],'已整理版本说明与验证范围',
  '由游戏控制 XeMFG 时，插帧上限也会生效。默认每帧最多插入 3 帧，对应 4×。由 OptiScaler 控制时沿用原有规则。',[],['shy01017'],'2026-12-23');
add('optiscaler',['0.10.16'],'已整理版本说明与验证范围',
  '原版内置私有 Streamline。支持第二、三轮独立画质和首轮计算复用。复用需要兼容的 DX12 路径与模型。',[],['shy01016'],'2026-12-21');
add('optiscaler',['0.10.16+rtxfg'],'已整理版本说明与验证范围',
  '简体中文菜单版支持分轮画质与计算复用，私有 Streamline 单独配套。',[],['shy01016','zh01016'],'2026-12-21');
add('optiscaler',['0.10.11'],'已整理版本说明与验证范围',
  '原包内置私有 Streamline。新增命名预设与 DX12 画面校准。Windows RTX 20/30 系可另选 SR/RR 加速。',[],['shy01011','sm86043fix2'],'2026-12-15');
add('optiscaler',['0.10.11+rtxfg'],'已整理版本说明与验证范围',
  '简体中文菜单版支持命名预设与 DX12 校准。宿主与原版分开核验，私有 Streamline 单独配套。',[],['shy01011','zh01011'],'2026-12-15');
for (const [version,link] of [['0.10.10','shy01010'],['0.10.0+shyvortex','shy0100'],['0.9.97+shyvortex','shy0997']])
  add('optiscaler',[version],'已整理版本说明与验证范围',
    'ShyVortex 原包自带私有 Streamline。神经渲染默认关闭，模型可另选。',[],[link],'2026-12-12');
add('optiscaler',['0.10.10+rtxfg'],'已整理版本说明与验证范围',
  'RTXManager 将简体中文菜单编入宿主。此构建另配私有 Streamline，与同版本原包分开校验。',[],['shy01010','zh01010'],'2026-12-12');
add('optiscaler',['MFG 1.8.1'],'已整理版本说明与验证范围',
  '该专用宿主修复了部分 DX11 游戏启动帧生成时的崩溃。Vulkan 下的 XeFG 输出和 DLSSG 输出的动态倍率仍需 1.7.2 宿主。',[],['xeHost181'],'2026-12-23');
add('optiscaler',['MFG 1.8.0'],'已整理版本说明与验证范围',
  '此宿主为没有 DLSS 的游戏提供 Plugin 输入。Vulkan 下的 XeFG 输出和 DLSSG 输出的动态倍率仍需使用 1.7.2 宿主。',[],['xeHost180'],'2026-12-23');
add('optiscaler',['MFG 1.7.2'],'已整理版本说明与验证范围',
  'dashdogy 发布的 XeMFG 配套宿主，包含许可证和对应源码说明。',[],['xeHost172'],'2026-12-12');
add('sm86',['0.4.3'],'已整理版本说明与验证范围',
  '新增超分模式、帧生成质量和光线重建选项。作者原版与 RTXManager 完整包使用不同的入口文件。',[],['sm86043','managerCatalog'],'2026-12-05');
add('sm86-delta',['0.4.3+rtxfg.1'],'已整理版本说明与验证范围',
  'RTXManager 为《三角洲行动》和 Steam 版《迈尔斯》提供的 0.4.3 R1 专用包。',[],['managerCatalog'],'2026-12-05');
add('optiscaler',['0.10.0'],'已整理版本说明与验证范围',
  '中文 NR / Pre-SR / MFG 构建搭配私有 Streamline 2.14.16，模型可在游戏页另选。',[],['managerCatalog'],'2026-12-05');
add('encore', ['2.5.1'], '已整理版本说明与验证范围',
  '修复 DX12 游戏同时使用 ReShade 附加组件和 DLSS 超分时的启动崩溃。', [], ['encore251'], '2026-11-29');
add('encore', ['2.5.0'], '已整理版本说明与验证范围',
  'MWSR 是 2.5.0 新增的空间超分引擎。也可选择 NIS 或 FSR 1，并调整锐化和抗锯齿。', [
    record('空间超分', '待游戏内验证', 'DX11 / DX12 需要较低的同宽高比窗口分辨率，Vulkan 需要兼容的呈现方式。'),
  ], ['encore250'], '2026-11-20');
add('encore', ['2.4.2'], '已整理版本说明与验证范围',
  '2.4.2 修复原生 Streamline 帧生成倍率受限，以及 DX12 中 XeFG 与超分同时开启时停在 1× 的问题。', [
    record('天国：拯救 II', '原作者游戏内检查', '原作者在这款游戏中检查了修复。其他游戏和显卡的结果仍需分别验证。'),
  ], ['encore242'], '2026-11-16');
for (const component of ['anr','anr-addon']) {
  add(component, ['B20'], '已整理版本说明与验证范围',
    'B20 新增 FP16 scRGB HDR 帧生成。发行包包含通用和 3840×2160 的 Blackwell 模型。', [
      record('DLSS 帧生成输入', '需要游戏提供', '完整包自带 OptiScaler，附加包复用已有安装。游戏中启用 NVIDIA 帧生成。'),
    ], ['anrB20'], '2026-11-20');
  add(component, ['B18'], '已整理版本说明与验证范围',
    'B18 沿用 B16 模型，修复 Windows 上 AMD 显卡遇到 24 位深度缓冲时关闭帧生成的问题。', [
      record('DLSS 帧生成输入', '需要游戏提供', '完整包自带 OptiScaler，附加包复用已有安装。游戏中启用 NVIDIA 帧生成。'),
    ], ['anrB18'], '2026-11-16');
}
add('sm86', ['0.4.2'], '已整理版本说明与验证范围',
  'DX12 游戏的可选 DLSS 或 XeSS 帧生成后端，需要游戏提供 DLSS 帧生成输入。', [
    record('倍率上限', 'DLSS 6× · XeSS 4×', '游戏、驱动和所选引擎共同决定实际倍率。'),
    record('独立分支 Pipo sm86-10', '仅收录发布资料', 'Pipo 的 DX12 包默认预设 C、内核模式 2，标准版默认 A、1。Pipo 作者以 RTX 3070 测试。该分支的帧数设置优先于驱动限制，尚未确认能完整保留驱动限制的配置。'),
  ], ['sm86042', 'pipo10'], '2026-11-20');
add('sm86-delta', ['0.4.2+rtxfg.1'], '已整理版本说明与验证范围',
  '三角洲行动专用 DX12 / Vulkan 包，通过独立运行库加载。', [
    record('倍率上限', 'DLSS 6× · XeSS 4×', '游戏、驱动和所选引擎共同决定实际倍率。'),
  ], ['delta436'], '2026-11-16');
add('sm86-delta',['0.4.2+rtxfg.3'],'已整理版本说明与验证范围',
  '三角洲使用私有 Streamline。Steam 版《迈尔斯》使用独立的 NVIDIA 游戏倍率配置。',[
    record('倍率上限','DLSS 6× · XeSS 4×','游戏、驱动和所选引擎共同决定实际倍率。'),
  ],['delta442'],'2026-11-23');
add('encore', ['2.4.1'], '已整理版本说明与验证范围',
  '2.4.1 新增神经渲染多阶段控制并修复帧生成启动问题；发布记录明确区分自动检查、早期测试反馈和仍待游戏内确认的修复。', [
    record('神经渲染多阶段控制', '实验性功能', '提供 pre / post / final 阶段与最多 4 轮处理；实际可用输入与功能取决于游戏和渲染接口，不能由菜单选项推断生效。'),
    record('原生帧生成 3 倍 / 4 倍启动', '自动检查通过 · 游戏内待确认', '修复启动时帧生成提供方尚未识别而限制为 2 倍的问题；发布记录中的 Stalker 2 修复仍待反馈者确认。'),
    record('Horizon · final 阶段 HUD 闪烁', '自动与回放检查 · 游戏内待确认', '较早候选版本有阶段运行反馈；最终 HUD 修复的自动与回放检查不等同于最终版本的游戏内确认。'),
  ], ['encore241']);
add('encore', ['2.3.0'], '已整理项目支持说明',
  '2.3.0 面向 RTX 20 / 30 / 40 提供帧生成与神经渲染扩展；没有原生 DLSS 的游戏采用实验性接入路线。', [
    record('没有原生 DLSS 的游戏', '实验性路线', '项目说明覆盖 DX11 / DX12 / Vulkan 的扩展接入；功能仍依赖游戏可提供的输入，不能保证所有同接口游戏可用。'),
    record('神经渲染 · final 阶段', '实验性功能 · 默认关闭', '可尝试最终画面神经渲染；运动向量、深度及 HUD 等条件会影响路线与效果，需在具体游戏中检查。'),
    record('RTX 50', '已具备原生功能', '项目说明将 RTX 50 的原生帧生成与 NVIDIA Smooth Motion 单独说明，不将 RTX 50 描述为需要解锁多帧生成。'),
  ], ['encore230']);

const feederModel = record('Feeder 与模型的关系', '模型必须匹配显卡', '发布说明中的原始 310.8.0 和 Lecram 310.8 模型仅适用于 RTX 50；RTX 20 / 30 / 40 需另配对应模型。这是模型限制，不是 Feeder 本身只支持 RTX 50。');
const feeder117 = [
  record('1.17.0 · 32 位桥接', '需要配套宿主', '32 位插件与 64 位辅助宿主需使用配套协议版本；旧版或测试版文件不能随意混用。'),
  record('1.17.0 · 辅助宿主', '已记录离线自检', '辅助宿主搭配 RenoDX 6.1.0 / 7.0.0-rc8 / 8.0.1，在驱动 617.14 上各有 300 次自检记录；这是宿主自检，不是游戏内功能验证。'),
  record('1.17.0 · 64 位输出稳定器', '尚未进行游戏内测试', '发布说明明确将此功能列为未进行游戏内测试，不能把宿主自检结果扩展到该功能。'),
];
const feeder119 = [
  record('1.19.0 · MSAA / OpenGL 修复', '最终修复尚未游戏内测试', '发布记录说明 MSAA 深度提示与 OpenGL 复制路径的最终修复未在游戏内运行；早期测试版的反馈不能替代正式版确认。'),
  record('1.19.0 · 32 位桥接', '需要配套宿主', '32 位插件与 64 位辅助宿主需成套使用；构建成功不代表所有游戏可用。'),
];
add('feeder', ['1.17', '1.17.0'], '已整理版本说明与验证范围', 'Feeder 提供没有原生输入路径时的接入与桥接；模型、宿主自检和游戏测试需要分开看。', [...feeder117, feederModel], ['feeder117']);
add('feeder', ['1.19', '1.19.0'], '已整理版本说明与验证范围', '1.19.0 的最终修复尚未进行游戏内确认；项目中较早的测试版反馈不能自动用于本版本。', [...feeder119, feederModel], ['feeder119']);
add('feeder', ['1.17 + 1.19'], '已整理配套版本的说明', '此配套包含 1.17 与 1.19；以下记录分别标注版本，不把其中一个版本的检查结果用于另一个版本。', [...feeder117, ...feeder119, feederModel], ['feeder117', 'feeder119']);

add('streamline', ['2.14.16'], '已整理功能集成条件',
  'NVIDIA 的 Streamline 帧生成说明用于游戏集成；运行库文件存在不代表游戏已接入对应功能。', [
    record('DLSS 帧生成输入', '需要游戏提供', '集成说明要求深度、运动向量、无 HUD 画面及逐帧常量，且相关缓冲区需在呈现时保持有效。'),
    record('实际功能支持', '由运行时检查', '游戏需查询当前适配器的功能支持；DLSS 帧生成还要求相应 Windows 版本和硬件加速 GPU 计划等条件。'),
  ], ['streamline214']);
for (const component of ['dlss-sr', 'dlss-rr']) {
  add(component, ['310.9.16', '310.9.16.0'], '已提供版本说明',
    'NVIDIA 的 310.9.16 SDK 说明只记录修复与稳定性改进，没有列出逐游戏测试矩阵。', [
      record('310.9.16 发布内容', '修复与稳定性改进', '这是 SDK 的发布说明，不用于证明本地 DLL 的身份、具体游戏的兼容性或实际画质。'),
    ], ['dlss310916']);
}
add('reshade', ['6.8.0'], '已整理插件加载说明',
  'ReShade 是后处理与插件宿主；它能加载 Add-on，不代表各插件提供的神经渲染或帧生成功能都可用。', [
    record('Add-on 扩展', '宿主能力', '项目说明允许用扩展 DLL 增加 ReShade 或应用功能；具体插件的输入要求、显卡范围及测试记录需查看该插件项目。'),
  ], ['reshade680']);

function projectEvidence(component, version) {
  // Accept only the conventional release-tag prefix. Do not strip prerelease
  // suffixes, infer semver ranges, or map model names with the same DLL version.
  const exactVersion = typeof version === 'string' ? version.trim().replace(/^v(?=\d)/, '') : '';
  const evidence = typeof component === 'string' && catalog.get(`${component}:${exactVersion}`);
  if (!evidence) return {
    label: '暂未整理此版本说明',
    summary: '尚未整理这个版本的项目说明与测试记录，不代表它不兼容。能否应用另按 NeuralFrame 的接入情况与游戏条件判断。',
    records: [], sources: [], checkedAt: null,
  };
  return {
    label: evidence.label, summary: evidence.summary,
    records: evidence.records.map(item => ({ ...item })),
    sources: evidence.sources.map(item => ({ ...item })), checkedAt: evidence.checkedAt,
  };
}

// Exact external-link allowlist consumed by the main process. No remote input
// or arbitrary repository path can add a URL to this list.
function projectEvidenceSources() {
  return [...new Set(Object.values(SOURCES).map(source => source.url))];
}

module.exports = { projectEvidence, projectEvidenceSources };
