import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs'
import os from 'os'
import path from 'path'

const require = createRequire(import.meta.url)
const { itemFingerprint } = require('../golden/history.cjs')
const { redactPaths, findSecrets, buildCase, selectRecords, writeSnapshot, runSetup, createStore, matchDatasetItem, selectRerunRecords, rerunProblem, mergeAttempts, readSnapshots } = require('../dashboard/snapshot.cjs')

const item = {
  id: 'C01', outcome: 'completed', graded: true, critical: true, holdout: false, knownGap: 'P2',
  dimensions: ['task_correct'], scores: { task_correct: 1 }, traceUrl: 'http://localhost:3000/trace/abc',
  efficiency: { calls: 1, inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, durationMs: 900 },
}
const root = {
  id: 'root', name: 'experiment-item-run', type: 'SPAN', startTime: '2026-01-01T00:00:00.000Z', endTime: '2026-01-01T00:00:03.000Z',
  input: JSON.stringify({ itemId: 'C01', prompt: '列出订单', scenario: { history: [{ role: 'user', content: '之前的话' }] } }),
  output: { judgeReply: '结果在 C:\\Users\\someone\\AppData\\work\\a.txt', durationMs: 2500, efficiency: { inputTokens: 100, outputTokens: 20 } },
}
const generation = {
  id: 'g', name: 'llm.request', type: 'GENERATION', startTime: '2026-01-01T00:00:01.000Z', endTime: '2026-01-01T00:00:02.000Z',
  usageDetails: { input: 100, output: 20 }, input: 'SYSTEM PROMPT', output: 'x',
}

describe('redactPaths', () => {
  it('hides the user folder in Windows, JSON-escaped, WSL and Unix paths', () => {
    expect(redactPaths('C:\\Users\\bob\\a')).toBe('<home>\\a')
    expect(redactPaths('C:\\\\Users\\\\bob\\\\a')).toBe('<home>\\\\a')
    expect(redactPaths('c:/Users/bob/a')).toBe('<home>/a')
    expect(redactPaths('/mnt/c/Users/bob/a /home/bob/b')).toBe('<home>/a <home>/b')
  })
})

describe('findSecrets', () => {
  it('reports configured secrets and key-shaped strings without echoing them', () => {
    expect(findSecrets('abc my-secret-value-123 def', ['my-secret-value-123'])).toEqual(['configured secret #1'])
    expect(findSecrets('sk-lf-0123456789abcdef0123', [])).toEqual(['API-key-shaped text'])
    expect(findSecrets('task-list and sk-short', [])).toEqual([])
  })
})

describe('buildCase', () => {
  const built = buildCase({
    suite: 'golden-chat', item, observations: [generation, root],
    scores: [
      { name: 'task_correct', value: 0, comment: 'old', timestamp: '2026-01-01T00:00:00Z', observationId: 'root' },
      { name: 'task_correct', value: 1, comment: 'ok', timestamp: '2026-01-02T00:00:00Z', subject: { kind: 'observation', id: 'root' } },
      { name: 'other', value: 1, observationId: 'g' },
    ],
  })

  it('takes content, timing and the latest root scores from the trace', () => {
    expect(built).toMatchObject({
      id: 'C01', suite: 'golden-chat', critical: true, knownGap: 'P2', dimensions: ['task_correct'],
      input: '列出订单', history: [{ role: 'user', content: '之前的话' }],
      durationMs: 2500, inputTokens: 100, outputTokens: 20,
      scores: { task_correct: { value: 1, comment: 'ok' } },
    })
    expect(built.scores.other).toBeUndefined()
  })

  it('keeps what is needed to tell whether two runs can be compared, and how the context was built', () => {
    const full = { ...item, fingerprint: 'abc', efficiency: { ...item.efficiency, systemChars: 10, toolsChars: 4 } }
    const output = { ...root.output, requestIssues: ['request 1 has no conversation messages'] }
    expect(buildCase({ suite: 's', item: full, observations: [{ ...root, output }], scores: [] })).toMatchObject({
      fingerprint: 'abc', requestIssues: ['request 1 has no conversation messages'],
      efficiency: { calls: 1, cacheReadTokens: 5, systemChars: 10, toolsChars: 4 },
    })
  })

  it('redacts local paths', () => {
    expect(built.output).toBe('结果在 <home>\\AppData\\work\\a.txt')
  })

  it('joins several user turns and refuses a trace without a root', () => {
    const turns = { ...root, input: { prompt: 'p', scenario: { userTurns: ['one', { compact: true }, { text: 'two' }] } } }
    expect(buildCase({ suite: 's', item, observations: [turns], scores: [] }).input).toBe('one\n\n[compact]\n\ntwo')
    expect(() => buildCase({ suite: 's', item, observations: [generation], scores: [] })).toThrow(/C01/)
  })
})

describe('trace contents', () => {
  const long = 'x'.repeat(30000)
  const system = { role: 'system', content: `${long} C:/Users/bob/work` }
  const tools = [{ type: 'function', function: { name: 'read_file', description: 'Reads', parameters: {} } }]
  const request = (id, startTime, messages, output) => ({
    id, name: 'llm.request', type: 'GENERATION', parentObservationId: 'agent', startTime, endTime: startTime, model: 'm', usageDetails: { input: 5, output: 1 },
    metadata: { attempt: 1, 'resourceAttributes.process.owner': 'someone', 'resourceAttributes.host.name': 'PC', 'scope.name': 'sdk' },
    input: JSON.stringify({ model: 'm', max_tokens: 10, messages, tools }), output: JSON.stringify(output),
  })
  const call = { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"C:/Users/bob/a"}' } }
  const observations = [
    request('g2', '2026-01-01T00:00:02.000Z', [system, { role: 'user', content: 'hi' }, { role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: 'c1', content: '17' }], { role: 'assistant', content: 'done', finish_reason: 'stop' }),
    { ...root, sessionId: 'eval:run', input: { prompt: 'hi', scenario: { history: [{ role: 'user', content: 'earlier' }], filler: { turns: 3 } } }, output: { response: 'done', turns: [{ user: 'hi', replies: [{ agentId: 'helper', content: 'done' }] }], events: [
      { turn: 0, type: 'tool_call', agentId: 'helper', name: 'read_file', input: { path: 'a' } }, { turn: 0, type: 'tool_result', agentId: 'helper', name: 'read_file', result: '17' },
    ] } },
    { id: 'agent', name: 'agent.run', type: 'AGENT', parentObservationId: 'root', startTime: '2026-01-01T00:00:00.500Z', endTime: '2026-01-01T00:00:02.500Z', output: 'done' },
    request('g1', '2026-01-01T00:00:01.000Z', [system, { role: 'user', content: 'hi' }], { role: 'assistant', content: null, tool_calls: [call], finish_reason: 'tool_calls' }),
  ]
  const store = createStore()
  const built = buildCase({ suite: 's', item, observations, scores: [] }, store)
  const text = ref => store.texts[ref]

  it('keeps every observation in time order under its parent, root first', () => {
    expect(built.trace.map(n => [n.name, n.parent])).toEqual([['experiment-item-run', null], ['agent.run', 0], ['llm.request', 1], ['llm.request', 1]])
    expect(built.sessionId).toBe('eval:run')
    expect(text(built.trace[1].output)).toBe('done')
  })

  it('keeps each request in full: messages, tool calls, tool definitions, parameters and reply', () => {
    const [, , first, second] = built.trace
    expect(text(first.messages[0].content)).toBe(`${long} <home>/work`)
    expect(second.messages.map(m => m.role)).toEqual(['system', 'user', 'assistant', 'tool'])
    expect(text(second.messages[2].toolCalls[0].arguments)).toContain('<home>/a')
    expect(second.messages[3].toolCallId).toBe('c1')
    expect(first.tools.map(tool => tool.name)).toEqual(['read_file'])
    expect(text(first.tools[0].definition)).toContain('Reads')
    expect(JSON.parse(text(first.params))).toEqual({ model: 'm', max_tokens: 10 })
    expect(first.reply.finishReason).toBe('tool_calls')
    expect(text(second.reply.content)).toBe('done')
    expect(first).toMatchObject({ model: 'm', inputTokens: 5, outputTokens: 1 })
  })

  it('stores a repeated text once', () => {
    const [, , first, second] = built.trace
    expect(second.messages[0].content).toBe(first.messages[0].content)
    expect(second.tools[0].definition).toBe(first.tools[0].definition)
    expect(new Set(store.texts).size).toBe(store.texts.length)
  })

  it('leaves out machine details from the metadata', () => {
    expect(JSON.parse(text(built.trace[2].metadata))).toEqual({ attempt: 1 })
    expect(JSON.stringify(store.texts)).not.toMatch(/someone|resourceAttributes/)
  })

  it('rebuilds the conversation: earlier messages, then each turn with its tool calls and replies', () => {
    expect(built.conversation.map(m => [m.role, m.name || '', text(m.content)])).toEqual([
      ['user', '', 'earlier'],
      ['note', '', 'Generated filler messages followed here to lengthen the chat: {"turns":3}'],
      ['user', '', 'hi'],
      ['tool_call', 'helper · read_file', '{\n  "path": "a"\n}'],
      ['tool_result', 'helper · read_file', '17'],
      ['assistant', 'helper', 'done'],
    ])
  })
})

describe('expected output', () => {
  const dataset = { id: 'a', input: { prompt: 'q' }, metadata: { judge_faithfulness: 'yes', judge_style_fit: 'yes', judge_task_correct: 'no' }, expectedOutput: {
    checks: { task_correct: [{ type: 'contains_all', values: ['C:/Users/bob/x'] }] }, criteria: { style_fit: 'Reads as one line.' },
  } }

  it('keeps the checks of the case, with the criterion or judge instructions of each judged dimension', () => {
    const { expected } = buildCase({ suite: 's', item, observations: [root], scores: [], dataset, rubrics: { faithfulness: 'No unsupported claim.' } })
    expect(expected).toEqual([
      { dimension: 'task_correct', checks: [{ type: 'contains_all', values: ['<home>/x'] }] },
      { dimension: 'style_fit', checks: [], criterion: 'Reads as one line.' },
      { dimension: 'faithfulness', checks: [], rubric: 'No unsupported claim.' },
    ])
  })

  it('has none when the dataset item of the run is not known', () => {
    expect(buildCase({ suite: 's', item, observations: [root], scores: [] }).expected).toBeUndefined()
  })

  it('takes the dataset item the run actually used, by fingerprint', () => {
    const committed = { ...dataset, input: { prompt: 'old' } }
    const sources = [[committed], [dataset]]
    expect(matchDatasetItem({ id: 'a', fingerprint: itemFingerprint(dataset) }, sources)).toBe(dataset)
    expect(matchDatasetItem({ id: 'a' }, sources)).toBe(committed)
    expect(matchDatasetItem({ id: 'a', fingerprint: 'gone' }, sources)).toBeUndefined()
  })
})

describe('a suite with its own scoring', () => {
  const generation = (id, input, output) => ({ id, name: 'llm.request', type: 'GENERATION', startTime: '2026-01-01T00:00:01.000Z', endTime: '2026-01-01T00:00:02.000Z', usageDetails: { input, output } })
  const observations = [
    { ...root, input: { prompt: 'first', history: [{ role: 'user', content: 'before' }] }, output: { response: 'b', turns: [{ user: 'first', response: 'a' }, { user: 'second', response: 'b' }] } },
    generation('g1', 10, 1), generation('g2', 20, 2),
  ]
  const scores = [{ name: 'LLM judge: x', value: 0, stringValue: 'REFUSE', timestamp: '1', observationId: root.id }]
  const plain = { id: item.id, outcome: 'completed', dimensions: [] }

  it('reads turns, earlier messages and token use when the run recorded no scenario or totals', () => {
    const built = buildCase({ suite: 's', item: plain, observations, scores })
    expect(built.input).toBe('first\n\nsecond')
    expect(built.history).toEqual([{ role: 'user', content: 'before' }])
    expect([built.inputTokens, built.outputTokens]).toEqual([30, 3])
  })

  it('keeps the label of a category score, wherever Langfuse puts it', () => {
    const read = score => buildCase({ suite: 's', item: plain, observations, scores: [{ name: 'j', timestamp: '1', observationId: root.id, ...score }] }).scores.j.label
    expect([read({ value: 'REFUSE' }), read({ value: 0, stringValue: 'ANSWER' }), read({ value: 1 })]).toEqual(['REFUSE', 'ANSWER', undefined])
  })

  it('lets the suite decide dimensions and scores from what was recorded', () => {
    const adapt = ({ scores: raw }) => ({ group: 'g', dimensions: ['decision'], scores: { decision: { value: raw['LLM judge: x'].label === 'REFUSE' ? 1 : 0 } } })
    const built = buildCase({ suite: 's', item: plain, observations, scores, adapt })
    expect(built).toMatchObject({ group: 'g', dimensions: ['decision'], scores: { decision: { value: 1 } } })
  })
})

describe('selectRecords', () => {
  const record = (suite, startedAt, extra = {}) => ({ suite, startedAt, full: true, versions: { batch: 'b' }, ...extra })
  it('keeps the latest full record of each of the suite categories in a batch', () => {
    const records = [record('golden-chat', '1'), record('golden-chat', '2'), record('golden-tools', '1', { full: false }), record('another-suite', '1')]
    const categories = ['golden-chat', 'golden-tools']
    expect(selectRecords(records, 'b', categories).map(r => `${r.suite}@${r.startedAt}`)).toEqual(['golden-chat@2'])
    expect(() => selectRecords(records, 'none', categories)).toThrow(/none/)
  })
})

describe('runSetup', () => {
  it('copies the scoring setup of a history record', () => {
    const record = { datasetVersion: 2, versions: { provider: 'p', evaluatorVersion: 4, judgeVersions: { faithfulness: 1 }, batch: 'b' } }
    expect(runSetup(record)).toEqual({ datasetVersion: 2, provider: 'p', evaluatorVersion: 4, judgeVersions: { faithfulness: 1 } })
  })
})

describe('writeSnapshot', () => {
  it('adds a new file each time and never overwrites', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-'))
    const snapshot = { batch: 'b', downloadedAt: '2026-01-01T00:00:00.000Z', runs: [] }
    const first = writeSnapshot(snapshot, directory)
    expect(() => writeSnapshot(snapshot, directory)).toThrow(/EEXIST/)
    writeSnapshot({ ...snapshot, downloadedAt: '2026-01-02T00:00:00.000Z' }, directory)
    expect(fs.readdirSync(directory)).toEqual([path.basename(first), '2026-01-02T00-00-00-000Z-b.js'])
    const window = {}
    new Function('window', fs.readFileSync(first, 'utf8'))(window)
    expect(window.EVAL_SNAPSHOTS).toEqual([snapshot])
    fs.rmSync(directory, { recursive: true })
  })
})

describe('rerun downloads', () => {
  const versions = { batch: 'b', provider: 'p', model: 'm', judgeVersions: { j: '1' }, gitCommit: 'c1' }
  const record = (startedAt, extra = {}) => ({ suite: 'golden-chat', startedAt, full: false, datasetVersion: 3, versions, ...extra })
  const base = { model: 'm', provider: 'p', judgeVersions: { j: '1' }, datasetVersion: 3 }

  it('take every record of the batch, partial ones included', () => {
    const records = [record('2'), record('1'), record('1', { suite: 'another-suite' }), record('3', { versions: { ...versions, batch: 'x' } })]
    expect(selectRerunRecords(records, 'b', ['golden-chat']).map(r => r.startedAt)).toEqual(['1', '2'])
    expect(() => selectRerunRecords(records, 'none', ['golden-chat'])).toThrow(/none/)
  })

  it('refuse another answering model, judge or dataset version', () => {
    expect(rerunProblem(record('1'), base)).toBeNull()
    expect(rerunProblem(record('1', { versions: { ...versions, model: 'other' } }), base)).toMatch(/model/)
    expect(rerunProblem(record('1', { versions: { ...versions, judgeVersions: { j: '2' } } }), base)).toMatch(/judge/)
    expect(rerunProblem(record('1', { datasetVersion: 4 }), base)).toMatch(/dataset/)
    expect(rerunProblem(record('1'), undefined)).toMatch(/base/)
  })

  it('keep one row per case and count it as failed when any attempt failed', () => {
    const attempt = (id, value, output) => ({ id, graded: true, critical: false, dimensions: ['task_correct'], scores: { task_correct: { value } }, output })
    const merged = mergeAttempts([attempt('a', 1, 'first'), attempt('b', 1, 'b'), attempt('a', 0, 'second'), attempt('a', 1, 'third')])
    expect(merged.map(c => [c.id, c.output, c.rerun])).toEqual([['a', 'second', { runs: 3, passed: 2 }], ['b', 'b', { runs: 1, passed: 1 }]])
  })

  it('read back the snapshots that were written', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'snapshots-'))
    writeSnapshot({ batch: 'b', downloadedAt: '2026-01-01T00:00:00.000Z', runs: [] }, directory)
    expect(readSnapshots(directory)).toEqual([{ batch: 'b', downloadedAt: '2026-01-01T00:00:00.000Z', runs: [] }])
  })
})
