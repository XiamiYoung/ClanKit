// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { ipcMain } = require('electron')
const { AgentLoop } = require('../../agent/agentLoop')
const agentIpc = require('../agent')

afterEach(() => {
  vi.restoreAllMocks()
  agentIpc.activeLoops.clear()
})

function handler() {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, fn) => handlers.set(name, fn))
  agentIpc.register()
  return handlers.get('agent:permission-response')
}

function waitingLoop(key, blockId) {
  const decisions = []
  const loop = new AgentLoop({})
  if (blockId) loop._pendingPermissions.set(blockId, decision => decisions.push(decision))
  agentIpc.registerLoop(key, loop)
  return decisions
}

it('answers the agent that asked when several agents of a group chat are running', async () => {
  const respond = handler()
  const first = waitingLoop('c1:publisher', 'block-p')
  const second = waitingLoop('c1:writer', 'block-w')
  waitingLoop('c10:other', 'block-w')

  expect(await respond({}, 'c1', { blockId: 'block-w', decision: 'reject' })).toMatchObject({ success: true })
  expect(second).toEqual(['reject'])
  expect(first).toEqual([])
})

it('reports a request nobody is waiting for', async () => {
  const respond = handler()
  waitingLoop('c1:publisher', 'block-p')

  expect(await respond({}, 'c1', { blockId: 'gone', decision: 'allow' })).toMatchObject({ success: false })
})
