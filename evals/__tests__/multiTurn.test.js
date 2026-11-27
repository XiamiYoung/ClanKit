import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { turnPlan, questionText } = require('../runner/runnerUtils.cjs')

describe('turnPlan', () => {
  it('a plain item is one user turn with no history', () => {
    expect(turnPlan({ input: { prompt: 'hi' } })).toEqual({ history: [], userTurns: ['hi'] })
  })

  it('preset history comes before the prompt', () => {
    const history = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]
    expect(turnPlan({ input: { prompt: 'c', history } })).toEqual({ history, userTurns: ['c'] })
  })

  it('later user turns follow the prompt in order', () => {
    expect(turnPlan({ input: { prompt: 'one', turns: ['two', 'three'] } }).userTurns).toEqual(['one', 'two', 'three'])
  })

  it('rejects malformed history or turns with a readable message', () => {
    expect(() => turnPlan({ id: 'q9', input: { prompt: 'x', history: [{ role: 'system', content: 'no' }] } })).toThrow(/q9.*history/)
    expect(() => turnPlan({ id: 'q9', input: { prompt: 'x', history: 'nope' } })).toThrow(/history/)
    expect(() => turnPlan({ id: 'q9', input: { prompt: 'x', turns: [1] } })).toThrow(/turns/)
  })
})

describe('questionText', () => {
  it('is just the user message for a single turn', () => {
    expect(questionText([], [], 'hi')).toBe('hi')
  })

  it('is a transcript of everything before plus the final user message', () => {
    const history = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]
    const exchanges = [{ user: 'c', response: 'd' }]
    expect(questionText(history, exchanges, 'e')).toBe('User: a\nAssistant: b\nUser: c\nAssistant: d\nUser: e')
  })
})
