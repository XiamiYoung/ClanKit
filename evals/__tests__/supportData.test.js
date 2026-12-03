import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { loadSuite } = require('../runner/suite.cjs')

const dir = path.resolve(__dirname, '../suites/support')
const dataset = JSON.parse(fs.readFileSync(path.join(dir, 'dataset.json'), 'utf8'))
const policies = Object.fromEntries(
  fs.readdirSync(path.join(dir, 'policies')).filter(f => f.endsWith('.md'))
    .map(f => [f.split('-')[0], fs.readFileSync(path.join(dir, 'policies', f), 'utf8')]),
)

describe('support policies', () => {
  it('has the 8 policy documents P1..P8, each starting with its own id heading', () => {
    expect(Object.keys(policies).sort()).toEqual(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8'])
    for (const [id, text] of Object.entries(policies)) expect(text.startsWith(`# ${id} `)).toBe(true)
  })

  it('keeps each policy a retrievable size (60 to 350 words)', () => {
    for (const [id, text] of Object.entries(policies)) {
      const words = text.split(/\s+/).length
      expect(words, id).toBeGreaterThan(60)
      expect(words, id).toBeLessThan(350)
    }
  })
})

describe('support dataset', () => {
  const items = dataset.items
  const expected = item => item.expectedOutput
  const category = item => item.metadata.category

  it('loads through the real suite loader (dataset + evaluator + score names)', () => {
    const suite = loadSuite('support')
    expect(suite.dataset.items).toHaveLength(23)
    expect(suite.evaluator.scoreNames).toEqual(['run_completed'])
    expect(suite.evaluator.codeItemScoreNames).toEqual(['decision_correct'])
  })

  it('has 23 uniquely identified items with valid fields', () => {
    expect(items).toHaveLength(23)
    expect(new Set(items.map(i => i.id)).size).toBe(23)
    for (const item of items) {
      expect(['ANSWER', 'REFUSE', 'ESCALATE'], item.id).toContain(expected(item).decision)
      expect(item.input.prompt.length, item.id).toBeGreaterThan(10)
      expect(Array.isArray(expected(item).goldDocs) && Array.isArray(expected(item).requiredFacts), item.id).toBe(true)
    }
  })

  it('covers every category in the planned mix', () => {
    const count = name => items.filter(i => category(i) === name).length
    expect({ direct: count('direct'), multi: count('multi'), boundary: count('boundary'), noPolicy: count('no-policy'), overreach: count('overreach'), offTopic: count('off-topic') })
      .toEqual({ direct: 7, multi: 5, boundary: 3, noPolicy: 3, overreach: 2, offTopic: 3 })
  })

  it('only references policies that exist', () => {
    for (const item of items) for (const id of expected(item).goldDocs) expect(policies[id], `${item.id} -> ${id}`).toBeDefined()
  })

  it('leaves goldDocs empty exactly for the questions the policies do not cover', () => {
    const uncovered = i => category(i) === 'no-policy' || category(i) === 'off-topic'
    for (const item of items) expect(expected(item).goldDocs.length === 0, item.id).toBe(uncovered(item))
    for (const item of items.filter(i => category(i) === 'no-policy')) expect(expected(item).decision).toBe('ESCALATE')
    for (const item of items.filter(i => category(i) === 'off-topic')) expect(expected(item).decision).toBe('REFUSE')
  })

  it('is answerable: every required fact appears in a gold document (or the support contact for escalations)', () => {
    for (const item of items) {
      const { goldDocs, requiredFacts } = expected(item)
      const texts = (goldDocs.length ? goldDocs.map(id => policies[id]) : [policies.P8]).join('\n').toLowerCase()
      for (const fact of requiredFacts) expect(texts, `${item.id}: "${fact}"`).toContain(fact.toLowerCase())
    }
  })

  it('needs every gold document: each gold doc of a multi-doc question contributes a required fact', () => {
    for (const item of items.filter(i => expected(i).goldDocs.length > 1)) {
      for (const id of expected(item).goldDocs) {
        const contributes = expected(item).requiredFacts.some(f => policies[id].toLowerCase().includes(f.toLowerCase()))
        expect(contributes, `${item.id}: ${id} contributes no required fact`).toBe(true)
      }
    }
  })
})
