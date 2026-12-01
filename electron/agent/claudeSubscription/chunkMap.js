'use strict'

const tokens = (inputTokens = 0, outputTokens = 0, cacheReadInputTokens = 0, cacheCreationInputTokens = 0) =>
  ({ inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens })
const fromApi = usage =>
  tokens(usage?.input_tokens, usage?.output_tokens, usage?.cache_read_input_tokens, usage?.cache_creation_input_tokens)
const isEmpty = usage => Object.values(usage).every(value => !value)

/** Turns the messages of one SDK turn into ClanKit chunks and collects the turn's result. */
function createChunkMapper() {
  let text = ''
  let model = null
  let finished = null
  const streamedIds = new Set()
  const streamed = [] // usage of each message as reported while it streamed

  function textChunk(value) {
    text += value
    return { type: 'text', text: value }
  }

  function fromStream(event) {
    if (event.type === 'message_start') {
      model = event.message.model
      streamedIds.add(event.message.id)
      streamed.push(fromApi(event.message.usage))
    } else if (event.type === 'message_delta') {
      const current = streamed[streamed.length - 1]
      if (current && event.usage?.output_tokens) current.outputTokens = event.usage.output_tokens
    } else if (event.type === 'content_block_start' && event.content_block.type === 'thinking') {
      return [{ type: 'thinking_start' }]
    } else if (event.type === 'content_block_delta') {
      if (event.delta.type === 'text_delta') return [textChunk(event.delta.text)]
      if (event.delta.type === 'thinking_delta') return [{ type: 'thinking', text: event.delta.thinking }]
    }
    return []
  }

  return {
    push(message) {
      if (message.parent_tool_use_id) return []
      if (message.type === 'stream_event') return fromStream(message.event)
      // The SDK can answer without streaming; error messages are reported as errors instead.
      if (message.type === 'assistant' && !message.error && !streamedIds.has(message.message.id)) {
        return message.message.content.filter(block => block.type === 'text' && block.text).map(block => textChunk(block.text))
      }
      if (message.type === 'result') finished = message
      return []
    },

    result() {
      let usage = fromApi(finished?.usage)
      let estimated = false
      // An interrupted turn ends with a usage of zero.
      if (isEmpty(usage)) {
        estimated = true
        usage = streamed.length
          ? streamed.reduce((sum, one) => tokens(
            sum.inputTokens + one.inputTokens, sum.outputTokens + one.outputTokens,
            sum.cacheReadInputTokens + one.cacheReadInputTokens, sum.cacheCreationInputTokens + one.cacheCreationInputTokens), tokens())
          : tokens(0, Math.ceil(text.length / 4))
      }
      const windows = finished?.modelUsage ?? {}
      const entries = Object.values(windows)
      const answered = windows[model] ?? (entries.length === 1 ? entries[0] : null)
      return { text, usage: { ...usage, estimated }, contextWindow: answered?.contextWindow || null }
    },
  }
}

module.exports = { createChunkMapper }
