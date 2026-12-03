import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { chunkText, validateEvidence, evidenceRecall, evidenceRR } = require('../tools/evidence.cjs')

const para = (label, size) => `${label} ` + 'word '.repeat(Math.ceil(size / 5))

describe('chunkText matches ClanKit knowledge-base chunking', () => {
  // knowledge.js does not export _chunkText, so the real function is cut out of the source and compared on samples.
  const source = fs.readFileSync(path.join(__dirname, '../../electron/ipc/knowledge.js'), 'utf8')
  const match = source.match(/function _chunkText\(content\) \{[\s\S]*?\n\}\n/)
  const real = new Function(`${match[0]}; return _chunkText`)()

  const samples = [
    'one short paragraph',
    [para('A', 400), para('B', 400), para('C', 400), para('D', 900)].join('\n\n'),
    para('HUGE', 7000),
    ['x', '', 'y', '\n\n\nz'].join('\n\n'),
    Array.from({ length: 30 }, (_, i) => para(`P${i}`, 150)).join('\n\n'),
  ]
  samples.forEach((sample, index) => {
    it(`sample ${index + 1} gives identical chunks`, () => {
      expect(chunkText(sample)).toEqual(real(sample))
    })
  })
})

describe('validateEvidence', () => {
  const docs = { 'a.md': [para('Intro', 600), 'Pro plan costs $10 per month.', para('Filler', 900), 'Free plan has 3 boards.'].join('\n\n') }
  const item = (id, expectedOutput, metadata = {}) => ({ id, expectedOutput, metadata })

  it('passes when every span is inside a chunk of its document', () => {
    const result = validateEvidence([item('q1', { evidence: [{ doc: 'a.md', span: 'Pro plan costs $10 per month.' }] })], docs)
    expect(result.problems).toEqual([])
    expect(result.rows[0].spans[0].chunkIds.length).toBeGreaterThan(0)
  })

  it('fails when a span is not in the document', () => {
    const result = validateEvidence([item('q1', { evidence: [{ doc: 'a.md', span: 'Pro plan costs $99' }] })], docs)
    expect(result.problems[0]).toMatchObject({ itemId: 'q1' })
    expect(result.problems[0].message).toMatch(/not found/)
  })

  it('fails when the document is unknown', () => {
    const result = validateEvidence([item('q1', { evidence: [{ doc: 'zzz.md', span: 'x' }] })], docs)
    expect(result.problems[0].message).toMatch(/unknown document/)
  })

  it('multi-chunk items need their spans in different chunks', () => {
    const together = { evidence: [{ doc: 'a.md', span: 'Pro plan costs $10 per month.' }, { doc: 'a.md', span: 'Pro plan' }] }
    expect(validateEvidence([item('q2', together, { category: 'rag-multi' })], docs).problems[0].message).toMatch(/different chunks/)
    const apart = { evidence: [{ doc: 'a.md', span: 'Pro plan costs $10 per month.' }, { doc: 'a.md', span: 'Free plan has 3 boards.' }] }
    expect(validateEvidence([item('q3', apart, { category: 'rag-multi' })], docs).problems).toEqual([])
  })

  it('terms that must be absent (not-covered questions) fail when a document mentions them', () => {
    expect(validateEvidence([item('q4', { absentTerms: ['dark mode'] })], docs).problems).toEqual([])
    expect(validateEvidence([item('q4', { absentTerms: ['Free Plan'] })], docs).problems[0].message).toMatch(/absent term/)
  })
})

describe('evidenceRecall and evidenceRR', () => {
  const spans = ['alpha fact', 'beta fact']
  it('recall is the share of spans found in any retrieved chunk (whitespace-insensitive)', () => {
    expect(evidenceRecall(spans, ['x alpha   fact y', 'nothing'])).toBe(0.5)
    expect(evidenceRecall(spans, ['alpha fact', 'beta\nfact'])).toBe(1)
    expect(evidenceRecall(spans, [])).toBe(0)
  })

  it('reciprocal rank is 1 over the rank of the first chunk holding any span, 0 when none does', () => {
    expect(evidenceRR(spans, ['nothing', 'beta fact', 'alpha fact'])).toBe(0.5)
    expect(evidenceRR(spans, ['alpha fact'])).toBe(1)
    expect(evidenceRR(spans, ['nothing'])).toBe(0)
  })
})
