/**
 * Run-level evaluator for the "support" suite: ONE set of scores for the whole experiment.
 *
 * The per-item graders run inside Langfuse, one question at a time. F1 and the confusion matrix need all
 * questions together, so the runner computes them after every item was graded and writes them onto the experiment
 * run (they show up as "Experiment" score columns). Each item's label comes from the grader that graded it:
 * the rule-based classifier for "code" items, the LLM judge for "llm" items.
 */
const { DECISIONS, decisionReport } = require('./scoring.cjs')

function describeMatrix(report) {
  const rows = DECISIONS.map(expected => {
    const row = report.matrix[expected]
    const cells = [...DECISIONS, 'NONE'].map(predicted => `${predicted}=${row[predicted]}`).join(' ')
    return `expected ${expected}: ${cells}`
  })
  return rows.join('; ')
}

/**
 * @param {{expected: string, predicted: string|null}[]} pairs one per question: the expected decision and the label the
 *   grader (rules or LLM judge, depending on the item) gave the reply. predicted is null when the run produced no reply.
 * @returns the run-level scores (macro F1 and one F1 per class), or [] when no question has an expected decision.
 */
function buildRunScores(pairs) {
  const valid = pairs.filter(pair => DECISIONS.includes(pair.expected))
  if (!valid.length) return []

  const report = decisionReport(valid)
  const noReply = report.noReply ? `, ${report.noReply} without a completed run (counted as misses)` : ''
  const scores = [{
    name: 'decision_macro_f1',
    value: report.macroF1,
    dataType: 'NUMERIC',
    comment: `n=${report.n}, accuracy=${report.accuracy.toFixed(2)}${noReply}. ${describeMatrix(report)}`,
    metadata: { matrix: report.matrix, classes: report.classes, n: report.n, accuracy: report.accuracy },
  }]
  for (const [label, stats] of Object.entries(report.classes)) {
    scores.push({
      name: `decision_f1_${label.toLowerCase()}`,
      value: stats.f1,
      dataType: 'NUMERIC',
      comment: `precision=${stats.precision.toFixed(2)} recall=${stats.recall.toFixed(2)} support=${stats.support}`,
    })
  }
  return scores
}

module.exports = { buildRunScores }
