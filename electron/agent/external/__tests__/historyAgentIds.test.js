// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { historyAgentIds } = require('../../../memory/historyAgentIds')

describe('history search participants', () => {
  it('indexes every group member once instead of the default system agent', () => {
    expect(historyAgentIds({ groupAgentIds: ['a', 'b', 'a'], systemAgentId: 'default' })).toEqual(['a', 'b'])
    expect(historyAgentIds({ participants: [{ id: 'a', type: 'system' }, { id: 'b', type: 'system' }, { id: 'u', type: 'user' }] })).toEqual(['a', 'b'])
  })
  it('uses the solo system agent for one-to-one chats', () => {
    expect(historyAgentIds({ systemAgentId: 'a' })).toEqual(['a'])
  })
})
