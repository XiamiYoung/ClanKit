/**
 * Turns ACP session updates into the chunks the chat window already renders. Thoughts, echoed user
 * messages and the text of the tool's own subagents are dropped.
 */
const MAX_RESULT_CHARS = 20000

const isEmpty = input => !input || (typeof input === 'object' && Object.keys(input).length === 0)

function describeContent(content) {
  return (content || []).map(item => {
    if (item.type === 'content') return item.content?.text || ''
    if (item.type === 'diff') return `${item.oldText == null ? 'Created' : 'Edited'} ${item.path}\n${item.newText ?? ''}`
    return ''
  }).filter(Boolean).join('\n')
}

function resultText(call) {
  let text = describeContent(call.content)
  if (!text && call.rawOutput != null) text = typeof call.rawOutput === 'string' ? call.rawOutput : JSON.stringify(call.rawOutput, null, 2)
  if (text.length > MAX_RESULT_CHARS) text = `${text.slice(0, MAX_RESULT_CHARS)}\n[truncated: ${text.length - MAX_RESULT_CHARS} more chars omitted]`
  return call.status === 'failed' ? `Error: ${text || 'the tool failed'}` : text
}

function createChunkMapper(emit) {
  const calls = new Map()
  let lastMessageId = null

  function announce(call) {
    if (call.announced) return
    call.announced = true
    const input = isEmpty(call.rawInput) ? { title: call.title || '' } : call.rawInput
    call.input = input
    emit({ type: 'tool_call', toolCallId: call.toolCallId, name: call.name, input })
  }

  return function map(update) {
    const kind = update?.sessionUpdate
    if (kind === 'agent_message_chunk') {
      if (update._meta?.claudeCode?.parentToolUseId || update.content?.type !== 'text' || !update.content.text) return
      const separate = lastMessageId && update.messageId && update.messageId !== lastMessageId
      lastMessageId = update.messageId || lastMessageId
      emit({ type: 'text', text: `${separate ? '\n\n' : ''}${update.content.text}` })
      return
    }
    if (kind !== 'tool_call' && kind !== 'tool_call_update') return

    const known = calls.get(update.toolCallId) || { toolCallId: update.toolCallId }
    // Updates carry only what changed.
    const call = { ...known, ...Object.fromEntries(Object.entries(update).filter(([, value]) => value != null)) }
    call.name = known.name || update._meta?.claudeCode?.toolName || call.title || call.kind || 'tool'
    calls.set(update.toolCallId, call)

    const done = call.status === 'completed' || call.status === 'failed'
    // The input can arrive after the call itself; wait for it unless the call has already ended.
    if (!isEmpty(call.rawInput) || done) announce(call)
    if (done && !call.reported) {
      call.reported = true
      emit({ type: 'tool_result', toolCallId: call.toolCallId, name: call.name, input: call.input, result: resultText(call) })
    }
  }
}

module.exports = { createChunkMapper }
