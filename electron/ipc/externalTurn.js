/**
 * What an external member is sent. Its native session already holds everything it was sent before and
 * everything it said, so a turn carries only the messages it has not seen.
 */
const crypto = require('crypto')

const MAX_DELIVERED = 1000

const sha1 = text => crypto.createHash('sha1').update(text).digest('hex')

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(block => block.type === 'text').map(block => block.text).join('\n')
}

const authorOf = message => message.agentId || message._agentId || ''

// A reply built during the turn and the same reply reloaded by the window differ in shape and
// whitespace, so replies are identified by author and text.
function fingerprint(message) {
  if (message.role === 'user') return message._messageId || `u:${sha1(textOf(message.content))}`
  return sha1(authorOf(message) + textOf(message.content).replace(/\s+/g, ''))
}

function introduction({ agentId, agentName, roster, isGroup }) {
  if (!isGroup) return 'You are replying inside the ClanKit chat app. Reply in the language of the user.'
  const members = (roster || [])
    .filter(member => member.id !== agentId)
    .map(member => `- @${member.name}${member.description ? `: ${member.description}` : ''}`)
  return [
    `You are "${agentName}" in a group chat in the ClanKit app, shared with the user and these members:`,
    ...members,
    'Messages from other members are prefixed with their name in brackets.',
    'A member only receives your reply as a request if you mention them as @Name. Mention them when you expect an answer, and do not mention anyone when you are done.',
    'Reply in the language of the user.',
  ].join('\n')
}

function buildExternalInput({ messages, agentId, agentName, roster = [], delivered = [], isNewSession, isGroup }) {
  const seen = new Set(isNewSession ? [] : delivered)
  const nameOf = id => roster.find(member => member.id === id)?.name || 'Assistant'
  const parts = []
  const attachments = []

  for (const message of messages || []) {
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const own = message.role === 'assistant' && authorOf(message) === agentId
    const content = textOf(own ? message.content : (message._peerContent ?? message.content)).trim()
    if (!content) continue
    const id = fingerprint(message)
    if (seen.has(id)) continue
    seen.add(id)
    if (own && !isNewSession) continue

    if (message.role === 'user') {
      parts.push(isGroup || isNewSession ? `[User]: ${content}` : content)
      attachments.push(...(message.attachments || []))
    } else {
      const author = own ? agentName : nameOf(authorOf(message))
      // Group history may already carry the author prefix.
      parts.push(content.startsWith(`[${author}]:`) ? content : `[${author}]: ${content}`)
    }
  }

  const intro = isNewSession && parts.length ? [introduction({ agentId, agentName, roster, isGroup })] : []
  return {
    text: [...intro, ...parts].join('\n\n'),
    attachments,
    delivered: [...seen].slice(-MAX_DELIVERED),
  }
}

module.exports = { buildExternalInput, fingerprint }
