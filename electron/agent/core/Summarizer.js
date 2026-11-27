/**
 * Summarizer — incremental text summary of history evicted before a request.
 *
 * Incremental: only messages beyond the persisted uptoCount are sent to the
 * utility model; the result is merged into the stored running summary.
 */

function _renderForSummary(msgs) {
  return msgs.map(m => {
    const who = m.role === 'user' ? (m.agentName ? m.agentName : 'User') : (m.agentName || 'Assistant')
    return `${who}: ${typeof m.content === 'string' ? m.content : ''}`
  }).join('\n')
}

const SUMMARY_SYSTEM =
  'You compress older conversation turns into a dense factual summary. ' +
  'Preserve decisions, facts, names, numbers, open questions, and commitments. ' +
  'Omit pleasantries. Output the summary only, no preamble.'

async function ensureSummary({ chatId, agentKey, evicted, chatStore, utilityModelCaller }) {
  // Messages reaching the assembler are stripped to { role, content } — no
  // timestamps/ids. Track progress by COUNT instead: evicted is a growing
  // prefix of the conversation, so evicted.slice(priorCount) is exactly the
  // turns evicted since the last summary.
  const prior = chatStore.getRunningSummary(chatId, agentKey) // { text, uptoCount } | null
  const priorText = typeof prior?.text === 'string' ? prior.text.trim() : ''
  const priorCount = priorText ? prior?.uptoCount || 0 : 0

  const all = evicted || []
  const fresh = all.slice(priorCount)
  if (fresh.length === 0) {
    return { strategy: 'text', summaryBlock: priorText }
  }

  const prompt =
    (priorText ? `Existing summary so far:\n${priorText}\n\n` : '') +
    `New older turns to fold into the summary:\n${_renderForSummary(fresh)}`

  let merged
  try {
    merged = await utilityModelCaller({ system: SUMMARY_SYSTEM, prompt })
  } catch {
    merged = ''
  }
  const summaryBlock = typeof merged === 'string' ? merged.trim() : ''
  if (!summaryBlock) {
    // Keep the prior summary and retry these messages next round.
    return { strategy: 'text', summaryBlock: priorText, unsummarized: fresh }
  }

  chatStore.saveRunningSummary(chatId, agentKey, { text: summaryBlock, uptoCount: all.length })
  return { strategy: 'text', summaryBlock }
}

module.exports = { ensureSummary }
