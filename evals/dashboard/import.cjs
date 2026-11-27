/**
 * Writes run records for a suite from the full experiments already in Langfuse, for runs made before the runner
 * saved records. Existing records are left alone; follow with download.cjs for the batches it prints.
 *
 *   ./node_modules/electron/dist/electron.exe evals/dashboard/import.cjs <suite>
 */
const fs = require('fs')
const path = require('path')
const { findSet, readRecords } = require('../runner/sets.cjs')
const { loadSuite } = require('../runner/suite.cjs')
const { itemIdFor } = require('../runner/datasetSync.cjs')
const { buildHistoryRecord, writeHistoryRecord } = require('../golden/history.cjs')
const { openLangfuse } = require('./langfuse.cjs')

const SINCE = '2026-01-01T00:00:00Z'
const parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : value } catch { return value } }
const pad = value => String(value).padStart(2, '0')
const batchName = iso => { const d = new Date(iso); return `run-${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}` }

/** The run record of one finished experiment: `entries` are its items with their root observation and scores. */
function recordFrom({ suite, run, entries, baseUrl }) {
  const meta = entries[0].root.metadata
  const project = `${baseUrl.replace(/\/$/, '')}/project/${entries[0].root.projectId}`
  const record = buildHistoryRecord({
    summary: {
      runName: run.name,
      experimentUrl: `${project}/experiments/results?baseline=${run.id}`,
      items: entries.map(({ item, root, scores, traceId }) => ({
        itemId: item.id, outcome: root.output.outcome, scores, traceUrl: `${project}/traces/${traceId}`,
      })),
    },
    suite,
    outputs: {},
    versions: {
      batch: batchName(run.startTime), model: meta.model, provider: meta.provider, gitCommit: meta.gitCommit,
      evaluatorVersion: meta.evaluatorVersion,
      judgeVersions: meta.evaluatorVersion === undefined ? undefined
        : Object.fromEntries(Object.entries(meta).filter(([key]) => key.startsWith('judgeVersions.')).map(([key, value]) => [key.slice('judgeVersions.'.length), value])),
    },
  })
  // A case reworded since the run has no known definition here, so it gets no fingerprint.
  for (const { item, root } of entries) {
    if (root.input.prompt !== item.input.prompt) delete record.items.find(entry => entry.id === item.id).fingerprint
  }
  return record
}

async function main([id]) {
  const { app } = require('electron')
  if (!id) throw new Error('Usage: import.cjs <suite>')
  const set = findSet(id)
  const { client, baseUrl } = await openLangfuse(app)
  const directory = path.join(set.dir, 'runs')
  const known = new Set(readRecords(directory).map(record => record.runName))
  const datasets = (await client.api.datasets.list({ limit: 100 })).data
  for (const name of Object.values(set.categories)) {
    const suite = loadSuite(name)
    const dataset = datasets.find(entry => entry.name === suite.dataset.name)
    if (!dataset) { console.log(`${name}: no dataset in Langfuse`); continue }
    const runs = (await client.api.experiments.list({ datasetId: dataset.id, fromStartTime: SINCE, limit: 100 })).data
    for (const run of runs.filter(run => run.itemCount === suite.dataset.items.length && !known.has(run.name)).reverse()) {
      const listed = (await client.api.experiments.listItems({ experimentId: run.id, fromStartTime: SINCE, limit: 100 })).data
      const entries = []
      for (const item of suite.dataset.items) {
        const found = listed.find(entry => entry.experimentItemId === itemIdFor(suite.dataset, item))
        if (!found) break
        const from = new Date(Date.parse(run.startTime) - 3600000)
        const observations = (await client.api.observations.getMany({
          traceId: found.traceId, fromStartTime: from.toISOString(), toStartTime: new Date(from.getTime() + 86400000).toISOString(),
          fields: 'core,basic,io,metadata,trace_context', limit: 1000,
        })).data
        const root = observations.find(o => o.name === 'experiment-item-run')
        if (!root) break
        const scores = (await client.api.scores.getMany({ traceId: found.traceId, fields: 'details,subject', limit: 100 })).data
        entries.push({ item, traceId: found.traceId, scores, root: { ...root, input: parse(root.input) || {}, output: parse(root.output) || {}, metadata: parse(root.metadata) || {} } })
      }
      // A run whose items cannot all be found would show as a full run with silent gaps.
      if (entries.length !== suite.dataset.items.length) { console.log(`${run.name}: skipped, only ${entries.length} items found`); continue }
      const record = recordFrom({ suite, run, entries, baseUrl })
      fs.mkdirSync(directory, { recursive: true })
      writeHistoryRecord(record, directory)
      console.log(`${run.name} -> batch ${record.versions.batch}`)
    }
  }
}

module.exports = { recordFrom }

if (require.main === module || (process.type === 'browser' && process.argv[1] && path.resolve(process.argv[1]) === __filename)) {
  const { app } = require('electron')
  main(process.argv.slice(2)).then(() => app.exit(0), error => { console.error(`Import failed: ${error.message}`); app.exit(1) })
}
