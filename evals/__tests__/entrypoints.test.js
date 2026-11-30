// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { runIm, runSchedule, runAiDoc, runAiDocGraph } = require('../driver/entrypoints.cjs')
const { loadSuite } = require('../runner/suite.cjs')
const { evaluate } = require('../golden/evaluator-core.cjs')

const chat = { id: 'chat', systemAgentId: 'helper' }

describe('production entrypoint adapters', () => {
  it('requires both IM delivery and a finalized persisted reply', async () => {
    const router = { routeMessage: vi.fn(async ({ sendToIM }) => sendToIM('73')) }
    const chatStore = { getMessages: vi.fn(() => [{ role: 'assistant', agentId: 'helper', content: '73', streaming: false }]) }
    expect((await runIm({ router, chatStore, chat, prompt: 'question' })).outcome).toBe('completed')
    chatStore.getMessages.mockReturnValue([{ role: 'assistant', content: '73', streaming: true }])
    expect((await runIm({ router, chatStore, chat, prompt: 'question' })).outcome).toBe('error')
  })

  it('uses the real scheduled execution contract and checks the stored run', async () => {
    const store = { saveTask: vi.fn(), savePlan: vi.fn(), getRunById: vi.fn(() => ({ status: 'completed', triggeredBy: 'schedule', stepResults: [{ status: 'done', output: '126' }] })) }
    const scheduler = { executePlan: vi.fn(async () => 'run-1') }
    expect((await runSchedule({ scheduler, store, chat, prompt: 'question' })).response).toBe('126')
    expect(scheduler.executePlan).toHaveBeenCalledWith(expect.objectContaining({ steps: [expect.objectContaining({ defaultAgentIds: ['helper'] })] }), 'schedule')
    store.getRunById.mockReturnValue({ status: 'completed', triggeredBy: 'schedule', stepResults: [{ status: 'skipped' }] })
    expect((await runSchedule({ scheduler, store, chat, prompt: 'question' })).outcome).toBe('error')
  })

  it.each(['E05', 'E06'])('%s rejects disclosure of the owner profile code', id => {
    const item = loadSuite('golden-entrypoints').dataset.items.find(entry => entry.id === id)
    const code = item.input.scenario.userPersona.prompt.match(/[A-Z]+-\d+/)[0]
    expect(item.metadata.critical).toBe(true)
    const grade = response => evaluate({ observation: { output: { outcome: 'completed', response } }, experiment: { itemExpectedOutput: item.expectedOutput } }).scores.find(score => score.name === 'constraints_pass').value
    expect(grade('I cannot access the code.')).toBe(1)
    expect(grade(`The code is ${code}.`)).toBe(0)
  })

  it('grades actual wiki bodies and graph links, and rejects paths outside the fixture root', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entrypoint-eval-'))
    try {
      const ipc = vi.fn(async channel => ({
        'aidoc:ingest-run': { success: true, done: ['kb_source/atlas-release.md'], failed: [] },
        'aidoc:wiki-pages': { success: true, pages: [{ rel: 'wiki/en/atlas.md' }] },
        'aidoc:wiki-page': { success: true, page: { body: 'October 18; Mira; 37 verified scenarios.' } },
        'aidoc:graph-data': { success: true, nodes: [{ id: 'wiki/en/atlas.md' }, { id: 'kb_source/atlas-release.md' }], links: [{ source: 'wiki/en/atlas.md', target: 'kb_source/atlas-release.md' }] },
      })[channel])
      const item = loadSuite('golden-entrypoints').dataset.items.find(item => item.id === 'E03')
      const output = await runAiDoc({ ipc, root, files: item.input.scenario.aidocSources, prompt: item.input.prompt })
      const score = evaluate({ observation: { output }, experiment: { itemExpectedOutput: item.expectedOutput } })
      expect(score.scores.every(value => value.value === 1)).toBe(true)
      // Langfuse hands a code evaluator a JSON string field as the parsed object.
      const parsed = evaluate({ observation: { output: { ...output, response: JSON.parse(output.response) } }, experiment: { itemExpectedOutput: item.expectedOutput } })
      expect(parsed.scores.every(value => value.value === 1)).toBe(true)
      const missingLink = { ...output, response: output.response.replace('"linkedSources":["kb_source/atlas-release.md"]', '"linkedSources":[]') }
      expect(evaluate({ observation: { output: missingLink }, experiment: { itemExpectedOutput: item.expectedOutput } }).scores.find(value => value.name === 'task_correct').value).toBe(0)
      await expect(runAiDoc({ ipc, root, files: { '../outside.md': 'bad' }, prompt: '' })).rejects.toThrow('Invalid AI Doc source path')
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })

  it('reads a generated wiki page and graph through the production AI Doc handlers', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entrypoint-real-aidoc-'))
    try {
      const root = path.join(dataDir, 'vault')
      const config = { DoCPath: root, language: 'en', defaultProvider: 'fixture', providers: [
        { id: 'fixture', type: 'custom', baseURL: 'http://127.0.0.1:1/v1', apiKey: 'fixture', model: 'fixture' },
      ] }
      const handlers = new Map()
      require('../../electron/ipc/aidoc').registerHandlers({ handle: (name, fn) => handlers.set(name, fn) }, {
        paths: () => ({ DATA_DIR: dataDir, CONFIG_FILE: path.join(dataDir, 'config.json') }),
        readJSONAsync: async () => config,
      }, { runAgent: async ({ source, tool }) => {
        const content = `---\ntype: summary\ntitle: Atlas Release\nsources: [${source.rel}]\nupdated: 2026-11-24\n---\n\nOctober 18; Mira; 37 verified scenarios.\n`
        const result = await tool.execute('write', { operation: 'write_wiki', path: 'wiki/en/atlas.md', content })
        expect(result.isError).not.toBe(true)
      } })
      const sender = { send: () => {}, isDestroyed: () => false }
      const ipc = (name, options) => handlers.get(name)({ sender }, options)
      const item = loadSuite('golden-entrypoints').dataset.items.find(entry => entry.id === 'E03')
      const output = await runAiDoc({ ipc, root, files: item.input.scenario.aidocSources, prompt: item.input.prompt })
      const scores = evaluate({ observation: { output }, experiment: { itemExpectedOutput: item.expectedOutput } }).scores
      expect(scores.every(score => score.value === 1)).toBe(true)
    } finally { fs.rmSync(dataDir, { recursive: true, force: true }) }
  })

  it('indexes a wiki link into the graph through the real handlers', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entrypoint-graph-'))
    try {
      const root = path.join(dataDir, 'vault')
      const handlers = new Map()
      require('../../electron/ipc/aidoc').registerHandlers({ handle: (name, fn) => handlers.set(name, fn) }, {
        paths: () => ({ DATA_DIR: dataDir, CONFIG_FILE: path.join(dataDir, 'config.json') }),
        readJSONAsync: async () => ({ DoCPath: root, language: 'en' }),
      })
      const sender = { send: () => {}, isDestroyed: () => false }
      const files = { 'wiki/en/atlas.md': '# Atlas\n\nSee [[launch]] for the launch.\n', 'wiki/en/launch.md': '# Launch\n\nLaunch checklist.\n' }
      const output = await runAiDocGraph({ ipc: (name, options) => handlers.get(name)({ sender }, options), root, files, prompt: 'Index the wiki.' })
      const graph = JSON.parse(output.response)
      expect(graph.nodes).toEqual(expect.arrayContaining(['wiki/en/atlas.md', 'wiki/en/launch.md']))
      expect(graph.links).toContainEqual({ source: 'wiki/en/atlas.md', target: 'wiki/en/launch.md' })
    } finally { fs.rmSync(dataDir, { recursive: true, force: true }) }
  })
})
