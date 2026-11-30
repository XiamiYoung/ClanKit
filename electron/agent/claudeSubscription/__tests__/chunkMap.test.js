import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createChunkMapper } = require('../chunkMap')

const stream = (event, parent = null) => ({ type: 'stream_event', event, parent_tool_use_id: parent })
const start = (id = 'm1', usage = { input_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 3, output_tokens: 1 }) =>
  stream({ type: 'message_start', message: { id, model: 'claude-haiku-5-5', usage } })
const delta = (value, parent) => stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: value } }, parent)
const assistant = (id, value, extra = {}) => ({
  type: 'assistant', parent_tool_use_id: null, message: { id, content: [{ type: 'text', text: value }] }, ...extra,
})
const result = (usage, modelUsage = { 'claude-haiku-5-5': { contextWindow: 1000000 } }) =>
  ({ type: 'result', subtype: 'success', is_error: false, usage, modelUsage })
const pushAll = (mapper, messages) => messages.flatMap(message => mapper.push(message))

describe('createChunkMapper', () => {
  it('turns text deltas into text chunks', () => {
    const mapper = createChunkMapper()
    expect(pushAll(mapper, [start(), delta('He'), delta('llo')]))
      .toEqual([{ type: 'text', text: 'He' }, { type: 'text', text: 'llo' }])
    expect(mapper.result().text).toBe('Hello')
  })

  it('passes thinking through', () => {
    const mapper = createChunkMapper()
    expect(pushAll(mapper, [
      stream({ type: 'content_block_start', content_block: { type: 'thinking' } }),
      stream({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hm' } }),
      stream({ type: 'content_block_delta', delta: { type: 'signature_delta', signature: 's' } }),
    ])).toEqual([{ type: 'thinking_start' }, { type: 'thinking', text: 'hm' }])
    expect(mapper.result().text).toBe('')
  })

  it('ignores messages of nested agents', () => {
    const mapper = createChunkMapper()
    expect(pushAll(mapper, [delta('inner', 'tool-1'), assistant('x', 'inner', { parent_tool_use_id: 'tool-1' })])).toEqual([])
    expect(mapper.result().text).toBe('')
  })

  it('does not repeat streamed text when the whole message arrives', () => {
    const mapper = createChunkMapper()
    expect(pushAll(mapper, [start('m1'), delta('Hi'), assistant('m1', 'Hi')])).toEqual([{ type: 'text', text: 'Hi' }])
    expect(mapper.result().text).toBe('Hi')
  })

  it('emits a message that never streamed', () => {
    const mapper = createChunkMapper()
    expect(mapper.push(assistant('m2', 'whole'))).toEqual([{ type: 'text', text: 'whole' }])
  })

  it('does not show the text of an error message', () => {
    const mapper = createChunkMapper()
    expect(mapper.push(assistant('m3', 'No such model', { error: 'model_not_found' }))).toEqual([])
  })

  it('reports the usage and context window of a finished turn', () => {
    const mapper = createChunkMapper()
    pushAll(mapper, [start(), delta('Hi'),
      result({ input_tokens: 2, output_tokens: 4, cache_read_input_tokens: 10, cache_creation_input_tokens: 613 })])
    expect(mapper.result()).toEqual({
      text: 'Hi',
      usage: { inputTokens: 2, outputTokens: 4, cacheReadInputTokens: 10, cacheCreationInputTokens: 613, estimated: false },
      contextWindow: 1000000,
    })
  })

  it('picks the context window of the model that answered', () => {
    const mapper = createChunkMapper()
    pushAll(mapper, [start(), result({ input_tokens: 1, output_tokens: 1 },
      { other: { contextWindow: 200000 }, 'claude-haiku-5-5': { contextWindow: 1000000 } })])
    expect(mapper.result().contextWindow).toBe(1000000)
  })

  it('leaves the context window unknown rather than guessing', () => {
    const mapper = createChunkMapper()
    pushAll(mapper, [start(), result({ input_tokens: 1, output_tokens: 1 }, { a: { contextWindow: 1 }, b: { contextWindow: 2 } })])
    expect(mapper.result().contextWindow).toBeNull()
  })

  it('uses the streamed usage when an interrupted turn reports zero', () => {
    const mapper = createChunkMapper()
    pushAll(mapper, [start(), delta('Hi'), stream({ type: 'message_delta', usage: { output_tokens: 9 } }),
      result({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, {})])
    expect(mapper.result().usage)
      .toEqual({ inputTokens: 5, outputTokens: 9, cacheReadInputTokens: 7, cacheCreationInputTokens: 3, estimated: true })
  })

  it('estimates output from the text when no usage arrived', () => {
    const mapper = createChunkMapper()
    mapper.push(delta('123456789'))
    expect(mapper.result().usage)
      .toEqual({ inputTokens: 0, outputTokens: 3, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, estimated: true })
  })
})
