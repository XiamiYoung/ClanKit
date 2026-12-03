import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const { publicSnapshots, summarize, trendSvg, replaceBlock, readmeBlock, sitePage, darkColors, assertPublishable } = require('../publish/build.cjs')
const M = require('../dashboard/metrics.js')

const one = (id, value, extra = {}) => ({
  id, suite: 'golden-chat', critical: false, graded: true, outcome: 'completed', dimensions: ['task_correct'], fingerprint: `f-${id}`,
  scores: { task_correct: { value, comment: `reason ${id}` } }, input: `question ${id}`, output: `reply ${id}`, history: [],
  expected: [{ dimension: 'task_correct', checks: [{ type: 'contains_all', values: ['A'] }], criterion: 'Says A.' }],
  conversation: [{ role: 'user', content: 0 }, { role: 'tool_result', name: 'file_operation', content: 1 }],
  trace: [{ name: 'llm.request', messages: [{ role: 'system', content: 2 }] }], retrieval: [{ chunks: [{ text: 2 }] }],
  traceUrl: 'http://localhost:3000/t', sessionId: 's', durationMs: 1500, inputTokens: 10, outputTokens: 2, ...extra,
})
const snapshot = (batch, day, cases, extra = {}) => ({
  schema: 2, batch, downloadedAt: `2026-01-0${day}T00:00:00Z`, texts: ['asked', 'r'.repeat(5000), 'SYSTEM PROMPT', 'unused'],
  runs: [{ suite: 'golden-chat', startedAt: `2026-01-0${day}T00:00:00Z`, model: 'm', gitCommit: 'abc', evaluatorVersion: 1, judgeVersions: {}, experimentUrl: 'http://localhost:3000/e', cases }], ...extra,
})
const snapshots = [
  snapshot('old', 1, [one('C01', 1), one('C02', 0)]),
  snapshot('full', 2, [one('C01', 1), one('C02', 0)]),
  snapshot('full-rerun', 3, [one('C02', 1, { rerun: { runs: 1, passed: 1 } })], { base: 'full' }),
]

describe('publicSnapshots', () => {
  const published = publicSnapshots(snapshots)
  const [old, full, rerun] = published

  it('keeps every number the dashboard computes', () => {
    const numbers = list => M.buildBatches(list).map(batch => M.stats(batch)).map(s => [s.passed, s.total, s.duration, s.tokens])
    expect(numbers(published)).toEqual(numbers(snapshots))
  })

  // The published page has no case details, so no case content is published at all.
  it('publishes results and numbers without any case content', () => {
    expect(JSON.stringify(published)).not.toMatch(/SYSTEM PROMPT|llm\.request|localhost|sessionId|question C|reply C|reason C|Says A|asked|conversation/)
    expect(full.runs[0].cases[1].scores).toEqual({ task_correct: { value: 0 } })
    expect(rerun.base).toBe('full')
    expect(old.texts).toEqual([])
  })
})

describe('summary, picture and README', () => {
  const data = summarize(M.buildBatches(snapshots), [{ id: 'golden-chat', name: 'Chat' }])

  it('lists each run with its score and the cases that did not come from the full run', () => {
    expect(data.runs.map(r => [r.id, r.passed, r.total, r.reruns])).toEqual([['old', 1, 2, 0], ['full', 1, 2, 0], ['full-rerun', 2, 2, 1]])
    expect(data.runs.at(-1).categories).toEqual([{ id: 'golden-chat', name: 'Chat', passed: 2, total: 2, changed: false }])
  })

  it('draws a point per run for every category and overall', () => {
    expect(trendSvg(data).match(/<circle/g)).toHaveLength(6)
  })

  // Same rule as the dashboard: a step between different cases or grading is dashed.
  it('dashes a step where cases or grading changed', () => {
    const reworded = snapshots.map((item, i) => (i === 1 ? snapshot('full', 2, [one('C01', 1, { fingerprint: 'new' }), one('C02', 0)]) : item))
    const changed = summarize(M.buildBatches(reworded), [{ id: 'golden-chat', name: 'Chat' }])
    expect(changed.runs[1]).toMatchObject({ changed: true, categories: [{ changed: true }] })
    expect(trendSvg(changed)).toContain('stroke-dasharray')
  })

  it('states the latest score in either language', () => {
    expect(readmeBlock(data, 'en')).toContain('2 / 2')
    expect(readmeBlock(data, 'zh')).toContain('评测')
  })

  it('replaces only the marked block', () => {
    const text = 'before\n<!-- evals:start -->\nold\n<!-- evals:end -->\nafter\n'
    expect(replaceBlock(text, 'new')).toBe('before\n<!-- evals:start -->\nnew\n<!-- evals:end -->\nafter\n')
    expect(() => replaceBlock('no markers', 'x')).toThrow(/marker/)
  })

  it('adds a way back to the website to the published dashboard', () => {
    expect(sitePage('<nav>\n      <a href="#overview">Dashboard</a></nav>')).toContain('href="../../"')
    expect(() => sitePage('<p></p>')).toThrow(/nav/)
  })

  // Private local suites are listed in a file that is never published.
  it('never asks for the private suite list', () => {
    expect(sitePage('<nav></nav>\n  <script src="../suites/index.local.js"></script>\n  <script src="app.js"></script>')).not.toContain('index.local')
  })

  it('swaps chart colors for ones readable on a dark page', () => {
    expect(darkColors("['#1d5c96', '#c4891c', '#2c5a86']")).toBe("['#5aa2f0', '#c4891c', '#f5b544']")
  })

  it('refuses text that names the user or holds a key', () => {
    expect(() => assertPublishable('fine', ['someone'])).not.toThrow()
    expect(() => assertPublishable('C:\\\\Users\\\\someone\\\\x', ['someone'])).toThrow(/identity/)
    expect(() => assertPublishable(`key sk-${'a'.repeat(40)}`, [])).toThrow()
  })
})
