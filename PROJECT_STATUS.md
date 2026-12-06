# NeuralFrame 项目进度

当前正式版为 **0.1.6**，提供 Windows x64 安装版、便携版和配套源码包。[GitHub 发行页](https://github.com/lxl2000927/NeuralFrame/releases/tag/v0.1.6) · [版本记录](RELEASE-NOTES.md)

| 模块 | 已发布功能 | 实现与说明 |
| --- | --- | --- |
| 组件库 | 支持获取 MFG Unlocker 1.7.3、Encore 2.5.2、sm86 0.4.3 和 OptiScaler 0.10.0，并按文件与依赖核验适配状态。版本扫描保留限流或分页失败前已取得的记录。 | [上游来源](src/core/component-definitions.js) · [配套版本与哈希](src/core/runtime-catalog.json) |
| 游戏识别与部署 | 按游戏 EXE 显示当前方案组合、共用运行库与待应用值。部署验证分别展示文件写入、进程加载和输出观测。 | [游戏路线](docs/README.md#游戏适配与补帧路线) · [Encore 选版](docs/README.md#rtx-encore-部署指南) |
| 桌面与设置 | Windows x64 支持在应用内下载更新并校验文件。清理缓存并恢复初始状态时，可选择还原已部署游戏。 | [功能与操作指南](docs/README.md#功能与操作指南) |
| 构建与回归 | Windows 安装包、便携包与 Linux 构建共用打包前检查。核心测试、桌面工作流和原生插件各有独立入口。 | [开发与构建](docs/README.md#开发与构建) |

## 待实机验证

- 按游戏版本、显卡、驱动与 API 记录 NR / MFG 的实际倍率、画质、延迟、场景切换和恢复结果。
- 在 1080p、1440p 和 1600p 记录显存用量和 1% low，再决定是否调整参考值。
- 在干净的 Windows x64 环境检查首次下载、断网恢复、升级与卸载。Linux / Proton 的实机兼容性仍需单独验证。

历次检查、已发布版本与原始测试记录可从[使用与开发手册](docs/README.md)进入。2026-11-14 及以前的逐轮进度保存在[开发日志](https://github.com/lxl2000927/NeuralFrame/blob/6c2b8279c578334429bb4172f593566bd10921a5/docs/history/PROJECT-STATUS-2026-11-14.md)。
