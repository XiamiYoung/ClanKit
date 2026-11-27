import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { buildCase } = require('../dashboard/snapshot.cjs')

const input = {
  scenario: {
    legacyChat: { messages: [{ role: 'user', content: 'an old question' }] },
    userTurns: ['tell', { awaitMemory: true }, { newChat: { agentId: 'theo' } }, { setMode: 'productivity' }, { compact: true }, 'ask'],
  },
}
const output = {
  outcome: 'completed', response: 'b',
  turns: [{ user: 'tell', response: 'a' }, { user: 'ask', response: 'b' }],
  events: [{ turn: 1, type: 'memory', triggered: true, memories: { mira: 'sign off with Harbor' } }],
}
const root = { id: 'r', name: 'experiment-item-run', input: JSON.stringify(input), output: JSON.stringify(output) }

describe('snapshot of an item with setup steps', () => {
  const built = buildCase({ suite: 's', item: { id: 'X', dimensions: [] }, observations: [root], scores: [] })

  it('names each step and shows old messages as history', () => {
    expect(built.input).toContain('[wait for memory extraction]\n\n[new chat with theo]\n\n[switch to productivity mode]\n\n[compact]')
    expect(built.history.map(message => message.content)).toHaveLength(1)
  })

  it('shows what was remembered in the conversation', () => {
    const roles = built.conversation.map(entry => entry.role)
    expect(roles.filter(role => role === 'note')).toHaveLength(1)
    expect(roles.indexOf('note')).toBeGreaterThan(roles.indexOf('assistant'))
  })
})
