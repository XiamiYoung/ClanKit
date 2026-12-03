/**
 * Eval runner entry point. One command runs any suite:
 *
 *   & .\node_modules\electron\dist\electron.exe evals\runner\run.cjs <suite> [--provider ID] [--model MODEL] [--judge chatgpt|langfuse]
 *   Answers and judging default to ChatGPT Plan. "--judge langfuse" uses the judge model set in golden/llm-judges.cjs.
 *
 * It must run under Electron (not plain node) because it reads the app's encrypted config.json.
 *
 * Read main() from top to bottom; each numbered step is one stage of the pipeline:
 *
 *   1 load suite -> 2 connect -> 3 upload dataset -> 4 register evaluator in Langfuse
 *   -> 5 run experiment (agent runs inside a child "worker" process) -> 6 flush
 *   -> 7 wait for Langfuse to grade, then verify the trace and scores -> 8 report
 *
 * The same file also serves as the worker: run.cjs started with --worker runs one item and exits.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { execFileSync } = require('child_process')

const { loadSuite, listSuites, itemBudgets } = require('./suite.cjs')
const { syncDataset } = require('./datasetSync.cjs')
const { buildEvaluatorSource } = require('./evaluatorSource.cjs')
const { ensureManagedEvaluation } = require('./managedEvaluation.cjs')
const { waitForTraceAndScores, confirmIdentity } = require('./verify.cjs')
const { spawnCase } = require('./runnerUtils.cjs')
const { resolveSmokeModel } = require('./langfuse-smoke.cjs')
const { buildHistoryRecord, writeHistoryRecord, fileStamp } = require('../golden/history.cjs')
const { EXCLUDED_TOOLS } = require('../driver/appDriver.cjs')
const { categoryOf } = require('./sets.cjs')
const { JUDGE_MODEL, judgeItem, chatgptCompletion } = require('./localJudge.cjs')
const { MODEL_CONFIG } = require('../golden/llm-judges.cjs')
const { propagateAttributes } = require('@langfuse/tracing')

const hash = value => crypto.createHash('sha256').update(value).digest('hex')

// Used when no --provider is given: the ChatGPT Plan provider in config.json with this model.
const DEFAULT_EVAL_PROVIDER = 'openai_chatgpt'
const DEFAULT_EVAL_MODEL = 'gpt-6-luna'

// Langfuse "user" attached to every eval trace, so eval traffic is separated from real usage on the
// Users page. Deliberately generic: do not put personal data here.
const EVAL_USER_ID = 'clankit-eval'

/**
 * One experiment run = one Langfuse session, so the Sessions page groups all items of a run.
 * Langfuse limits session ids to 200 characters.
 */
function buildSessionId(suiteName, runName) {
  return `eval:${runName}`.slice(0, 200)
}

/**
 * Attributes stamped on every trace of one run. `version` carries the run name: a score has no session, so a dashboard
 * that groups scores by run has to use a trace attribute, and version is the one that exists for every trace.
 */
function runTraceAttributes(suiteName, runName) {
  return {
    sessionId: buildSessionId(suiteName, runName),
    userId: EVAL_USER_ID,
    version: runName.slice(0, 200),
    tags: ['eval', suiteName],
    metadata: { suite: suiteName },
  }
}

/**
 * Trace attributes for one dataset item: the run-wide attributes plus tags for the item's category and grader, so a
 * Langfuse dashboard can break scores down by them. Returns a new object; the shared one is not changed.
 */
function itemTraceAttributes(base, item) {
  const { category, evaluator } = item?.metadata || {}
  return { ...base, tags: [...base.tags, ...(category ? [`category:${category}`] : []), ...(evaluator ? [`grader:${evaluator}`] : [])] }
}

/**
 * Langfuse takes a trace's tags from its root span, and the root is created by the experiment SDK before the task runs.
 * Setting the attribute on the active span (the root, while the task runs) is the only way to add per-item tags to the trace.
 */
function applyTraceTags(span, tags) {
  span?.setAttribute('langfuse.trace.tags', tags)
}

/** Versions of the scoring code the run used. Two runs are only comparable when these match. */
function scoringVersions(managed) {
  return {
    evaluatorVersion: managed.evaluatorVersion,
    judgeVersions: Object.fromEntries((managed.judges || []).map(judge => [judge.key, judge.version])),
  }
}

/** The scores the runner waits for: the suite's, the code-graded extras, and the ones the item declares. */
function requiredScoreNames(suite, itemId) {
  const metadata = suite.dataset.items.find(item => item.id === itemId)?.metadata
  const code = metadata?.evaluator === 'llm' ? [] : suite.evaluator.codeItemScoreNames || []
  return [...suite.evaluator.scoreNames, ...code, ...(metadata?.scoreNames || [])]
}

/** The judges that grade one item: chosen per judge by metadata, or all of them for an "llm" item. */
function itemJudges(suite, itemId) {
  const metadata = suite.dataset.items.find(item => item.id === itemId)?.metadata
  return (suite.llmJudges || []).filter(judge => (judge.metadataKey ? metadata?.[judge.metadataKey] === 'yes' : metadata?.evaluator === 'llm'))
}

/** Pick provider + model: command-line flags win. A named provider answers with its own model unless --model is given. */
function pickModel(config, args) {
  if (!args.provider) return resolveSmokeModel(config, { provider: DEFAULT_EVAL_PROVIDER, model: args.model || DEFAULT_EVAL_MODEL })
  const named = (config.providers || []).find(item => item.id === args.provider || item.type === args.provider)
  return resolveSmokeModel(config, { provider: args.provider, model: args.model || named?.model })
}

function parseArgs(argv) {
  const args = { suite: undefined, judge: 'chatgpt' }
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (['--provider', '--model', '--judge', '--worker', '--run-dir', '--items'].includes(token)) {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`${token} needs a value`)
      args[token.slice(2)] = argv[++i]
    } else if (token === '--prepare') {
      args.prepare = true // internal: build the suite's shared data once, then exit
    } else if (!token.startsWith('--') && !args.suite) {
      args.suite = token
    } else {
      throw new Error(`Unknown argument: ${token}`)
    }
  }
  if (!['chatgpt', 'langfuse'].includes(args.judge)) throw new Error('--judge must be chatgpt or langfuse')
  if (!args.suite) throw new Error(`Usage: run.cjs <suite> [--provider ID] [--model MODEL] [--items id1,id2]. Available suites: ${listSuites().join(', ') || '(none)'}`)
  return args
}

/** Read the real ClanKit config.json (credentials are decrypted in memory only; never written back). */
async function loadSourceConfig(app) {
  app.setName('ClanKit')
  app.setPath('userData', path.join(app.getPath('appData'), 'clankit'))
  await app.whenReady()
  const dataStore = require('../../electron/lib/dataStore')
  const paths = dataStore.init()
  return dataStore.readJSON(paths.CONFIG_FILE, {})
}

/** Facts about the code under test, saved on the experiment so two runs can be compared later. */
function describeCodeVersion() {
  const git = args => execFileSync('git', args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  return {
    gitCommit: git(['rev-parse', 'HEAD']).trim(),
    dirtyDiffHash: hash(git(['diff', '--binary'])), // changes if you have uncommitted edits
  }
}

/**
 * One { expected, predicted } pair per item for the run-level F1. The label comes from whoever graded the item:
 * the rule label recorded in the decision_correct comment for "code" items, the blind LLM judge label for "llm" items.
 */
function decisionPairs(items, suite) {
  const datasetItems = Object.fromEntries(suite.dataset.items.map(item => [item.id, item]))
  const judge = suite.llmJudges.find(item => item.key === 'decision')
  return items.map(entry => {
    const dataset = datasetItems[entry.itemId]
    const byLlm = dataset?.metadata?.evaluator === 'llm'
    let predicted = null
    if (byLlm) {
      const judged = entry.scores?.find(score => score.name === judge?.scoreName)
      predicted = judged?.stringValue ?? (typeof judged?.value === 'string' ? judged.value : null)
    } else {
      predicted = (entry.scores?.find(score => score.name === 'decision_correct')?.comment || '').match(/predicted=(\w+)/)?.[1] ?? null
    }
    return { expected: dataset?.expectedOutput?.decision, predicted }
  })
}

/**
 * The decision judge is blind (it never sees the expected label), so its own score is a label. For "llm" items the
 * runner compares that label with the expected decision and writes a 0/1 score next to it, so a wrong decision is
 * visible at a glance and the column can be averaged like the code evaluator's decision_correct.
 */
function llmDecisionScores(items, suite) {
  const judge = suite.llmJudges.find(item => item.key === 'decision')
  if (!judge) return []
  const pairs = decisionPairs(items, suite)
  const scores = []
  items.forEach((entry, index) => {
    if (entry.gradedBy !== 'llm' || !entry.trace?.rootObservationId) return
    const { expected, predicted } = pairs[index]
    const reasoning = entry.scores?.find(score => score.name === judge.scoreName)?.comment
    scores.push({
      traceId: entry.traceId,
      observationId: entry.trace.rootObservationId,
      name: judge.unifiedScoreName || 'decision_correct_llm',
      value: predicted === expected ? 1 : 0,
      dataType: 'NUMERIC',
      environment: 'sdk-experiment', // same environment as the evaluator scores, so the default filter shows it
      comment: `${judge.unifiedScoreName ? 'grader: llm. ' : ''}expected=${expected} predicted=${predicted ?? '(no label)'}${reasoning ? `. Judge: ${reasoning}` : ''}`,
    })
  })
  return scores
}

/**
 * Langfuse names an LLM judge's score after the evaluator, and that name cannot be changed. A numeric judge that
 * sets `unifiedScoreName` is mirrored by the runner under that name (value and reasoning copied), so code-graded
 * and llm-graded items share one score column (for example facts_covered) and can be averaged together.
 */
/**
 * Why a judge cannot grade this item, or null when it can. A failed run or a blank reply gives the judges nothing to read:
 * Langfuse never writes their scores, so waiting for them would hang the whole experiment on one item.
 */
function ungradableReason(output) {
  if (output.outcome !== 'completed') return `run did not complete (outcome=${output.outcome}${output.error ? `: ${output.error}` : ''})`
  if (!String(output.response ?? '').trim()) return 'the agent produced an empty reply'
  return null
}

/**
 * Zero scores for LLM-graded items that were never judged (see ungradableReason). The decision is plainly wrong, and the
 * required facts are plainly not covered. Faithfulness is left out on purpose: an empty reply makes no unsupported claim.
 */
function ungradableScores(items, suite) {
  const datasetItems = Object.fromEntries(suite.dataset.items.map(item => [item.id, item]))
  const decisionJudge = suite.llmJudges.find(judge => judge.key === 'decision')
  const factsJudge = suite.llmJudges.find(judge => judge.key === 'facts')
  const scores = []
  for (const entry of items) {
    if (entry.gradedBy !== 'llm-ungradable' || !entry.trace?.rootObservationId) continue
    const expected = datasetItems[entry.itemId]?.expectedOutput
    const base = { traceId: entry.traceId, observationId: entry.trace.rootObservationId, dataType: 'NUMERIC', environment: 'sdk-experiment' }
    for (const judge of itemJudges(suite, entry.itemId).filter(judge => judge.metadataKey)) {
      scores.push({ ...base, name: judge.unifiedScoreName, value: 0, comment: `grader: llm. Not judged: ${entry.ungradable}` })
    }
    if (decisionJudge) {
      scores.push({ ...base, name: decisionJudge.unifiedScoreName || 'decision_correct_llm', value: 0,
        comment: `${decisionJudge.unifiedScoreName ? 'grader: llm. ' : ''}expected=${expected?.decision} predicted=(no label). Not judged: ${entry.ungradable}` })
    }
    if (factsJudge?.unifiedScoreName && expected?.requiredFacts?.length) {
      scores.push({ ...base, name: factsJudge.unifiedScoreName, value: 0, comment: `grader: llm. Not judged: ${entry.ungradable}` })
    }
  }
  return scores
}

function mirroredScores(items, suite) {
  const scores = []
  for (const judge of suite.llmJudges) {
    if (!judge.unifiedScoreName || judge.outputDefinition?.dataType !== 'NUMERIC') continue
    for (const entry of items) {
      if (entry.gradedBy !== 'llm' || !entry.trace?.rootObservationId) continue
      const judged = entry.scores?.find(score => score.name === judge.scoreName)
      if (typeof judged?.value !== 'number') continue
      // A dimension graded by code and judge passes only when both pass.
      const code = entry.scores.find(score => score.name === `${judge.unifiedScoreName}_code`)
      scores.push({
        traceId: entry.traceId,
        observationId: entry.trace.rootObservationId,
        name: judge.unifiedScoreName,
        value: code ? Math.min(code.value, judged.value) : judged.value,
        dataType: 'NUMERIC',
        environment: 'sdk-experiment',
        comment: `${code ? `grader: code+llm. code=${code.value} llm=${judged.value}.` : 'grader: llm.'}${judged.comment ? ` ${judged.comment}` : ''}`,
      })
    }
  }
  return scores
}

/**
 * Send every queued score before the process exits. The client's flush() returns an upload that is already
 * running, which leaves later scores queued, so a second call is needed once that one has finished.
 */
async function drainScores(client) {
  await client.score.flush()
  await client.score.flush()
}

/** A failed run may have no model call, and some entry points call a model outside the traced agent loop. */
function modelCallsOptional(output, item) {
  return output.outcome !== 'completed' || item?.metadata?.noModelCall === true || item?.metadata?.untracedModelCalls === true
}

async function main() {
  const { app } = require('electron')
  const args = parseArgs(process.argv.slice(2))
  const config = await loadSourceConfig(app)
  if (!config.langfuse?.enabled) throw new Error('Langfuse is not enabled in config.json (langfuse.enabled)')

  // ---- 1. Load the suite (dataset.json + evaluator.cjs) ----
  const suite = loadSuite(args.suite)

  // ---- Worker mode: run exactly one item, then exit. The runner (below) starts us this way. ----
  if (args.worker) {
    const { provider, model } = pickModel(config, args)
    const item = suite.dataset.items.find(candidate => candidate.id === args.worker)
    if (!item) throw new Error(`Item "${args.worker}" not found in suite "${suite.name}"`)
    const worker = suite.dataset.driver === 'app'
      ? require('./appWorker.cjs').runAppWorker
      : require('./agentWorker.cjs').runAgentWorker
    await worker({ app, originalConfig: config, provider, model, suite, item, directory: path.join(args['run-dir'], item.id) })
    return
  }

  // ---- Prepare mode: build the suite's shared data (e.g. a knowledge base) once, then exit. ----
  if (args.prepare) {
    await require('./agentWorker.cjs').runSuitePrepare({ app, suite, directory: path.join(args['run-dir'], 'shared') })
    return
  }

  // ---- Runner mode ----
  const { provider, model } = pickModel(config, args)
  const runDirectory = fs.mkdtempSync(path.join(os.tmpdir(), `clankit-eval-${suite.name}-`))
  console.log(`Suite: ${suite.name} (dataset "${suite.dataset.name}", version ${suite.dataset.version})`)
  console.log(`Model: ${provider.id || provider.type} / ${model}`)
  console.log(`Run directory: ${runDirectory}`)

  // ---- 2. Connect to Langfuse ----
  // Two channels: `client` (HTTP API: datasets, scores) and `tracing` (OpenTelemetry: trace nodes).
  const { LangfuseClient } = require('@langfuse/client')
  const { baseUrl, publicKey, secretKey } = config.langfuse
  const client = new LangfuseClient({ baseUrl, publicKey, secretKey })
  const tracing = require('../../electron/agent/observability/tracing')
  if (!tracing.initializeTracing(config.langfuse)) throw new Error('Tracing could not start; check the langfuse section of config.json')
  const { context, propagation, trace } = require('@opentelemetry/api')

  try {
    // ---- 2b. Suite-level setup that every item shares (built once, only read by the workers) ----
    // Only suites whose worker.cjs defines prepareSuite() have a shared step.
    let sharedDataDir = null
    const hookPath = path.join(suite.dir, 'worker.cjs')
    if (fs.existsSync(hookPath) && typeof require(hookPath).prepareSuite === 'function') {
      const sharedDirectory = path.join(runDirectory, 'shared')
      fs.mkdirSync(sharedDirectory, { recursive: true })
      const prepared = await spawnCase(process.execPath, [__filename, suite.name, '--prepare', '--run-dir', runDirectory], {
        directory: sharedDirectory, resultPath: path.join(sharedDirectory, 'result.json'), timeoutMs: suite.budgets.workerTimeoutMs,
      })
      if (prepared.outcome !== 'prepared') throw new Error(`Shared setup failed: ${prepared.error || prepared.outcome}`)
      sharedDataDir = prepared.sharedDataDir
      console.log(`[2b] Shared setup done (built once, reused by every item): ${sharedDataDir}`)
    }

    // ---- 3. Upload the dataset ----
    const dataset = await syncDataset(client, suite.dataset)
    console.log(`[3] Dataset synced: ${dataset.items.length} item(s)`)

    // ---- 4. Make sure Langfuse has this suite's evaluator and the rule that triggers it ----
    const evaluatorSource = buildEvaluatorSource(suite.evaluatorPath)
    const localJudging = args.judge === 'chatgpt'
    const judgeProvider = localJudging && suite.llmJudges?.length ? pickModel(config, {}).provider : null
    const managed = await ensureManagedEvaluation(client.api, { suiteName: suite.name, datasetId: dataset.id, sourceCode: evaluatorSource, judges: suite.llmJudges, judgeRulesEnabled: !localJudging })
    if (judgeProvider) console.log(`    LLM judges run here with ${JUDGE_MODEL}; the Langfuse judge rules are switched off`)
    console.log(`[4] Evaluator ready (version ${managed.evaluatorVersion}), rule ${managed.ruleId}`)
    for (const judge of managed.judges) console.log(`    LLM judge ${judge.scoreName}: evaluator ${judge.evaluatorId} (version ${judge.version}${judge.updated ? ', updated from llm-judges.cjs' : ''})`)
    if (managed.sourceUpdated) console.log(`    The evaluator stored in Langfuse differed from evaluator.cjs, so it was updated to version ${managed.evaluatorVersion}.`)

    // ---- 5. Run the experiment: one agent run per dataset item ----
    // --items q01,q16 runs only those dataset items (the full dataset is still uploaded).
    let selectedItems
    if (args.items) {
      const wanted = new Set(args.items.split(',').map(id => id.trim()).filter(Boolean))
      const unknown = [...wanted].filter(id => !suite.dataset.items.some(item => item.id === id))
      if (unknown.length) throw new Error(`Unknown item id(s) for --items: ${unknown.join(', ')}`)
      selectedItems = dataset.items.filter(remoteItem => wanted.has(remoteItem.input?.itemId))
      console.log(`    Running only: ${[...wanted].join(', ')}`)
    }
    const startedAt = new Date(Date.now() - 60000).toISOString()
    const runName = `${suite.name}/${new Date().toISOString()}`
    const traceAttributes = runTraceAttributes(suite.name, runName)
    const { sessionId } = traceAttributes
    // propagateAttributes stamps the session id / user id / tags on every trace node created inside this call.
    const experiment = await propagateAttributes(traceAttributes, () => dataset.runExperiment({
      name: suite.name,
      runName,
      maxConcurrency: 1,
      // At runtime the SDK lets `data` override the dataset's own item list (that is how --items works).
      ...(selectedItems ? { data: selectedItems } : {}),
      // The marker evaluationMode=langfuse-managed is what the Langfuse rule filters on.
      metadata: { suite: suite.name, datasetVersion: suite.dataset.version, provider: provider.id || provider.type, model, evaluationMode: 'langfuse-managed', ...scoringVersions(managed), ...describeCodeVersion() },
      task: async experimentItem => {
        const itemId = experimentItem.input.itemId
        const itemDirectory = path.join(runDirectory, itemId)
        fs.mkdirSync(itemDirectory, { recursive: true })
        // The worker's agent nodes get the run-wide attributes plus this item's category / grader tags.
        const itemAttributes = itemTraceAttributes(traceAttributes, suite.dataset.items.find(candidate => candidate.id === itemId))
        applyTraceTags(trace.getActiveSpan(), itemAttributes.tags)
        // Hand the current trace position to the child process, so its agent nodes join this trace.
        const carrier = {}
        propagation.inject(context.active(), carrier)
        const result = await spawnCase(
          process.execPath,
          [__filename, suite.name, '--worker', itemId, '--run-dir', runDirectory, '--provider', provider.id || provider.type, '--model', model],
          {
            directory: itemDirectory,
            resultPath: path.join(itemDirectory, 'result.json'),
            timeoutMs: itemBudgets(suite, suite.dataset.items.find(candidate => candidate.id === itemId)).workerTimeoutMs,
            env: {
              ...process.env,
              ...(sharedDataDir ? { CLANKIT_EVAL_SHARED_DIR: sharedDataDir } : {}),
              CLANKIT_EVAL_TRACE_CONTEXT: JSON.stringify(carrier),
              // The worker is a separate process, so it must be told the session explicitly.
              CLANKIT_EVAL_TRACE_ATTRIBUTES: JSON.stringify(itemAttributes),
            },
          },
        )
        console.log(`    item "${itemId}": ${result.outcome}`)
        return { itemId, ...result } // this return value is what the evaluator will see
      },
      evaluators: [], // empty on purpose: per-item grading is done by Langfuse (managed), not here
    }))
    console.log(`[5] Experiment finished: ${experiment.experimentUrl}`)

    // ---- 6. Make sure everything buffered in this process has been sent ----
    await tracing.flushTracing()
    await client.flush()

    // ---- 7. Wait for Langfuse to store the trace and grade it, then verify ----
    const items = []
    for (const itemResult of experiment.itemResults) {
      const output = itemResult.output
      const entry = { itemId: output.itemId, outcome: output.outcome, error: output.error, traceId: itemResult.traceId, traceUrl: `${baseUrl}/trace/${itemResult.traceId}` }
      if (output.outcome === 'harness_error') {
        entry.verification = 'skipped: the worker failed before producing a trace'
      } else {
        // "llm" items are graded by the LLM judges, all others by the code evaluator's decision/facts scores.
        const judgesForItem = itemJudges(suite, entry.itemId)
        const byLlm = judgesForItem.length > 0
        const scoreNames = requiredScoreNames(suite, entry.itemId)
        // An "llm" item with nothing to judge is not sent to the judges: wait only for the code scores, then score it 0 below.
        const ungradable = byLlm ? ungradableReason(output) : null
        entry.gradedBy = byLlm ? (ungradable ? 'llm-ungradable' : 'llm') : 'code'
        if (ungradable) entry.ungradable = ungradable
        console.log(`[7] Waiting for Langfuse to store and grade "${entry.itemId}" (${entry.gradedBy}${ungradable ? `: ${ungradable}` : ''})...`)
        let verified
        try {
          verified = await waitForTraceAndScores(client, {
            traceId: itemResult.traceId, startedAt, scoreNames, optionalScoreNames: (suite.evaluator.optionalScoreNames || []).filter(name => !scoreNames.includes(name)), managed: { ...managed, judges: entry.gradedBy === 'llm' && !localJudging ? managed.judges.filter(judge => judgesForItem.some(own => own.key === judge.key)) : [] }, modelOptional: modelCallsOptional(output, suite.dataset.items.find(item => item.id === entry.itemId)), log: console.log, attempts: 160,
          })
        } catch (error) {
          // One ungraded item must not throw away the other results of the run.
          entry.verification = `failed: ${error.message}`
          console.log(`    "${entry.itemId}" was not graded: ${error.message}`)
          items.push(entry)
          continue
        }
        entry.trace = verified.trace
        if (suite.dataset.items.find(item => item.id === entry.itemId)?.metadata?.untracedModelCalls) {
          entry.trace.inputTokens = null
          entry.trace.outputTokens = null
        }
        // Ask Langfuse for this trace's nodes filtered by OUR session id and user id; a hit means both were stored.
        entry.sessionId = sessionId
        entry.userId = EVAL_USER_ID
        entry.identityStored = await confirmIdentity(client, { traceId: itemResult.traceId, sessionId, userId: EVAL_USER_ID, startedAt })
        entry.scores = verified.scores.map(score => ({ name: score.name, value: score.value, ...(score.stringValue !== undefined && score.stringValue !== null ? { stringValue: score.stringValue } : {}), comment: score.comment }))
        if (entry.gradedBy === 'llm' && localJudging) {
          const expectedOutput = suite.dataset.items.find(item => item.id === entry.itemId).expectedOutput
          const complete = chatgptCompletion({ providerId: judgeProvider.id })
          try {
            for (const judge of judgesForItem) {
              const verdict = await judgeItem({ judge, output, expectedOutput, complete })
              const score = { name: judge.scoreName, value: verdict.score, comment: verdict.reasoning }
              client.score.create({ ...score, traceId: entry.traceId, observationId: entry.trace.rootObservationId, dataType: 'NUMERIC', environment: 'sdk-experiment' })
              entry.scores.push(score)
              console.log(`    ${judge.scoreName} = ${verdict.score}`)
            }
          } catch (error) {
            entry.verification = `failed: ${error.message}`
            console.log(`    "${entry.itemId}" was not graded: ${error.message}`)
          }
        }
      }
      items.push(entry)
    }

    // ---- 7a. 0/1 correctness for the blind LLM decision labels ----
    for (const llmScore of llmDecisionScores(items, suite)) {
      client.score.create(llmScore)
      items.find(entry => entry.traceId === llmScore.traceId).scores.push({ name: llmScore.name, value: llmScore.value, comment: llmScore.comment })
      console.log(`[7a] ${llmScore.name} ${llmScore.value} (${llmScore.comment.split('. Judge:')[0]})`)
    }

    // ---- 7a''. Zero scores for LLM items that had nothing to judge (failed run or empty reply) ----
    for (const zero of ungradableScores(items, suite)) {
      client.score.create(zero)
      items.find(entry => entry.traceId === zero.traceId).scores.push({ name: zero.name, value: zero.value, comment: zero.comment })
      console.log(`[7a] ${zero.name} 0 (${zero.traceId.slice(0, 8)}, not judged)`)
    }

    // ---- 7a'. Numeric judge scores mirrored under unified names (for example facts_covered) ----
    for (const mirrored of mirroredScores(items, suite)) {
      client.score.create(mirrored)
      items.find(entry => entry.traceId === mirrored.traceId).scores.push({ name: mirrored.name, value: mirrored.value, comment: mirrored.comment })
      console.log(`[7a] ${mirrored.name} ${mirrored.value} (${mirrored.traceId.slice(0, 8)})`)
    }

    // ---- 7b. Run-level scores (F1): need every item's label, so they are computed after grading and written onto the run ----
    let runScores = []
    if (suite.buildRunScores) {
      runScores = suite.buildRunScores(decisionPairs(items, suite).filter(pair => pair.expected))
      for (const runScore of runScores) {
        client.score.create({ datasetRunId: experiment.datasetRunId, ...runScore })
        console.log(`[7b] run-level score ${runScore.name} = ${Number(runScore.value).toFixed(3)}`)
      }
      await client.score.flush()
    }

    // ---- 8. Report ----
    const summary = { suite: suite.name, runName, experimentUrl: experiment.experimentUrl, datasetName: dataset.name, startedAt, runScores: runScores.map(({ name, value, comment }) => ({ name, value, comment })), items }
    fs.writeFileSync(path.join(runDirectory, 'summary.json'), JSON.stringify(summary, null, 2))

    // ---- 8a. Durable record (scores and numbers only) for app-driver runs and every category of a suite ----
    const owner = categoryOf(suite.name)?.set
    if (owner || suite.dataset.driver === 'app') {
      const results = path.join(__dirname, '..', 'results')
      const record = buildHistoryRecord({
        summary,
        suite,
        outputs: Object.fromEntries(experiment.itemResults.map(({ output }) => [output.itemId, output])),
        versions: { ...describeCodeVersion(), batch: process.env.CLANKIT_EVAL_BATCH || null, provider: provider.id || provider.type, model, judgeModel: localJudging ? JUDGE_MODEL : MODEL_CONFIG.model, ...scoringVersions(managed), driver: suite.dataset.driver || 'agent-loop', ...(suite.dataset.driver === 'app' ? { excludedTools: EXCLUDED_TOOLS } : {}) },
      })
      console.log(`History record: ${writeHistoryRecord(record, owner ? path.join(owner.dir, 'runs') : path.join(results, 'history'))}`)
      // Local only: the report reads the grader comments from here.
      const runs = path.join(results, 'runs', fileStamp(record.startedAt))
      fs.mkdirSync(runs, { recursive: true })
      fs.copyFileSync(path.join(runDirectory, 'summary.json'), path.join(runs, 'summary.json'))
      for (const { itemId } of items) {
        const requests = path.join(runDirectory, itemId, 'requests.json')
        if (!fs.existsSync(requests)) continue
        const target = path.join(results, 'runs', fileStamp(record.startedAt))
        fs.mkdirSync(target, { recursive: true })
        fs.copyFileSync(requests, path.join(target, `${itemId}-requests.json`))
      }
    }
    console.log('\n===== Result =====')
    for (const entry of items) {
      console.log(`${entry.itemId}: ${entry.outcome}`)
      for (const score of entry.scores || []) console.log(`  ${score.name} = ${score.value}`)
      console.log(`  trace: ${entry.traceUrl}`)
      if (entry.verification) console.log(`  NOT GRADED: ${entry.verification}`)
      if (entry.trace) console.log(`  session: ${entry.sessionId}
  user: ${entry.userId} (both stored in Langfuse: ${entry.identityStored})`)
    }
    console.log(`Experiment: ${experiment.experimentUrl}`)
    console.log(`Summary file: ${path.join(runDirectory, 'summary.json')}`)
  } finally {
    await drainScores(client)
    await tracing.shutdownTracing()
  }
}

module.exports = { drainScores, modelCallsOptional, itemJudges, requiredScoreNames, parseArgs, describeCodeVersion, runTraceAttributes, itemTraceAttributes, applyTraceTags, scoringVersions, pickModel, buildSessionId, llmDecisionScores, mirroredScores, ungradableReason, ungradableScores, DEFAULT_EVAL_MODEL, EVAL_USER_ID }

// Run main() only when this file is the program being started (not when a test imports it).
if (require.main === module || (process.type === 'browser' && process.argv[1] && path.resolve(process.argv[1]) === __filename)) {
  const { app } = require('electron')
  main().then(() => app.exit(0), error => { console.error(`Eval failed: ${error.message}`); app.exit(1) })
}
