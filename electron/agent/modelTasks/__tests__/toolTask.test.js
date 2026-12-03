// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'

const require = createRequire(import.meta.url)
const { createExternalToolTask, deps } = require('../toolTask')
const original = { ...deps }
afterEach(() => Object.assign(deps, original))

const wikiTool = (execute = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }))) => ({
  name: 'aidoc_wiki', description: 'wiki', schema: () => ({ type: 'object' }), execute,
})

// `script` plays the model: it receives the bridged tools and the chunk sink.
function fakeRunner(script, extra = {}) {
  const calls = { stop: vi.fn(), dispose: vi.fn(async () => {}) }
  deps.createRunner = options => {
    calls.options = options
    return {
      open: async () => ({ sessionId: 's' }),
      prompt: async text => { calls.prompt = text; return script(options) },
      stop: calls.stop,
      dispose: calls.dispose,
      ...extra,
    }
  }
  return calls
}

const task = (options = {}) => createExternalToolTask({ model: 'haiku', system: 'rules', prompt: 'go', tool: wikiTool(), config: {}, ...options })

describe('external tool task', () => {
  it('exposes only the given tool in a temporary folder and returns the reply', async () => {
    const tool = wikiTool()
    const actions = []
    const calls = fakeRunner(async options => {
      await options.bridgeTools[0].execute('1', { operation: 'list' })
      options.onChunk({ type: 'text', text: ' done ' })
      return { stopReason: 'end_turn' }
    })
    await expect(task({ tool, onAction: action => actions.push(action) }).run()).resolves.toBe('done')
    expect(calls.options).toMatchObject({ backend: 'claude-code', restrictedTask: true, model: 'haiku', systemPrompt: 'rules' })
    expect(calls.options.bridgeTools.map(item => [item.name, item.preApproved])).toEqual([['aidoc_wiki', true]])
    expect(calls.options.mcpServers).toBeUndefined()
    expect(tool.execute).toHaveBeenCalledWith('1', { operation: 'list' })
    expect(actions).toEqual(['list'])
    expect(fs.existsSync(calls.options.cwd)).toBe(false)
    expect(calls.dispose).toHaveBeenCalledOnce()
  })

  it('runs on Codex without a tool and streams the reply', async () => {
    const deltas = []
    const calls = fakeRunner(async options => {
      options.onChunk({ type: 'text', text: 'hi' })
      return { stopReason: 'end_turn' }
    })
    await expect(task({ backend: 'codex', tool: undefined, onText: delta => deltas.push(delta) }).run()).resolves.toBe('hi')
    expect(calls.options).toMatchObject({ backend: 'codex', restrictedTask: true })
    expect(calls.options.bridgeTools).toEqual([])
    expect(deltas).toEqual(['hi'])
  })

  it('runs tool calls one at a time', async () => {
    const order = []
    const tool = wikiTool(async id => {
      order.push(`start ${id}`)
      await new Promise(resolve => setTimeout(resolve, id === 'a' ? 20 : 0))
      order.push(`end ${id}`)
      return { content: [] }
    })
    fakeRunner(async options => {
      const [bridged] = options.bridgeTools
      await Promise.all([bridged.execute('a', {}), bridged.execute('b', {})])
      return { stopReason: 'end_turn' }
    })
    await task({ tool }).run()
    expect(order).toEqual(['start a', 'end a', 'start b', 'end b'])
  })

  it.each([
    ['max_tokens', { code: 'output_truncated' }],
    ['refusal', { message: expect.stringContaining('refusal') }],
  ])('fails when the turn ends with %s', async (stopReason, expected) => {
    const calls = fakeRunner(async () => ({ stopReason }))
    await expect(task().run()).rejects.toMatchObject(expected)
    expect(calls.dispose).toHaveBeenCalledOnce()
  })

  it('reports an error raised inside the turn', async () => {
    fakeRunner(async options => {
      options.onChunk({ type: 'agent_error', errorCode: 'bridge_failed', error: 'bridge broke' })
      return { stopReason: 'cancelled' }
    })
    await expect(task().run()).rejects.toMatchObject({ code: 'bridge_failed', message: 'bridge broke' })
  })

  it('stops the runner, refuses further tool calls and rejects as aborted', async () => {
    const tool = wikiTool()
    let finish
    let bridged
    const calls = fakeRunner(options => { bridged = options.bridgeTools[0]; return new Promise(resolve => { finish = resolve }) })
    const running = task({ tool })
    const result = running.run()
    await vi.waitFor(() => expect(finish).toBeTruthy())
    running.stop()
    expect(calls.stop).toHaveBeenCalledOnce()
    await expect(bridged.execute('late', {})).rejects.toMatchObject({ name: 'AbortError' })
    finish({ stopReason: 'cancelled' })
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(tool.execute).not.toHaveBeenCalled()
  })

  it('does not start when stopped beforehand', async () => {
    const calls = fakeRunner(async () => ({ stopReason: 'end_turn' }))
    const running = task()
    running.stop()
    await expect(running.run()).rejects.toMatchObject({ name: 'AbortError' })
    expect(calls.prompt).toBeUndefined()
  })

  it('times out a hanging turn', async () => {
    let finish
    const calls = fakeRunner(() => new Promise(resolve => { finish = resolve }))
    calls.stop.mockImplementation(() => finish({ stopReason: 'cancelled' }))
    await expect(task({ timeoutMs: 10 }).run()).rejects.toThrow('timed out')
  })
})
