/**
 * Rough token estimator: about one token per Chinese, Japanese or Korean character and one per four
 * characters otherwise. Budgeting only needs a rough bound. Injected into windowing/budget modules so
 * it can be swapped for a real tokenizer later without touching them.
 */
const CJK = /[\u1100-\u11ff\u2e80-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\uff00-\uffef]/g

function estimateTokens(text) {
  if (!text) return 0
  const s = typeof text === 'string' ? text : JSON.stringify(text)
  const wide = s.match(CJK)?.length || 0
  return Math.ceil(wide + (s.length - wide) / 4)
}

/** Estimate tokens for a whole message object (role + content + segments). */
// Providers bill an image by its dimensions; its base64 length says nothing about that.
const IMAGE_TOKENS = 1600

function estimateMessageTokens(msg) {
  if (!msg) return 0
  const { attachments, ...rest } = msg
  const files = (attachments || []).reduce((sum, att) =>
    sum + (att.type === 'image' ? IMAGE_TOKENS : estimateTokens(att.content)), 0)
  return estimateTokens(JSON.stringify(rest)) + files
}

module.exports = { estimateTokens, estimateMessageTokens }
