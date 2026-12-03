/**
 * Worker for `driver: "app"` suites: runs ONE dataset item through the production send path inside a
 * throw-away data folder. It records evidence and does not grade anything.
 *
 * Credentials stay in memory (see driver/secretOverlay.cjs).
 */
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')
const { EXCLUDED_TOOLS, runScenario, stepLabel } = require('../driver/appDriver.cjs')
const { overlayConfigSecrets, stripSecrets } = require('../driver/secretOverlay.cjs')
const { registerAgentHandlers } = require('../driver/ipcHarness.cjs')
const { fillerMessages, expandPlaceholders, startFakeTools, guardFileAccess, buildJudgeContext, findRequestIssues, imageRequestAgents, hasPrunedToolResult, toolResultGroups } = require('../driver/fixtures.cjs')
const { startFakeMcp } = require('../driver/fakeMcp.cjs')
const { observeExternalTools } = require('../driver/externalEvidence.cjs')
const { needsNativeResume, trackNativeSessions, deleteNativeSessions } = require('../driver/nativeSessions.cjs')
const { runCodeRepairTests, checkCodeRepairAvailable } = require('../driver/codeRepairSandbox.cjs')
const { writeLegacyChat } = require('../driver/legacyChat.cjs')
const { waitForMemory } = require('../driver/memoryWait.cjs')
const { buildReplyBanks, replyExampleCounts } = require('../driver/replyBankFixture.cjs')
const { initKnowledgeStores, buildKnowledgeBases } = require('../driver/knowledgeFixture.cjs')
const { runIm, runSchedule, runAiDoc } = require('../driver/entrypoints.cjs')
const { prepareWorkspace } = require('./runnerUtils.cjs')
const { itemBudgets } = require('./suite.cjs')
const { snapshotWorkspace } = require('./agentWorker.cjs')

const SETTLE_TIMEOUT_MS = 10000

/** The config.json of the isolated run. Never contains secrets. */
function buildEvalConfig({ suite, provider, additionalProviders = [], model, work, dataDir, langfuse, traceAttributes, overrides = {}, nativeResume = false }) {
  const runDirectory = path.dirname(work)
  return stripSecrets({
    language: suite.dataset.language || 'en',
    providers: [{ ...provider, model: provider.model || model }, ...additionalProviders],
    defaultProvider: provider.id || provider.type,
    utilityModel: { provider: provider.type, model },
    sandboxConfig: { defaultMode: 'sandbox', sandboxAllowList: [], dangerBlockList: [] },
    excludedToolNames: EXCLUDED_TOOLS,
    artifactPath: work,
    DoCPath: path.join(runDirectory, 'aidoc'),
    skillsPath: path.join(dataDir, 'skills'),
    langfuse,
    traceAttributes,
    _scenario: `eval-${suite.name}`,
    // Per-item settings, e.g. another app language or a global prompt.
    ...overrides,
    // Without this the app saves native sessions as in a normal chat; see driver/nativeSessions.cjs.
    ...(nativeResume ? {} : { _externalSessionPurpose: 'evaluation' }),
  })
}

/** Resolve each fixture's runtime without silently changing every member to the answer provider. */
function scenarioProviders(agents, originalConfig, answerProvider, model) {
  const additional = []
  const configured = (originalConfig.providers || [])
  const resolved = agents.map(agent => {
    const { runtime, ...fixture } = agent
    if (!runtime || runtime === 'internal') return { ...fixture, providerId: answerProvider.id || answerProvider.type, modelId: model }
    if (!['codex', 'claude_code'].includes(runtime)) throw new Error(`Unsupported eval runtime: ${runtime}`)
    const provider = configured.find(entry => entry.type === runtime && entry.enabled !== false && entry.isActive !== false)
    if (!provider) throw new Error(`Configure the ${runtime} provider before running this eval`)
    if (!additional.some(entry => entry.id === provider.id)) additional.push(provider)
    return { ...fixture, providerId: provider.id, modelId: fixture.modelId || null,
      externalOptions: { useNativeMcp: false, useNativeSkills: false, ...fixture.externalOptions } }
  })
  return { agents: resolved, additionalProviders: additional }
}

const textLength = value => {
  if (!value) return 0
  if (typeof value === 'string') return value.length
  if (Array.isArray(value)) return value.reduce((sum, part) => sum + textLength(part.text ?? part.content), 0)
  return textLength(value.text ?? value.parts)
}

function systemLength(input = {}) {
  const system = input.system ?? input.config?.systemInstruction
  if (system) return textLength(system)
  return textLength((input.messages || []).filter(m => m.role === 'system' || m.role === 'developer').map(m => ({ content: m.content })))
}

/** Totals over the captured model requests. A total is null when any request lacks the number. */
function summarizeRequests(records, hasUntraced = false) {
  const total = read => {
    const values = records.map(read)
    return values.length && values.every(Number.isFinite) ? values.reduce((a, b) => a + b, 0) : null
  }
  return {
    calls: records.length,
    inputTokens: hasUntraced ? null : total(r => r.usage?.input),
    outputTokens: hasUntraced ? null : total(r => r.usage?.output),
    cacheReadTokens: hasUntraced ? null : total(r => r.cachedInput),
    cacheWriteTokens: hasUntraced ? null : total(r => r.usage?.cache_creation_input_tokens),
    systemChars: total(r => systemLength(r.input)),
    toolsChars: total(r => JSON.stringify(r.input?.tools ?? r.input?.config?.tools ?? []).length),
    durationMs: total(r => r.durationMs),
  }
}

function assertInside(root, target) {
  const relative = path.relative(root, target)
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`Refusing to run: ${target} is outside the run directory`)
}

async function waitFor(condition, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (!condition() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100))
}

/**
 * The ChatGPT sign-in stays in the real data folder and is refreshed there by the app's own code, so a rotated
 * token is never lost with the throw-away folder. Only reading access is exposed: nothing here can sign out.
 */
function useRealChatgptSignIn(dataDir) {
  const chatgpt = require('../../electron/lib/chatgptAuth')
  const file = path.join(dataDir, 'chatgpt-auth.json')
  const { getAccess, getStatus } = chatgpt.createChatgptAuth({ file: () => file, crypto: require('../../electron/lib/safeStorageHelper') })
  chatgpt.getChatgptAuth = () => ({ getAccess, getStatus })
}

async function runAppWorker({ app, originalConfig, provider, model, suite, item, directory }) {
  const started = Date.now()
  const codeRepair = suite.name === 'golden-agentic' && item.id === 'P03'
  if (codeRepair) {
    const ready = await checkCodeRepairAvailable()
    if (!ready.available) throw new Error(`P03 prerequisite unavailable: ${ready.error}`)
  }
  const ds = require('../../electron/lib/dataStore')
  if (provider.type === 'openai_chatgpt') useRealChatgptSignIn(ds.paths().DATA_DIR)
  // Point the app at a throw-away data folder so the eval never touches real chats or memory.
  app.setPath('appData', path.join(directory, 'appdata'))
  const paths = ds.init()
  assertInside(directory, paths.DATA_DIR)

  const work = path.join(directory, 'work')
  fs.mkdirSync(work, { recursive: true })
  const traceAttributes = JSON.parse(process.env.CLANKIT_EVAL_TRACE_ATTRIBUTES || '{}')
  const input = expandPlaceholders(item.input, { WORKSPACE: work })
  const contextWindow = input.scenario?.contextWindow || provider.modelSettings?.[model]?.contextWindow
  // A small window is how history items reach trimming without a very long, expensive chat.
  const evalProvider = contextWindow
    ? { ...provider, modelSettings: { ...provider.modelSettings, [model]: { ...provider.modelSettings?.[model], contextWindow } } }
    : provider
  const fixtureProviders = scenarioProviders(input.scenario?.agents || [], originalConfig, evalProvider, model)
  const restoreConfig = overlayConfigSecrets(ds, { providers: [evalProvider, ...fixtureProviders.additionalProviders], langfuse: originalConfig.langfuse })
  const config = buildEvalConfig({ suite, provider: evalProvider, additionalProviders: fixtureProviders.additionalProviders, model, work, dataDir: paths.DATA_DIR, langfuse: originalConfig.langfuse, traceAttributes, overrides: input.scenario?.config, nativeResume: needsNativeResume(input.scenario) })
  ds.writeJSON(paths.CONFIG_FILE, config)

  require('../../electron/lib/builtinSkills').ensureBuiltinSkills(config.skillsPath, config.language)
  const fake = await startFakeTools(input.scenario?.tools)
  const bridgeExposures = []
  const restoreExternalTools = observeExternalTools([
    [require('../../electron/agent/external/assignedTools'), 'buildAssignedTools'],
    [require('../../electron/agent/external/skillTools'), 'buildSkillTools'],
  ], fake.calls, bridgeExposures)
  const handlers = codeRepair ? {
    'code-rep/run_tests': async args => {
      if (Object.keys(args).length) return { content: [{ type: 'text', text: 'This test takes no arguments.' }], isError: true }
      const result = await runCodeRepairTests({ workspace: work })
      return { content: [{ type: 'text', text: result.error || result.output }], isError: !result.passed }
    },
  } : {}
  const fakeMcp = await startFakeMcp(input.scenario?.mcpServers, fake.calls, handlers)
  ds.writeJSON(paths.MCP_SERVERS_FILE, fakeMcp.servers)
  ds.writeJSON(paths.TOOLS_FILE, fake.tools)
  initKnowledgeStores(paths)
  ds.writeJSON(paths.KNOWLEDGE_FILE, await buildKnowledgeBases({ definitions: input.scenario?.knowledge, paths }))

  const scenario = {
    ...input.scenario,
    userTurns: input.scenario?.userTurns || [input.prompt],
    history: [...(input.scenario?.history || []), ...(input.scenario?.filler ? fillerMessages(input.scenario.filler) : [])],
  }
  const providerId = provider.id || provider.type
  const agentStore = require('../../electron/agent/AgentStore').getInstance(paths.DATA_DIR)
  // Built-in agents the store ships with are not "created by the run".
  const seededIds = new Set(agentStore.getAll().map(agent => agent.id))
  for (const agent of fixtureProviders.agents) agentStore.saveAgent({ ...agent, type: 'system' })
  if (scenario.replyBanks?.length) {
    await buildReplyBanks({ definitions: scenario.replyBanks, replyBank: require('../../electron/memory/ReplyBank').getInstance(paths.AGENT_MEMORY_DIR) })
  }
  // The user profile the app would describe to agents ("about the user").
  if (scenario.userPersona) agentStore.saveAgent({ ...scenario.userPersona, id: 'eval-user', type: 'user', isDefault: true })
  const chatStore = require('../../electron/chat/ChatStore').getInstance(paths.DATA_DIR)
  const mode = scenario.chat.mode || 'chat'
  const chat = {
    id: `eval-${suite.name}-${item.id}-${Date.now()}`,
    title: `${suite.name} ${item.id}`,
    mode,
    workingPath: mode === 'productivity' || fixtureProviders.additionalProviders.length ? work : null,
    systemAgentId: scenario.chat.agentIds[0],
    ...(scenario.chat.type === 'group' ? { groupAgentIds: scenario.chat.agentIds } : {}),
    // What the user would approve in the permission dialog; everything else is rejected.
    chatAllowList: (scenario.allow || []).map((pattern, index) => ({ id: `eval-allow-${index}`, pattern, description: 'eval item' })),
    createdAt: Date.now(),
  }
  // An old chat is on disk before the store first opens the database, so the app has to upgrade it.
  const legacy = scenario.legacyChat
  if (legacy) {
    writeLegacyChat(require('better-sqlite3'), path.join(paths.DATA_DIR, 'chats.db'), { id: chat.id, title: chat.title, agentId: chat.systemAgentId }, legacy.messages)
  }
  chatStore.saveChatMeta(chat)
  if (scenario.historyIndex?.length) {
    const index = new (require('../../electron/memory/HistoryIndex').HistoryIndex)(paths.AGENT_MEMORY_DIR)
    for (const entry of scenario.historyIndex) index.indexChat(`eval-archive-${entry.agentId}`, entry.messages, entry.agentId)
  }
  const stored = legacy ? chatStore.getMessages(chat.id) : undefined
  prepareWorkspace({ input }, work)
  // Relative paths from the model resolve inside the working folder, and nothing outside it can be touched.
  process.chdir(work)
  const refused = []
  guardFileAccess(require('../../electron/agent/tools/FileTool').FileTool, work, target => refused.push(`outside:${target}`))

  // No desktop notifications from an eval run.
  const notifier = require('../../electron/lib/notifier')
  for (const name of ['sendNotification', 'notifyChatComplete', 'notifyPermissionRequest', 'notifyTaskComplete']) notifier[name] = async () => {}

  const tracing = require('../../electron/agent/observability/tracing')
  if (!tracing.initializeTracing(originalConfig.langfuse)) throw new Error('Tracing initialization failed; is langfuse.enabled true in config.json?')
  const requests = []
  tracing.setGenerationSink(record => requests.push(record), { requestUsage: true })

  const { context, propagation } = require('@opentelemetry/api')
  const { propagateAttributes } = require('@langfuse/tracing')
  const { sanitize } = require('../../electron/agent/observability/loopObserver')
  const secrets = [provider.apiKey, ...fixtureProviders.additionalProviders.map(entry => entry.apiKey), originalConfig.langfuse?.secretKey]
  const nativeSessions = trackNativeSessions(require('../../electron/ipc/externalTurn').deps)
  let result
  let opened = 0
  try {
    const agentModule = require('../../electron/ipc/agent')
    const ipc = registerAgentHandlers({ ipcMain: require('electron').ipcMain, agentModule })
    const builders = await import(pathToFileURL(path.join(__dirname, '../../src/utils/chatSendPayload.mjs')).href)
    const { applyProviderCredsToConfig } = require('../../electron/ipc/agentRuntimeUtils')
    // The renderer builds this config from its own settings before a manual compaction.
    const compactConfig = () => {
      const cfg = { ...ds.readJSON(paths.CONFIG_FILE, {}) }
      applyProviderCredsToConfig(cfg, providerId)
      cfg.customModel = model
      if (contextWindow) cfg.modelContextWindow = contextWindow
      cfg.chatId = chat.id
      return cfg
    }
    const carrier = JSON.parse(process.env.CLANKIT_EVAL_TRACE_CONTEXT || '{}')
    const drive = () => {
      if (scenario.entrypoint === 'im') return runIm({ router: require('../../electron/im-bridge/message-router'), chatStore, chat, prompt: input.prompt })
      if (scenario.entrypoint === 'schedule') return runSchedule({ scheduler: require('../../electron/task-scheduler'), store: require('../../electron/agent/TaskStore').getInstance(paths.DATA_DIR), chat, prompt: input.prompt })
      if (scenario.entrypoint === 'aidoc') {
        const handlers = new Map()
        require('../../electron/ipc/aidoc').registerHandlers({ handle: (name, handler) => handlers.set(name, handler) }, ds)
        const sender = { isDestroyed: () => false, send: () => {}, once: () => {}, removeListener: () => {} }
        return runAiDoc({ ipc: (name, options) => handlers.get(name)({ sender }, options), root: config.DoCPath, files: scenario.aidocSources || {}, prompt: input.prompt })
      }
      return runScenario({
      invoke: ipc.invoke,
      builders,
      scenario,
      chat,
      timeoutMs: itemBudgets(suite, item).agentTimeoutMs,
      modelContextWindows: contextWindow ? { [model]: contextWindow } : {},
      chatgptContextWindows: contextWindow ? { [providerId]: { [model]: contextWindow } } : {},
      onTurnSaved: (messages, chatId) => chatStore.appendMessages(chatId, messages),
      onMessageDeleted: (chatId, messageId) => chatStore.removeMessage(chatId, messageId),
      compactConfig,
      externalSession: (chatId, agentId) => require('../../electron/agent/external/sessionStore').createSessionStore(paths.DATA_DIR).get(chatId, agentId),
      stored,
      workingPath: work,
      onChatChanged: changed => chatStore.saveChatMeta(changed),
      // A second chat with another agent: same user, empty history.
      openChat: agentId => {
        const next = { ...chat, id: `${chat.id}-${agentId}-${++opened}`, systemAgentId: agentId }
        chatStore.saveChatMeta(next)
        return next
      },
      awaitMemory: chatId => waitForMemory({
        triggered: () => agentModule.lastExtractedMsgCount.has(chatId),
        read: () => Object.fromEntries([
          ...scenario.agents.map(agent => [agent.id, agentModule.readMemoryFileSync(agent.id, 'system')]),
          ['user', agentModule.readMemoryFileSync(scenario.userPersona ? 'eval-user' : '__default_user__', 'users')],
        ].filter(([, content]) => content)),
      }),
      })
    }
    const driven = await context.with(propagation.extract(context.active(), carrier), () => propagateAttributes(traceAttributes, drive))
    // The handler keeps working after the completion event (usage records, loop cleanup).
    await waitFor(() => agentModule.activeLoops.size === 0, SETTLE_TIMEOUT_MS)
    await new Promise(resolve => setTimeout(resolve, 500))
    const codeRepairResult = codeRepair ? await runCodeRepairTests({ workspace: work }) : null
    if (codeRepairResult?.error) throw Object.assign(new Error(`P03 test infrastructure failed: ${codeRepairResult.error}`), { harnessError: true })
    const { messages, ...evidence } = driven
    result = {
      ...evidence,
      ...(codeRepairResult ? { codeRepairTestsPassed: codeRepairResult.passed, codeRepairTestError: codeRepairResult.error || null } : {}),
      events: sanitize(evidence.events, secrets),
      error: evidence.error ? sanitize(String(evidence.error), secrets) : null,
      question: scenario.userTurns.map(turn => (typeof turn === 'string' ? turn : turn.text || stepLabel(turn))).join('\n\n'),
      // Agents that exist now but were not part of the fixture: what the run itself created.
      createdAgents: sanitize(agentStore.getAll()
        .filter(agent => agent.id !== 'eval-user' && !scenario.agents.some(own => own.id === agent.id) && !seededIds.has(agent.id))
        .map(({ id, name, type, description, prompt }) => ({ id, name, type, description, prompt })), secrets),
      violations: [...evidence.violations, ...refused],
      fakeCalls: fake.calls,
      bridgeExposures,
      judgeContext: sanitize(buildJudgeContext({
        today: new Date().toLocaleDateString('en-CA'), // local date, as in the system prompt
        instructions: scenario.agents.map(agent => `${agent.name}: ${agent.prompt || ''}`).join('\n'),
        agents: scenario.agents,
        tools: scenario.tools,
        files: input.files,
        history: scenario.history,
        replyBanks: scenario.replyBanks,
        userTurns: scenario.userTurns,
        turns: evidence.turns,
        events: evidence.events,
        fakeCalls: fake.calls,
      }), secrets),
    }
  } catch (error) {
    result = { outcome: error.harnessError ? 'harness_error' : 'error', error: sanitize(error.message || String(error), secrets), response: '', turns: [], events: [], violations: [] }
  } finally {
    nativeSessions.restore()
    const cleanup = await deleteNativeSessions(nativeSessions.sessions(), config)
    for (const failure of cleanup.failed) console.warn(`Native ${failure.backend} session ${failure.sessionId} was not deleted: ${failure.error}`)
    await tracing.flushTracing()
    tracing.setGenerationSink(null)
  }

  const files = snapshotWorkspace(work)
  // What a judge reads as the answer: the reply, plus any file the item names as its deliverable.
  const delivered = (input.scenario?.judgeFiles || []).map(name => `--- File written: ${name} ---\n${files[name] ?? '(not created)'}`)
  // In a group chat the judge needs to know who said what.
  const replies = result.turns.at(-1)?.replies || []
  const answer = scenario.agents.length > 1 ? replies.map(reply => `[${reply.agentId}]: ${reply.content}`).join('\n\n') : result.response
  result.judgeReply = sanitize([answer, ...delivered].filter(Boolean).join('\n\n'), secrets)
  Object.assign(result, { itemId: item.id, files, durationMs: Date.now() - started, efficiency: summarizeRequests(requests, fixtureProviders.additionalProviders.length > 0), requestIssues: findRequestIssues(requests), replyExampleCounts: replyExampleCounts(requests), imageRequestAgents: imageRequestAgents(requests), prunedToolResult: hasPrunedToolResult(requests), toolResultGroups: toolResultGroups(requests) })
  fs.writeFileSync(path.join(directory, 'requests.json'), JSON.stringify(sanitize(requests, secrets), null, 2))
  fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify(result, null, 2))
  await tracing.shutdownTracing()
  await fake.close()
  await fakeMcp.close()
  restoreExternalTools()
  restoreConfig()
  return result
}

module.exports = { runAppWorker, buildEvalConfig, summarizeRequests, scenarioProviders }
