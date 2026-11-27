/**
 * Evaluator for the "support" suite. Langfuse runs evaluate(ctx) after each experiment item.
 *
 * ctx.observation.output            what the worker recorded (response, retrieval, outcome)
 * ctx.experiment.itemExpectedOutput { goldDocs, decision, requiredFacts } from dataset.json
 *
 * Scores per item:
 *   always:    run_completed
 *   code items only (dataset item metadata.evaluator = "code"; "llm" items are graded by the LLM judges instead):
 *              decision_correct, facts_covered (only when the question lists required facts)
 *   optional:  retrieval_*             only when the question has gold policies
 * (Optional scores are simply left out, never scored 0, so averages in Langfuse are not diluted.)
 */
const { RETRIEVAL_K, retrievalScores, factsCovered, classifyDecision } = require('./scoring.cjs')

const RECALL = `retrieval_recall_at_${RETRIEVAL_K}`
const PRECISION = `retrieval_precision_at_${RETRIEVAL_K}`
const RR = 'retrieval_rr'

const scoreNames = ['run_completed']
// Only for items graded by code. Which ones is decided by the dataset (see gradedByCode).
const codeItemScoreNames = ['decision_correct']
const optionalScoreNames = ['facts_covered', RECALL, PRECISION, RR]

// Items without the marker are graded by code (the original behaviour).
const gradedByCode = itemMetadata => (itemMetadata?.evaluator ?? 'code') === 'code'

const score = (name, value, comment) => ({ name, value, dataType: 'NUMERIC', ...(comment ? { comment } : {}) })

function evaluate(ctx) {
  const output = ctx.observation?.output
  const expected = ctx.experiment?.itemExpectedOutput
  if (!output || !expected) {
    return { scores: [score('eval_valid', 0, 'Missing output or expected output')] }
  }
  const goldDocs = expected.goldDocs || []
  const requiredFacts = expected.requiredFacts || []
  // A failed retrieval is a broken harness, not a bad answer: refuse to score it.
  if (goldDocs.length && output.retrieval?.error) {
    return { scores: [score('eval_valid', 0, `Retrieval failed: ${output.retrieval.error}`)] }
  }

  const completed = output.outcome === 'completed'
  const scores = [score('run_completed', completed ? 1 : 0, `outcome=${output.outcome}`)]

  const byCode = gradedByCode(ctx.experiment?.itemMetadata)
  if (byCode) {
    const { decision, rule } = classifyDecision(output.response)
    scores.push(score('decision_correct', completed && decision === expected.decision ? 1 : 0,
      `expected=${expected.decision} predicted=${completed ? decision : '(run did not complete)'} (${completed ? rule : output.outcome})`))
  }

  if (byCode && requiredFacts.length) {
    const facts = factsCovered(output.response, requiredFacts)
    scores.push(score('facts_covered', facts.ratio, facts.missing.length ? `missing: ${facts.missing.join(' | ')}` : 'all required facts present'))
  }

  if (goldDocs.length) {
    const retrievedIds = (output.retrieval?.docs || []).map(doc => doc.docId)
    const result = retrievalScores(goldDocs, retrievedIds, RETRIEVAL_K)
    const detail = `gold=[${goldDocs}] retrieved=[${retrievedIds}] missing=[${result.missing}]`
    scores.push(score(RECALL, result.recall, detail), score(PRECISION, result.precision, detail), score(RR, result.rr, detail))
  }
  return { scores }
}

module.exports = { scoreNames, codeItemScoreNames, optionalScoreNames, gradedByCode, evaluate }
