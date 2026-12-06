# NeuralFrame 使用与开发手册

适用于 **NeuralFrame 0.1.6 · Windows x64**。[下载安装版或便携版](#下载安装) · [本版更新](#neuralframe-016) · [项目首页](../README.md)

| 想做什么 | 从哪里开始 |
| --- | --- |
| 第一次配置游戏 | [扫描游戏](#找游戏与检查兼容性) → [核对方案并应用](#配置与应用) → [进游戏确认效果](#运行诊断回滚与恢复) |
| 给 RTX 或 Radeon 选补帧路线 | [按游戏输入和图形 API 选择](#游戏适配与补帧路线) · [为离线 RTX 游戏配置 Encore](#rtx-encore-部署指南) |
| 查组件的作者、版本或文件名 | [组件来源与用途](#组件来源与用途) · [下载、入库与历史版本](#下载入库与历史版本) |
| 调模型、显存开销、倍率或 HDR | [画质与补帧参数](#画质与补帧参数) · [F7 监控与 F8 实时控制](#f7-监控与-f8-实时控制) |
| 撤销部署或清理管理器数据 | [回滚与恢复](#运行诊断回滚与恢复) · [桌面设置与数据](#桌面设置与数据) |
| 从源码运行、测试或打包 | [开发与构建](#开发与构建) · [待实机验证](#待实机验证) |
| 查版本更新、历史审查与测试证据 | [版本记录](#版本记录) · [项目沿革与原始记录](#项目沿革与原始记录) · [第三方声明](../THIRD_PARTY_NOTICES.md) |

## 功能与操作指南

从这里完成一次游戏配置，或按左侧导航查找功能。需要确认某个文件的发布者或某个数值的含义时，可直接转到[组件来源与用途](#组件来源与用途)或[参数手册](#画质与补帧参数)。

### 下载安装

| 0.1.6 发布文件 | 什么时候选 |
| --- | --- |
| [Windows x64 安装版](https://github.com/lxl2000927/NeuralFrame/releases/download/v0.1.6/NeuralFrame-0.1.6-Setup-x64.exe) | 需要选择安装目录、创建快捷方式、从系统卸载。 |
| [Windows x64 便携版](https://github.com/lxl2000927/NeuralFrame/releases/download/v0.1.6/NeuralFrame-0.1.6-Portable-x64.exe) | 直接运行单个 EXE。用户设置和组件缓存仍使用应用数据目录。 |
| [带原生组件的源码包](https://github.com/lxl2000927/NeuralFrame/releases/download/v0.1.6/NeuralFrame-0.1.6-Source.zip) | 从源码运行或重新打包时，需要中文面板、预加载器和 F8 桥接。[构建步骤](#开发与构建) |

需要核对文件时，在 PowerShell 运行 `Get-FileHash .\NeuralFrame-0.1.6-Setup-x64.exe -Algorithm SHA256`，按文件名对照发行清单。便携版和源码包用相同方法。[SHA-256 清单](https://github.com/lxl2000927/NeuralFrame/releases/download/v0.1.6/SHA256SUMS.txt)

### 找游戏与检查兼容性

- **首页 → 扫描游戏库** 会发现可识别的本机游戏。可搜索、按平台分组、更换封面或隐藏游戏。要找回隐藏项，进入「设置 → 游戏库与扫描 → 已隐藏的游戏」。
- **游戏 → 添加游戏** 用来选单个游戏目录；**添加扫描文件夹** 用来长期扫描整个库。商店不同或路径不同的副本要分别配置。每个游戏若有多个 EXE，优先核对实际进入场景的程序。
- **游戏 → 批量扫描** 在部署前检查多款游戏的位数、API、已识别输入和候选路线。可导出 JSON 或 CSV，也可保留未完成的报告。「待确认」的条目适合到游戏详情检查 EXE 或图形 API。
- **画质与补帧 → 更多操作 → 重新检测文件** 会重新检查当前游戏。游戏升级、改用 DX12 启动或装入新的宿主后，可用它更新识别结果。联网游戏和带反作弊的程序按游戏方规则操作；部分路线会直接阻止部署。

### 配置与应用

| 游戏页入口 | 用途 | 操作后看哪里 |
| --- | --- | --- |
| 安装与运行环境 | 核对 EXE、位数、API、自动推荐的「实现方案」和已检测文件。没有 DLSS 时，页面会按游戏实际输入以能力标签列出候选方案。 | 选择方案后先点「预览并应用安装方式」，核对目标目录和文件。 |
| 硬件档位、神经渲染 | 按 GPU 与显存选择工作分辨率和工作集，选择模型、运行库，或只应用 NR 设置。 | 查看模型的架构匹配、安装状态与运行诊断。[硬件与模型参数](#渲染资源开销与神经渲染) |
| 多帧生成 | 选择当前游戏允许的引擎，以及由这个引擎管理的倍率或输入策略。 | 按界面提示重启，到游戏内启用对应输入，再查看本次会话的插件读数。[补帧参数](#帧生成) |
| 配置预设 | 命名并保存当前路线的配置，供本游戏重用、导入或导出。预设记录可由桌面管理的参数和组件选择。 | 载入后先生成草稿，可撤销；核对预览后才写入游戏。 |
| 组件与版本 | 查看当前游戏的推荐组件组合、磁盘文件和已指定的版本。 | 点「配置组合」到「画质与补帧」选择功能，预览时按需准备组件。要指定单个版本，展开「自定义组件版本」，选择与游戏文件匹配的已入库版本，再预览变更。组合稳定后可「锁定当前组合」。 |

在「当前方案组合」可对照所选程序的画面输入、补帧引擎、共用运行库与待应用值。应用后打开「部署验证」，依次核对文件写入、游戏进程加载和实际输出。查看历史输出时，先核对观测时间是否属于本次游戏会话。

**例：Radeon 上某款 DX12 游戏只有 FSR 3.1 超分。** 在安装环境选择实际的 64 位 EXE；若页面列出独立 XeMFG，先准备 Intel 运行库与 MFG 插件，再预览部署。进入游戏开启 FSR 3.1 超分，关闭游戏自带的 FSR 或 XeFG 帧生成，按 Backspace 查看 XeMFG 是否读到输入。已有兼容 OptiScaler 宿主时，改到对应宿主菜单查看输出。[按 API 和宿主选路线](#游戏适配与补帧路线)

### 下载、入库与历史版本

| 入口 | 用途 |
| --- | --- |
| 组件 → 检查更新 | 从配置的发布源读取版本。展开「历史版本」查看同一组件的其他构建，点一行比较版本说明、适配状态和文件指纹。若遇到 GitHub 限流，可根据页面给出的时间再次检查。 |
| 下载入库 / 导入 | 为本机组件库准备发布包、单个 DLL 或插件。导入时先选组件类型，再选文件。进入对应游戏的「组件与版本」选择要应用的版本。 |
| 下载源设置 | 无镜像时直连 GitHub。填写自定义镜像前缀后选择「GitHub 优先」或「镜像优先」，首选源失败时回退。文件身份仍依官方元数据和本版固定清单核对。 |
| 组件 → 版本行 | 查看当前下载进度。点击「排队中 · 取消」可移出等待项。下载阶段暂停会保留可续传的数据，「取消并清理」会删除该任务的临时分段。 |
| 组件 → 缓存管理 | 查看占用并清理未引用、可重新下载的版本和临时文件。手动导入的文件、内置组件、游戏选中版本和恢复备份受到保护。 |
| 附加组件 | 添加自己的 `.addon` 或 `.addon64`，填写名称、标签与说明。同名文件一次可启用一个；下次通过 64 位「原生 DLSS + ReShade」安装时附带。移除条目会保留原文件。 |

### 游戏内面板

| 在哪里打开 | 什么时候用 |
| --- | --- |
| **F7 性能监控** | 在「叠加层」选择游戏和 EXE，可预览隐藏、精简、详细三种模式和四个浮窗位置。支持 F7 插件的游戏可安装并保存设置，游戏中按 F7 切换模式、按 Home 调整位置。鸣潮使用独立加载路线，目前仅支持页面预览。可导出 32 或 64 位插件。 |
| **Home 原始菜单** | 在适配的 ReShade 路线打开完整菜单。加载配套 RenoDX 后，可使用中文单遍调校和四组预设。 |
| **F8 紧凑面板** | 在「叠加层」启用「随支持的安装路线添加内置面板」，应用到游戏并保持管理器运行。按默认 F8 查看 DLSS、Feeder、着色器和连接状态。游戏中的控件按实际加载的插件开放。 |
| **Insert / Backspace** | Insert 用于对应路线的 OptiScaler 或 Encore 自带菜单，独立 XeMFG 默认用 Backspace 查看输入与运行状态。这些菜单由各自的组件提供。 |

叠加层页可预览或自定义 F8 配色、更换快捷键、管理面板插件，以及查看本地服务与游戏连接。游戏中可拖动标题栏移动 F8 面板，按 Esc 关闭。面板没有显示实时控件时，先确认管理器仍在运行，再到面板状态页检查桥接连接和已加载的插件。[F7 读数与 F8 实时参数](#f7-监控与-f8-实时控制)

### 运行诊断、回滚与恢复

| 遇到的情况 | 去哪里看、怎么处理 |
| --- | --- |
| 已经装好，实际画面看不出变化 | 进入实际游戏场景，在「游戏 → 运行诊断」点「立即检测」，需要连续观察时开启自动检测。先看正在运行的 EXE，再看进程加载的模块、插件日志和会话时间。 |
| 已选 3×，不知道是否生效 | 比较同一会话的基础帧率和插件报告的输出帧率，以及日志记录的有效倍率。只有已保存的设置、磁盘文件或过期采样时，仍缺少本次运行的倍率证据。 |
| 想复查一次操作或报告问题 | 「历史」记录操作时间、类别与文件变更。游戏页可导出诊断报告。兼容性页的 1080p 显存数据是估算值，实际波动可在 F7 查看。 |
| 刚改好草稿，还没确认 | 点「撤销」丢弃待应用的修改。要撤回已经写入的组件变更，应关闭游戏，再在「组件与版本」使用回滚。 |
| 想完整卸载一款游戏的插件 | 关闭游戏，在「更多操作 → 一键卸载并恢复」使用对应游戏目录中的 `_DLSS5_Backup` 还原。若同名文件已被其他工具改动，先阅读冲突提示并保留备份。 |

### 桌面设置与数据

「设置」可查看物理显卡、显存和显示器，设置简体中文或 English、主题、12–18 px 正文字号、托盘行为和窗口位置。**界面兼容模式**会在重启管理器后关闭桌面界面的硬件加速，适用于管理器窗口出现残影时。

扫描目录、排除目录、平台分组和自动扫描其他磁盘控制游戏发现范围。Windows 的设置、游戏列表和组件库存放在 `%APPDATA%\NeuralFrame`，游戏原始文件的备份存放在各自游戏目录。

首次升级时，请先退出旧版。NeuralFrame 会将旧目录 `dlss5-swapper-enhanced` 中的数据复制到临时目录，校正封面和自定义模型路径，再一次性启用新目录。已有独立 NeuralFrame 配置时优先使用该配置。旧目录保留作升级备份，先前安装的 F8 插件和已注册的共享 Vulkan 层仍可通过原路径工作。新安装使用 NeuralFrame 目录。

单独清理组件缓存请前往「组件 → 缓存管理」。在「设置 → 数据与缓存」选择「清理缓存并恢复初始状态」，会同时清理可释放的组件缓存、重置管理器设置和游戏库索引，默认保留游戏部署。手动导入的组件、回滚备份、操作历史和叠加层配置会保留。

卸载管理器前想一并撤销部署，可在重置选项中勾选「同时还原所有已部署游戏」。预览会列出有安装记录的游戏，包括单独安装过叠加层的游戏。确认后，管理器逐个恢复原文件并移除部署的组件。游戏离线、备份损坏或文件在预览后发生变化时，界面会列出需要处理的游戏，并保留缓存和索引供重试。

在「设置 → 软件更新」可核对当前版本、检查更新和查看版本说明。自 0.1.4 起，Windows x64 可在应用内下载更新，会按运行方式选择安装包或便携包，核对大小和 SHA-256 后保存到系统下载文件夹的 `NeuralFrame` 子目录。安装版可打开安装程序，便携版可定位到新版文件。0.1.3 需要从发行页手动下载。Linux AppImage 可下载、重启安装和恢复上一版本。[各平台构建方式](#开发与构建)

## 游戏适配与补帧路线

在 NeuralFrame 0.1.6 的「游戏 → 画质与补帧 → 安装与运行环境」选择游戏 EXE 和图形 API。先确认游戏在这张显卡上能开启的输入，再选引擎。超分（SR）提供重建画面所需的数据。帧生成（FG）插入中间帧。游戏可能只提供其中一项。

| 本机情况 | 首先查看 |
| --- | --- |
| Radeon，游戏没有原生补帧 | 按 DX12、Vulkan 和是否已有 OptiScaler 宿主选择。[Radeon 输入与路线表](#radeon-与没有原生补帧的游戏) |
| RTX，游戏没有原生 DLSS 超分 | 游戏页列出 Feeder、RenoDX DLSS Tool 等适配方式。无原生帧生成的 64 位离线游戏还可查看 [RTX Encore](#rtx-encore-部署指南)。 |
| 游戏能启用原生 DLSS-G | 查看显卡适用的 NVIDIA MFG、ANR 或 sm86 插件，再比较引擎的倍率设置。[组件与发布者](#插件与帧生成) · [倍率表](#帧生成) |

### 游戏内面板与可选帧生成

F7 由 Enhanced v2.3.5 的中文 ReShade 插件引入。该版本的便携包和安装包都包含双架构插件。NeuralFrame 自行构建适配版，可以在「叠加层 → F7 性能监控 → 导出插件文件」保存 32 位或 64 位文件。[上游 F7 实现](https://github.com/skyi7943-cmd/DLSS5-Swapper-Enhanced/blob/ea23fd10f1c66aa8224fbeefbba89ae7026e6db1/overlay/zh-cn-overlay.cpp#L1111) · [原始发布](https://github.com/skyi7943-cmd/DLSS5-Swapper-Enhanced/releases/tag/v2.3.5)

在「叠加层 → F7 性能监控」可为所选程序预设四角位置和显示模式，再预览安装。游戏中按 F7 切换模式，按 Home 调整位置。NVIDIA 整卡显存按渲染设备 LUID 匹配，无法取得时显示 DXGI 进程用量和预算。延迟读数标明 Reflex 输入至 GPU 或 DXGI 排队估计。

游戏页的补帧卡片按当前程序提供 NVIDIA DLSS 帧生成和 ANR 引擎选择，安装与运行环境中也可选择 Dlssg_for_sm86。RenoDX 单遍路线提供四个预设。

ANR FG B20 提供完整包和供已有 OptiScaler 宿主使用的附加包，增加 scRGB HDR 与 Blackwell 模型。游戏必须提供可用的 DLSS-G 输入，附加包还会检查当前游戏程序能加载的宿主及其自定义提供程序能力。可从 B18 预览升级并保留已有配置。在游戏中启用 NVIDIA 帧生成，按 Insert 打开 OptiScaler。已有原生 DLSS 超分的游戏可在完整包中另外启用 DLSS 神经渲染。sm86 0.4.2 标准包用于 DX12，三角洲专版提供 DX12 和 Vulkan。实际倍率由游戏和驱动决定。

组件资料页另列 Pipo sm86-10 的 DX12 发布记录。Pipo 默认使用预设 C、内核模式 2，作者的实机记录来自 RTX 3070。两份发行包的帧数配置均优先于驱动限制，NeuralFrame 将该分支保留为参考资料。[文件核对与适配结论](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/UPSTREAM-COMPARISON-2026-11-17.md#pipo-dx12-实包核对)

### Radeon 与没有原生补帧的游戏

Steam 版《漫威蜘蛛侠：迈尔斯·莫拉莱斯》以 AppID `1817190`、Steam 安装目录和 `MilesMorales.exe` 三者匹配为准。DX12 且存在 DLSS 帧生成输入时，可选择 R3，并从游戏页同步该游戏的 NVIDIA 倍率。三角洲使用自己的私有 Streamline 目录。《迈尔斯》的 R3 只在明确选择更新原生 Streamline 时，才会同时更新主程序旁已集成的帧生成插件与入口。[RTXManager 游戏设置](https://github.com/pandaligx/RTX-FG-Manager/blob/v4.3.42/rust/src/miles_profile.rs)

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

引擎及组件随原始发布包附带许可。版本资料见 [ANR FG B20](https://github.com/apex-compute/ANR/releases/tag/FG-V.B20)、[Dlssg_for_sm86 0.4.2](https://github.com/sdli1995/dlssg_for_sm86/releases/tag/0.4.2)、[RTX-FG-Manager 4.3.39](https://github.com/pandaligx/RTX-FG-Manager/releases/tag/v4.3.39) 和 [Enhanced 2.3.5](https://github.com/skyi7943-cmd/DLSS5-Swapper-Enhanced/releases/tag/v2.3.5)。

## 组件来源与用途

在「组件」点某个版本，可查看作者项目、发布记录、本地文件和 NeuralFrame 的部署条件。下面列的是 **0.1.6** 的组件和配套依赖。作者、发布包提供者和下载镜像有时是三方，例如 sm86 的作者发布代码，RTX-FG-Manager 提供本版使用的完整包。

[超分与模型](#超分与模型) · [插件与帧生成](#插件与帧生成) · [加载器与配套工具](#加载器与配套工具) · [版本与入库](#版本与入库) · [参数手册](#画质与补帧参数)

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
| ANR FG · 完整包 | 带宿主、ANR 提供程序、模型与配置。0.1.6 配套 B20，目标是有原生 DLSS-G 输入的 64 位 DX12 / Vulkan 游戏。支持的 Radeon 等 FP16 显卡可使用 ANR 补帧；联用 DLSS 神经渲染还须原生 DLSS 超分和兼容 NVIDIA GPU。 | [apex-compute / ANR](https://github.com/apex-compute/ANR) · [B20 完整包与插件包](https://github.com/apex-compute/ANR/releases/tag/FG-V.B20) |
| ANR FG · OptiScaler Add-on | 同作者的轻量插件包，只补齐 ANR 提供程序与模型。管理器先检查目标 EXE 能加载的现有宿主是否支持自定义提供程序。完整包和 Add-on 分别记录 B01–B20 历史。 | [apex-compute / ANR 发布历史](https://github.com/apex-compute/ANR/releases) |
| Dlssg_for_sm86 · 标准版 | 在有 DLSS-G 输入的 64 位 DX12 游戏中，为 GeForce RTX 提供 DLSS / XeSS 补帧引擎选择。默认配套 0.4.2。下载 0.4.3 后可选择原作者版或 RTXManager 完整包，两者入口指纹独立。新版支持补帧质量、光线重建和新增超分模式。 | sdli1995 发布原项目，pandaligx 提供本版使用的完整包。[原作者 0.4.2](https://github.com/sdli1995/dlssg_for_sm86/releases/tag/0.4.2) · [RTX-FG-Manager 配套包](https://github.com/pandaligx/RTX-FG-Manager/releases/tag/payloads) |
| Dlssg_for_sm86 R3 · 三角洲 / 迈尔斯 | 默认配套 `0.4.2+rtxfg.3`，也可下载并选择 `0.4.3+rtxfg.1`。三角洲渲染程序可走 DX12 或 Vulkan，使用私有运行库。Steam 版《迈尔斯》走 DX12，并可同步该游戏的 NVIDIA 倍率。Pipo sm86-10 另有独立的版本资料。 | [pandaligx / RTX-FG-Manager](https://github.com/pandaligx/RTX-FG-Manager/releases/tag/payloads) · [Pipo 独立发布](https://github.com/pipotoufikxyz-lgtm/dlssg_for_sm86-MFG-version/releases/tag/sm86-10) |
| XeMFG 配套 OptiScaler 10 宿主 | RTXManager 的 MFG 1.7.2 配套包包含作者的宿主 DLL 与许可说明。仅在游戏页勾选「同步更新已识别的 OptiScaler 宿主」时替换。 | [dashdogy / OptiScaler](https://github.com/dashdogy/OptiScaler) · [RTXManager 配套包](https://github.com/pandaligx/RTX-FG-Manager/releases/tag/payloads) |
| RTX Encore | 为缺少原生帧生成的离线 RTX 游戏提供可选后端。可分别配置帧生成、NR 和附加超分。下载 2.5.2 后可在游戏页的 Encore 引擎版本中选择。默认推荐 2.5.1，修复部分 DX12 游戏在 ReShade 与 DLSS 超分并用时启动崩溃。2.5.0 增加 MWSR、NIS、FSR 1 和空间抗锯齿；2.3.0、2.4.1、2.4.2 保留各自支持的设置。 | SilyNoMeta 发布原始引擎包。[2.5.2](https://github.com/SilyNoMeta/rtx-encore/releases/tag/v2.5.2) · [RTX Encore 2.5.1](https://github.com/SilyNoMeta/rtx-encore/releases/tag/v2.5.1) · [本项目接入范围](#rtx-encore-部署指南) |
| OptiScaler · DLSS-NR / Pre-SR Multipass | 作为超分和插件宿主，读取游戏已有输入。DLSS-NR 有 0.2.0-patch1 与历史 0.1.1.5 构建。0.8.92-presr 提供超分前多通道处理。0.9.97 和 0.10.0 提供简体中文菜单，可按游戏选用。下载 0.10.0 时会准备并校验该构建和私有 Streamline 2.14.16。首次安装默认关闭神经渲染，需要时可在游戏页选装 310.9.16 模型。XeMFG 插件另有宿主要求。 | [Dagherbou / DLSS-NR](https://github.com/Dagherbou/OptiScaler_DLSSNR) · [wilsjo2 / Pre-SR](https://github.com/wilsjo2/OptiScaler-DLSSNR-PreSR-Multipass) · [0.8.92 配套构建](https://github.com/jlrouzies-fr/OptiScaler-DLSSNR-PreSR-Multipass/releases/tag/v0.8.92) · [0.9.97 中文分发](https://github.com/pandaligx/RTX-FG-Manager/releases/tag/payloads) |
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
| 中文面板适配层 / F7 性能监控 | 内置 `dlss5-zh-cn.addon32/64` 提供中文控件、单遍调校和 F7 浮窗。F7 随 Enhanced 2.3.5 引入，NeuralFrame 维护适配实现。 | [Enhanced F7 来源](https://github.com/skyi7943-cmd/DLSS5-Swapper-Enhanced/releases/tag/v2.3.5) · [Yukikaze20170315 翻译](https://github.com/Yukikaze20170315/RenoDX-DLSS5-Generic) · [本版源码](../overlay/zh-cn-overlay.cpp) |
| F8 紧凑叠加层 | 内置 64 位 ReShade 桥接 `dlss5-lab-overlay.addon64`，把游戏当前可用的参数连接到管理器绘制的面板。需要管理器运行。 | [本项目 F8 源码](../overlay/overlay.cpp) · [ReShade](https://github.com/crosire/reshade) · [Dear ImGui](https://github.com/ocornut/imgui) |
| 模拟器与 Vulkan 部署档案 | 部分模拟器识别和 Feeder 安装逻辑源于 DLSS5-Autopilot，已整合进管理器。 | [Kizzuwatnaa / DLSS5-Autopilot](https://github.com/Kizzuwatnaa/DLSS5-Autopilot) |
| 桌面界面与配置编辑 | Electron 运行桌面应用，React 绘制主界面，Lucide 提供图标，jsonc-parser 让 Encore 配置可在保留注释的情况下更新。 | [Electron](https://github.com/electron/electron) · [React](https://github.com/facebook/react) · [Lucide](https://github.com/lucide-icons/lucide) · [Microsoft / jsonc-parser](https://github.com/microsoft/node-jsonc-parser) |

### 版本与入库

检查更新时，已知版本会标明「下载后可在游戏页选择」，需要检查实际文件的版本标为「下载后自动核验」。核验通过后可到游戏页选版，待适配的版本可在详情中查看原因。确认游戏的部署预览后才写入游戏目录。

- DLSS SR、FG、RR 的 310.9 系列补丁会核对来源、实际文件版本和加载接口。原生 FG、RR 还要匹配游戏上的原生 DLL。固定配套的多帧生成路线继续检查自己的支持范围。
- 独立 XeMFG 支持选择同一 Intel XeSS SDK 3.0 系列中经核验的 XeSS 帧生成与 XeLL 组合。检查覆盖两份 DLL、公共接口头文件和随包许可。XeMFG 的 OptiScaler 插件路线使用游戏宿主的运行库。
- Feeder 1.17 和 1.19 系列会比对客户端、宿主、着色器、辅助插件和 Vulkan 层。功能文件一致的重打包版本可选用对应运行库组合，协议或文件有变化时显示待适配。Streamline 历史包可在组件页查看及留存。
- RenoDX 神经渲染和多通道插件会核对插件指纹和包内文件。仅调整说明文件的重打包版本可在对应游戏中选择，插件本体或依赖变化则显示待适配。游戏页会把部署文件完全相同的已核验版本列在同一选项中。
- 模型入库时从实际 DLL 读取显卡架构，游戏页据此筛选。

- **配套包**指本版已经选定的文件组合。清单有 29 个按需下载包，另有中文适配与预加载器、MFG 许可证两个内置条目。F8 桥接随应用单独提供。部分配套包托管在 NeuralFrame 的发行存档，其余按清单指向作者或整包发布方。[包地址、上游、大小和 SHA-256](../src/core/runtime-catalog.json)
- **历史版本**来自「检查更新」。例如 ANR 按完整包与插件包分别扫描，sm86 同时看原作者与 RTX-FG-Manager，XeSS 查 Intel SDK 发行包。只有发布记录的条目可以用来查来源；能否下载和应用请看该行状态。[版本发现规则](../src/core/component-definitions.js)
- **组合按需下载**表示所选功能用到这个组件时，游戏页会列出缺少的包，下载校验后再预览文件变更。已准备的组件会复用缓存。[组合依赖清单](../src/core/runtime-payload.js)
- 游戏页「组件与版本」默认跟随推荐组合。在「自定义组件版本」中可为当前游戏已识别的文件指定已入库、位数匹配的版本。清除指定版本后，下次应用配置时使用组合版本。恢复已写入的文件可用回滚或恢复原始文件。[版本身份与适配](../src/core/component-compatibility.js)
- **游戏已加载**需要在启动游戏后检查。项目说明里的测试记录标有版本和环境，选择同名插件、不同版本或不同 GPU 时应查看各自记录。[版本测试资料](../src/shared/component-evidence.js) · [第三方许可](../THIRD_PARTY_NOTICES.md)

## 画质与补帧参数

适用于 NeuralFrame **0.1.6**。先看参数属于哪个引擎。以「3×」为例，ANR 用它限制最多能生成几帧，独立 XeMFG 用它请求固定倍率，OptiScaler 插件则由游戏内的宿主菜单调节。游戏页的设置要经过预览和应用。F8 的实时控件由游戏里已加载的插件提供。

[安装环境](#安装环境) · [渲染资源开销与神经渲染](#渲染资源开销与神经渲染) · [帧生成](#帧生成) · [RTX Encore](#rtx-encore) · [鸣潮独立加载](#鸣潮独立加载) · [Home 单遍调校](#home-单遍调校) · [F7 监控与 F8 实时控制](#f7-监控与-f8-实时控制) · [Feeder 实时参数](#feeder-实时参数)

### 安装环境

| 参数 | 可选值与作用 |
| --- | --- |
| 可执行文件 | 选实际渲染游戏的 EXE。一个目录可能同时有启动器、DX11 和 DX12 程序；组件探测和预览针对选中的程序。 |
| 渲染 API | 默认自动检测。可指定 DirectDraw、DirectX 8 / 9 / 10 / 11 / 12、Vulkan、OpenGL。手动值用于匹配游戏实际启动模式，游戏本身的渲染器仍在启动参数或游戏设置中选。 |
| 实现方案 | 按当前 EXE、渲染 API、原生超分/补帧输入及显卡自动推荐首选方案，并以能力标签直观对比所有候选（原生 DLSS、Feeder、OptiScaler、RenoDX、ANR FG、sm86、XeMFG、OptiFG、RTX Encore 等），可随时点「恢复推荐方案」一键切回。 |
| ReShade 加载文件 | 适用路线可在 `dxgi.dll`、`d3d11.dll` 之间选择，决定游戏通过哪个文件加载 ReShade。可选项受渲染接口限制。 |
| OptiScaler 构建 / 引擎版本 | 指定部署的宿主或插件版本。历史版能否使用取决于对应文件指纹与设置协议；更换版本前先查看现有配置是否兼容。[组件来源](#组件来源与用途) |

### 渲染资源开销与神经渲染

#### 自动匹配与资源开销模式

| 资源开销模式 | 适用条件 / 匹配规则 | NR 工作分辨率 / 处理遍数 / 最多工作集 |
| --- | --- | --- |
| 自动（按本机显存） | 显存 `≤ 10 GiB` 自动使用省显存模式；`> 10 GiB` 自动使用原生满血 | 按检测到的本机显存匹配 |
| 省显存模式 | 可在「神经渲染高级微调 / 高级参数」中手动指定 | 75% / 1 遍 / 4 组 |
| 原生满血 | 可在「神经渲染高级微调 / 高级参数」中手动指定 | 100% / 1 遍 / 8 组 |

已有保存记录时，管理器沿用选过的运行库组合。首次配置按物理显卡架构推荐，Blackwell 默认使用更新组合，其余显卡默认使用基准组合。游戏自带的 DLSS 版本单独显示在磁盘信息中。补帧修补策略按显卡架构选择，工作分辨率与缓冲工作集预算按物理显存容量选择，也可在神经渲染高级微调中切换自动、省显存或原生满血。[自动匹配与开销逻辑](../src/core/hardware-profile.js) · [模型与运行库定义](../src/core/neural-models.js)

| 参数 | 用途与读法 |
| --- | --- |
| 启用神经渲染 / 模型 | 在关闭状态下也可以选择模型。应用后会记住选择，启用时再部署。如果组件页已经指定模型，预览会提示本次换模是否清除原指定。推荐项按显卡架构和本地可用文件选择，旧版模型带有单独标签。[模型对照](#模型列表怎么看) |
| 保存模型预设 | 在画质页换模后保存预设，会记录新模型并移除预设里的旧组件指定。在组件页改选模型包后保存，会记录该包及其对应模型。导入旧预设时会识别历史模型名称。 |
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

### RTX Encore

入口为「游戏 → 画质与补帧 → 安装与运行环境 → RTX Encore」。这些设置适用于符合要求的离线 RTX 游戏。改好后点「预览并应用 Encore 配置」，重启游戏，按 Insert 查看。

| 参数 | 取值 | 对画面或运行的影响 |
| --- | --- | --- |
| DLSS 帧生成倍率 | 关闭、2×–6× | 指定 Encore 的生成倍率。5×、6× 标为实验性；缺少独立 HUD 输入时，界面也可能参与插帧。 |
| 运动估计来源 | 优先游戏矢量、Encore、Shader（vort）、Optical Flow 质量 / 速度 | 决定如何估算物体位移。优先游戏矢量时，缺失输入会回退到估计；可在镜头平移、物体边缘或 HUD 附近比较重影。 |
| 附加超分引擎 | 关闭、NVIDIA DLSS；2.5.0 另有 MWSR、NIS、FSR 1 | 适用于没有原生 DLSS SR 的目标。附加 DLSS 采用游戏分辨率 / DLAA；后三项按单帧做空间缩放。DX11 / DX12 空间缩放须使用同宽高比的小窗口，单维最多放大两倍。 |
| 空间超分锐化 | 0–100%，默认 30% | 增强缩放后的边缘。看文字和高对比轮廓是否出现亮边，再决定是否继续提高。 |
| 空间超分抗锯齿 / 处理位置 | 关闭、SMAA 1x、FXAA 3.11；缩放前 / 后 | 缓和空间缩放时的锯齿，HUD 也参与。SMAA 另有低、中、高、极高四档。 |
| 原生 DLSS 超分比例 | 跟随游戏、DLAA、极高质量、质量、平衡、性能、超高性能、自定义 | 只在游戏已有 DLSS SR 时显示，控制送入超分的渲染尺寸。自定义按整数百分比填写，2.3.0 为 50–100%，已适配的 2.4.1 起为 33–100%。 |
| Encore 神经渲染 / 模型 | 关闭或启用，选择模型文件 | 可单独开启。当前接受 310.8.0 / 310.9.16 模型协议，还会检查模型文件身份与实际 GPU 架构。 |
| NR 工作分辨率 / 自定义比例 | 跟随渲染、输出分辨率、质量、平衡、性能、超高性能、自定义 33–100% | 只决定 NR 推理的工作尺寸。新配置自定义值为 75%；已有 JSONC 缺少比例时按引擎默认 67% 读取。 |
| NR 处理次数 / 逐遍处理位置 | 1–4 遍；每遍可跟随全局、超分前、超分后或最终画面 | 新配置 1 遍。逐遍位置需已适配的 2.4.1 或更高版本。混合位置要求兼容原生 DLSS；超分前实验路线与 RR / DLAA 不兼容。 |

[Encore 选版与配置保护](#rtx-encore-部署指南) · [Encore 界面与校验](../ui/src/features/EncorePanel.tsx)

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

[Feeder 实时控件与限制](../overlay/feeder-controls.hpp) · [Feeder 1.17.0 原始实现](https://github.com/jlrouzies-fr/DLSS5-Feeder/blob/v1.17.0/src/dlss5-feed.cpp) · [返回功能指南](#功能与操作指南)

### 面板、扫描与管理器偏好

| 参数 | 可选值与用途 |
| --- | --- |
| F8 主题 / 快捷键 | 翡翠绿、蔚蓝、紫晶，或自定义名称和强调色。默认 F8，可组合 Ctrl、Alt、Shift。Home 和 Esc 用于原始菜单与关闭面板。 |
| 随支持的安装路线添加内置面板 | 开启时，之后的适配部署会附带 F8 桥接。关闭只影响后续安装；已有游戏面板可在叠加层的插件管理处移除。 |
| 诊断刷新 | 「立即检测」读取一次当前进程和模块。开启自动检测后，运行诊断页按约 5 秒间隔更新。倍率读数会在过期后标示。 |
| 下载镜像 / 优先级 | 镜像前缀留空时使用 GitHub 直连。填入有效前缀后选 GitHub 优先或镜像优先。可在同一任务的状态里看下载失败原因。 |
| 自动扫描其他磁盘 / 来源与排除目录 | 决定自动发现的范围。手动添加的游戏会保留。按平台分组只改变列表显示方式。 |
| 语言 / 主题 / 字号 | 简体中文或 English，深色或浅色，正文 12–18 px。此处控制桌面窗口，F8 单独选择外观。 |
| 托盘 / 窗口记忆 / 界面兼容模式 | 决定关闭窗口是否驻留、是否记住大小位置，以及是否在下次启动时禁用管理器界面的硬件加速。 |

部分 32 位旧游戏另有随路线生成的 `NeuralFrame-Legacy.ini`。`CpuLimit=8` 用于匹配的 Prototype 进程，限制其使用的逻辑处理器数；`LegacyMemory=1` 为识别到的旧版 Delta Force 引擎启用兼容内存报告；`GoldSrc=1` 用于 `hl.exe` 的兼容处理。预览可查看该游戏实际生成的条目。[老游戏适配与构建](#开发与构建) · [预加载器实现](../src/native/dgv_preload32/)

## RTX Encore 部署指南

在游戏页的「画质与补帧 → 安装与运行环境」选择 **RTX Encore**。首次安装推荐 2.5.1，已有安装保持当前引擎。下载 2.5.2 后可在游戏页选用，也可选择已入库的原版 2.3.0、2.4.1、2.4.2 或 2.5.0。关闭游戏后调整参数，点击「预览并应用 Encore 配置」，检查变更并确认。重新启动游戏后按 **Insert** 打开 Encore 面板。

### 当前范围

Encore 仅供离线游戏使用。应用检查目标目录与程序附近的反作弊组件，发现已知保护时阻止预览和部署。无法由文件判断的在线模式请按作者要求避开。[上游安装说明](https://github.com/SilyNoMeta/rtx-encore/blob/v2.5.0/docs/INSTALLATION.md)

在无原生 DLSS 超分的目标中，2.5.0 提供 **MWSR、NIS、FSR 1**。选择空间超分时将输出设为屏幕分辨率。DX11 / DX12 游戏需以同宽高比的小窗口运行，每个维度最多放大两倍。Vulkan 需要游戏使用兼容的呈现格式。只开启空间超分时，首次安装只部署 Encore、对应的第三方声明与 JSONC。参数可随 Encore 预设导出和导入。[上游使用指南](https://github.com/SilyNoMeta/rtx-encore/blob/v2.5.0/docs/GAMES-WITHOUT-DLSS.md)

空间锐化范围为 0–100%，默认 30%。SMAA 1x 和 FXAA 3.11 都能在缩放前或缩放后运行，HUD 也参与处理。SMAA 另有低、中、高、极高四档。应用会保留其他锐化设置和游戏中的独立调参。游戏内效果取决于实际呈现路径。[上游配置字段](https://github.com/SilyNoMeta/rtx-encore/blob/v2.5.0/docs/SETTINGS.md#superresolutionsharpening)

- 首批适配 Windows 上的 64 位 DX11、DX12、Vulkan、NVIDIA RTX 20/30/40/50 系列。游戏目录未发现原生 FG 文件才开放新增帧生成路线；这是文件检查，不是完整的引擎能力证明。
- 新增 DLSS 帧生成 Off / 2–6×，5–6× 标记实验性；运动估计选择游戏矢量（缺失时回退）、Encore、vort Shader、NVIDIA Optical Flow 质量/速度。
- 无原生 DLSS SR 时可选择附加 DLSS（游戏分辨率 / DLAA），已有原生 SR 时默认跟随游戏，也可显式设置比例覆盖。NR 可独立开启，支持模型选择、工作分辨率、33–100% 自定义比例与 1–4 次处理；仍校验模型文件指纹和实际 GPU 架构。当前仅接受 310.8.0 / 310.9.16 模型协议。
- 首批不开放 XeSS/XeFG、Smooth Motion、驱动文件移植、自动修改游戏引擎配置或全量 Encore 设置。Intel 引擎的运行库未随此 NVIDIA 适配路线准备，不应在游戏内切换这些引擎。
- 2.4.1 开放每遍 NR 的 `inherit / before-sr / after-sr / present` 位置；混合位置需要兼容的原生 DLSS，超分前路线不支持 RR / DLAA。原生 DLSS SR 的 `dlssRenderScale=custom` 比例范围为 33–100%，2.3.0 为 50–100%。这与 NR 自身 33–100% 的工作分辨率比例是两项不同设置。无原生 SR 的附加 DLSS 仍使用游戏分辨率 / DLAA。切换版本时不兼容的已启用配置会明确拒绝，不静默忽略或夹值。
- 已有原生补帧的游戏继续使用现有路线；鸣潮（包括缺官服资源清单的渠道）保留独立加载，前后端均拒绝 Encore。不会替换其启动器校验文件。

### 部署与配置保护

「Encore 配套运行库」可分别选装补帧、超分辨率和神经渲染所需文件。选择「仅安装补丁」会关闭依赖这些文件的功能。保存预设时会记住勾选项，载入预设后仍可调整。预览会标明方案必需文件、选装文件和指纹一致的游戏原件，恢复时会保留复用的原件。

组件检查更新读取作者的发行仓库。2.5.1 原包 SHA-256 为 `89bd4fa597276bb9c36a89f8bfad704d581cb8aa577ad1e6b47777933f151552`，主 DLL 为 `7701f6aec1561efada29e64aaedc9a7bf01721d481f29d333df0b682922b9758`。清单另行校验该版第三方声明。历史引擎保留各自的文件指纹与声明，游戏页仅应用已适配的指纹。[官方 2.5.1 发行包](https://github.com/SilyNoMeta/rtx-encore/releases/tag/v2.5.1)

加载文件按 `version.dll`、`dinput8.dll`、`winmm.dll`、`dxgi.dll` 顺序选择空闲名称，只部署一份。保留其他工具占用的代理；发现未知 Encore、MFG、OptiScaler、RenoDX NR 或 Feeder 冲突时拒绝叠装。首批尚无手动覆盖代理名称入口。

开发环境可将作者的 `RTX-Encore-v2.5.1.zip` 放入 `vendor/component-cache/`。采集脚本校验压缩包、主 DLL 和声明，再写入 `payload/enhanced/encore/`。发行版仍通过组件库从作者的发行页按需获取。

新增 FG 固定使用 `nvngx_dlssg.dll` 310.9.16 及 Streamline 2.14.16 的 `sl.interposer.dll`、`sl.common.dll`、`sl.dlss_g.dll`、`sl.reflex.dll`、`sl.pcl.dll`。这些文件位于所选 EXE 旁。未知同名文件不覆盖，原有深层 DLSS/Streamline 文件不替换。组件页可以准备 Encore 缓存，实际应用由游戏页统一管理；存在其他运行库版本覆盖时给出提示并保留原选择。

`rtx-encore.jsonc` 按 v4 协议增量修改，仅更新页面负责的参数。保留注释、菜单、风格、曝光、处理顺序和未知字段；格式损坏、重复字段或不支持的协议会停止写入。启用新增 FG 时关闭 Smooth Motion，避免双重补帧。未应用的普通路线草稿与 Encore 草稿分开保存；Encore 草稿还按游戏和 EXE 分别保留，切换目标不会串用倍率或神经渲染参数。

新配置推荐自定义 NR 比例 75%；读取已有配置时，缺失的比例沿用上游默认 67%，避免一次补帧修改改变已有 NR 行为。NR 关闭时不要求修改其隐藏参数。已有原生 SR 的游戏仍可关闭从游戏内或外部工具开启的附加 SR。目标失效、检测到原生 FG 或参数不适配时保留当前后端选择，并在应用前说明原因。

已开启新增 FG 的已有配置，`mode: game`（包括省略 `mode`）按上游规则读取为 2×；`mode: fixed` 省略 `multiplier` 时读取为默认 4×。调整神经渲染后保存仍保留该倍率；动态倍率和 XeFG 等未适配设置继续提示不支持。

文件变更接入现有预览、版本锁定、归属记录、失败回滚和卸载恢复。切换路线保存各自配置。还原或切换前重新核对已部署文件的指纹：其他工具后来修改的文件会保留并中止操作；游戏内可编辑的 JSONC 不按不可变文件处理。重复加载检查也覆盖 EXE 旁的其他 DLL/ASI 及 `plugins`、`scripts` 中的加载文件。Vulkan 路线切换仍遵循原来的共享图层保护，可能需要先还原；Encore 自身不注册 ReShade 全局 Vulkan 图层。

### 验证与限制

自动化覆盖 JSONC 保留、模型/配套指纹、模拟游戏真实文件部署、预览无写入、失败回滚、恢复、鸣潮隔离、DX11/DX12/Vulkan 路由，以及真实 IPC 的按需准备和多 EXE 切换流程。Electron 界面流程检查后端选择、取消/确认、切页、切游戏和切 EXE 保留草稿，以及失效目标的应用拦截。

页面的「已部署 · 待运行验证」表示文件及配置状态，**不表示已经成功渲染或输出对应倍率**。运行诊断可以枚举加载文件；Encore 自己的遥测协议暂未适配为执行计数。Encore 状态使用自身的依赖和 API 条件，不套用原生 DLSS-G 的 DX11 限制、RenoDX 依赖或显存估算；模型架构不兼容及其他加载器冲突仍会提示。

诊断导出包含其 JSONC、`rtx-encore-logs/rtx-encore-status.json` 及已知名称的会话/崩溃文本日志（存在时）。每个日志目录最多取最近 3 份普通日志和 3 份崩溃日志，单文件保留末尾 256 KiB；不导出内存转储及指向外部文件的链接。实际生效、画质、HUD、帧率、延迟和稳定性需要在具体游戏内核对。

依据：[v2.3.0 安装说明](https://github.com/SilyNoMeta/rtx-encore/blob/v2.3.0/docs/INSTALLATION.md)、[无原生 DLSS 游戏](https://github.com/SilyNoMeta/rtx-encore/blob/v2.3.0/docs/GAMES-WITHOUT-DLSS.md)、[配置协议](https://github.com/SilyNoMeta/rtx-encore/blob/v2.3.0/docs/SETTINGS.md)。

## 开发与构建

验证平台为 Windows x64，Node.js 26.13.0、Electron 33.4.11、electron-builder 26.15.3。依赖以 package-lock.json 为准。

[运行桌面应用](#运行桌面应用) · [应用图标](#应用图标) · [原生资源](#原生小组件与按需组件) · [F8 桥接](#f8-桥接开发) · [测试](#桌面与组件测试) · [制作发行包](#制作发行包) · [工作区清理](#工作区清理)

### 运行桌面应用

~~~powershell
git clone https://github.com/lxl2000927/NeuralFrame.git
cd NeuralFrame
npm ci
npm start
~~~

如果 npm 禁用了依赖安装脚本、导致 Electron 可执行文件缺失，可显式执行 node node_modules/electron/install.js 下载锁定的 Electron 运行环境，再启动。

桌面 UI 开发用 `npm run dev`。如果正在运行正式版，先从系统托盘退出。开发窗口沿用本机游戏库和设置，保存 CSS 或 React 组件后会自动刷新。修改 Electron 主进程后，可用 `npm run dev -- --restart-debug` 重启当前项目的开发窗口并继续热刷新。若有部署操作正在进行，请在操作完成后运行重启命令。从托盘退出开发窗口也会停止 Vite。

在仓库根目录运行命令，以 [package.json](../package.json) 的脚本为准。`npm start` 先通过 `prestart` 准备许可、检查类型并构建 [React 主界面](../ui/src/)，再启动 Electron 加载 `src/ui-dist/index.html`。`npm run dev:ui` 只启动 Vite，不启动 Electron 或提供本机接口。[src/renderer/](../src/renderer/) 是旧界面及仍在使用的叠加层、筛选等资源，不是当前主窗口入口，也不能整目录删除。

### 应用图标

透明底的 `assets/neuralframe/mark.png` 是图标母版，也供 Linux 打包使用。替换母版后，在仓库根目录运行 `npm run icon`。脚本裁去透明边缘、将图案居中，生成桌面界面和托盘使用的 128 px `mark-ui.png`，以及包含 16、24、32、48、64、128、256 px 七种尺寸的 Windows `app.ico`。[图标文件](../assets/neuralframe/) · [生成脚本](../scripts/make-icon.js)

### 原生小组件与按需组件

配套源码包 `NeuralFrame-<版本>-Source.zip` 另带 `dist/runtime-bootstrap/` 和 `dist/overlay/`，用于中文适配、预加载器、F8 桥接及许可证。GitHub 自动生成的 Source code 归档只含仓库文件。使用 Git 克隆时，也可以从同版本程序的 `resources/payload/` 和 `resources/overlay/` 复制到上述两个目录。

从源码重建 Home 单遍面板和 F7 监控时，先运行 `npm run overlay:prepare`，再运行 `powershell -ExecutionPolicy Bypass -File scripts/build-zh-cn-addon.ps1 -Stage`。脚本将 32 / 64 位插件写入 bootstrap、更新清单指纹，并同步已有的开发载荷 `payload/`。打包前运行 `node scripts/verify-runtime-bootstrap.js` 校验文件。发行程序内置启动资源，大型运行库和插件按清单在使用时下载并校验 SHA-256。[组件来源与分发方式](#组件来源与用途)

原生构建步骤保留在 [Enhanced 构建记录](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/BUILDING-ENHANCED-ARCHIVE.md)，其中旧版本名称、旧下载地址和离线打包方式仅供历史参考，不能直接用来制作当前轻量发行包。

#### F8 桥接开发

游戏里的 64 位 ReShade 插件通过本机命名管道与管理器通信。修改面板界面从桌面端的 HTML 和 JavaScript 入手；排查游戏内显示或输入时，对照原生插件与桌面桥接两端。[面板入口](../src/renderer/overlay-panel.html) · [面板交互](../src/renderer/overlay-panel.js) · [桌面桥接](../src/overlay-bridge.js) · [原生插件](../overlay/overlay.cpp)

首次构建先运行 `npm run overlay:prepare`，准备指定版本的 ReShade SDK、Dear ImGui 和 Zig。运行 `npm run overlay:build` 生成 `dist/overlay/dlss5-lab-overlay.addon64` 及随包说明和许可证。插件在编译时从 `package.json` 的 `distribution.userDataDirectory` 读取用户目录和管道名；更改该字段后需要重新构建，再运行 `node scripts/test-overlay-profile.js` 核对二进制文件。[构建脚本](../scripts/build-overlay.ps1) · [第三方声明](../THIRD_PARTY_NOTICES.md)

### 检查与打包

#### 32 位兼容桥

32 位兼容桥已同步 Enhanced 2.3.1 并作 NeuralFrame 适配。修改原生源码后，使用 Zig 0.14.1 编译并更新本机启动资源及固定指纹：

~~~powershell
$env:NEURALFRAME_ZIG='D:/tools/zig-x86_64-windows-0.14.1/zig.exe'
node scripts/build-winmm-preload32.js --stage
node scripts/verify-runtime-bootstrap.js
node --test test/preloader-native.test.js
~~~

这只编译 `winmm.dll`，不打包或发布桌面程序。脚本直接编译仓库里的 C/DEF 文件，不再用旧的内嵌模板覆盖源码。默认输出在 `build-output/preloader32/`；`--stage` 将 DLL 放入 `dist/runtime-bootstrap/` 并更新 `runtime-catalog.json`，此前组件缓存及游戏内 DLL 不会被覆盖。更新指纹后重新运行下方测试资源准备脚本，使用其输出的新视图路径。设置 `NEURALFRAME_ZIG` 后，核心测试还会编译临时 32/64 位探针，验证真实 API 回读与子进程亲和性；没有编译器的环境会明确跳过此项。

老游戏的 `NeuralFrame-Legacy.ini` 在用户确认安装后生成并纳入备份：`CpuLimit=8` 默认仅匹配 Prototype，`LegacyMemory=1` 仅匹配已识别的 Delta Force 老引擎，`GoldSrc=1` 对应 `hl.exe`；显式设置保留。Steam 安装脚本只解析游戏目录内的注册表数据，不执行安装命令。兼容数据写入 `HKCU\Software\NeuralFrame\Legacy\<游戏指纹>` 独立命名空间，应用前预览，安装记录负责清理；不会改写原来的游戏厂商注册表键。清理失败保留记录供恢复重试。

#### 桌面与组件测试

~~~powershell
npm run check:ui
npm test
npm run test:ui
~~~

`npm run check:ui` 只做 TypeScript 检查；`npm test` 用 Node 串行运行 `test/*.test.js` 和 `test/*.test.mjs`。要跑全安装集成用例，还需完整开发载荷；这与启动桌面界面是不同的前置条件。

推送或提交拉取请求时，Windows CI 从干净检出运行 `npm ci`。`npm run test:ci` 使用仓库自带的样本验证用户目录迁移、组件更新、部署预览、运行诊断和叠加层。`npm run test:ui` 还会执行 TypeScript 检查、构建 React 界面并在 Electron 中操作各页。需要真实 DLL、SDK 或游戏载荷的完整回归按下文在本机运行。

也可将 `NEURALFRAME_TEST_PAYLOAD_DIR` 指向已准备完整的开发载荷或按需缓存的 `runtime/views/<指纹>/`，再运行 `npm test`。该变量仅供测试读取源文件，测试写入临时游戏目录，不改变软件的实际安装来源。缓存缺包时仍会报缺少文件，不会跳过校验或自动下载。

可先准备隔离的完整测试资源：

~~~powershell
node --use-env-proxy scripts/prepare-test-payload.js D:/NeuralFrame-test-cache
# 将下方路径替换为上一步输出的 Test payload ready 路径
$env:NEURALFRAME_TEST_PAYLOAD_DIR='D:/NeuralFrame-test-cache/component-library-v1/runtime/views/<指纹>'
npm test
~~~

准备脚本会将两版 OptiFG 测试宿主、OptiScaler 0.9.97 及其私有 Streamline 压缩包放入 `vendor/runtime-tests/components`。同一个 `NEURALFRAME_TEST_PAYLOAD_DIR` 也适用于 `npm run test:payload` 和 `npm run test:optiscaler`。前者用真实组件验证五种 Feeder 位数/API 组合的重复安装和恢复，后者验证原生、Feeder、OptiScaler 之间的切换及失败回滚。

准备脚本优先复用并校验现有组件，缺少的配套包按固定清单下载。dgVoodoo2 与 LumeniteFX 从原作者地址获取并校验 SHA-256，仅作为本机测试缓存；测试会复制已验证的压缩包到临时配置目录，再运行实际解压、安装及恢复流程。脚本要求 `dist/runtime-bootstrap/` 中的原生小组件完整，不会生成发行包或写入游戏目录。Node 26 的 `--use-env-proxy` 用于遵循 `HTTP_PROXY` / `HTTPS_PROXY`；此参数不更改软件的网络设置。

`npm run test:ui` 依次验证旧界面的筛选与菜单、当前 React 界面的下载与预览流程。单独运行 `npm run test:workflow` 会先构建当前前端，再用模拟后端检查取消、确认和诊断轮询。

大游戏库封面回归：先运行 `npm run build:ui`，再运行 `node scripts/qa-artwork.cjs`。它使用独立的 160 游戏夹具和可控图片请求，检查可见项优先、4 路并发、嵌套滚动预读、搜索、缓存/自定义封面、坏图修复、恢复联网与手动重试，以及隐藏页面不下载；不读取真实图库或连接图片服务器。其等待时间用于验证调度，不是实际网络性能测量。

`node scripts/qa-neuralframe.cjs` 将本机游戏列表、已有封面和组件发布索引复制到隔离配置，通过真实游戏目录检查桌面界面。脚本在支持调整倍率的游戏上检查草稿与撤销，列表中存在鸣潮、星穹铁道时还会检查其诊断与组件标签。截图默认写入系统临时目录，也可通过 `NEURALFRAME_QA_OUT` 指定输出目录。

开发模式和发行版默认共用 NeuralFrame 用户数据目录，可设置 `NEURALFRAME_USER_DATA` 指向独立测试目录。开发模式默认按需加载组件，设置 `DLSS5_LIGHTWEIGHT=0` 可切回完整本地载荷。

#### 制作发行包

| 目标 | 在仓库根目录运行 |
| --- | --- |
| Windows x64 安装版和便携版 | `npm run build -- --publish never` |
| Windows x64 便携版 | `npm run build:portable -- --publish never` |
| Linux AppImage 和 deb | `npm run build:linux -- --publish never` |

产物写入 `dist/`。三个入口都先运行 `npm run build:prepare`，准备许可、构建桌面界面、核对原生启动文件的 SHA-256，并检查 F8 插件使用的应用配置目录。

完整测试资源使用 Encore 2.5.0、ANR FG B20、鸣潮 MFG 1.7.2，以及位于 `enhanced/mfg-optiscaler-170/` 的 OptiScaler MFG 1.7.0。更新清单后，重新运行测试载荷准备脚本，可传入之前的缓存目录复用已校验的文件。Encore 的依赖、选版及配置保护见 [RTX Encore 部署指南](#rtx-encore-部署指南)。

`node scripts/prepare-engine-licenses.js` 从仓库的 `assets/licenses/` 按固定 SHA 恢复 MFG 的 MIT 许可证到 bootstrap；`prestart` 与打包前检查会调用它。测试载荷准备前也应运行它。官方 1.7.1 压缩包未携带许可证，因此许可作为独立内置小组件准备，不假设它位于上游压缩包中。运行时清单构建脚本保留官方引擎来源，不重新打包这些引擎。

每个 Electron 工作流用例使用独立的临时配置目录，结束后清理。设置 `NEURALFRAME_QA_OUT` 可另存截图。`qa-engine-versions.cjs` 覆盖推荐与历史引擎、切换游戏保留草稿、补帧范围和预览请求。

需要复核原生插件时，可运行 `node scripts/test-overlay-profile.js` 检查 F8 配置目录，运行 `powershell -ExecutionPolicy Bypass -File scripts/test-zh-native.ps1` 编译并执行 32/64 位接口测试。`scripts/verify-modes-a-to-f.js` 是使用本机测试资源重建模式验证记录的专用工具，输出位置为 `test-results/`。

游戏、显卡与组件的适用条件见[游戏路线与 F7 监控](#游戏适配与补帧路线)。

### 工作区清理

| 类别 | 处理方式 |
| --- | --- |
| 可重建 | 停止开发进程后，`node_modules/` 可用 `npm ci` 恢复；`src/ui-dist/` 可用 `npm run build:ui` 重建。`ui/.vite/` 是开发缓存。 |
| 原生编译缓存 | 编译结束后可清理 `tools/zig-cache/`、`tools/zig-local-cache/` 和 `tools/zh-tests/`。下次编译会重新生成。Zig 工具链及 ReShade SDK 位于同级目录。 |
| 按需保留 | `qa-output/`、`build-output/` 是检查或编译输出，先确认日志、截图和原生构建结果不再需要。`test-results/` 含已纳入版本控制的实机证据，不要整目录清理。 |
| 构建与测试输入 | `dist/` 混有发行产物和 `runtime-bootstrap/`、`overlay/` 两个原生输入；`payload/`、`vendor/` 可含完整回归所需文件。确认有可恢复副本后再按项处理，不按忽略规则整批删除。 |
| 不作为缓存清理 | `build/installer.nsh` 是安装脚本；用户配置、游戏目录的 `_DLSS5_Backup` 和回滚记录不是构建产物。撤销部署请使用游戏页的恢复功能。 |

## 待实机验证

- 按游戏版本、显卡、驱动与 API 记录 NR / MFG 的实际倍率、画质、延迟、场景切换和恢复结果。
- 在 1080p、1440p 和 1600p 记录显存用量和 1% low，再决定是否调整参考值。
- 在干净的 Windows x64 环境检查首次下载、断网恢复、升级与卸载。Linux / Proton 的实机兼容性仍需单独验证。

## 版本记录

[0.1.6](#neuralframe-016) · [0.1.5](#neuralframe-015) · [0.1.4](#neuralframe-014) · [0.1.3](#neuralframe-013) · [全部 GitHub 发行版本](https://github.com/lxl2000927/NeuralFrame/releases)

### NeuralFrame 0.1.6

#### 新增

- 组件库支持下载 MFG Unlocker 1.7.3、RTX Encore 2.5.2、Dlssg_for_sm86 0.4.3 和 OptiScaler 0.10.0。sm86 可分别选择原作者版、RTXManager 完整包和三角洲版 `0.4.3+rtxfg.1`。OptiScaler 会一并准备该构建所需的私有 Streamline 2.14.16。下载后可在支持对应引擎的游戏页选版，确认部署预览后才会写入游戏。
- 检查更新时会标明「下载后可在游戏页选择」或「下载后自动核验」。支持的后续补丁会按组件核对实际文件、版本和配套依赖，涵盖上述引擎、DLSS SR / FG / RR 310.9 系列、Intel XeSS SDK 3.0 系列，以及 Feeder 和 RenoDX 的特定重打包版本。待适配的版本可在组件详情查看原因。
- 游戏页新增「当前方案组合」，集中列出所选程序的画面输入、神经渲染和补帧设置，并说明当前路线共用哪些运行库。调整设置时可直接对照已部署值和待应用值，切换目标程序后按各自的配置显示。
- 游戏页新增「部署验证」，可分别查看文件是否写入、游戏进程是否加载对应模块，以及是否观测到神经渲染或补帧输出。可从这里跳转到文件或运行诊断，历史输出会标出观测时间。

#### 优化

- 部署和恢复预览会区分游戏目录内的文件与跨游戏共享的 Vulkan 资源，列出将要写入、复用、还原或移除的组件。点击摘要可定位到具体文件，逐项核对后再确认。
- 「兼容与显存」按游戏基线、神经渲染和多帧生成分段显示预计显存用量。运行诊断可按实际路径核对已加载模块，筛选和复制模块列表。同名但路径未确认的 DLL 会单独标注。
- F8 外观预览按游戏内面板的实际宽度展示，预览中可切换主题、操作控件，再将选定配色应用到已连接的面板。游戏内面板与预览都会遵循减少动效和安全图形设置。
- 统一游戏、组件与历史页的搜索框、下拉菜单和页签反馈，提高浅色主题按钮的文字对比度，减弱首页卡片的悬停高光。首页移除活动日志，游戏页操作日志和历史页继续保留记录。

#### 修复

- Windows 用户数据改存到 `%APPDATA%\NeuralFrame`。首次升级时请先退出旧版。管理器会从旧目录迁移设置、游戏库和组件库，校正封面及自定义模型路径，并保留旧目录作为备份。已有独立配置时优先使用，先前安装的 F8 插件和已注册的 Vulkan 层仍可通过原路径工作。
- 修复不同发行包共用部分 DLL 或在同一标签下重新打包时，组件库可能串用核验结果、「最近新增」定位到相邻版本的问题。OptiScaler 缺少配套运行库时会保留已下载的主包，补齐依赖后再开放选用。
- 修复切换游戏程序或重新启动游戏后，上一进程的采样可能被当作本次输出的问题。需要重启、模块读取受限和采样过期时分别提示。无法读取显存容量时，会注明估算缺少的数据。
- 修复 F8 面板两条新版操作提示在中文环境中回退到英文的问题。32 位和 64 位中文插件均已更新。

### NeuralFrame 0.1.5

#### 新增

- 组件库首次检查更新时记录已有版本。后续发现新版本，通知会列出最多三项组件和版本，点击可定位到对应行。超过三项时可点「查看全部」，关闭通知后也可从「最近新增」查看这一批版本。
- 新增「升级已部署游戏」。从组件库下载版本后，可逐款预览文件路径和版本变化，再勾选游戏批量升级。已锁定版本、正在运行或检测到反作弊组件的游戏会跳过。
- 游戏库支持收藏置顶，可筛选已收藏或 DLSS 运行库可升级的游戏。已收录的 Steam、GOG 和 Xbox 游戏支持按中文名或英文名搜索。批量兼容性扫描结果可直接跳到对应游戏的配置页。
- 商店游戏挪盘后，刷新游戏库可迁移程序选择、组件版本锁定、预设和部署记录。管理器按商店标识匹配新目录，旧盘离线或存在多份候选时会保留原记录。
- 游戏诊断可识别 DLSS 5 Master、DLSS5Manager 和 RHI 的部署记录，并提示已有的 ReShade 或 OptiScaler 配置。若 ReShade 日志表明受支持的插件因加载过晚报错 1114，可预览并启用「提前加载插件」。
- 游戏页可按游戏选用 OptiScaler 0.9.97，内置简体中文菜单和独立的 Streamline 2.14.16。首次安装此构建默认关闭神经渲染，可按需选装 310.9.16 模型。
- RTX Encore 首次安装推荐 2.5.1，已有安装沿用当前引擎。2.5.1 修复部分 DX12 游戏同时使用 ReShade 和 DLSS 超分时的启动崩溃。补帧、超分和神经渲染运行库可分别选装，也可仅安装补丁。

#### 优化

- 游戏页将渲染后端、安装方式和补帧引擎合并为「实现方案」。可按所选程序、图形 API 和游戏输入查看推荐理由、比较其他路线，或一键恢复推荐。高级参数直接展开。
- 神经渲染关闭时也能预选模型，应用后会记住选择，下次启用时部署。推荐项兼顾显卡架构和本地可用文件。「组件与版本」保留已有的固定模型，在画质页换模时可预览本次变更是否会清除原指定。
- 神经渲染与多帧生成共用的 DLSS 运行库可一起预览和应用。界面按路线显示实际使用的 DLSS / Feeder 版本，《鸣潮》独立路线只读显示原版运行库。「渲染资源开销」可按显存自动匹配，也可手动选择 75% 或 100% 工作分辨率。
- 游戏预设可保存自定义组件版本，也能记住哪些组件跟随推荐。载入后可先预览差异，应用后可单独撤销上次预设替换的组件文件。恢复游戏原始文件前，预览会列出将清除的版本选择和锁定状态。
- 组件版本行可直接取消排队。暂停下载会保留分段供续传，「取消并清理」只清理当前下载的临时分段。Feeder 未缓存可选的 LumeniteFX 时可先用内置光流，也可准备 LumeniteFX 后重新预览。
- 大型游戏库首次扫描时分批保存结果，定位较早的组件版本时按需加载历史行。窄窗口或大字号下，游戏页底栏会换行显示目标程序和操作按钮。

#### 修复

- 修复关闭神经渲染或多帧生成时可能误删独立安装的组件、覆盖游戏自带的较新 DLSS 运行库的问题。关闭功能会还原由它替换的文件，卸载时会保留游戏更新后来补回的同名模型。组件版本选择保存失败时会一并撤销本次文件替换。
- 修复从其他页面点击组件更新通知后无法继续操作的问题。上游限流解除后可补识别新增版本，同版本重新打包时会刷新下载文件。上游撤回的版本会在组件库和游戏页提示，已安装文件会保留，批量升级会跳过已撤回的包。
- 修复 ANR 联用神经渲染时可能忽略所选模型的问题。游戏有多处超分文件时，会在每处使用选定的模型。sm86 更新 Streamline 时会保留游戏已有的兼容神经渲染和 Late Warp 插件。
- 修复部分部署路线可能占用其他工具文件的问题。《赛博朋克 2077》会为 Cyber Engine Tweaks 和 RED4ext 保留代理 DLL 名称，《燕云十六声》会核对 RTXManager 套件的文件归属。
- 修复多程序游戏切换目标后 F7 性能监控的待应用模式和浮窗位置相互覆盖的问题。非 Steam 游戏手动启动时会使用选中的程序。Linux 下仅大小写不同的游戏目录会分别保存设置、扫描结果和封面。
- F8 面板重绘时复用纹理。连续拖动神经渲染滑块后立即关闭调参面板，会保存最后一次调整。只改强度时会保留原有的工作集设置。
- 独立加载器会区分需要重启和运行库本身的倍率限制。RTX 40 使用 DLSS-G 310.1 至 310.6 时，若固定倍率请求超过运行库报告的 2× 上限，会显示实际限制。F7 需要先配置 Proton 或当前 Vulkan 路线无法显示监控时，也会说明原因。

### NeuralFrame 0.1.4

#### 新增

- Windows x64 可在「设置 → 软件更新」中下载匹配的安装版或便携版，校验文件大小和 SHA-256 后保存到下载目录。从 0.1.3 升级到本版，请先从 GitHub 发行页下载。
- 「数据与缓存」新增初始状态重置，可预览并选择是否同时还原所有已部署游戏。
- 独立 MFG 和 XeMFG 更新至 1.7.2。具备原生 Streamline 帧生成输入的 RTX DX12 游戏可选择由游戏开关控制的固定倍率模式，也可使用交换链兼容模式。XeMFG 插件可选更新已识别的 OptiScaler 10 宿主，并备份原文件。
- sm86 R3 适配《三角洲行动》的 DX12 和 Vulkan 路线，以及 Steam 版《漫威蜘蛛侠：迈尔斯·莫拉莱斯》的 DX12 路线。《迈尔斯》支持同步该游戏的 NVIDIA 补帧倍率。应用 sm86 时可分别预览并选择是否更新原生 SR、RR、FG 和 Streamline。

#### 优化

- 游戏页的「组件与版本」集中显示磁盘版本、应用目标和锁定状态。组件库按需分批显示历史版本，展开较长列表时更流畅。
- 设置页按界面外观、窗口与启动、游戏库与扫描、硬件信息、数据与缓存、软件更新六类独立显示。
- 组件预览和确认时异步读取文件指纹，减少界面阻塞。批量扫描的导出菜单支持键盘导航，导出后焦点回到原按钮。

#### 修复

- 修复检查更新时可能显示旧版本号的问题。设置页和更新检查现使用同一软件包版本。
- 补齐 DLSS 光线重建的历史版本。上游限流或后续分页失败时，保留已取得的版本记录。
- 修复 Steam 清单 ID 不一致时可能关联错误封面的问题，并从《迈尔斯》的游戏程序列表中过滤崩溃报告程序。

### NeuralFrame 0.1.3

#### 新增

- 接入 ANR FG B20 完整包与 OptiScaler 附加包，以及 Dlssg_for_sm86 0.4.2 标准版和三角洲 DX12 / Vulkan 专版。
- 接入 Intel XeSS 帧生成与 XeLL 运行库，支持独立 XeMFG 和 OptiScaler 插件两种安装方式。Radeon 在具备相应超分输入的游戏中可选 XeMFG 或 OptiFG，符合条件时提供 AFMF 驱动补帧指引。
- RTX Encore 推荐版本更新至 2.5.0，新增 MWSR、NIS、FSR 1 空间超分及锐化、抗锯齿设置，保留 2.3.0、2.4.1 和 2.4.2 选版。
- 新增 F7 游戏内性能监控，可切换隐藏、精简和详细模式，查看帧率、显存及可用的延迟数据。叠加层页支持预览四角位置，Home 菜单新增 RenoDX 单遍调参与四组预设。
- 新增游戏库批量兼容性扫描，支持导出 JSON、CSV 和未完成的扫描报告。新增按游戏保存、导入和导出配置预设，载入后可先预览变更。
- 新增组件下载队列、自定义镜像和缓存清理，支持调整下载源优先级、失败回退、暂停与续传。Linux AppImage 新增应用内更新与本地回滚。

#### 优化

- 调整无原生 DLSS 游戏的画质与补帧卡片，按所选程序展示可用引擎、输入条件和参数。保留展开布局，合并附加组件页的重复入口。
- 重做标题栏下载进度与下载源设置，集中显示当前任务、等待数量和失败原因。游戏列表可拖动调整宽度，界面字号支持 12–18 px。
- 组件文件按实际安装位置展示磁盘版本和目标版本，同名 DLL 可分别查看位数、文件指纹及所属插件目录。
- 游戏库补充网易官服识别，保留不同商店安装的副本。减少游戏配置页后台轮询，运行诊断支持手动刷新或按需开启自动检测。
- 统一组件 ZIP 解包与文件映射、各平台打包前准备和桌面图标来源。清理过时脚本与重复资源，整合开发文档、游戏路线说明和历史更新记录。

#### 修复

- 修复组件历史版本漏扫。ANR 完整包与附加包可分别识别 B01–B20，XeSS 帧生成可识别 6 个 SDK 版本，三角洲版可从同一发布标签区分修订和热修复包。
- 修复将启动器、其他程序目录或插件私有 DLL 误判为游戏原生 DLSS、XeSS 或 FSR 输入的问题，按所选可执行文件、位数和实际图形 API 匹配安装路线。
- 修复切换补帧引擎、调整神经渲染参数或恢复部署时，可能覆盖已有宿主设置、误替换同名运行库或遗留旧插件的问题。
- 修复批量扫描切回页面后当前游戏与进度不一致、部分 CSV 报告缺少完成状态和数量的问题。
- 修复《巫师 3》旧封面缓存持续命中、忽略 Steam 语言设置的问题，以及 Windows 临时文件占用导致组件入库或恢复记录写入失败的问题。

## 项目沿革与原始记录

### 模式 A–F 的部署与回滚记录

2026-10-17 的记录来自 RTX 4070 Laptop 8 GB 上的受控 DX12 测试目录。A 为关闭神经渲染与补帧的基线，B、C、D 分别请求 2×、3×、4× 补帧，E、F 在 3×、4× 上叠加神经渲染。原始 JSON 逐项保存了部署文件、配置和诊断结果。执行恢复后，原有 DLSS 文件的 SHA-256 与部署前一致。[原始 JSON](../test-results/modes-a-to-f-verification.json) · [验证脚本](../scripts/verify-modes-a-to-f.js)

JSON 的 `pipelinePerformanceAnalysis` 字段直接取自脚本为各模式预设的数值，包括帧率、1% Low、延迟和预计显存。要核对一次游戏会话的表现，请查看对应模式实际留存的遥测、帧间隔和 GPU 采样文件。[游戏会话记录](../test-results/real-game/)

### 历史文档

以下链接固定到整理前的仓库版本，便于按当时的界面、组件和测试条件复查。

| 时间或版本 | 记录内容 | 原始资料 |
| --- | --- | --- |
| F8 桥接早期实验 | 在隔离的 DX11 和 DX12 进程中验证面板显示、输入和设置回读，记录了当时适配的 RenoDX 与 Feeder 版本。 | [早期开发与验证原文](https://github.com/lxl2000927/NeuralFrame/blob/827612191151ef4f8b01c30ac483df637b821424/overlay/README.md) |
| DLSS 5 Swapper v2.2.0–v2.2.8 | 上游逐版记录了 OptiScaler、叠加层主题、社区报告、多遍渲染及附加组件的变化。 | [九版发行说明](https://github.com/lxl2000927/NeuralFrame/tree/6c2b8279c578334429bb4172f593566bd10921a5/docs/releases) |
| Enhanced 与汉化阶段 | 上游使用说明、原生构建步骤，以及汉化、运行时检测、预览与版本锁定的演进。 | [上游说明](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/UPSTREAM-README.md) · [旧版构建](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/BUILDING-ENHANCED-ARCHIVE.md) · [早期更新](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/history/ENHANCED-CHANGES.md) · [汉化记录](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/LOCALIZATION-HISTORY.md) |
| NeuralFrame 0.1.0 | 重构桌面界面，按游戏保存配置草稿。首轮验证覆盖窗口布局、预览确认和便携包。 | [设计与概念图](https://github.com/lxl2000927/NeuralFrame/tree/6c2b8279c578334429bb4172f593566bd10921a5/docs/design) · [首轮验证](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/design/VALIDATION.md) · [桌面重构记录](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/history/NEURALFRAME-CHANGES.md) |
| NeuralFrame 0.1.1 | 应用图标定稿，保留透明母版和两轮图像生成提示词。 | [图标设计记录](https://github.com/lxl2000927/NeuralFrame/blob/827612191151ef4f8b01c30ac483df637b821424/assets/neuralframe/README.md) |
| 2026-11-13 至 11-14 | 核对鸣潮渠道、组件身份与更新链路、RTX 50 原生多帧生成、部署与恢复。 | [上游对照](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/UPSTREAM-COMPARISON-2026-11-13.md) · [组件状态](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/COMPONENT_STATUS_2026-11-14.md) · [组件更新](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/COMPONENT_UPDATE_AUDIT_2026-11-14.md) · [引擎选版](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/ENGINE_UPDATES_2026-11-14.md) · [RTX 50](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/RTX50_REVIEW_2026-11-14.md) |
| 2026-11-14 | 逐项检查安装、游戏发现、组件、界面与诊断，并保留问题复现和回归结果。 | [功能审查](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/FUNCTIONAL_AUDIT_2026-11-14.md) · [第 11 轮检查](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/AUDIT_2026-11-14_ROUND11.md) · [逐轮开发日志](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/history/PROJECT-STATUS-2026-11-14.md) |
| 2026-11-17 至 11-23 | 对照 Enhanced 与 RTX-FG-Manager 的组件来源、游戏路线及后续版本；11 月 19 日审查另记录了桌面性能与组件缓存问题。 | [路线与实包核对](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/UPSTREAM-COMPARISON-2026-11-17.md) · [全项目审查](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/FULL_PROJECT_AUDIT_2026-11-19.md) |
