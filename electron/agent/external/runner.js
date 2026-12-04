/**
 * One turn (or a few) of an external tool over ACP. A runner offers the same stop and permission
 * methods as an AgentLoop, so the chat's orchestration can treat both alike.
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { createAcpClient } = require('./acpClient')
const { createChunkMapper } = require('./chunkMap')
const { getBackend, cleanEnv, unpacked } = require('./backends')
const { resolveProviderRoute } = require('./providerRoute')
const { createToolBridge } = require('./toolBridge')
const nativeSources = require('./nativeSources')
const { readCodexMode } = require('./codexPermissions')
const { logger } = require('../../logger')
const { createBridgeRelay, SERVER_NAME: RELAY_NAME } = require('./bridgeRelay')
const { PermissionGate } = require('../tools/PermissionGate')
const { createStreamRedactor, secretValues } = require('./streamRedactor')

const SETUP_TIMEOUT_MS = 120000
const STEER_TIMEOUT_MS = 30000
const AUTH_REQUIRED = -32000
// Codex lets one client at a time write a session.
const SESSION_IN_USE = /in use by another|already has an active writer/i
const MAX_FILE_CHARS = 100000

/** Claude Code's current models send empty thoughts unless a readable summary is asked for. */
function thinkingEnv(backend, env) {
  return backend === 'claude-code' && env.CLAUDE_CODE_THINKING_DISPLAY === undefined
    ? { CLAUDE_CODE_THINKING_DISPLAY: 'summarized' }
    : {}
}

function launchSpec({ backend, config, route }) {
  const tool = getBackend(backend)
  const executable = tool.locateExecutable(config)
  if (!executable) {
    throw Object.assign(new Error(`${tool.name} was not found on this computer. Install it and sign in, or set its program path in the provider settings.`), { code: 'not_installed' })
  }
  const entry = tool.adapterEntry()
  if (!entry) throw Object.assign(new Error(`The ${tool.name} adapter is not installed. Run npm install in the ClanKit folder.`), { code: 'not_installed' })

  const env = cleanEnv()
  // The adapter's wire logger includes MCP environment variables and headers.
  for (const key of Object.keys(env)) if (/^APP_SERVER_LOGS$/i.test(key)) delete env[key]
  if (route) {
    // Nothing inherited may compete with the selected provider.
    for (const key of Object.keys(env)) if (/^ANTHROPIC_/i.test(key)) delete env[key]
    Object.assign(env, route.env)
  }
  Object.assign(env, thinkingEnv(backend, env))
  env[tool.executableEnvName] = executable
  env.ELECTRON_RUN_AS_NODE = '1'
  return {
    command: process.execPath,
    args: ['--require', unpacked(path.join(__dirname, 'runAsNodePreload.js')), entry],
    env,
  }
}

// Replaced by tests, which talk to a stand-in adapter.
const deps = {
  codexMode: readCodexMode,
  launchSpec,
  providerRoute: resolveProviderRoute,
  cancelGraceMs: 5000,
  bridgeStartMs: 30000,
}

function classify(error) {
  if (error.code) return error
  const message = error.message || ''
  if (error.rpcCode === AUTH_REQUIRED) error.code = 'not_signed_in'
  else if (/usage limit|rate limit|quota|429/i.test(message)) error.code = 'usage_limit'
  else error.code = 'unknown'
  if (error.code === 'not_signed_in') error.message = `Sign in to the tool in a terminal first. ${message}`
  return error
}

function attachmentBlocks(attachments) {
  const blocks = []
  for (const file of attachments || []) {
    if (file.type === 'image') {
      let data = file.base64
      if (!data && file.path) { try { data = fs.readFileSync(file.path).toString('base64') } catch {} }
      if (data && file.mediaType) blocks.push({ type: 'image', mimeType: file.mediaType, data })
      else blocks.push({ type: 'text', text: `[Image not available: ${file.name}]` })
    } else if (file.type === 'text' && file.content) {
      blocks.push({ type: 'text', text: `--- Attached file: ${file.name} ---\n${file.content.slice(0, MAX_FILE_CHARS)}\n--- End of ${file.name} ---` })
    } else if (file.path) {
      // The tool reads files itself.
      blocks.push({ type: 'text', text: `[Attached ${file.type === 'folder' ? 'folder' : 'file'}: ${file.path}]` })
    }
  }
  return blocks
}

const optionEntries = (options, id) => (options || []).find(option => option.id === id)?.options
  ?.flatMap(entry => entry.options || [entry]) || []
// A model entry says which thinking levels it takes.
const reasoningOf = entry => entry?._meta?.jetbrains?.air?.reasoningEfforts
const optionList = (options, id) => optionEntries(options, id).map(entry => {
  const efforts = reasoningOf(entry)?.values
  return { id: entry.value, name: entry.name || entry.value, ...(entry.description ? { description: entry.description } : {}), ...(efforts?.length ? { efforts } : {}) }
})
const thinkingLevel = options => (options || []).find(option => option.category === 'thought_level')?.currentValue

function createExternalRunner({ backend, cwd, mode, model, effort, providerId, sessionId, requireResume = false, sessionPersistence = 'ephemeral', systemPrompt, nativeMcp = true, nativeSkills = true, discovery = false, onCommands, onCompaction = () => {}, restrictedTask = false, followNativeMode = false, mcpServers = [], bridgeTools = [], bridgePermission = {}, secretSources = [], config, onChunk = () => {} }) {
  // Codex has no switch for its built-in abilities, so a task of its own is read-only and has no
  // native MCP servers or Skills.
  if (restrictedTask && backend === 'codex') {
    nativeMcp = false
    nativeSkills = false
    mode = 'read-only'
  }
  const permissions = new Map()
  // Longest first, so a value containing another is hidden whole.
  const secrets = secretValues([...mcpServers, ...secretSources]).sort((a, b) => b.length - a.length)
  function redact(value, protocol = false) {
    if (typeof value === 'string') return secrets.reduce((text, secret) => text.split(secret).join('[redacted]'), value)
    if (Array.isArray(value)) return value.map(item => redact(item, protocol))
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, protocol && ['type', 'kind', 'status', 'role', 'blockId', 'toolCallId', 'optionId', 'id', 'agentId', 'sessionId'].includes(key) ? item : redact(item, protocol && key === 'options')]))
    return value
  }
  const streams = new Map()
  function flushStream(key) {
    const stream = streams.get(key)
    if (!stream) return
    streams.delete(key)
    const text = stream.filter.flush()
    if (text) onChunk({ ...redact(stream.chunk, true), text })
  }
  function emitMapped(chunk) {
    if (secrets.length && ['text', 'thinking', 'tool_output'].includes(chunk.type)) {
      const key = chunk.type === 'tool_output' ? `tool:${chunk.toolCallId}` : chunk.type
      let stream = streams.get(key)
      if (!stream) { stream = { filter: createStreamRedactor(secrets), chunk }; streams.set(key, stream) }
      const text = stream.filter.write(chunk.text || '')
      if (text) onChunk({ ...redact(chunk, true), text })
      return
    }
    if (chunk.type === 'tool_call') {
      flushStream('thinking')
      flushStream('text')
    }
    if (chunk.type === 'tool_result') flushStream(`tool:${chunk.toolCallId}`)
    onChunk(redact(chunk, true))
  }
  const map = createChunkMapper(emitMapped)
  let client = null
  let session = null
  let steering = false
  let stopped = false
  let prompting = false
  let loadingSession = false
  let contextUsage = null
  let promptCostUsd = null
  // Smallest and largest context of the turn's model requests: a price tier applies per request.
  let requestContext = null
  let killTimer = null
  let configOptions = []
  let bridgeFailed = false
  // Calls of a task's own ClanKit tools, which Codex asks to confirm before running.
  const ownCalls = new Set()
  let mcpFailed = false
  // Codex cannot take MCP over ACP, so it reaches the bridge through a stdio server.
  let relay = null
  // Collects the reply of a local command; such replies are not part of the conversation.
  let collecting = null
  const bridgeId = crypto.randomUUID()
  const gate = new PermissionGate(bridgePermission)
  const bridge = createToolBridge({
    serverId: bridgeId, sessionId: () => session, tools: bridgeTools,
    approve: ({ toolName, action, target, signal }) => {
      if (stopped || signal?.aborted) return false
      const { decision } = gate.check(`${toolName}:${action}`, {})
      if (decision === 'allow') return true
      if (decision === 'block') return false
      const blockId = crypto.randomUUID()
      return new Promise(resolve => {
        const cancel = () => answerPermission(blockId, { outcome: 'cancelled' })
        permissions.set(blockId, response => {
          signal?.removeEventListener('abort', cancel)
          resolve(response?.outcome?.optionId === 'allow')
        })
        signal?.addEventListener('abort', cancel, { once: true })
        onChunk(redact({ type: 'permission_request', blockId, toolName, command: `${toolName}: ${action}${target ? ` (${target})` : ''}`, toolInput: { action, target }, options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ] }, true))
      })
    },
  })

  function onUpdate(params) {
    const update = params?.update
    if (update?.sessionUpdate === 'compaction_update' && update.status === 'completed' &&
      params?.sessionId === (loadingSession ? sessionId : session)) {
      onCompaction({ compactionId: update.compactionId, replay: loadingSession })
      return
    }
    if (update?.sessionUpdate === 'tool_call' && update.status === 'failed' && mcpServers.some(server => update.title === `mcp__${server.name}__startup`)) {
      mcpFailed = true
      if (prompting) {
        onChunk({ type: 'agent_error', errorCode: 'mcp_failed', error: 'An assigned MCP server failed to start.' })
        stop()
      }
      return
    }
    if (bridgeTools.length && update?.sessionUpdate === 'tool_call' && update.status === 'failed' && /mcp__clankit(_tools)?__startup/i.test(update.title || '')) {
      bridgeFailed = true
      if (prompting) {
        onChunk({ type: 'agent_error', errorCode: 'bridge_failed', error: 'The ClanKit tool bridge failed to start.' })
        stop()
      }
      return
    }
    if (restrictedTask && update?.sessionUpdate === 'tool_call' && update._meta?.is_mcp_tool_call &&
      update.rawInput?.server === RELAY_NAME && bridgeTools.some(tool => tool.name === update.rawInput.tool)) {
      ownCalls.add(update.toolCallId)
    }
    if (onCommands && update?.sessionUpdate === 'available_commands_update') onCommands(update.availableCommands || [])
    if (collecting && params?.sessionId === session) {
      if (update?.sessionUpdate === 'agent_message_chunk') collecting.push(update.content?.text || '')
      return
    }
    // Updates outside a turn are replayed history; other session ids belong to the tool's subagents.
    if (!prompting || params?.sessionId !== session) return
    if (update?.sessionUpdate === 'session_info_update') {
      const failure = update._meta?.jetbrains?.air?.sessionFailure
      if (failure?.severity === 'warning' && typeof failure.title === 'string') {
        emitMapped({ type: 'external_status', title: failure.title, details: typeof failure.details === 'string' ? failure.details : '' })
      }
    }
    if (backend === 'claude-code' && update?.sessionUpdate === 'usage_update' && update.cost?.currency === 'USD' && Number.isFinite(update.cost.amount) && update.cost.amount >= 0) promptCostUsd = update.cost.amount
    if (update?.sessionUpdate === 'usage_update' && Number.isFinite(update.used) && update.used >= 0 && Number.isFinite(update.size) && update.size > 0) {
      contextUsage = { effectiveInputTokens: update.used, maxTokens: update.size, percentage: update.used / update.size * 100 }
      requestContext = { min: Math.min(requestContext?.min ?? update.used, update.used), max: Math.max(requestContext?.max ?? update.used, update.used) }
      return
    }
    map(params.update)
  }

  function onRequest(method, params, signal) {
    if (method === 'mcp/message' && bridgeTools.length) return bridge.handle(params, signal)
    if (method !== 'session/request_permission') throw new Error('Not supported')
    if (restrictedTask) {
      // A task has nobody to ask: only the tools ClanKit gave it may run, once per request.
      const allow = params._meta?.is_mcp_tool_approval && ownCalls.has(params.toolCall?.toolCallId) &&
        (params.options || []).find(option => option.kind === 'allow_once')
      return { outcome: allow ? { outcome: 'selected', optionId: allow.optionId } : { outcome: 'cancelled' } }
    }
    if (stopped) return { outcome: { outcome: 'cancelled' } }
    const blockId = crypto.randomUUID()
    const call = params.toolCall || {}
    return new Promise(resolve => {
      const cancel = () => answerPermission(blockId, { outcome: 'cancelled' })
      permissions.set(blockId, response => {
        signal?.removeEventListener('abort', cancel)
        resolve(response)
      })
      signal?.addEventListener('abort', cancel, { once: true })
      if (signal?.aborted) { cancel(); return }
      onChunk(redact({
        type: 'permission_request', blockId,
        toolName: call.title || call.kind || 'tool',
        command: call.rawInput?.command ? [call.rawInput.command].flat().join(' ') : (call.title || ''),
        toolInput: call.rawInput || {},
        options: (params.options || []).map(({ optionId, name, kind }) => ({ optionId, name, kind })),
      }, true))
    })
  }

  function answerPermission(blockId, outcome) {
    const resolve = permissions.get(blockId)
    if (!resolve) return
    permissions.delete(blockId)
    resolve({ outcome })
  }

  async function setOption(configId, value) {
    try {
      return await client.request('session/set_config_option', { sessionId: session, configId, value }, SETUP_TIMEOUT_MS)
    } catch (error) {
      throw Object.assign(new Error(`Could not set the ${configId} to "${value}": ${error.message}`), { code: 'mode_failed' })
    }
  }

  // The tools name the thinking level setting differently, and offer it per model.
  async function setEffort(value) {
    const option = configOptions.find(entry => entry.category === 'thought_level')
    if (!option || !optionList(configOptions, option.id).some(level => level.id === value)) {
      throw Object.assign(new Error(`Could not set the thinking effort to "${value}": the selected model does not offer it.`), { code: 'mode_failed' })
    }
    await setOption(option.id, value)
  }

  /**
   * The models offered, with the one that runs when none is chosen and the thinking level each would
   * get when no level is chosen. Claude Code may switch the session's model to find out.
   */
  async function describeModels() {
    let current = configOptions.find(option => option.id === 'model')?.currentValue
    let listed = optionList(configOptions, 'model')
    if (backend === 'claude-code') {
      // Its "default" entry only points at another model of the list.
      const recommendedModel = listed.find(model => model.id === 'default')
      listed = listed.filter(model => model !== recommendedModel)
      if (current === 'default') current = listed.find(model => model.name === recommendedModel?.description)?.id
    }
    const configured = thinkingLevel(configOptions)
    const recommended = new Map(optionEntries(configOptions, 'model').map(entry => [entry.value, reasoningOf(entry)?.recommended]))
    const described = []
    for (const model of listed) {
      let level = null
      if (model.efforts) {
        if (model.id === current) level = configured
        // Codex keeps the configured level on a model that has it, and takes the model's own otherwise.
        else if (backend === 'codex') level = configured
        // Claude Code keeps a level per model, so it is asked.
        else level = await setOption('model', model.id).then(reply => thinkingLevel(reply?.configOptions) || 'default', () => null)
        if (level !== null && !model.efforts.includes(level)) level = recommended.get(model.id)
      }
      described.push({ ...model, ...(model.id === current ? { toolDefault: true } : {}), ...(level ? { defaultEffort: level } : {}) })
    }
    return described
  }

  async function open() {
    const started = Date.now()
    async function timed(stage, run) {
      const stageStarted = Date.now()
      logger.debug('[external-open] stage started', { backend, sessionId, stage })
      try {
        const result = await run()
        logger.debug('[external-open] stage finished', { backend, sessionId, stage, elapsedMs: Date.now() - stageStarted, totalMs: Date.now() - started })
        return result
      } catch (error) {
        logger.debug('[external-open] stage failed', { backend, sessionId, stage, elapsedMs: Date.now() - stageStarted, totalMs: Date.now() - started, errorCode: error.code || null, rpcCode: error.rpcCode || null })
        throw error
      }
    }
    try {
      if (sessionPersistence !== 'persistent' && sessionId) throw Object.assign(new Error('Ephemeral sessions cannot be resumed.'), { code: 'task_unsupported' })
      if (restrictedTask && (mcpServers.length || sessionId)) throw Object.assign(new Error('This restricted task configuration is unsupported.'), { code: 'task_unsupported' })
      const provider = providerId ? (config?.providers || []).find(entry => entry.id === providerId) : null
      const route = providerId ? deps.providerRoute({ backend, provider, model, cwd }) : null
      if (stopped) throw Object.assign(new Error('Stopped'), { code: 'unknown' })
      let relayServer = null
      if (bridgeTools.length && backend === 'codex') {
        relay = createBridgeRelay({ bridge })
        relayServer = await timed('bridge-start', () => relay.start())
        // Longest first: the token is longer than any assigned credential is likely to be.
        secrets.unshift(relay.token)
      }
      const overrides = backend === 'codex' && (!nativeMcp || !nativeSkills)
        ? await timed('native-overrides', () => nativeSources.codexOverrides({ nativeMcp, nativeSkills, cwd, executable: getBackend(backend).locateExecutable(config) || 'codex' }))
        : null
      if (stopped) throw Object.assign(new Error('Stopped'), { code: 'unknown' })
      const spec = deps.launchSpec({ backend, config, route })
      const ephemeralCodex = backend === 'codex' && sessionPersistence !== 'persistent'
      let ephemeralReady = false
      if (ephemeralCodex) spec.args = [...spec.args.slice(0, -1), '--require', unpacked(path.join(__dirname, 'codexEphemeralPreload.js')), spec.args.at(-1)]
      if (overrides) spec.env = { ...spec.env, CODEX_CONFIG: JSON.stringify(nativeSources.mergeConfig(JSON.parse(spec.env?.CODEX_CONFIG || '{}'), overrides)) }
      if (ephemeralCodex) spec.env = { ...spec.env, CODEX_CONFIG: JSON.stringify(nativeSources.mergeConfig(JSON.parse(spec.env?.CODEX_CONFIG || '{}'), { features: { multi_agent: false, multi_agent_v2: false } })) }
      client = createAcpClient({ ...spec, cwd, onUpdate, onRequest, onNotification: method => { if (method === 'clankit/ephemeral-ready') ephemeralReady = true }, hideStderr: mcpServers.length > 0 || !!relay || !!overrides })

      // Claude Code marks which of its commands are skills only for clients that declare this extension.
      const clientCapabilities = { session: { compaction: {} }, _meta: { jetbrains: { air: { version: 1, capabilities: ['sessionFailure'] } } } }
      const initialized = await timed('initialize', () => client.request('initialize', { protocolVersion: 1, clientCapabilities }, SETUP_TIMEOUT_MS))
      if (ephemeralCodex && !ephemeralReady) throw Object.assign(new Error('Codex ephemeral sessions are unavailable; no persistent session was created.'), { code: 'ephemeral_unsupported' })
      steering = !!initialized?._meta?.steering?.supported
      const mcpCapabilities = initialized?.agentCapabilities?.mcpCapabilities || {}
      if (mcpServers.some(server => (server.type === 'http' && !mcpCapabilities.http) || (server.type === 'sse' && !mcpCapabilities.sse))) {
        throw Object.assign(new Error('This external agent does not support an assigned MCP transport.'), { code: 'mcp_unsupported' })
      }
      if (bridgeTools.length && !relay && !mcpCapabilities.acp) {
        throw Object.assign(new Error('This external agent does not support the ClanKit tool bridge.'), { code: 'bridge_unsupported' })
      }
      if (route?.setProvider) await timed('set-provider', () => client.request('providers/set', route.setProvider, SETUP_TIMEOUT_MS))

      let resumed = false
      let resumeError = null
      let opened = null
      const taskOptions = backend !== 'claude-code' ? null : { ...(sessionPersistence !== 'persistent' || restrictedTask ? { persistSession: false } : {}), ...(restrictedTask ? { tools: [], settingSources: [], strictMcpConfig: true, skills: [], plugins: [], disableAllHooks: true, additionalDirectories: [], allowedTools: bridgeTools.map(tool => `mcp__clankit__${tool.name}`) } : { ...(!nativeMcp ? { strictMcpConfig: true } : {}), ...(!nativeSkills ? { disallowedTools: ['Skill'] } : {}) }) }
      const sessionParams = { cwd, mcpServers: [...mcpServers, ...(relayServer ? [relayServer] : bridgeTools.length ? [{ type: 'acp', name: 'clankit', serverId: bridgeId }] : [])], ...(taskOptions ? { _meta: { claudeCode: { options: taskOptions } } } : {}), ...(systemPrompt ? { systemPrompt: { mode: 'append', content: [{ type: 'text', text: systemPrompt }] } } : {}) }
      if (sessionId) {
        try {
          loadingSession = true
          try { opened = await timed('session-load', () => client.request('session/load', { sessionId, ...sessionParams }, SETUP_TIMEOUT_MS)) }
          finally { loadingSession = false }
          session = sessionId
          resumed = true
        } catch (error) {
          // A dead process or a missing sign-in would fail a new session too.
          if (error.code === 'adapter_crashed' || error.rpcCode === AUTH_REQUIRED) throw error
          // The session is fine and still wanted, so no other one takes its place.
          if (SESSION_IN_USE.test(error.message)) throw Object.assign(error, { code: 'session_in_use' })
          if (requireResume) throw error
          resumeError = redact(error.message)
        }
      }
      if (!resumed) {
        if (requireResume) throw Object.assign(new Error('No session to resume'), { code: 'no_session' })
        opened = await timed('session-new', () => client.request('session/new', sessionParams, SETUP_TIMEOUT_MS))
        session = opened.sessionId
      }
      if (bridgeFailed) throw Object.assign(new Error('The ClanKit tool bridge failed to start.'), { code: 'bridge_failed' })
      if (mcpFailed) throw Object.assign(new Error('An assigned MCP server failed to start.'), { code: 'mcp_failed' })
      // Codex silently skips a server it considers a duplicate; a bridge it never reads is a failure.
      if (relay) await timed('bridge-list', () => relay.listed(deps.bridgeStartMs))
      if (!nativeMcp && backend === 'codex') await timed('confirm-native-mcp-off', () => confirmNativeMcpOff())
      configOptions = opened?.configOptions || []
      const selected = mode || (followNativeMode && backend === 'codex' && !restrictedTask ? await timed('read-native-mode', () => nativeMode()) : null)
      if (selected) await timed('set-mode', () => setOption('mode', selected))
      // With a provider the model is part of the route: it need not be in the tool's own list.
      if (model && !providerId) configOptions = (await timed('set-model', () => setOption('model', model)))?.configOptions || configOptions
      if (effort) await timed('set-effort', () => setEffort(effort))
      return { sessionId: session, resumed, ...(resumeError ? { resumeError } : {}) }
    } catch (error) {
      if (error.message) error.message = redact(error.message)
      throw classify(error)
    }
  }

  // Without it the adapter's own default applies, which may be stricter than the user's setting.
  async function nativeMode() {
    try {
      return await module.exports.deps.codexMode({ config, cwd })
    } catch (error) {
      logger.warn('[external] the Codex permissions could not be read:', error.message)
      return null
    }
  }

  /** The reply to a command the adapter answers by itself, such as /mcp. It costs no model turn. */
  async function listing(command) {
    collecting = []
    try {
      await client.request('session/prompt', { sessionId: session, prompt: [{ type: 'text', text: command }] }, SETUP_TIMEOUT_MS)
      return collecting.join('')
    } finally {
      collecting = null
    }
  }

  // Servers from plugins or other sources may not be in the configuration list that was disabled.
  async function confirmNativeMcpOff() {
    const own = new Set([...mcpServers.map(server => server.name), RELAY_NAME])
    const servers = nativeSources.parseMcpList(await listing('/mcp'))
    const active = servers?.filter(server => server.status !== 'disabled' && !own.has(server.name))
    if (!active || active.length) {
      throw Object.assign(new Error(`Native MCP servers could not be disabled${active ? `: ${active.map(server => server.name).join(', ')}` : ''}.`), { code: 'native_mcp_unsupported' })
    }
  }

  async function prompt(text, attachments) {
    if (stopped) return { stopReason: 'cancelled' }
    contextUsage = null
    promptCostUsd = null
    requestContext = null
    prompting = true
    try {
      const result = await client.request('session/prompt', { sessionId: session, prompt: [{ type: 'text', text }, ...attachmentBlocks(attachments)] })
      const usage = result?.usage
      const valid = value => Number.isFinite(value) && value >= 0
      const metrics = { ...contextUsage, roundCostUsd: null }
      if (usage && valid(usage.inputTokens) && valid(usage.outputTokens)) {
        const cacheRead = valid(usage.cachedReadTokens) ? usage.cachedReadTokens : 0
        const cacheWrite = valid(usage.cachedWriteTokens) ? usage.cachedWriteTokens : 0
        // ACP prompt usage reports non-cached input separately from cache counts.
        metrics.inputTokens = usage.inputTokens
        metrics.cacheReadInputTokens = cacheRead
        metrics.cacheCreationInputTokens = cacheWrite
        metrics.cacheReadAvailable = valid(usage.cachedReadTokens)
        metrics.cacheWriteAvailable = valid(usage.cachedWriteTokens)
        metrics.cacheTotalAvailable = metrics.cacheReadAvailable && metrics.cacheWriteAvailable
        metrics.outputTokens = usage.outputTokens
        if (!contextUsage) metrics.effectiveInputTokens = metrics.inputTokens + cacheRead + cacheWrite
      }
      if (promptCostUsd != null) metrics.roundCostUsd = promptCostUsd
      else if (backend === 'codex' && result?.stopReason === 'end_turn' && Array.isArray(result?._meta?.quota?.model_usage) && result._meta.quota.model_usage.length === 1) {
        const modelId = result._meta.quota.model_usage[0]?.model
        if (modelId) {
          const { resolvePricing, calculateCost } = require('../roundCost')
          const selectedProvider = config?.providers?.[0]
          const pricing = resolvePricing({ modelId, providerType: 'codex', providerId: selectedProvider?.type === 'codex' ? selectedProvider.id : null, dataDir: config?.dataPath, config })
          // The context counts a request's output too, so the turn's output is taken off the lower bound.
          const requestSizes = requestContext
            ? { min: Math.max(0, requestContext.min - metrics.outputTokens), max: requestContext.max }
            : { min: 0 }
          const estimate = calculateCost(pricing, metrics, requestSizes)
          if (estimate != null) metrics.roundCostUsd = estimate
        }
      }
      if (Object.keys(metrics).length) emitMapped({ type: 'context_update', metrics })
      return { stopReason: stopped ? 'cancelled' : result?.stopReason || 'end_turn' }
    } catch (error) {
      if (stopped) return { stopReason: 'cancelled' }
      if (error.message) error.message = redact(error.message)
      throw classify(error)
    } finally {
      map.finish()
      for (const key of [...streams.keys()]) flushStream(key)
      prompting = false
      clearTimeout(killTimer)
    }
  }

  async function steer(text, attachments) {
    if (!steering) return { outcome: 'unsupported' }
    if (!prompting || stopped) return { outcome: 'no_turn' }
    const result = await client.request('_session/steering', {
      sessionId: session, prompt: [{ type: 'text', text }, ...attachmentBlocks(attachments)],
      // Without a running turn the adapter must hand the message back, not start a turn of its own.
      _meta: { steering: { idleBehavior: 'promptRequired' } },
    }, STEER_TIMEOUT_MS)
    return { outcome: ['injected', 'startedNewTurn'].includes(result?.outcome) ? 'injected' : 'no_turn' }
  }

  function stop() {
    if (stopped) return
    stopped = true
    for (const blockId of [...permissions.keys()]) answerPermission(blockId, { outcome: 'cancelled' })
    // Ends calls in progress and refuses new ones.
    relay?.close()
    if (!client) return
    if (!prompting) { client.kill(); return }
    // After the permission answers above have been written.
    setImmediate(() => client.notify('session/cancel', { sessionId: session }))
    killTimer = setTimeout(() => client.kill(), deps.cancelGraceMs)
  }

  async function dispose() {
    clearTimeout(killTimer)
    for (const blockId of [...permissions.keys()]) answerPermission(blockId, { outcome: 'cancelled' })
    await relay?.close()
    // Release the Codex thread before terminating the adapter. Killing the adapter alone can
    // leave a managed app-server holding the session's writer lease.
    if (backend === 'codex' && session && client && !prompting) {
      await client.request('session/close', { sessionId: session }, 5000).catch(() => {})
      session = null
    }
    await client?.kill()
  }

  return {
    open, prompt, listing, steer, stop, dispose, describeModels,
    get supportsSteering() { return steering },
    get isStopped() { return stopped },
    get configOptions() { return { modes: optionList(configOptions, 'mode'), models: optionList(configOptions, 'model') } },
    isAwaitingPermission: blockId => permissions.has(blockId),
    resolvePermission: (blockId, optionId) => answerPermission(blockId, { outcome: 'selected', optionId }),
  }
}

module.exports = { createExternalRunner, deps, optionList, thinkingEnv }
