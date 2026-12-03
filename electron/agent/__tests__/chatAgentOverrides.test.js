// @vitest-environment node
import { describe, it, expect } from 'vitest'

const { applyChatAgentOverrides } = require('../chatAgentOverrides')

describe('chat agent overrides', () => {
  it('preserves explicit empty values without mutating the default agent', () => {
    const original = { id: 'a', modelId: 'default', requiredSkillIds: ['s1'], prompt: 'identity' }
    const result = applyChatAgentOverrides(original, { modelId: 'other', requiredSkillIds: [], memoryOverride: '', prompt: 'untrusted' })
    expect(result).toEqual({ id: 'a', modelId: 'other', requiredSkillIds: [], memoryOverride: '', prompt: 'identity' })
    expect(original).toEqual({ id: 'a', modelId: 'default', requiredSkillIds: ['s1'], prompt: 'identity' })
  })

  it('applies the thinking effort of a chat, including a return to the tool default', () => {
    const original = { id: 'a', externalOptions: { effort: 'high', sendMemory: false } }
    expect(applyChatAgentOverrides(original, { effort: null }).externalOptions).toEqual({ effort: null, sendMemory: false })
    expect(applyChatAgentOverrides(original, { effort: 'low', externalOptions: { sendMemory: true } }).externalOptions).toEqual({ effort: 'low', sendMemory: true })
  })

  it('changes only the switches the chat overrides', () => {
    const original = { id: 'a', externalOptions: { sendMemory: false, useNativeMcp: true } }
    const result = applyChatAgentOverrides(original, { externalOptions: { useNativeMcp: false } })
    expect(result.externalOptions).toEqual({ sendMemory: false, useNativeMcp: false })
    expect(original.externalOptions).toEqual({ sendMemory: false, useNativeMcp: true })
  })
})
