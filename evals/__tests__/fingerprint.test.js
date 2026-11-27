import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const { itemFingerprint, buildHistoryRecord } = require('../golden/history.cjs')

const item = {
  id: 'C01', input: { prompt: 'p', scenario: { a: 1, b: 2 } }, expectedOutput: { checks: { task_correct: [] } },
  metadata: { evaluator: 'golden', scoreNames: ['task_correct'], judge_style_fit: 'yes', knownGap: 'G1', critical: true },
}

describe('itemFingerprint', () => {
  it('ignores key order and labels that do not change the case or its grading', () => {
    const { knownGap, critical, ...grading } = item.metadata
    const same = { ...item, input: { scenario: { b: 2, a: 1 }, prompt: 'p' }, metadata: grading }
    expect(itemFingerprint(same)).toBe(itemFingerprint(item))
    expect(itemFingerprint(item)).toMatch(/^[0-9a-f]{16}$/)
  })

  it('changes with the input, the checks, the scores asked for or the judges', () => {
    const base = itemFingerprint(item)
    expect(itemFingerprint({ ...item, input: { prompt: 'q' } })).not.toBe(base)
    expect(itemFingerprint({ ...item, expectedOutput: {} })).not.toBe(base)
    expect(itemFingerprint({ ...item, metadata: { ...item.metadata, scoreNames: [] } })).not.toBe(base)
    expect(itemFingerprint({ ...item, metadata: { ...item.metadata, judge_style_fit: 'no' } })).not.toBe(base)
  })

  it('is saved with every history record', () => {
    const record = buildHistoryRecord({
      summary: { runName: 's/2026-01-01T00:00:00.000Z', items: [{ itemId: 'C01', outcome: 'completed' }] },
      suite: { name: 's', dataset: { name: 'd', version: 1, items: [item] } }, versions: {}, outputs: {},
    })
    expect(record.items[0].fingerprint).toBe(itemFingerprint(item))
  })
})
