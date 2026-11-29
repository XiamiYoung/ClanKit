/**
 * "Managed evaluation" = Langfuse itself runs the grading code (in the Lambda container).
 *
 * Two things must exist inside Langfuse for that to work:
 *   1. an Evaluator  - the grading code (one per suite)
 *   2. a Rule        - "when a new experiment item finishes in dataset X, run evaluator Y on it"
 *
 * ensureManagedEvaluation() creates both if they are missing and otherwise leaves them alone.
 * readManagedScores() reads back the scores that Langfuse wrote after grading.
 */
const crypto = require('crypto')

const digest = text => crypto.createHash('sha256').update(text).digest('hex')

/** Langfuse list endpoints are paged; follow the cursor until everything is collected. */
async function listAll(resource) {
  const items = []
  let cursor
  do {
    const page = await resource.list({ limit: 100, ...(cursor ? { cursor } : {}) })
    items.push(...page.data)
    cursor = page.meta?.cursor
  } while (cursor)
  return items
}

/** The bundler labels each module with its file path. Moving a grader's files must not read as new grading rules. */
const withoutPaths = source => source
  .replace(/^[ \t]*\/\/ \S+\.c?js$/gm, '//')
  .replace(/^([ \t]*)"[^"\n]+\.c?js"(?=\(exports2?, module2?\))/gm, '$1""')

async function ensureManagedEvaluation(api, { suiteName, datasetId, sourceCode, judges = [], judgeRulesEnabled = true }) {
  // --- 1. the evaluator (grading code) ---
  const evaluatorName = `ClanKit eval: ${suiteName}`
  const evaluators = (await listAll(api.evaluators)).filter(item => item.name === evaluatorName)
  if (evaluators.length > 1) throw new Error(`Ambiguous managed evaluator name: ${evaluatorName}`)
  let evaluator = evaluators[0] || await api.evaluators.create({
    name: evaluatorName,
    type: 'code',
    sourceCodeLanguage: 'TYPESCRIPT',
    sourceCode,
    description: `Grades suite "${suiteName}". Synced from its evaluator.cjs under evals/suites/ on every run: edit the file, not this copy.`,
  })
  if (evaluator.type !== 'code' || evaluator.sourceCodeLanguage !== 'TYPESCRIPT') {
    throw new Error('Managed evaluator has an incompatible runtime')
  }
  // The file in the repo is the source of truth. Langfuse runs its own stored copy, so a stale copy would silently
  // grade with old rules. When the code differs, store the repo version as a new evaluator version (old versions stay in Langfuse's history).
  let sourceUpdated = false
  if (evaluator.sourceCode !== undefined && digest(withoutPaths(evaluator.sourceCode)) !== digest(withoutPaths(sourceCode))) {
    evaluator = await api.evaluators.update(evaluator.id, { type: 'code', sourceCode, sourceCodeLanguage: 'TYPESCRIPT' })
    sourceUpdated = true
  }

  // --- 2. the rule (when to run it) ---
  const ruleName = `ClanKit eval rule: ${suiteName}: ${datasetId}`
  const baseFilter = [
    { column: 'datasetId', type: 'stringOptions', operator: 'any of', value: [datasetId] },
    { column: 'isExperimentItemRootSpan', type: 'boolean', operator: '=', value: true },
    // Only experiments started by our runner carry this marker in their metadata.
    { column: 'metadata', type: 'stringObject', key: 'evaluationMode', operator: '=', value: 'langfuse-managed' },
  ]
  const rule = await ensureRule(api, { name: ruleName, filter: baseFilter, evaluatorIds: [evaluator.id] })

  // --- 3. LLM judges: their own rule, only for dataset items whose metadata says evaluator = "llm". ---
  // Definitions live in the repo and are synced like the code evaluator. The code evaluator skips the same items'
  // decision/facts scores (see the suite's evaluator.cjs), so each item is graded by exactly one of the two.
  const judgeResults = []
  for (const judge of judges) judgeResults.push(await ensureJudge(api, judge))
  // A judge with a metadataKey gets its own rule: only items whose metadata[metadataKey] is "yes".
  for (const [index, judge] of judges.entries()) {
    if (!judge.metadataKey) continue
    const own = await ensureRule(api, {
      name: `ClanKit eval rule: ${suiteName}: judge ${judge.key}: ${datasetId}`,
      filter: [...baseFilter, { column: 'metadata', type: 'stringObject', key: judge.metadataKey, operator: '=', value: 'yes' }],
      evaluatorIds: [judgeResults[index].evaluatorId],
      enabled: judgeRulesEnabled,
    })
    judgeResults[index].ruleId = own.id
  }
  let judgeRule = null
  if (judgeResults.some((_, index) => !judges[index].metadataKey)) {
    judgeRule = await ensureRule(api, {
      name: `ClanKit eval rule: ${suiteName}: llm judges: ${datasetId}`,
      filter: [...baseFilter, { column: 'metadata', type: 'stringObject', key: 'evaluator', operator: '=', value: 'llm' }],
      evaluatorIds: judgeResults.filter((_, index) => !judges[index].metadataKey).map(item => item.evaluatorId),
      enabled: judgeRulesEnabled,
    })
  }

  return {
    evaluatorId: evaluator.id,
    evaluatorVersion: evaluator.version,
    evaluatorVersionId: evaluator.versionId,
    ruleId: rule.id,
    judges: judgeResults,
    judgeRuleId: judgeRule?.id || null,
    // true means: the stored code differed from evals/suites/<name>/evaluator.cjs and was replaced by it (a new version).
    sourceUpdated,
  }
}

/**
 * Find the rule by name or create it, then make sure it samples everything and holds exactly these evaluators.
 * enabled false switches the rule off (the runner grades those itself) and true switches it on again.
 * A rule given no value must already be on.
 */
async function ensureRule(api, { name, filter, evaluatorIds, enabled }) {
  const found = (await listAll(api.evaluationRules)).filter(item => item.name === name)
  if (found.length > 1) throw new Error(`Ambiguous managed evaluation rule: ${name}`)
  const assignments = evaluatorIds.map(evaluatorId => ({ evaluatorId, variableMapping: null })) // null = inherit the evaluator's default mapping
  let rule = found[0] || await api.evaluationRules.create({ name, enabled: enabled !== false, sampling: 1, filter, evaluatorAssignments: assignments })
  const assigned = rule.evaluatorAssignments.map(item => item.evaluatorId).sort()
  if (assigned.join() !== [...evaluatorIds].sort().join()) rule = await api.evaluationRules.update(rule.id, { evaluatorAssignments: assignments })
  if (enabled !== undefined && rule.enabled !== enabled) rule = await api.evaluationRules.update(rule.id, { enabled })
  if ((enabled === undefined && !rule.enabled) || rule.sampling !== 1) throw new Error(`Managed evaluation rule "${name}" is disabled or sampled; check Langfuse before running`)
  return rule
}

/** Create the LLM judge in Langfuse, or update it (new version) when the repo definition differs from the stored one. */
async function ensureJudge(api, judge) {
  const found = (await listAll(api.evaluators)).filter(item => item.name === judge.name)
  if (found.length > 1) throw new Error(`Ambiguous judge name: ${judge.name}`)
  const definition = {
    prompt: judge.prompt,
    modelConfig: judge.modelConfig,
    variableMapping: judge.variableMapping,
    outputDefinition: judge.outputDefinition,
  }
  let evaluator = found[0]
  let updated = false
  if (!evaluator) {
    evaluator = await api.evaluators.create({ name: judge.name, description: judge.description, type: 'llm_as_judge', ...definition })
  } else {
    if (evaluator.type !== 'llm_as_judge') throw new Error(`Evaluator "${judge.name}" exists but is not an LLM judge`)
    if (!sameDefinition(evaluator, definition)) {
      evaluator = await api.evaluators.update(evaluator.id, { type: 'llm_as_judge', description: judge.description, ...definition })
      updated = true
    }
  }
  return { key: judge.key, scoreName: judge.scoreName, evaluatorId: evaluator.id, version: evaluator.version, updated }
}

// Compare what we want with what Langfuse returned. Only fields we set are compared (Langfuse may add defaults).
function sameDefinition(stored, wanted) {
  const subset = (actual, expected) => {
    if (expected === null || typeof expected !== 'object') return actual === expected
    if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((value, index) => subset(actual[index], value))
    return actual !== null && typeof actual === 'object' && Object.keys(expected).every(key => subset(actual[key], expected[key]))
  }
  return subset(stored.prompt, wanted.prompt) && subset(stored.modelConfig, wanted.modelConfig) &&
    subset(stored.variableMapping, wanted.variableMapping) && subset(stored.outputDefinition, wanted.outputDefinition)
}

/**
 * Read the scores Langfuse wrote for one experiment item.
 * Throws while scores are still missing, so callers can retry ("wait until they arrive").
 */
async function readManagedScores(api, { traceId, observationId, scoreNames, optionalScoreNames = [], evaluatorId, evaluatorVersionId, ruleId, judges = [], judgeRuleId }) {
  const all = (await api.scores.getMany({ traceId, fields: 'details,subject', limit: 100 })).data
    .filter(score => (score.subject?.kind === 'observation' ? score.subject.id : score.observationId) === observationId)

  // An evaluator can reject bad evidence by emitting eval_valid=0 instead of its normal scores.
  const invalid = all.find(score => score.name === 'eval_valid')
  if (invalid) throw new Error(`Managed evaluator rejected the evidence: ${invalid.comment}`)

  const judgeNames = judges.map(judge => judge.scoreName)
  const missing = [...scoreNames, ...judgeNames].filter(name => all.filter(score => score.name === name).length !== 1)
  if (missing.length) throw new Error(`Waiting for unique managed scores: ${missing.join(', ')}`)

  // Optional scores (for example retrieval scores that only exist for questions with gold documents) may be
  // absent, but if present they must appear exactly once.
  const duplicated = optionalScoreNames.filter(name => all.filter(score => score.name === name).length > 1)
  if (duplicated.length) throw new Error(`Duplicate managed scores: ${duplicated.join(', ')}`)

  // LLM judge scores must come from their own judge evaluator (source EVAL).
  const judgeScores = all.filter(score => judgeNames.includes(score.name))
  const foreignJudge = judgeScores.some(score => {
    const judge = judges.find(item => item.scoreName === score.name)
    return score.source !== 'EVAL' || score.metadata?.evaluator_id !== judge.evaluatorId || ((judge.ruleId || judgeRuleId) && score.metadata?.evaluation_rule_id !== (judge.ruleId || judgeRuleId))
  })
  if (foreignJudge) throw new Error('Judge scores must originate from the configured LLM judge evaluator (source EVAL) and rule')

  const selected = all.filter(score => scoreNames.includes(score.name) || optionalScoreNames.includes(score.name))
  // Guard: scores must come from the Langfuse evaluator (source EVAL), not from something else.
  const foreign = selected.some(score => score.source !== 'EVAL' ||
    (evaluatorId && score.metadata?.evaluator_id !== evaluatorId) ||
    (evaluatorVersionId && score.metadata?.evaluator_version_id !== evaluatorVersionId) ||
    (ruleId && score.metadata?.evaluation_rule_id !== ruleId))
  if (foreign) throw new Error('Scores must originate from the configured managed evaluator (source EVAL) and rule')
  return [...selected, ...judgeScores]
}

module.exports = { ensureManagedEvaluation, readManagedScores }
