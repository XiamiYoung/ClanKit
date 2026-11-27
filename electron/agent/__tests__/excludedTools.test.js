// @vitest-environment node
import { describe, it, expect } from 'vitest'
import os from 'os'
import path from 'path'

const { AgentLoop } = require('../agentLoop')
const EXCLUDED = ['execute_shell', 'background_task', 'web_fetch', 'fetch_newsfeed']

function makeLoop(extra, script) {
  const calls = []
  const client = { chat: { completions: { create: async params => {
    calls.push(params)
    const step = script[Math.min(calls.length - 1, script.length - 1)]
    const chunk = step.toolCall
      ? { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: step.toolCall.name, arguments: JSON.stringify(step.toolCall.args || {}) } }] }, finish_reason: 'tool_calls' }] }
      : { choices: [{ delta: { content: step.text }, finish_reason: 'stop' }] }
    return (async function* () { yield chunk })()
  } } } }
  const loop = new AgentLoop({
    provider: { type: 'openrouter', apiKey: 'k', baseURL: 'http://localhost:1', model: 'm' },
    customModel: 'm',
    modelContextWindow: 100000,
    dataPath: os.tmpdir(),
    DoCPath: path.join(os.tmpdir(), 'excluded-tools-test'),
    ...extra,
  })
  loop.anthropicClient.getClient = () => client
  return { loop, calls }
}

const run = async loop => {
  const chunks = []
  await loop.run([{ role: 'user', content: 'go' }], [], [], c => chunks.push(c), undefined, {}, [], [])
  return chunks
}

describe('excludedToolNames', () => {
  it('excluded tools are not offered to the model, including ones added outside the registry', async () => {
    const { loop, calls } = makeLoop({ excludedToolNames: EXCLUDED }, [{ text: 'hi' }])
    await run(loop)
    const names = calls[0].tools.map(t => t.function.name)
    expect(names.filter(n => EXCLUDED.includes(n))).toEqual([])
    expect(names).toContain('file_operation')
  })

  it('a call to an excluded tool is refused', async () => {
    const { loop } = makeLoop({ excludedToolNames: EXCLUDED }, [{ toolCall: { name: 'background_task', args: { command: 'echo hi' } } }, { text: 'done' }])
    const chunks = await run(loop)
    const result = chunks.find(c => c.type === 'tool_result' && c.name === 'background_task')
    expect(JSON.stringify(result.result)).toContain('Tool not available in this run')
  })
})
