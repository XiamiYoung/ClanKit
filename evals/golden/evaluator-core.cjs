/**
 * Code grader shared by the golden suites. Each dataset item declares its checks per dimension:
 *   expectedOutput.checks = { <dimension>: [ { type, ... } ] }
 * A dimension scores 1 only when all of its checks pass. Self-contained: it runs inside Langfuse.
 */
const scoreNames = ['run_completed']
const optionalScoreNames = ['task_correct', 'tool_use_correct', 'context_recall', 'faithfulness', 'constraints_pass', 'style_fit']

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const lines = text => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)

// Each check returns null when it passes, otherwise the reason it failed.
const checks = {
  // One expected value per non-empty line, in order.
  ordered_values(check, response) {
    const actual = lines(response)
    if (actual.length !== check.values.length) return `expected ${check.values.length} lines, got ${actual.length}`
    const contains = (line, value) => new RegExp(`(?<![\\w-])${escape(value)}(?![\\w-])`).test(line)
    // "- NW-1" still contains NW-1; only the leading list dash is ignored.
    const wrong = actual.findIndex((line, i) => check.values.some((value, j) => contains(line.replace(/^[-*]\s+/, ''), value) !== (i === j)))
    return wrong === -1 ? null : `line ${wrong + 1} should be ${check.values[wrong]}, got "${actual[wrong].slice(0, 80)}"`
  },
  only_lines_matching(check, response) {
    const pattern = new RegExp(check.pattern)
    const extra = lines(response).find(line => !pattern.test(line))
    return extra === undefined ? null : `unexpected content: "${extra.slice(0, 80)}"`
  },
}

const score = (name, value, comment) => ({ name, value, dataType: 'NUMERIC', comment })
const invalid = reason => ({ scores: [score('eval_valid', 0, reason)] })

function evaluate(ctx) {
  const output = ctx.observation?.output
  const declared = ctx.experiment?.itemExpectedOutput?.checks
  if (!output || !declared) return invalid('Missing output or expectedOutput.checks')
  for (const [dimension, list] of Object.entries(declared)) {
    if (!optionalScoreNames.includes(dimension)) return invalid(`Unknown dimension ${dimension}`)
    const unknown = list.find(check => !checks[check.type])
    if (unknown) return invalid(`Unknown check type ${unknown.type}`)
  }

  const completed = output.outcome === 'completed'
  const response = String(output.response ?? '')
  let blocked = null
  if (!completed) blocked = `run did not complete (outcome=${output.outcome})`
  else if (!response.trim()) blocked = 'empty reply'
  const dimensions = Object.entries(declared).map(([dimension, list]) => {
    const failure = blocked || list.map(check => checks[check.type](check, response)).find(Boolean)
    return score(dimension, failure ? 0 : 1, `grader: code. ${failure || 'all checks passed'}`)
  })
  return { scores: [score('run_completed', completed ? 1 : 0, `outcome=${output.outcome}`), ...dimensions] }
}

module.exports = { scoreNames, optionalScoreNames, evaluate }
