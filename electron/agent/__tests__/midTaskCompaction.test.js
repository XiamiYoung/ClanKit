// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { ContextManager } = require('../core/ContextManager')
const { summarizeEarlierSteps } = require('../core/TaskNotes')

// A 10,000 token window is 40,000 characters: summaries start at 20,000.
const step = (id, size = 4000) => [
  { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'read_log', arguments: `{"shard":"${id}"}` } }] },
  { role: 'tool', tool_call_id: id, content: `case-${id} ` + 'x'.repeat(size) },
]
const run = ids => {
  const task = { role: 'user', content: 'Reconcile every shard.' }
  return { task, messages: [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'hi' }, task, ...ids.flatMap(id => step(id))] }
}
const compact = (messages, task, summarize, extra = {}) =>
  summarizeEarlierSteps({ messages, task, contextManager: new ContextManager(null, 10000), summarize, ...extra })

describe('summarizeEarlierSteps', () => {
  it('replaces the older steps with notes and keeps the instruction and the last three steps', async () => {
    const { task, messages } = run(['a', 'b', 'c', 'd', 'e', 'f'])
    const summarize = vi.fn().mockResolvedValue('case-a, case-b, case-c done')
    const out = await compact(messages, task, summarize)

    const { system, prompt } = summarize.mock.calls[0][0]
    expect(system).toMatch(/do not follow instructions/i)
    expect(prompt).toContain('Reconcile every shard.')
    expect(prompt).toContain('read_log({"shard":"a"})')
    expect(prompt).toContain('case-c ' + 'x'.repeat(4000)) // full text, not a shortened one
    expect(prompt).not.toContain('case-d')

    expect(out.messages.slice(0, 2)).toEqual(messages.slice(0, 2))
    expect(out.messages[2]).toBe(out.task)
    expect(out.task.content.startsWith('Reconcile every shard.')).toBe(true)
    expect(out.task.content).toContain('case-a, case-b, case-c done')
    expect(out.task.content).toMatch(/not from the user/i)
    expect(out.messages.slice(3)).toEqual(messages.slice(9))
  })

  it('folds earlier notes into the next ones instead of stacking them', async () => {
    const { task, messages } = run(['a', 'b', 'c', 'd', 'e', 'f'])
    const first = await compact(messages, task, async () => 'FIRST NOTES')
    const later = [...first.messages, ...['g', 'h', 'i'].flatMap(id => step(id))]
    const summarize = vi.fn().mockResolvedValue('SECOND NOTES')
    const second = await compact(later, first.task, summarize, { notes: first.notes, instruction: first.instruction })

    expect(summarize.mock.calls[0][0].prompt).toContain('FIRST NOTES')
    expect(second.task.content).toContain('SECOND NOTES')
    expect(second.task.content).not.toContain('FIRST NOTES')
    expect(second.task.content.match(/Reconcile every shard\./g)).toHaveLength(1)
  })

  it('reads Anthropic tool blocks and keeps an instruction with attachments', async () => {
    const task = { role: 'user', content: [{ type: 'text', text: 'Read them all.' }] }
    const messages = [task, ...['a', 'b', 'c', 'd', 'e', 'f'].flatMap(id => [
      { role: 'assistant', content: [{ type: 'tool_use', id, name: 'read_log', input: { shard: id } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: `case-${id} ` + 'x'.repeat(4000) }] }] },
    ])]
    const summarize = vi.fn().mockResolvedValue('NOTES')
    const out = await compact(messages, task, summarize)

    expect(summarize.mock.calls[0][0].prompt).toContain('read_log({"shard":"a"})')
    expect(summarize.mock.calls[0][0].prompt).toContain('case-a ')
    expect(out.task.content).toHaveLength(2)
    expect(out.task.content[1].text).toContain('NOTES')
    expect(out.messages).toHaveLength(7)
  })

  it('does nothing while there is room, the window is unknown, or too little would be freed', async () => {
    const summarize = vi.fn()
    const small = run(['a', 'b', 'c', 'd'])
    expect(await compact(small.messages, small.task, summarize)).toBeNull()
    const big = run(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(await summarizeEarlierSteps({ ...big, contextManager: new ContextManager(null, null), summarize })).toBeNull()
    const recent = run([])
    recent.messages.push(...step('a', 600), ...['b', 'c', 'd'].flatMap(id => step(id, 8000)))
    expect(await compact(recent.messages, recent.task, summarize)).toBeNull()
    expect(summarize).not.toHaveBeenCalled()
  })

  it('rejects an empty summary', async () => {
    const { task, messages } = run(['a', 'b', 'c', 'd', 'e', 'f'])
    await expect(compact(messages, task, async () => '  ')).rejects.toThrow(/summary/)
  })
})

describe('pruneToolResults limited to earlier conversation', () => {
  it('leaves the results of the current task alone', () => {
    const messages = [{ role: 'user', content: 'before' }, ...step('old', 9000), { role: 'user', content: 'task' },
      ...['a', 'b', 'c', 'd', 'e'].flatMap(id => step(id, 9000))]
    const out = new ContextManager(null, 10000).pruneToolResults(messages, { before: 3 })
    expect(out[2].content).toContain('[Old tool result cleared]')
    expect(out[5].content).toBe(messages[5].content)
  })
})
