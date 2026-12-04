// Stands in for an ACP adapter process. FAKE_ACP (JSON) selects the behaviour under test.
const readline = require('readline')

const behaviour = JSON.parse(process.env.FAKE_ACP || '{}')
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const update = (sessionId, body) => send({ method: 'session/update', params: { sessionId, update: body } })
const chunk = (sessionId, text, extra = {}) => update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...extra })

const log = []
let promptId = null
let sessionId = null

// Plays Codex starting the bridge's stdio MCP server.
let mcp = null
function startBridge(server) {
  const env = { ...process.env, ...Object.fromEntries(server.env.map(item => [item.name, item.value])) }
  const child = require('child_process').spawn(server.command, server.args, { env, stdio: ['pipe', 'pipe', 'inherit'] })
  const pending = new Map()
  readline.createInterface({ input: child.stdout }).on('line', line => { const reply = JSON.parse(line); pending.get(reply.id)?.(reply) })
  let next = 0
  mcp = {
    token: env.CLANKIT_BRIDGE_TOKEN,
    request: (method, params) => new Promise(resolve => { pending.set(++next, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: next, method, params })}\n`) }),
  }
  return mcp
}

// A tool that says which model and thinking level it would use if nothing were chosen.
function defaultOptions(model, effort) {
  const entry = ([value, efforts]) => ({ value, name: value.toUpperCase(), ...(behaviour.defaults.descriptions?.[value] ? { description: behaviour.defaults.descriptions[value] } : {}), ...(efforts.length ? { _meta: { jetbrains: { air: { reasoningEfforts: { values: efforts, recommended: efforts[0] } } } } } : {}) })
  return [{ id: 'model', currentValue: model, options: Object.entries(behaviour.defaults.models).map(entry) },
    ...(effort ? [{ id: 'effort', category: 'thought_level', currentValue: effort, options: [] }] : [])]
}

const handlers = {
  initialize: id => send({ id, result: { protocolVersion: 1, ...(behaviour.bridge ? { agentCapabilities: { mcpCapabilities: { acp: true } } } : {}), _meta: behaviour.noSteering ? {} : { steering: { supported: true } } } }),
  'providers/set': id => send({ id, result: {} }),
  'session/new': async (id, params) => { sessionId = 'new-session';
    if (behaviour.defaults) return send({ id, result: { sessionId, configOptions: defaultOptions(behaviour.defaults.model, behaviour.defaults.effort) } });
    if (behaviour.commands) setTimeout(() => update(sessionId, { sessionUpdate: 'available_commands_update', availableCommands: behaviour.commands }), 20);
    if (behaviour.stdioBridge && !behaviour.skipBridge) await startBridge(params.mcpServers.find(server => server.name === 'clankit_tools')).request('tools/list', {}); if (behaviour.bridgeStartupFails) update(sessionId, { sessionUpdate: 'tool_call', title: 'mcp__clankit__startup', status: 'failed' }); send({ id, result: { sessionId, configOptions: [{ id: 'mode', options: [{ value: 'agent', name: 'Agent' }] }, { id: 'model', options: [{ value: 'small', name: 'Small' }] }] } }) },
  'session/load': (id, params) => {
    if (behaviour.loadFails) return send({ id, error: { code: -32602, message: 'Session not found' } })
    if (behaviour.loadInUse) return send({ id, error: { code: -32600, message: 'Invalid request: This Codex session is in use by another Codex client: thread old already has an active writer' } })
    sessionId = params.sessionId
    for (const body of behaviour.loadUpdates || []) update(sessionId, body)
    chunk(sessionId, 'replayed history')
    send({ id, result: {} })
  },
  'session/close': (id, params) => {
    if (behaviour.closeMarker) require('fs').writeFileSync(behaviour.closeMarker, params.sessionId)
    send({ id, result: {} })
  },
  'session/set_config_option': (id, params) => {
    if (params.value === 'bad') return send({ id, error: { code: -32602, message: 'Unknown value' } })
    if (behaviour.defaults && params.configId === 'model') return send({ id, result: { configOptions: defaultOptions(params.value, behaviour.defaults.afterSwitch[params.value]) } })
    // The thinking levels offered depend on the selected model.
    if (behaviour.efforts && params.configId === 'model') return send({ id, result: { configOptions: [{ id: behaviour.effortId, category: 'thought_level', options: behaviour.efforts.map(value => ({ value, name: value })) }] } })
    send({ id, result: {} })
  },
  'session/prompt': (id, params) => {
    promptId = id
    if (behaviour.mcpList && params.prompt[0].text === '/mcp') { chunk(sessionId, behaviour.mcpList); return send({ id, result: { stopReason: 'end_turn' } }) }
    if (behaviour.echoConfig) { chunk(sessionId, process.env.CODEX_CONFIG || '{}'); return send({ id, result: { stopReason: 'end_turn' } }) }
    if (behaviour.leakText) { chunk(sessionId, behaviour.leakText); return send({ id, result: { stopReason: 'end_turn' } }) }
    if (behaviour.stdioBridge && behaviour.leakToken) { chunk(sessionId, 'token ' + mcp.token); return send({ id, result: { stopReason: 'end_turn' } }) }
    if (behaviour.stdioBridge && behaviour.bridgeCall) {
      return mcp.request('tools/call', { name: 'manage_mcp', arguments: { action: 'create_server' } }).then(reply => { chunk(sessionId, reply.result.content[0].text); send({ id, result: { stopReason: 'end_turn' } }) })
    }
    if (behaviour.authRequired) return send({ id, error: { code: -32000, message: 'Authentication required' } })
    if (behaviour.exit) process.exit(3)
    if (behaviour.bridge && !behaviour.echoLog) {
      const newSession = log.find(([method]) => method === 'session/new')
      send({ id: 'mcp-1', method: 'mcp/message', params: { serverId: newSession[1].mcpServers[0].serverId, requestId: 'inner-1', sessionId, method: behaviour.bridgeCall ? 'tools/call' : 'tools/list', params: { ...(behaviour.bridgeCall ? { name: 'manage_mcp', arguments: { action: 'create_server', server: { name: 'example', env: { SECRET: 'private' } } } } : {}), _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } } } })
      if (behaviour.bridgeCancel) send({ method: '$/cancel_request', params: { requestId: 'mcp-1' } })
      return
    }
    if (behaviour.taskApproval) {
      const { server, tool } = behaviour.taskApproval
      update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'exec-1', title: `mcp.${server}.${tool}`, kind: 'execute', status: 'in_progress', rawInput: { server, tool }, _meta: { is_mcp_tool_call: true } })
      return send({ id: 'perm-1', method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 'exec-1', kind: 'execute' }, _meta: { is_mcp_tool_approval: true }, options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }, { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' }] } })
    }
    if (behaviour.permission) {
      return send({ id: 'perm-1', method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 't1', title: 'Run ls', kind: 'execute', rawInput: { command: 'ls' } }, options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }] } })
    }
    if (behaviour.hang) return chunk(sessionId, 'working')
    if (behaviour.echoLog) { chunk(sessionId, JSON.stringify(log)); return send({ id, result: { stopReason: 'end_turn' } }) }
    for (const body of behaviour.updates || []) update(sessionId, body)
    chunk(sessionId, 'hello')
    send({ id, result: { stopReason: 'end_turn', ...(behaviour.usage ? { usage: behaviour.usage } : {}), ...(behaviour.quota ? { _meta: { quota: behaviour.quota } } : {}) } })
  },
  'session/cancel': () => {
    if (!behaviour.ignoreCancel) send({ id: promptId, result: { stopReason: 'cancelled' } })
  },
  '_session/steering': (id, params) => {
    send({ id, result: { outcome: 'injected' } })
    chunk(sessionId, `steered:${params.prompt[0].text}:${params._meta.steering.idleBehavior}`)
    for (const block of params.prompt.slice(1)) chunk(sessionId, `block:${block.text}`)
    send({ id: promptId, result: { stopReason: 'end_turn' } })
  },
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (!message.method) {
    // The answer to a permission request ends the turn and is echoed for the test.
    chunk(sessionId, `answer:${JSON.stringify(message.result)}`)
    if (!behaviour.ignoreCancel) send({ id: promptId, result: { stopReason: message.result?.outcome?.outcome === 'cancelled' ? 'cancelled' : 'end_turn' } })
    return
  }
  log.push([message.method, message.params])
  const handler = handlers[message.method]
  if (handler) handler(message.id, message.params)
  else if (message.id !== undefined) send({ id: message.id, error: { code: -32601, message: 'unknown method' } })
})
process.stdin.on('end', () => process.exit(0))
