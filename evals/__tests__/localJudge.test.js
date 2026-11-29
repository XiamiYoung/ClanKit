// @vitest-environment node
import { describe, it, expect } from 'vitest'

const { buildMessages, parseVerdict, judgeItem } = require('../runner/localJudge.cjs')
const { judges } = require('../golden/llm-judges.cjs')
const { pickModel, parseArgs, DEFAULT_EVAL_MODEL } = require('../runner/run.cjs')

const taskJudge = judges.find(judge => judge.key === 'task_correct')
const input = { output: { judgeContext: 'CONTEXT', judgeReply: 'REPLY $& {{context}}' }, expectedOutput: { criteria: { task_correct: 'CRITERION' } } }

describe('local judge', () => {
  it('fills the same prompt Langfuse would, inserting values as plain text', () => {
    const messages = buildMessages(taskJudge, input)
    expect(messages[0].role).toBe('system')
    expect(messages[0].content).toContain(taskJudge.prompt[0].content)
    expect(messages[0].content).toContain('JSON')
    expect(messages[1].content).toBe('Criterion:\nCRITERION\n\nMaterial:\nCONTEXT\n\nFinal assistant reply:\nREPLY $& {{context}}')
  })

  it('accepts only a 0 or 1 verdict', () => {
    expect(parseVerdict('```json\n{"score": 1, "reasoning": "fine"}\n```')).toEqual({ score: 1, reasoning: 'fine' })
    expect(() => parseVerdict('{"score": 0.5, "reasoning": "x"}')).toThrow(/0 or 1/)
    expect(() => parseVerdict('looks good')).toThrow(/JSON/)
  })

  it('asks again after an unusable answer, then gives up', async () => {
    const answers = ['nonsense', '{"score": 0, "reasoning": "no"}']
    expect(await judgeItem({ judge: taskJudge, ...input, complete: async () => answers.shift() })).toEqual({ score: 0, reasoning: 'no' })
    await expect(judgeItem({ judge: taskJudge, ...input, complete: async () => 'nonsense' })).rejects.toThrow(/JSON/)
  })
})

describe('default eval model', () => {
  const config = { defaultProvider: 'q', providers: [
    { id: 'q', type: 'qwen', model: 'qwen-model', apiKey: 'k', baseURL: 'https://example.invalid' },
    { id: 'g', type: 'openai_chatgpt', model: 'other', apiKey: 'chatgpt-oauth:g', baseURL: 'https://example.invalid' },
  ] }

  it('answers with ChatGPT Plan unless another provider is named', () => {
    expect(DEFAULT_EVAL_MODEL).toBe('gpt-6.1-terra')
    expect(pickModel(config, {})).toMatchObject({ provider: { id: 'g' }, model: 'gpt-6.1-terra' })
    expect(pickModel(config, { provider: 'q' })).toMatchObject({ provider: { id: 'q' }, model: 'qwen-model' })
  })

  it('judges with ChatGPT Plan unless the Langfuse judge is named', () => {
    expect(parseArgs(['golden-chat']).judge).toBe('chatgpt')
    expect(parseArgs(['golden-chat', '--judge', 'langfuse']).judge).toBe('langfuse')
    expect(() => parseArgs(['golden-chat', '--judge', 'other'])).toThrow(/--judge/)
  })
})
