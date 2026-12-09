# Chrona 本机 Codex Provider

独立模块 `codex` 通过 Chrona 主机上的 `codex app-server` 提供流式文本对话、模型与思考强度选择、线程续接、追加指令和中断。本机执行使用只读沙箱。图片、Chrona 工具、审批交互和受限委派目前不可用。

1. 确保运行 Chrona 的系统用户能从 `PATH` 找到 `codex`，并用该系统用户运行 `codex login`。模块使用 CLI 自身的认证。服务的 `PATH` 找不到 CLI 时，可在 Codex 模块数据目录的 `codex-command` 文件中填入可执行文件的绝对路径。
2. 通过 Chrona 应用生命周期安装并激活 `dist/module/`。如果发行包已附带 `modules/codex/`，也可在 `chrona setup` 中安装并设为默认 Provider。
3. 在 Web 的 Provider 设置确认 Codex 就绪，再在 Chat 新对话中选择 **Codex**。

开发时需要同级 `Chrona`、`chrona-provider-kit` 和 `chrona-module-pi` checkout。后者提供发行材料生成器。Codex 进程使用 Chrona 宿主提供的 guardian。Linux 上还可在模块进程重启后读取 guardian 的持久停止收据。

```sh
bun install --frozen-lockfile
bun run typecheck
bun run build
bun test application.test.ts
```
