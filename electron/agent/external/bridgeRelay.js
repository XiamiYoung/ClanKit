'use strict'

/**
 * The main-process end of the tool bridge for tools that cannot take MCP over ACP (Codex): they
 * start bridgeProxy.js as an ordinary stdio MCP server, which calls back here over a local pipe.
 * Each session has its own pipe and token.
 */
const crypto = require('crypto')
const fs = require('fs')
const net = require('net')
const os = require('os')
const path = require('path')
const readline = require('readline')
const { unpacked } = require('./backends')

// Unlikely to collide with a server in the user's own configuration, which Codex would prefer.
const SERVER_NAME = 'clankit_tools'

function createBridgeRelay({ bridge }) {
  const token = crypto.randomBytes(32).toString('hex')
  const name = `clankit-bridge-${crypto.randomBytes(12).toString('hex')}`
  const address = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`)
  const sockets = new Set()
  let markListed
  const listedOnce = new Promise(resolve => { markListed = resolve })
  let server = null
  let markClosed
  const closedEarly = new Promise(resolve => { markClosed = resolve })

  const sameToken = value => typeof value === 'string' && value.length === token.length &&
    crypto.timingSafeEqual(Buffer.from(value), Buffer.from(token))

  function serve(socket) {
    sockets.add(socket)
    const calls = new Map()
    let trusted = false
    const send = message => { if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`) }
    socket.on('error', () => {})
    socket.on('close', () => {
      sockets.delete(socket)
      for (const controller of calls.values()) controller.abort()
    })
    readline.createInterface({ input: socket }).on('line', async line => {
      if (socket.destroyed) return
      let message
      try { message = JSON.parse(line) } catch { return socket.destroy() }
      if (!trusted) {
        if (!sameToken(message?.token)) return socket.destroy()
        trusted = true
        return
      }
      if (message.method === 'cancel') return calls.get(message.id)?.abort()
      if (message.method === 'list') {
        send({ id: message.id, result: { tools: bridge.list() } })
        return markListed()
      }
      if (message.method !== 'call') return send({ id: message.id, error: { code: -32601, message: 'Unsupported method' } })
      const controller = new AbortController()
      calls.set(message.id, controller)
      try {
        const response = await bridge.call({ ...message.params, toolCallId: crypto.randomUUID() }, controller.signal)
        send({ id: message.id, ...response })
      } catch (error) {
        send({ id: message.id, error: { code: controller.signal.aborted ? -32800 : -32603, message: error.message } })
      } finally {
        calls.delete(message.id)
      }
    })
  }

  return {
    token,
    /** Listen, and return the MCP server definition to give the session. */
    async start() {
      server = net.createServer(serve)
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(address, resolve)
      })
      if (process.platform !== 'win32') fs.chmodSync(address, 0o600)
      return {
        name: SERVER_NAME,
        command: process.execPath,
        args: [unpacked(path.join(__dirname, 'bridgeProxy.js'))],
        env: [
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
          { name: 'CLANKIT_BRIDGE_PIPE', value: address },
          { name: 'CLANKIT_BRIDGE_TOKEN', value: token },
        ],
      }
    },
    /** Resolves once the tool has read the tool list; a tool that skipped the server never does. */
    listed(timeoutMs) {
      let timer
      const failed = () => Object.assign(new Error('The ClanKit tool bridge failed to start.'), { code: 'bridge_failed' })
      return Promise.race([
        listedOnce,
        closedEarly.then(() => { throw failed() }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(failed()), timeoutMs) }),
      ]).finally(() => clearTimeout(timer))
    },
    async close() {
      if (!server) return
      const closing = server
      server = null
      markClosed()
      const closed = new Promise(resolve => closing.close(resolve))
      for (const socket of sockets) socket.destroy()
      await closed
    },
  }
}

module.exports = { createBridgeRelay, SERVER_NAME }
