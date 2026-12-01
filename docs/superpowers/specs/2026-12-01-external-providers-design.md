# Claude Code 和 Codex 作为 provider（简短设计）

状态：已确认并实现。修改 `2026-12-01-external-agents-acp-design.md` 里"在 Agent 上选驱动方式"的部分，其余不变。

## 目的

Claude Code 和 Codex 和其他模型来源一样，在设置页添加和配置，Agent 上直接选。

## 方案

| 问题 | 考虑过的做法 | 结果 |
|---|---|---|
| 入口 | 保留 Agent 页的"驱动方式"；改为 provider 类型 | 改为 provider（你选定），只留这一个入口 |
| 权限模式 | A 跟着 Agent；B 放在 provider | **B**（你选定）。同一类的所有 Agent 共用一个权限模式 |

## 设置页

添加 provider 的列表增加 `Claude Code` 和 `Codex`。每类只能有一个（沿用现有规则）。这两项没有 API key 和 Base URL，只有：

| 项 | 说明 |
|---|---|
| 模型来源 | 工具自身登录（默认），或复用一个已有 provider 的 key 和地址。Claude Code 只列 Anthropic 类型，Codex 只列 OpenAI 兼容类型，订阅类型不可选 |
| 权限模式 | 默认"工具默认"，选项来自检测结果。Codex 下方保留 Windows 沙箱提示 |
| 程序路径 | 可选。留空自动查找 |
| 检测 | 启动工具读出模式和模型列表，显示找到、未找到或错误原因 |

## Agent 页

- 删除"驱动方式"和它下面的字段。
- 模型页的 provider 列表里出现这两项。模型可留空（用工具默认），或从工具返回的列表里选；使用复用来源时可以手填模型名。
- 选中后，详细定义、记忆、工具、skill、知识库、MCP 变灰。模型页保持可用，以便换回其他 provider。

## 聊天

行为不变：接力、插话、权限审批、终端接手。一个 Agent 是否为外部成员，由它的 provider 类型决定。

## 不能用到这两项的地方

utility model、记忆提取、语音、导入向导的分析模型，以及其他由 ClanKit 自己调用模型的下拉框。只添加这两项不算完成首次配置。

## 不变的约束

默认用工具自己的登录，ClanKit 不读取它们的凭据。复用来源时 key 只发往该 provider 的 `baseURL`，缺任一项报错。ClanKit 不自动提高权限。界面文字走 i18n（en、zh）。

## 不做

- 不做数据迁移。分支未合并，试用时建的外部 Agent 重新选一次 provider；`config.json` 里的 `externalAgents` 和数据库里多出的 `runtime*` 列停止使用。
- 不处理另一分支的 "Claude subscription" provider。合并后两者会并列，前者是 ClanKit 的 Agent 借用订阅，`Claude Code` 是原生程序干活。

## 由实现决定

字段命名、外部判断函数的位置、界面组件的拆分。
