import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { ensureManagedEvaluation, readManagedScores } = require('../runner/managedEvaluation.cjs')

function api(evaluators = [], rules = []) {
  return {
    evaluators: {
      list: vi.fn(async () => ({ data: evaluators, meta: {} })),
      create: vi.fn(async body => ({ ...body, id: 'evaluator', version: 1 })),
      update: vi.fn(async (id, body) => ({ ...body, id, version: 4 })),
    },
    evaluationRules: { list: vi.fn(async () => ({ data: rules, meta: {} })), create: vi.fn(async body => ({ ...body, id: 'rule' })) },
    scores: { getMany: vi.fn() },
  }
}
const input = { suiteName: 'demo', datasetId: 'dataset', sourceCode: 'function evaluate() {}' }

describe('ensureManagedEvaluation', () => {
  it('creates a per-suite evaluator and a dataset-scoped rule', async () => {
    const client = api()
    const result = await ensureManagedEvaluation(client, input)
    expect(client.evaluators.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'ClanKit eval: demo', type: 'code', sourceCodeLanguage: 'TYPESCRIPT' }))
    expect(client.evaluationRules.create).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, sampling: 1, filter: expect.arrayContaining([
      { column: 'datasetId', type: 'stringOptions', operator: 'any of', value: ['dataset'] },
      { column: 'isExperimentItemRootSpan', type: 'boolean', operator: '=', value: true },
      { column: 'metadata', type: 'stringObject', key: 'evaluationMode', operator: '=', value: 'langfuse-managed' },
    ]) }))
    expect(result).toMatchObject({ evaluatorId: 'evaluator', ruleId: 'rule', evaluatorVersion: 1, sourceUpdated: false })
  })

  it('keeps the existing evaluator and rule and does not touch the code when it matches the repo', async () => {
    const first = api()
    await ensureManagedEvaluation(first, input)
    const evaluator = { ...first.evaluators.create.mock.calls[0][0], id: 'existing', version: 3 }
    const rule = { ...first.evaluationRules.create.mock.calls[0][0], id: 'rule', evaluatorAssignments: [{ evaluatorId: 'existing' }] }
    const next = api([evaluator], [rule])
    const result = await ensureManagedEvaluation(next, input)
    expect(next.evaluators.create).not.toHaveBeenCalled()
    expect(next.evaluators.update).not.toHaveBeenCalled()
    expect(next.evaluationRules.create).not.toHaveBeenCalled()
    expect(result).toMatchObject({ evaluatorVersion: 3, sourceUpdated: false })
  })

  it('replaces a stale stored copy with the repo code (a new version), keeping the same evaluator and rule', async () => {
    const first = api()
    await ensureManagedEvaluation(first, input)
    const stale = { ...first.evaluators.create.mock.calls[0][0], id: 'existing', version: 1, sourceCode: 'old rules' }
    const rule = { ...first.evaluationRules.create.mock.calls[0][0], id: 'rule', evaluatorAssignments: [{ evaluatorId: 'existing' }] }
    const next = api([stale], [rule])
    const result = await ensureManagedEvaluation(next, input)
    expect(next.evaluators.update).toHaveBeenCalledWith('existing', { type: 'code', sourceCode: input.sourceCode, sourceCodeLanguage: 'TYPESCRIPT' })
    expect(next.evaluators.create).not.toHaveBeenCalled()
    expect(next.evaluationRules.create).not.toHaveBeenCalled()
    expect(result).toMatchObject({ evaluatorId: 'existing', evaluatorVersion: 4, sourceUpdated: true })
  })

  it('keeps the version when the grader files only moved', async () => {
    const bundled = (folder, rule) => `  // ${folder}/evaluator.cjs\n  var require_evaluator = __commonJS({\n    "${folder}/evaluator.cjs"(exports, module) {\n      ${rule}\n  // ${folder}/suite-evaluator-entry.cjs`
    const stored = { ...api().evaluators, id: 'existing', name: 'ClanKit eval: demo', type: 'code', sourceCodeLanguage: 'TYPESCRIPT', version: 3, sourceCode: bundled('evals/suites/old', 'a()') }
    const moved = api([stored])
    expect(await ensureManagedEvaluation(moved, { ...input, sourceCode: bundled('evals/suites/set/new', 'a()') })).toMatchObject({ evaluatorVersion: 3, sourceUpdated: false })
    const changed = api([stored])
    expect(await ensureManagedEvaluation(changed, { ...input, sourceCode: bundled('evals/suites/set/new', 'b()') })).toMatchObject({ sourceUpdated: true })
  })

  it('does not share evaluators between suites', async () => {
    const first = api()
    await ensureManagedEvaluation(first, input)
    const evaluator = { ...first.evaluators.create.mock.calls[0][0], id: 'demo-eval' }
    const other = api([evaluator])
    await ensureManagedEvaluation(other, { ...input, suiteName: 'other' })
    expect(other.evaluators.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'ClanKit eval: other' }))
  })

  it('follows the server cursor beyond the first page', async () => {
    const first = api()
    await ensureManagedEvaluation(first, input)
    const evaluator = { ...first.evaluators.create.mock.calls[0][0], id: 'found', version: 4 }
    const rule = { ...first.evaluationRules.create.mock.calls[0][0], id: 'rule', evaluatorAssignments: [{ evaluatorId: 'found' }] }
    const client = api()
    client.evaluators.list.mockResolvedValueOnce({ data: [], meta: { cursor: 'next' } }).mockResolvedValueOnce({ data: [evaluator], meta: {} })
    client.evaluationRules.list.mockResolvedValueOnce({ data: [], meta: { cursor: 'next' } }).mockResolvedValueOnce({ data: [rule], meta: {} })
    expect(await ensureManagedEvaluation(client, input)).toMatchObject({ evaluatorId: 'found', evaluatorVersion: 4 })
    expect(client.evaluators.create).not.toHaveBeenCalled()
  })
})

describe('readManagedScores', () => {
  const names = ['a', 'b']
  const score = (name, extra = {}) => ({ name, value: 1, source: 'EVAL', subject: { kind: 'observation', id: 'root' }, ...extra })
  const read = client => readManagedScores(client, { traceId: 't', observationId: 'root', scoreNames: names })

  it('returns the declared scores once they all exist', async () => {
    const client = api()
    const scores = names.map(name => score(name))
    client.scores.getMany.mockResolvedValue({ data: scores })
    expect(await read(client)).toEqual(scores)
  })

  it('waits (throws) while a score is missing or duplicated', async () => {
    const client = api()
    client.scores.getMany.mockResolvedValue({ data: [score('a')] })
    await expect(read(client)).rejects.toThrow(/Waiting.*b/)
    client.scores.getMany.mockResolvedValue({ data: [score('a'), score('a'), score('b')] })
    await expect(read(client)).rejects.toThrow(/Waiting.*a/)
  })

  it('accepts optional scores when present and when absent, but not duplicated', async () => {
    const client = api()
    const readOptional = () => readManagedScores(client, { traceId: 't', observationId: 'root', scoreNames: names, optionalScoreNames: ['opt'] })
    client.scores.getMany.mockResolvedValue({ data: names.map(name => score(name)) })
    expect(await readOptional()).toHaveLength(2)
    client.scores.getMany.mockResolvedValue({ data: [...names, 'opt', 'unlisted'].map(name => score(name)) })
    expect((await readOptional()).map(item => item.name)).toEqual(['a', 'b', 'opt'])
    client.scores.getMany.mockResolvedValue({ data: [...names, 'opt', 'opt'].map(name => score(name)) })
    await expect(readOptional()).rejects.toThrow(/Duplicate.*opt/)
  })

  it('refuses scores not produced by the managed evaluator, and surfaces eval_valid=0', async () => {
    const client = api()
    client.scores.getMany.mockResolvedValue({ data: names.map(name => score(name, { source: 'API' })) })
    await expect(read(client)).rejects.toThrow(/EVAL/)
    client.scores.getMany.mockResolvedValue({ data: [score('eval_valid', { value: 0, comment: 'bad evidence' })] })
    await expect(read(client)).rejects.toThrow(/bad evidence/)
  })
  describe('LLM judge scores (their own evaluator and rule)', () => {
    const judges = [{ key: 'decision', scoreName: 'judge-decision', evaluatorId: 'judge-eval' }]
    const judgeMeta = { evaluator_id: 'judge-eval', evaluation_rule_id: 'judge-rule' }
    const readWithJudges = client => readManagedScores(client, {
      traceId: 't', observationId: 'root', scoreNames: names, evaluatorId: 'code-eval', ruleId: 'code-rule', judges, judgeRuleId: 'judge-rule',
    })
    const codeScores = () => names.map(name => score(name, { metadata: { evaluator_id: 'code-eval', evaluation_rule_id: 'code-rule' } }))

    it('accepts judge scores that come from the judge evaluator and the judge rule, not the code rule', async () => {
      const client = api()
      const judged = score('judge-decision', { value: 'ESCALATE', metadata: judgeMeta })
      client.scores.getMany.mockResolvedValue({ data: [...codeScores(), judged] })
      expect(await readWithJudges(client)).toEqual(expect.arrayContaining([judged]))
    })

    it('waits while the judge score is missing and refuses one from a different rule', async () => {
      const client = api()
      client.scores.getMany.mockResolvedValue({ data: codeScores() })
      await expect(readWithJudges(client)).rejects.toThrow(/judge-decision/)
      client.scores.getMany.mockResolvedValue({ data: [...codeScores(), score('judge-decision', { metadata: { ...judgeMeta, evaluation_rule_id: 'code-rule' } })] })
      await expect(readWithJudges(client)).rejects.toThrow(/Judge scores must originate/)
    })
  })
})
