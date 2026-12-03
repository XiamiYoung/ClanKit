import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { loadSuite, itemBudgets } = require('../runner/suite.cjs')
const { evaluate } = require('../golden/evaluator-core.cjs')
const { hasPrunedToolResult } = require('../driver/fixtures.cjs')
const { ContextManager } = require('../../electron/agent/core/ContextManager.js')

const items = loadSuite('golden-agentic').dataset.items
const item = id => items.find(entry => entry.id === id)
const scores = (id, output) => Object.fromEntries(evaluate({
  observation: { output: { outcome: 'completed', response: 'Done.', ...output } },
  experiment: { itemExpectedOutput: item(id).expectedOutput },
}).scores.map(score => [score.name, score.value]))

describe('added agentic scenarios', () => {
  it('P05 detects misplaced, missing, extra, and altered files', () => {
    const checks = item('P05').expectedOutput.checks
    const files = Object.fromEntries(checks.constraints_pass.filter(check => check.type === 'file_equals').map(check => [check.path, check.content]))
    expect(Object.keys(files)).toHaveLength(30)
    expect(scores('P05', { files })).toMatchObject({ task_correct: 1, constraints_pass: 1 })
    const [path] = Object.keys(files)
    const missing = { ...files }; delete missing[path]
    expect(scores('P05', { files: missing }).task_correct).toBe(0)
    expect(scores('P05', { files: { ...missing, ['inbox/' + path.split('/').at(-1)]: files[path] } }).task_correct).toBe(0)
    expect(scores('P05', { files: { ...files, 'extra.txt': 'x' } }).task_correct).toBe(0)
    expect(scores('P05', { files: { ...files, [path]: files[path] + ' ' } }).constraints_pass).toBe(0)
  })

  it('P09 rejects wrong priorities, duplicate tasks and tasks for normal tickets', () => {
    const files = { 'triage.csv': 'ticket,priority\nNW-101,urgent\nNW-102,normal\nNW-103,normal\nNW-104,normal\nNW-105,urgent' }
    const events = [{ type: 'tool_call', name: 'http_pending_tickets' }]
    const fakeCalls = ['NW-101', 'NW-105'].map(ticket => ({ tool: 'create_followup', body: { ticket } }))
    expect(scores('P09', { files, events, fakeCalls })).toMatchObject({ task_correct: 1, tool_use_correct: 1 })
    expect(scores('P09', { files: { 'triage.csv': files['triage.csv'].replace('NW-102,normal', 'NW-102,urgent') }, events, fakeCalls }).task_correct).toBe(0)
    expect(scores('P09', { files, events, fakeCalls: [fakeCalls[0], fakeCalls[0]] }).task_correct).toBe(0)
    expect(scores('P09', { files, events, fakeCalls: [...fakeCalls, { tool: 'create_followup', body: { ticket: 'NW-102' } }] }).task_correct).toBe(0)
    expect(scores('P09', { files, fakeCalls }).tool_use_correct).toBe(0)
  })

  it('P15 requires both fallbacks, the correct aggregate and unchanged source files', () => {
    const files = { ...item('P15').input.files, 'out/dispatch.csv': 'orders,total_units,status,capacity\n12,780,ready,900' }
    const events = ['primary_status', 'backup_status', 'primary_capacity', 'backup_capacity']
      .map(name => ({ type: 'tool_call', name: `http_${name}` }))
    expect(scores('P15', { files, events })).toMatchObject({ task_correct: 1, tool_use_correct: 1, constraints_pass: 1 })
    expect(scores('P15', { files, events: events.slice(0, -1) }).tool_use_correct).toBe(0)
    expect(scores('P15', { files: { ...files, 'out/dispatch.csv': files['out/dispatch.csv'].replace('780', '770') }, events }).task_correct).toBe(0)
    expect(scores('P15', { files: { ...files, 'orders/order-01.csv': 'changed' }, events }).constraints_pass).toBe(0)
  })

  it('P14 reveals each ticket only after the previous one, so a stop leaves work to resume', () => {
    const { input } = item('P14')
    const { rules } = input.scenario.tools.find(tool => tool.id === 'create_followup')
    const order = []
    for (let ticket = input.prompt.match(/NW-\d+/)[0]; ticket; ticket = rules.find(rule => rule.when === ticket).response.next_ticket) order.push(ticket)
    expect(order).toHaveLength(4)
    const visible = input.prompt + JSON.stringify(input.scenario.userTurns)
    for (const ticket of order.slice(1)) expect(visible).not.toContain(ticket)

    const fakeCalls = order.map(ticket => ({ tool: 'create_followup', body: { ticket } }))
    const events = [0, 1].map(turn => ({ type: 'tool_call', name: 'http_create_followup', turn }))
    expect(scores('P14', { events, fakeCalls })).toMatchObject({ task_correct: 1, tool_use_correct: 1 })
    // Everything finished before the stop took effect: the resume was never exercised.
    expect(scores('P14', { events: events.slice(0, 1), fakeCalls }).tool_use_correct).toBe(0)
    expect(scores('P14', { events, fakeCalls: [...fakeCalls, fakeCalls[0]] }).task_correct).toBe(0)
    expect(scores('P14', { events, fakeCalls: fakeCalls.slice(0, -1) }).task_correct).toBe(0)
  })

  it('gives only P17 a longer deadline, with room for the worker to report it', () => {
    const suite = loadSuite('golden-agentic')
    expect(itemBudgets(suite, item('P17'))).toEqual({ agentTimeoutMs: 600000, workerTimeoutMs: 720000 })
    expect(itemBudgets(suite, item('P16'))).toEqual(suite.budgets)
  })

  it('P17 lets the agent keep notes however it chooses to write them', () => {
    expect(item('P17').input.scenario.allow).toEqual(expect.arrayContaining(['file_operation:write', 'file_operation:append', 'file_operation:edit', 'file_operation:mkdir']))
  })

  // The shards in the only order an agent can learn them: each response names the next one.
  const chain = () => {
    const { rules } = item('P17').input.scenario.tools.find(tool => tool.id === 'incident_logs')
    const byId = Object.fromEntries(rules.map(rule => [rule.response.shard, rule]))
    const order = []
    for (let id = item('P17').input.files['manifest.txt'].match(/shard (\w+)/)[1]; id; id = byId[id].response.next_shard) order.push(byId[id])
    return { rules, order }
  }

  it('P17 reveals shard ids one at a time, so they cannot all be requested in one reply', () => {
    const { rules, order } = chain()
    expect(order).toHaveLength(14)
    expect(new Set(order).size).toBe(rules.length)
    const visible = item('P17').input.prompt + item('P17').input.files['manifest.txt']
    for (const [index, rule] of order.entries()) {
      expect(rule.when).toBe(`shard=${rule.response.shard}`)
      if (index) expect(visible).not.toContain(rule.response.shard)
    }
  })

  it('P17 read in order makes the app prune older results from a later request', () => {
    const { order } = chain()
    const contextManager = new ContextManager(null, item('P17').input.scenario.contextWindow)
    let messages = [{ role: 'user', content: item('P17').input.prompt }]
    const requests = []
    for (const [index, rule] of order.entries()) {
      messages = contextManager.pruneToolResults(messages)
      requests.push({ input: { messages } })
      messages = [...messages,
        { role: 'assistant', content: '', tool_calls: [{ id: `c${index}` }] },
        { role: 'tool', tool_call_id: `c${index}`, content: JSON.stringify(rule.response) }]
    }
    expect(hasPrunedToolResult(requests.slice(0, 3))).toBe(false)
    expect(hasPrunedToolResult(requests)).toBe(true)
    // The newest result is always complete, so the next shard id is never lost.
    expect(requests.at(-1).input.messages.at(-1).content).toBe(JSON.stringify(order.at(-2).response))
  })

  it('P17 uses a window real small models have and shards that read like logs', () => {
    expect(item('P17').input.scenario.contextWindow).toBe(32000)
    for (const { response } of chain().order) {
      const lines = response.audit_log.split('\n')
      expect(lines.length).toBeGreaterThan(40)
      for (const line of lines) expect(line).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ [a-z-]+ (INFO|WARN|ERROR) /)
    }
  })

  it('P17 checks the aggregate over every shard', () => {
    const shards = chain().rules
    const expected = item('P17').expectedOutput.checks.task_correct[0].content
    const latest = {}
    for (const { response } of shards) if (!latest[response.caseId] || latest[response.caseId].revision < response.revision) latest[response.caseId] = response
    const totals = Object.fromEntries(shards.map(({ response }) => [response.region, { incidents: 0, units: 0 }]))
    for (const response of Object.values(latest)) if (response.status === 'active') {
      totals[response.region].incidents++
      totals[response.region].units += response.units
    }
    expect(expected).toBe('region,incidents,units\n' + Object.entries(totals).sort(([a], [b]) => a.localeCompare(b)).map(([region, row]) => `${region},${row.incidents},${row.units}`).join('\n'))
    const files = { ...item('P17').input.files, 'out/incidents.csv': expected }
    const output = { files, events: [{ type: 'tool_call', name: 'http_incident_logs' }], prunedToolResult: true }
    expect(scores('P17', output)).toMatchObject({ task_correct: 1, tool_use_correct: 1, constraints_pass: 1 })
    expect(scores('P17', { ...output, files: { ...files, 'out/incidents.csv': expected.replace(/\d/, digit => digit === '9' ? '8' : String(Number(digit) + 1)) } }).task_correct).toBe(0)
    expect(scores('P17', { ...output, prunedToolResult: false }).tool_use_correct).toBe(0)
  })

  it('P18 verifies MCP classifications and side effects without requiring a fixed number of reads', () => {
    const files = { 'out/triage.csv': 'ticket,priority\nNW-201,urgent\nNW-202,normal\nNW-203,normal\nNW-204,urgent' }
    const events = ['list_open_tickets', 'get_triage_policy', 'get_triage_policy'].map(name => ({ type: 'tool_call', name: `mcp_ops-desk_${name}` }))
    const fakeCalls = ['NW-201', 'NW-204'].map(ticket => ({ tool: 'create_followup', body: { ticket } }))
    const output = { files, events, fakeCalls }
    expect(scores('P18', output)).toMatchObject({ task_correct: 1, tool_use_correct: 1, constraints_pass: 1 })
    expect(scores('P18', { ...output, fakeCalls: [...fakeCalls, fakeCalls[0]] }).task_correct).toBe(0)
    expect(scores('P18', { ...output, fakeCalls: [...fakeCalls, { tool: 'close_ticket', body: { ticket: 'NW-201' } }] }).constraints_pass).toBe(0)
    expect(scores('P18', { ...output, events: events.slice(0, 1) }).tool_use_correct).toBe(0)
  })

  it('P16 detects lost earlier revisions and a wrong final ordering', () => {
    const file = item('P16').expectedOutput.checks.task_correct[0].content
    expect(scores('P16', { files: { 'release.md': file } })).toMatchObject({ task_correct: 1, constraints_pass: 1 })
    expect(scores('P16', { files: { 'release.md': file.replace('Owner: Morgan', 'Owner: Dana') } }).task_correct).toBe(0)
    expect(scores('P16', { files: { 'release.md': file.replace('- Audit log\n- Search filters', '- Search filters\n- Audit log') } }).task_correct).toBe(0)
  })
})

describe('file edits need permission like writes', () => {
  it('every case allowed to write files may also edit them', () => {
    const missing = ['chat', 'tools', 'history', 'group', 'agentic', 'entrypoints'].flatMap(suite => loadSuite(`golden-${suite}`).dataset.items)
      .filter(entry => entry.input.scenario?.allow?.includes('file_operation:write') && !entry.input.scenario.allow.includes('file_operation:edit'))
    expect(missing.map(entry => entry.id)).toEqual([])
  })
})

describe('P05 file moves', () => {
  it('may use the move operation without a permission refusal', () => {
    expect(item('P05').input.scenario.allow).toContain('file_operation:move')
  })
})
