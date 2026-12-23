# NeuralFrame 开发与构建指南

验证平台为 Windows x64，Node.js 26.15.0、Electron 45.8.2、electron-builder 26.18.0。依赖以 [package-lock.json](../package-lock.json) 为准。[项目首页](../README.md) · [使用手册](README.md) · [预览版检查清单](preview-checklist.md)

[代码入口](#代码入口) · [运行桌面应用](#运行桌面应用) · [应用图标](#应用图标) · [原生资源](#原生小组件与按需组件) · [F8 桥接](#f8-桥接开发) · [测试](#桌面与组件测试) · [制作发行包](#制作发行包) · [工作区清理](#工作区清理)

## 代码入口

| 开发任务 | 从这里开始 |
| --- | --- |
| 窗口、托盘、进程间通信 | [Electron 主进程](../main.js) · [桌面预加载脚本](../preload.js) · [窗口状态](../src/core/window-state.js) |
| 桌面页面与交互 | [React 应用](../ui/src/App.tsx) · [游戏页](../ui/src/features/Games.tsx) · [游戏组件面板](../ui/src/features/GameComponents.tsx) · [运行诊断面板](../ui/src/features/RuntimePanel.tsx) · [组件页](../ui/src/features/LibraryComponents.tsx) · [液态玻璃](../ui/src/liquid-glass/) |
| 组件说明、兼容性与版本 | [详情文案](../ui/src/features/componentSpecs.ts) · [组件定义](../src/core/component-definitions.js) · [兼容性判断](../src/core/component-compatibility.js) · [版本检索](../src/core/component-updates.js) |
| 构建与回归 | [项目命令](../package.json) · [构建配置](../vite.config.mjs) · [桌面测试脚本](../scripts/) · [自动化测试与样本](../test/) |

桌面界面从 `ui/` 构建到 `src/ui-dist/`。开发模式会重新生成 `dist/dev-ui/` 下的入口文件。直接修改源文件，避免下次构建覆盖改动。

## 运行桌面应用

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

在仓库根目录运行命令，以 [package.json](../package.json) 的脚本为准。`npm start` 先通过 `prestart` 准备许可、检查类型并构建 [React 主界面](../ui/src/)，再启动 Electron 加载 `src/ui-dist/index.html`。`npm run dev:ui` 只启动 Vite，不启动 Electron 或提供本机接口。[游戏列表](../ui/src/features/GameBrowser.tsx)和[首页](../ui/src/features/Home.tsx)共用 [game-filters.js](../src/shared/game-filters.js) 的搜索与筛选逻辑。F8 另行加载[游戏内面板](../ui/overlay-panel.html)，桌面预览与它共用 `ui/src/overlay/` 下的脚本和样式。

## 应用图标

透明底的 `assets/neuralframe/mark.png` 是图标母版，也供 Linux 打包使用。替换母版后，在仓库根目录运行 `npm run icon`。脚本裁去透明边缘、将图案居中，生成桌面界面和托盘使用的 128 px `mark-ui.png`，以及包含 16、24、32、48、64、128、256 px 七种尺寸的 Windows `app.ico`。[图标文件](../assets/neuralframe/) · [生成脚本](../scripts/make-icon.js)

## 原生小组件与按需组件

准备 Windows x64 公测时，请先核对[预览版检查清单](preview-checklist.md)，包括源码、原生资源、独立配置、手动更新和恢复验证。

配套源码包 `NeuralFrame-<版本>-Source.zip` 另带 `dist/runtime-bootstrap/` 和 `dist/overlay/`，用于中文适配、预加载器、F8 桥接及许可证。GitHub 自动生成的 Source code 归档只含仓库文件。使用 Git 克隆时，也可以从同版本程序的 `resources/payload/` 和 `resources/overlay/` 复制到上述两个目录。

从源码重建 Home 单遍面板和 F7 监控时，先运行 `npm run overlay:prepare`。如果修改了补充词典 `overlay/zh-cn-extra.json`，在编译前运行 `node scripts/generate-zh-extra.js` 重新生成 `overlay/zh-cn-extra.hpp`。

运行 `powershell -ExecutionPolicy Bypass -File scripts/build-zh-cn-addon.ps1 -Stage` 编译 32 / 64 位插件。该命令将插件写入 bootstrap、更新清单指纹，并同步已有的开发载荷 `payload/`。打包前运行 `npm run verify:inputs`（或在仅核对启动文件时运行 `node scripts/verify-runtime-bootstrap.js`）校验文件。发行程序内置启动资源，大型运行库和插件按清单在使用时下载并校验 SHA-256。[组件来源与分发方式](README.md#组件来源与用途)

### F8 桥接开发

Windows 上，游戏里的 64 位 ReShade 插件通过本机命名管道与管理器通信。Linux 上，Proton 插件通过带随机令牌的 IPv4 回环连接收发画面和输入。部署时生成的同名 `.addon64.profile` 文件指向管理器的用户目录，插件从该目录读取当前连接信息和热键。使用旧版 Linux 插件的游戏需要重新部署 F8 组件。[面板入口](../ui/overlay-panel.html) · [面板渲染](../ui/src/overlay-surface.js) · [桌面预览](../ui/src/overlay-preview.ts) · [面板共用资源](../ui/src/overlay/) · [桌面桥接](../src/overlay-bridge.js) · [原生插件](../overlay/overlay.cpp)

首次构建先运行 `npm run overlay:prepare`，准备指定版本的 ReShade SDK、Dear ImGui 和 Zig。运行 `npm run overlay:build` 生成 `dist/overlay/dlss5-lab-overlay.addon64` 及随包说明和许可证。插件在编译时从 `package.json` 的 `distribution.userDataDirectory` 读取用户目录和管道名；更改该字段后需要重新构建，再运行 `node scripts/test-overlay-profile.js` 核对二进制文件。[构建脚本](../scripts/build-overlay.ps1) · [第三方声明](../THIRD_PARTY_NOTICES.md)

### 32 位兼容桥

修改 32 位兼容桥的原生源码后，设置 Zig 0.14.1 的路径，再编译并核对启动资源。

~~~powershell
$env:NEURALFRAME_ZIG=(Resolve-Path 'tools/zig-x86_64-windows-0.14.1/zig.exe').Path
node scripts/build-winmm-preload32.js --stage
node scripts/verify-runtime-bootstrap.js
node --test test/preloader-native.test.js
~~~

脚本使用仓库内的 C/DEF 源码构建 `winmm.dll`。默认输出在 `build-output/preloader32/`。`--stage` 将 DLL 放入 `dist/runtime-bootstrap/` 并更新 `runtime-catalog.json`，此前组件缓存及游戏内 DLL 不会被覆盖。更新指纹后重新运行下方测试资源准备脚本，使用其输出的新视图路径。设置 `NEURALFRAME_ZIG` 后，核心测试还会编译临时 32/64 位探针，验证真实 API 回读与子进程亲和性；没有编译器的环境会明确跳过此项。

老游戏的 `NeuralFrame-Legacy.ini` 在用户确认安装后生成并纳入备份：`CpuLimit=8` 默认仅匹配 Prototype，`LegacyMemory=1` 仅匹配已识别的 Delta Force 老引擎，`GoldSrc=1` 对应 `hl.exe`；显式设置保留。Steam 安装脚本只解析游戏目录内的注册表数据，不执行安装命令。兼容数据写入 `HKCU\Software\NeuralFrame\Legacy\<游戏指纹>` 独立命名空间，应用前预览，安装记录负责清理；不会改写原来的游戏厂商注册表键。清理失败保留记录供恢复重试。

## 维护组件版本

[公共索引 v3 工作流](../.github/workflows/component-index-v3.yml) 在 `main` 上每两小时运行一次，也可手动触发。它只向独立分支 `component-index-v3` 写入 `versions-v3.json`。旧版 [v1/v2 工作流](../.github/workflows/component-index.yml) 继续使用原分支和格式，两条任务互不依赖。首次上线时先确认新分支上的文件通过校验，再核对客户端提示。新索引尚不可用时，客户端仍能回退到 v2。

- [生成器](../scripts/build-component-index-v3.cjs) 只读取当前启用的渠道。v3 不查询 Swapper、LFS 指针或标准 `sm86-complete`，仍收录 RTXManager 的中文 OptiScaler 和 `sm86-delta`。单个仓库刷新失败时保留上次有效数据与原成功时间，没有历史数据则标为缺失。
- [客户端](../src/core/component-index-v3.js) 分别检查整个索引和每个仓库的 24 小时时限。过期数据不能证明版本新增或撤回。v2、v3 分别使用自己的地址和 ETag。修改生成器时运行 `node --test test/component-index.test.mjs test/component-index-v3.test.mjs`。
- 新增 OptiScaler 构建时，在[共享清单](../src/shared/optiscaler-builds.js) 登记内部 ID、上游版本、来源与已验证的能力，在[主进程](../src/core/optiscaler.js) 核对包、部署文件与校验值。原版可以独立接入。中文构建和项目证据分别登记，切勿用相同版本号推定包或功能相同。运行 `node --test test/optiscaler-builds.test.mjs test/optiscaler-streamline-reuse.test.js`。

### 检查上游发布包

[上游兼容性检查](../.github/workflows/upstream-compatibility.yml) 每天检查 MFG、RTX Encore 和 OptiScaler。手动运行时可选公共索引或直接读取上游发布信息，并限制每个来源的检查数量。工作流只有仓库读取权限，生成的 JSON 和 Markdown 报告保留 14 天。它不会运行包内的程序、改写组件索引或把新版加入可选列表。

先用第一条命令查看发布记录，再根据需要离线比较两个原包。若已有索引快照，可在第一条命令后加 `--index-file .\versions-v3.json`。

```powershell
node scripts/check-upstream-compatibility.cjs --targets mfg,encore,optiscaler --no-download
node scripts/check-upstream-compatibility.cjs --provider encore --zip .\RTX-Encore-v2.7.0.zip --baseline-zip .\RTX-Encore-v2.5.2.zip --json-out .\review.json --markdown-out .\review.md
node --test test/upstream-compatibility.test.mjs test/game-version-policy.test.mjs test/deployment-ipc.test.js
```

- 先读报告中的来源、文件名、大小和 SHA-256。校验失败或缺失发布记录要检查上游。报告中的 `ok` 表示检查没有发现阻断项，仍需逐项核对 `reviewItems`。本地原包的 SHA-256 还要和发布方的摘要核对。
- 比较文件布局、导出接口、配置键和许可。更新版本清单前，用临时游戏目录验证安装、切换、失败回滚和还原。补丁自动核验只能覆盖现有规则明确允许的范围。
- [RTX Encore 2.7.0](https://github.com/SilyNoMeta/rtx-encore/releases/tag/v2.7.0) 仍在评估。与 2.5.2 的原包对照时，宿主导出接口未变，但新增了 `rrPerformance` 和 `rrEncore192` 标记。接入前要验证旧配置迁移、默认画质预设及降级时的字段保留。继续使用 2.5.1 作为推荐版，2.5.2 作为已验证的可选更新。

### 离线复核 OptiScaler 原版

在本地准备待核对的 ShyVortex ZIP 和基准版本的原始 INI。例如，以下命令将 0.10.17 与 0.10.16 比较。

```powershell
npm run check:optiscaler '--' --zip ".\OptiScaler-NR-v0.10.17.zip" --baseline 0.10.16 --baseline-ini ".\0.10.16\OptiScaler.ini"
```

省略 `--baseline-ini` 可只查看新包的 INI 摘要。需要机器可读的草稿时使用 `npm run --silent check:optiscaler '--' --zip ".\OptiScaler-NR-v0.10.17.zip" --json`。工具只读文件，不加载 DLL、下载组件或修改适配清单。对比结果应与发布页和实际安装需求逐项核对。已登记版本始终核对自身的整包大小和 SHA-256，即使对比的是其他版本。ZIP 中若有 `SHA256SUMS.txt`，校验表需完整覆盖除自身外的普通文件。漏项、重复、空表或无效行都会让命令非零退出。无表的历史包会给出提示。包内校验表只能证明内部一致性，不能单独证明来源。0.10.17 的两个部署文件变化为 `OptiScaler.dll` 和 `OptiScaler/nvsmooth30.dll`。保留旧版摘要，禁止把包内所有文件直接加入部署清单。

## 桌面与组件测试

| 要检查什么 | 在仓库根目录运行 |
| --- | --- |
| 类型检查与界面构建 | `npm run check:ui`（仅类型检查） · `npm run build:ui`（类型检查并构建 `src/ui-dist/`） |
| 发行输入与原生指纹校验 | `npm run verify:inputs`（依次校验发行输入清单、原生启动资源与 F8 插件配置目录） |
| Windows CI 使用的核心回归 | `npm run test:ci`，含运行库缓存、状态、前置依赖、引擎指纹、发行兼容性、批量扫描、原生图形输入识别与显卡能力判断，不需要完整游戏载荷。 |
| 可选的运行库集成回归 | 按下文设置 `NEURALFRAME_TEST_PAYLOAD_DIR` 后运行 `npm run test:runtime:integration`，包含 CI 中标记为 `payload:` 的真实文件用例和 IPC 部署恢复。另可设置 `NEURALFRAME_TEST_XESS_SDK` 指向 Intel XeSS SDK 3.0.2 原版 ZIP。 |
| 界面、草稿、预览、确认与诊断 | `npm run test:ui`（通过 `pretest:workflow` 先构建 React 界面，再按序运行全部自动化 Electron 回归，包含游戏搜索与历史脱敏 `qa-library-actions.cjs`、右键/键盘菜单与大库及更新状态守卫 `qa-desktop-guards.cjs`、画质与运行诊断证据 `qa-graphics-evidence.cjs`、诊断分享预览与索引冷却 `qa-diagnostics-export.cjs`、大库封面 `qa-artwork.cjs`、场景输入显卡分支和手动选包 `qa-mfg-scene-feed.cjs` 等 21 组工作流）。 |
| 字号滑块、玻璃渲染与空闲开销 | `npm run build:ui` 后运行 `node scripts/qa-liquid-glass.cjs`，覆盖正常渲染、兼容模式与 WebGL 不可用三种环境。 |
| 按钮色差、拖动中断和重新抓取 | `npm run build:ui` 后运行 `node scripts/qa-motion.cjs`。 |
| 完整核心回归与真实文件部署 | 准备完整测试载荷后运行 `npm test`；Feeder 和 OptiScaler 的专项分别用 `npm run test:payload` 和 `npm run test:optiscaler`。 |
| 原生插件与 F8 重绘烟测 | `powershell -ExecutionPolicy Bypass -File scripts/test-zh-native.ps1` 检查 32/64 位中文插件接口。DX11 / DX12 重绘测试见下方的 [F8 重绘烟测](#f8-重绘烟测)。 |
| 大型游戏库的封面加载 | `npm run build:ui` 后运行 `node scripts/qa-artwork.cjs`，使用隔离的 160 游戏样本。 |

完整回归需要 `dist/runtime-bootstrap/` 中的原生启动资源。先准备许可和隔离的开发载荷，然后将脚本输出的 `Test payload ready` 路径传给测试。准备脚本会按指纹复用缓存，并下载缺少的配套包。

~~~powershell
node scripts/prepare-engine-licenses.js
node --use-env-proxy scripts/prepare-test-payload.js D:/NeuralFrame-test-cache
# 将下方路径替换为上一步输出的 Test payload ready 路径
$env:NEURALFRAME_TEST_PAYLOAD_DIR='D:/NeuralFrame-test-cache/component-library-v1/runtime/views/<指纹>'
npm test
~~~

### 新版组件的真包回归

先按上文配置隔离测试载荷。离线 CI 会运行版本选择、部署规则、配置迁移与还原的单元测试。验证真实包时，在本机另备一个目录，保留上游文件名，勿使用实际游戏目录。检查运行结果中的跳过项，未提供文件的路径不算完成验证。

- ShyVortex 原版需要 `OptiScaler-NR-v0.10.17.zip` 和 `OptiScaler-NR-v0.10.16.zip`，后者用于验证来回切版。
- MFG 需要 `MFGUnlocker-v1.8.1.zip`、`MFGUnlocker-v1.8.0.zip`、`MFGUnlocker-v1.7.3.zip`、`MFGUnlocker-v1.7.2.zip` 和 `XeSS_SDK_3.0.2.zip`。把 dashdogy 三个独立宿主发布中的 DLL 分别命名为 `181-OptiScaler.dll`（1.8.1）、`OptiScaler.dll`（1.8.0）和 `172-OptiScaler.dll`（1.7.2），避免同名覆盖。

~~~powershell
$env:NEURALFRAME_MFG_ARCHIVES_DIR='D:/NeuralFrame-test-cache/archives'
$env:NEURALFRAME_OPTI_01017_ARCHIVE=Join-Path $env:NEURALFRAME_MFG_ARCHIVES_DIR 'OptiScaler-NR-v0.10.17.zip'
node --test test/mfg-180-real.test.js test/mfg-scene-feed-real.test.js test/optiscaler-maintenance.test.js

$env:NEURALFRAME_ORIGIN_FIXTURES=$env:NEURALFRAME_MFG_ARCHIVES_DIR
node --test --test-name-pattern='real 0[.]10[.]17 archive' test/component-origins.test.js
Remove-Item Env:NEURALFRAME_ORIGIN_FIXTURES
~~~

`NEURALFRAME_ORIGIN_FIXTURES` 会同时启用同一测试文件里其他历史版本的用例。只准备了上述 ZIP 时请保留筛选参数，并在结束后清除该变量。

### F8 重绘烟测

在 Windows 上用临时 DX11 / DX12 程序检查面板缩放和同尺寸重绘，无需启动游戏。首次构建先运行 `npm run overlay:prepare`。如果 `NEURALFRAME_ZIG` 指向已失效的编译器，请先在当前 PowerShell 会话中运行 `$env:NEURALFRAME_ZIG=$null`，让准备脚本查找本地工具链。

按上文准备测试载荷并设置 `NEURALFRAME_TEST_PAYLOAD_DIR`，确认该目录下有 `reshade-vulkan/ReShade64.dll`。未设置时，脚本从仓库根目录的 `payload/` 读取。以下命令使用项目内的 Zig 0.14.1，如已配置外部同版本编译器，可保留原路径。

~~~powershell
$env:NEURALFRAME_ZIG=(Resolve-Path 'tools/zig-x86_64-windows-0.14.1/zig.exe').Path
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-overlay.ps1 -Smoke
if ($LASTEXITCODE -ne 0) { throw 'F8 烟测版桥接构建失败' }
node scripts/test-overlay-repaint.cjs
~~~

烟测版桥接位于 `dist/overlay-smoke/`。测试脚本核对 ReShade 文件的 SHA-256，自动创建 `build-output/`，每项结束后清理对应的临时目录。四项检查覆盖 DX11 和 DX12 命名管道、DX12 无上传围栏时的回退，以及 DX11 带身份验证的本机 TCP 连接。

### 集中保存界面测试结果

在单独的 PowerShell 会话中从项目根目录运行以下命令，截图和临时配置就会留在项目所在盘的同一批次目录中。默认情况下 Electron 工作流会显示测试窗口；在自动化回归或不希望弹出可见窗口时，可在同一会话设置 `$env:NEURALFRAME_QA_OFFSCREEN = '1'` 启用离屏窗口模式（由 [qa-window.cjs](../test/fixtures/qa-window.cjs) 读取）。只检查某一项时，可以把最后一行替换为表中对应的构建和测试命令。

~~~powershell
$run = Join-Path $PWD ('qa-output\' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
$env:NEURALFRAME_QA_OUT = Join-Path $run 'screens'
$env:TEMP = $env:TMP = $env:TMPDIR = Join-Path $run 'tmp'
$env:NEURALFRAME_QA_OFFSCREEN = '1'
[void][System.IO.Directory]::CreateDirectory($env:TEMP)
npm run test:ui
~~~

设置 `NEURALFRAME_QA_OUT` 后，玻璃和动效截图分别写入其中的 `glass/` 和 `motion/` 子目录。需要分开存放时，`NEURALFRAME_GLASS_QA_OUT` 和 `NEURALFRAME_MOTION_SHOTS` 优先。未指定输出目录时，这两组测试默认不保存截图。

`node scripts/qa-neuralframe.cjs` 会复制本机游戏库到隔离配置，截图中可能出现本地路径和游戏名称。分享前请检查输出内容。

## 制作发行包

| 目标 | 在仓库根目录运行 |
| --- | --- |
| Windows x64 安装版和便携版 | `npm run build -- --publish never` |
| Windows x64 便携版 | `npm run build:portable -- --publish never` |
| Linux AppImage 和 deb | `npm run build:linux -- --publish never` |

产物写入 `dist/`。三个入口都先运行 `npm run build:prepare`，准备许可、构建桌面界面、核对原生启动文件的 SHA-256，并检查 F8 插件使用的应用配置目录。

## 工作区清理

| 类别 | 处理方式 |
| --- | --- |
| 可重建 | 停止开发进程后，`node_modules/` 可用 `npm ci` 恢复；`src/ui-dist/` 可用 `npm run build:ui` 重建。`ui/.vite/` 是开发缓存。 |
| 原生编译缓存 | 编译结束后可清理 `tools/zig-cache/`、`tools/zig-local-cache/` 和 `tools/zh-tests/`。下次编译会重新生成。Zig 工具链及 ReShade SDK 位于同级目录。 |
| 按需保留 | `qa-output/`、`build-output/` 是检查或编译输出，先确认日志、截图和原生构建结果不再需要。`test-results/` 含已纳入版本控制的实机证据，不要整目录清理。 |
| 构建与测试输入 | `dist/` 混有发行产物和 `runtime-bootstrap/`、`overlay/` 两个原生输入；`payload/`、`vendor/` 可含完整回归所需文件。确认有可恢复副本后再按项处理，不按忽略规则整批删除。 |
| 不作为缓存清理 | `build/installer.nsh` 是安装脚本；用户配置、游戏目录的 `_DLSS5_Backup` 和回滚记录不是构建产物。撤销部署请使用游戏页的恢复功能。 |
