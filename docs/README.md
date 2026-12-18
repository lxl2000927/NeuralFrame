# NeuralFrame 使用与开发手册

适用于 **NeuralFrame 0.1.8 · Windows x64**。第一次使用时，先添加游戏并选中实际渲染的 EXE；游戏页会按它的图形 API、可用输入和本机显卡列出方案。[项目首页](../README.md) · [下载与校验](#下载安装)

## 目录

| 章节 | 常用入口 |
| --- | --- |
| [安装与首次配置](#安装与首次配置) | [找游戏](#找游戏与检查兼容性) · [预览并应用](#配置与应用) |
| [游戏适配与补帧路线](#游戏适配与补帧路线) | [原生 DLSS-G](#原生-dlss-g) · [Radeon 与无原生补帧](#radeon-与没有原生补帧的游戏) · [RTX Encore](#rtx-encore-部署指南) |
| [组件来源与用途](#组件来源与用途) | [下载与导入](#下载入库与历史版本) · [模型对照](#模型列表怎么看) · [插件和运行库](#插件与帧生成) |
| [画质与补帧参数](#画质与补帧参数) | [资源开销与模型](#渲染资源开销与神经渲染) · [引擎倍率](#帧生成) · [鸣潮](#鸣潮独立加载) |
| [游戏内面板](#游戏内面板) | [Home 单遍调校](#home-单遍调校) · [F7 与 F8](#f7-监控与-f8-实时控制) · [Feeder](#feeder-实时参数) |
| [诊断、恢复与设置](#诊断恢复与设置) | [验证输出或回滚](#运行诊断回滚与恢复) · [数据迁移、清理与更新](#桌面设置与数据) |
| [开发与构建](#开发与构建) | [从源码运行](#运行桌面应用) · [回归测试](#桌面与组件测试) · [打包](#制作发行包) |
| [版本与验证记录](#版本与验证记录) | [发行说明](#版本记录) · [待实机验证](#待实机验证) · [测试与历史资料](#项目沿革与原始记录) |

<a id="功能与操作指南"></a>

## 安装与首次配置

### 下载安装

| 0.1.8 发布文件 | 什么时候选 |
| --- | --- |
| [Windows x64 安装版](https://github.com/lxl2000927/NeuralFrame/releases/download/v0.1.8/NeuralFrame-0.1.8-Setup-x64.exe) | 需要选择安装目录、创建快捷方式、从系统卸载。 |
| [Windows x64 便携版](https://github.com/lxl2000927/NeuralFrame/releases/download/v0.1.8/NeuralFrame-0.1.8-Portable-x64.exe) | 直接运行单个 EXE。用户设置和组件缓存仍使用应用数据目录。 |
| [带原生组件的源码包](https://github.com/lxl2000927/NeuralFrame/releases/download/v0.1.8/NeuralFrame-0.1.8-Source.zip) | 从源码运行或重新打包时，需要中文面板、预加载器和 F8 桥接。[构建步骤](#开发与构建) |

需要核对文件时，在 PowerShell 运行 `Get-FileHash .\NeuralFrame-0.1.8-Setup-x64.exe -Algorithm SHA256`，按文件名对照发行清单。便携版和源码包用相同方法。[SHA-256 清单](https://github.com/lxl2000927/NeuralFrame/releases/download/v0.1.8/SHA256SUMS.txt)

### 找游戏与检查兼容性

- **首页 → 扫描游戏库** 会发现可识别的本机游戏。首页支持按游戏名或已收录的别名搜索，按回车打开首个结果。「继续配置」打开上次配置的游戏，下方保留最近配置的另外 8 款和收藏。两个列表可独立滚动。小窗口下可点按或拖动「最近配置 / 收藏」切换，切回时会保留各自的滚动位置。「查看全部游戏」进入游戏页，可按平台分组、更换封面或隐藏游戏。要找回隐藏项，进入「设置 → 游戏库与扫描 → 已隐藏的游戏」。
- **游戏 → 添加游戏** 用来选单个游戏目录；**添加扫描文件夹** 用来长期扫描整个库。商店不同或路径不同的副本要分别配置。每个游戏若有多个 EXE，优先核对实际进入场景的程序。
- **游戏 → 批量扫描** 在部署前检查多款游戏的位数、API、已识别输入和候选路线。可导出 JSON 或 CSV，也可保留未完成的报告。「待确认」的条目适合到游戏详情检查 EXE 或图形 API。
- **画质与补帧 → 更多操作 → 重新检测文件** 会重新检查当前游戏。游戏升级、改用 DX12 启动或装入新的宿主后，可用它更新识别结果。联网游戏和带反作弊的程序按游戏方规则操作；部分路线会直接阻止部署。

中文界面会在首页和游戏页显示已核对的中文名。英文原名仍可搜索，悬停游戏列表中的名称可查看原名。游戏名表直接取自 [Wikidata](https://www.wikidata.org/wiki/Wikidata:Data_access)，本机查询无需联网。Steam、GOG、Xbox 和 Epic 优先按商店标识匹配。独立客户端会核对程序信息和安装结构，例如《白银之城》和《蓝色星原：旅谣》。同名且无法区分的条目保留原名，手动命名优先。

如果已有扫描记录但缺少名称信息，游戏库会核对上次识别到的主程序。以后更新名称表时，游戏库会用已核对的名称重新匹配译名，无需重新扫描游戏目录。

### 配置与应用

1. 在「游戏 → 画质与补帧 → 安装与运行环境」核对 EXE、位数与图形 API。先看推荐方案；需要改用其他引擎时，按游戏能提供的输入选择。[游戏适配与补帧路线](#游戏适配与补帧路线)
2. 选择模型、渲染资源开销和补帧参数。在「当前方案组合」对照已部署值、待应用值及共用运行库。需要复用配置时可保存或导出预设，载入预设会先生成可撤销的草稿。[画质与补帧参数](#画质与补帧参数)
3. 关闭游戏，按提示准备组件，再点「预览并应用」。核对目标目录和变更文件后确认。若要固定版本，在「组件与版本 → 自定义组件版本」打开对应组件的版本框，输入版本号筛选，点选或按回车加入配置草稿。核对后再应用，组合稳定后可锁定。[下载与选版](#下载入库与历史版本)
4. 重启游戏并进入实际场景，在「部署验证」检查本次会话的文件、已加载模块及输出。要核对倍率或撤销部署，可直接打开[运行诊断、回滚与恢复](#运行诊断回滚与恢复)。

## 游戏适配与补帧路线

选路线前，先确认游戏在当前显卡上开放哪些输入。超分辨率（SR）重建画面，帧生成（FG）插入中间帧。一款游戏可能只提供其中一项。

| 本机情况 | 首先查看 |
| --- | --- |
| Radeon，游戏没有原生补帧 | 按 DX12、Vulkan 和是否已有 OptiScaler 宿主选择。[Radeon 输入与路线表](#radeon-与没有原生补帧的游戏) |
| RTX，游戏没有原生 DLSS 超分 | 游戏页列出 Feeder、RenoDX DLSS Tool 等适配方式。无原生帧生成的 64 位离线游戏还可查看 [RTX Encore](#rtx-encore-部署指南)。 |
| 游戏能启用原生 DLSS-G | 查看显卡适用的 NVIDIA MFG、ANR 或 sm86 插件，再比较引擎的倍率设置。[组件与发布者](#插件与帧生成) · [倍率表](#帧生成) |

### 安装环境

| 参数 | 可选值与作用 |
| --- | --- |
| 可执行文件 | 选实际渲染游戏的 EXE。一个目录可能同时有启动器、DX11 和 DX12 程序；组件探测和预览针对选中的程序。 |
| 渲染 API | 默认自动检测。可指定 DirectDraw、DirectX 8 / 9 / 10 / 11 / 12、Vulkan、OpenGL。手动值用于匹配游戏实际启动模式，游戏本身的渲染器仍在启动参数或游戏设置中选。 |
| 实现方案 | 按当前 EXE、渲染 API、原生超分/补帧输入及显卡自动推荐首选方案，并以能力标签直观对比所有候选（原生 DLSS、Feeder、OptiScaler、RenoDX、ANR FG、sm86、XeMFG、OptiFG、RTX Encore 等），可随时点「恢复推荐方案」一键切回。 |
| ReShade 加载文件 | 适用路线可在 `dxgi.dll`、`d3d11.dll` 之间选择，决定游戏通过哪个文件加载 ReShade。可选项受渲染接口限制。 |
| OptiScaler 构建 / 引擎版本 | 指定部署的宿主或插件版本。历史版能否使用取决于对应文件指纹与设置协议；更换版本前先查看现有配置是否兼容。[组件来源](#组件来源与用途) |

### OptiScaler 0.10.11

已安装 0.10.11 的游戏可以在「画质与补帧」打开主程序旁的 `nr-presets` 文件夹。先在游戏中按 Insert 进入 DLSS Neural Rendering 保存命名预设。管理器可将渲染顺序、模型工作分辨率、渲染次数和首轮强度填入草稿，预览确认后才写入。载入预设不会开启 NR，切换构建和还原部署均保留玩家预设。

完整预设和画面校准在游戏内操作。校准需要 DX12 且 NR 正在运行，取消可还原参数，提前停止可保留当前最佳值。该版预设不包含逐通道分辨率和通道借用。

Windows 的 RTX 20/30 系列可为 **ShyVortex 0.10.11 原版** 单独选择超分加速（SR）和光线重建加速（RR）。RR 还需要 R580 或更新驱动。优先复用已校验的 [sm86 0.4.3-bugfix2 原包](https://github.com/sdli1995/dlssg_for_sm86/releases/tag/0.4.3-bugfix2)，缺少缓存时先显示下载清单。应用后在游戏菜单启用 RTX 20/30 MFG 解锁器，保存并重启游戏。扩展使用 OptiScaler 私有目录，保留游戏原生 DLSS。简体中文菜单版采用不同的宿主文件，不能混装此原版扩展。

### 原生 DLSS-G

《白银之城》客户端选择原版 sm86 0.4.3-bugfix2 和 XeSS 补帧时，游戏页及部署预览会提示运动矢量兼容风险。可切回 DLSS 补帧。NeuralFrame 不会改写或锁定游戏的 `Engine.ini`。

有原生 DLSS-G 输入时，可按当前显卡和 API 选择 NVIDIA 帧生成、ANR 或 sm86。RTX 50 支持原生多帧生成；其他显卡可用的社区引擎在游戏页列出。ANR 完整包提供宿主，附加包要求游戏已有能加载自定义提供程序的 OptiScaler 宿主。启用游戏内 NVIDIA 帧生成后，再检查实际输出。[引擎与支持条件](#插件与帧生成) · [各引擎的倍率设置](#帧生成)

Steam 版《漫威蜘蛛侠：迈尔斯·莫拉莱斯》以 AppID `1817190`、Steam 安装目录和 `MilesMorales.exe` 三者匹配为准。DX12 且存在 DLSS 帧生成输入时，可选择 R3，并从游戏页同步该游戏的 NVIDIA 倍率。三角洲使用自己的私有 Streamline 目录。《迈尔斯》的 R3 只在明确选择更新原生 Streamline 时，才会同时更新主程序旁已集成的帧生成插件与入口。[RTXManager 游戏设置](https://github.com/pandaligx/RTX-FG-Manager/blob/v4.3.42/rust/src/miles_profile.rs)

### Radeon 与没有原生补帧的游戏

游戏页的「画质与补帧」会按所选的 64 位游戏程序显示可用组件。XeMFG 默认使用 MFG Unlocker 1.7.2 和 Intel XeFG，下载 1.7.3 后也可在游戏页选用，OptiFG 则使用 OptiScaler 宿主自带的 AMD FSR 帧生成。遇到带反作弊保护的游戏会停止部署。[XeMFG 上游安装说明](https://github.com/dashdogy/MFG-Unlocker/blob/v1.7.2/docs/install.md) · [OptiFG 输入和输出设置](https://github.com/Dagherbou/OptiScaler_DLSSNR/blob/v0.2.0-patch1/OptiScaler.ini#L16-L38)

| 游戏和已有组件 | 可选路线 | 游戏内操作 |
| --- | --- | --- |
| RTX 20–50，DX12 且游戏原生集成 Streamline DLSS 帧生成 | 独立 XeMFG，固定倍率 | 「自动」使用游戏里的帧生成开关，遇到兼容问题可选择交换链模式。 |
| DX12，有可启用的 DLSS、XeSS 或 FSR 3.1 及更新版超分，或可用的原生 DLSS-G、DLSS 光线重建接口 | 独立 XeMFG，按需准备 Intel XeSS SDK 3.0.2 的 FG 与 XeLL 运行库 | 启用游戏实际提供的输入。使用超分输入时，关闭游戏自带的 FSR 或 XeSS 补帧。管理器默认 2×，可设至 6×。 |
| Vulkan，游戏实际开放 DLSS 超分或光线重建输入 | 独立 XeMFG | 启用游戏提供的对应模式。只有 XeSS、FSR 或 DLSS-G 文件时，独立路线缺少可读的 Vulkan 输入。 |
| DX12，已有已识别的 OptiScaler 10 宿主、配套 Intel 运行库和可用的超分输入 | XeMFG 插件 | 配置使用 Upscaler 输入、XeFG 输出，在 OptiScaler 游戏内菜单设置倍率。Vulkan 的插件路线另需作者适配版宿主。 |
| DX12，已有 0.2.0-patch1 或 0.8.92-presr 宿主及配套 AMD 运行库，游戏提供可读取的超分输入，包括部分以 DLL 提供 FSR 2 或 FSR 3.0 的游戏 | OptiFG · AMD FSR 帧生成 | 在游戏中启用超分，在 OptiScaler 菜单查看补帧状态。该路线复用宿主的 AMD 运行库。 |
| 游戏缺少上述输入，Windows 使用受支持的 Radeon RX 显卡或 Radeon 700M / 800M 系列核显 | 驱动补帧 AFMF | 在 AMD Software 中按游戏开启。RX 6000 系列需要独占全屏。 |

独立路线会在游戏程序旁放置 `version.dll` 和 `RTXMFG-XeSS` 目录。重启游戏后按 Backspace，可在 XeMFG 菜单中查看输入和运行状态。部分游戏只加载上游列出的其他文件名，管理器的独立部署目前只覆盖能加载 `version.dll` 的游戏。插件路线复用已安装的宿主，保留玩家的其他 INI 设置。[上游逐游戏加载兼容表](https://github.com/dashdogy/MFG-Unlocker/blob/v1.7.2/docs/compatibility.md#games)

独立 XeMFG 无法读取内置的 FSR 2 或 FSR 3.0。OptiFG 对旧 FSR 的自动识别要求匹配的超分库和 DX12 后端。静态集成、DX11 版 XeSS 或单独的 FG 库都不足以确认该路线。DX12 的 XeMFG 还需要显卡和驱动支持 Shader Model 6.4。缺少深度或合适的运动矢量时，实际补帧可能无法启动。缺少无 HUD 画面时，界面会随场景一起插值。[OptiFG 如何读取超分输入](https://github.com/Dagherbou/OptiScaler_DLSSNR/blob/v0.2.0-patch1/OptiScaler/inputs/FG/Upscaler_Inputs_Dx12.cpp) · [XeMFG 输入与限制](https://github.com/dashdogy/MFG-Unlocker/blob/v1.7.2/docs/xemfg.md) · [OptiScaler 宿主要求](https://github.com/dashdogy/MFG-Unlocker/blob/v1.7.2/docs/optiscaler.md) · [AMD AFMF 条件](https://www.amd.com/en/products/software/adrenalin/afmf.html)

### RTX Encore 部署指南

Encore 用于 Windows 上的 64 位离线 RTX 游戏，支持 DX11、DX12 和 Vulkan。新增帧生成要求目标目录未检测到原生 FG 文件；鸣潮使用独立加载路线。管理器检测到已知反作弊组件时会阻止部署。[上游安装条件](https://github.com/SilyNoMeta/rtx-encore/blob/v2.5.0/docs/INSTALLATION.md)

在游戏页的「画质与补帧 → 安装与运行环境」选择 **RTX Encore**。首次安装推荐 2.5.1，已有安装保持当前引擎。下载 2.5.2 后可在游戏页选用，也可选择已入库的原版 2.3.0、2.4.1、2.4.2 或 2.5.0。关闭游戏后调整参数，点击「预览并应用 Encore 配置」，检查变更并确认。重新启动游戏后按 **Insert** 打开 Encore 面板。

<a id="rtx-encore"></a>

#### Encore 参数

空间超分时将输出设为屏幕分辨率。DX11 / DX12 需以同宽高比的小窗口运行，Vulkan 需使用兼容的呈现格式。[上游空间超分说明](https://github.com/SilyNoMeta/rtx-encore/blob/v2.5.0/docs/GAMES-WITHOUT-DLSS.md)

| 参数 | 取值 | 对画面或运行的影响 |
| --- | --- | --- |
| DLSS 帧生成倍率 | 关闭、2×–6× | 指定 Encore 的生成倍率。5×、6× 标为实验性；缺少独立 HUD 输入时，界面也可能参与插帧。 |
| 运动估计来源 | 优先游戏矢量、Encore、Shader（vort）、Optical Flow 质量 / 速度 | 决定如何估算物体位移。优先游戏矢量时，缺失输入会回退到估计；可在镜头平移、物体边缘或 HUD 附近比较重影。 |
| 附加超分引擎 | 关闭、NVIDIA DLSS；已适配的 2.5.0–2.5.2 另有 MWSR、NIS、FSR 1 | 适用于没有原生 DLSS SR 的目标。附加 DLSS 采用游戏分辨率 / DLAA；后三项按单帧做空间缩放。DX11 / DX12 单维最多放大两倍。 |
| 空间超分锐化 | 0–100%，默认 30% | 增强缩放后的边缘。看文字和高对比轮廓是否出现亮边，再决定是否继续提高。 |
| 空间超分抗锯齿 / 处理位置 | 关闭、SMAA 1x、FXAA 3.11；缩放前 / 后 | 缓和空间缩放时的锯齿，HUD 也参与。SMAA 另有低、中、高、极高四档。 |
| 原生 DLSS 超分比例 | 跟随游戏、DLAA、极高质量、质量、平衡、性能、超高性能、自定义 | 只在游戏已有 DLSS SR 时显示，控制送入超分的渲染尺寸。自定义按整数百分比填写，2.3.0 为 50–100%，已适配的 2.4.1 起为 33–100%。 |
| Encore 神经渲染 / 模型 | 关闭或启用，选择模型文件 | 可单独开启。当前接受 310.8.0 / 310.9.16 模型协议，还会检查模型文件身份与实际 GPU 架构。 |
| NR 工作分辨率 / 自定义比例 | 跟随渲染、输出分辨率、质量、平衡、性能、超高性能、自定义 33–100% | 只决定 NR 推理的工作尺寸。新配置自定义值为 75%；已有 JSONC 缺少比例时按引擎默认 67% 读取。 |
| NR 处理次数 / 逐遍处理位置 | 1–4 遍；每遍可跟随全局、超分前、超分后或最终画面 | 新配置 1 遍。逐遍位置需已适配的 2.4.1 或更高版本。混合位置要求兼容原生 DLSS；超分前实验路线与 RR / DLAA 不兼容。 |

#### Encore 部署与恢复

在「Encore 配套运行库」分别勾选 FG、SR 和 NR 所需文件。「仅安装补丁」会关闭依赖外部运行库的功能。预览列出必需、选装及可复用的游戏原件。新增 FG 使用 DLSS-G 310.9.16 与 Streamline 2.14.16；下载包和游戏文件按版本清单核验。[引擎指纹](../src/core/engine-packages.js) · [配套运行库](../src/core/runtime-catalog.json)

加载器在 `version.dll`、`dinput8.dll`、`winmm.dll`、`dxgi.dll` 中依序选择一个空闲名称。发现冲突会停止部署。还原前会核对已部署文件，保留复用的游戏原件；切换涉及共享 Vulkan 层的路线时，按预览提示先还原。

`rtx-encore.jsonc` 保留注释和未管理的字段。配置损坏、字段重复或协议不兼容时会停止写入。启用新增 FG 会关闭 Smooth Motion。读取已有 FG 配置时，`mode: game` 默认 2×，`mode: fixed` 未指定倍率时默认 4×。草稿按游戏和 EXE 保存。[配置界面](../ui/src/features/EncorePanel.tsx)

## 组件来源与用途

在「组件」点某个版本，可查看作者项目、发布记录、本地文件和 NeuralFrame 的部署条件。组件详情区分了项目作者、定制包提供者和实际下载地址。版本号相同的原包与定制包会分开校验，更新目录不会替换游戏里已选的版本。

> 公共索引提供版本和校验信息。超过 24 小时未更新时，组件页会标注保留的旧记录和上次成功同步时间。过期记录不会触发自动替换，也不能用于判定作者已撤回某个版本。

### 选择原作者构建

1. 在「组件」搜索作者或项目名。下载已适配的版本后，在游戏页的「安装与运行环境」选择对应构建。列表会保留已安装和已选的旧版本。
2. 在已适配的 OptiScaler Pre-SR 构建中，可按游戏调整渲染顺序、模型工作分辨率、渲染次数和首轮强度。只修改参数时，预览只会列出受管理的 OptiScaler.ini 变更。没有修改的自定义字段以及模型开关继续沿用当前值。原作者包保留游戏内菜单的原始语言。如需简体中文的 Insert 菜单，可选对应的 RTXManager 定制包。
3. sm86 的四项原生运行库更新默认关闭。SR、RR、FG 的 310.9.16 版本直接取自 [NVIDIA DLSS](https://github.com/NVIDIA/DLSS/tree/9981c6350dc58c0ce21f024fd65e31e851c31689)。Streamline 2.14.16 使用 [RankFTW 精简包](https://github.com/RankFTW/rhi-repo/releases/tag/streamline-2.14.16.0-v2)，其中 11 个 DLL 逐个与 [NVIDIA SDK](https://github.com/NVIDIA-RTX/Streamline/releases/tag/v2.14.16) 比对，许可从上游获取。
4. 若定制渠道暂时不可用，组件页会保留上次记录并标明刷新情况。原包仍可检索。已由其他管理器接管的文件继续按原规则保护。

### 下载、入库与历史版本

页面顶部的「公共索引」统计远端发布记录，包含仅提供说明的历史版本。列表会把发布记录与软件配套包、本机已有版本合并。分类栏的「全部」包含软件内置组件，右侧的「显示」只统计当前筛选范围，默认折叠软件内置组件。点击「软件内置」可单独查看，也可以在列表底部选择「显示软件内置组件」。

| 入口 | 用途 |
| --- | --- |
| 组件 → 检查更新 | 默认读取[公共版本索引 v2](https://raw.githubusercontent.com/lxl2000927/NeuralFrame/component-index/versions-v2.json)，无需登录。旧客户端仍可读取 [v1 索引](https://raw.githubusercontent.com/lxl2000927/NeuralFrame/component-index/versions-v1.json)。索引计划每两小时生成一次，页面分别显示生成和检查时间。展开「历史版本」查看同一组件的其他构建。 |
| 下载源设置 → 版本查询 | 需要直接查询上游时，可选填自己的 GitHub Token。只需公共仓库的读取权限。验证通过后，Token 仅加密保存在本机，只用于 GitHub API 的额度和版本查询。可随时更换或移除。 |
| 下载入库 / 导入 | 为本机组件库准备发布包、单个 DLL 或插件。导入时先选组件类型，再选文件。进入对应游戏的「组件与版本」选择要应用的版本。 |
| 下载源设置 | 无镜像时直连 GitHub。填写自定义镜像前缀后选择「GitHub 优先」或「镜像优先」，首选源失败时回退。文件身份仍依官方元数据和本版固定清单核对。 |
| 组件 → 版本行 | 查看当前下载进度。点击「排队中 · 取消」可移出等待项。下载阶段暂停会保留可续传的数据，「取消并清理」会删除该任务的临时分段。 |
| 组件 → 缓存管理 | 查看占用并清理未引用、可重新下载的版本和临时文件。手动导入的文件、内置组件、游戏选中版本和恢复备份受到保护。 |
| 组件 → 删除版本 | 勾选一个或多个本地版本，再点击「删除所选版本」。列表会标出受保护的版本；游戏选择、部署或回滚记录正在引用的版本无法删除。 |
| 附加组件 | 添加自己的 `.addon` 或 `.addon64`，填写名称、标签与说明。同名文件一次可启用一个；下次通过 64 位「原生 DLSS + ReShade」安装时附带。移除条目会保留原文件。 |

短时间重复检查会复用本机结果。公共索引失效或超过 24 小时时，程序会尝试匿名查询。若已设置 Token，程序优先查询上游，用公共索引补齐查询失败的仓库。遇到限流时会尽量从发布页核对最新版本，并保留已缓存的历史记录。仅有发布记录、缺少校验值的版本仍无法直接下载。

#### 版本核验

检查更新时，已知版本会标明「下载后可在游戏页选择」，需要检查实际文件的版本标为「下载后自动核验」。核验通过后可到游戏页选版，待适配的版本可在详情中查看原因。确认游戏的部署预览后才写入游戏目录。

组合按游戏路线选择。例如在「XeMFG 独立帧生成」中，可同时选择支持 XeMFG 的 MFG 引擎和已核验的 Intel XeSS 帧生成与 XeLL 版本。「XeMFG · OptiScaler 插件」使用宿主的配套文件。若草稿里选的引擎或 SDK 已从组件库删除，重新选择本地版本或推荐组合后即可预览。

- DLSS SR、FG、RR 的 310.9 系列补丁会核对来源、实际文件版本和加载接口。原生 FG、RR 还要匹配游戏上的原生 DLL。固定配套的多帧生成路线继续检查自己的支持范围。
- 独立 XeMFG 支持选择同一 Intel XeSS SDK 3.0 系列中经核验的 XeSS 帧生成与 XeLL 组合。检查覆盖两份 DLL、公共接口头文件和随包许可。XeMFG 的 OptiScaler 插件路线使用游戏宿主的运行库。
- Feeder 1.17 和 1.19 系列会比对客户端、宿主、着色器、辅助插件和 Vulkan 层。功能文件一致的重打包版本可选用对应运行库组合，协议或文件有变化时显示待适配。Streamline 历史包可在组件页查看及留存。
- RenoDX 神经渲染和多通道插件会核对插件指纹和包内文件。仅调整说明文件的重打包版本可在对应游戏中选择，插件本体或依赖变化则显示待适配。游戏页会把部署文件完全相同的已核验版本列在同一选项中。

配套包的来源、大小和 SHA-256 记录在清单中。检查更新可发现其他发布版本，文件核验结果决定能否在游戏页选用。清除自定义版本指定后，下次应用会恢复跟随推荐组合。[配套包清单](../src/core/runtime-catalog.json) · [版本发现规则](../src/core/component-definitions.js) · [版本身份与适配](../src/core/component-compatibility.js)

### 超分与模型

| 组件 / 文件 | 解决什么问题、在什么条件下使用 | 作者项目与发布来源 |
| --- | --- | --- |
| DLSS 超分辨率（SR） · `nvngx_dlss.dll` | 将较低分辨率的渲染画面重建为输出画面。游戏已有 DLSS 时，可通过适配路线管理运行库。基准组合 310.9.1，更新组合 310.9.16。 | NVIDIA 提供 DLSS。组件库同时扫描 RankFTW 的发布包。[NVIDIA DLSS](https://github.com/NVIDIA/DLSS) · [RankFTW 发布库](https://github.com/RankFTW/rhi-repo/releases) |
| DLSS 帧生成（FG） · `nvngx_dlssg.dll` | 在受支持的路线中生成中间帧。原生路线需要游戏的 DLSS-G 接口提供运动矢量、深度等输入。与 SR 分开记录，可在游戏页分别核对磁盘版本。 | NVIDIA 提供运行库，RankFTW 发布库提供部分可发现版本。[NVIDIA DLSS](https://github.com/NVIDIA/DLSS) · [组件发布源](https://github.com/RankFTW/rhi-repo/releases) |
| DLSS 光线重建（RR） · `nvngx_dlssd.dll` | 在游戏接入 RR 时重建有噪声的光追画面。原生游戏可选择已核验的 310.9 系列运行库，固定配套路线使用各自的组合。 | [NVIDIA DLSS](https://github.com/NVIDIA/DLSS) · [RankFTW 历史包](https://github.com/RankFTW/rhi-repo/releases?q=dlssd) · [本版配套清单](../src/core/runtime-catalog.json) |
| NVIDIA Streamline · `sl.interposer.dll`、`sl.common.dll` 等 | 在游戏与各功能运行库间传递输入。DLSS-G 模块负责接入补帧，Reflex 和 PCL 模块按路线配套。管理器按组合处理 2.13 与 2.14.16。 | [NVIDIA Streamline](https://github.com/NVIDIA-RTX/Streamline) · [DLSS-G 集成说明](https://github.com/NVIDIA-RTX/Streamline/blob/v2.14.16/docs/ProgrammingGuideDLSS_G.md) |
| DLSS 神经渲染（NR） · `nvngx_dlssnr.dll` | 由兼容插件调用模型处理画面。选择时同时核对发布者、DLL 指纹和 GPU 架构；同名模型可能包含不同内核。 | [SmarterGamers 发布包](https://github.com/SmarterGamers/SmarterGamers-DLSS5-Swapper/releases) · [RankFTW 发布包](https://github.com/RankFTW/rhi-repo/releases) · [模型目录](../src/core/neural-models.js) |

#### 模型列表怎么看

| 界面中的模型 | 版本身份与适用范围 |
| --- | --- |
| 310.8.SF-v2 · SmarterGamers / RankFTW | 两个独立文件，目录中的 DLL 版本分别为 310.8.0.0、310.8.2.0。均记录 sm_75、86、89、120，归档和 DLL 各有自己的指纹。 |
| 310.9.16 · RankFTW | 独立的 NR 模型，目录记录以上四种架构。选择同版本号的 SR 或 FG 运行库需要到运行库设置中操作。 |
| 310.8.0-RTX40 / 310.8.SF | 早期 Ada 移植版的目录记录为 sm_89、120；ShortFuse v1 另有 sm_75、86。可通过本地导入识别对应文件。 |
| 310.8.Lecram / 310.8.0 Stock | 目录标为 Blackwell sm_120。Stock 条目没有固定 DLL 指纹，遇到只有目录记录的模型，以实际文件检查和游戏页的适配结果为准。 |

### 插件与帧生成

| 组件 | 带来的功能与适用条件 | 作者项目与本版来源 |
| --- | --- | --- |
| RenoDX 神经渲染插件 | `renodx-dlss5.addon64` 在 ReShade 路线中调用 NR 模型，提供结构、色调、遮罩等画面控制。配套 8.5.0-rc10，模型单独选。 | ShortFuse 维护实现，RankFTW 提供构建。[RenoDX](https://github.com/clshortfuse/renodx) · [8.5.0-rc10](https://github.com/RankFTW/rhi-repo/releases/tag/renodx-dlss5-8.5.0-rc10) |
| RenoDX 多通道插件 / DLSS Tool | `renodx-dlss.addon64` 为多通道处理或适配的呈现路线提供另一种入口。配套 SF 26.1003.2350，游戏页依 EXE 位数和 API 列出路线。 | [ShortFuse / RenoDX](https://github.com/clshortfuse/renodx) · [RankFTW 多通道构建](https://github.com/RankFTW/rhi-repo/releases/tag/renodx-dlss-SF-26.1003.2350) |
| MFG 多帧生成插件 · RenoDX | `renodx-mfgunlock.addon64` 通过 ReShade 插件管理社区补帧。配套 1.5.5。RTX 20–40 的支持依后端和游戏而异，RTX 50 使用原生 MFG 控制。详情中的测试机型与驱动对应具体版本。 | [mavismmg / MFGAdaUnlock-RenoDx](https://github.com/mavismmg/MFGAdaUnlock-RenoDx) · [1.5.5 版本说明](https://github.com/mavismmg/MFGAdaUnlock-RenoDx/blob/1.5.5/docs/releases/1.5.5.md) |
| MFG 多帧生成插件 · Universal | `MFGUnlocker.dll` 提供独立加载、游戏内补帧控制和部分路线的 NR。《鸣潮》推荐 1.7.2，保留原游戏运行库。OptiScaler 的 DLSS MFG 插件有单独的 1.7.0 配套包；XeMFG 默认使用 1.7.2。下载 1.7.3 后，可在《鸣潮》独立加载器、独立 XeMFG 和 XeMFG 的 OptiScaler 插件路线中选择。 | [1.7.3](https://github.com/dashdogy/MFG-Unlocker/releases/tag/v1.7.3) · [dashdogy / MFG-Unlocker 1.7.2](https://github.com/dashdogy/MFG-Unlocker/releases/tag/v1.7.2) · [1.7.0](https://github.com/dashdogy/MFG-Unlocker/releases/tag/v1.7.0) |
| Intel XeSS 帧生成与 XeLL | SDK 3.0.2 的 `libxess_fg.dll` 提供 XeFG 帧生成，`libxell.dll` 提供低延迟运行库。独立 XeMFG 搭配 MFG Unlocker 工作；插件模式还须识别可用的 OptiScaler 10 宿主与配套 Intel 文件。Radeon 能否使用取决于游戏开放的输入。 | [Intel XeSS SDK 3.0.2](https://github.com/intel/xess/releases/tag/v3.0.2) · [XeMFG 接入说明](https://github.com/dashdogy/MFG-Unlocker/blob/v1.7.2/docs/xemfg.md) |
| ANR FG · 完整包 | 带宿主、ANR 提供程序、模型与配置。0.1.8 配套 B20，目标是有原生 DLSS-G 输入的 64 位 DX12 / Vulkan 游戏。支持的 Radeon 等 FP16 显卡可使用 ANR 补帧；联用 DLSS 神经渲染还须原生 DLSS 超分和兼容 NVIDIA GPU。 | [apex-compute / ANR](https://github.com/apex-compute/ANR) · [B20 完整包与插件包](https://github.com/apex-compute/ANR/releases/tag/FG-V.B20) |
| ANR FG · OptiScaler Add-on | 同作者的轻量插件包，只补齐 ANR 提供程序与模型。管理器先检查目标 EXE 能加载的现有宿主是否支持自定义提供程序。完整包和 Add-on 分别记录 B01–B20 历史。 | [apex-compute / ANR 发布历史](https://github.com/apex-compute/ANR/releases) |
| Dlssg_for_sm86 · 标准版 | 适用于有 DLSS-G 输入的 64 位 DX12 游戏。新配置默认选择作者的 0.4.3-bugfix2。0.4.3、0.4.2 原版和同版本定制包可单独选择。回退到 0.4.2 时隐藏新版专有的补帧质量、光线重建和扩展超分选项。 | [sdli1995 原包](https://github.com/sdli1995/dlssg_for_sm86/releases/tag/0.4.3-bugfix2) · [RTX-FG-Manager 定制包](https://github.com/pandaligx/RTX-FG-Manager/releases/tag/payloads) |
| Dlssg_for_sm86 R3 · 三角洲 / 迈尔斯 | 默认配套 `0.4.2+rtxfg.3`，也可下载并选择 `0.4.3+rtxfg.1`。三角洲渲染程序可走 DX12 或 Vulkan，使用私有运行库。Steam 版《迈尔斯》走 DX12，并可同步该游戏的 NVIDIA 倍率。Pipo sm86-10 另有独立的版本资料。 | [pandaligx / RTX-FG-Manager](https://github.com/pandaligx/RTX-FG-Manager/releases/tag/payloads) · [Pipo 独立发布](https://github.com/pipotoufikxyz-lgtm/dlssg_for_sm86-MFG-version/releases/tag/sm86-10) |
| XeMFG 配套 OptiScaler 10 宿主 | 从作者的 MFG 1.7.2 配套发布获取 DLL、许可和源码说明。仅在勾选「同步更新已识别的 OptiScaler 宿主」时才替换。旧版已验证的签名宿主仍可识别。 | [dashdogy / OptiScaler](https://github.com/dashdogy/OptiScaler/releases/tag/mfgunlocker-v1.7.2) |
| RTX Encore | 为缺少原生帧生成的离线 RTX 游戏提供可选后端。可分别配置帧生成、NR 和附加超分。下载 2.5.2 后可在游戏页的 Encore 引擎版本中选择。默认推荐 2.5.1，修复部分 DX12 游戏在 ReShade 与 DLSS 超分并用时启动崩溃。自 2.5.0 起支持 MWSR、NIS、FSR 1 和空间抗锯齿；2.3.0、2.4.1、2.4.2 保留各自支持的设置。 | SilyNoMeta 发布原始引擎包。[2.5.2](https://github.com/SilyNoMeta/rtx-encore/releases/tag/v2.5.2) · [RTX Encore 2.5.1](https://github.com/SilyNoMeta/rtx-encore/releases/tag/v2.5.1) · [本项目接入范围](#rtx-encore-部署指南) |
| OptiScaler · DLSS-NR / Pre-SR Multipass | 默认构建仍为 0.2.0-patch1，保留 0.1.1.5 和 0.8.92-presr。0.9.97、0.10.0、0.10.10 和 0.10.11 均可选 ShyVortex 原版或 RTXManager 简体中文菜单版。选择原版后可在应用内用中文调整参数，游戏内菜单保持原样。首次安装这些版本时默认关闭神经渲染，可在游戏页另选模型。 | [Dagherbou](https://github.com/Dagherbou/OptiScaler_DLSSNR) · [Pre-SR Multipass](https://github.com/jlrouzies-fr/OptiScaler-DLSSNR-PreSR-Multipass) · [ShyVortex](https://github.com/ShyVortex/OptiScaler-NR-PreSR-MFG/releases/tag/v0.10.11) · [简体中文菜单版](https://github.com/pandaligx/RTX-FG-Manager/releases/tag/payloads) |
| OptiFG · AMD FSR 帧生成 | 使用已识别 OptiScaler 宿主随附的 AMD 运行库。64 位 DX12 游戏开启宿主能读取的时间超分后，管理器配置 Upscaler 输入和 FSR FG 输出。该路线复用已有文件。 | [OptiScaler 宿主配置](https://github.com/Dagherbou/OptiScaler_DLSSNR/blob/v0.2.0-patch1/OptiScaler.ini) · [本项目游戏条件](#游戏适配与补帧路线) |
| AFMF · 驱动补帧 | AMD 驱动直接生成中间帧。符合条件时游戏页提供 AMD Software 设置指引，开关由用户在驱动里按游戏设置。 | [AMD Fluid Motion Frames](https://www.amd.com/en/products/software/adrenalin/afmf.html) |

### 加载器与配套工具

| 组件 | 在游戏或管理器中的作用 | 来源 |
| --- | --- | --- |
| ReShade 加载器 | 加载与游戏位数和 API 匹配的 add-on、着色器和 Home 菜单。Vulkan 使用对应架构的模块和图层文件。组件页按官方源码标签列出历史版本；当前可下载、随路线部署的配套包是 6.8.0。 | [crosire / ReShade](https://github.com/crosire/reshade) · [官方版本标签](https://github.com/crosire/reshade/tags) |
| Feeder 1.17 / 1.19 | `dlss5-feed.addon32/64`、`DLSS5_Feed.fx` 和需要时使用的 64 位辅助宿主协作，把游戏图像和运动数据提供给渲染插件。32 位游戏的客户端与宿主须配套。 | [jlrouzies-fr / DLSS5-Feeder](https://github.com/jlrouzies-fr/DLSS5-Feeder/releases) |
| dgVoodoo2 | 为特定老 DirectX / DirectDraw 游戏转换图形接口，让 Feeder 和 ReShade 能接入。程序按需从作者处获取 2.87.5。 | [dege-diosg / dgVoodoo2](https://github.com/dege-diosg/dgVoodoo2/releases/tag/v2.87.5) |
| vort Shaders / LumeniteFX | 在适配的 Feeder 路线上估算画面运动，供缺少原生运动数据的游戏使用。vort 随配套着色器提供，LumeniteFX 从作者固定修订下载。 | [vortigern11 / vort Shaders](https://github.com/vortigern11/vort_Shaders) · [umar-afzaal / LumeniteFX](https://github.com/umar-afzaal/LumeniteFX/tree/f8cbbb4eccfcb7adf0d74bb358ba349272e3c1e9) |
| 32 位 WinMM 预加载器 | 在适配的旧游戏中提前加载兼容组件，部分游戏有专用兼容设置。本版由 NeuralFrame 从 Enhanced 来源适配并编译。 | [Enhanced 上游](https://github.com/skyi7943-cmd/DLSS5-Swapper-Enhanced) · [本版 WinMM 源码](../src/native/dgv_preload32/) |
| 中文面板适配层 / F7 性能监控 | 内置 `dlss5-zh-cn.addon32/64` 提供中文控件、单遍调校和 F7 浮窗。F7 源自 skyi7943-cmd 的 DLSS5-Swapper-Enhanced 2.3.5，NeuralFrame 维护适配实现。 | [Enhanced F7 原始源码（分叉存档）](https://github.com/JellyFish747/DLSS5-Swapper-Enhanced/blob/ea23fd10f1c66aa8224fbeefbba89ae7026e6db1/overlay/zh-cn-overlay.cpp#L1111) · [Yukikaze20170315 翻译](https://github.com/Yukikaze20170315/RenoDX-DLSS5-Generic) · [本版 F7 源码](../overlay/performance-panel.hpp) |
| F8 紧凑叠加层 | 内置 64 位 ReShade 桥接 `dlss5-lab-overlay.addon64`，把游戏当前可用的参数连接到管理器绘制的面板。需要管理器运行。 | [本项目 F8 源码](../overlay/overlay.cpp) · [ReShade](https://github.com/crosire/reshade) · [Dear ImGui](https://github.com/ocornut/imgui) |
| 模拟器与 Vulkan 部署档案 | 部分模拟器识别和 Feeder 安装逻辑源于 DLSS5-Autopilot，已整合进管理器。 | [Kizzuwatnaa / DLSS5-Autopilot](https://github.com/Kizzuwatnaa/DLSS5-Autopilot) |
| 桌面界面与配置编辑 | Electron 运行桌面应用，React 绘制主界面，Lucide 提供图标，jsonc-parser 让 Encore 配置可在保留注释的情况下更新。 | [Electron](https://github.com/electron/electron) · [React](https://github.com/facebook/react) · [Lucide](https://github.com/lucide-icons/lucide) · [Microsoft / jsonc-parser](https://github.com/microsoft/node-jsonc-parser) |

## 画质与补帧参数

先看参数属于哪个引擎。以「3×」为例，ANR 用它限制最多能生成几帧，独立 XeMFG 用它请求固定倍率，OptiScaler 插件则由游戏内的宿主菜单调节。游戏页的设置要经过预览和应用。F8 的实时控件由游戏里已加载的插件提供。

### 渲染资源开销与神经渲染

#### 自动匹配与资源开销模式

| 资源开销模式 | 适用条件 / 匹配规则 | NR 工作分辨率 / 处理遍数 / 最多工作集 |
| --- | --- | --- |
| 自动（按本机显存） | 显存 `≤ 10 GiB` 自动使用省显存模式；`> 10 GiB` 自动使用原生满血 | 按检测到的本机显存匹配 |
| 省显存模式 | 可在「神经渲染高级微调 / 高级参数」中手动指定 | 75% / 1 遍 / 4 组 |
| 原生满血 | 可在「神经渲染高级微调 / 高级参数」中手动指定 | 100% / 1 遍 / 8 组 |

自动模式读取不到显存容量时，会参考检测到的 GPU 型号，无法匹配时使用省显存模式。首次配置的运行库组合也参考物理显卡架构，Blackwell 默认采用更新组合；已有配置沿用所选组合。[匹配规则](../src/core/hardware-profile.js)

| 参数 | 用途与读法 |
| --- | --- |
| 启用神经渲染 / 模型 | 在关闭状态下也可以选择模型。应用后会记住选择，启用时再部署。如果旧配置已经指定模型，预览会提示本次换模是否清除原指定。推荐项按显卡架构和本地可用文件选择，旧版模型带有单独标签。[模型对照](#模型列表怎么看) |
| 保存模型预设 | 在「画质与补帧」选择模型并保存预设。载入已有预设时核对模型、组件指定和将要应用的变更。 |
| 共享底层运行库 | 选定组合为启用的模块提供 DLSS SR / FG（基准 `310.9.1` 或更新 `310.9.16`），Feeder 神经渲染另用对应的 Feeder（`1.17.0` / `1.19.0`）。两个模块共用时，在页面底部一起预览并应用。RenoDX 沿用游戏已有的 Streamline，缺少匹配的 interposer 时补装基准组件。卡片分别显示磁盘版本与已保存的组合。《鸣潮》只读展示游戏原版运行库。 |
| 渲染资源开销 | 直接展开显示在神经渲染高级微调中，控制单遍神经渲染写入的 `NRResolutionScale`（75% 或 100%）与 `NRMaxWorksets`（4 或 8）。《鸣潮》独立路线仅映射工作分辨率比例。 |
| NR 挂接点（`NRHookPoint`） | 决定在图像处理的哪个阶段调用模型，默认按超分后处理。不同插件的配置枚举独立，不能跨 INI 直接套数字。 |
| 工作分辨率（`NRResolutionScale`） | 模型处理图像的尺寸比例。降低比例会减少送入推理的像素，细小纹理和文字的变化可在同一场景比较。与游戏输出分辨率、DLSS 输入比例分别设置。 |
| 遍数（`NRPasses`）/ 工作集（`NRMaxWorksets`） | 遍数决定对一帧重复处理几次。工作集决定最多缓存几组渲染表面，较大的池可复用更多表面，也可能占用更多显存。《鸣潮》的独立插件只映射其协议支持的项。 |
| 重置神经渲染调校 | 在下次预览并应用时恢复默认调校参数。普通的重新应用会保留游戏内调整过的外观参数。 |

#### 预览中的自动配置项

在 ReShade 路线的文件预览中，还可能看到以下 INI 项。它们由档位、硬件和加载方式共同决定，适合用来核对两套配置为什么不同。

| 配置项 | 本版的写入含义 |
| --- | --- |
| `EnableHooks` / `NREnableUpscaling` | 区分原生 Streamline 与 Feeder 输入。Feeder 路线上由 Feeder 负责送入画面，管理器为适配的 RenoDX 配置写入 2 / 0。 |
| `NRFollowInputRes` / `NRResolutionScale` | 档位以 0 关闭自动跟随输入尺寸，然后写入自己的比例。切档时工作分辨率和工作集一起更新。 |
| `NRAutoMask` / `NRUICorrection` | 新建或重置配置时均写 0，分别控制自动遮罩和界面校正。可调性取决于所载插件。 |
| `NRMVecScaleX/Y` / `NRDiffuseWhiteNits` | 运动矢量两个轴的默认倍率均为 1；漫反射参考白点初始为 203 尼特。 |
| `ForceMultiplier` / `DynamicMFG` | 前者记录选择的倍率，后者启用插件的动态策略。实际生效值应在本次会话核对。 |
| `AdaptiveQualityProfile` / `TemporalFix` / `BlackwellFrameworkKernels` | 前者选择社区插件的自适应插值配置，后两者为相应硬件的兼容选项。实际 RTX 50 使用原生控制，这些 Ada 修补会关闭。 |

[NR 配置写入](../src/core/neural-models.js) · [MFG 配置写入](../src/core/mfg-manager.js)

### 帧生成

倍率按包含原始帧的总数显示。例如，3× 的目标是一张真实渲染帧配最多两张生成帧。游戏可能在菜单、过场或特定场景暂停补帧。要估算实际倍率，用同次运行、同一时段的插件输出 FPS 除以基础 FPS。

| 引擎 / 参数 | 值与用法 |
| --- | --- |
| NVIDIA DLSS MFG · 补帧倍率 | 通用页面提供关闭、2×、3×、4×。2× 对应一张插入帧。RTX 50 原生支持多帧生成；其他 RTX 要看对应插件和游戏。《鸣潮》可选动态，按运行库与刷新率调节。已由游戏面板保存的跟随游戏、5× 或 6× 可按现状显示。 |
| NVIDIA · 帧生成输入源策略 | `QualityGuardMode=0` 使用原生输入；`2` 用于 HDR UI 保护。开启 HDR 后遇到界面闪烁时可对比两种设置。《鸣潮》独立路线固定使用游戏输入。 |
| ANR FG · 倍率上限 | 完整包与 Add-on 均可设 2×–6×，首次界面显示 6× 上限。3× 会把 `max_generated` 设为 2。需要游戏内启用 DLSS 帧生成输入。 |
| ANR FG · 切镜保护 / 联用 NR | 切镜保护默认开，用于处理场景突变时相邻两帧不连续的问题。「同时启用 DLSS 神经渲染」仅在完整包、原生 DLSS 超分和兼容 NVIDIA GPU 等条件下可用。NR 默认关。 |
| Dlssg_for_sm86 · 引擎 / 倍率上限 | DLSS 模式 2×–6×，XeSS 模式 2×–4×，首次为 DLSS、4×。从 5× 或 6× 切到 XeSS 时，页面将上限调为 4×。标准版和三角洲专版按各自 EXE 与 API 部署。 |
| 独立 XeMFG · 固定倍率 | 2×–6×，首次为 2×。选择后预览并应用，重启游戏，按 Backspace 查看输入与状态。已有配置如使用动态模式，可明确切换为固定倍率。 |
| 独立 XeMFG · 接入方式 | RTX 20–50、DX12 且检测到原生 Streamline 帧生成时可选。自动模式优先使用游戏里的帧生成开关。兼容模式写入 `xemfgStreamline=2`，使用交换链。选回自动会移除这一覆盖值。 |
| sm86 · 更新游戏现有运行库 | SR、RR、FG、Streamline 四项默认关闭。勾选后按所选 EXE 寻找原件，在预览中列出变更。Streamline 会在已集成的目录中补齐依赖插件和许可说明。取消某项再应用可单独还原，三角洲的私有文件单独管理。 |
| Steam 版《迈尔斯》· R3 倍率 | 例如 4× 会将 `MaxGeneratedFrames` 和该游戏 NVIDIA 配置的插入帧数设为 3。「跟随驱动默认」写入 0 并交还原驱动值。还原时会保留玩家之后在驱动中改过的数值。 |
| XeMFG 插件 · 更新宿主 | 默认复用游戏现有的 OptiScaler 10。勾选后备份识别到的宿主主 DLL，并在原加载位置安装 1.7.2 配套版本。完整还原会恢复原宿主。 |
| XeMFG 插件 / OptiFG · 输入和输出 | 插件使用 OptiScaler 的 Upscaler 输入，输出分别为 Intel XeFG 或 AMD FSR FG。在游戏中启用宿主可读取的时间超分，用 Insert 打开宿主菜单查看状态和调节其提供的选项。OptiFG 会关闭宿主已启用的 DLSS NR，并在自动或 DLSS 超分后端上改用 FidelityFX。 |
| AFMF | 由 AMD Software 按游戏启停，管理器提供符合条件时的入口。RX 6000 系列需要独占全屏。 |

[游戏与显卡输入条件](#游戏适配与补帧路线) · [ANR 与 sm86 配置映射](../src/core/optional-graphics.js) · [XeMFG 与 OptiFG 控件](../ui/src/features/FrameGenerationPanel.tsx)

### 鸣潮独立加载

「神经渲染高级参数」控制独立 MFG 插件。桌面端保存后要预览、应用并重启游戏。游戏自带的 SR / FG / Streamline 在对应页面只读。

| 参数 | 取值与作用 |
| --- | --- |
| 神经渲染模型策略 | Model A、B、C，对应引擎策略 0、1、2。实际使用的 `nvngx_dlssnr.dll` 仍由「神经渲染模型」选择。 |
| 结构强度 / 色调强度 | 各 0–2，界面步长 0.05，档位默认皆为 1。前者调纹理与轮廓处理程度，后者调明暗色调的处理程度。 |
| 人物强度 / 人物遮罩 | 强度 −1–2，步长 0.05；档位默认 −1。遮罩开关决定是否单独处理人物区域，手工调整时可在同一人物近景对照。 |
| 插件诊断日志 | 1.7.1、1.7.2 和 1.7.3 均可记录插件初始化和运行状态。该开关仅保存在本机。 |
| 重置神经渲染调校 | 恢复当前档位的性能和外观默认值。已经调好人物与色调时，可只应用需要改动的参数。 |

[独立路线设置映射](../src/core/wuwa-profile.js) · [界面控件](../ui/src/features/StandaloneTuning.tsx)

## 游戏内面板

| 在哪里打开 | 什么时候用 |
| --- | --- |
| **F7 性能监控** | 在「叠加层」选择游戏和 EXE，可预览隐藏、精简、详细三种模式和四个浮窗位置。支持 F7 插件的游戏可安装并保存设置，游戏中按 F7 切换模式、按 Home 调整位置。鸣潮使用独立加载路线，目前仅支持页面预览。可导出 32 或 64 位插件。 |
| **Home 原始菜单** | 在适配的 ReShade 路线打开完整菜单。加载配套 RenoDX 后，可使用中文单遍调校和四组预设。 |
| **F8 紧凑面板** | 在「叠加层」启用「随支持的安装路线添加内置面板」，应用到游戏并保持管理器运行。按默认 F8 查看 DLSS、Feeder、着色器和连接状态。游戏中的控件按实际加载的插件开放。 |
| **Insert / Backspace** | Insert 用于对应路线的 OptiScaler 或 Encore 自带菜单，独立 XeMFG 默认用 Backspace 查看输入与运行状态。这些菜单由各自的组件提供。 |

叠加层页可预览或自定义 F8 配色、更换快捷键、管理面板插件，以及查看本地服务与游戏连接。游戏中可拖动标题栏移动 F8 面板，按 Esc 关闭。面板没有显示实时控件时，先确认管理器仍在运行，再到面板状态页检查桥接连接和已加载的插件。[F7 读数与 F8 实时参数](#f7-监控与-f8-实时控制)

在「叠加层」可为 F8 选择主题、设置强调色或组合 Ctrl、Alt、Shift 修改快捷键。关闭随安装路线添加面板的开关只影响之后的部署，已装面板可在插件管理处移除。

### Home 单遍调校

在加载对应 RenoDX 的游戏中按 Home，进入「单遍神经渲染」。四组预设均使用一遍推理。表中数值按面板的「强度 / 结构 / 局部色调」顺序排列。

| 预设 | 工作分辨率 | 强度 / 结构 / 局部色调 | 用途 |
| --- | --- | --- | --- |
| 省卡强化（Balanced） | 75% | 1.35 / 1.30 / 1.22 | 在较低推理尺寸上增强细节。 |
| 高帧优先（Performance） | 67% | 1.30 / 1.25 / 1.18 | 进一步降低推理像素数量，适合对比 GPU 开销。 |
| 质感优先（Quality） | 100% | 1.55 / 1.45 / 1.35 | 以完整尺寸做更强的结构和色调处理。 |
| 原厂标准（Standard） | 75% | 1.00 / 1.00 / 1.00 | 关闭额外外观调整，作为同场景比较的起点。 |

| 单项参数 | 取值与作用 |
| --- | --- |
| 强度 / 结构 / 局部色调 | 各 0.4–2.0。依次控制整体处理强度、纹理与轮廓、局部明暗。 |
| 工作分辨率 | 50–100%。降低时优先观察细小文字、头发和远处纹理的变化。 |
| 外观调整 / 细节 / 色调 / 颜色 | 打开 Look 后，三项各可设 0.4–2.0，用来分别调节外观层的细节、调子和色彩。 |
| 锐化 / 稳定 / 回拉 | 有 Feeder 配置时显示。锐化和稳定均为 0–1；稳定控制静止区域沿用前帧输出的程度。回拉 0 / 1 / 2 分别使用双线性、FSR 1、DLSS SR 将工作画面放大。 |

面板会提示当前能否实时写入。出现「restart to apply」时，更改写入配置，重启游戏后查看。[单遍控件与预设原值](../overlay/single-pass-tuner.hpp)

### F7 监控与 F8 实时控制

**F7 显示模式**为隐藏、精简、详细，可固定在左上、右上、左下或右下。精简模式显示 FPS、显存和可用的延迟。详细模式另列 ReShade 帧时间、1% Low，具备整卡数据与进程预算时还列进程占用。

| F7 读数 | 如何解读 |
| --- | --- |
| DXGI FPS / ReShade FPS | 优先使用可取得的 DXGI 呈现计数，回退为 ReShade 采样。标签标出采样来源；核对生成倍率还需要插件报告的基础帧和输出帧。 |
| ReShade 1% Low / frame time | 1% Low 取近期最慢 1% 帧间隔的平均值换算为 FPS，样本不足 100 时显示 `--`。frame time 以毫秒显示该采样窗口的平均帧间隔。 |
| VRAM / Process VRAM | 匹配 NVIDIA 渲染设备后可显示整卡已用与总显存。只能取得 DXGI 数据时，标签显示当前进程用量 / 预算。 |
| Reflex / DXGI queue | 前者是输入到 GPU 的延迟采样，后者是呈现队列的估计值。二者都受接口可用性限制；`--` 表示没有当前读数。 |

**F8 紧凑面板**需在支持的 64 位游戏中安装桥接，并保持管理器运行。当前适配的 RenoDX 构建为 4.7、6.5.3、8.5.0-rc10。数值控件的实际上下限、步长和选项从已连接插件读取。桌面预览里的示例值只在预览窗口内有效。

| F8 · DLSS / 着色器 | 用途 |
| --- | --- |
| 开启神经渲染 / 屏幕状态角标 | 分别控制插件的 NR 开关，以及左上角是否显示开关状态。 |
| 总强度、结构、全局色调、局部色调 | 分别调整体处理量、纹理轮廓、全局明暗变化、局部明暗对比。 |
| 角色自动遮罩 / 角色与皮肤结构强度 | 对已识别人物区域单独控制处理程度，便于保留人脸细节。 |
| 漫反射参考白点 | 单位为尼特，决定 HDR 内容映射的参考亮度。 |
| 运动矢量 X / Y、深度方向约定 | 修正两个轴的矢量尺度或方向；深度可跟随游戏标志、强制常规或反向，取决于原插件公开选项。 |
| HUD / UI 校正、超分辅助管线 | 前者控制界面保护，后者是部分构建公开的实验性超分开关。 |
| NR 预设 / NR 风格 | 预设选择插件提供的参数组合。风格列表为默认、自然、电影感时，A / B / C 为这三个风格的快捷选择。 |
| ReShade 着色器 | 总开关和已加载 `.fx` 提供的可调项；变量名、范围、单位取决于具体着色器。状态页显示桥接和插件提供的运行信息。 |

[性能计数来源](../overlay/performance-panel.hpp) · [F8 支持的 NR 字段](../overlay/renodx-ui-bridge.hpp)

### Feeder 实时参数

通过 F8「Feeder」页调节已适配的 **64 位 Feeder 1.17.0**。先在 Feeder 自己的 Home 页面启用有效工作模式。参数从 `dlss5-feed.cfg` 回读，管线运行时约每 60 个已送达帧重新读取配置。

| 参数 | 范围 | 作用 / 生效条件 |
| --- | --- | --- |
| 工作分辨率 / 工作锐度 | 50–100% / 0–1 | 工作尺寸影响处理像素数，锐度影响放大后的边缘。此实时接口中仅 DX11 可写。 |
| 工作分辨率上采样 | 0 双线性、1 FSR 1、2 DLSS SR | 决定将工作画面放大回输出尺寸的方法。实时切换仅 DX11。 |
| 运动矢量 X / Y 缩放 | 各 −2 至 2 | 按轴缩放运动数据，负值可反转方向。可用镜头平移观察轮廓拖影。 |
| HDR 色彩约定 / 深度方向 | 各为 −1、0、1 | HDR 依次为自动、强制 SDR、强制 HDR；深度依次为自动、常规、反向。 |
| HDR10 桥接 / HDR 参考白点 | −1 自动、0 关、1 开 / 50–1000 尼特 | 在 HDR10 和线性处理之间转换并设定参考白点。此桥接仅限 64 位 DX11。 |
| 输出稳定器保持强度 | 0–1 | 0 关闭；提高后静止位置会更久保留原输出，用于减轻纹理闪动。 |
| 稳定器变化容差 | 0–1 | 决定多大像素变化仍视为静止。过高时，缓慢运动的内容可能跟随不及时。 |

[Feeder 实时控件与限制](../overlay/feeder-controls.hpp) · [Feeder 1.17.0 原始实现](https://github.com/jlrouzies-fr/DLSS5-Feeder/blob/v1.17.0/src/dlss5-feed.cpp)

## 诊断、恢复与设置

### 运行诊断、回滚与恢复

| 遇到的情况 | 去哪里看、怎么处理 |
| --- | --- |
| 已经装好，实际画面看不出变化 | 进入实际游戏场景，在「游戏 → 运行诊断」点「立即检测」，需要连续观察时开启自动检测。先看正在运行的 EXE，再看进程加载的模块、插件日志和会话时间。 |
| 已选 3×，不知道是否生效 | 比较同一会话的基础帧率和插件报告的输出帧率，以及日志记录的有效倍率。只有已保存的设置、磁盘文件或过期采样时，仍缺少本次运行的倍率证据。 |
| 想复查一次操作或报告问题 | 「历史」记录操作时间、类别与文件变更。游戏页可导出诊断报告。兼容性页的 1080p 显存数据是估算值，实际波动可在 F7 查看。 |
| 刚改好草稿，还没确认 | 点「撤销」丢弃待应用的修改。要撤回已经写入的组件变更，应关闭游戏，再在「组件与版本」使用回滚。 |
| 想完整卸载一款游戏的插件 | 关闭游戏，在「更多操作 → 一键卸载并恢复」使用对应游戏目录中的 `_DLSS5_Backup` 还原。若同名文件已被其他工具改动，先阅读冲突提示并保留备份。 |

「导出诊断报告」默认提供精简分享副本，可先核对版本、路线、渲染 API、显卡、检查结果和异常阶段。精简副本不包含游戏目录、用户名、活动记录或原始日志。完整诊断报告可能包含个人信息，需单独确认来源并检查预览。两种报告都由你选择本地保存位置，不会自动上传。

选择完整报告时，Encore 的诊断导出包含 JSONC、可用的状态文件和会话日志。每类最多保留最近三份普通或崩溃日志，每份截取末尾 256 KiB。其遥测尚未接入执行计数，需在具体游戏中核对画质、倍率和延迟。

### 桌面设置与数据

「设置」可查看物理显卡、显存和显示器，设置简体中文或 English、主题、12–18 px 正文字号、托盘行为和窗口位置。**界面兼容模式**会在重启管理器后关闭桌面界面的硬件加速，适用于管理器窗口出现残影时。

扫描目录、排除目录、平台分组和自动扫描其他磁盘控制游戏发现范围。Windows 默认将设置、游戏列表和组件库存放在 `%APPDATA%\NeuralFrame`，游戏原始文件的备份存放在各自游戏目录。

首次升级时，请先退出旧版。NeuralFrame 会将旧目录 `dlss5-swapper-enhanced` 中的数据复制到临时目录，校正封面和自定义模型路径，再一次性启用新目录。已有独立 NeuralFrame 配置时优先使用该配置。迁移后仍应保留旧目录，先前安装的 F8 插件和已注册的共享 Vulkan 层可能继续使用其中的文件。[迁移与路径规则](../src/core/user-profile.js)

单独清理组件缓存请前往「组件 → 缓存管理」。在「设置 → 数据与缓存」选择「清理缓存并恢复初始状态」，会同时清理可释放的组件缓存、重置管理器设置和游戏库索引，默认保留游戏部署。手动导入的组件、回滚备份、操作历史和叠加层配置会保留。

卸载管理器前想一并撤销部署，可在重置选项中勾选「同时还原所有已部署游戏」。预览会列出有安装记录的游戏，包括单独安装过叠加层的游戏。确认后，管理器逐个恢复原文件并移除部署的组件。游戏离线、备份损坏或文件在预览后发生变化时，界面会列出需要处理的游戏，并保留缓存和索引供重试。

在「设置 → 软件更新」可查看版本说明。**自动预下载更新默认关闭**。开启后，启动或手动检查时会在后台下载并校验新版。关闭开关会停止自动下载，手动下载可单独取消。预下载不会安装、启动程序或重启应用。

当 GitHub 明确返回 API 额度已用尽时，应用会从本项目的[正式发布页](https://github.com/lxl2000927/NeuralFrame/releases/latest)核对版本。本次运行期间，额度恢复前再次检查也会使用该页面。无法确认版本、文件大小或校验值时，应用不会自动下载更新。

Windows x64 按运行方式选择安装包或便携包。手动下载的文件通过大小与 SHA-256 校验后保存在系统下载目录的 `NeuralFrame` 子目录。自动预下载使用专用缓存，点击「打开安装程序」或「显示便携版文件」后才会再次校验并导出。Linux AppImage 使用 SHA-512 校验，支持确认后重启安装与恢复上一版本。程序会先检查可用空间，清理过期的临时下载和旧版预下载缓存时保留回滚备份。

## 开发与构建

验证平台为 Windows x64，Node.js 26.15.0、Electron 45.8.2、electron-builder 26.18.0。依赖以 package-lock.json 为准。

[代码入口](#代码入口) · [运行桌面应用](#运行桌面应用) · [应用图标](#应用图标) · [原生资源](#原生小组件与按需组件) · [F8 桥接](#f8-桥接开发) · [测试](#桌面与组件测试) · [制作发行包](#制作发行包) · [工作区清理](#工作区清理)

### 代码入口

| 开发任务 | 从这里开始 |
| --- | --- |
| 窗口、托盘、进程间通信 | [Electron 主进程](../main.js) · [桌面预加载脚本](../preload.js) · [窗口状态](../src/core/window-state.js) |
| 桌面页面与交互 | [React 应用](../ui/src/App.tsx) · [游戏页](../ui/src/features/Games.tsx) · [组件页](../ui/src/features/LibraryComponents.tsx) · [液态玻璃](../ui/src/liquid-glass/) |
| 组件说明、兼容性与版本 | [详情文案](../ui/src/features/componentSpecs.ts) · [组件定义](../src/core/component-definitions.js) · [兼容性判断](../src/core/component-compatibility.js) · [版本检索](../src/core/component-updates.js) |
| 构建与回归 | [项目命令](../package.json) · [构建配置](../vite.config.mjs) · [桌面测试脚本](../scripts/) · [自动化测试与样本](../test/) |

桌面界面从 `ui/` 构建到 `src/ui-dist/`。开发模式会重新生成 `dist/dev-ui/` 下的入口文件。直接修改源文件，避免下次构建覆盖改动。

### 运行桌面应用

开发时可用 `npm run refresh:game-names` 直接从 Wikidata 刷新离线名称表。生成器会排除冲突的商店标识，并在写入前检查数据覆盖范围。

~~~powershell
git clone https://github.com/lxl2000927/NeuralFrame.git
cd NeuralFrame
npm ci
node node_modules/electron/install.js
npm start
~~~

`npm ci` 安装锁定的依赖，下一条命令会检查并补齐 Electron 运行环境。首次安装需要访问 Electron 的下载源。

桌面 UI 开发用 `npm run dev`。如果正在运行正式版，先从系统托盘退出。开发窗口沿用本机游戏库和设置；需要隔离时可设置 `NEURALFRAME_USER_DATA`。保存 CSS 或 React 组件后会自动刷新。修改 Electron 主进程后，可用 `npm run dev -- --restart-debug` 重启当前项目的开发窗口并继续热刷新。若有部署操作正在进行，请在操作完成后运行重启命令。从托盘退出开发窗口也会停止 Vite。

在仓库根目录运行命令，以 [package.json](../package.json) 的脚本为准。`npm start` 先通过 `prestart` 准备许可、检查类型并构建 [React 主界面](../ui/src/)，再启动 Electron 加载 `src/ui-dist/index.html`。`npm run dev:ui` 只启动 Vite，不启动 Electron 或提供本机接口。游戏列表从 [game-filters.js](../src/renderer/game-filters.js) 构建筛选逻辑。F8 另行加载[游戏内面板](../ui/overlay-panel.html)，桌面预览与它共用脚本和样式。

### 应用图标

透明底的 `assets/neuralframe/mark.png` 是图标母版，也供 Linux 打包使用。替换母版后，在仓库根目录运行 `npm run icon`。脚本裁去透明边缘、将图案居中，生成桌面界面和托盘使用的 128 px `mark-ui.png`，以及包含 16、24、32、48、64、128、256 px 七种尺寸的 Windows `app.ico`。[图标文件](../assets/neuralframe/) · [生成脚本](../scripts/make-icon.js)

### 原生小组件与按需组件

准备 Windows x64 公测时，请先核对[预览版检查清单](preview-checklist.md)，包括源码、原生资源、独立配置、手动更新和恢复验证。

配套源码包 `NeuralFrame-<版本>-Source.zip` 另带 `dist/runtime-bootstrap/` 和 `dist/overlay/`，用于中文适配、预加载器、F8 桥接及许可证。GitHub 自动生成的 Source code 归档只含仓库文件。使用 Git 克隆时，也可以从同版本程序的 `resources/payload/` 和 `resources/overlay/` 复制到上述两个目录。

从源码重建 Home 单遍面板和 F7 监控时，先运行 `npm run overlay:prepare`，再运行 `powershell -ExecutionPolicy Bypass -File scripts/build-zh-cn-addon.ps1 -Stage`。脚本将 32 / 64 位插件写入 bootstrap、更新清单指纹，并同步已有的开发载荷 `payload/`。打包前运行 `node scripts/verify-runtime-bootstrap.js` 校验文件。发行程序内置启动资源，大型运行库和插件按清单在使用时下载并校验 SHA-256。[组件来源与分发方式](#组件来源与用途)

#### F8 桥接开发

Windows 上，游戏里的 64 位 ReShade 插件通过本机命名管道与管理器通信。Linux 上，Proton 插件通过带随机令牌的 IPv4 回环连接收发画面和输入。部署时生成的同名 `.addon64.profile` 文件指向管理器的用户目录，插件从该目录读取当前连接信息和热键。使用旧版 Linux 插件的游戏需要重新部署 F8 组件。[面板入口](../ui/overlay-panel.html) · [面板交互](../src/renderer/overlay-panel.js) · [桌面桥接](../src/overlay-bridge.js) · [原生插件](../overlay/overlay.cpp)

首次构建先运行 `npm run overlay:prepare`，准备指定版本的 ReShade SDK、Dear ImGui 和 Zig。运行 `npm run overlay:build` 生成 `dist/overlay/dlss5-lab-overlay.addon64` 及随包说明和许可证。插件在编译时从 `package.json` 的 `distribution.userDataDirectory` 读取用户目录和管道名；更改该字段后需要重新构建，再运行 `node scripts/test-overlay-profile.js` 核对二进制文件。[构建脚本](../scripts/build-overlay.ps1) · [第三方声明](../THIRD_PARTY_NOTICES.md)

#### 32 位兼容桥

修改 32 位兼容桥的原生源码后，设置 Zig 0.14.1 的路径，再编译并核对启动资源。

~~~powershell
$env:NEURALFRAME_ZIG=(Resolve-Path 'tools/zig-x86_64-windows-0.14.1/zig.exe').Path
node scripts/build-winmm-preload32.js --stage
node scripts/verify-runtime-bootstrap.js
node --test test/preloader-native.test.js
~~~

脚本使用仓库内的 C/DEF 源码构建 `winmm.dll`。默认输出在 `build-output/preloader32/`。`--stage` 将 DLL 放入 `dist/runtime-bootstrap/` 并更新 `runtime-catalog.json`，此前组件缓存及游戏内 DLL 不会被覆盖。更新指纹后重新运行下方测试资源准备脚本，使用其输出的新视图路径。设置 `NEURALFRAME_ZIG` 后，核心测试还会编译临时 32/64 位探针，验证真实 API 回读与子进程亲和性；没有编译器的环境会明确跳过此项。

老游戏的 `NeuralFrame-Legacy.ini` 在用户确认安装后生成并纳入备份：`CpuLimit=8` 默认仅匹配 Prototype，`LegacyMemory=1` 仅匹配已识别的 Delta Force 老引擎，`GoldSrc=1` 对应 `hl.exe`；显式设置保留。Steam 安装脚本只解析游戏目录内的注册表数据，不执行安装命令。兼容数据写入 `HKCU\Software\NeuralFrame\Legacy\<游戏指纹>` 独立命名空间，应用前预览，安装记录负责清理；不会改写原来的游戏厂商注册表键。清理失败保留记录供恢复重试。

### 桌面与组件测试

| 要检查什么 | 在仓库根目录运行 |
| --- | --- |
| 类型检查 | `npm run check:ui` |
| Windows CI 使用的核心回归 | `npm run test:ci` |
| 界面、草稿、预览、确认与诊断 | `npm run test:ui`。先用[旧界面](../src/renderer/index.html)回归筛选、菜单和多语言，再构建 React 界面并运行 Electron 工作流。 |
| 字号滑块、玻璃渲染与空闲开销 | `npm run build:ui` 后运行 `node scripts/qa-liquid-glass.cjs`，覆盖正常渲染、兼容模式与 WebGL 不可用三种环境。 |
| 按钮色差、拖动中断和重新抓取 | `npm run build:ui` 后运行 `node scripts/qa-motion.cjs`。 |
| 完整核心回归与真实文件部署 | 准备完整测试载荷后运行 `npm test`；Feeder 和 OptiScaler 的专项分别用 `npm run test:payload` 和 `npm run test:optiscaler`。 |
| 原生插件 | `powershell -ExecutionPolicy Bypass -File scripts/test-zh-native.ps1` 检查 32/64 位中文插件接口。 |
| 大型游戏库的封面加载 | `npm run build:ui` 后运行 `node scripts/qa-artwork.cjs`，使用隔离的 160 游戏样本。 |

完整回归需要 `dist/runtime-bootstrap/` 中的原生启动资源。先准备许可和隔离的开发载荷，然后将脚本输出的 `Test payload ready` 路径传给测试。准备脚本会按指纹复用缓存，并下载缺少的配套包。

~~~powershell
node scripts/prepare-engine-licenses.js
node --use-env-proxy scripts/prepare-test-payload.js D:/NeuralFrame-test-cache
# 将下方路径替换为上一步输出的 Test payload ready 路径
$env:NEURALFRAME_TEST_PAYLOAD_DIR='D:/NeuralFrame-test-cache/component-library-v1/runtime/views/<指纹>'
npm test
~~~

#### 集中保存界面测试结果

在单独的 PowerShell 会话中从项目根目录运行以下命令，截图和临时配置就会留在项目所在盘的同一批次目录中。Electron 工作流会显示测试窗口。只检查某一项时，可以把最后一行替换为表中对应的构建和测试命令。

~~~powershell
$run = Join-Path $PWD ('qa-output\' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
$env:NEURALFRAME_QA_OUT = Join-Path $run 'screens'
$env:TEMP = $env:TMP = $env:TMPDIR = Join-Path $run 'tmp'
[void][System.IO.Directory]::CreateDirectory($env:TEMP)
npm run test:ui
~~~

`NEURALFRAME_QA_OUT` 下的 `ui-tests/`、`glass/` 和 `motion/` 分别保存筛选、玻璃和动效截图。需要分开存放时，`NEURALFRAME_GLASS_QA_OUT` 和 `NEURALFRAME_MOTION_SHOTS` 优先。未设置输出目录时，筛选测试仍会将截图保存到 `qa-output/ui-tests/`，玻璃和动效测试默认不保存截图。

`node scripts/qa-neuralframe.cjs` 会复制本机游戏库到隔离配置，截图中可能出现本地路径和游戏名称。分享前请检查输出内容。

### 制作发行包

| 目标 | 在仓库根目录运行 |
| --- | --- |
| Windows x64 安装版和便携版 | `npm run build -- --publish never` |
| Windows x64 便携版 | `npm run build:portable -- --publish never` |
| Linux AppImage 和 deb | `npm run build:linux -- --publish never` |

产物写入 `dist/`。三个入口都先运行 `npm run build:prepare`，准备许可、构建桌面界面、核对原生启动文件的 SHA-256，并检查 F8 插件使用的应用配置目录。

### 工作区清理

| 类别 | 处理方式 |
| --- | --- |
| 可重建 | 停止开发进程后，`node_modules/` 可用 `npm ci` 恢复；`src/ui-dist/` 可用 `npm run build:ui` 重建。`ui/.vite/` 是开发缓存。 |
| 原生编译缓存 | 编译结束后可清理 `tools/zig-cache/`、`tools/zig-local-cache/` 和 `tools/zh-tests/`。下次编译会重新生成。Zig 工具链及 ReShade SDK 位于同级目录。 |
| 按需保留 | `qa-output/`、`build-output/` 是检查或编译输出，先确认日志、截图和原生构建结果不再需要。`test-results/` 含已纳入版本控制的实机证据，不要整目录清理。 |
| 构建与测试输入 | `dist/` 混有发行产物和 `runtime-bootstrap/`、`overlay/` 两个原生输入；`payload/`、`vendor/` 可含完整回归所需文件。确认有可恢复副本后再按项处理，不按忽略规则整批删除。 |
| 不作为缓存清理 | `build/installer.nsh` 是安装脚本；用户配置、游戏目录的 `_DLSS5_Backup` 和回滚记录不是构建产物。撤销部署请使用游戏页的恢复功能。 |

## 版本与验证记录

### 版本记录

| 版本 | 主要变化 | 完整发行说明 |
| --- | --- | --- |
| 0.1.8 | 增加安装前检查、部署文件复核和精简诊断报告。改进组件版本来源与限流提示、游戏配置草稿、恢复流程和液态玻璃交互，支持可选后台预下载。 | [v0.1.8](https://github.com/lxl2000927/NeuralFrame/releases/tag/v0.1.8) |
| 0.1.7 | 修复分项应用回退补帧、多程序撤销、模型预设、Encore 比例和备份状态。支持批量管理组件版本，更新首页导航与 F8 桥接。 | [v0.1.7](https://github.com/lxl2000927/NeuralFrame/releases/tag/v0.1.7) |
| 0.1.6 | 游戏页分开显示文件写入、进程加载和输出观测；可选用已核验的 MFG 1.7.3、Encore 2.5.2、sm86 0.4.3 和 OptiScaler 0.10.0。 | [v0.1.6](https://github.com/lxl2000927/NeuralFrame/releases/tag/v0.1.6) |
| 0.1.5 | 新增组件版本通知、预设组件回滚，细化预览与文件保护。 | [v0.1.5](https://github.com/lxl2000927/NeuralFrame/releases/tag/v0.1.5) |
| 0.1.4 | Windows x64 可从应用内下载并校验更新，清理前可选择还原已部署游戏。 | [v0.1.4](https://github.com/lxl2000927/NeuralFrame/releases/tag/v0.1.4) |
| 0.1.3 | 引入 ANR B20 与 sm86 路线、按游戏保存的配置预设、下载队列和缓存管理。 | [v0.1.3](https://github.com/lxl2000927/NeuralFrame/releases/tag/v0.1.3) |

0.1.3 至 0.1.6 的逐项变更保存在[整理前的完整记录](https://github.com/lxl2000927/NeuralFrame/blob/3f107e951ae779faa5b882ef12495c511b5b7499/docs/README.md#版本记录)。

### 待实机验证

- 按游戏版本、显卡、驱动与 API 记录 NR / MFG 的实际倍率、画质、延迟、场景切换和恢复结果。
- 在 1080p、1440p 和 1600p 记录显存用量和 1% low，再决定是否调整参考值。
- 在干净的 Windows x64 环境检查首次下载、断网恢复、升级与卸载。Linux / Proton 的实机兼容性仍需单独验证。

### 项目沿革与原始记录

#### 模式 A–F 的部署与回滚记录

2026-10-17 的记录来自 RTX 4070 Laptop 8 GB 上的受控 DX12 测试目录。A 为关闭神经渲染与补帧的基线，B、C、D 分别请求 2×、3×、4× 补帧，E、F 在 3×、4× 上叠加神经渲染。原始 JSON 逐项保存了部署文件、配置和诊断结果。执行恢复后，原有 DLSS 文件的 SHA-256 与部署前一致。[原始 JSON](https://github.com/lxl2000927/NeuralFrame/blob/v0.1.8/test-results/modes-a-to-f-verification.json) · [验证脚本](../scripts/verify-modes-a-to-f.js)

JSON 的 `pipelinePerformanceAnalysis` 字段直接取自脚本为各模式预设的数值，包括帧率、1% Low、延迟和预计显存。要核对一次游戏会话的表现，请查看对应模式实际留存的遥测、帧间隔和 GPU 采样文件。[游戏会话记录](https://github.com/lxl2000927/NeuralFrame/tree/v0.1.8/test-results/real-game)

#### 历史文档

早期审查与设计记录按当时的版本归档，可查到 Enhanced 上游说明、汉化沿革、RTX 50 核对、F8 桥接实验和桌面重构的原始资料。[历史文档索引](https://github.com/lxl2000927/NeuralFrame/blob/3f107e951ae779faa5b882ef12495c511b5b7499/docs/README.md#历史文档) · [历次发行](https://github.com/lxl2000927/NeuralFrame/releases)
