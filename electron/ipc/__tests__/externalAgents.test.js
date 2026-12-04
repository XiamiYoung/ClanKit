// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { createHandlers, launchTerminal } = require('../externalAgents')
const { getBackend } = require('../../agent/external/backends')

const id = '0199a1b2-1234-7abc-8def-0123456789ab'

function handlers(record, over = {}) {
  const launch = vi.fn()
  const api = createHandlers({
    store: () => ({ get: () => record }),
    config: () => ({}),
    backend: () => ({ name: 'Codex', locateExecutable: () => 'C:/tools/codex.exe', resumeArgs: s => ['resume', s], resumeCommand: s => `codex resume ${s}` }),
    probeBackend: async () => ({ modes: [{ id: 'agent', name: 'Agent' }], models: [] }),
    launch,
    ...over,
  })
  return { api, launch }
}

describe('external agent IPC', () => {
  it.skipIf(process.platform !== 'win32')('cleans up a terminal descendant after the terminal process exits', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-terminal-'))
    const root = path.join(dir, 'root.js')
    const child = path.join(dir, 'child.js')
    const pidFile = path.join(dir, 'pid')
    const rootPidFile = path.join(dir, 'root-pid')
    fs.writeFileSync(child, 'setInterval(() => {}, 1000)')
    fs.writeFileSync(root, `const { spawn } = require('child_process'); const fs = require('fs'); const child = spawn(process.execPath, [${JSON.stringify(child)}], { stdio: 'ignore' }); fs.writeFileSync(${JSON.stringify(rootPidFile)}, String(process.pid)); fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid)); setInterval(() => {}, 1000)`)
    let pid
    let rootPid
    const exists = () => { try { process.kill(pid, 0); return true } catch { return false } }
    try {
      await launchTerminal({ executable: process.execPath, args: [root], cwd: dir })
      for (let i = 0; i < 50 && !fs.existsSync(pidFile); i++) await new Promise(resolve => setTimeout(resolve, 100))
      expect(fs.existsSync(pidFile)).toBe(true)
      pid = Number(fs.readFileSync(pidFile, 'utf8'))
      rootPid = Number(fs.readFileSync(rootPidFile, 'utf8'))
      expect(exists()).toBe(true)
      process.kill(rootPid)
      rootPid = null
      for (let i = 0; i < 70 && exists(); i++) await new Promise(resolve => setTimeout(resolve, 100))
      expect(exists()).toBe(false)
    } finally {
      if (rootPid) { try { process.kill(rootPid) } catch {} }
      if (pid && exists()) process.kill(pid)
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  }, 20000)
  it.skipIf(process.platform !== 'win32')('reports failure to start a terminal program', async () => {
    await expect(launchTerminal({ executable: path.join(os.tmpdir(), 'clankit-no-such-terminal.exe'), args: [], cwd: os.tmpdir() })).rejects.toThrow()
  }, 20000)
  it('tests only a configured Claude Code provider with the restricted task runner', async () => {
    const runTask = vi.fn().mockResolvedValue('OK')
    const api = createHandlers({ config: () => ({ providers: [{ id: 'cc', type: 'claude_code' }] }), runTask })
    const result = await api.testTask('cc', 'haiku')
    expect(result.success).toBe(true)
    expect(runTask).toHaveBeenCalledWith(expect.objectContaining({ model: 'haiku' }))
    expect((await api.testTask('missing', 'haiku')).success).toBe(false)
  })
  it('returns null when no session', async () => {
    await expect(handlers(null).api.session('c', 'a')).resolves.toEqual({ success: true, session: null })
  })

  it('describes the session and how to resume it', async () => {
    const { api } = handlers({ backend: 'codex', sessionId: id, cwd: os.tmpdir() })
    await expect(api.session('c', 'a')).resolves.toEqual({ success: true, session: { sessionId: id, cwd: os.tmpdir(), command: `codex resume ${id}` } })
  })

  it('opens a terminal with the resume arguments', async () => {
    const { api, launch } = handlers({ backend: 'codex', sessionId: id, cwd: os.tmpdir() })
    await expect(api.openTerminal('c', 'a')).resolves.toEqual({ success: true })
    expect(launch).toHaveBeenCalledWith({ executable: 'C:/tools/codex.exe', args: ['resume', id], cwd: os.tmpdir(), backend: 'codex' })
  })

  it('rejects a malformed session id', async () => {
    for (const sessionId of ['x & calc', `${id}"`, '']) {
      const { api, launch } = handlers({ backend: 'codex', sessionId, cwd: os.tmpdir() })
      await expect(api.session('c', 'a')).resolves.toEqual({ success: true, session: null })
      await expect(api.openTerminal('c', 'a')).resolves.toMatchObject({ success: false })
      expect(launch).not.toHaveBeenCalled()
    }
  })

  it('does not open a terminal in a missing folder', async () => {
    const { api, launch } = handlers({ backend: 'codex', sessionId: id, cwd: `${os.tmpdir()}/no-such-folder-xyz` })
    await expect(api.openTerminal('c', 'a')).resolves.toMatchObject({ success: false })
    expect(launch).not.toHaveBeenCalled()
  })

  it('checks the program path being edited before it is saved', async () => {
    const seen = []
    const { api } = handlers(null, {
      config: () => ({ providers: [{ id: 'p', type: 'codex', settings: { executablePath: 'C:/old.exe' } }] }),
      backend: getBackend,
      probeBackend: async ({ config }) => { seen.push(getBackend('codex').locateExecutable(config)); return { modes: [], models: [] } },
    })
    await api.probe('codex', { executablePath: process.execPath })
    await api.probe('codex', { executablePath: 'C:/no-such.exe' })
    expect(seen).toEqual([process.execPath, null])
  })

  it('reports what the tool offers, or why it cannot be reached', async () => {
    await expect(handlers(null).api.probe('codex')).resolves.toEqual({ success: true, found: true, path: 'C:/tools/codex.exe', modes: [{ id: 'agent', name: 'Agent' }], models: [] })
    const failing = handlers(null, { probeBackend: async () => { throw new Error('Sign in first') } })
    await expect(failing.api.probe('codex')).resolves.toEqual({ success: false, found: true, path: 'C:/tools/codex.exe', modes: [], models: [], error: 'Sign in first' })
  })

  it('tests a real turn without overriding tool settings and disposes the runner', async () => {
    let options
    const runner = { open: vi.fn().mockResolvedValue({}), prompt: vi.fn(async () => { options.onChunk({ type: 'text', text: 'OK' }); return { stopReason: 'end_turn' } }), dispose: vi.fn().mockResolvedValue(), stop: vi.fn() }
    const { api } = handlers(null, { backend: getBackend, createRunner: input => { options = input; return runner } })
    await expect(api.test('codex', { executablePath: 'C:/codex.exe', mode: 'agent', sourceProviderId: 'source' })).resolves.toEqual({ success: true, text: 'OK' })
    expect(options).toMatchObject({ backend: 'codex' })
    expect(options.mode).toBeUndefined()
    expect(options.providerId).toBeUndefined()
    expect(options.config.providers[0].settings.executablePath).toBe('C:/codex.exe')
    expect(runner.dispose).toHaveBeenCalledOnce()
  })

  it('cancels a test that requests tool permission', async () => {
    let options
    const runner = { open: vi.fn().mockResolvedValue({}), prompt: vi.fn(async () => { options.onChunk({ type: 'permission_request', blockId: 'p' }); return { stopReason: 'cancelled' } }), dispose: vi.fn().mockResolvedValue(), stop: vi.fn() }
    const { api } = handlers(null, { backend: getBackend, createRunner: input => { options = input; return runner } })
    await expect(api.test('claude-code')).resolves.toMatchObject({ success: false, error: expect.stringContaining('permission') })
    expect(runner.stop).toHaveBeenCalledOnce()
    expect(runner.dispose).toHaveBeenCalledOnce()
  })
})

describe('external:native-sources', () => {
  const make = discover => createHandlers({ config: () => ({ providers: [{ id: 'cx', type: 'codex' }, { id: 'p', type: 'anthropic' }] }), discover, createRunner: 'runner' })

  it('reads the sources of an external provider in an empty folder and removes it afterwards', async () => {
    const discover = vi.fn(async ({ cwd }) => { expect(fs.existsSync(cwd)).toBe(true); return { mcp: { state: 'off', servers: [] }, skills: { state: 'ok', names: [] } } })
    const result = await make(discover).nativeSources('cx', { nativeMcp: false, nativeSkills: true })
    expect(result).toMatchObject({ success: true, mcp: { state: 'off' } })
    const [options] = discover.mock.calls[0]
    expect(options).toMatchObject({ backend: 'codex', nativeMcp: false, nativeSkills: true, createRunner: 'runner' })
    expect(fs.existsSync(options.cwd)).toBe(false)
  })

  it('reports why the sources could not be read and refuses other providers', async () => {
    await expect(make(async () => { throw new Error('Sign in first') }).nativeSources('cx', {})).resolves.toEqual({ success: false, error: 'Sign in first' })
    const discover = vi.fn()
    await expect(make(discover).nativeSources('p', {})).resolves.toMatchObject({ success: false })
    expect(discover).not.toHaveBeenCalled()
  })
})

describe('external:locate', () => {
  const make = located => createHandlers({ config: () => ({}), backend: () => ({ providerType: 'codex', locateExecutable: vi.fn(config => located(config.providers[0].settings.executablePath)) }) })

  it('reports the program and its folder without starting it', async () => {
    const api = make(chosen => (chosen ? null : 'C:/npm/bin/codex.exe'))
    await expect(api.locate('codex')).resolves.toEqual({ success: true, found: true, path: 'C:/npm/bin/codex.exe', folder: 'C:/npm/bin' })
    await expect(api.locate('codex', { executablePath: 'D:/empty' })).resolves.toEqual({ success: true, found: false, path: null, folder: null })
  })
})
