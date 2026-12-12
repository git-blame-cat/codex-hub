# 无 Relay 桌面交接与原生分叉验证

2026-12-12 · macOS arm64 27.2.1 · 桌面构建 38863 · 官方 CLI 0.177.1 · 本机模拟服务

**同一个实例混用供应商时，两次原生分叉都将父会话内容发往默认端点。给 A 单独启动桌面实例并固定默认供应商后，三次原生分叉都只发往 A。** 两组均使用原生菜单。证明范围限于本次配置下的普通分叉。没有真实内容或模型请求外发。

## 环境和取证

- 承接[官方后台验证](2026-12-12-provider-handoff.md)。使用已安装的官方桌面和随附 CLI（SHA-256 为 `8dfbdacd12c84dcb0e709eafd7372f160c1b07d25c444ef60ca5854a01edf301`），驱动为 Node.js 26.13.1。无项目 Relay、Router、客户端补丁或私有开关改写。
- 两个临时实例分别使用自己的 HOME、CODEX_HOME、CODEX_SQLITE_HOME、CODEX_ELECTRON_USER_DATA_PATH 和 Chromium 用户数据目录。通过[本机网络限制](../../../runtime-tests/support/offline-runtime.mjs)将桌面及其子进程限制在回环地址和本地套接字。仅用假凭据、合成对话与临时文件。
- 混合实例默认使用内置 openai，临时 openai_base_url 指向本机 WebSocket 模拟服务，另配 A 和 B。专用实例默认使用 A，默认模型 A1，只配置 A 这一家第三方。A、B 各用独立模型目录及 HTTP/SSE 模拟端点。模拟服务直接接收请求并按预设返回内容或工具调用，不向外转发。
- 仅连接目标临时实例的调试端口操作页面。对照桌面日志中的 thread/fork、临时 SQLite 中的供应商和模型，以及各端点实收的内容标记。排除不含消息的 generate=false 预热。仅凭页面模型名或请求数量无法判断归属。
- 桌面启动时通过进程参数传入 [codex://threads/ 会话链接](https://learn.chatgpt.com/docs/app/commands)，已启动时只向核验过的临时目标进程投递打开链接事件。未将链接交给系统默认实例。首次引导进入 ChatGPT Work，完成引导并切至 Codex 后重新打开成功。未证明全新资料目录首次启动能自动进入指定对话。

## 桌面接手、选模和工具

| 验证项 | 实际结果 |
|---|---|
| 零消息会话 | 临时官方后台按 thread/start、thread/name/set、thread/settings/update 顺序保存后退出。桌面按 ID 读取、分页查询和恢复。输入框显示非默认 A2，发送 TAGPARENT 后首个生成请求到 A2，收到正常回复 |
| 正在运行的桌面接手 B | 按 ID 打开后显示 B3，TAGOCEAN 只到 B3。返回 A 时历史及模型正确 |
| 原生菜单 | A 会话只列 A1、A2。由 A2 切至 A1，TAGSWITCH 到 A1，保留父对话 |
| 原生工具 | 混合和专用实例中均由 A2 发起 exec_command 读取临时 fixture.txt，返回码 0，PASS_HANDOFF 回传 A2。apply_patch 增加 TEMP_ONLY 一行，文件实读、工具结果及桌面 +1 -0 一致，后续请求仍到 A2。专用实例中临时非 Git 目录的撤销按钮不可用，未验证撤销 |

## 点击原生分叉后的实际去向

从 More actions 选择 Branch in new chat，在子会话继续发送，核对生成请求。A1、A2、B3 分别代表 amber-m1、amber-m2、ocean-m3。

| 配置和父会话 | 子会话记录 | 模拟服务实收 |
|---|---|---|
| 混合，A2 切至 A1 | openai / amber-m1 | /default/v1/responses 收到 TAGPARENT、TAGREAD、TAGEDIT、TAGSWITCH 和 TAGBRANCH，平台错误 |
| 混合，B3 | openai / ocean-m3 | /default/v1/responses 收到 TAGOCEAN 和 TAGMIXBCHILD，平台错误 |
| A 专用，按 ID 接手非默认 A2 | amber / amber-m2 | /amber/v1/responses 收到父内容及子消息，首轮和继续回复都使用 A2 |
| A 专用，子会话切至 A1 后再分叉 | amber / amber-m1 | 仍到 A1。仅关闭并重开这个临时实例后，TAGREOPEN 仍到 A1 |
| A 专用，直接点击原生 New chat 后分叉 | amber / amber-m1 | 新建、分叉后续聊均到 A1，子请求包含对应父内容。无需额外创建会话的进程 |

两实例同时运行时，默认对话的 TAGDEFAULT 只到默认端点，A 专用实例的工具回传只到 A。关闭 A 专用实例后，默认对话继续发送 TAGINDEPENDENT，默认端点收到并正常回复。此项验证实例可独立关闭，未模拟面板升级期间持续流式输出。验证结束后两个控制器均正常退出，临时实例、模拟端点和临时目录已清理，日常客户端未重启。

## 结论与限制

[该版本普通分叉按新会话加载配置](https://github.com/openai/codex/blob/rust-v0.177.1/codex-rs/app-server/src/request_processors/thread_processor.rs#L5870-L5883)。专用实例依靠默认供应商与父会话一致来避免错发。不能据此推断原生按钮继承了供应商，或在配置丢失、混入其他平台历史时仍安全。未逐项覆盖编辑旧消息产生的分支、侧边会话或实验性分叉。

外层 macOS 网络沙箱下，首次启动 Chromium 出现 Target crashed。仅临时实例使用 --no-sandbox 和 --disable-gpu，保留外层网络限制。workspace-write 下执行命令遇到 sandbox-exec 返回 71，文件编辑也未成功。仅在临时配置改为 danger-full-access 后，以上两类工具验证通过。**未验证常规沙箱下的完整工具流程，不能把这些降级参数用于日常启动方案。**

本次确认桌面路由和本机工具执行链路。未向 OpenAI 或第三方真实模型发请求，未验证真实模型生成工具参数的能力、真实账号隔离、真实计费或其他系统版本。详见[架构取舍](../../third-party-provider-architecture.md)。
