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

const SETUP_TIMEOUT_MS = 120000
const STEER_TIMEOUT_MS = 30000
const AUTH_REQUIRED = -32000
const MAX_FILE_CHARS = 100000

function launchSpec({ backend, config, route }) {
  const tool = getBackend(backend)
  const executable = tool.locateExecutable(config)
  if (!executable) {
    throw Object.assign(new Error(`${tool.name} was not found on this computer. Install it and sign in, or set its path in config.json (externalAgents.${backend}.executablePath).`), { code: 'not_installed' })
  }
  const entry = tool.adapterEntry()
  if (!entry) throw Object.assign(new Error(`The ${tool.name} adapter is not installed. Run npm install in the ClanKit folder.`), { code: 'not_installed' })

  const env = cleanEnv()
  if (route) {
    // Nothing inherited may compete with the selected provider.
    for (const key of Object.keys(env)) if (/^ANTHROPIC_/i.test(key)) delete env[key]
    Object.assign(env, route.env)
  }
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
  launchSpec,
  providerRoute: resolveProviderRoute,
  cancelGraceMs: 5000,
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

const optionList = (options, id) => (options || []).find(option => option.id === id)?.options
  ?.flatMap(entry => entry.options || [entry])
  .map(entry => ({ id: entry.value, name: entry.name || entry.value })) || []

function createExternalRunner({ backend, cwd, mode, model, providerId, sessionId, config, onChunk = () => {} }) {
  const permissions = new Map()
  const map = createChunkMapper(onChunk)
  let client = null
  let session = null
  let steering = false
  let stopped = false
  let prompting = false
  let killTimer = null
  let configOptions = []

  function onUpdate(params) {
    // Updates outside a turn are replayed history; other session ids belong to the tool's subagents.
    if (!prompting || params?.sessionId !== session) return
    map(params.update)
  }

  function onRequest(method, params) {
    if (method !== 'session/request_permission') throw new Error('Not supported')
    if (stopped) return { outcome: { outcome: 'cancelled' } }
    const blockId = crypto.randomUUID()
    const call = params.toolCall || {}
    return new Promise(resolve => {
      permissions.set(blockId, resolve)
      onChunk({
        type: 'permission_request', blockId,
        toolName: call.title || call.kind || 'tool',
        command: call.rawInput?.command ? [call.rawInput.command].flat().join(' ') : (call.title || ''),
        toolInput: call.rawInput || {},
        options: (params.options || []).map(({ optionId, name, kind }) => ({ optionId, name, kind })),
      })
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
      await client.request('session/set_config_option', { sessionId: session, configId, value }, SETUP_TIMEOUT_MS)
    } catch (error) {
      throw Object.assign(new Error(`Could not set the ${configId} to "${value}": ${error.message}`), { code: 'mode_failed' })
    }
  }

  async function open() {
    try {
      const provider = providerId ? (config?.providers || []).find(entry => entry.id === providerId) : null
      const route = providerId ? deps.providerRoute({ backend, provider, model, cwd }) : null
      if (stopped) throw Object.assign(new Error('Stopped'), { code: 'unknown' })
      client = createAcpClient({ ...deps.launchSpec({ backend, config, route }), cwd, onUpdate, onRequest })

      const initialized = await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} }, SETUP_TIMEOUT_MS)
      steering = !!initialized?._meta?.steering?.supported
      if (route?.setProvider) await client.request('providers/set', route.setProvider, SETUP_TIMEOUT_MS)

      let resumed = false
      let opened = null
      if (sessionId) {
        try {
          opened = await client.request('session/load', { sessionId, cwd, mcpServers: [] }, SETUP_TIMEOUT_MS)
          session = sessionId
          resumed = true
        } catch (error) {
          // A dead process or a missing sign-in would fail a new session too.
          if (error.code === 'adapter_crashed' || error.rpcCode === AUTH_REQUIRED) throw error
        }
      }
      if (!resumed) {
        opened = await client.request('session/new', { cwd, mcpServers: [] }, SETUP_TIMEOUT_MS)
        session = opened.sessionId
      }
      configOptions = opened?.configOptions || []
      if (mode) await setOption('mode', mode)
      // With a provider the model is part of the route: it need not be in the tool's own list.
      if (model && !providerId) await setOption('model', model)
      return { sessionId: session, resumed }
    } catch (error) {
      throw classify(error)
    }
  }

  async function prompt(text, attachments) {
    if (stopped) return { stopReason: 'cancelled' }
    prompting = true
    try {
      const result = await client.request('session/prompt', { sessionId: session, prompt: [{ type: 'text', text }, ...attachmentBlocks(attachments)] })
      return { stopReason: stopped ? 'cancelled' : result?.stopReason || 'end_turn' }
    } catch (error) {
      if (stopped) return { stopReason: 'cancelled' }
      throw classify(error)
    } finally {
      map.finish()
      prompting = false
      clearTimeout(killTimer)
    }
  }

  async function steer(text) {
    if (!steering) return { outcome: 'unsupported' }
    if (!prompting || stopped) return { outcome: 'no_turn' }
    const result = await client.request('_session/steering', {
      sessionId: session, prompt: [{ type: 'text', text }],
      // Without a running turn the adapter must hand the message back, not start a turn of its own.
      _meta: { steering: { idleBehavior: 'promptRequired' } },
    }, STEER_TIMEOUT_MS)
    return { outcome: ['injected', 'startedNewTurn'].includes(result?.outcome) ? 'injected' : 'no_turn' }
  }

  function stop() {
    if (stopped) return
    stopped = true
    for (const blockId of [...permissions.keys()]) answerPermission(blockId, { outcome: 'cancelled' })
    if (!client) return
    if (!prompting) { client.kill(); return }
    // After the permission answers above have been written.
    setImmediate(() => client.notify('session/cancel', { sessionId: session }))
    killTimer = setTimeout(() => client.kill(), deps.cancelGraceMs)
  }

  async function dispose() {
    clearTimeout(killTimer)
    for (const blockId of [...permissions.keys()]) answerPermission(blockId, { outcome: 'cancelled' })
    await client?.kill()
  }

  return {
    open, prompt, steer, stop, dispose,
    get supportsSteering() { return steering },
    get configOptions() { return { modes: optionList(configOptions, 'mode'), models: optionList(configOptions, 'model') } },
    isAwaitingPermission: blockId => permissions.has(blockId),
    resolvePermission: (blockId, optionId) => answerPermission(blockId, { outcome: 'selected', optionId }),
  }
}

module.exports = { createExternalRunner, deps }
