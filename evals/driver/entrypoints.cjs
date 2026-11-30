'use strict'

const fs = require('fs')
const path = require('path')

// The test harness substitutes only the transport; the production IM router performs the work.
async function runIm({ router, chatStore, chat, prompt }) {
  const sent = []
  const notices = []
  await router.routeMessage({ chatId: chat.id, userText: prompt, displayName: 'Eval User',
    sendToIM: async text => sent.push(text), notifyRenderer: (name, data) => notices.push({ name, data }) })
  const messages = chatStore.getMessages(chat.id)
  const reply = messages.filter(message => message.role === 'assistant').at(-1)
  const response = sent.join('\n')
  const completed = Boolean(reply && !reply.isError && !reply.errorDetail && !reply.streaming && response && response === reply.content.trim())
  return { outcome: completed ? 'completed' : 'error', error: completed ? null : 'IM reply was not delivered and persisted', response,
    turns: [{ user: prompt, response, replies: reply ? [{ agentId: reply.agentId, content: reply.content }] : [] }], events: [], violations: [] }
}

// Trigger a scheduled execution directly, as the scheduler callback does, without a wall-clock wait.
async function runSchedule({ scheduler, store, chat, prompt }) {
  const task = { id: 'eval-task', name: 'Eval task', prompt }
  const plan = { id: 'eval-plan', name: 'Eval plan', enabled: true, schedule: { type: 'cron', cron: '0 9 * * *' },
    steps: [{ id: 'step-1', taskId: task.id, defaultAgentIds: [chat.systemAgentId] }] }
  store.saveTask(task)
  store.savePlan(plan)
  const runId = await scheduler.executePlan(plan, 'schedule')
  const record = store.getRunById(runId)
  const step = record?.stepResults?.[0]
  const response = step?.output || ''
  const completed = record?.status === 'completed' && record.triggeredBy === 'schedule' && record.stepResults?.length === 1 && step?.status === 'done' && !!response
  return { outcome: completed ? 'completed' : 'error', error: completed ? null : 'Scheduled execution or its stored result failed', response,
    turns: [{ user: prompt, response, replies: [] }], events: [], violations: [] }
}

// Use the production ingest and graph IPC handlers; inputs are synthetic files within the eval root.
async function runAiDoc({ ipc, root, files, prompt }) {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.resolve(root, rel)
    const inside = path.relative(root, target)
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || !inside.startsWith(`kb_source${path.sep}`)) throw new Error('Invalid AI Doc source path')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
  const ingest = await ipc('aidoc:ingest-run', { root, languages: ['en'] })
  if (!ingest.success || ingest.failed?.length || !ingest.done?.length || ingest.indexError) throw new Error(`AI Doc ingest failed: ${ingest.code || ingest.error || JSON.stringify(ingest.failed || [])}`)
  const pages = await ipc('aidoc:wiki-pages', { root })
  const graph = await ipc('aidoc:graph-data', { root })
  if (!pages.success || !graph.success) throw new Error('AI Doc wiki or graph read failed')
  const articles = (pages.pages || []).filter(page => !/(?:^|\/)(?:index|log|SCHEMA)\.md$/i.test(page.rel))
  const bodies = []
  for (const page of articles) {
    const result = await ipc('aidoc:wiki-page', { root, rel: page.rel })
    if (!result.success || !result.page) throw new Error(`Cannot read wiki page ${page.rel}`)
    bodies.push({ rel: page.rel, body: result.page.body })
  }
  const sources = Object.keys(files).map(rel => rel.replace(/\\/g, '/'))
  const linkedSources = sources.filter(source => graph.links.some(link => (link.source === source && articles.some(page => page.rel === link.target)) || (link.target === source && articles.some(page => page.rel === link.source))))
  const response = JSON.stringify({ pages: bodies, graph: { nodes: graph.nodes.map(node => node.id), links: graph.links }, linkedSources })
  return { outcome: 'completed', error: null, response, turns: [{ user: prompt, response, replies: [] }], events: [], violations: [] }
}

// A fixed vault tests graph construction independently of model-generated page names.
async function runAiDocGraph({ ipc, root, files, prompt }) {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.resolve(root, rel)
    const inside = path.relative(root, target)
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || !inside.startsWith(`wiki${path.sep}`)) throw new Error('Invalid AI Doc wiki path')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
  const indexed = await ipc('aidoc:index-update', { root })
  const graph = await ipc('aidoc:graph-data', { root })
  if (!indexed.success || !graph.success) throw new Error('AI Doc graph indexing failed')
  const response = JSON.stringify({ nodes: graph.nodes.map(node => node.id), links: graph.links })
  return { outcome: 'completed', error: null, response, turns: [{ user: prompt, response, replies: [] }], events: [], violations: [] }
}

module.exports = { runIm, runSchedule, runAiDoc, runAiDocGraph }
