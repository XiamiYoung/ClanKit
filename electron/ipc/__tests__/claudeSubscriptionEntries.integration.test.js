// @vitest-environment node
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { ipcMain } = require('electron')
const ds = require('../../lib/dataStore')
const { AgentLoop } = require('../../agent/agentLoop')
const agentIpc = require('../agent')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sub-entries-'))
// The stores keep their databases open, so removal can fail on Windows.
afterAll(() => { try { fs.rmSync(root, { recursive: true, force: true }) } catch {} })
afterEach(() => { vi.restoreAllMocks(); agentIpc.chatLoadedSkills.clear() })
it.each([[false, 'interactive-chat'], [true, null]])('grants only single-chat sends (isGroup=%s)', async (isGroup, expected) => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, handler) => handlers.set(name, handler))
  agentIpc.register()
  const agents = [{ id: 'a', name: 'A', providerId: 'p', modelId: 'model' }]
  const config = { providers: [{ id: 'p', type: 'custom', apiKey: 'test', baseURL: 'http://localhost:12345', model: 'model' }] }
  vi.spyOn(ds, 'paths').mockReturnValue({ DATA_DIR: root, CONFIG_FILE: 'config', MCP_SERVERS_FILE: 'mcp', TOOLS_FILE: 'tools', KNOWLEDGE_FILE: 'knowledge', AGENT_ARTIFACTS_DIR: 'artifacts' })
  vi.spyOn(ds, 'readAgentsCompat').mockReturnValue({ agents: { items: agents } })
  vi.spyOn(ds, 'readJSON').mockImplementation((file, fallback) => file === 'config' ? config : fallback)
  const grants = []
  vi.spyOn(AgentLoop.prototype, 'run').mockImplementation(async function (_m, _a, _s, onChunk) { grants.push(this.subscriptionGrant); onChunk({ type: 'text', text: 'ok' }); return {} })
  let finish
  const completed = new Promise(resolve => { finish = resolve })
  const sender = { isDestroyed: () => false, send: (_ch, data) => { if (['send_message_complete', 'send_message_error'].includes(data?.chunk?.type)) finish() } }
  await handlers.get('agent:send-message')({ sender }, { chatId: 'grant-test', messages: [{ role: 'user', content: 'hello' }], groupIds: isGroup ? ['a'] : [], isGroup, text: 'hello', enabledSkills: [], targetChatMeta: { systemAgentId: 'a', groupAudienceMode: 'all', maxAgentRounds: 1 } })
  await Promise.race([completed, new Promise((_, reject) => setTimeout(() => reject(new Error('send timed out')), 5000))])
  expect(grants).toEqual([expected])
})
