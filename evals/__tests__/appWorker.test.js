import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { buildEvalConfig, summarizeRequests, scenarioProviders } = require('../runner/appWorker.cjs')
const { loadSuite } = require('../runner/suite.cjs')
const { EXCLUDED_TOOLS } = require('../driver/appDriver.cjs')

const run = path.resolve(os.tmpdir(), 'run', 'C01')
const config = (options = {}) => buildEvalConfig({
  suite: { name: 'golden-chat', dataset: { language: 'en' } },
  provider: { id: 'p1', type: 'deepseek', baseURL: 'http://localhost:1', apiKey: 'SECRET' },
  model: 'm1',
  work: path.join(run, 'work'),
  dataDir: path.join(run, 'appdata', 'clankit', 'data'),
  langfuse: { enabled: true, baseUrl: 'http://localhost:3000', publicKey: 'pk', secretKey: 'LFSECRET' },
  traceAttributes: { sessionId: 's' },
  ...options,
})

describe('buildEvalConfig', () => {
  it('routes each group member to the selected runtime and keeps external native sources off', () => {
    const internal = { id: 'plan', type: 'openai_chatgpt' }
    const providers = [{ id: 'codex1', type: 'codex', settings: { executablePath: 'C:/codex' } }, { id: 'cc1', type: 'claude_code' }]
    const result = scenarioProviders([{ id: 'a' }, { id: 'b', runtime: 'codex' }, { id: 'c', runtime: 'claude_code', modelId: 'haiku' }], { providers }, internal, 'test-model')
    expect(result.agents.map(agent => agent.providerId)).toEqual(['plan', 'codex1', 'cc1'])
    expect(result.agents[0].modelId).toBe('test-model')
    expect(result.agents[1]).toMatchObject({ modelId: null, externalOptions: { useNativeMcp: false, useNativeSkills: false } })
    expect(result.agents[2].modelId).toBe('haiku')
    expect(result.additionalProviders).toEqual(providers)
    expect(() => scenarioProviders([{ id: 'a', runtime: 'codex' }], { providers: [] }, internal, 'm')).toThrow(/Configure/)
  })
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
      sandboxConfig: { defaultMode: 'sandbox', sandboxAllowList: [], dangerBlockList: [] }, _scenario: 'eval-golden-chat', _externalSessionPurpose: 'evaluation',
    })
    expect(result.providers).toHaveLength(1)
  })

  it('saves native sessions as a normal chat does for items that must resume them', () => {
    expect(config({ nativeResume: true })).not.toHaveProperty('_externalSessionPurpose')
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

  it('does not present partial internal usage as the total for an external group', () => {
    expect(summarizeRequests([record], true)).toMatchObject({ calls: 1, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null })
  })

  it('reads the Anthropic system field', () => {
    expect(summarizeRequests([{ provider: 'anthropic', usage: {}, input: { system: [{ type: 'text', text: 'abc' }] } }]).systemChars).toBe(3)
  })
})

describe('suite driver', () => {
  it('loads external cases for both runtimes, mixed groups, continuation and tool fixtures', () => {
    const suite = loadSuite('golden-external')
    const scenarios = suite.dataset.items.map(item => item.input.scenario)
    for (const runtime of ['codex', 'claude_code']) {
      const own = scenarios.filter(s => s.agents.some(agent => agent.runtime === runtime))
      expect(own.some(s => s.chat.type === 'group' && s.agents.some(agent => !agent.runtime))).toBe(true)
      expect(own.some(s => s.userTurns?.length > 1)).toBe(true)
      expect(own.some(s => s.skills?.length)).toBe(true)
      expect(own.some(s => s.mcpServers?.length)).toBe(true)
      expect(own.some(s => s.knowledge?.length)).toBe(true)
      expect(own.some(s => s.tools?.length)).toBe(true)
    }
    expect(scenarios.some(s => s.agents.some(a => a.runtime === 'codex') && s.agents.some(a => a.runtime === 'claude_code'))).toBe(true)
  })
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
