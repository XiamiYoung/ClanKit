import { describe, expect, it } from 'vitest'
import { buildApiHistory } from '../chatSendPayload.mjs'

describe('a message that is only a screenshot', () => {
  it('stays in the history with its image', () => {
    const attachments = [{ id: 'a', name: 'screenshot-1.png', type: 'image', preview: 'data:image/png;base64,AA' }]
    const history = buildApiHistory([{ id: 'm', role: 'user', content: '', attachments }])
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ content: '[Image]', attachments, _messageId: 'm' })
  })

  it('does not keep an empty message without a picture', () => {
    expect(buildApiHistory([{ role: 'user', content: '' }])).toEqual([])
  })
})
