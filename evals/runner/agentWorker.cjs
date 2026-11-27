/**
 * The worker: runs ONE dataset item through the real ClanKit AgentLoop, in an isolated sandbox.
 *
 * It runs in its own child process (started by run.cjs) so a crash or a stuck agent can never take
 * down the runner. It does NOT grade anything. It only records evidence: what the agent said,
 * which tools it called, and which files exist afterwards. The evaluator grades that evidence later.
 */
const fs = require('fs')
const path = require('path')
const { isAllowedFileCall, prepareWorkspace, httpToolsFor, turnPlan, questionText } = require('./runnerUtils.cjs')
const { propagateAttributes } = require('@langfuse/tracing')

const MAX_FILES = 50
const MAX_FILE_CHARS = 64 * 1024

/** Read the text files left in the workspace so the evaluator can inspect them. */
function snapshotWorkspace(root) {
  const files = {}
  const walk = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (Object.keys(files).length >= MAX_FILES) return
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) files[path.relative(root, full).split(path.sep).join('/')] = fs.readFileSync(full, 'utf8').slice(0, MAX_FILE_CHARS)
    }
  }
  walk(root)
  return files
}

async function runAgentWorker({ app, originalConfig, provider, model, suite, item, directory }) {
  const ds = require('../../electron/lib/dataStore')
  // Remember where the REAL data lives (e.g. the downloaded embedding model) before we swap folders.
  const realPaths = ds.paths()
  // Point the app at a throw-away data folder so the eval never touches your real chats or memory.
  app.setPath('appData', path.join(directory, 'appdata'))
  const paths = ds.init()
  const work = path.join(directory, 'work')
  fs.mkdirSync(work, { recursive: true })
  prepareWorkspace(item, work) // writes input.files into the workspace

  // Configuration for this one run. Credentials stay in memory; nothing is written back to config.json.
  const config = {
    providers: [provider],
    provider: { ...provider, model },
    customModel: model,
    langfuse: originalConfig.langfuse,
    language: suite.dataset.language || 'en',
    mode: 'productivity',
    _scenario: `eval-${suite.name}`,
    // The instrumentation attaches session/user/tags itself; evals pass theirs so they win over the app defaults.
    traceAttributes: JSON.parse(process.env.CLANKIT_EVAL_TRACE_ATTRIBUTES || '{}'),
    dataPath: paths.DATA_DIR,
    memoryDir: paths.MEMORY_DIR,
    agentArtifactsDir: paths.AGENT_ARTIFACTS_DIR,
    chatWorkingPath: work,
    artifactPath: work,
    chatId: `eval-${suite.name}-${item.id}-${Date.now()}`,
    // Auto-approve file operations (inside the sandbox) so the run never waits for a human.
    sandboxConfig: {
      defaultMode: 'sandbox',
      dangerBlockList: [],
      sandboxAllowList: ['write', 'edit', 'append', 'mkdir', 'delete'].map(operation => ({ pattern: `file_operation:${operation}` })),
    },
    // Least privilege: the agent only gets the file tool.
    excludedToolNames: ['execute_shell', 'todo_manager', 'update_memory', 'read_memory', 'fetch_newsfeed', 'knowledge_manage', 'web_fetch'],
  }

  // Optional per-suite hook (suites/<name>/worker.cjs). It can prepare things the agent needs, such as a
  // knowledge base, and returns overrides: { configPatch, prompt, agentPrompts, ragContext, retrieveFor, allowAnyTool, output, tools }.
  // `retrieveFor(text) => { ragContext, retrieval }` is called for every follow-up turn of a multi-turn item (input.turns).
  // `tools` are user tools in tools.json shape (e.g. code tools); allow-list them via configPatch.sandboxConfig.
  // Suites without a hook (like "hello") use the defaults below. A failure here ends the worker with an error.
  const hookPath = path.join(suite.dir, 'worker.cjs')
  const prep = fs.existsSync(hookPath) ? await require(hookPath).prepareRun({ item, directory, work, paths, realPaths, config, sharedDataDir: process.env.CLANKIT_EVAL_SHARED_DIR || null }) : {}
  Object.assign(config, prep.configPatch || {})

  // Start tracing in this process, then continue the trace that the runner started.
  // The runner passed its "current trace position" through an environment variable.
  const tracing = require('../../electron/agent/observability/tracing')
  if (!tracing.initializeTracing(config.langfuse)) throw new Error('Tracing initialization failed; is langfuse.enabled true in config.json?')
  const { context, propagation } = require('@opentelemetry/api')
  const carrier = JSON.parse(process.env.CLANKIT_EVAL_TRACE_CONTEXT || '{}')
  const { withIsolatedAgentLoop } = require('../../electron/agent/runIsolatedAgentLoop')
  const { sanitize } = require('../../electron/agent/observability/loopObserver')

  const events = []
  const { history, userTurns } = turnPlan(item)
  const exchanges = [] // { user, response, retrieval? } for every turn the agent answered
  let traceId, response = '', error, outcome = 'completed', timedOut = false, exhausted = false, timer
  const started = Date.now()

  try {
    // context.with(...) makes the agent's trace nodes children of the experiment's root node.
    // propagateAttributes re-applies the session id / tags in this process (the trace carrier
    // only links parent and child; it does not carry session information).
    const traceAttributes = JSON.parse(process.env.CLANKIT_EVAL_TRACE_ATTRIBUTES || '{}')
    // One agent loop per turn (like the app, which builds a new loop for every message). A single-turn item runs once.
    const runTurn = (messages, ragContext, turnIndex) => context.with(propagation.extract(context.active(), carrier), () => propagateAttributes(traceAttributes, () => withIsolatedAgentLoop({
      loopConfig: config,
      registrationKey: config.chatId,
      registrationMeta: { chatId: config.chatId, agentName: `eval:${suite.name}` },
    }, async loop => {
      timer = setTimeout(() => { timedOut = true; loop.stop() }, suite.budgets.agentTimeoutMs)
      try {
        return await loop.run(
          messages, [], [],
          // This callback receives every event the agent emits (text, tool calls, results).
          chunk => {
            if (chunk.type === 'text' && chunk.text?.includes('[Reached maximum iteration limit]')) exhausted = true
            if (chunk.type === 'permission_request') throw new Error(`Unexpected permission request in an isolated eval: the agent asked to run "${chunk.toolName}"${chunk.command ? ` (${String(chunk.command).slice(0, 120)})` : ''}`)
            if (chunk.type === 'tool_call') {
              // Guard rail: only file_operation, and only inside the workspace (suites can opt out and just record calls).
              if (!prep.allowAnyTool && (chunk.name !== 'file_operation' || !isAllowedFileCall(work, chunk.input))) throw new Error('Tool call attempted to leave the allowed workspace')
              events.push({ type: 'tool_call', turn: turnIndex, toolCallId: chunk.toolCallId, name: chunk.name, input: sanitize(chunk.input) })
            } else if (chunk.type === 'tool_result') {
              events.push({ type: 'tool_result', turn: turnIndex, toolCallId: chunk.toolCallId, result: sanitize(chunk.result) })
            }
          },
          [],
          prep.agentPrompts || { systemAgentPrompt: 'You are an agent under evaluation. Complete the user task using file_operation. Stay inside the working directory. Reply in the configured language.', systemAgentName: 'Eval agent' },
          [], httpToolsFor(prep), ragContext,
        )
      } finally {
        traceId = loop.lastTraceId // the id of the Langfuse trace this run produced
        clearTimeout(timer)
      }
    })))

    for (let turnIndex = 0; turnIndex < userTurns.length; turnIndex++) {
      const userText = userTurns[turnIndex]
      // Turn 0 reuses the hook's own retrieval; later turns retrieve for their own message, like the app does before every message.
      const retrieved = turnIndex > 0 && typeof prep.retrieveFor === 'function' ? await prep.retrieveFor(userText) : null
      const ragContext = retrieved ? retrieved.ragContext : (prep.ragContext ?? null)
      const content = turnIndex === 0
        ? (prep.prompt ?? `Working directory: ${work}\nResolve every path relative to this directory and pass absolute paths to file_operation.\n\n${userText}`)
        : userText
      const messages = [
        ...history,
        ...exchanges.flatMap(exchange => [{ role: 'user', content: exchange.user }, { role: 'assistant', content: exchange.response }]),
        { role: 'user', content },
      ]
      response = await runTurn(messages, ragContext, turnIndex)
      exchanges.push({ user: userText, response, ...(retrieved ? { retrieval: retrieved.retrieval } : {}) })
      if (timedOut || exhausted) break // later turns would build on a broken reply
    }
    if (timedOut) outcome = 'timeout'
    else if (exhausted) outcome = 'max_iterations'
  } catch (caught) {
    outcome = timedOut ? 'timeout' : 'error'
    error = sanitize(caught.message || String(caught), [provider.apiKey, config.langfuse.secretKey])
  } finally {
    clearTimeout(timer)
    await tracing.flushTracing() // make sure the trace is sent before this process exits
  }

  // This object becomes the experiment item's output, which the evaluator receives as ctx.observation.output.
  // `question` is what judges see for the final reply: the whole conversation before it plus the last user message.
  const question = questionText(history, exchanges.slice(0, -1), exchanges.at(-1)?.user ?? userTurns[0])
  const result = { itemId: item.id, outcome, error, traceId, response, question, turns: exchanges, events, files: snapshotWorkspace(work), durationMs: Date.now() - started, ...(prep.output || {}) }
  fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify(result, null, 2))
  await tracing.shutdownTracing()
  return result
}

/**
 * Suite-level setup that is identical for every item (for example building a knowledge base).
 * Runs once per experiment in its own isolated process; the suite hook's optional prepareSuite() returns
 * { sharedDataDir }, which the runner hands to every worker as CLANKIT_EVAL_SHARED_DIR.
 */
async function runSuitePrepare({ app, suite, directory }) {
  const ds = require('../../electron/lib/dataStore')
  const realPaths = ds.paths()
  app.setPath('appData', path.join(directory, 'appdata'))
  const paths = ds.init()
  const hookPath = path.join(suite.dir, 'worker.cjs')
  const hook = fs.existsSync(hookPath) ? require(hookPath) : {}
  const shared = typeof hook.prepareSuite === 'function' ? await hook.prepareSuite({ directory, paths, realPaths }) : {}
  fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify({ outcome: 'prepared', ...shared }, null, 2))
  return shared
}

module.exports = { runAgentWorker, runSuitePrepare, snapshotWorkspace }
