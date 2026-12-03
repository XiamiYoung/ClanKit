// @vitest-environment node
// Productivity mode forces a tool call only when the conversation starts.
import { describe, it, expect } from 'vitest'
import os from 'os'
import path from 'path'

const { AgentLoop } = require('../agentLoop')

async function firstRequest(messages) {
  const loop = new AgentLoop({
    provider: { type: 'openrouter', apiKey: 'k', baseURL: 'http://localhost:1', model: 'm' },
    customModel: 'm', mode: 'productivity', modelContextWindow: 100000,
    dataPath: os.tmpdir(), DoCPath: path.join(os.tmpdir(), 'aidoc-forced-choice-test'),
  })
  const calls = []
  loop.anthropicClient.getClient = () => ({ chat: { completions: { create: async params => {
    calls.push(params)
    return (async function* () { yield { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] } })()
  } } } })
  await loop.run(messages, [], [], () => {})
  return calls[0]
}

describe('forced tool use in productivity mode', () => {
  it('applies to the first turn of a conversation', async () => {
    expect((await firstRequest([{ role: 'user', content: 'read a.csv' }])).tool_choice).toBe('required')
  })

  it('leaves later turns to the model', async () => {
    const request = await firstRequest([
      { role: 'user', content: 'read a.csv' },
      { role: 'assistant', content: 'done' },
      { role: 'user', content: 'what was in it? Do not read it again.' },
    ])
    expect(request.tool_choice).toBeUndefined()
  })
})
