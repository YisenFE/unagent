<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT">
  <img src="https://img.shields.io/badge/node-%3E%3D22.18-brightgreen" alt="Node >= 22.18">
  <img src="https://img.shields.io/badge/rust-2021-orange" alt="Rust 2021">
  <img src="https://img.shields.io/badge/status-beta-amber" alt="Status: beta">
  <img src="https://img.shields.io/badge/platform-macOS%20arm64-lightgrey" alt="Platform: macOS arm64">
</p>

<h1 align="center">unAgent</h1>

<p align="center"><strong>本地优先、插件化的终端编程 Agent，内核事件溯源，终端界面由 Rust 驱动。</strong></p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a> ·
  <a href="AGENTS.md">Agent 指南</a> ·
  <a href=".agents/domains/">架构文档</a>
</p>

---

unAgent 完全运行在你的机器上：Rust/Ratatui 终端界面通过 JSON-RPC 与 Node.js
守护进程通信，事件溯源内核把每一轮对话、每次工具调用和决策都写成持久化 JSONL 日志。
关闭终端、重启守护进程，甚至中途崩溃，都可以从日志恢复会话，而不必从头再来。

```text
$ unagent

  unAgent · session sess_8f3a · model example-pro

  ❯ 为什么扫光的时候光标会跳？

  ⏺ grep cursor_backend in apps/tui-rs/src
  ⎿  定位到单硬件光标的 flush 边界
  ⏺ edit_file apps/tui-rs/src/cursor_backend.rs
  ⎿  diff 与最终 MoveTo 现在原子刷新
  ✓ cargo test --manifest-path apps/tui-rs/Cargo.toml
```

## 特色

- **会话不丢**：每个需要持久化的事实都是一条追加事件；恢复时重放日志并回收未完成工作，流式文本仅用于传输。
- **真正的终端 UI**：Rust + Ratatui 渲染 markdown、表格、代码块、审批、斜杠菜单和扫光，并仔细处理 CJK 宽度与输入法光标。
- **一切皆插件**：模型、工具、MCP、记忆、技能、审批策略、存储，甚至 Agent 循环本身，都是基于类型化契约的可替换 workspace 包。
- **安全边界默认生效**：工作区路径约束、沙箱 shell、审批闸门、fail-closed 的关闭路径都在代码里强制，而不是只靠提示。
- **跨厂商指令**：加载标准 `AGENTS.md` 链路（Git 根到 cwd，以及 `~/.agents/AGENTS.md`），不绑定某个厂商的私有格式。
- **协作能力**：可派生有边界的 subagent/team，用 `ask_human` 发起可选项提问，并维护实时模型目录。

## 功能一览

| 领域 | 能力 |
| --- | --- |
| Agent 循环 | turn 管线、step/并行工具控制、协作式中断、用量统计 |
| 模型 | Anthropic Messages、OpenAI 兼容 provider、HTTP 模型发现、effort 阶梯、SSE 流式 |
| 工具 | read_file / write_file / edit_file / list_dir / glob / grep、带后台任务的 shell、web fetch、update_plan |
| 扩展 | 类型化插件契约、服务注入与拓扑排序、hook/stage、沙箱运行模型生成的插件 |
| MCP | 统一 MCP hub、stdio/HTTP server、工具/命令同步与 OAuth |
| 技能 | package（`<pkg>:`）、用户全局（`user:`）、项目（`project:`）三种作用域；`/create-skill` 脚手架 |
| 记忆 | 本地文件型跨会话记忆，项目隔离、抽取、合并与复核 |
| 交互 | 审批收件箱、`ask_human`、斜杠命令（`/init` `/code` `/workflow` `/model` `/compact` `/memory`） |
| 持久化 | JSONL 事件日志、快照投影、崩溃恢复、会话 resume、原子写 |
| TUI | Markdown/高亮、可点击链接、选择/复制、会话选择器、断线重连、panic hook |

## 架构

```text
┌──────────────────────────────┐      newline JSON-RPC 2.0       ┌─────────────────────────────┐
│  apps/tui-rs (Rust/Ratatui)   │  ◄──────────────────────────►   │  apps/daemon (Node.js)       │
│  ui · model · markdown · rpc  │       unix socket / named pipe  │  connection · server · profile│
│  cursor_backend · transport  │                                 └──────────────┬──────────────┘
└──────────────────────────────┘                                                │
                                                                                 ▼
                                              ┌──────────────────────────────────────────────┐
                                              │ packages/kernel                             │
                                              │ session actor · command bus · event log      │
                                              │ agent tree · tool pipeline · recovery       │
                                              └───────────────┬──────────────────────────────┘
                                                              │ typed contracts
            ┌─────────────────────────────────┬──────────────┴───────────────┬──────────────────────────┐
            ▼                                 ▼                              ▼                          ▼
     plugins/model-*                  plugins/tools-*                   plugins/mcp-client        plugins/memory-local
     anthropic / openai-compat       fs · shell · web · plan         MCP hub · OAuth            skills · stores · approval
```

分层由 `pnpm check:deps` 与 lint import 禁令强制：`packages/contracts` 零运行时依赖，
`packages/kernel` 只依赖 `node:` 与 contracts，插件不得 import kernel 或其它插件。

## 安装

npm 包 `@unagent/cli` 当前提供 macOS Apple Silicon（`darwin-arm64`）beta 二进制，
其他平台暂请从源码构建。

```sh
npm install -g @unagent/cli@beta
unagent
```

首次运行会在 `~/.unAgent` 生成 settings 模板，填写模型 provider 与 API key 后再次启动。

## 从源码构建

需要 Node.js >= 22.18、pnpm 11 与稳定版 Rust 工具链。

```sh
corepack enable && corepack prepare pnpm@11.21.0 --activate
pnpm install
pnpm tui          # 构建并运行 Rust TUI（连接开发 daemon）
pnpm daemon       # 只运行 Node daemon
```

构建自包含 CLI tarball（Node bundles + release TUI）：

```sh
RUSTFLAGS="--remap-path-prefix=$HOME=/build" pnpm cli:pack
pnpm cli:sim      # 打包、安装到临时前缀并冒烟 --help
```

完整发布流程见 [`.agents/runbooks/publish-cli.md`](.agents/runbooks/publish-cli.md)。

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `pnpm tui` | 构建并运行 Rust 终端 UI |
| `pnpm daemon` | 运行 Node daemon |
| `pnpm test` | 运行聚焦核心流程的 Vitest |
| `pnpm typecheck` | TypeScript 类型检查 |
| `pnpm lint` | rslint，零 warning |
| `pnpm check:deps` | 包依赖分层检查 |
| `pnpm check:docs` | 文档链接与测试锚点检查 |
| `pnpm check` | 以上全部 + 测试 |
| `pnpm cli:pack` | 构建 npm CLI tarball |
| `pnpm cli:sim` | 隔离安装/冒烟 |

Rust 检查：`cargo test --manifest-path apps/tui-rs/Cargo.toml`、
`cargo clippy --manifest-path apps/tui-rs/Cargo.toml --all-targets`、
`cargo fmt --manifest-path apps/tui-rs/Cargo.toml`。

## 文档

- [AGENTS.md](AGENTS.md)：常驻的 agent/贡献者指南与路径路由表
- [`.agents/domains/`](.agents/domains/)：kernel、daemon/RPC、plugins、TUI 架构地图
- [`.agents/runbooks/`](.agents/runbooks/)：验证与发布流程
- [`.agents/CONTRIBUTING.md`](.agents/CONTRIBUTING.md)：知识归属与文档标准
- [`packages/cli/README.md`](packages/cli/README.md)：npm 包说明

## 参与贡献

欢迎贡献。请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 了解开发环境、纵向切片流程、
测试策略与提交规范。Issue 和 PR 中请勿包含内部端点、主机名、密钥或个人路径，
示例请使用 `example.com` 占位。

## 许可证

[MIT](LICENSE)。
