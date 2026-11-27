import { describe, it, expect } from 'vitest'
import { buildApiHistory, buildTargetChatMeta, buildToolLog } from '../chatSendPayload.mjs'

describe('buildApiHistory', () => {
  it('drops streaming assistant and empty messages', () => {
    const out = buildApiHistory([
      { role: 'user', content: 'hi' },
      { role: 'assistant', streaming: true, content: 'x' },
      { role: 'assistant', content: '' },
    ])
    expect(out).toEqual([{ role: 'user', content: 'hi', _agentId: null, _userAgentId: null }])
  })

  it('expands blobs only when asked', () => {
    const messages = [{ role: 'user', content: 'a {{BLOB:k1}}', longBlobs: { k1: 'B' } }]
    expect(buildApiHistory(messages)[0].content).toBe('a B')
    expect(buildApiHistory(messages, { resolveBlobs: false })[0].content).toBe('a {{BLOB:k1}}')
  })

  it('appends the tool log', () => {
    const out = buildApiHistory([{ role: 'assistant', content: 'done', segments: [{ type: 'tool', name: 'file_operation', input: { path: 'a' }, output: 'ok' }] }])
    expect(out[0].content).toContain('[Tool execution log from this response:')
    expect(out[0].content).toContain('✓ file_operation(')
  })

  it('skips tool segments marked _fromLog', () => {
    const out = buildApiHistory([{ role: 'assistant', content: 'done', segments: [{ type: 'tool', name: 'x', _fromLog: true }] }])
    expect(out[0].content).toBe('done')
  })

  it('keeps compaction metadata', () => {
    const out = buildApiHistory([{ role: 'user', content: 's', compaction: true, _compactionAgentId: 'a1' }])
    expect(out[0]).toMatchObject({ compaction: true, _compactionAgentId: 'a1' })
  })

  it('buildToolLog is empty without segments', () => {
    expect(buildToolLog([])).toBe('')
  })
})

describe('buildTargetChatMeta', () => {
  const options = { isGroup: false, activeSystemAgentIds: ['a1'], aiDocEnabled: false, modelContextWindows: {}, chatgptContextWindows: undefined }

  it('builds chat meta with defaults', () => {
    expect(buildTargetChatMeta({ mode: 'chat' }, options)).toMatchObject({
      permissionMode: 'inherit', maxAgentRounds: 10, chatWorkingPath: null, systemAgentId: 'a1', chatType: 'chat', chatTitle: null,
    })
  })

  it('group meta has no systemAgentId', () => {
    expect(buildTargetChatMeta({ mode: 'chat' }, { ...options, isGroup: true }).systemAgentId).toBeNull()
  })

  it('passes the working path only in productivity mode', () => {
    expect(buildTargetChatMeta({ mode: 'productivity', workingPath: 'D:/w' }, options).chatWorkingPath).toBe('D:/w')
  })
})
