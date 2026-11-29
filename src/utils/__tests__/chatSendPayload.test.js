import { describe, it, expect } from 'vitest'
import { buildApiHistory, buildAttachmentMeta, buildTargetChatMeta, buildToolLog, buildCompactionHistory, buildCompactionMessages } from '../chatSendPayload.mjs'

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

  it('keeps skill, memory and knowledge results out of what other agents see', () => {
    const segment = (name, output) => ({ type: 'tool', name, input: {}, output })
    const [message] = buildApiHistory([{ role: 'assistant', agentId: 'a', content: 'done', segments: [
      segment('load_skill', 'SKILL-BODY'), segment('read_memory', 'MEMORY'), segment('update_memory', 'SAVED'),
      segment('knowledge_manage', 'PASSAGE'), segment('file_operation', 'FILE-TEXT'),
    ] }])
    expect(message.content).toContain('SKILL-BODY')
    expect(message._peerContent).toContain('FILE-TEXT')
    for (const secret of ['SKILL-BODY', 'MEMORY', 'SAVED', 'PASSAGE']) expect(message._peerContent).not.toContain(secret)
  })

  it('adds no second version when nothing is private', () => {
    const [message] = buildApiHistory([{ role: 'assistant', content: 'done', segments: [{ type: 'tool', name: 'file_operation', input: {}, output: 'ok' }] }])
    expect(message).not.toHaveProperty('_peerContent')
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

describe('manual compaction', () => {
  it("sends one agent's view without other agents' summaries or streaming replies", () => {
    const history = buildCompactionHistory([
      { role: 'user', content: 'a', extra: 1 },
      { role: 'assistant', content: 'other summary', compaction: true, _compactionAgentId: 'b' },
      { role: 'assistant', content: 'own summary', compaction: true, _compactionAgentId: 'a' },
      { role: 'assistant', content: 'partial', streaming: true },
      { role: 'system', content: 'banner' },
    ], 'a')
    expect(history).toEqual([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'own summary' }])
  })

  it('stores a hidden summary pair and a visible banner', () => {
    const [request, summary, banner] = buildCompactionMessages({ agentId: 'a', agentName: null, assistantContent: ' Summary of the work ', tokensBefore: 10, tokensAfter: 2 })
    expect(request).toMatchObject({ role: 'user', hidden: true, compaction: true, _compactionAgentId: 'a' })
    expect(summary.content).toBe('Summary of the work')
    expect(banner).toMatchObject({ role: 'system', compactionKind: 'manual', tokensBefore: 10, tokensAfter: 2 })
  })

  it.each([undefined, '', '  ', '[Context compacted]'])('does not build a checkpoint with a missing summary %j', assistantContent => {
    expect(buildCompactionMessages({ agentId: 'a', assistantContent })).toEqual([])
  })
})

describe('attachments', () => {
  it('travel with the user message they were sent with', () => {
    const attachments = [{ id: 'a', name: 'p.png', type: 'image', preview: 'data:image/png;base64,QUJD' }]
    const out = buildApiHistory([
      { role: 'user', content: 'see', attachments },
      { role: 'assistant', content: 'ok', attachments },
    ])
    expect(out[0].attachments).toEqual(attachments)
    expect(out[1]).not.toHaveProperty('attachments')
  })

  it('are stored without raw bytes, keeping the text of text files', () => {
    const meta = buildAttachmentMeta([
      { id: 'i', name: 'p.png', type: 'image', path: '/p.png', size: 3, preview: 'data:x', mediaType: 'image/png', base64: 'QUJD' },
      { id: 't', name: 'n.txt', type: 'text', path: 'n.txt', content: 'body' },
    ])
    expect(meta[0]).toEqual({ id: 'i', name: 'p.png', type: 'image', path: '/p.png', size: 3, preview: 'data:x', mediaType: 'image/png' })
    expect(meta[1].content).toBe('body')
    expect(meta[1]).not.toHaveProperty('base64')
  })
})

describe('attachments of a failed turn', () => {
  it('are not sent again, so a rejected file cannot break every later turn', () => {
    const attachments = [{ name: 'p.png', type: 'image', preview: 'data:image/png;base64,QUJD' }]
    const out = buildApiHistory([
      { role: 'user', content: 'see', attachments },
      { role: 'assistant', content: 'Error: image input not supported', isError: true },
      { role: 'user', content: 'again' },
    ])
    expect(out[0]).not.toHaveProperty('attachments')
  })
})

describe('attachments after an error', () => {
  const attachments = [{ name: 'p.png', type: 'image', preview: 'data:image/png;base64,QUJD' }]
  const turn = errorDetail => buildApiHistory([
    { role: 'user', content: 'see', attachments },
    { role: 'assistant', content: '', segments: [{ type: 'text', content: '' }], isError: true, errorDetail },
    { role: 'user', content: 'again' },
  ])[0]

  it('are sent again after a network or server error', () => {
    for (const detail of ['fetch failed: ECONNRESET', '429 rate limit exceeded', 'Request timed out']) {
      expect(turn(detail).attachments).toEqual(attachments)
    }
  })

  it('are dropped once the model rejects the image', () => {
    for (const detail of ['400 This model does not support image input', 'Invalid value: image_url is not supported', '400 multimodal content is not allowed']) {
      expect(turn(detail)).not.toHaveProperty('attachments')
    }
  })
})
