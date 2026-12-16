# 1.x 代码与进程说明

**桌面拥有会话，面板负责展示和管理。** 官方窗口的模型连接从未交给本项目转发。每个第三方平台有一个专用兼容进程。统计按来源隔离，任一页面断开只释放本页连接。

## 启动与所有权

| 入口 | 责任 |
|---|---|
| [主入口](../src/main.mjs) | 分派面板、平台、统计和候选版本。开发版和正式版共用面板锁。`--attach` 只附着，`--explicit-start` 可打开官方窗口 |
| [开发版启动与重载](../scripts/dev-supervisor.mjs) | 保持启动终端和源码监听，合并连续保存，按内容区分页面与后端变化。仅通过父子进程通道协调自己启动的面板 |
| [平台与目录](../src/platform.mjs) · [本地接口](../src/instances/local.mjs) | 新数据根目录、macOS 套接字、Windows 私有目录内登记的随机命名管道与令牌、进程锁、旧链路识别、独立资料目录 |
| [桌面生命周期](../src/instances/desktop.mjs) | 共用启动和退出前的空闲检查。按 PID 聚焦或处理用户明确要求的重新打开 |
| [macOS 进程](../src/instances/mac.mjs) | 由 Launch Services 独立启动桌面，按返回的 PID 和启动时间跟踪平台窗口。仅接受桌面自身及同用户直属子进程继承的同一回环监听套接字 |
| [Windows 运行环境](../src/windows.mjs) · [Windows 进程](../src/instances/windows.mjs) | 发现安装目录，按 Store 版本准备原样副本，核对用户 SID、进程创建时刻、程序路径、资料目录及回环监听 PID |
| [实例管理](../src/instances/manager.mjs) | 按平台合并启动，登记启动 ID，确认停用。主进程不等待模型流，也不负责重放失败请求 |
| [有效配置](../src/instances/config.mjs) | 只对第三方专用目录生成供应商配置。用随附 CLI 短时读取有效配置及策略。官方资料目录不被写入第三方配置 |

每个平台在 `instances/<平台 ID 的 SHA-256>/` 保存运行登记和用量。第三方另有 `codex/`、`desktop/` 和 `sqlite/`。平台快照经一次性标准输入传给 `--provider`，桌面只需要本机访问令牌。配置变更只影响新启动的兼容进程。紧急停用先写 `disabled.json`，再核实本机控制接口的确认。普通退出面板不会发送停用指令。

## 模型与账号

- [模型配置](../src/extra-model-manager.mjs)在面板持锁且新版配置文件不存在时，从旧目录读取第 16 版配置，校验后原子写入第 17 版。此后按平台版本串行保存。检测结果和已启用的运行配置分开。编辑器完整回显本地明文 Key。冲突保留草稿，取消编辑再进入可取最新版本。
- [单平台接口](../src/providers/server.mjs)提供本机目录和受令牌保护的 Responses 入口。[模型映射](../src/providers/model.mjs)、[输入处理](../src/providers/request.mjs)、[Chat 转换](../src/chat-compat-proxy/chat-transport.mjs)与 [Responses 适配](../src/responses-tool-adapter.mjs)共用同一平台的工具历史。禁止跨平台回退。
- [首次接入](../src/accounts/login.mjs)只读旧索引、账号密文和旧密钥，按独立目录一次发布新库。[加密库](../src/account-store.mjs)负责串行保存。[账号管理](../src/account-manager.mjs)与[凭据续期](../src/account-manager/tokens.mjs)跟踪凭据代次和未确认的续期。无法确定结果时停止自动重用该凭据。
- [账号迁移](../src/account-manager/transfer.mjs)按点击时的当前账号 ID 核对官方登录。临时导出跳过当前账号续期，完整转移排除当前账号。迁移页面只接收有效期、可选状态及操作结果。文件与剪贴板共用同一份 JSON，复制由后台通过标准输入写给系统剪贴板，失败时不自动转成文件导出。
- [到期调度](../src/accounts/schedule.mjs)复用同账号请求，最多两个并发查询。[唤醒计划](../src/account-wakeup.mjs)按本地日期和时段预先记录执行权，时区或系统时钟跳变时重排，错过的任务不补发。

## 面板与统计

开发版通过主入口启动一个常驻的源码监听进程和一个活动面板。后端变更时，候选进程先导入面板和统计模块。旧面板空闲后暂停页面，持有更新锁，候选核对窗口和在用平台。旧面板交出面板锁后，候选只附着已有窗口。原窗口接入成功后旧进程退出。交接前失败则解除暂停，交接后失败则由旧进程尝试重新接入。正式版版本指针保持不变。

- [面板](../src/panel.mjs)集中持有配置、调度和操作状态。[页面连接](../src/panel/pages.mjs)核对 CDP 页面与主执行上下文，事件通知只唤醒领取，保留低频恢复。`actions.sqlite` 记录高影响操作的标识与结果，不存请求正文或 Key。结果未知时不重发。
- [页面会话](../src/panel/widget-session.mjs)按连接维护版本，分发账号、配置、余额和回合变化。[浏览器运行时](../src/widget/runtime.mjs)负责草稿、领取和确认。开发时由[组件加载器](../src/dev-runtime.mjs)读取完整组件快照。
- [统计客户端](../src/usage/client.mjs)与[独立读取进程](../src/usage/service.mjs)共用单个本机通道，按平台、启动 ID 和递增序号丢弃迟到结果。重连前保留最后快照。平台关闭后停止订阅。
- [工具生成计时](../src/usage/tool-starts.mjs)按实例只读增量读取日志中的输出起点。[速率计算](../src/token-usage/generation.mjs)按回合和输出项关联会话记录，同一响应的重叠区间只计一次，缺少工具计时时采用可测的文字片段。
- [账目](../src/usage/ledger.mjs)按响应时间筛出首次接入后的数据，按对话创建时间决定是否显示累计。文件游标、响应摘要和回合在同一 SQLite 事务中提交，未完成行留待下次。第三方上游观察只用于核对，不独立重复相加。相同响应 ID 冲突时保守处理。子代理摘要和账目去重分开。
- [记录解析](../src/token-usage/rollout-records.mjs)使用逐响应数据。[费用](../src/token-pricing.mjs)按实际模型分档，[展示](../src/token-usage/display.mjs)处理覆盖范围与未计价项。没有可核对来源的第三方价格保持未知。

## 运维边界

[更新交接与发布](versioning.md)只管理本产品。原来依赖 Relay 的请求头、逐请求时序、旧后端切换和 WSL 路径不再是运行入口。`npm run analyze:requests` 仅用于读取已有旧版诊断文件，1.x 不采集旧版全量请求日志。

源码静态检查不能证明真实桌面、登录后端、窗口归属、分叉、第三方工具续接及系统签名环境可用。单个平台的实际路由由官方程序、系统策略与上游共同决定，同一系统用户的多个目录不构成安全沙箱。
