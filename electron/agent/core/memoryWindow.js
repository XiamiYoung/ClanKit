// What memory extraction reads: every exchange since it last ran, not only the latest one.
const MAX_MESSAGES = 20
const MAX_CHARS = 6000
const SKILL_ACK = 'Skills loaded. I will follow these instructions.'

const textOf = message => typeof message.content === 'string' ? message.content
  : (Array.isArray(message.content) ? message.content.filter(b => b.type === 'text').map(b => b.text).join(' ') : '')

/**
 * @param {object[]} transcript conversation including the newest replies
 * @param {number} sinceCount messages already covered by an earlier extraction
 * @returns {{user: string, assistant: string}} each side joined, keeping the most recent part
 */
function buildExtractionInput(transcript, sinceCount = 0) {
  const all = transcript || []
  const start = sinceCount <= all.length ? sinceCount : 0
  const recent = all.slice(Math.max(start, all.length - MAX_MESSAGES))
  const side = role => recent
    .filter(m => m.role === role)
    .map(m => textOf(m).trim())
    .filter(text => text && !text.startsWith('[SKILL: ') && text !== SKILL_ACK)
    .join('\n\n')
    .slice(-MAX_CHARS)
  return { user: side('user'), assistant: side('assistant') }
}

module.exports = { buildExtractionInput }
