# External Agent Members (ACP) Implementation Plan: 里程碑 1–3

> **For agentic workers:** execute this plan task by task yourself (no subagents). The superpowers:executing-plans skill is optional: if your tool does not have it, follow the steps below directly (write the test, watch it fail, implement, watch it pass, commit). Its absence is NOT a blocker. Steps use checkbox (`- [ ]`) syntax.

**Goal:** agent 可以由 Claude Code 或 Codex 驱动，在单聊和群聊里沿用现有 @ 接力。

**Architecture:** 主进程用最小 ACP 客户端启动适配器进程；外部成员实现与 AgentLoop 相同的停止和权限接口，登记进 `activeLoops`；`runGroupRound` 遇到外部成员时改走外部运行器，编排不变。

**Tech Stack:** Electron 31 (CommonJS), Vue 3, Vitest, `@agentclientprotocol/claude-agent-acp@0.113.0`, `@agentclientprotocol/codex-acp@2.12.1`

**Spec:** `docs/superpowers/specs/2026-12-01-external-agents-acp-design.md`（两个执行者都先读它）

## 0. 无人值守规则（两个执行者都必须遵守）

- 用户在睡觉。**不要提问、不要等待确认。** 遇到取舍时选更保守的做法，写进自己的状态文件。
- 时间（本机时间，2026-12-01）：

| 时刻 | 事项 |
|---|---|
| 01:00 | 开始。Claude 做 K0 |
| 01:10 | `base-ready`，双方开发里程碑 1（X1–X4，K1–K3） |
| 02:15 | Codex 写 `m1-done`；Claude 合并并跑测试（K4） |
| 02:35 | `m1-merged`（内容为提交哈希）。Codex 把它合进自己分支后做 X5、X6；Claude 做 K5、K6 |
| 03:15 | Codex 写 `codex-done`；Claude 最终合并、审查、冒烟测试（K7、K8） |
| 03:15–03:42 | 返工写 `to-codex.md`；03:42 后不再改代码 |
| 03:42–03:52 | Claude 写报告并提交 |
| 03:52 | Claude 关机 |
| 03:59 | 兜底：Windows 计划任务 `ClanKitAcpShutdown` 强制关机（已建好） |

时刻是上限，提前完成就提前进入下一步。**三个里程碑全部要做，不主动裁剪功能。** 顺序固定：里程碑 1 合并且测试通过后才开始 2 和 3。万一时间或额度不够，宁可让后面的项目缺失并在报告里写清，也不把测试不过的代码提交到 `feat/external-agents`。
- **只有 Claude 可以关机。Codex 不执行任何关机、重启命令，不改计划任务。**
- 每完成一个任务立即提交，机器随时可能关闭。
- 禁止：`git push`、开 PR、合并到 `master` 或 `feat/context-evals`、`git reset --hard`、删除任何现有 worktree 或分支、改主检出目录 `D:\workspace\ClankAI` 里已跟踪的文件、`npm install`（不带 `--package-lock-only`）、`npm rebuild`、`vite build`、改版本号和 CHANGELOG、启动 ClanKit、跑 `evals/`。
- 调用真实模型只限任务 K8 的冒烟测试。
- 某一侧额度耗尽或进程停止时，另一侧完成自己能做的部分，如实写进报告。**半成品不冒充完成。**

## 1. 分支、目录和协作

| 谁 | 目录 | 分支 |
|---|---|---|
| Claude（兼集成） | `D:\workspace\ClankAI\.worktrees\acp-claude` | `feat/external-agents`（基于 `b78e3a0`） |
| Codex | `D:\workspace\ClankAI\.worktrees\acp-codex` | `feat/external-agents-codex`（基于 base-ready 提交） |
| 协作文件 | `D:\workspace\ClankAI\.worktrees\acp-coord` | 不进 git |

worktree 在仓库内部，Node 会向上找到主目录的 `node_modules`，**不需要安装依赖**。测试命令（在自己的 worktree 根目录）：
`..\..\node_modules\.bin\vitest.cmd run <文件...>`

**协作文件**（都在 `acp-coord`）：
- `claude.status`、`codex.status`：只由本人追加，每行 `HH:mm 任务号 状态 说明`。每个任务开始和结束各一行。
- 信号文件（存在即成立，内容写提交哈希或说明）：`base-ready`、`codex-runtime-ready`、`m1-done`、`m1-merged`、`codex-done`、`all-done`。
- `to-codex.md`、`to-claude.md`：对方追加问题或返工要求，读者每完成一个任务检查一次。
- 写法：先写 `<名字>.tmp` 再改名。
- 等待：`powershell -File D:\workspace\ClankAI\.worktrees\acp-coord\wait.ps1 -Signal base-ready`（或 `-Until "2026-12-01 01:00"`）。每次最多阻塞 540 秒，输出 `READY` 或 `WAITING`；`WAITING` 就再调一次。命令超时须设 ≥ 600 秒。

**文件归属**（只改自己名下的文件；需要对方改动时写 `to-*.md`）：

| Codex | Claude |
|---|---|
| `electron/agent/external/**`（`sessionStore.js` 除外，含 `providerRoute.js`） | `electron/agent/external/sessionStore.js` |
| `electron/ipc/externalAgents.js`、`electron/ipc/index.js`、`electron/preload.js` | `electron/ipc/agent.js`、`electron/ipc/store.js` |
| `electron/agent/AgentStore.js` | `electron/im-bridge/**`、`electron/task-scheduler.js` |
| `src/views/**`、`src/components/**`、`src/stores/agents.js` | `src/composables/useSendMessage.js`、`src/utils/chatSendPayload.mjs` |
| `src/composables/useChunkHandler.js`、`src/i18n/index.js` | `docs/**` |
| `package.json`、`package-lock.json` | |

## 2. 接口契约（双方按此开发，不得单方面修改）

**Agent 字段**：`runtime: 'clankit' | 'claude-code' | 'codex'`（缺省或空 = `clankit`），`runtimeMode: string | null`，`runtimeModel: string | null`。SQLite 列 `runtime`、`runtime_mode`、`runtime_model`。

**`electron/agent/external/index.js`**（Codex 提供）
```js
isExternalAgent(agent) -> boolean            // runtime 为 'claude-code' 或 'codex'
createExternalRunner({ backend, cwd, mode, model, sessionId, config, onChunk }) -> runner
  runner.open()    -> Promise<{ sessionId, resumed }>  // sessionId 为空或载入失败时新建，resumed=false
  runner.prompt(text, attachments) -> Promise<{ stopReason }>  // 'end_turn' | 'cancelled' | ...
  runner.stop()                               // 同步触发；session/cancel，5s 后杀进程树
  runner.isAwaitingPermission(blockId) -> boolean
  runner.resolvePermission(blockId, optionId)
  runner.dispose() -> Promise<void>           // 结束进程树；可重复调用
disposeAll() -> Promise<void>                 // 应用退出时
```
- 失败时抛 `Error`，带 `code`：`not_installed` | `not_signed_in` | `adapter_crashed` | `mode_failed` | `usage_limit` | `provider_incompatible` | `provider_incomplete` | `provider_conflict` | `unknown`，`message` 是可直接显示的英文说明。
- `onChunk(chunk)` 只发现有协议：`{type:'text', text}`、`tool_call`、`tool_result`、`tool_output`，字段名与 `useChunkHandler.js` 现在读取的一致；权限为 `{type:'permission_request', blockId, toolName, command, toolInput, options:[{optionId,name,kind}]}`。`agentId`、`agentName` 由 Claude 侧添加。`session/load` 的历史回放**不得**发给 `onChunk`。子 agent 的文字和思考内容丢弃。
- `config` 是 ClanKit 的 `config.json` 对象；可选 `config.externalAgents[backend].executablePath` 覆盖自动定位。

**`electron/agent/external/sessionStore.js`**（Claude 提供，文件 `{DATA_DIR}/external-sessions.json`）
```js
createSessionStore(dataDir) -> {
  get(chatId, agentId)  -> { backend, sessionId, cwd, delivered: string[] } | null
  set(chatId, agentId, record)
  removeChat(chatId)
}
```

**IPC**（Codex 提供，preload 暴露为 `window.electronAPI.external.*`）
```
external:probe       (backend)          -> { success, found, path, modes:[{id,name}], models:[{id,name}], error? }
external:session     (chatId, agentId)  -> { success, session: { sessionId, cwd, command } | null }
external:open-terminal (chatId, agentId) -> { success, error? }
```
`command` 为 `claude --resume <id>` 或 `codex resume <id>`。打开终端前校验 sessionId 匹配 `^[0-9a-f-]{36}$` 且 cwd 是存在的目录，参数以数组传递，不拼接命令字符串。

**插话（里程碑 2）**
```
runner.supportsSteering -> boolean          // valid after open()
runner.steer(text)      -> Promise<{ outcome: 'injected' | 'no_turn' | 'unsupported' }>
IPC agent:steer ({ chatId, agentId, messageId, text }) -> { success, outcome?, error? }   // handler: Claude
preload: window.electronAPI.steerAgent(payload)                                           // exposed by Codex
chunk: { type: 'steering_support', supported: boolean }   // sent by main after runner.open(), with agentId
```

**模型来源（里程碑 3）**：agent 字段 `runtimeProviderId: string | null`（列 `runtime_provider_id`，null = 工具自己的登录）；模型用 `runtimeModel`。`createExternalRunner` 增加参数 `providerId`，从 `config.providers` 取条目。会话记录增加 `providerId` 和 `model`；任一改变时开新会话。
```js
// electron/agent/external/providerRoute.js (Codex)
compatibleProviderTypes(backend) -> string[]   // 'claude-code': ['anthropic']; 'codex': ['openai','custom']
resolveProviderRoute({ backend, provider, model, cwd, homeDir }) -> { env, setProvider | null }
// throws code: 'provider_incompatible' | 'provider_incomplete' | 'provider_conflict'
```

**渲染层到主进程**：`targetChatMeta.externalWorkingPath = chat.workingPath || null`（任何聊天模式都传）；历史里的用户消息带 `_messageId`。

## Global Constraints

- 适配器版本精确锁定：`0.113.0`、`2.12.1`。
- 外部成员不经过 PermissionGate；ClanKit 不自动提升权限；Claude 默认不设置模式。
- 不得设置 `CLAUDE_CODE_ENTRYPOINT`；启动子进程前删除继承的 `CLAUDECODE` 和 `CLAUDE_CODE_*`（保留 `CLAUDE_CODE_EXECUTABLE`）。
- 默认用工具自己的登录，不传任何凭据。选了 provider 时，该 key 只发给该 provider 的 `baseURL`；缺 key 或 `baseURL` 抛错，源码不写任何端点作回退。ChatGPT Plan 和 Claude subscription 类型不可选。测试和冒烟一律用本地假端点和假 key，不用用户的真实 key。
- 外部成员不得获得 ClanKit 的人设、记忆、知识库、skill、MCP。
- 新界面文字走 `src/i18n/index.js`（en、zh）；源码和注释只用英文。
- 不新增 `new AgentLoop`；协作循环 Iron Laws 不改；文字 chunk 用 `chunk.text`。
- 插话用扩展方法 `_session/steering {sessionId, prompt, _meta:{steering:{idleBehavior:"promptRequired"}}}`；适配器 `initialize` 的 `_meta.steering.supported` 为假时不提供。

## Review Focus

1. 停止时有权限请求待答：必须回 `cancelled`，进程结束（C-test in X2）。
2. 两个成员同一轮并行回复：下一轮各自能收到对方的回复，且只收一次（K1）。
3. 聊天没设工作目录：该成员报明确错误，其他成员照常（K2）。
4. 续接失败：新建会话并发送完整历史，气泡里说明（K1、K2）。
5. 未安装工具或适配器崩溃：错误气泡，不留进程，`isRunning` 归位（X2、K2）。

---

## Codex 的任务

### X1: 后端定位与 ACP 客户端
**Files:** Create `electron/agent/external/{backends.js,acpClient.js}`, `electron/agent/external/__tests__/{fakeAcpAgent.js,acpClient.test.js}`; Modify `package.json`, `package-lock.json`
**Interfaces:** Produces `getBackend(id) -> { id, adapterEntry(), executableEnvName, locateExecutable(config), resumeCommand(sessionId) }`；`createAcpClient({ command, args, env, onUpdate, onRequest, onExit }) -> { request(method, params, timeoutMs), notify(method, params), kill() }`
- [ ] 参考实现在 `acp-coord\poc\acp.mjs`（已跑通的试验客户端）。协议为按行分隔的 JSON-RPC 2.0。
- [ ] 启动方式：`process.execPath` + `ELECTRON_RUN_AS_NODE=1`；适配器入口从 `require.resolve` 解析，环境变量 `CLANKIT_ACP_MODULES` 存在时改从该目录解析。
- [ ] 定位程序：配置路径优先，其次 PATH。Windows 上 npm 的 Codex 解析到 `@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe`；Claude 常见位置 `%USERPROFILE%\.local\bin\claude.exe`。找不到抛 `code='not_installed'`。
- [ ] 测试（假 agent 是一个 node 脚本）：请求得到对应响应；子进程退出时所有挂起请求以 `adapter_crashed` 拒绝；`kill()` 在 Windows 用 `taskkill /T /F`。先写测试看失败，再实现。
- [ ] 依赖：`npm install --package-lock-only --ignore-scripts --save-exact @agentclientprotocol/claude-agent-acp@0.113.0 @agentclientprotocol/codex-acp@2.12.1`；`package.json` 的 `build.asarUnpack` 加 `node_modules/@agentclientprotocol/**/*` 及适配器运行时依赖。确认版本号字段未变。
- [ ] 提交 `feat(external): add ACP client and backend discovery`

### X2: 运行器与事件映射
**Files:** Create `electron/agent/external/{runner.js,chunkMap.js,index.js}`, `__tests__/{runner.test.js,chunkMap.test.js}`
**Interfaces:** 契约第 2 节的 `index.js`。
- [ ] 流程：`initialize{protocolVersion:1, clientCapabilities:{}}` → `session/load` 或 `session/new{cwd, mcpServers:[]}` → 按需 `session/set_config_option{configId:'mode'|'model'}` → `session/prompt`。
- [ ] 测试名与断言：`replayed history is not forwarded`（load 期间的 update 不进 onChunk）；`falls back to a new session when load fails`（`resumed:false`）；`maps message chunks to text`（`chunk.text`）；`stop answers a pending permission with cancelled`；`stop kills the process when cancel is ignored`；`mode set failure has code mode_failed`；`drops subagent and thought text`。
- [ ] 权限回复：`{outcome:{outcome:'selected', optionId}}`；停止时 `{outcome:{outcome:'cancelled'}}`。
- [ ] 提交 `feat(external): run external agent turns over ACP`，写信号 `codex-runtime-ready`（内容为提交哈希）。**这是最优先任务，目标 01:35。**

### X3: 持久化、IPC 与 preload
**Files:** Modify `electron/agent/AgentStore.js`, `electron/ipc/index.js`, `electron/preload.js`; Create `electron/ipc/externalAgents.js`, `electron/ipc/__tests__/externalAgents.test.js`
- [ ] `AgentStore`：建表语句、自修复 `ALTER TABLE`（照 `identity_card` 的写法）、`rowToAgent`、`agentToRow`、两处写入 SQL 都加三列。测试纯函数：往返保持值，缺省读出 `runtime:'clankit'`。
- [ ] `externalAgents.js`：三个 handler；`require('../agent/external/sessionStore')` 由 Claude 提供，测试里注入假的。`probe` 用一次不发 prompt 的 `session/new` 读 `configOptions`，读完结束进程。
- [ ] 测试：`rejects a malformed session id`、`returns null when no session`。
- [ ] 应用退出时调用 `disposeAll()`（在 `externalAgents.js` 里监听 `app` 的 `before-quit`）。
- [ ] 提交 `feat(external): persist runtime fields and expose external agent IPC`

### X4: 界面
**Files:** Modify `src/components/agents/AgentBodyViewer.vue`, `src/views/AgentsView.vue`, `src/views/ChatsView.vue`, `src/components/chat/{MessageRenderer.vue,ChatSettingsModal.vue,ChatGridPanel.vue}`, `src/composables/useChunkHandler.js`, `src/i18n/index.js`; 测试放对应 `__tests__`
- [ ] system agent 页面（新建、查看、编辑）加“驱动方式”选择。选外部时：详细定义（prompt）、skill、MCP、工具、知识库、记忆、provider/model **保留显示但 disabled**，附说明；原值保留不清空；显示模式和模型下拉（`external.probe`，失败时显示原因，允许保存为默认）。名称、头像、描述、声音仍可编辑。`emit('update-agent')` 带三个字段。user agent 不显示该选择。
- [ ] `permission_request` 带 `options` 时，权限段按选项渲染按钮，点击把 `optionId` 作为 decision 传给现有 `agent:permission-response`；段落里保存 `options`。
- [ ] 外部成员气泡提供“在终端打开”“复制命令”（无会话时不显示）。
- [ ] 聊天内全部成员为外部时隐藏聊天权限选项；混合时保留并注明只对 ClanKit 成员生效。
- [ ] 测试：`disables prompt and capability panels for external runtime`、`keeps previous values when switching runtime`、`renders ACP permission options`。
- [ ] 按 CLAUDE.md 跑 Agent management 套件。提交 `feat(external): configure and display external agents`，写 `m1-done`。

### X5: 插话（`m1-merged` 之后，先 `git merge feat/external-agents`）
**Files:** Modify `electron/agent/external/runner.js`, `electron/preload.js`, `src/components/chat/ChatWindow.vue`, `src/views/ChatsView.vue`, `src/composables/useChunkHandler.js`, `src/i18n/index.js` 及测试
- [ ] `runner.steer`；测试 `steer sends the extension method`、`steer without a running turn reports no_turn`、`steer is unsupported when the adapter does not advertise it`。
- [ ] 界面：聊天运行中且有支持插话的运行成员时，输入框可用并提供“插话”发送；多个运行成员时用 @ 指定，只有一个时发给它，否则提示。发送成功后把用户消息（带 id）按现有方式加入并持久化到聊天；失败时保留输入内容并显示原因。没有这类成员时，运行中的输入行为与现在完全一致。
- [ ] 测试 `offers steering only while a capable external member runs`、`keeps the draft when steering fails`。提交 `feat(external): steer a running external member`

### X6: 模型来源
**Files:** Create `electron/agent/external/providerRoute.js`, `__tests__/providerRoute.test.js`; Modify `runner.js`, `AgentStore.js`, `AgentBodyViewer.vue`, `AgentsView.vue`, `src/i18n/index.js`
- Claude：先删继承的 `ANTHROPIC_*`，再设 `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_MODEL`、`ANTHROPIC_SMALL_FAST_MODEL`（后两个同值）。**不要**调 `providers/set`（它会改发占位 token）。
- Claude 冲突检查：`<homeDir>/.claude/settings.json`、`<cwd>/.claude/settings.json`、`settings.local.json` 的 `env` 含 `ANTHROPIC_BASE_URL|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_API_KEY` 或有 `apiKeyHelper` 时抛 `provider_conflict`。
- Codex：`session/new` 或 `load` 之前调 `providers/set {providerId:'openai', apiType:'openai', baseUrl, headers:{Authorization:'Bearer <key>'}}`；环境变量 `CODEX_CONFIG={"model":...}`。`baseUrl` 沿用 ClanKit 现有对该 provider 类型的地址拼接规则。
- [ ] 测试：`rejects an incompatible provider type`、`rejects a provider without key or baseURL`、`reports a conflicting Claude settings env`、`builds Claude env and Codex providers/set`、`errors never contain the key`。
- [ ] 界面：外部驱动时加“模型来源”下拉（默认工具自己的登录），只列兼容且启用的 provider，选中后列其模型。
- [ ] 跑 Agent management 套件。提交 `feat(external): use a ClanKit provider for external members`，写 `codex-done`。

---

## Claude 的任务

### K0: 搭建（01:00–01:10）
- [ ] `git worktree add .worktrees/acp-claude -b feat/external-agents b78e3a0`
- [ ] 复制 spec 与本计划到该 worktree，提交 `docs: external agent members design and plan`
- [ ] 复制 scratchpad `poc`（含 `node_modules`、`acp.mjs`、各 step 脚本）到 `acp-coord\poc`
- [ ] `git worktree add .worktrees/acp-codex -b feat/external-agents-codex`（起点为上一步提交），写 `base-ready`

### K1: 会话记录与增量内容
**Files:** Create `electron/agent/external/sessionStore.js`, `electron/ipc/externalTurn.js`, `electron/ipc/__tests__/externalTurn.test.js`
**Interfaces:** Produces `buildExternalInput({ messages, agentId, agentName, roster, delivered, isNewSession, isGroup }) -> { text, attachments, delivered }`
- 指纹：用户消息用 `_messageId`（缺省时内容哈希）；成员回复用 `sha1(authorId + 去全部空白的内容)`。发送所有“非本人且指纹不在 delivered”的消息；`isNewSession` 时发送全部历史（含本人的旧回复）。`delivered` 最多保留 1000 条。其他成员用 `_peerContent ?? content`，前缀 `[Name]: `。
- 新会话开头加说明：本人名字、成员名单与描述、需要对方回应必须 @ 名字、回复语言跟随用户。单聊不加成员说明。
- [ ] 测试：`sends each message exactly once`；`parallel replies reach each other once`；`new session replays full history`；`peer tool logs are not included`；`single chat has no roster note`
- [ ] 提交 `feat(external): track sessions and build incremental input`

### K2: 编排接入
**Files:** Modify `electron/ipc/agent.js`, `electron/ipc/store.js`; Test `electron/ipc/__tests__/externalGroup.integration.test.js`（照 `groupSequential.integration.test.js`，用 `vi.spyOn` 替换运行器工厂，使其可在 X2 合并前开发）
- `_buildAgentRuns`：外部成员跳过 provider/model 校验，返回 `{ agentId, agentName, external:{backend,mode,model}, messages }`；单聊的 provider 启用检查同样跳过。
- `runGroupRound`：外部分支先检查工作目录和 `consumePendingStop`，`registerLoop(key, runner, meta)`，`finally` 里 `unregisterLoop` 和 `dispose`；发 `agent_start`/`agent_end`/`agent_error` 与内置成员一致；累积 `chunk.text` 进 `trackMessages`。会话只在 prompt 成功或取消后写入 delivered。续接失败时先发一段说明文字。
- 外部成员不做记忆提取、RAG、用量统计、上下文快照；`agent:compact`、`agent:compact-standalone` 遇到它返回明确错误；遍历 `activeLoops` 的地方确认不会调用 runner 没有的方法。
- 删除聊天时 `removeChat`。IM、定时任务、子 agent 遇到外部成员时拒绝并说明。
- [ ] 测试：`routes @mention between external and builtin members`；`stop ends the external runner and no further round starts`；`missing working path errors only that member`；`runner failure emits agent_error and agent_end`；`external agent needs no provider`
- [ ] 提交 `feat(external): run external members in chats`

### K3: 渲染层发送路径
**Files:** Modify `src/composables/useSendMessage.js`, `src/utils/chatSendPayload.mjs` 及对应测试
- [ ] 传 `externalWorkingPath` 和 `_messageId`；外部成员不被缺 provider/model 的前置检查拦截。
- [ ] 跑 Chat logic 套件。提交 `feat(external): send working folder and message ids`

### K4: 里程碑 1 合并（`m1-done` 之后，最迟 02:15 开始）
- [ ] 记录基线：在 `b78e3a0` 上跑过的失败用例列表。在 `acp-claude` 里 `git merge feat/external-agents-codex`。
- [ ] 跑 `..\..\node_modules\.bin\vitest.cmd run src/ electron/ evals/`，修到只剩基线失败。写 `m1-merged`。

### K5: 插话主进程
**Files:** Modify `electron/ipc/agent.js`, `electron/ipc/externalTurn.js` 及测试
- [ ] `agent:steer`：按 `chatId:agentId` 找运行中的外部 runner 并调 `steer`；`injected` 时把 `messageId` 记入该成员 delivered（本轮结束时一并持久化），避免下一轮重发；其他成员照常收到该消息。`open()` 后发 `steering_support` chunk。
- [ ] 测试：`steered message is not resent to its target`、`other members still receive it`、`steer without a running member fails`。提交 `feat(external): route steering to a running member`

### K6: 模型来源主进程
- [ ] 把 `runtimeProviderId` 传给 runner；会话记录比对 `providerId` 和模型，不同则开新会话；provider 类错误走 `agent_error`。测试 `changing the provider starts a new session`。提交 `feat(external): pass the model source to external members`

### K7: 最终合并与审查（`codex-done` 之后，最迟 03:15 开始）
- [ ] 合并 Codex 分支，跑全套测试。
- [ ] 审查完整 diff：Iron Laws、停止与进程清理、权限、命令注入、凭据是否可能进日志或发错端点。问题归 Codex 且它仍在运行时写 `to-codex.md`，等到 03:42；否则自己修。

### K8: 冒烟测试（有额度且 03:30 前开始）
- [ ] 脚本放 `acp-coord`，用 `ELECTRON_RUN_AS_NODE=1` 的 Electron 运行**合并后的** `createExternalRunner`，`CLANKIT_ACP_MODULES=acp-coord\poc\node_modules`，临时目录。Claude 用 `haiku`，Codex 用 `gpt-6-luna`、模式 `agent-full-access`。每边：建会话、续接后复述、一次插话。
- [ ] 模型来源用本地假端点和假 key（参考 `poc\step5.mjs`），断言请求带假 key 且不带其他凭据。

### K9: 收尾
- [ ] 写 `docs/superpowers/plans/2026-12-01-external-agents-report.md`：每个任务完成与否、测试命令及结果、未验证项（界面实测、打包版、Electron 主进程内启动、真实第三方端点）、用户早上要做的步骤（分支、`npm install`、试用方法）。提交。
- [ ] 写 `all-done`。确认两个 worktree 无未提交改动（有则提交为 `wip:`）。
- [ ] `schtasks /delete /tn ClanKitAcpShutdown /f` 后执行 `shutdown /s /f /t 60`。若关机命令失败，保留兜底任务（已删则重建）。

## 完成标准

全部测试通过（除基线已有失败），分支 `feat/external-agents` 含两边提交与报告，里程碑 1–3 全部实现，机器在 04:00 前关闭。设计文档的人工验收（真实群聊接力）留给用户早上执行。
