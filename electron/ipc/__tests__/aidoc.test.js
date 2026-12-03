import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'

const require = createRequire(import.meta.url)
const { registerHandlers } = require('../aidoc')
const { cachePathFor } = require('../../lib/aidocIndex')
const { registryPathFor } = require('../../lib/aidocRegistry')

const dirs = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

describe('AI Doc IPC', () => {
  it('indexes a vault, reports sync and progress, resolves fresh links, and rejects requests for the previous vault', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aidoc-ipc-'))
    dirs.push(dataDir)
    const root = path.join(dataDir, 'vault')
    const configFile = path.join(dataDir, 'config.json')
    const fromPath = path.join(root, 'wiki', 'Home.md')
    await fs.mkdir(path.dirname(fromPath), { recursive: true })
    await fs.writeFile(fromPath, '# Index\n\n[[Page]]\n')
    const pagePath = path.join(root, 'wiki', 'Page.md')
    await fs.writeFile(pagePath, '# Page\n')

    const handlers = new Map()
    registerHandlers({ handle: (key, handler) => handlers.set(key, handler) }, {
      paths: () => ({ DATA_DIR: dataDir, CONFIG_FILE: configFile }),
      readJSONAsync: async file => JSON.parse(await fs.readFile(file, 'utf8')),
    })
    const sender = { isDestroyed: () => false, send: vi.fn() }
    const invoke = (channel, options = {}) => handlers.get('aidoc:' + channel)({ sender }, { root, ...options })

    await fs.writeFile(configFile, JSON.stringify({ DoCPath: root }))
    await expect(invoke('graph-data')).resolves.toMatchObject({ success: true, hasIndex: false, nodes: [] })
    await expect(invoke('sync-status')).resolves.toMatchObject({ indexStale: true, staleCount: 2, ingestAvailable: true })

    await expect(invoke('index-update', { requestId: 'test-update' })).resolves.toMatchObject({
      success: true, stats: { total: 2, parsed: 2, errors: 0 },
    })
    expect(sender.send).toHaveBeenCalledWith('aidoc:index-progress', {
      root, requestId: 'test-update', done: 2, total: 2,
    })
    const cache = JSON.parse(await fs.readFile(cachePathFor(dataDir, root), 'utf8'))
    expect(cache.files['wiki/Home.md'].links).toEqual(['Page'])
    await expect(invoke('graph-data')).resolves.toMatchObject({
      success: true, hasIndex: true,
      links: [{ source: 'wiki/Home.md', target: 'wiki/Page.md' }],
      nodes: expect.arrayContaining([expect.objectContaining({ id: 'wiki/Page.md', path: pagePath })]),
    })
    await expect(invoke('sync-status')).resolves.toMatchObject({ indexStale: false, staleCount: 0 })

    const freshPath = path.join(root, 'wiki', 'Fresh.md')
    await fs.writeFile(freshPath, '# Fresh\n')
    await expect(invoke('sync-status')).resolves.toMatchObject({ indexStale: true, staleCount: 1 })
    await expect(invoke('resolve-link', { fromPath, target: 'wiki/fresh' })).resolves.toMatchObject({
      success: true, kind: 'resolved', path: freshPath, name: 'Fresh.md',
    })
    const graph = await invoke('graph-data')
    expect(graph.nodes.map(node => node.id)).not.toContain('wiki/Fresh.md')

    const nextRoot = path.join(dataDir, 'next-vault')
    await fs.writeFile(configFile, JSON.stringify({ DoCPath: nextRoot }))
    await expect(invoke('index-update')).resolves.toEqual({ success: false, code: 'rootChanged' })
    await expect(fs.access(nextRoot)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(invoke('graph-data', { root: nextRoot })).resolves.toMatchObject({ success: true, nodes: [] })
  })
})


function configuredProvider() {
  return { defaultProvider: 'my-provider', providers: [
    { id: 'other', type: 'custom', apiKey: 'other-key', baseURL: 'https://other.example.test', model: 'wrong-model' },
    { id: 'my-provider', type: 'custom', apiKey: 'test-key', baseURL: 'https://provider.example.test', model: 'main-model', toolModel: 'utility-model' },
  ] }
}

async function ingestFixture(runAgent, config = configuredProvider(), extraDs = {}) {
  // The temp directory may be a short (8.3) path on Windows; the app reports canonical paths.
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aidoc-ingest-ipc-')))
  dirs.push(dataDir)
  const root = path.join(dataDir, 'vault')
  const source = path.join(root, 'kb_source', 'note.md')
  await fs.mkdir(path.dirname(source), { recursive: true })
  await fs.writeFile(source, 'A source for the wiki.')
  const handlers = new Map()
  registerHandlers({ handle: (key, handler) => handlers.set(key, handler) }, {
    paths: () => ({ DATA_DIR: dataDir, CONFIG_FILE: 'config.json' }),
    readJSONAsync: async () => ({ DoCPath: root, ...config }),
    ...extraDs,
  }, runAgent ? { runAgent } : {})
  const sender = { send: vi.fn(), isDestroyed: () => false }
  const invoke = (channel, options = {}, owner = sender) => handlers.get('aidoc:' + channel)({ sender: owner }, { root, ...options })
  return { root, dataDir, source, sender, invoke }
}

it('requires a configured main provider before ingest can write anything', async () => {
  const runAgent = vi.fn()
  const { root, invoke } = await ingestFixture(runAgent, {})
  await expect(invoke('ingest-plan')).resolves.toMatchObject({
    providerReady: false, providerError: 'providerMissing', sources: [{ rel: 'kb_source/note.md', state: 'new' }],
  })
  await expect(invoke('ingest-run')).resolves.toMatchObject({ success: false, code: 'providerMissing' })
  await expect(fs.access(path.join(root, 'wiki'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(runAgent).not.toHaveBeenCalled()
})

it('runs only selected sources with a restricted main model and publishes the new graph', async () => {
  const runAgent = vi.fn(async ({ tool, onAction, loopConfig }) => {
    expect(loopConfig).toMatchObject({ customModel: 'main-model', exclusiveTools: true, aiDocEnabled: false })
    expect(loopConfig.providers.map(provider => provider.id)).toEqual(['my-provider'])
    onAction('write_wiki')
    await tool.execute('write', {
      operation: 'write_wiki', path: 'wiki/en/note.md',
      content: '---\ntype: summary\ntitle: note\nsources:\n  - kb_source/note.md\nupdated: 2026-11-24\n---\n\nA wiki note.',
    })
  })
  const { root, source, sender, invoke } = await ingestFixture(runAgent)
  await fs.writeFile(path.join(root, 'kb_source', 'untouched.md'), '# Untouched')
  await expect(invoke('ingest-run', { rels: ['wiki/not-a-source.md', 'kb_source/note.md'], requestId: 'first' })).resolves.toMatchObject({
    success: true, done: ['kb_source/note.md'], stopped: false, failed: [],
  })
  expect(sender.send).toHaveBeenCalledWith('aidoc:ingest-progress', expect.objectContaining({
    requestId: 'first', index: 0, rel: 'kb_source/note.md', type: 'action', action: 'write_wiki',
  }))
  await expect(invoke('graph-data')).resolves.toMatchObject({
    hasIndex: true, nodes: expect.arrayContaining([
      expect.objectContaining({ id: 'wiki/en/note.md' }),
      expect.objectContaining({ id: 'kb_source/note.md' }),
    ]),
  })
  await expect(invoke('source-states')).resolves.toMatchObject({ states: { [source]: 'ingested' } })
  await expect(invoke('wiki-pages')).resolves.toMatchObject({
    pages: expect.arrayContaining([expect.objectContaining({ rel: 'wiki/en/note.md', type: 'summary' })]),
  })
  await expect(invoke('wiki-page', { rel: 'wiki/en/note.md' })).resolves.toMatchObject({
    page: { rel: 'wiki/en/note.md', sources: [{ rel: 'kb_source/note.md', exists: true, path: source }] },
  })
  await expect(invoke('wiki-page', { rel: 'kb_source/note.md' })).resolves.toMatchObject({ success: false })

  await expect(invoke('ingest-plan', { rels: ['kb_source/note.md'] })).resolves.toMatchObject({ sources: [] })
  await expect(invoke('ingest-plan', { rels: ['kb_source/note.md'], force: true })).resolves.toMatchObject({
    sources: [{ rel: 'kb_source/note.md', state: 'ingested' }],
  })
})

it('allows only one run and a stop from the original renderer and root', async () => {
  let release
  let taskEntered
  const entered = new Promise(resolve => { taskEntered = resolve })
  const stop = vi.fn(() => release())
  const runAgent = vi.fn(({ active }) => {
    active.loops.add({ stop })
    taskEntered()
    return new Promise(resolve => { release = resolve })
  })
  const { invoke } = await ingestFixture(runAgent)
  const work = invoke('ingest-run')
  await entered
  await expect(invoke('ingest-run')).resolves.toMatchObject({ success: false, code: 'busy' })
  await expect(invoke('index-update', { full: true })).resolves.toMatchObject({ success: false, code: 'busy' })
  await expect(invoke('ingest-stop', {}, { send: vi.fn() })).resolves.toMatchObject({ success: true })
  expect(stop).not.toHaveBeenCalled()
  await expect(invoke('ingest-stop')).resolves.toMatchObject({ success: true })
  await expect(work).resolves.toMatchObject({ success: true, stopped: true, done: [] })
  expect(stop).toHaveBeenCalledOnce()
})

it('reports the active run through ingest-status and pushes a final complete event', async () => {
  let release
  let taskEntered
  const entered = new Promise(resolve => { taskEntered = resolve })
  const runAgent = vi.fn(({ active, onAction }) => {
    active.loops.add({ stop: () => release() })
    onAction('read_source')
    taskEntered()
    return new Promise(resolve => { release = resolve })
  })
  const { invoke, sender } = await ingestFixture(runAgent)
  await expect(invoke('ingest-status')).resolves.toMatchObject({ success: true, running: false })
  const work = invoke('ingest-run', { requestId: 'bg' })
  await entered
  await expect(invoke('ingest-status')).resolves.toMatchObject({
    success: true, running: true, requestId: 'bg', index: 0, total: 1, rel: 'kb_source/note.md',
    phase: 'organizing', completed: 0, active: [{ index: 0, rel: 'kb_source/note.md', action: 'read_source' }],
  })
  await expect(invoke('ingest-status', { root: path.join(os.tmpdir(), 'another-root') })).resolves.toMatchObject({ success: false, code: 'rootChanged' })
  await expect(invoke('ingest-status', {}, { send: vi.fn() })).resolves.toMatchObject({ running: false })
  await invoke('ingest-stop')
  await expect(work).resolves.toMatchObject({ success: true, stopped: true })
  await expect(invoke('ingest-status')).resolves.toMatchObject({ success: true, running: false })
  const complete = sender.send.mock.calls.filter(([channel, payload]) => channel === 'aidoc:ingest-progress' && payload.type === 'complete')
  expect(complete).toHaveLength(1)
  expect(complete[0][1]).toMatchObject({
    requestId: 'bg',
    summary: { done: [], failed: [], stopped: true, warnings: [], remaining: 1, overflow: 0 },
  })
  expect(complete[0][1].summary).toHaveProperty('aborted')
  expect(complete[0][1].summary).toHaveProperty('indexError')
})

const noteContent = ['---', 'type: summary', 'title: note', 'sources:', '  - kb_source/note.md', 'updated: 2026-11-24', '---', '', 'A wiki note.'].join('\n')
const writeNote = async ({ tool }) => {
  await tool.execute('write', { operation: 'write_wiki', path: 'wiki/en/note.md', content: noteContent })
}

it('updates a changed source and only removes its generated wiki page through whole-vault sync', async () => {
  const config = configuredProvider()
  const runAgent = vi.fn(async ({ tool }) => {
    const source = await tool.execute('read', { operation: 'read_source', path: 'kb_source/note.md' })
    const content = noteContent.replace('A wiki note.', source.content[0].text)
    const result = await tool.execute('write', { operation: 'write_wiki', path: 'wiki/en/note.md', content })
    expect(result.isError).not.toBe(true)
  })
  const { root, source, sender, invoke } = await ingestFixture(runAgent, config)
  const page = path.join(root, 'wiki', 'en', 'note.md')
  await expect(invoke('ingest-run')).resolves.toMatchObject({ success: true, done: ['kb_source/note.md'] })
  await fs.writeFile(source, 'Replacement content from the updated source file.')
  await expect(invoke('ingest-plan')).resolves.toMatchObject({ sources: [{ rel: 'kb_source/note.md', state: 'updated' }] })
  await expect(invoke('ingest-run')).resolves.toMatchObject({ success: true, done: ['kb_source/note.md'] })
  await expect(fs.readFile(page, 'utf8')).resolves.toContain('Replacement content')
  await expect(fs.readFile(page, 'utf8')).resolves.not.toContain('A source for the wiki.')

  await fs.unlink(source)
  config.providers = []
  await expect(invoke('index-update', { full: true })).resolves.toMatchObject({ success: true })
  await expect(fs.access(page)).resolves.toBeUndefined()
  await expect(invoke('ingest-plan')).resolves.toMatchObject({ sources: [], removed: ['kb_source/note.md'], providerReady: false })
  await expect(invoke('ingest-run', { rels: ['kb_source/note.md'], force: true })).resolves.toMatchObject({ success: true, done: [] })
  await expect(fs.access(page)).resolves.toBeUndefined()
  await expect(invoke('ingest-run', { rels: [], reconcileRemoved: true, requestId: 'cleanup' })).resolves.toMatchObject({
    success: true, done: [], failed: [], removed: ['kb_source/note.md'], deletedPages: ['wiki/en/note.md'], remainingRemoved: 0,
  })
  expect(sender.send).toHaveBeenCalledWith('aidoc:ingest-progress', expect.objectContaining({ requestId: 'cleanup', phase: 'reconciling' }))
  expect(sender.send).toHaveBeenCalledWith('aidoc:ingest-progress', expect.objectContaining({ requestId: 'cleanup', phase: 'indexing' }))
  await expect(fs.access(page)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(invoke('ingest-plan')).resolves.toMatchObject({ sources: [], removed: [] })
  expect((await invoke('graph-data')).nodes).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: 'wiki/en/note.md' })]))
  expect(runAgent).toHaveBeenCalledTimes(2)
})

it('returns registry_unreadable without running the agent when the registry is corrupt', async () => {
  const runAgent = vi.fn()
  const { root, dataDir, invoke } = await ingestFixture(runAgent)
  const registryFile = registryPathFor(dataDir, root)
  await fs.mkdir(path.dirname(registryFile), { recursive: true })
  await fs.writeFile(registryFile, '{ broken')
  await expect(invoke('ingest-plan')).resolves.toMatchObject({ success: false, code: 'registry_unreadable' })
  await expect(invoke('ingest-run')).resolves.toMatchObject({ success: false, code: 'registry_unreadable' })
  expect(runAgent).not.toHaveBeenCalled()
  await expect(fs.access(path.join(root, 'wiki'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await fs.readFile(registryFile, 'utf8')).toBe('{ broken')
  // The busy flag is not left behind: a repaired registry runs normally.
  await fs.rm(registryFile)
  await expect(invoke('ingest-run')).resolves.toMatchObject({ success: true })
})

it('refreshes mtime and size for same-hash files on ingest-plan without listing them', async () => {
  const { root, dataDir, source, invoke } = await ingestFixture(writeNote)
  await expect(invoke('ingest-run')).resolves.toMatchObject({ success: true, done: ['kb_source/note.md'] })
  const registryFile = registryPathFor(dataDir, root)
  const before = JSON.parse(await fs.readFile(registryFile, 'utf8')).sources['kb_source/note.md']
  const later = new Date(Date.now() + 60_000)
  await fs.utimes(source, later, later)
  await expect(invoke('source-states')).resolves.toMatchObject({ states: { [source]: 'updated' } })
  await expect(invoke('ingest-plan')).resolves.toMatchObject({ success: true, sources: [] })
  const after = JSON.parse(await fs.readFile(registryFile, 'utf8')).sources['kb_source/note.md']
  const stat = await fs.stat(source)
  expect(after.mtimeMs).toBe(stat.mtimeMs)
  expect(after.mtimeMs).not.toBe(before.mtimeMs)
  expect(after.size).toBe(stat.size)
  expect(after.hash).toBe(before.hash)
  await expect(invoke('source-states')).resolves.toMatchObject({ states: { [source]: 'ingested' } })
})

it('re-runs an already ingested source only with force, and never a path outside the plan', async () => {
  const runAgent = vi.fn(writeNote)
  const { root, invoke } = await ingestFixture(runAgent)
  await fs.mkdir(path.join(root, 'general'), { recursive: true })
  await fs.writeFile(path.join(root, 'general', 'x.md'), 'private')
  await invoke('ingest-run')
  expect(runAgent).toHaveBeenCalledTimes(1)
  await expect(invoke('ingest-run', { rels: ['kb_source/note.md'] })).resolves.toMatchObject({ success: true, done: [], failed: [] })
  expect(runAgent).toHaveBeenCalledTimes(1)
  await expect(invoke('ingest-run', { rels: ['kb_source/note.md'], force: true })).resolves.toMatchObject({
    success: true, done: ['kb_source/note.md'],
  })
  expect(runAgent).toHaveBeenCalledTimes(2)
  for (const rel of ['kb_source/../general/x.md', 'general/x.md', '../outside.md']) {
    await expect(invoke('ingest-run', { rels: [rel], force: true })).resolves.toMatchObject({ success: true, done: [], failed: [] })
    await expect(invoke('ingest-plan', { rels: [rel], force: true })).resolves.toMatchObject({ success: true, sources: [] })
  }
  expect(runAgent).toHaveBeenCalledTimes(2)
})

it('keeps the ingest result and reports indexError when the reindex fails afterwards', async () => {
  const { root, dataDir, sender, invoke } = await ingestFixture(writeNote)
  const cacheFile = cachePathFor(dataDir, root)
  await fs.mkdir(cacheFile, { recursive: true })
  const result = await invoke('ingest-run', { requestId: 'idx' })
  expect(result).toMatchObject({ success: true, done: ['kb_source/note.md'], failed: [], stopped: false })
  expect(typeof result.indexError).toBe('string')
  expect(sender.send).toHaveBeenCalledWith('aidoc:ingest-progress', expect.objectContaining({ requestId: 'idx', type: 'index-error' }))
})

it('injects cached model max output tokens into the ingest loop config', async () => {
  let seen
  const runAgent = vi.fn(async ({ loopConfig }) => { seen = loopConfig; throw new Error('stop here') })
  const { invoke } = await ingestFixture(runAgent, configuredProvider(), {
    readJSON: () => ({ p: { models: [{ id: 'main-model', max_output_tokens: 4321 }, { id: 'no-limit' }] } }),
  })
  await invoke('ingest-run')
  expect(seen._cachedModelMaxOutputTokens).toEqual({ 'main-model': 4321 })
})

it.each([undefined, '64000'])('resolves the selected provider context window with override %s', async override => {
  const config = configuredProvider()
  if (override) config.providers[1].modelSettings = { 'main-model': { contextWindow: override } }
  const runAgent = vi.fn(writeNote)
  const { invoke } = await ingestFixture(runAgent, config, {
    readJSON: () => ({
      other: { models: [{ id: 'main-model', context_length: 4096 }] },
      'my-provider': { models: [{ id: 'main-model', context_length: 128000, max_output_tokens: 16000 }] },
    }),
  })
  await expect(invoke('ingest-run')).resolves.toMatchObject({ success: true, done: ['kb_source/note.md'] })
  expect(runAgent.mock.calls[0][0].loopConfig.modelContextWindow).toBe(override ? 64000 : 128000)
})

it('stops a running ingest and frees the busy flag when the owning window is destroyed', async () => {
  let release
  let taskEntered
  const entered = new Promise(resolve => { taskEntered = resolve })
  const stop = vi.fn(() => release())
  const runAgent = vi.fn(({ active }) => {
    active.loops.add({ stop })
    taskEntered()
    return new Promise(resolve => { release = resolve })
  })
  const { invoke } = await ingestFixture(runAgent)
  const listeners = {}
  const owner = {
    isDestroyed: () => false,
    send: vi.fn(),
    once: vi.fn((event, fn) => { listeners[event] = fn }),
    removeListener: vi.fn(),
  }
  const work = invoke('ingest-run', {}, owner)
  await entered
  expect(owner.once).toHaveBeenCalledWith('destroyed', expect.any(Function))
  listeners.destroyed()
  await expect(work).resolves.toMatchObject({ success: true, stopped: true, done: [] })
  expect(stop).toHaveBeenCalledOnce()
  expect(owner.removeListener).toHaveBeenCalledWith('destroyed', listeners.destroyed)
  runAgent.mockImplementation(writeNote)
  await expect(invoke('ingest-run')).resolves.toMatchObject({ success: true, done: ['kb_source/note.md'] })
})

describe('ingest model selection', () => {
  function modelConfig(extra = {}) {
    return {
      defaultProvider: 'qwen',
      utilityModel: { provider: 'qwen', model: 'utility-flash' },
      providers: [
        { id: 'qwen', type: 'qwen', name: 'Qwen', apiKey: 'secret-qwen', baseURL: 'https://qwen.example.test', model: 'stale-max', modelSettings: { 'flash-a': {}, 'stale-max': {} } },
        { id: 'local', type: 'ollama', name: 'Local', baseURL: 'http://local.example.test', model: 'llama' },
        { id: 'nokey', type: 'custom', baseURL: 'https://nokey.example.test', model: 'x' },
      ],
      ...extra,
    }
  }

  // Cache shape on disk: { [providerId]: { type, models: [{ id, ... }], updatedAt } }.
  const modelCache = { qwen: { type: 'qwen', updatedAt: 'now', models: [{ id: 'flash-a' }, { id: 'cached-b' }, {}] } }

  async function modelFixture(runAgent, config = modelConfig(), cache = modelCache) {
    let dataDir
    const writes = []
    let stored = null
    const fixture = await ingestFixture(runAgent, config, {
      paths: () => ({ DATA_DIR: dataDir, CONFIG_FILE: 'config.json', PROVIDER_MODELS_FILE: 'provider-models.json' }),
      readJSONAsync: async file => {
        if (file === 'provider-models.json') return cache
        return { DoCPath: fixture.root, ...config, ...(stored ? { aidocIngestModel: stored } : {}) }
      },
      writeJSONAtomic: async (file, data) => { writes.push({ file, data }); stored = data.aidocIngestModel },
    })
    dataDir = fixture.dataDir
    return { ...fixture, writes }
  }

  it('lists usable providers without secrets and unions their models in stable order', async () => {
    const { invoke } = await modelFixture(vi.fn())
    const plan = await invoke('ingest-plan')
    expect(plan.providers.map(provider => provider.id)).toEqual(['qwen', 'local'])
    expect(plan.providers[0].models).toEqual(['stale-max', 'flash-a', 'cached-b', 'utility-flash'])
    expect(plan.providers[1].models).toEqual(['llama'])
    expect(JSON.stringify(plan)).not.toContain('secret-qwen')
    expect(plan.providers[0]).not.toHaveProperty('apiKey')
    expect(plan.selected).toEqual({ providerId: 'qwen', model: 'utility-flash' })
    expect(plan.selectedSource).toBe('utility')
    expect(plan.providerReady).toBe(true)
  })

  it('tolerates a missing or malformed model cache', async () => {
    for (const cache of [{}, null, ['junk'], { qwen: { models: 'nope' } }]) {
      const { invoke } = await modelFixture(vi.fn(), modelConfig(), cache)
      const plan = await invoke('ingest-plan')
      expect(plan.providers[0].models).toEqual(['stale-max', 'flash-a', 'utility-flash'])
    }
  })

  it('prefers the remembered choice and falls back when its provider disappeared', async () => {
    const remembered = await modelFixture(vi.fn(), modelConfig({ aidocIngestModel: { providerId: 'local', model: 'llama3' } }))
    await expect(remembered.invoke('ingest-plan')).resolves.toMatchObject({
      selected: { providerId: 'local', model: 'llama3' }, selectedSource: 'remembered',
    })
    const gone = await modelFixture(vi.fn(), modelConfig({ aidocIngestModel: { providerId: 'removed', model: 'm' } }))
    await expect(gone.invoke('ingest-plan')).resolves.toMatchObject({
      selected: { providerId: 'qwen', model: 'utility-flash' }, selectedSource: 'utility',
    })
    const unusable = await modelFixture(vi.fn(), modelConfig({ aidocIngestModel: { providerId: 'nokey', model: 'x' } }))
    await expect(unusable.invoke('ingest-plan')).resolves.toMatchObject({ selected: { providerId: 'qwen' }, selectedSource: 'utility' })
  })

  it('defaults to the utility model matched by provider id or type, else the default provider model', async () => {
    const byId = await modelFixture(vi.fn(), modelConfig({ utilityModel: { provider: 'local', model: 'tiny' } }))
    await expect(byId.invoke('ingest-plan')).resolves.toMatchObject({
      selected: { providerId: 'local', model: 'tiny' }, selectedSource: 'utility',
    })
    const byType = await modelFixture(vi.fn(), modelConfig({ utilityModel: { provider: 'ollama', model: 'tiny' } }))
    await expect(byType.invoke('ingest-plan')).resolves.toMatchObject({
      selected: { providerId: 'local', model: 'tiny' }, selectedSource: 'utility',
    })
    for (const utilityModel of [
      { provider: 'nokey', model: 'x' }, { provider: 'missing', model: 'x' },
      { provider: 'qwen', model: '  ' }, { provider: 'qwen' }, undefined,
    ]) {
      const fallback = await modelFixture(vi.fn(), modelConfig({ utilityModel }))
      await expect(fallback.invoke('ingest-plan')).resolves.toMatchObject({
        selected: { providerId: 'qwen', model: 'stale-max' }, selectedSource: 'default',
      })
    }
  })

  it('runs with the chosen provider and model and remembers the choice', async () => {
    const runAgent = vi.fn(async () => {})
    const { invoke, writes } = await modelFixture(runAgent)
    await expect(invoke('ingest-run', { providerId: 'local', model: '  llama3  ' })).resolves.toMatchObject({ success: true })
    const { loopConfig } = runAgent.mock.calls[0][0]
    expect(loopConfig.customModel).toBe('llama3')
    expect(loopConfig.providers.map(provider => provider.id)).toEqual(['local'])
    expect(loopConfig.provider).toMatchObject({ id: 'local', model: 'llama3' })
    expect(writes).toHaveLength(1)
    expect(writes[0].data.aidocIngestModel).toEqual({ providerId: 'local', model: 'llama3' })
    expect(writes[0].data.providers).toHaveLength(3)
    await expect(invoke('ingest-plan')).resolves.toMatchObject({
      selected: { providerId: 'local', model: 'llama3' }, selectedSource: 'remembered',
    })
  })

  it('lists all sources independently of the pending run limit and selection', async () => {
    const { root, invoke } = await modelFixture(writeNote)
    await invoke('ingest-run', { providerId: 'local', model: 'llama3' })
    for (let i = 0; i < 35; i++) await fs.writeFile(path.join(root, 'kb_source', `item-${i}.md`), 'source')
    const plan = await invoke('ingest-plan', { only: ['kb_source/note.md'] })
    expect(plan.allSources).toHaveLength(36)
    expect(plan.allSources.find(item => item.rel === 'kb_source/note.md')).toMatchObject({ state: 'ingested' })
    expect(plan.allSources.find(item => item.rel === 'kb_source/item-0.md')).toMatchObject({ state: 'new' })
    expect(plan.sources.length).toBeLessThanOrEqual(30)
  })

  it('persists the explicit choice of a run started from the utility default', async () => {
    const { invoke, writes } = await modelFixture(vi.fn(async () => {}))
    const plan = await invoke('ingest-plan')
    expect(plan.selectedSource).toBe('utility')
    await invoke('ingest-run', plan.selected)
    expect(writes[0].data.aidocIngestModel).toEqual({ providerId: 'qwen', model: 'utility-flash' })
  })

  it('rejects an invalid provider or model before writing anything', async () => {
    const runAgent = vi.fn()
    const { root, invoke, writes } = await modelFixture(runAgent)
    for (const choice of [
      { providerId: 'missing', model: 'm' }, { providerId: 'nokey', model: 'x' },
      { providerId: 'qwen', model: '   ' }, { providerId: 'qwen', model: 'm'.repeat(201) },
      { providerId: 'qwen', model: 42 }, { providerId: 'qwen' },
    ]) {
      await expect(invoke('ingest-run', choice)).resolves.toMatchObject({ success: false, code: 'invalid_model' })
    }
    expect(writes).toEqual([])
    expect(runAgent).not.toHaveBeenCalled()
    await expect(fs.access(path.join(root, 'wiki'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('ingest languages', () => {
  async function languageFixture(runAgent, config = {}) {
    const writes = []
    let stored = {}
    const fixture = await ingestFixture(runAgent, { ...configuredProvider(), ...config }, {
      readJSONAsync: async () => ({ DoCPath: fixture.root, ...configuredProvider(), ...config, ...stored }),
      writeJSONAtomic: async (file, data) => { writes.push(data); stored = data },
    })
    return { ...fixture, writes, setConfig: patch => { stored = { ...stored, ...patch } } }
  }

  const writePage = lang => async ({ tool }) => {
    await tool.execute('write', {
      operation: 'write_wiki', path: `wiki/${lang}/note.md`,
      content: noteContent,
    })
  }
  const writeOwnPage = async input => writePage(input.lang)(input)

  it('generates missing language pages after recognizing a moved source', async () => {
    const runAgent = vi.fn(writeOwnPage)
    const { root, invoke } = await languageFixture(runAgent, { language: 'en' })
    await invoke('ingest-run', { languages: ['en'] })
    await fs.mkdir(path.join(root, 'kb_source', 'moved'), { recursive: true })
    await fs.rename(path.join(root, 'kb_source', 'note.md'), path.join(root, 'kb_source', 'moved', 'note.md'))
    runAgent.mockClear()
    const result = await invoke('ingest-run', { languages: ['en', 'zh'] })
    expect(result.success).toBe(true)
    expect(runAgent).toHaveBeenCalledOnce()
    expect(runAgent.mock.calls[0][0]).toMatchObject({ lang: 'zh', source: { rel: 'kb_source/moved/note.md' } })
    expect((await invoke('ingest-plan', { languages: ['en', 'zh'] })).sources).toEqual([])
  })

  it('offers the supported languages and defaults the selection to the UI language', async () => {
    for (const [language, selected] of [[undefined, ['en']], ['en', ['en']], ['zh', ['zh']], ['zh-CN', ['zh']], ['fr', ['en']]]) {
      const { invoke } = await languageFixture(vi.fn(), { language })
      await expect(invoke('ingest-plan')).resolves.toMatchObject({ success: true, languages: { available: ['en', 'zh'], selected } })
    }
  })

  it('resolves a wikilink from a source to the wiki of the UI language when both languages have the page', async () => {
    const { root, invoke } = await languageFixture(vi.fn(), { language: 'zh' })
    for (const lang of ['en', 'zh']) {
      await fs.mkdir(path.join(root, 'wiki', lang), { recursive: true })
      await fs.writeFile(path.join(root, 'wiki', lang, 'Shared.md'), '# Shared\n')
    }
    const fromPath = path.join(root, 'kb_source', 'note.md')
    await expect(invoke('resolve-link', { fromPath, target: 'Shared' })).resolves.toMatchObject({
      success: true, kind: 'resolved', rel: 'wiki/zh/Shared.md',
    })
  })

  it('prefers a remembered valid selection and falls back to the UI language when it is invalid', async () => {
    const cases = [
      [['en', 'zh'], ['en', 'zh']], [['zh', 'en', 'zh'], ['en', 'zh']], [['en'], ['en']],
      [['fr'], ['zh']], [['en', 'fr'], ['zh']], [[], ['zh']], ['en', ['zh']], [null, ['zh']],
    ]
    for (const [remembered, selected] of cases) {
      const { invoke } = await languageFixture(vi.fn(), { language: 'zh', aidocIngestLanguages: remembered })
      const plan = await invoke('ingest-plan')
      expect(plan.languages, JSON.stringify(remembered)).toEqual({ available: ['en', 'zh'], selected, otherWork: false })
    }
  })

  it('plans the sources for the requested selection and rejects an invalid one', async () => {
    const runAgent = vi.fn(writeOwnPage)
    const { invoke } = await languageFixture(runAgent, { language: 'en' })
    await invoke('ingest-run', { languages: ['en'] })
    // Nothing is left in English, but Chinese still has work: the dialog is told so the language can be added.
    await expect(invoke('ingest-plan')).resolves.toMatchObject({ sources: [], languages: { selected: ['en'], otherWork: true } })
    await expect(invoke('ingest-plan', { languages: ['en', 'zh'] })).resolves.toMatchObject({
      sources: [{ rel: 'kb_source/note.md', state: 'ingested', langs: ['zh'] }], languages: { selected: ['en', 'zh'], otherWork: false },
    })
    await expect(invoke('ingest-plan', { languages: ['zh'] })).resolves.toMatchObject({
      sources: [{ langs: ['zh'] }], languages: { selected: ['zh'] },
    })
    for (const languages of [[], ['fr'], 'en', null]) {
      await expect(invoke('ingest-plan', { languages })).resolves.toMatchObject({ success: false, code: 'invalid_language' })
    }
  })

  it('rejects an invalid language selection before any write or agent call', async () => {
    const runAgent = vi.fn()
    const { root, invoke, writes } = await languageFixture(runAgent)
    for (const languages of [[], ['fr'], ['en', 'fr'], 'en', null, [1]]) {
      await expect(invoke('ingest-run', { languages })).resolves.toMatchObject({ success: false, code: 'invalid_language' })
    }
    expect(runAgent).not.toHaveBeenCalled()
    expect(writes).toEqual([])
    await expect(fs.access(path.join(root, 'wiki'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('runs one unit per language, tags progress with the language and remembers the selection', async () => {
    const runAgent = vi.fn(writeOwnPage)
    const { root, sender, invoke, writes } = await languageFixture(runAgent, { language: 'zh' })
    await expect(invoke('ingest-run', { requestId: 'both', languages: ['zh', 'en', 'zh'] })).resolves.toMatchObject({
      success: true, done: ['kb_source/note.md'], failed: [], stopped: false,
    })
    expect(runAgent.mock.calls.map(([input]) => [input.lang, input.wikiRoot, input.loopConfig.customModel])).toEqual([
      ['en', 'wiki/en', 'main-model'], ['zh', 'wiki/zh', 'main-model'],
    ])
    expect(writes).toHaveLength(1)
    expect(writes[0].aidocIngestLanguages).toEqual(['en', 'zh'])
    await expect(fs.readFile(path.join(root, 'wiki', 'en', 'note.md'), 'utf8')).resolves.toBe(noteContent)
    await expect(fs.readFile(path.join(root, 'wiki', 'zh', 'note.md'), 'utf8')).resolves.toBe(noteContent)

    const events = sender.send.mock.calls.filter(([channel]) => channel === 'aidoc:ingest-progress').map(([, payload]) => payload)
    expect(events.filter(event => event.status === 'done').map(event => [event.index, event.total, event.lang])).toEqual([
      [0, 2, 'en'], [1, 2, 'zh'],
    ])
    expect(events.find(event => event.type === 'complete').summary).toMatchObject({
      done: ['kb_source/note.md'], failed: [], remaining: 0, languages: ['en', 'zh'],
    })
    await expect(invoke('ingest-plan')).resolves.toMatchObject({ sources: [], languages: { selected: ['en', 'zh'] } })
  })

  it('uses the remembered or default selection without rewriting the config when none is sent', async () => {
    const runAgent = vi.fn(writeOwnPage)
    const { invoke, writes } = await languageFixture(runAgent, { language: 'zh' })
    await invoke('ingest-run')
    expect(runAgent.mock.calls.map(([input]) => input.lang)).toEqual(['zh'])
    expect(writes).toEqual([])
    const remembered = vi.fn(writeOwnPage)
    const second = await languageFixture(remembered, { language: 'zh', aidocIngestLanguages: ['en'] })
    await second.invoke('ingest-run')
    expect(remembered.mock.calls.map(([input]) => input.lang)).toEqual(['en'])
  })

  it('reports a failed language with its language and keeps the finished one', async () => {
    const runAgent = vi.fn(async input => {
      if (input.lang === 'zh') throw new Error('zh failed')
      await writePage('en')(input)
    })
    const { sender, invoke } = await languageFixture(runAgent)
    const result = await invoke('ingest-run', { languages: ['en', 'zh'] })
    expect(result).toMatchObject({
      success: true, done: [], failed: [{ rel: 'kb_source/note.md', lang: 'zh', reason: 'agent_error', detail: 'zh failed' }],
    })
    const complete = sender.send.mock.calls.map(([, payload]) => payload).find(payload => payload?.type === 'complete')
    expect(complete.summary).toMatchObject({ done: [], remaining: 0 })
    expect(complete.summary.failed).toEqual([expect.objectContaining({ lang: 'zh' })])
    // The English wiki is complete; only the Chinese one is offered again.
    await expect(invoke('ingest-plan', { languages: ['en', 'zh'] })).resolves.toMatchObject({ sources: [{ langs: ['zh'] }] })
  })

  it('reports the language of the running unit through ingest-status', async () => {
    let release
    let taskEntered
    const entered = new Promise(resolve => { taskEntered = resolve })
    const runAgent = vi.fn(({ active }) => {
      active.loops.add({ stop: () => release() })
      taskEntered()
      return new Promise(resolve => { release = resolve })
    })
    const { invoke } = await languageFixture(runAgent)
    const work = invoke('ingest-run', { requestId: 'bg', languages: ['zh', 'en'] })
    await entered
    await expect(invoke('ingest-status')).resolves.toMatchObject({ running: true, index: 0, total: 2, lang: 'en' })
    await invoke('ingest-stop')
    await work
  })

  it('shows the pending source in sync-status only for the remembered languages', async () => {
    const { invoke, setConfig } = await languageFixture(vi.fn(writeOwnPage), { language: 'en' })
    await invoke('ingest-run', { languages: ['en'] })
    await invoke('index-update', { requestId: 'u' })
    await expect(invoke('sync-status')).resolves.toMatchObject({ pending: { new: 0, updated: 0, removed: 0 } })
    setConfig({ aidocIngestLanguages: ['en', 'zh'] })
    await expect(invoke('sync-status')).resolves.toMatchObject({ pending: { new: 1, updated: 0, removed: 0 } })
  })

  it('shows only the pages of the UI language in the graph when its folder exists', async () => {
    const runAgent = vi.fn(writeOwnPage)
    const { invoke } = await languageFixture(runAgent, { language: 'zh' })
    await invoke('ingest-run', { languages: ['en', 'zh'] })
    const graph = await invoke('graph-data')
    const wikiIds = graph.nodes.filter(node => node.area === 'wiki').map(node => node.id)
    expect(wikiIds).toContain('wiki/zh/note.md')
    expect(wikiIds.every(id => id.startsWith('wiki/zh/'))).toBe(true)
    expect(graph.nodes.map(node => node.id)).toContain('kb_source/note.md')
  })
})

it('stops every active batch and validates batch size', async () => {
  let notifyStarted
  const started = new Promise(resolve => { notifyStarted = resolve })
  const stops = []
  const runAgent = vi.fn(({ active, progress, onAction }) => new Promise(resolve => {
    const stop = vi.fn(resolve)
    const loop = { stop }
    active.loops.add(loop)
    onAction(progress.index === 0 ? 'read_source' : 'read_wiki')
    stops.push(stop)
    if (stops.length === 2) notifyStarted()
  }))
  const { root, invoke } = await ingestFixture(runAgent)
  for (let i = 0; i < 5; i++) await fs.writeFile(path.join(root, 'kb_source', 'batch-' + i + '.md'), '# Source')
  await expect(invoke('ingest-run', { batchSize: 6 })).resolves.toMatchObject({ success: false, code: 'invalid_batch_size' })
  const run = invoke('ingest-run', { batchSize: 5, requestId: 'batches' })
  await started
  await expect(invoke('ingest-status')).resolves.toMatchObject({
    running: true, completed: 0, total: 6, active: expect.arrayContaining([
      expect.objectContaining({ index: 0, action: 'read_source' }),
      expect.objectContaining({ index: 5, action: 'read_wiki' }),
    ]),
  })
  await expect(invoke('ingest-stop')).resolves.toMatchObject({ success: true })
  await expect(run).resolves.toMatchObject({ stopped: true, done: [] })
  expect(runAgent).toHaveBeenCalledTimes(2)
  for (const stop of stops) expect(stop).toHaveBeenCalledOnce()
})

describe('AI Doc with Claude Code', () => {
  const claudeConfig = () => ({
    defaultProvider: 'p1',
    providers: [
      { id: 'other-claude', type: 'claude_code', settings: { executablePath: 'C:/other/claude.exe' } },
      { id: 'cc', type: 'claude_code', name: 'My Claude', settings: { executablePath: 'C:/mine/claude.exe' } },
    ],
    utilityModel: { provider: 'cc', model: 'haiku' },
  })
  const toolDeps = require('../../agent/modelTasks/toolTask').deps
  const textTask = require('../../agent/modelTasks/claudeText')
  const originalRunner = toolDeps.createRunner
  const originalText = textTask.runClaudeTextTask
  afterEach(() => {
    toolDeps.createRunner = originalRunner
    textTask.runClaudeTextTask = originalText
  })

  it('offers Claude Code without an API key, with the models the tool reported', async () => {
    const modelCache = { cc: { models: [{ id: 'haiku' }] } }
    let paths
    const { invoke, dataDir } = await ingestFixture(vi.fn(), claudeConfig(), {
      paths: () => paths,
      readJSONAsync: async file => file === 'models.json' ? modelCache : { DoCPath: path.join(paths.DATA_DIR, 'vault'), ...claudeConfig() },
    })
    paths = { DATA_DIR: dataDir, CONFIG_FILE: 'config.json', PROVIDER_MODELS_FILE: 'models.json' }
    await expect(invoke('ingest-plan')).resolves.toMatchObject({
      providerReady: true,
      selected: { providerId: 'cc', model: 'haiku' },
      providers: [{ id: 'other-claude', type: 'claude_code' }, { id: 'cc', name: 'My Claude', type: 'claude_code', models: ['haiku'] }],
    })
  })

  it('organizes a source through the restricted tool session of the chosen instance', async () => {
    let options
    toolDeps.createRunner = received => {
      options = received
      return {
        open: async () => ({}),
        prompt: async () => {
          await received.bridgeTools[0].execute('write', {
            operation: 'write_wiki', path: 'wiki/en/note.md',
            content: '---\ntype: summary\ntitle: note\nsources:\n  - kb_source/note.md\nupdated: 2026-11-24\n---\n\nA wiki note.',
          })
          received.onChunk({ type: 'text', text: 'Wrote a note.' })
          return { stopReason: 'end_turn' }
        },
        stop: () => {},
        dispose: async () => {},
      }
    }
    const { root, sender, invoke } = await ingestFixture(undefined, claudeConfig())
    await expect(invoke('ingest-run', { languages: ['en'], requestId: 'cc' })).resolves.toMatchObject({
      success: true, done: ['kb_source/note.md'], failed: [],
    })
    expect(options).toMatchObject({ backend: 'claude-code', restrictedTask: true, model: 'haiku' })
    expect(options.config.providers.map(provider => provider.id)).toEqual(['cc'])
    expect(options.bridgeTools.map(tool => tool.name)).toEqual(['aidoc_wiki'])
    expect(options.systemPrompt).toContain('kb_source/note.md')
    expect(options.cwd).not.toContain(root)
    await expect(fs.readFile(path.join(root, 'wiki', 'en', 'note.md'), 'utf8')).resolves.toContain('A wiki note.')
    expect(sender.send).toHaveBeenCalledWith('aidoc:ingest-progress', expect.objectContaining({ type: 'action', action: 'write_wiki' }))
  })

  it('stops the running tool session', async () => {
    let finish
    const stop = vi.fn(() => finish({ stopReason: 'cancelled' }))
    toolDeps.createRunner = () => ({
      open: async () => ({}), prompt: () => new Promise(resolve => { finish = resolve }), stop, dispose: async () => {},
    })
    const { invoke } = await ingestFixture(undefined, claudeConfig())
    const work = invoke('ingest-run', { languages: ['en'] })
    await vi.waitFor(() => expect(finish).toBeTruthy())
    await invoke('ingest-stop')
    await expect(work).resolves.toMatchObject({ stopped: true, done: [] })
    expect(stop).toHaveBeenCalledOnce()
  })

  it('classifies topics with a restricted text task', async () => {
    const requests = []
    textTask.runClaudeTextTask = vi.fn(async request => {
      requests.push(request)
      return JSON.parse(request.prompt).task === 'framework' ? '{"paths":[["Garden"]]}' : '{"1":["Garden"]}'
    })
    const { root, invoke } = await ingestFixture(undefined, claudeConfig())
    await fs.mkdir(path.join(root, 'wiki', 'en'), { recursive: true })
    await fs.writeFile(path.join(root, 'wiki', 'en', 'trees.md'), '# Trees\n\nApple trees.')
    await expect(invoke('wiki-categorize')).resolves.toMatchObject({ success: true, pages: [{ topics: ['Garden'] }] })
    expect(requests.length).toBeGreaterThan(0)
    expect(requests[0]).toMatchObject({ model: 'haiku', system: expect.any(String) })
    expect(requests[0].config.providers.map(provider => provider.id)).toEqual(['cc'])
    expect(requests[0].signal).toBeInstanceOf(AbortSignal)
  })

  it('classifies using the selected provider and model and remembers the choice', async () => {
    const requests = []
    const writes = []
    const config = claudeConfig()
    let saved = null
    textTask.runClaudeTextTask = vi.fn(async request => {
      requests.push(request)
      return JSON.parse(request.prompt).task === 'framework' ? '{"paths":[["Garden"]]}' : '{"1":["Garden"]}'
    })
    let root
    const fixture = await ingestFixture(undefined, config, {
      readJSONAsync: async () => ({ DoCPath: root, ...config, ...(saved ? { aidocIngestModel: saved } : {}) }),
      writeJSONAtomic: async (file, data) => { writes.push(data); saved = data.aidocIngestModel },
    })
    root = fixture.root
    await fs.mkdir(path.join(root, 'wiki', 'en'), { recursive: true })
    await fs.writeFile(path.join(root, 'wiki', 'en', 'trees.md'), '# Trees\n\nApple trees.')
    await expect(fixture.invoke('wiki-categorize', { force: true, providerId: 'other-claude', model: ' sonnet ' }))
      .resolves.toMatchObject({ success: true })
    expect(requests[0]).toMatchObject({ model: 'sonnet', config: { providers: [expect.objectContaining({ id: 'other-claude' })] } })
    expect(writes[0].aidocIngestModel).toEqual({ providerId: 'other-claude', model: 'sonnet' })
    await expect(fixture.invoke('ingest-plan')).resolves.toMatchObject({ selected: { providerId: 'other-claude', model: 'sonnet' } })
    await expect(fixture.invoke('wiki-categorize', { providerId: 'missing', model: 'x' }))
      .resolves.toMatchObject({ success: false, code: 'invalid_model' })
    expect(writes).toHaveLength(1)
  })
})


it('repairs managed stale source links during a sync with no pending ingest work', async () => {
  const { root, dataDir, source, invoke } = await ingestFixture(null)
  const { sha256Text } = require('../../lib/aidocFrontmatter')
  const registryFile = registryPathFor(dataDir, root)
  const rel = 'wiki/en/repair.md'
  const current = 'kb_source/note.md'
  const old = 'kb_source/03-Agents/note.md'
  const content = `---\ntype: summary\ntitle: note\nsources: [${current}]\nupdated: 2026-11-24\n---\n\n[[${old}|source]]\n`
  const stat = await fs.stat(source)
  const hash = sha256Text(await fs.readFile(source, 'utf8'))
  await fs.mkdir(path.join(root, 'wiki', 'en'), { recursive: true })
  await fs.writeFile(path.join(root, rel), content)
  await fs.mkdir(path.dirname(registryFile), { recursive: true })
  await fs.writeFile(registryFile, JSON.stringify({ version: 1, sources: { [current]: { hash, mtimeMs: stat.mtimeMs, size: stat.size, ingestedAt: '2026-11-24', pages: [rel], langs: { en: { hash, ingestedAt: '2026-11-24', pages: [rel] } } } }, pages: { [rel]: { hash: sha256Text(content), sources: [current] } } }))
  await expect(invoke('ingest-run')).resolves.toMatchObject({ success: true, done: [], updatedPages: [rel] })
  expect(await fs.readFile(path.join(root, rel), 'utf8')).toContain(`[[${current}|source]]`)
})
