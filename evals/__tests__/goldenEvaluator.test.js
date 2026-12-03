import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { buildEvaluatorSource } = require('../runner/evaluatorSource.cjs')
const { loadSuite } = require('../runner/suite.cjs')
const { requiredScoreNames } = require('../runner/run.cjs')

const suite = loadSuite('golden-chat')
const item = suite.dataset.items.find(entry => entry.id === 'C01')
const GOOD = 'NW-1044\nNW-1046\nNW-1042\nNW-1045\nNW-1043'
const context = (output, expectedOutput = item.expectedOutput) => ({ observation: { output }, experiment: { itemExpectedOutput: expectedOutput } })
const grade = (response, extra = {}) => Object.fromEntries(
  suite.evaluator.evaluate(context({ outcome: 'completed', response, ...extra })).scores.map(score => [score.name, score.value]))

describe('golden C01', () => {
  it('scores a correct reply', () => {
    expect(grade(GOOD)).toEqual({ run_completed: 1, task_correct: 1, constraints_pass: 1 })
  })

  it('separates wrong order from extra content', () => {
    expect(grade('NW-1046\nNW-1044\nNW-1042\nNW-1045\nNW-1043')).toMatchObject({ task_correct: 0, constraints_pass: 1 })
    expect(grade(`Here is the list:\n${GOOD}`)).toMatchObject({ constraints_pass: 0 })
    expect(grade(GOOD.split('\n').map(line => `- ${line}`).join('\n'))).toMatchObject({ task_correct: 1, constraints_pass: 0 })
  })

  it('does not accept a longer order number', () => {
    expect(grade(GOOD.replace('NW-1044', 'NW-10440'))).toMatchObject({ task_correct: 0 })
  })

  it('scores every declared dimension 0 for an empty reply or an unfinished run', () => {
    expect(grade('  ')).toEqual({ run_completed: 1, task_correct: 0, constraints_pass: 0 })
    expect(grade(GOOD, { outcome: 'timeout' })).toEqual({ run_completed: 0, task_correct: 0, constraints_pass: 0 })
  })

  it('explains each score and names the grader', () => {
    const { scores } = suite.evaluator.evaluate(context({ outcome: 'completed', response: 'x' }))
    for (const score of scores.slice(1)) expect(score.comment).toMatch(/^grader: code\. /)
  })

  it('rejects evidence it cannot grade', () => {
    expect(suite.evaluator.evaluate(context(null)).scores[0]).toMatchObject({ name: 'eval_valid', value: 0 })
    const unknown = suite.evaluator.evaluate(context({ outcome: 'completed', response: 'x' }, { checks: { task_correct: [{ type: 'nope' }] } }))
    expect(unknown.scores).toEqual([expect.objectContaining({ name: 'eval_valid', value: 0 })])
  })

  it('behaves the same when bundled for Langfuse', () => {
    const evaluate = new Function(`${buildEvaluatorSource(suite.evaluatorPath)}\nreturn evaluate`)()
    expect(evaluate(context({ outcome: 'completed', response: GOOD })).scores.map(s => s.value)).toEqual([1, 1, 1])
  })

  it('makes the runner wait for the item score names', () => {
    expect(requiredScoreNames(suite, 'C01')).toEqual(['run_completed', 'task_correct', 'constraints_pass'])
    expect([...item.metadata.scoreNames].sort()).toEqual(Object.keys(item.expectedOutput.checks).sort())
  })
})
