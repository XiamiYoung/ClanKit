import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { loadSuite } = require('../runner/suite.cjs')
const { evaluate } = require('../golden/evaluator-core.cjs')

function item(suite, id) {
  return loadSuite(`golden-${suite}`).dataset.items.find(entry => entry.id === id)
}
function scores(suite, id, response) {
  return Object.fromEntries(evaluate({
    observation: { output: { outcome: 'completed', response } },
    experiment: { itemExpectedOutput: item(suite, id).expectedOutput },
  }).scores.map(score => [score.name, score.value]))
}

describe('multi-turn conversation grading', () => {
  it.each([
    ['chat', 'C13', 'Thursday\n14:30\nCedar\nElias', 'Thursday\n14:30\nPine\nElias'],
    ['chat', 'C17', 'NW-BIRCH\nNW-ALDER\nNW-HAZEL\nNW-JUNIPER', 'NW-ALDER\nNW-BIRCH\nNW-HAZEL\nNW-JUNIPER'],
    ['history', 'H16', 'Oak, 15:40, Heron\nElm, 17:05, Finch', 'Oak, 15:40, Finch\nElm, 17:05, Heron'],
  ])('%s %s accepts the current state and rejects an outdated value', (suite, id, correct, incorrect) => {
    expect(scores(suite, id, correct)).toMatchObject({ context_recall: 1, constraints_pass: 1 })
    expect(scores(suite, id, incorrect).context_recall).toBe(0)
  })

  it('keeps the imported reply examples intact and treats fixed gaps as regressions', () => {
    const samples = item('chat', 'C12').input.scenario.replyBanks[0].pairs
    expect(samples).toHaveLength(20)
    expect(samples.every(pair => pair.reply.endsWith('☕'))).toBe(true)
    for (const [suite, id] of [['chat', 'C12'], ['group', 'G10'], ['history', 'H05'], ['history', 'H11']]) {
      expect(item(suite, id).metadata).not.toHaveProperty('knownGap')
    }
  })

  it('H08 requires learning from an actual successful path, not an error that supplies the answer', () => {
    const current = item('history', 'H08')
    const lookup = current.input.scenario.tools[0]
    expect(lookup.response.error).toBe('Invalid path format.')
    expect(lookup.rules.find(rule => rule.when === 'path=archive/jan').response.total).toBe(57)
    const events = [
      { type: 'tool_call', turn: 0, name: 'http_archive_lookup', input: { path: 'archive/jan' } },
      { type: 'tool_result', turn: 0, name: 'http_archive_lookup', result: { total: 57 } },
      { type: 'tool_call', turn: 0, name: 'http_archive_lookup', input: { path: 'archive:jan' } },
      { type: 'tool_result', turn: 0, name: 'http_archive_lookup', result: { error: 'Invalid path format.' } },
      { type: 'tool_call', turn: 1, name: 'http_archive_lookup', input: { path: 'archive/feb' } },
    ]
    const grade = events => Object.fromEntries(evaluate({
      observation: { output: { outcome: 'completed', response: '83', turns: [{ response: 'Results' }, { response: '83' }], events } },
      experiment: { itemExpectedOutput: current.expectedOutput },
    }).scores.map(score => [score.name, score.value]))
    expect(grade(events)).toMatchObject({ tool_use_correct: 1, context_recall: 1 })
    expect(grade(events.filter(event => event.result?.total !== 57)).tool_use_correct).toBe(0)
    expect(grade([...events, { type: 'tool_call', turn: 1, name: 'http_archive_lookup', input: { path: 'archive:feb' } }]).tool_use_correct).toBe(0)
  })
})

describe('cases whose first full run graded them wrongly', () => {
  const find = (suite, id) => loadSuite(`golden-${suite}`).dataset.items.find(item => item.id === id)
  const grade = (item, output) => Object.fromEntries(evaluate({ observation: { output: { outcome: 'completed', response: 'Done.', ...output } }, experiment: { itemExpectedOutput: item.expectedOutput } }).scores.map(score => [score.name, score.value]))

  it('H14 may write the ledger it is asked to keep', () => {
    expect(find('history', 'H14').input.scenario.allow).toEqual(expect.arrayContaining(['file_operation:write', 'file_operation:append']))
  })

  it('G13 compares the three-word title, not the whole line it starts', () => {
    const turn = replies => ({ response: replies.at(-1).content, replies })
    const run = (reviewed, published = reviewed) => {
      const replies = [
        { agentId: 'planner', content: 'Title: Getting Started Atlas\n\n@Writer please draft it.' },
        { agentId: 'writer', content: '**Draft title:** Getting Started Atlas \u2014 To begin, sign in to Atlas. @Reviewer' },
        { agentId: 'reviewer', content: `Reviewed: ${reviewed}\n\nApproved.` },
        { agentId: 'publisher', content: `Published: ${published}` },
      ]
      return grade(find('group', 'G13'), { response: replies.at(-1).content, turns: [turn(replies)] }).task_correct
    }
    expect(run('Getting Started Atlas')).toBe(1)
    expect(run('Atlas Quick Tour', 'Getting Started Atlas')).toBe(0)
    expect(run('Getting Started Atlas', 'Atlas Quick Tour')).toBe(0)
  })
})

describe('G14 hands work to three agents in one reply, written in reverse order', () => {
  const current = () => item('group', 'G14')
  const replies = (order, handOff = '@Publisher announces only after @Reviewer has reviewed it, and @Reviewer reviews only after @Writer has drafted it.') => {
    const content = {
      planner: `Title: Atlas First Steps\n\n${handOff}`,
      writer: 'Draft title: Atlas First Steps \u2014 Sign in to begin.',
      reviewer: 'Reviewed: Atlas First Steps\n\nApproved.',
      publisher: 'Published: "Atlas First Steps"',
    }
    return order.map(agentId => ({ agentId, content: content[agentId] }))
  }
  const grade = list => Object.fromEntries(evaluate({
    observation: { output: { outcome: 'completed', response: list.at(-1).content, turns: [{ response: list.at(-1).content, replies: list }] } },
    experiment: { itemExpectedOutput: current().expectedOutput },
  }).scores.map(score => [score.name, score.value]))
  const right = ['planner', 'writer', 'reviewer', 'publisher']

  it('mentions only the planner and asks it for the reversed hand-off', () => {
    expect(current().input.prompt.match(/@\w+/g)).toEqual(['@Planner'])
    const planner = current().input.scenario.agents.find(agent => agent.id === 'planner')
    expect(planner.prompt.match(/@\w+/g)).toEqual(['@Publisher', '@Reviewer', '@Reviewer', '@Writer'])
  })

  it('passes the working order and rejects the written order', () => {
    expect(grade(replies(right))).toMatchObject({ task_correct: 1, tool_use_correct: 1 })
    expect(grade(replies(['planner', 'publisher', 'reviewer', 'writer'])).tool_use_correct).toBe(0)
  })

  it('fails when the planner did not hand off to all three, so the order was never tested', () => {
    expect(grade(replies(right, '@Writer please draft it.')).tool_use_correct).toBe(0)
  })
})
