/**
 * Local stand-ins for MCP servers (streamable HTTP, JSON responses). Tool calls are recorded with the
 * other fake calls; nothing leaves the machine.
 */
const http = require('http')

async function respond(method, params, definition, record, handlers) {
  if (method === 'initialize') {
    return { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: definition.name, version: '1.0.0' } }
  }
  if (method === 'tools/list') {
    return { tools: definition.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema: inputSchema || { type: 'object', properties: {} } })) }
  }
  if (method === 'tools/call') {
    record(params.name, params.arguments || {})
    const tool = definition.tools.find(item => item.name === params.name)
    if (!tool) return { content: [{ type: 'text', text: `Unknown tool ${params.name}` }], isError: true }
    const handler = handlers[`${definition.id}/${params.name}`]
    if (handler) return handler(params.arguments || {})
    // The first rule whose text appears in the arguments decides the answer; otherwise the default does.
    const rule = tool.rules?.find(item => JSON.stringify(params.arguments || {}).includes(item.when))
    return { content: [{ type: 'text', text: String((rule || tool).response ?? 'ok') }] }
  }
  return {}
}

async function startFakeMcp(definitions = [], calls = [], handlers = {}) {
  if (!definitions.length) return { servers: [], close: async () => {} }
  const server = http.createServer((request, response) => {
    const definition = definitions.find(item => request.url === `/${item.id}`)
    // No server-initiated stream: clients that try to open one are told so.
    if (!definition || request.method !== 'POST') {
      response.writeHead(definition ? 405 : 404)
      return response.end()
    }
    let raw = ''
    request.on('data', chunk => { raw += chunk })
    request.on('end', async () => {
      const message = JSON.parse(raw)
      if (message.id === undefined) {
        response.writeHead(202)
        return response.end()
      }
      const record = (tool, body) => calls.push({ tool, method: 'MCP', url: request.url, body })
      let result
      try { result = await respond(message.method, message.params || {}, definition, record, handlers) }
      catch { result = { content: [{ type: 'text', text: 'Local tool failed.' }], isError: true } }
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return {
    servers: definitions.map(item => ({ id: item.id, name: item.name, url: `${base}/${item.id}` })),
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }),
  }
}

module.exports = { startFakeMcp }
