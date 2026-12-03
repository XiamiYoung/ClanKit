// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import net from 'node:net'
import readline from 'node:readline'

const require = createRequire(import.meta.url)
const { createToolBridge } = require('../toolBridge')
const { createBridgeRelay } = require('../bridgeRelay')

const cleanups = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function relayFor(tools, approve = async () => true) {
  const bridge = createToolBridge({ serverId: 'server', sessionId: () => 'session', tools, approve })
  const relay = createBridgeRelay({ bridge })
  const server = await relay.start()
  cleanups.push(() => relay.close())
  return { relay, server }
}

// Plays the role of Codex: starts the stdio MCP server and speaks MCP to it.
function mcpClient(server, overrides = {}) {
  const env = { ...process.env, ...Object.fromEntries(server.env.map(item => [item.name, item.value])), ...overrides }
  const child = spawn(server.command, server.args, { env, stdio: ['pipe', 'pipe', 'inherit'] })
  const pending = new Map()
  const exited = new Promise(resolve => child.on('exit', resolve))
  child.stdin.on('error', () => {})
  readline.createInterface({ input: child.stdout }).on('line', line => {
    const message = JSON.parse(line)
    pending.get(message.id)?.(message)
  })
  cleanups.push(async () => { child.kill(); await exited })
  let id = 0
  return {
    exited,
    send: message => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`),
    request(method, params) {
      const own = ++id
      const reply = new Promise(resolve => pending.set(own, resolve))
      this.send({ id: own, method, params })
      return reply
    },
  }
}

const tool = (execute = vi.fn(async () => ({ content: [{ type: 'text', text: 'done' }], details: { secret: 'private' } }))) => ({
  name: 'manage_mcp', description: 'Manage', inputSchema: { type: 'object' }, readActions: ['list'], execute,
})

describe('stdio tool bridge for Codex', () => {
  it('describes itself, lists the assigned tools and runs a call', async () => {
    const assigned = tool()
    const { relay, server } = await relayFor([assigned])
    expect(server).toMatchObject({ name: 'clankit_tools', command: process.execPath })
    expect(server.env).toEqual(expect.arrayContaining([{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }]))
    const client = mcpClient(server)
    expect((await client.request('initialize', { protocolVersion: '2025-06-18' })).result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} } })
    client.send({ method: 'notifications/initialized' })
    expect((await client.request('tools/list', {})).result.tools).toEqual([{ name: 'manage_mcp', description: 'Manage', inputSchema: { type: 'object' } }])
    await relay.listed(5000)
    const called = await client.request('tools/call', { name: 'manage_mcp', arguments: { action: 'list' } })
    expect(called.result).toEqual({ content: [{ type: 'text', text: 'done' }] })
    expect((await client.request('tools/call', { name: 'execute_shell', arguments: {} })).error.message).toContain('not assigned')
    expect((await client.request('resources/list', {})).error.code).toBe(-32601)
    expect((await client.request('ping', {})).result).toEqual({})
  })

  it('asks before a write and reports a refusal to the model', async () => {
    const assigned = tool()
    const approve = vi.fn(async () => false)
    const { server } = await relayFor([assigned], approve)
    const reply = await mcpClient(server).request('tools/call', { name: 'manage_mcp', arguments: { action: 'create_server' } })
    expect(reply.result.isError).toBe(true)
    expect(approve).toHaveBeenCalledOnce()
    expect(assigned.execute).not.toHaveBeenCalled()
  })

  it('cancels a call that is waiting for approval', async () => {
    const assigned = tool()
    let signal
    const { server } = await relayFor([assigned], request => new Promise(resolve => {
      signal = request.signal
      signal.addEventListener('abort', () => resolve(false))
    }))
    const client = mcpClient(server)
    client.send({ id: 77, method: 'tools/call', params: { name: 'manage_mcp', arguments: { action: 'create_server' } } })
    await vi.waitFor(() => expect(signal).toBeTruthy())
    client.send({ method: 'notifications/cancelled', params: { requestId: 77 } })
    await vi.waitFor(() => expect(signal.aborted).toBe(true))
    expect(assigned.execute).not.toHaveBeenCalled()
  })

  it('serves nobody without the token', async () => {
    const { server } = await relayFor([tool()])
    await mcpClient(server, { CLANKIT_BRIDGE_TOKEN: 'wrong' }).exited
    const socket = net.connect(server.env.find(item => item.name === 'CLANKIT_BRIDGE_PIPE').value)
    let received = ''
    socket.on('data', data => { received += data })
    socket.on('error', () => {})
    socket.write(`${JSON.stringify({ id: 1, method: 'list' })}\n`)
    await new Promise(resolve => socket.on('close', resolve))
    expect(received).toBe('')
  })

  it('keeps members apart and stops serving when closed', async () => {
    const first = await relayFor([tool()])
    const second = await relayFor([{ ...tool(), name: 'other_tool' }])
    const names = async client => (await client.request('tools/list', {})).result.tools.map(item => item.name)
    const client = mcpClient(first.server)
    expect(await names(client)).toEqual(['manage_mcp'])
    expect(await names(mcpClient(second.server))).toEqual(['other_tool'])
    const token = server => server.env.find(item => item.name === 'CLANKIT_BRIDGE_TOKEN').value
    expect(token(first.server)).not.toBe(token(second.server))
    await first.relay.close()
    await client.exited
  })

  it('gives up waiting for the list when closed', async () => {
    const { relay } = await relayFor([tool()])
    const waiting = relay.listed(60000)
    await relay.close()
    await expect(waiting).rejects.toMatchObject({ code: 'bridge_failed' })
  })

  it('reports when the tool never asks for the list', async () => {
    const { relay } = await relayFor([tool()])
    await expect(relay.listed(20)).rejects.toMatchObject({ code: 'bridge_failed' })
  })
})
