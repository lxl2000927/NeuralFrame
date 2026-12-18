# Windows x64 预览版检查清单

预览版和热修复版由测试人员手动领取。每次热修使用新的 `X.Y.Z-preview.N` 版本号。稳定版仅接受三段数字的正式版本，预览版关闭自动检查、下载、应用与更新回退。不要让两个版本同时管理同一款游戏。

## 准备独立源码

在已复核的干净 Git 检出中运行。下例的版本与 D 盘位置都可替换，目标目录必须尚不存在，父目录应已创建。把临时目录设置在当前 PowerShell 进程内。

```powershell
$env:TEMP = 'D:\NF-Test\Temp'
$env:TMP = $env:TEMP
New-Item -ItemType Directory -Force -Path $env:TEMP | Out-Null
npm.cmd run candidate:source -- D:\NF-Test\Preview1 --preview=0.1.8-preview.1
Set-Location -LiteralPath D:\NF-Test\Preview1
npm.cmd ci
```

- 稳定版演练省略 `--preview`。本地未提交改动可以加 `--working-tree` 做演练，正式候选仍需从复核后的提交重新生成。
- 检查 `candidate-sources.json` 中的提交、工作区标记、文件清单、大小和 SHA-256。脚本按路径选择源码，仍需人工核查新增文件中有无本机数据或凭据。不要从开发目录整份复制 `dist`。
- 预览副本使用独立应用标识、快捷方式、用户目录 `NeuralFrame-Preview` 和 F8 连接配置。不会自动迁移正式版和旧版数据。需要复用测试环境时，`NEURALFRAME_USER_DATA` 应指向专用的测试根目录。预览版会在该目录内建立自己的子目录。

## 重建与校验

只把与 [运行库清单](../src/core/runtime-catalog.json) 匹配的启动资源放到 `dist/runtime-bootstrap`。核对 [原生输入](../build/native-inputs.json) 中的发行标签、SDK 提交、Zig 版本、插件版本、源码指纹及许可证。准备已锁定的工具链，然后在副本中构建。

```powershell
npm.cmd run overlay:prepare
npm.cmd run overlay:build
npm.cmd run build:ui
npm.cmd run verify:inputs
node scripts/verify-release-inputs.cjs --rebuilt
```

最后一步要求当前配置的重建指纹。常规校验也接受清单内经过核对的稳定版预编译文件。更换工具链、插件、许可证或资源时，先核对上游来源，再在两个不同路径重建并复核指纹，最后更新清单。校验失败时保留现场排查。

## 授权打包后再执行

1. 在单独目录放置同一版本的 Setup、Portable 和来自可信发布渠道的 `SHA256SUMS.txt`。从对应源码副本执行 `npm run verify:windows-assets -- D:\NF-Test\Windows`，核对两个 x64 文件名、字节长度及摘要。缺失、重复、改写任一校验项或改写任一文件都应失败。此命令只离线读取本地文件。
2. 校验通过后，在隔离机用 `node scripts/test-portable-isolation.cjs <便携包路径> <证据目录>` 验证两次启动的解压目录与 F8 文件。分别验证安装版和便携版的全新启动、退出、再次打开、使用旧测试配置副本升级、手动恢复旧版和卸载。检查正式版与预览版互不改写配置、更新缓存和快捷方式。原始配置先做独立备份。
3. 用已获准的离线测试游戏各跑一条原生、桥接、组件替换路线。记录版本、目标程序和原件哈希，依次检查预览、取消、重新预览、应用、启动、实际加载与输出、卸载恢复及原件哈希。测试结束先恢复游戏文件，再卸载管理器。软件卸载不会自动还原游戏。
4. 默认导出精简诊断。用含路径、用户名、模拟凭据与原始日志的样例检查脱敏、保存前预览和取消。分享原始日志前需逐项检查并另行征得同意。
5. 放行记录区分已实测、模拟和待验证的机型与路线。发现跨游戏误写、外部文件被覆盖、恢复失败、失败误报成功、校验失效或敏感样例泄露，即暂停扩大测试并保留证据。
