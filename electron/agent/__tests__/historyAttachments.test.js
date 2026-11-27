import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const { buildConversationMessages } = require('../messageConverter')
const { estimateMessageTokens } = require('../core/tokenEstimate')

let dir
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'att-'))
  fs.writeFileSync(path.join(dir, 'pic.png'), Buffer.from('png-bytes'))
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'from disk')
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const history = attachments => [
  { role: 'user', content: 'see this', attachments },
  { role: 'assistant', content: 'ok' },
  { role: 'user', content: 'what was in it?' },
]
const first = (attachments, current) => buildConversationMessages(history(attachments), current)[0]

describe('attachments of earlier messages', () => {
  it('replay a stored image preview', () => {
    const sent = first([{ type: 'image', name: 'a.png', preview: 'data:image/png;base64,QUJD' }])
    expect(sent.content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
      { type: 'text', text: 'see this' },
    ])
    expect(sent).not.toHaveProperty('attachments')
  })

  it('read an image from its path when there is no preview', () => {
    const sent = first([{ type: 'image', name: 'pic.png', path: path.join(dir, 'pic.png'), mediaType: 'image/png' }])
    expect(sent.content[0].source.data).toBe(Buffer.from('png-bytes').toString('base64'))
  })

  it('replay stored text, or read the file', () => {
    expect(first([{ type: 'text', name: 'n.txt', content: 'stored body' }]).content[0].text).toContain('stored body')
    expect(first([{ type: 'text', name: 'notes.txt', path: path.join(dir, 'notes.txt') }]).content[0].text).toContain('from disk')
  })

  it('say so when a file is gone', () => {
    const sent = first([{ type: 'image', name: 'gone.png', path: path.join(dir, 'gone.png') }])
    expect(sent.content[0].text).toBe('[Attached file gone.png is no longer available]')
  })

  it('leave path-only attachments to the message text', () => {
    const sent = first([{ type: 'path', name: 'src', path: dir }])
    expect(sent).toEqual({ role: 'user', content: 'see this' })
  })

  it('use this turn’s files on the last user message', () => {
    const out = buildConversationMessages(history(undefined), [{ type: 'text', name: 'now.txt', path: 'now.txt', content: 'current body' }])
    expect(out[2].content[0].text).toContain('current body')
  })

  it('never send the attachments property', () => {
    const messages = [{ role: 'user', content: 'x', attachments: [{ type: 'path', name: 'p' }] }]
    expect(buildConversationMessages(messages)[0]).not.toHaveProperty('attachments')
  })

  it('count an image at a fixed cost, not by its base64 length', () => {
    const tokens = estimateMessageTokens({ role: 'user', content: 'hi', attachments: [{ type: 'image', preview: `data:image/png;base64,${'A'.repeat(400000)}` }] })
    expect(tokens).toBeLessThan(3000)
    expect(tokens).toBeGreaterThan(1000)
  })
})

describe('how long an image is sent again', () => {
  const image = name => [{ type: 'image', name, preview: 'data:image/png;base64,QUJD' }]
  const chat = [
    { role: 'user', content: 'one', attachments: image('one.png') },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'two', attachments: image('two.png') },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'three' },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'four' },
  ]

  it('covers the last three user messages and names older images', () => {
    const out = buildConversationMessages(chat)
    expect(out[0].content).toEqual([{ type: 'text', text: '[Image: one.png]' }, { type: 'text', text: 'one' }])
    expect(out[2].content[0].type).toBe('image')
  })

  it('keeps the text of older text files', () => {
    const older = [{ role: 'user', content: 'zero', attachments: [{ type: 'text', name: 'n.txt', content: 'old body' }] }, ...chat]
    expect(buildConversationMessages(older)[0].content[0].text).toContain('old body')
  })
})
