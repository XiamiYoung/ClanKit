# 外部成员（Claude Code / Codex）无人值守执行报告

日期：2026-12-01。分支 `feat/external-agents`（基线 `b78e3a0`），工作树 `D:\workspace\ClankAI\.worktrees\acp-claude`。未推送、未开 PR、未合并。

> 之后的改动：入口已改为 provider（见 `../specs/2026-12-01-external-providers-design.md`）。第 2 节里"驱动方式"的步骤已过时：现在在设置页添加 `Claude Code` 或 `Codex` provider（权限模式在那里选），再在 Agent 的模型页选它。

## 1. 结论

三个里程碑（接力、插话、复用 provider）的代码都已完成并提交。自动测试和真实工具冒烟通过。**没有启动过 ClanKit 界面**，所以界面实际观感和点击流程还没有人验证过。

## 2. 早上怎么试

主目录里你有未提交的 README / evals 改动，本分支没有改这些文件。最省事、可随时撤回的办法：

```powershell
cd D:\workspace\ClankAI
git switch --detach feat/external-agents
npm install
npm run dev
```

试完回到原分支：`git switch feat/context-evals`（再 `npm install` 可去掉新依赖，不做也无影响）。切回后主目录里的设计、计划和报告三个文档会消失，它们仍在本分支和工作树里。启动后应用用的是你的真实数据目录，`agents` 数据库会多出 4 列（`runtime`、`runtime_mode`、`runtime_model`、`runtime_provider_id`）。

在应用里：

1. Agents 页打开一个 system agent，"驱动方式"选 Claude Code 或 Codex。详细定义和记忆、模型、工具、skill、知识库、MCP 会变为禁用。
2. **Codex 请手动选权限模式**，先用 `read-only`（需要写文件时会在 ClanKit 里弹出审批）或 `agent-full-access`。原因见第 5 节。
3. 聊天设置里填"工作目录"。
4. 群聊里把两个成员都加进来。例如成员名为 Clara 和 Cody 时发送：`@Clara 先出计划，再请 @Cody review`（换成你的成员名称）。

一条消息里 @ 两个以上成员时，分派顺序由 utility model 决定；没配置时会按默认方式处理。

## 3. 任务状态

| 任务 | 内容 | 状态 |
|---|---|---|
| K0–K3 | 搭建、会话记录、编排接入、发送路径 | 完成 |
| X1、X2 | 后端定位、ACP 客户端、运行器、事件映射 | 完成（Claude 代做） |
| X3 | 持久化、IPC、preload | 完成（Claude 代做） |
| X4 | 界面 | 完成（Claude 代做） |
| X5、K5 | 插话 | 完成 |
| X6、K6 | 模型来源 | 完成 |
| K4 | 里程碑 1 合并 | 不需要（只有一个执行者） |
| K7 | 审查 | 只做了自查，没有独立审查 |
| K8 | 冒烟 | 完成 |

**Codex 没有参与。** 它在 01:03 停下，原因是我写的计划要求了一个它没有的 skill。计划已修正，但之后没有看到它的活动。`.worktrees\acp-codex` 未使用，不要合并。因此原定的两个模型互相审查没有发生。

## 4. 验证结果

- 全量测试 `src/ electron/ evals/`：最后一次 2623 / 2624 通过。唯一失败是 `langfuseLifecycle.test.js` 的一条用例，在全量并行下超时（约 16 秒）；单独运行通过，之前一次全量（2622 / 2622）也通过。该文件本分支没有改。
- 改过的 11 个 `.vue` 文件都能单独编译（没有运行 `vite build`）。
- 两个适配器能从真实的 Electron 主进程启动并读出模式和模型列表。
- 真实工具（Claude 用 haiku，Codex 用 gpt-6-luna）：新建会话、恢复会话并记得前文、插话、停止（约 1 秒内结束）、子进程不继承 `ELECTRON_RUN_AS_NODE`。Codex 这几项使用 `agent-full-access`。
- 真实接力：经 ClanKit 的编排代码，Claude 出计划并 @Codex，Codex review 后 @Claude，Claude 给出修订版，两个会话编号都保存了。这是在测试环境里跑的，不经过界面。
- 权限审批往返：Codex `read-only` 模式发出审批请求，批准后文件写入。Claude 默认模式写文件时没有请求审批（按它自己的设置处理），所以 Claude 的审批往返未验证。
- 复用 provider：对本机假端点和假 key 测过，只出现假 key，没有带出其他凭据。

## 5. 已知问题和限制

- **Codex 的沙箱模式在这台机器上不可靠。** 默认模式和 `agent` 模式在 90–120 秒内没有任何输出（更早一次是适配器直接退出）；`workspace-write` 回合结束时命令仍未完成，文件没写出。Codex 的沙箱日志显示它卡在权限（ACL）准备阶段。你的 `~/.codex/config.toml` 是 `danger-full-access`，但适配器的默认模式没有沿用它。ClanKit 不会自动提高权限，只在 Codex 的模式下拉框下加了提示。卡住时按停止，换模式。
- 上述沙箱测试会触发 Codex 自带的沙箱准备步骤（按它的日志，会给沙箱用户授予目录读写权限），和你自己用沙箱模式运行 Codex 时相同。
- 冒烟测试会在 Claude Code 和 Codex 的历史里留下一些临时目录的测试会话，也消耗了少量用量。
- Claude 在有命令等待时收到插话，可能中止该命令再重跑一次。有副作用的命令请注意。
- 在终端接手同一会话期间，不要同时从 ClanKit 发送。
- 同一工作目录里的多个外部成员可能互相覆盖修改。
- 九宫格视图、渲染层任务、语音通话、定时任务、IM 消息不支持外部成员，会直接提示；外部成员也不发开场问候。

## 6. 没有验证

真实应用界面（所有点击流程、禁用样式、插话输入框）、打包后的应用（`package.json` 的 `asarUnpack` 列表未经打包验证）、真实第三方 provider 端点、macOS 和 Linux、终端接手后回到 ClanKit 的完整往返、群聊中两个成员同时请求审批。

## 7. 过程中的问题

- 有一次提交（`b0c5745`）带着一个失败的测试，原因是我用管道接测试输出后串联提交；下一个提交已修复。
- 编排接入的集成测试、X1/X2/X6 和部分界面测试是和实现一起写的，没有逐条先看到失败。

## 8. 我替你做的决定

| 决定 | 如果不对的代价 |
|---|---|
| Codex 停下后由我完成 X1–X6 | 缺少跨模型审查 |
| `isExternalAgent` 放在 `externalTurn.js` | 有一处重复判断 |
| 手动压缩跳过外部成员（工具自己管理上下文） | 点压缩没有反馈 |
| `openai_official` 类型也可给 Codex 选 | 只支持 chat completions 的端点会在第一次回复时报错 |
| 第 5 节列出的入口拒绝外部成员 | 这些场景只能回到主聊天窗口 |
| 里程碑 2、3 不做单独合并步骤 | 无 |
| 不替 Codex 预选权限模式 | 第一次可能卡住，需要你选模式 |
| 加了 Electron 以 Node 方式启动适配器时的预加载脚本，避免环境变量传给工具的子进程 | 无已知代价 |

## 9. 暂缓的小问题

- 插话标记没有持久化，重启后看起来和普通消息一样。
- 对外部成员点压缩没有提示。
- 工具版本过旧没有专门的错误说明。
- 不支持的附件类型按文本说明传给工具，气泡里没有提示。
- 在 ClanKit 删除消息不会从工具自己的会话里删除。

**这些改动需要重启应用才能生效。**
