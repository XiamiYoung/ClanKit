import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { createBridge } from './invoke-bridge.mjs'

test('adapts the AWS Invoke route and preserves evaluator result', async () => {
  const received = []
  const server = createBridge({ endpoint: 'http://rie:8080', invoke: async (url, options) => {
    received.push({ url, body: JSON.parse(options.body.toString()) })
    return new Response('{"scores":[{"name":"ok","value":1}]}')
  } })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    const invalid = await fetch(`${base}/2015-03-31/functions/unknown/invocations`, { method: 'POST' })
    assert.equal(invalid.status, 404)
    const response = await fetch(`${base}/2015-03-31/functions/code-based-eval-executor-node/invocations?Qualifier=$LATEST`, { method: 'POST', body: '{"payload":{"input":1}}' })
    assert.deepEqual(await response.json(), { scores: [{ name: 'ok', value: 1 }] })
    assert.equal(response.headers.get('x-amz-executed-version'), '$LATEST')
    assert.deepEqual(received, [{ url: 'http://rie:8080/2015-03-31/functions/function/invocations', body: { payload: { input: 1 } } }])
  } finally { server.closeAllConnections(); server.close() }
})
