# 1.x 版本与发布规则

**Codex Hub 的[发布页](https://github.com/git-blame-cat/codex-hub/releases)随仓库更名迁至 `git-blame-cat/codex-hub`。** 使用旧仓库地址的 Hub 请手动安装新版。自 1.0.40 起，Hub 只在自己的数据目录内读写账号、平台和历史记录，不再自动搬迁 Direct 或 0.x 的数据。打开 Hub 时仍会核对旧注入器的进程身份，单独占用端口不代表有旧任务。

## 版本归属

- 应用版本同时更新 `package.json` 和 `package-lock.json`。每次交付工作区改动均升级应用版本，并按仓库规则整理对应的中文 `docs/releases/<版本>.md`，首行固定为 `# <版本>`。版本标签为 `v<版本>`。
- 页面 DOM、样式、交互、事件或数据变化时提升 [WIDGET_RUNTIME_VERSION](../src/widget/contract.mjs)。本次为 244。只改后端或文档无需提升页面版本。
- 旧中继协议已移除。当前发布清单 `launcher`、`storage`、`control` 均为 1，分别约束启动器、持久数据兼容性及在用平台控制协议。破坏兼容时不得静默替换。当前版本与上一个可回退版本都须能处理最新凭据和停用状态。
- [统计进程协议](../src/token-usage/process-contract.mjs)为 7。账号库为 4，模型配置为 17，用量账目与显示快照缓存为 38，[额度周期记录](../src/usage/quota-history.mjs)为 1，单独保存的历史删除标记为 1。数据格式或语义变化时提升对应契约版本。派生账目按响应保存原币估价，单价变化时须提升账目版本。接入起点和周期记录单独保存。
- 38 版沿用 37 版的单价，首次打开时保留旧账目，从仍可读取的官方会话日志补记扣点时间。原始额度观测和删除标记不变，历史推算按新口径重新计算。
- `MODEL_CAPABILITY_PROBE_VERSION` 只在检测结论语义变化时修改。过期报告需重新检测，不自动发送付费请求。供应商目录中的官方客户端能力版本不用于给本项目编号。

## 打包与渠道

本地和 CI 共用 [打包入口](../scripts/package.mjs)。安装构建依赖后运行 `npm run package`，默认使用本机架构，也可用 `npm run package -- --architecture x64` 或 `arm64` 指定目标。官方 Node.js 原包按版本、系统和架构独立缓存，清理构建目录时保留。每次打包先在本地核对 SHA-256，缺失或不匹配时才重新下载。升级运行时时同步修改 [Node.js 版本](../scripts/.node-version) 和 [四个原包的摘要](../scripts/node-shasums.json)，摘要取自对应官方发行目录的 `SHASUMS256.txt`。

[打包工作流](../.github/workflows/build-packages.yml)从 [主入口](../src/main.mjs)构建 macOS arm64、x64 单文件程序和独立 DMG。图形入口为 [Swift 启动器](../src/macos-launcher.swift)。从 1.0.34 起，启动器和 Worker 共用 Codex Hub 专属自签证书，各自的签名标识固定。自签名未经 Apple Developer ID 签名或公证，系统仍可能提示用户确认。应用内更新只替换 Worker，旧启动器需覆盖安装一次才能更换签名。

本地 macOS 打包需在钥匙串中持有与[签名脚本](../scripts/macos-signing.mjs)所列指纹匹配的证书和私钥。CI 从仓库的 Actions Secrets 读取 `MACOS_SIGNING_CERTIFICATE`（Base64 编码的加密 PKCS#12）和 `MACOS_SIGNING_CERTIFICATE_PASSWORD`，核对证书指纹后导入临时钥匙串。缺少证书或身份不匹配时停止打包。开发版直接运行源码，无需签名证书。

Windows 构建在同一 Windows x64 环境中使用相同版本的 Node 生成无快照和无代码缓存的 SEA 载荷，分别封装 x64 和 ARM64 主程序。参见 [Node.js 跨架构打包说明](https://nodejs.org/api/single-executable-applications.html)。[打包脚本](../scripts/package-windows.mjs)按 PE 架构生成运行文件和 [NSIS 当前用户安装包](../installer/windows-installer.nsi)。首次分发选择 `Codex-Hub-<版本>-windows-<架构>-Setup.exe`。安装包不携带 WSL 组件，不关闭桌面。当前没有 Windows Authenticode 发布者签名，首次启动可能收到系统提示。

推送到 `git-blame-cat/codex-hub` 的 `master` 或 `v1.*` 标签会触发打包和发布。工作流使用内置的 `GITHUB_TOKEN` 和发布任务的 `contents: write` 权限。安装包、运行组件及 `update.json` 上传到草稿后一起公开。已发布版本重跑时只同步发布说明，修改程序须提高版本号。

[清单脚本](../scripts/create-update-manifest.mjs)沿用 `schemaVersion: 1`、`version` 和 `releases`，在 `hub` 中声明产品 `codex-hub`、仓库和兼容版本。开发版和正式版都从本仓库的 `releases/latest/download/update.json` 读取更新信息。仅有旧产品的历史版本时视为没有可用更新。开发版只查询版本，不安装。

应用内更新以本仓库的 GitHub Releases 为信任来源，SHA-256 用于核对发布文件完整性。更新清单没有独立的发布者签名。

## 更新、交接和回退

手动打开正式版时，若应用内已安装的更新版本更高，仍优先使用该版本。选定的正式版比运行中的正式版更新时，通过面板交接接管原窗口。同版或旧版只唤起已有窗口。面板正在忙或存在未保存的编辑时，先完成操作再重新打开。覆盖安装不改写应用内更新的版本指针。

1. 正式版启动时和此后每六小时自动检查，灰色版本号可手动检查。只有点击绿色版本号才下载安装该版本。[发布组件](../src/updater/release.mjs)核对产品、仓库、版本、兼容约束和当前系统架构的文件名与下载地址。安装前通过 GitHub API 复核版本标签下的发布文件大小和 SHA-256，下载和本地启动时校验文件，macOS 另做本机签名检查。按版本在同一卷暂存和发布，不覆盖运行文件。目标版本的本地副本校验失败时，重新下载并校验后再隔离原目录。遇到在用程序或未知文件会停止替换。
2. [更新调度](../src/updater/index.mjs)在安装时持有更新锁。编辑、未确认操作、账号续期及平台启动会延后切换，空闲后复核已下载文件并继续。候选先确认配置版本、旧窗口和平台控制接口可用。原面板释放连接和统计进程后，候选取得面板锁并复核，原协调进程原子提交版本指针（macOS 为 `current.json`，Windows 为 `current-<架构>.json`）后才开放调度。
3. 交接未提交时以旧指针为准。若新版本无法启动，确认面板锁空闲后尝试恢复上个可用 1.x 程序。记录回退原因，不自动重装。再次点击绿色版本号可重试。恢复只针对程序，禁止覆盖账号、账目、计划或停用状态。
4. 保留当前、前一版本及活跃进程仍引用的目录。已有兼容进程在所属桌面正常退出前使用原版本。缺少摘要、文件校验失败、平台不符或控制协议不兼容时不自动执行新程序。

仓库禁止新增、恢复或执行测试用例。历史记录保留作研究资料。启动、构建、发布、签名和外部调用的授权互相独立。
