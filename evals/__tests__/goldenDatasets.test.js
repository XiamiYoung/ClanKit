import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { loadSuite } = require('../runner/suite.cjs')
const { evaluate, optionalScoreNames } = require('../golden/evaluator-core.cjs')
const { judges } = require('../golden/llm-judges.cjs')
const { itemJudges } = require('../runner/run.cjs')

const SUITES = ['golden-chat', 'golden-tools', 'golden-history', 'golden-group', 'golden-agentic', 'golden-entrypoints']

describe.each(SUITES)('%s', name => {
  const suite = loadSuite(name)

  it.each(suite.dataset.items.map(item => [item.id, item]))('%s is gradable', (id, item) => {
    const { checks, criteria = {} } = item.expectedOutput
    const emitted = Object.keys(checks).map(dimension => (dimension in criteria ? `${dimension}_code` : dimension))
    expect(item.metadata.scoreNames).toEqual(emitted)
    const judged = itemJudges(suite, id).map(judge => judge.unifiedScoreName)
    const dimensions = [...emitted, ...judged]
    expect(dimensions.length).toBeGreaterThan(0)
    expect(new Set(dimensions).size).toBe(dimensions.length)
    for (const dimension of dimensions) expect(optionalScoreNames).toContain(dimension)
    for (const dimension of Object.keys(criteria)) expect(judged).toContain(dimension)
    // Every declared check is known: an empty reply still yields one score per code dimension.
    const result = evaluate({ observation: { output: { outcome: 'completed', response: '' } }, experiment: { itemExpectedOutput: item.expectedOutput } })
    expect(result.scores.map(score => score.name)).toEqual(['run_completed', ...emitted])
    // The scenario is consistent with itself.
    const { agents, chat, tools = [], mcpServers = [], knowledge = [], userTurns = [] } = item.input.scenario
    // Agents outside the first chat must be brought in by a later new chat.
    const joined = userTurns.flatMap(turn => (turn.newChat ? [turn.newChat.agentId] : []))
    expect([...new Set([...chat.agentIds, ...joined])]).toEqual(agents.map(agent => agent.id))
    expect(chat.type).toBe(chat.agentIds.length > 1 ? 'group' : 'single')
    const declared = { requiredToolIds: tools, requiredMcpServerIds: mcpServers, requiredKnowledgeBaseIds: knowledge }
    for (const agent of agents) {
      for (const [field, available] of Object.entries(declared)) {
        for (const id of agent[field] || []) expect(available.map(entry => entry.id)).toContain(id)
      }
    }
  })

  it('syncs the shared judges', () => {
    expect(suite.llmJudges).toEqual(judges)
  })
})
