'use strict'

/**
 * A stdio MCP server with no tools of its own: it passes tool requests to ClanKit's main process
 * (bridgeRelay.js), which decides what is assigned and what needs approval. It runs as a separate
 * process, so it uses only Node's own modules.
 */
const net = require('net')
const readline = require('readline')

const socket = net.connect(process.env.CLANKIT_BRIDGE_PIPE || '')
const pending = new Map()
let nextId = 0

const reply = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const toRelay = message => socket.write(`${JSON.stringify(message)}\n`)

socket.on('error', () => process.exit(1))
socket.on('close', () => process.exit(0))
toRelay({ token: process.env.CLANKIT_BRIDGE_TOKEN || '' })

readline.createInterface({ input: socket }).on('line', line => {
  const message = JSON.parse(line)
  if (!pending.has(message.id)) return
  const requestId = pending.get(message.id)
  pending.delete(message.id)
  reply({ id: requestId, ...(message.error ? { error: message.error } : { result: message.result }) })
})

function forward(requestId, method, params) {
  const id = ++nextId
  pending.set(id, requestId)
  toRelay({ id, method, params })
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  let message
  try { message = JSON.parse(line) } catch { return }
  const { id, method, params } = message
  if (method === 'notifications/cancelled') {
    for (const [relayId, requestId] of pending) {
      if (requestId !== params?.requestId) continue
      // A cancelled request gets no answer.
      pending.delete(relayId)
      toRelay({ method: 'cancel', id: relayId })
    }
    return
  }
  if (id === undefined || !method) return
  if (method === 'initialize') {
    return reply({ id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'ClanKit', version: '1.0.0' } } })
  }
  if (method === 'ping') return reply({ id, result: {} })
  if (method === 'tools/list') return forward(id, 'list')
  if (method === 'tools/call') return forward(id, 'call', { name: params?.name, arguments: params?.arguments || {} })
  reply({ id, error: { code: -32601, message: 'Unsupported MCP method' } })
})
process.stdin.on('end', () => process.exit(0))
