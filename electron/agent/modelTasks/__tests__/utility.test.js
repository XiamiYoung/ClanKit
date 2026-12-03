// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const textTask = require('../claudeText')
const { externalUtility, runExternalUtility } = require('../utility')
const { _callLLM, generatePersona } = require('../../chatImport/personaBuilder')
const { aiSummarize } = require('../../../lib/notifier')

const config = (utilityModel = { provider: 'cc', model: 'haiku' }) => ({
  utilityModel,
  providers: [
    { id: 'other', type: 'claude_code', settings: { executablePath: 'other' } },
    { id: 'cc', type: 'claude_code', settings: { executablePath: 'mine' } },
    { id: 'api', type: 'anthropic', apiKey: 'k', baseURL: 'https://api.example.test' },
  ],
})

const original = textTask.runClaudeTextTask
let run
beforeEach(() => { run = vi.fn(async () => 'answer'); textTask.runClaudeTextTask = run })
afterEach(() => { textTask.runClaudeTextTask = original })

describe('utility model on an external tool', () => {
  it('is chosen only when the utility model names a Claude Code instance', () => {
    expect(externalUtility(config()).provider.id).toBe('cc')
    expect(externalUtility(config({ provider: 'claude_code', model: 'haiku' })).provider.id).toBe('other')
    expect(externalUtility(config({ provider: 'anthropic', model: 'x' }))).toBeNull()
    expect(externalUtility(config({ provider: 'cc', model: '' }))).toBeNull()
    expect(externalUtility({})).toBeNull()
  })

  it('can also be a Codex instance', async () => {
    const codex = { utilityModel: { provider: 'cx', model: 'gpt' }, providers: [{ id: 'cx', type: 'codex' }] }
    expect(externalUtility(codex).provider.id).toBe('cx')
    const textTasks = require('../textTask')
    const spy = vi.spyOn(textTasks, 'runExternalTextTask').mockResolvedValue('from codex')
    await expect(runExternalUtility(codex, { prompt: 'q' })).resolves.toBe('from codex')
    expect(spy.mock.calls[0][0].config.providers.map(provider => provider.type)).toEqual(['codex'])
    spy.mockRestore()
  })

  it('runs with the selected instance only', async () => {
    await expect(runExternalUtility(config(), { prompt: 'q' })).resolves.toBe('answer')
    const request = run.mock.calls[0][0]
    expect(request).toMatchObject({ prompt: 'q', model: 'haiku' })
    expect(request.config.providers.map(provider => provider.id)).toEqual(['cc'])
  })

  it('returns bare JSON when JSON was asked for', async () => {
    run.mockResolvedValue('```json\n{"a":1}\n```')
    await expect(runExternalUtility(config(), { prompt: 'q', jsonMode: true })).resolves.toBe('{"a":1}')
    expect(run.mock.calls[0][0].system).toContain('JSON')
  })

  it('limits how many tool processes run at once', async () => {
    let active = 0
    let most = 0
    run.mockImplementation(async () => {
      most = Math.max(most, ++active)
      await new Promise(resolve => setTimeout(resolve, 5))
      active--
      return 'ok'
    })
    await Promise.all(Array.from({ length: 8 }, () => runExternalUtility(config(), { prompt: 'q' })))
    expect(most).toBe(3)
  })

  it('frees its place when a task fails', async () => {
    run.mockRejectedValue(new Error('no'))
    await Promise.allSettled(Array.from({ length: 4 }, () => runExternalUtility(config(), { prompt: 'q' })))
    run.mockResolvedValue('ok')
    await expect(runExternalUtility(config(), { prompt: 'q' })).resolves.toBe('ok')
  })

  it('does not start a task cancelled while waiting', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(runExternalUtility(config(), { prompt: 'q', signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(run).not.toHaveBeenCalled()
  })

  it('serves the persona builder without an API key', async () => {
    await expect(_callLLM('build', config(), 1000)).resolves.toBe('answer')
    expect(run).toHaveBeenCalledOnce()
  })

  it('builds a persona and treats Claude aliases as large-context models', async () => {
    run.mockResolvedValue('# Persona\n\nA kind person who likes long walks.')
    const long = 'message '.repeat(30000)
    const result = await generatePersona(`rules\n## CHAT MESSAGES\n${long}`, config(), null, { name: 'A' }, {}, 'en', 'other')
    expect(result.error).toBeUndefined()
    expect(run.mock.calls[0][0].prompt).toContain(long.slice(-200))
  })

  it('summarizes notifications and passes its time limit on', async () => {
    await expect(aiSummarize('A long finished task', config(), { timeoutMs: 9000 })).resolves.toBe('answer')
    expect(run.mock.calls[0][0]).toMatchObject({ timeoutMs: 9000, system: expect.stringContaining('summar') })
  })
})
