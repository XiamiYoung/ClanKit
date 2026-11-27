import { describe, it, expect } from 'vitest'

const { measureContext } = require('../contextBreakdown')

const prompt = [
  '## BASIC RULES\nrules rules',
  '---\n\n## ROLE\nbe the persona',
  'You are "Mia".\n\n## GROUP CHAT\ngroup rules',
  '## ACTIVE SKILLS\n- **s1**: skill description',
  'GUIDELINES:\n- one',
  '## MCP SERVERS\n- server',
  '## What I remember about the user\nlikes tea',
  'CURRENT DATE: 2026-11-27',
  '## Knowledge Context\nretrieved passage',
].join('\n\n')

const byKey = result => Object.fromEntries(result.map(r => [r.key, r.chars]))

describe('measureContext', () => {
  const messages = [
    { role: 'user', content: 'older question' },
    { role: 'assistant', content: [{ type: 'text', text: 'older answer' }] },
    { role: 'user', content: 'current question' },
  ]
  const result = measureContext({ systemPrompt: prompt, tools: [{ name: 'a', description: 'tool' }], messages })

  it('reports the six categories in a stable order', () => {
    expect(result.map(r => r.key)).toEqual(['fixed', 'scene', 'capabilities', 'history', 'task', 'reference'])
    for (const row of result) expect(row.tokens).toBeGreaterThan(0)
  })

  it('counts every character of the system prompt exactly once', () => {
    const sizes = byKey(result)
    const toolsChars = JSON.stringify({ name: 'a', description: 'tool' }).length
    const systemChars = sizes.fixed + sizes.scene + sizes.reference + sizes.capabilities - toolsChars
    expect(systemChars).toBe(prompt.length)
  })

  it('separates the last user message from the history', () => {
    const sizes = byKey(result)
    expect(sizes.task).toBe('current question'.length)
    expect(sizes.history).toBeGreaterThanOrEqual('older question'.length + 'older answer'.length)
  })

  it('counts tool results, which travel with the user role, as history', () => {
    const sizes = byKey(measureContext({ messages: [
      { role: 'user', content: 'read it' },
      { role: 'user', content: [{ type: 'tool_result', content: 'file body' }] },
    ] }))
    expect(sizes.task).toBe('read it'.length)
    expect(sizes.history).toBeGreaterThan(0)
  })

  it('handles an empty request', () => {
    expect(measureContext({}).every(r => r.chars === 0 && r.tokens === 0)).toBe(true)
  })
})
