import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { judges } = require('../golden/llm-judges.cjs')
const { ensureManagedEvaluation } = require('../runner/managedEvaluation.cjs')
const { itemJudges, ungradableScores, mirroredScores, requiredScoreNames } = require('../runner/run.cjs')

const suite = {
  llmJudges: judges,
  evaluator: { scoreNames: ['run_completed'] },
  dataset: { items: [
    { id: 'J', metadata: { judge_faithfulness: 'yes', scoreNames: ['task_correct'] }, expectedOutput: {} },
    { id: 'C', metadata: { scoreNames: ['task_correct'] }, expectedOutput: {} },
  ] },
}

describe('per-item judges', () => {
  it('selects judges by item metadata', () => {
    expect(itemJudges(suite, 'J').map(j => j.key)).toEqual(['faithfulness'])
    expect(itemJudges(suite, 'C')).toEqual([])
    expect(requiredScoreNames(suite, 'J')).toEqual(['run_completed', 'task_correct'])
  })

  it('scores judged dimensions zero when there is nothing to judge', () => {
    const entry = { itemId: 'J', gradedBy: 'llm-ungradable', ungradable: 'empty reply', traceId: 't', trace: { rootObservationId: 'o' } }
    expect(ungradableScores([entry], suite)).toMatchObject([{ name: 'faithfulness', value: 0, observationId: 'o' }])
  })

  it('mirrors a judge score under the dimension name', () => {
    const entry = { itemId: 'J', gradedBy: 'llm', traceId: 't', trace: { rootObservationId: 'o' }, scores: [{ name: judges[0].scoreName, value: 1, comment: 'ok' }] }
    expect(mirroredScores([entry], suite)).toMatchObject([{ name: 'faithfulness', value: 1, comment: 'grader: llm. ok' }])
  })

  it('passes a code and judge dimension only when both pass', () => {
    const entry = { itemId: 'J', gradedBy: 'llm', traceId: 't', trace: { rootObservationId: 'o' }, scores: [{ name: judges[0].scoreName, value: 1 }, { name: 'faithfulness_code', value: 0 }] }
    expect(mirroredScores([entry], suite)).toMatchObject([{ name: 'faithfulness', value: 0 }])
  })

  it('creates one rule per judge, filtered by its metadata key', async () => {
    const rules = []
    const api = {
      evaluators: { list: async () => ({ data: [], meta: {} }), create: vi.fn(async d => ({ ...d, id: `id-${d.name}`, version: 1 })) },
      evaluationRules: {
        list: async () => ({ data: [], meta: {} }),
        create: async d => { const rule = { ...d, id: `rule-${rules.length}` }; rules.push(rule); return rule },
      },
    }
    const managed = await ensureManagedEvaluation(api, { suiteName: 'golden-x', datasetId: 'd1', sourceCode: 'x', judges: judges.slice(0, 2) })
    expect(rules).toHaveLength(3)
    expect(rules[1].filter.at(-1)).toMatchObject({ column: 'metadata', key: 'judge_faithfulness', value: 'yes' })
    expect(managed.judges.map(j => j.ruleId)).toEqual(['rule-1', 'rule-2'])
  })
})
