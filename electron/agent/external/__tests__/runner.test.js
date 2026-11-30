// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { createAcpClient } = require('../acpClient')
const external = require('../index')
const runnerModule = require('../runner')

const fake = path.join(__dirname, 'fakeAcpAgent.js')
const spec = behaviour => ({ command: process.execPath, args: [fake], env: { ...process.env, FAKE_ACP: JSON.stringify(behaviour) } })

function make(behaviour = {}, options = {}) {
  vi.spyOn(runnerModule.deps, 'launchSpec').mockImplementation(() => spec(behaviour))
  const chunks = []
  const waiters = []
  const runner = external.createExternalRunner({
    backend: 'codex', cwd: os.tmpdir(), config: {}, ...options,
    onChunk: chunk => { chunks.push(chunk); waiters.splice(0).forEach(wake => wake()) },
  })
  const until = async predicate => { while (!chunks.some(predicate)) await new Promise(resolve => waiters.push(resolve)) }
  const text = () => chunks.filter(chunk => chunk.type === 'text').map(chunk => chunk.text).join('')
  return { runner, chunks, until, text }
}

afterEach(async () => {
  await external.disposeAll()
  vi.restoreAllMocks()
})

describe('ACP client', () => {
  it('resolves requests and rejects pending ones when the process exits', async () => {
    const client = createAcpClient(spec({ exit: true }))
    await expect(client.request('initialize', {})).resolves.toMatchObject({ protocolVersion: 1 })
    await expect(client.request('session/prompt', {})).rejects.toMatchObject({ code: 'adapter_crashed' })
    await expect(client.request('initialize', {})).rejects.toMatchObject({ code: 'adapter_crashed' })
    await client.kill()
  })

  it('reports a program that cannot be started', async () => {
    const client = createAcpClient({ command: path.join(os.tmpdir(), 'no-such-program.exe'), args: [] })
    await expect(client.request('initialize', {})).rejects.toMatchObject({ code: 'adapter_crashed' })
  })
})

describe('external runner', () => {
  it('maps message chunks to text', async () => {
    const { runner, text } = make()
    await expect(runner.open()).resolves.toEqual({ sessionId: 'new-session', resumed: false })
    await expect(runner.prompt('hi', [])).resolves.toEqual({ stopReason: 'end_turn' })
    expect(text()).toBe('hello')
  })

  it('replayed history is not forwarded', async () => {
    const { runner, text } = make({}, { sessionId: 'old' })
    await expect(runner.open()).resolves.toEqual({ sessionId: 'old', resumed: true })
    await runner.prompt('hi', [])
    expect(text()).toBe('hello')
  })

  it('falls back to a new session when load fails', async () => {
    const { runner } = make({ loadFails: true }, { sessionId: 'gone' })
    await expect(runner.open()).resolves.toEqual({ sessionId: 'new-session', resumed: false })
  })

  it('sets mode and model on the session', async () => {
    const { runner, text } = make({ echoLog: true }, { mode: 'agent', model: 'small' })
    await runner.open()
    await runner.prompt('hi', [])
    const calls = JSON.parse(text()).filter(([method]) => method === 'session/set_config_option').map(([, p]) => [p.configId, p.value])
    expect(calls).toEqual([['mode', 'agent'], ['model', 'small']])
  })

  it('mode set failure has code mode_failed', async () => {
    const { runner } = make({}, { mode: 'bad' })
    await expect(runner.open()).rejects.toMatchObject({ code: 'mode_failed' })
  })

  it('reports a missing sign-in', async () => {
    const { runner } = make({ authRequired: true })
    await runner.open()
    await expect(runner.prompt('hi', [])).rejects.toMatchObject({ code: 'not_signed_in' })
  })

  it('reports a crashed adapter', async () => {
    const { runner } = make({ exit: true })
    await runner.open()
    await expect(runner.prompt('hi', [])).rejects.toMatchObject({ code: 'adapter_crashed' })
  })

  it('answers a permission request with the chosen option', async () => {
    const { runner, chunks, until, text } = make({ permission: true })
    await runner.open()
    const done = runner.prompt('hi', [])
    await until(chunk => chunk.type === 'permission_request')
    const request = chunks.find(chunk => chunk.type === 'permission_request')
    expect(request).toMatchObject({ toolName: 'Run ls', command: 'ls', toolInput: { command: 'ls' }, options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }] })
    expect(runner.isAwaitingPermission(request.blockId)).toBe(true)
    runner.resolvePermission(request.blockId, 'ok')
    await done
    expect(runner.isAwaitingPermission(request.blockId)).toBe(false)
    expect(text()).toContain('"optionId":"ok"')
  })

  it('stop answers a pending permission with cancelled', async () => {
    const { runner, until, text } = make({ permission: true })
    await runner.open()
    const done = runner.prompt('hi', [])
    await until(chunk => chunk.type === 'permission_request')
    runner.stop()
    await expect(done).resolves.toEqual({ stopReason: 'cancelled' })
    expect(text()).toContain('"outcome":"cancelled"')
  })

  it('stop kills the process when cancel is ignored', async () => {
    const original = runnerModule.deps.cancelGraceMs
    runnerModule.deps.cancelGraceMs = 100
    try {
      const { runner, until } = make({ hang: true, ignoreCancel: true })
      await runner.open()
      const done = runner.prompt('hi', [])
      await until(chunk => chunk.type === 'text')
      runner.stop()
      await expect(done).resolves.toEqual({ stopReason: 'cancelled' })
    } finally { runnerModule.deps.cancelGraceMs = original }
  })

  it('does not start a turn after stop', async () => {
    const { runner } = make()
    await runner.open()
    runner.stop()
    await expect(runner.prompt('hi', [])).resolves.toEqual({ stopReason: 'cancelled' })
  })

  it('steer sends the extension method', async () => {
    const { runner, until, text } = make({ hang: true })
    await runner.open()
    expect(runner.supportsSteering).toBe(true)
    const done = runner.prompt('hi', [])
    await until(chunk => chunk.type === 'text')
    await expect(runner.steer('also this')).resolves.toEqual({ outcome: 'injected' })
    await done
    expect(text()).toContain('steered:also this:promptRequired')
  })

  it('steer without a running turn reports no_turn', async () => {
    const { runner } = make()
    await runner.open()
    await expect(runner.steer('x')).resolves.toEqual({ outcome: 'no_turn' })
  })

  it('steer is unsupported when the adapter does not advertise it', async () => {
    const { runner } = make({ noSteering: true })
    await runner.open()
    expect(runner.supportsSteering).toBe(false)
    await expect(runner.steer('x')).resolves.toEqual({ outcome: 'unsupported' })
  })

  it('sets the provider before creating the session', async () => {
    const config = { providers: [{ id: 'p', type: 'custom', apiKey: 'sk-fake', baseURL: 'http://127.0.0.1:9' }] }
    vi.spyOn(runnerModule.deps, 'providerRoute').mockReturnValue({ env: {}, setProvider: { providerId: 'openai' } })
    const { runner, text } = make({ echoLog: true }, { providerId: 'p', model: 'custom-model', config })
    await runner.open()
    await runner.prompt('hi', [])
    const methods = JSON.parse(text()).map(([method]) => method)
    expect(methods.indexOf('providers/set')).toBeLessThan(methods.indexOf('session/new'))
    // The model travels with the provider route, not as a listed option.
    expect(methods).not.toContain('session/set_config_option')
  })

  it('probes modes and models without sending a prompt', async () => {
    vi.spyOn(runnerModule.deps, 'launchSpec').mockImplementation(() => spec({}))
    await expect(external.probeBackend({ backend: 'codex', cwd: os.tmpdir(), config: {} })).resolves.toEqual({
      modes: [{ id: 'agent', name: 'Agent' }], models: [{ id: 'small', name: 'Small' }],
    })
  })
})
