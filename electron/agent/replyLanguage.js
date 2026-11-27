/**
 * Which language a reply should be written in, read from what the user typed.
 * Order: the latest message that is clear enough, then the app language. An explicit request from the
 * user ("answer in French") is left to the model; the prompt rule allows it.
 */

const NOISE = /```[\s\S]*?```|`[^`\n]*`|https?:\/\/\S+|(?:[A-Za-z]:\\|\/)[\w.\-\\/]+|@[^\s@:：,，]+/g
// Fewer Latin words than this ("ok", "thanks") say little about the language of a chat.
const CLEAR_LATIN_WORDS = 3
const MAX_LOOKBACK = 4

const count = (text, pattern) => (text.match(pattern) || []).length

/** Returns { code, clear } or null when the text holds no letters at all. */
function _classify(text) {
  const clean = String(text || '').replace(NOISE, ' ')
  if (count(clean, /\p{Script=Hiragana}|\p{Script=Katakana}/gu)) return { code: 'ja', clear: true }
  if (count(clean, /\p{Script=Hangul}/gu)) return { code: 'ko', clear: true }
  const han = count(clean, /\p{Script=Han}/gu)
  const words = count(clean, /\p{Script=Latin}+(?:['’]\p{Script=Latin}+)?/gu)
  // Chinese text carries English terms; one Han character weighs about as much as one word.
  if (han && han >= words) return { code: 'zh', clear: true }
  if (words) return { code: 'latin', clear: words >= CLEAR_LATIN_WORDS }
  return null
}

/**
 * @param {string[]} userTexts  User messages, newest first.
 * @param {string} appLanguage  config.language
 * @returns {'zh'|'ja'|'ko'|'latin'}
 */
function resolveReplyLanguage(userTexts, appLanguage) {
  const seen = (userTexts || []).slice(0, MAX_LOOKBACK).map(_classify).filter(Boolean)
  const decided = seen.find(s => s.clear) || seen[0]
  if (decided) return decided.code
  return String(appLanguage || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'latin'
}

/** Text the user typed, newest first. Tool results also travel with the user role and are skipped. */
function recentUserTexts(messages) {
  const texts = []
  for (let i = (messages || []).length - 1; i >= 0 && texts.length < MAX_LOOKBACK; i--) {
    const message = messages[i]
    if (message?.role !== 'user') continue
    const text = typeof message.content === 'string'
      ? message.content
      : Array.isArray(message.content)
        ? message.content.filter(b => b.type === 'text').map(b => b.text).join(' ')
        : ''
    if (text.trim()) texts.push(text)
  }
  return texts
}

module.exports = { resolveReplyLanguage, recentUserTexts }
