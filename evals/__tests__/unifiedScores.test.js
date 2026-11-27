import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { llmDecisionScores, mirroredScores } = require('../runner/run.cjs')

const decisionJudge = { key: 'decision', scoreName: 'LLM judge: decision', outputDefinition: { dataType: 'CATEGORICAL' } }
const factsJudge = { key: 'facts', scoreName: 'LLM judge: facts', unifiedScoreName: 'facts_covered', outputDefinition: { dataType: 'NUMERIC' } }

const suiteWith = judges => ({
  llmJudges: judges,
  dataset: { items: [{ id: 'q1', expectedOutput: { decision: 'ANSWER' }, metadata: { evaluator: 'llm' } }, { id: 'q2', expectedOutput: { decision: 'REFUSE' }, metadata: { evaluator: 'code' } }] },
})
const items = [
  { itemId: 'q1', gradedBy: 'llm', traceId: 't1', trace: { rootObservationId: 'o1' }, scores: [{ name: 'LLM judge: decision', stringValue: 'ANSWER', comment: 'it answered' }, { name: 'LLM judge: facts', value: 0, comment: 'missing $80' }] },
  { itemId: 'q2', gradedBy: 'code', traceId: 't2', trace: { rootObservationId: 'o2' }, scores: [{ name: 'decision_correct', value: 1, comment: 'expected=REFUSE predicted=REFUSE' }] },
]

describe('llmDecisionScores', () => {
  it('keeps the legacy name when the judge sets no unifiedScoreName', () => {
    const [score] = llmDecisionScores(items, suiteWith([decisionJudge]))
    expect(score).toMatchObject({ name: 'decision_correct_llm', value: 1, traceId: 't1', observationId: 'o1' })
    expect(score.comment).toContain('expected=ANSWER predicted=ANSWER')
  })

  it('uses the unified name and marks the grader when the judge sets unifiedScoreName', () => {
    const [score] = llmDecisionScores(items, suiteWith([{ ...decisionJudge, unifiedScoreName: 'decision_correct' }]))
    expect(score.name).toBe('decision_correct')
    expect(score.comment.startsWith('grader: llm. ')).toBe(true)
  })

  it('scores 0 when the judge label differs from the expected decision', () => {
    const wrong = [{ ...items[0], scores: [{ name: 'LLM judge: decision', stringValue: 'REFUSE' }] }, items[1]]
    expect(llmDecisionScores(wrong, suiteWith([decisionJudge]))[0].value).toBe(0)
  })
})

describe('mirroredScores', () => {
  it('copies a numeric judge score under the unified name for llm-graded items only', () => {
    const scores = mirroredScores(items, suiteWith([decisionJudge, factsJudge]))
    expect(scores).toHaveLength(1)
    expect(scores[0]).toMatchObject({ traceId: 't1', observationId: 'o1', name: 'facts_covered', value: 0, dataType: 'NUMERIC', environment: 'sdk-experiment' })
    expect(scores[0].comment).toBe('grader: llm. missing $80')
  })

  it('ignores judges without a unifiedScoreName and skips items whose judge score is missing', () => {
    expect(mirroredScores(items, suiteWith([decisionJudge]))).toEqual([])
    const noScore = [{ ...items[0], scores: [] }, items[1]]
    expect(mirroredScores(noScore, suiteWith([factsJudge]))).toEqual([])
  })
})

describe('ungradable LLM items', () => {
  const { ungradableReason, ungradableScores } = require('../runner/run.cjs')
  const withFacts = {
    llmJudges: [{ ...decisionJudge, unifiedScoreName: 'decision_correct' }, factsJudge],
    dataset: { items: [{ id: 'q1', expectedOutput: { decision: 'ANSWER', requiredFacts: ['$80'] }, metadata: { evaluator: 'llm' } }, { id: 'q2', expectedOutput: { decision: 'REFUSE', requiredFacts: [] }, metadata: { evaluator: 'llm' } }] },
  }

  it('reports why the judges have nothing to read, and null for a normal reply', () => {
    expect(ungradableReason({ outcome: 'completed', response: 'Max is $104.' })).toBeNull()
    expect(ungradableReason({ outcome: 'completed', response: '  \n' })).toContain('empty reply')
    expect(ungradableReason({ outcome: 'error', error: 'Unexpected permission request', response: '' })).toContain('outcome=error: Unexpected permission request')
  })

  it('scores decision and facts 0 for an unjudged item, and never scores faithfulness', () => {
    const entries = [{ itemId: 'q1', gradedBy: 'llm-ungradable', ungradable: 'the agent produced an empty reply', traceId: 't1', trace: { rootObservationId: 'o1' } }]
    const scores = ungradableScores(entries, withFacts)
    expect(scores.map(score => [score.name, score.value])).toEqual([['decision_correct', 0], ['facts_covered', 0]])
    expect(scores[0].comment).toContain('expected=ANSWER predicted=(no label). Not judged: the agent produced an empty reply')
  })

  it('skips facts when the item has no required facts, and skips items that were judged normally', () => {
    const entries = [
      { itemId: 'q2', gradedBy: 'llm-ungradable', ungradable: 'x', traceId: 't2', trace: { rootObservationId: 'o2' } },
      { itemId: 'q1', gradedBy: 'llm', traceId: 't1', trace: { rootObservationId: 'o1' } },
    ]
    expect(ungradableScores(entries, withFacts).map(score => score.name)).toEqual(['decision_correct'])
  })
})
