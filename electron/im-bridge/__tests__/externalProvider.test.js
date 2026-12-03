// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const ds = require('../../lib/dataStore')
const chatStore = require('../../chat/ChatStore')
const ipcAgent = require('../../ipc/agent')
const externalTurn = require('../../ipc/externalTurn')
const { routeMessage } = require('../message-router')

afterEach(() => { vi.restoreAllMocks(); chatStore._reset() })

it('resolves the selected external provider before starting an IM agent loop', async () => {
  const agent = { id: 'a', type: 'system', name: 'Codex', providerId: 'codex-instance' }
  const config = { providers: [{ id: 'codex-instance', type: 'codex' }] }
  const messages = []
  vi.spyOn(ds, 'paths').mockReturnValue({ DATA_DIR: 'unused', CONFIG_FILE: 'config' })
  vi.spyOn(ds, 'readJSON').mockReturnValue(config)
  vi.spyOn(ds, 'readAgentsCompat').mockReturnValue({ agents: { items: [agent] } })
  vi.spyOn(chatStore.ChatStore.prototype, 'getChatMeta').mockReturnValue({ systemAgentId: 'a' })
  vi.spyOn(chatStore.ChatStore.prototype, 'getMessages').mockReturnValue(messages)
  vi.spyOn(chatStore.ChatStore.prototype, 'appendMessage').mockImplementation((_chatId, message) => { messages.push(message) })
  vi.spyOn(chatStore.ChatStore.prototype, 'removeMessage').mockImplementation(() => {})
  vi.spyOn(ipcAgent, 'clearChatCancelled').mockImplementation(() => {})
  vi.spyOn(ipcAgent, 'isChatCancelled').mockReturnValue(false)
  vi.spyOn(ipcAgent, 'consumePendingStop').mockReturnValue(false)
  const guard = vi.spyOn(externalTurn, 'assertBuiltinRuntime')
  const sendToIM = vi.fn().mockResolvedValue(undefined)
  await routeMessage({ chatId: 'chat', userText: 'hello', sendToIM, notifyRenderer: () => {} })
  expect(guard).toHaveBeenCalledWith(agent, config)
  expect(sendToIM).toHaveBeenCalledWith(expect.stringContaining('can only be used in a chat window'))
})
