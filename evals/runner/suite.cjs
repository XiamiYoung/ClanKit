/**
 * Suite loader.
 *
 * A runnable suite is a category folder of a suite (evals/suites/<suite>/<category>/, named in its suite.json), or a
 * single folder under evals/suites/<name>/. Either one contains:
 *   dataset.json   the questions and expected answers (required)
 *   evaluator.cjs  the grading code (required)
 *
 * This file only reads and validates those two files. It talks to no network,
 * so it is easy to unit test.
 */
const fs = require('fs')
const path = require('path')
const { listSets, categoryOf } = require('./sets.cjs')

const SUITES_DIR = path.join(__dirname, '..', 'suites')
const SUITE_NAME = /^[a-z0-9][a-z0-9-]*$/
const DRIVERS = ['agent-loop', 'app']

const DEFAULT_BUDGETS = {
  agentTimeoutMs: 90000, // the agent loop is stopped after this long
  workerTimeoutMs: 150000, // the whole worker process is killed after this long
}

function fail(suiteName, message) {
  throw new Error(`Suite "${suiteName}": ${message}`)
}

/** Check dataset.json has everything the runner needs. Throws a readable error if not. */
function validateDataset(suiteName, dataset) {
  if (!dataset || typeof dataset !== 'object') fail(suiteName, 'dataset.json must contain a JSON object')
  if (typeof dataset.name !== 'string' || !dataset.name.trim()) fail(suiteName, 'dataset.name is required (this is the dataset name inside Langfuse)')
  if (!Number.isInteger(dataset.version) || dataset.version < 1) fail(suiteName, 'dataset.version must be a positive integer')
  if (!Array.isArray(dataset.items) || dataset.items.length === 0) fail(suiteName, 'dataset.items must be a non-empty array')

  // "agent-loop" calls AgentLoop directly; "app" goes through the production send path.
  if (dataset.driver !== undefined && !DRIVERS.includes(dataset.driver)) fail(suiteName, `dataset.driver must be one of ${DRIVERS.join(', ')}`)

  const seen = new Set()
  for (const item of dataset.items) {
    if (typeof item.id !== 'string' || !item.id.trim()) fail(suiteName, 'every item needs a string "id"')
    if (seen.has(item.id)) fail(suiteName, `duplicate item id "${item.id}"`)
    seen.add(item.id)
    if (typeof item.input?.prompt !== 'string' || !item.input.prompt.trim()) fail(suiteName, `item "${item.id}" needs input.prompt`)
    if (item.input.files !== undefined && (typeof item.input.files !== 'object' || item.input.files === null)) {
      fail(suiteName, `item "${item.id}": input.files must be an object of { "relative/path": "text" }`)
    }
    if (!item.expectedOutput || typeof item.expectedOutput !== 'object') fail(suiteName, `item "${item.id}" needs an expectedOutput object`)
  }
}

/** Check evaluator.cjs exports the two things the runner relies on. */
function validateEvaluator(suiteName, evaluator) {
  if (typeof evaluator?.evaluate !== 'function') fail(suiteName, 'evaluator.cjs must export an evaluate(ctx) function')
  const names = evaluator.scoreNames
  if (!Array.isArray(names) || names.length === 0 || names.some(name => typeof name !== 'string' || !name)) {
    fail(suiteName, 'evaluator.cjs must export scoreNames: a non-empty array of the score names evaluate() returns')
  }
  if (new Set(names).size !== names.length) fail(suiteName, 'evaluator.scoreNames contains duplicates')
  // optionalScoreNames: scores the evaluator returns only for some items (it must still never return unlisted names).
  const optional = evaluator.optionalScoreNames
  if (optional !== undefined) {
    if (!Array.isArray(optional) || optional.some(name => typeof name !== 'string' || !name)) fail(suiteName, 'evaluator.optionalScoreNames must be an array of score names')
    if (new Set(optional).size !== optional.length || optional.some(name => names.includes(name))) fail(suiteName, 'evaluator.optionalScoreNames must not repeat or overlap scoreNames')
  }
}

/** Load one suite from disk. `suitesDir` is injectable so tests can use a temp folder. */
function loadSuite(name, suitesDir = SUITES_DIR) {
  if (!SUITE_NAME.test(name || '')) throw new Error(`Invalid suite name "${name}". Use lowercase letters, digits and dashes.`)
  const flat = path.join(suitesDir, name)
  const dir = fs.existsSync(path.join(flat, 'dataset.json')) ? flat : categoryOf(name, suitesDir)?.dir || flat
  const datasetPath = path.join(dir, 'dataset.json')
  const evaluatorPath = path.join(dir, 'evaluator.cjs')
  if (!fs.existsSync(datasetPath)) throw new Error(`Suite "${name}" not found: missing ${datasetPath}`)
  if (!fs.existsSync(evaluatorPath)) throw new Error(`Suite "${name}" not found: missing ${evaluatorPath}`)

  const dataset = JSON.parse(fs.readFileSync(datasetPath, 'utf8'))
  validateDataset(name, dataset)
  const evaluator = require(evaluatorPath)
  validateEvaluator(name, evaluator)

  // Optional run-level scores: need all items at once (for example macro F1); computed by the runner after grading.
  const runEvaluatorPath = path.join(dir, 'run-evaluator.cjs')
  const buildRunScores = fs.existsSync(runEvaluatorPath) ? require(runEvaluatorPath).buildRunScores : null
  if (buildRunScores !== null && typeof buildRunScores !== 'function') fail(name, 'run-evaluator.cjs must export a buildRunScores(pairs) function')

  // Optional LLM judges: evaluators that Langfuse runs with a language model next to the code evaluator.
  const judgesPath = path.join(dir, 'llm-judges.cjs')
  const llmJudges = fs.existsSync(judgesPath) ? require(judgesPath).judges : []
  if (!Array.isArray(llmJudges)) fail(name, 'llm-judges.cjs must export judges: an array')
  for (const judge of llmJudges) {
    if (!judge.key || !judge.name || !judge.scoreName || !judge.prompt || !judge.outputDefinition || !judge.modelConfig) {
      fail(name, 'every judge in llm-judges.cjs needs key, name, scoreName, prompt, outputDefinition and modelConfig')
    }
  }

  return {
    name,
    dir,
    evaluatorPath,
    dataset,
    evaluator,
    buildRunScores,
    llmJudges,
    budgets: { ...DEFAULT_BUDGETS, ...(dataset.budgets || {}) },
  }
}

/** A case may declare its own `budgets` when it needs longer than the rest of its dataset. */
function itemBudgets(suite, item) {
  return { ...suite.budgets, ...(item?.budgets || {}) }
}

/** Names that can be run: every category of every suite, and every single-folder suite. */
function listSuites(suitesDir = SUITES_DIR) {
  if (!fs.existsSync(suitesDir)) return []
  const single = fs.readdirSync(suitesDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !fs.existsSync(path.join(suitesDir, entry.name, 'suite.json'))).map(entry => entry.name)
  return [...single, ...listSets(suitesDir).flatMap(set => Object.values(set.categories || {}))].sort()
}

module.exports = { loadSuite, itemBudgets, listSuites, validateDataset, validateEvaluator, DEFAULT_BUDGETS }
