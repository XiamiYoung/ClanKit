# ClanKit Evals:Langfuse 评测架构与执行流程

这份文档回答四个问题:**每个组件是什么、各自在哪里运行、一次评测里数据怎么流动、两种评分方式(代码 / LLM 判官)怎么协同。**

## 1. 一句话概括

> 你写**题库**(`dataset.json`)、**评分代码**(`evaluator.cjs`),需要时再写 **LLM 判官**(`llm-judges.cjs`)和 **Worker 钩子**(`worker.cjs`)。
> **Runner** 把题库传给 Langfuse,启动真实 Agent 做题,Agent 的每一步被记成 **Trace**。
> Langfuse 看到新结果后自动打分:规则题在 **Lambda** 里运行你的评分代码,LLM 题交给**判官模型**。分数都写回同一条 Trace。

## 2. 架构总览:App、Eval、Langfuse 的关系

```mermaid
flowchart TB
    subgraph PC["你的电脑 (Windows)"]
        direction TB
        subgraph APP["ClanKit 桌面 App (Electron)"]
            UI["Vue 界面"]
            IPC["agent:send-message<br/>electron/ipc/agent.js"]
            AL["AgentLoop<br/>(withIsolatedAgentLoop)"]
            OBS["loopObserver / tracing.js<br/>给 AgentLoop 装探头"]
            RAG["knowledge.js<br/>queryRAG + 本地向量库"]
            CFG[("config.json<br/>provider 密钥 / langfuse 配置")]
            UI --> IPC --> AL
            IPC -->|"检索 top 5"| RAG
            AL --> OBS
        end
        subgraph EVAL["evals/ (只在评测时运行)"]
            direction TB
            RUN["Runner<br/>run.cjs"]
            WRK["Worker 子进程<br/>agentWorker.cjs<br/>每道题一个"]
            HOOK["suite 钩子<br/>worker.cjs"]
            SUITE[("suites/名字/<br/>dataset.json<br/>evaluator.cjs<br/>llm-judges.cjs")]
            TOOLS["tools/<br/>redact / snapshot-docs / evidence"]
            RUN -->|"spawn"| WRK
            WRK -->|"prepareRun / retrieveFor"| HOOK
            RUN --- SUITE
            HOOK -.->|"同一套代码"| RAG
        end
        WRK -->|"同一个 AgentLoop"| AL
    end

    subgraph DOCKER["Docker (WSL 里的 clankit-langfuse)"]
        LF["Langfuse<br/>Dataset / Experiment / Trace / Score"]
        LAM["Lambda 容器<br/>运行 evaluator.cjs"]
        JUDGE["LLM 判官<br/>Langfuse 按提示词调模型"]
        LF -->|"规则题"| LAM -->|"分数"| LF
        LF -->|"LLM 题"| JUDGE -->|"分数"| LF
    end

    MODEL["模型 API<br/>(Anthropic / OpenAI 兼容 ...)"]

    OBS -->|"OpenTelemetry trace<br/>已脱敏"| LF
    RUN -->|"HTTP API: 题库 / 实验 / 分数"| LF
    RUN -->|"读取"| CFG
    AL -->|"调用"| MODEL
    JUDGE -->|"调用 (只见脱敏后的文档)"| MODEL
```

怎么读这张图:

- **评测和 App 共用同一个 AgentLoop 和同一套检索代码**。评测不是另写一个 Agent,而是用 `withIsolatedAgentLoop` 在隔离目录里跑产品里的真实引擎。所以评测结果反映的是产品行为。
- **App 平时也会上报 Trace**:`runIsolatedAgentLoop.js` 调用 `enableLoopTracing`,只要 `config.json` 里 `langfuse.enabled` 为 true,正常聊天也会产生 `agent.run` Trace。评测 Trace 靠 session(`eval:<suite>/<时间>`)和 user(`clankit-eval`)与真实使用区分。
- **外部工具的原生会话**:评测默认使用不持久化会话。需要手动压缩或停止后续答的题目(X32、X33、X42–X45)必须恢复原生会话,因此按正式聊天方式运行,题目结束后删除本题创建的会话(`driver/nativeSessions.cjs`)。子进程超时被强制结束时无法清理。
- **Agent 在你的电脑上运行,打分在 Docker 里的 Langfuse 运行**。Langfuse 不会替你启动 Agent。
- **判官会把问题、回复、检索到的文档片段发给判官模型的服务商**。所以私有文档必须先脱敏(`tools/redact.cjs`),且 suite 不要提交到 git(见 §8)。

## 3. 组件总览

| 组件 | 是什么 | 在哪里运行 | 谁写的 |
|---|---|---|---|
| **suite** | 一个题库文件夹:`dataset.json` + `evaluator.cjs`,可选 `llm-judges.cjs`、`worker.cjs`、`tools.cjs`、`policies/` | 只是文件 | 你 |
| **Runner** (`runner/run.cjs`) | 总指挥:同步题库、启动实验、等结果、验证、写汇总分数 | 你的电脑(Electron 进程) | 通用 |
| **Worker** (`runner/agentWorker.cjs`) | 做一道题:在隔离沙箱里跑真实 AgentLoop,支持多轮 | 你的电脑(Runner 启动的子进程) | 通用 |
| **suite 钩子** (`suites/<名>/worker.cjs`) | 给 Worker 准备本 suite 特有的东西:知识库、检索、人设、假工具 | 在 Worker 进程里 | 你 |
| **AgentLoop** | ClanKit 真实的 Agent 引擎 | 在 Worker 进程里 | 产品代码 |
| **loopObserver** (`electron/agent/observability/`) | 给 AgentLoop 装探头,自动生成 Trace 节点 | 在 Worker / App 进程里 | 产品代码 |
| **Langfuse** | 存放题库、实验、Trace、分数,并触发评分 | Docker | 现成服务 |
| **Lambda** (`lambda/`) | 运行你的 `evaluator.cjs` 的容器 | Docker,和 Langfuse 同一套 | 现成的运行环境 |
| **LLM 判官** (`llm-judges.cjs`) | 提示词 + 输出定义,由 Langfuse 调模型打分 | Langfuse 触发,模型在服务商那边 | 你 |
| **tools/** | 通用工具:文档脱敏、快照、证据标注校验 | 你的电脑(离线脚本) | 通用 |

## 4. 一次评测的总流程

```mermaid
sequenceDiagram
    autonumber
    actor You as 你(终端)
    participant R as Runner<br/>run.cjs
    participant LF as Langfuse<br/>(API + 存储)
    participant W as Worker 子进程<br/>agentWorker.cjs
    participant A as AgentLoop<br/>+ loopObserver
    participant M as 模型 API
    participant L as Lambda<br/>(evaluator.cjs)
    participant J as LLM 判官

    You->>R: electron run.cjs <suite> [--items q01,q02]
    R->>R: 1. 读 dataset.json / evaluator.cjs / llm-judges.cjs
    opt suite 的 worker.cjs 定义了 prepareSuite
        R->>W: 2b. --prepare:建一次共享数据(例如知识库)
        W-->>R: sharedDataDir
    end
    R->>LF: 3. 同步 Dataset(题目 + 标准答案)
    R->>LF: 4. 创建/更新 Evaluator、判官和各自的 Rule
    R->>LF: 5. 开始 Experiment,创建根节点 experiment-item-run
    loop 每道题(串行)
        R->>W: 启动子进程(带 trace 位置、session、共享目录)
        W->>W: prepareRun:检索 / 人设 / 工具
        loop 每个用户轮次(多轮题可能有多轮)
            W->>A: withIsolatedAgentLoop → run(消息, ragContext)
            loop AgentLoop 的每一步
                A->>M: 调用模型
                M-->>A: 回复(可能要求调工具)
                A-->>LF: GENERATION / TOOL 节点
            end
        end
        W-->>R: result.json(回答、轮次、工具调用、检索结果)
        R->>LF: 把结果作为根节点 output 提交
    end
    Note over LF,J: 以下由 Langfuse 异步完成
    alt 题的 metadata.evaluator = code
        LF->>L: 运行 evaluate(ctx)
        L-->>LF: run_completed / tool_use_correct / decision_correct / ...
    else metadata.evaluator = llm
        LF->>J: 判官提示词 + 变量
        J-->>LF: decision / facts / faithfulness
    end
    loop 每 1.5 秒,最多 90 次
        R->>LF: 查 Trace 树和分数是否已入库
    end
    R->>LF: 7a. 写 0/1 的 decision_correct;把判官分数镜像成统一名字
    R->>LF: 7b. 写整次运行的汇总分(例如 F1)
    R-->>You: 8. 打印分数和链接,写 summary.json
```

## 5. 两条评分路径与统一分数名

同一个题库里,每道题通过 `metadata.evaluator` 选择评分方式。

```mermaid
flowchart LR
    ITEM["一道题的结果<br/>(根节点 output)"] --> SW{"metadata.evaluator"}
    SW -->|"code"| CODE["Lambda 里运行 evaluator.cjs<br/>规则:正则、字符串、工具调用顺序、检索召回"]
    SW -->|"llm"| LLM["LLM 判官 (llm-judges.cjs)<br/>decision 盲标 / facts / faithfulness"]

    CODE --> S1["run_completed<br/>tool_use_correct<br/>decision_correct<br/>facts_covered<br/>retrieval_recall_at_3<br/>retrieval_rr"]
    LLM --> S2["判官分数<br/>名字 = 判官名,Langfuse 决定,不可改"]

    S2 -->|"Runner 镜像 (unifiedScoreName)"| U["decision_correct<br/>facts_covered<br/>faithfulness"]
    S1 --> COL["同一列,可直接求平均<br/>comment 里写明 grader: code / llm"]
    U --> COL
    COL --> RUNSCORE["Runner 汇总:<br/>decision_macro_f1 等<br/>(写在 Experiment 上)"]
```

要点:

- **规则分(code)** 便宜、确定,但只会匹配字符串和结构。适合"工具调用对不对、有没有越权、检索命中没有"。
- **判官分(llm)** 能理解改写,但有随机性,也会错。适合"回复是否忠实于文档、事实是否覆盖"。
- **decision 判官是盲标**:它看不到期望标签,只说出回复做了什么(`ANSWER` / `REFUSE` / `ESCALATE`)。Runner 再和期望标签比较,写成 0/1 分。这样判官不会被答案带偏。
- **统一分数名**:Langfuse 把判官分数命名为判官的名字且不能改,所以 Runner 把数值再写一份到统一名字下(`decision_correct`、`facts_covered`、`faithfulness`),两种评分方式的结果落在同一列。
- 可选分数(`optionalScoreNames`)只在适用的题上出现,不适用的题**不打 0**。
- 判官分数只覆盖 `llm` 题。比如 `faithfulness` 不会出现在 `code` 题上,看平均值时要注意分母。

## 6. Worker 内部:一道题怎么跑(含多轮)

```mermaid
flowchart TB
    START["Worker 启动<br/>临时 appData + 工作区"] --> PREP["suite 钩子 prepareRun<br/>返回 configPatch / prompt / agentPrompts /<br/>ragContext / retrieveFor / tools / output"]
    PREP --> TRACE["初始化 tracing<br/>接上 Runner 传来的 trace 位置和 session"]
    TRACE --> PLAN["turnPlan:<br/>input.history 预置历史<br/>input.prompt + input.turns = 每个用户轮次"]
    PLAN --> T0["轮次 0<br/>用钩子给的 ragContext"]
    T0 --> LOOP0["新建 AgentLoop 运行"]
    LOOP0 --> MORE{"还有后续轮次?"}
    MORE -->|"是"| RET["retrieveFor(本轮用户消息)<br/>和 App 一样只用最后一条用户消息检索"]
    RET --> LOOPN["新建 AgentLoop 运行<br/>带上之前所有轮次的问答"]
    LOOPN --> MORE
    MORE -->|"否 / 超时 / 达到迭代上限"| OUT["result.json"]
    OUT --> FIELDS["response 最后一轮回复<br/>question 判官看到的完整对话<br/>turns 每轮 user / response / retrieval<br/>events 工具调用,带 turn 编号<br/>files 工作区文本文件"]
```

- 每个用户轮次新建一个 AgentLoop,和 App 对每条消息新建 loop 的做法一致。
- 检索只用**最后一条用户消息**(和 App 的 `queryRagContext` 一致)。所以追问"那它多少钱?"这类省略主语的话,检索可能找不到内容。这正是多轮题要测的东西之一。
- 检索指标(`retrieval_recall_at_3`、`retrieval_rr`)只看**最后一轮**的前 3 个结果,而 Agent 实际拿到的是前 5 个。

## 7. 一次运行在 Langfuse 里留下什么

一道题 = 一条 **Trace**,是一棵树:

```
experiment-item-run         ← Langfuse 实验 SDK 创建的根节点
│                              output = Worker 返回的结果(评分代码读的就是它)
│                              scores = Lambda 或判官写回的分数,以及 Runner 补写的分数
└── agent.run  (AGENT)      ← loopObserver 包住 loop.run 创建(多轮题每轮一个)
    ├── llm.request (GENERATION)   第 1 次模型调用(含 token 用量)
    ├── <工具名> (TOOL)            工具调用
    └── llm.request (GENERATION)   第 2 次模型调用
```

Agent 的节点为什么能挂到实验根节点下面?Runner 在启动 Worker 前,把"当前 Trace 位置"通过环境变量
`CLANKIT_EVAL_TRACE_CONTEXT` 传给子进程,Worker 用它作为起点(OpenTelemetry 的上下文传播)。

**Session**:一次实验运行 = 一个 Session(`eval:<suite>/<时间>`),同一次运行里所有题的 Trace 都归在里面,
在 Langfuse 的 Sessions 页面能按"一次考试"查看。runner 用 `propagateAttributes` 在实验调用外层设置,
Worker 是独立进程,所以通过环境变量 `CLANKIT_EVAL_TRACE_ATTRIBUTES` 再设置一次(Trace 上下文传播只带父子关系,不带 session)。
**User**:所有评测 trace 的 userId 固定为 `clankit-eval`(`run.cjs` 的 `EVAL_USER_ID`),在 Langfuse 的 Users 页面里能和真实使用区分开;不要往里放个人信息。
运行结束时会回查 Langfuse,确认 session 和 user 都已存储。
**Tags 和 Version**:每条 Trace 的 tags 是 `eval`、`<suite 名>`,再加上题目 metadata 里的 `category:<类别>` 和 `grader:<code|llm>`;`version` 是这次运行的名字(`<suite>/<开始时间>`)。Langfuse 的分数没有 session,所以 Dashboard 里要按**分数视图的 "Trace Version"** 分组才能得到"每次运行一行",按 Session Id 分组会全部显示成 n/a。Trace 的 tags 取自根节点,所以 runner 是在实验根节点上直接设置的(`applyTraceTags`),只在子进程里设置不会生效。Dashboard 的 Tags 维度是整个 tag 组合,所以"按类别"的行是 类别 × 评分方式 的组合。

**Dataset item id**:`dataset.json` 设 `"readableIds": true` 时,Langfuse 里的 item id 是 `<dataset名>-<题id>`(如 `my-suite-v1-q01`),按序排列;不设则是哈希,列表看起来是乱序。

> AgentLoop 里 Trace 节点是怎么产生的,见 `electron/agent/observability/loopObserver.js`,配置见 `docs/LANGFUSE.md`。
> 没开启 Langfuse 时这些"探头"一个都不会装,Agent 原样运行。

## 8. 数据在各环节的形状(最重要的约定)

```
dataset.json 的一道题                  Worker 返回(= 根节点 output)           evaluator 收到的 ctx
─────────────────────────             ──────────────────────────────         ─────────────────────────────
id: "sum-to-file"                     itemId, outcome                         ctx.observation.input
input.prompt: "写 result.txt..."      response  (最后一轮回复)                  ctx.observation.output  ← 左边这一列
input.files: {…预置文件…}              question  (判官看到的完整对话)            ctx.experiment.itemExpectedOutput
input.history / input.turns (多轮)    turns     (每轮 user/response/retrieval)  = dataset.json 的 expectedOutput
expectedOutput: {…}                   events    (工具调用 + 结果,带 turn)       ctx.experiment.itemMetadata
metadata: {evaluator: "code"|"llm"}   files     (工作区里的文本文件)             = dataset.json 的 metadata
                                      retrieval / contextText (suite 钩子的 output)
                                      error, traceId, durationMs
```

- **Worker 只收集证据,不打分。** 打分永远在 `evaluator.cjs` 或判官里。
- **evaluator 不能读你电脑上的文件**(它在容器里),所以评分需要的东西必须放进 Worker 的返回值里。
- `outcome` 取值:`completed` / `error` / `timeout` / `max_iterations` / `harness_error`(Worker 没跑起来)。
- 发给 Langfuse 的 Trace 内容里,名为 `data` 的字符串字段会被脱敏,所以评分要读的结果别放在 `data` 键下。

### 标准答案怎么写(检索类题库)

- 用**证据片段**(`{doc, span}`)标注"这道题的答案在文档哪里",不要用 chunk 编号。chunk 编号会随分块参数变化,片段不会。
- `tools/evidence.cjs` 用 App 同款分块逻辑(`MAX_CHUNK 1000`、`HARD_CHUNK_CAP 3000`、`OVERLAP 100`)校验每个片段能在文档里找到,且多文档题的片段落在不同 chunk。
- 要证明"文档没写这件事",用 `absentTerms`:这些词在全部文档里都不能出现。
- 检索评分看召回(`retrieval_recall_at_3`)和排名(`retrieval_rr`)。

## 9. 目录结构

```
evals/
  README.md               本文档
  runner/                 通用代码,所有 suite 共用
    run.cjs                 入口 + 总流程(从这里开始读)
    suite.cjs               读取并校验一个题库(分类文件夹)
    sets.cjs                发现各 suite、生成页面用的列表
    datasetSync.cjs         把 dataset.json 上传到 Langfuse
    evaluatorSource.cjs     把 evaluator.cjs 打包成 Langfuse 能存的单个脚本
    managedEvaluation.cjs   在 Langfuse 创建 Evaluator、判官和 Rule;读回分数
    agentWorker.cjs         子进程:在沙箱里跑一道题(含多轮),收集证据
    verify.cjs              轮询 Langfuse,确认 Trace 树和分数都已入库
    runnerUtils.cjs         启动子进程、路径安全检查等小工具
    langfuse-smoke.cjs      选模型的逻辑 + 独立的链路冒烟测试
  tools/                  离线通用工具(不属于任何一个 suite)
    redact.cjs              文档脱敏规则 + 残留扫描
    snapshot-docs.cjs       把源文档脱敏后复制成快照(目标目录必须被 git 忽略)
    evidence.cjs            证据片段校验 + 召回 / 排名计算
  run-suite.cjs           整套跑一个 suite 并更新看板
  dashboard/              看板页面;download.cjs 下载批次,import.cjs 补录历史运行
  suites/
    index.js                看板读取的 suite 列表(自动生成,随代码提交)
    index.local.js          本机 suite 的列表(自动生成,git 忽略)
  suites/<suite>/         一个 suite 一个文件夹,增删 suite 就是增删文件夹
    suite.json              标题、分类、评分维度(看板按它显示)
    <分类>/                 题库,放下面这些文件
    runs/                   每次运行的记录
    data/                   看板快照
    dashboard.cjs           看板怎样解读结果      (可选,默认按 golden 的格式)
  suites/<名字>/          单个题库(不进看板),直接放下面这些文件
    dataset.json            题目 + 标准答案            (必需)
    evaluator.cjs           规则评分代码                (必需)
    llm-judges.cjs          LLM 判官定义                (可选)
    run-evaluator.cjs       整次运行的汇总分,如 F1      (可选)
    worker.cjs              Worker 钩子:知识库、检索、工具  (可选)
    agent-prompt.md         被测 Agent 的系统提示词       (可选)
    tools.cjs               假工具(code 类型)          (可选)
    policies/               知识库文档                   (可选)
  lambda/                 托管评分的运行环境(见 lambda/README.md)
  __tests__/              通用代码的测试
```

现有 suite:

| suite | 用途 |
|---|---|
| `hello` | 最小例子:让 Agent 写文件,规则打分 |
| `support` | 知识库客服:检索 + 回答,规则 + 判官,带 F1 |
| `support-tools` | 给 Agent 假工具(代码工具),检查工具调用 |
| `golden` | 核心回归集,分类 `golden-chat`、`-tools`、`-history`、`-group`、`-agentic`,进看板 |

名字以 `-local` 结尾的 suite 文件夹整个被 git 忽略(含记录和快照),用于私有资料;`suite.json` 里同时写 `"local": true`。

## 10. 怎么运行

```powershell
cd D:\workspace\ClankAI
# 需要 Docker Desktop 已启动,且 http://localhost:3000 能打开
& .\node_modules\electron\dist\electron.exe evals\runner\run.cjs hello
& .\node_modules\electron\dist\electron.exe evals\runner\run.cjs support --items q01,q16   # 只跑几道题
```

- 必须用 Electron 运行(不是 `node`),因为要读 ClanKit 的加密配置。
- 不写 `--provider` 时,用 `config.json` 里的 ChatGPT Plan 答题,模型为 `gpt-6-luna`(`run.cjs` 的 `DEFAULT_EVAL_MODEL`)。写了 `--provider` 就用该 provider 配置的模型,`--model` 可覆盖。
- AI 评分默认用 `gpt-6.1-terra`:由 runner 自己调用(`runner/localJudge.cjs`)再写回 Langfuse,同时关掉 Langfuse 里的判官规则。加 `--judge langfuse` 改用 `llm-judges.cjs` 里配置的判官模型(DeepSeek,按量付费)。
- 用 ChatGPT Plan 跑评测前请关闭 ClanKit,避免两边同时刷新登录;评测占订阅额度。
- `--items id1,id2` 只跑指定题;完整题库仍会上传。
- 这会调用真实模型,产生费用;有 LLM 判官的 suite 还会额外调用判官模型。
- 前提:`config.json` 里 `langfuse.enabled` 为 true,并有 baseUrl / publicKey / secretKey。

运行后终端会打印分数、Trace 链接和实验链接,并写入 `summary.json`(路径会打印)。
每次运行的临时目录里,每道题有 `result.json` 和 worker 日志;**这些目录在系统临时文件夹里,会被清理,要长期保留的请自己复制**。

## 11. 新增一个题库

1. 新建 `evals/suites/<名字>/`(小写字母、数字、连字符)。
2. 写 `dataset.json`:
   ```json
   {
     "name": "my-suite-v1",
     "version": 1,
     "language": "en",
     "readableIds": true,
     "items": [
       { "id": "case-1",
         "input": { "prompt": "给 Agent 的任务", "files": { "data.csv": "预置文件内容" } },
         "expectedOutput": { "任意": "你的标准答案" },
         "metadata": { "evaluator": "code" } }
     ]
   }
   ```
   多轮题:`input.history` 是预置的历史消息,`input.prompt` 是第一个用户消息,`input.turns` 是后续用户消息。
3. 写 `evaluator.cjs`:导出 `scoreNames`(每题都有的分数)、可选的 `optionalScoreNames`(只在部分题出现的分数)、可选的 `codeItemScoreNames`(只给 `code` 题打的分数),以及 `evaluate(ctx)`。参考 `suites/hello/evaluator.cjs`。
4. 运行 `run.cjs <名字>`。不需要改 runner。
5. (可选)**Worker 钩子** `worker.cjs`:`prepareSuite` 只跑一次,建共享数据(如知识库),返回 `{ sharedDataDir }`;`prepareRun` 每题运行,返回:
   - `configPatch`:覆盖配置(如 `excludedToolNames`、`mode`)
   - `prompt` / `agentPrompts`:用户消息与系统提示词
   - `ragContext` / `retrieveFor(text)`:第一轮和后续轮的检索结果
   - `tools`:用户工具(tools.json 格式,例如 `type: 'code'` 的 JavaScript 工具),并用 `configPatch.sandboxConfig.sandboxAllowList` 放行 `code_<id>`
   - `allowAnyTool`:记录任何工具调用而不是越界就报错;其他权限请求仍会让评测报错终止
   - `output`:合并进根节点 output 的额外证据(如检索结果)

   完整例子:`suites/support/`(知识库 + 检索)、`suites/support-tools/`(两个假工具:查订单、退款)。代码工具是无状态的,"退款有没有执行"只能从记录下来的工具调用判断。
6. (可选)**LLM 判官** `llm-judges.cjs`:导出 `judges`。每个判官有 `key`、`name`、`scoreName`、`prompt`、`variableMapping`、`outputDefinition`、`modelConfig`,可选 `unifiedScoreName`。Runner 每次运行都会把它同步到 Langfuse(内容不同就更新成新版本)。只对 `metadata.evaluator = "llm"` 的题生效。
7. (可选)**整次运行的汇总分** `run-evaluator.cjs`:导出 `buildRunScores(pairs)`(见 `suites/support/`)。

### 私有 / 敏感题库

如果知识库文档含敏感内容:

- 先用 `tools/snapshot-docs.cjs` 脱敏并复制成快照。它拒绝写入没被 git 忽略的目录,有残留就以退出码 1 失败。
- 把整个 suite 目录加进 `.gitignore`,不要提交。
- 记住判官和被测 Agent 都会把文档片段发给模型服务商,脱敏是必须的,不是可选的。
- 脱敏规则是启发式的,**不能保证**没有漏网内容。发给服务商之前自己抽查快照。

## 12. 版本、人工标注与汇总指标

- **题库版本**:`dataset.json` 里的 `version` 加 git 历史。题目有不兼容改动(题意、标准答案变了)时,**换一个新的 dataset 名字**(`my-suite-v2`),不要原地覆盖。runner 会拒绝题目数量与 Langfuse 不一致的覆盖。
- **Agent 版本**:不放在 suite 里。runner 每次运行自动把 git commit、未提交改动的哈希、模型、provider 记录到实验 metadata,用于对比两次运行。
- **评分口径版本**:实验 metadata 里还有 `evaluatorVersion` 和 `judgeVersions`(各判官的版本)。这些变了,两次运行的分数就不可直接比较(例如改了召回的 K),画趋势图时要在这里断开。
- **整次运行的汇总指标(已实现)**:Precision / Recall / F1 这类指标要所有题的结果,不能在单题 evaluator 里算。suite 里的 `run-evaluator.cjs` 导出 `buildRunScores`,Runner 在所有单题分数到齐后计算,写成实验级分数。托管打分是异步的,所以汇总只能在 Runner 端做,不能在 Lambda 里做。
- **人工标注(约定,尚未实现)**:用 Langfuse 的 Annotation Queue,把 Trace 放进队列,人在网页上打分;人工分数和机器分数一样挂在 Trace 上。需要时在 suite 里加可选的 `rubric.json`。
- **单次运行不是结论**:LLM 输出有随机性。要比较两个版本,需要重复运行,不能拿一次分数的差距下结论。

## 13. 沙箱与安全

Worker 对 Agent 做了这些限制(`agentWorker.cjs`):

- 使用临时的 appData 目录,不碰你真实的聊天记录和记忆。
- 默认只给 `file_operation` 工具,并且只允许操作工作区内的绝对路径;越界会直接报错终止。suite 钩子可以用 `allowAnyTool` 放宽为"只记录",并通过 `excludedToolNames` 收窄可用工具。
- 文件写入类操作在沙箱内自动批准,不会卡在等人确认。
- 代码工具(`code_<id>`)在 worker 线程里的 `vm` 沙箱运行,只做纯计算;出现任何没放行的权限请求,评测直接报错终止。
- 凭据只在内存里使用,**不会写回 `config.json`**。
- 发给 Langfuse 的 Trace 数据会脱敏 API Key,过长内容会被截断(`loopObserver.sanitize`)。**任务内容本身会被记录**,所以评测数据要用可以存进本地 Langfuse 的内容。

## 14. 常见问题

| 现象 | 原因与处理 |
|---|---|
| `Eval failed: Waiting for unique managed scores: ...` | 评分没产生。先看 `docker logs clankit-langfuse-langfuse-worker-1`。如果有 `ENOTFOUND code-eval-invoke`,说明桥接容器没在运行:`docker start clankit-langfuse-code-eval-invoke-1`。Docker Desktop 重启后这个容器偶尔会因为文件挂载没就绪而启动失败 |
| LLM 题的判官分数一直等不到 | 判官在 Langfuse 里调模型。检查判官的 `modelConfig`(provider / model)在 Langfuse 里是否可用,以及 langfuse worker 日志 |
| Agent 的 outcome 是 `error`,`result.json` 里是 `404 Model not exist` | 选中的模型名对该 provider 无效。用 `--provider` 和 `--model` 显式指定 |
| `Tracing could not start` / `Langfuse is not enabled` | `config.json` 的 `langfuse` 配置缺失或 `enabled` 不是 true |
| 改了 `evaluator.cjs` 但分数没变化 | Langfuse 里保存了 evaluator 的副本。Runner 发现内容不同时会更新成新版本并打印说明;若仍不对,到 Langfuse 网页确认当前版本 |
| 改了 `llm-judges.cjs` 但判官行为没变 | 同上,运行时会打印 `updated from llm-judges.cjs`。已经跑完的旧分数不会重算 |
| 想看 Worker 的详细日志 | 运行结束时打印了 Run directory,里面每道题有 `worker.stdout.log`、`worker.stderr.log`、`result.json` |
| 判官分数和规则分数的平均对不上 | 分母不同:`faithfulness` 只有 `llm` 题;规则分数的 comment 里有 `grader: code`,判官镜像的有 `grader: llm` |

## 15. 测试

```powershell
npx vitest run evals/__tests__
node --test evals/lambda/invoke-bridge.test.mjs
```

`evals/lambda/invoke-bridge.test.mjs` 是 `node:test` 格式,vitest 加载不了,所以要单独用 `node --test` 运行;
如果你用 `npm test -- evals/` 一起跑,会看到这个文件加载失败,这是已知情况,不是新问题。

单元测试覆盖:suite 校验、evaluator 打包后的行为、Langfuse evaluator / 判官 / rule 的创建与读分、Trace 树校验、统一分数名镜像、多轮消息拼装、证据校验、文档脱敏与快照。
真实链路(Agent + Langfuse + Lambda + 判官)用 `run.cjs hello` 或 `run.cjs support` 验证。
suite 自己的测试放在 `suites/<名>/__tests__/`。

## 应用驱动题库(golden-*)

`dataset.json` 设置 `"driver": "app"` 时,题目走应用真实的 `agent:send-message` 流程:
隔离数据目录、凭据只在内存、不提供运行命令与联网工具、任何权限请求都被拒绝。

```powershell
& .\node_modules\electron\dist\electron.exe evals\runner\run.cjs golden-chat --provider <ID> --model <MODEL>
```

- 评分:`evals/golden/evaluator-core.cjs`,每道题在 `expectedOutput.checks` 里按维度声明检查。
- 历史记录:`evals/suites/golden/runs/`(提交到版本库,只含分数和用量)。
- 实际请求:`evals/results/runs/<时间>/`(不提交)。
- 尚不支持:界面端结果归并、工具模型调用(摘要、压缩、群聊分派)的用量统计。
- 题库:`golden-chat`、`golden-tools`、`golden-history`、`golden-group`、`golden-agentic`。
- 外部数字人题库 `golden-external` 通过真实的聊天 IPC 路由运行 Claude Code、Codex 和内置数字人的单聊与群聊，覆盖角色、历史、续接、已分配工具、MCP、知识库、技能隔离与关闭开关。`scenario.agents[].runtime` 可设为 `codex`、`claude_code` 或 `internal`（默认）。本机必须配置并登录对应的外部 provider。
- 外部场景默认关闭原生 Skills 和 MCP，使用测试数据及独立工作目录；外部程序的原生工具并不受内置 FileTool 的路径拦截保护，运行前需在受控环境核对工具权限。外部模型请求不经过内置 AgentLoop，现有 trace 不含完整的外部模型请求，题目以回复、事件和本地假服务调用为证据。
- 外部工具的桥接调用由 worker 记录 `bridge:<工具名>`；`scenario.historyIndex` 可预置指定数字人的合成历史索引。混合群聊里的内置请求用量只是部分用量，报告将总 token 数记为未知，不把部分数据当作总数。
- 外部成员的 `{ "compact": true }` 步骤调用实际的 `external:compact`，记录适配器是否报告压缩、原生会话和投递账本是否保持；`stopAfterText` 在收到首段文字后请求停止，后续回合记录未确认与重试事件。桥接工具关闭题同时检查工具是否被提供和是否被调用。X32–X43 覆盖手动压缩、无会话、工具开关、语言切换、长历史摘要和中断重试；这些新题尚未经过真实模型验收。
- MCP 指纹跨进程稳定性由本地自动化测试覆盖；自动压缩和完整 Electron 进程重启后的端到端行为不由上述新题证明。新增题目会改变题集，比较不同批次前应确认题目与评分规则一致。
- X44–X47 补充内置成员与 Claude Code / Codex 混合群聊：分别检查群聊压缩后的续接，以及内置成员使用工具时外部成员的工具开关隔离。这些题目也尚未经过真实模型验收。
- X48 同时包含内置成员、Codex 和 Claude Code，检查三方顺序交接和外部工具隔离；运行时需要两个外部 provider 均已配置。
- 新题编写完成不代表验收通过；需先启动 Langfuse 并进行真实运行，逐题核实分数。默认 LLM 评委通过 ClanKit 已登录的 ChatGPT Plan 调用，不使用 Claude Code；只有显式指定 `--judge langfuse` 才改为 Langfuse 配置的判官。

### 场景字段(`input.scenario`)

| 字段 | 含义 |
|---|---|
| `agents`、`chat` | 代理配置;`chat.type` 为 `single` 或 `group`,`chat.mode` 为 `chat` 或 `productivity` |
| `userTurns` | 多轮:字符串、`{text, attachments}`,或轮次之间的动作:`{compact: true}`(手动压缩)、`{setMode}`(切换聊天模式)、`{awaitMemory: true}`(等记忆提取完成)、`{newChat: {agentId}}`(同一用户开新聊天)、`{deleteMessage: {role, content}}`(删除唯一匹配的消息);消息可带 `stopAfterTool: {name, count}`,在指定工具结果后调用停止 |
| `history`、`filler` | 预置历史;`filler` 生成确定性的闲聊,用来挤满历史容量 |
| `replyBanks` | 导入聊天样本:`{agentId, agentName, pairs: [{trigger, reply}]}`;通过真实 ReplyBank 和本地 embedding 建索引,模型不可用时直接报错 |
| `contextWindow` | 缩小模型上下文窗口 |
| `skills`、`tools` | 技能;本机模拟的 HTTP 工具(`rules` 按请求内容返回不同结果) |
| `mcpServers` | 本机模拟的 MCP 服务,调用记入 `fakeCalls`;调用需要在 `allow` 里放行,如 `mcp:mcp_<服务 id 前 8 位>_*` |
| `knowledge` | 用应用自己的流程建立的知识库(`documents: [{name, text}]`),代理用 `requiredKnowledgeBaseIds` 引用 |
| `legacyChat` | 按首个版本的数据库结构写入的旧聊天,由应用升级后作为历史读出 |
| `userPersona`、`config`、`allow` | 用户画像、配置覆盖、相当于用户在权限框里点同意的操作 |

`{{WORKSPACE}}` 会换成本题的工作目录;文件工具只能访问该目录;未列入 `allow` 的权限请求自动拒绝。

`golden-entrypoints` 覆盖即时通讯路由、定时任务执行、外部入口的用户画像隔离,以及 AI Doc Wiki 生成和图谱关联。定时任务直接触发生产执行路径,不等待真实 cron 时间。图谱固定检查放在离线测试中,不计入 golden 通过率。AI Doc Wiki 使用实际配置的模型,缺少可用提供商时会报告失败。

### 评分

每题按维度打 0/1:代码检查写在 `expectedOutput.checks`,LLM 评委由 `metadata.judge_<维度>` 开启
(评分标准写在 `expectedOutput.criteria`)。同一维度两者都有时,两者都过才算过。运行未完成或回复为空记 0。

### 整套基线与对比

T04(在 `golden-tools`)要求模型在一次回复里同时调用两个工具:检查长短两条结果是否一起回到同一个请求,以及下一轮能否答出短结果。判分读取 OpenAI 格式的请求记录(ChatGPT Plan 使用此格式)。

P17(在 `golden-agentic`)是长任务:14 个分片的编号只能逐个读到,每个附一段约 6000 字符的日志,上下文按 32000 token(常见小模型的大小)设置,读到后段时较早的工具结果会被应用裁短。“上下文压力”只认后续请求里确实出现的摘要笔记或裁剪标记,应用发出的压缩提示不算。

单题需要更长时间时,在题目上写 `budgets`(`agentTimeoutMs`、`workerTimeoutMs`),覆盖题库的默认值。

P03 需要正在运行的 Docker 和本机已有的 `node:22-alpine` 镜像;评测不会自动拉取镜像。它只开放无参数的测试工具,不开放 shell。候选文件的副本在无网络、只读、非 root、资源受限的容器中运行,随机输入的结果由宿主机独立核对;评测结束后还会重新运行一次。运行前会检查依赖,不可用时报告评测环境错误。

新题及其评分在真实运行并复核前只能算已编写,不能当作应用已通过的证据。固定模型与评分版本后录制新基线;单次分数波动较大,比较时建议各版本独立运行三次并逐题查看不一致的 trace。题目或判分改变后,只比较定义相同的共同题;缺少新基线的题不作提升或退步判断。

验收先检查所有关键题,并逐项解释相对基线的退步;已知缺口须以实际证据确认,修复后转入回归。分组和维度分别报告,不要用一个总分代替 agentic、对话和入口表现。模型判官须经约 30 条人工标注、达到至少 90% 一致率后才用于门槛;在此之前判官结果仅供参考。当前回答与判官默认使用同一模型,其结果并非独立评审。

先启动本机 Langfuse,再跑整套(跑完自动把结果下载进 `evals/suites/golden/data/`):

```bash
node evals/run-suite.cjs golden after-fix
node evals/tools/report.cjs baseline
node evals/tools/report.cjs after-fix baseline   # 与基线对比
```

### 静态看板

`evals/dashboard/index.html` 双击即可打开(英文界面,题目内容保留原文),随代码提交。页面顶部的 Suite 下拉框切换 suite(也可用 `index.html?suite=<id>`)。`run-suite.cjs` 跑完会自动追加快照;单独补下载(可一次多个批次)用:

```bash
./node_modules/electron/dist/electron.exe evals/dashboard/download.cjs golden after-fix
# 发布到官网和 GitHub 首页: 生成精简版面板 (不含完整模型请求), 更新两份 README 和趋势图
node evals/publish/build.cjs --site <clankit-website 仓库路径>
# 早期没有运行记录的实验:先从 Langfuse 补录,再按打印出的批次名下载
./node_modules/electron/dist/electron.exe evals/dashboard/import.cjs <suite>
```

- 趋势图占一整行,可选时间区间(24 小时、7/30/90 天、全部、自定义起止日期),分类按数据自动列出,新增分类只改 `suite.json`。
- 每次运行记录模型、代码判分版本、评委版本和每道题的指纹。题目或评分规则版本不一致时,趋势线断开并写明原因,指标变化不再标好坏;只换回答模型或评委模型时照常连线、比较。
- “Changes since the previous experiment” 列出退步和修复的题;题目或评分改过的题不参与比较。“Known gaps” 按实验对照已知缺口题。顶部指标条的耗时和 token 同时给出中位数和 P95。
- 单题补跑合并: 先提交代码, 用新批次名和同一回答模型只跑需要的题 (`CLANKIT_EVAL_BATCH=after-fix-rerun ... run.cjs golden-chat --items C05`), 再执行 `download.cjs golden after-fix-rerun --base after-fix`. 面板显示基线批次的结果, 补跑的题替换原结果并标 "rerun"; 同一题跑多次时只要一次没过就记为不过; 回答模型, 评委或题库版本与基线不同, 或补跑来自多个提交时拒绝下载. 基线可以是全量批次, 也可以是之前的补跑批次 (逐层叠加). 基线批次和它的快照不变. 版本之间的对比仍以全量结果为准.
- Scorecard 表列出通过率和各维度的通过题数;对比 2~3 个实验时这些行并入 Experiment comparison 表,差值以最早的实验为参照。
- “Fixed prompt per request” 是每次请求里系统提示加工具定义的字符数(逐题取中位数);“Input read from cache” 是整批输入 token 中来自缓存的比例。
- 页面上方依次是实验信息、指标条、趋势图与维度分布,中间是实验列表、题目结果和题目详情;退步和已知缺口在页面下方。
- 实验下拉框或实验列表里勾选 2~3 个实验进入对比视图:汇总指标(以所选最早的实验为参照)、分套与分维度通过率、逐题并排结果,可只看结果有变化的题。
- 该 suite 的 `runs/` 记录决定哪些运行属于某个批次;题目、回复、分数、扣分理由、耗时和完整 trace(系统提示、消息、工具定义、调用参数和结果)从 Langfuse 下载。相同文本在一个快照里只存一份。
- Overview 里的 Expected output 按维度列出这道题的期望:程序检查规则,以及 LLM judge 的评审标准。
- 题目详情有三个标签:Overview、Conversation(该题的对话过程)、Model trace(逐层查看每个观测的输入、输出和元数据);Expand 可放大查看。元数据里的电脑名、用户名等信息不下载,用户目录会替换为 `<home>`。
- 每次下载在 `evals/suites/golden/data/` 新增一个带时间戳的文件,不改旧文件;只有 `suites/index.js`(本机 suite 为 `index.local.js`)重写。同一批次下载两次时页面取较新的一份。
- 一个快照只含一个 suite。用户目录写成 `<home>`;快照含系统提示和模型请求全文,发现已配置的密钥时不写文件;要提交的 suite 还会拒绝 git 用户名/邮箱和电脑名。每批约 4.5 MB。
- 页面上的 Langfuse 链接只在跑评测的本机可用。

## 计划中的评测:skill 加载方式

当前 `load_skill` 每次调用都会重新返回 skill 全文(`agentLoop.js` 三处分支,不去重),提示里还要求"匹配就必须先调用"。
计划改为"只加载一次,已加载则不再返回全文;不存在/丢失(如上下文压缩后)再加载",并用一个评测 suite 对比改动前后。

可直接用的埋点数据(`loopObserver.js`):
- TOOL 节点名 `skill:<id>`,`metadata.skillId` / `metadata.reason`
- agent 根节点 `metadata.skillsAvailable` / `skillsLoaded` / `skillCallCount` / `skillsPreloaded`
- 重复加载次数 = `skillCallCount` - `skillsLoaded` 去重后的数量

评测要点:同一任务多轮触发同一 skill,断言重复加载次数、最终任务正确性、token 用量(基线 vs 改动后)。
注意:当前 worker 的 `enabledSkills` 传的是空数组,suite 需要先支持注入 skill。
