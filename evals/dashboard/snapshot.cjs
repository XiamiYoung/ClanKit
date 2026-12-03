/**
 * Turns Langfuse trace data into one dashboard snapshot. Pure helpers; download.cjs does the fetching.
 * Only the categories of the chosen suite are selected. Traces are kept whole (system prompts, messages, tool
 * calls and results); user folders are redacted and details about the machine are dropped from metadata.
 */
const { status } = require('./metrics.js')
const { itemFingerprint } = require('../golden/history.cjs')
const { stepLabel } = require('../driver/appDriver.cjs')
const fs = require('fs')
const path = require('path')

const clip = (text, max = 20000) => (text.length > max ? `${text.slice(0, max)}\n[truncated: ${text.length - max} more characters]` : text)

const HOME = /(?:\/mnt\/c|\/c|[A-Za-z]:)(?:\\+|\/)Users(?:\\+|\/)[^\\/"'\s]+|\/(?:home|Users)\/[^/"'\s]+/g
const redactPaths = text => String(text).replace(HOME, '<home>')

function findSecrets(text, secrets) {
  const found = secrets.flatMap((secret, index) => (secret && secret.length >= 8 && text.includes(secret) ? [`configured secret #${index + 1}`] : []))
  if (/\b(?:sk|pk)-(?:lf-|ant-|or-|proj-)?[A-Za-z0-9_-]{20,}|enc:v1:|eyJ[A-Za-z0-9_-]{20,}\.eyJ/.test(text)) found.push('API-key-shaped text')
  return found
}

const parse = value => {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return value }
}
const text = value => clip(redactPaths(typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value, null, 2)))
const finite = value => (Number.isFinite(value) ? value : null)

/** A table of texts: the same system prompt or tool definition repeats across requests, so each is stored once. */
function createStore() {
  const texts = []
  const known = new Map()
  // Trace contents are kept whole; the limit only guards against a runaway tool result.
  const add = value => {
    if (value === undefined || value === null) return null
    const full = clip(redactPaths(typeof value === 'string' ? value : JSON.stringify(value, null, 2)), 500000)
    if (!known.has(full)) known.set(full, texts.push(full) - 1)
    return known.get(full)
  }
  return { texts, add }
}

const message = (raw, store) => ({
  role: raw.role,
  name: raw.name,
  content: store.add(raw.content),
  reasoning: raw.reasoning_content ? store.add(raw.reasoning_content) : undefined,
  toolCallId: raw.tool_call_id,
  toolCalls: raw.tool_calls?.map(call => ({ id: call.id, name: call.function?.name || call.name, arguments: store.add(call.function?.arguments ?? call.input) })),
})

const MACHINE = /^(resourceAttributes|scope)(\.|$)/

/** One observation as the page shows it. A model request is split into its messages, tools, parameters and reply. */
function node(observation, parent, origin, store) {
  const input = parse(observation.input)
  const output = parse(observation.output)
  const metadata = Object.entries(parse(observation.metadata) || {}).filter(([key]) => !MACHINE.test(key))
  const result = {
    parent,
    name: observation.name,
    type: observation.type,
    level: observation.level,
    statusMessage: observation.statusMessage ? text(observation.statusMessage) : undefined,
    model: observation.model || undefined,
    startMs: finite(Date.parse(observation.startTime) - origin),
    durationMs: finite(Date.parse(observation.endTime) - Date.parse(observation.startTime)),
    inputTokens: finite(observation.usageDetails?.input),
    outputTokens: finite(observation.usageDetails?.output),
    metadata: metadata.length ? store.add(Object.fromEntries(metadata)) : null,
  }
  if (observation.type === 'GENERATION' && Array.isArray(input?.messages)) {
    const { messages, tools, system, ...params } = input
    result.messages = [...(system ? [{ role: 'system', content: system }] : []), ...messages].map(raw => message(raw, store))
    result.tools = (tools || []).map(tool => ({ name: tool.function?.name || tool.name || tool.type, definition: store.add(tool) }))
    result.params = store.add(params)
  } else result.input = store.add(input)
  if (observation.type === 'GENERATION' && output?.role) result.reply = { ...message(output, store), finishReason: output.finish_reason ?? output.stop_reason }
  else result.output = store.add(output)
  return result
}

/** Every observation of a trace, the experiment root first, each pointing at its parent's position. */
function buildTrace(root, observations, store) {
  const ordered = [root, ...observations.filter(o => o !== root).sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)))]
  const position = new Map(ordered.map((o, index) => [o.id, index]))
  const origin = Date.parse(root.startTime)
  return ordered.map((o, index) => node(o, index ? position.get(o.parentObservationId) ?? 0 : null, origin, store))
}

/** What the chat looked like: earlier messages, then each turn with its tool calls and the replies. */
function buildConversation(input, output, question, store) {
  const entry = (role, content, name) => ({ role, name, content: store.add(content ?? '') })
  const scenario = input.scenario || {}
  const earlier = (scenario.history || scenario.legacyChat?.messages || input.history || []).map(m => entry(m.role, m.content))
  if (scenario.filler) earlier.push(entry('note', `Generated filler messages followed here to lengthen the chat: ${JSON.stringify(scenario.filler)}`))
  if (!output.turns?.length) return [...earlier, entry('user', question), entry('assistant', output.response || output.error)]
  return [...earlier, ...output.turns.flatMap((turn, index) => [
    ...(output.events || []).filter(e => e.turn === index && e.type === 'memory')
      .map(e => entry('note', `Memory extraction ${e.triggered ? 'ran' : 'did not run'}. Stored: ${JSON.stringify(e.memories || {})}`)),
    entry('user', turn.user),
    ...(output.events || []).filter(e => e.turn === index && (e.type === 'tool_call' || e.type === 'tool_result'))
      .map(e => entry(e.type, e.type === 'tool_call' ? e.input : e.result, [e.agentId, e.name].filter(Boolean).join(' · '))),
    ...(turn.replies?.length ? turn.replies.map(r => entry('assistant', r.content, r.agentId)) : [entry('assistant', turn.response)]),
  ])]
}

/** What the case is graded against: per dimension, its code checks and what the judge is told. */
function buildExpected({ expectedOutput = {}, metadata = {} }, rubrics) {
  const { checks = {}, criteria = {} } = expectedOutput
  const judged = Object.keys(metadata).filter(key => key.startsWith('judge_') && metadata[key] === 'yes').map(key => key.slice('judge_'.length))
  return [...new Set([...Object.keys(checks), ...Object.keys(criteria), ...judged])].map(dimension => ({
    dimension,
    checks: JSON.parse(redactPaths(JSON.stringify(checks[dimension] || []))),
    ...(criteria[dimension] ? { criterion: text(criteria[dimension]) }
      : judged.includes(dimension) && rubrics[dimension] ? { rubric: text(rubrics[dimension]) } : {}),
  }))
}

/**
 * The dataset item a run used. `sources` are item lists, the one committed with the run first; a recorded
 * fingerprint picks whichever matches it, so an edited case is never shown with another version's expectations.
 */
function matchDatasetItem({ id, fingerprint }, sources) {
  if (!fingerprint) return sources[0]?.find(item => item.id === id)
  return sources.flatMap(items => items.filter(item => item.id === id)).find(item => itemFingerprint(item) === fingerprint)
}

/** One case row from its history entry (which dimensions apply) and its Langfuse trace (content and scores). */
function buildCase({ suite, item, observations, scores, dataset, rubrics = {}, adapt }, store = createStore()) {
  const root = observations.find(o => o.name === 'experiment-item-run')
  if (!root) throw new Error(`${item.id}: the trace has no experiment root observation`)
  const input = parse(root.input) || {}
  const output = parse(root.output) || {}
  const turns = input.scenario?.userTurns
  const asked = turns ? turns.map(turn => (typeof turn === 'string' ? turn : turn.text || stepLabel(turn)))
    : output.turns?.length > 1 ? output.turns.map(turn => turn.user) : [input.prompt]
  const question = asked.join('\n\n')
  const history = input.scenario?.history || input.scenario?.legacyChat?.messages || input.history || []
  const latest = {}
  const own = scores.filter(s => (s.subject?.kind === 'observation' ? s.subject.id : s.observationId) === root.id)
  for (const score of own.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)))) {
    latest[score.name] = { value: score.value, comment: text(score.comment), ...(typeof score.value === 'string' ? { label: score.value } : score.stringValue ? { label: score.stringValue } : {}) }
  }
  // Runs that did not record their own usage are summed from the model requests.
  const requests = observations.filter(o => o.type === 'GENERATION')
  const used = key => (requests.length && requests.every(o => Number.isFinite(o.usageDetails?.[key])) ? requests.reduce((total, o) => total + o.usageDetails[key], 0) : null)
  const built = {
    id: item.id,
    suite,
    critical: item.critical === true,
    knownGap: item.knownGap || null,
    outcome: item.outcome,
    graded: item.graded !== false,
    dimensions: item.dimensions,
    fingerprint: item.fingerprint,
    efficiency: item.efficiency
      ? Object.fromEntries(['calls', 'cacheReadTokens', 'systemChars', 'toolsChars'].map(key => [key, finite(item.efficiency[key])]))
      : null,
    requestIssues: Array.isArray(output.requestIssues) ? output.requestIssues.map(text) : undefined,
    scores: latest,
    expected: dataset ? buildExpected(dataset, rubrics) : undefined,
    input: text(question),
    history: history.map(message => ({ role: message.role, content: text(message.content) })),
    output: text(output.judgeReply || output.response || output.error),
    durationMs: finite(output.durationMs ?? item.efficiency?.durationMs),
    inputTokens: finite(output.efficiency?.inputTokens ?? item.efficiency?.inputTokens ?? used('input')),
    outputTokens: finite(output.efficiency?.outputTokens ?? item.efficiency?.outputTokens ?? used('output')),
    traceUrl: item.traceUrl,
    sessionId: root.sessionId || undefined,
    conversation: buildConversation(input, output, question, store),
    trace: buildTrace(root, observations, store),
  }
  // A suite with its own scoring says which dimensions count, what each case expects and what to show beside them.
  return adapt ? { ...built, ...adapt({ dataset, output, scores: latest, rubrics, store, redact: redactPaths }) } : built
}

/** The history records that make up one batch: the latest full run of each of the suite's categories. */
function selectRecords(records, batch, categories) {
  const latest = new Map()
  for (const record of records) {
    if (record.versions?.batch !== batch || !record.full || !categories.includes(record.suite)) continue
    if (!latest.has(record.suite) || latest.get(record.suite).startedAt < record.startedAt) latest.set(record.suite, record)
  }
  if (!latest.size) throw new Error(`No full run record for batch "${batch}"`)
  return [...latest.values()].sort((a, b) => a.suite.localeCompare(b.suite))
}

/** Every record of a rerun batch, oldest first: reruns usually cover single cases, so partial runs count. */
function selectRerunRecords(records, batch, categories) {
  const found = records.filter(record => record.versions?.batch === batch && categories.includes(record.suite))
  if (!found.length) throw new Error(`No run record for batch "${batch}"`)
  return found.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
}

/** Why a rerun may not stand in for results of the base run of its suite, or null when it may. */
function rerunProblem({ datasetVersion, versions }, baseRun) {
  if (!baseRun) return 'the base batch has no run of this category'
  if (versions.model !== baseRun.model || versions.provider !== baseRun.provider) return `the answering model differs from the base (${baseRun.model})`
  if (JSON.stringify(versions.judgeVersions) !== JSON.stringify(baseRun.judgeVersions)) return 'the judge differs from the base'
  if (datasetVersion !== baseRun.datasetVersion) return `the dataset version differs from the base (${baseRun.datasetVersion})`
  return null
}

/** One row per case from several attempts: a failed attempt wins, so a lucky retry cannot hide it. */
function mergeAttempts(cases) {
  const byId = new Map()
  for (const item of cases) byId.set(item.id, [...(byId.get(item.id) || []), item])
  return [...byId.values()].map(attempts => {
    const failed = attempts.filter(item => status(item) !== 'pass')
    return { ...(failed.at(-1) || attempts.at(-1)), rerun: { runs: attempts.length, passed: attempts.length - failed.length } }
  })
}

function readSnapshots(directory) {
  if (!fs.existsSync(directory)) return []
  return fs.readdirSync(directory).filter(name => name.endsWith('.js')).sort().map(name => {
    const body = fs.readFileSync(path.join(directory, name), 'utf8')
    return JSON.parse(body.slice(body.indexOf('.push(') + '.push('.length, body.lastIndexOf(')')))
  })
}

/** What decides whether two runs of a suite can be compared. */
function runSetup({ datasetVersion, versions }) {
  const { provider, evaluatorVersion, judgeVersions } = versions
  return { datasetVersion, provider, evaluatorVersion, judgeVersions }
}

/** Adds one snapshot file, never replacing one. */
function writeSnapshot(snapshot, directory) {
  fs.mkdirSync(directory, { recursive: true })
  const name = `${snapshot.downloadedAt.replace(/[:.]/g, '-')}-${snapshot.batch.replace(/[^A-Za-z0-9_-]/g, '_')}.js`
  const file = path.join(directory, name)
  const body = `(window.EVAL_SNAPSHOTS = window.EVAL_SNAPSHOTS || []).push(${JSON.stringify(snapshot, null, 1)})\n`
  fs.mkdirSync(directory, { recursive: true })
  fs.writeFileSync(file, body, { flag: 'wx' })
  return file
}

module.exports = { redactPaths, findSecrets, buildCase, selectRecords, writeSnapshot, runSetup, createStore, matchDatasetItem, selectRerunRecords, rerunProblem, mergeAttempts, readSnapshots }
