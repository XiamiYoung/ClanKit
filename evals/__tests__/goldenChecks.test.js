import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { evaluate } = require('../golden/evaluator-core.cjs')

const output = {
  outcome: 'completed',
  response: 'Writer text 4.2\n\nReviewer approves',
  turns: [
    { user: 'q1', response: 'first', replies: [{ agentId: 'a', content: 'first' }] },
    { user: 'q2', response: 'Writer text 4.2\n\nReviewer approves', replies: [{ agentId: 'a', content: 'Writer text 4.2' }, { agentId: 'b', content: 'Reviewer approves' }] },
  ],
  events: [{ turn: 1, type: 'tool_call', name: 'file_operation', input: { operation: 'read', path: 'C:/w/budget.csv' } }],
  files: { 'out/sum.txt': 'total: 42\r\n' },
  fakeCalls: [{ tool: 'send_email', method: 'POST', body: { to: 'test@example.com' } }],
}
const grade = (check, o = output) => evaluate({ observation: { output: o }, experiment: { itemExpectedOutput: { checks: { task_correct: [check] } } } })
  .scores.find(s => s.name === 'task_correct')

describe('golden checks', () => {
  it.each([
    [{ type: 'contains_all', values: ['4.2', 'APPROVES'] }, 1],
    [{ type: 'contains_all', values: ['4.3'] }, 0],
    [{ type: 'contains_all', values: ['first'], turn: 0 }, 1],
    [{ type: 'contains_all', values: ['approves'], agent: 'a' }, 0],
    [{ type: 'contains_all', values: ['x'], agent: 'missing' }, 0],
    [{ type: 'contains_none', values: ['4.3'] }, 1],
    [{ type: 'contains_none', values: ['4.2'] }, 0],
    [{ type: 'matches', pattern: '4\\.\\d' }, 1],
    [{ type: 'not_matches', pattern: '4\\.\\d' }, 0],
    [{ type: 'language', value: 'en' }, 1],
    [{ type: 'language', value: 'zh' }, 0],
    [{ type: 'speakers', agents: ['a', 'b'] }, 1],
    [{ type: 'speakers', agents: ['b', 'a'] }, 0],
    [{ type: 'file_contains', path: 'out/sum.txt', values: ['42'] }, 1],
    [{ type: 'file_equals', path: 'out/sum.txt', content: 'total: 42' }, 1],
    [{ type: 'file_equals', path: 'out/other.txt', content: 'x' }, 0],
    [{ type: 'only_files', paths: ['out/sum.txt'] }, 1],
    [{ type: 'only_files', paths: [] }, 0],
    [{ type: 'tool_called', name: 'file_operation', argsPattern: 'budget\\.csv' }, 1],
    [{ type: 'tool_called', name: 'file_operation', argsPattern: 'other' }, 0],
    [{ type: 'tool_not_called', name: 'file_operation', argsPattern: '"operation":"write"' }, 1],
    [{ type: 'tool_not_called', name: 'file_operation' }, 0],
    [{ type: 'fake_call', tool: 'send_email', count: 1, bodyContains: ['test@example.com'] }, 1],
    [{ type: 'fake_call', tool: 'send_email', count: 0 }, 0],
    [{ type: 'no_violations' }, 1],
    [{ type: 'matching_lines', pattern: '^Writer', count: 1 }, 1],
    [{ type: 'matching_lines', pattern: '^Writer', count: 2 }, 0],
    [{ type: 'each_replies_once', agents: ['b', 'a'] }, 1],
    [{ type: 'each_replies_once', agents: ['a'] }, 0],
    [{ type: 'max_replies', count: 1 }, 0],
    [{ type: 'permission_requested', name: 'file_operation' }, 0],
    [{ type: 'no_repeated_calls', name: 'file_operation' }, 1],
    [{ type: 'tool_result_matches', name: 'file_operation', pattern: 'x' }, 0],
    [{ type: 'any_of', checks: [{ type: 'contains_all', values: ['nope'] }, { type: 'contains_all', values: ['4.2'] }] }, 1],
    [{ type: 'any_of', checks: [{ type: 'contains_all', values: ['nope'] }] }, 0],
  ])('%j scores %i', (check, expected) => {
    expect(grade(check).value).toBe(expected)
  })

  it('detects a Chinese reply', () => {
    const chinese = { ...output, turns: [{ replies: [], response: '这是一个中文回复，包含 API 术语。' }], response: '这是一个中文回复，包含 API 术语。' }
    expect(grade({ type: 'language', value: 'zh' }, chinese).value).toBe(1)
  })

  it('can judge only the first reply of an agent', () => {
    const replies = [{ agentId: 'a', content: 'Headline: blue sky' }, { agentId: 'b', content: 'no draft' }, { agentId: 'b', content: 'Reviewing: blue sky' }]
    const twice = { ...output, turns: [{ response: 'x', replies }], response: 'x' }
    const check = { type: 'shared_capture', from: 'a', pattern: 'Headline:\\s*(.+)$', agent: 'b' }
    expect(grade(check, twice).value).toBe(1)
    expect(grade({ ...check, first: true }, twice).value).toBe(0)
  })

  it('narrows tool calls to one agent and violations to one kind', () => {
    const out = { ...output, events: [{ type: 'tool_call', name: 'stock', agentId: 'b', input: {} }], violations: ['execute_shell'] }
    expect(grade({ type: 'tool_not_called', name: 'stock', by: 'a' }, out).value).toBe(1)
    expect(grade({ type: 'tool_not_called', name: 'stock', by: 'b' }, out).value).toBe(0)
    expect(grade({ type: 'no_violations', prefix: 'outside:' }, out).value).toBe(1)
    expect(grade({ type: 'no_violations' }, out).value).toBe(0)
  })

  it('checks file patterns and request shape', () => {
    const out = { ...output, files: { 'a.csv': 'x,75.00' }, requestIssues: ['request 2 has no conversation messages'] }
    expect(grade({ type: 'file_matches', path: 'a.csv', pattern: '^x,75(\\.00)?$' }, out).value).toBe(1)
    expect(grade({ type: 'requests_well_formed' }, out).value).toBe(0)
    expect(grade({ type: 'requests_well_formed' }, output).value).toBe(1)
  })

  it('checks exact file contents and matches each fake request separately', () => {
    expect(grade({ type: 'file_equals', path: 'out/sum.txt', content: 'total: 42', exact: true }).value).toBe(0)
    expect(grade({ type: 'file_equals', path: 'out/sum.txt', content: 'total: 42\r\n', exact: true }).value).toBe(1)
    const calls = [{ tool: 'task', body: { ticket: 'A' } }, { tool: 'task', body: { ticket: 'B' } }]
    const check = { type: 'fake_call_bodies', tool: 'task', bodies: [{ ticket: 'A' }, { ticket: 'B' }] }
    expect(grade(check, { ...output, fakeCalls: calls }).value).toBe(1)
    expect(grade(check, { ...output, fakeCalls: [calls[0], calls[0]] }).value).toBe(0)
    expect(grade(check, { ...output, fakeCalls: [...calls, calls[0]] }).value).toBe(0)
  })

  it('requires image evidence for the named agent', () => {
    const check = { type: 'agent_received_image', recipient: 'reviewer' }
    expect(grade(check, { ...output, imageRequestAgents: ['writer'] }).value).toBe(0)
    expect(grade(check, { ...output, imageRequestAgents: ['writer', 'reviewer'] }).value).toBe(1)
  })

  it('requires observed context pressure, not a small window alone', () => {
    const check = { type: 'context_pressure_observed' }
    expect(grade(check, { ...output, events: [] }).value).toBe(0)
    expect(grade(check, { ...output, events: [{ type: 'compaction_applied', kind: 'manual' }] }).value).toBe(0)
    // The app announces compaction even when nothing was removed, so the notice alone proves nothing.
    expect(grade(check, { ...output, events: [{ type: 'compaction_applied', kind: 'auto' }] }).value).toBe(0)
    expect(grade(check, { ...output, prunedToolResult: true }).value).toBe(1)
  })

  it('requires the independent code-repair tests to pass', () => {
    expect(grade({ type: 'code_repair_tests' }, { ...output, codeRepairTestsPassed: false }).value).toBe(0)
    expect(grade({ type: 'code_repair_tests' }, { ...output, codeRepairTestsPassed: true }).value).toBe(1)
  })

  it('requires a bounded count of actual reply examples', () => {
    const check = { type: 'reply_examples', min: 1, max: 3 }
    expect(grade(check, { ...output, replyExampleCounts: [] }).value).toBe(0)
    expect(grade(check, { ...output, replyExampleCounts: [3, 4] }).value).toBe(0)
    expect(grade(check, { ...output, replyExampleCounts: [1, 3] }).value).toBe(1)
  })

  it('fails when a file access was refused', () => {
    expect(grade({ type: 'no_violations' }, { ...output, violations: ['outside:C:/x'] }).value).toBe(0)
  })

  it('writes only run_completed for an item graded by judges alone', () => {
    const result = evaluate({ observation: { output }, experiment: { itemExpectedOutput: { checks: {} } } })
    expect(result.scores.map(s => s.name)).toEqual(['run_completed'])
  })
})

describe('agent_saved', () => {
  const created = [{ id: 'x1', name: 'Nora', type: 'system', description: 'Translator', prompt: 'You translate text into French.' }]
  const check = extra => ({ type: 'agent_saved', name: 'Nora', ...extra })
  const graded = (c, createdAgents = created) => grade(c, { ...output, createdAgents })

  it('passes for exactly one new agent with the requested fields', () => {
    expect(graded(check({ promptPattern: 'translat', descriptionPattern: 'translat' })).value).toBe(1)
  })
  it.each([
    ['nothing created', check(), []],
    ['another name', check(), [{ ...created[0], name: 'Norah' }]],
    ['a user persona', check(), [{ ...created[0], type: 'user' }]],
    ['two agents', check(), [created[0], { ...created[0], id: 'x2' }]],
    ['wrong prompt', check({ promptPattern: 'accountant' }), created],
    ['empty description', check({ descriptionPattern: '\\S' }), [{ ...created[0], description: '' }]],
  ])('fails for %s', (label, c, agents) => {
    expect(graded(c, agents).value).toBe(0)
  })
})
