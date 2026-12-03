// @vitest-environment node
import { expect, it } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createStreamRedactor } = require('../streamRedactor')

it('redacts credentials split across streamed chunks', () => {
  const filter = createStreamRedactor(['private-token'])
  const output = filter.write('value pri') + filter.write('vate-') + filter.write('token done') + filter.flush()
  expect(output).toBe('value [redacted] done')
})

it('redacts overlapping and short credentials', () => {
  const filter = createStreamRedactor(['secret', 'secret-long', 'x'])
  const output = filter.write('secret-') + filter.write('long x') + filter.flush()
  expect(output).toBe('[redacted] [redacted]')
})

const { secretValues } = require('../streamRedactor')
const server = (env = {}, extra = {}) => ({
  name: 's', env: Object.entries(env).map(([name, value]) => ({ name, value })), ...extra,
})

it('leaves ordinary MCP settings readable', () => {
  expect(secretValues([server({ DEBUG: '1', NODE_ENV: 'production', ROOT_DIR: 'C:\Users\me\project', API_KEY: '1' }, { args: ['server.js', '--port', '8080'] })])).toEqual([])
})

it('collects credentials from environment, headers, URLs and arguments', () => {
  const values = secretValues([
    server({ API_TOKEN: 'private-token', DATABASE_URL: 'postgres://admin:hunter22@db/app', UPSTREAM: 'Zx81kQ0pLm3vNa7TbR5yWc2d' }),
    server({}, { headers: [{ name: 'Authorization', value: 'Bearer abc123def456' }], url: 'https://alice:wonderland@host/mcp?api_key=q-secret-9&page=2' }),
    server({}, { args: ['--api-key=argsecret1', '--token', 'argsecret2'] }),
  ])
  expect(values).toEqual(expect.arrayContaining([
    'private-token', 'hunter22', 'Zx81kQ0pLm3vNa7TbR5yWc2d', 'Bearer abc123def456', 'abc123def456',
    'wonderland', 'q-secret-9', 'argsecret1', 'argsecret2',
  ]))
  expect(values).not.toContain('2')
  expect(values).not.toContain('admin')
})
