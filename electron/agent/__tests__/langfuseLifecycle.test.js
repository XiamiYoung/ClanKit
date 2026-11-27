// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import http from 'node:http'
const require = createRequire(import.meta.url)
const tracing = require('../observability/tracing')

describe('optional Langfuse lifecycle', () => {
  it('does not alter a loop when disabled or misconfigured', async () => {
    for (const settings of [undefined, { enabled: false }, { enabled: true }]) {
      const run = async () => 'untouched'
      const loop = { config: { langfuse: settings }, run }
      tracing.enableLoopTracing(loop, {})
      expect(loop.run).toBe(run)
      expect(await loop.run()).toBe('untouched')
    }
  })

  it('keeps successful agent work when the local exporter rejects telemetry', async () => {
    const server = http.createServer((request, response) => {
      request.resume()
      response.writeHead(401, { Connection: 'close' })
      response.end('Unauthorized')
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    let executions = 0
    const loop = {
      config: { langfuse: { enabled: true, baseUrl: `http://127.0.0.1:${server.address().port}`, publicKey: 'pk-test', secretKey: 'sk-test' } },
      async run() { executions++; return 'artifact-created' },
    }
    try {
      tracing.enableLoopTracing(loop, {})
      expect(await loop.run([], [], [], () => {})).toBe('artifact-created')
      await tracing.flushTracing()
      expect(executions).toBe(1)
      expect(loop.lastTraceId).toMatch(/^[a-f0-9]{32}$/)
    } finally {
      await tracing.shutdownTracing()
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
  }, 15000)
})
