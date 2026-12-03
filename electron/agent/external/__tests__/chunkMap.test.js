// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createChunkMapper } = require('../chunkMap')

function map(...updates) {
  const chunks = []
  const mapper = createChunkMapper(chunk => chunks.push(chunk))
  updates.forEach(mapper)
  return chunks
}
const message = (text, extra = {}) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...extra })

describe('chunk map', () => {
  it('forwards structured media from tool results and agent messages', () => {
    const chunks = map(
      { sessionUpdate: 'tool_call', toolCallId: 'i', title: 'Image generation', status: 'completed', content: [
        { type: 'content', content: { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png', uri: 'C:\\images\\dog.png' } },
      ] },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'resource_link', uri: '/tmp/song.mp3', mimeType: 'audio/mpeg', name: 'song.mp3' } },
    )
    expect(chunks.filter(chunk => chunk.type === 'media')).toEqual([
      { type: 'media', files: [{ path: 'C:\\images\\dog.png', data: 'aW1hZ2U=', mimeType: 'image/png', name: '' }] },
      { type: 'media', files: [{ path: '/tmp/song.mp3', data: '', mimeType: 'audio/mpeg', name: 'song.mp3' }] },
    ])
  })
  it('reports thoughts apart from the reply, one paragraph per thought', () => {
    const thought = (text, extra = {}) => ({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text }, ...extra })
    expect(map(
      thought('look', { messageId: 'r1' }), thought(' first', { messageId: 'r1' }), thought('then act', { messageId: 'r2' }),
      thought('inner', { _meta: { claudeCode: { parentToolUseId: 'p1' } } }),
    )).toEqual([
      { type: 'thinking', text: 'look' }, { type: 'thinking', text: ' first' }, { type: 'thinking', text: '\n\nthen act' },
    ])
  })

  it('drops subagent and echoed user text', () => {
    expect(map(
      message('inner', { _meta: { claudeCode: { parentToolUseId: 'p1' } } }),
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'echo' } },
      message('outer'),
    )).toEqual([{ type: 'text', text: 'outer' }])
  })

  it('separates distinct messages', () => {
    expect(map(message('a', { messageId: '1' }), message('b', { messageId: '1' }), message('c', { messageId: '2' })).map(c => c.text)).toEqual(['a', 'b', '\n\nc'])
  })

  it('reports a tool call once its input is known, then its result', () => {
    expect(map(
      { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Terminal', status: 'pending', rawInput: {}, _meta: { claudeCode: { toolName: 'Bash' } } },
      { sessionUpdate: 'tool_call_update', toolCallId: 't', title: 'ls', rawInput: { command: 'ls' } },
      { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'a.txt' } }] },
    )).toEqual([
      { type: 'tool_call', toolCallId: 't', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool_result', toolCallId: 't', name: 'Bash', input: { command: 'ls' }, result: 'a.txt' },
    ])
  })

  it('marks a failed call and describes file edits', () => {
    const chunks = map(
      { sessionUpdate: 'tool_call', toolCallId: 'e', title: 'Edit a.js', status: 'completed', content: [{ type: 'diff', path: 'a.js', oldText: 'x', newText: 'y' }] },
      { sessionUpdate: 'tool_call', toolCallId: 'f', title: 'Build', status: 'failed', rawOutput: { exit: 1 } },
    )
    expect(chunks.map(c => c.type)).toEqual(['tool_call', 'tool_result', 'tool_call', 'tool_result'])
    expect(chunks[1].result).toContain('a.js')
    expect(chunks[3].result).toMatch(/^Error: .*exit/s)
  })

  it('streams terminal output and uses it as the result', () => {
    const delta = data => ({ sessionUpdate: 'tool_call_update', toolCallId: 't', _meta: { terminal_output_delta: { terminal_id: 't', data } } })
    expect(map(
      { sessionUpdate: 'tool_call', toolCallId: 't', name: 'exec_command', status: 'in_progress', rawInput: { command: 'x' }, content: [{ type: 'terminal', terminalId: 't' }] },
      delta('one\n'), delta('two\n'),
      { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' },
    ).slice(1)).toEqual([
      { type: 'tool_output', toolCallId: 't', name: 'exec_command', text: 'one\n' },
      { type: 'tool_output', toolCallId: 't', name: 'exec_command', text: 'two\n' },
      { type: 'tool_result', toolCallId: 't', name: 'exec_command', input: { command: 'x' }, result: 'one\ntwo\n' },
    ])
  })

  it('closes calls the turn ended without finishing', () => {
    const chunks = []
    const mapper = createChunkMapper(chunk => chunks.push(chunk))
    mapper({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'sleep', status: 'in_progress', rawInput: { command: 'sleep' } })
    mapper.finish()
    mapper.finish()
    expect(chunks.filter(c => c.type === 'tool_result')).toEqual([
      { type: 'tool_result', toolCallId: 't', name: 'sleep', input: { command: 'sleep' }, result: 'The turn ended before this call reported a result.' },
    ])
  })
})

describe('plans', () => {
  it('shows the latest state of the plan once the turn ends', () => {
    const chunks = []
    const mapper = createChunkMapper(chunk => chunks.push(chunk))
    mapper({ sessionUpdate: 'plan', entries: [{ content: 'read', status: 'in_progress' }] })
    mapper({ sessionUpdate: 'plan', entries: [{ content: 'read', status: 'completed' }, { content: 'write', status: 'pending' }] })
    mapper.finish()
    mapper.finish()
    expect(chunks.map(c => c.type)).toEqual(['tool_call', 'tool_result'])
    expect(chunks[1]).toMatchObject({ name: 'plan', toolCallId: chunks[0].toolCallId, result: '[x] read\n[ ] write' })
  })
})
