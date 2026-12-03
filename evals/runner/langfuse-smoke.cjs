/** Run with: electron evals/runner/langfuse-smoke.cjs [--provider ID] [--model MODEL]. */
const fs = require('fs')
const os = require('os')
const path = require('path')
const assert = require('node:assert/strict')

function resolveSmokeModel(config, options) {
  const providers = (config.providers || []).filter(provider => provider.enabled !== false)
  const requested = options.provider || config.utilityModel?.provider || config.defaultProvider
  const provider = requested
    ? providers.find(item => item.id === requested || item.type === requested)
    : providers.find(item => item.model && (item.apiKey || item.type === 'ollama'))
      || providers.find(item => item.apiKey || item.type === 'ollama')
  if (!provider) throw new Error('No configured enabled provider matches this smoke run')
  const utilityModel = !options.provider || options.provider === config.utilityModel?.provider
    ? config.utilityModel?.model : null
  const model = options.model || utilityModel || provider.model
  if (!model) throw new Error('No configured model; pass --model MODEL')
  if (!provider.baseURL && provider.type !== 'google') throw new Error('Configured provider has no baseURL')
  if (!provider.apiKey && provider.type !== 'ollama') throw new Error('Configured provider has no API key')
  return { provider, model }
}

function parseOptions(args) {
  const options = {}
  for (let index = 0; index < args.length; index++) {
    const key = args[index]
    if (!['--provider', '--model'].includes(key) || !args[index + 1] || args[index + 1].startsWith('--')) {
      throw new Error('Usage: electron evals/runner/langfuse-smoke.cjs [--provider ID] [--model MODEL]')
    }
    options[key.slice(2)] = args[++index]
  }
  return options
}

async function verifyStoredTrace(settings, traceId) {
  const baseUrl = new URL(settings.baseUrl)
  const headers = { Authorization: `Basic ${Buffer.from(`${settings.publicKey}:${settings.secretKey}`).toString('base64')}` }
  const url = new URL('/api/public/v2/observations', baseUrl)
  url.searchParams.set('traceId', traceId)
  url.searchParams.set('fromStartTime', new Date(Date.now() - 60 * 60 * 1000).toISOString())
  url.searchParams.set('toStartTime', new Date(Date.now() + 60 * 1000).toISOString())
  url.searchParams.set('fields', 'core,basic,usage')
  url.searchParams.set('limit', '100')
  let reason = 'Trace has not arrived'
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await fetch(url, {
      headers, signal: AbortSignal.timeout(5000),
    })
    if (response.status === 401 || response.status === 403) throw new Error('Langfuse rejected the configured project API keys')
    if (response.ok) {
      const observations = (await response.json()).data || []
      const root = observations.find(item => item.type?.toUpperCase() === 'AGENT' && !item.parentObservationId)
      const generations = observations.filter(item => item.type?.toUpperCase() === 'GENERATION')
      const tools = observations.filter(item => item.type?.toUpperCase() === 'TOOL')
      if (root && generations.length && tools.length >= 2) {
        assert.ok(observations.every(item => item.traceId === traceId), 'Observations must belong to this trace')
        assert.ok(generations.every(item => item.parentObservationId === root.id), 'Model observations must have the agent as parent')
        assert.ok(tools.every(item => item.parentObservationId === root.id), 'Tool observations must have the agent as parent')
        return { generationCount: generations.length, toolCount: tools.length }
      }
      reason = `Trace contains ${generations.length} model generations and ${tools.length} tools`
    } else {
      reason = `Langfuse trace lookup returned HTTP ${response.status}`
    }
    await new Promise(resolve => setTimeout(resolve, 1500))
  }
  throw new Error(`Trace verification failed: ${reason}`)
}

async function runSmoke() {
  const { app } = require('electron')
  // safeStorage depends on the original Chromium profile's Local State key.
  app.setName('ClanKit')
  app.setPath('userData', path.join(app.getPath('appData'), 'clankit'))
  await app.whenReady()
  const ds = require('../../electron/lib/dataStore')
  const originalPaths = ds.init()
  const originalConfig = ds.readJSON(originalPaths.CONFIG_FILE, {})
  if (!originalConfig.langfuse?.enabled || !originalConfig.langfuse.baseUrl || !originalConfig.langfuse.publicKey || !originalConfig.langfuse.secretKey) {
    throw new Error('Configure config.json.langfuse with enabled, baseUrl, publicKey, and secretKey before running the smoke task')
  }
  const { provider, model } = resolveSmokeModel(originalConfig, parseOptions(process.argv.slice(2)))
  const runDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-langfuse-smoke-'))
  app.setPath('appData', runDirectory)
  const paths = ds.init()
  const workDirectory = path.join(runDirectory, 'work')
  fs.mkdirSync(workDirectory)
  const artifact = path.join(workDirectory, 'result.json')
  const config = {
    providers: [provider],
    provider: { ...provider, model },
    customModel: model,
    langfuse: originalConfig.langfuse,
    language: 'en',
    mode: 'productivity',
    dataPath: paths.DATA_DIR,
    memoryDir: paths.MEMORY_DIR,
    agentArtifactsDir: paths.AGENT_ARTIFACTS_DIR,
    chatWorkingPath: workDirectory,
    artifactPath: workDirectory,
    chatId: `langfuse-smoke-${Date.now()}`,
    sandboxConfig: {
      defaultMode: 'sandbox',
      sandboxAllowList: [{ pattern: 'file_operation:write', description: 'Smoke artifact write only; enforced by callback' }],
      dangerBlockList: [],
    },
    excludedToolNames: ['execute_shell', 'todo_manager', 'update_memory', 'read_memory', 'fetch_newsfeed', 'knowledge_manage', 'web_fetch'],
  }
  // Persist only the providers array (encrypted by dataStore); the runtime
  // provider object contains a decrypted API key and must stay in memory.
  const persistedConfig = { ...config }
  delete persistedConfig.provider
  ds.writeJSON(paths.CONFIG_FILE, persistedConfig)
  const { withIsolatedAgentLoop } = require('../../electron/agent/runIsolatedAgentLoop')
  const tracing = require('../../electron/agent/observability/tracing')
  const operations = new Map()
  const successes = []
  let traceId
  let timedOut = false
  let timeout
  try {
    await withIsolatedAgentLoop({
      loopConfig: config,
      registrationKey: config.chatId,
      registrationMeta: { chatId: config.chatId, agentName: 'Langfuse smoke' },
    }, async loop => {
      timeout = setTimeout(() => { timedOut = true; loop.stop() }, 90000)
      await loop.run(
        [{ role: 'user', content: `Use file_operation to write the exact JSON {"ok":true,"source":"clankit-agent-loop"} to ${artifact}. Then use file_operation to read the same file back. After both tools succeed, reply with a short confirmation. Do not use other tools or access any other path.` }],
        [], [],
        chunk => {
          if (chunk.type === 'permission_request') throw new Error('Unexpected permission request during smoke task')
          if (chunk.type === 'tool_call') {
            if (chunk.name !== 'file_operation' || !['write', 'read'].includes(chunk.input?.operation) || path.resolve(chunk.input.path || '') !== artifact) {
              throw new Error('Smoke task attempted a tool or path outside the declared artifact')
            }
            operations.set(chunk.toolCallId, chunk.input.operation)
          }
          if (chunk.type === 'tool_result' && chunk.name === 'file_operation') {
            let result = chunk.result
            if (typeof result === 'string') { try { result = JSON.parse(result) } catch {} }
            if (result?.isError || result?.success === false || result?.error) throw new Error('Smoke file tool returned an error')
            const operation = operations.get(chunk.toolCallId)
            if (operation) successes.push(operation)
          }
        },
        [],
        { systemAgentPrompt: 'You are a task execution assistant. Use the available file tool to perform the requested write and read. Work only on the exact requested file.', systemAgentName: 'Langfuse smoke' },
        [], [], null,
      )
      traceId = loop.lastTraceId
    })
    clearTimeout(timeout)
    assert.equal(timedOut, false, 'Agent task exceeded the 90-second timeout')
    assert.deepEqual(JSON.parse(fs.readFileSync(artifact, 'utf8')), { ok: true, source: 'clankit-agent-loop' })
    assert.ok(successes.includes('write') && successes.includes('read'), 'Agent must successfully write and read the artifact through tools')
    assert.ok(traceId, 'AgentLoop did not expose a trace ID')
    await tracing.flushTracing()
    const observations = await verifyStoredTrace(config.langfuse, traceId)
    const summary = {
      status: 'passed', artifact, traceId, model,
      provider: provider.id || provider.type,
      tools: successes,
      ...observations,
    }
    const summaryPath = path.join(runDirectory, 'summary.json')
    fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2))
    console.log(JSON.stringify({ ...summary, summaryPath }, null, 2))
  } finally {
    clearTimeout(timeout)
    try { await tracing.flushTracing() } finally { await tracing.shutdownTracing() }
  }
}

module.exports = { resolveSmokeModel, parseOptions, verifyStoredTrace }

// Electron 31 does not populate require.main for its entry script.
if (require.main === module || (process.type === 'browser' && process.argv[1] && path.resolve(process.argv[1]) === __filename)) {
  const { app } = require('electron')
  runSmoke().then(() => app.exit(0), error => {
    console.error(`Langfuse smoke failed: ${error.message}`)
    app.exit(1)
  })
}
