/**
 * Durable record of one eval run. It is committed, so it holds scores and numbers only: no replies,
 * prompts, judge reasoning, error text or credentials.
 */
const fs = require('fs')
const path = require('path')

const fileStamp = iso => iso.replace(/[:.]/g, '-')

function buildHistoryRecord({ summary, suite, versions, outputs }) {
  const metadata = Object.fromEntries(suite.dataset.items.map(item => [item.id, item.metadata || {}]))
  // The dimensions an item is judged on, so a missing score can be counted as not passed later.
  const dimensions = Object.fromEntries(suite.dataset.items.map(item => [item.id, [...new Set([
    ...Object.keys(item.expectedOutput?.checks || {}),
    ...Object.keys(item.metadata || {}).filter(key => key.startsWith('judge_')).map(key => key.slice('judge_'.length)),
  ])]]))
  return {
    schema: 1,
    runName: summary.runName,
    startedAt: summary.runName.slice(summary.runName.indexOf('/') + 1),
    suite: suite.name,
    datasetName: suite.dataset.name,
    datasetVersion: suite.dataset.version,
    full: suite.dataset.items.every(item => summary.items.some(entry => entry.itemId === item.id)),
    experimentUrl: summary.experimentUrl,
    versions,
    items: summary.items.map(entry => ({
      id: entry.itemId,
      outcome: entry.outcome,
      // false: the worker failed or Langfuse never delivered the scores; the report must count it as not passed.
      graded: !entry.verification,
      critical: metadata[entry.itemId]?.critical === true,
      holdout: metadata[entry.itemId]?.holdout === true,
      knownGap: metadata[entry.itemId]?.knownGap || null,
      dimensions: dimensions[entry.itemId] || [],
      scores: Object.fromEntries((entry.scores || []).map(score => [score.name, score.value])),
      efficiency: outputs[entry.itemId]?.efficiency ?? null,
      traceUrl: entry.traceUrl,
    })),
  }
}

function writeHistoryRecord(record, directory) {
  fs.mkdirSync(directory, { recursive: true })
  const file = path.join(directory, `${record.suite}-${fileStamp(record.startedAt)}.json`)
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n')
  return file
}

module.exports = { buildHistoryRecord, writeHistoryRecord, fileStamp }
