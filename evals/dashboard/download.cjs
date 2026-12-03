/**
 * Downloads eval batches of one suite from Langfuse, each into a new snapshot in that suite's data folder.
 *
 *   ./node_modules/electron/dist/electron.exe evals/dashboard/download.cjs <suite> <batch...>
 *   ./node_modules/electron/dist/electron.exe evals/dashboard/download.cjs <suite> <batch> --base <earlier batch>
 *
 * With --base the batch holds reruns of single cases, shown on top of that batch (a full one or an earlier
 * rerun); neither it nor its snapshot is changed.
 *
 * It runs under Electron because the Langfuse keys come from the app's encrypted config.json.
 * The suite's run records say which runs form a batch; contents and scores come from Langfuse.
 */
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const { findSecrets, buildCase, selectRecords, writeSnapshot, runSetup, createStore, matchDatasetItem, selectRerunRecords, rerunProblem, mergeAttempts, readSnapshots } = require('./snapshot.cjs')
const { buildBatches } = require('./metrics.js')
const { findSet, readRecords, writeIndex } = require('../runner/sets.cjs')
const { loadSuite } = require('../runner/suite.cjs')
const { openLangfuse } = require('./langfuse.cjs')
const { itemFingerprint } = require('../golden/history.cjs')

const REPO = path.join(__dirname, '..', '..')
const rubricsOf = judges => Object.fromEntries(judges.map(judge => [judge.key, judge.prompt.find(part => part.role === 'system').content]))

/** The case lists a run may have used: as committed at its commit (in either folder layout), then as they are now. */
function datasetSources({ suite, datasetVersion, versions }, directory) {
  const file = path.relative(REPO, path.join(directory, 'dataset.json')).replace(/\\/g, '/')
  const show = at => () => execFileSync('git', ['show', `${versions.gitCommit}:${at}`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] })
  return [show(file), show(`evals/suites/${suite}/dataset.json`), () => fs.readFileSync(path.join(directory, 'dataset.json'), 'utf8')].map(read => {
    try {
      const dataset = JSON.parse(read())
      return dataset.version === datasetVersion ? dataset.items : []
    } catch { return [] }
  })
}

async function fetchTrace(client, traceId, startedAt) {
  const from = new Date(Date.parse(startedAt) - 3600000)
  const to = new Date(from.getTime() + 24 * 3600000)
  const observations = (await client.api.observations.getMany({
    traceId, fromStartTime: from.toISOString(), toStartTime: to.toISOString(), fields: 'core,basic,io,usage,metadata,model,trace_context', limit: 1000,
  })).data
  const scores = (await client.api.scores.getMany({ traceId, fields: 'details,subject', limit: 100 })).data
  return { observations, scores }
}

/** Checks that every rerun may be merged into the base batch, before anything is downloaded. */
function checkReruns(selected, base, snapshots) {
  const found = buildBatches(snapshots).find(item => item.id === base)
  if (!found) throw new Error(`The base "${base}" has no snapshot yet`)
  for (const record of selected) {
    const problem = rerunProblem(record, found.runs.find(run => run.cases.some(item => item.suite === record.suite)))
    if (problem) throw new Error(`${record.suite}: ${problem}`)
  }
  const commits = new Set(selected.map(record => record.versions.gitCommit))
  if (commits.size > 1) throw new Error('The reruns come from different commits; use a new batch name for each commit')
}

async function download({ client, set, records, batch, adapt, base, snapshots }) {
  const runs = new Map()
  const store = createStore()
  const select = base ? selectRerunRecords : selectRecords
  const selected = select(records, batch, Object.values(set.categories))
  if (base) checkReruns(selected, base, snapshots)
  for (const record of selected) {
    const cases = []
    const category = loadSuite(record.suite)
    const sources = datasetSources(record, category.dir)
    const rubrics = rubricsOf(category.llmJudges)
    for (const item of record.items) {
      const traceId = item.traceUrl.split('/').pop()
      const trace = await fetchTrace(client, traceId, record.startedAt)
      const dataset = matchDatasetItem(item, sources)
      const fingerprint = item.fingerprint || (dataset && itemFingerprint(dataset))
      const built = buildCase({ suite: record.suite, item: { ...item, fingerprint }, dataset, rubrics, adapt, ...trace }, store)
      const missing = built.graded ? built.dimensions.filter(d => !built.scores[d]) : []
      if (missing.length) throw new Error(`${item.id}: Langfuse returned no score for ${missing.join(', ')}`)
      cases.push(built)
    }
    console.log(`${record.suite}: ${cases.length} cases`)
    runs.set(record.suite, {
      suite: record.suite, runName: record.runName, startedAt: record.startedAt, experimentUrl: record.experimentUrl,
      model: record.versions.model, gitCommit: record.versions.gitCommit, ...runSetup(record),
      cases: [...(runs.get(record.suite)?.cases || []), ...cases],
    })
  }
  const merged = [...runs.values()].map(run => (base ? { ...run, cases: mergeAttempts(run.cases) } : run))
  return { schema: 2, batch, ...(base ? { base } : {}), downloadedAt: new Date().toISOString(), runs: merged, texts: store.texts }
}

async function main([id, ...args]) {
  const { app } = require('electron')
  const flag = args.indexOf('--base')
  const base = flag < 0 ? undefined : args[flag + 1]
  const batches = flag < 0 ? args : args.slice(0, flag)
  if (!id || !batches.length || (flag >= 0 && (!base || batches.length !== 1 || args.length !== flag + 2))) {
    throw new Error('Usage: download.cjs <suite> <batch...> | <suite> <batch> --base <earlier batch>')
  }
  const set = findSet(id)
  const { client, secrets, identity } = await openLangfuse(app)
  const records = readRecords(path.join(set.dir, 'runs'))
  const adapter = path.join(set.dir, 'dashboard.cjs')
  const adapt = fs.existsSync(adapter) ? require(adapter).adapt : undefined
  for (const batch of batches) {
    const snapshots = base ? readSnapshots(path.join(set.dir, 'data')) : undefined
    const snapshot = { suite: set.id, ...await download({ client, set, records, batch, adapt, base, snapshots }) }
    // Never write a configured credential. A committed snapshot must not name the user or the machine either.
    const leaks = findSecrets(JSON.stringify(snapshot), set.local ? secrets : [...secrets, ...identity])
    if (leaks.length) throw new Error(`Snapshot not written: it contains ${leaks.join(', ')}`)
    console.log(`Wrote ${writeSnapshot(snapshot, path.join(set.dir, 'data'))}`)
    writeIndex()
  }
}

module.exports = { download }

if (require.main === module || (process.type === 'browser' && process.argv[1] && path.resolve(process.argv[1]) === __filename)) {
  const { app } = require('electron')
  main(process.argv.slice(2)).then(() => app.exit(0), error => { console.error(`Download failed: ${error.message}`); app.exit(1) })
}
