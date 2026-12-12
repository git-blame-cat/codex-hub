# 旧版证据索引

此处仅保留 0.x 历史执行记录。原调度入口已移除。

2026-12-12，macOS arm64 桌面构建 38863 [无 Relay 桌面交接与原生分叉验证](test-reports/macos-native/2026-12-12-native-fork-isolation.md)。本机模拟服务下，混合实例两次分叉均发往默认平台，A 专用实例三次均留在 A。选模通过，工具仅在临时放宽权限后通过。

2026-12-12，macOS arm64 官方 CLI 0.177.1 [无 Relay 空白会话交接定向验证](test-reports/macos-native/2026-12-12-provider-handoff.md)。指定顺序交接 6/6，普通分叉复现父会话标记发往默认模拟端点。未做桌面或真实供应商验收。

2026-12-12，0.1.350 / Widget 211 在 macOS arm64 完成[新版侧栏和回合统计定向验证](test-reports/macos-native/2026-12-12-widget-targeted.md)，临时浏览器首次 7/10，修正过期断言后复测 3/3，最终 **10/10**。

2026-12-12，0.1.350 在 macOS arm64 完成[模型计价定向验证](test-reports/macos-native/2026-12-12-pricing-targeted.md)，计价、历史重算和模拟唤醒 **24/24** 通过。

[历史记录](test-reports/README.md)
