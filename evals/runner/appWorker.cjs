/**
 * Worker for `driver: "app"` suites: runs ONE dataset item through the production send path inside a
 * throw-away data folder. It records evidence and does not grade anything.
 *
 * Credentials stay in memory (see driver/secretOverlay.cjs).
 */
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')
const { EXCLUDED_TOOLS, runScenario } = require('../driver/appDriver.cjs')
const { overlayConfigSecrets, stripSecrets } = require('../driver/secretOverlay.cjs')
const { registerAgentHandlers } = require('../driver/ipcHarness.cjs')
const { prepareWorkspace } = require('./runnerUtils.cjs')
const { snapshotWorkspace } = require('./agentWorker.cjs')

const SETTLE_TIMEOUT_MS = 10000

/** The config.json of the isolated run. Never contains secrets. */
function buildEvalConfig({ suite, provider, model, work, dataDir, langfuse, traceAttributes }) {
  const runDirectory = path.dirname(work)
  return stripSecrets({
    language: suite.dataset.language || 'en',
    providers: [{ ...provider, model: provider.model || model }],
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
  })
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
function summarizeRequests(records) {
  const total = read => {
    const values = records.map(read)
    return values.length && values.every(Number.isFinite) ? values.reduce((a, b) => a + b, 0) : null
  }
  return {
    calls: records.length,
    inputTokens: total(r => r.usage?.input),
    outputTokens: total(r => r.usage?.output),
    cacheReadTokens: total(r => r.cachedInput),
    cacheWriteTokens: total(r => r.usage?.cache_creation_input_tokens),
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

async function runAppWorker({ app, originalConfig, provider, model, suite, item, directory }) {
  const started = Date.now()
  const ds = require('../../electron/lib/dataStore')
  // Point the app at a throw-away data folder so the eval never touches real chats or memory.
  app.setPath('appData', path.join(directory, 'appdata'))
  const paths = ds.init()
  assertInside(directory, paths.DATA_DIR)

  const work = path.join(directory, 'work')
  fs.mkdirSync(work, { recursive: true })
  const traceAttributes = JSON.parse(process.env.CLANKIT_EVAL_TRACE_ATTRIBUTES || '{}')
  const restoreConfig = overlayConfigSecrets(ds, { providers: [provider], langfuse: originalConfig.langfuse })
  const config = buildEvalConfig({ suite, provider, model, work, dataDir: paths.DATA_DIR, langfuse: originalConfig.langfuse, traceAttributes })
  ds.writeJSON(paths.CONFIG_FILE, config)

  require('../../electron/lib/builtinSkills').ensureBuiltinSkills(config.skillsPath, config.language)
  ds.writeJSON(paths.MCP_SERVERS_FILE, [])
  ds.writeJSON(paths.TOOLS_FILE, [])
  ds.writeJSON(paths.KNOWLEDGE_FILE, {})

  const scenario = { ...item.input.scenario, userTurns: item.input.scenario?.userTurns || [item.input.prompt] }
  const providerId = provider.id || provider.type
  const agentStore = require('../../electron/agent/AgentStore').getInstance(paths.DATA_DIR)
  for (const agent of scenario.agents) agentStore.saveAgent({ ...agent, type: 'system', providerId, modelId: model })
  const chatStore = require('../../electron/chat/ChatStore').getInstance(paths.DATA_DIR)
  const mode = scenario.chat.mode || 'chat'
  const chat = {
    id: `eval-${suite.name}-${item.id}-${Date.now()}`,
    title: `${suite.name} ${item.id}`,
    mode,
    workingPath: mode === 'productivity' ? work : null,
    systemAgentId: scenario.chat.agentIds[0],
    createdAt: Date.now(),
  }
  chatStore.saveChatMeta(chat)
  prepareWorkspace(item, work)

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
  const secrets = [provider.apiKey, originalConfig.langfuse?.secretKey]
  let result
  try {
    const agentModule = require('../../electron/ipc/agent')
    const ipc = registerAgentHandlers({ ipcMain: require('electron').ipcMain, agentModule })
    const builders = await import(pathToFileURL(path.join(__dirname, '../../src/utils/chatSendPayload.mjs')).href)
    const contextWindow = provider.modelSettings?.[model]?.contextWindow
    const carrier = JSON.parse(process.env.CLANKIT_EVAL_TRACE_CONTEXT || '{}')
    const driven = await context.with(propagation.extract(context.active(), carrier), () => propagateAttributes(traceAttributes, () => runScenario({
      invoke: ipc.invoke,
      builders,
      scenario,
      chat,
      timeoutMs: suite.budgets.agentTimeoutMs,
      modelContextWindows: contextWindow ? { [model]: contextWindow } : {},
      onTurnSaved: messages => chatStore.appendMessages(chat.id, messages),
    })))
    // The handler keeps working after the completion event (usage records, loop cleanup).
    await waitFor(() => agentModule.activeLoops.size === 0, SETTLE_TIMEOUT_MS)
    await new Promise(resolve => setTimeout(resolve, 500))
    const { messages, ...evidence } = driven
    result = {
      ...evidence,
      events: sanitize(evidence.events, secrets),
      error: evidence.error ? sanitize(String(evidence.error), secrets) : null,
      question: scenario.userTurns.join('\n\n'),
    }
  } catch (error) {
    result = { outcome: 'error', error: sanitize(error.message || String(error), secrets), response: '', turns: [], events: [], violations: [] }
  } finally {
    await tracing.flushTracing()
    tracing.setGenerationSink(null)
  }

  Object.assign(result, { itemId: item.id, files: snapshotWorkspace(work), durationMs: Date.now() - started, efficiency: summarizeRequests(requests) })
  fs.writeFileSync(path.join(directory, 'requests.json'), JSON.stringify(sanitize(requests, secrets), null, 2))
  fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify(result, null, 2))
  await tracing.shutdownTracing()
  restoreConfig()
  return result
}

module.exports = { runAppWorker, buildEvalConfig, summarizeRequests }
