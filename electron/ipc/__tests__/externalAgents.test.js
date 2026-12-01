// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import os from 'node:os'
const require = createRequire(import.meta.url)
const { createHandlers } = require('../externalAgents')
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
    expect(launch).toHaveBeenCalledWith({ executable: 'C:/tools/codex.exe', args: ['resume', id], cwd: os.tmpdir() })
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
})
