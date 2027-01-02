# Agents-PC Team 架构与版本说明

GitHub 默认分支 `main` 的提交 `488e6b4` 已包含共享 Rust 契约和更新后的架构文档。现有三个 Preview 的源码压缩包对应各自的发布标签，仍保留当时的 C++ 契约描述和 Qt/HTML 架构说明。发布页已补上当前源码入口。

- [查看当前架构](https://github.com/alllllllllli/Agents-PC-Team/blob/main/docs/architecture.md)
- [查看共享 Rust 契约](https://github.com/alllllllllli/Agents-PC-Team/tree/main/packages/contracts-rs)
- [下载已发布的预览安装包](https://github.com/alllllllllli/Agents-PC-Team/releases)

## 客户端

| 客户端 | 技术栈 | 用途 |
| --- | --- | --- |
| Windows 主控 | Tauri 2、React、TypeScript、Rust、WebView2 | 配置和配对、客服对话、团队管理、任务计划与验收、本机会话索引同步 |
| Android | Eta、Kotlin、Jetpack Compose、Miuix | 在 Eta 设置中打开团队工作区，查看成员和任务、收发客服消息、同步会话索引 |
| Qt 兼容客户端 | C++、Qt、内置 HTML | 提供配对、团队与任务管理及会话索引同步 |

## 共享契约

`packages/contracts-rs` 使用 Rust 和 Serde 定义团队名册、任务与分派、租约、证据、事件和计划任务输入。Rust 协调服务与 Tauri 的 Rust 后端直接引用该 crate。导出的 JSON Schema 用于生成 React 的 TypeScript 类型、Eta 的名册与分派模型，以及 Qt 的名册与任务详情校验器。

默认 Bun 服务和 Node.js 备用路径使用 [Schema 生成的 JavaScript 绑定](../services/coordination/src/coordination_contracts.generated.js) 校验名册、任务详情和工作分派列表的响应，以及成员角色、协作模式、执行环境、任务状态、证据结果、核验方式和审核决定。JavaScript HTTP 处理器仍负责解析和组装请求与响应。

[`packages/contracts`](../packages/contracts) 保留 Qt 客户端所用的 C++ 兼容类型。配对与会话索引继续使用各自的接口契约。

## 启动协调服务

| 启动方式 | 运行时 | 默认本机地址 |
| --- | --- | --- |
| `start-coordination.cmd` | Bun，当前默认 | `http://127.0.0.1:13090` |
| `start-coordination.cmd -Node` | Node.js 备用 | `http://127.0.0.1:13090` |
| `start-coordination-preview.cmd` | 独立 Rust 协调服务，可选预览 | `http://127.0.0.1:13091` |

实体设备通过可信 HTTPS 地址访问协调服务。远程使用 Rust 预览时，由 HTTPS 反向代理转发到 Rust 的本机监听端口。

## 验证状态

`488e6b4` 的 Rust 契约测试、生成文件一致性检查、Tauri 前端构建、Rust/Bun/Node 协调流程及数据迁移回滚测试已通过。基于这一提交的 Windows 安装包和 S5 真机仍待复测。现有发布页提供此前已打包的预览版。
