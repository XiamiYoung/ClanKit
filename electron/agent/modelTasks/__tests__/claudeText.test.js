// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
const require = createRequire(import.meta.url)
const { runClaudeTextTask, deps } = require('../claudeText')
const original = { ...deps }
afterEach(() => Object.assign(deps, original))

it('uses an isolated session, denies permissions and cleans up its working directory', async () => {
  const requests = []
  let clientOptions
  const kill = vi.fn().mockResolvedValue(undefined)
  deps.launchSpec = () => ({ command: 'fake', args: [] })
  deps.createClient = opts => {
    clientOptions = opts
    return { kill, request: vi.fn(async (method, params) => {
      requests.push([method, params])
      if (method === 'session/new') return { sessionId: 's' }
      if (method === 'session/prompt') {
        opts.onUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer' } } })
        return { stopReason: 'end_turn' }
      }
      return {}
    }) }
  }
  await expect(runClaudeTextTask({ model: 'haiku', system: 'system', prompt: 'question' })).resolves.toBe('answer')
  const session = requests.find(([method]) => method === 'session/new')[1]
  expect(session._meta.claudeCode.options).toMatchObject({ tools: [], skills: [], plugins: [], settingSources: [], strictMcpConfig: true, disableAllHooks: true, persistSession: false })
  expect(await clientOptions.onRequest('session/request_permission', {})).toEqual({ outcome: { outcome: 'cancelled' } })
  expect(requests).toContainEqual(['session/set_config_option', { sessionId: 's', configId: 'model', value: 'haiku' }])
  expect(fs.existsSync(session.cwd)).toBe(false)
  expect(kill).toHaveBeenCalledOnce()
})

it('stops a hanging task when aborted and removes its directory', async () => {
  let cwd
  const kill = vi.fn().mockResolvedValue(undefined)
  deps.launchSpec = () => ({ command: 'fake', args: [] })
  deps.createClient = opts => { cwd = opts.cwd; return { kill, request: async method => method === 'initialize' ? {} : method === 'session/new' ? { sessionId: 's' } : new Promise(() => {}) } }
  const controller = new AbortController()
  const pending = runClaudeTextTask({ prompt: 'question', signal: controller.signal })
  await vi.waitFor(() => expect(cwd).toBeTruthy())
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(kill).toHaveBeenCalledOnce()
  expect(fs.existsSync(cwd)).toBe(false)
})
