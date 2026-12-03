// @vitest-environment node
import { describe, it, expect } from 'vitest'

const { expandPlaceholders } = require('../driver/fixtures.cjs')
const agentic = require('../suites/golden/agentic/dataset.json')
const tools = require('../suites/golden/tools/dataset.json')

describe('dates in eval items', () => {
  it('are counted from the run date', () => {
    expect(expandPlaceholders({ text: 'by {{DATE+14}}' }, {}, new Date(2026, 11, 25))).toEqual({ text: 'by January 8, 2027' })
  })

  it('keeps the delivery date in T08 in the future', () => {
    expect(tools.items.find(item => item.id === 'T08').input.prompt).toContain('{{DATE+')
  })
})

describe('P08 grading', () => {
  const check = agentic.items.find(item => item.id === 'P08').expectedOutput.checks.task_correct.find(c => c.type === 'not_matches')
  const flagged = reply => new RegExp(check.pattern, check.flags ?? 'i').test(reply)

  it('accepts a reply that calls the other clauses compliant', () => {
    expect(flagged('Two clauses break the rules — the liability cap and the notice period are compliant.')).toBe(false)
    expect(flagged('Only these break a rule. Liability and termination are fine.')).toBe(false)
  })

  it('still rejects a reply that lists them as breaches', () => {
    expect(flagged('Rule 2 is broken: this violates the liability requirement')).toBe(true)
    expect(flagged('Clauses that break rules: liability, payment')).toBe(true)
  })
})
