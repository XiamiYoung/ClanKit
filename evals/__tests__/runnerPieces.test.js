import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { inspectTrace, waitForTraceAndScores } = require('../runner/verify.cjs')
const { snapshotWorkspace } = require('../runner/agentWorker.cjs')
const { parseArgs, drainScores, modelCallsOptional } = require('../runner/run.cjs')
const { failedReport } = require('../runner/runnerUtils.cjs')
const { loadSuite } = require('../runner/suite.cjs')

describe('inspectTrace', () => {
  const root = { id: 'r', name: 'experiment-item-run', type: 'SPAN' }
  const agent = { id: 'a', type: 'AGENT', parentObservationId: 'r' }
  const generation = { id: 'g', type: 'GENERATION', parentObservationId: 'a', usageDetails: { input: 10, output: 5 } }
  const tool = { id: 't', type: 'TOOL', parentObservationId: 'a' }

  it('accepts root -> agent -> generation/tool and sums token usage', () => {
    expect(inspectTrace([root, agent, generation, tool])).toMatchObject({
      rootObservationId: 'r', agentRuns: 1, generationCount: 1, toolCount: 1, inputTokens: 10, outputTokens: 5,
    })
  })

  it('waits (throws) while the tree is incomplete or mis-parented', () => {
    expect(() => inspectTrace([agent, generation])).toThrow(/root/)
    expect(() => inspectTrace([root])).toThrow(/AGENT/)
    expect(() => inspectTrace([root, agent])).toThrow(/model call/)
    expect(() => inspectTrace([root, { ...agent, parentObservationId: 'x' }, generation])).toThrow(/not attached to the experiment root/)
    expect(() => inspectTrace([root, agent, { ...generation, parentObservationId: 'x' }])).toThrow(/not attached to an agent/)
  })

  it('accepts a sub-agent run nested under the agent, counting only top-level runs', () => {
    const sub = { id: 's', type: 'AGENT', parentObservationId: 'a' }
    const subGeneration = { ...generation, id: 'g2', parentObservationId: 's' }
    expect(inspectTrace([root, agent, sub, generation, subGeneration])).toMatchObject({ agentRuns: 1, generationCount: 2 })
    expect(() => inspectTrace([root, agent, { ...sub, parentObservationId: 'x' }, generation])).toThrow(/not attached to the experiment root/)
  })

  it('reports unknown token usage as null instead of guessing', () => {
    expect(inspectTrace([root, agent, { ...generation, usageDetails: {} }])).toMatchObject({ inputTokens: null, outputTokens: null })
  })

  it('allows an explicitly model-free or failed run without inventing a model call', () => {
    expect(inspectTrace([root], { modelOptional: true })).toMatchObject({ agentRuns: 0, generationCount: 0, inputTokens: 0, outputTokens: 0 })
    expect(() => inspectTrace([root, { ...agent, parentObservationId: 'x' }], { modelOptional: true })).toThrow(/not attached/)
    expect(() => inspectTrace([root, generation], { modelOptional: true })).toThrow(/not attached/)
  })

  it('reads every page of a long trace before looking for its root', async () => {
    const pages = { first: { data: [agent, generation], meta: { cursor: 'second' } }, second: { data: [root], meta: {} } }
    const client = { api: {
      observations: { getMany: async ({ cursor }) => pages[cursor || 'first'] },
      scores: { getMany: async () => ({ data: [{ name: 'run_completed', value: 1, observationId: 'r', source: 'EVAL' }] }) },
    } }
    const result = await waitForTraceAndScores(client, { traceId: 'trace', startedAt: new Date(), scoreNames: ['run_completed'], managed: {}, attempts: 1 })
    expect(result.trace).toMatchObject({ rootObservationId: 'r', generationCount: 1 })
  })

  it('reads scores for a root-only trace without waiting for a generation', async () => {
    const client = { api: {
      observations: { getMany: async () => ({ data: [root] }) },
      scores: { getMany: async () => ({ data: [{ name: 'run_completed', value: 0, observationId: 'r', source: 'EVAL' }] }) },
    } }
    const result = await waitForTraceAndScores(client, { traceId: 'trace', startedAt: new Date(), scoreNames: ['run_completed'], managed: {}, modelOptional: true, attempts: 1 })
    expect(result.trace.generationCount).toBe(0)
    expect(result.scores[0].value).toBe(0)
  })
})

describe('drainScores', () => {
  it('also sends a score queued while an earlier batch was still uploading', async () => {
    // Like the Langfuse client: flush() hands back the upload already running, which does not include newer scores.
    const queue = ['first']
    const sent = []
    let running = null
    const upload = async () => { const batch = queue.splice(0); await new Promise(resolve => setTimeout(resolve, 5)); sent.push(...batch); running = null }
    const client = { score: { flush: () => running ?? (running = upload()) } }
    client.score.flush()
    queue.push('last')
    await drainScores(client)
    expect(sent).toEqual(['first', 'last'])
  })
})

describe('modelCallsOptional', () => {
  const completed = { outcome: 'completed' }
  it('requires model calls only where the trace records them', () => {
    expect(modelCallsOptional(completed, { metadata: {} })).toBe(false)
    expect(modelCallsOptional({ outcome: 'error' }, { metadata: {} })).toBe(true)
    const aidoc = loadSuite('golden-entrypoints').dataset.items.find(item => item.id === 'E03')
    expect(modelCallsOptional(completed, aidoc)).toBe(true)
  })
})

describe('snapshotWorkspace', () => {
  it('collects nested text files with forward-slash keys', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-snap-'))
    try {
      fs.mkdirSync(path.join(dir, 'nested'))
      fs.writeFileSync(path.join(dir, 'a.txt'), 'A')
      fs.writeFileSync(path.join(dir, 'nested', 'b.txt'), 'B')
      expect(snapshotWorkspace(dir)).toEqual({ 'a.txt': 'A', 'nested/b.txt': 'B' })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('run.cjs arguments', () => {
  it('parses the suite name and options', () => {
    expect(parseArgs(['hello', '--provider', 'p', '--model', 'm'])).toMatchObject({ suite: 'hello', provider: 'p', model: 'm' })
    expect(parseArgs(['hello', '--worker', 'item-1', '--run-dir', '/tmp/x'])).toMatchObject({ worker: 'item-1', 'run-dir': '/tmp/x' })
  })

  it('rejects missing suites, missing values and unknown flags', () => {
    expect(() => parseArgs([])).toThrow(/Usage/)
    expect(() => parseArgs(['hello', '--model'])).toThrow(/needs a value/)
    expect(() => parseArgs(['hello', '--bogus'])).toThrow(/Unknown argument/)
  })
})

describe('pickModel', () => {
  const { pickModel } = require('../runner/run.cjs')
  const config = {
    defaultProvider: 'main',
    utilityModel: { provider: 'main', model: 'some-utility-model' },
    providers: [{ id: 'main', type: 'qwen', model: 'provider-model', apiKey: 'k', baseURL: 'https://example.invalid' }],
  }

  it('uses a named provider with its own model, not the utility model', () => {
    expect(pickModel(config, { provider: 'main' })).toMatchObject({ provider: { id: 'main' }, model: 'provider-model' })
  })

  it('lets --model override the default', () => {
    expect(pickModel(config, { provider: 'main', model: 'explicit' }).model).toBe('explicit')
  })
})

describe('buildSessionId', () => {
  const { buildSessionId } = require('../runner/run.cjs')

  it('groups one experiment run into one session id', () => {
    expect(buildSessionId('hello', 'hello/2026-11-17T01:00:00.000Z')).toBe('eval:hello/2026-11-17T01:00:00.000Z')
  })

  it('never exceeds the 200 character Langfuse limit', () => {
    expect(buildSessionId('x', 'y'.repeat(500)).length).toBe(200)
  })
})

describe('confirmIdentity', () => {
  const { confirmIdentity } = require('../runner/verify.cjs')
  const args = { traceId: 't', sessionId: 's', userId: 'u', startedAt: new Date().toISOString(), intervalMs: 0 }

  it('filters the trace by session id AND user id and reports success on a hit', async () => {
    const getMany = async params => ({ data: params.sessionId === 's' && params.userId === 'u' ? [{ id: 'o' }] : [] })
    const client = { api: { observations: { getMany } } }
    expect(await confirmIdentity(client, args)).toBe(true)
  })

  it('reports false after the retries when Langfuse never returns a match', async () => {
    const client = { api: { observations: { getMany: async () => ({ data: [] }) } } }
    expect(await confirmIdentity(client, { ...args, attempts: 2 })).toBe(false)
  })
})

describe('eval user id', () => {
  it('is a fixed generic id', () => {
    expect(require('../runner/run.cjs').EVAL_USER_ID).toBe('clankit-eval')
  })
})

describe('run.cjs --items flag', () => {
  it('parses a comma separated item list', () => {
    expect(parseArgs(['support', '--items', 'q01,q16'])).toMatchObject({ suite: 'support', items: 'q01,q16' })
  })

  it('parses the internal --prepare flag (shared setup, built once per run)', () => {
    expect(parseArgs(['support', '--prepare', '--run-dir', '/tmp/x'])).toMatchObject({ suite: 'support', prepare: true, 'run-dir': '/tmp/x' })
  })
})

describe('lastLine', () => {
  const { lastLine } = require('../runner/runnerUtils.cjs')
  it('returns the last non-empty line of a log, and never throws', () => {
    const file = path.join(os.tmpdir(), `clankit-lastline-${process.pid}.log`)
    fs.writeFileSync(file, 'first\r\nEval failed: no model\r\n\r\n')
    try { expect(lastLine(file)).toBe('Eval failed: no model') } finally { fs.rmSync(file, { force: true }) }
    expect(lastLine(path.join(os.tmpdir(), 'does-not-exist.log'))).toMatch(/unreadable/)
  })
})

describe('failedReport', () => {
  it('has the same shape as a real result but no evidence', () => {
    expect(failedReport('timeout', 'slow')).toEqual({ outcome: 'timeout', error: 'slow', response: '', events: [], files: {} })
  })
})

describe('itemTraceAttributes', () => {
  const { itemTraceAttributes } = require('../runner/run.cjs')
  const base = { sessionId: 's', userId: 'u', tags: ['eval', 'my-suite'], metadata: { suite: 'my-suite' } }

  it('adds the item category and grader as tags so a dashboard can break scores down by them', () => {
    const attributes = itemTraceAttributes(base, { id: 'q1', metadata: { category: 'rag-single', evaluator: 'llm' } })
    expect(attributes.tags).toEqual(['eval', 'my-suite', 'category:rag-single', 'grader:llm'])
    expect(attributes.sessionId).toBe('s')
  })

  it('does not change the shared attributes object', () => {
    itemTraceAttributes(base, { id: 'q1', metadata: { category: 'x' } })
    expect(base.tags).toEqual(['eval', 'my-suite'])
  })

  it('leaves the tags alone for an item without metadata', () => {
    expect(itemTraceAttributes(base, { id: 'q1' }).tags).toEqual(['eval', 'my-suite'])
  })
})

describe('scoringVersions', () => {
  const { scoringVersions } = require('../runner/run.cjs')

  it('records the evaluator and judge versions so runs with different scoring can be told apart', () => {
    const managed = { evaluatorVersion: 2, judges: [{ key: 'decision', version: 3 }, { key: 'facts', version: 1 }] }
    expect(scoringVersions(managed)).toEqual({ evaluatorVersion: 2, judgeVersions: { decision: 3, facts: 1 } })
  })

  it('works for a suite without judges', () => {
    expect(scoringVersions({ evaluatorVersion: 1, judges: [] })).toEqual({ evaluatorVersion: 1, judgeVersions: {} })
  })
})

describe('applyTraceTags', () => {
  const { applyTraceTags } = require('../runner/run.cjs')

  it('sets the full tag list on the experiment root span, because trace tags come from the root', () => {
    const calls = []
    applyTraceTags({ setAttribute: (key, value) => calls.push([key, value]) }, ['eval', 'category:x'])
    expect(calls).toEqual([['langfuse.trace.tags', ['eval', 'category:x']]])
  })

  it('does nothing when there is no active span', () => {
    expect(() => applyTraceTags(undefined, ['eval'])).not.toThrow()
  })
})

describe('runTraceAttributes', () => {
  const { runTraceAttributes, EVAL_USER_ID } = require('../runner/run.cjs')

  it('puts the run name in version, because a score has no session but its trace has a version a dashboard can group by', () => {
    const attributes = runTraceAttributes('my-suite', 'my-suite/2026-11-20T09:00:00.000Z')
    expect(attributes).toMatchObject({ version: 'my-suite/2026-11-20T09:00:00.000Z', userId: EVAL_USER_ID, tags: ['eval', 'my-suite'], metadata: { suite: 'my-suite' } })
    expect(attributes.sessionId).toBe('eval:my-suite/2026-11-20T09:00:00.000Z')
  })

  it('keeps the version within the 200 character limit', () => {
    expect(runTraceAttributes('x', 'y'.repeat(500)).version.length).toBe(200)
  })
})
