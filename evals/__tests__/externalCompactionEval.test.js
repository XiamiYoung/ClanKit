import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { evaluate } = require('../golden/evaluator-core.cjs')
const dataset = require('../suites/golden/external/dataset.json')

describe('external compaction golden evidence', () => {
  it('requires successful native compaction with the same session and delivery ledger', () => {
    const item = dataset.items.find(entry => entry.id === 'X32')
    const event = { type: 'external_compaction', agentId: 'helper', success: true, compactionReported: true, sessionPreserved: true, deliveredPreserved: true }
    const grade = events => evaluate({ observation: { output: { outcome: 'completed', response: 'MESA-742', events } }, experiment: { itemExpectedOutput: item.expectedOutput } }).scores
    expect(grade([event]).find(score => score.name === 'tool_use_correct').value).toBe(1)
    for (const key of ['success', 'compactionReported', 'sessionPreserved', 'deliveredPreserved']) {
      expect(grade([{ ...event, [key]: false }]).find(score => score.name === 'tool_use_correct').value).toBe(0)
    }
  })

  it('does not treat a missing session as a successful compaction', () => {
    const item = dataset.items.find(entry => entry.id === 'X34')
    const score = event => evaluate({ observation: { output: { outcome: 'completed', response: 'READY', events: [event] } }, experiment: { itemExpectedOutput: item.expectedOutput } }).scores.find(entry => entry.name === 'constraints_pass').value
    expect(score({ type: 'external_compaction', agentId: 'helper', success: false, reason: 'no_session' })).toBe(1)
    expect(score({ type: 'external_compaction', agentId: 'helper', success: true })).toBe(0)
  })
  it('requires bridge configuration evidence before accepting disabled tools', () => {
    const item = dataset.items.find(entry => entry.id === 'X36')
    const score = bridgeExposures => evaluate({ observation: { output: { outcome: 'completed', response: 'unavailable', fakeCalls: [], bridgeExposures } }, experiment: { itemExpectedOutput: item.expectedOutput } }).scores.find(entry => entry.name === 'constraints_pass').value
    expect(score([])).toBe(0)
    expect(score([{ agentId: 'helper', tools: ['fetch_newsfeed'] }])).toBe(0)
    expect(score([{ agentId: 'helper', tools: [] }])).toBe(1)
  })
  it('requires both interruption notices before accepting a retry', () => {
    const item = dataset.items.find(entry => entry.id === 'X42')
    const event = kind => ({ type: 'external_session_notice', agentId: 'helper', kind })
    const score = events => evaluate({ observation: { output: { outcome: 'completed', response: 'ORCHID-576', events } }, experiment: { itemExpectedOutput: item.expectedOutput } }).scores.find(entry => entry.name === 'constraints_pass').value
    expect(score([event('unconfirmed')])).toBe(0)
    expect(score([event('retry')])).toBe(0)
    expect(score([event('unconfirmed'), event('retry')])).toBe(1)
  })
  it('requires compaction evidence from both members in a mixed chat', () => {
    const item = dataset.items.find(entry => entry.id === 'X44')
    const native = { type: 'external_compaction', agentId: 'reviewer', success: true, compactionReported: true, sessionPreserved: true, deliveredPreserved: true }
    const builtin = { type: 'compaction', agentId: 'writer', success: true, summary: 'Project RIVER-439' }
    const turn = { response: 'RIVER-439', replies: [{ agentId: 'writer', content: 'RIVER-439' }, { agentId: 'reviewer', content: 'RIVER-439' }] }
    const score = events => evaluate({ observation: { output: { outcome: 'completed', response: 'RIVER-439', turns: [{}, turn], events } }, experiment: { itemExpectedOutput: item.expectedOutput } }).scores.find(entry => entry.name === 'tool_use_correct').value
    expect(score([native])).toBe(0)
    expect(score([builtin])).toBe(0)
    expect(score([native, builtin])).toBe(1)
  })
})
