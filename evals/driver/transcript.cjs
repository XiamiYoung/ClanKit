/**
 * Turns agent chunks into stored chat messages, covering the parts of the renderer's chunk handler
 * that decide what later turns see. Full renderer fidelity is planned separately.
 */
const crypto = require('crypto')

function createTranscript(messages = []) {
  const open = new Map() // agentId -> streaming assistant message

  const messageFor = agentId => {
    let message = open.get(agentId)
    if (!message) {
      const now = Date.now()
      message = { id: crypto.randomUUID(), role: 'assistant', agentId, content: '', segments: [], streaming: true, timestamp: now, createdAt: now }
      open.set(agentId, message)
      messages.push(message)
    }
    return message
  }

  function apply(chunk) {
    // Sub-agent output never belongs to the parent message.
    if (!chunk || chunk.subagentId) return
    const agentId = chunk.agentId || null
    if (chunk.type === 'agent_start') {
      messageFor(agentId)
    } else if (chunk.type === 'text' && chunk.text) {
      const message = messageFor(agentId)
      message.content += chunk.text
      const last = message.segments.at(-1)
      if (last?.type === 'text') last.content += chunk.text
      else message.segments.push({ type: 'text', content: chunk.text })
    } else if (chunk.type === 'tool_call') {
      messageFor(agentId).segments.push({ type: 'tool', name: chunk.name, input: chunk.input ?? {}, output: undefined, toolCallId: chunk.toolCallId || null })
    } else if (chunk.type === 'tool_result') {
      const segments = messageFor(agentId).segments
      const segment = segments.findLast(s => s.type === 'tool' && s.toolCallId === chunk.toolCallId) || segments.findLast(s => s.type === 'tool')
      if (!segment) return
      segment.output = typeof chunk.result === 'string' ? chunk.result : JSON.stringify(chunk.result, null, 2)
      if (chunk.result?.isError || segment.output?.startsWith('Error:')) segment.isError = true
    } else if (chunk.type === 'agent_error') {
      messageFor(agentId).errorDetail = chunk.error || chunk.errorCode || 'agent error'
    } else if (chunk.type === 'agent_end') {
      const message = open.get(agentId)
      if (!message) return
      open.delete(agentId)
      message.streaming = false
      if (!message.content && !message.errorDetail && !message.segments.some(s => s.type === 'tool')) messages.splice(messages.indexOf(message), 1)
    }
  }

  return { apply, messages }
}

module.exports = { createTranscript }
