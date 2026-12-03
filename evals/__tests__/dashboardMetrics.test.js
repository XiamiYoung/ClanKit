import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const M = require('../dashboard/metrics.js')

const scored = (id, value, extra = {}) => ({
  id, suite: 'golden-chat', critical: false, outcome: 'completed', graded: true, dimensions: ['task_correct'],
  scores: { task_correct: { value } }, input: `question ${id}`, output: '回答', durationMs: 1000, inputTokens: 100, outputTokens: 10, ...extra,
})
const run = (suite, startedAt, cases) => ({ suite, runName: `${suite}/${startedAt}`, startedAt, cases: cases.map(c => ({ ...c, suite })) })
const snapshot = (batch, downloadedAt, runs) => ({ batch, downloadedAt, runs })

describe('status', () => {
  it('passes only when every dimension scored 1 and the case was graded', () => {
    expect(M.status(scored('a', 1))).toBe('pass')
    expect(M.status(scored('a', 0))).toBe('fail')
    expect(M.status(scored('a', 0, { critical: true }))).toBe('critical')
    expect(M.status(scored('a', 1, { graded: false }))).toBe('fail')
    expect(M.status(scored('a', 1, { dimensions: ['task_correct', 'style_fit'] }))).toBe('fail')
    expect(M.status(scored('a', 1, { dimensions: [] }))).toBe('fail')
  })
})

describe('buildBatches', () => {
  it('merges snapshots oldest first, taking the newest run per suite and newest download per run', () => {
    const batches = M.buildBatches([
      snapshot('second', '3', [run('golden-chat', '2026-02-01', [scored('a', 1)])]),
      snapshot('first', '1', [run('golden-chat', '2026-01-01', [scored('a', 0)])]),
      snapshot('first', '2', [run('golden-chat', '2026-01-01', [scored('a', 1)]), run('golden-tools', '2026-01-02', [scored('t', 0)])]),
    ])
    expect(batches.map(b => [b.id, b.startedAt, b.cases.length])).toEqual([['first', '2026-01-01', 2], ['second', '2026-02-01', 1]])
    expect(M.status(batches[0].cases.find(c => c.id === 'a'))).toBe('pass')
  })
})

describe('describeCheck', () => {
  it('says in words what a check requires and where', () => {
    expect(M.describeCheck({ type: 'contains_all', values: ['A', 'B'] })).toBe('Reply contains all of: "A", "B"')
    expect(M.describeCheck({ type: 'fake_call_bodies', tool: 'task', bodies: [{ ticket: 'A' }, { ticket: 'B' }] })).toBe('task receives exactly one request for each set of body fields: {"ticket":"A"}, {"ticket":"B"}')
    expect(M.describeCheck({ type: 'tool_called', name: 'read', argsPattern: 'x', turn: 0 })).toBe('Calls read with arguments matching /x/ (turn 1)')
    expect(M.describeCheck({ type: 'contains_none', values: ['Z'], agent: 'reviewer', first: true })).toBe('Reply contains none of: "Z" (first reply of reviewer)')
    expect(M.describeCheck({ type: 'any_of', checks: [{ type: 'matches', pattern: 'a' }, { type: 'tool_not_called', name: 'w' }] })).toBe('Any of: Reply matches /a/ · Does not call w')
  })

  it('has words for every check the golden suites use', () => {
    const used = ['chat', 'tools', 'history', 'group', 'agentic'].flatMap(name => require(`../suites/golden/${name}/dataset.json`).items)
      .flatMap(item => Object.values(item.expectedOutput.checks || {}).flat())
    expect(used.map(check => M.describeCheck(check)).filter(text => text.startsWith('{') || text.includes('undefined'))).toEqual([])
  })

  it('shows an unknown check as written', () => {
    expect(M.describeCheck({ type: 'new_one', a: 1 })).toBe('{"type":"new_one","a":1}')
  })
})

describe('snapshot texts', () => {
  it('gives each case the text table of the snapshot it came from', () => {
    const [batch] = M.buildBatches([{ ...snapshot('b', '1', [run('golden-chat', '1', [scored('a', 1)])]), texts: ['hello'] }])
    expect(batch.cases[0].texts).toEqual(['hello'])
  })
})

describe('stats', () => {
  const [batch] = M.buildBatches([snapshot('b', '1', [
    run('golden-chat', '2026-01-01', [scored('a', 1, { durationMs: 1000 }), scored('b', 0, { critical: true, durationMs: 3000, inputTokens: null })]),
    run('golden-tools', '2026-01-01', [scored('t', 1, { durationMs: 8000 })]),
  ])])

  it('counts passes, suites, dimensions and medians, ignoring unknown numbers', () => {
    expect(M.stats(batch)).toEqual({
      metrics: {},
      total: 3, passed: 2, failed: 1, critical: 1, passRate: 2 / 3,
      duration: 3000, inputTokens: 100, outputTokens: 10,
      suites: { 'golden-chat': { passed: 1, total: 2, rate: 0.5 }, 'golden-tools': { passed: 1, total: 1, rate: 1 } },
      dimensions: { task_correct: { passed: 2, total: 3, rate: 2 / 3 } },
      calls: null, durationP95: 8000, tokens: 110, tokensP95: 110, totalTokens: null, incomplete: 0, fixedChars: null, cacheShare: null,
    })
  })

  it('adds input and output into one token figure, and counts cases that did not finish', () => {
    const [full] = M.buildBatches([snapshot('b', '1', [run('golden-chat', '1', [
      scored('a', 1), scored('b', 1, { inputTokens: 300, outputTokens: 30 }), scored('c', 0, { graded: false }), scored('d', 0, { outcome: 'timeout' }),
    ])])])
    expect(M.stats(full)).toMatchObject({ tokens: 110, totalTokens: 660, incomplete: 2 })
  })

  it('takes the 95th percentile as the nearest ranked value, ignoring unknown numbers', () => {
    const twenty = Array.from({ length: 20 }, (_, i) => (i + 1) * 10)
    expect(M.percentile([...twenty].reverse(), 95)).toBe(190)
    expect(M.percentile([...twenty, null], 95)).toBe(190)
    expect(M.percentile([7], 95)).toBe(7)
    expect(M.percentile([null], 95)).toBe(null)
  })

  it('takes the middle of an even count', () => {
    expect(M.median([4, 1, 3, 2])).toBe(2.5)
    expect(M.median([null])).toBe(null)
  })
})

describe('range and lists', () => {
  const batches = ['2026-01-01', '2026-01-20', '2026-01-25', '2026-02-01'].map(d => ({ id: d, startedAt: `${d}T00:00:00Z`, cases: [] }))

  it('keeps every batch inside the chosen interval, counted back from the newest one', () => {
    const shown = range => M.inRange(batches, range).map(b => b.id)
    expect(shown({ days: 7 })).toEqual(['2026-01-25', '2026-02-01'])
    expect(shown({ days: 30 })).toEqual(['2026-01-20', '2026-01-25', '2026-02-01'])
    expect(shown({ days: 0 }).length).toBe(4)
    const many = Array.from({ length: 40 }, (_, i) => ({ id: String(i), startedAt: '2026-01-01T00:00:00Z' }))
    expect(M.inRange(many, { days: 0 }).length).toBe(40)
  })

  it('takes a custom interval with either end open, by local calendar day', () => {
    const local = [1, 10, 20].map(d => ({ id: String(d), startedAt: new Date(2026, 0, d, 23, 30).toISOString() }))
    const shown = range => M.inRange(local, range).map(b => b.id)
    expect(shown({ from: '2026-01-10', to: '2026-01-10' })).toEqual(['10'])
    expect(shown({ from: '2026-01-02' })).toEqual(['10', '20'])
    expect(shown({ to: '2026-01-09' })).toEqual(['1'])
    expect(shown({ from: '2026-03-01' })).toEqual([])
  })

  it('filters by status, failed dimension, suite and text', () => {
    const cases = [scored('C01', 1), scored('C02', 0, { critical: true }), scored('T01', 0, { suite: 'golden-tools', output: '查股价' })]
    const ids = filter => M.filterCases(cases, filter).map(c => c.id)
    expect(ids({ status: 'fail' })).toEqual(['C02', 'T01'])
    expect(ids({ status: 'critical' })).toEqual(['C02'])
    expect(ids({ status: 'pass' })).toEqual(['C01'])
    expect(ids({ dimension: 'task_correct' })).toEqual(['C02', 'T01'])
    expect(ids({ suite: 'golden-tools' })).toEqual(['T01'])
    expect(ids({ query: '股价' })).toEqual(['T01'])
    expect(ids({ query: 'c0' })).toEqual(['C01', 'C02'])
  })

  it('shortens long page lists', () => {
    expect(M.pageList(1, 3)).toEqual([1, 2, 3])
    expect(M.pageList(1, 125)).toEqual([1, 2, 3, 4, 5, '…', 125])
    expect(M.pageList(60, 125)).toEqual([1, '…', 59, 60, 61, '…', 125])
    expect(M.pageList(125, 125)).toEqual([1, '…', 121, 122, 123, 124, 125])
  })

  it('spreads overlapping chart labels without leaving the plot', () => {
    expect(M.spreadLabels([10, 10, 80], 20, 0, 100)).toEqual([10, 30, 80])
    expect(M.spreadLabels([100, 95], 20, 0, 100)).toEqual([100, 80])
  })
})

describe('comparison', () => {
  const ids = selection => selection.map(s => `${s.id}:${s.slot}`)

  it('selects at most three experiments, never none, and keeps each color slot', () => {
    let selection = [{ id: 'a', slot: 0 }]
    for (const id of ['b', 'c', 'd']) selection = M.toggleSelection(selection, id)
    expect(ids(selection)).toEqual(['a:0', 'b:1', 'c:2'])
    selection = M.toggleSelection(selection, 'b')
    expect(ids(selection)).toEqual(['a:0', 'c:2'])
    expect(ids(M.toggleSelection(selection, 'd'))).toEqual(['a:0', 'c:2', 'd:1'])
    expect(ids(M.toggleSelection([{ id: 'a', slot: 0 }], 'a'))).toEqual(['a:0'])
  })

  const batches = [
    { id: 'one', cases: [scored('C01', 1), scored('C02', 0, { output: 'old answer' }), scored('C03', 0)] },
    { id: 'two', cases: [scored('C01', 0), scored('C02', 0), scored('C04', 1)] },
  ]
  const rows = M.compareCases(batches)

  it('lines cases up and marks the ones whose results differ', () => {
    expect(rows.map(r => [r.id, r.entries.map(e => (e ? M.status(e) : null)), r.changed])).toEqual([
      ['C01', ['pass', 'fail'], true],
      ['C02', ['fail', 'fail'], false],
      ['C03', ['fail', null], false],
      ['C04', [null, 'pass'], false],
    ])
  })

  it('notices a dimension that flipped while the case stayed failed', () => {
    const two = (task, style) => scored('C09', task, { dimensions: ['task_correct', 'style_fit'], scores: { task_correct: { value: task }, style_fit: { value: style } } })
    expect(M.compareCases([{ cases: [two(0, 1)] }, { cases: [two(1, 0)] }])[0].changed).toBe(true)
  })

  it('filters rows by what any selected experiment shows', () => {
    const found = filter => M.filterRows(rows, filter).map(r => r.id)
    expect(found({})).toEqual(['C01', 'C02', 'C03', 'C04'])
    expect(found({ diff: 'changed' })).toEqual(['C01'])
    expect(found({ diff: 'failing' })).toEqual(['C02', 'C03'])
    expect(found({ status: 'pass' })).toEqual(['C01', 'C04'])
    expect(found({ query: 'old answer' })).toEqual(['C02'])
    expect(found({ dimension: 'task_correct' })).toEqual(['C01', 'C02', 'C03'])
  })
})

describe('suiteList', () => {
  const batch = (...suites) => ({ cases: suites.map(suite => ({ suite })) })
  const listed = [{ id: 'golden-chat', name: 'Chat' }, { id: 'golden-tools', name: 'Tools' }, { id: 'golden-history', name: 'History' }]

  it('lists the categories found in the data, the suite listed ones first, new ones in order of appearance', () => {
    const list = M.suiteList([batch('golden-tools', 'golden-chat'), batch('voice-input'), batch('browsing', 'golden-chat')], listed)
    expect(list.map(s => s.name)).toEqual(['Chat', 'Tools', 'Voice input', 'Browsing'])
    expect(new Set(list.map(s => s.color)).size).toBe(4)
  })

  it('keeps a category color when another is missing, and dashes lines once colors repeat', () => {
    const [chat] = M.suiteList([batch('golden-chat')], listed)
    expect(M.suiteList([batch('golden-history')], listed)[0].color).not.toBe(chat.color)
    const many = M.suiteList([batch(...Array.from({ length: 10 }, (_, i) => `extra${i}`))])
    expect(many.map(s => s.dash)).toContain(true)
    expect(new Set(many.map(s => `${s.color}${s.dash}`)).size).toBe(10)
  })
})

describe('scorecard', () => {
  const item = (id, scores) => ({ id, suite: 's', dimensions: Object.keys(scores), scores: Object.fromEntries(Object.entries(scores).map(([k, value]) => [k, { value }])) })
  const dimensions = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]
  const first = { cases: [item('1', { a: 1, b: 1 }), item('2', { a: 0 })] }
  const second = { cases: [item('1', { a: 1, b: 0 }), item('2', { a: 1 })] }

  it('counts the pass rate and each dimension per experiment, measured against the first', () => {
    const rows = M.scorecard([first, second], dimensions)
    expect(rows.map(row => row.name)).toEqual(['Pass rate', 'A', 'B'])
    expect(rows[0].cells).toEqual([{ passed: 1, total: 2, rate: 0.5, delta: null }, { passed: 1, total: 2, rate: 0.5, delta: 0 }])
    expect(rows[1].cells[1]).toEqual({ passed: 2, total: 2, rate: 1, delta: 0.5 })
    expect(rows[2].cells[1]).toEqual({ passed: 0, total: 1, rate: 0, delta: -1 })
  })

  it('leaves a gap where an experiment did not score a dimension', () => {
    const rows = M.scorecard([{ cases: [item('1', { a: 1 })] }, first], dimensions)
    expect(rows[2].cells[0]).toBeNull()
    expect(rows[2].cells[1]).toMatchObject({ passed: 1, total: 1, delta: null })
  })
})

describe('context cost', () => {
  const item = (id, calls, systemChars, toolsChars, inputTokens, cacheReadTokens) => scored(id, 1, { inputTokens, efficiency: { calls, systemChars, toolsChars, cacheReadTokens } })
  const stats = cases => M.stats({ cases })

  it('takes the median fixed text per request and the share of input read from cache', () => {
    const now = stats([item('a', 2, 200, 400, 1000, 900), item('b', 1, 100, 100, 1000, 100), item('c', 4, 4000, 0, 2000, 0)])
    expect(now.fixedChars).toBe(300)
    expect(now.cacheShare).toBe(0.25)
  })

  it('is empty when the numbers are missing', () => {
    expect(stats([scored('a', 1)])).toMatchObject({ fixedChars: null, cacheShare: null })
    expect(stats([item('a', 1, 10, 10, 100, 50), item('b', 1, 10, 10, 100, null)]).cacheShare).toBeNull()
  })

  it('describes the saved-agent check', () => {
    expect(M.describeCheck({ type: 'agent_saved', name: 'Nora', promptPattern: 'translat' })).toBe('Saves exactly one new agent named Nora (prompt matching /translat/)')
  })
})

describe('categories and extra numbers', () => {
  const cases = [
    { id: 'q1', suite: 'local', group: 'rag', dimensions: ['d'], scores: { d: { value: 1 } }, metrics: { recall: 1 }, retrievalK: 3 },
    { id: 'q2', suite: 'local', group: 'refuse', dimensions: ['d'], scores: { d: { value: 0 } }, metrics: {} },
    { id: 'q3', suite: 'local', group: 'rag', dimensions: ['d'], scores: { d: { value: 1 } }, metrics: { recall: 0.5 }, retrievalK: 3 },
  ]

  it('counts by the category of a case, not by the dataset it ran from', () => {
    expect(M.stats({ cases }).suites).toEqual({ rag: { passed: 2, total: 2, rate: 1 }, refuse: { passed: 0, total: 1, rate: 0 } })
    expect(M.filterCases(cases, { suite: 'refuse' }).map(c => c.id)).toEqual(['q2'])
    expect(M.suiteList([{ cases }]).map(s => s.id)).toEqual(['rag', 'refuse'])
  })

  it('averages each extra number over the cases that have it', () => {
    expect(M.stats({ cases }).metrics).toEqual({ recall: 0.75 })
  })

  it('reports a retrieval measure taken at another depth', () => {
    const setup = { startedAt: '1', model: 'm', evaluatorVersion: 1, judgeVersions: {} }
    const at = k => ({ runs: [{ suite: 'local', ...setup, cases: cases.map(c => ({ ...c, fingerprint: 'a', retrievalK: c.retrievalK && k })) }] })
    expect(M.setupDifferences(at(3), at(5)).map(d => d.text)).toEqual(['retrieval measured on top 3 → top 5'])
  })
})

describe('comparability', () => {
  const setup = { model: 'm', provider: 'p', evaluatorVersion: 4, judgeVersions: { faithfulness: 1 } }
  const one = (id, value = 1, extra = {}) => scored(id, value, { fingerprint: 'a', ...extra })
  const make = (id, extra = {}, cases = [one('C01')]) => M.buildBatches([
    snapshot(id, id, [{ ...run('golden-chat', id, cases), ...setup, ...extra }]),
  ])[0]

  it('finds nothing to report between two runs with the same setup', () => {
    expect(M.setupDifferences(make('1'), make('2'))).toEqual([])
  })

  it('keeps the same cases comparable when only the model that answers or judges them differs', () => {
    expect(M.setupDifferences(make('1'), make('2', { model: 'n', provider: 'q', judgedBy: 'Other' }))).toEqual([])
  })

  it('names what changed, per suite', () => {
    const reasons = (extra, cases) => M.setupDifferences(make('1'), make('2', extra, cases)).map(d => [d.suite, d.text])
    expect(reasons({ evaluatorVersion: 5 })).toEqual([['golden-chat', 'code grader v4 → v5']])
    expect(reasons({ judgeVersions: { faithfulness: 2 } })).toEqual([['golden-chat', 'judge faithfulness v1 → v2']])
    expect(reasons({}, [one('C01', 1, { fingerprint: 'b' })])).toEqual([['golden-chat', '1 case definition changed']])
    expect(reasons({}, [one('C01'), one('C02')])).toEqual([['golden-chat', 'cases added or removed']])
  })

  it('treats a run without recorded setup as unknown, and ignores suites only one side ran', () => {
    expect(M.setupDifferences(make('1', { evaluatorVersion: undefined }), make('2'))[0].text).toBe('setup not recorded')
    const other = M.buildBatches([snapshot('3', '3', [{ ...run('golden-tools', '3', [one('T01')]), ...setup }])])[0]
    expect(M.setupDifferences(make('1'), other)).toEqual([])
  })

  it('lists dimensions that flipped, leaving out cases that were graded differently', () => {
    const many = (id, values, extra) => make(id, extra, values.map(([caseId, value, fingerprint = 'a']) => one(caseId, value, { fingerprint })))
    const before = many('1', [['C01', 1], ['C02', 0], ['C03', 1], ['C04', 1]])
    const after = [['C01', 0], ['C02', 1], ['C03', 0, 'changed'], ['C04', 1]]
    const result = M.changes(before, many('2', after, { model: 'n' }))
    expect(result.regressed.map(c => [c.id, c.dimensions])).toEqual([['C01', ['task_correct']]])
    expect(result.fixed.map(c => c.id)).toEqual(['C02'])
    expect(result.skipped).toBe(1)
    const regraded = M.changes(before, many('2', after, { evaluatorVersion: 5 }))
    expect([regraded.regressed.length, regraded.fixed.length, regraded.skipped]).toEqual([0, 0, 4])
  })

  it('lines up the known gap cases across experiments', () => {
    const gap = (id, value) => make(id, {}, [one('C01'), one('C02', value, { knownGap: 'G1' })])
    expect(M.gapRows([gap('1', 0), gap('2', 1), make('3')])).toEqual([{ key: 'golden-chat/C02', id: 'C02', suite: 'golden-chat', group: 'golden-chat', knownGap: 'G1', results: ['fail', 'pass', null] }])
  })

  it('takes the median number of model requests per case', () => {
    const calls = n => ({ efficiency: { calls: n } })
    expect(M.stats(make('1', {}, [one('C01', 1, calls(1)), one('C02', 1, calls(3)), one('C03')])).calls).toBe(2)
  })
})

describe('rerun batches', () => {
  const full = snapshot('full', '1', [
    { ...run('golden-chat', '2026-01-01', [scored('a', 0), scored('b', 1)]), gitCommit: 'old' },
    { ...run('golden-tools', '2026-01-01', [scored('t', 1)]), gitCommit: 'old' },
  ])
  const patch = {
    ...snapshot('full-rerun', '2', [{ ...run('golden-chat', '2026-01-05', [scored('a', 1, { rerun: { runs: 1, passed: 1 } })]), gitCommit: 'new' }]),
    base: 'full', texts: ['patched'],
  }

  it('show the base results with the rerun cases swapped in, leaving the base as it was', () => {
    const [base, merged] = M.buildBatches([patch, full])
    expect([base.id, merged.id]).toEqual(['full', 'full-rerun'])
    expect(M.stats(base)).toMatchObject({ total: 3, passed: 2 })
    expect(M.stats(merged)).toMatchObject({ total: 3, passed: 3 })
    expect(merged).toMatchObject({ base: 'full', reruns: 1, startedAt: '2026-01-05', gitCommit: 'new' })
    expect(merged.cases.find(c => c.id === 'a')).toMatchObject({ rerun: { runs: 1, passed: 1, gitCommit: 'new' }, texts: ['patched'] })
    expect(merged.cases.find(c => c.id === 'b').rerun).toBeUndefined()
  })

  it('can build on an earlier rerun batch, keeping the cases it swapped in', () => {
    const next = { ...snapshot('full-rerun2', '3', [{ ...run('golden-tools', '2026-01-06', [scored('t', 0, { rerun: { runs: 1, passed: 0 } })]), gitCommit: 'newer' }]), base: 'full-rerun' }
    const [, , last] = M.buildBatches([next, patch, full])
    expect(last).toMatchObject({ id: 'full-rerun2', base: 'full-rerun', reruns: 1, gitCommit: 'newer' })
    expect(M.stats(last)).toMatchObject({ total: 3, passed: 2 })
    expect(last.cases.find(c => c.id === 'a').rerun.gitCommit).toBe('new')
    expect(last.cases.find(c => c.id === 't').rerun.gitCommit).toBe('newer')
  })

  it('are left out when their base is missing', () => {
    expect(M.buildBatches([patch])).toEqual([])
    expect(M.buildBatches([{ ...patch, base: 'full-rerun' }])).toEqual([])
  })
})
