# 1.x 版本与发布规则

**1.x 首次独立安装，后续只更新本产品的运行组件。** 禁止把 1.x 包放入旧项目的 Release 列表，旧更新器可能把其中的版本识别为自身升级。

## 版本归属

- 应用版本同时更新 `package.json` 和 `package-lock.json`。每次交付工作区改动均升级应用版本，并按仓库规则整理对应的中文 `docs/releases/<版本>.md`，首行固定为 `# <版本>`。版本标签为 `v<版本>`。
- 页面 DOM、样式、交互、事件或数据变化时提升 [WIDGET_RUNTIME_VERSION](../src/widget/contract.mjs)。本次为 226。只改后端或文档无需提升页面版本。
- 旧中继协议已移除。当前发布清单 `launcher`、`storage`、`control` 均为 1，分别约束启动器、持久数据兼容性及在用平台控制协议。破坏兼容时不得静默替换。当前版本与上一个可回退版本都须能处理最新凭据和停用状态。
- [统计进程协议](../src/token-usage/process-contract.mjs)为 4。账号库为 4，模型配置为 17，用量账目与显示快照缓存为 36。数据格式或语义变化时提升对应契约版本。派生账目可分版重建，接入起点单独保存。
- `MODEL_CAPABILITY_PROBE_VERSION` 只在检测结论语义变化时修改。过期报告需重新检测，不自动发送付费请求。供应商目录中的官方客户端能力版本不用于给本项目编号。

## 打包与渠道

[打包工作流](../.github/workflows/build-packages.yml)从 [主入口](../src/main.mjs)构建 macOS arm64、x64 单文件程序和独立 DMG。图形入口为 [Swift 启动器](../src/macos-launcher.swift)。首次安装包使用本地临时签名，发布清单签名不等于 Apple 开发者签名或公证，系统仍可能要求用户处理。

Windows 构建在同一 Windows x64 环境中使用相同版本的 Node 生成无快照和无代码缓存的 SEA 载荷，分别封装 x64 和 ARM64 主程序。参见 [Node.js 跨架构打包说明](https://nodejs.org/api/single-executable-applications.html)。[打包脚本](../scripts/package-windows.mjs)按 PE 架构生成运行文件和 [NSIS 当前用户安装包](../installer/windows-installer.nsi)。首次分发选择 `Codex-Quota-Direct-<版本>-windows-<架构>-Setup.exe`。安装包不携带 WSL 组件，不关闭桌面。当前没有 Windows Authenticode 发布者签名，首次启动可能收到系统提示。

| GitHub 配置 | 用途 |
|---|---|
| 仓库变量 `CQI_RELEASE_REPO` | 独立公开产物仓库的 `owner/name`，须预先初始化默认分支，不能使用源码或 0.x 发布仓库 |
| 仓库变量 `CQI_PUBLIC_KEY` | PEM 编码 Ed25519 公钥，随构建写入运行组件 |
| 机密 `CQI_SIGNING_KEY` | 与内置公钥匹配的 PEM 私钥，仅供签署发布清单的步骤使用 |
| 机密 `CQI_RELEASE_TOKEN` | 只需能在独立产物仓库创建版本和上传文件，不随包分发 |

发布前须完成可信的首次分发和上述渠道配置。[签名脚本](../scripts/create-update-manifest.mjs)分别生成 macOS 的 `direct-v1.json` 和 Windows 的 `direct-windows-v1.json`。客户端只读取独立仓库的清单和对应架构的版本化文件。开发版可通过 `CQI_DEV_RELEASE_REPO` 和 `CQI_DEV_PUBLIC_KEY` 查看版本，不能自动安装。未配置可信渠道时保留当前版本。

## 更新、交接和回退

1. 正式版默认每六小时检查，可在面板关闭。清单签名、产品、渠道、系统、架构、版本、兼容约束、长度、摘要及 macOS 的本机签名检查均由[发布组件](../src/updater/release.mjs)负责。采用独立二进制，按版本在同一卷暂存和发布，不覆盖运行文件。
2. [更新调度](../src/updater/index.mjs)持有更新锁。编辑、未确认操作、账号续期及平台启动会延后切换。候选先确认配置版本、旧窗口和平台控制接口可用。原面板释放连接和统计进程后，候选取得面板锁并复核，原协调进程原子提交版本指针（macOS 为 `current.json`，Windows 为 `current-<架构>.json`）后才开放调度。
3. 交接未提交时以旧指针为准。若新版本无法启动，确认面板锁空闲后尝试恢复上个可用 1.x 程序。记住失败版本，自动更新不反复尝试。手动检查后可主动重试。恢复只针对程序，禁止覆盖账号、账目、计划或停用状态。
4. 保留当前、前一版本及活跃进程仍引用的目录。已有兼容进程在所属桌面正常退出前使用原版本。缺少签名、平台不符或控制协议不兼容时不自动执行新程序。

仓库禁止新增、恢复或执行测试用例。历史记录保留作研究资料。启动、构建、发布、签名和外部调用的授权互相独立。
