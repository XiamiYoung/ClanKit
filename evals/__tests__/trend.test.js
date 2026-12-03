import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { buildTrend, renderTrendHtml } = require('../tools/trend.cjs')

const item = scores => ({ itemId: 'q', scores: Object.entries(scores).map(([name, value]) => ({ name, value })) })
const summary = (startedAt, items) => ({ runName: `s/${startedAt}`, startedAt, items })

describe('buildTrend', () => {
  it('averages each score per run and orders runs by start time', () => {
    const late = summary('2026-11-23T02:00:00Z', [item({ decision_correct: 1 }), item({ decision_correct: 0 })])
    const early = summary('2026-11-20T02:00:00Z', [item({ decision_correct: 1 }), item({ decision_correct: 1 })])
    const trend = buildTrend([late, early], { minItems: 1 })
    expect(trend.runs.map(run => run.startedAt)).toEqual(['2026-11-20T02:00:00Z', '2026-11-23T02:00:00Z'])
    expect(trend.series.decision_correct).toEqual([1, 0.5])
  })

  it('drops partial runs so a one-item smoke test does not become a trend point', () => {
    const full = summary('2026-11-20T02:00:00Z', Array.from({ length: 10 }, () => item({ decision_correct: 1 })))
    const smoke = summary('2026-11-21T02:00:00Z', [item({ decision_correct: 0 })])
    const trend = buildTrend([full, smoke])
    expect(trend.runs).toHaveLength(1)
  })

  it('leaves a gap (null) instead of zero when a run never produced a score', () => {
    const a = summary('2026-11-20T02:00:00Z', [item({ decision_correct: 1, retrieval_recall_at_3: 0.5 })])
    const b = summary('2026-11-21T02:00:00Z', [item({ decision_correct: 1, retrieval_recall_at_5: 0.7 })])
    const trend = buildTrend([a, b], { minItems: 1 })
    expect(trend.series.retrieval_recall_at_5).toEqual([null, 0.7])
  })
})

describe('renderTrendHtml', () => {
  it('draws one polyline per metric that connects only real points', () => {
    const trend = {
      runs: [{ startedAt: 'a' }, { startedAt: 'b' }, { startedAt: 'c' }],
      series: { decision_correct: [0.8, null, 0.9] },
    }
    const html = renderTrendHtml(trend)
    expect(html).toContain('<polyline')
    expect(html.match(/<polyline/g)).toHaveLength(1)
    expect(html).not.toMatch(/points="[^"]*,\s*NaN/)
  })
})
