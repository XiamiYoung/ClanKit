// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const claude = require('../claudeText')
const toolTasks = require('../toolTask')
const { runExternalTextTask, isTaskProvider } = require('../textTask')
afterEach(() => vi.restoreAllMocks())

const config = type => ({ providers: [{ id: 'p', type }] })

describe('one text reply from an external tool', () => {
  it('knows which providers run tasks', () => {
    expect(['claude_code', 'codex', 'anthropic'].map(type => isTaskProvider({ type }))).toEqual([true, true, false])
    expect(isTaskProvider(undefined)).toBe(false)
  })

  it('uses the restricted Claude Code task for Claude Code', async () => {
    const run = vi.spyOn(claude, 'runClaudeTextTask').mockResolvedValue('a')
    await expect(runExternalTextTask({ prompt: 'q', model: 'haiku', config: config('claude_code') })).resolves.toBe('a')
    expect(run.mock.calls[0][0]).toMatchObject({ prompt: 'q', model: 'haiku' })
  })

  it('runs Codex through a tool task and stops it when cancelled', async () => {
    let finish
    const stop = vi.fn(() => finish(Object.assign(new Error('Task cancelled'), { name: 'AbortError' })))
    const create = vi.spyOn(toolTasks, 'createExternalToolTask').mockReturnValue({ stop, run: () => new Promise((_, reject) => { finish = reject }) })
    const controller = new AbortController()
    const running = runExternalTextTask({ system: 's', prompt: 'q', model: 'gpt', config: config('codex'), signal: controller.signal })
    await vi.waitFor(() => expect(finish).toBeTruthy())
    controller.abort()
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    expect(create.mock.calls[0][0]).toMatchObject({ backend: 'codex', system: 's', prompt: 'q', model: 'gpt', timeoutMs: 180000 })
  })

  it('refuses an empty prompt and an already cancelled task on Codex', async () => {
    const create = vi.spyOn(toolTasks, 'createExternalToolTask')
    await expect(runExternalTextTask({ prompt: ' ', config: config('codex') })).rejects.toThrow('prompt')
    const controller = new AbortController()
    controller.abort()
    await expect(runExternalTextTask({ prompt: 'q', config: config('codex'), signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(create).not.toHaveBeenCalled()
  })
})
