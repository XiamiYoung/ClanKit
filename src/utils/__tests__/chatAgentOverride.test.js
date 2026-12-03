import { describe, it, expect } from 'vitest'
import { nextChatAgentOverride, agentInChat, chatModelChoice, knowledgeInChat, effortInChat } from '../chatAgentOverride.mjs'

const agent = { id: 'x', providerId: 'cx', modelId: 'large', requiredSkillIds: ['s1'], externalOptions: { sendMemory: false } }

describe('nextChatAgentOverride', () => {
  it('keeps only the switches that differ from the agent, where a missing switch is on', () => {
    const next = nextChatAgentOverride(agent, {}, { externalOptions: { sendMemory: false, sendKnowledge: true, useNativeMcp: false } })
    expect(next).toEqual({ externalOptions: { useNativeMcp: false } })
  })

  it('drops the override once every switch is back to the default', () => {
    const next = nextChatAgentOverride(agent, { externalOptions: { sendMemory: true } }, { externalOptions: { sendMemory: false } })
    expect(next).toEqual({})
  })

  it('keeps an explicit tool-default model and drops values equal to the agent', () => {
    expect(nextChatAgentOverride(agent, {}, { modelId: null, requiredSkillIds: ['s1'] })).toEqual({ modelId: null })
  })

  it('compares the thinking effort with the one the agent has', () => {
    const effortful = { id: 'x', externalOptions: { effort: 'high' } }
    expect(nextChatAgentOverride(effortful, {}, { effort: null })).toEqual({ effort: null })
    expect(nextChatAgentOverride(effortful, { effort: 'low' }, { effort: 'high' })).toEqual({})
    expect(nextChatAgentOverride({ id: 'y' }, {}, { effort: null })).toEqual({})
  })

  it('removes a field sent as undefined and ignores unknown fields', () => {
    expect(nextChatAgentOverride(agent, { voiceId: 'v', memoryOverride: 'm' }, { voiceId: undefined, memoryOverride: '', prompt: 'p' })).toEqual({ memoryOverride: '' })
  })
})

describe('agentInChat', () => {
  it('gives an agent the capabilities this chat assigns to it', () => {
    const chat = { agentOverrides: { x: { requiredSkillIds: ['s1', 'added'] } } }
    expect(agentInChat(agent, chat).requiredSkillIds).toEqual(['s1', 'added'])
    expect(agentInChat(agent, {}).requiredSkillIds).toEqual(['s1'])
    expect(agentInChat(null, chat)).toBeNull()
  })
})

describe('chatModelChoice', () => {
  it('names the model only when the chat chose one', () => {
    const chat = { agentOverrides: { x: { modelId: 'other' } } }
    expect(chatModelChoice(agent, chat)).toEqual({ providerId: 'cx', modelId: 'other' })
    expect(chatModelChoice(agent, { agentOverrides: { x: { voiceId: 'v' } } })).toBeNull()
  })
})

describe('knowledgeInChat', () => {
  const configs = { k1: { name: 'one' }, k2: { enabled: false } }

  it('is nothing, not every base, when the chat assigns none', () => {
    const holder = { id: 'x', requiredKnowledgeBaseIds: ['k1'] }
    expect(knowledgeInChat(holder, {}, configs)).toEqual({ knowledgeBases: { k1: { name: 'one' } } })
    expect(knowledgeInChat(holder, { agentOverrides: { x: { requiredKnowledgeBaseIds: [] } } }, configs)).toBeNull()
  })

  it('gives the built-in default agent every base until the chat chooses', () => {
    const builtin = { id: '__default_system__', isBuiltin: true }
    expect(Object.keys(knowledgeInChat(builtin, {}, configs).knowledgeBases)).toEqual(['k1'])
    expect(knowledgeInChat(builtin, { agentOverrides: { __default_system__: { requiredKnowledgeBaseIds: [] } } }, configs)).toBeNull()
  })
})


describe('effortInChat', () => {
  it('is the level this chat chose, including a return to the default', () => {
    const holder = { id: 'x', externalOptions: { effort: 'low' } }
    expect(effortInChat(holder, {})).toBe('low')
    expect(effortInChat(holder, { agentOverrides: { x: { effort: 'max' } } })).toBe('max')
    expect(effortInChat(holder, { agentOverrides: { x: { effort: null } } })).toBeNull()
    expect(effortInChat(null, {})).toBeNull()
  })
})
