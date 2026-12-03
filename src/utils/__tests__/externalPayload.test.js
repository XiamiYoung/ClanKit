import { describe, expect, it } from 'vitest'
import { buildApiHistory, buildTargetChatMeta } from '../chatSendPayload.mjs'

describe('send payload for external members', () => {
  it('identifies user messages', () => {
    const [user, reply] = buildApiHistory([{ id: 'm1', role: 'user', content: 'hi' }, { id: 'm2', role: 'assistant', content: 'yo' }])
    expect(user._messageId).toBe('m1')
    expect(reply._messageId).toBeUndefined()
  })

  it('passes the working folder in every chat mode', () => {
    const meta = buildTargetChatMeta({ mode: 'chat', workingPath: 'D:/repo' }, { isGroup: false, activeSystemAgentIds: [] })
    expect(meta.externalWorkingPath).toBe('D:/repo')
    expect(meta.chatWorkingPath).toBeNull()
  })
})
