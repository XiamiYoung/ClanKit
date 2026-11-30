// Stands in for an ACP adapter process. FAKE_ACP (JSON) selects the behaviour under test.
const readline = require('readline')

const behaviour = JSON.parse(process.env.FAKE_ACP || '{}')
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const update = (sessionId, body) => send({ method: 'session/update', params: { sessionId, update: body } })
const chunk = (sessionId, text, extra = {}) => update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...extra })

const log = []
let promptId = null
let sessionId = null

const handlers = {
  initialize: id => send({ id, result: { protocolVersion: 1, _meta: behaviour.noSteering ? {} : { steering: { supported: true } } } }),
  'providers/set': id => send({ id, result: {} }),
  'session/new': id => { sessionId = 'new-session'; send({ id, result: { sessionId, configOptions: [{ id: 'mode', options: [{ value: 'agent', name: 'Agent' }] }, { id: 'model', options: [{ value: 'small', name: 'Small' }] }] } }) },
  'session/load': (id, params) => {
    if (behaviour.loadFails) return send({ id, error: { code: -32602, message: 'Session not found' } })
    sessionId = params.sessionId
    chunk(sessionId, 'replayed history')
    send({ id, result: {} })
  },
  'session/set_config_option': (id, params) => {
    if (params.value === 'bad') return send({ id, error: { code: -32602, message: 'Unknown value' } })
    send({ id, result: {} })
  },
  'session/prompt': id => {
    promptId = id
    if (behaviour.authRequired) return send({ id, error: { code: -32000, message: 'Authentication required' } })
    if (behaviour.exit) process.exit(3)
    if (behaviour.permission) {
      return send({ id: 'perm-1', method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 't1', title: 'Run ls', kind: 'execute', rawInput: { command: 'ls' } }, options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }] } })
    }
    if (behaviour.hang) return chunk(sessionId, 'working')
    if (behaviour.echoLog) { chunk(sessionId, JSON.stringify(log)); return send({ id, result: { stopReason: 'end_turn' } }) }
    for (const body of behaviour.updates || []) update(sessionId, body)
    chunk(sessionId, 'hello')
    send({ id, result: { stopReason: 'end_turn' } })
  },
  'session/cancel': () => {
    if (!behaviour.ignoreCancel) send({ id: promptId, result: { stopReason: 'cancelled' } })
  },
  '_session/steering': (id, params) => {
    send({ id, result: { outcome: 'injected' } })
    chunk(sessionId, `steered:${params.prompt[0].text}:${params._meta.steering.idleBehavior}`)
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
