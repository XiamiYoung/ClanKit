// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest'
import os from 'os'
import path from 'path'

const { AgentLoop } = require('../agentLoop')
const { ADMIN_SKILL_ID, ADMIN_TOOLS, visibleTools, skillLoadedEarlier } = require('../deferredTools')

afterEach(() => vi.restoreAllMocks())

const tools = ['file_operation', 'manage_agents', 'knowledge_manage', 'load_skill', 'manage_tasks'].map(name => ({ name }))
const names = list => list.map(t => t.name)
const state = extra => ({ loadable: true, loaded: false, hasKnowledge: false, ...extra })

describe('visibleTools', () => {
  it('holds the configuration tools back until their skill is loaded', () => {
    expect(names(visibleTools(tools, state()))).toEqual(['file_operation', 'load_skill'])
  })

  it('adds them at the end once loaded, so the earlier list stays cacheable', () => {
    expect(names(visibleTools(tools, state({ loaded: true })))).toEqual(['file_operation', 'load_skill', 'manage_agents', 'knowledge_manage', 'manage_tasks'])
  })

  it('keeps knowledge access for an agent that has knowledge bases', () => {
    expect(names(visibleTools(tools, state({ hasKnowledge: true })))).toEqual(['file_operation', 'knowledge_manage', 'load_skill'])
  })

  it('holds nothing back when the agent has no way to load the skill', () => {
    expect(names(visibleTools(tools, state({ loadable: false })))).toEqual(names(tools))
  })

  it('covers every configuration tool', () => {
    expect([...ADMIN_TOOLS].sort()).toEqual(['knowledge_manage', 'manage_agents', 'manage_knowledge', 'manage_mcp', 'manage_tasks', 'manage_tools'])
  })
})

describe('skillLoadedEarlier', () => {
  const injected = { role: 'user', content: `[SKILL: other]\nx\n\n---\n\n[SKILL: ${ADMIN_SKILL_ID}]\nbody` }

  it('recognises the skill carried over from an earlier turn of the chat', () => {
    expect(skillLoadedEarlier([injected, { role: 'assistant', content: 'ok' }], ADMIN_SKILL_ID)).toBe(true)
  })

  it('ignores a mention inside an ordinary message', () => {
    expect(skillLoadedEarlier([{ role: 'user', content: `what is [SKILL: ${ADMIN_SKILL_ID}]?` }], ADMIN_SKILL_ID)).toBe(false)
  })
})

describe('agent loop requests', () => {
  const skill = { id: ADMIN_SKILL_ID, name: 'admin', description: 'admin', systemPrompt: 'ADMIN GUIDE' }

  async function declared(replies, messages = [{ role: 'user', content: 'hi' }]) {
    const loop = new AgentLoop({
      customModel: 'm', modelContextWindow: 100000, dataPath: os.tmpdir(), DoCPath: path.join(os.tmpdir(), 'aidoc-deferred'),
      provider: { type: 'openrouter', apiKey: 'k', baseURL: 'http://localhost:1', model: 'm' },
    })
    const seen = []
    loop.anthropicClient.getClient = () => ({ chat: { completions: { create: async params => {
      seen.push(params.tools.map(t => t.function.name))
      const delta = replies[seen.length - 1] || { content: 'done' }
      return (async function* () { yield { choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] } })()
    } } } })
    await loop.run(messages, [], [skill], () => {}, undefined, {}, [], [])
    return seen
  }

  const loadCall = { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'load_skill', arguments: JSON.stringify({ skill_id: ADMIN_SKILL_ID }) } }] }

  it('declares knowledge_manage only after the skill is loaded in this turn', async () => {
    const seen = await declared([loadCall])
    expect(seen[0]).not.toContain('knowledge_manage')
    expect(seen[1]).toContain('knowledge_manage')
  })

  it('declares it from the first request when an earlier turn loaded the skill', async () => {
    const seen = await declared([], [
      { role: 'user', content: `[SKILL: ${ADMIN_SKILL_ID}]\nADMIN GUIDE` },
      { role: 'assistant', content: 'Skills loaded.' },
      { role: 'user', content: 'again' },
    ])
    expect(seen[0]).toContain('knowledge_manage')
  })
})
