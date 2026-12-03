/**
 * Publishes the golden evaluation: a slim copy of the dashboard for the website, the summary its homepage
 * reads, and the trend picture and result block of both READMEs.
 *
 *   node evals/publish/build.cjs [--site <website repo>]
 *
 * What the cases said stays in the repository snapshots; the published page has no case details.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const M = require('../dashboard/metrics.js')
const { readSnapshots, findSecrets } = require('../dashboard/snapshot.cjs')

const REPO = path.join(__dirname, '..', '..')
const EVALS = path.join(__dirname, '..')
const PAGE = 'https://clankit.app/evals/dashboard/'
const CHINESE = { 'golden-chat': '对话', 'golden-tools': '工具', 'golden-history': '历史记忆', 'golden-group': '群聊', 'golden-agentic': '长任务', 'golden-entrypoints': '外部入口' }
/**
 * The snapshots the website serves: every result and number, and nothing a case said. Questions, replies,
 * grader comments, conversations and model requests stay in the repository.
 */
function publicSnapshots(snapshots) {
  const slim = ({ input, output, history, expected, conversation, trace, traceUrl, sessionId, retrieval, scores, ...item }) => ({
    ...item,
    scores: Object.fromEntries(Object.entries(scores).map(([name, score]) => [name, { value: score.value }])),
  })
  return snapshots.map(snapshot => ({
    ...snapshot,
    texts: [],
    runs: snapshot.runs.map(({ experimentUrl, ...run }) => ({ ...run, cases: run.cases.map(slim) })),
  }))
}

/** What the homepage and the READMEs show: one entry per run. */
function summarize(batches, groups) {
  return {
    runs: batches.map((batch, index) => {
      const stats = M.stats(batch)
      // Where this run's cases or grading differ from the one before.
      const differences = index ? M.setupDifferences(batches[index - 1], batch) : []
      return {
        id: batch.id, date: batch.startedAt.slice(0, 10), model: batch.model,
        passed: stats.passed, total: stats.total, critical: stats.critical,
        reruns: batch.cases.filter(item => item.rerun).length,
        duration: stats.duration, tokens: stats.tokens, changed: differences.length > 0,
        categories: groups.filter(group => stats.suites[group.id])
          .map(group => ({
            id: group.id, name: group.name, passed: stats.suites[group.id].passed, total: stats.suites[group.id].total,
            changed: differences.some(difference => batch.cases.some(item => item.suite === difference.suite && M.groupOf(item) === group.id)),
          })),
      }
    }),
  }
}

/** Pass rate per category and overall across the runs, in the dashboard's colors. Plain SVG so GitHub shows it. */
function trendSvg(data) {
  const width = 900, height = 380, left = 48, right = 18, top = 44, bottom = 56
  const groups = new Map(data.runs.flatMap(run => run.categories.map(c => [c.id, c.name])))
  const listed = [...groups].map(([id, name]) => ({ id, name }))
  const colors = new Map(M.suiteList([{ cases: listed.map(({ id }) => ({ suite: id })) }], listed).map(entry => [entry.id, entry.color]))
  const series = [
    ...listed.map(({ id, name }) => ({ name, color: colors.get(id), width: 1.5, values: data.runs.map(run => run.categories.find(c => c.id === id)) })),
    { name: 'Overall', color: '#14181d', width: 3, values: data.runs },
  ].map(line => ({ ...line, breaks: line.values.map(v => Boolean(v?.changed)), values: line.values.map(v => (v ? (v.passed / v.total) * 100 : null)) }))
  const lowest = Math.min(...series.flatMap(line => line.values).filter(v => v !== null))
  const min = Math.min(80, Math.floor(lowest / 20) * 20)
  const x = i => left + (data.runs.length === 1 ? (width - left - right) / 2 : (i * (width - left - right)) / (data.runs.length - 1))
  const y = v => top + (height - top - bottom) * (1 - (v - min) / (100 - min))
  const grid = Array.from({ length: (100 - min) / 20 + 1 }, (_, i) => min + i * 20)
    .map(v => `<line x1="${left}" x2="${width - right}" y1="${y(v)}" y2="${y(v)}" stroke="#e3e0d9"/><text x="${left - 8}" y="${y(v) + 4}" text-anchor="end">${v}%</text>`).join('')
  const lines = series.map(line => {
    const points = line.values.map((v, i) => (v === null ? null : [x(i).toFixed(1), y(v).toFixed(1)]))
    const d = points.map((p, i) => (p ? `${points[i - 1] && !line.breaks[i] ? 'L' : 'M'}${p}` : '')).join('')
    const across = points.map((p, i) => (p && points[i - 1] && line.breaks[i] ? `M${points[i - 1]}L${p}` : '')).join('')
    const dashed = across ? `<path d="${across}" fill="none" stroke="${line.color}" stroke-width="${line.width}" stroke-dasharray="6 4"/>` : ''
    return `<path d="${d}" fill="none" stroke="${line.color}" stroke-width="${line.width}"/>${dashed}${points.filter(Boolean).map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="3" fill="${line.color}"/>`).join('')}`
  }).join('')
  const names = data.runs.map((run, i) => `<text transform="translate(${x(i) + 4} ${height - bottom + 16}) rotate(-30)" text-anchor="end">${run.id}</text>`).join('')
  let at = left
  const legend = [series.at(-1), ...series.slice(0, -1)].map(line => {
    const item = `<rect x="${at}" y="13" width="10" height="10" rx="5" fill="${line.color}"/><text x="${at + 15}" y="22">${line.name}</text>`
    at += 34 + line.name.length * 6.5
    return item
  }).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Pass rate per category across evaluation runs">` +
    '<style>text{font:11px Georgia,serif;fill:#4b5159}</style>' +
    `<rect width="100%" height="100%" rx="8" fill="#f9f8f5"/>${legend}${grid}${lines}${names}</svg>\n`
}

function readmeBlock(data, language) {
  const zh = language === 'zh'
  const run = data.runs.at(-1)
  const partial = run.reruns ? (zh ? `，其中 ${run.reruns} 道题是在早先结果上补跑的` : `, ${run.reruns} of them rerun on top of an earlier run`) : ''
  return [
    zh ? '## 评测' : '## Evaluation',
    '',
    zh ? `Agent 行为的改动，用虚构数据的题目走应用真实链路来检验。最近一次结果（\`${run.model}\`，${run.date}${partial}）：**${run.passed} / ${run.total}** 通过。`
      : `Changes to agent behaviour are checked with synthetic cases sent through the app's real pipeline. Latest result (\`${run.model}\`, ${run.date}${partial}): **${run.passed} / ${run.total}** passed.`,
    '',
    `[![${zh ? '各分类历次运行通过率' : 'Pass rate per category across runs'}](./evals/publish/trend.svg)](${PAGE})`,
    '',
    zh ? '虚线表示这一步的题目或评分规则有变化。' : 'A dashed step means cases or grading rules changed there.',
    '',
    zh ? '| 分类 | 通过 |' : '| Category | Passed |', '| --- | --- |',
    ...run.categories.map(c => `| ${zh ? CHINESE[c.id] || c.name : c.name} | ${c.passed} / ${c.total} |`),
    '',
    `<a href="${PAGE}"><kbd>${zh ? '打开评测面板' : 'Open the evaluation dashboard'}</kbd></a>`,
    '',
    `[${zh ? '评测说明' : 'Evaluation guide'}](./evals/README.md)`,
  ].join('\n')
}

function replaceBlock(text, block) {
  const pattern = /(<!-- evals:start -->\r?\n)[\s\S]*?(\r?\n<!-- evals:end -->)/
  if (!pattern.test(text)) throw new Error('The evals marker lines are missing')
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  return text.replace(pattern, (_, start, end) => `${start}${block.replace(/\n/g, eol)}${end}`)
}

/** The dashboard page as the website serves it: a link back, and no list of private local suites. */
function sitePage(html) {
  if (!/<nav>/.test(html)) throw new Error('The dashboard page has no nav to add the website link to')
  return html.replace(/[ \t]*<script src="\.\.\/suites\/index\.local\.js"><\/script>\r?\n?/, '').replace('<nav>', '<nav>\n      <a href="../../"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>ClanKit website</a>')
}

// Chart colors that are too dim on the website's black background.
const DARK_COLORS = { '#1d5c96': '#5aa2f0', '#62a0dc': '#a9d8ff', '#a5431f': '#ff6b57', '#16907c': '#34d3b4', '#6b4fb0': '#a98bfa', '#5f7a16': '#a6cc3a', '#2c5a86': '#f5b544' }
const darkColors = code => code.replace(/#[0-9a-f]{6}/gi, color => DARK_COLORS[color.toLowerCase()] || color)

/** Published text must not hold a key, or name the user or the machine in a path or address. */
function assertPublishable(text, identity) {
  const secrets = findSecrets(text, [])
  if (secrets.length) throw new Error(`Not published: ${secrets.join(', ')}`)
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const name of identity.filter(value => value && value.length >= 4)) {
    if (new RegExp(`(Users|home)[\\\\/]+${escape(name)}|\\b${escape(name)}@`, 'i').test(text)) throw new Error('Not published: it holds an identity of this machine')
  }
}

function suiteSettings(id) {
  const sandbox = { EVAL_SUITES: [] }
  new Function('window', fs.readFileSync(path.join(EVALS, 'suites', 'index.js'), 'utf8'))(sandbox)
  const found = sandbox.EVAL_SUITES.find(suite => suite.id === id)
  if (!found) throw new Error(`No suite "${id}" in evals/suites/index.js`)
  return found
}

function writeSite(site, settings, snapshots, files, summary) {
  const root = path.join(site, 'evals')
  const data = path.join(root, 'suites', 'golden', 'data')
  const outputs = publicSnapshots(snapshots).map((snapshot, index) => [
    files[index], `(window.EVAL_SNAPSHOTS = window.EVAL_SNAPSHOTS || []).push(${JSON.stringify(snapshot)})\n`,
  ])
  for (const [, text] of outputs) assertPublishable(text, [os.userInfo().username, os.hostname()])
  // Only the generated folder is rebuilt; a renamed or removed snapshot must not linger.
  fs.rmSync(root, { recursive: true, force: true })
  fs.mkdirSync(data, { recursive: true })
  fs.mkdirSync(path.join(root, 'dashboard'), { recursive: true })
  for (const [name, text] of outputs) fs.writeFileSync(path.join(data, name), text)
  const published = { ...settings, summaryOnly: true, files: files.map(name => `../suites/golden/data/${name}`) }
  fs.writeFileSync(path.join(root, 'suites', 'index.js'), `(window.EVAL_SUITES = window.EVAL_SUITES || []).push(...${JSON.stringify([published])})\n`)
  const source = name => fs.readFileSync(path.join(EVALS, 'dashboard', name), 'utf8')
  for (const name of ['app.js', 'metrics.js']) fs.writeFileSync(path.join(root, 'dashboard', name), darkColors(source(name)))
  fs.writeFileSync(path.join(root, 'dashboard', 'styles.css'), `${source('styles.css')}\n${fs.readFileSync(path.join(__dirname, 'site-dark.css'), 'utf8')}`)
  fs.writeFileSync(path.join(root, 'dashboard', 'index.html'), sitePage(fs.readFileSync(path.join(EVALS, 'dashboard', 'index.html'), 'utf8')))
  fs.writeFileSync(path.join(root, 'summary.json'), `${JSON.stringify(summary)}\n`)
  const size = outputs.reduce((total, [, text]) => total + Buffer.byteLength(text), 0)
  console.log(`Wrote ${root} (${(size / 1048576).toFixed(1)} MB of data)`)
}

function main(args) {
  const site = args[0] === '--site' ? args[1] : null
  if (args.length && !site) throw new Error('Usage: node evals/publish/build.cjs [--site <website repo>]')
  const settings = suiteSettings('golden')
  const directory = path.join(EVALS, 'suites', 'golden', 'data')
  const snapshots = readSnapshots(directory)
  // The same order readSnapshots reads them in.
  const files = fs.readdirSync(directory).filter(name => name.endsWith('.js')).sort()
  const summary = summarize(M.buildBatches(snapshots), settings.groups)
  fs.writeFileSync(path.join(__dirname, 'trend.svg'), trendSvg(summary))
  for (const [file, language] of [['README.md', 'en'], ['README.zh-CN.md', 'zh']]) {
    const target = path.join(REPO, file)
    fs.writeFileSync(target, replaceBlock(fs.readFileSync(target, 'utf8'), readmeBlock(summary, language)))
  }
  if (site) writeSite(site, settings, snapshots, files, summary)
  console.log(`Updated the READMEs and trend.svg: ${summary.runs.length} runs`)
}

module.exports = { publicSnapshots, summarize, trendSvg, readmeBlock, replaceBlock, sitePage, darkColors, assertPublishable }

if (require.main === module) {
  try { main(process.argv.slice(2)) } catch (error) { console.error(error.message); process.exit(1) }
}
