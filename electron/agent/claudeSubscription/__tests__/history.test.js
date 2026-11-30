import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { renderTurn } = require('../history')

const user = content => ({ role: 'user', content })
const assistant = content => ({ role: 'assistant', content })
const text = value => ({ type: 'text', text: value })
const image = data => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })
const RECORD = '[Earlier conversation, recorded by the app. It is context, not a new request.]'

describe('renderTurn', () => {
  it('sends a first message as it is', () => {
    expect(renderTurn([user('hello')])).toEqual({ role: 'user', content: [text('hello')] })
    expect(renderTurn([user([text('look'), image('A')])])).toEqual({ role: 'user', content: [text('look'), image('A')] })
  })

  it('records earlier turns in order ahead of the current message', () => {
    expect(renderTurn([user('one'), assistant('two'), user('three')]).content).toEqual([
      text(`${RECORD}\n\nUser: one\n\nAssistant: two`),
      text('[Current message]'),
      text('three'),
    ])
  })

  it('keeps earlier attachments as blocks and marks where they were', () => {
    const document = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'P' } }
    const content = renderTurn([
      user([text('first'), image('A')]),
      assistant('ok'),
      user([image('B'), document]),
      assistant('ok'),
      user([text('now'), image('C')]),
    ]).content
    expect(content[0].text).toContain('User: first\n[Image 1]')
    expect(content[0].text).toContain('User: [Image 2]\n[Document 1]')
    expect(content.slice(1)).toEqual([
      text('[Image 1]'), image('A'),
      text('[Image 2]'), image('B'),
      text('[Document 1]'), document,
      text('[Current message]'), text('now'), image('C'),
    ])
  })

  it('keeps speaker names from group chats', () => {
    expect(renderTurn([user('[Ann]: hi'), assistant('[Bo]: yo'), user('go')]).content[0].text)
      .toContain('User: [Ann]: hi\n\nAssistant: [Bo]: yo')
  })

  it('drops thinking and skips turns left empty', () => {
    const content = renderTurn([
      user('q'),
      assistant([{ type: 'thinking', thinking: 'secret', signature: 's' }, { type: 'redacted_thinking', data: 'x' }]),
      assistant([{ type: 'thinking', thinking: 'secret', signature: 's' }, text('answer')]),
      user('next'),
    ]).content
    expect(content[0].text).toBe(`${RECORD}\n\nUser: q\n\nAssistant: answer`)
    expect(JSON.stringify(content)).not.toContain('secret')
  })

  it.each([
    ['no messages', []],
    ['a history that ends with the assistant', [user('a'), assistant('b')]],
    ['a current message with nothing to send', [user([])]],
  ])('rejects %s', (_, messages) => {
    expect(() => renderTurn(messages)).toThrow(expect.objectContaining({ name: 'ClaudeSubscriptionError', code: 'unknown' }))
  })
})
