import { describe, it, expect, afterAll } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs'
import os from 'os'
import path from 'path'

const require = createRequire(import.meta.url)
const { listSets, findSet, categoryOf, writeIndex } = require('../runner/sets.cjs')
const { loadSuite, listSuites } = require('../runner/suite.cjs')
const { recordFrom } = require('../dashboard/import.cjs')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sets-'))
afterAll(() => fs.rmSync(root, { recursive: true }))
const put = (file, content) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), typeof content === 'string' ? content : JSON.stringify(content))
}
const category = at => {
  put(`${at}/dataset.json`, { name: 'd', version: 1, items: [{ id: 'a', input: { prompt: 'q' }, expectedOutput: {} }] })
  put(`${at}/evaluator.cjs`, "module.exports = { scoreNames: ['s'], evaluate: () => ({ scores: [] }) }")
}
put('core/suite.json', { title: 'Core', order: 1, categories: { chat: 'core-chat' } })
category('core/chat')
put('core/data/b.js', '')
put('core/data/a.js', '')
put('mine-local/suite.json', { title: 'Mine', local: true, order: 2, categories: { qa: 'mine' } })
category('mine-local/qa')
category('single')

describe('suites', () => {
  it('finds each folder with a suite.json, in its order', () => {
    expect(listSets(root).map(s => s.id)).toEqual(['core', 'mine-local'])
    expect(() => findSet('nope', root)).toThrow(/core, mine-local/)
  })

  it('runs a category by its run name, and a single folder by its own', () => {
    expect(categoryOf('mine', root).dir).toBe(path.join(root, 'mine-local', 'qa'))
    expect(loadSuite('core-chat', root).dir).toBe(path.join(root, 'core', 'chat'))
    expect(loadSuite('single', root).dir).toBe(path.join(root, 'single'))
    expect(listSuites(root)).toEqual(['core-chat', 'mine', 'single'])
  })

  it('lists committed suites and local ones in separate files', () => {
    writeIndex(root)
    const read = name => { const window = {}; new Function('window', fs.readFileSync(path.join(root, name), 'utf8'))(window); return window.EVAL_SUITES }
    expect(read('index.js')).toEqual([{ id: 'core', title: 'Core', order: 1, files: ['../suites/core/data/a.js', '../suites/core/data/b.js'] }])
    expect(read('index.local.js').map(s => s.id)).toEqual(['mine-local'])
    expect(fs.readFileSync(path.join(root, 'index.js'), 'utf8')).not.toContain('mine')
    fs.rmSync(path.join(root, 'mine-local'), { recursive: true })
    writeIndex(root)
    expect(fs.existsSync(path.join(root, 'index.local.js'))).toBe(false)
  })
})

describe('importing a past experiment', () => {
  const suite = { name: 'mine', dataset: { name: 'd', version: 1, items: [{ id: 'a', input: { prompt: 'q' }, expectedOutput: {} }] } }
  const entry = prompt => ({
    item: suite.dataset.items[0], traceId: 't1', scores: [{ name: 's', value: 1 }],
    root: { projectId: 'p', input: { prompt }, output: { outcome: 'completed' }, metadata: { model: 'm', evaluatorVersion: 2, 'judgeVersions.facts': 3, gitCommit: 'abc' } },
  })
  const run = { id: 'r1', name: 'mine/2026-01-01T00:00:00.000Z', startTime: '2026-01-01T00:00:00.000Z' }

  it('records the run with its setup and links', () => {
    const record = recordFrom({ suite, run, entries: [entry('q')], baseUrl: 'http://host/' })
    expect(record).toMatchObject({ suite: 'mine', full: true, startedAt: '2026-01-01T00:00:00.000Z', experimentUrl: 'http://host/project/p/experiments/results?baseline=r1' })
    expect(record.versions).toMatchObject({ model: 'm', evaluatorVersion: 2, judgeVersions: { facts: 3 } })
    expect(record.versions.batch).toMatch(/^run-\d{4}-\d{4}$/)
    expect(record.items[0]).toMatchObject({ id: 'a', traceUrl: 'http://host/project/p/traces/t1', scores: { s: 1 } })
    expect(record.items[0].fingerprint).toBeTruthy()
  })

  it('gives no fingerprint to a case that has been reworded since the run', () => {
    expect(recordFrom({ suite, run, entries: [entry('older wording')], baseUrl: 'http://host' }).items[0].fingerprint).toBeUndefined()
  })
})
