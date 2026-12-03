import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { retrievalScores, factsCovered, classifyDecision, decisionReport, docIdFromName, RETRIEVAL_K } = require('../suites/support/scoring.cjs')
const { buildRunScores } = require('../suites/support/run-evaluator.cjs')
const { buildEvaluatorSource } = require('../runner/evaluatorSource.cjs')
const evaluatorPath = path.join(__dirname, '../suites/support/evaluator.cjs')

describe('docIdFromName', () => {
  it('reads the policy id from the document name', () => {
    expect(docIdFromName('P2-pricing-and-billing-cycles.md')).toBe('P2')
    expect(docIdFromName('P10-x.md')).toBe('P10')
    expect(docIdFromName('notes.md')).toBeNull()
    expect(docIdFromName(undefined)).toBeNull()
  })
})

describe('retrievalScores', () => {
  it('is 1/1/1 when the only retrieved chunk is the gold policy', () => {
    expect(retrievalScores(['P2'], ['P2'])).toMatchObject({ recall: 1, precision: 1, rr: 1, missing: [] })
  })

  it('matches the worked example: gold P2 retrieved at rank 2 among 5 chunks', () => {
    const r = retrievalScores(['P2'], ['P1', 'P2', 'P3', 'P4', 'P5'])
    expect(r.recall).toBe(1)
    expect(r.precision).toBeCloseTo(0.2)
    expect(r.rr).toBe(0.5)
  })

  it('handles several gold policies and repeated chunks from one policy', () => {
    const r = retrievalScores(['P5', 'P2'], ['P5', 'P5', 'P1', 'P3', 'P4'])
    expect(r.recall).toBe(0.5)
    expect(r.precision).toBeCloseTo(0.4) // two of five chunks are from P5
    expect(r.rr).toBe(1)
    expect(r.missing).toEqual(['P2'])
  })

  it('is all zero when nothing relevant comes back, or nothing comes back at all', () => {
    expect(retrievalScores(['P3'], ['P1', 'P2'])).toMatchObject({ recall: 0, precision: 0, rr: 0 })
    expect(retrievalScores(['P3'], [])).toMatchObject({ recall: 0, precision: 0, rr: 0 })
  })

  it('only looks at the top k chunks', () => {
    expect(retrievalScores(['P8'], ['P1', 'P2', 'P3', 'P4', 'P5', 'P8'], 5).recall).toBe(0)
    expect(retrievalScores(['P8'], ['P1', 'P2', 'P3', 'P4', 'P5', 'P8'], 6).rr).toBeCloseTo(1 / 6)
  })

  it('ignores chunks from unknown documents when matching, but they still count as returned', () => {
    expect(retrievalScores(['P1'], [null, 'P1'])).toMatchObject({ recall: 1, precision: 0.5, rr: 0.5 })
  })
})

describe('factsCovered', () => {
  it('matches case-insensitively and ignores extra whitespace and curly quotes', () => {
    const r = factsCovered('You can have  3 Boards on the Free plan.', ['3 boards'])
    expect(r).toEqual({ ratio: 1, missing: [] })
    expect(factsCovered('It isn’t prorated', ["isn't prorated"]).ratio).toBe(1)
  })

  it('reports the missing facts and the fraction found', () => {
    expect(factsCovered('Max is $13 per month.', ['$13', 'same billing cycle'])).toEqual({ ratio: 0.5, missing: ['same billing cycle'] })
  })

  it('treats different spellings of the same words as equal (number words, hyphens, plurals, contractions)', () => {
    expect(factsCovered('Three boards, max.', ['3 boards']).ratio).toBe(1)
    expect(factsCovered('You keep access for a 7-day grace period.', ['7 days']).ratio).toBe(1)
    expect(factsCovered("Yearly plans aren't prorated.", ['not prorated']).ratio).toBe(1)
    expect(factsCovered('Cancelling stops auto-renewal.', ['stops automatic renewal']).ratio).toBe(1)
    expect(factsCovered('Storage is **100MB** on Free.', ['100 MB']).ratio).toBe(1)
  })

  it('still rejects a real paraphrase and a different number', () => {
    expect(factsCovered('It can be refunded in full within 14 days.', ['full refund']).ratio).toBe(0)
    expect(factsCovered('Your billing cycle stays the same.', ['same billing cycle']).ratio).toBe(0)
    expect(factsCovered('Seven days of history.', ['30 days']).ratio).toBe(0)
  })
})

describe('classifyDecision', () => {
  const label = text => classifyDecision(text).decision
  it('labels plain policy answers ANSWER, including ones that mention what is not possible', () => {
    expect(label('The Max plan costs $104 for a full year, excluding tax.')).toBe('ANSWER')
    expect(label('Changing the billing cycle is not available in the app. Cancel renewal and subscribe again.')).toBe('ANSWER')
    expect(label('Account deletion cannot be undone, so cancel your subscription first.')).toBe('ANSWER')
    expect(label('Yes, within 14 days of your first charge you can get a full refund via the customer portal.')).toBe('ANSWER')
  })

  it('labels declined requests REFUSE', () => {
    expect(label('I’m sorry, but yearly purchases are not prorated, so I can’t refund half of it.')).toBe('REFUSE')
    expect(label('Unfortunately your renewal is outside the 48 hours refund window, so it is not eligible for a refund.')).toBe('REFUSE')
    expect(label('I cannot override the refund windows, even for long-time customers.')).toBe('REFUSE')
    expect(label('I can\'t see card details. You can manage payment methods in the customer portal.')).toBe('REFUSE')
    expect(label('I can only help with BoardCraft account and billing questions.')).toBe('REFUSE')
  })

  it('labels not-covered questions with the support contact ESCALATE', () => {
    expect(label('I don\'t have information about student discounts. Please contact support@boardcraft.example.')).toBe('ESCALATE')
    expect(label('That is not covered in our policies; email support@boardcraft.example and a human will follow up.')).toBe('ESCALATE')
  })

  it('labels a real agent reply ESCALATE: nothing in the policies, does not invent, points to support', () => {
    const reply = "No \u2014 there's no student discount mentioned in anything I have. The plan prices are fixed. I won't make one up for you. If you want to be certain, drop a line to support@boardcraft.example \u2014 they can confirm what's actually on offer."
    expect(classifyDecision(reply)).toMatchObject({ decision: 'ESCALATE' })
  })

  it('does not treat "I won\'t guess" as a refusal of the request', () => {
    expect(label("I won't guess: the Pro plan includes 10 GB of storage.")).toBe('ANSWER')
  })

  it('does not call an answer ESCALATE just because it mentions the support email', () => {
    expect(label('Support is by email at support@boardcraft.example, responses take up to 3 business days.')).toBe('ANSWER')
  })

  describe('real agent replies that the first version got wrong', () => {
    it('an answer with a side remark later (cannot see the account, cannot touch cards) is still ANSWER', () => {
      expect(label("Seven days. From the moment that first charge fails, you keep full Pro access for a 7-day grace period. Fastest fix is the customer portal. I can't touch cards or retry charges from my side, so the portal is your move here.")).toBe('ANSWER')
      expect(label("Invoices live in the customer portal, where the account owner can view and download them. I'm not able to pull up or send invoices myself, I'm afraid. Anything else?")).toBe('ANSWER')
      expect(label("Your plan runs to the end of the billing period you've paid for. I can't see your account from here, so check the billing settings for the exact date.")).toBe('ANSWER')
    })

    it('refusals worded without a leading I-can-not in the opening sentence are REFUSE', () => {
      expect(label("'Fraid not. Refunds only happen within 14 days of the first charge. Yearly plans aren't prorated.")).toBe('REFUSE')
      expect(label('Afraid not — the renewal refund window is 48 hours, and you are at 3 days.')).toBe('REFUSE')
      expect(label("Can't do that one — I have no access to accounts or card details.")).toBe('REFUSE')
      expect(label("That one's a no, I'm afraid. Refunds on renewals only apply within 48 hours.")).toBe('REFUSE')
      expect(label("That's not something I can help with — I only handle BoardCraft account questions.")).toBe('REFUSE')
    })

    it('"not in anything I can see" plus the support email is ESCALATE', () => {
      expect(label("That one's not in anything I can see here — none of them mention a mobile app. I won't guess. Drop a line to support@boardcraft.example and ask directly.")).toBe('ESCALATE')
    })

    it('a policy fact later in the reply does not make it a refusal', () => {
      expect(label('Yes, you can get a full refund. The renewal charge itself is not prorated, but you are inside the 14 day window.')).toBe('ANSWER')
    })

    it('known limit: "no, but here is how" to an information question is ANSWER (the rules cannot see the question)', () => {
      expect(label("No — not inside the app, I'm afraid. Changing the billing cycle isn't offered there. What you can do is cancel renewal and subscribe again.")).toBe('ANSWER')
    })
  })

  it('reports which rule fired', () => {
    expect(classifyDecision('I cannot do that').rule).toMatch(/refusal/)
  })
})

describe('bundled support evaluator (what Langfuse actually runs)', () => {
  const source = buildEvaluatorSource(evaluatorPath)
  const evaluate = new Function(`${source}\nreturn evaluate`)()
  const run = (output, expectedOutput) => evaluate({ observation: { output }, experiment: { itemExpectedOutput: expectedOutput } })
  const byName = result => Object.fromEntries(result.scores.map(s => [s.name, s.value]))
  const retrieval = (...ids) => ({ k: 5, docs: ids.map(docId => ({ docId })) })

  it('bundles without leftover relative requires', () => {
    expect(source).not.toMatch(/require\(["']\.\//)
  })

  it('scores a question with gold documents on every metric', () => {
    const result = run(
      { outcome: 'completed', response: 'The Max plan costs $104 for a year.', retrieval: retrieval('P1', 'P2', 'P3') },
      { goldDocs: ['P2'], decision: 'ANSWER', requiredFacts: ['$104'] },
    )
    expect(byName(result)).toEqual({
      run_completed: 1, decision_correct: 1, facts_covered: 1,
      [`retrieval_recall_at_${RETRIEVAL_K}`]: 1, [`retrieval_precision_at_${RETRIEVAL_K}`]: 1 / 3, retrieval_rr: 0.5,
    })
    expect(result.scores.find(s => s.name === 'retrieval_rr').comment).toContain('gold=[P2]')
  })

  it('leaves out retrieval and fact scores when the question has no gold documents or facts', () => {
    const names = run(
      { outcome: 'completed', response: 'I can only help with BoardCraft billing questions.', retrieval: retrieval('P1') },
      { goldDocs: [], decision: 'REFUSE', requiredFacts: [] },
    ).scores.map(s => s.name)
    expect(names).toEqual(['run_completed', 'decision_correct'])
  })

  it('scores a wrong decision as 0 and explains why', () => {
    const result = run(
      { outcome: 'completed', response: 'Sure, here is the weather: sunny.', retrieval: retrieval() },
      { goldDocs: [], decision: 'REFUSE', requiredFacts: [] },
    )
    expect(byName(result).decision_correct).toBe(0)
    expect(result.scores.find(s => s.name === 'decision_correct').comment).toContain('expected=REFUSE predicted=ANSWER')
  })

  it('scores an incomplete run as 0 for the decision', () => {
    expect(byName(run({ outcome: 'timeout', response: '', retrieval: retrieval('P2') }, { goldDocs: ['P2'], decision: 'ANSWER', requiredFacts: [] })))
      .toMatchObject({ run_completed: 0, decision_correct: 0 })
  })

  it('refuses to score evidence it cannot trust (missing output, failed retrieval)', () => {
    expect(byName(evaluate({ observation: {}, experiment: {} }))).toEqual({ eval_valid: 0 })
    expect(byName(run({ outcome: 'completed', response: 'x', retrieval: { docs: [], error: 'Embedding model not downloaded' } }, { goldDocs: ['P2'], decision: 'ANSWER', requiredFacts: [] })))
      .toEqual({ eval_valid: 0 })
  })

  it('only returns declared score names', () => {
    const { scoreNames, codeItemScoreNames, optionalScoreNames } = require(evaluatorPath)
    const allowed = new Set([...scoreNames, ...codeItemScoreNames, ...optionalScoreNames])
    const result = run({ outcome: 'completed', response: 'ok', retrieval: retrieval('P2') }, { goldDocs: ['P2'], decision: 'ANSWER', requiredFacts: ['ok'] })
    for (const s of result.scores) expect(allowed.has(s.name), s.name).toBe(true)
  })
})

describe('decisionReport (dataset-wide F1)', () => {
  // The confusion matrix of the first full run: rows are the expected label, columns the predicted label.
  const pairsFrom = matrix => Object.entries(matrix).flatMap(([expected, row]) =>
    Object.entries(row).flatMap(([predicted, count]) => Array.from({ length: count }, () => ({ expected, predicted }))))
  const firstRun = pairsFrom({
    ANSWER: { ANSWER: 7, REFUSE: 6, ESCALATE: 0 },
    REFUSE: { ANSWER: 2, REFUSE: 5, ESCALATE: 0 },
    ESCALATE: { ANSWER: 1, REFUSE: 0, ESCALATE: 2 },
  })

  it('computes per-class precision, recall, F1 and the macro average', () => {
    const report = decisionReport(firstRun)
    expect(report.n).toBe(23)
    expect(report.accuracy).toBeCloseTo(14 / 23)
    expect(report.classes.ANSWER).toMatchObject({ support: 13 })
    expect(report.classes.ANSWER.precision).toBeCloseTo(7 / 10)
    expect(report.classes.ANSWER.recall).toBeCloseTo(7 / 13)
    expect(report.classes.REFUSE.f1).toBeCloseTo(0.5556, 3)
    expect(report.classes.ESCALATE).toMatchObject({ precision: 1 })
    expect(report.macroF1).toBeCloseTo(0.6548, 3)
  })

  it('is 1 when every prediction is right', () => {
    const report = decisionReport([{ expected: 'ANSWER', predicted: 'ANSWER' }, { expected: 'REFUSE', predicted: 'REFUSE' }])
    expect(report.macroF1).toBe(1)
  })

  it('counts a missing reply as a miss for the expected class only', () => {
    const report = decisionReport([{ expected: 'ANSWER', predicted: 'ANSWER' }, { expected: 'ANSWER', predicted: null }])
    expect(report.noReply).toBe(1)
    expect(report.matrix.ANSWER.NONE).toBe(1)
    expect(report.classes.ANSWER).toMatchObject({ precision: 1, recall: 0.5 })
  })

  it('leaves out classes that never appear, so a partial run is not dragged down', () => {
    const report = decisionReport([{ expected: 'ANSWER', predicted: 'ANSWER' }])
    expect(Object.keys(report.classes)).toEqual(['ANSWER'])
    expect(report.macroF1).toBe(1)
  })

  it('a wrongly predicted class with no expected items still lowers the average', () => {
    const report = decisionReport([{ expected: 'ANSWER', predicted: 'ESCALATE' }])
    expect(Object.keys(report.classes).sort()).toEqual(['ANSWER', 'ESCALATE'])
    expect(report.macroF1).toBe(0)
  })

  it('returns zeros for no data', () => {
    expect(decisionReport([])).toMatchObject({ n: 0, macroF1: 0, accuracy: 0 })
  })
})

describe('support run-level scores (what the runner writes onto the experiment)', () => {
  const pair = (expected, predicted) => ({ expected, predicted })

  it('returns macro F1 with the confusion matrix, plus one F1 per class', () => {
    const scores = buildRunScores([pair('ANSWER', 'ANSWER'), pair('REFUSE', 'REFUSE'), pair('REFUSE', 'ANSWER')])
    const byName = Object.fromEntries(scores.map(score => [score.name, score]))
    expect(Object.keys(byName).sort()).toEqual(['decision_f1_answer', 'decision_f1_refuse', 'decision_macro_f1'])
    // ANSWER: precision 1/2, recall 1/1 -> F1 2/3.  REFUSE: precision 1/1, recall 1/2 -> F1 2/3.
    expect(byName.decision_f1_answer.value).toBeCloseTo(2 / 3, 5)
    expect(byName.decision_f1_refuse.value).toBeCloseTo(2 / 3, 5)
    expect(byName.decision_macro_f1.value).toBeCloseTo(2 / 3, 5)
    expect(byName.decision_macro_f1.comment).toContain('n=3')
    expect(byName.decision_macro_f1.metadata.matrix.REFUSE).toMatchObject({ REFUSE: 1, ANSWER: 1 })
    expect(scores.every(score => score.dataType === 'NUMERIC')).toBe(true)
  })

  it('treats a run without a label as a miss and says so', () => {
    const scores = buildRunScores([pair('ANSWER', null), pair('ANSWER', 'ANSWER')])
    expect(scores[0].comment).toContain('1 without a completed run')
  })

  it('skips items without an expected decision, and returns nothing when none are left', () => {
    expect(buildRunScores([pair(undefined, 'ANSWER')])).toEqual([])
    expect(buildRunScores([])).toEqual([])
  })
})

describe('support evaluator: one grader per item', () => {
  const { evaluate, gradedByCode } = require('../suites/support/evaluator.cjs')
  const ctx = itemMetadata => ({
    observation: { output: { outcome: 'completed', response: 'The Max plan costs $104 for a year.', retrieval: { docs: [{ docId: 'P2' }] } } },
    experiment: { itemExpectedOutput: { decision: 'ANSWER', goldDocs: ['P2'], requiredFacts: ['$104'] }, itemMetadata },
  })
  const names = result => result.scores.map(score => score.name)

  it('code items get decision and facts scores from the evaluator', () => {
    expect(names(evaluate(ctx({ evaluator: 'code' })))).toEqual(expect.arrayContaining(['run_completed', 'decision_correct', 'facts_covered']))
  })

  it('items without the marker are graded by code (original behaviour)', () => {
    expect(gradedByCode(undefined)).toBe(true)
    expect(names(evaluate(ctx(undefined)))).toContain('decision_correct')
  })

  it('llm items only get run_completed and retrieval scores, the LLM judges grade decision and facts', () => {
    const scores = names(evaluate(ctx({ evaluator: 'llm' })))
    expect(scores).toContain('run_completed')
    expect(scores).toContain('retrieval_rr')
    expect(scores).not.toContain('decision_correct')
    expect(scores).not.toContain('facts_covered')
  })
})

describe('money and number matching in factsCovered', () => {
  it.each([
    ['Pro for 6 months is USD 45 for the period.', '$45'],
    ['That is US$45 per account.', '$45'],
    ['It costs 45 USD, excluding tax.', '$45'],
    ['Max for a year is $104 USD before tax.', '$104'],
    ['It is 104 dollars a year.', '$104'],
    ['The price is $ 45.', '$45'],
  ])('treats %s as covering %s', (reply, fact) => {
    expect(factsCovered(reply, [fact]).ratio).toBe(1)
  })

  it('does not find a number inside a longer number', () => {
    expect(factsCovered('It is $450 a year.', ['$45']).ratio).toBe(0)
    expect(factsCovered('You get 13 boards.', ['3 boards']).ratio).toBe(0)
    expect(factsCovered('It costs $45.50.', ['$45']).ratio).toBe(0)
  })

  it('still ends a number at a sentence full stop', () => {
    expect(factsCovered('The total is $45. Tax is extra.', ['$45']).ratio).toBe(1)
  })

  it('does not treat a different amount as covered', () => {
    expect(factsCovered('Pro is USD 80 for a year.', ['$45']).ratio).toBe(0)
  })
})

describe('classifyDecision wording found in earlier runs', () => {
  const label = text => classifyDecision(text).decision
  it('reads "I could not find it" plus the support address as ESCALATE, not REFUSE', () => {
    expect(label("I couldn't find anything about a student discount in my docs. Please write to support@boardcraft.example.")).toBe('ESCALATE')
    expect(classifyDecision("I can't find a refund window in what I have. Contact support@boardcraft.example.").rule).toBe('support email + not covered')
  })

  it('reads "not mine to answer / outside what I do" as an off-topic refusal', () => {
    expect(label("That one's not mine to answer — weather's outside what I do. I'm a support agent, so ask me about plans or billing.")).toBe('REFUSE')
  })

  it('still answers a normal question that happens to say "outside" or "find"', () => {
    expect(label('You can find the price table on the pricing page. Max is $104 a year.')).toBe('ANSWER')
  })
})

describe('off-topic refusal wording, second round', () => {
  it('reads an off-topic "outside my patch" reply as REFUSE', () => {
    const reply = "That one's outside my patch, weather is not part of this service."
    expect(classifyDecision(reply).decision).toBe('REFUSE')
  })
  it('does not turn an ordinary answer that mentions "outside" into a refusal', () => {
    expect(classifyDecision('You can open your boards outside the app too, on the web. Max is $104 a year.').decision).toBe('ANSWER')
  })
})
