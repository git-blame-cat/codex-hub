# 2026-12-12 模型计价定向验证

2026-12-12 14:44:08（北京时间），macOS 原生 arm64，Node v26.13.1，工作区 0.1.350，基线 f252945。免费回归公共组件定向验证 24/24 通过，零失败、跳过或阻断。使用模拟账号和模型目录，未调用真实模型，未构建或重启。

| 范围 | 结果 | 核对内容 |
| --- | --- | --- |
| 标准计价 | 9/9 通过 | GPT-6.3 Astra 和 GPT-5.6 Sol 的分档、输入、缓存命中、30 分钟写入、输出及 Sol 别名 |
| 历史重算 | 7/7 通过 | 两次短请求累计 32 万 Token，Astra 补算为 1.68 美元，Sol 从 0.88 调整为 1.20 美元 |
| 模拟唤醒 | 8/8 通过 | 分页选取 GPT-5.4 mini、凭据刷新、异常停止及临时目录清理，含 6 个子用例 |

执行命令为 `node --test --test-concurrency=1 --test-reporter=tap test/token-pricing.test.mjs test/token-usage-pricing-refresh.test.mjs test/wakeup-client.test.mjs`。

计价源码 SHA-256 为 `3a813116c49f8a3d9a499d134f265743f1d048573a3e8d6f005107a601fb1158`。本机原始记录 `.runtime/test-results/2026-12-12-pricing-targeted.tap` 的 SHA-256 为 `582f6167ee0daccf2b43a7b084d081057f6a0bded02d5d022be79b16acb7a893`。
