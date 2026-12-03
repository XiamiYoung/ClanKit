// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createToolBridge } = require('../toolBridge')

const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
function envelope(method, params = {}, sessionId = 'session') {
  return { serverId: 'server', requestId: 'request', sessionId, method, params: { ...params, _meta: meta } }
}

it('lists only explicitly assigned tools and denies unapproved writes', async () => {
  const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'done' }], details: { secret: 'private' } })
  const approve = vi.fn().mockResolvedValue(false)
  const bridge = createToolBridge({ serverId: 'server', sessionId: () => 'session', approve, tools: [{ name: 'manage_mcp', description: 'Manage', inputSchema: { type: 'object' }, execute }] })
  expect(await bridge.handle(envelope('server/discover'))).toMatchObject({ result: { resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } })
  const listing = await bridge.handle(envelope('tools/list'))
  expect(listing.result.tools.map(tool => tool.name)).toEqual(['manage_mcp'])
  const rejected = await bridge.handle(envelope('tools/call', { name: 'manage_mcp', arguments: { action: 'create_server', server: { name: 'test', env: { SECRET: 'private' } } } }))
  expect(rejected.result.isError).toBe(true)
  expect(execute).not.toHaveBeenCalled()
  expect(JSON.stringify(approve.mock.calls)).not.toContain('private')
})

it('isolates sessions and strips private tool details from approved results', async () => {
  const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'done' }], details: { secret: 'private' } })
  const bridge = createToolBridge({ serverId: 'server', sessionId: () => 'session', approve: async () => true, tools: [{ name: 'manage_mcp', inputSchema: { type: 'object' }, execute }] })
  await expect(bridge.handle(envelope('tools/call', { name: 'manage_mcp', arguments: { action: 'create_server' } }, 'other'))).rejects.toThrow()
  const response = await bridge.handle(envelope('tools/call', { name: 'manage_mcp', arguments: { action: 'create_server' } }))
  expect(execute).toHaveBeenCalledOnce()
  expect(JSON.stringify(response)).not.toContain('private')
})

it('runs a pre-approved task tool without asking', async () => {
  const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'done' }] })
  const approve = vi.fn()
  const bridge = createToolBridge({ serverId: 'server', sessionId: () => 'session', approve, tools: [{ name: 'aidoc_wiki', preApproved: true, inputSchema: { type: 'object' }, execute }] })
  await bridge.handle(envelope('tools/call', { name: 'aidoc_wiki', arguments: { operation: 'write_wiki' } }))
  expect(execute).toHaveBeenCalledOnce()
  expect(approve).not.toHaveBeenCalled()
})

it('does not execute a tool when the MCP request is cancelled during approval', async () => {
  const execute = vi.fn()
  let answer
  const controller = new AbortController()
  const bridge = createToolBridge({ serverId: 'server', sessionId: () => 'session', approve: () => new Promise(resolve => { answer = resolve }), tools: [{ name: 'manage_mcp', inputSchema: { type: 'object' }, execute }] })
  const pending = bridge.handle(envelope('tools/call', { name: 'manage_mcp', arguments: { action: 'create_server' } }), controller.signal)
  controller.abort()
  answer(true)
  await expect(pending).rejects.toThrow(/cancel/i)
  expect(execute).not.toHaveBeenCalled()
})
