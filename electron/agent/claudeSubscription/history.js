'use strict'

const { ERROR_CODES } = require('./constants')
const { ClaudeSubscriptionError } = require('./errors')

const RECORD_HEADER = '[Earlier conversation, recorded by the app. It is context, not a new request.]'
const CURRENT_HEADER = '[Current message]'
const SPEAKERS = { user: 'User', assistant: 'Assistant' }
const ATTACHMENTS = { image: 'Image', document: 'Document' }

const text = value => ({ type: 'text', text: value })

/** Content blocks that can be sent in a user message; thinking and tool blocks are left out. */
function sendableBlocks(content) {
  if (typeof content === 'string') return content ? [text(content)] : []
  return (content ?? []).filter(block => (block.type === 'text' && block.text) || block.type in ATTACHMENTS)
}

/**
 * The SDK accepts user messages only, so each run sends one: earlier turns as a record that is
 * labelled as the app's, followed by the current message.
 *
 * @param {Array<{ role: 'user'|'assistant', content: string|object[] }>} messages
 * @returns {{ role: 'user', content: object[] }}
 */
function renderTurn(messages) {
  const last = messages[messages.length - 1]
  const current = last?.role === 'user' ? sendableBlocks(last.content) : []
  if (!current.length) {
    throw new ClaudeSubscriptionError(ERROR_CODES.UNKNOWN, 'There is no user message to send.')
  }

  const counts = {}
  const attached = []
  const turns = []
  for (const message of messages.slice(0, -1)) {
    const lines = sendableBlocks(message.content).map(block => {
      if (block.type === 'text') return block.text
      const kind = ATTACHMENTS[block.type]
      counts[kind] = (counts[kind] ?? 0) + 1
      const label = `[${kind} ${counts[kind]}]`
      attached.push(text(label), block)
      return label
    })
    if (lines.length) turns.push(`${SPEAKERS[message.role]}: ${lines.join('\n')}`)
  }
  if (!turns.length) return { role: 'user', content: current }

  return {
    role: 'user',
    content: [text([RECORD_HEADER, ...turns].join('\n\n')), ...attached, text(CURRENT_HEADER), ...current],
  }
}

module.exports = { renderTurn }
