// Draws a score-trend page from the summary.json files that run.cjs leaves in the temp folder.
// Why not Langfuse: its line chart fills days without a run with 0, so the line dives to a fake zero.
// Here every run is one point on the x axis and a line only joins points that really exist.
//
//   node evals/tools/trend.cjs <suite> [--dir <folder holding clankit-eval-<suite>-* dirs>] [--out <file.html>]
const fs = require('fs')
const os = require('os')
const path = require('path')

const METRICS = [
  { name: 'decision_correct', label: 'Decision accuracy', color: '#4f46e5' },
  { name: 'facts_covered', label: 'Facts covered', color: '#0d9488' },
  { name: 'faithfulness', label: 'Faithfulness', color: '#d97706' },
  { name: 'retrieval_recall_at_5', label: 'Retrieval recall@5', color: '#db2777' },
  { name: 'tool_use_correct', label: 'Tool use correct', color: '#6b7280' },
]
const DEFAULT_MIN_ITEMS = 10

const average = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null)

/** One point per run: the mean of each score over the items that have it. Partial runs (smoke tests) are dropped. */
function buildTrend(summaries, { minItems = DEFAULT_MIN_ITEMS } = {}) {
  const runs = summaries
    .filter(summary => (summary.items || []).length >= minItems)
    .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))
  const series = {}
  for (const metric of METRICS) {
    series[metric.name] = runs.map(run => {
      const values = []
      for (const entry of run.items) {
        for (const score of entry.scores || []) {
          if (score.name === metric.name && typeof score.value === 'number') values.push(score.value)
        }
      }
      return average(values)
    })
  }
  return { runs: runs.map(run => ({ runName: run.runName, startedAt: run.startedAt, items: run.items.length })), series }
}

const escapeHtml = text => String(text).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))

function renderTrendHtml(trend, title = 'Eval score trend') {
  const W = 900
  const H = 420
  const pad = { left: 56, right: 48, top: 24, bottom: 64 }
  const count = trend.runs.length
  const x = index => pad.left + (count <= 1 ? (W - pad.left - pad.right) / 2 : (index / (count - 1)) * (W - pad.left - pad.right))
  const y = value => pad.top + (1 - value) * (H - pad.top - pad.bottom) // fixed 0..1 axis: heights are not exaggerated

  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map(tick => `<line x1="${pad.left}" x2="${W - pad.right}" y1="${y(tick)}" y2="${y(tick)}" stroke="var(--grid)"/>` +
      `<text x="${pad.left - 8}" y="${y(tick) + 4}" text-anchor="end" fill="var(--muted)" font-size="12">${tick}</text>`)
    .join('')
  const xLabels = trend.runs
    .map((run, index) => `<text x="${x(index)}" y="${H - pad.bottom + 22}" text-anchor="middle" fill="var(--muted)" font-size="12">${escapeHtml(String(run.startedAt).slice(5, 16).replace('T', ' '))}</text>`)
    .join('')

  const lines = METRICS.map(metric => {
    const values = trend.series[metric.name] || []
    const points = values.map((value, index) => (typeof value === 'number' ? { index, value } : null)).filter(Boolean)
    if (!points.length) return ''
    const path = points.length > 1
      ? `<polyline fill="none" stroke="${metric.color}" stroke-width="2.5" stroke-linejoin="round" points="${points.map(p => `${x(p.index).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ')}"/>`
      : ''
    const dots = points
      .map(p => `<circle cx="${x(p.index).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="4.5" fill="${metric.color}"><title>${escapeHtml(metric.label)}: ${p.value.toFixed(3)} (${escapeHtml(trend.runs[p.index].startedAt)})</title></circle>`)
      .join('')
    return path + dots
  }).join('')

  const legend = METRICS
    .filter(metric => (trend.series[metric.name] || []).some(value => typeof value === 'number'))
    .map(metric => `<span><i style="background:${metric.color}"></i>${escapeHtml(metric.label)}</span>`)
    .join('')

  const rows = trend.runs
    .map((run, index) => `<tr><td>${escapeHtml(run.startedAt)}</td><td>${run.items}</td>` +
      METRICS.map(metric => {
        const value = (trend.series[metric.name] || [])[index]
        return `<td>${typeof value === 'number' ? value.toFixed(3) : '–'}</td>`
      }).join('') + '</tr>')
    .join('')
  const head = METRICS.map(metric => `<th>${escapeHtml(metric.label)}</th>`).join('')

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root{--bg:#fff;--fg:#111827;--muted:#6b7280;--grid:#e5e7eb}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--fg:#e5e7eb;--muted:#9ca3af;--grid:#2a2f3a}}
body{margin:0;padding:24px 16px;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,sans-serif}
main{max-width:960px;margin:0 auto}h1{font-size:20px;margin:0 0 4px}p{color:var(--muted);margin:0 0 16px}
svg{width:100%;height:auto}.legend{display:flex;flex-wrap:wrap;gap:16px;margin:8px 0 24px}.legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:6px}
table{border-collapse:collapse;width:100%}th,td{padding:6px 10px;border-bottom:1px solid var(--grid);text-align:right}th:first-child,td:first-child{text-align:left}
</style></head><body><main>
<h1>${escapeHtml(title)}</h1>
<p>One point per full run, lines join only real points (no zero fill). Y axis is fixed at 0–1. Single runs are noisy: read a trend across several runs.</p>
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(title)}">${grid}${xLabels}${lines}</svg>
<div class="legend">${legend}</div>
<table><thead><tr><th>Run started</th><th>Items</th>${head}</tr></thead><tbody>${rows}</tbody></table>
</main></body></html>`
}

function loadSummaries(dir, suite) {
  const prefix = `clankit-eval-${suite}-`
  return fs.readdirSync(dir)
    .filter(name => name.startsWith(prefix))
    .map(name => path.join(dir, name, 'summary.json'))
    .filter(file => fs.existsSync(file))
    .map(file => JSON.parse(fs.readFileSync(file, 'utf8')))
}

function main(argv) {
  const suite = argv.find(token => !token.startsWith('--'))
  if (!suite) throw new Error('Usage: trend.cjs <suite> [--dir <folder>] [--out <file.html>]')
  const option = flag => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null)
  const dir = option('--dir') || os.tmpdir()
  const out = option('--out') || path.join(__dirname, '..', 'suites', suite, 'trend.html')
  const trend = buildTrend(loadSummaries(dir, suite))
  fs.writeFileSync(out, renderTrendHtml(trend, `${suite} score trend`))
  console.log(`${trend.runs.length} full runs -> ${out}`)
}

if (require.main === module) main(process.argv.slice(2))

module.exports = { buildTrend, renderTrendHtml, METRICS }
