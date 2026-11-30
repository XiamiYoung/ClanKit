// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import os from 'os'
import path from 'path'

const { AgentLoop } = require('../agentLoop')

// A 20,000 token window; six large results pass the half-full mark.
const config = {
  customModel: 'm', modelContextWindow: 20000,
  dataPath: os.tmpdir(), DoCPath: path.join(os.tmpdir(), 'aidoc-mid-task'),
  provider: { type: 'openrouter', apiKey: 'k', baseURL: 'http://localhost:1', model: 'm' },
}
const ROUNDS = 7

function toolLoop(utilityModelCaller) {
  const loop = new AgentLoop({ ...config, utilityModelCaller })
  const requests = []
  loop.anthropicClient.getClient = () => ({ chat: { completions: { create: async params => {
    requests.push(JSON.parse(JSON.stringify(params.messages)))
    const n = requests.length
    return (async function* () {
      if (n > ROUNDS) return yield { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] }
      yield { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${n}`, type: 'function', function: { name: 'file_operation', arguments: `{"n":${n}}` } }] }, finish_reason: 'tool_calls' }] }
    })()
  } } } })
  vi.spyOn(loop.toolRegistry, 'execute').mockImplementation(async (name, input) =>
    ({ success: true, content: [{ type: 'text', text: `record-${input.n} ` + 'x'.repeat(9000) }] }))
  const chunks = []
  const run = () => loop.run([{ role: 'user', content: 'Read every record.' }], [], [], c => chunks.push(c))
  return { loop, requests, chunks, run }
}

describe('compaction during a task', () => {
  it('summarizes the older steps instead of clearing them', async () => {
    const summarize = vi.fn().mockResolvedValue('NOTES: record-1 and record-2 read')
    const { requests, chunks, run } = toolLoop(summarize)
    await run()

    expect(summarize).toHaveBeenCalled()
    expect(summarize.mock.calls[0][0].prompt).toContain('record-1 ' + 'x'.repeat(9000))
    const last = requests.at(-1)
    const task = last.find(m => m.role === 'user')
    expect(JSON.stringify(task)).toContain('NOTES: record-1')
    expect(last[0].role).toBe('system')
    expect(JSON.stringify(last)).not.toContain('[Old tool result cleared]')
    expect(JSON.stringify(last)).not.toContain('Tool result trimmed')
    expect(chunks.filter(c => c.type === 'compaction_applied').map(c => c.message)).toContain('Earlier steps summarized to fit context')
  })

  it('falls back to clearing when the summary fails, and does not ask again', async () => {
    const summarize = vi.fn().mockRejectedValue(new Error('no model'))
    const { requests, run } = toolLoop(summarize)
    await run()

    expect(summarize).toHaveBeenCalledOnce()
    expect(requests).toHaveLength(ROUNDS + 1)
    expect(JSON.stringify(requests.at(-1))).toContain('[Old tool result cleared]')
  })
})
