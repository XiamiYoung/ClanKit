import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { toolResultGroups } = require('../driver/fixtures.cjs')
const { evaluate } = require('../golden/evaluator-core.cjs')
const { loadSuite } = require('../runner/suite.cjs')
const { describeCheck } = require('../dashboard/metrics.js')

const suite = loadSuite('golden-tools')
const item = suite.dataset.items.find(item => item.id === 'T04')
const call = (id, name) => ({ id, type: 'function', function: { name, arguments: '{}' } })
const request = () => ({ provider: 'openai', input: { messages: [
  { role: 'assistant', content: '', tool_calls: [call('a', 'http_audit'), call('b', 'http_dispatch_code')] },
  { role: 'tool', tool_call_id: 'a', content: 'x'.repeat(5000) },
  { role: 'tool', tool_call_id: 'b', content: '{"code":"VIOLET-938"}' },
] } })
const grade = (requests, first = 'READY') => Object.fromEntries(evaluate({ observation: { output: {
  outcome: 'completed', response: 'VIOLET-938', turns: [{ response: first }, { response: 'VIOLET-938' }],
  events: [{ type: 'tool_call', name: 'http_audit', turn: 0 }, { type: 'tool_call', name: 'http_dispatch_code', turn: 0 }],
  toolResultGroups: toolResultGroups(requests),
} }, experiment: { itemExpectedOutput: item.expectedOutput } }).scores.map(score => [score.name, score.value]))

describe('T04 parallel tool result evidence', () => {
  it('accepts both results answering one assistant reply', () => {
    expect(Object.values(grade([request()])).every(value => value === 1)).toBe(true)
  })

  it('rejects a missing result, a mismatched id, calls made one by one, and a truncated long result', () => {
    const absent = request(); absent.input.messages.pop()
    const wrongId = request(); wrongId.input.messages[2].tool_call_id = 'a'
    const [assistant, long, short] = request().input.messages
    const oneByOne = { provider: 'openai', input: { messages: [
      { ...assistant, tool_calls: [assistant.tool_calls[0]] }, long,
      { ...assistant, tool_calls: [assistant.tool_calls[1]] }, short,
    ] } }
    const truncated = request(); truncated.input.messages[1].content = 'short'
    for (const broken of [absent, wrongId, oneByOne, truncated]) {
      expect(grade([broken]).tool_use_correct).toBe(0)
    }
  })

  it('does not count recall when the first reply already revealed the code', () => {
    expect(grade([request()], 'VIOLET-938').context_recall).toBe(0)
  })

  it('describes the evidence on the dashboard', () => {
    const check = item.expectedOutput.checks.tool_use_correct.find(entry => entry.type === 'parallel_results')
    expect(describeCheck(check)).toMatch(/http_audit.*http_dispatch_code/)
  })
})
