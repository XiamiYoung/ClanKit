import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { loadSuite, listSuites, validateDataset, validateEvaluator } = require('../runner/suite.cjs')

const validItem = { id: 'a', input: { prompt: 'do it' }, expectedOutput: { x: 1 } }
const validDataset = { name: 'demo-v1', version: 1, items: [validItem] }

describe('suite loader', () => {
  it('loads the bundled hello suite', () => {
    const suite = loadSuite('hello')
    expect(suite.dataset.name).toBe('hello-v1')
    expect(suite.evaluator.scoreNames.length).toBeGreaterThan(0)
    expect(suite.budgets.agentTimeoutMs).toBeGreaterThan(0)
    expect(listSuites()).toContain('hello')
  })

  it('rejects unsafe or unknown suite names', () => {
    expect(() => loadSuite('../hello')).toThrow(/Invalid suite name/)
    expect(() => loadSuite('does-not-exist')).toThrow(/not found/)
  })

  it('validates dataset.json with readable errors', () => {
    expect(() => validateDataset('s', validDataset)).not.toThrow()
    expect(() => validateDataset('s', { ...validDataset, name: '' })).toThrow(/dataset.name/)
    expect(() => validateDataset('s', { ...validDataset, version: 0 })).toThrow(/version/)
    expect(() => validateDataset('s', { ...validDataset, items: [] })).toThrow(/items/)
    expect(() => validateDataset('s', { ...validDataset, items: [validItem, validItem] })).toThrow(/duplicate item id/)
    expect(() => validateDataset('s', { ...validDataset, items: [{ ...validItem, input: {} }] })).toThrow(/input.prompt/)
    expect(() => validateDataset('s', { ...validDataset, items: [{ ...validItem, expectedOutput: undefined }] })).toThrow(/expectedOutput/)
  })

  it('requires evaluate() and a unique scoreNames list', () => {
    expect(() => validateEvaluator('s', { evaluate() {}, scoreNames: ['a'] })).not.toThrow()
    expect(() => validateEvaluator('s', { scoreNames: ['a'] })).toThrow(/evaluate/)
    expect(() => validateEvaluator('s', { evaluate() {}, scoreNames: [] })).toThrow(/scoreNames/)
    expect(() => validateEvaluator('s', { evaluate() {}, scoreNames: ['a', 'a'] })).toThrow(/duplicates/)
    expect(() => validateEvaluator('s', { evaluate() {}, scoreNames: ['a'], optionalScoreNames: ['b'] })).not.toThrow()
    expect(() => validateEvaluator('s', { evaluate() {}, scoreNames: ['a'], optionalScoreNames: ['a'] })).toThrow(/overlap/)
    expect(() => validateEvaluator('s', { evaluate() {}, scoreNames: ['a'], optionalScoreNames: 'b' })).toThrow(/optionalScoreNames/)
  })

  it('reads suites from an injectable directory', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-suites-'))
    try {
      const dir = path.join(root, 'demo')
      fs.mkdirSync(dir)
      fs.writeFileSync(path.join(dir, 'dataset.json'), JSON.stringify({ ...validDataset, budgets: { agentTimeoutMs: 5 } }))
      fs.writeFileSync(path.join(dir, 'evaluator.cjs'), "module.exports = { scoreNames: ['s'], evaluate() { return { scores: [] } } }")
      expect(loadSuite('demo', root).budgets).toMatchObject({ agentTimeoutMs: 5, workerTimeoutMs: 150000 })
      expect(listSuites(root)).toEqual(['demo'])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('optional run-level evaluator', () => {
  it('is loaded for suites that ship run-evaluator.cjs and absent for the others', () => {
    expect(typeof loadSuite('support').buildRunScores).toBe('function')
    expect(loadSuite('hello').buildRunScores).toBeNull()
  })
})
