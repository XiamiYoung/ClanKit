import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { buildEvalConfig, summarizeRequests } = require('../runner/appWorker.cjs')
const { loadSuite } = require('../runner/suite.cjs')
const { EXCLUDED_TOOLS } = require('../driver/appDriver.cjs')

const run = path.resolve(os.tmpdir(), 'run', 'C01')
const config = () => buildEvalConfig({
  suite: { name: 'golden-chat', dataset: { language: 'en' } },
  provider: { id: 'p1', type: 'deepseek', baseURL: 'http://localhost:1', apiKey: 'SECRET' },
  model: 'm1',
  work: path.join(run, 'work'),
  dataDir: path.join(run, 'appdata', 'clankit', 'data'),
  langfuse: { enabled: true, baseUrl: 'http://localhost:3000', publicKey: 'pk', secretKey: 'LFSECRET' },
  traceAttributes: { sessionId: 's' },
})

describe('buildEvalConfig', () => {
  it('has no secrets', () => {
    expect(JSON.stringify(config())).not.toMatch(/SECRET/)
  })

  it('keeps every path under the run directory', () => {
    const { artifactPath, DoCPath, skillsPath } = config()
    for (const value of [artifactPath, DoCPath, skillsPath]) {
      expect(path.relative(run, value).startsWith('..')).toBe(false)
    }
  })

  it('selects the eval model and blocks outside tools without auto-approval', () => {
    const result = config()
    expect(result).toMatchObject({
      defaultProvider: 'p1', utilityModel: { provider: 'deepseek', model: 'm1' }, excludedToolNames: EXCLUDED_TOOLS,
      sandboxConfig: { defaultMode: 'sandbox', sandboxAllowList: [], dangerBlockList: [] }, _scenario: 'eval-golden-chat',
    })
    expect(result.providers).toHaveLength(1)
  })
})

describe('summarizeRequests', () => {
  const record = {
    provider: 'openai', durationMs: 5, usage: { input: 10, output: 2 }, cachedInput: null,
    input: { messages: [{ role: 'system', content: 'abcd' }, { role: 'user', content: 'x' }], tools: [{ name: 't' }] },
  }

  it('sums known numbers and keeps unknown usage as null', () => {
    expect(summarizeRequests([record, record])).toEqual({
      calls: 2, inputTokens: 20, outputTokens: 4, cacheReadTokens: null, cacheWriteTokens: null,
      systemChars: 8, toolsChars: 2 * JSON.stringify(record.input.tools).length, durationMs: 10,
    })
    expect(summarizeRequests([record, { ...record, usage: {} }]).inputTokens).toBeNull()
  })

  it('reports no requests as unknown usage', () => {
    expect(summarizeRequests([])).toMatchObject({ calls: 0, inputTokens: null, outputTokens: null })
  })

  it('reads the Anthropic system field', () => {
    expect(summarizeRequests([{ provider: 'anthropic', usage: {}, input: { system: [{ type: 'text', text: 'abc' }] } }]).systemChars).toBe(3)
  })
})

describe('suite driver', () => {
  const suiteWith = driver => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suites-'))
    fs.mkdirSync(path.join(dir, 'demo'))
    fs.writeFileSync(path.join(dir, 'demo', 'dataset.json'), JSON.stringify({ name: 'demo', version: 1, driver, items: [{ id: 'a', input: { prompt: 'p' }, expectedOutput: {} }] }))
    fs.writeFileSync(path.join(dir, 'demo', 'evaluator.cjs'), "module.exports = { evaluate() {}, scoreNames: ['x'] }")
    return () => loadSuite('demo', dir)
  }

  it('accepts app and rejects an unknown driver', () => {
    expect(suiteWith('app')).not.toThrow()
    expect(suiteWith('browser')).toThrow('driver')
  })
})
