/**
 * How earlier tool calls reach the model. They arrive as `toolCalls` on a stored assistant reply and are
 * never written into the reply itself: a model that sees such text in its own voice can write more of it
 * instead of calling tools.
 */

// Providers whose APIs are known to accept tool calls the current request did not make. DeepSeek, for one,
// requires its reasoning text beside every earlier call, which stored history does not have.
const NATIVE_PROVIDERS = new Set(['anthropic', 'openai_official', 'openai_chatgpt'])

const RECORD_HEADER = '[App record of the tools you ran in your previous reply. Added by the app; never write such a record yourself.'
const RECORD_PATTERN = /\[(?:Tool execution log from this response:|App record of the tools you ran)/
const NO_TEXT = '(no further reply)'
const NO_RESULT = '(no result recorded)'

const RETRY_PROMPT = '[App notice] Your last reply wrote a tool record as text, but no tool was called, so none of it happened. Call the tools now, or say plainly that you did not do it.'

const hasToolRecord = text => RECORD_PATTERN.test(String(text || ''))

const safeName = name => String(name || 'tool').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)

const asInput = input => (input && typeof input === 'object' && !Array.isArray(input) ? input : (input ? { input } : {}))

function asBlocks(message, calls, index) {
  const uses = calls.map((call, i) => ({ type: 'tool_use', id: `history_${index}_${i}`, name: safeName(call.name), input: asInput(call.input) }))
  const results = calls.map((call, i) => ({
    type: 'tool_result', tool_use_id: uses[i].id, content: call.output || NO_RESULT, ...(call.ok === false ? { is_error: true } : {}),
  }))
  // The reply closes the exchange: without it the next user message would read as part of the tool turn.
  return [{ role: 'assistant', content: uses }, { role: 'user', content: results }, { ...message, content: message.content || NO_TEXT }]
}

function asRecord(calls) {
  const lines = calls.map((call, i) => `${i + 1}. ${call.ok === false ? '✗' : '✓'} ${call.name}(${JSON.stringify(call.input ?? {})}) → ${call.output || NO_RESULT}`)
  return `${RECORD_HEADER}\n${lines.join('\n')}\n]`
}

const withNote = (message, note) => ({
  ...message,
  content: Array.isArray(message.content) ? [{ type: 'text', text: note }, ...message.content] : `${note}\n\n${message.content}`,
})

/** Replace every `toolCalls` field with provider tool blocks (`native`) or an app record before the next user message. */
function expandToolHistory(messages, { native }) {
  const out = []
  let pending = []
  messages.forEach((message, index) => {
    const { toolCalls, ...rest } = message
    if (rest.role === 'user' && pending.length) {
      out.push(withNote(rest, pending.join('\n\n')))
      pending = []
    } else if (!toolCalls?.length) {
      out.push(rest)
    } else if (native) {
      out.push(...asBlocks(rest, toolCalls, index))
    } else {
      pending.push(asRecord(toolCalls))
      out.push({ ...rest, content: rest.content || NO_TEXT })
    }
  })
  if (pending.length) out.push({ role: 'user', content: pending.join('\n\n') })
  return out
}

module.exports = { NATIVE_PROVIDERS, RETRY_PROMPT, expandToolHistory, hasToolRecord }
