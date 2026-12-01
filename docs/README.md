# 文档目录

当前使用文档按代码行为维护；带日期的报告记录当次环境与结果，用于追溯。

## 使用与开发

| 文档 | 内容 |
| --- | --- |
| [项目说明](../README_CN.md) | 架构、模式、配置、模型与双运行时差异 |
| [用户使用指南](用户使用指南.md) | 本地启动、cc-switch／VS Code 接入、PPT 工作流及排障 |
| [API 参考](API参考.md) | 端点、鉴权、Messages、SSE、工具与错误 |
| [Sider 主控模式](Sider主控模式.md) | 检查点、内容引用、回读、分片、租约及限制 |
| [Hermes 接入与 Sider 验证](Hermes接入与Sider验证.md) | Hermes 0.21、Terra、会话标识、工具流与压缩预算 |
| [上游兼容与 Claude Code 验证](上游兼容与ClaudeCode验证.md) | thinking、服务端工具、长请求与客户端协议 |
| [测试指南](../test/TEST-README.md) | 确定性回归、真实套件 01–15、环境与结果 |
| [开发测试发布 SOP](开发测试发布SOP.md) | 验证、提交、部署与生产复验 |
| [仓库开发规则](../CLAUDE.md) | 双运行时约束及工程维护依据 |

## 配置模板

- [Deno 主控](../config/sider-controller.deno.env.example)
- [Bun 主控](../config/sider-controller.bun.env.example)
- [Claude Code 客户端](../config/claude-code.sider-controller.json.example)
- [Hermes 服务端](../config/hermes-sider.env.example)
- [Hermes 客户端](../config/hermes-sider.yaml.example)

模板中的地址与 token 是占位符；私有生产地址及真实凭据由本地环境或部署机密提供。

## 最新验证与历史记录

| 报告 | 核心内容 |
| --- | --- |
| [上下文分片版本对比与实测，2026-12-01](上下文分片版本对比与实测报告_20261201.md) | 0faf4aba与HEAD分片对照、47项发布集成及末片确认与首部规范恢复 |
| [Hermes 集成回归与发布，2026-12-01](Hermes集成回归与发布报告_20261201.md) | 双运行时真实集成、跨实例、部署期限、UTF-8投递及推送证据 |
| [Hermes 适配与 Terra 验证，2026-12-01](Hermes适配开发与gpt-6.1-terra验证报告_20261201.md) | 第一阶段709项回归、真实工具循环与自动压缩、长上下文事实边界 |
| [cc-switch 窗口与分类修复，2026-10-12](cc-switch上下文窗口兼容修复_20261012.md) | 标签状态共享、XML 分类旁路、显式 disabled；91 项真实集成及确定性回归 |
| [生产 PPT 链路迭代，2026-10-12](生产PPT链路迭代报告_20261012.md) | 模型标签、客户端网页工具、严格 Write 恢复 |
| [主控拒绝迭代，2026-10-12](Sider主控拒绝迭代报告_20261012.md) | 分片确认、拒绝熔断及无正文遥测 |
| [生产问题修复与回归，2026-10-09](Deno生产问题修复与回归报告-20261009.md) | 当次生产排查与验证闭环 |
| [主控开发与集成，2026-10-08](Sider主控开发与集成回归报告-20261008.md) | 工具循环、长正文、跨实例与真实客户端验证 |
| [生产新环境复验，2026-10-08](Deno生产功能验证报告-20261008-新环境复验.md) | 当次部署环境验证 |
| [多协议开发报告，2026-07-03](protocol-message-interfaces-dev-report-20260703.md) | 协议接口实现背景 |

报告中的版本、配额、次数及结论只适用于记录的测试范围。当前操作以使用指南、API 参考及源码为准。
