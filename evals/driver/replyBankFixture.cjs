/** Build imported-chat examples through the same ReplyBank path used by the app. */
async function buildReplyBanks({ definitions = [], replyBank }) {
  for (const definition of definitions) {
    const messages = definition.pairs.flatMap(({ trigger, reply }, index) => [
      { sender: 'me', content: trigger, timestamp: 1700000000000 + index * 120000 },
      { sender: 'them', content: reply, timestamp: 1700000030000 + index * 120000 },
    ])
    const result = await replyBank.build(definition.agentId, messages, definition.agentName)
    if (!result.success || result.pairCount !== definition.pairs.length) {
      throw new Error(`Could not build reply bank for ${definition.agentId}: ${result.error || `expected ${definition.pairs.length} pairs, got ${result.pairCount}`}`)
    }
  }
}

/** Count the examples actually sent in each request containing a reply-bank block. */
function replyExampleCounts(requests) {
  return requests.flatMap(({ input = {} }) => {
    const sections = [input.system, input.config?.systemInstruction, ...(input.messages || []).filter(message => ['system', 'developer'].includes(message.role)).map(message => message.content)]
    const text = sections.filter(Boolean).map(section => typeof section === 'string' ? section : JSON.stringify(section)).join('\n')
    const marker = text.indexOf('## REAL REPLY EXAMPLES')
    if (marker < 0) return []
    const end = text.indexOf('End of examples.', marker)
    const block = text.slice(marker, end < 0 ? undefined : end)
    return [(block.match(/Example \d+:/g) || []).length]
  })
}

module.exports = { buildReplyBanks, replyExampleCounts }
