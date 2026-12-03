import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { pickBatch, summarize, compare, renderReport } = require('../tools/report.cjs')

const record = (batch, startedAt, items, suite = 'golden-chat') => ({ suite, startedAt, datasetVersion: 1, full: true, versions: { batch, model: 'm', gitCommit: 'abc' }, items })
const item = (id, scores, extra = {}) => ({ id, outcome: 'completed', graded: true, critical: false, holdout: false, knownGap: null, dimensions: ['task_correct'], scores, efficiency: { calls: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: null, durationMs: 1000 }, traceUrl: 't', ...extra })

const records = [
  record('base', '2026-01-01T00:00:00Z', [item('C01', { task_correct: 0 })]),
  record('base', '2026-01-02T00:00:00Z', [item('C01', { task_correct: 1, run_completed: 1 }), item('C02', { run_completed: 1 }, { critical: true })]),
  record('next', '2026-01-03T00:00:00Z', [item('C01', { task_correct: 0 }), item('C02', { task_correct: 1 }, { critical: true })]),
]

describe('report', () => {
  it('takes the latest full record of each suite in a batch', () => {
    expect(pickBatch(records, 'base').map(r => r.startedAt)).toEqual(['2026-01-02T00:00:00Z'])
    expect(() => pickBatch(records, 'nope')).toThrow('nope')
  })

  it('counts an applicable dimension without a score as failed', () => {
    const summary = summarize(pickBatch(records, 'base'))
    expect(summary.dimensions.task_correct).toEqual({ passed: 1, applicable: 2 })
    expect(summary.criticalFailures.map(i => i.id)).toEqual(['C02'])
    expect(summary.wholePassed).toBe(1)
    expect(summary.efficiency.inputTokens).toBe(200)
    expect(summary.efficiency.cacheReadTokens).toBeNull()
  })

  it('lists the items that changed between two batches', () => {
    expect(compare(pickBatch(records, 'base'), pickBatch(records, 'next'))).toEqual([
      { id: 'C01', dimension: 'task_correct', from: 1, to: 0 },
      { id: 'C02', dimension: 'task_correct', from: 0, to: 1 },
    ])
  })

  it('renders both sections', () => {
    const text = renderReport(records, 'next', 'base', { C01: { task_correct: 'grader: code. wrong order' } })
    for (const part of ['next', 'base', 'task_correct', 'wrong order', 'Critical', 'C02']) expect(text).toContain(part)
  })
})
