/**
 * Local result page for golden runs: node evals/tools/report.cjs <batch> [baseline-batch]
 *
 * A batch is one pass over all suites (CLANKIT_EVAL_BATCH). Scores come from the committed history records;
 * failure reasons come from the local, uncommitted run folders when they exist.
 */
const fs = require('fs')
const path = require('path')

const { listSets, readRecords } = require('../runner/sets.cjs')
const RESULTS = path.join(__dirname, '..', 'results')
const DIMENSIONS = ['task_correct', 'tool_use_correct', 'context_recall', 'faithfulness', 'constraints_pass', 'style_fit']

/** The latest full record of every suite that belongs to the batch. */
function pickBatch(records, batch) {
  const latest = new Map()
  for (const record of records.filter(r => r.versions?.batch === batch && r.full)) {
    if (!latest.has(record.suite) || latest.get(record.suite).startedAt < record.startedAt) latest.set(record.suite, record)
  }
  if (!latest.size) throw new Error(`No full history record for batch "${batch}"`)
  return [...latest.values()].sort((a, b) => a.suite.localeCompare(b.suite))
}

const allItems = records => records.flatMap(record => record.items.map(item => ({ ...item, suite: record.suite })))
// A dimension that applies but has no score (failed run, missing grade) counts as 0.
const value = (item, dimension) => (item.scores?.[dimension] === 1 ? 1 : 0)
const passedWhole = item => item.dimensions.length > 0 && item.dimensions.every(dimension => value(item, dimension) === 1)

function summarize(records) {
  const items = allItems(records)
  const dimensions = {}
  for (const dimension of DIMENSIONS) {
    const applicable = items.filter(item => item.dimensions.includes(dimension))
    if (applicable.length) dimensions[dimension] = { passed: applicable.filter(item => value(item, dimension)).length, applicable: applicable.length }
  }
  const total = key => {
    const values = items.map(item => item.efficiency?.[key])
    return values.every(Number.isFinite) ? values.reduce((a, b) => a + b, 0) : null
  }
  return {
    items,
    dimensions,
    wholePassed: items.filter(passedWhole).length,
    criticalFailures: items.filter(item => item.critical && !passedWhole(item)),
    unfinished: items.filter(item => item.outcome !== 'completed' || item.graded === false),
    efficiency: Object.fromEntries(['calls', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'durationMs'].map(key => [key, total(key)])),
  }
}

/** Dimension results that differ between two batches, for items present in both. */
function compare(before, after) {
  const previous = new Map(allItems(before).map(item => [item.id, item]))
  return allItems(after).flatMap(item => {
    const old = previous.get(item.id)
    if (!old) return []
    return item.dimensions.filter(dimension => old.dimensions.includes(dimension) && value(old, dimension) !== value(item, dimension))
      .map(dimension => ({ id: item.id, dimension, from: value(old, dimension), to: value(item, dimension) }))
  })
}

const table = (header, rows) => [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, ...rows.map(row => `| ${row.join(' | ')} |`)].join('\n')
const oneLine = text => String(text ?? '').replace(/\s+/g, ' ').replace(/\|/g, '/').slice(0, 300)

function renderReport(records, batch, baseline, reasons = {}) {
  const current = pickBatch(records, batch)
  const summary = summarize(current)
  const base = baseline ? summarize(pickBatch(records, baseline)) : null
  const ratio = entry => (entry ? `${entry.passed}/${entry.applicable}` : '-')
  const mark = (item, dimension) => (item.dimensions.includes(dimension) ? (value(item, dimension) ? 'pass' : '**FAIL**') : '')
  const versions = current[0].versions
  const out = [
    `# Golden eval: ${batch}${baseline ? ` vs ${baseline}` : ''}`,
    `Model ${versions.model}, commit ${String(versions.gitCommit).slice(0, 7)}, ${summary.items.length} items, started ${current.map(r => r.startedAt).sort()[0]}`,
    `Items passing every dimension: **${summary.wholePassed}/${summary.items.length}**${base ? ` (baseline ${base.wholePassed}/${base.items.length})` : ''}`,
    '## Dimensions',
    table(['Dimension', 'Passed', ...(base ? ['Baseline'] : [])], Object.keys(summary.dimensions).map(d => [d, ratio(summary.dimensions[d]), ...(base ? [ratio(base.dimensions[d])] : [])])),
    `## Critical items failing (${summary.criticalFailures.length})`,
    summary.criticalFailures.map(item => `- ${item.id}${item.knownGap ? ` (known gap ${item.knownGap})` : ''}`).join('\n') || 'None.',
    '## Failures and reasons',
    table(['Item', 'Dimension', 'Known gap', 'Reason', 'Trace'], summary.items.flatMap(item => item.dimensions.filter(d => !value(item, d))
      .map(d => [item.id, d, item.knownGap || '', oneLine(reasons[item.id]?.[d] || reasons[item.id]?.[`${d}_code`] || (item.graded === false ? 'not graded' : `outcome=${item.outcome}`)), item.traceUrl || '']))),
    '## All items',
    table(['Item', 'Outcome', ...DIMENSIONS, 'Known gap'], summary.items.map(item => [item.id, item.graded === false ? 'not graded' : item.outcome, ...DIMENSIONS.map(d => mark(item, d)), item.knownGap || ''])),
    '## Efficiency (agent model requests)',
    table(['Measure', 'This batch', ...(base ? ['Baseline'] : [])], Object.keys(summary.efficiency).map(key => [key, summary.efficiency[key] ?? 'unknown', ...(base ? [base.efficiency[key] ?? 'unknown'] : [])])),
  ]
  if (baseline) {
    const changes = compare(pickBatch(records, baseline), current)
    out.push(`## Changed results (${changes.length})`, changes.length
      ? table(['Item', 'Dimension', 'Change'], changes.map(c => [c.id, c.dimension, c.to ? 'fail -> pass' : 'pass -> FAIL']))
      : 'None.')
  }
  return out.join('\n\n') + '\n'
}

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))

/** Grader comments of the batch, from the local run folders (not committed). */
function loadReasons(records, runsDirectory) {
  const reasons = {}
  for (const record of records) {
    const file = path.join(runsDirectory, record.startedAt.replace(/[:.]/g, '-'), 'summary.json')
    if (!fs.existsSync(file)) continue
    for (const entry of readJson(file).items) {
      reasons[entry.itemId] = Object.fromEntries((entry.scores || []).map(score => [score.name, score.comment]))
    }
  }
  return reasons
}

function main([batch, baseline]) {
  if (!batch) throw new Error('Usage: node evals/tools/report.cjs <batch> [baseline-batch]')
  const records = listSets().flatMap(set => readRecords(path.join(set.dir, 'runs')))
  fs.mkdirSync(RESULTS, { recursive: true })
  const report = renderReport(records, batch, baseline, loadReasons(pickBatch(records, batch), path.join(RESULTS, 'runs')))
  const file = path.join(RESULTS, `report-${batch}${baseline ? `-vs-${baseline}` : ''}.md`)
  fs.writeFileSync(file, report)
  console.log(file)
}

if (require.main === module) main(process.argv.slice(2))

module.exports = { pickBatch, summarize, compare, renderReport }
