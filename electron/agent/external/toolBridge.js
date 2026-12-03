'use strict'

const PROTOCOL = '2026-07-28'

const cancelledError = () => Object.assign(new Error('MCP request cancelled'), { code: 'cancelled' })

/** The ClanKit tools one session may use, whichever way the external tool reaches them. */
function createToolBridge({ serverId, sessionId, tools, approve }) {
  const assigned = new Map((tools || []).map(tool => [tool.name, tool]))
  const list = () => [...assigned.values()].map(tool => ({ name: tool.name, description: tool.description || '', inputSchema: tool.inputSchema }))

  /** Run an assigned tool, after approval when it can change something. */
  async function call({ name, arguments: args, toolCallId }, signal) {
    if (signal?.aborted) throw cancelledError()
    const tool = assigned.get(name)
    if (!tool) return { error: { code: -32602, message: 'Tool is not assigned to this agent' } }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return { error: { code: -32602, message: 'Invalid tool arguments' } }
    const requested = tool.actionOf ? tool.actionOf(args) : args.action
    const action = typeof requested === 'string' ? requested : ''
    const needsApproval = tool.needsApproval ? tool.needsApproval(args) : !tool.preApproved && !tool.readActions?.includes(action)
    if (needsApproval) {
      const named = tool.targetOf ? tool.targetOf(args) : args.server?.name
      const target = typeof named === 'string' ? named : ''
      const allowed = await approve({ toolName: tool.name, action, target, signal })
      if (signal?.aborted) throw cancelledError()
      if (!allowed) return { result: { isError: true, content: [{ type: 'text', text: 'Permission denied' }] } }
    }
    if (signal?.aborted) throw cancelledError()
    const result = await tool.execute(toolCallId, args, signal)
    return { result: { content: Array.isArray(result?.content) ? result.content : [], ...(result?.isError ? { isError: true } : {}) } }
  }

  /** An MCP message carried over ACP. */
  async function handle(envelope, signal) {
    if (signal?.aborted) throw cancelledError()
    if (!envelope || envelope.serverId !== serverId || !envelope.requestId) throw new Error('Unknown MCP server')
    const meta = envelope.params?._meta
    if (meta?.['io.modelcontextprotocol/protocolVersion'] !== PROTOCOL || !meta?.['io.modelcontextprotocol/clientCapabilities']) {
      return { error: { code: -32602, message: 'Invalid MCP protocol metadata' } }
    }
    if (sessionId() && envelope.sessionId && envelope.sessionId !== sessionId()) throw new Error('Invalid MCP session')
    if (envelope.method === 'server/discover') {
      return { result: { resultType: 'complete', supportedVersions: [PROTOCOL], capabilities: { tools: {} }, _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'ClanKit', version: '1.0.0' } } } }
    }
    if (envelope.method === 'tools/list') return { result: { resultType: 'complete', tools: list() } }
    if (envelope.method !== 'tools/call') return { error: { code: -32601, message: 'Unsupported MCP method' } }
    if (!sessionId() || envelope.sessionId !== sessionId()) throw new Error('Invalid MCP session')
    const response = await call({ ...envelope.params, toolCallId: envelope.toolCallId || envelope.requestId }, signal)
    return response.result ? { result: { resultType: 'complete', ...response.result } } : response
  }

  return { handle, list, call }
}

module.exports = { createToolBridge }
