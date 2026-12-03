/**
 * After the experiment finishes, ask Langfuse: "did you really store everything?"
 *
 * Langfuse ingests data asynchronously, and managed scoring happens even later (a rule fires, the
 * Lambda runs, the score is written). So we poll the API until the trace and the scores are all there.
 */
const { readManagedScores } = require('./managedEvaluation.cjs')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Check the shape of the trace tree. Expected:
 *
 *   experiment-item-run        (root, created by the Langfuse experiment SDK)
 *   └── agent.run  (AGENT)     (created by the AgentLoop instrumentation)
 *       ├── llm.request (GENERATION) ...
 *       └── <tool name> (TOOL) ...
 *
 * Throws while something is missing so the caller keeps waiting.
 */
function inspectTrace(observations, { modelOptional = false } = {}) {
  const root = observations.find(o => o.name === 'experiment-item-run')
  if (!root) throw new Error('Waiting for the experiment root observation')
  const agents = observations.filter(o => o.type === 'AGENT')
  const generations = observations.filter(o => o.type === 'GENERATION')
  const tools = observations.filter(o => o.type === 'TOOL')
  if (!modelOptional && agents.length === 0) throw new Error('Waiting for the AGENT observation')
  const agentIds = new Set(agents.map(agent => agent.id))
  // A sub-agent run (dispatch_subagent) is an AGENT nested under another AGENT; only top-level runs hang off the root.
  const topLevel = agents.filter(agent => !agentIds.has(agent.parentObservationId))
  if ((!modelOptional && topLevel.length === 0) || topLevel.some(agent => agent.parentObservationId !== root.id)) throw new Error('The agent run is not attached to the experiment root')
  if ([...generations, ...tools].some(o => !agentIds.has(o.parentObservationId))) throw new Error('A model or tool call is not attached to an agent run')
  if (!modelOptional && generations.length === 0) throw new Error('Waiting for model call observations')

  const usageKnown = generations.every(g => Number.isFinite(g.usageDetails?.input) && Number.isFinite(g.usageDetails?.output))
  return {
    rootObservationId: root.id,
    agentRuns: topLevel.length,
    generationCount: generations.length,
    toolCount: tools.length,
    inputTokens: usageKnown ? generations.reduce((sum, g) => sum + g.usageDetails.input, 0) : null,
    outputTokens: usageKnown ? generations.reduce((sum, g) => sum + g.usageDetails.output, 0) : null,
  }
}

/** Every observation of one trace. A long run does not fit one page, and its root may be on a later one. */
async function traceObservations(client, query) {
  const all = []
  let cursor
  do {
    const page = await client.api.observations.getMany({ ...query, limit: 100, ...(cursor ? { cursor } : {}) })
    all.push(...page.data)
    cursor = page.meta?.cursor
  } while (cursor)
  return all
}

/** Poll until the trace tree and all managed scores are available (or give up). */
async function waitForTraceAndScores(client, { traceId, startedAt, scoreNames, optionalScoreNames, managed, modelOptional = false, attempts = 90, intervalMs = 1500, log = () => {} }) {
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const window = { fromStartTime: startedAt, toStartTime: new Date(Date.now() + 60000).toISOString() }
      const observations = await traceObservations(client, { ...window, traceId, fields: 'core,basic,usage,model' })
      const trace = inspectTrace(observations, { modelOptional })
      const scores = await readManagedScores(client.api, { traceId, observationId: trace.rootObservationId, scoreNames, optionalScoreNames, ...managed })
      return { trace, scores }
    } catch (error) {
      lastError = error
      if (attempt === 1 || attempt % 10 === 0) log(`  waiting (${attempt}/${attempts}): ${error.message}`)
    }
    await sleep(intervalMs)
  }
  throw lastError
}

/**
 * Did Langfuse store our session id and user id on this trace? Asks for the trace's observations
 * filtered by both, so a non-empty answer means both were attached. Retries briefly for async ingestion.
 */
async function confirmIdentity(client, { traceId, sessionId, userId, startedAt, attempts = 20, intervalMs = 1500 }) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const window = { fromStartTime: startedAt, toStartTime: new Date(Date.now() + 60000).toISOString() }
    const { data } = await client.api.observations.getMany({ ...window, traceId, sessionId, userId, fields: 'core,basic', limit: 1 })
    if (data.length > 0) return true
    await sleep(intervalMs)
  }
  return false
}

module.exports = { inspectTrace, waitForTraceAndScores, confirmIdentity }
