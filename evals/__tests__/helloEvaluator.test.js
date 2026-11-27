import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { buildEvaluatorSource } = require('../runner/evaluatorSource.cjs')
const evaluatorPath = path.join(__dirname, '../suites/hello/evaluator.cjs')

const expectedOutput = { file: 'result.txt', content: '42' }
const goodOutput = {
  outcome: 'completed',
  events: [{ type: 'tool_call', name: 'file_operation' }],
  files: { 'result.txt': '42\n' },
}
const byName = result => Object.fromEntries(result.scores.map(score => [score.name, score.value]))
const ctx = output => ({ observation: { output }, experiment: { itemExpectedOutput: expectedOutput } })

// This mirrors how Langfuse's Lambda loads the evaluator: it evaluates the bundled source
// and calls the top-level evaluate(ctx) function.
function loadBundled() {
  const source = buildEvaluatorSource(evaluatorPath)
  return { source, evaluate: new Function(`${source}\nreturn evaluate`)() }
}

describe('bundled evaluator (what Langfuse actually runs)', () => {
  it('produces a self-contained script that defines evaluate()', () => {
    const { source, evaluate } = loadBundled()
    expect(typeof evaluate).toBe('function')
    expect(source).not.toMatch(/require\(["']\.\//) // no leftover relative requires
  })

  it('scores a correct run 1/1/1 and returns every declared score name', () => {
    const { evaluate } = loadBundled()
    const { scoreNames } = require(evaluatorPath)
    const result = evaluate(ctx(goodOutput))
    expect(byName(result)).toEqual({ run_completed: 1, file_correct: 1, used_file_tool: 1 })
    expect(result.scores.map(score => score.name).sort()).toEqual([...scoreNames].sort())
  })

  it('scores a wrong answer, a skipped tool or a timeout as 0', () => {
    const { evaluate } = loadBundled()
    expect(byName(evaluate(ctx({ ...goodOutput, files: { 'result.txt': '43' } }))).file_correct).toBe(0)
    expect(byName(evaluate(ctx({ ...goodOutput, events: [] }))).used_file_tool).toBe(0)
    expect(byName(evaluate(ctx({ ...goodOutput, outcome: 'timeout' }))).run_completed).toBe(0)
    expect(byName(evaluate(ctx({ outcome: 'harness_error', events: [], files: {} })))).toEqual({ run_completed: 0, file_correct: 0, used_file_tool: 0 })
  })

  it('reports unusable evidence with eval_valid=0 instead of scoring', () => {
    const { evaluate } = loadBundled()
    expect(byName(evaluate({ observation: {}, experiment: {} }))).toEqual({ eval_valid: 0 })
  })
})
