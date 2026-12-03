// @vitest-environment node
import { expect, it } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { toAcpServers } = require('../mcpConfig')

it('converts assigned enabled servers to isolated ACP names and transport settings', () => {
  const result = toAcpServers([
    { id: 'one', name: 'First', command: 'node', args: ['server.js'], env: { TOKEN: 'secret' } },
    { id: 'two', name: 'Second', url: 'https://example.test/mcp', headers: { Authorization: 'private' } },
    { id: 'off', name: 'Disabled', enabled: false, command: 'node' },
  ])
  expect(result).toHaveLength(2)
  expect(result[0]).toMatchObject({ name: 'clankit_one', command: 'node', args: ['server.js'], env: [{ name: 'TOKEN', value: 'secret' }] })
  expect(result[1]).toMatchObject({ name: 'clankit_two', type: 'http', url: 'https://example.test/mcp', headers: [{ name: 'Authorization', value: 'private' }] })
})

it('rejects invalid or colliding server names without returning credentials', () => {
  expect(() => toAcpServers([{ id: 'a/b', command: 'node' }, { id: 'a?b', command: 'node' }])).toThrow()
  expect(() => toAcpServers([{ id: 'x', env: { SECRET: 'private' } }])).toThrow(/server/i)
})
