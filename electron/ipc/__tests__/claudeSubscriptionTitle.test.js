// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { ipcMain } = require('electron')
const ds = require('../../lib/dataStore')
const agentIpc = require('../agent')
const { AnthropicClient } = require('../../agent/core/AnthropicClient')
afterEach(() => vi.restoreAllMocks())
it('does not fall back to another provider for a subscription agent title', async () => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, handler) => handlers.set(name, handler))
  agentIpc.register()
  vi.spyOn(ds, 'paths').mockReturnValue({ CONFIG_FILE: 'config' })
  vi.spyOn(ds, 'readJSON').mockReturnValue({ providers: [{ id: 's', type: 'claude_subscription' }, { id: 'paid', type: 'anthropic', apiKey: 'key', baseURL: 'http://localhost', models: [{ id: 'paid-model' }] }] })
  vi.spyOn(ds, 'readAgentsCompat').mockReturnValue({ agents: { items: [{ id: 'a', providerId: 's', modelId: 'claude-test' }] } })
  const client = vi.spyOn(AnthropicClient.prototype, 'getClient')
  const result = await handlers.get('agent:suggest-chat-title')({}, { chatId: 'c', messages: [], fallbackAgentId: 'a' })
  expect(result.success).toBe(false)
  expect(client).not.toHaveBeenCalled()
})
