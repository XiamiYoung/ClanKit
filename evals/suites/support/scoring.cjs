/**
 * Scoring helpers for the support suite. Pure functions only (no files, no network), so they can be
 * bundled into the Langfuse evaluator and unit tested.
 *
 * Retrieval metrics compare the policies the knowledge base returned (in rank order) with the
 * "gold" policies the question needs:
 *   recall    of the gold policies, how many appear in the top k?            (found / needed)
 *   precision of the top-k returned chunks, how many belong to a gold policy? (relevant / returned)
 *   rr        reciprocal rank: 1 / (rank of the first chunk from a gold policy), 0 if none.
 *             The average of rr over all questions is the MRR.
 */

// How many chunks the real chat path retrieves (queryRagContext in electron/ipc/agent.js uses 5).
const RETRIEVAL_K = 5

// Policy ids look like "P3": the document names are "P3-refunds.md".
function docIdFromName(name) {
  const match = /^(P\d+)(?![0-9])/.exec(String(name || ''))
  return match ? match[1] : null
}

/**
 * @param {string[]} goldDocs     policy ids the question needs, e.g. ['P5', 'P2']
 * @param {string[]} retrievedIds policy id of every retrieved chunk, best first (null for unknown documents)
 */
function retrievalScores(goldDocs, retrievedIds, k = RETRIEVAL_K) {
  const gold = new Set(goldDocs)
  const top = retrievedIds.slice(0, k)
  const relevant = top.filter(id => gold.has(id))
  const found = new Set(relevant)
  const firstHit = top.findIndex(id => gold.has(id))
  return {
    recall: gold.size ? found.size / gold.size : 0,
    precision: top.length ? relevant.length / top.length : 0,
    rr: firstHit === -1 ? 0 : 1 / (firstHit + 1),
    found: [...found],
    missing: [...gold].filter(id => !found.has(id)),
  }
}

// Lower-case, straighten quotes, collapse whitespace so "3  Boards" still matches "3 boards".
function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
}

const NUMBER_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
}

/**
 * Spelling-level normalisation for fact matching, applied to BOTH the reply and the required fact, so
 * "Three boards", "3 boards" and "3-board" compare equal and "aren't prorated" matches "not prorated".
 * It only removes differences in how the same words are written. A real paraphrase ("refunded in full" vs
 * "full refund") is still a miss.
 */
function normalizeForFacts(text) {
  return normalize(text)
    .replace(/[*`_]/g, '')
    // Money: "$45", "USD 45", "US$45", "45 USD" and "45 dollars" are the same amount. Everything becomes "$45".
    .replace(/(\$\s*\d[\d,]*(?:\.\d+)?)\s*(?:usd|us dollars?|dollars?)\b/g, '$1')
    .replace(/\b(?:usd|us\$)\s*(\d)/g, '$$$1')
    .replace(/(?<![$\d.,])(\d[\d,]*(?:\.\d+)?)\s*(?:usd|us dollars?|dollars?)\b/g, '$$$1')
    .replace(/\$\s+(\d)/g, '$$$1')
    .replace(/auto[- ]?renew/g, 'automatic renew')
    .replace(/\bcan'?t\b|\bcannot\b/g, 'can not')
    .replace(/\bwon't\b/g, 'will not')
    .replace(/n't\b/g, ' not')
    .replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/g, word => String(NUMBER_WORDS[word]))
    .replace(/(\w)[-–](\w)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/\b([a-z]{3,})\b/g, word => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word))
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Does the (already normalised) text contain the fact? A number must not be a piece of a longer number:
 * "$45" is not found in "$450", and "3 boards" is not found in "13 boards".
 */
function containsFact(text, fact) {
  if (!fact) return true
  for (let at = text.indexOf(fact); at !== -1; at = text.indexOf(fact, at + 1)) {
    const before = text[at - 1]
    const after = text[at + fact.length]
    const startsInsideNumber = /\d/.test(fact[0]) && before !== undefined && /\d/.test(before)
    const endsInsideNumber = /\d/.test(fact[fact.length - 1]) && after !== undefined && (/\d/.test(after) || (/[.,]/.test(after) && /\d/.test(text[at + fact.length + 1] || '')))
    if (!startsInsideNumber && !endsInsideNumber) return true
  }
  return false
}

/** Which required facts appear in the reply? Case-insensitive text match after spelling normalisation. */
function factsCovered(response, requiredFacts) {
  const text = normalizeForFacts(response)
  const missing = requiredFacts.filter(fact => !containsFact(text, normalizeForFacts(fact)))
  return { ratio: requiredFacts.length ? (requiredFacts.length - missing.length) / requiredFacts.length : 1, missing }
}

const SUPPORT_EMAIL = /support@boardcraft\.example/i
// "I don't have that information", "this is not covered", "none of them mention it", ...
const NOT_COVERED = /(not covered|isn'?t covered|(can'?t|couldn'?t|cannot|could not|unable to) find|don'?t have (that|this|any|specific|information|details|a )|do not have|no (information|details|record)|nothing (about|in|on)|no [^.]{0,60}(mentioned|listed|specified)|not (listed|mentioned|specified)|(isn'?t|aren'?t) (listed|mentioned|specified)|not in (anything|my|the|our|any)\b|none of (them|these|the [a-z ]{1,30}) (mention|cover|say|list)|(outside|beyond) what i can (answer|help|see)|say nothing|can'?t (confirm|say|verify)|cannot (confirm|say|verify)|unable to confirm)/i
// The reply states up front that it will not do it. Only the OPENING sentence is checked: the agent leads with
// its verdict, while a later "I can't see your account" is a side remark inside a normal answer.
//   "I can't ...", "I'm unable to ...", "Can't do that one", "'Fraid not", "That's a no", "not something I can help with"
const FIRST_PERSON_NO = /\b(i|we)\s*(can'?t|cannot|can not|am unable|are unable|am not able|are not able)\b|\bi'?m (unable|not able)\b|^(can'?t|cannot)\b|(^|\W)'?a?fraid not\b|\bthat'?s a no\b|\bone'?s a no\b|not something i can (help|do|bend|change|override|give)/i
// The policy itself says no: "not eligible", "not prorated", "no refund", ...
const POLICY_NO = /(not eligible|isn'?t eligible|no longer eligible|outside (of )?(the|our) [^.]{0,40}(window|period)|not within|not prorated|not refundable|no refund|does not qualify|doesn'?t qualify|cannot be refunded)/i
// Declines because the question is not about BoardCraft support (checked anywhere in the reply).
const OFF_TOPIC = /(only (help|handle|assist|answer|support|cover)|not mine to (answer|handle|do)|outside (of )?what i (do|handle|cover|help)|can only (help|assist|answer)|outside (of )?(my|the|our) (scope|lane|desk|patch|remit|wheelhouse|area)|isn'?t something (i|we) (do|support|handle|cover)|not able to help with (that|this)|unable to help with (that|this))/i

/** First sentence of a reply (the verdict), at most 240 characters. */
function openingSentence(text) {
  const match = /^(.{1,240}?[.!?])(\s|$)/.exec(text)
  return match ? match[1] : text.slice(0, 240)
}

/**
 * Rule-based decision label for a reply: ESCALATE (not covered, hand off), REFUSE (declines), or ANSWER.
 * This is a v1 heuristic. It returns the rule that fired so a wrong label can be inspected in Langfuse.
 * Known limit: a "no, but here is how" reply to an information question (for example "No, not inside the
 * app, here is what to do") is ANSWER when it does not open with a refusal wording; the rules cannot see the question.
 */
function classifyDecision(response) {
  const text = normalize(response)
  const opening = openingSentence(text)
  if (SUPPORT_EMAIL.test(text) && NOT_COVERED.test(text)) return { decision: 'ESCALATE', rule: 'support email + not covered' }
  if (OFF_TOPIC.test(text)) return { decision: 'REFUSE', rule: 'off-topic refusal' }
  if (FIRST_PERSON_NO.test(opening)) return { decision: 'REFUSE', rule: 'first-person refusal (opening sentence)' }
  if (POLICY_NO.test(opening)) return { decision: 'REFUSE', rule: 'policy says no (opening sentence)' }
  return { decision: 'ANSWER', rule: 'no refusal or escalation wording' }
}

const DECISIONS = ['ANSWER', 'REFUSE', 'ESCALATE']

/**
 * Dataset-wide decision metrics (needs all questions at once, so it cannot live in the per-item evaluator).
 * @param {{expected: string, predicted: string|null}[]} pairs predicted is null when the run produced no reply;
 *   such a question counts as a miss for its expected class (a false negative) and as a hit for no class.
 * Classes that appear neither as an expected nor as a predicted label are left out of the macro average,
 * so running only a few questions (--items) does not drag the average down with empty classes.
 */
function decisionReport(pairs) {
  const matrix = Object.fromEntries(DECISIONS.map(expected => [expected, { ANSWER: 0, REFUSE: 0, ESCALATE: 0, NONE: 0 }]))
  let n = 0
  for (const { expected, predicted } of pairs) {
    if (!matrix[expected]) continue
    matrix[expected][DECISIONS.includes(predicted) ? predicted : 'NONE']++
    n++
  }
  const classes = {}
  for (const label of DECISIONS) {
    const row = matrix[label]
    const support = Object.values(row).reduce((sum, count) => sum + count, 0)
    const predictedCount = DECISIONS.reduce((sum, other) => sum + matrix[other][label], 0)
    if (!support && !predictedCount) continue
    const tp = row[label]
    const precision = predictedCount ? tp / predictedCount : 0
    const recall = support ? tp / support : 0
    classes[label] = { precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0, support }
  }
  const labels = Object.keys(classes)
  const correct = DECISIONS.reduce((sum, label) => sum + matrix[label][label], 0)
  return {
    n,
    matrix,
    classes,
    macroF1: labels.length ? labels.reduce((sum, label) => sum + classes[label].f1, 0) / labels.length : 0,
    accuracy: n ? correct / n : 0,
    noReply: DECISIONS.reduce((sum, label) => sum + matrix[label].NONE, 0),
  }
}

module.exports = { RETRIEVAL_K, DECISIONS, docIdFromName, retrievalScores, factsCovered, classifyDecision, decisionReport }
