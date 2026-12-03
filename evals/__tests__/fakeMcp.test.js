import { describe, it, expect, afterAll } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { startFakeMcp } = require('../driver/fakeMcp.cjs')
const { mcpManager } = require('../../electron/agent/mcp/McpManager')

const definition = {
  id: 'office', name: 'office-suite',
  tools: [
    { name: 'lookup_room', description: 'Find the room booked for a meeting.', inputSchema: { type: 'object', properties: { meeting: { type: 'string' } } }, response: 'Room Juniper 4', rules: [{ when: 'Budget', response: 'Room Cedar 2' }] },
    { name: 'list_printers', description: 'List printers.', response: 'none' },
  ],
}

describe('startFakeMcp', () => {
  let fake
  afterAll(async () => { await mcpManager.stopAll(); await fake?.close() })

  it('serves tools to the app MCP manager and records each call', async () => {
    const calls = []
    fake = await startFakeMcp([definition], calls)
    expect(fake.servers).toEqual([{ id: 'office', name: 'office-suite', url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/office$/) }])
    const schemas = await mcpManager.getToolSchemas(fake.servers)
    expect(schemas.map(s => s.tool.name)).toEqual(['lookup_room', 'list_printers'])
    const result = await mcpManager.callTool('office', 'lookup_room', { meeting: 'Budget review' }, fake.servers[0])
    expect(JSON.stringify(result)).toContain('Room Cedar 2')
    expect(calls).toEqual([{ tool: 'lookup_room', method: 'MCP', url: '/office', body: { meeting: 'Budget review' } }])
  }, 20000)

  it('runs only registered local handlers and still records the request', async () => {
    const calls = []
    const local = await startFakeMcp([definition], calls, {
      'office/list_printers': async () => ({ content: [{ type: 'text', text: 'test result' }] }),
    })
    try {
      const res = await fetch(local.servers[0].url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_printers', arguments: {} } }) })
      expect((await res.json()).result.content[0].text).toBe('test result')
      expect(calls).toEqual([{ tool: 'list_printers', method: 'MCP', url: '/office', body: {} }])
    } finally { await local.close() }
  })
})
