import http from 'node:http'
import { randomUUID } from 'node:crypto'

// RIE exposes /functions/function/invocations rather than the AWS Invoke API
// used by Langfuse's AWS dispatcher. No evaluator source runs in this bridge.
export function createBridge({ endpoint = 'http://code-eval-lambda:8080', invoke = fetch } = {}) {
  let busy = false
  return http.createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/health') {
      response.writeHead(200).end('OK')
      return
    }
    if (request.method !== 'POST' || request.url?.split('?')[0] !== '/2015-03-31/functions/code-based-eval-executor-node/invocations') {
      response.writeHead(404, { 'content-type': 'application/json', 'x-amzn-errortype': 'ResourceNotFoundException' }).end('{"message":"Unknown local Lambda function"}')
      return
    }
    if (busy) {
      response.writeHead(429, { 'content-type': 'application/json', 'x-amzn-errortype': 'TooManyRequestsException' }).end('{"message":"Local evaluator concurrency is one"}')
      return
    }
    busy = true
    try {
      const chunks = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > 5.5 * 1024 * 1024) {
          response.writeHead(413, { 'x-amzn-errortype': 'RequestTooLargeException' }).end()
          return
        }
        chunks.push(chunk)
      }
      const payload = Buffer.concat(chunks)
      const envelope = JSON.parse(payload.toString('utf8'))
      const result = await invoke(`${endpoint}/2015-03-31/functions/function/invocations`, {
        method: 'POST', body: payload, headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000),
      })
      const body = await result.text()
      response.writeHead(result.status, {
        'content-type': 'application/json', 'x-amzn-requestid': randomUUID(), 'x-amz-executed-version': '$LATEST',
        ...(result.headers.get('lambda-runtime-function-error-type') ? { 'x-amz-function-error': 'Unhandled' } : {}),
      }).end(body)
      console.log(JSON.stringify({ event: 'local_lambda_invoke', evaluatorId: envelope.scope?.evaluatorId,
        jobExecutionId: envelope.execution?.jobExecutionId, status: result.status, responseBytes: Buffer.byteLength(body) }))
    } catch (error) {
      response.writeHead(503, { 'content-type': 'application/json', 'x-amzn-errortype': 'ServiceException' }).end(JSON.stringify({ message: error.message }))
    } finally { busy = false }
  })
}

if (process.argv[1]?.endsWith('invoke-bridge.mjs')) createBridge().listen(8080, '0.0.0.0')
