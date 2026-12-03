import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import http from 'node:http'

const require = createRequire(import.meta.url)
const smoke = require('../runner/langfuse-smoke.cjs')

const config = {
  defaultProvider: 'primary',
  utilityModel: { provider: 'helper', model: 'helper-model' },
  providers: [
    { id: 'primary', type: 'anthropic', model: 'primary-model', apiKey: 'secret', baseURL: 'https://example.invalid' },
    { id: 'helper', type: 'custom', model: 'fallback-model', apiKey: 'secret', baseURL: 'https://example.invalid' },
  ],
}

describe('Langfuse smoke model selection', () => {
  it('prefers the configured utility model', () => {
    expect(smoke.resolveSmokeModel(config, {})).toMatchObject({ provider: { id: 'helper' }, model: 'helper-model' })
  })

  it('supports explicit provider and model selection without mixing utility settings', () => {
    expect(smoke.resolveSmokeModel(config, { provider: 'primary', model: 'explicit-model' })).toMatchObject({ provider: { id: 'primary' }, model: 'explicit-model' })
    expect(smoke.resolveSmokeModel(config, { provider: 'primary' }).model).toBe('primary-model')
  })

  it('falls back to the configured default provider when there is no utility model', () => {
    expect(smoke.resolveSmokeModel({ ...config, utilityModel: null }, {})).toMatchObject({ provider: { id: 'primary' }, model: 'primary-model' })
  })

  it('rejects unknown or disabled configured providers', () => {
    expect(() => smoke.resolveSmokeModel(config, { provider: 'missing' })).toThrow(/provider/i)
    expect(() => smoke.resolveSmokeModel({ providers: [{ ...config.providers[0], enabled: false }] }, {})).toThrow(/provider/i)
  })

  it('rejects a missing model instead of inventing one', () => {
    expect(() => smoke.resolveSmokeModel({ providers: [{ ...config.providers[0], model: '' }] }, {})).toThrow(/No configured model/)
  })
})

it('verifies a trace through the v4 observations API with bounded trace filtering', async () => {
  let requested
  const server = http.createServer((request, response) => {
    requested = new URL(request.url, 'http://localhost')
    response.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' })
    response.end(JSON.stringify({ data: [
      { id: 'root', traceId: 'trace-test', type: 'AGENT', parentObservationId: null },
      { id: 'gen', traceId: 'trace-test', type: 'GENERATION', parentObservationId: 'root' },
      { id: 'write', traceId: 'trace-test', type: 'TOOL', parentObservationId: 'root' },
      { id: 'read', traceId: 'trace-test', type: 'TOOL', parentObservationId: 'root' },
    ] }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const result = await smoke.verifyStoredTrace({ baseUrl: `http://127.0.0.1:${server.address().port}`, publicKey: 'pk-test', secretKey: 'sk-test' }, 'trace-test')
    expect(result).toMatchObject({ generationCount: 1, toolCount: 2 })
    expect(requested.pathname).toBe('/api/public/v2/observations')
    expect(requested.searchParams.get('traceId')).toBe('trace-test')
    expect(requested.searchParams.has('fromStartTime')).toBe(true)
    expect(requested.searchParams.has('toStartTime')).toBe(true)
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
})
